# データアクセス関数 利用ガイド

確認日：2026年12月13日。リポジトリ内の実装に基づく、画面・機能担当者向けのガイドです。
実DBのDDL・RLSや、デプロイ済みEdge Functionのバージョンを保証するものではありません。

## 1. 最初に確認すること

- 共通関数はES Modulesです。HTMLでは `<script type="module">` を使い、HTTPの開発サーバーで開いてください。
- 以下のimport例は、プロジェクト直下のHTML内に書く場合です。`js/` 内の画面用JSからなら `./auth.js` など、呼び出し元からの相対パスに直してください。
- データアクセス・認証関数は非同期です。`await` と `try/catch` を使ってください。
- サンプルは用途別の独立した例です。登録・更新・削除例をまとめて実行しないでください。
- IDは取得結果または画面の選択値から渡します。IDの型・必須カラム・参照制約の最終判断は実DBの仕様に従います。
- パスワード、セッション、トークン、エラー全体、個人情報をコンソールに出さないでください。
- ボタンを非表示にするだけでは権限対策になりません。DBのRLS・権限設定とEdge Functionの認可が必要です。

## 2. ファイルの役割

| ファイル | 役割 |
|---|---|
| `js/supabaseClient.js` | 接続済みの共通Supabaseクライアントを生成・公開する |
| `js/auth.js` | 新規登録、ログイン、ログアウト、現在ユーザーとプロフィールの取得 |
| `js/lostItems.js` | 落とし物の登録・取得・更新・削除、返却済み一覧 |
| `js/missingReports.js` | 紛失物の登録・取得・更新・削除、自己一覧、解決済みへの変更 |
| `js/applications.js` | 受け取り申請の登録・取得、状況変更、受け渡し日時設定 |
| `js/returns.js` | admin向け返却完了RPC。物品と対象申請を同一トランザクションで更新 |
| `js/dashboard.js` | 管理者向けの4項目の件数取得 |
| `js/dataAccessLogger.js` | 処理名と許可済みコードだけを出力する安全なログ処理 |
| `supabase/functions/match-items/index.ts` | 認証・admin確認・回数制限を行い、Geminiで1組を比較するサーバー側処理 |
| `index.html` | 開発用テスト画面。呼び出し方の参考。共通関数のライブラリではない |

`supabaseClient.js` は `supabaseClient`・`SUPABASE_URL`・`SUPABASE_KEY` をexportしています。
通常は `supabaseClient` または用途別の関数をimportし、画面ごとに新しいクライアントを作成しないでください。
接続情報の実値はこの資料には記載しません。Geminiの秘密キーはブラウザ側に置きません。

## 3. 共通の戻り値とエラー

| 種別 | 成功時 | 失敗時 |
|---|---|---|
| 一覧取得 | 行オブジェクトの配列。0件は `[]` | 例外をthrow |
| 詳細・登録・更新・削除 | 対象の1行オブジェクト | 例外をthrow |
| `getCurrentUser()` | Authユーザーまたは `null` | 通信等のエラーはthrow |
| `getUserProfile()` | DBプロフィールまたは未ログイン時の `null` | 通信・プロフィール取得失敗はthrow |
| `signUp()` / `signIn()` | Supabase Authの `data`。`user`・`session`を含む | 例外をthrow |
| `signOut()` | 戻り値なし（`undefined`） | 例外をthrow |
| `getDashboardCounts()` | 4項目の数値を持つオブジェクト | 例外をthrow |
| `functions.invoke()` | `{ data, error, ... }`。共通関数とは異なる | `error`の確認が必要。通信等でthrowされる場合もcatchする |

共通関数はSupabaseの `{ data, error }` をそのまま返しません。例えば一覧は
`const reports = await getMissingReports()` で受け取り、`const { data } = ...` とはしません。

詳細・変更操作は `.single()` を使用しています。対象なし・権限により対象行を取得できない場合などは、
通常 `null` ではなく例外になります。削除の戻り値も削除した行であり、真偽値や削除件数ではありません。
通信失敗時には操作済みか判断できない場合があるため、変更系処理を無条件に自動再試行しないでください。

### 一覧取得と安全な画面表示の基本例

HTMLに `loadButton` と `result` のIDを持つ要素がある場合の例です。

```javascript
import { getLostItems } from "./js/lostItems.js";

const button = document.getElementById("loadButton");
const output = document.getElementById("result");
button.addEventListener("click", async () => {
    if (button.disabled) return;
    button.disabled = true;
    try {
        const items = await getLostItems();
        // 実画面では必要な項目だけを表示する。innerHTMLでDBの文章を挿入しない。
        output.textContent = items.length
            ? items.map((item) => `${item.item_id}: ${item.item_name}`).join("\n")
            : "保管中の落とし物はありません";
    } catch (error) {
        // 任意のerror.messageやerror全体を表示・ログ出力しない。
        output.textContent = error?.code === "42501"
            ? "この操作を行う権限がありません"
            : "取得に失敗しました。ログイン状態と接続を確認してください";
    } finally {
        button.disabled = false;
    }
});
```

共通関数側でログを出す箇所があるため、画面で同じエラーを重複してログ出力する必要はありません。

## 4. 認証：auth.js

| 関数 | 引数 | 用途・戻り値 |
|---|---|---|
| `signUp(name, email, password)` | 氏名・メール・パスワードの文字列 | Auth新規登録。氏名をメタデータの `name` に設定し、Authの `data` を返す |
| `signIn(email, password)` | メール・パスワードの文字列 | パスワード認証。Authの `data` を返す |
| `signOut()` | なし | ログアウト。戻り値なし |
| `getCurrentUser()` | なし | Authでユーザーを確認。未ログインは `null` |
| `getUserProfile()` | なし | 自分の `users` 行の `user_id,name,role,created_at` を返す |

`getCurrentUser()` は `AuthSessionMissingError` を未ログインとして扱います。
その他のエラーを「未ログイン」と同一視せず、catchしてください。
ログイン済みなのに `users` 行がない場合、`getUserProfile()` はプロフィール取得エラーになります。
新規登録後の `public.users` 行作成・初期role設定は、コード上DBトリガーを前提としており、
`signUp()` 内で直接INSERTしているわけではありません。

以下の `name`・`email`・`password` は入力欄から受け取る値です。実値をソースに固定しないでください。

```javascript
import { signUp, signIn, signOut, getCurrentUser, getUserProfile } from "./js/auth.js";

// 各呼び出しは該当ボタンのイベント内でtry/catchして使う。
const registered = await signUp(name, email, password);
const registrationMessage = registered.session === null
    ? "確認メールを送信しました。メール認証後にログインしてください"
    : "新規登録に成功しました";

const signedIn = await signIn(email, password);
const loggedInUser = signedIn.user; // signedIn全体やsessionをログに出さない。
const user = await getCurrentUser();
const profile = user ? await getUserProfile() : null;
const canUseAdminButtons = profile?.role === "admin";

await signOut();
// 成功後に画面の一覧・詳細・入力内容・AI結果・保持データを消去する。
// ログアウト失敗時は成功扱いせず、エラーを表示する。
```

`fetchCurrentUser()` はファイル内部の関数で、他の画面からimportする対象ではありません。
roleはユーザーが変更できるメタデータではなく、`getUserProfile()` で取得したDB値を使います。

## 5. 落とし物：lostItems.js

| 関数 | 引数 | 用途・戻り値 |
|---|---|---|
| `getLostItems()` | なし | `status=stored`、`created_at`降順の配列 |
| `getLostItemById(itemId)` | 落とし物ID | 状態を限定せず、指定した1行 |
| `addLostItem(item)` | 登録カラムを持つオブジェクト | 登録した1行 |
| `updateLostItem(itemId, updates)` | ID・更新カラムのオブジェクト | 更新した1行 |
| `deleteLostItem(itemId)` | 落とし物ID | 削除した1行 |
| `getReturnedItems()` | なし | `status=returned`、`returned_at`降順の配列 |

対象は `lost_items` です。取得・変更結果は全列取得なので、画面表示時に必要な項目だけ選んでください。
これらの関数内にはログイン・admin確認がありません。画面で確認し、DBのRLSでも必ず制御します。

`addLostItem()` と `updateLostItem()` はオブジェクトをそのままDBに渡します。
任意のフォーム値を丸ごと渡さず、送信カラムを明示してください。
登録者は認証ユーザーの `id` を `registered_by` に設定します。
`storage_location` は現在の管理者更新テストで使用している保管場所のカラムです。
必須項目・型・初期値は実DBの仕様も確認してください。

```javascript
import { getCurrentUser, getUserProfile } from "./js/auth.js";
import {
    getLostItems, getLostItemById, addLostItem,
    updateLostItem, deleteLostItem, getReturnedItems
} from "./js/lostItems.js";

const user = await getCurrentUser();
if (!user) throw new Error("ログインが必要です");
const profile = await getUserProfile();
if (profile?.role !== "admin") throw new Error("管理者権限が必要です");

const storedItems = await getLostItems();
const detail = await getLostItemById(itemId); // itemIdは対象の選択値
const created = await addLostItem({
    item_name: "【テスト】青い傘",
    description: "持ち手が黒い",
    found_date: "2026-12-13T03:00:00.000Z", // 日本時間12:00
    found_location: "図書館入口",
    registered_by: user.id,
    status: "stored"
});
const updated = await updateLostItem(itemId, {
    item_name: "【テスト】青い傘",
    description: "持ち手が黒い",
    found_date: "2026-12-13T03:00:00.000Z",
    found_location: "図書館入口",
    storage_location: "事務室の棚A"
});
// 削除例は上の登録・更新例とは別のボタンで実行する。
if (window.confirm("選択した落とし物を削除しますか？")) {
    const deleted = await deleteLostItem(itemId);
}
const returnedItems = await getReturnedItems();
```

通常の情報更新に `status`・`returned_at`・`returned_to` を混ぜないでください。
これらを個別に変更しても、申請の完了と整合する返却完了処理にはなりません。

## 6. 紛失物：missingReports.js

| 関数 | 引数 | 用途・戻り値 |
|---|---|---|
| `getMissingReports()` | なし | 全体の `status=searching`、`created_at`降順の配列。RLSで見える範囲のみ |
| `getMissingReportById(reportId)` | 紛失物ID | 指定した1行。関数内の所有者絞り込みはない |
| `addMissingReport(report)` | 登録項目のオブジェクト | 登録した1行。`user_id`を認証ユーザー、`status`を`searching`に設定 |
| `updateMissingReport(reportId, updates)` | ID・更新項目 | 自分の対象を更新し、その1行を返す |
| `deleteMissingReport(reportId)` | 紛失物ID | 自分の対象を削除し、その1行を返す |
| `getMyMissingReports()` | なし | 自分の全状態の配列。解決済みも含み、`created_at`降順 |
| `resolveMissingReport(reportId)` | 紛失物ID | 自分の対象を `resolved` にして、その1行を返す |

対象は `missing_reports` です。返す列は以下に限定されています。

```text
report_id, item_name, description, image_path, lost_date,
lost_location, status, created_at
```

登録・通常更新で受け付けるのは `item_name, description, image_path, lost_date, lost_location` のみです。
その他の項目と値が `undefined` の項目は除外されます。更新可能項目が1つもなければエラーです。
画像のアップロード自体はこの関数に含まれません。`image_path` は保存済みパスを渡す項目です。

```javascript
import {
    getMissingReports, getMissingReportById, addMissingReport,
    updateMissingReport, deleteMissingReport, getMyMissingReports,
    resolveMissingReport
} from "./js/missingReports.js";

const searching = await getMissingReports();
const mine = await getMyMissingReports(); // 自分の一覧にはこちらを使う
const detail = await getMissingReportById(reportId);
const created = await addMissingReport({
    item_name: "【テスト】青い傘",
    description: "持ち手が黒い",
    lost_date: "2026-12-13T02:00:00.000Z",
    lost_location: "図書館"
}); // user_idやstatusは渡さない
const updated = await updateMissingReport(reportId, { description: "青色、持ち手が黒い" });
const resolved = await resolveMissingReport(reportId); // 見つかった場合の別操作
if (window.confirm("自分の紛失物登録を削除しますか？")) {
    const deleted = await deleteMissingReport(reportId);
}
```

登録・自己一覧・更新・削除・解決処理は関数内でもログインを確認します。
更新・削除・解決は `report_id` と自分の `user_id` の両方で絞り込みます。
adminであっても、この関数で他人の紛失物を編集する構成にはなっていません。
`getCurrentUserId()`・`pickEditableFields()` は内部関数です。

## 7. 受け取り申請：applications.js

| 関数 | 引数 | 用途・戻り値 |
|---|---|---|
| `createApplication(application)` | `item_id, preferred_datetime, message` のオブジェクト | 保管中の落とし物への申請を登録し、その1行を返す |
| `getApplications()` | なし | RLSで見える申請全体。`created_at`降順の配列。管理者向け |
| `getApplicationById(applicationId)` | 申請ID | 対象の1行。管理者向け詳細 |
| `getMyApplications()` | なし | 自分の `user_id` で絞り込んだ全状態の配列。`created_at`降順 |
| `updateApplicationStatus(applicationId, status)` | 申請ID・状態文字列 | `contacted` または `scheduled` に更新した1行 |
| `setAppointment(applicationId, datetime)` | 申請ID・日時文字列 | `appointment_datetime` と `status=scheduled` を更新した1行 |

対象は `applications` です。返す列は以下です。申請者の氏名・メール・`user_id` は返しません。

```text
application_id, item_id, preferred_datetime, appointment_datetime,
message, status, created_at, updated_at
```

全関数がログインを確認しますが、関数内でadminのrole確認はしていません。
管理者向けの呼び出しは画面でroleを確認し、実際の許可はDBのRLSで制限してください。

```javascript
import {
    createApplication, getMyApplications, getApplications,
    getApplicationById, updateApplicationStatus, setAppointment
} from "./js/applications.js";

// 学生の申請画面
const created = await createApplication({
    item_id: itemId,
    preferred_datetime: "2026-12-14T04:00:00.000Z", // 希望日時
    message: "【テスト】青い傘の受け取りを希望します"
});
const mine = await getMyApplications();

// 以下はadmin確認後の管理画面で使う。
const all = await getApplications();
const detail = await getApplicationById(applicationId);
const contacted = await updateApplicationStatus(applicationId, "contacted");
const scheduled = await updateApplicationStatus(applicationId, "scheduled");
const appointed = await setAppointment(applicationId, "2026-12-14T04:30:00.000Z");
// 更新後は再取得し、ID・状態・日時が期待どおりか確認する。
const checked = await getApplicationById(applicationId);
```

- 申請者IDは内部で認証ユーザーから設定し、初期状態は `pending` です。
- 申請対象が `stored` か事前確認します。ただし確認とINSERTは別通信なので、DB側でも競合時の整合性保証が必要です。
- `preferred_datetime` は学生の希望、`appointment_datetime` は管理者が設定する日時です。
- `createApplication()` の希望日時・申請内容の型や必須チェックは十分ではないため、画面でも検証してください。
- `setAppointment()` は空でなく `Date.parse()` 可能な文字列か確認しますが、タイムゾーン付き形式を強制していません。画面からISO形式を渡してください。
- `completed` は `updateApplicationStatus()` では指定できません。`setAppointment()` は返却完了処理でもありません。
- `getCurrentUserId()` は内部関数です。

## 8. ダッシュボード：dashboard.js

`getDashboardCounts()` は引数なしです。ログインを確認し、RLSで閲覧可能な行の件数を返します。
関数内のadmin判定はないため、管理者画面でのみ使ってください。

| キー | 数える対象 |
|---|---|
| `stored` | `lost_items.status=stored` |
| `applications` | `applications.status` が `pending, contacted, scheduled` のいずれか |
| `missingReports` | `missing_reports.status=searching` |
| `returned` | `lost_items.status=returned` |

```javascript
import { getDashboardCounts } from "./js/dashboard.js";
const counts = await getDashboardCounts();
document.getElementById("counts").textContent =
    `保管中 ${counts.stored}件／申請 ${counts.applications}件／` +
    `捜索中 ${counts.missingReports}件／返却済み ${counts.returned}件`;
```

0は正常な件数です。いずれかの取得エラーや件数不正があれば、部分的な成功結果は返さずthrowします。
4つの問い合わせは並列で、単一トランザクションの同一時点の集計ではありません。

## 9. ログイン・権限の整理

以下は画面で想定する利用区分です。実DBの許可範囲を断定する表ではありません。

| 操作 | 学生 | admin | 現在の共通関数での確認 |
|---|---|---|---|
| 新規登録・ログイン | 利用可 | 利用可 | Supabase Auth |
| 自分のプロフィール・ログアウト | 利用可 | 利用可 | Auth。未ログイン時のプロフィールはnull |
| 保管中一覧・必要な詳細の閲覧 | RLSで許可された範囲 | RLSで許可された範囲 | `lostItems.js` は認証確認なし |
| 落とし物登録・更新・削除・返却済み一覧 | 管理操作として画面で制限する | 管理画面で利用 | role確認なし。RLS必須 |
| 紛失物登録・自己一覧・自分の更新等 | 利用可 | 自分のデータに同じ関数を利用可 | 認証と所有者条件あり |
| 全捜索中一覧・紛失物詳細 | RLSで許可された範囲 | RLSで許可された範囲 | 認証・所有者条件なし |
| 申請登録・自分の申請一覧 | 利用可 | 必要に応じ自己操作 | 認証と内部での申請者設定・絞り込み |
| 全申請一覧・管理者詳細・状況変更・日時設定 | 管理操作として制限 | 利用可 | 認証のみ。role制限はRLSに依存 |
| ダッシュボード | 管理操作として制限 | 利用可 | 認証のみ。role制限はRLSに依存 |
| AI照合 | 不可 | 利用可 | Edgeで認証・DBのadmin確認、回数管理RPCでも再確認 |

プロフィール取得の失敗をadmin扱いしないでください。UIのrole確認だけで安全とは判断しません。
匿名のAuthユーザーもAI照合では拒否されます。

## 10. 日時の扱い

`datetime-local` の値にはタイムゾーンがありません。日本時間として受け取り、UTCのISO文字列に変換して渡します。
次はガイド内で定義する変換例であり、プロジェクトからimportする関数ではありません。

```javascript
function japaneseInputToIso(value) {
    // 入力例: 2026-12-13T12:00（日本時間）
    if (!/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(?::\d{2})?$/.test(value)) {
        throw new Error("日時の入力形式を確認してください");
    }
    const date = new Date(`${value}+09:00`);
    if (!Number.isFinite(date.getTime())) throw new Error("有効な日時を入力してください");
    return date.toISOString(); // 2026-12-13T03:00:00.000Z
}

const iso = japaneseInputToIso(document.getElementById("datetime").value);
const display = new Intl.DateTimeFormat("ja-JP", {
    timeZone: "Asia/Tokyo", dateStyle: "short", timeStyle: "short"
}).format(new Date(iso));
```

DBから受け取った `Z` や `+09:00` 付きの日時は `new Date(value).toISOString()` で変換できます。
すでにタイムゾーンのある文字列に、さらに `+09:00` を足さないでください。
日付だけ・タイムゾーンなしのDB値は勝手にUTCや日本時間と解釈せず、DB担当と型・意味を確認してください。
現在のデータアクセス関数は日時変換を一括代行しません。実DBの日時型も別途確認が必要です。

## 11. エラーログ：dataAccessLogger.js

`logDataAccessError(operation, error)` は同期関数で、戻り値はありません。
`operation` は固定の処理名、`error` は捕捉したエラーです。

```javascript
import { logDataAccessError } from "./js/dataAccessLogger.js";
// 新しい処理を実装するときのcatch内で使う例。
try {
    // その処理の実装
} catch (error) {
    logDataAccessError("新規画面の取得エラー", error);
    throw error; // 呼び出し元が必要な場合は元のエラーを伝える
}
```

- 許可リストにあるPostgreSQL/PostgRESTコード、または固定のエラー名だけを記録します。
- 未知のコードは `UNKNOWN_ERROR` です。全コードをそのまま出力する機能ではありません。
- `message, details, hint, stack` はログに出しません。
- `operation` にメール・氏名・ユーザーID・入力値を連結しないでください。
- 対象4ファイルで使用済みです。画面で追加ログを出す場合は重複に注意してください。
- これはログを安全にする処理であり、呼び出し元へ渡す例外の内容を削除する処理ではありません。

## 12. GeminiによるAI照合

### 呼び出し先と仕様

ブラウザからGeminiを直接呼ばず、共有クライアントの
`supabaseClient.functions.invoke("match-items", { body })` を使用します。
`matchItems()`・`requireAdmin()` などはEdge内の内部関数で、画面からimportしません。

必要な本文は次の形に厳密に限定されます。ID・氏名・メール・画像などの追加キーは渡しません。

```json
{
  "lost_item": {
    "item_name": "青い傘",
    "description": "持ち手が黒い",
    "found_location": "図書館入口",
    "found_date": "2026-12-13T03:00:00.000Z"
  },
  "missing_report": {
    "item_name": "青い傘",
    "description": "持ち手が黒い",
    "lost_location": "図書館",
    "lost_date": "2026-12-13T02:00:00.000Z"
  }
}
```

物品名100文字、特徴2000文字、場所200文字、日時40文字まで。各値は空でない文字列です。
日時はタイムゾーン付きISO 8601形式、本文全体は16KiB以内です。
成功結果は `{ match_level: "high" | "medium" | "low", reason: "日本語の理由" }` です。
`reason` は1〜1000文字です。本人確認や返却可否を確定する結果ではありません。

### 登録済みデータを1組送る例

以下は画面で選択済みの行 `selectedLostItem`・`selectedMissingReport` を使用する例です。
画面には `matchButton`・`matchResult` を用意してください。取得には `getLostItems()` と
`getMissingReports()` を使い、選択肢変更ではAIを呼ばず、ボタンのクリックでだけ実行します。

```javascript
import { supabaseClient } from "./js/supabaseClient.js";
import { getUserProfile } from "./js/auth.js";

const button = document.getElementById("matchButton");
const output = document.getElementById("matchResult");
button.addEventListener("click", async () => {
    if (button.disabled) return;
    button.disabled = true;
    try {
        const profile = await getUserProfile();
        if (profile?.role !== "admin") {
            output.textContent = "管理者としてログインしてください";
            return;
        }
        // selectedLostItem / selectedMissingReport は画面が保持する選択済みの行。
        const lost = selectedLostItem;
        const missing = selectedMissingReport;
        if (!lost || !missing) {
            output.textContent = "照合する2件を選択してください";
            return;
        }
        const body = {
            lost_item: {
                item_name: lost.item_name, description: lost.description,
                found_location: lost.found_location,
                found_date: new Date(lost.found_date).toISOString()
            },
            missing_report: {
                item_name: missing.item_name, description: missing.description,
                lost_location: missing.lost_location,
                lost_date: new Date(missing.lost_date).toISOString()
            }
        };
        const { data, error, response } = await supabaseClient.functions.invoke("match-items", { body });
        if (error) {
            // SDKのHTTPエラーではcontextがResponse。本文全体は表示しない。
            const errorResponse = error.context instanceof Response ? error.context : null;
            const status = response?.status ?? errorResponse?.status;
            const messages = {
                FORBIDDEN: "管理者権限が必要です",
                UNAUTHORIZED: "ログインし直してください",
                AI_DISABLED: "AI照合は停止中です",
                AI_DAILY_LIMIT: "本日の照合回数上限に達しました",
                AI_RATE_LIMITED: "AIサービス側の利用上限に達しました",
                USAGE_UNAVAILABLE: "回数管理を確認できませんでした"
            };
            let code;
            if (errorResponse) {
                try {
                    const payload = await errorResponse.clone().json();
                    if (typeof payload?.error === "string" && Object.hasOwn(messages, payload.error)) code = payload.error;
                } catch { /* 本文がJSONでなくても安全な汎用メッセージにする */ }
            }
            output.textContent = `HTTP ${status ?? "取得不可"}: ${code ? messages[code] : "照合に失敗しました"}`;
            return;
        }
        if (!data || !["high", "medium", "low"].includes(data.match_level) ||
            typeof data.reason !== "string" || !data.reason.trim() || data.reason.length > 1000) {
            output.textContent = "照合結果の形式を確認できませんでした";
            return;
        }
        output.textContent = `一致度: ${data.match_level}\n理由: ${data.reason}`;
    } catch {
        output.textContent = "入力・認証・通信を確認してください";
    } finally {
        button.disabled = false;
    }
});
```

この例には取得処理・選択UI・アカウント変更中の結果破棄を含めていません。
本画面では次節のユーザー切り替え対策も組み合わせてください。
登録済みの日時にタイムゾーンがあることを確認し、送信する4項目の文章自体にも個人情報を入力しないでください。
`index.html` の登録済みデータ照合は、必要項目だけを保持してプルダウンで1組を選ぶ実装の参考になります。

### サーバー側の順序・回数制限

1. Supabase AuthでJWTを検証し、匿名ではないユーザーIDを取得する。
2. 呼び出し元の認証情報で `public.users.role` を取得し、admin以外を拒否する。
3. 入力形式・停止スイッチ・Geminiキー設定を確認する。
4. 同じユーザーJWTで回数管理RPCを呼び出し、許可枠を消費する。
5. 許可された場合だけGeminiに1回送信し、結果の形式を検証する。

ローカルSQLの回数制限は1管理者につき1日20回・全体で1日100回、日本時間午前0時で日付切り替えです。
AIへの試行回数として扱い、Gemini通信失敗でも消費します。RPC応答喪失などでも消費済みの可能性があるため、自動再試行しません。
回数管理用RPCを画面から事前に呼ぶと枠を余分に消費するので、Edge Functionに任せてください。

サーバー設定には `GEMINI_MATCHING_ENABLED=true` と `GEMINI_API_KEY` が必要です。キーの値を画面や資料に記載しません。
認証用のSupabase環境設定と、`supabase/migrations/20261212000000_ai_matching_limits.sql` の適用も必要です。
公開RPCはINVOKER、実処理は非公開DEFINERの構成です。非公開スキーマをData APIに公開しません。
この資料の作成では設定・適用・デプロイ状況を確認していません。ローカル実装済みと、本番で利用可能な状態は区別してください。

### 主なHTTPエラー

失敗時のEdgeのJSONは `{ error: "コード", message: "安全な説明" }` です。
ただしゲートウェイ・通信障害の応答は別形式の可能性があります。

| HTTP | 主なコード | 対応 |
|---|---|---|
| 400 / 413 | `INVALID_INPUT` | 項目・文字数・本文サイズ・日時を確認 |
| 401 | `UNAUTHORIZED` | ログインし直す |
| 403 | `FORBIDDEN` | admin権限を確認 |
| 405 / 415 | `METHOD_NOT_ALLOWED` / `UNSUPPORTED_MEDIA_TYPE` | 呼び出し形式を確認 |
| 429 | `AI_DAILY_LIMIT` | 個人または全体の当日上限。翌日まで待つ |
| 429 | `AI_RATE_LIMITED` | Gemini側の利用上限。自動再試行しない |
| 500 | `SERVER_CONFIG_ERROR` / `INTERNAL_ERROR` | サーバー担当へ設定・処理確認を依頼 |
| 502 | `AI_REQUEST_FAILED` / `INVALID_AI_RESPONSE` | 上流の失敗または判定形式不正 |
| 503 | `AI_DISABLED` | 停止スイッチを確認 |
| 503 | `AUTH_UNAVAILABLE` / `AUTHORIZATION_UNAVAILABLE` / `USAGE_UNAVAILABLE` | 認証・権限・回数管理の確認失敗。AIは実行しない |
| 504 | `AI_UNAVAILABLE` | AI通信失敗・タイムアウト。枠は消費済み |

## 13. 画面実装とアカウント切り替え

`index.html` は開発用です。そこにある `updateAuthDisplay()`・`clearUserDisplay()`・`verifyAdminRole()` 等は
exportされた共通関数ではないため、別画面からimportできません。

各画面でも次を実装してください。

- `getCurrentUser()` と必要に応じ `getUserProfile()` で画面の利用可否を確認する。
- `supabaseClient.auth.onAuthStateChange()` でログアウト・アカウント変更を検知する。
- 一覧・詳細・AI結果・入力欄・選択候補・メモリ内データを前ユーザーから引き継がない。
- ログアウト前に開始した非同期処理の結果を、別ユーザーの画面へ後から描画しない。
  `index.html` は表示のバージョン番号で古い処理の描画を抑止している。
- 同じユーザーのトークン更新では不必要に表示を消さない。
- Auth変更コールバック内では非同期のAuth問い合わせを行わず、画面状態の更新にとどめる。
- 操作中のボタンを無効化し、更新・削除は結果を確認する。削除には確認ダイアログを設ける。
- `【テスト】` の付与はテスト画面で行っている。データアクセス関数が自動付与するわけではない。

## 14. 未実装・引き渡し時の確認事項

2026年12月14日、`completeLostItemReturn(itemId, options = {})` と返却用SQLをローカルに追加しました。
引数・戻り値・適用前提は [返却完了処理](return-completion.md) を参照してください。Supabaseへの適用・画面接続は未実施です。

| 項目 | 現在の状態 |
|---|---|
| 返却完了の専用処理 | ローカル実装済み。SQL適用前に既存RLS・GRANTの確認が必要。管理画面は未接続 |
| 複数テーブルをまとめる返却トランザクション | 返却専用RPCに実装。既存の一般更新関数を順番に呼ぶ方法は使わない |
| 申請なしの返却・AI照合からの返却確定 | 申請なしの学生への返却RPCを実装。管理者の対面確認後に実行し、AIから自動確定しない |
| 画像アップロード | 対象共通関数には未実装。パス項目の保存だけではファイルはアップロードされない |
| 学生向けの独立した申請詳細関数 | ない。`getApplicationById()` は管理者向けの説明・RLS前提。学生詳細の要否は担当間で確認する |
| adminによる他人の紛失物の編集 | 自己操作用関数は所有者で絞るため非対応。必要なら別途仕様調整する |
| AI自動・一括照合、照合履歴のDB保存 | 未実装。現状は選択・入力した1組の比較と表示のみ |
| 全データのページ分割 | 現在の一覧関数にページ指定引数はない。件数が増えた場合は仕様調整が必要 |

引き渡し前には、実DBのカラム型・制約・RLS、users作成トリガー、学生のrole変更禁止、
Edge Functionのデプロイ版と環境設定、回数管理SQLの適用状況を担当者間で確認してください。
本ガイドはこれらの設定を変更するものではありません。

## 15. ローカルでの確認方法

実通信を行わない既存テストがあります。Node.js実行環境を用意して使います。

```powershell
node --experimental-vm-modules tests/data-access-logging.test.mjs
node tests/index.auth-view.test.mjs
# 以下のEdgeテストはNode.js 22.13以降を使用
node supabase/functions/match-items/index.test.mjs
```

SQLのローカル検証は `supabase/tests/ai_matching_limits.test.mjs` の先頭コメントを参照してください。
テストの成功は実DBのRLS・デプロイ状態の確認を代替しません。
