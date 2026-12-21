// ログ専用。message/details/hint/stackや認証情報は参照・出力しない。
// 未知のコードはそのまま出さず、固定文字列に置き換える。
const SAFE_CODES = new Set([
    "23502", "23503", "23505", "23514", "22P02", "22007", "22008",
    "42501", "40001", "40P01", "57014", "53300", "08006",
    "PGRST000", "PGRST001", "PGRST002", "PGRST003",
    "PGRST100", "PGRST102", "PGRST116", "PGRST200", "PGRST202", "PGRST204",
]);
const SAFE_NAMES = new Set([
    "TypeError", "AbortError", "TimeoutError",
    "AuthSessionMissingError", "AuthApiError", "AuthRetryableFetchError",
]);

export function logDataAccessError(operation, error) {
    let code = "UNKNOWN_ERROR";
    try {
        const errorCode = error?.code;
        if (typeof errorCode === "string" && SAFE_CODES.has(errorCode)) {
            code = errorCode;
        } else {
            const errorName = error?.name;
            if (typeof errorName === "string" && SAFE_NAMES.has(errorName)) code = errorName;
        }
    } catch {
        // 不正なgetter等でも、元の例外を呼び出し元へ渡す処理を妨げない。
    }
    // operationには各呼び出し箇所の固定の処理名だけを渡す。
    console.error(`${operation} [${code}]`);
}
