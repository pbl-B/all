// Node.js 22.13以降: node supabase/functions/match-items/index.test.mjs
// fetchとDenoを置き換えるため、Supabase・Geminiへの実通信は発生しない。
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { stripTypeScriptTypes } from "node:module";
import vm from "node:vm";

const source = stripTypeScriptTypes(await readFile(new URL("./index.ts", import.meta.url), "utf8"), { mode: "transform" });
const token = "test.jwt.signature";
const publicKey = "sb_publishable_test";
const input = {
  lost_item: { item_name: "傘", description: "青", found_location: "教室", found_date: "2026-12-09T12:00:00+09:00" },
  missing_report: { item_name: "傘", description: "青", lost_location: "教室", lost_date: "2026-12-09T11:00:00+09:00" },
};
const json = (body, status = 200) => new Response(JSON.stringify(body), { status });

async function run(options = {}) {
  const calls = [];
  const logs = [];
  let handler;
  const env = {
    SUPABASE_URL: "https://supabase.example",
    SUPABASE_PUBLISHABLE_KEYS: JSON.stringify({ default: publicKey }),
    GEMINI_MATCHING_ENABLED: options.disabled ? "false" : "true",
    GEMINI_API_KEY: "test-gemini-secret",
  };
  const context = {
    Request, Response, URL, TextDecoder, Uint8Array, AbortSignal,
    console: { error: (line) => logs.push(line) },
    Deno: { env: { get: (key) => env[key] }, serve: (fn) => { handler = fn; } },
    fetch: async (url, init) => {
      const parsed = new URL(url);
      calls.push(parsed.pathname);
      if (parsed.hostname === "supabase.example") {
        assert.equal(init.headers.Authorization, `Bearer ${token}`);
        assert.equal(init.headers.apikey, publicKey);
        if (parsed.pathname === "/auth/v1/user") {
          if (options.authThrow) throw new Error("secret-auth-details");
          if (options.authStatus) return json({ secret: token }, options.authStatus);
          return json({ id: options.quotaUser ?? "verified-user", is_anonymous: false, user_metadata: { role: "admin" } });
        }
        if (parsed.pathname === "/rest/v1/rpc/consume_ai_matching_attempt") {
          assert.equal(init.method, "POST");
          assert.equal(init.body, "{}");
          assert.equal(init.headers["Content-Profile"], "public");
          if (options.quotaThrow) throw new Error("secret-quota-details");
          if (options.quotaStatus) return json({ secret: token }, options.quotaStatus);
          if (options.quotaBadJson) return new Response("invalid-json");
          const result = options.quota ? await options.quota.reserve(options.quotaUser ?? "verified-user")
            : options.quotaResult ?? { allowed: true, code: "ALLOWED" };
          return json(result);
        }
        assert.equal(parsed.pathname, "/rest/v1/users");
        assert.equal(parsed.searchParams.get("user_id"), `eq.${options.quotaUser ?? "verified-user"}`);
        assert.equal(parsed.searchParams.get("select"), "role");
        assert.equal(init.headers["Accept-Profile"], "public");
        if (options.roleThrow) throw new Error("secret-role-details");
        if (options.roleStatus) return json({ secret: token }, options.roleStatus);
        if (options.badJson) return new Response("not-json");
        return json(options.profiles ?? [{ role: "admin" }]);
      }
      // Geminiも完全に模擬する。想定外の通信先はテスト失敗にする。
      assert.equal(parsed.hostname, "generativelanguage.googleapis.com");
      if (options.geminiThrow) throw new Error("secret-gemini-details");
      if (options.geminiStatus) return json({}, options.geminiStatus);
      return json({ candidates: [{ finishReason: "STOP", content: { parts: [{ text: JSON.stringify({ match_level: "high", reason: "特徴が一致" }) }] } }] });
    },
  };
  vm.runInNewContext(source, context);
  const headers = { "Content-Type": "application/json" };
  if (!options.noLogin) headers.Authorization = `Bearer ${token}`;
  const response = await handler(new Request("https://function.example/match-items", {
    method: "POST", headers, body: JSON.stringify(options.body ?? input),
  }));
  const body = await response.json();
  assert.equal(response.status, options.expected ?? 200);
  const geminiCalls = calls.filter((path) => path.includes(":generateContent"));
  assert.equal(geminiCalls.length, options.expectedGemini ?? 0);
  assert.doesNotMatch(JSON.stringify({ body, logs }), /test\.jwt\.signature|sb_publishable_test|test-gemini-secret|secret-auth-details|secret-role-details|secret-quota-details|secret-gemini-details/);
  return { body, calls };
}

const anonymous = await run({ noLogin: true, expected: 401 });
assert.equal(anonymous.calls.length, 0);
const student = await run({ profiles: [{ role: "student" }], expected: 403 });
assert.equal(student.body.error, "FORBIDDEN");
await run({ profiles: [], expected: 403 });
await run({ profiles: [{ role: "unknown" }], expected: 403 });
await run({ profiles: [{ role: null }], expected: 503 });
await run({ profiles: [{ role: "admin" }, { role: "admin" }], expected: 503 });
await run({ badJson: true, expected: 503 });
await run({ authStatus: 401, expected: 401 });
await run({ authThrow: true, expected: 503 });
await run({ roleStatus: 401, expected: 401 });
await run({ roleStatus: 403, expected: 403 });
await run({ roleStatus: 500, expected: 503 });
await run({ roleThrow: true, expected: 503 });
// 本文やユーザーメタデータにadminを指定してもDBのstudentを上書きできない。
await run({ profiles: [{ role: "student" }], body: { ...input, role: "admin", user_id: "other-user" }, expected: 403 });
const disabled = await run({ disabled: true, expected: 503 });
assert.equal(disabled.body.error, "AI_DISABLED");
const admin = await run({ expectedGemini: 1 });
assert.equal(admin.body.match_level, "high");
assert.equal(admin.body.reason, "特徴が一致");
assert.deepEqual(admin.calls.slice(0, 2), ["/auth/v1/user", "/rest/v1/users"]);
assert.equal(admin.calls[2], "/rest/v1/rpc/consume_ai_matching_attempt");
assert.equal(disabled.calls.includes("/rest/v1/rpc/consume_ai_matching_attempt"), false);
assert.equal(student.calls.includes("/rest/v1/rpc/consume_ai_matching_attempt"), false);

await run({ quotaThrow: true, expected: 503 });
await run({ quotaStatus: 500, expected: 503 });
await run({ quotaStatus: 401, expected: 401 });
await run({ quotaStatus: 403, expected: 403 });
await run({ quotaBadJson: true, expected: 503 });
await run({ quotaResult: { allowed: true, code: "UNKNOWN" }, expected: 503 });
await run({ quotaResult: { allowed: false, code: "UNKNOWN" }, expected: 503 });
const invalid = await run({ body: {}, expected: 400 });
assert.equal(invalid.calls.includes("/rest/v1/rpc/consume_ai_matching_attempt"), false);

// SQLのトランザクションロックと日付別カウンタを模擬する。
// 実PostgreSQLのロック・権限設定の検証ではない（SQL適用後に別途確認が必要）。
function quotaModel() {
  const days = new Map();
  let tail = Promise.resolve();
  let now = "2026-12-12T03:00:00Z";
  return {
    setTime(value) { now = value; },
    counts() { return days; },
    reserve(user) {
      const task = tail.then(async () => {
        await Promise.resolve();
        const day = new Date(Date.parse(now) + 9 * 60 * 60 * 1000).toISOString().slice(0, 10);
        const state = days.get(day) ?? { total: 0, users: new Map() };
        days.set(day, state);
        const count = state.users.get(user) ?? 0;
        if (count >= 20) return { allowed: false, code: "USER_DAILY_LIMIT" };
        if (state.total >= 100) return { allowed: false, code: "APP_DAILY_LIMIT" };
        state.total++;
        state.users.set(user, count + 1);
        return { allowed: true, code: "ALLOWED" };
      });
      tail = task.catch(() => {});
      return task;
    },
  };
}

const personal = quotaModel();
for (let i = 0; i < 20; i++) await run({ quota: personal, expectedGemini: 1 });
const twentyFirst = await run({ quota: personal, expected: 429 });
assert.equal(twentyFirst.body.error, "AI_DAILY_LIMIT");

const global = quotaModel();
for (let i = 0; i < 100; i++) await run({ quota: global, quotaUser: `admin-${Math.floor(i / 20)}`, expectedGemini: 1 });
await run({ quota: global, quotaUser: "sixth-admin", expected: 429 });
assert.equal(global.counts().get("2026-12-12").total, 100);

// 同時呼び出しはEdgeの応答をまとめて評価するため、runの期待値を各予約結果から設定する。
async function concurrentTest(userFor, count, expectedAllowed) {
  const quota = quotaModel();
  const results = await Promise.all(Array.from({ length: count }, async (_, i) => {
    let allowed;
    const proxy = { async reserve(user) { const r = await quota.reserve(user); allowed = r.allowed; return r; } };
    // Edge全体を通す。成功・拒否の順序は並列実行順に依存する。
    const options = { quota: proxy, quotaUser: userFor(i) };
    Object.defineProperty(options, "expected", { get: () => allowed ? 200 : 429 });
    Object.defineProperty(options, "expectedGemini", { get: () => allowed ? 1 : 0 });
    return run(options);
  }));
  assert.equal(results.filter((r) => r.body.match_level === "high").length, expectedAllowed);
  const state = quota.counts().get("2026-12-12");
  assert.equal(state.total, expectedAllowed);
  assert.ok([...state.users.values()].every((n) => n <= 20));
}
await concurrentTest(() => "same-admin", 30, 20);
await concurrentTest((i) => `admin-${i % 10}`, 150, 100);

const midnight = quotaModel();
midnight.setTime("2026-12-12T14:59:59Z");
for (let i = 0; i < 20; i++) await run({ quota: midnight, expectedGemini: 1 });
await run({ quota: midnight, expected: 429 });
midnight.setTime("2026-12-12T15:00:00Z");
await run({ quota: midnight, expectedGemini: 1 });
assert.equal(midnight.counts().get("2026-12-13").total, 1);

const failures = quotaModel();
await run({ quota: failures, geminiThrow: true, expected: 504, expectedGemini: 1 });
await run({ quota: failures, geminiStatus: 500, expected: 502, expectedGemini: 1 });
assert.equal(failures.counts().get("2026-12-12").total, 2);
console.log("PASS: auth/roles, RPC failures, 20/100 limits, parallel requests, JST midnight, failed-AI consumption; all network calls mocked. PostgreSQL not executed.");
