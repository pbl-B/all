// Dependencies are injected so authorization can be tested without network access.
export function createAdminAccess({ getCurrentUser, getUserProfile, deny, allow }) {
    let revision = 0;
    function invalidate(message = "管理者権限を確認しています…") {
        revision += 1;
        deny(message);
    }
    async function check() {
        invalidate();
        const current = revision;
        try {
            const user = await getCurrentUser();
            if (current !== revision) return;
            if (!user) { deny("ログインが必要です。ログイン後に開き直してください。"); return; }
            const profile = await getUserProfile();
            if (current !== revision) return;
            if (profile?.user_id !== user.id || profile.role !== "admin") {
                deny("管理者権限が必要です。");
                return;
            }
            const latestUser = await getCurrentUser();
            if (current !== revision) return;
            if (latestUser?.id !== user.id) {
                deny("認証状態が変わりました。ページを再読み込みしてください。");
                return;
            }
            allow();
        } catch {
            if (current === revision) deny("認証・権限の確認に失敗しました。再読み込みしてください。");
        }
    }
    return { check, invalidate };
}