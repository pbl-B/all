// node --experimental-vm-modules tests/data-access-logging.test.mjs
// 実モジュールをリンクするが、Supabaseクライアントは完全な模擬。実通信は行わない。
import assert from "node:assert/strict";
import fs from "node:fs/promises";
import vm from "node:vm";

const logs = [];
const context = vm.createContext({ console: { error: (...args) => logs.push(args) } });
const row = { item_id: "i1", report_id: "r1", application_id: "a1", status: "stored" };
const rows = [row];
let failure = null;
let authFailure = null;
let noUser = false;
let transportFailure = null;
let badCount = false;
const traces = [];
const client = {
    auth: { getUser: async () => ({ data: { user: noUser ? null : { id: "current-user" } }, error: authFailure }) },
    from(table) {
        traces.push(["from", table]);
        let single = false;
        const query = {};
        for (const method of ["select", "eq", "order", "insert", "update", "delete", "in", "single"]) {
            query[method] = (...args) => {
                traces.push([method, ...args]);
                if (method === "single") single = true;
                return query;
            };
        }
        query.then = (resolve, reject) => (transportFailure ? Promise.reject(transportFailure) : Promise.resolve({
            data: single ? row : rows, error: failure, count: badCount ? null : 3,
        })).then(resolve, reject);
        return query;
    },
};
const clientModule = new vm.SyntheticModule(["supabaseClient"], function() {
    this.setExport("supabaseClient", client);
}, { context });
const modules = new Map();
async function load(name) {
    if (!modules.has(name)) {
        const source = await fs.readFile(new URL(`../js/${name}.js`, import.meta.url), "utf8");
        modules.set(name, new vm.SourceTextModule(source, { context, identifier: name }));
    }
    return modules.get(name);
}
const logger = await load("dataAccessLogger");
await logger.link(() => { throw new Error("Unexpected logger dependency"); });
await logger.evaluate();
const targets = ["lostItems", "missingReports", "applications", "dashboard"];
for (const target of targets) {
    const module = await load(target);
    await module.link((specifier) => {
        if (specifier === "./supabaseClient.js") return clientModule;
        if (specifier === "./dataAccessLogger.js") return logger;
        throw new Error(`Unexpected dependency: ${specifier}`);
    });
    await module.evaluate();
}
const argumentsByName = {
    getLostItems: [], getLostItemById: ["i1"], addLostItem: [{ item_name: "test" }],
    updateLostItem: ["i1", { item_name: "test" }], deleteLostItem: ["i1"], getReturnedItems: [],
    getMissingReports: [], getMissingReportById: ["r1"], addMissingReport: [{ item_name: "test" }],
    updateMissingReport: ["r1", { item_name: "test" }], deleteMissingReport: ["r1"],
    getMyMissingReports: [], resolveMissingReport: ["r1"],
    createApplication: [{ item_id: "i1", preferred_datetime: "2026-12-13T03:00:00Z", message: "test" }],
    getApplications: [], getApplicationById: ["a1"], getMyApplications: [],
    updateApplicationStatus: ["a1", "contacted"], setAppointment: ["a1", "2026-12-13T03:00:00Z"],
    getDashboardCounts: [],
};
const listFunctions = new Set(["getLostItems", "getReturnedItems", "getMissingReports", "getMyMissingReports", "getApplications", "getMyApplications"]);
let checked = 0;
for (const target of targets) {
    for (const [name, args] of Object.entries(argumentsByName)) {
        const fn = modules.get(target).namespace[name];
        if (!fn) continue;
        logs.length = 0;
        failure = null;
        const data = await fn(...args);
        if (name === "getDashboardCounts") assert.deepEqual(JSON.parse(JSON.stringify(data)), { stored: 3, applications: 3, missingReports: 3, returned: 3 });
        else assert.equal(data, listFunctions.has(name) ? rows : row, `${name}: 正常時の戻り値`);
        assert.equal(logs.length, 0, `${name}: 正常時はログなし`);
        const secretError = {
            code: "42501", message: "private@example.test access-token-secret",
            details: "個人名と個人情報", hint: "refresh-token-secret", stack: "secret-stack",
        };
        failure = secretError;
        await assert.rejects(fn(...args), (error) => error === secretError, `${name}: 元の例外を保持`);
        assert.equal(logs.length, 1, `${name}: エラーは1回記録`);
        assert.equal(logs[0].length, 1);
        assert.equal(typeof logs[0][0], "string");
        assert.match(logs[0][0], /^.+エラー \[42501\]$/);
        assert.doesNotMatch(JSON.stringify(logs), /private@|token-secret|個人情報|secret-stack|refresh-token/);
        checked++;
    }
}
assert.equal(checked, 20);
failure = null;
// コード・nameも任意文字列やオブジェクトをそのまま表示しない。
for (const error of [
    { code: "private@example.test", name: "token-secret", message: "secret" },
    { code: { toString() { throw new Error("must not stringify"); } }, name: "secret" },
    "Bearer token-secret", null,
    Object.defineProperty({}, "code", { get() { throw new Error("secret getter"); } }),
]) {
    logs.length = 0;
    logger.namespace.logDataAccessError("模擬処理エラー", error);
    assert.deepEqual(logs, [["模擬処理エラー [UNKNOWN_ERROR]"]]);
}
// エラーのプロパティは一度だけ読む。後から秘密情報を返すgetterも漏らさない。
let codeReads = 0;
logs.length = 0;
logger.namespace.logDataAccessError("模擬処理エラー", { get code() { return ++codeReads === 1 ? "23505" : "token-secret"; } });
assert.equal(codeReads, 1);
assert.deepEqual(logs, [["模擬処理エラー [23505]"]]);
logs.length = 0;
logger.namespace.logDataAccessError("模擬処理エラー", new TypeError("token-secret"));
assert.deepEqual(logs, [["模擬処理エラー [TypeError]"]]);

const missing = modules.get("missingReports").namespace;
const applications = modules.get("applications").namespace;
const dashboard = modules.get("dashboard").namespace;
authFailure = { code: "PGRST116", message: "auth-token-secret" };
for (const invoke of [() => missing.getMyMissingReports(), () => applications.getMyApplications(), () => dashboard.getDashboardCounts()]) {
    logs.length = 0;
    await assert.rejects(invoke(), (error) => error === authFailure);
    assert.match(logs[0][0], /\[PGRST116\]/);
}
authFailure = null;
noUser = true;
await assert.rejects(applications.getMyApplications());
noUser = false;
await assert.rejects(applications.updateApplicationStatus("a1", "completed"));
await assert.rejects(missing.updateMissingReport("r1", {}));
badCount = true;
await assert.rejects(dashboard.getDashboardCounts());
badCount = false;
transportFailure = new TypeError("network-token-secret");
await assert.rejects(modules.get("lostItems").namespace.getLostItems(), (error) => error === transportFailure);
await assert.rejects(applications.getApplications(), (error) => error === transportFailure);
assert.doesNotMatch(JSON.stringify(logs), /token-secret/);
console.log("PASS: all 20 functions normal/error results, original exception identity, minimal safe logs, unsafe codes/getters, auth/validation/count/network errors. No real Supabase calls.");
