import { test } from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import vm from "node:vm";
const repo = new URL("../", import.meta.url);
async function load(path) {
    const code = await readFile(new URL(path, repo));
    return import(`data:text/javascript;base64,${code.toString("base64")}`);
}
const { mountAdminDashboard } = await load("public/js/admin-dashboard.js");
const { createAdminAccess } = await load("public/js/admin-access.js");
const keys = ["stored", "applications", "returned", "missingReports"];
function ui() {
    const counters = Object.fromEntries(keys.map(key => [key, { textContent: "" }]));
    const status = { textContent: "" };
    const panel = { querySelector(selector) {
        if (selector === "[data-dashboard-status]") return status;
        return counters[selector.match(/data-count="(.*?)"/)[1]];
    } };
    return { counters, status, root: { querySelector: () => panel } };
}
const flush = () => new Promise(resolve => setImmediate(resolve));
test("loading then correct counts", async () => {
    const screen = ui(); let resolve;
    mountAdminDashboard(screen.root, () => new Promise(r => { resolve = r; }));
    assert.match(screen.status.textContent, /読み込み/);
    assert.ok(keys.every(key => screen.counters[key].textContent === "—"));
    resolve({ stored: 4, applications: 3, returned: 2, missingReports: 1 });
    await flush();
    assert.deepEqual(keys.map(key => screen.counters[key].textContent), ["4件", "3件", "2件", "1件"]);
    assert.equal(screen.status.textContent, "");
});
test("zero counts are valid", async () => {
    const screen = ui(); mountAdminDashboard(screen.root, async () => Object.fromEntries(keys.map(key => [key, 0])));
    await flush(); assert.ok(keys.every(key => screen.counters[key].textContent === "0件"));
});
for (const invalid of [null, {}, { stored: -1 }, { stored: "4" }]) test(`invalid data ${JSON.stringify(invalid)} shows no counts`, async () => {
    const screen = ui(); mountAdminDashboard(screen.root, async () => invalid);
    await flush(); assert.match(screen.status.textContent, /取得できません/);
    assert.ok(keys.every(key => screen.counters[key].textContent === "—"));
});
test("network error does not expose details", async () => {
    const screen = ui(); mountAdminDashboard(screen.root, async () => { throw Error("private data"); });
    await flush(); assert.match(screen.status.textContent, /取得できません/);
    assert.doesNotMatch(screen.status.textContent, /private/);
});
test("dispose clears counts and ignores late response and errors", async () => {
    for (const fail of [false, true]) {
        const screen = ui(); let resolve, reject;
        const dispose = mountAdminDashboard(screen.root, () => new Promise((r, j) => { resolve = r; reject = j; }));
        dispose();
        if (fail) reject(Error("late")); else resolve(Object.fromEntries(keys.map(key => [key, 8])));
        await flush(); assert.ok(keys.every(key => screen.counters[key].textContent === ""));
        assert.equal(screen.status.textContent, "");
    }
});
test("other admin screens never fetch counts", () => {
    mountAdminDashboard({ querySelector: () => null }, () => assert.fail("unexpected fetch"));
});
test("real auth adapter gates fetch and disposes on account change", async () => {
    const source = await readFile(new URL("public/js/admin-auth.js", repo), "utf8");
    for (const initialRole of [null, "student", "admin"]) {
        let role = initialRole, callback, calls = 0, resolveOld;
        const screen = ui(); const timers = new Map(); let timerId = 0;
        const status = { textContent: "" };
        Object.assign(screen.root, { hidden: true, replaceChildren() {}, querySelectorAll: () => [] });
        const context = vm.createContext({
            mountAdminDashboard, createAdminAccess,
            getDashboardCounts() { calls++; return new Promise(r => { resolveOld = r; }); },
            getCurrentUser: async () => role ? { id: role } : null,
            getUserProfile: async () => ({ user_id: role, role }),
            supabaseClient: { auth: { onAuthStateChange(handler) { callback = handler; } } },
            document: { getElementById(id) { return { "admin-content": screen.root, "admin-template": { content: { cloneNode() { return {}; } } }, "admin-auth-status": status }[id]; }, addEventListener() {} },
            window: { addEventListener() {} },
            setTimeout(handler) { timers.set(++timerId, handler); return timerId; }, clearTimeout(id) { timers.delete(id); }
        });
        vm.runInContext(source.replace(/^import .*;\r?\n/gm, ""), context);
        async function runTimers() { const handlers = [...timers.values()]; timers.clear(); handlers.forEach(fn => fn()); await flush(); }
        await runTimers(); assert.equal(calls, initialRole === "admin" ? 1 : 0);
        if (initialRole !== "admin") continue;
        role = "student"; callback("SIGNED_IN");
        assert.ok(keys.every(key => screen.counters[key].textContent === ""));
        resolveOld(Object.fromEntries(keys.map(key => [key, 99]))); await runTimers();
        assert.equal(calls, 1); assert.ok(keys.every(key => screen.counters[key].textContent === ""));
        role = "admin"; callback("SIGNED_IN"); await runTimers(); assert.equal(calls, 2);
        resolveOld(Object.fromEntries(keys.map(key => [key, 0]))); await flush();
        assert.equal(screen.counters.stored.textContent, "0件");
        role = null; callback("SIGNED_OUT"); await runTimers();
        assert.ok(keys.every(key => screen.counters[key].textContent === ""));
    }
});
