# AGENTS.md — Devin ACP Bridge
- 日本語で報告。仕様: DAB_SPEC.md / DAB_BYPASS_RETIREMENT.md / DAB_POC_TEST_PLAN.md。現在地は PROJECT_CONTEXT.md。
- 実行/検証: `npm test`（node:test, 依存は typescript/@types/node/@getpaseo/plugin(型)/zod のみ。Node 24 の type stripping で実行、`erasableSyntaxOnly`：enum・parameter property 禁止）、`npm run typecheck`。
- 構成: src/core（capability/route/profile）、src/state（ledger/config）、src/transport（bridge=純粋変換、run=stdio）、src/cli/dab.ts（read-only）、plugin/（独立 Paseo provider `devin-dab`）、tests/（mock agent・gateb-run.mjs=実機ドライバ）。
- 制約: 既存 Paseo/devin-provider/Devin 設定・認証・session・hook の改変禁止。本番ledger(%LOCALAPPDATA%\DevinACPBridge)に mock 認定を置かない。実機試験は新規 session のみ・delete 禁止・承認枠内（docs/GATE_B_EXECUTION_PLAN.md）。
- 本文（profile）をログ/台帳/argv に出さない。ledger は digest のみ。
