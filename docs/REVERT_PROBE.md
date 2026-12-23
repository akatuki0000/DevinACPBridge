# Devin の ACP 独自拡張（巻き戻し・分岐）の実測

実測日: 2026-12-23 / Devin `affogato@3000.18.1002` / 新規 session のみ、モデル swe-2-1-medium、`devin acp` を直接起動（Paseo・DAB は経由しない）。
方針: 非公開の独自拡張を、この用途に限り使う（ユーザー判断 2026-12-23。当初の禁止理由は外部サーバーへの負荷で、本件はローカルの低頻度な操作のため）。

## 有効化
`initialize` の `clientCapabilities._meta["cognition.ai/revert"] = true` を送ると、agent 側が `cognition.ai/revert`・`revertHistoryRewound`・`revertByUserMessageId` を広告する。

## 実測結果
| 呼び出し | 引数 | 結果 |
|---|---|---|
| `_cognition.ai/revert/listSteps` | `sessionId` | prompt ごとに `stepId`（= `userMessageId`）、`revertTargetNodeId`、`forkTargetNodeId`、`summary` |
| `…/revert/preview` | `sessionId`, `stepId` | `fileActions`、`irreversibleWarnings`、`conflicts` |
| `…/revert/forkFromStep` | 同上 | 新しい session ID。指定 step **より前**の会話だけを持つ（`session/load` して確認）。元は変わらない |
| `…/revert/execute` | 同上 | **同じ session ID のまま**、指定 step 以降が会話から消える。通知 `revert/historyRewound` |

- 既定では編集ツールによる変更も元に戻る。`skipFileUndo: true` で会話だけを戻せる。shell（exec）で作ったファイルは、どちらでも戻らない（preview が `irreversibleWarnings` に出す）。
- 送信メッセージの ID は Devin が決める。こちらが本文ブロックの `_meta["cognition.ai/clientMessageId"]` に付けた印は、履歴の再送時にそのまま返る（対応付けに使う）。

## 試作（既定で無効）
`dab.json` の `allowMessageRevert: true` で有効（変更後は `paseo plugin reload devin-dab`）。無効のときは Paseo 標準の ACP adapter をそのまま使う。

- proxy（`src/transport/bridge.ts`）: 対応の申告、印の付与、step ID の通知、`_dab/revert` → `revert/execute` の変換。
- plugin（`plugin/server/revert.ts`）: `runAcpProvider` の戻り値を包み、`session.revert.conversation` / `both` の広告、`revertToken` の付与、要求の中継（公式の `AcpConfigureContext.request` を使う）。
- 役割: 役割を含むメッセージまで戻すと台帳を `BOUND` に戻し、次の依頼文で入れ直す。先に台帳へ書くので、途中で落ちても重複するだけで失われない。

- 対応付けは、依頼の応答が返す `userMessageId`（中断時も返ることを実測）か、再送された履歴だけを根拠にする。推測しない。
- 巻き戻しを拒否する場合: 実行中の turn がある、profile が会話の開始時と違い役割を復元できない、1 接続に複数の session がある。

独立レビューの指摘（重大 3、中 3、軽微 4）を修正済み。裏での開き直しは 2 回レビューし、指摘を修正済み。

- 照合: 巻き戻しの直後に `listSteps` を取り、残った送信の ID が期待どおりのときだけ成功とする（モデルは使わない）。
- 開き直しを裏で行う: Paseo は巻き戻し後に「閉じる → 開く」（約 5 秒）を待つ。照合済みなので wrapper がすぐ答え、実際の処理は裏で行う。その間の入力は順番どおり預かる。
  - 前の Devin の終了を確認するまで、同じ会話を開かない（終了と開始は再試行、裏の開始は 60 秒で打ち切り）。
  - 失敗や履歴の不一致では、戻した状態のままエラーを出して再読み込みを促す。画面を巻き戻し前には戻さない（Devin は既に忘れているため）。
  - 条件が揃わないとき（`/compact` をまたぐ場合など）は従来の方式で待つ。
- 所要時間（隔離環境）: 約 5 秒 → 通常 0.02〜0.11 秒。直後に送信した場合は受け付けまで約 6 秒（合計はほぼ同じ）。

隔離 Paseo（0.22.4）＋実 Devin での確認結果:

| 確認 | 結果 |
|---|---|
| Paseo の capability | `supportsRewindConversation` / `supportsRewindBoth` が true |
| 会話のみ | 戻した後、Devin は消した内容を答えられない。ファイルは残る |
| 会話とファイル | 編集ツールの変更も元に戻る |
| 最初のメッセージまで | 役割が次の依頼文で入れ直される |
| daemon 再起動後 | 巻き戻せる |

## 画面での確認・未確認・制約
- 本番（2026-12-23 有効化）の画面で確認済み: 巻き戻しボタン、2 つの選択肢、巻き戻し後に元の文が入力欄へ戻ること（編集の代わりに使える）。専用の「編集」ボタンは無い。
- 有効化より前に作った session のメッセージ、圧縮後の挙動。
- ファイルの競合時は Devin が拒否する想定（`force` は使わない）。その場合 Paseo は結果不明として再読み込みを求める。
- 独自拡張は非公開で、Devin の更新で壊れる可能性がある。`devin-dab-review` は対象外。
