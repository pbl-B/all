import { test } from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import vm from "node:vm";
const repo = new URL("../", import.meta.url);
const autoSource = await readFile(new URL("public/js/admin-matching-auto.js", repo), "utf8");
const autoUrl = `data:text/javascript;base64,${Buffer.from(autoSource).toString("base64")}`;
const { rankMatchingCandidates } = await import(autoUrl);
const mainSource = (await readFile(new URL("public/js/admin-matching.js", repo), "utf8")).replace("./admin-matching-auto.js", autoUrl);
const { mountAdminMatching, matchingItem } = await import(`data:text/javascript;base64,${Buffer.from(mainSource).toString("base64")}`);
const accessSource = await readFile(new URL("public/js/admin-access.js", repo));
const { createAdminAccess } = await import(`data:text/javascript;base64,${accessSource.toString("base64")}`);
const item = { item_id: "6", item_name: "青い傘", description: "青い長い傘", found_location: "図書館入口", found_date: "2026-12-21T12:00:00+09:00", status: "stored", email: "private@example.invalid", user_id: "private-id" };
const report = { report_id: "11", item_name: "青色の傘", description: "青色の長い傘", lost_location: "図書館付近", lost_date: "2026-12-21T10:00:00+09:00", status: "searching", email: "private@example.invalid" };
const reports = [report, { ...report, report_id: "12" }, { ...report, report_id: "13" }, { ...report, report_id: "14" }];
function node() {
    const events = new Map();
    return { value: "", hidden: false, className: "", disabled: false, children: [], _text: "",
        get textContent() { return this._text + this.children.map(n => n.textContent).join(""); },
        set textContent(value) { this._text = value; this.children = []; },
        replaceChildren(...children) { this._text = ""; this.children = children; }, appendChild(child) { this.children.push(child); },
        addEventListener(event, fn) { events.set(event, fn); }, removeEventListener(event) { events.delete(event); },
        fire(event) { return events.get(event)?.(); }
    };
}
globalThis.document = { createElement: node };
let confirmation = true, confirmationText = "";
globalThis.window = { confirm(text) { confirmationText = text; return confirmation; } };
const flush = () => new Promise(resolve => setImmediate(resolve));
function screen() {
    const keys = ["lost", "missing", "run", "status", "preview", "result", "auto-search", "auto-run", "auto-status", "auto-candidates", "auto-results"];
    const nodes = Object.fromEntries(keys.map(key => [key, node()]));
    const root = { querySelector: selector => nodes[selector.replace("#matching-", "")] };
    return { nodes, root, choose() { nodes.lost.value = nodes.missing.value = "0"; nodes.lost.fire("change"); nodes.missing.fire("change"); } };
}
async function setup(options = {}) {
    confirmation = true; confirmationText = "";
    const ui = screen(), calls = [], loads = { items: 0, reports: 0 };
    const dispose = mountAdminMatching(ui.root, {
        getLostItems: async () => { loads.items++; return [item]; },
        getMissingReports: async () => { loads.reports++; return reports; },
        invoke: async (...args) => { calls.push(args); return { data: { match_level: "high", reason: "色が一致" } }; }, ...options
    });
    await flush(); return { ...ui, dispose, calls, loads, find: () => ui.nodes["auto-search"].fire("click"), compare: () => ui.nodes["auto-run"].fire("click") };
}
test("all combinations considered; similar normalized names rank first", () => {
    const candidates = rankMatchingCandidates([item, { ...item, item_id: "7", item_name: "黒い財布", description: "黒い革の財布" }],
        [report, { ...report, report_id: "12", item_name: "黒色の財布", description: "黒色の革の財布" }], matchingItem);
    assert.equal(candidates.length, 2);
    assert.ok(candidates.some(pair => pair.lost.id === "6" && pair.missing.id === "11"));
    assert.ok(candidates.some(pair => pair.lost.id === "7" && pair.missing.id === "12"));
});
test("name, color, location and time agreement affect local rank", () => {
    const ranked = rankMatchingCandidates([item], [
        { ...report, report_id: "wrong-color", item_name: "赤い傘", description: "赤い短い傘", lost_location: "体育館", lost_date: "2027-01-01T12:00:00Z" }, report
    ], matchingItem);
    assert.equal(ranked[0].missing.id, "11");
    assert.ok(ranked.length < 2 || ranked[0].score > ranked[1].score);
});
test("at most three unique valid pairs; API payload contains only eight fields", () => {
    const ranked = rankMatchingCandidates([item, item, { ...item, status: "returned" }], [report, ...reports, { ...report, report_id: "bad", description: "" }, { ...report, status: "resolved" }], matchingItem);
    assert.equal(ranked.length, 3);
    assert.equal(new Set(ranked.map(pair => `${pair.lost.id}/${pair.missing.id}`)).size, 3);
    assert.deepEqual(Object.keys(ranked[0].body.lost_item), ["item_name", "description", "found_location", "found_date"]);
    assert.deepEqual(Object.keys(ranked[0].body.missing_report), ["item_name", "description", "lost_location", "lost_date"]);
    assert.doesNotMatch(JSON.stringify(ranked), /private|email|user_id/);
});
test("missing fields, invalid dates, and clearly unrelated kinds excluded", () => {
    assert.equal(rankMatchingCandidates([item], [{ ...report, description: "" }, { ...report, lost_date: "bad" }, { ...report, item_name: "財布" }], matchingItem).length, 0);
    assert.equal(rankMatchingCandidates([], reports, matchingItem).length, 0);
});
test("mount does not auto-search or invoke; search fetches fresh candidates only", async () => {
    const ui = await setup(); assert.equal(ui.nodes["auto-candidates"].children.length, 0);
    assert.equal(ui.calls.length, 0); const prior = { ...ui.loads }; await ui.find();
    assert.equal(ui.loads.items, prior.items + 1); assert.equal(ui.loads.reports, prior.reports + 1);
    assert.equal(ui.calls.length, 0); assert.equal(ui.nodes["auto-candidates"].children.length, 3);
    assert.match(ui.nodes["auto-status"].textContent, /送信予定：3組/);
    assert.match(ui.nodes["auto-candidates"].textContent, /AI判定ではありません/);
    assert.match(ui.nodes["auto-candidates"].textContent, /6|11|図書館|日本時間/);
    assert.doesNotMatch(ui.nodes["auto-candidates"].textContent, /score|確率|\d+%/);
});
test("confirmation cancel never invokes; confirmed run sends at most three", async () => {
    const ui = await setup(); await ui.find(); confirmation = false; await ui.compare();
    assert.equal(ui.calls.length, 0); assert.match(confirmationText, /最大3回/);
    confirmation = true; await ui.compare(); assert.equal(ui.calls.length, 3);
    assert.ok(ui.calls.every(([name, { body }]) => name === "match-items" && body.lost_item && body.missing_report));
});
test("one or two available pairs produce only that many calls", async () => {
    for (const count of [1, 2]) {
        const ui = await setup({ getMissingReports: async () => reports.slice(0, count) }); await ui.find(); await ui.compare(); assert.equal(ui.calls.length, count);
    }
});
test("empty or invalid candidates never invoke AI", async () => {
    const ui = await setup({ getMissingReports: async () => [{ ...report, description: "" }] }); await ui.find(); await ui.compare();
    assert.equal(ui.calls.length, 0); assert.equal(ui.nodes["auto-run"].disabled, true);
});
test("candidate fetch error does not invoke or expose raw error", async () => {
    const ui = await setup({ getMissingReports: async () => { throw Error("private"); } }); await ui.find();
    assert.match(ui.nodes["auto-status"].textContent, /失敗/); assert.doesNotMatch(ui.nodes["auto-status"].textContent, /private/); assert.equal(ui.calls.length, 0);
});
test("requests are sequential; double run and manual invoke are blocked", async () => {
    const pending = []; let calls = 0;
    const ui = await setup({ invoke: () => { calls++; return new Promise(resolve => pending.push(resolve)); } }); await ui.find(); ui.choose();
    const comparing = ui.compare(); assert.equal(calls, 1); await ui.compare();
    await ui.nodes.run.fire("click"); assert.equal(calls, 1); assert.equal(ui.nodes.run.disabled, true);
    pending[0]({ data: { match_level: "low", reason: "最初" } }); await flush(); assert.equal(calls, 2);
    pending[1]({ data: { match_level: "high", reason: "次" } }); await flush(); assert.equal(calls, 3);
    pending[2]({ data: { match_level: "medium", reason: "最後" } }); await comparing;
    assert.deepEqual(ui.nodes["auto-results"].children.map(card => card.className), ["matching-result-card is-high", "matching-result-card is-medium", "matching-result-card is-low"]);
    assert.match(ui.nodes["auto-results"].children[0].textContent, /次/);
    assert.match(ui.nodes["auto-results"].children[0].textContent, /管理番号：6/);
});
for (const http of [429, 503, 401, 403, 500]) test(`HTTP ${http} stops remaining calls`, async () => {
    let calls = 0;
    const ui = await setup({ invoke: async () => { calls++; return { error: { context: new Response(JSON.stringify({ error: http === 429 ? "AI_DAILY_LIMIT" : "UNKNOWN", message: "private-token" }), { status: http }) } }; } });
    await ui.find(); await ui.compare(); assert.equal(calls, 1); assert.match(ui.nodes["auto-status"].textContent, /後続を中止/);
    assert.doesNotMatch(ui.nodes["auto-status"].textContent, /private-token/);
});
test("network and invalid AI response stop without retry", async () => {
    for (const invoke of [async () => { throw Error("private-token"); }, async () => ({ data: { match_level: "unknown", reason: "bad" } })]) {
        let calls = 0; const ui = await setup({ invoke: () => { calls++; return invoke(); } }); await ui.find(); await ui.compare();
        assert.equal(calls, 1); assert.match(ui.nodes["auto-status"].textContent, /後続を中止/); assert.doesNotMatch(ui.nodes["auto-status"].textContent, /private-token/);
    }
});
test("partial successful results retained and clearly marked when next fails", async () => {
    let calls = 0; const ui = await setup({ invoke: async () => ++calls === 1 ? { data: { match_level: "medium", reason: "<script>参考</script>" } } : { error: { context: new Response("{}", { status: 503 }) } } });
    await ui.find(); await ui.compare(); assert.equal(calls, 2); assert.equal(ui.nodes["auto-results"].children.length, 1);
    assert.match(ui.nodes["auto-results"].textContent, /<script>参考<\/script>/); assert.match(ui.nodes["auto-status"].textContent, /結果確認済み1組/);
});
test("logout clears candidates/results and prevents next queued request", async () => {
    let resolve, calls = 0;
    const ui = await setup({ invoke: () => { calls++; return new Promise(r => { resolve = r; }); } }); await ui.find(); const comparing = ui.compare(); ui.dispose();
    resolve({ data: { match_level: "high", reason: "late" } }); await comparing;
    assert.equal(calls, 1); assert.equal(ui.nodes["auto-candidates"].children.length, 0); assert.equal(ui.nodes["auto-results"].children.length, 0); assert.equal(ui.nodes["auto-status"].textContent, "");
});
test("late search response ignored after logout", async () => {
    let resolve, calls = 0;
    const ui = await setup({ getMissingReports: () => ++calls === 1 ? Promise.resolve(reports) : new Promise(r => { resolve = r; }) });
    const finding = ui.find(); ui.dispose(); resolve(reports); await finding;
    assert.equal(ui.nodes["auto-candidates"].children.length, 0); assert.equal(ui.nodes["auto-status"].textContent, "");
});
test("manual AI run blocks auto search and batch until it ends", async () => {
    let resolve; const ui = await setup({ invoke: () => new Promise(r => { resolve = r; }) }); await ui.find(); ui.choose();
    const manual = ui.nodes.run.fire("click"); assert.equal(ui.nodes["auto-search"].disabled, true); assert.equal(ui.nodes["auto-run"].disabled, true);
    const before = ui.loads.items; await ui.find(); assert.equal(ui.loads.items, before);
    resolve({ data: { match_level: "high", reason: "手動" } }); await manual; assert.equal(ui.nodes["auto-run"].disabled, false);
});
test("actual auth denies auto screen to students and clears it on account switch", async () => {
    const source = await readFile(new URL("public/js/admin-auth.js", repo), "utf8");
    for (const initial of [null, "student", "admin"]) {
        const ui = screen(); let role = initial, callback, loads = 0;
        const timers = new Map(); let next = 0;
        Object.assign(ui.root, { dataset: { adminPage: "matching" }, replaceChildren() {}, querySelectorAll: () => [] });
        const context = vm.createContext({ mountAdminMatching, createAdminAccess,
            getLostItems: async () => { loads++; return [item]; }, getMissingReports: async () => reports,
            getCurrentUser: async () => role ? { id: role } : null, getUserProfile: async () => ({ user_id: role, role }),
            supabaseClient: { auth: { onAuthStateChange(fn) { callback = fn; } }, functions: { invoke() { assert.fail("No AI without confirm"); } } },
            document: { createElement: node, addEventListener() {}, getElementById(id) { return { "admin-content": ui.root, "admin-template": { content: { cloneNode: () => ({}) } }, "admin-auth-status": node() }[id]; } },
            window: { addEventListener() {} }, setTimeout(fn) { timers.set(++next, fn); return next; }, clearTimeout(id) { timers.delete(id); }
        });
        vm.runInContext(source.replace(/^import .*;\r?\n/gm, ""), context);
        const pending = [...timers.values()]; timers.clear(); pending.forEach(fn => fn()); await flush();
        if (initial !== "admin") { assert.equal(loads, 0); continue; }
        await ui.nodes["auto-search"].fire("click"); assert.equal(ui.nodes["auto-candidates"].children.length, 3);
        role = "student"; callback("SIGNED_IN"); assert.equal(ui.nodes["auto-candidates"].children.length, 0); assert.equal(ui.nodes["auto-run"].disabled, true);
    }
});
test("HTML shows limits and heuristic disclaimer above manual matching; no mutation code", async () => {
    const page = await readFile(new URL("public/admin/admin-matching.html", repo), "utf8");
    assert.ok(page.indexOf('id="matching-auto-title"') < page.indexOf('id="matching-manual-title"'));
    assert.match(page, /検索結果は全組み合わせをAIで照合したものではありません/);
    assert.doesNotMatch(autoSource, /\.update\(|\.insert\(|\.delete\(|\.rpc\(|innerHTML/);
});
