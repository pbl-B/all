import { test } from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import vm from "node:vm";
const repo = new URL("../", import.meta.url);
async function load(path) {
    const code = await readFile(new URL(path, repo));
    return import(`data:text/javascript;base64,${code.toString("base64")}`);
}
const { mountAdminMissingList } = await load("public/js/admin-missing-list.js");
const { createAdminAccess } = await load("public/js/admin-access.js");
function node() {
    return { textContent: "", children: [], replaceChildren(...children) { this.children = children; }, appendChild(child) { this.children.push(child); } };
}
globalThis.document = { createElement: node };
function ui() {
    const list = node(), status = node();
    return { list, status, root: { querySelector(selector) { return selector === "#missing-list" ? list : selector === "#missing-list-status" ? status : null; } } };
}
const sample = { report_id: "11", item_name: "<img src=x onerror=alert(1)>", lost_location: "図書館", lost_date: "2026-12-21T15:30:00Z", status: "searching", user_id: "private-id", email: "private@example.invalid" };
const flush = () => new Promise(resolve => setImmediate(resolve));
test("loading then safe fields, Japan date and both status labels", async () => {
    const screen = ui();
    mountAdminMissingList(screen.root, async () => [sample, { ...sample, report_id: "12", status: "resolved" }]);
    assert.match(screen.status.textContent, /読み込み/); await flush();
    assert.deepEqual(screen.list.children[0].children.map(cell => cell.textContent), ["11", sample.item_name, "図書館", "2026/12/22 00:30", "捜索中"]);
    assert.equal(screen.list.children[1].children[4].textContent, "解決済み");
    assert.doesNotMatch(JSON.stringify(screen.list), /private-id|private@example/);
});
test("null and invalid dates, unknown status handled", async () => {
    const screen = ui(); mountAdminMissingList(screen.root, async () => [{}, { lost_date: "bad", status: "<script>" }]);
    await flush(); assert.equal(screen.list.children[0].children[3].textContent, "未設定");
    assert.equal(screen.list.children[1].children[3].textContent, "日時不明");
    assert.equal(screen.list.children[1].children[4].textContent, "不明");
});
test("zero reports", async () => {
    const screen = ui(); mountAdminMissingList(screen.root, async () => []); await flush();
    assert.equal(screen.list.children.length, 0); assert.match(screen.status.textContent, /ありません/);
});
for (const result of ["error", null, [null]]) test(`failure ${JSON.stringify(result)} clears list and hides error details`, async () => {
    const screen = ui(); mountAdminMissingList(screen.root, async () => { if (result === "error") throw Error("private"); return result; });
    await flush(); assert.equal(screen.list.children.length, 0); assert.match(screen.status.textContent, /取得できません/);
    assert.doesNotMatch(screen.status.textContent, /private/);
});
test("dispose clears loaded results", async () => {
    const screen = ui(); const dispose = mountAdminMissingList(screen.root, async () => [sample]);
    await flush(); dispose(); assert.equal(screen.list.children.length, 0); assert.equal(screen.status.textContent, "");
});
test("late success and error ignored after dispose", async () => {
    for (const fail of [false, true]) {
        const screen = ui(); let resolve, reject;
        const dispose = mountAdminMissingList(screen.root, () => new Promise((r,j) => { resolve = r; reject = j; }));
        dispose(); if (fail) reject(Error("late")); else resolve([sample]); await flush();
        assert.equal(screen.list.children.length, 0); assert.equal(screen.status.textContent, "");
    }
});
test("actual auth adapter gates missing fetch and clears on account change", async () => {
    const source = await readFile(new URL("public/js/admin-auth.js", repo), "utf8");
    for (const initial of [null, "student", "admin"]) {
        const screen = ui(); let role = initial, callback, calls = 0, resolve;
        const timers = new Map(); let next = 0;
        Object.assign(screen.root, { dataset: { adminPage: "missing" }, replaceChildren() {}, querySelectorAll: () => [] });
        const status = node();
        const context = vm.createContext({
            mountAdminMissingList, createAdminAccess,
            mountAdminDashboard: () => assert.fail("wrong page"), mountAdminItemsList: () => assert.fail("wrong page"),
            getMissingReports: () => { calls++; return new Promise(r => { resolve = r; }); },
            getCurrentUser: async () => role ? { id: role } : null,
            getUserProfile: async () => ({ user_id: role, role }),
            supabaseClient: { auth: { onAuthStateChange(handler) { callback = handler; } } },
            document: { createElement: node, getElementById(id) { return { "admin-content": screen.root, "admin-template": { content: { cloneNode: () => ({}) } }, "admin-auth-status": status }[id]; }, addEventListener() {} },
            window: { addEventListener() {} },
            setTimeout(fn) { timers.set(++next, fn); return next; }, clearTimeout(id) { timers.delete(id); }
        });
        vm.runInContext(source.replace(/^import .*;\r?\n/gm, ""), context);
        async function run() { const pending = [...timers.values()]; timers.clear(); pending.forEach(fn => fn()); await flush(); }
        await run(); assert.equal(calls, initial === "admin" ? 1 : 0);
        if (initial !== "admin") { assert.equal(screen.list.children.length, 0); continue; }
        role = "student"; callback("SIGNED_IN"); resolve([sample]); await run();
        assert.equal(screen.list.children.length, 0); assert.equal(screen.status.textContent, ""); assert.equal(calls, 1);
        role = "admin"; callback("SIGNED_IN"); await run(); resolve([sample]); await flush();
        assert.equal(screen.list.children.length, 1);
        role = null; callback("SIGNED_OUT"); assert.equal(screen.list.children.length, 0); await run();
        assert.equal(calls, 2);
    }
});
test("page is inert before auth and navigation connects both ways", async () => {
    const page = await readFile(new URL("public/admin/admin-missing.html", repo), "utf8");
    const top = await readFile(new URL("public/admin/admin.html", repo), "utf8");
    assert.match(page, /<main id="admin-content" data-admin-page="missing" hidden><\/main>/);
    assert.match(page, /<template id="admin-template">/);
    assert.match(page, /src="\.\.\/js\/admin-auth.js"/);
    assert.match(page, /href="admin.html"/); assert.match(top, /href="admin-missing.html"/);
    assert.match(page, /解決済みの登録は取得対象外/);
});
