# DAB：根拠・前提・未確認事項
版 0.1 / 2026-12-21

## 公式資料（仕様策定時に確認）

1. ACP — Client-provided system prompts are stabilized（2026-11-06）
   https://agentclientprotocol.com/announcements/client-system-prompt-stabilized
   - systemPrompt の session setup と capability は正式仕様化。v1/v2 双方の参照先が示されている。v2 全体の更新が本機能の前提ではない。
2. ACP v1 — Session Setup / System prompt
   https://agentclientprotocol.com/protocol/v1/session-setup#system-prompt
   - agentCapabilities.sessionCapabilities.systemPrompt、標準 append、対応する new/load/resume の条件。
3. ACP v2 — Session Setup / System prompt
   https://agentclientprotocol.com/protocol/v2/session-setup#system-prompt
   - v2 negotiated session の setup、capability 構造。v1 と同一とみなさない。
4. Devin Local Customizations
   https://docs.devin.ai/desktop/devin-local/customizations
   - Devin CLI と Local の共通カスタマイズ、Rules/Skills/MCP/Hooks の関係、Windows ユーザー設定の所在。
5. Devin CLI Hooks
   https://docs.devin.ai/cli/extensibility/hooks/overview
   - command hooks の stdin/stdout・相関 ID・additionalContext、対応イベント、設定スコープ。
6. Devin CLI Lifecycle Hooks
   https://docs.devin.ai/cli/extensibility/hooks/lifecycle-hooks
   - 各 event の発火条件、SessionStart/UserPromptSubmit/PreCompact/PostCompaction。
   - PostCompaction に context 再注入の用途は記載されるが、概要の additionalContext 対応イベント明示と差がある。特定 exe の実測が必要。

文書は更新される。Gate A で対象版と公式仕様の現時点の差分を確認する。公開資料で確認できる feature と、対象バージョンの実機で有効な feature は異なる。

## ユーザー提供の現地調査・関連プロジェクト

- 2026-12 の別環境の Paseo/Devin 調査報告：plugin-provider.ts、connection.ts、package.json 等の参照、ACP initialize 応答、systemPrompt 未送信の分析。行番号は版に依存する報告値であり、再調査する必要がある。DAB での独立検証済みとはしない。
- ユーザーは別環境の PaseoEnhanced と別の Paseo plugin を別々に開発中。DAB は新たな独立プロジェクト。
- 別の plugin（参考、ユーザー提供 URL）：
  https://github.com/akatuki0000/paseo-sidebar-enhanced
  - 初回 user prompt 注入方式があるとの共有。実装詳細と現在の revision は実装エージェントが取得して照合する。本仕様書の作成ではリポジトリを改変していない。
- Paseo/Devin ACP の版・Provider 形態は固定で保証できない。検証時点の実機 identity を基準にする。

## 検証待ち（根拠なしに断定しない）

- 対象 Devin EXE における Hooks の ACP 発火、daemon 分離、context 注入優先度、圧縮後の保持。
- current client が profile をどの公開 API で供給できるか。子 Agent 経由は別経路の可能性。
- ACP SDK の field/mode の実シリアライズ挙動。version 1.0 と protocolVersion 1 を同一視しない。
- middleware が標準 ACP の追加 systemPrompt を正規に end-to-end 伝達できる最新版の有無。
- 直接接続の動的切替 API の存在。なければ計画＋一回承認による設定変更。
- DAB の実用性、追加資源・トークン消費、導入/保守工数。これらは Gate A/B の判断対象。

本仕様で採用した Auto、認定期限、resource 上限、test sample 等は初期設計案であり、公式仕様による固定値ではない。
