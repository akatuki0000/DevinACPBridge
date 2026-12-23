# GATE_C_REPORT（最小実装 / 2026-12-21）

状態: **実装・自己検証・独立レビュー（PASS-WITH-NOTES）と指摘対応まで完了。Gate D（導入）は未実施・未承認。** 指摘の対応表は docs/GATE_C_REVIEW.md。 導入・plugin インストール・本番設定変更は行っていない。

## 成果物
| 部品 | パス | 内容 |
|---|---|---|
| core | `src/core/{types,profile,capability,route}.ts` | intake(64KiB上限・空本文エラー)、v1/v2 capability、route 選択、退役ラダー |
| state | `src/state/{ledger,config}.ts` | append-only JSONL 台帳（digest のみ、replay、破損 fail-closed、SENDING→AMBIGUOUS）、設定、real/mock 認定の分離 |
| transport | `src/transport/{bridge,run}.ts` | 変換 `Bridge`（setup と最初の通常 prompt のみ加工、他はオブジェクト同一で透過）、stdio ランナー（argv spawn・shell 不使用・sha256 ピン・自プロセスツリー終了） |
| CLI | `src/cli/dab.ts` | `doctor` / `status` / `plan retire` / `plan uninstall` / `cert-template`（すべて read-only、install/apply コマンドなし） |
| plugin | `plugin/index.server.ts`, `paseo-plugin.json` | 独立 provider `devin-dab`（`sessionOpen`→`_meta.dab`）。既存 `devin-provider` は不改変 |
| 設定例 | `fixtures/dab.example.json` | `allowFirstPrompt` は既定 false（明示同意制） |

## 設計からの差分（意図的）
1. **binding は ACP session id 基準**。`sessionOpen` の入力に agent ID が無い（型確認済み）ため、DTO の `clientAgentId` は open ごとの nonce。T09 の「同 ID・別 hash 衝突」は「同 session・別 digest は無視（T15）／台帳上の digest 変化は破損扱い」に置換。
2. **hook route は無効固定**（`allowHook=false`）。`Bridge.hook()` は将来用に残置し単体試験のみ。
3. **/command で始まる最初の prompt には合成しない**（次の通常 prompt に繰延）。設計書のリスク (3) への対処。実機確認済み（`/context` がコマンドとして動作、次の ask で marker 到達）。
4. 認定ファイルは手書き（`cert-template`）。**本番 ledger に認定は作成していない**ため、導入しても `allowFirstPrompt` と cert を置くまで profile 付き session は明示エラーになる（安全側）。

## 検証結果
- `npm run typecheck`: エラー 0。`npm test`: **55 tests（dab 38 + plugin 3 + review 14）pass 55 / fail 0 / skip 0**（レビュー対応後）。証跡 `.artifacts/test-run-gatec-after-review.txt`。
- 実機再現（製品版 proxy 経由、新規 session のみ、swe-2-1-medium、Free）: first-prompt **3/3**、`/context` 繰延→次 ask で到達 **1/1**。ledger に本文なし（grep 0 件）。証跡 `docs/evidence-gateb-results.jsonl`（`gc-*`）。追加モデル turn 5。

| ID | 結果 | 証跡 |
|---|---|---|
| T01 T03 T04 T05 T06 T08 T10 T11 T12 T19 T22 | PASS | tests/dab.test.ts |
| T09/T15 | PASS（置換後の意味） | 同上 |
| T13 close/cancel/未知メソッド | PASS（透過は同一オブジェクト）。restart は T12 永続化試験で確認 | 同上 |
| T17 | PARTIAL（UTF-8/引用符/日本語、argv に本文なし。junction 未） | E2E |
| T18 台帳破損・stale binding | PASS | 同上 |
| T20 資源 | PASS（stdin close で agent 終了、pid 消滅） | 同上 |
| T21 permission/streaming | PASS（mock E2E） | 同上 |
| T24 | NOT MEASURED（遅延・RSS は null） | - |
| T02 T07 T14 T16 T23 | 実機/Paseo 本体が必要。T07/T14 は Gate B で実施済み、T02/T16/T23 は未 | POC_EVIDENCE |
| B01–B07 B09–B11 | PASS | 同上 |
| B08 二重注入（deliveryOwner=external） | PASS | 同上 |
| B12 再インストールなし | PASS（by construction：install 系コマンドが存在しない） | 同上 |
| B13 uninstall plan | PASS（DAB 所有物のみ列挙、削除なし） | 同上 |
| B14 直結非対応 client | PASS（警告表示、"switched" 出力なし） | 同上 |
| S11 exe ピン | PASS（不一致で exit 3、agent 未起動） | 同上 |

## レビュー後の追加事項
- plugin は `agent.exe`（絶対パス推奨）と `agent.sha256` を `dab.json` から使う。PATH 上の `devin` が `.cmd` シムの場合は解決できず明示エラーになる（`.exe` の絶対パスを設定すること）。
- 修正後の実機再現は first-prompt 1/2（1 件は Devin から応答なし。追加調査 8/8 で再現せず、原因未特定）、/command 繰延 1/1。詳細は GATE_C_REVIEW.md。

## 未実施・残リスク（release blocker 候補は ★）
- ★ **Paseo 本体での plugin 実機（root/子 Agent/4 role/resume）** — plugin インストールと隔離 Paseo 起動が必要（Gate D 承認事項）。`runAcpProvider` が `node run.ts` を起動できること、`sessionOpen` が load でも `_meta` を載せることは静的確認のみ。
- ★ 実機認定の作成（`certs.real.json`）。再現性（別日・別版）の証跡が必要。
- 自動圧縮・複数回圧縮、同時多数、`devin-review`（汎用 ACP）は対象外。
- plugin 実行環境の `node` が Node ≥ 22.18（type stripping 既定）であること。Paseo の daemon が PATH の node を使うかは未確認（要確認、不可なら esbuild 等でバンドル）。
- ★ Paseo が proxy を強制終了した場合の孤児 `devin` プロセス（Job Object 未実装、M5 の一部）。厳密な台帳排他なし（m2 の一部）。`_meta.dab` の wire 上の写像は Paseo 実機で未確認（m7）。
- 近似であり system-level ではない点は仕様どおり。

## 独立レビューの観点（依頼する場合）
実 diff（`git diff` 相当）と `npm test`/実機 jsonl のみで判定。特に: bridge.ts の setup/prompt 分岐（再注入・AMBIGUOUS・fail-closed）、ledger.ts の replay/破損判定、run.ts のプロセス終了範囲（自 PID ツリーのみ）、plugin の sessionOpen が profile 無しで何も足さないこと。
