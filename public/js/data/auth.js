import { supabaseClient } from "./supabaseClient.js";

// エラーの詳細には認証情報が含まれる可能性があるため、ログには処理名だけを残す。
// 呼び出し元には元のエラーを渡すが、セッションやパスワードをログに出さないこと。

// ① 学生の新規登録。メール認証待ちの場合は戻り値のsessionがnullになる。
export async function signUp(name, email, password) {
    try {
        const { data, error } = await supabaseClient.auth.signUp({
            email,
            password,
            options: { data: { name } }
        });

        if (error) {
            throw error;
        }
        // public.usersへの登録とrole=studentの設定はDB側のトリガーが担当する。
        // roleをユーザーが変更できるメタデータから取得しないこと。
        return data;
    } catch (error) {
        console.error("新規登録エラー");
        throw error;
    }
}

// ② メールアドレスとパスワードでログイン
export async function signIn(email, password) {
    try {
        const { data, error } = await supabaseClient.auth.signInWithPassword({
            email,
            password
        });

        if (error) {
            throw error;
        }
        return data;
    } catch (error) {
        console.error("ログインエラー");
        throw error;
    }
}

// ③ ログアウト。成功時は戻り値なし。
export async function signOut() {
    try {
        const { error } = await supabaseClient.auth.signOut();

        if (error) {
            throw error;
        }
    } catch (error) {
        console.error("ログアウトエラー");
        throw error;
    }
}

// 通信エラー等を未ログインとして扱わず、セッション不在だけをnullにする。
async function fetchCurrentUser() {
    const { data, error } = await supabaseClient.auth.getUser();

    if (error) {
        if (error.name === "AuthSessionMissingError") {
            return null;
        }
        throw error;
    }
    return data.user ?? null;
}

// ④ 現在ログインしているユーザーを取得
export async function getCurrentUser() {
    try {
        return await fetchCurrentUser();
    } catch (error) {
        console.error("ログインユーザー取得エラー");
        throw error;
    }
}

// ⑤ 自分のプロフィールだけを取得。閲覧権限とroleの変更制限はDB側のRLSで保証する。
export async function getUserProfile() {
    try {
        const user = await fetchCurrentUser();
        if (!user) {
            return null;
        }

        const { data, error } = await supabaseClient
            .from("users")
            .select("user_id,name,role,created_at")
            .eq("user_id", user.id)
            .single();

        if (error) {
            throw error;
        }
        return data;
    } catch (error) {
        console.error("ユーザープロフィール取得エラー");
        throw error;
    }
}
