import { supabaseClient } from "./supabaseClient.js";
import { logDataAccessError } from "./dataAccessLogger.js";

// 管理者ホーム用。管理者の閲覧権限はDB側のRLSで制御すること。
// 件数はRLSで閲覧を許可された行だけが対象になる。
export async function getDashboardCounts() {
    try {
        const { data: authData, error: authError } = await supabaseClient.auth.getUser();
        if (authError) {
            throw authError;
        }
        if (!authData.user) {
            throw new Error("ログインが必要です。");
        }

        // head: trueで行データを取得せず、正確な件数だけ取得する。
        const results = await Promise.all([
            supabaseClient
                .from("lost_items")
                .select("*", { count: "exact", head: true })
                .eq("status", "stored"),
            supabaseClient
                .from("applications")
                .select("*", { count: "exact", head: true })
                .in("status", ["pending", "contacted", "scheduled"]),
            supabaseClient
                .from("missing_reports")
                .select("*", { count: "exact", head: true })
                .eq("status", "searching"),
            supabaseClient
                .from("lost_items")
                .select("*", { count: "exact", head: true })
                .eq("status", "returned")
        ]);

        for (const result of results) {
            if (result.error) {
                throw result.error;
            }
            if (!Number.isInteger(result.count) || result.count < 0) {
                throw new Error("件数を取得できませんでした。");
            }
        }

        const [stored, applications, missingReports, returned] = results;
        return {
            stored: stored.count,
            applications: applications.count,
            missingReports: missingReports.count,
            returned: returned.count
        };
    } catch (error) {
        logDataAccessError("管理者ホーム件数取得エラー", error);
        throw error;
    }
}
