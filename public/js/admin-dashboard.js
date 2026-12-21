// Called exclusively by the shared auth guard after admin authorization.
export function mountAdminDashboard(root, getDashboardCounts) {
    const panel = root.querySelector("[data-dashboard]");
    if (!panel) return () => {};
    const status = panel.querySelector("[data-dashboard-status]");
    const fields = ["stored", "applications", "returned", "missingReports"];
    const counters = fields.map(key => panel.querySelector(`[data-count="${key}"]`));
    let active = true;
    counters.forEach(counter => { counter.textContent = "—"; });
    status.textContent = "件数を読み込み中です…";
    void (async () => {
        try {
            const counts = await getDashboardCounts();
            if (!active) return;
            if (!fields.every(key => Number.isSafeInteger(counts?.[key]) && counts[key] >= 0)) {
                throw new Error("Invalid dashboard counts");
            }
            counters.forEach((counter, index) => {
                counter.textContent = `${counts[fields[index]]}件`;
            });
            status.textContent = "";
        } catch {
            if (!active) return;
            counters.forEach(counter => { counter.textContent = "—"; });
            status.textContent = "件数を取得できませんでした。ページを再読み込みしてください。";
        }
    })();
    return () => {
        active = false;
        counters.forEach(counter => { counter.textContent = ""; });
        status.textContent = "";
    };
}
