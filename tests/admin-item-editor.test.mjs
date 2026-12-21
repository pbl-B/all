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
test("JST input and UTC output are independent of device timezone", () => {
    assert.equal(toJapanInput(original.found_date), "2026-12-21T10:02:03.456");
    const values = inputValues(); values.found_date = "2026-12-22T00:15";
    assert.equal(buildItemUpdates(values, original).found_date, "2026-12-21T15:15:00.000Z");
    assert.equal(buildItemUpdates(inputValues(), original).found_date, original.found_date);
});
test("only allowed fields enter updates", () => {
    const updates = buildItemUpdates({ ...inputValues(), status: "returned", returned_to: "bad", item_id: "999", registered_by: "bad", created_at: "bad", returned_at: "bad", image_path: "bad" }, original);
    assert.deepEqual(Object.keys(updates).sort(), [...keys].sort());
});
test("unset date preserved without sending null", () => {
    const updates = buildItemUpdates({ ...inputValues(), found_date: "" }, { ...original, found_date: null });
    assert.equal(Object.hasOwn(updates, "found_date"), false);
});
for (const value of ["", "2026-02-30T10:00", "2026-12-21T25:00", "bad", "2026-12-21T10:00Z"]) test(`invalid date ${value} rejected`, () => {
    assert.throws(() => buildItemUpdates({ ...inputValues(), found_date: value }, original));
});
test("blank name rejected", () => assert.throws(() => buildItemUpdates({ ...inputValues(), item_name: "  " }, original)));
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
    const names = ["item-list", "item-list-status", "item-detail-dialog", "item-detail-status", "item-detail-values", "item-detail-close", "item-detail-edit", "item-edit-form", "item-edit-cancel", "item-edit-save", "item-edit-status"];
    const elements = Object.fromEntries(names.map(name => [name, node()]));
    const inputs = Object.fromEntries(keys.map(key => [key, node()]));
    const details = Object.fromEntries(["item_id", ...keys, "status"].map(key => [key, node()]));
    elements["item-edit-form"].querySelector = selector => inputs[selector.match(/name="(.*?)"/)[1]];
    elements["item-detail-dialog"].querySelector = selector => details[selector.match(/data-item-field="(.*?)"/)[1]];
    const root = { querySelector: selector => elements[selector.slice(1)] };
    let stored = { ...original }, listCalls = 0, detailCalls = 0;
    const calls = [];
    const dispose = mountAdminItemsList(root,
        async () => { listCalls++; if (options.failList && listCalls > 1) throw Error("failed"); return [stored, { ...stored, item_id: "732" }]; },
        async id => { detailCalls++; if (options.failDetail && detailCalls > 1) throw Error("failed"); return { ...stored, item_id: id }; },
        async (id, updates) => { calls.push({ id, updates }); if (options.update) return options.update(id, updates); stored = { ...stored, ...updates }; return stored; });
    await flush(); elements["item-list"].children[0].children[4].children[0].fire("click"); await flush();
    elements["item-detail-edit"].fire("click");
    return { elements, inputs, details, calls, dispose, listCalls: () => listCalls,
        submit: () => elements["item-edit-form"].fire("submit"),
        selectSecond: () => elements["item-list"].children[1].children[4].children[0].fire("click") };
}
test("form initialized; save uses ID and five columns then refreshes list/detail", async () => {
    const ui = await setup(); assert.equal(ui.inputs.item_name.value, "財布");
    assert.equal(ui.inputs.found_date.value, "2026-12-21T10:02:03.456");
    ui.inputs.item_name.value = "変更後"; ui.inputs.found_date.value = "2026-12-21T12:00";
    await ui.submit(); assert.equal(ui.calls.length, 1); assert.equal(ui.calls[0].id, "731");
    assert.deepEqual(Object.keys(ui.calls[0].updates).sort(), [...keys].sort());
    assert.equal(ui.calls[0].updates.found_date, "2026-12-21T03:00:00.000Z");
    assert.equal(ui.details.item_name.textContent, "変更後");
    assert.equal(ui.elements["item-list"].children[0].children[1].textContent, "変更後");
    assert.equal(ui.elements["item-detail-status"].textContent, "保存成功");
    assert.equal(ui.elements["item-edit-form"].hidden, true);
});
test("cancel or rejected confirmation never updates DB", async () => {
    const ui = await setup(); ui.inputs.item_name.value = "破棄";
    ui.elements["item-edit-cancel"].fire("click"); assert.equal(ui.calls.length, 0);
    assert.equal(ui.details.item_name.textContent, "財布"); assert.equal(ui.inputs.item_name.value, "");
    ui.elements["item-detail-edit"].fire("click"); confirmed = false; await ui.submit();
    assert.equal(ui.calls.length, 0);
});
test("invalid UI input causes no update", async () => {
    const ui = await setup(); ui.inputs.item_name.value = " "; await ui.submit();
    assert.equal(ui.calls.length, 0); assert.match(ui.elements["item-edit-status"].textContent, /入力/);
});
test("failed update is not success and re-enables controls", async () => {
    const ui = await setup({ update: async () => { throw Error("secret"); } }); await ui.submit();
    assert.match(ui.elements["item-edit-status"].textContent, /保存に失敗/);
    assert.doesNotMatch(ui.elements["item-edit-status"].textContent, /secret/);
    assert.equal(ui.elements["item-edit-save"].disabled, false);
    assert.equal(ui.listCalls(), 1);
});
test("invalid update result does not report success", async () => {
    const ui = await setup({ update: async () => null }); await ui.submit();
    assert.match(ui.elements["item-edit-status"].textContent, /更新済みの可能性/);
});
test("failed refresh after commit does not show success", async () => {
    for (const option of [{ failList: true }, { failDetail: true }]) {
        const ui = await setup(option); await ui.submit();
        assert.doesNotMatch(ui.elements["item-detail-status"].textContent, /保存成功/);
        assert.match(ui.elements["item-detail-status"].textContent, /失敗|取得できません/);
    }
});
test("duplicate submission blocked while saving", async () => {
    let resolve; const ui = await setup({ update: () => new Promise(r => { resolve = r; }) });
    const saving = ui.submit(); await ui.submit(); assert.equal(ui.calls.length, 1);
    assert.equal(ui.elements["item-edit-save"].disabled, true);
    assert.equal(ui.inputs.item_name.disabled, true);
    resolve(original); await saving;
});
for (const action of ["logout", "switch", "close"]) test(`${action} clears inputs and ignores late update`, async () => {
    let resolve; const ui = await setup({ update: () => new Promise(r => { resolve = r; }) });
    ui.inputs.item_name.value = "private"; const saving = ui.submit();
    if (action === "logout") ui.dispose();
    else if (action === "switch") { ui.selectSecond(); await flush(); }
    else ui.elements["item-detail-close"].fire("click");
    assert.ok(keys.every(key => ui.inputs[key].value === ""));
    resolve({ ...original, item_name: "private" }); await saving;
    assert.equal(ui.listCalls(), 1);
    assert.notEqual(ui.details.item_name.textContent, "private");
    if (action === "switch") assert.equal(ui.details.item_id.textContent, "732");
});
