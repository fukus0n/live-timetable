# 02 起動・イベント読み込み・内部データ構築の実装調査

## 調査基準と範囲

- 2026-12-16、`develop` の `f417a361800d51402f49b6c6fe360b5639de7bb2`。初回の状態確認では作業ツリーに差分なし。調査中に統括による `docs/review-progress.md` の変更を確認した。対象のコード・配信データ・テストに追跡済み差分や未追跡ファイルはなかった。[進捗表](../../review-progress.md)
- B-01 はイベント一覧のリンク・直接URL・ホーム画面用URLを入口とし、収録／取込の選択、設定の復元、全体表の初期描画、失敗・遅延・再読み込みまでを追う。B-03 は受理済みのイベントを入口とし、日付・ステージ・出演者・時刻の対応、枠ID、元の時刻の保持、調整と中止を重ねた後の保存と再構築を追う。[機能一覧](../../feature-list.md#b-データ管理初期化)
- 形式の受理条件は調査01、イベントの取込・削除・書き出しはA、個人設定全体の保存互換性はI-01、Service Workerのインストールや更新はH、各画面固有の描画はC〜Gで扱う。ここでは起動とモデルに関わる呼び出し先までを記録した。[README](../../../README.md) [統括手順](../../review-coordinator.md) [①の手順](../../codex-review-prompts.md#L24)
- 統括が同じ基準コードで `node --test tests/offline.test.cjs` を実行し、全13件が合格した。以下の「実測」は、既存テストの範囲と担当の追加実測を区別した。追加実測はローカルの一時HTTPサーバーと新規Playwright Chromiumコンテキスト、メモリ上の通信差し替え・雛形のコピーを使用した。Service Workerを遮断し、利用者の保存領域や収録ファイルに書き込まずに実施した。

## B-01 起動・イベント読み込み

### 入口とイベント選択

| 操作・条件 | 状態変化、通信・保存、画面への到達 | 確認 |
|---|---|---|
| 一覧のカード、直接URL、ホーム画面用の起動URL | 収録・取込とも `makeEventCard` が `./index.html?event=` とURLエンコード済みのキーへのリンクを生成する。マニフェストの `start_url` はクエリのない `./index.html`。タイテの「イベント一覧」から戻って別イベントを開く場合もページ遷移から起動し直す。 | コード確認済み。既存テストは直接URLと取込カード、追加実測は直接URLと取込カードを操作。インストール済みアプリのアイコンからの起動は未実測。[events.js](../../../js/events.js#L41) [manifest.webmanifest](../../../manifest.webmanifest#L6) [index.html](../../../index.html#L65) |
| クエリを解析する前 | `index.html` は全画面の読込パネルを表示してモジュールを読み込む。`app.js` が `window.__morimoriStartupStarted` を立てて `startTimetable` を呼び、`initData` から `loadSelectedEvent` に入る。最初にカタログを取得し、HTTP成功・JSON解析・`validateCatalog` を通過した場合にだけ選択へ進む。カタログには1件以上が必要。 | コード確認済み。追加実測でカタログHTTP 503による起動失敗を確認。[index.html](../../../index.html#L20) [app.js](../../../js/timetable/app.js#L113) [model.js](../../../js/timetable/model.js#L116) [event-library.js](../../../js/shared/event-library.js#L7) [validation.js](../../../js/shared/validation.js#L132) |
| `event` に収録キーを指定 | `URLSearchParams.get("event")` の最初の値をキーと完全一致で照合する。収録分が一致すれば取込の探索を省き、その項目の `dataUrl` を取得する。選択キーと収録／取込フラグをメモリに設定し、ヘッダー名とツールチップは選択元を使う。取得したイベントは検証とカタログとのキー照合を通過後、本文のイベント名がドキュメントタイトルに入る。 | コード確認済み。既存テストは収録をオフラインで指定。追加実測でTIFの明示指定、同キー取込値がある場合の収録優先、HTTP 404・キー不一致の初期化エラーを確認。[model.js](../../../js/timetable/model.js#L116) |
| `event` に取込キーを指定 | 収録分に一致しなければ `localStorage` の `morimori.custom-event.<key>` を読み、解析・検証したデータを取得する。既取込の旧 `timeRange` が `false`・`0`・空文字のときは表示用コピーだけ `null` に置き換える。本文JSONの追加取得はなく、モデルで再度検証する。表示後の状態表示では取込済みと案内し、収録更新ボタンを隠す。 | コード確認済み。旧3値のカード・直接指定・再読込・保存値維持は既存テストで実測済み。取込の選択と更新ボタンを追加実測。[event-library.js](../../../js/shared/event-library.js#L26) [model.js](../../../js/timetable/model.js#L120) [offline-ui.js](../../../js/timetable/offline-ui.js#L6) [data-validation/T-001](../data-validation/tickets/T-001.md) |
| 指定なし、空文字、一致なし、取込値の解析・検証失敗 | `catalog[0]` に進む。現カタログでは `ggf-2026`。URLを書き換えず、選択したイベントの設定のみを読み込む。直前に表示したイベントを記憶するキーはこの経路にない。 | コード確認済み。省略・空文字・未知・大文字違い・重複パラメーターの最初の値が未知・壊れた取込JSONを指定した場合にGGFへ進むことを追加実測。仕様上の期待は未確定。[model.js](../../../js/timetable/model.js#L116) [event-library.js](../../../js/shared/event-library.js#L31) [event-catalog.json](../../../data/event-catalog.json#L3) |
| オンライン／オフライン、収録更新後の再読み込み | Service Workerがページを制御中なら通常取得もキャッシュを優先する。Workerがキャッシュ照合用URLからクエリを除き、ルートは `index.html` とする。ページ自身は元のクエリで選択し、`data/` は有効データキャッシュの一致分、未保存分はネットワークを使う。Workerの制御がなければ通常の通信になる。収録更新は新しいキャッシュを保存して「再読み込み」を案内し、`location.reload()` から同じURLで再初期化する。 | コード確認済み。既存テストは収録の保存後オフライン起動、更新失敗時の旧版維持、成功後のオフライン再読み込みを実測。オフラインでの取込キー起動、冷間・キャッシュ欠落時は未実測。[sw.js](../../../sw.js#L54) [sw.jsの取得処理](../../../sw.js#L167) [offline-ui.js](../../../js/timetable/offline-ui.js#L91) |

### 初期設定・描画と失敗時の表示

| 分岐 | 処理と確認 |
|---|---|
| 復元と初期描画 | `initData` は `timeRange`（省略・`null` は10:00〜22:00）、日付、保存キー、出演者・ステージ・元の枠を設定してから、調整 → 手入力・予定メモ → ★ → `rebuildSchedule` の順に処理する。調整のJSON解析に失敗すると空、手入力・予定メモはそれぞれ空、★はトーストを表示する。続いて `bindControls`、先頭日、ライブ＋手入力列、フィルター、初期時刻12:00（スライダーで範囲内に収める）、時間軸、全体表と★件数を表示して読込パネルを隠す。表示までの起動処理は設定を保存し直さない。その後に `initializeOfflineSupport` を待たずに呼び、保存状態を描画する。コード確認済み。既存テストは時刻範囲と★を、追加実測は有効な手入力・予定メモと日付切替を確認。破損した各設定を同時に読み込む経路は未実測。[model.js](../../../js/timetable/model.js#L227) [復元処理](../../../js/timetable/model.js#L104) [app.js](../../../js/timetable/app.js#L96) [offline-ui.js](../../../js/timetable/offline-ui.js#L6) |
| 通信・解析・検証・初期描画の例外 | `startTimetable` の `catch` がコンソールに原因を出し、ヘッダーの状態を再試行なしのエラーにし、全画面パネルを `role="alert"` にして「ページを初期化できませんでした。」と例外メッセージを表示する。収録イベント本体の取得後に失敗しても別イベントを再選択する分岐はない。タイテ上でのイベントデータ再取得はページ再読込。既存テストは不正な収録 `timeRange`、追加実測はカタログ503・収録JSON 404・本文キー不一致・通信復旧後の再読込を確認した。カタログ・本体の壊れたJSONや描画例外を個別に発生させる動作は未実測。[model.js](../../../js/timetable/model.js#L130) [app.js](../../../js/timetable/app.js#L132) |
| 読込の遅延・モジュール未ロード | 初期パネルは `role="status"`。8秒で起動マーカーがなければJSの読込案内、20秒で起動済み・表示中・まだ警告なしなら「初期化に時間がかかっています」の警告。これは表示用タイマーで、イベント取得を打ち切らない。Chromiumの時計を進める追加実測で、モジュールを遮断すると8秒でJSの案内が出て20秒後も維持され、イベントJSONを保留すると8秒では読込中、20秒で警告、応答を解放すると描画されることを確認した。Service Workerとの通信は別に20秒／再試行30秒の待機上限がある。Workerとの通信遅延を同時に発生させる動作は未実測。[index.html](../../../index.html#L24) [shared/offline.js](../../../js/shared/offline.js#L20) |

### 既存テストと次の確認

- 既存のオフライン統合テストは一覧からキャッシュを準備し、収録各件への直接URLでタイトルと読込パネルを検証する。旧★の復元・保存、収録更新の拒否・再試行、取込と書き出しを含む。T-001のテストは有効な範囲で起動したタイトル・キー・スライダー、取込カード・直接URL・再読み込み、旧範囲互換、更新エラーと旧キャッシュからの再起動を検証する。省略・不明なクエリ、一般の起動失敗や8秒・20秒の表示は既存テストに含まれない。[オフライン統合テスト](../../../tests/offline.test.cjs#L131) [直接読込テスト](../../../tests/offline.test.cjs#L282) [旧取込テスト](../../../tests/offline.test.cjs#L305) [収録更新テスト](../../../tests/offline.test.cjs#L368)
- 追加実測では、収録カタログをHTTP 503にしてもイベント一覧の有効な取込カードは表示されたが、リンク先のタイテは初期化エラーになった。通信を戻してタイテを再読込すると開いた。取込JSONはブラウザー内だけに保存するというREADMEの記述と併せ、②ではカタログに到達できない間も取込分を開ける要件があるか、収録優先と同キー時の取扱いを確認する。指定した取込分が失われた場合の無通知フォールバックも期待が明文化されていない。取込データの破損・保存キーと本文キーの不一致はI-01と接する。[README](../../../README.md#イベントの追加とjsonインポート) [一覧の初期化](../../../js/events.js#L112) [タイテの選択](../../../js/timetable/model.js#L116)
- 公開先のHTTP設定、他ブラウザー・実機、キャッシュのない完全オフラインの初回起動、収録の有効データ切替と初期読込が重なった場合の挙動は未確認。エラー・遅延の追加実測はService Workerなしで行った。
- 旧 `timeRange` の原因と対処、JSON原文の同名プロパティ、カタログの短縮名の型による表示は調査01で扱った。[data-validation/T-001](../data-validation/tickets/T-001.md) [調査01のF-003・F-004](../data-validation/02-findings.md)

## B-03 内部データ生成・再構築

### 元データ、識別子、保存と参照先

| データ | 生成・参照・保存 |
|---|---|
| 日付、ステージ、出演者 | `event.days` の順序が日付ボタンと最初の日を決める。ステージは `createStages` がマスター順の連番 `id`、元の `key` と表示属性を作り、末尾に手入力の列を足す。 `stageIds` は元のステージだけの `key`→連番。`artists` は `key` をキーにして `yomi`・`note` の既定値を補う。`makeSlots` は日付順に `schedule[dayKey]` のステージとその枠をたどり、日付、連番ステージ、`artistKey` を `groupId` として結ぶ。手入力・予定メモは別の配列で持つ。[model.js](../../../js/timetable/model.js#L84) [ステージ構築](../../../js/timetable/model.js#L183) [初期化](../../../js/timetable/model.js#L227) |
| `originalSlots` と現行ID | 元の枠ごとに `detail`、開始・終了の分（時×60＋分）、表示と★の現行ID `<日付key>:<ステージkey>:<出演者key>:<当初の開始HH:mm>` を保持する。結合に使うキーは共通検証で登録済みか確認し、同日・同ステージの同じ出演者と開始時刻は重複拒否。終了や詳細の変更は現行IDに影響しない。元の出演時間を再構築で書き換えない。[model.js](../../../js/timetable/model.js#L84) [時刻変換](../../../js/timetable/ui.js#L19) [重複検査](../../../js/shared/validation.js#L90) [data-validation/T-002](../data-validation/tickets/T-002.md) |
| ★の旧形式と保存先 | 旧IDは `d<日付の1始まり連番>_<ステージの0始まり連番>_<出演者key>_<当初の時＋分をゼロ埋めせず連結>`。`restoreSelections` は `gg_fes_acts_<event.key>` の現行IDを優先し、現行値が `null` または未定義なら旧IDを見る。数値の1・2だけを現在のIDでメモリに復元する。現在の枠に合う値だけを表示に使い、★を操作して保存が通ると現行形式に書き直す。[model.js](../../../js/timetable/model.js#L84) [selection.js](../../../js/timetable/selection.js#L4) [README](../../../README.md#イベントの追加とjsonインポート) |
| 調整の識別子と保存先 | `morimori_adjustments_<event.key>` に `{ acts, stages }` を保存。枠側の `adjustmentKey` は `<日付key>:<ステージkey>:<出演者key>:<当初の時>:<分>:<終了の時>:<分>`。枠の値は `startOffset`・`endOffset`・`cancelled`。ステージ側のキーは `<日付key>:<ステージkey>` で、`cancelled` を持つ。復元は `acts`・`stages` がオブジェクトかを確認し、キー別の内容は保存された値を使う。両キーとも元のステージkeyを使うため連番から独立する。枠調整は開始と終了の両方に依存する。[model.js](../../../js/timetable/model.js#L30) [枠ID](../../../js/timetable/model.js#L84) [調整の復元](../../../js/timetable/model.js#L144) [adjustments.js](../../../js/timetable/adjustments.js#L36) |
| 個人予定 | `morimori_manual_<event.key>` と `morimori_memos_<event.key>` を別配列として読み、ID・名前・メモの型、有効な日付、時刻の形式・順序、イベントの元の `timeRange` 内かを確認する。元の予定に対する調整で時間軸が広がっても個人予定の復元範囲は変わらない。全体表の手入力列は `manualEntries`、予定メモタブは `scheduleMemos` の当日分を使う。[model.js](../../../js/timetable/model.js#L157) [timeline.js](../../../js/timetable/timeline.js#L231) [personal.js](../../../js/timetable/personal.js#L143) |

### 操作から再構築・描画まで

| 操作・条件 | 処理と確認 |
|---|---|
| 起動、日付切替 | 初期化は全日付について `rebuildSchedule`。元の開始・終了分にオフセットを加え、`sh/sm/eh/em` と変更・中止フラグを持つ枠を生成し、`actsById` と `schedulesByDay` を入れ直す。中止はステージまたは枠が中止のときに立つ。基本時間範囲を全日付・全枠（中止枠を含む）の時刻まで広げ、開始を時間単位で切り下げ・終了を切り上げ、軸の起点からの `startMin`・`endMin` を計算する。日付切替は `currentDay` 更新と現在の画面の再描画で、再構築や保存を伴わない。コード確認済み。追加実測で異なる日付・ステージを含む4枠、2日目への切替、より早い出演枠による軸の拡張、個人予定の範囲違いを確認。[model.js](../../../js/timetable/model.js#L52) [app.js](../../../js/timetable/app.js#L162) |
| 個別調整・中止・解除 | 全体表で調整モードに入りカードを操作すると `openActAdjustment` が現行IDを引き、現在と当初の時刻を表示する。保存は入力と当初との差を記録する。中止は時刻差を維持して中止フラグだけを切り替え、ステージ中止中は個別中止を切り替えられない。個別解除は当該枠の保存項目を削除する。フォームを閉じるだけでは書き込まない。コード確認済み。個別時刻と中止の保存は追加実測、個別中止取消・個別解除・フォーム取消は未実測。[timeline.js](../../../js/timetable/timeline.js#L36) [adjustments.js](../../../js/timetable/adjustments.js#L12) |
| ステージの範囲調整・中止・解除 | `stageSlots` が当日・当該ステージを当初の開始順で並べ、選択範囲に現在の時刻から指定分を加える。日付境界を越える一括変更は保存前に拒む。ステージ中止・取消は同日ステージ全体に効き、枠個別の変更と中止を残す。全解除は確認後に当日の当該ステージと現在の対象枠の調整を削除する。コード確認済み。同じ範囲で＋10分を2回、ステージ中止と取消、全解除承認、★維持を追加実測。日付境界、確認取消、開始移動で現在時刻の順序が当初と逆転するケースは未実測。[timeline.js](../../../js/timetable/timeline.js#L193) [adjustments.js](../../../js/timetable/adjustments.js#L93) |
| 保存結果、表示の伝播 | `saveScheduleAdjustments` が保存成功時だけ復旧用コピーを更新する。失敗時は前のコピーへ戻し、トーストを出し、再構築・再描画を行わない。成功時は調整側の `refreshAdjustedSchedule` → `rebuildSchedule` → `timechange` により軸・スライダーと表示中のビューを更新する。全体表は当日・ステージで抽出、マイタイテの表／リストは当日の現行IDと★で抽出、出演者一覧は当日・出演者、詳細は全日付・出演者を抽出する。どの出演枠表示も再構築後の時刻・中止・変更を参照する。コード確認済み。全体表の変更／中止表示、調整保存失敗で旧表示が残ること、再読込後の調整復元と元の取込JSONの不変を追加実測。各ビュー間のDOM比較は未実測。[model.js](../../../js/timetable/model.js#L38) [adjustments.js](../../../js/timetable/adjustments.js#L7) [app.js](../../../js/timetable/app.js#L89) [timeline.jsの全体表](../../../js/timetable/timeline.js#L244) [マイタイテ](../../../js/timetable/timeline.js#L380) [artists.js](../../../js/timetable/artists.js#L31) |
| JSON更新・置換後の照合 | 起動し直すと新しいJSONから元の枠を作り、同イベントキーの保存値を新しい枠に照合する。日付・ステージの並び替えは現行★と調整のキーに影響しない。終了だけが変わると現行★は一致し、枠調整・個別中止は不一致になる。開始が変わると両方が不一致になる。起動時に保存値を掃除しないため、照合できなかった調整は保存に残り、元の時刻のJSONに戻すと再び照合する。コード確認済み。取込JSONの保存値を一時環境で差し替えた追加実測で確認。収録更新UIから枠の時刻・順序を変えた検証は未実測。[model.js](../../../js/timetable/model.js#L52) [枠IDと★の復元](../../../js/timetable/model.js#L84) [offline-ui.js](../../../js/timetable/offline-ui.js#L107) |

### 既存テストと次の確認

- 既存の重複判定テストは終了だけが異なる同一枠の拒否、開始時刻・日付・ステージが異なる枠の受理をバリデーターで確認する。旧★は雛形の単一枠で、旧IDに★を入れて1回操作すると現行IDで★★が保存されることを検証する。T-001では時刻範囲と、出演枠キーを変えない同キー置換での★の再復元を確認する。調整の再構築、旧IDの衝突、範囲外の枠による軸の拡張は追加実測の対象とした。[重複判定テスト](../../../tests/offline.test.cjs#L44) [旧★の移行](../../../tests/offline.test.cjs#L167) [時刻範囲の確認](../../../tests/offline.test.cjs#L247) [同キー置換](../../../tests/offline.test.cjs#L324)
- 旧IDではゼロ埋めなしの連結により、同日・同ステージ・同出演者の `01:12` と `11:02` が両方 `d1_0_artist-a_112` になり得る。追加実測で旧保存値1件から別々の現行IDに★が付き、画面上の件数が2枠になることを確認した。現収録のGGF 956枠・TIF 618枠をNode.jsで走査した範囲では衝突なし。READMEに旧値が曖昧なときの規定はなく、旧値だけではどちらを選んだか識別できない。②では旧版データで起き得る範囲と、現行IDへの初回書換えや旧ステージ・日付の並び替えを組み合わせたときの扱いをD-01と確認する。[model.js](../../../js/timetable/model.js#L84) [selection.js](../../../js/timetable/selection.js#L14) [README](../../../README.md#イベントの追加とjsonインポート)
- 枠の終了だけを変えた場合に個別中止まで不一致となる点と、消えた枠の調整値が再出現時に適用される点は、F・I-01と期待を照合する。異常な保存値に対する型・上下限の扱い、同一オリジンの複数タブ間での保存競合、マイタイテ・出演者表示と全体表の変更・中止の一致、0時・23:59や1分枠の境界表示は未検証。旧 `timeRange` の扱いと不正枠の重複エラーは既存チケットに紐付ける。[data-validation/T-001](../data-validation/tickets/T-001.md) [data-validation/T-002](../data-validation/tickets/T-002.md)
