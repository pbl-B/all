// node tests/index.return.test.mjs
// DOM・Auth・completeLostItemReturnを模擬。Supabase・Geminiには接続しない。
import assert from "node:assert/strict";
import fs from "node:fs/promises";
import vm from "node:vm";
const html = await fs.readFile(new URL("../index.html", import.meta.url), "utf8");
const source = html.match(/<script type="module">([\s\S]*?)<\/script>/)[1].replace(/^\s*import .*;$/gm, "");
const elements = {};
for (const match of html.matchAll(/<(\w+)\b[^>]*\bid="([^"]+)"[^>]*>/g)) {
    const [, tag, id] = match;
    elements[id] = { tag, id, live: match[0].includes("aria-live"), value: "", textContent: "", disabled: /\bdisabled\b/.test(match[0]),
        handlers: {}, reportValidity() { return true; },
        addEventListener(type, fn) { this.handlers[type] = fn; },
        replaceChildren() { this.value = ""; } };
}
const forms = [...html.matchAll(/<form\b[^>]*id="([^"]+)"[^>]*>([\s\S]*?)<\/form>/g)].map((match) => {
    const form = elements[match[1]];
    const ids = [...match[2].matchAll(/\bid="([^"]+)"/g)].map((m) => m[1]);
    form.reset = () => { for (const id of ids) if (["input", "textarea", "select"].includes(elements[id].tag)) elements[id].value = ""; };
    return form;
});
const outputs = Object.values(elements).filter((e) =>
    (e.tag === "pre" && e.id !== "connectionResult") ||
    (e.tag === "p" && e.live && !["authStatus", "currentUser", "adminRoleStatus"].includes(e.id)));
const studentId = "00000000-0000-0000-0000-000000000002";
let user = { id: "admin" }, role = "admin", authCallback;
let confirmed = true, failure = null, delayed = null, onConfirm;
const calls = [], confirmations = [];
function switchUser(next, nextRole = "student") { user = next; role = nextRole; authCallback("SIGNED_IN", next ? { user: next } : null); }
await vm.runInNewContext(`(async()=>{${source}})()`, {
    document: { getElementById: (id) => elements[id], querySelectorAll: (selector) => selector === "form" ? forms : outputs },
    Option: function() {}, TextEncoder, Response,
    window: { confirm: (message) => { confirmations.push(message); onConfirm?.(); return confirmed; } },
    getCurrentUser: async () => user,
    getUserProfile: async () => user ? { user_id: user.id, role } : null,
    completeLostItemReturn: async (...args) => {
        calls.push(args);
        if (delayed) await delayed;
        if (failure) throw failure;
        return { item_id: args[0], status: "returned", returned_at: "2026-12-14T03:00:00Z", returned_to: studentId,
            application_id: args[1].applicationId, application_status: args[1].applicationId ? "completed" : null,
            secret: "do-not-display" };
    },
    getLostItems: async () => [{ item_id: "1", item_name: "既存の一覧" }],
    getApplications: async () => [],
    getDashboardCounts: async () => ({ stored: 1, applications: 2, missingReports: 3, returned: 4 }),
    signOut: async () => switchUser(null),
    supabaseClient: { auth: { onAuthStateChange: (fn) => { authCallback = fn; } } },
    fetch: () => { throw new Error("実通信は禁止"); },
});
const click = (id) => elements[id].handlers.click();
const submit = () => elements.completeReturnForm.handlers.submit({ preventDefault() {} });
function fill(application = "10", recipient = "") {
    elements.returnItemId.value = " 1 "; elements.returnApplicationId.value = application; elements.returnRecipientId.value = recipient;
}
function cleared() {
    for (const id of ["returnItemId", "returnApplicationId", "returnRecipientId"]) assert.equal(elements[id].value, "");
    assert.equal(elements.completeReturnResult.textContent, "");
    assert.equal(elements.completeReturnStatus.textContent, "");
    assert.equal(elements.completeReturnButton.disabled, true);
}
assert.equal(elements.completeReturnButton.disabled, true);
await click("checkAdminRoleButton"); assert.equal(elements.completeReturnButton.disabled, false);
fill(); await submit();
assert.deepEqual(JSON.parse(JSON.stringify(calls[0])), ["1", { applicationId: "10", recipientUserId: null }]);
assert.match(confirmations[0], /実データ変更/); assert.match(confirmations[0], /対面で本人確認/); assert.match(confirmations[0], /申請ID: 10/);
assert.equal(elements.completeReturnStatus.textContent, "返却完了成功");
assert.equal(JSON.parse(elements.completeReturnResult.textContent).application_status, "completed");
assert.doesNotMatch(elements.completeReturnResult.textContent, /do-not-display/);
fill("", studentId); await submit();
assert.deepEqual(JSON.parse(JSON.stringify(calls[1])), ["1", { applicationId: null, recipientUserId: studentId }]);
assert.match(confirmations[1], /申請なし/); assert.equal(JSON.parse(elements.completeReturnResult.textContent).application_id, null);

confirmed = false; fill(); const beforeCancel = calls.length; await submit();
assert.equal(calls.length, beforeCancel); assert.match(elements.completeReturnStatus.textContent, /キャンセル/);
confirmed = true;
const beforeInvalid = calls.length, beforeInvalidConfirm = confirmations.length;
fill("", ""); await submit(); assert.match(elements.completeReturnStatus.textContent, /UUIDが必須/);
fill("", "bad-uuid"); await click("checkAdminRoleButton"); await submit();
assert.equal(calls.length, beforeInvalid); assert.equal(confirmations.length, beforeInvalidConfirm);

switchUser({ id: "student" }); await click("checkAdminRoleButton");
assert.equal(elements.completeReturnButton.disabled, true);
fill(); await submit(); assert.equal(calls.length, beforeInvalid); assert.match(elements.completeReturnStatus.textContent, /管理者権限/);
switchUser(null); fill(); await submit(); assert.equal(calls.length, beforeInvalid);

switchUser({ id: "admin" }, "admin"); await click("checkAdminRoleButton");
fill(); failure = { code: "PT409", message: "ITEM_ALREADY_RETURNED" }; await submit();
assert.match(elements.completeReturnStatus.textContent, /すでに返却済み/); assert.equal(elements.completeReturnResult.textContent, "");
await click("checkAdminRoleButton"); fill(); failure = new Error("private@example.test secret-token"); await submit();
assert.match(elements.completeReturnStatus.textContent, /返却完了失敗/);
assert.doesNotMatch(elements.completeReturnStatus.textContent, /private@|secret-token/); failure = null;

// ダイアログの間にアカウントが変わったら実行しない。
await click("checkAdminRoleButton"); fill(); const beforeSwitch = calls.length;
onConfirm = () => switchUser({ id: "student" }); await submit(); onConfirm = null;
assert.equal(calls.length, beforeSwitch); cleared();

// 処理中の連打を防ぎ、ログアウト後に結果を復活させない。
switchUser({ id: "admin" }, "admin"); await click("checkAdminRoleButton"); fill();
let resolve; delayed = new Promise((done) => { resolve = done; });
const running = submit(); await new Promise((done) => setTimeout(done, 0));
assert.equal(elements.completeReturnButton.disabled, true); const beforeDuplicate = calls.length;
await submit(); assert.equal(calls.length, beforeDuplicate);
await click("signOutButton"); cleared(); resolve(); await running; cleared(); delayed = null;

// 既存の管理者テストや通常操作も継続できる。
switchUser({ id: "admin" }, "admin"); await click("checkAdminRoleButton");
await click("adminApplicationsButton"); assert.equal(elements.adminApplicationsResult.textContent, "受け取り申請はありません");
await click("dashboardCountsButton"); assert.match(elements.dashboardCountsResult.textContent, /返却済み: 4件/);
assert.equal(elements.completeReturnButton.disabled, false);
await click("getItemsButton"); assert.match(elements.result.textContent, /既存の一覧/);
fill(); await submit(); await click("signOutButton"); cleared();
console.log("PASS: admin/student/anonymous, both input cases, confirmation/cancel, validation, safe errors, duplicate prevention, account switch/logout and late results; existing admin/list controls. No real calls.");
