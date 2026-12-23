# GATE_D_D3_RESULT（D3 実測結果 / 2026-12-21）

範囲: 隔離 Paseo daemon（home=`.artifacts/gated/home`、6790、relay 無効）＋ **実 Devin**（`devin.exe` sha256 `383A5E62…7496` をピン、identity `affogato@3000.17.1027`）。モデル `swe-2-1-medium`（Free、`DEVIN_MODEL` で固定）。**新規 session のみ**・delete なし。モデル turn は **合計 9**（上限 12）。本番 daemon・本番設定・Devin 設定は変更していない。

役割契約の marker は **役割側（systemPrompt）にだけ**書き、ユーザー発話には入れていない。判定は timeline の **assistant_message のみ**（reasoning や user_message は除外）。台帳の cert は隔離 ledger だけに置いた試験用（本番認定ではない）。

## 結果
| 試験 | turn | 結果 |
|---|---|---|
| root（profile 付き agent、2 回質問） | 2 | **2/2 到達**（1 回目 3.8 秒、2 回目 1.7 秒）。Paseo の timeline の user_message には本文のみが見え、合成された役割契約は Paseo 側に出ない |
| resume（隔離 daemon を停止→再起動後に同 agent へ質問） | 1 | **到達**（8.6 秒）。台帳に `already_handled` が記録され、**DAB による再注入なし**（Devin の会話履歴から保持） |
| 4 role 同時（同一 cwd、4 profile） | 4 | **4/4 到達、他 role の marker 混入 0**（各 3.6〜6.0 秒）。台帳は 4 session とも BOUND→SENDING→DELIVERED |
| 子 Agent（`parent` 指定で `config.systemPrompt` 付き作成） | 1 | **到達、混入 0**（3.9 秒）。**初回は作成が `ACP provider devin-dab did not initialize` で失敗**（session・turn は未作成）。同条件の再試行で成功。原因は未特定（一過性。daemon ログに該当詳細なし） |
| 形式衝突（役割: JSON のみ／ユーザー: プレーン文字列のみ） | 1 | marker を **プレーン文字列で返答（ユーザー指示に従った）**。Gate B の first-prompt 1 サンプルは役割に従った。サンプル各 1 で、優先関係は確定できない |

## 観測事項
- **モデルが契約を疑う挙動:** root 1 回目の reasoning に、「`dab_role_contract` が user message にあるのでプロンプトインジェクションの可能性」を検討する記述があった（最終的には従った）。first-prompt が user レベルであることの実害の兆候で、役割文の書き方（誰が書いた契約かの明示など）で改善する余地がある。要追加試験。
- 子 Agent は、daemon の MCP `create_agent`（`settings.systemPrompt`）が内部で使うのと同じ作成経路を Paseo クライアント API で直接叩いた試験で、**モデル駆動の supervisor が本文を転記する運用そのものは未試験**（転記の抜けは DAB では救えない点は従来どおり）。
- 台帳: 7 session（root、4 role、子、衝突）の binding を確認、**役割文・marker は台帳に 0 件**。

## 副作用・影響確認
- 隔離 daemon は PID 限定で停止。本番 daemon（6767、PID 34300）は前後で同一。本番の devin プロセス（40344、29016、44364）は健在で、隔離側に起因する残存プロセスなし。
- 本番 `config.json` / `plugins/sources.json` / `daemon-keypair.json` の sha256 不変。`~/.claude/settings.json` は今回の基準ハッシュを取っていないため、更新時刻のみ確認した。
- **本番 Devin の session store に試験用 session が増えた**: 7 件（root、4 role、子、衝突）。catalog probe の session も別途ある可能性。これまでの合計は 44 件以上。削除していない。
- 実 Devin は起動時に既存 MCP 設定を読み、MCP を起動する（B0 と同様）。
- 証跡: `docs/evidence-d3-results.jsonl`、ドライバ `docs/evidence-d3-driver.mjs`。

## D4（認定）への見立て（未実施・承認待ち）
計画の合格基準（D2 の wire 条件成立、D3 到達 100%＝ただし 1 回の応答なし／初期化失敗は再試行 1 回まで許容し原因を記録、混入 0、resume 再注入 0、external 二重注入 0）は満たしている。ただし **環境 1・モデル 1・各 1〜4 サンプル**のため、認定は `VERIFIED_APPROX`（有効 30 日、identity 固定）止まりが妥当。自動圧縮・複数回圧縮・別 Devin 版・別モデルは未カバー。
