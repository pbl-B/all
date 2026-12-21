import { test } from "node:test";
import assert from "node:assert/strict";
import { readFile, readdir } from "node:fs/promises";
import vm from "node:vm";
import { createHash } from "node:crypto";
const repo = new URL("../", import.meta.url);
const code = await readFile(new URL("public/js/admin-access.js", repo), "utf8");
const { createAdminAccess } = await import(`data:text/javascript;base64,${Buffer.from(code).toString("base64")}`);
function fixture(options = {}) {
    const screen = { visible: false, content: "", message: "", grants: 0 };
    const access = createAdminAccess({
        getCurrentUser: async () => ({ id: "admin-a" }),
        getUserProfile: async () => ({ user_id: "admin-a", role: "admin" }),
        ...options,
        deny(message) { screen.visible = false; screen.content = ""; screen.message = message; },
        allow() { screen.visible = true; screen.content = "admin data and inputs"; screen.grants++; }
    });
    return { access, screen };
}
test("unauthenticated: no profile query or UI", async () => {
    const { access, screen } = fixture({ getCurrentUser: async () => null,
        getUserProfile: () => { throw Error("must not query"); } });
    await access.check(); assert.equal(screen.visible, false); assert.match(screen.message, /ログイン/);
});
for (const role of ["student", null, "unknown"]) test(`role ${role} denied`, async () => {
    const { access, screen } = fixture({ getUserProfile: async () => ({ user_id: "admin-a", role }) });
    await access.check(); assert.equal(screen.grants, 0);
});
test("admin permitted only after full check", async () => {
    const { access, screen } = fixture(); const pending = access.check();
    assert.equal(screen.visible, false); await pending; assert.equal(screen.visible, true);
});
for (const phase of ["user", "profile", "final"]) test(`error at ${phase} fails closed`, async () => {
    let calls = 0;
    const { access, screen } = fixture({
        getCurrentUser: async () => { calls++; if (phase === "user" || (phase === "final" && calls === 2)) throw Error("secret"); return { id: "admin-a" }; },
        getUserProfile: async () => { if (phase === "profile") throw Error("secret"); return { user_id: "admin-a", role: "admin" }; }
    });
    await access.check(); assert.equal(screen.visible, false); assert.match(screen.message, /失敗/); assert.doesNotMatch(screen.message, /secret/);
});
test("missing or mismatched profile denied", async () => {
    for (const profile of [null, { user_id: "other", role: "admin" }]) {
        const { access, screen } = fixture({ getUserProfile: async () => profile });
        await access.check(); assert.equal(screen.grants, 0);
    }
});
test("identity changes during profile query denied", async () => {
    let calls = 0;
    const { access, screen } = fixture({ getCurrentUser: async () => ({ id: ++calls === 1 ? "admin-a" : "student-b" }) });
    await access.check(); assert.equal(screen.grants, 0);
});
test("logout clears admin data and inputs immediately", async () => {
    const { access, screen } = fixture(); await access.check(); access.invalidate();
    assert.equal(screen.visible, false); assert.equal(screen.content, "");
});
test("admin to student account switch", async () => {
    let student = false;
    const { access, screen } = fixture({
        getCurrentUser: async () => ({ id: student ? "student-b" : "admin-a" }),
        getUserProfile: async () => ({ user_id: student ? "student-b" : "admin-a", role: student ? "student" : "admin" })
    });
    await access.check(); student = true; access.invalidate(); await access.check();
    assert.equal(screen.content, ""); assert.equal(screen.grants, 1);
});
test("stale admin response cannot restore revoked UI", async () => {
    let resolve;
    const { access, screen } = fixture({ getUserProfile: () => new Promise(r => { resolve = r; }) });
    const pending = access.check(); await Promise.resolve(); access.invalidate();
    resolve({ user_id: "admin-a", role: "admin" }); await pending; assert.equal(screen.grants, 0);
});
test("four pages stay inert; other three original bodies unchanged", async () => {
    for (const name of ["admin.html", "admin-items.html", "admin-requests.html", "admin-returned.html"]) {
        const page = await readFile(new URL(`public/admin/${name}`, repo), "utf8");
        const originalBodyHashes = {"admin-returned.html":"c2318a71590cb2004a4cfe0a22d4f41300b5388a874b7963966eee1293b98e6f","admin-items.html":"bda3688376f615d66d503ceeaa4dce8e3adb98cf191902e6281aa409d46ca1be","admin-requests.html":"e56a9eef1e694a0a0773e90729a580476ddf87eef8781f0596524cc1c67e71e4","admin.html":"4195c7187b730b26192acf463e156bbb26dc8a82137fdd8a8d66165f85379a95"};
        const body = page.match(/<template id="admin-template">([\s\S]*?)<\/template>/i)[1];
        if (name !== "admin.html") assert.equal(createHash("sha256").update(body).digest("hex"), originalBodyHashes[name]);
        assert.ok(page.includes(`<template id="admin-template">${body}</template>`));
        assert.match(page, /<main id="admin-content" hidden><\/main>/);
        assert.match(page, /type="module" src="\.\.\/js\/admin-auth.js"/);
        for (const match of page.matchAll(/<script>([\s\S]*?)<\/script>/g)) new vm.Script(`(function(){${match[1]}\n})();`);
    }
});
test("all published data JS match canonical files", async () => {
    for (const name of await readdir(new URL("data-api/js/", repo))) {
        if (!name.endsWith(".js")) continue;
        assert.deepEqual(await readFile(new URL(`data-api/js/${name}`, repo)), await readFile(new URL(`public/js/data/${name}`, repo)));
    }
});
test("actual UI adapter defers scripts, clears DOM, and handles auth events", async () => {
    const source = await readFile(new URL("public/js/admin-auth.js", repo), "utf8");
    let role = "admin", callback, nextTimer = 0, activatedScripts = 0;
    const timers = new Map(), windowEvents = {}, documentEvents = {};
    const root = {
        hidden: true, children: [],
        replaceChildren(...children) { this.children = children; },
        querySelectorAll() {
            return [{ textContent: "/* original UI */", replaceWith() { activatedScripts++; } }];
        }
    };
    const status = { hidden: false, textContent: "checking" };
    const template = { content: { cloneNode() { return { content: "admin UI" }; } } };
    const document = {
        hidden: false,
        getElementById(id) { return { "admin-content": root, "admin-template": template, "admin-auth-status": status }[id]; },
        createElement() { return {}; },
        addEventListener(event, handler) { documentEvents[event] = handler; }
    };
    const context = vm.createContext({
        document,
        window: { addEventListener(event, handler) { windowEvents[event] = handler; } },
        getCurrentUser: async () => role === null ? null : ({ id: role }),
        getUserProfile: async () => ({ user_id: role, role }),
        supabaseClient: { auth: { onAuthStateChange(handler) { callback = handler; } } },
        createAdminAccess,
        mountAdminDashboard: () => () => {},
        getDashboardCounts: () => assert.fail("not part of auth-only test"),
        setTimeout(handler) { const id = ++nextTimer; timers.set(id, handler); return id; },
        clearTimeout(id) { timers.delete(id); }
    });
    vm.runInContext(source.replace(/^import .*;\r?\n/gm, ""), context);
    assert.equal(root.hidden, true); assert.equal(activatedScripts, 0);
    async function flush() {
        const handlers = [...timers.values()]; timers.clear(); handlers.forEach(handler => handler());
        await new Promise(resolve => setImmediate(resolve));
    }
    await flush(); assert.equal(root.hidden, false); assert.equal(activatedScripts, 1);
    role = "student"; callback("SIGNED_IN");
    assert.equal(root.hidden, true); assert.equal(root.children.length, 0);
    await flush(); assert.equal(root.hidden, true); assert.equal(activatedScripts, 1);
    role = "admin"; callback("SIGNED_IN"); await flush();
    assert.equal(root.hidden, false); assert.equal(activatedScripts, 2);
    document.hidden = true; documentEvents.visibilitychange();
    assert.equal(root.hidden, true); assert.equal(root.children.length, 0);
    document.hidden = false; documentEvents.visibilitychange(); await flush();
    assert.equal(root.hidden, false);
    windowEvents.pagehide(); assert.equal(root.hidden, true);
    windowEvents.pageshow(); await flush(); assert.equal(root.hidden, false);
    role = null; callback("SIGNED_OUT"); await flush();
    assert.equal(root.hidden, true); assert.equal(root.children.length, 0);
    assert.match(status.textContent, /ログイン/);
});
