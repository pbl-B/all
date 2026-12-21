import { test } from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import vm from "node:vm";
const repo = new URL("../", import.meta.url);
async function load(path) {
    let source = await readFile(new URL(path, repo), "utf8");
    if (path === "public/js/admin-matching.js") {
        const auto = await readFile(new URL("public/js/admin-matching-auto.js", repo));
        source = source.replace("./admin-matching-auto.js", `data:text/javascript;base64,${auto.toString("base64")}`);
    }
    return import(`data:text/javascript;base64,${Buffer.from(source).toString("base64")}`);
}
const { mountAdminMatching, matchingItem } = await load("public/js/admin-matching.js");
const { createAdminAccess } = await load("public/js/admin-access.js");
function node() {
    const events = new Map();
    return { value: "", hidden: false, className: "", _text: "", disabled: false, children: [],
        get textContent() { return this._text + this.children.map(child => child.textContent).join(""); },
        set textContent(value) { this._text = value; this.children = []; },
        appendChild(child) { this.children.push(child); },
        replaceChildren(...children) { this._text = ""; this.children = children; },
        addEventListener(event, fn) { events.set(event, fn); }, removeEventListener(event) { events.delete(event); },
        fire(event) { return events.get(event)?.(); }
    };
}
globalThis.document = { createElement: node };
const lost = { item_id: "6", item_name: "<b>財布</b>", description: "青い財布", found_location: "図書館", found_date: "2026-12-21T12:00:00+09:00", status: "stored", user_id: "private-id", email: "private@example.invalid", access_token: "private-token" };
const missing = { report_id: "11", item_name: "財布", description: "青色", lost_location: "図書館", lost_date: "2026-12-21T10:00:00+09:00", status: "searching", email: "private@example.invalid" };
const flush = () => new Promise(resolve => setImmediate(resolve));
function screen() {
    const nodes = Object.fromEntries(["lost", "missing", "run", "status", "preview", "result"].map(key => [key, node()]));
    return { nodes, root: { querySelector: selector => nodes[selector.replace("#matching-", "")] },
        choose() { nodes.lost.value = nodes.missing.value = "0"; nodes.lost.fire("change"); nodes.missing.fire("change"); }
    };
}
async function setup(options = {}) {
    const ui = screen(); const calls = [];
    const dispose = mountAdminMatching(ui.root, { getLostItems: async () => [lost, { ...lost, status: "returned" }], getMissingReports: async () => [missing, { ...missing, status: "resolved" }],
        invoke: async (...args) => { calls.push(args); return { data: { match_level: "high", reason: "色が一致" }, error: null }; }, ...options });
    await flush(); return { ...ui, calls, dispose };
}
test("loads eligible candidates without invoking AI; requires one of each", async () => {
    const ui = await setup(); assert.equal(ui.calls.length, 0);
    assert.equal(ui.nodes.lost.children.length, 2); assert.equal(ui.nodes.missing.children.length, 2);
    assert.equal(ui.nodes.run.disabled, true); await ui.nodes.run.fire("click"); assert.equal(ui.calls.length, 0);
    ui.choose(); assert.equal(ui.nodes.run.disabled, false); assert.match(ui.nodes.preview.textContent, /<b>財布<\/b>|図書館/);
});
test("exact payload has four fields each, UTC dates, no private columns or IDs", async () => {
    const ui = await setup(); ui.choose(); await ui.nodes.run.fire("click");
    assert.equal(ui.calls.length, 1); assert.equal(ui.calls[0][0], "match-items");
    const { body } = ui.calls[0][1];
    assert.deepEqual(Object.keys(body), ["lost_item", "missing_report"]);
    assert.deepEqual(Object.keys(body.lost_item), ["item_name", "description", "found_location", "found_date"]);
    assert.deepEqual(Object.keys(body.missing_report), ["item_name", "description", "lost_location", "lost_date"]);
    assert.equal(body.lost_item.found_date, "2026-12-21T03:00:00.000Z");
    assert.doesNotMatch(JSON.stringify(body), /private|item_id|report_id|user_id|access_token/);
    assert.match(ui.nodes.result.textContent, /落とし物：<b>財布<\/b>|紛失物：財布/);
});
for (const [level, label] of [["high", "一致度：高"], ["medium", "一致度：中"], ["low", "一致度：低"]]) test(`${level} translated; AI response is text`, async () => {
    const ui = await setup({ invoke: async () => ({ data: { match_level: level, reason: "<script>text</script>" } }) });
    ui.choose(); await ui.nodes.run.fire("click"); assert.match(ui.nodes.result.textContent, new RegExp(label));
    assert.match(ui.nodes.result.textContent, /<script>text<\/script>/);
});
test("invalid fields rejected before invoke", () => {
    for (const item of [{ ...lost, description: "" }, { ...lost, found_date: "2026-12-21T12:00" }, { ...lost, item_name: "x".repeat(101) }]) assert.throws(() => matchingItem(item, "found_location", "found_date"));
});
test("busy disables selection and prevents double invoke", async () => {
    let resolve; let calls = 0;
    const ui = await setup({ invoke: () => { calls++; return new Promise(r => { resolve = r; }); } }); ui.choose();
    const pending = ui.nodes.run.fire("click"); await ui.nodes.run.fire("click");
    assert.equal(calls, 1); assert.equal(ui.nodes.run.disabled, true); assert.equal(ui.nodes.lost.disabled, true);
    assert.match(ui.nodes.status.textContent, /AI照合中/);
    resolve({ data: { match_level: "high", reason: "一致" } }); await pending; assert.equal(ui.nodes.run.disabled, false);
});
for (const [code, http, expected] of [["AI_DAILY_LIMIT",429,/20回.*100回/],["AI_RATE_LIMITED",429,/利用上限/],["AI_DISABLED",503,/停止/],["FORBIDDEN",403,/管理者/],["UNAUTHORIZED",401,/ログイン/],["USAGE_UNAVAILABLE",503,/利用回数/]]) test(`safe HTTP error ${code}`, async () => {
    const ui = await setup({ invoke: async () => ({ error: { context: new Response(JSON.stringify({ error: code, message: "private-token" }), { status: http }) } }) });
    ui.choose(); await ui.nodes.run.fire("click"); assert.match(ui.nodes.status.textContent, expected);
    assert.match(ui.nodes.status.textContent, new RegExp(`HTTP ${http}`)); assert.doesNotMatch(ui.nodes.status.textContent,/private-token/);
    assert.equal(ui.nodes.result.textContent, "");
});
test("network failure and malformed AI response show safe errors without retry", async () => {
    for (const invoke of [async () => { throw Error("private-token"); }, async () => ({ data: { match_level: "invalid", reason: "bad" } })]) {
        let calls = 0; const ui = await setup({ invoke: () => { calls++; return invoke(); } });
        ui.choose(); await ui.nodes.run.fire("click"); assert.match(ui.nodes.status.textContent,/失敗/);
        assert.doesNotMatch(ui.nodes.status.textContent,/private-token/); assert.equal(calls,1);
    }
});
test("empty candidates and candidate fetch failure never invoke AI", async () => {
    for (const getLostItems of [async () => [], async () => { throw Error("private-token"); }]) {
        const ui = await setup({ getLostItems }); assert.equal(ui.nodes.run.disabled,true);
        await ui.nodes.run.fire("click"); assert.equal(ui.calls.length,0);
        assert.match(ui.nodes.status.textContent,/ありません|取得できません/);
    }
});
test("dispose clears selections and ignores late API result", async () => {
    let resolve; const ui = await setup({ invoke: () => new Promise(r => { resolve = r; }) });
    ui.choose(); const pending = ui.nodes.run.fire("click"); ui.dispose();
    resolve({ data: { match_level: "high", reason: "late" } }); await pending;
    assert.equal(ui.nodes.result.textContent,""); assert.equal(ui.nodes.preview.textContent,"");
    assert.equal(ui.nodes.status.textContent,""); assert.equal(ui.nodes.lost.value,""); assert.equal(ui.nodes.run.disabled,true);
});
test("late candidate response ignored", async () => {
    let resolve; const ui=await setup({ getLostItems: () => new Promise(r => { resolve=r; }) });
    ui.dispose(); resolve([lost]); await flush(); assert.equal(ui.nodes.lost.children.length,0); assert.equal(ui.nodes.status.textContent,"");
});
test("selection change removes previous result", async () => {
    const ui=await setup(); ui.choose(); await ui.nodes.run.fire("click");
    ui.nodes.lost.value=""; ui.nodes.lost.fire("change"); assert.equal(ui.nodes.result.textContent,""); assert.equal(ui.nodes.run.disabled,true);
});
test("actual shared auth gates matching screen and clears on account switch", async () => {
    const source=await readFile(new URL("public/js/admin-auth.js",repo),"utf8");
    for (const initial of [null,"student","admin"]) {
        const ui=screen(); let role=initial, callback, loads=0, aiCalls=0, resolve;
        const timers=new Map(); let next=0;
        Object.assign(ui.root,{dataset:{adminPage:"matching"},replaceChildren(){},querySelectorAll:()=>[]});
        const context=vm.createContext({ mountAdminMatching,createAdminAccess,
            getLostItems:async()=>{loads++;return[lost];},getMissingReports:async()=>[missing],
            getCurrentUser:async()=>role?{id:role}:null,getUserProfile:async()=>({user_id:role,role}),
            supabaseClient:{auth:{onAuthStateChange(fn){callback=fn;}},functions:{invoke(){aiCalls++;return new Promise(r=>{resolve=r;});}}},
            document:{createElement:node,addEventListener(){},getElementById(id){return{"admin-content":ui.root,"admin-template":{content:{cloneNode:()=>({})}},"admin-auth-status":node()}[id];}},
            window:{addEventListener(){}},TextEncoder,Intl,Date,Response,
            setTimeout(fn){timers.set(++next,fn);return next;},clearTimeout(id){timers.delete(id);}
        });
        vm.runInContext(source.replace(/^import .*;\r?\n/gm,""),context);
        const pending=[...timers.values()];timers.clear();pending.forEach(fn=>fn());await flush();
        assert.equal(loads,initial==="admin"?1:0);assert.equal(aiCalls,0);
        if(initial!=="admin")continue;
        ui.choose();const matching=ui.nodes.run.fire("click");role="student";callback("SIGNED_IN");
        resolve({data:{match_level:"high",reason:"old account"}});await matching;
        assert.equal(ui.nodes.result.textContent,"");assert.equal(ui.nodes.lost.children.length,0);
    }
});
test("HTML uses shared guard and top navigation; module has no mutation calls", async () => {
    const page=await readFile(new URL("public/admin/admin-matching.html",repo),"utf8");
    const top=await readFile(new URL("public/admin/admin.html",repo),"utf8");
    const js=await readFile(new URL("public/js/admin-matching.js",repo),"utf8");
    assert.match(page,/data-admin-page="matching" hidden/);assert.match(page,/<template id="admin-template">/);
    assert.match(page,/\.\.\/js\/admin-auth.js/);assert.match(top,/href="admin-matching.html"/);
    assert.doesNotMatch(js,/\.update\(|\.insert\(|\.delete\(|\.rpc\(|innerHTML/);
});

test("result card is hidden until success and has heading, level icon and separate reason", async () => {
    for (const level of ["high", "medium", "low"]) {
        const ui = await setup({ invoke: async () => ({ data: { match_level: level, reason: "長い理由\n".repeat(100) } }) });
        assert.equal(ui.nodes.result.hidden, true);
        ui.choose(); await ui.nodes.run.fire("click");
        assert.equal(ui.nodes.result.hidden, false);
        assert.equal(ui.nodes.result.className, `matching-result-card is-${level}`);
        assert.equal(ui.nodes.result.children[0].textContent, "AI照合結果");
        const badge = ui.nodes.result.children[1];
        assert.equal(badge.children[0].ariaHidden, "true");
        assert.ok(badge.children[0].textContent);
        assert.equal(badge.children[1].textContent, `一致度：${{high:"高",medium:"中",low:"低"}[level]}`);
        assert.equal(ui.nodes.result.children[3].children[0].textContent, "判定理由");
        assert.match(ui.nodes.result.children[3].children[1].textContent, /長い理由/);
        assert.doesNotMatch(ui.nodes.result.textContent, /\d+%/);
        assert.match(ui.nodes.result.textContent, /参考情報/);
    }
});
test("retry clears old card before response; failure leaves no success card", async () => {
    let resolve, calls = 0;
    const ui = await setup({ invoke: async () => {
        if (++calls === 1) return { data: { match_level: "medium", reason: "first result" } };
        return new Promise(r => { resolve = r; });
    } });
    ui.choose(); await ui.nodes.run.fire("click"); assert.equal(ui.nodes.result.hidden, false);
    const pending = ui.nodes.run.fire("click");
    assert.equal(ui.nodes.result.hidden, true); assert.equal(ui.nodes.result.textContent, "");
    assert.match(ui.nodes.status.textContent, /AI照合中/);
    resolve({ error: { context: new Response("{}", { status: 503 }) } }); await pending;
    assert.equal(ui.nodes.result.hidden, true); assert.equal(ui.nodes.result.textContent, "");
});
test("selection and logout hide and clear a previously successful card", async () => {
    const ui = await setup(); ui.choose(); await ui.nodes.run.fire("click");
    ui.nodes.lost.value = ""; ui.nodes.lost.fire("change");
    assert.equal(ui.nodes.result.hidden, true); assert.equal(ui.nodes.result.className, "");
    ui.choose(); await ui.nodes.run.fire("click"); ui.dispose();
    assert.equal(ui.nodes.result.hidden, true); assert.equal(ui.nodes.result.children.length, 0);
});
