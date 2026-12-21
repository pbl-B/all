import { test } from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
const editorCode = await readFile(new URL("../public/js/admin-item-editor.js", import.meta.url));
const editorUrl = `data:text/javascript;base64,${editorCode.toString("base64")}`;
const source = await readFile(new URL("../public/js/admin-items-list.js", import.meta.url));
const { mountAdminItemsList } = await import(`data:text/javascript;base64,${Buffer.from(source.toString().replace("./admin-item-editor.js", editorUrl)).toString("base64")}`);
function element() {
    const handlers = new Map();
    return {
        textContent: "", hidden: false, open: false, children: [],
        appendChild(child) { this.children.push(child); },
        replaceChildren(...children) { this.children = children; },
        addEventListener(name, fn) { handlers.set(name, fn); },
        removeEventListener(name) { handlers.delete(name); },
        fire(name) { handlers.get(name)?.({ preventDefault() {} }); },
        showModal() { this.open = true; },
        close() { this.open = false; this.fire("close"); }
    };
}
globalThis.document = { createElement: element };
const keys = ["item_id", "item_name", "description", "found_location", "found_date", "storage_location", "status"];
function screen() {
    const fields = Object.fromEntries(keys.map(key => [key, element()]));
    const nodes = Object.fromEntries(["item-list", "item-list-status", "item-detail-dialog", "item-detail-status", "item-detail-values", "item-detail-close"].map(id => [id, element()]));
    nodes["item-detail-dialog"].querySelector = selector => fields[selector.match(/data-item-field="(.*?)"/)[1]];
    const root = { querySelector: selector => nodes[selector.slice(1)] };
    return { root, nodes, fields,
        click(index = 0) { nodes["item-list"].children[index].children[4].children[0].fire("click"); }
    };
}
const flush = () => new Promise(resolve => setImmediate(resolve));
const sample = { item_id: "731", item_name: "<img src=x onerror=alert(1)>", description: "青\n長財布", found_location: "図書館", found_date: "2026-11-21T01:30:00Z", storage_location: "事務室", status: "stored" };
test("selected ID fetched only on detail click; safe text and JST", async () => {
    const ui = screen(); const ids = [];
    mountAdminItemsList(ui.root, async () => [sample], async id => { ids.push(id); return sample; });
    await flush(); assert.deepEqual(ids, []); ui.click();
    assert.equal(ui.nodes["item-detail-dialog"].open, true);
    assert.match(ui.nodes["item-detail-status"].textContent, /読み込み/);
    await flush(); assert.deepEqual(ids, ["731"]);
    assert.equal(ui.fields.item_name.textContent, sample.item_name);
    assert.equal(ui.fields.description.textContent, sample.description);
    assert.equal(ui.fields.found_date.textContent, "2026/11/21 10:30");
    assert.equal(ui.fields.storage_location.textContent, "事務室");
    assert.equal(ui.fields.status.textContent, "保管中（stored）");
    ui.nodes["item-detail-close"].fire("click");
    assert.equal(ui.nodes["item-detail-dialog"].open, false);
    assert.ok(keys.every(key => ui.fields[key].textContent === ""));
});
test("null fields are shown as unset", async () => {
    const ui = screen(); mountAdminItemsList(ui.root, async () => [sample], async () => ({ item_id: "731" }));
    await flush(); ui.click(); await flush();
    assert.ok(keys.slice(1).every(key => ui.fields[key].textContent === "未設定"));
});
for (const result of ["null", "missing", "network", "mismatch"]) test(`detail ${result} handled safely`, async () => {
    const ui = screen(); mountAdminItemsList(ui.root, async () => [sample], async () => {
        if (result === "null") return null;
        if (result === "mismatch") return { ...sample, item_id: "999" };
        throw Object.assign(Error("secret detail"), { code: result === "missing" ? "PGRST116" : "NETWORK" });
    });
    await flush(); ui.click(); await flush();
    assert.match(ui.nodes["item-detail-status"].textContent, /見つかりません|取得できません/);
    assert.doesNotMatch(ui.nodes["item-detail-status"].textContent, /secret/);
    assert.equal(ui.nodes["item-detail-values"].hidden, true);
});
for (const reason of ["close", "cancel", "logout"]) test(`${reason} clears details and ignores late result`, async () => {
    const ui = screen(); let resolve;
    const dispose = mountAdminItemsList(ui.root, async () => [sample], () => new Promise(r => { resolve = r; }));
    await flush(); ui.click();
    if (reason === "logout") dispose();
    else if (reason === "cancel") ui.nodes["item-detail-dialog"].fire("cancel");
    else ui.nodes["item-detail-close"].fire("click");
    resolve(sample); await flush();
    assert.equal(ui.nodes["item-detail-dialog"].open, false);
    assert.ok(keys.every(key => ui.fields[key].textContent === ""));
    assert.equal(ui.nodes["item-detail-status"].textContent, "");
});
test("new selection supersedes previous request", async () => {
    const ui = screen(); const pending = {};
    mountAdminItemsList(ui.root, async () => [sample, { ...sample, item_id: "732" }], id => new Promise(r => { pending[id] = r; }));
    await flush(); ui.click(0); ui.click(1);
    pending["732"]({ ...sample, item_id: "732", item_name: "new" }); await flush();
    pending["731"](sample); await flush(); assert.equal(ui.fields.item_id.textContent, "732");
    assert.equal(ui.fields.item_name.textContent, "new");
});
