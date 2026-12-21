import { mountAutoMatching } from "./admin-matching-auto.js";
const levels = { high: "高い（high）", medium: "中程度（medium）", low: "低い（low）" };
const errors = {
    AI_DAILY_LIMIT: "本日の利用上限（管理者1人20回・アプリ全体100回）に達しました。日本時間の午前0時以降に確認してください。",
    AI_RATE_LIMITED: "AIサービスの利用上限に達しました。時間をおいて確認してください。",
    AI_DISABLED: "AI照合は現在停止しています。管理者に設定確認を依頼してください。",
    UNAUTHORIZED: "ログインし直してください。",
    FORBIDDEN: "AI照合には管理者権限が必要です。",
    USAGE_UNAVAILABLE: "利用回数を確認できませんでした。自動再試行は行いません。",
    SERVER_CONFIG_ERROR: "AI照合のサーバー設定を確認してください。",
    INVALID_INPUT: "物品名・説明・場所・日時を確認してください。",
    AI_UNAVAILABLE: "AIサービスに接続できませんでした。自動再試行は行いません。"
};
function safeText(value) {
    return String(value)
        .replace(/\b[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+\b/g, "[非表示]")
        .replace(/Bearer\s+\S+/gi, "Bearer [非表示]")
        .replace(/AIza[A-Za-z0-9_-]+/g, "[非表示]")
        .replace(/\bsb_(?:secret|publishable)_[A-Za-z0-9_-]+/g, "[非表示]");
}
export function matchingItem(row, location, date) {
    const item = {};
    for (const [key, max] of [["item_name", 100], ["description", 2000], [location, 200]]) {
        if (typeof row[key] !== "string" || !row[key].trim() || row[key].trim().length > max) throw new Error("INVALID_INPUT");
        item[key] = row[key].trim();
    }
    if (typeof row[date] !== "string" || !/(?:Z|[+-]\d{2}:\d{2})$/i.test(row[date]) || !Number.isFinite(Date.parse(row[date]))) throw new Error("INVALID_INPUT");
    item[date] = new Date(row[date]).toISOString();
    return item;
}

export function renderMatchingCard(result, data, selectedPair) {
    const heading = document.createElement("h2");
    heading.textContent = "AI照合結果";
    const badge = document.createElement("p");
    badge.className = "matching-result-level";
    const icon = document.createElement("span");
    icon.className = "matching-result-icon";
    icon.ariaHidden = "true";
    icon.textContent = { high: "✓", medium: "◐", low: "!" }[data.match_level];
    const label = document.createElement("span");
    label.textContent = `一致度：${{ high: "高", medium: "中", low: "低" }[data.match_level]}`;
    badge.appendChild(icon);
    badge.appendChild(label);
    const items = document.createElement("div");
    items.className = "matching-result-items";
    for (const [name, item] of [["落とし物", selectedPair[0]], ["紛失物", selectedPair[1]]]) {
        const line = document.createElement("p");
        line.textContent = safeText(`${name}：${item.item_name}`);
        items.appendChild(line);
    }
    const reason = document.createElement("div");
    reason.className = "matching-result-reason";
    const reasonTitle = document.createElement("h3");
    reasonTitle.textContent = "判定理由";
    const explanation = document.createElement("p");
    explanation.textContent = safeText(data.reason.trim());
    reason.appendChild(reasonTitle);
    reason.appendChild(explanation);
    const note = document.createElement("p");
    note.className = "matching-result-note";
    note.textContent = "AIの判定は参考情報です。所有者の確認・返却の判断は管理者が行ってください。";
    result.replaceChildren(heading, badge, items, reason, note);
    result.className = `matching-result-card is-${data.match_level}`;
    result.hidden = false;
}


export function mountAdminMatching(root, { getLostItems, getMissingReports, invoke }) {
    const lostSelect = root.querySelector("#matching-lost");
    const missingSelect = root.querySelector("#matching-missing");
    const button = root.querySelector("#matching-run");
    const status = root.querySelector("#matching-status");
    const preview = root.querySelector("#matching-preview");
    const result = root.querySelector("#matching-result");
    function clearResult() {
        result.hidden = true;
        result.className = "";
        result.replaceChildren();
    }
    let active = true, busy = false, ready = false, revision = 0, autoBusy = false;
    let lost = [], missing = [];
    function controls() {
        lostSelect.disabled = missingSelect.disabled = !ready || busy || autoBusy || !active;
        button.disabled = !ready || busy || autoBusy || !active || !pair();
    }
    function pair() {
        if (!/^(0|[1-9]\d*)$/.test(lostSelect.value) || !/^(0|[1-9]\d*)$/.test(missingSelect.value)) return null;
        return lost[Number(lostSelect.value)] && missing[Number(missingSelect.value)]
            ? [lost[Number(lostSelect.value)], missing[Number(missingSelect.value)]] : null;
    }
    function options(select, candidates) {
        const prompt = document.createElement("option");
        prompt.value = ""; prompt.textContent = candidates.length ? "選択してください" : "対象データはありません";
        select.replaceChildren(prompt, ...candidates.map((row, index) => {
            const option = document.createElement("option"); option.value = String(index);
            option.textContent = safeText(`${row.id}: ${row.item_name ?? "物品名未設定"}`);
            return option;
        }));
        select.value = "";
    }
    function summary(row, location, date) {
        const timestamp = row[date];
        const formatted = typeof timestamp === "string" && /(?:Z|[+-]\d{2}:\d{2})$/i.test(timestamp) && Number.isFinite(Date.parse(timestamp))
            ? new Intl.DateTimeFormat("ja-JP", { timeZone: "Asia/Tokyo", dateStyle: "medium", timeStyle: "short" }).format(new Date(timestamp)) : "未設定または不正";
        return safeText(`ID: ${row.id}\n物品名: ${row.item_name ?? "未設定"}\n特徴・説明: ${row.description ?? "未設定"}\n場所: ${row[location] ?? "未設定"}\n日時（日本時間）: ${formatted}`);
    }
    function selected() {
        if (!active || busy || autoBusy) return;
        revision++;
        clearResult();
        status.textContent = "";
        const selectedPair = pair();
        preview.textContent = selectedPair ? `【落とし物】\n${summary(selectedPair[0], "found_location", "found_date")}\n\n【紛失物】\n${summary(selectedPair[1], "lost_location", "lost_date")}` : "落とし物と紛失物を1件ずつ選択してください。";
        controls();
    }
    async function run() {
        if (!active || busy || autoBusy || !ready || !lost.length || !missing.length) return;
        const selectedPair = pair();
        if (!selectedPair) { status.textContent = "落とし物と紛失物を1件ずつ選択してください。"; return; }
        let body;
        try {
            body = { lost_item: matchingItem(selectedPair[0], "found_location", "found_date"), missing_report: matchingItem(selectedPair[1], "lost_location", "lost_date") };
            if (new TextEncoder().encode(JSON.stringify(body)).length > 16 * 1024) throw new Error("INVALID_INPUT");
        } catch { status.textContent = "物品名・特徴・場所・日時が未設定、不正、または長すぎます。登録内容を確認してください。"; return; }
        const version = ++revision;
        const current = () => active && version === revision;
        busy = true; controls(); auto.refreshControls(); clearResult(); status.textContent = "AI照合中…";
        try {
            const response = await invoke("match-items", { body });
            if (!current()) return;
            if (response.error || (response.response && !response.response.ok)) {
                const context = response.error?.context ?? response.response;
                const http = response.response?.status ?? context?.status;
                let code;
                if (typeof context?.clone === "function") {
                    try { code = (await context.clone().json())?.error; } catch { /* Never show raw response. */ }
                }
                if (!current()) return;
                const message = Object.hasOwn(errors, code) ? errors[code]
                    : http === 429 ? "AI照合の利用上限に達しました。自動再試行は行いません。"
                    : http === 401 ? errors.UNAUTHORIZED : http === 403 ? errors.FORBIDDEN : "AI照合に失敗しました。接続・認証・サーバー設定を確認してください。";
                status.textContent = `HTTP ${Number.isInteger(http) ? http : "不明"}: ${message}`;
                return;
            }
            const data = response.data;
            if (!data || !Object.hasOwn(levels, data.match_level) || typeof data.reason !== "string" || !data.reason.trim() || data.reason.length > 1000) throw new Error("INVALID_AI_RESPONSE");
            renderMatchingCard(result, data, selectedPair);
            status.textContent = "照合が完了しました。結果は参考情報です。";
        } catch {
            if (current()) status.textContent = "AI照合の通信または応答確認に失敗しました。回数を消費している可能性があります。自動再試行は行いません。";
        } finally {
            if (current()) { busy = false; controls(); auto.refreshControls(); }
        }
    }
    const auto = mountAutoMatching(root, {
        getLostItems, getMissingReports, invoke, matchingItem, summary, safeText, errors,
        renderCard: renderMatchingCard,
        isManualBusy: () => busy,
        onBusy: value => { autoBusy = value; controls(); }
    });
    lostSelect.addEventListener("change", selected);
    missingSelect.addEventListener("change", selected);
    button.addEventListener("click", run);
    controls(); preview.textContent = ""; clearResult();
    status.textContent = "照合候補を読み込み中です…";
    void (async () => {
        try {
            const [items, reports] = await Promise.all([getLostItems(), getMissingReports()]);
            if (!active) return;
            if (!Array.isArray(items) || !Array.isArray(reports)) throw new Error("INVALID_CANDIDATES");
            const pick = (rows, state, id, location, date) => rows.filter(row => row?.status === state).map(row => ({ id: String(row[id]), item_name: row.item_name, description: row.description, [location]: row[location], [date]: row[date] }));
            lost = pick(items, "stored", "item_id", "found_location", "found_date");
            missing = pick(reports, "searching", "report_id", "lost_location", "lost_date");
            options(lostSelect, lost); options(missingSelect, missing); ready = true;
            selected();
            status.textContent = lost.length && missing.length ? "1組を選び、送信内容を確認してください。" : "照合候補がありません。保管中の落とし物と捜索中の紛失物の両方が必要です。";
        } catch {
            if (!active) return;
            status.textContent = "照合候補を取得できませんでした。ページを再読み込みしてください。";
        }
    })();
    return () => {
        active = false; auto.dispose(); revision++; ready = false; lost = []; missing = [];
        lostSelect.removeEventListener("change", selected); missingSelect.removeEventListener("change", selected); button.removeEventListener("click", run);
        lostSelect.value = missingSelect.value = ""; lostSelect.replaceChildren(); missingSelect.replaceChildren();
        preview.textContent = status.textContent = ""; clearResult(); controls();
    };
}
