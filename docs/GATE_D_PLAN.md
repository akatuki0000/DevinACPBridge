# GATE_D_PLAN（Gate D 計画案 / 2026-12-21）

状態: **計画のみ。Gate D の各段階は未承認で、何も実行していない。** 本番（`~/.paseo`、既存 plugin、daemon、Devin の設定と session）への変更は D5 まで一切行わない。

## 0. 調査で確認した事実と、未確認のまま残る点

| 区分 | 内容 | 根拠 |
|---|---|---|
| 確認済み | `paseo` CLI は `--home <path>` で daemon home を選べる（`plugin install/ls/logs`、`daemon start`） | `paseo plugin --help`、`paseo daemon start --help`（help のみ実行、home は作られなかった） |
| 確認済み | `paseo plugin install` は directory / git / npm / registry を受け付ける。`--id` で ID 指定可 | `paseo plugin install --help` |
| 確認済み | 本番 daemon は `127.0.0.1:6767` で待受、relay 有効、plugin 5 件（devin-provider ほか）が directory source で登録済み | `~/.paseo/config.json` のキー構造のみ読取（値は出していない） |
| 確認済み | 既定ポートは 6767、`PASEO_LISTEN` で変更可能、`PASEO_HOME` あり | Paseo 0.22.1 のコード（asar コピー）静的読取 |
| 確認済み | 本番の既存 agent は `devin` = `["devin","acp"]`（汎用 ACP）。plugin 経路に systemPrompt を渡す入口は無い | Gate A |
| **未確認** | directory 指定の install は plugin ディレクトリを**コピーする**と思われる（既存 plugin は `plugins/<id>/<uuid>/` 配下）。コピーなら、現在の `index.server.ts` の `../src/transport/run.ts` 相対参照は**壊れる** | 実装未確認。D0/D2 で検証 |
| **未確認** | plugin ホストが `.ts` エントリと `@getpaseo/plugin` の解決をどう扱うか（既存 devin-provider の構成は参照可能だが、読んだ範囲では断定できない） | D0 で既存 plugin の構成を読取って確認 |
| **未確認** | `runAcpProvider` の `command: ['node', …]` が daemon の環境で `node`（Node ≥ 22.18）を解決できるか | D2 で確認 |
| **未確認** | `sessionOpen`→`_meta.dab` が wire 上で実際にそう写像されるか（レビュー m7） | D2 の mock agent で確認 |
| **未確認** | 本番で別の plugin（paseo-sidebar-enhanced）の初回 prompt 注入が現在有効か | ユーザー回答待ち。`deliveryOwner` の既定に影響 |

## 1. 全体方針
- **分離の原則**: 隔離 daemon は別 home・別ポート・relay 無効・別 keypair。本番 `~/.paseo` は読まず、書かず、`--home` を付け忘れた場合に備えて**全コマンドに `--home` と `PASEO_HOME` の両方を明示**する（付け忘れ防止のため、ラッパースクリプトを 1 本に集約する）。
- **段階ごとに停止条件と証跡を定義**し、停止条件に触れたら次へ進まず報告する。
- **推論は最小限**（隔離実機は新規 session のみ、`swe-2-1-medium`、合計 ≤ 12 turn の案）。D0〜D2 は推論ゼロ。
- 認定（`certs.real.json`）は隔離 home 内の ledger にのみ作る。本番 ledger には D5 まで作らない。mock 認定の流用は禁止のまま。

## 2. 段階

### D0 パッケージング（承認不要の範囲で可・推論なし・本番に触れない）
目的: plugin を**自己完結のディレクトリ**にして、コピー型 install でも壊れないことを静的に確認する。
- 作業: `.artifacts/gated/pkg/` に staging（`paseo-plugin.json`、`index.server.ts`、`src/`（core/state/transport）、必要なら `package.json`）。`index.server.ts` の `runTs` は `./src/transport/run.ts` を優先し、無ければ `../src/…` にフォールバックするよう修正（現在の実装は後者のみ）。
- 既存 plugin（devin-provider）の構成を**読取専用**で確認し、`.ts` エントリ・依存解決・`package.json` の要否を揃える。
- 検証: staging ツリーで `tsc` と plugin 単体テストを実行。staging へ変更を加えても元のリポジトリが壊れないこと。
- 成果: `docs/GATE_D_PACKAGING.md`（実測結果）。
- 停止条件: 既存 plugin の構成が想定と異なり、staging で解決できない場合。

### D1 隔離 daemon の起動（要承認・推論なし）
- `PASEO_HOME=.artifacts/gated/home`。`config.json` を新規作成: `daemon.listen = 127.0.0.1:6790`（6767 と競合しない、起動前に空き確認）、`relay.enabled = false`、`pluginsEnabled = true`、`plugins` と `agents.providers` は空。CORS・app baseUrl は触らない（既定）。
- 起動: `paseo daemon start --home <隔離>`。起動した **PID を記録**し、停止は自分の PID のみ（本番 daemon・本番 PID ファイルには触れない）。
- 確認: 本番 `paseo.pid`・本番ポート 6767・本番 `config.json` のハッシュが前後で不変。隔離 home 以外にファイルが増えていない（`%LOCALAPPDATA%` の差分確認を含む。Gate B のとおり環境変数だけでは完全隔離にならない可能性があるため、差分を実測して報告する）。
- 停止条件: 本番 daemon に影響（接続断・pid 変更）、または隔離 daemon が本番の keypair/relay に接続しようとした形跡。

### D2 plugin install と配線確認（要承認・推論ゼロ）
- `paseo plugin install <staging> --home <隔離> --id devin-dab`。`plugin ls` / `logs` で登録・エラーを確認。
- agent の実体は **mock agent**（`dab.json` の `agent.exe` に node、argv は mock）で、モデルを呼ばない。ここで検証する項目:
  1. `devin-dab` provider が登録され、`node run.ts` が daemon の環境で起動できる（Node バージョン問題 / PATH 問題の確認）。
  2. profile 付き `create_agent` で、plugin → proxy → mock agent の wire 上に `_meta.dab` が **proxy の手前にだけ**存在し、agent 側には届かない（m7）。
  3. profile なしでは `_meta` が一切付かない。
  4. 同一プロセス再起動後の台帳復元、`deliveryOwner: external` で注入されないこと。
  5. Paseo が提供する他の経路（初回メッセージ注入など）が働いて二重注入にならないか。
- 成果: wire ログ（本文は digest のみ）と `docs/POC_EVIDENCE.md` への追記。
- 停止条件: install がコピーした先で動かない場合は D0 に戻る。daemon が plugin を読み込めない、または本番設定に書き込もうとした場合は即停止。

### D3 実 Devin での隔離 Paseo 試験（要承認・推論あり・新規 session のみ）
turn 予算（案、合計 ≤ 12）:

| 試験 | 内容 | turn |
|---|---|---|
| root | profile 付き agent 作成 → marker 質問（2 回） | 2 |
| resume | 同 agent の再開で再注入されないこと、役割保持 | 1〜2 |
| 4 role 同時 | 同一 cwd で 4 profile（相互混入 0 の確認） | 4 |
| 子 Agent | supervisor が `create_agent` の `settings.systemPrompt` に本文を渡した場合の到達（daemon の MCP を直接叩く案。モデル駆動の supervisor に依存しない形を設計してから実施） | 2〜3 |
| 衝突 | 役割と user の出力形式指示が衝突した場合 | 1 |
- 前提: 実 Devin の認証は Devin 側の既存ホームを使う（Paseo の隔離 home に認証は無い）。**新規 session のみ**・delete 禁止は継続。試験 session は本番 session store に増える（現在 37 件、さらに増える）。
- 停止条件: marker 到達が 0 件、または他 role の混入、または SENDING のまま応答なしが再発して原因が proxy 側と疑われる場合。

### D4 認定と合否（隔離 home 内のみ）
- 合格基準（案）: D2 の wire 条件がすべて成立、D3 で到達 100%（ただし 1 回の応答なしは再試行 1 回まで許容し、原因を記録）、混入 0、resume で再注入 0、`deliveryOwner: external` 二重注入 0。
- 通れば隔離 ledger に `VERIFIED_APPROX`（agent identity 固定、有効 30 日）の認定を作成。結果が弱い場合は「認定なし」のまま報告し、無理に認定しない。
- 自動圧縮・複数回圧縮・別 Devin 版は未カバーのまま、制約として認定に注記する。

### D5 本番導入計画（**別承認・本計画では実行しない**）
- 事前: 別の plugin の初回注入の状態確認（二重注入防止）、本番 `config.json` と `plugins/sources.json` の**バックアップとハッシュ記録**、本番 ledger ディレクトリの用意。
- 手順案: ① `paseo plugin install <staging> --id devin-dab`（本番 home）→ ② `%LOCALAPPDATA%\DevinACPBridge\{dab.json, certs.real.json}` を配置（`agent.exe` は絶対パス、`agent.sha256` を設定）→ ③ 対象 profile の provider を `devin-dab` に向ける（**既存 profile の変更は 1 件ずつ、事前に差分を提示**）→ ④ daemon 再起動が必要かを D2 で確認した結果に従う。
- ロールバック: `plugin remove`（ID 指定）、profile の provider を元に戻す、バックアップから `config.json` を復元、台帳は残す（監査用）。`dab plan uninstall` の出力と一致させる。
- 本番の既存 `devin` / `devin-review` provider と plugin は無変更。

## 3. 承認をお願いしたい点
1. D0（staging 作成と `index.server.ts` の相対パス修正）に進んでよいか。
2. D1/D2 の隔離 daemon（別 home・ポート 6790・relay 無効・PID 限定停止）と `paseo plugin install --home <隔離>` を許可するか。
3. D3 の turn 予算（案 12）と、新規 session のみ・delete 禁止の継続。
4. 別の plugin の初回注入は現在有効か（`deliveryOwner` の既定に必要。D5 前までに）。
5. 37 件の試験 session を残すか、削除するか（削除はユーザー自身の操作を想定）。

## 4. 見積り（実測ではない）
D0: 0.5〜1 人日 / D1〜D2: 1 人日 / D3〜D4: 1 人日 / D5 計画の最終化: 0.5 人日。D3 の子 Agent は supervisor 依存を避ける設計が要るため、想定より延びる可能性がある。

## 5. 既知の限界（Gate D でも解消しない）
- first-prompt は user レベルの近似で、system-level ではない（Devin が systemPrompt を広告したら native へ切替）。
- 自動圧縮・複数回圧縮での保持は保証しない。
- Paseo が proxy を強制終了した場合の `devin` 孤児化（Job Object 未実装）。D3 で実際の終了経路を観察し、必要なら対策を別途設計する。
