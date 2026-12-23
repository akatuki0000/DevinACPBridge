# NATIVE_RETIREMENT_MATRIX（Gate A / 2026-12-21）

機能単位で、認定条件・自動停止条件・rollback を定める。「mock で確認」は `src/core/route.mjs` の実装挙動（POC_EVIDENCE B 項目）。実機認定は未了のため、**現時点の全 feature は ACTIVE（DAB 介入が必要または未判定）**。

| feature | 認定条件（DAB_BYPASS §3.2） | 自動停止（機能 no-op） | 経路バイパス/退役の追加条件 | 現状 | rollback |
|---|---|---|---|---|---|
| F-PROFILE-ROOT（root agent の role 伝達） | N1 Devin 広告（wire 別パス）+ N2 Paseo が body を送出（fake ACP で serialization 確認）+ N3 sentinel 到達 + N4 new/load/resume・二 role・MCP/permission 維持・二重注入 0 + N5 DAB hook/fallback OFF で成立 + N7 承認 | VERIFIED_ROUTED→`NATIVE`で hook/first-prompt 0、VERIFIED_DIRECT→`BYPASS_NATIVE`で DAB 注入 0（mock B04/B05） | N6 直結が設定可能な正規 provider で成立、他 feature に中継不要、reopen 経路確認（無ければ `RETIRE_PENDING`、B11）、ユーザー明示承認 | UNKNOWN/ACTIVE | DAB 管理の plugin/proxy 設定のみ差分復元。Devin セッション・既存設定は不変 |
| F-PROFILE-CHILD（子 Agent） | 上記に加え、子 create 時に body が送出される経路（現状 orchestrator 転記依存）が Paseo で是正され、子 session で N3/N4 | 同上 | 上流が `profile` を create_agent に直接受けるなど、転記非依存になること | UNSUPPORTED（DAB では取得不能） | - |
| F-FIRST-PROMPT（近似） | VERIFIED_APPROX（当該 version・環境で marker 3/3、負対照 1/1）+ 利用者の同意（scope/version/用途保存） | native が認定された時点で自動停止（B04）。Paseo/別の plugin が同等の初回注入を持てば重複として停止（B08、競合検出は Gate C 実装） | - | 未認定 | 同意記録の失効。送信済みの文脈は戻せない（履歴不変） |
| F-HOOK-CONTEXT（近似） | 実機で ACP 発火・bind 順序・優先度・圧縮後を測定し VERIFIED_APPROX | 同上 | hook 設定を DAB が書く場合は別承認・preview・hash backup | UNKNOWN | DAB 追加の hook エントリのみ削除。共有 hook ファイル全体は消さない |
| F-DIAG（doctor/status） | 純正に同等の診断が現れた時点で判定 | 個別停止 | 診断は常駐不要 | 未実装 | - |
| F-USAGE / F-LIFECYCLE（将来 F20/F21） | 各々独立に純正充足を判定 | 個別停止 | MVP 外 | 未着手 | - |

## 規則（mock で確認済み）

- advertise だけでは退役しない（B01）。mock 認定は production に無効（B07b）。
- 版・agent sha・client・plugin revision の変化で認定失効（B07）。稼働中セッションの方式は固定し、新規のみ反映（B09）。
- 全機能 no-op でも reopen 未確認なら `RETIRE_PENDING`、確認済みでも `DIRECT_ROUTE_CANDIDATE` 止まりで、退役実行はユーザー承認後（B11）。

## 退役手順（実行は別承認）

1. `dab retire --plan`（未実装）で DAB 所有物のみ列挙。2. 新規 session・子 session で DAB hook/process/注入 0 を確認。3. 台帳の保存/削除を選択。4. 差分 preview・hash backup・明示承認。5. DAB 管理分のみ無効化。6. 退役済みの自動再導入はしない。
