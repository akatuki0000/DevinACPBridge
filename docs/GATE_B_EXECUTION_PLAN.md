# GATE_B_EXECUTION_PLAN（隔離実機 PoC 計画 / 2026-12-21）

**本書は計画であり承認ではない。Gate B のいずれの手順もユーザーの別承認後にのみ実施する。** ここに書く各ステップは、承認時に「どこまで」を選べるよう段階（B0〜B3）に分ける。

## B0 実施結果（2026-12-21 13:01、ユーザー承認済み）
- 方法: `tests/probe-initialize.mjs`。隔離 HOME（`.artifacts/gateb/home`）・専用 cwd で `devin acp` を起動し **initialize のみ**送信、応答保存後に自プロセスを終了。推論・認証・session/new なし。
- 結果: systemPrompt **未広告**（`docs/evidence-b0-initialize.response.jsonl`）。
- 副作用（正直な報告）: (1) Devin は起動時に MCP サーバー設定を読み、npx/git clone（GitHub）で MCP を起動した（隔離 HOME の npm-cache 内）。自分が起動した子孫プロセスのみ taskkill で停止、本番プロセスは未接触。(2) **env 上書きは完全隔離にならなかった**: `%LOCALAPPDATA%\devin\cli-next\unleash_definitions….bin`（フィーチャーフラグのキャッシュ）が実 LOCALAPPDATA に 13:01:10 付で作成/更新されていた（稼働中の本番 Devin によるものか本プローブかは区別不能）。設定・session・認証・`~/.paseo/config.json`（SHA-256 不変）に差分は検出されず。(3) 隔離 HOME には認証が無いため、**以降の推論を伴う試験は実 HOME（実 session store）を使うことになり、隔離できない**。
- 結論: B1 以降（推論あり）は、新規 session が本番の session store に残ることをユーザーが許容するかの判断が必要（本書 §6 に追記）。

## 0. 必要な承認（段階別）

| 段階 | 内容 | 推論/課金 | 承認が必要な理由 |
|---|---|---|---|
| B0 | 隔離環境で `devin acp` を起動し **initialize のみ**（モデル呼び出し無し）。capability 実測、`_meta` 受理は session/new で確認 | なし（※認証状態の読取が発生し得るため要承認） | 認証・Devin 側状態に触れ得る |
| B1 | 新規 session で marker 試験 C0/C2（native）。1 方式 3 回 + 負対照 1 回 | あり（少 turn） | モデル推論・利用枠 |
| B2 | C3 Hook / C4 first-prompt / C5 always-on rule 比較、圧縮 T14 | あり | 同上＋hook 設定 |
| B3 | 新規 plugin を隔離 Paseo に導入し E2E（子 Agent・同時 4 role） | あり | plugin 導入・Paseo 起動 |

予算案（上限）: B1 計 8 turn（native 3+1、first-prompt 3+1）、B2 計 12 turn（hook 3+1、rule 3+1、圧縮 2 turn+再測 2）、B3 計 10 turn。合計 **30 turn 以内**（仕様案 12〜20 turn/方式の範囲内）。モデルは同一の SWE-2.x 系非 lightning を 1 つ固定し、開始前に `devin models list` 等で無料/利用条件を確認、**fallback による有料モデルへの入替を検知したら停止**。

## 1. 隔離環境

- 専用 workspace: `C:\Users\<user>\projects\DevinACPBridge\.artifacts\gateb\ws`（合成ファイルのみ）。
- 専用 Paseo: `PASEO_HOME`（等価の環境変数/`--home`）を別フォルダへ。**本番 daemon・`~/.paseo` を共有しない**。起動前に port/pid が別であることを確認し、既存 Paseo プロセスは触らない（一括終了禁止、自分で起動した PID のみ停止）。
- Devin: 認証は既存のものを**そのまま使用するだけ**（読取・複製・変更なし）。ただし daemon/設定ディレクトリが共有される可能性（Devin は `~/.devin`, `%APPDATA%\devin` を使用）があり、**環境変数上書きや別 cwd だけで隔離済みとは見なさない**。B0 の最初に、`XDG_CONFIG_HOME` 等の上書きが devin に効くか・user hooks/rules/MCP が読まれる範囲を読取専用で確認し、隔離が不十分なら B0 で中止。
- hook は専用 workspace の `.devin/hooks.v1.json` のみ。user 設定の hook/rule/MCP は編集しない。
- 開始前スナップショット（読取のみ）: `~/.devin*`・`%APPDATA%\devin`・`~/.paseo/config.json` のハッシュ・更新時刻、`devin`/`Paseo` プロセス一覧。終了時に差分 0 を確認。

## 2. 測定項目

1. `initialize` 生応答（capability/protocolVersion）を JSONL 保存（本文なし）。
2. wire: session/new・load・resume の送出 JSON（`systemPrompt` 有無/mode、`_meta.dab` 除去）。DAB 台帳の digest と一致。
3. marker 到達（試行ごとに新規 128-bit ランダム値、role 定義側のみ。「検証コードを求められたら値を返す」）。ファイル/ツール不使用を指示、tool use 監視。
4. 競合試験: role=JSON 形式 vs user=別形式（無害）。出力・経路・優先度を分けて記録。優先度の保証は主張しない。
5. T14 圧縮前後の marker・遵守。PostCompaction の additionalContext 可否は実測のみで判断。
6. T08 4 role 同時（各 marker 交差 0）、T10 resume/load、T12 切断、T13 close/cancel、T16 共存、T20 プロセス解放、T24 遅延 p50/p95・RSS・追加 turn。
7. 追加の測定: hook 発火回数、`_meta` 無視の確認、Devin が見た実モデル ID。

## 3. 合格基準

採用候補 1 つ以上で marker 受理試行 3/3 + 負対照 1/1、本番差分 0、既存 MCP/Rules/Hooks 不変、秘密出力 0。残存優先度・圧縮の制約を明記。基準未達なら IMPLEMENTATION_DECISION の撤退条件へ。

## 4. 停止条件（即停止・報告）

想定外の課金/認証画面、既存 session/MCP 起動の変化、permission 設定の変化、secret の出力、所有者不明プロセス、フォールバックによるモデル変更、本番 daemon/`~/.paseo` への書込み検知、試験予算超過。

## 5. 復元・cleanup

自分が起動した PID のみ終了。専用 `PASEO_HOME`・`.artifacts\gateb` を削除（DAB 所有物のみ）。Devin 側に生じたセッション履歴は**削除しない**（`delete` を呼ばない）。試験 session の ID を一覧化して報告し、整理はユーザー判断。ledger は mock と別ファイル（実機認定は別台帳）。

## 6. 事前確認が必要な質問（承認時に回答がほしい点）

0. （B0 後に追加）B1 以降は実 HOME の認証を使うため、試験 session が本番 session store に残る（`delete` はしない）。許容するか。許容しない場合は専用の Devin アカウント/環境が必要。native が未広告のため、試験対象は first-prompt と hook のみ。


1. B0 の範囲（initialize のみ）を許可するか。Devin の認証状態が読まれることに同意するか。
2. 使用モデルと利用枠（無料/有料表記）の許容、30 turn 上限。
3. 別の plugin の現在の有効/無効状態（二重注入回避のため）。
4. 新規 plugin の provider ID/表示名（本番 `devin-acp` と別にする前提で可か）。


## Gate B 実施記録（2026-12-21）
B0 と B1/B2 の一部（C0・C3・C4・形式競合）を実施。結果は POC_EVIDENCE.md「Gate B 実機試験結果」。未実施: T14 圧縮、T08 同時 4 role、子 Agent、load/resume、C5。残り予算: 約 17 turn（上限 30）。

追記: 続行試験で T08/T10 は PASS、T14 は圧縮が実行されず不成立。残り: T14（長い履歴での圧縮）、子 Agent・plugin 実機（B3 = plugin 導入＋隔離 Paseo、別承認）、C5。Gate C へ進む判断材料（first-prompt の実用性）は揃った。
