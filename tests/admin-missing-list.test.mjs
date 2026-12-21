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
    const events = new Map();
    return { textContent: "", open: false, children: [],
        replaceChildren(...children) { this.children = children; }, appendChild(child) { this.children.push(child); },
        addEventListener(name, handler) { events.set(name, handler); }, removeEventListener(name) { events.delete(name); },
        fire(name) { events.get(name)?.({ preventDefault() {} }); },
        showModal() { this.open = true; }, close() { this.open = false; this.fire("close"); }
    };
}
globalThis.document = { createElement: node };
function ui() {
    const list = node(), status = node(), dialog = node(), close = node();
    const fields = Object.fromEntries(["report_id", "item_name", "description", "lost_location", "lost_date", "status"].map(key => [key, node()]));
    dialog.querySelector = selector => fields[selector.match(/data-report-field="(.*?)"/)[1]];
    return { list, status, dialog, close, fields,
        detailText: () => Object.values(fields).map(node => node.textContent),
        openDetail: (index = 0) => list.children[index].children[5].children[0].fire("click"),
        root: { querySelector(selector) { return { "#missing-list": list, "#missing-list-status": status, "#missing-detail-dialog": dialog, "#missing-detail-close": close }[selector] ?? null; } }
    };
}
const sample = { report_id: "11", item_name: "<img src=x onerror=alert(1)>", lost_location: "図書館", lost_date: "2026-12-21T15:30:00Z", status: "searching", user_id: "private-id", email: "private@example.invalid" };
const flush = () => new Promise(resolve => setImmediate(resolve));
test("loading then safe fields, Japan date and both status labels", async () => {
    const screen = ui();
    mountAdminMissingList(screen.root, async () => [sample, { ...sample, report_id: "12", status: "resolved" }]);
    assert.match(screen.status.textContent, /読み込み/); await flush();
    assert.deepEqual(screen.list.children[0].children.slice(0, 5).map(cell => cell.textContent), ["11", sample.item_name, "図書館", "2026/12/22 00:30", "捜索中"]);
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
        screen.openDetail(); assert.equal(screen.dialog.open, true);
        role = null; callback("SIGNED_OUT"); assert.equal(screen.list.children.length, 0); await run();
        assert.equal(calls, 2);
        assert.equal(screen.dialog.open, false); assert.ok(screen.detailText().every(text => text === ""));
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

test("detail buttons reuse cached data and show selected report safely", async () => {
    const screen = ui(); let calls = 0;
    mountAdminMissingList(screen.root, async () => { calls++; return [
        { ...sample, description: "<script>alert(1)</script>\n青色" },
        { ...sample, report_id: "22", item_name: "傘", description: "赤色", status: "resolved" }
    ]; });
    await flush();
    assert.equal(screen.list.children[0].children[5].children[0].textContent, "詳細");
    screen.openDetail(0);
    assert.equal(screen.dialog.open, true);
    assert.deepEqual(screen.detailText(), ["11", sample.item_name, "<script>alert(1)</script>\n青色", "図書館", "2026/12/22 00:30", "捜索中"]);
    screen.openDetail(1);
    assert.equal(screen.fields.report_id.textContent, "22");
    assert.equal(screen.fields.status.textContent, "解決済み");
    assert.equal(calls, 1);
    assert.doesNotMatch(screen.detailText().join(" "), /private-id|private@example/);
});
test("unset detail fields and blank description handled", async () => {
    const screen = ui(); mountAdminMissingList(screen.root, async () => [{ report_id: "3", description: "   " }]);
    await flush(); screen.openDetail();
    assert.equal(screen.fields.description.textContent, "説明は登録されていません。");
    assert.equal(screen.fields.item_name.textContent, "未設定");
    assert.equal(screen.fields.lost_date.textContent, "未設定");
});
for (const event of ["button", "cancel", "close"]) test(`modal ${event} closes and clears detail`, async () => {
    const screen = ui(); mountAdminMissingList(screen.root, async () => [sample]); await flush(); screen.openDetail();
    if (event === "button") screen.close.fire("click");
    else if (event === "cancel") screen.dialog.fire("cancel");
    else screen.dialog.close();
    assert.equal(screen.dialog.open, false); assert.ok(screen.detailText().every(text => text === ""));
    assert.equal(screen.list.children.length, 1);
    screen.openDetail(); assert.equal(screen.dialog.open, true);
});
test("dispose closes modal, clears data, and invalidates retained button", async () => {
    const screen = ui(); const dispose = mountAdminMissingList(screen.root, async () => [sample]);
    await flush(); const button = screen.list.children[0].children[5].children[0]; screen.openDetail(); dispose();
    assert.equal(screen.dialog.open, false); assert.ok(screen.detailText().every(text => text === ""));
    button.fire("click"); assert.equal(screen.dialog.open, false);
    assert.equal(screen.list.children.length, 0);
});
test("HTML modal labels and fields remain inside authenticated template", async () => {
    const page = await readFile(new URL("public/admin/admin-missing.html", repo), "utf8");
    const template = page.match(/<template id="admin-template">([\s\S]*?)<\/template>/)[1];
    assert.match(template, /<dialog id="missing-detail-dialog" aria-labelledby="missing-detail-title">/);
    assert.match(template, /id="missing-detail-close"/);
    for (const key of ["report_id", "item_name", "description", "lost_location", "lost_date", "status"]) assert.match(template, new RegExp(`data-report-field="${key}"`));
    assert.doesNotMatch(template, /data-report-field="(?:email|user_id)"|<form/);
});
