// Local heuristic: a ranking aid, never an AI confidence or ownership decision.
function normalized(value, location = false) {
    let text = String(value ?? "").normalize("NFKC").toLowerCase()
        .replace(/ブルー/g, "青").replace(/ブラック/g, "黒").replace(/ホワイト/g, "白")
        .replace(/レッド/g, "赤").replace(/グリーン/g, "緑").replace(/イエロー/g, "黄")
        .replace(/ピンク/g, "桃").replace(/ブラウン/g, "茶")
        .replace(/([青黒白赤緑黄桃茶紫灰])(?:色の?|い)/g, "$1")
        .replace(/さいふ|ウォレット|wallet/g, "財布").replace(/かさ|アンブレラ|umbrella/g, "傘")
        .replace(/[\s\p{P}\p{S}の]+/gu, "");
    if (location) text = text.replace(/(?:入口|入り口|付近|周辺|近く|正面|前)+$/g, "");
    return text;
}
function similarity(a, b) {
    if (!a || !b) return 0;
    if (a === b) return 1;
    if (a.includes(b) || b.includes(a)) return Math.min(a.length, b.length) / Math.max(a.length, b.length);
    const grams = text => new Set(Array.from({ length: Math.max(1, text.length - 1) }, (_, i) => text.slice(i, i + 2)));
    const left = grams(a), right = grams(b);
    return 2 * [...left].filter(part => right.has(part)).length / (left.size + right.size);
}
function category(text) {
    return ["財布", "傘", "イヤホン", "鍵", "学生証", "スマートフォン", "時計", "バッグ"].find(name => text.includes(name));
}
export function rankMatchingCandidates(items, reports, matchingItem) {
    if (!Array.isArray(items) || !Array.isArray(reports)) throw new Error("Invalid candidates");
    function valid(rows, state, idKey, location, date) {
        const seen = new Set();
        return rows.flatMap(row => {
            if (!row || row.status !== state || row[idKey] == null || String(row[idKey]).trim() === "") return [];
            const id = String(row[idKey]);
            if (seen.has(id)) return [];
            try {
                const item = matchingItem(row, location, date);
                seen.add(id);
                return [{ id, ...item }];
            } catch { return []; }
        });
    }
    const lost = valid(items, "stored", "item_id", "found_location", "found_date");
    const missing = valid(reports, "searching", "report_id", "lost_location", "lost_date");
    const best = [];
    for (const a of lost) for (const b of missing) {
        const nameA = normalized(a.item_name), nameB = normalized(b.item_name);
        const kindA = category(nameA), kindB = category(nameB);
        if (kindA && kindB && kindA !== kindB) continue;
        const name = similarity(nameA, nameB);
        const description = similarity(normalized(a.description), normalized(b.description));
        if (name < .2 && description < .3) continue;
        const colorsA = new Set(normalized(a.item_name + a.description).match(/[青黒白赤緑黄桃茶紫灰]/g) ?? []);
        const colorsB = new Set(normalized(b.item_name + b.description).match(/[青黒白赤緑黄桃茶紫灰]/g) ?? []);
        const sharedColor = [...colorsA].some(color => colorsB.has(color));
        const color = sharedColor ? 10 : colorsA.size && colorsB.size ? -15 : 0;
        const place = similarity(normalized(a.found_location, true), normalized(b.lost_location, true));
        const days = (Date.parse(a.found_date) - Date.parse(b.lost_date)) / 86400000;
        const time = days >= 0 ? Math.max(0, 10 - days) : days >= -1 ? 1 : -5;
        const score = name * 50 + description * 20 + place * 10 + color + time;
        if (score < 20) continue;
        const { id: lostId, ...lostItem } = a;
        const { id: missingId, ...missingReport } = b;
        const body = { lost_item: lostItem, missing_report: missingReport };
        if (new TextEncoder().encode(JSON.stringify(body)).length > 16 * 1024) continue;
        best.push({ lost: a, missing: b, body, score });
        best.sort((left, right) => right.score - left.score || left.lost.id.localeCompare(right.lost.id) || left.missing.id.localeCompare(right.missing.id));
        best.length = Math.min(best.length, 3);
    }
    return best;
}

export function mountAutoMatching(root, { getLostItems, getMissingReports, invoke, matchingItem, summary, renderCard, safeText, errors, isManualBusy, onBusy }) {
    const search = root.querySelector("#matching-auto-search");
    if (!search) return { dispose() {}, refreshControls() {} };
    const run = root.querySelector("#matching-auto-run");
    const status = root.querySelector("#matching-auto-status");
    const candidatesView = root.querySelector("#matching-auto-candidates");
    const resultsView = root.querySelector("#matching-auto-results");
    let active = true, busy = false, revision = 0, candidates = [], results = [];
    function refreshControls() {
        search.disabled = !active || busy || isManualBusy();
        run.disabled = !active || busy || isManualBusy() || !candidates.length;
    }
    function setBusy(value) { busy = value; onBusy(value); refreshControls(); }
    function clearResults() { results = []; resultsView.replaceChildren(); resultsView.hidden = true; }
    function showCandidates() {
        const cards = candidates.map((pair, i) => {
            const card = document.createElement("article"); card.className = "matching-candidate";
            const title = document.createElement("h3"); title.textContent = `簡易検索候補 ${i + 1}（AI判定ではありません）`;
            const preview = document.createElement("pre");
            preview.textContent = `【落とし物】\n${summary(pair.lost, "found_location", "found_date")}\n\n【紛失物】\n${summary(pair.missing, "lost_location", "lost_date")}`;
            card.appendChild(title); card.appendChild(preview); return card;
        });
        candidatesView.replaceChildren(...cards);
    }
    function showResults() {
        const priority = { high: 0, medium: 1, low: 2 };
        const sorted = [...results].sort((a, b) => priority[a.data.match_level] - priority[b.data.match_level] || a.index - b.index);
        resultsView.replaceChildren(...sorted.map(({ pair, data }) => {
            const card = document.createElement("article");
            renderCard(card, data, [pair.lost, pair.missing]);
            const ids = document.createElement("p");
            ids.className = "matching-result-identifiers";
            ids.textContent = safeText(`落とし物の管理番号：${pair.lost.id} ／ 紛失物登録ID：${pair.missing.id}`);
            card.appendChild(ids);
            return card;
        }));
        resultsView.hidden = !results.length;
    }
    async function find() {
        if (!active || busy || isManualBusy()) return;
        const version = ++revision;
        candidates = []; candidatesView.replaceChildren(); clearResults(); setBusy(true);
        status.textContent = "候補を検索中です（Geminiは呼び出していません）…";
        try {
            const [items, reports] = await Promise.all([getLostItems(), getMissingReports()]);
            if (!active || version !== revision) return;
            candidates = rankMatchingCandidates(items, reports, matchingItem);
            showCandidates();
            status.textContent = candidates.length
                ? `送信予定：${candidates.length}組（最大3回）。候補の内容を確認して「AIでまとめて照合」を押してください。まだAIには送信していません。`
                : "有効な一致候補はありません。Geminiには送信しません。必要に応じて手動照合を利用してください。";
        } catch {
            if (active && version === revision) status.textContent = "候補の取得・検索に失敗しました。Geminiには送信していません。";
        } finally {
            if (active && version === revision) setBusy(false);
        }
    }
    async function compare() {
        if (!active || busy || isManualBusy() || !candidates.length) return;
        const selected = candidates.slice(0, 3);
        if (!window.confirm(`${selected.length}組を順番にAI照合します。最大3回の利用枠を消費する可能性があります。通信失敗時も消費する場合があります。送信内容に個人情報がないことを確認しましたか？`)) return;
        const version = ++revision;
        const current = () => active && version === revision;
        clearResults(); setBusy(true);
        let sent = 0;
        try {
            for (const [index, pair] of selected.entries()) {
                if (!current()) return;
                status.textContent = `AI照合中… ${index + 1}/${selected.length}組（順次実行）`;
                sent++;
                const response = await invoke("match-items", { body: pair.body });
                if (!current()) return;
                if (response.error || (response.response && !response.response.ok)) {
                    const context = response.error?.context ?? response.response;
                    const http = response.response?.status ?? context?.status;
                    let code;
                    if (typeof context?.clone === "function") {
                        try { code = (await context.clone().json())?.error; } catch { /* Never expose upstream content. */ }
                    }
                    if (!current()) return;
                    const message = Object.hasOwn(errors, code) ? errors[code]
                        : http === 429 ? "利用回数制限に達しました。" : http === 503 ? "サービスを利用できません。" : http === 401 || http === 403 ? "認証・管理者権限を確認してください。" : "AI照合に失敗しました。";
                    status.textContent = `HTTP ${Number.isInteger(http) ? http : "不明"}: ${message} 後続を中止しました。送信${sent}組・結果確認済み${results.length}組。自動再試行はしません。`;
                    return;
                }
                const data = response.data;
                if (!data || !["high", "medium", "low"].includes(data.match_level) || typeof data.reason !== "string" || !data.reason.trim() || data.reason.length > 1000) throw new Error("INVALID_AI_RESPONSE");
                results.push({ pair, index, data: { match_level: data.match_level, reason: data.reason.trim() } });
                showResults();
            }
            if (current()) status.textContent = `${results.length}組のAI照合が完了しました。高・中・低の順に表示しています。highも所有者の確定を意味しません。`;
        } catch {
            if (current()) status.textContent = `通信または応答確認に失敗したため後続を中止しました。送信${sent}組・結果確認済み${results.length}組。回数を消費している可能性があります。自動再試行はしません。`;
        } finally {
            if (current()) setBusy(false);
        }
    }
    search.addEventListener("click", find); run.addEventListener("click", compare);
    candidatesView.replaceChildren(); clearResults(); status.textContent = "検索ボタンで候補を抽出します。検索だけではAI利用枠を消費しません。"; refreshControls();
    return { refreshControls, dispose() {
        active = false; revision++; candidates = []; clearResults(); candidatesView.replaceChildren(); status.textContent = "";
        search.removeEventListener("click", find); run.removeEventListener("click", compare);
        setBusy(false);
    } };
}
