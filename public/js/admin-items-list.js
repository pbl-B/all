import { mountItemEditor } from "./admin-item-editor.js";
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

export function mountAdminItemsList(root, getLostItems, getLostItemById, updateLostItem, deleteLostItem) {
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
    let currentDetail = null, deleting = false;
    const deleteButton = root.querySelector("#item-detail-delete");
    const editor = mountItemEditor(root, updateLostItem, async (itemId, isCurrent) => {
        const listOK = await refreshList();
        if (!isCurrent()) return;
        await showDetails(itemId, listOK ? "保存成功" : "保存後の一覧取得に失敗しました。ページを再読み込みしてください。");
    });
    function clearDetails() {
        detailRevision++;
        currentDetail = null;
        if (deleteButton) deleteButton.hidden = true;
        editor.clear();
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
    async function showDetails(itemId, message = "") {
        if (!active || deleting || !dialog || typeof getLostItemById !== "function") return;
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
            currentDetail = { ...item };
            if (deleteButton) { deleteButton.hidden = item.status !== "stored"; deleteButton.disabled = false; }
            editor.setItem(item);
            detailValues.hidden = false;
            detailStatus.textContent = message;
        } catch (error) {
            if (!active || revision !== detailRevision) return;
            detailStatus.textContent = error?.code === "PGRST116"
                ? "対象の落とし物を取得できませんでした。存在しないか、閲覧権限がない可能性があります。"
                : "詳細情報を取得できませんでした。時間をおいて再度お試しください。";
        }
    }

    async function deleteCurrentItem() {
        if (!active || deleting || !currentDetail || currentDetail.status !== "stored" || editor.isEditing?.()) return;
        const item = { ...currentDetail };
        if (!window.confirm(`管理番号: ${item.item_id}\n物品名: ${item.item_name ?? "未設定"}\nこの落とし物を完全に削除します。元に戻せません。削除しますか？`)) return;
        const revision = detailRevision;
        const isCurrent = () => active && detailRevision === revision;
        deleting = true;
        deleteButton.disabled = true;
        editor.clear();
        detailStatus.textContent = "削除前に状態を確認しています…";
        let attempted = false;
        try {
            const latest = await getLostItemById(item.item_id);
            if (!isCurrent()) return;
            if (!latest || String(latest.item_id) !== String(item.item_id) || latest.status !== "stored") {
                detailStatus.textContent = "対象が存在しないか、保管中ではないため削除できません。詳細を開き直してください。";
                deleteButton.hidden = true;
                currentDetail = null;
                return;
            }
            detailStatus.textContent = "削除中です…";
            attempted = true;
            const result = await deleteLostItem(item.item_id);
            if (!isCurrent()) return;
            if (!result || String(result.item_id) !== String(item.item_id) || result.status !== "stored") {
                throw new Error("Invalid deletion result");
            }
            closeDetails();
            const closedRevision = detailRevision;
            const refreshed = await refreshList(item.item_id);
            if (active && closedRevision === detailRevision && refreshed) {
                status.textContent = "削除成功。一覧から対象が消えたことを確認しました。";
            }
        } catch (error) {
            if (!isCurrent()) return;
            detailStatus.textContent = error?.code === "23503"
                ? "関連する受け取り申請などがあるため削除できません。関連データを確認してください。"
                : attempted
                    ? "削除結果を確認できませんでした。通信・権限を確認し、一覧を再取得してください。自動再試行はしません。"
                    : "削除前の状態確認に失敗しました。削除は実行していません。";
            editor.setItem(item);
        } finally {
            deleting = false;
            if (isCurrent()) deleteButton.disabled = false;
        }
    }
    deleteButton?.addEventListener("click", deleteCurrentItem);
    list.replaceChildren();
    status.textContent = "保管中の落とし物を読み込み中です…";

    let listRevision = 0;
    async function refreshList(deletedId = null) {
        const version = ++listRevision;
        try {
            const items = await getLostItems();
            if (!active || version !== listRevision) return false;
            if (!Array.isArray(items)) throw new Error("Invalid lost items");

            list.replaceChildren();
            if (items.length === 0) {
                status.textContent = "現在保管中の落とし物はありません";
                return true;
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
            if (deletedId !== null && items.some(item => String(item.item_id) === String(deletedId))) {
                status.textContent = "削除後も対象が一覧に残っています。削除結果を確認してください。";
                return false;
            }
            status.textContent = "";
            return true;
        } catch {
            if (!active || version !== listRevision) return false;
            list.replaceChildren();
            status.textContent = "保管中の落とし物を取得できませんでした。時間をおいて再度お試しください。";
            return false;
        }
    }
    void refreshList();

    return () => {
        active = false;
        editor.dispose();
        deleteButton?.removeEventListener("click", deleteCurrentItem);
        closeDetails();
        closeButton?.removeEventListener("click", closeDetails);
        dialog?.removeEventListener("cancel", onCancel);
        dialog?.removeEventListener("close", onClose);
        list.replaceChildren();
        status.textContent = "";
    };
}
