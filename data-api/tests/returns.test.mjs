// node --experimental-vm-modules tests/returns.test.mjs
// RPC・DBロックは模擬する。実通信・DB操作は行わない。
import assert from "node:assert/strict";
import fs from "node:fs/promises";
import vm from "node:vm";
const recipient = "00000000-0000-0000-0000-000000000002";
const logs = [];
const calls = [];
let error = null;
let data;
let rejectWith = null;
let customRpc = null;
const context = vm.createContext({ console: { error: (...args) => logs.push(args) } });
const client = new vm.SyntheticModule(["supabaseClient"], function() {
    this.setExport("supabaseClient", { rpc: async (...args) => {
        calls.push(args);
        if (customRpc) return customRpc(...args);
        if (rejectWith) throw rejectWith;
        return { data, error };
    } });
}, { context });
const logger = new vm.SourceTextModule(await fs.readFile(new URL("../js/dataAccessLogger.js", import.meta.url), "utf8"), { context });
await logger.link(() => { throw new Error("Unexpected dependency"); });
const module = new vm.SourceTextModule(await fs.readFile(new URL("../js/returns.js", import.meta.url), "utf8"), { context });
await module.link((name) => {
    if (name === "./supabaseClient.js") return client;
    if (name === "./dataAccessLogger.js") return logger;
    throw new Error(`Unexpected import ${name}`);
});
await module.evaluate();
const { completeLostItemReturn } = module.namespace;
const success = (id = "1", app = "10") => ({
    item_id: id, status: "returned", returned_at: "2026-12-14T03:00:00+00:00", returned_to: recipient,
    application_id: app, application_status: app === null ? null : "completed",
});
data = success();
assert.equal(await completeLostItemReturn(1, { applicationId: 10 }), data);
assert.deepEqual(JSON.parse(JSON.stringify(calls[0])), ["complete_lost_item_return", {
    p_item_id: "1", p_application_id: "10", p_recipient_user_id: null,
}]);
data = success("9007199254740993", null);
assert.equal(await completeLostItemReturn(9007199254740993n, { recipientUserId: recipient }), data);
assert.equal(calls.at(-1)[1].p_item_id, "9007199254740993");
data = success("1");
await completeLostItemReturn("001", { applicationId: "010", recipientUserId: recipient.toUpperCase(), status: "stored", actorId: "ignored" });
assert.deepEqual(Object.keys(calls.at(-1)[1]).sort(), ["p_application_id", "p_item_id", "p_recipient_user_id"]);
assert.equal(logs.length, 0);

const beforeValidation = calls.length;
for (const [id, options] of [
    [null, {}], [undefined, {}], ["", {}], ["1.5", {}], ["9223372036854775808", {}],
    [9007199254740992, {}], ["1", null], ["1", []], ["1", {}],
    ["1", { applicationId: "not-an-id" }], ["1", { recipientUserId: "mail@example.test" }],
]) await assert.rejects(completeLostItemReturn(id, options));
assert.equal(calls.length, beforeValidation);

error = { code: "PT403", message: "private@example.test Bearer secret-token", details: "個人情報" };
await assert.rejects(completeLostItemReturn("1", { applicationId: "10" }), (e) => e === error);
error = null;
rejectWith = new TypeError("secret-token");
await assert.rejects(completeLostItemReturn("1", { applicationId: "10" }), (e) => e === rejectWith);
rejectWith = null;
for (const invalid of [null, [], {}, { ...success(), status: "stored" },
    { ...success(), item_id: 1 }, { ...success(), returned_at: "2026-12-14T12:00" },
    { ...success(), application_status: "scheduled" }, { ...success(), returned_to: "bad" }]) {
    data = invalid;
    const count = calls.length;
    await assert.rejects(completeLostItemReturn("1", { applicationId: "10" }), /再取得/);
    assert.equal(calls.length, count + 1, "不正応答でも自動再試行しない");
}
data = { ...success(), returned_to: "00000000-0000-0000-0000-000000000003" };
await assert.rejects(completeLostItemReturn("1", { applicationId: "10", recipientUserId: recipient }), /再取得/);
assert.doesNotMatch(JSON.stringify(logs), /private@|secret-token|個人情報/);

// 同じ物品の直列化をモデル化したRPC。JSが再試行・別更新を追加しないことも確認。
let tail = Promise.resolve();
let returned = false;
customRpc = () => {
    const task = tail.then(async () => {
        await Promise.resolve();
        if (returned) return { data: null, error: { code: "PT409", message: "ITEM_ALREADY_RETURNED" } };
        returned = true;
        return { data: success(), error: null };
    });
    tail = task.then(() => {});
    return task;
};
const beforeParallel = calls.length;
const results = await Promise.allSettled(Array.from({ length: 10 }, () => completeLostItemReturn("1", { applicationId: "10" })));
assert.equal(results.filter((r) => r.status === "fulfilled").length, 1);
assert.equal(results.filter((r) => r.status === "rejected" && r.reason.message === "ITEM_ALREADY_RETURNED").length, 9);
assert.equal(calls.length, beforeParallel + 10);
console.log("PASS: RPC arguments, both cases, bigint precision, validation, original exceptions, malformed responses, safe logs and 10 mocked concurrent attempts. No real network calls.");
