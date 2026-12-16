# 返却完了処理

## 追加したものと適用前提

- SQL: `supabase/migrations/20261214000000_complete_lost_item_return.sql`
- JS: `js/returns.js` の `completeLostItemReturn(itemId, options = {})`
- 既存データアクセス関数・画面・Gemini処理・4テーブルの構造は変更しない。
- SQLはローカルで作成しただけであり、Supabaseへの適用・デプロイは行っていない。
- 管理者が対面確認後に明示操作する。AI判定から自動実行しない。

## 呼び出し契約

```javascript
import { completeLostItemReturn } from "./js/returns.js";

// A: 申請あり。申請者のUUIDはDBで取得する。
const returned = await completeLostItemReturn("123", { applicationId: "456" });

// B: 申請なし。実際に確認・選択した学生UUIDを渡す。
// Aとは別の操作例。両方を続けて実行しないこと。
// await completeLostItemReturn("123", { recipientUserId: selectedStudentId });
```

画面ではtry/catch・ボタン連打防止・確認ダイアログ・アカウント切り替え時の結果破棄を実装する。
既存の `getUserProfile()` によるadmin判定はUI用で、最終認可はDB関数が行う。
IDは文字列推奨。安全な整数Numberとbigintも受け付けるが、桁落ちしたNumberは拒否する。
IDの範囲はPostgreSQL bigintの範囲。返却結果のIDは文字列である。

`options.applicationId` と `options.recipientUserId` は省略時null。
申請なしの場合は返却相手UUIDが必須。
申請ありでUUIDも指定した場合は、申請者と一致する必要がある。
申請なしの場合は学生に限定し、申請ありの場合は既存申請の申請者を使用する。

RPCの引数は `p_item_id bigint, p_application_id bigint default null, p_recipient_user_id uuid default null`。
管理者ID・返却日時・任意の状態は渡さない。
RPCは1回のみで、自動再試行しない。成功は以下の1オブジェクト。

```json
{
  "item_id": "123",
  "status": "returned",
  "returned_at": "2026-12-14T03:00:00+00:00",
  "returned_to": "00000000-0000-0000-0000-000000000002",
  "application_id": "456",
  "application_status": "completed"
}
```

申請なしでは `application_id` と `application_status` はnull。
元のSupabase例外・通信例外は呼び出し元へそのままthrowする。
不正な成功応答も成功扱いしない。ただしDBはコミット済みの可能性があるため、再取得で確認する。
ログには固定の処理名と既存の安全なロガーのコードだけを記録する。

## DBの認可と処理

公開関数は `SECURITY INVOKER`、固定の空search_path、スキーマ付き参照。
`auth.uid()` と `public.users.role` でadminを確認する。PUBLIC・anon・service_roleの実行権限は付けず、
authenticatedだけに実行を許可する。学生は関数内でも拒否する。

既存RLSとテーブル権限は変更しない。したがって、実DBのadminには次が必要。

- usersの自分と返却相手を参照できること（申請者・学生の存在確認）。
- 対象lost_itemsとapplicationsを参照し、行ロック・更新できること。
- lost_itemsのstatus/returned_at/returned_toとapplicationsのstatusを更新できること。
- UPDATE後のreturned/completed行がRLSのWITH CHECK・参照条件でも許可されること。

ユーザーから提示された型・状態値に基づいて実装したが、実際のRLS・GRANTは未提示。
INVOKERで動作する模擬ポリシーと権限不足時の拒否は検証済みであり、実DBとの適合性はDB担当が確認する。
自分のプロフィールしか読めないRLS等では、学生が存在していても返却相手確認で失敗する。
権限不足を理由に自動的にDEFINERや秘密キーへ切り替えることはしない。
もし既存ポリシーの都合でINVOKERが使えなければ、DB担当のレビュー後、最小権限の専用ロールと
非公開DEFINER＋公開INVOKERの別設計が必要。そのSQLは今回含めていない。

処理は物品→対象申請の順にFOR UPDATEでロックする。
保管中・返却項目が未設定であること、対象申請との物品・相手の一致、申請が
pending/contacted/scheduledのいずれかであることを検証する。
申請なしの指定でも、その学生・物品に有効な申請がある場合は `APPLICATION_SELECTION_REQUIRED` とし、
申請を明示選択してもらう。複数申請を自動選択しない。

ロック後のDB実時刻をtimestamptzで記録し、物品と任意の対象申請だけを更新する。
更新件数・更新結果を検証し、エラーは例外にして全体をロールバックする。
対象以外の申請・missing_reports・受け渡し予定日時は変更しない。

## 主なエラー

PostgRESTではPTxxxのSQLSTATEがHTTP xxxになる。業務識別子は固定のmessageに入る。
UIでは既知の識別子だけを日本語へ変換し、生のエラー全体を表示・ログ出力しないこと。

| SQLSTATE | message例 | 意味 |
|---|---|---|
| PT401 | AUTHENTICATION_REQUIRED | 未認証 |
| PT403 | ADMIN_REQUIRED | adminではない、または自分のroleを参照できない |
| PT400 | ITEM_ID_REQUIRED / RECIPIENT_REQUIRED | 必須値不足 |
| PT404 | ITEM_NOT_FOUND_OR_NOT_VISIBLE / APPLICATION_NOT_FOUND_OR_NOT_VISIBLE | 対象なし・RLSで不可視 |
| PT404 | RECIPIENT_NOT_FOUND_OR_NOT_VISIBLE / STUDENT_RECIPIENT_NOT_FOUND_OR_NOT_VISIBLE | 相手なし・Bで学生でない・RLSで不可視 |
| PT409 | ITEM_ALREADY_RETURNED / ITEM_NOT_STORED | 二重返却または状態不正 |
| PT409 | APPLICATION_ITEM_MISMATCH / RECIPIENT_MISMATCH | 対応関係不一致 |
| PT409 | APPLICATION_NOT_ACTIVE / APPLICATION_RECIPIENT_MISSING | 申請状態・申請者が不正 |
| PT409 | APPLICATION_SELECTION_REQUIRED | 対応する有効申請の選択が必要 |
| PT409 | INCONSISTENT_RETURN_FIELDS | 保管中なのに返却項目が設定済み |
| PT409 | ITEM_RETURN_NOT_APPLIED / APPLICATION_COMPLETION_NOT_APPLIED | 更新0件・更新結果不正 |
| 42501等 | DB由来 | GRANT・RLS・その他DB制約による拒否 |

## 防げる競合と、別途対策が必要な競合

このRPC同士の同一物品への返却は行ロックで直列化し、先行コミット後の後続は返却済みとして拒否する。
申請更新に失敗した場合は物品更新も取り消される。タイムアウト等で結果不明なら再取得し、盲目的に再試行しない。

ただし既存の汎用更新経路をこのRPCだけで制限することはできない。

- `updateLostItem()` は任意の更新項目を受け付ける。RLS・列権限等が許せば、返却済み情報の変更・差し戻しが可能。
- `updateApplicationStatus()` / `setAppointment()` は完了状態からの再変更をDBクエリ条件で禁止していない。
- `createApplication()` の保管状態確認とINSERTは別通信。返却前に確認し、返却コミット後にINSERTされる競合を防がない。
  外部キーは参照先の存在を守るが、status=storedの条件までは守らない。
- 申請なし経路の既存申請チェックは、並行して新規作成される申請までは防げない。
- 実行中のadminのrole変更について、継続的な権限失効の同期までは行わない。

完全なライフサイクル保護には、DB担当とRLS・列権限・全書き込み経路の条件を確認し、必要に応じて
同じロック規約のRPC経由への統一やDB側の状態遷移ガードを別途設計する。今回は既存関数・RLS・トリガーを変更しない。
返却相手の存在・参照先削除の整合性は、既存returned_to外部キーにも依存する。

## 適用とテスト

1. DB担当が上記RLS・GRANTと既存トリガー、外部キーの削除時動作を確認する。
2. 新規SQLをレビューし、承認後にSupabaseへ適用する（今回未実施）。
3. テスト環境で学生・adminのJWTからRPCを試し、別接続の同時実行を検証する。
4. 対面確認用の管理画面へ接続する。学生の任意検索関数・画面は今回追加していない。

```powershell
node --experimental-vm-modules tests/returns.test.mjs
# PGliteを用意し、そのdist/index.jsの絶対パスを設定する
$env:PGLITE_MODULE_PATH = 'C:\path\to\pglite\dist\index.js'
node supabase/tests/complete_lost_item_return.test.mjs
```

SQLテストはWASM PostgreSQLで型・RLS・ロール・SQL本体を実行し、Authとポリシーは模擬する。
PGliteの同時要求は単一接続でキュー処理される。JSテストの競合もロックをモデル化した模擬であり、
本番PostgreSQLの複数接続間の待機・デッドロック・分離レベルの検証を代替しない。
