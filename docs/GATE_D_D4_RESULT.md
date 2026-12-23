# GATE_D_D4_RESULT（D4 認定と合否 / 2026-12-21）

範囲: **隔離 ledger（`.artifacts/gated/dab-real/ledger`）のみ**。本番 ledger（`%LOCALAPPDATA%\DevinACPBridge`）は未作成、本番への認定は **作っていない**。推論なし。

## 合否判定（計画 D4 の基準 vs 実測）
| 基準 | 結果 | 根拠 |
|---|---|---|
| D2 の wire 条件がすべて成立 | **合格** | `_meta.dab` は agent に届かない／役割は先頭 prompt に 1 回だけ合成／profile なしは無変更／`deliveryOwner: external` は注入なし／他経路の注入なし（GATE_D_D1D2_RESULT.md） |
| D3 到達 100%（応答なし・初期化失敗は再試行 1 回まで許容し原因を記録） | **合格（条件付き）** | 9/9 到達。子 Agent の作成で初期化失敗 1 回、再試行で成功。**原因は未特定**（一過性と推定）。許容条件の範囲内だが、再発すれば不合格に転じうる |
| 他 role の混入 0 | **合格** | 4 role 同時で 0、子・衝突も 0 |
| resume での再注入 0 | **合格** | 台帳に already_handled、役割は履歴から保持 |
| external での二重注入 0 | **合格** | D2 S3 |
| 台帳・ログに本文なし | **合格** | 台帳に役割文・marker 0 件 |
| 実行ファイル同一性 | **合格** | devin.exe sha256 ピンで起動、認定は同 sha に束縛 |

**総合: 合格（VERIFIED_APPROX 認定可）。ただし以下の制約付き。**

## 作成した認定（隔離 ledger の `certs.real.json`）
- `profile_first_prompt`: kind=real、state=**VERIFIED_APPROX**、key={agent: `affogato@3000.17.1027`, sha: devin.exe sha256 `383a5e62…7496`}、**有効 30 日**（2027-01-20 まで）、evidence=Gate B / D2 / D3 の証跡ファイルの sha256 先頭 16 桁と適用範囲。
- `profile_native` / `profile_hook`: 認定なし（native は Devin が未広告、hook は本リリースで無効）。
- 失効条件（実装済み・試験済み）: 期限切れ、state が VERIFIED_* 以外（REGRESSION / RETIRED 含む）、agent の name@version または exe sha256 の変更、key 欠落。`dab doctor` / `dab status` は sha・期限・state を静的に確認し、agent の name@version は実行時（initialize）に proxy が照合する。

## 認定の制約（認定に明記すべき範囲）
- 環境 1（この PC、Devin 3000.17.1027）、モデル 1（swe-2-1-medium）、各 1〜4 サンプル。**統計的な保証ではない**。
- **system-level ではなく user-level の近似**。モデルが契約を疑う挙動（プロンプトインジェクションの検討）が観測されている。形式衝突では user 指示が優先された 1 サンプルがある（Gate B では逆の 1 サンプル）。
- 未カバー: 自動圧縮・複数回圧縮、別の Devin 版・別モデル、モデル駆動の supervisor による子 Agent 起動、孤児プロセス、長時間運用。
- **本認定は隔離試験の結果であり、本番運用の認定ではない**。本番で使うには D5（別承認）で、本番 ledger に認定を作るかを改めて判断する。

## 今回の修正
- `dab doctor` / `dab status` が agent の name@version を照合できず正常な認定を EXPIRED/REVOKED と表示していた表示上の欠陥を修正（静的に確認できる項目のみ判定し、実行時照合の旨を表示）。回帰試験を追加。
- 検証: typecheck エラー 0、`npm test` 61 件 pass / 0 fail（`.artifacts/test-run-gated4.txt`）。staging manifest sha256 先頭 `b1983756a80d9f33`。

## 残る前提・リスク（D5 前に解消または承認が必要）
1. 本番 daemon の PATH で `node`（≥ 22.18）が解決できるか（隔離 daemon はこの端末の PATH を継承）。
2. 別の plugin（paseo-sidebar-enhanced）の初回注入の有効/無効（二重注入防止の `deliveryOwner`）。
3. daemon が proxy を強制終了した場合の `devin` 孤児化（Job Object 未実装）。
4. 試験 session 44 件以上が本番 Devin session store に残っている（未削除）。
5. 本番での profile の provider 切替は 1 件ずつ差分提示のうえ承認を取る。
