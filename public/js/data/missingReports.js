import { supabaseClient } from "./supabaseClient.js";
import { logDataAccessError } from "./dataAccessLogger.js";

// 登録者の個人情報やユーザーIDは返さず、紛失物の表示に必要な列だけ取得する。
const REPORT_COLUMNS =
    "report_id,item_name,description,image_path,lost_date,lost_location,status,created_at";
const EDITABLE_FIELDS = [
    "item_name", "description", "image_path", "lost_date", "lost_location"
];

// 所有者の絞り込みに加えて、DB側のRLSでもアクセス権限を制御すること。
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

function pickEditableFields(input) {
    if (!input || typeof input !== "object" || Array.isArray(input)) {
        throw new Error("紛失物の情報はオブジェクトで指定してください。");
    }

    const values = {};
    for (const field of EDITABLE_FIELDS) {
        if (Object.prototype.hasOwnProperty.call(input, field) && input[field] !== undefined) {
            values[field] = input[field];
        }
    }
    return values;
}

// ① 探している紛失物一覧を取得
export async function getMissingReports() {
    try {
        const { data, error } = await supabaseClient
            .from("missing_reports")
            .select(REPORT_COLUMNS)
            .eq("status", "searching")
            .order("created_at", { ascending: false });

        if (error) {
            throw error;
        }
        return data;
    } catch (error) {
        logDataAccessError("紛失物一覧取得エラー", error);
        throw error;
    }
}

// ② 指定した紛失物の詳細を取得
export async function getMissingReportById(reportId) {
    try {
        const { data, error } = await supabaseClient
            .from("missing_reports")
            .select(REPORT_COLUMNS)
            .eq("report_id", reportId)
            .single();

        if (error) {
            throw error;
        }
        return data;
    } catch (error) {
        logDataAccessError("紛失物詳細取得エラー", error);
        throw error;
    }
}

// ③ 新しい紛失物を登録（ID・登録日時はDBの自動設定を利用）
export async function addMissingReport(report) {
    try {
        const userId = await getCurrentUserId();
        const values = pickEditableFields(report);
        const { data, error } = await supabaseClient
            .from("missing_reports")
            .insert({ ...values, user_id: userId, status: "searching" })
            .select(REPORT_COLUMNS)
            .single();

        if (error) {
            throw error;
        }
        return data;
    } catch (error) {
        logDataAccessError("紛失物登録エラー", error);
        throw error;
    }
}

// ④ 自分が登録した紛失物の情報を編集
export async function updateMissingReport(reportId, updates) {
    try {
        const userId = await getCurrentUserId();
        const values = pickEditableFields(updates);
        if (Object.keys(values).length === 0) {
            throw new Error("更新できる項目が指定されていません。");
        }

        const { data, error } = await supabaseClient
            .from("missing_reports")
            .update(values)
            .eq("report_id", reportId)
            .eq("user_id", userId)
            .select(REPORT_COLUMNS)
            .single();

        if (error) {
            throw error;
        }
        return data;
    } catch (error) {
        logDataAccessError("紛失物編集エラー", error);
        throw error;
    }
}

// ⑤ 自分が登録した紛失物を削除
export async function deleteMissingReport(reportId) {
    try {
        const userId = await getCurrentUserId();
        const { data, error } = await supabaseClient
            .from("missing_reports")
            .delete()
            .eq("report_id", reportId)
            .eq("user_id", userId)
            .select(REPORT_COLUMNS)
            .single();

        if (error) {
            throw error;
        }
        return data;
    } catch (error) {
        logDataAccessError("紛失物削除エラー", error);
        throw error;
    }
}

// ⑥ 自分が登録した紛失物一覧を取得（解決済みを含む）
export async function getMyMissingReports() {
    try {
        const userId = await getCurrentUserId();
        const { data, error } = await supabaseClient
            .from("missing_reports")
            .select(REPORT_COLUMNS)
            .eq("user_id", userId)
            .order("created_at", { ascending: false });

        if (error) {
            throw error;
        }
        return data;
    } catch (error) {
        logDataAccessError("自分の紛失物一覧取得エラー", error);
        throw error;
    }
}

// ⑦ 自分が登録した紛失物を解決済みに変更
export async function resolveMissingReport(reportId) {
    try {
        const userId = await getCurrentUserId();
        const { data, error } = await supabaseClient
            .from("missing_reports")
            .update({ status: "resolved" })
            .eq("report_id", reportId)
            .eq("user_id", userId)
            .select(REPORT_COLUMNS)
            .single();

        if (error) {
            throw error;
        }
        return data;
    } catch (error) {
        logDataAccessError("紛失物解決処理エラー", error);
        throw error;
    }
}
