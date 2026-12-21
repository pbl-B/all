const EDIT_FIELDS = ["item_name", "description", "found_location", "found_date", "storage_location"];

export function toJapanInput(value) {
    if (value == null || value === "") return "";
    const time = Date.parse(value);
    if (!Number.isFinite(time)) throw new Error("保存済みの発見日時が不正です。");
    return new Date(time + 9 * 60 * 60 * 1000).toISOString().slice(0, -1);
}

export function buildItemUpdates(values, original) {
    const updates = {};
    for (const field of EDIT_FIELDS) {
        if (typeof values[field] !== "string") throw new Error("入力内容を確認してください。");
        if (field !== "found_date") updates[field] = values[field].trim();
    }
    if (!updates.item_name) throw new Error("落とし物名を入力してください。");
    const input = values.found_date;
    if (!input) {
        if (original.found_date != null && original.found_date !== "") {
            throw new Error("設定済みの発見日時は空欄にできません。");
        }
        // Nullability is not declared in the available schema. Preserve unset values.
    } else {
        const match = /^(\d{4}-\d{2}-\d{2}T\d{2}:\d{2})(?::(\d{2})(?:\.(\d{1,3}))?)?$/.exec(input);
        if (!match) throw new Error("発見日時を正しく入力してください。");
        const normalized = `${match[1]}:${match[2] ?? "00"}.${(match[3] ?? "").padEnd(3, "0")}`;
        const date = new Date(`${normalized}+09:00`);
        if (!Number.isFinite(date.getTime()) || toJapanInput(date.toISOString()) !== normalized) {
            throw new Error("発見日時を正しく入力してください。");
        }
        updates.found_date = input === toJapanInput(original.found_date)
            ? original.found_date : date.toISOString();
    }
    return updates;
}

export function mountItemEditor(root, updateLostItem, onSaved) {
    const form = root.querySelector("#item-edit-form");
    if (!form) return { clear() {}, setItem() {}, dispose() {} };
    const edit = root.querySelector("#item-detail-edit");
    const cancel = root.querySelector("#item-edit-cancel");
    const save = root.querySelector("#item-edit-save");
    const status = root.querySelector("#item-edit-status");
    const values = root.querySelector("#item-detail-values");
    const inputs = Object.fromEntries(EDIT_FIELDS.map(field => [field, form.querySelector(`[name="${field}"]`)]));
    let current = null, revision = 0, active = true, busy = false;
    function setBusy(value) {
        busy = value;
        save.disabled = cancel.disabled = value;
        for (const input of Object.values(inputs)) input.disabled = value;
    }
    function clear() {
        revision++;
        current = null;
        form.hidden = true;
        edit.hidden = true;
        status.textContent = "";
        for (const input of Object.values(inputs)) input.value = "";
        setBusy(false);
    }
    function setItem(item) {
        clear();
        if (!active) return;
        current = { ...item };
        edit.hidden = item.status !== "stored";
    }
    function start() {
        if (!active || !current || busy || current.status !== "stored") return;
        try {
            for (const field of EDIT_FIELDS) inputs[field].value = field === "found_date"
                ? toJapanInput(current[field]) : String(current[field] ?? "");
            form.hidden = false;
            values.hidden = true;
            edit.hidden = true;
            status.textContent = "";
            inputs.item_name.focus();
        } catch {
            status.textContent = "保存済みの日時を確認できないため編集できません。";
        }
    }
    function cancelEdit() {
        if (!active || busy) return;
        for (const input of Object.values(inputs)) input.value = "";
        revision++;
        form.hidden = true;
        values.hidden = false;
        edit.hidden = !current || current.status !== "stored";
        status.textContent = "";
    }
    async function submit(event) {
        event.preventDefault();
        if (!active || !current || form.hidden || busy) return;
        let updates;
        try {
            updates = buildItemUpdates(Object.fromEntries(EDIT_FIELDS.map(field => [field, inputs[field].value])), current);
            if (!form.reportValidity()) return;
        } catch (error) {
            status.textContent = error.message;
            return;
        }
        if (!window.confirm("この落とし物の登録情報を更新しますか？（返却状態は変更しません）")) return;
        const itemId = current.item_id, version = revision;
        const isCurrent = () => active && revision === version;
        setBusy(true);
        status.textContent = "保存中です…";
        let committed = false;
        try {
            const result = await updateLostItem(itemId, updates);
            if (!isCurrent()) return;
            committed = true;
            if (!result || String(result.item_id) !== String(itemId)) throw new Error("Invalid update result");
            await onSaved(itemId, isCurrent);
        } catch {
            if (!isCurrent()) return;
            status.textContent = committed
                ? "保存結果を確認できませんでした。更新済みの可能性があります。詳細を開き直して確認してください。"
                : "保存に失敗しました。通信・権限を確認し、更新済みでないか詳細を開き直して確認してください。";
        } finally {
            if (isCurrent()) setBusy(false);
        }
    }
    edit.addEventListener("click", start);
    cancel.addEventListener("click", cancelEdit);
    form.addEventListener("submit", submit);
    clear();
    return { clear, setItem, isEditing: () => !form.hidden || busy, dispose() {
        active = false;
        clear();
        edit.removeEventListener("click", start);
        cancel.removeEventListener("click", cancelEdit);
        form.removeEventListener("submit", submit);
    } };
}
