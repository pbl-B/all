// Called exclusively by the shared auth guard after admin authorization.
function formatFoundDate(value) {
    if (value == null) return "";
    const date = new Date(value);
    if (Number.isNaN(date.getTime())) return String(value);

    const parts = new Intl.DateTimeFormat("en-GB", {
        timeZone: "Asia/Tokyo",
        year: "numeric",
        month: "2-digit",
        day: "2-digit",
        hour: "2-digit",
        minute: "2-digit",
        hourCycle: "h23"
    }).formatToParts(date);
    const formatted = Object.fromEntries(parts.map(({ type, value: part }) => [type, part]));
    return `${formatted.year}/${formatted.month}/${formatted.day} ${formatted.hour}:${formatted.minute}`;
}

export function mountAdminItemsList(root, getLostItems) {
    const list = root.querySelector("#item-list");
    const status = root.querySelector("#item-list-status");
    if (!list || !status) return () => {};

    let active = true;
    list.replaceChildren();
    status.textContent = "保管中の落とし物を読み込み中です…";

    void (async () => {
        try {
            const items = await getLostItems();
            if (!active) return;
            if (!Array.isArray(items)) throw new Error("Invalid lost items");

            list.replaceChildren();
            if (items.length === 0) {
                status.textContent = "現在保管中の落とし物はありません";
                return;
            }

            const rows = items.map(item => {
                const row = document.createElement("tr");
                for (const value of [item.item_id, item.item_name, item.found_location, formatFoundDate(item.found_date)]) {
                    const cell = document.createElement("td");
                    cell.textContent = value == null ? "" : String(value);
                    row.appendChild(cell);
                }
                return row;
            });
            list.replaceChildren(...rows);
            status.textContent = "";
        } catch {
            if (!active) return;
            list.replaceChildren();
            status.textContent = "保管中の落とし物を取得できませんでした。時間をおいて再度お試しください。";
        }
    })();

    return () => {
        active = false;
        list.replaceChildren();
        status.textContent = "";
    };
}
