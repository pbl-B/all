// node tests/index.auth-view.test.mjs
// index.htmlの画面ロジックだけを実行。DOM・Auth・データ取得・AI通信はすべて模擬。
import assert from "node:assert/strict";
import fs from "node:fs/promises";
import vm from "node:vm";

const html = await fs.readFile(new URL("../index.html", import.meta.url), "utf8");
const source = html.match(/<script type="module">([\s\S]*?)<\/script>/)[1].replace(/^\s*import .*;$/gm, "");
const elements = {};
for (const match of html.matchAll(/<(\w+)\b[^>]*\bid="([^"]+)"[^>]*>/g)) {
  const [, tag, id] = match;
  elements[id] = {
    tag, id, live: match[0].includes("aria-live"), value: "", textContent: "",
    disabled: /\bdisabled\b/.test(match[0]), children: [], handlers: {},
    addEventListener(type, callback) { this.handlers[type] = callback; },
    reportValidity() { return true; },
    replaceChildren(...children) { this.children = children; this.value = children[0]?.value ?? ""; },
  };
}
const forms = [...html.matchAll(/<form\b[^>]*id="([^"]+)"[^>]*>([\s\S]*?)<\/form>/g)].map((match) => {
  const form = elements[match[1]];
  const ids = [...match[2].matchAll(/\bid="([^"]+)"/g)].map((m) => m[1]);
  form.reset = () => {
    for (const id of ids) if (["input", "textarea", "select"].includes(elements[id].tag)) elements[id].value = "";
  };
  return form;
});
const outputs = Object.values(elements).filter((element) =>
  (element.tag === "pre" && element.id !== "connectionResult") ||
  (element.tag === "p" && element.live && !["authStatus", "currentUser", "adminRoleStatus"].includes(element.id)));
const userA = { id: "A", email: "a@example.test" };
const userB = { id: "B", email: "b@example.test" };
let user = userA;
let authCallback;
let logoutFailure = false;
let pendingLost;
let pendingApplications;
let pendingAdmin;
let pendingAI;
let admin = false;
let aiCalls = 0;
const calls = [];
function changeUser(next) { user = next; authCallback("SIGNED_IN", next ? { user: next } : null); }
const lost = [{ item_id: "i1", item_name: "テスト傘", description: "青色", status: "stored", found_location: "教室", found_date: "2026-12-12T12:00:00+09:00" }];
const reports = [{ report_id: "r1", item_name: "テスト紛失物", description: "青色", status: "searching", lost_location: "教室", lost_date: "2026-12-12T11:00:00+09:00" }];
const context = {
  document: {
    getElementById: (id) => elements[id],
    querySelectorAll: (selector) => selector === "form" ? forms : outputs,
  },
  Option: function(text, value) { this.text = text; this.value = value; },
  TextEncoder, Response,
  getCurrentUser: async () => user,
  getUserProfile: async () => user ? { user_id: user.id, role: admin ? "admin" : "student" } : null,
  signIn: async (email) => { changeUser(email === userB.email ? userB : userA); return { user }; },
  signOut: async () => {
    if (logoutFailure) throw new Error("模擬ログアウト失敗");
    changeUser(null);
  },
  getLostItems: async () => { calls.push("lost"); return pendingLost ?? lost; },
  getMissingReports: async () => { calls.push("missing"); return reports; },
  getMyApplications: async () => pendingApplications ?? [{ application_id: user.id, message: `${user.id}の申請内容` }],
  getApplications: async () => pendingAdmin ?? [{ application_id: "admin-result", message: "管理者の申請一覧" }],
  getDashboardCounts: async () => ({ stored: 1, applications: 2, missingReports: 3, returned: 4 }),
  supabaseClient: {
    auth: { onAuthStateChange: (callback) => { authCallback = callback; return { data: { subscription: { unsubscribe() {} } } }; } },
    functions: { invoke: async () => { aiCalls++; return pendingAI ?? { data: { match_level: "high", reason: "特徴が一致" }, error: null }; } },
  },
  fetch: () => { throw new Error("実通信は禁止"); },
};
const state = await vm.runInNewContext(`(async()=>{${source}; return {
  snapshot: () => ({ currentUser, lost: dbAiLostCandidates.length, missing: dbAiMissingCandidates.length, owner: dbAiOwner })
};})()`, context);
const click = (id) => elements[id].handlers.click();
const submit = (id) => elements[id].handlers.submit({ preventDefault() {} });
const tick = () => new Promise((resolve) => setTimeout(resolve, 0));
const deferred = () => { let resolve, reject; const promise = new Promise((r, j) => { resolve = r; reject = j; }); return { promise, resolve, reject }; };
function assertCleared() {
  for (const output of outputs) assert.equal(output.textContent, "", output.id);
  assert.equal(state.snapshot().lost, 0);
  assert.equal(state.snapshot().missing, 0);
  assert.equal(state.snapshot().owner, null);
  assert.equal(elements.loadAiCandidatesButton.disabled, true);
}

// 通常の取得・権限確認・AI結果表示。
await click("getItemsButton"); assert.match(elements.result.textContent, /テスト傘/);
await click("getMissingReportsButton"); assert.match(elements.missingReportsResult.textContent, /テスト紛失物/);
await click("getMyApplicationsButton"); assert.match(elements.myApplicationsResult.textContent, /Aの申請内容/);
admin = true;
await click("checkAdminRoleButton");
await click("adminApplicationsButton"); assert.match(elements.adminApplicationsResult.textContent, /admin-result/);
await click("dashboardCountsButton"); assert.match(elements.dashboardCountsResult.textContent, /返却済み: 4件/);
await click("loadAiCandidatesButton"); assert.equal(state.snapshot().lost, 1);
elements.dbAiLostItem.value = "0"; elements.dbAiMissingReport.value = "0";
await submit("dbAiMatchForm"); assert.match(elements.dbAiMatchResult.textContent, /一致度: high/);
assert.equal(aiCalls, 1);
for (const output of outputs) output.textContent = "前のユーザーの詳細・結果";
elements.applicationMessage.value = "前のユーザーの入力";
elements.email.value = userA.email; elements.password.value = "dummy-password";
await click("signOutButton");
assertCleared(); assert.equal(elements.applicationMessage.value, "");
assert.equal(elements.email.value, ""); assert.equal(elements.password.value, "");
assert.equal(state.snapshot().currentUser, null);
assert.equal(elements.authStatus.textContent, "ログアウトしました");

// 別アカウントでログイン／ログアウトを挟まないアカウント変更。
elements.email.value = userB.email;
await click("signInButton"); assertCleared();
await click("getMyApplicationsButton"); assert.match(elements.myApplicationsResult.textContent, /Bの申請内容/);
changeUser(userA); assertCleared();
// 同じユーザーのトークン更新では結果を消さない。
await click("getMyApplicationsButton"); authCallback("TOKEN_REFRESHED", { user: userA });
assert.match(elements.myApplicationsResult.textContent, /Aの申請内容/);

// ログアウト失敗: セッションも結果も保持し、エラー表示とボタン復帰。
logoutFailure = true;
await click("signOutButton");
assert.equal(state.snapshot().currentUser.id, "A");
assert.match(elements.myApplicationsResult.textContent, /Aの申請内容/);
assert.match(elements.authStatus.textContent, /ログアウトに失敗/);
assert.equal(elements.signOutButton.disabled, false);
logoutFailure = false;

// 取得中にログアウト: 古い成功結果もエラーも表示を復活させない。
const delayedLost = deferred(); pendingLost = delayedLost.promise;
const reading = click("getItemsButton"); await tick();
await click("signOutButton"); delayedLost.resolve(lost); await reading; assertCleared(); pendingLost = null;
changeUser(userA);
const delayedApplications = deferred(); pendingApplications = delayedApplications.promise;
const readingApplications = click("getMyApplicationsButton"); await tick();
changeUser(userB); delayedApplications.reject(new Error("Aの古いエラー")); await readingApplications;
assertCleared(); pendingApplications = null;

// 管理者の取得途中の切り替えでも、結果・権限を復活させない。
changeUser(userA); await click("checkAdminRoleButton");
const delayedAdmin = deferred(); pendingAdmin = delayedAdmin.promise;
const readingAdmin = click("adminApplicationsButton"); await tick();
changeUser(userB); delayedAdmin.resolve([{ application_id: "old-admin" }]); await readingAdmin;
assertCleared(); assert.equal(elements.adminApplicationsButton.disabled, true); pendingAdmin = null;

// AI呼び出し中のログアウト: 遅れて返る結果を表示しない（通信自体は模擬）。
changeUser(userA); await click("checkAdminRoleButton"); await click("loadAiCandidatesButton");
elements.dbAiLostItem.value = "0"; elements.dbAiMissingReport.value = "0";
const delayedAI = deferred(); pendingAI = delayedAI.promise;
const matching = submit("dbAiMatchForm"); await tick();
await click("signOutButton"); delayedAI.resolve({ data: { match_level: "high", reason: "古いAI結果" }, error: null });
await matching; assertCleared(); pendingAI = null;
// 操作を再開できること。
changeUser(userB); await click("getMyApplicationsButton");
assert.match(elements.myApplicationsResult.textContent, /Bの申請内容/);
console.log("PASS: normal lists/admin/AI, logout clearing all outputs/forms/caches, account switch, token refresh, logout failure, late success/error/admin/AI results, subsequent operations. No real network calls.");
