// ローカルWASM PostgreSQL専用。実Supabase・外部APIには接続しない。
// PGLITE_MODULE_PATHにPGliteのdist/index.jsを指定してnodeで実行する。
// AuthとRLSはテスト用の模擬設定。実DBのポリシーを再現・保証するものではない。
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { pathToFileURL } from "node:url";
const { PGlite } = await import(process.env.PGLITE_MODULE_PATH
    ? pathToFileURL(process.env.PGLITE_MODULE_PATH).href : "@electric-sql/pglite");
const db = new PGlite();
const sql = await readFile(new URL("../migrations/20261214000000_complete_lost_item_return.sql", import.meta.url), "utf8");
const admin = "00000000-0000-0000-0000-000000000001";
const student = "00000000-0000-0000-0000-000000000002";
const other = "00000000-0000-0000-0000-000000000003";
const absent = "00000000-0000-0000-0000-000000000004";
let checks = 0;
function check(value) { assert.ok(value); checks++; }
async function q(sql, args) { return (await db.query(sql, args)).rows; }
async function call(item = "1", application = "10", recipient = null, actor = admin, role = "authenticated") {
    await db.exec(`set role ${role}`);
    await q("select set_config('request.jwt.claim.sub', $1, false)", [actor ?? ""]);
    try { return (await q("select public.complete_lost_item_return($1::bigint,$2::bigint,$3::uuid) as result", [item, application, recipient]))[0].result; }
    finally { await db.exec("reset role"); }
}
async function rejects(options, message, code) {
    await assert.rejects(call(...options), (error) => error.message === message && (!code || error.code === code)); checks++;
}
async function reset() {
    await db.exec(`truncate public.applications, public.lost_items;
        insert into public.lost_items values (1,'stored',null,null),(2,'stored',null,null),(9007199254740993,'stored',null,null);
        insert into public.applications values (10,1,'${student}','pending'),(11,1,'${other}','scheduled');`);
}
async function unchanged() {
    const [item] = await q("select * from public.lost_items where item_id=1");
    check(item.status === "stored" && item.returned_at === null && item.returned_to === null);
    check((await q("select status from public.applications where application_id=10"))[0].status === "pending");
}
try {
    await db.exec(`
        create role anon nologin; create role authenticated nologin; create role service_role nologin bypassrls;
        create schema auth;
        create function auth.uid() returns uuid language sql stable as
            $$ select nullif(current_setting('request.jwt.claim.sub',true),'')::uuid $$;
        grant usage on schema auth to authenticated;
        create table public.users(user_id uuid primary key, role text check(role in ('student','admin')));
        insert into public.users values ('${admin}','admin'),('${student}','student'),('${other}','student');
        create table public.lost_items(item_id bigint primary key,status text check(status in ('stored','returned')),
            returned_at timestamptz,returned_to uuid references public.users(user_id));
        create table public.applications(application_id bigint primary key,item_id bigint references public.lost_items(item_id),
            user_id uuid references public.users(user_id),status text check(status in ('pending','contacted','scheduled','completed')));
        create table public.missing_reports(report_id bigint primary key,status text);
        insert into public.missing_reports values(1,'searching');
        alter table public.users enable row level security;
        alter table public.lost_items enable row level security;
        alter table public.applications enable row level security;
        grant select on public.users,public.lost_items,public.applications to authenticated;
        grant update(status,returned_at,returned_to) on public.lost_items to authenticated;
        grant update(status) on public.applications to authenticated;
        create policy users_read on public.users for select to authenticated using(auth.uid()='${admin}' or user_id=auth.uid());
        create policy items_read on public.lost_items for select to authenticated using(true);
        create policy items_update on public.lost_items for update to authenticated using(auth.uid()='${admin}') with check(auth.uid()='${admin}');
        create policy apps_read on public.applications for select to authenticated using(auth.uid()='${admin}' or user_id=auth.uid());
        create policy apps_update on public.applications for update to authenticated using(auth.uid()='${admin}') with check(auth.uid()='${admin}');
    `);
    await db.exec(sql);
    await reset();
    const [definition] = await q("select prosecdef,proconfig,pronargs from pg_proc where oid='public.complete_lost_item_return(bigint,bigint,uuid)'::regprocedure");
    check(!definition.prosecdef && definition.pronargs === 3 && definition.proconfig.includes('search_path=""'));
    for (const role of ["anon", "authenticated", "service_role"]) {
        const [privilege] = await q("select has_function_privilege($1,'public.complete_lost_item_return(bigint,bigint,uuid)','EXECUTE') as ok", [role]);
        check(privilege.ok === (role === "authenticated"));
    }
    await assert.rejects(call("1", "10", null, null, "anon"), (e) => e.code === "42501"); checks++;
    await rejects(["1", "10", null, null], "AUTHENTICATION_REQUIRED", "PT401");
    await rejects(["1", "10", null, student], "ADMIN_REQUIRED", "PT403");
    await unchanged();

    const before = Date.now();
    const returned = await call();
    check(returned.item_id === "1" && returned.status === "returned" && returned.returned_to === student);
    check(returned.application_id === "10" && returned.application_status === "completed");
    check(Date.parse(returned.returned_at) >= before && Date.parse(returned.returned_at) <= Date.now());
    check((await q("select status from public.applications where application_id=11"))[0].status === "scheduled");
    await rejects([], "ITEM_ALREADY_RETURNED", "PT409");
    await db.exec(sql); // 再実行で既存返却情報を壊さない。
    check((await q("select returned_to from public.lost_items where item_id=1"))[0].returned_to === student);

    const direct = await call("2", null, student);
    check(direct.returned_to === student && direct.application_id === null && direct.application_status === null);
    check((await q("select count(*)::integer as n from public.applications"))[0].n === 2);
    const large = await call("9007199254740993", null, student);
    check(large.item_id === "9007199254740993");

    await reset();
    await rejects([null], "ITEM_ID_REQUIRED");
    await rejects(["999"], "ITEM_NOT_FOUND_OR_NOT_VISIBLE");
    await rejects(["1", "999"], "APPLICATION_NOT_FOUND_OR_NOT_VISIBLE");
    await rejects(["2", "10"], "APPLICATION_ITEM_MISMATCH");
    await rejects(["1", "10", other], "RECIPIENT_MISMATCH");
    await rejects(["2", null], "RECIPIENT_REQUIRED");
    await rejects(["2", null, admin], "STUDENT_RECIPIENT_NOT_FOUND_OR_NOT_VISIBLE");
    await rejects(["2", null, absent], "STUDENT_RECIPIENT_NOT_FOUND_OR_NOT_VISIBLE");
    await rejects(["1", null, student], "APPLICATION_SELECTION_REQUIRED");
    await unchanged();
    await db.exec("update public.applications set status='completed' where application_id=10");
    await rejects([], "APPLICATION_NOT_ACTIVE");
    await reset();
    await db.exec("update public.lost_items set returned_at=clock_timestamp() where item_id=1");
    await rejects([], "INCONSISTENT_RETURN_FIELDS");

    // 既存RLSがadminに対象申請や学生プロフィールを見せない場合は失敗する（迂回しない）。
    await reset();
    await db.exec("alter policy users_read on public.users using(user_id=auth.uid())");
    await rejects(["2", null, student], "STUDENT_RECIPIENT_NOT_FOUND_OR_NOT_VISIBLE");
    await db.exec(`alter policy users_read on public.users using(auth.uid()='${admin}' or user_id=auth.uid());
        revoke update(status) on public.applications from authenticated;`);
    await assert.rejects(call(), (e) => e.code === "42501"); checks++;
    await unchanged();
    await db.exec("grant update(status) on public.applications to authenticated");

    // 申請側の強制失敗・0件更新でも、先に更新した物品をロールバック。
    await db.exec(`create function public.mock_failure() returns trigger language plpgsql as
        $$ begin raise exception 'mock application failure'; end; $$;
        create trigger mock_failure before update on public.applications for each row execute function public.mock_failure();`);
    await assert.rejects(call(), /mock application failure/); checks++;
    await unchanged();
    await db.exec(`drop trigger mock_failure on public.applications;
        create or replace function public.mock_failure() returns trigger language plpgsql as $$ begin return null; end; $$;
        create trigger mock_failure before update on public.applications for each row execute function public.mock_failure();`);
    await rejects([], "APPLICATION_COMPLETION_NOT_APPLIED");
    await unchanged();
    await db.exec("drop trigger mock_failure on public.applications");

    // PGliteは単一接続で直列化する。同時送信の結果は確認できるが、実際のロック競合テストではない。
    await db.exec("set role authenticated");
    await q("select set_config('request.jwt.claim.sub',$1,false)", [admin]);
    const simultaneous = await Promise.allSettled(Array.from({ length: 10 }, () => q("select public.complete_lost_item_return(1,10,null)")));
    await db.exec("reset role");
    check(simultaneous.filter((r) => r.status === "fulfilled").length === 1);
    check(simultaneous.filter((r) => r.status === "rejected" && r.reason.message === "ITEM_ALREADY_RETURNED").length === 9);
    check((await q("select status from public.missing_reports where report_id=1"))[0].status === "searching");
    console.log(`PASS: ${checks} local PostgreSQL/WASM checks: INVOKER/grants/RLS, both return paths, bigint, other applications unchanged, validation, rollback, reapply and repeated requests.`);
    console.log("LIMITATION: Auth/RLS are fixtures; PGlite queues one connection. Multi-session lock conflicts and actual Supabase policies need separate staging verification.");
} finally { await db.close(); }
