import { supabaseClient } from "./supabaseClient.js";
import { logDataAccessError } from "./dataAccessLogger.js";

function bigintId(value) {
    if (typeof value === "number" && !Number.isSafeInteger(value)) throw new Error("IDは桁落ちしない文字列で指定してください");
    if (!["string", "number", "bigint"].includes(typeof value)) throw new Error("IDを指定してください");
    const text = String(value).trim();
    if (!/^-?\d+$/.test(text)) throw new Error("IDは整数で指定してください");
    const id = BigInt(text);
    if (id < -9223372036854775808n || id > 9223372036854775807n) throw new Error("IDがbigintの範囲外です");
    return id.toString();
}

/**
 * 管理者が対面確認後に実行する返却RPC。申請ありは申請者をDBで決定する。
 * itemId/applicationId: bigintの文字列推奨。recipientUserId: 申請なしの場合に必須。
 * 成功時は返却結果1オブジェクト。失敗時は元の例外。自動再試行しない。
 */
export async function completeLostItemReturn(itemId, options = {}) {
    try {
        if (!options || typeof options !== "object" || Array.isArray(options)) throw new Error("返却オプションをオブジェクトで指定してください");
        const id = bigintId(itemId);
        const applicationId = options.applicationId == null ? null : bigintId(options.applicationId);
        let recipientUserId = options.recipientUserId ?? null;
        if (recipientUserId !== null) {
            if (typeof recipientUserId !== "string" || !/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(recipientUserId)) {
                throw new Error("返却相手のUUIDを正しく指定してください");
            }
            recipientUserId = recipientUserId.toLowerCase();
        }
        if (applicationId === null && recipientUserId === null) throw new Error("申請なしの場合は返却相手のUUIDが必要です");

        // 管理者ID・日時・状態は渡さず、DBの認可とトランザクションに任せる。
        const { data, error } = await supabaseClient.rpc("complete_lost_item_return", {
            p_item_id: id, p_application_id: applicationId, p_recipient_user_id: recipientUserId,
        });
        if (error) throw error;
        if (!data || Array.isArray(data) || data.item_id !== id || data.status !== "returned" ||
            typeof data.returned_to !== "string" ||
            !/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(data.returned_to) ||
            (recipientUserId !== null && data.returned_to.toLowerCase() !== recipientUserId) ||
            typeof data.returned_at !== "string" || !/(?:Z|[+-]\d{2}:\d{2})$/i.test(data.returned_at) ||
            !Number.isFinite(Date.parse(data.returned_at)) || data.application_id !== applicationId ||
            data.application_status !== (applicationId === null ? null : "completed")) {
            // コミット済みの可能性があるため、画面は再取得で確認する。
            throw new Error("返却結果を確認できませんでした。対象を再取得してください。自動再試行しないでください");
        }
        return data;
    } catch (error) {
        logDataAccessError("返却完了エラー", error);
        throw error;
    }
}
