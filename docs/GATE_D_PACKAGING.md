# GATE_D_PACKAGING（D0 実測結果 / 2026-12-21）

範囲: 推論ゼロ・本番に書き込みなし。リポジトリと `.artifacts/gated/` のみを変更。Paseo の daemon・CLI の実行・plugin install は **していない**（D1/D2 の承認事項）。

## 確認できたこと（実測）
| 項目 | 結果 | 根拠 |
|---|---|---|
| 既存 plugin（devin-provider）の配置 | `~/.paseo/plugins/<id>/<uuid>/checkout/`（git clone）。`node_modules` なし。`.ts` エントリ（`index.server.ts`）、依存は `@getpaseo/plugin` と `zod` を **ホストが解決**、内部 import は `./x.js` 表記で `.ts` を指す（ホストが変換） | 読取専用で構成を確認 |
| DAB plugin の外部依存 | `@getpaseo/plugin`（ホスト提供）と node 組込みのみ。`src/` も node 組込みのみ（zod 不使用） | `src`, `plugin` の import を集計 |
| コピー型 install で壊れる問題 | 現行実装の `../src/transport/run.ts` 固定参照は、plugin 単体をコピーすると壊れる（推定）。**修正済み**: `./src/…` → `../src/…` の順に探索、`DAB_RUN_TS` で上書き可、どれも無ければ起動時に明示エラー | 修正前後のコードと下記試験 |
| staging 生成 | `scripts/stage-plugin.mjs`: リポジトリ内にのみ出力（外は拒否）、`MANIFEST.json`（全ファイル sha256）、tests/hook/node_modules/.artifacts を含めない。**12 ファイル**、manifest の sha256 = `8b0e0d62…0ce9` | tests/staging.test.ts |
| staging 単体の型検査 | 通過（ホスト型を paths で対応付け。リポジトリの `src`/`tests` に依存しない） | 同上 |
| コピー先での実動作 | staging をリポジトリ内の別ディレクトリにコピーし、そこから `run.ts` を起動 → `_meta.dab` は agent に届かず、first-prompt 契約が合成され、台帳はコピー側に作られ本文なし | 同上（mock agent） |
| plugin の実ロード（node 上） | staging 配置 → `./src` を採用、repo 配置 → `../src`、`DAB_RUN_TS` 上書き、どちらも無ければ `proxy entry not found` で失敗、`DAB_CONFIG` 指定時のみ `--config` が付く。`runAcpProvider` が `id=devin-dab`・`command=['node', <run.ts>]` を返すことを確認 | 同上 |
| 全体 | typecheck エラー 0、`npm test` **59 件 pass / 0 fail**（55 + staging 4） | `.artifacts/test-run-gated0.txt` |

## 試験の途中で起きた不具合（記録）
- staging 試験の初版で mock agent の identity を誤り（`mock-agent@1.0.0` ≠ `mock@1`）、route が FEATURE_UNAVAILABLE になって応答が返らず、アサーション失敗後に子プロセスが残ってテスト全体が停止した。cert の key を修正し、試験は失敗時も必ず自分の子プロセスツリーを終了するようにした。停止した自分のプロセスのみを PID 指定で終了、残存なしを確認。製品コードの問題ではない。

## 未確認（D2 で実測）
- Paseo ホストが plugin を変換・読込むときの `import.meta.url` の実体（元の配置を指すか、変換後のキャッシュを指すか）。キャッシュを指す場合は `./src` が見つからず明示エラーになるため、`DAB_RUN_TS` か src の絶対パス指定が必要。
- `paseo plugin install <directory>` が directory を **コピーするのか参照するのか**（コピーなら staging が自己完結のため成立、参照なら repo 配置でも成立）。
- daemon 環境で `node` が PATH 解決でき Node ≥ 22.18 であること。
- `sessionOpen`→`_meta.dab` の wire 上の写像（m7）。

## 本番への影響確認
- `~/.paseo/config.json` sha256 不変（`34E56BBC…D8678`）、`~/.paseo/plugins/sources.json` は読取のみ（sha256 `D066F151…503C`、変更なし）。`%LOCALAPPDATA%\DevinACPBridge` は未作成。自分が起動したプロセスの残存なし。
- 生成物は `.artifacts/gated/pkg`（staging）、`pkg-test`・`copy-*`・`lonely`（試験用、`.artifacts` は gitignore 済み）。
