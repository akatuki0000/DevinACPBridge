# 開発エージェント向け初回指示
Devin ACP Bridge (DAB) v0.1 / Gate A

このフォルダは独立プロジェクト Devin ACP Bridge の仕様書一式です。README.md、DAB_SPEC.md、DAB_BYPASS_RETIREMENT.md、DAB_POC_TEST_PLAN.md、DAB_SOURCES.md を確認してください。不整合があれば推測で確定せず、指摘と暫定解釈を報告してください。

目的は Devin Local/CLI の正規機能を維持し、外部 ACP Client（当面 Paseo）の不足を最小の仕組みで補うことです。最優先は User Agent Profile の役割指示の伝達。純正で要件を充足した場合に独自機能を自動停止する仕組みも同じ優先度とします。DAB を残すこと自体は目的ではありません。

## 今回の許可範囲

Gate A：read-only 調査、独立フォルダ内の設計・合成データによる mock PoC、テスト、報告書作成まで。

- Paseo の Profile → plugin provider → ACP adapter → wire の経路を実際の版で確認。
- 標準 ACP v1 に systemPrompt があることを踏まえ、version pin と wire capability を別々に調査。
- Devin Hooks の context 注入による役割伝達を設計上確認。実際の hook priority や圧縮後の挙動を未実測のまま断定しない。
- DAB に profile を供給する方法を検討。Wrapper だけで未送出の情報を取得できると仮定しない。
- official native、Hook、first-prompt、手動初回契約を比較し、最小実装と保守負担、撤退条件を評価。
- 別の plugin の実装を参照できる場合も、参照のみ。同等機能の重複、独立性を評価。
- mock で native capability・serialization・session binding・route/bypass 遷移・失敗を試験。
- モデルを呼び出す実機 PoC は未承認。実施計画と必要な承認・枠・副作用を提示。

## 禁止事項

- PaseoEnhanced、paseo-sidebar-enhanced、標準 Paseo、devin.exe、既存プラグインの改変。
- 本番 ~/.paseo、Devin 設定・認証・session store、既存 daemon/process、PATH、MCP、Rules、Skills、Hooks の変更。
- 本番 session の open/resume/fork/delete、認証使用を伴うモデル推論・有料実行、プラグイン導入、権限昇格。
- 非公開 API 利用、credential 抽出、認証・課金制限回避、偽 capability。
- push / remote 作成 / 外部送信。必要なら先に承認依頼する。
- 試験目的の既存 config 書換えやプロセス一括終了。

## 成果物

1. docs/DISCOVERY_REPORT.md（対象版、一次根拠、伝達経路、現地調査の再現結果、未確定）
2. docs/COMPATIBILITY_MATRIX.md（Provider/Client・Agent・native/hook/fallback・UI/子セッション）
3. docs/POC_EVIDENCE.md（合成データの mock 試験結果・証跡）
4. docs/IMPLEMENTATION_DECISION.md（選択肢、推奨、工数/リスクの見積り、GO/CONDITIONAL GO/NO-GO）
5. docs/NATIVE_RETIREMENT_MATRIX.md（feature 単位の認定・自動停止条件、rollback）
6. docs/GATE_B_EXECUTION_PLAN.md（隔離実機手順、必要承認、試験コスト、停止条件、復元方法）
7. PROJECT_CONTEXT.md（現在の Gate、決定事項、残リスク、次に読む資料の位置）

PoC は再現可能な最小コードで十分。設計調査で不要と判断できる機能のために大規模プロキシを作らない。並列作業や独立レビューを使用する場合も、事前に与えられた役割・権限・同時実行上限に従い、同じ問いを重複調査させない。

Gate A 終了時点で一旦停止し、結果をユーザーへ報告してください。**この指示は Gate B 実機認証試験、最終実装、導入、既存プロジェクトへの統合の承認ではありません。**
