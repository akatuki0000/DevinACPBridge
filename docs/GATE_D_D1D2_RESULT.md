# GATE_D_D1D2_RESULT（D1/D2 実測結果 / 2026-12-21）

範囲: 隔離 Paseo daemon（home=`.artifacts/gated/home`、`127.0.0.1:6790`、relay 無効）＋ mock agent。**推論ゼロ**（Devin・モデルは一切呼んでいない）。本番 daemon・本番 `~/.paseo`・Devin 設定には書き込んでいない。

## 結論
`devin-dab` plugin は **実 Paseo 0.22.1 daemon に読み込まれ、profile の systemPrompt が plugin → proxy → agent の経路で first-prompt として配達されることを実測した**。ただし、D0 では見えなかった **Paseo ホスト固有の制約を 3 件発見し、plugin と staging を修正した**（下記）。

## D1 隔離 daemon
| 確認 | 結果 |
|---|---|
| 起動 | `paseo daemon start --home <隔離>`、supervisor PID を記録して PID 限定で停止。本番 daemon（6767、PID 34300）は起動前後で同一 |
| 隔離 config | `daemon.listen=127.0.0.1:6790`、`relay.enabled=false`、`pluginsEnabled=true` のみ（本番 config は読んでいない） |
| 停止 | `paseo daemon stop --home <隔離>` で隔離 daemon のみ停止。残存プロセスなし |
| 本番ファイル | `config.json` / `plugins/sources.json` / `daemon-keypair.json` の sha256 不変、`paseo.pid` の内容（pid/startedAt）不変 |
| 注意 | 隔離 daemon は起動時に組込み provider（claude/codex/copilot/opencode ほか）の catalog probe を走らせた。`~/.claude` / `~/.codex` のキャッシュ・ログ類に更新時刻の新しいファイルがあるが、本番 Paseo・この Claude Code・Devin が並行稼働しているため **隔離 daemon 由来かの区別はできない**（設定・認証ファイルの変更は確認していない） |

## D2 で発見した Paseo ホストの制約と対応
| # | 発見（実測） | 対応 |
|---|---|---|
| 1 | `paseo plugin install <directory>` は **コピーせず参照**する（config の `source: directory, path` が元ディレクトリを指す） | staging は恒久的な場所に置く必要がある（D5 計画に反映） |
| 2 | ホストは plugin を **esbuild で CJS にバンドルし `eval` 実行**する。`import.meta.url` / `__dirname` が使えず、`new URL(…, import.meta.url)` は `Invalid URL` で load 失敗 | plugin は自分の場所を実行時に知れない。staging 時に proxy の絶対パスを `server/dab-location.ts` へ生成して埋め込む方式に変更（`DAB_RUN_TS` で上書き可、見つからなければ明示エラー）。import.meta/__dirname 不使用を試験で固定 |
| 3 | plugin が import するモジュールは `client/` `server/` `shared/` 配下に限る（`dab-location.ts` をルートに置くと build 失敗） | `server/dab-location.ts` に配置。`src/` はエントリから import されないため対象外 |
| 4 | `paseo run` に systemPrompt の指定がなく、daemon の `/mcp` は既定では未公開（404） | Paseo クライアントライブラリ（asar のコピー）経由で隔離 daemon にだけ `agents.create({config:{provider:'devin-dab/default', systemPrompt}})` を送った。スクリプトは `docs/evidence-d2-*.mjs` |

付随: 設定に `agent.args`（既定 `["acp"]`）を追加（mock agent を指定するため）。plugin 登録時の `command` は `["node", <run.ts>, "--config", <DAB_CONFIG>]`、`launchWrap:true`。daemon 環境の `node` が解決され Node 24.23 の type stripping で proxy が起動した（**隔離 daemon はこの端末の PATH を継承している。本番 daemon の PATH で同じかは未確認**）。

## D2 配線の実測（wire は mock agent の受信ログ）
| シナリオ | 結果 |
|---|---|
| catalog probe（initialize→session/new→session/close） | `_meta` なし。proxy は透過 |
| S1 profile 付き agent、2 回 prompt | agent が受信した `session/new` に **`_meta.dab` は存在しない**（proxy が除去）。1 回目の `session/prompt` の先頭に `<dab_role_contract>` が合成され、ユーザー本文は後続ブロックとして保持。2 回目は本文のみ（**再注入なし**） |
| S2 profile なし | `session/new`・`session/prompt` とも一切変更なし |
| S3 `deliveryOwner: "external"` | profile 付きでも DAB は注入しない（二重注入防止） |
| Paseo 側の他経路による注入 | 観測されず。agent が受け取った systemPrompt 相当は DAB 合成分のみ（`session/new` に systemPrompt フィールドなし、`session/prompt` の追加ブロックは DAB 契約のみ） |
| 台帳 | binding は `BOUND → SENDING → DELIVERED`、**本文はファイルに無い**（役割文字列の grep 0 件）。session ID は mock が衝突するため `MOCK_UNIQUE` を追加して検証 |
| ピン | `agent.sha256` を node.exe に設定し、実際に spawn するファイルのハッシュ一致で起動（daemon 経由でも成立） |
| `sessionOpen`→`_meta.dab` の写像（m7） | 上記 S1 で間接的に確認（agent 側に `_meta.dab` が無く、かつ役割が配達された＝proxy の手前に DTO が届いた）。daemon↔plugin 間の生ワイヤ自体は未観測 |

## まだ確認していないこと
- **実 Devin** での挙動（D3、推論あり・別承認範囲内で実施予定）。
- resume / daemon 再起動後の既存 agent の再開（台帳の永続化は単体試験のみ）。
- 本番 daemon の環境（PATH の `node` と Node ≥ 22.18）。
- 4 role 同時・子 Agent（D3）。
- 孤児プロセス（daemon が proxy を強制終了する経路）。

## 後始末
- 隔離 daemon は停止済み、残存プロセスなし。隔離 home・ledger・mock ログは `.artifacts/gated/`（gitignore）に残している。**wire ログには隔離 daemon の一時的な MCP 認証トークンが含まれる**ため、docs には転記していない（daemon 停止済みで無効）。
- 検証: typecheck エラー 0、`npm test` **60 件 pass / 0 fail**（`.artifacts/test-run-gated2.txt`）。staging manifest sha256 先頭 `c8255f8b6ee1bfb4`。
