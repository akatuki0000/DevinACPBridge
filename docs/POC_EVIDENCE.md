# POC_EVIDENCE（Gate A mock / 2026-12-21）

- コード: `src/core/*`（profile intake・capability・route/retirement）、`src/transport/proxy.mjs`（JSON-RPC 変換 `Bridge`）、`src/cli/proxy-stdio.mjs`（stdio プロキシ）、`tests/mock-agent.mjs`（fake ACP agent）、`tests/dab.test.mjs`。依存パッケージなし、Node 24.23。
- データ: すべて合成。実 Devin・認証・モデル・本番 `~/.paseo` は不使用。
- 実行: `node --test tests/dab.test.mjs` → **24 tests / pass 24 / fail 0 / skip 0**。生ログ: `.artifacts/test-run-1.txt`（`.artifacts` は gitignore 対象、再生成可）。
- 重要な限界: **mock の PASS は DAB のロジック検証であり、Devin/Paseo の実挙動の証明ではない**。mock 認定は `kind:'mock'` として `allowMock` 無しでは無効（B07b）。

## T 項目

| ID | 層 | 結果 | 証跡（テスト名） | 備考 |
|---|---|---|---|---|
| T01 capability negotiation | M | PASS | `T01 v1/v2 …`, `T01 v2 session/load …` | v1/v2 パス区別、v2 は load に送らない、未広告 method は送出 0 |
| T02 追跡 | M | PARTIAL | DISCOVERY §2（静読） | wire 捕捉は Gate B。silent drop 検出は error 返却で実装 |
| T03 profile 非対応 client | M | PASS | `T03/T22 …` | 本文を生成・推測しない |
| T04 native append / reject | M | PASS | `T04 native …`, `T04/B10 …` | append のみ、override 生成コード無し、拒否時 fallback 無し |
| T05 hook bind | M | PASS | `T05/T11 …` | 未登録 session 追加 0、一回のみ |
| T06 first-prompt | M | PASS | `T06 …` | 1 回だけ合成、元ブロック保持、追加 turn 0 |
| T07 negative/sentinel | R | NOT RUN | - | 実機 |
| T08 4 role 同時 | M | PASS | `T08 …` | 交差 0（実機 R は未） |
| T09 ID 衝突 | M | PASS | `T09 …` | |
| T10 new vs 既存 | M | PASS | `T10 …` | 既存・binding 不明は注入 0 |
| T11 SessionStart 順序 | M | PARTIAL | `T05/T11 …` | bind 前は no-op。実 hook の発火順は R |
| T12 応答欠損 | M | PASS | `T12 …` | AMBIGUOUS、再送 0 |
| T13 close/cancel/restart | M | NOT COVERED | - | proxy は未知メソッドを透過。専用試験は未作成 |
| T14 圧縮 | R | NOT RUN | - | |
| T15 profile 更新 | M | PARTIAL | `T09 …` | 同 id・別 hash はエラー。新規反映の試験は未作成 |
| T16 共存 | R | NOT RUN | - | |
| T17 文字/パス | M | PARTIAL | `intake …`, `E2E stdio …` | 日本語・引用符・空白・UTF-8 の stdio 往復 PASS。argv 経由で本文を渡さない設計。junction 等は未 |
| T18 registry 破損 | M | NOT COVERED | - | PoC は永続 registry 未実装（メモリのみ） |
| T19 秘密/サイズ | M | PASS | `T04 native …`, `intake …` | ledger に本文なし、64 KiB 超は明示エラー、空本文は明示エラー |
| T20 resource | M/R | NOT RUN | - | |
| T21 tool/permission/stream | M | PARTIAL | `E2E stdio …` | 対象 3 メソッド以外は無変更で転送（コード上）。permission/cancel の試験は未 |
| T22 noop/重複 | M | PASS | `T03/T22 …` | profile 無しはバイト同一。plugin 重複検出は未 |
| T23 lineage | M/R | NOT COVERED | - | |
| T24 overhead | M/R | NOT MEASURED | - | 追加 LLM turn は設計上 0（first-prompt は既存 turn に合成）。遅延・RSS は null |

## B 項目

| ID | 結果 | テスト |
|---|---|---|
| B01 advertise のみ | PASS | `B01` → `NATIVE_UNCERTIFIED_PLAN`、無言で使わない |
| B02 agent native・client 未伝達 | PASS | `B02` → DAB 経路が残る |
| B03 client native・agent 未対応 | PASS | `B03` |
| B04 routed 認定済 | PASS | `B04` → hook/first-prompt 0 |
| B05 direct 認定済 | PASS | `B05`, `B11`（候補止まり） |
| B06 別 feature 未充足 | PASS | `B06` → `PARTIAL_NOOP` |
| B07 版/設定変更 | PASS | `B07`, `B07b` |
| B08 公式 fallback 競合 | NOT COVERED | 競合検出（plugin 重複）は未実装 |
| B09 稼働中に対応追加 | PASS | `B09` |
| B10 reject と timeout | PASS | `B10`, `T12` |
| B11 reopen 未確認 | PASS | `B11` → `RETIRE_PENDING` |
| B12 退役解除・再導入 | NOT COVERED | |
| B13 uninstall rehearsal | NOT COVERED | 実装は Gate C |
| B14 direct route 非対応 client | NOT COVERED | plan/warn 文言は未実装 |

## Gate A mock 必須基準（A6/A7）の判定

A6（profile wire・native negotiation・routing・session 分離・failure）と A7（advertise のみで退役しない・認定後 no-op）は上表で PASS。上記 NOT COVERED は Gate C の設計項目として残す（Gate A 判定には影響しない）。保護対象への書込み: 0（スクラッチと本フォルダのみ）。

## 副次的な実装メモ

- 発見: initialize 応答前に session/new が来ると `caps=null` で route が blocked になり明示エラー（E2E テストで顕在化）。正しい client は待つため仕様どおりだが、Gate C で「initialize 未完了」専用エラーコードにする。


---
# Gate B 実機試験結果（2026-12-21 13:05〜、ユーザー承認: B0＋新規 session のみ）

条件: 実 HOME（既存認証をそのまま使用、複製・変更なし）、**新規 session のみ・delete 呼出なし**、モデル固定 `DEVIN_MODEL=swe-2-1-medium`（`devin models list` で cost_tier=Free、各 session のレスポンスで currentModel=swe-2-1-medium を確認）、marker は試行ごとに新規生成の 128-bit 値で **role 側のみ**に記載、ユーザー発話には無し。ツール/ファイル不使用を指示（permission 要求 0 件）。証跡: `docs/evidence-gateb-results.jsonl`（ドライバ `tests/gateb-run.mjs`、hook `src/hooks/dab-hook.mjs`）。**使用 turn: 13（上限 30 以内）**。

| 群 | 経路 | 試行 | 到達 | 備考 |
|---|---|---|---|---|
| C0 負の対照 | profile 無し | 1 | 0/1（漏洩 0）→ PASS | T07 |
| C2 native | — | 0 | **NOT SUPPORTED** | B0: capability 未広告 |
| C4 first-prompt | DAB proxy が初回 prompt に `<dab_role_contract>` を合成 | 4 | **4/4** | 追加 turn 0。2 ターン目も保持 1/1 |
| C3 hook | 専用 ws の `.devin/hooks.v1.json`（UserPromptSubmit/SessionStart）、登録済み session のみ additionalContext | 3 | **3/3** | 2 ターン目の保持 2/2 |
| 競合（形式） | role=JSON 1 行 vs user=プレーン | fp 1, hook 1 | fp: **role(JSON)に従った** / hook: **user(プレーン)に従った** | 各 1 サンプル。傾向のみ、優先度の証明ではない |
| C5 always-on rule | — | 0 | NOT RUN | 本番 rules を書かない方針のため未実施 |

採用候補基準（3/3＋負対照 1/1）: first-prompt・hook とも**満たした**（ただし環境 1・モデル 1・各 3〜4 試行）。

観測（hook）:
- `devin acp` セッションで hook は**発火する**。stdin キー: SessionStart=`hook_event_name, source, session_id`（`prompt_id` 無し）、UserPromptSubmit=`hook_event_name, prompt, source, session_id, prompt_id`。公式記載と一致。
- **SessionStart は session/new 応答より前に発火**（登録前）→ no-op になった。確実な配達は UserPromptSubmit（T11 の競合を実測で確認）。
- additionalContext の注入位置（system/user）は不明のまま。競合試験では user 指示が優先された（1 サンプル）。
- hook latency: 1 回 約 0.25 秒（SessionStart→UserPromptSubmit の時刻差から。node 起動込み、p95 は未算出）。

観測（first-prompt）: モデルは role（先頭ブロック）を優先した（1 サンプル）。ただし system-level ではない。

**未実施**: T14 圧縮、T08/T10/T13/T16/T20/T24 の実機、C5、native。

副作用: Devin は新規 session ごとに MCP サーバーを起動（既存の MCP 設定どおり）。自分のプロセスツリーは各試行後に taskkill、残存なし。新規 session（10 件）が本番の session store に残る: political-piper, satisfying-universe, marbled-skull, diagnostic-appliance, palm-earthworm, buttoned-waste, bygone-canidae, swamp-trapezoid, adjoining-nest, married-krill（＋ hook-1 初回の session/new 前で失敗した試行は session 無し）。削除は未実施（ユーザー判断）。`~/.paseo/config.json` ハッシュ不変、`~/.claude/settings.json` 不変。


---
## Gate B 追加試験（2026-12-21、続行承認・新規 session のみ）

| ID | 内容 | 結果 | 証跡 |
|---|---|---|---|
| T08 実機 | first-prompt、同一 cwd で 4 session を同時起動、各 marker 異なる | **PASS** 4/4 自 marker 到達、他 role の marker 混入 0 | `t08-1..4`（session: chisel-congress, meteor-cylinder, wild-columnist, frost-kookaburra） |
| T10 実機（load） | 既存 session を `session/load`、同時に別 profile（別 marker）を DTO で渡す | **PASS** DAB は注入せず（injected=false）、元 session の marker を保持して回答 | `t10-load`（chisel-congress）。Devin 側の履歴保持も確認 |
| T14 圧縮 | `ask → /compact → ask` を first-prompt と hook で各 1 回 | **INCONCLUSIVE** | `/compact` は 1 ms で「Compaction canceled.」を返し圧縮は実行されなかった（履歴が短く対象外と推測、未確認）。以後の ask は両方 hit だが、圧縮を経ていないため保持の証明にならない（t14-fp: peppermint-marlin、t14-hook: nimble-phrase） |
| 子 Agent | — | **NOT RUN** | Paseo 本体の隔離起動（B3）と plugin 導入が必要。plugin 導入は別承認 |
| C5 always-on rule | — | NOT RUN | 本番 rules を書かないため |

累計: モデル turn 約 22（上限 30 以内、`/compact` の 2 回は推論なしで即終了）。追加 session 10 件（上記＋t14 の 2 件）、合計 **本番 session store に試験 session 20 件が残存**（削除未実施）。残存プロセス 0、`~/.paseo/config.json` ハッシュ不変、`~/.claude/settings.json` 不変。

補足: Devin の利用可能コマンドに `compact`, `context`, `session-stats` あり。圧縮の実測には、十分長い履歴を作るターン（追加コスト）か `context` での使用量確認が必要。


---
## T14 圧縮試験（再実施、2026-12-21、新規 session のみ）

前回の不成立の原因: `/compact` はバックグラウンドで走り、直後の次 prompt がキャンセルしていた（"Compaction canceled." が次の応答に混入）。`/compact` 後に 30〜45 秒待機してから次の prompt を送ると完了する。

| 試行 | 手順 | 圧縮の確認 | 圧縮後の marker |
|---|---|---|---|
| t14c-fp（ossified-chili） | ask → 60KB 合成フィラー → /compact → 45s 待機 → /context → ask | `/context` が「No context usage available yet」（使用量リセット）。完了メッセージは未捕捉 | **保持（hit）** |
| t14d-hook（malleable-hexagon） | ask → /compact → 30s 待機 → /context → ask | 待機中に **"Context compacted"** を受信、`/context` もリセット | **保持（hit）** |

- hook 方式では additionalContext は初回のみ配達（registry の delivered フラグ）で、圧縮後の 2 回目の UserPromptSubmit では再注入していない。つまり**再注入なしで圧縮後も保持**された（要約または履歴に残ったと解釈。内訳は不明）。first-prompt も同様に再注入なし。
- 限界: 各 1〜2 サンプル、履歴が短い（フィラー込みでも約 40k トークン）。長期・複数回圧縮・自動圧縮（閾値到達）での保持は未測定。PostCompaction hook は設定せず未観測（additionalContext 対応は公式に記載なし）。
- 判定: **T14 PASS（限定）**。圧縮後保持の保証はできない旨を仕様の制約として残す（DAB_SPEC §5.2/5.3 のとおり、再補足は将来の任意機能）。

累計モデル turn は約 30（計画上限と同程度。以降の追加試験は新たな承認範囲確認が必要）。試験 session は計 23 件が本番 session store に残存（削除未実施）。
