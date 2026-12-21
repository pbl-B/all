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

export function mountAdminItemsList(root, getLostItems, getLostItemById) {
    const list = root.querySelector("#item-list");
    const status = root.querySelector("#item-list-status");
    if (!list || !status) return () => {};

    let active = true;
    const dialog = root.querySelector("#item-detail-dialog");
    const detailStatus = root.querySelector("#item-detail-status");
    const detailValues = root.querySelector("#item-detail-values");
    const closeButton = root.querySelector("#item-detail-close");
    const fields = ["item_id", "item_name", "description", "found_location", "found_date", "storage_location", "status"];
    let detailRevision = 0;
    function clearDetails() {
        detailRevision++;
        if (!dialog) return;
        detailStatus.textContent = "";
        detailValues.hidden = true;
        for (const field of fields) dialog.querySelector(`[data-item-field="${field}"]`).textContent = "";
    }
    function closeDetails() {
        clearDetails();
        if (dialog?.open) dialog.close();
    }
    function onCancel(event) { event.preventDefault(); closeDetails(); }
    function onClose() { if (!dialog.open) clearDetails(); }
    closeButton?.addEventListener("click", closeDetails);
    dialog?.addEventListener("cancel", onCancel);
    dialog?.addEventListener("close", onClose);
    async function showDetails(itemId) {
        if (!active || !dialog || typeof getLostItemById !== "function") return;
        clearDetails();
        const revision = detailRevision;
        detailStatus.textContent = "詳細情報を読み込み中です…";
        if (!dialog.open) dialog.showModal();
        try {
            const item = await getLostItemById(itemId);
            if (!active || revision !== detailRevision) return;
            if (!item) {
                detailStatus.textContent = "対象の落とし物は見つかりませんでした。";
                return;
            }
            if (String(item.item_id) !== String(itemId)) throw new Error("Mismatched item");
            for (const field of fields) {
                let value = item[field];
                if (field === "found_date") value = formatFoundDate(value);
                if (field === "status") value = ({ stored: "保管中（stored）", returned: "返却済み（returned）" })[value] ?? value;
                dialog.querySelector(`[data-item-field="${field}"]`).textContent = value == null || value === "" ? "未設定" : String(value);
            }
            detailValues.hidden = false;
            detailStatus.textContent = "";
        } catch (error) {
            if (!active || revision !== detailRevision) return;
            detailStatus.textContent = error?.code === "PGRST116"
                ? "対象の落とし物を取得できませんでした。存在しないか、閲覧権限がない可能性があります。"
                : "詳細情報を取得できませんでした。時間をおいて再度お試しください。";
        }
    }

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
                const action = document.createElement("td");
                const button = document.createElement("button");
                button.type = "button";
                button.textContent = "詳細";
                button.addEventListener("click", () => { void showDetails(item.item_id); });
                action.appendChild(button);
                row.appendChild(action);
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
        closeDetails();
        closeButton?.removeEventListener("click", closeDetails);
        dialog?.removeEventListener("cancel", onCancel);
        dialog?.removeEventListener("close", onClose);
        list.replaceChildren();
        status.textContent = "";
    };
}
