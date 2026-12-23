# Devin ACP Bridge (DAB)
## 開発仕様書一式 v0.1

- 作成日：2026-12-21（JST）
- 状態：Gate A〜D5 完了（実装・隔離試験・実機試験・本番導入済み）。導入は [docs/INSTALL.md](docs/INSTALL.md)、運用・更新は [docs/OPERATIONS.md](docs/OPERATIONS.md)。下の文書地図は初期の仕様書一式（設計の根拠）。
- 対象：Windows 11 を主とする Devin Local / CLI の ACP 利用環境
- 独立プロジェクト：PaseoEnhanced、paseo-sidebar-enhanced を変更せずに開発する。

### 趣旨

純正 Devin の認証・モデル・推論・セッション・設定を維持したまま、外部 ACP クライアントとの間の互換性不足を最小限の独立コンポーネントで補う。初期目標は、Paseo User Agent Profile の役割指示を、Supervisor と各 Worker に安全・再現可能に届けること。純正側の機能が充足したら DAB の当該処理を停止し、最終的には DAB 自体を使わずに済むようにする。

### ファイル一覧・読む順序

| ファイル | 内容 | 読むタイミング |
|---|---|---|
| README.md | 趣旨、文書地図 | 最初 |
| DAB_SPEC.md | 要件、設計境界、実装対象、安全性、導入方式 | 設計・実装 |
| DAB_BYPASS_RETIREMENT.md | 方式選択、純正対応の認定、自動停止・完全撤去規則 | 設計・実装・更新 |
| DAB_POC_TEST_PLAN.md | 調査、実験、回帰、受け入れ基準、Gate | 調査・検証 |
| DAB_START_INSTRUCTION.md | 開発エージェントへ最初に渡す指示 | 調査開始 |
| DAB_SOURCES.md | 公式根拠と現地報告の区分 | 根拠確認 |

### 最初の進め方

1. 空の独立フォルダにこの ZIP を展開する（例：`C:\Users\<user>\projects\DevinACPBridge`）。
2. 開発エージェントへ DAB_START_INSTRUCTION.md を渡す。
3. まず Gate A の調査・設計・モック PoC と、実機検証計画のみを完了させる。
4. 実際の Devin 認証を使用する試験は別承認。実機検証結果により実装・採用を判断する。

### 判断の原則

- DAB はモデルや Devin の代替製品ではない。
- ACP 標準・Devin 公式機能優先。未対応機能を対応済みと偽らない。
- 正規 system-level 指示と、Hooks / user-message の補助コンテキストは別物として扱う。
- 外部クライアントがプロファイルを送らなければ、Wrapper 単独ではその内容を知ることができない。
- 既存セッション、認証、ルール、MCP、daemon に副作用を生じさせない。
- 目的を満たす最小の仕組みを選ぶ。Bridge や汎用 ACP 改造自体を目的にしない。
- 純正実装が十分になったら、独自機能を自動停止する。完全不要になったら明示的に撤去する。
