# 機能別レビュー進捗

[機能一覧・確認観点](feature-list.md) · [工程別プロンプト](codex-review-prompts.md) · [テスト環境の準備](../README.md#変更後の確認)

## 統括メモ

複数工程を続けて進める場合は[統括チャットの開始・再開手順](review-coordinator.md)を使います。統括が担当ごとの完了報告と成果物を確認し、この表と統括メモを更新します。

- 次の作業　調査14までの承認分を反映済み。回答後に12 T-003、13 T-005、14 F-008・009の該当票と配信・独立レビューを再開
- 承認範囲　調査14終了まで、既存仕様で確認できた不具合の局所修正と回帰テストを進める。2026-12-17に同キー衝突・取込削除、旧★・未照合値・旧調整の一括解除、複数タブ競合の方針を承認。[合意した保存方針](reviews/local-storage/03-ticket-list.md#合意した保存方針)。2026-12-18に[07 F-004・005](reviews/timeline-clock/02-findings.md)の方針を決定。リストから表への切替は自動移動を追加しない。調査11で保存原文を保持し当日外になる調整だけ表示計算から除外して案内する。当日内の前倒しは有効。 2026-12-18に08 [T-003](reviews/selection/tickets/T-003.md)を承認。通常操作では旧★を残し、専用の移動・解除が保存に成功した場合だけ対象の旧★を消す。移動先の★は旧値と現行値の多い方を採用する。 2026-12-18に10 [F-005](reviews/artists/02-findings.md)を承認。出演者一覧・詳細で重複する枠だけ曜日とステージ正式名を表示し、同じならキー等を添える。通常の表示は維持する。 調査11 [F-004・005](reviews/adjustments/04-final-review.md#回答待ちと残る範囲) を承認。除外中の枠を含む一括移動は範囲全体を止め、個別再指定・解除を案内して保存値を保つ。ステージ範囲の選択欄は同時刻・同名時だけ終了時刻を加え、必要なら出演者キーを表示する。
- 未回答事項　[14 F-008・009](reviews/common-ui/03-ticket-list.md) 出演者キーボード操作と起動失敗時の一覧リンクは回答待ち。[13 T-005](reviews/offline/tickets/T-005.md) 更新後の再読込先と掲載終了時の案内は回答待ち。[12 T-003](reviews/personal/tickets/T-003.md) 時刻入力を1分単位にする案は回答待ち。破損原文の自動修復、旧調整の自動継承など、今回の合意に含まれない変更の扱い。必要になった時点で確認する
- 直近の検証　14⑤ 全235件合格、失敗・中断・スキップなし。版39→40の失敗・再試行、7資材・9原文と長い★通知5例を確認
- `develop` と `main` の修正コミット　調査01は両ブランチ共通で [T-002](reviews/data-validation/tickets/T-002.md) が `041b598`、[T-001](reviews/data-validation/tickets/T-001.md) が `762d92d`。調査02の [T-001](reviews/app-model/tickets/T-001.md) は `8bffdb3` / `d527aa1`。調査03は[修正8件の対応表](reviews/local-storage/04-final-review.md#修正コミット)を参照。版28のコミットは `88eec86` / `fdb518f`。調査04は[修正6件の対応表](reviews/event-library/04-final-review.md#修正コミット)を参照。版29は `f330bd2` / `37c68b5`。調査05は[修正4件の対応表](reviews/navigation-filter/04-final-review.md#修正コミット)を参照。版30は `6568295` / `936fd7a`。調査06は[修正4件の対応表](reviews/timeline-grid/04-final-review.md#修正コミット)を参照。版31は `baf26a5` / `96b59a7`。調査07は[修正4件の対応表](reviews/timeline-clock/04-final-review.md#修正コミット)を参照。版32は `05c45eb` / `b190397`。調査08は[修正4件の対応表](reviews/selection/04-final-review.md#修正コミット)を参照。版33は `60e029b` / `3ed8ce4`。調査09は[修正4件の対応表](reviews/my-schedule/04-final-review.md#修正コミット)を参照。版34は `a7fe2b1` / `1be4781`。調査10は[修正5件の対応表](reviews/artists/04-final-review.md#修正コミット)を参照。版35は `09c2b80` / `aa03dc8`。調査11は[修正9件の対応表](reviews/adjustments/04-final-review.md#修正コミット)を参照。版37は `92e7c38` / `bcab142`。調査12は[修正3件の対応表](reviews/personal/04-final-review.md#修正コミット)を参照。版38は `d236967` / `4f9d420`。調査13は[修正4件の対応表](reviews/offline/04-final-review.md#修正コミット)を参照。版39は `d47e5e0` / `210bfe0`。調査14は[修正8件の対応表](reviews/common-ui/04-final-review.md#修正コミット)を参照。版40は `7e270ef` / `f9e234b`
- 作業中の担当　統括

## 1工程ずつ実行する場合

1. 表を上から見て、未完了の調査単位と工程を選びます。初回は **01 の①** から始めます。依存する変更があるときは順番を調整してください。
2. 新しいチャットで[該当工程のプロンプト](codex-review-prompts.md)を使います。〈機能名〉には調査名、〈機能ID〉には調査IDを入れます。④の〈チケットID〉は対象単位の一覧から選びます。
3. 各工程の終了時に該当行を更新し、再開欄に次の作業、保留理由、作成済みの成果物への相対リンクを残します。再調査でIDに枝番を付ける場合は行を追加し、元の対象番号を引き継ぎます。

| 順 | 調査名 | 調査ID | 対象番号 | ①調査 | ②分析 | ③分割 | ④修正 | ⑤レビュー | 再開・記録 |
|---|---|---|---|---|---|---|---|---|---|
| 01 | JSONデータ形式・バリデーション | `data-validation` | B-02 | 済 | 済 | 済 | 済 | 済 | `tt-investigator` [①調査](reviews/data-validation/01-investigation.md)、`tt-analyst` [②分析](reviews/data-validation/02-findings.md)、`tt-planner` [③チケット一覧](reviews/data-validation/03-ticket-list.md)、`tt-light-fix` [T-002](reviews/data-validation/tickets/T-002.md)、`tt-senior-developer` [T-001](reviews/data-validation/tickets/T-001.md)、`tt-reviewer` [⑤再レビュー](reviews/data-validation/04-final-review.md)。2件合格 |
| 02 | 起動・イベント読み込み・内部データ構築 | `app-model` | B-01、B-03 | 済 | 済 | 済 | 済 | 済 | `tt-investigator` [①調査](reviews/app-model/01-investigation.md)、`tt-analyst` [②分析](reviews/app-model/02-findings.md)、`tt-planner` [③チケット一覧](reviews/app-model/03-ticket-list.md)、`tt-senior-developer` [T-001](reviews/app-model/tickets/T-001.md)、`tt-reviewer` [⑤レビュー](reviews/app-model/04-final-review.md)。T-001合格、F-002〜005は関連調査へ引き継ぎ |
| 03 | ブラウザー内データ保存・復元・互換性 | `local-storage` | I-01 | 済 | 済 | 済 | 済 | 済 | `tt-investigator` [①調査](reviews/local-storage/01-investigation.md)、`tt-analyst` [②分析](reviews/local-storage/02-findings.md)、`tt-planner` [③チケット一覧](reviews/local-storage/03-ticket-list.md)、`tt-reviewer` [⑤レビュー](reviews/local-storage/04-final-review.md)。修正8件は両ブランチに反映済み |
| 04 | イベント一覧・取込・管理・書き出し | `event-library` | A-01、A-02、A-03、A-04 | 済 | 済 | 済 | 済 | 済 | `tt-investigator` [①調査](reviews/event-library/01-investigation.md)、`tt-analyst` [②分析](reviews/event-library/02-findings.md)、`tt-planner` [③チケット一覧](reviews/event-library/03-ticket-list.md)、`tt-reviewer` [⑤レビュー](reviews/event-library/04-final-review.md)。6件を両ブランチへ反映済み |
| 05 | 画面遷移・日付切替・エリア絞り込み | `navigation-filter` | C-01、C-03 | 済 | 済 | 済 | 済 | 済 | `tt-investigator` [①調査](reviews/navigation-filter/01-investigation.md)、`tt-analyst` [②分析](reviews/navigation-filter/02-findings.md)、`tt-planner` [③チケット一覧](reviews/navigation-filter/03-ticket-list.md)、`tt-reviewer` [⑤レビュー](reviews/navigation-filter/04-final-review.md)。4件合格、両ブランチに反映済み |
| 06 | 全体タイムテーブル描画 | `timeline-grid` | C-02 | 済 | 済 | 済 | 済 | 済 | `tt-investigator` [①調査](reviews/timeline-grid/01-investigation.md)、`tt-analyst` [②分析](reviews/timeline-grid/02-findings.md)、`tt-planner` [③チケット一覧](reviews/timeline-grid/03-ticket-list.md)、`tt-reviewer` [⑤レビュー](reviews/timeline-grid/04-final-review.md)。4件合格、両ブランチに反映済み |
| 07 | 現在時刻・時刻シミュレーション | `timeline-clock` | C-04 | 済 | 済 | 済 | 済 | 済 | `tt-investigator` [①調査](reviews/timeline-clock/01-investigation.md)、`tt-analyst` [②分析](reviews/timeline-clock/02-findings.md)、`tt-planner` [③チケット一覧](reviews/timeline-clock/03-ticket-list.md)、`tt-reviewer` [⑤レビュー](reviews/timeline-clock/04-final-review.md)。4件合格、両ブランチに反映済み |
| 08 | 出演枠の★選択・保存・復元 | `selection` | D-01 | 済 | 済 | 済 | 済 | 済 | `tt-investigator` [①調査](reviews/selection/01-investigation.md)、`tt-analyst` [②分析](reviews/selection/02-findings.md)、`tt-planner` [③チケット一覧](reviews/selection/03-ticket-list.md)、`tt-reviewer` [⑤レビュー](reviews/selection/04-final-review.md)。4件合格、両ブランチに反映済み |
| 09 | マイタイテのリスト・表表示 | `my-schedule` | D-02、D-03 | 済 | 済 | 済 | 済 | 済 | `tt-investigator` [①調査](reviews/my-schedule/01-investigation.md)、`tt-analyst` [②分析](reviews/my-schedule/02-findings.md)、`tt-planner` [③チケット一覧](reviews/my-schedule/03-ticket-list.md)、`tt-reviewer` [⑤レビュー](reviews/my-schedule/04-final-review.md)。4件合格、両ブランチに反映済み |
| 10 | 出演者一覧・検索・詳細 | `artists` | E-01、E-02 | 済 | 済 | 済 | 済 | 済 | `tt-investigator` [①調査](reviews/artists/01-investigation.md)、`tt-analyst` [②分析](reviews/artists/02-findings.md)、`tt-planner` [③チケット一覧](reviews/artists/03-ticket-list.md)、`tt-reviewer` [⑤レビュー](reviews/artists/04-final-review.md)。5件合格、両ブランチに反映済み |
| 11 | 出演枠・ステージの時刻調整と中止 | `adjustments` | F-01、F-02 | 済 | 済 | 済 | 済 | 済 | `tt-investigator` [①調査](reviews/adjustments/01-investigation.md)、`tt-analyst` [②分析](reviews/adjustments/02-findings.md)、`tt-planner` [③チケット一覧](reviews/adjustments/03-ticket-list.md)、`tt-reviewer` [⑤レビュー](reviews/adjustments/04-final-review.md)。9件合格、両ブランチに反映済み |
| 12 | 手入力予定・予定メモ | `personal` | G-01、G-02 | 済 | 済 | 済 | 待 3/4 | 済 | `tt-investigator` [①調査](reviews/personal/01-investigation.md)、`tt-analyst` [②分析](reviews/personal/02-findings.md)、`tt-planner` [③チケット一覧](reviews/personal/03-ticket-list.md)、`tt-reviewer` [⑤レビュー](reviews/personal/04-final-review.md)。[T-003](reviews/personal/tickets/T-003.md) 入力刻みのみ回答待ち。3件合格、両ブランチに反映済み |
| 13 | オフライン起動・データ更新・復旧 | `offline` | H-01、H-02、H-03 | 済 | 済 | 済 | 待 4/5 | 済 | `tt-investigator` [①調査](reviews/offline/01-investigation.md)、`tt-analyst` [②分析](reviews/offline/02-findings.md)、`tt-planner` [③チケット一覧](reviews/offline/03-ticket-list.md)、`tt-reviewer` [⑤レビュー](reviews/offline/04-final-review.md)。[T-005](reviews/offline/tickets/T-005.md) 回答待ち。4件合格、両ブランチに反映済み |
| 14 | 共通UI・操作性・レスポンシブ表示 | `common-ui` | I-02、I-03 | 済 | 済 | 済 | 済 | 済 | `tt-investigator` [①調査](reviews/common-ui/01-investigation.md)、`tt-analyst` [②分析](reviews/common-ui/02-findings.md)、`tt-planner` [③チケット一覧](reviews/common-ui/03-ticket-list.md)、`tt-reviewer` [⑤レビュー](reviews/common-ui/04-final-review.md)。8件合格、両ブランチに反映済み。F-008・009は回答待ち |

## 状態と成果物

- **未** は未着手、**進** は作業中、**待** は検証や判断待ち、**済** は完了、**不要** は該当作業なし。待・不要の理由は再開欄に記録します。
- ④は1チケットずつ進め、途中は「進 2/5」のように完了数を記録します。全件の検証が完了したら「済」、修正対象がなければ「不要」とします。
- ⑤で要修正なら、該当する③または④を「進」、⑤を「待」に戻し、再レビューまで追跡します。後続の変更で完了済みの単位に影響が出た場合も再確認します。
- ⑤で合格した修正は、統括がローカルの `develop` にチケット1件につき1コミットとして載せ、修正コミットを `main` に反映します。両ブランチのハッシュを `develop` の統括メモとチケット一覧に記録します。

成果物は `docs/reviews/<調査ID>/` に作成します。指摘番号とチケット番号は単位ごとに採番し、別の単位からは `selection/T-001` のように参照します。

| 工程 | 記録先 | 次へ進む目安 |
|---|---|---|
| ① | `01-investigation.md` | 基準コミット、既存差分、対象番号ごとの経路と未確認範囲を記録 |
| ② | `02-findings.md` | 各指摘の根拠と確度を記録。指摘ゼロの場合も検証範囲を記録 |
| ③ | `03-ticket-list.md`、`tickets/T-001.md` など | 全指摘に対応先または見送り理由がある |
| ④ | 対象チケットと一覧を更新 | 完了条件を確認し、回帰テストの結果を記録 |
| ⑤ | `04-final-review.md` | 元の問題と変更全体を照合し、レビュー方法と判定を記録 |
