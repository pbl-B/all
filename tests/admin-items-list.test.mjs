import { test } from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import vm from "node:vm";

const editorCode = await readFile(new URL("../public/js/admin-item-editor.js", import.meta.url));
const editorUrl = `data:text/javascript;base64,${editorCode.toString("base64")}`;
const sourceModule = await readFile(new URL("../public/js/admin-items-list.js", import.meta.url));
const { mountAdminItemsList } = await import(`data:text/javascript;base64,${Buffer.from(sourceModule.toString().replace("./admin-item-editor.js", editorUrl)).toString("base64")}`);
const accessModule = await readFile(new URL("../public/js/admin-access.js", import.meta.url));
const { createAdminAccess } = await import(`data:text/javascript;base64,${accessModule.toString("base64")}`);

function node() {
    return {
        textContent: "",
        addEventListener() {},
        children: [],
        replaceChildren(...children) { this.children = children; },
        appendChild(child) { this.children.push(child); }
    };
}

function screen() {
    const list = node();
    const status = node();
    const root = {
        querySelector(selector) {
            return selector === "#item-list" ? list : selector === "#item-list-status" ? status : null;
        }
    };
    return { list, status, root };
}

globalThis.document = { createElement: node };
const flush = () => new Promise(resolve => setImmediate(resolve));

test("renders database item_id and fields as text", async () => {
    const ui = screen();
    const item = {
        item_id: 731,
        item_name: "<img src=x onerror=alert(1)>",
        found_location: "図書館",
        found_date: "2026-11-21T01:30:00+00:00"
    };
    let calls = 0;
    mountAdminItemsList(ui.root, async () => { calls++; return [item]; });
    assert.match(ui.status.textContent, /読み込み中/);
    await flush();
    assert.equal(calls, 1);
    assert.deepEqual(ui.list.children[0].children.slice(0, 4).map(cell => cell.textContent), [
        "731", "<img src=x onerror=alert(1)>", "図書館", "2026/11/21 10:30"
    ]);
    assert.equal(ui.status.textContent, "");
});

test("null and invalid dates are safely displayed", async () => {
    const ui = screen();
    mountAdminItemsList(ui.root, async () => [
        { item_id: 1, item_name: "未設定", found_date: null },
        { item_id: 2, item_name: "不正値", found_date: "not-a-date" }
    ]);
    await flush();
    assert.equal(ui.list.children[0].children[3].textContent, "");
    assert.equal(ui.list.children[1].children[3].textContent, "not-a-date");
});

test("zero items show the empty state", async () => {
    const ui = screen();
    mountAdminItemsList(ui.root, async () => []);
    await flush();
    assert.equal(ui.list.children.length, 0);
    assert.equal(ui.status.textContent, "現在保管中の落とし物はありません");
});

test("request errors show an explicit generic message", async () => {
    const ui = screen();
    mountAdminItemsList(ui.root, async () => { throw new Error("private detail"); });
    await flush();
    assert.equal(ui.list.children.length, 0);
    assert.match(ui.status.textContent, /取得できませんでした/);
    assert.doesNotMatch(ui.status.textContent, /private detail/);
});

test("dispose clears the list and ignores a late response", async () => {
    const ui = screen();
    let resolve;
    const dispose = mountAdminItemsList(ui.root, () => new Promise(done => { resolve = done; }));
    dispose();
    resolve([{ item_id: 731, item_name: "遅延データ" }]);
    await flush();
    assert.equal(ui.list.children.length, 0);
    assert.equal(ui.status.textContent, "");
});

test("auth adapter fetches items only for an authorized admin and disposes on logout", async () => {
    const editorCode = await readFile(new URL("../public/js/admin-item-editor.js", import.meta.url));
const editorUrl = `data:text/javascript;base64,${editorCode.toString("base64")}`;
const source = await readFile(new URL("../public/js/admin-auth.js", import.meta.url), "utf8");
    const page = await readFile(new URL("../public/admin/admin-items.html", import.meta.url), "utf8");
    assert.match(page, /data-admin-page="items"/);
    assert.doesNotMatch(page, /黒色の財布|2026\/11\/20|itemList\.appendChild/);
    assert.match(page, /id="open-form"[^>]*disabled/);
    assert.doesNotMatch(page, /<script>/);
    for (const initialRole of [null, "student", "admin"]) {
        let role = initialRole, callback, fetches = 0, disposed = 0;
        const timers = new Map();
        let timerId = 0;
        const root = {
            dataset: { adminPage: "items" },
            hidden: true,
            children: [],
            replaceChildren(...children) { this.children = children; },
            querySelectorAll() { return []; }
        };
        const template = { content: { cloneNode() { return {}; } } };
        const status = { hidden: false, textContent: "" };
        const context = vm.createContext({
            createAdminAccess,
            mountAdminDashboard: () => assert.fail("items screen must not mount dashboard"),
            mountAdminItemsList: (mountedRoot, getItems) => {
                assert.equal(mountedRoot, root);
                getItems();
                return () => { disposed++; };
            },
            deleteLostItem: () => assert.fail("no delete in auth-only test"),
            updateLostItem: () => assert.fail("no save in list auth test"),
            getLostItemById: () => assert.fail("no detail click"),
            getLostItems: () => { fetches++; return Promise.resolve([]); },
            getDashboardCounts: () => assert.fail("items screen must not fetch dashboard counts"),
            getCurrentUser: async () => role ? { id: role } : null,
            getUserProfile: async () => ({ user_id: role, role }),
            supabaseClient: { auth: { onAuthStateChange(handler) { callback = handler; } } },
            document: {
                getElementById(id) {
                    return { "admin-content": root, "admin-template": template, "admin-auth-status": status }[id];
                },
                createElement() { return {}; },
                addEventListener() {}
            },
            window: { addEventListener() {} },
            setTimeout(handler) { timers.set(++timerId, handler); return timerId; },
            clearTimeout(id) { timers.delete(id); }
        });
        vm.runInContext(source.replace(/^import .*;\r?\n/gm, ""), context);
        async function runTimers() {
            const handlers = [...timers.values()];
            timers.clear();
            handlers.forEach(handler => handler());
            await flush();
        }
        await runTimers();
        assert.equal(fetches, initialRole === "admin" ? 1 : 0);
        if (initialRole === "admin") {
            role = null;
            callback("SIGNED_OUT");
            assert.equal(disposed, 1);
            assert.equal(root.children.length, 0);
            await runTimers();
            assert.equal(fetches, 1);
        }
    }
});
