import { test } from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
const editorSource = await readFile(new URL("../public/js/admin-item-editor.js", import.meta.url), "utf8");
const editorUrl = `data:text/javascript;base64,${Buffer.from(editorSource).toString("base64")}`;
const { buildItemUpdates, toJapanInput } = await import(editorUrl);
const listSource = (await readFile(new URL("../public/js/admin-items-list.js", import.meta.url), "utf8")).replace("./admin-item-editor.js", editorUrl);
const { mountAdminItemsList } = await import(`data:text/javascript;base64,${Buffer.from(listSource).toString("base64")}`);
const keys = ["item_name", "description", "found_location", "found_date", "storage_location"];
const original = { item_id: "731", item_name: "財布", description: "青", found_location: "図書館", found_date: "2026-12-21T01:02:03.456Z", storage_location: "窓口", status: "stored", returned_at: null };
const inputValues = () => Object.fromEntries(keys.map(key => [key, key === "found_date" ? toJapanInput(original[key]) : original[key]]));
function node() {
    const events = new Map();
    return { textContent: "", value: "", hidden: false, disabled: false, open: false, children: [],
        addEventListener(name, fn) { events.set(name, fn); }, removeEventListener(name) { events.delete(name); },
        fire(name) { return events.get(name)?.({ preventDefault() {} }); }, focus() {}, reportValidity() { return true; },
        appendChild(child) { this.children.push(child); }, replaceChildren(...children) { this.children = children; },
        showModal() { this.open = true; }, close() { this.open = false; this.fire("close"); }
    };
}
globalThis.document = { createElement: node };
let confirmed = true;
globalThis.window = { confirm: () => confirmed };
const flush = () => new Promise(resolve => setImmediate(resolve));
async function setup(options = {}) {
    confirmed = true;
    const names = ["item-list", "item-list-status", "item-detail-dialog", "item-detail-status", "item-detail-values", "item-detail-close", "item-detail-edit", "item-detail-delete", "item-edit-form", "item-edit-cancel", "item-edit-save", "item-edit-status"];
    const elements = Object.fromEntries(names.map(name => [name, node()]));
    const inputs = Object.fromEntries(keys.map(key => [key, node()]));
    const details = Object.fromEntries(["item_id", ...keys, "status"].map(key => [key, node()]));
    elements["item-edit-form"].querySelector = selector => inputs[selector.match(/name="(.*?)"/)[1]];
    elements["item-detail-dialog"].querySelector = selector => details[selector.match(/data-item-field="(.*?)"/)[1]];
    const root = { querySelector: selector => elements[selector.slice(1)] };
    let stored = { ...original }, listCalls = 0, detailCalls = 0, deleted = false; const deleteCalls = [];
    const calls = [];
    const dispose = mountAdminItemsList(root,
        async () => { listCalls++; if (options.failList && listCalls > 1) throw Error("failed"); return deleted ? [] : [stored, { ...stored, item_id: "732" }]; },
        async id => { detailCalls++; if (options.failDetail && detailCalls > 1) throw Error("failed"); return { ...stored, item_id: id, status: options.returned && detailCalls > 1 ? "returned" : options.status ?? stored.status }; },
        async (id, updates) => { calls.push({ id, updates }); if (options.update) return options.update(id, updates); stored = { ...stored, ...updates }; return stored; }, async id => { deleteCalls.push(id); if (options.remove) return options.remove(id); deleted = !options.keepRow; return { ...stored, item_id: id }; });
    await flush(); elements["item-list"].children[0].children[4].children[0].fire("click"); await flush();

    return { elements, inputs, details, calls, deleteCalls, dispose, remove: () => elements["item-detail-delete"].fire("click"), listCalls: () => listCalls,
        submit: () => elements["item-edit-form"].fire("submit"),
        selectSecond: () => elements["item-list"].children[1].children[4].children[0].fire("click") };
}
test("confirmation includes ID and name; cancel does not delete", async () => {
    const ui = await setup(); let message;
    window.confirm = text => { message = text; return false; };
    await ui.remove(); assert.match(message, /731/); assert.match(message, /財布/);
    assert.match(message, /元に戻せません/); assert.equal(ui.deleteCalls.length, 0);
    window.confirm = () => confirmed;
});
test("deletes correct ID and confirms disappearance after list reload", async () => {
    const ui = await setup(); await ui.remove();
    assert.deepEqual(ui.deleteCalls, ["731"]); assert.equal(ui.listCalls(), 2);
    assert.equal(ui.elements["item-detail-dialog"].open, false);
    assert.equal(ui.elements["item-list"].children.length, 0);
    assert.match(ui.elements["item-list-status"].textContent, /削除成功/);
});
test("FK and network errors are safe, not success", async () => {
    for (const code of ["23503", "NETWORK"]) {
        const ui = await setup({ remove: async () => { throw Object.assign(Error("secret"), { code }); } });
        await ui.remove(); assert.equal(ui.listCalls(), 1);
        assert.match(ui.elements["item-detail-status"].textContent, /関連|確認できません/);
        assert.doesNotMatch(ui.elements["item-detail-status"].textContent, /secret|削除成功/);
        assert.equal(ui.elements["item-detail-delete"].disabled, false);
    }
});
test("duplicate deletion blocked and button disabled while pending", async () => {
    let resolve; const ui = await setup({ remove: () => new Promise(r => { resolve = r; }) });
    const first = ui.remove(); await flush();
    assert.equal(ui.elements["item-detail-delete"].disabled, true);
    await ui.remove(); assert.equal(ui.deleteCalls.length, 1);
    resolve(original); await first;
});
test("returned detail has no deletion; fresh returned state prevents deletion", async () => {
    for (const option of [{ status: "returned" }, { returned: true }]) {
        const ui = await setup(option); await ui.remove();
        assert.equal(ui.deleteCalls.length, 0);
        assert.equal(ui.elements["item-detail-delete"].hidden, true);
    }
});
test("invalid deletion result or remaining row is never success", async () => {
    for (const option of [{ remove: async () => null }, { keepRow: true }]) {
        const ui = await setup(option); await ui.remove();
        assert.doesNotMatch(ui.elements["item-detail-status"].textContent + ui.elements["item-list-status"].textContent, /削除成功/);
        assert.match(ui.elements["item-detail-status"].textContent + ui.elements["item-list-status"].textContent, /確認|残っています/);
    }
});
test("logout ignores late deletion result and clears UI", async () => {
    let resolve; const ui = await setup({ remove: () => new Promise(r => { resolve = r; }) });
    const pending = ui.remove(); await flush(); ui.dispose(); resolve(original); await pending;
    assert.equal(ui.listCalls(), 1); assert.equal(ui.elements["item-detail-status"].textContent, "");
    assert.equal(ui.elements["item-list-status"].textContent, "");
    assert.equal(ui.elements["item-detail-dialog"].open, false);
});
test("logout during preflight prevents DELETE from being sent", async () => {
    const ui = await setup(); const pending = ui.remove(); ui.dispose(); await pending;
    assert.equal(ui.deleteCalls.length, 0);
});
test("editing blocks deletion", async () => {
    const ui = await setup(); ui.elements["item-detail-edit"].fire("click"); await ui.remove();
    assert.equal(ui.deleteCalls.length, 0);
});
test("refresh failure after delete never reports success", async () => {
    const ui = await setup({ failList: true }); await ui.remove();
    assert.match(ui.elements["item-list-status"].textContent, /取得できません/);
    assert.doesNotMatch(ui.elements["item-list-status"].textContent, /削除成功/);
});
