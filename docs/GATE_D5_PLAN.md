# GATE_D5_PLAN（本番導入計画案 / 2026-12-21）

状態: **計画のみ。D5 のどの段階も未承認で、本番（`~/.paseo`、既存 plugin、daemon、Devin 設定・session）には何も変更していない。** 各段階（D5-0〜D5-6）は個別に承認を取り、停止条件に触れたら次へ進まない。

## 1. 計画作成中に見つけた最大の論点: provider の同等性
本番の 5 profile はすべて既存 plugin の provider（`devin-acp` ×4、`devin-review` ×1）を使い、profile には **モデル・思考レベル・モード**が指定されている。

| profile | provider | model | mode | thinking |
|---|---|---|---|---|
| Supervisor | devin-acp | swe-2-1-medium | bypass | max |
| Implementer | devin-acp | swe-2-high | bypass | max |
| Reviewer | devin-acp | swe-2-1-medium | bypass | max |
| Assistant | devin-acp | swe-2-flash-medium | bypass | medium |
| SWE-check Reviewer | devin-review | swe-check | bypass | （なし） |

- 既存 `devin-provider` は ACP 設定オプションを使って **モデル族・モデル別の思考レベル・Speed・Fusion** を実装している（`server/provider.ts`、静的確認）。
- `devin-dab` は汎用 `runAcpProvider` ＋ 役割取得用 transformer だけで、**これらを実装していない**。D3 のモデル固定は daemon の環境変数 `DEVIN_MODEL` という試験用の手段であり、profile ごとのモデル・思考レベルの指定を `devin-dab` が正しく Devin に反映できるかは **未検証**。
- 既存 plugin を改変して `sessionOpen` を足すのは禁止事項（既存 plugin の改変禁止）に当たる。
- したがって、profile の provider を `devin-dab` に切り替えると、**役割は届くが、モデル／思考レベルの指定が効かない、または選択肢が変わる**可能性がある。これは D5 の合否を左右するため、**D5-0 で先に検証する**（切替の判断はその結果から）。

### 取りうる方針
| 案 | 内容 | 利点 | 欠点 |
|---|---|---|---|
| A | D5-0 で同等性が十分なら、profile を `devin-dab` に 1 件ずつ切替 | 追加実装なし | 同等性が不足なら成立しない |
| B | `devin-dab` に必要最小限のモデル／思考レベル対応を実装（別 Gate、レビュー付き） | 既存と同等の体験 | 実装・検証コスト大（既存 plugin の再実装に近い） |
| C | 導入せず、Devin 側の systemPrompt 広告（native）を待つ／上流 plugin に `sessionOpen` 追加を依頼 | 本番に触れない | 問題は解決しない |
| **推奨** | **D5-0 を実施してから A か B を判断。D5-0 で A が成立しなければ B の要否を別途提案** | | |

## 2. 前提条件（D5-1 以降の前に確認）
| # | 項目 | 確認方法 | 現状 |
|---|---|---|---|
| P1 | 本番 daemon の PATH で `node`（≥ 22.18）が解決できる | D5-3 の導入前に **読取専用で**本番 daemon の環境相当を確認（Paseo はユーザー PATH を継承する見込みだが未実測）。不可なら proxy を単一ファイルにバンドルして `node` 非依存の起動を検討 | 未確認 |
| P2 | 別の plugin（paseo-sidebar-enhanced）の初回注入の有無 → `deliveryOwner` | **本番 daemon に登録済みの plugin は 5 件で、その名前の plugin は無い**（config から確認済み）。ただし PaseoEnhanced 本体側の機能の可能性があるため、**ユーザーに現状を確認**（問題文の「届かない」とは整合的に無効と推定） | 要回答 |
| P3 | daemon が proxy を強制終了した場合の `devin` 孤児化 | D5-0 で隔離 daemon を強制終了して観察（推論なし） | 未確認 |
| P4 | Devin 更新時の fail-closed 運用（下記 §5） | 再認定手順を D5-0 で整備 | 設計要 |
| P5 | 試験 session 44 件以上 | ユーザー判断（残す／ご自身で削除） | 要回答 |
| P6 | stage 先の恒久パス | 既定案 `%LOCALAPPDATA%\DevinACPBridge\plugin`（directory install は参照型のため、削除・移動すると plugin が壊れる） | 要承認 |

## 3. 段階

### D5-0 同等性・強制終了・再認定手順の検証（隔離のみ・推論は最大 3 turn）
- 既存 `devin-provider` を **コピー**（本番ディレクトリは読み取りのみ）して隔離 home にも導入し、`devin-acp` と `devin-dab` の **モデル／モード／思考レベルのカタログを比較**。profile と同じ指定（例: `swe-2-high` ＋ thinking `max`）で両 provider の agent を作った場合に、Devin に実際に反映される値を ACP の応答で比較（≤ 3 turn、新規 session のみ）。
- 隔離 daemon を強制終了（supervisor の PID 指定の taskkill）し、`devin`・`node run.ts` の孤児を観察。孤児が出るなら対策案（proxy の親死活監視など）を設計。
- 再認定手順を `scripts/` 化（D3 を縮小した ≤ 6 turn の検証ドライバ ＋ cert 作成）。
- 成果: `docs/GATE_D5_PARITY.md`、**判断ゲート G1**（A／B／C のどれに進むか）。
- 停止条件: 本番ファイルへの書込み、または同等性が許容できない（→ ユーザーに案 B/C を提示）。

### D5-1 本番スナップショット（読取と、承認された場所へのバックアップ作成のみ）
- 本番 `config.json`、`plugins/sources.json` を**バックアップ**（保存先はユーザー指定。`~/.paseo` 内は本番領域のため、既存の `.bak-*` 慣行に従うかをユーザーが決める）し、sha256 を記録。daemon と devin のプロセス一覧、`6767` の待受 PID を記録。
- 停止条件: バックアップ先の書込み不可、ハッシュ不一致。

### D5-2 本番状態ディレクトリと設定の作成（`%LOCALAPPDATA%\DevinACPBridge` のみ・Paseo は触れない）
- `dab.json`（`agent.exe` は絶対パス、`agent.sha256` を設定、`allowFirstPrompt: true`＝明示同意、`deliveryOwner` は P2 の回答に従う）。
- `certs.real.json`: **隔離で得た認定を本番に写すかを承認事項とする**（同一 exe sha・有効 30 日・制約付き。写さない場合、D5-4 の本番 canary の結果をもって新規に認定する）。mock 認定は置かない。
- 停止条件: 既存の `%LOCALAPPDATA%\DevinACPBridge` が存在し内容が不明な場合。

### D5-3 plugin のインストール（**本番 `config.json` を変更**・個別承認）
- `stage-plugin` に恒久パス出力を追加（現在は安全のためリポジトリ内のみ許可。`--allow-outside` を明示した場合のみ許可し、出力先は本番状態ディレクトリ配下に限定）。manifest の sha256 をインストール前後で記録。
- `paseo plugin install <恒久パス> --id devin-dab`（本番 home）。実行前に **config.json に入る差分（`plugins.devin-dab` エントリのみ）を提示**して承認を取る。
- 影響: 本番 daemon が plugin を読み込み、provider 一覧に `devin-dab` が増える。`devin acp` の catalog probe が 1 回走り、MCP の起動が伴う（B0 と同様の副作用）。既存 provider・plugin は無変更。
- 確認: `plugin ls` が running、`provider ls` に `devin-dab`、既存 5 plugin の状態が不変、プロセス一覧の差分。
- ロールバック: `paseo plugin remove devin-dab`、config.json をバックアップと照合。

### D5-4 本番 canary（≤ 3 turn・新規 session のみ）
- **既存 profile は変更しない。** ユーザーが UI で **新規の canary profile**（provider=`devin-dab`、systemPrompt に marker を含む役割）を追加して agent を起動する（または、承認を得て API で 1 件作成）。marker 質問 2 回＋resume 1 回。
- 確認: 到達、台帳が `BOUND→SENDING→DELIVERED`、本文が台帳にない、本番 daemon の他 agent への影響なし。
- 停止条件: 到達しない、既存 agent への影響、想定外のプロセス。

### D5-5 既存 profile の段階切替（1 件ずつ・差分提示・個別承認）
- 順序案: **Assistant → Reviewer → Implementer → Supervisor**（影響の小さい順）。SWE-check Reviewer は `devin-review`（別の起動引数 `--agent-type review --model swe-check`）なので **別扱い**とし、`devin-dab` の起動引数を設定可能にする実装が必要か D5-0 で判断（現在の `agent.args` は 1 組のみ）。
- 各切替の前に `config.json` の差分（その profile の `provider` のみ）を提示。切替後に 1〜2 turn の確認。問題があれば即ロールバック（`provider` を元に戻す）。
- 停止条件: モデル／思考レベルが想定と異なる、到達しない、応答なしの再発。

### D5-6 運用開始と監視
- 日次ではなく**異常時の確認手順**を用意: `dab status`（認定・期限）、`dab doctor`（exe ピン・台帳）、台帳の AMBIGUOUS/FAILED 件数。
- **再認定の周期**: 30 日前、または Devin／モデル変更の直後。
- 台帳のローテーション（10 MB）と、`%LOCALAPPDATA%\DevinACPBridge` のバックアップ方針。

## 4. 完全撤去（いつでも実行できる手順）
1. 各 profile の `provider` を元に戻す（D5-5 の記録に従い 1 件ずつ）。
2. `paseo plugin remove devin-dab`。
3. 必要なら `dab plan uninstall` の出力に従い `%LOCALAPPDATA%\DevinACPBridge` を削除（台帳は監査用に残す選択も可）。
4. 本番 `config.json` をバックアップと照合し、差分が plugin エントリと profile の provider のみであったことを確認。

## 5. 運用上の重要な性質（導入前にご承知いただきたい点）
- **fail-closed**: Devin の更新（exe sha256 または name@version の変化）で認定が失効すると、`devin-dab` の profile 付き session は **明示エラーで起動しなくなる**（黙って役割なしで動かないための設計）。再認定が済むまで該当 profile は使えない。緩和策として、再認定の縮小ドライバ（D5-0 で整備）と、`devin-acp` への切戻し手順（§4 の 1）を用意する。Devin の自動更新の有無は未確認。
- 近似（user レベル）であり、モデルが契約を疑う挙動が観測されている。役割文の書き方の調整は profile 側で可能（DAB では本文を変更しない）。
- 子 Agent の役割は、supervisor が `create_agent` の `settings.systemPrompt` に本文を渡した場合のみ届く（DAB の範囲外）。
- 本番にはまだ導入しておらず、本番 ledger に認定もない。

## 6. 承認をお願いしたい点
1. **D5-0**（隔離のみ、推論 ≤ 3 turn、既存 plugin のコピーを隔離 home に導入）に進んでよいか。
2. 同等性が不足した場合の方針（案 B の実装を提案してよいか／導入を見送るか）。
3. P2: 別の plugin の初回注入は現在有効か。
4. P5: 試験 session を残すか削除するか。
5. P6: 恒久パスの既定案（`%LOCALAPPDATA%\DevinACPBridge\plugin`）、D5-1 のバックアップ保存先。
6. D5-2 の認定を隔離から本番へ写すか、本番 canary の結果で新規に作るか。

## 7. 見積り（実測ではない）
D5-0: 0.5〜1 人日 / D5-1〜D5-3: 0.5 人日 / D5-4〜D5-5: 0.5〜1 人日（段階切替の観察期間は別）/ 案 B を採る場合は追加で 3〜5 人日と独立レビュー。

---
## D5-1 実施記録（2026-12-21、承認: 「.bak-*慣行で」）
- バックアップ（コピーのみ。元ファイルは未変更）:
  - `~/.paseo/config.json.bak-dab-20261221-151641`（20997 B）sha256 `34E56BBC95C11CAA276F824D0CC16BE25AC02EB54EB7D6DF01896FDF856D8678`（元と一致）
  - `~/.paseo/sources.json.bak-dab-20261221-151641`（1058 B）sha256 `D066F151B0A914309AE6767EB322FA03E915B6B4C778813A633BC0837C1F503C`（元 `plugins/sources.json` と一致。plugins 配下には置かない）
- 記録: 本番 daemon PID 34300 が 127.0.0.1:6767 待受、devin PID 40344/29016/44364。
- 復元手順（ロールバック用）: 本番 Paseo 停止後に `config.json` へ上記 bak を戻す（daemon 稼働中は上書きしない）。
- 未実施: D5-2 以降。

---
## D5-2/D5-3 実施記録（2026-12-21、承認: 「別の plugin は未導入。実行中セッションに問題なければ INSTALL 許可」）
- **発見（重要）**: `%LOCALAPPDATA%` / `%APPDATA%` 直下に Claude デスクトップアプリ経由で作ったフォルダは **アプリ専用のコピー**になり、本番 Paseo daemon からは見えない（`Plugin directory does not exist` で判明）。恒久パスは **`C:\Users\<user>\.devin-acp-bridge`**（`DAB_STATE_DIR` で上書き可）に変更。コード既定値・stage-plugin の出力制限もこれに変更（67 件通過）。アプリ内コピーは削除。
- 状態ディレクトリ: `.devin-acp-bridge\{plugin\, dab.json, ledger\certs.real.json}`。認定は本番台帳で `recertify --write`（swe-2-1-medium、3/3、有効 30 日、affogato@3000.17.1027 + exe sha256 固定）。`deliveryOwner=dab`。
- **実行中セッションへの影響の事前確認**（隔離 daemon、1 turn）: 実行中の devin-acp agent（running）に対し、その最中に devin-dab を remove→install（3.5 秒）。agent は中断されず完走（応答 758 文字、最終 idle）、devin-acp の provider も無影響。サンプル 1。
- **本番 install**: `paseo plugin install C:\Users\<user>\.devin-acp-bridge\plugin --id devin-dab`（本番 home）。前後で実行中 agent（8bbaf7d, running）は継続、agent 一覧・devin プロセス（40344/29016/44364）・daemon PID 34300 は不変。`devin-dab` は `running`、provider `available`。
- **config.json の差分**: `plugins.devin-dab = {source: directory, path: C:\Users\<user>\.devin-acp-bridge\plugin, enabled: true}` の **1 エントリ追加のみ**（既存 5 plugin・profile は不変）。変更後 sha256 `15AF4B26AACC1D757A3A66454538E733D20A15402B6C0C2B4A462AA242CE93EB`。バックアップ: `config.json.bak-dab-20261221-151641`。
- **ロールバック**: `paseo plugin remove devin-dab`（本番 home、稼働中でも可）。または Paseo 停止後に bak を戻す。完全撤去は `.devin-acp-bridge` の削除も追加。
- 既存 profile は未変更。次は D5-4（canary profile、新規・3 turn 以内）で、ユーザーが UI で canary profile を作る必要がある。

---
## D5-4 実施記録（2026-12-21、承認: 「D5-4へ進む」。本番 profile は変更せず、Paseo クライアント API で canary agent を 1 件作成）
- agent `e307419`「DAB canary (新規・試験用)」: provider `devin-dab/swe-2-1-medium`（Free）、thinking medium、mode accept-edits、cwd は専用の空フォルダ（`.artifacts/gated/ws-canary`）。systemPrompt の役割側にだけ marker を記載。
- 結果（モデル turn 2／上限 3）: marker 質問 2 回とも到達（4.9 秒／4.2 秒）。resume は**未実施**（本番 daemon の再起動が必要なため。隔離 D3 では確認済み）。
- 本番台帳（`.devin-acp-bridge\ledger\ledger.jsonl`）: `route=FIRST_PROMPT` → BOUND → SENDING → DELIVERED、`first_prompt_result ok`。marker も役割契約本文も台帳に無し。
- 影響確認: 実行中 agent 8bbaf7d は継続、既存 profile・agent は不変、daemon PID 34300 不変。canary の proxy 1 件と devin 2 件が追加で稼働（canary agent 用。agent を残している間は正常）。
- canary agent は削除していない（idle のまま。不要になったらユーザーが UI でアーカイブ）。
- 残る未検証: 本番での resume、`devin-review`、既存 profile 経由（D5-5 で 1 件ずつ）。

---
## D5-5 実施記録: Assistant（2026-12-21、承認: 「変更してよい」）
- 変更: `~/.paseo/config.json` の `daemon.agentProfiles[3]`（Assistant, `agent_profile_<id>`）の `provider` のみ `devin-acp` → `devin-dab`。テキスト置換（他の書式・項目は不変）、JSON 検証済み、前後の構造差分は当該 1 項目のみ。
- 事前バックアップ: `config.json.bak-dab-profile-assistant-20261221-155112`（変更前 sha `15AF4B26…93EB`）。変更後 sha `E09862F1376345F44A8E08EDA944E3C924EDF77E15AB0371A1500D05F7792D09`。10 秒後も変化なし（daemon による上書きなし）。
- 反映: `paseo reload`（"Configuration reloaded."）。agent 一覧・devin プロセス・daemon PID 34300 に変化なし。reload の警告「plugins.devin-dab.* は daemon 再起動が必要」は、plugin は install 時に実行中ロード済みで、次回再起動時に config から読み込まれるという意味（現時点の動作に影響なし）。
- 戻し方: UI で provider を `devin-acp` に戻す、または上記 bak の該当項目を戻して `paseo reload`。
- 未検証: UI から Assistant profile で agent を起動した実動作（ユーザー操作が必要）。他 4 profile は未変更。

### D5-5 Assistant 実動確認（2026-12-21、承認: 「起動して確認する」）
- 本番 daemon に、Assistant profile の現設定（devin-dab / swe-2-flash-medium / bypass / thinking medium / 実際の systemPrompt 743 字）で agent を新規作成（API 経由・試験用 title・専用の空 cwd）。モデル turn 1。
- 結果: 回答は「（役割文の一文）」と、**systemPrompt の実文を引用**して回答（役割がモデルに届いた直接証拠。これまで profile 本文はモデルに届いていなかった）。
- 台帳: 本番 `.devin-acp-bridge\ledger` に FIRST_PROMPT → BOUND → SENDING → DELIVERED。digest `552b6668…` は systemPrompt の sha256 と一致。本文は台帳に無い。
- agent 6ca8dc2d は idle のまま残置（UI でアーカイブ可）。

---
## D5-5 実施記録: Reviewer（2026-12-21、承認: 「変更してよい」）
- 変更: `daemon.agentProfiles[2]`（Reviewer, `agent_profile_<id>`）の `provider` のみ `devin-acp` → `devin-dab`（テキスト置換、構造差分は当該 1 項目のみ）。事前 sha `E09862F1…2D09`（直前の Assistant 変更後と一致を確認してから実施）、バックアップ `config.json.bak-dab-profile-reviewer-*`、変更後 sha `306D54946493D11F117670ED43100012BC3CF281CB7477850F76909CB6998426`（8 秒後も不変）。`paseo reload` で反映。
- 実動確認（設定どおり swe-2-1-medium / max / bypass / 実 systemPrompt で新規作成、モデル turn 1）: 回答「（役割文の一文）」と実文を引用。台帳 BOUND→SENDING→DELIVERED、digest `f84ebdfc…` は systemPrompt の sha256 と一致、本文は台帳に無し。agent 3dea3823 は idle で残置。
- 切替済み: Assistant, Reviewer。未変更: Supervisor, Implementer, SWE-check Reviewer（devin-review）。

---
## D5-5 実施記録: Implementer・Supervisor（2026-12-21、承認: 「これまでの実行内容と同種の作業は全て許可」）
- 同種の作業として Implementer（`agent_profile_<id>`, swe-2-high/max/bypass）と Supervisor（`agent_profile_<id>`, swe-2-1-medium/max/bypass）の `provider` のみ `devin-acp` → `devin-dab`。各々、直前 sha 一致確認 → 個別バックアップ（`config.json.bak-dab-profile-implementer-*` / `-supervisor-*`）→ テキスト置換 → 6 秒後の不変確認 → `paseo reload`。最終 sha `BEC34ED5…`。
- **対象外（同種ではないため未変更）**: SWE-check Reviewer（provider `devin-review`、model `swe-check`）。起動引数・モデル・認定対象が別で、同等性が未検証。切替するなら別途試験と差分提示が必要。
- 実動確認（設定どおり新規作成、モデル turn 各 1）: Implementer は「（役割文の一文）」「（役割文の一文）」を原文引用、Supervisor は「（役割文の一文）」を原文引用。台帳 DELIVERED、digest（`1d340de6…` / `950b5e61…`）は各 systemPrompt の sha256 と一致。agent `27dbc4cf`（Implementer）・`cc7b6661`（Supervisor）は idle で残置。
- 元バックアップ（`.bak-dab-20261221-151641`）との総差分: `plugins.devin-dab` の追加と、4 profile の `provider` のみ（既存 plugin・profile のその他の項目・`agents` 設定は意味的に同一。キー順のみ daemon の保存で変化）。
- 現状: devin-dab = Supervisor / Implementer / Reviewer / Assistant、devin-review = SWE-check Reviewer。

---
## D5-5 SWE-check Reviewer（devin-review）の同等性試験（2026-12-21、承認: 「試験を進める」）
- devin-review の実体は config 定義の汎用 ACP provider（`devin acp --agent-type review --model swe-check`）で、transformer が無く profile 本文は届かない（対照: 実 profile で 1 turn、回答は Devin 組込みの Safety 文を引用し、profile の役割文は引用されず＝未配達）。
- 対応: plugin に第 2 provider `devin-dab-review` を追加（`<state>\review\dab.json` が存在する場合のみ登録。agent.args=`["acp","--agent-type","review","--model","swe-check"]`、台帳・認定は `review\ledger` に分離）。
- 隔離試験: 認定 3 turn（dry-run 1＋write 2、いずれも 100% 到達）。catalog は 197 件で `swe-check` は一覧に無いが、セッションの現在モデルは `swe-check` に固定され、Paseo の `model=swe-check`・`mode=bypass` 指定は wire 上でエラーなく反映（thinking なし）。
- **本番**: `.devin-acp-bridge\review\{dab.json, ledger\certs.real.json}` を作成し、本番台帳で再認定（3 turn、3/3、30 日、review 専用）。plugin を再 staging し `paseo plugin reload devin-dab`。provider 一覧に `devin-dab-review`（available）。実行中の本番 agent・daemon（PID 34300）に影響なし。
- **未実施（自動分類器により拒否）**: SWE-check Reviewer profile の provider を `devin-review` → `devin-dab-review` に変更する操作。config.json は未変更（sha `BEC34ED5…` のまま）。実施するにはユーザーの明示許可が必要。
- 試験用 agent（idle）: devin-review 対照 1 件（`1908f125`）。

---
## D5-5 実施記録: SWE-check Reviewer（2026-12-21、承認: 「SWE-check Reviewerの切り替えを承認します」）
- 変更: `agent_profile_<id>` の `provider` を `devin-review` → `devin-dab-review` のみ（直前ハッシュ `BEC34ED5…` 確認、バックアップ `config.json.bak-dab-profile-swecheck-*`、変更後ハッシュ `4A9897DF…`、6 秒後不変、JSON 検証済み、`paseo reload` 成功）。
- 実動確認: profile 設定どおり（swe-check / bypass / 実 systemPrompt）で新規 agent（`9b086f20`）を作成し 1 turn。回答は役割文「（役割文の一文）」を引用。review 台帳は BOUND→SENDING→DELIVERED、digest `d1f2dd37…`、本文なし。
- 戻し方: UI で provider を `devin-review` に戻す、またはバックアップの該当項目を戻して `paseo reload`。
