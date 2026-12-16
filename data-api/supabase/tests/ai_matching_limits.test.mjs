// ローカル専用。SupabaseやGeminiには接続しない。
// PGlite 0.3.14を別途用意し、そのdist/index.jsへの絶対パスを設定して実行:
// $env:PGLITE_MODULE_PATH = 'C:\path\to\pglite\dist\index.js'
// node supabase/tests/ai_matching_limits.test.mjs
// auth.uid()・users・ロールはテスト内で模擬。SQL本体はWASM PostgreSQLで実行する。
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { pathToFileURL } from "node:url";

const { PGlite } = await import(process.env.PGLITE_MODULE_PATH
  ? pathToFileURL(process.env.PGLITE_MODULE_PATH).href : "@electric-sql/pglite");
const sql = await readFile(new URL("../migrations/20261212000000_ai_matching_limits.sql", import.meta.url), "utf8");
const db = new PGlite();
const admin = "00000000-0000-0000-0000-000000000001";
const student = "00000000-0000-0000-0000-000000000002";
const missing = "00000000-0000-0000-0000-000000000003";
let assertions = 0;
const check = (condition, message) => { assert.ok(condition, message); assertions++; };
async function query(text, params) { return (await db.query(text, params)).rows; }
async function as(role, id, statement) {
  await db.exec(`set role ${role}`);
  await query("select set_config('request.jwt.claim.sub', $1, false)", [id ?? ""]);
  try { return await query(statement); }
  finally { await db.exec("reset role"); }
}
async function denied(role, id, statement, code = "42501") {
  await assert.rejects(as(role, id, statement), (error) => error.code === code);
  assertions++;
}
async function reserve(id = admin, privateCall = false) {
  const schema = privateCall ? "ai_matching_private" : "public";
  return (await as("authenticated", id, `select ${schema}.consume_ai_matching_attempt() as result`))[0].result;
}
async function counts() {
  return {
    app: await query("select * from ai_matching_private.daily_app_usage order by usage_date"),
    users: await query("select * from ai_matching_private.daily_user_usage order by usage_date, user_id"),
  };
}

try {
  await db.exec(`
    create role anon nologin;
    create role authenticated nologin;
    create role service_role nologin bypassrls;
    create schema auth;
    create function auth.uid() returns uuid language sql stable as
      $$ select nullif(current_setting('request.jwt.claim.sub', true), '')::uuid $$;
    grant usage on schema auth to authenticated;
    create table public.users (user_id uuid primary key, role text not null);
    alter table public.users enable row level security;
    insert into public.users values ('${admin}', 'admin'), ('${student}', 'student');
  `);
  // 初回適用: SQLを改変せず全文を構文解析・実行する。
  await db.exec(sql);
  const functions = await query(`
    select n.nspname, p.prosecdef, p.proconfig, p.pronargs,
      pg_get_userbyid(p.proowner) as owner
    from pg_proc p join pg_namespace n on n.oid = p.pronamespace
    where p.proname = 'consume_ai_matching_attempt' order by n.nspname
  `);
  check(functions.length === 2, "公開・非公開の2関数のみ");
  check(functions[0].nspname === "ai_matching_private" && functions[0].prosecdef, "内部のみDEFINER");
  check(functions[1].nspname === "public" && !functions[1].prosecdef, "公開RPCはINVOKER");
  check(functions.every((f) => f.owner === "postgres" && f.pronargs === 0 && f.proconfig.includes('search_path=""')), "所有者・引数なし・固定search_path");

  for (const role of ["anon", "authenticated", "service_role"]) {
    const [privileges] = await query(`select
      has_schema_privilege($1, 'ai_matching_private', 'USAGE') as usage,
      has_schema_privilege($1, 'ai_matching_private', 'CREATE') as create_allowed,
      has_function_privilege($1, 'public.consume_ai_matching_attempt()', 'EXECUTE') as wrapper,
      has_function_privilege($1, 'ai_matching_private.consume_ai_matching_attempt()', 'EXECUTE') as internal
    `, [role]);
    check(privileges.usage === (role === "authenticated"), `${role}: 必要なUSAGEのみ`);
    check(!privileges.create_allowed, `${role}: 非公開スキーマへCREATE不可`);
    check(privileges.wrapper === (role === "authenticated") && privileges.internal === (role === "authenticated"), `${role}: EXECUTE最小権限`);
  }
  // 学生とadminは同じauthenticatedロール。DB上のroleで区別する。
  await denied("anon", null, "select public.consume_ai_matching_attempt()");
  await denied("anon", null, "select ai_matching_private.consume_ai_matching_attempt()");
  await denied("authenticated", null, "select public.consume_ai_matching_attempt()", "PT401");
  await denied("authenticated", student, "select public.consume_ai_matching_attempt()");
  await denied("authenticated", student, "select ai_matching_private.consume_ai_matching_attempt()");
  await denied("authenticated", missing, "select public.consume_ai_matching_attempt()");
  check((await counts()).app.length === 0, "拒否された呼び出しで消費しない");

  check((await reserve()).allowed, "adminがINVOKER経由で利用可能（権限不足なし）");
  check((await reserve(admin, true)).allowed, "内部関数の直接SQL実行も同じ権限チェックと上限を通る");
  for (const role of ["anon", "authenticated"]) {
    for (const table of ["daily_app_usage", "daily_user_usage"]) {
      for (const operation of [
        `select * from ai_matching_private.${table}`,
        `delete from ai_matching_private.${table}`,
        `update ai_matching_private.${table} set attempts = 0`,
        `insert into ai_matching_private.${table} default values`,
        `truncate ai_matching_private.${table}`,
      ]) await denied(role, admin, operation);
    }
  }
  await denied("authenticated", admin, "update public.users set role = 'admin'");
  await denied("authenticated", admin, "create table ai_matching_private.hijack(id int)");

  // 再実行で利用回数を維持し、付与済みの不要な権限も除去する。
  const before = await counts();
  await db.exec(`grant all on ai_matching_private.daily_app_usage to authenticated;
    grant execute on function public.consume_ai_matching_attempt() to anon;
    grant execute on function ai_matching_private.consume_ai_matching_attempt() to anon;`);
  await db.exec(sql);
  assert.deepEqual(await counts(), before); assertions++;
  await denied("anon", null, "select public.consume_ai_matching_attempt()");
  await denied("authenticated", admin, "select * from ai_matching_private.daily_app_usage");

  // 旧構成（公開DEFINER）適用済みからの切り替えも、カウンタを壊さない。
  await db.exec(`create or replace function public.consume_ai_matching_attempt()
    returns jsonb language plpgsql security definer set search_path = ''
    as $$ begin return '{}'::jsonb; end; $$;`);
  await db.exec(sql);
  check(!(await query("select prosecdef from pg_proc where oid = 'public.consume_ai_matching_attempt()'::regprocedure"))[0].prosecdef, "旧公開DEFINERからINVOKERへ変換");
  assert.deepEqual(await counts(), before); assertions++;

  for (let i = 2; i < 20; i++) check((await reserve()).allowed, "20回以内を許可");
  check((await reserve()).code === "USER_DAILY_LIMIT", "21回目を拒否");
  for (let user = 4; user <= 7; user++) {
    const id = `00000000-0000-0000-0000-${String(user).padStart(12, "0")}`;
    await query("insert into public.users values ($1, 'admin')", [id]);
    for (let i = 0; i < 20; i++) check((await reserve(id)).allowed, "全体100回以内を許可");
  }
  await query("insert into public.users values ($1, 'admin')", [missing]);
  check((await reserve(missing)).code === "APP_DAILY_LIMIT", "全体101回目を拒否");
  const full = await counts();
  check(full.app[0].attempts === 100, "全体カウンタが100を超えない");
  check(full.users.every((r) => r.attempts <= 20), "個人カウンタが20を超えない");
  check(String(full.app[0].usage_date) === String((await query("select (clock_timestamp() at time zone 'Asia/Tokyo')::date as day"))[0].day), "DBの日付を日本時間で算出");

  // 一方の加算が失敗した場合は全体加算も戻る。
  await db.exec(`truncate ai_matching_private.daily_app_usage, ai_matching_private.daily_user_usage;
    create function ai_matching_private.fail_update() returns trigger language plpgsql as
      $$ begin raise exception 'mock failure'; end; $$;
    create trigger fail_update before update on ai_matching_private.daily_user_usage
      for each row execute function ai_matching_private.fail_update();`);
  await denied("authenticated", admin, "select public.consume_ai_matching_attempt()", "P0001");
  check((await counts()).app.length === 0, "失敗時に挿入・加算を全体ロールバック");
  console.log(`PASS: ${assertions} SQL checks on local WASM PostgreSQL: initial/reapply/old-definer upgrade, grants, invoker chain, admin checks, counters and rollback. No Supabase/Gemini connections.`);
  console.log("LIMITATION: PostgREST exposure and multi-session concurrent locks require staging verification; parallel behavior is covered by the existing mocked Edge tests.");
} finally {
  await db.close();
}
