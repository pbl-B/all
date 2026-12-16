import { supabaseClient } from "./supabaseClient.js";
import { logDataAccessError } from "./dataAccessLogger.js";

// ユーザー情報は結合せず、申請の表示に必要な列だけ返す。
const APPLICATION_COLUMNS =
    "application_id,item_id,preferred_datetime,appointment_datetime,message,status,created_at,updated_at";

async function getCurrentUserId() {
    const { data, error } = await supabaseClient.auth.getUser();

    if (error) {
        throw error;
    }
    if (!data.user) {
        throw new Error("ログインが必要です。");
    }
    return data.user.id;
}

// ① 学生が受け取り申請を登録
export async function createApplication(application) {
    try {
        const userId = await getCurrentUserId();
        if (!application || typeof application !== "object" || Array.isArray(application)) {
            throw new Error("申請内容はオブジェクトで指定してください。");
        }
        const { item_id, preferred_datetime, message } = application;
        if (item_id === undefined || item_id === null || item_id === "") {
            throw new Error("申請対象の落とし物IDを指定してください。");
        }

        const { data: item, error: itemError } = await supabaseClient
            .from("lost_items")
            .select("item_id,status")
            .eq("item_id", item_id)
            .single();

        if (itemError) {
            throw itemError;
        }
        if (item.status !== "stored") {
            throw new Error("保管中の落とし物にのみ申請できます。");
        }

        // 確認後に状態が変わる可能性もあるため、DB側でも登録時の条件を保証すること。
        // ID・作成日時・更新日時はDB側の自動設定を利用する。
        const { data, error } = await supabaseClient
            .from("applications")
            .insert({ item_id, preferred_datetime, message, user_id: userId, status: "pending" })
            .select(APPLICATION_COLUMNS)
            .single();

        if (error) {
            throw error;
        }
        return data;
    } catch (error) {
        logDataAccessError("受け取り申請登録エラー", error);
        throw error;
    }
}

// ② 管理者向け一覧（全件の閲覧権限はDB側のRLSで制御する）
export async function getApplications() {
    try {
        await getCurrentUserId();
        const { data, error } = await supabaseClient
            .from("applications")
            .select(APPLICATION_COLUMNS)
            .order("created_at", { ascending: false });

        if (error) {
            throw error;
        }
        return data;
    } catch (error) {
        logDataAccessError("受け取り申請一覧取得エラー", error);
        throw error;
    }
}

// ③ 管理者向け詳細（閲覧権限はDB側のRLSで制御する）
export async function getApplicationById(applicationId) {
    try {
        await getCurrentUserId();
        const { data, error } = await supabaseClient
            .from("applications")
            .select(APPLICATION_COLUMNS)
            .eq("application_id", applicationId)
            .single();

        if (error) {
            throw error;
        }
        return data;
    } catch (error) {
        logDataAccessError("受け取り申請詳細取得エラー", error);
        throw error;
    }
}

// ④ 自分が行った申請だけを取得（DB側のRLSでも所有者を制限すること）
export async function getMyApplications() {
    try {
        const userId = await getCurrentUserId();
        const { data, error } = await supabaseClient
            .from("applications")
            .select(APPLICATION_COLUMNS)
            .eq("user_id", userId)
            .order("created_at", { ascending: false });

        if (error) {
            throw error;
        }
        return data;
    } catch (error) {
        logDataAccessError("自分の受け取り申請一覧取得エラー", error);
        throw error;
    }
}

// ⑤ 管理者が対応状況を変更（更新権限はDB側のRLSで管理者に限定すること）
export async function updateApplicationStatus(applicationId, status) {
    try {
        await getCurrentUserId();
        if (status !== "contacted" && status !== "scheduled") {
            throw new Error("対応状況にはcontactedまたはscheduledのみ指定できます。");
        }

        const { data, error } = await supabaseClient
            .from("applications")
            .update({ status })
            .eq("application_id", applicationId)
            .select(APPLICATION_COLUMNS)
            .single();

        if (error) {
            throw error;
        }
        return data;
    } catch (error) {
        logDataAccessError("受け取り申請状況更新エラー", error);
        throw error;
    }
}

// ⑥ 管理者が受け渡し日時を確定（更新権限はDB側のRLSで管理者に限定すること）
export async function setAppointment(applicationId, datetime) {
    try {
        await getCurrentUserId();
        if (typeof datetime !== "string" || datetime.trim() === "" ||
            Number.isNaN(Date.parse(datetime))) {
            throw new Error("受け渡し日時は有効な日時文字列で指定してください。");
        }

        const { data, error } = await supabaseClient
            .from("applications")
            .update({ appointment_datetime: datetime, status: "scheduled" })
            .eq("application_id", applicationId)
            .select(APPLICATION_COLUMNS)
            .single();

        if (error) {
            throw error;
        }
        return data;
    } catch (error) {
        logDataAccessError("受け渡し日時登録エラー", error);
        throw error;
    }
}
