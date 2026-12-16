# 機能一覧

[進捗表と調査順](review-progress.md) · [工程別プロンプト](codex-review-prompts.md)

9カテゴリー・26機能をコードと画面定義から整理した調査用の索引です。確認観点には異常時の挙動や未検証の条件も含みます。優先度は影響範囲とデータ消失時の影響を基にした目安です。バグの有無や仕様は調査時に確認してください。修正したチケットに対応する `develop` と `main` のコミットは、`develop` の[進捗表](review-progress.md)から参照できます。

機能番号は個別の範囲を示し、調査IDは関連機能をまとめて記録するフォルダー名です。プロンプトの〈機能ID〉には**調査ID**を使います。表中の単独のJSファイル名は `js/timetable/` 配下です。ただし `events.js` は `js/events.js`、`shared/` は `js/shared/`、`sw.js` はルートです。

## A イベント管理

| 番号 | 機能・個別ID | 優先度 | 調査ID | 調査の起点 | 確認観点 |
|---|---|---|---|---|---|
| A-01 | イベント一覧・選択 `event-list` | 高 | `event-library` | events.html、events.js の makeEventCard | 収録分と取込分の一覧、件数、空状態、読み込み失敗、イベント指定URLからの遷移。 |
| A-02 | イベントJSONインポート `event-import` | 最優先 | `event-library` | events.js、shared/validation.js | 雛形の取得、ファイル選択、解析、検証エラー、収録キーとの衝突、上書き確認と取消、保存失敗。 |
| A-03 | 取込済みイベント管理 `event-management` | 高 | `event-library` | events.js、shared/event-library.js | 保存済みデータの取得・置換・削除、確認の取消、一覧の再描画、同じキーで再登録した場合の個人設定。 |
| A-04 | イベントJSON書き出し `event-export` | 中 | `event-library` | events.js の makeEventCard | 保存済みデータの取得失敗、ファイル名・内容、ダウンロード、再取込でのデータ一致。 |

## B データ管理・初期化

| 番号 | 機能・個別ID | 優先度 | 調査ID | 調査の起点 | 確認観点 |
|---|---|---|---|---|---|
| B-01 | 起動・イベント読み込み `app-initialization` | 最優先 | `app-model` | index.html、app.js、model.js の loadSelectedEvent | event パラメーターの指定・省略・不正値、収録分と取込分の選択、設定復元順、初期描画、失敗・遅延時の表示。 |
| B-02 | JSON形式と検証 `data-validation` | 最優先 | `data-validation` | shared/validation.js の validate・validateCatalog | カタログ、イベント、日付、ステージ、出演者、出演枠の必須項目・型・キー重複・参照先・時刻境界。収録JSONと雛形も照合。 |
| B-03 | 内部データ生成・再構築 `schedule-model` | 最優先 | `app-model` | model.js の makeSlots・rebuildSchedule | ステージと出演枠のID生成、日付・出演者との対応、時刻変換、元データの保持、調整・中止の反映と再構築の繰り返し。 |

## C タイムテーブル表示

| 番号 | 機能・個別ID | 優先度 | 調査ID | 調査の起点 | 確認観点 |
|---|---|---|---|---|---|
| C-01 | タブ・日付・表示モード切替 `navigation` | 高 | `navigation-filter` | app.js の switchDay・switchTab・switchScheduleMode | 日付、タイムテーブル・出演者・予定メモ、全体・マイタイテ、リスト・表の切替。調整モードと選択状態の維持・解除。 |
| C-02 | 全体タイムテーブル描画 `timeline-grid` | 最優先 | `timeline-grid` | timeline.js の renderGrid・positionSlots | 時間軸と列、ヘッダー、短時間枠、重複・隣接枠の位置と幅、★・変更・中止表示、手入力列、再描画。 |
| C-03 | ステージ・エリア絞り込み `stage-filter` | 中 | `navigation-filter` | app.js の renderStageFilters・toggleCategoryStages | パネルの開閉、個別・一括切替、ライブ・特典会・縁日・手入力、選択数、全解除、日付変更後の表示。 |
| C-04 | 現在時刻・時刻シミュレーション `timeline-clock` | 高 | `timeline-clock` | clock.js、app.js | 手動スライダー、自動同期と解除、タイマーの重複、範囲外時刻、全体とマイタイテの時刻線・スクロール。 |

## D マイタイテ

| 番号 | 機能・個別ID | 優先度 | 調査ID | 調査の起点 | 確認観点 |
|---|---|---|---|---|---|
| D-01 | 出演枠の★選択・保存・復元 `selection` | 最優先 | `selection` | selection.js、model.js の restoreSelections | 未選択→★→★★→未選択、一覧・詳細・表からの操作、件数と各画面の同期、旧形式の復元、更新で消えた枠。 |
| D-02 | リスト表示 `my-schedule-list` | 高 | `my-schedule` | timeline.js の renderMySchedule | 日付別の抽出、時刻順、★の段階、重複表示、終了と開始が同時の枠、変更・中止、選択なしの状態。 |
| D-03 | 表形式表示 `my-schedule-grid` | 高 | `my-schedule` | timeline.js の renderMyGrid・packActsAlgorithm | 選択枠の時間軸、重複時の列分割と幅、変更・中止、時刻線、スクロール、リストとの表示一致。 |

## E 出演者

| 番号 | 機能・個別ID | 優先度 | 調査ID | 調査の起点 | 確認観点 |
|---|---|---|---|---|---|
| E-01 | 一覧・検索 `artist-directory` | 中 | `artists` | artists.js の renderArtistDirectory | 五十音・英字・その他の分類、名前・ヨミガナ・備考の検索とクリア、該当なし、出演回数、バッジからの★操作。 |
| E-02 | 詳細・出演スケジュール `artist-detail` | 中 | `artists` | artists.js の showArtistDetailModal | 詳細の開閉、複数日・複数ステージの出番、変更・中止、★の操作と他画面への反映。 |

## F 出演スケジュール調整

| 番号 | 機能・個別ID | 優先度 | 調査ID | 調査の起点 | 確認観点 |
|---|---|---|---|---|---|
| F-01 | 出演枠単位の時刻変更・中止 `act-adjustment` | 高 | `adjustments` | adjustments.js の openActAdjustment、model.js | 調整モード、当初時刻、入力検証、時刻保存、中止と取消、個別解除、復元後の各画面への反映。 |
| F-02 | ステージ単位の一括調整・中止 `stage-adjustment` | 最優先 | `adjustments` | adjustments.js の shiftStageSchedule | 当初の順序での範囲指定、±5・10・15分の連続変更、日付境界、全体中止と取消、個別調整との優先関係、全解除と復元。 |

## G 個人予定

| 番号 | 機能・個別ID | 優先度 | 調査ID | 調査の起点 | 確認観点 |
|---|---|---|---|---|---|
| G-01 | 手入力予定 `manual-entry` | 高 | `personal` | personal.js、timeline.js | 手入力列からの追加・編集・削除、名称・時刻・メモ、取消、不正入力、重複配置、イベント・日付別の保存と復元。 |
| G-02 | 予定メモ `schedule-memo` | 高 | `personal` | personal.js の renderScheduleMemos、model.js | メモ一覧、追加・編集・削除、入力チェック、日付連動、手入力予定との分離、画面切替後と再起動後の復元。 |

## H オフライン・PWA

| 番号 | 機能・個別ID | 優先度 | 調査ID | 調査の起点 | 確認観点 |
|---|---|---|---|---|---|
| H-01 | Service Worker・オフライン起動 `offline-cache` | 最優先 | `offline` | sw.js、manifest.webmanifest | 登録、インストール、有効化、アプリ資材と収録データのキャッシュ、世代切替、通信なしでの再起動、ホーム画面からの入口。 |
| H-02 | イベントデータ更新・再読み込み `event-update` | 最優先 | `offline` | sw.js の updateData・refresh、offline-ui.js | 最新版確認、取得・検証、差分判定、更新途中の通信断、旧データでの復旧、再読み込み、個人設定との整合、取込分の除外。 |
| H-03 | 保存状態表示・復旧 `offline-status` | 高 | `offline` | shared/offline.js、offline-ui.js、events.js | Service Workerとの通信、両画面の保存件数・状態・確認日時、準備中・失敗・再試行、利用不可の環境。 |

## I 共通処理

| 番号 | 機能・個別ID | 優先度 | 調査ID | 調査の起点 | 確認観点 |
|---|---|---|---|---|---|
| I-01 | ブラウザー内保存・復元・互換性 `local-storage` | 最優先 | `local-storage` | model.js、shared/event-library.js、各保存元 | イベントごとのキー分離、★・調整・手入力・予定メモ・取込JSONの保存形式、旧形式・破損・容量不足、削除・再取込後の整合性。 |
| I-02 | 共通UI・操作性・エラー表示 `common-ui` | 中 | `common-ui` | ui.js、index.html、events.html | 通知・アラート、モーダルの開閉、フォーカスとキーボード、時刻表記、文字のエスケープ、再描画と操作状態。 |
| I-03 | レスポンシブ表示・レイアウト `responsive-layout` | 中 | `common-ui` | assets/css/timetable.css、styles/input.css、scripts/build-offline-css.ps1 | スマホからPCまでの画面幅、回転、縦横スクロール、固定見出し、長い名前・短い枠、モーダル、アイコン・フォント、CSS再生成。 |

## 機能をまたぐ確認

- **データの入口**　収録データ・取込・オンライン更新で同じ不正データをどう扱うかを比較します。形式の共通ルールは B-02、取込操作は A-02、更新失敗からの復旧は H-02 に記録します。
- **出演枠の同一性**　B-03 で枠の識別方法を確認し、D-01 の★と F の調整が、再構築やデータ更新後も意図した枠に対応するかを追います。保存形式やキーの共通課題は I-01 に集約します。
- **表示の一致**　同じ枠を全体表、マイタイテの表とリスト、出演者一覧・詳細で比較します。★、時間変更、中止、日付切替を組み合わせて確認します。
- **オフライン**　初回取得、通信を切った状態での再起動、更新失敗、再試行後の再読み込みを区別します。アプリ資材のキャッシュと個人設定の保存は別々に確認します。

同じ原因が複数の調査で見つかった場合は修正を担当する単位を一つ決め、他の単位から該当チケットへリンクします。
