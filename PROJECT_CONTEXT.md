# PROJECT_CONTEXT — Devin ACP Bridge (DAB)

更新: 2026-12-26 / **現在: 本番を f1e38f1 に更新し、Devin CLI(NEXT 3000.18.1013、標準位置)への切り替えと再認定に合格。新規の会話での役割の到達と、3000.18.1002 で作った会話の再開を確認済み。プラグインを更新すると開いている DAB の会話がすべて閉じるため、実行中の会話が無い時に行う**

## 2026-12-24 Devin CLI 対応
- 方針（ユーザー確定）: Devin CLI を前提にし、Desktop 同梱版は探さない・変更しない。NEXT / 無印を選べる。普段は NEXT。
- 実装: `plugin/server/cli.ts`（CLI の検出、版の選択、切り替え判定）、`plugin/server/swe-check.ts`（PaseoDevinCli と同じ内容。review のモデル一覧を 1 件にし実モデルを照合）、画面の版選択、RPC `dab.set-channel`。更新時に `--process-model in-process` を付ける。
- 検証: 型検査 0、試験 116/116（モデル一覧・料金の版 `f3f246e` へ載せ替え後）。隔離 Paseo 0.22.4 で、無印 3000.17.27 の設定から NEXT 3000.18.1002 へ切り替え・再認定が 2 provider とも合格（約 75 秒）。役割の到達、review のモデル一覧 1 件、固定先の変更が再起動なしで新しい会話に反映されること、画面（スマートフォン幅・ダーク）を確認。
- 未確認: 無印での認定（未ログイン）。本番の Desktop 同梱版からの切り替え。

## 2026-12-23 ローカル Paseo への再導入
- Paseo Desktop 0.22.4 で Git URL の後ろにオプションを置くと無出力で終了することを再現。オプションを前、`:plugin` 付き URL を最後に置くと、Git 取得・マニフェスト読取後の既存 ID 重複チェックまで到達した。導入・運用ガイドを修正済み。
- 現在の導入元は GitHub から取得した `9eadab5` のローカル `plugin/`。`running`、型検査・モック試験 96/96 成功。既存プロファイルは未変更。現行 Devin は認定時の実行ファイルと一致せずプロバイダーは `error`。次は承認後に「DAB: 要更新」から再認定する。

## 目的
Paseo User Agent Profile の役割指示を Devin（ACP）へ確実に届ける最小の仕組み。純正が充足したら自動停止・撤去。

## 2026-12-23 の方針と状態
- 方針: 認定（fail-closed）は維持。`plugin/` 単体で Git 配布（proxy は同梱し、起動時に状態ディレクトリへ展開）。Devin 更新はユーザー操作のワンタッチ更新。
- connector 方式（plugin プロセス内で中継）は不採用: Paseo の agent ごとの env と cwd が `devin` に渡らないため。
- 公開: akatuki0000/DevinACPBridge（public、履歴を作り直して公開）。旧履歴は DevinACPBridge-private（private、ローカルは `private-history` ブランチ）。`private-history` を public へ push しないこと。GitHub URL からの install は隔離環境で確認済み。
- 本番移行（2026-12-23）: provider 2 件 available、状態判定 ok、各 1 turn で役割到達。実行中だった agent 1 件は中断（ユーザーが再開予定）。戻し用バックアップは `*.bak-dab-git-*` と旧 staging フォルダ。
- 実更新の確認（2026-12-23）: Devin 3000.17.1027 → 3000.18.1002。設定画面の「更新が必要」、サイドバー行、Windows 通知を確認し、ワンタッチ更新は 2 provider とも合格（約 70 秒）。期限 2027-01-22。更新中の実行中 agent の挙動は未確認。
- 改善 3 件（通知の本文順、初回セットアップ、サイドバー設定の項目名「DAB」）を実装。試験 77/77、隔離 Paseo で未設定→セットアップ→役割到達を実 Devin で確認。画面の文言は未確認。
- メッセージの巻き戻し（試作、`allowMessageRevert`、既定で無効）: 本番で有効化し、画面操作まで確認済み（2026-12-23）。Devin 更新時の「更新を実行」は巻き戻しを試験しない。詳細 docs/REVERT_PROBE.md。
- 通知の固定表示は API に無いので、サイドバーの常時表示行で代替。
- 検証: typecheck 0、`npm test` 74/74（独立レビューの指摘 4 件を修正後）。隔離 Paseo（daemon 0.22.4）で Git URL（file://）からの install、ワンタッチ更新（実 Devin、3 turn）、役割の到達、sha 不一致時のエラー表示を確認。画面（サイドバー行・更新画面）の描画は未確認。

## 現在地（Gate C 完了・Gate D の D0〜D4 完了〔docs/GATE_D_PACKAGING.md / D1D2 / D3 / D4 の各 RESULT.md〕、D5-0 完了・G1=案A確定・D5-1〜D5-4 完了（本番に devin-dab を install 済み・canary 2/2 到達、既存 profile 未変更）〔docs/GATE_D5_PLAN.md 末尾〕・D5-5: 4 profile（Supervisor, Implementer, Reviewer, Assistant）切替済み・実動確認済み。SWE-check Reviewer も devin-dab-review へ切替済み・実動確認済み（全 5 profile が DAB 経由）。GitHub: akatuki0000/DevinACPBridge（private）へ push 済み。試験用 session（Devin 48 件・Paseo agent 7 件）は削除済み。導入手順は docs/INSTALL.md）
docs/GATE_C_REPORT.md。独立レビュー PASS-WITH-NOTES（docs/GATE_C_REVIEW.md、major 5 件は対応、M5/m2 の一部と m7 が残）。typecheck 0 エラー、npm test 55/55、製品版 proxy の実機は レビュー前 first-prompt 3/3、レビュー後 9/10（1 件は Devin 応答なし。追加 8 回は proxy/直結とも全て応答、原因は未特定）、/command 繰延は両時点で確認。未導入（plugin 未インストール）。次: Gate D（隔離 Paseo での plugin 実機・認定・導入計画）の承認。

## Gate B 経過
B0＋新規 session のみ許可で実機試験済み（約 30 turn（計画上限に到達））。first-prompt 4/4・hook 3/3・負対照漏洩なし・同時 4 role 交差 0・load で追加注入 0。native 不成立。T14 圧縮: PASS（限定、/compact 後 30s 待機で完了、marker 保持 2/2、再注入なし）。未確定: 子 Agent・plugin 実機（B3、別承認）、自動圧縮・複数回圧縮。試験 session 23 件が本番 session store に残存（削除未実施、ユーザー判断）。詳細は docs/POC_EVIDENCE.md。

## Gate A 結果（Verdict: CONDITIONAL GO）
- Paseo 0.22.1 は profile の systemPrompt を plugin provider 境界まで運ぶが、ACP `session/new|load` には載せない（`plugin/.../acp-internal/connection.js:726-760`）。本文は `transformer.sessionOpen` にだけ渡る。既存 `devin-acp` plugin は `sessionOpen` 無し、汎用 ACP（`devin`/`devin-review`）は経路なし。ACP SDK 0.17.1 に systemPrompt 型なし（ただし追加フィールドのシリアライズ自体は可能）。
- **B0 実測済み**: devin 3000.17.1027 は initialize で systemPrompt を**広告しない**（`docs/evidence-b0-initialize.response.jsonl`）。native 不成立。残る route は近似（first-prompt / hook）のみ。
- 子 Agent: orchestrator が `create_agent` の `settings.systemPrompt` に本文を渡せば DAB の経路に乗る。渡さなければ DAB では救えない（ユーザー確認済みの理解）。
- 推奨: 新規の独立 plugin（`sessionOpen`→`_meta.dab`）+ DAB proxy（native append 変換、同意制 first-prompt 保険）。未認定の近似は無言で使わない。
- mock: `node --test tests/dab.test.mjs` → 24/24 PASS。T/B の未実施・未カバー項目は POC_EVIDENCE に明記。

## 確定事項
- 禁止事項は DAB_START_INSTRUCTION.md のとおり維持（既存プラグイン・本番設定・認証・session の変更なし、push なし）。
- mock 認定は production に無効。advertise だけでは退役しない。

## 残リスク / 未確定
実 initialize 広告、`AcpTransformer.sessionOpen` の契約型、`_meta` の無害性、Hooks の ACP 発火・優先度・圧縮、別の plugin の実装と有効状態、子 Agent 転記依存。

## 次に読む
0. docs/GATE_C_REPORT.md（実装結果・未実施・残リスク）、docs/GATE_C_DESIGN.md、AGENTS.md
1. docs/IMPLEMENTATION_DECISION.md（判断と条件）
2. docs/GATE_B_EXECUTION_PLAN.md（承認が必要な実機計画）
3. docs/DISCOVERY_REPORT.md（根拠・行番号）→ COMPATIBILITY_MATRIX / POC_EVIDENCE / NATIVE_RETIREMENT_MATRIX

## 作業状態
- 作成物: docs/（6 点）、src/、tests/、package.json、.gitignore。git 未初期化。スクラッチの asar 展開コピーは `...\scratchpad\paseo-asar`（再作成可能）。
- **次の一手はユーザーの Gate B 承認待ち。Gate B/C 実装・導入・統合は未承認。**
