// Initialized only after the shared guard has verified the administrator.
function japanDate(value) {
    if (value == null || value === "") return "未設定";
    const date = new Date(value);
    if (!Number.isFinite(date.getTime())) return "日時不明";
    const parts = new Intl.DateTimeFormat("en-GB", {
        timeZone: "Asia/Tokyo", year: "numeric", month: "2-digit", day: "2-digit",
        hour: "2-digit", minute: "2-digit", hourCycle: "h23"
    }).formatToParts(date);
    const p = Object.fromEntries(parts.map(({ type, value }) => [type, value]));
    return `${p.year}/${p.month}/${p.day} ${p.hour}:${p.minute}`;
}

export function mountAdminMissingList(root, getMissingReports) {
    const list = root.querySelector("#missing-list");
    const status = root.querySelector("#missing-list-status");
    if (!list || !status) return () => {};
    let active = true;
    list.replaceChildren();
    status.textContent = "紛失物一覧を読み込み中です…";
    void (async () => {
        try {
            const reports = await getMissingReports();
            if (!active) return;
            if (!Array.isArray(reports) || reports.some(row => !row || typeof row !== "object" || Array.isArray(row))) {
                throw new Error("Invalid missing reports");
            }
            const rows = reports.map(report => {
                const row = document.createElement("tr");
                const state = report.status === "searching" ? "捜索中" : report.status === "resolved" ? "解決済み" : "不明";
                for (const value of [report.report_id, report.item_name, report.lost_location, japanDate(report.lost_date), state]) {
                    const cell = document.createElement("td");
                    cell.textContent = value == null || value === "" ? "未設定" : String(value);
                    row.appendChild(cell);
                }
                return row;
            });
            list.replaceChildren(...rows);
            status.textContent = reports.length ? "" : "現在捜索中の紛失物登録はありません。";
        } catch {
            if (!active) return;
            list.replaceChildren();
            status.textContent = "紛失物一覧を取得できませんでした。時間をおいてページを再読み込みしてください。";
        }
    })();
    return () => {
        active = false;
        list.replaceChildren();
        status.textContent = "";
    };
}
