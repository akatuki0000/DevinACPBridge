# Gate D5-0 結果: 同等性・強制終了・再認定（隔離のみ）

実施: 2026-12-21。隔離 home（port 6790、relay 無効）のみ。本番 daemon・本番設定・本番 plugin には触れていない。
モデル turn: **1**（再認定ドライバの実機 dry-run。上限 3）。新規 session のみ・delete なし。

## 1. 起動時の不具合（devin-dab が `did not initialize` で error）— 原因と修正
- 原因: Paseo の ACP 起動待ちは既定 **10 秒**（`startupTimeoutMs`）。proxy 経由の initialize は実測 5.4 / 8.1 / 6.0 秒、Devin 直結でも 7.4 秒のことがあり、余裕がなかった。
  さらに **devin.exe（261MB）の sha256 計算だけで約 7 秒**かかる（pin 検証を毎起動で実施していたため）。D3 の子 Agent 初回失敗・Gate C の「ACP connection closed」も同じ原因の可能性が高い（未証明）。
- 修正（いずれも試験あり）:
  1. `plugin/index.server.ts`: `acpOptions.startupTimeoutMs` を既定 30000（`DAB_STARTUP_TIMEOUT_MS` で上書き）。
  2. `src/transport/run.ts`: exe の sha256 を (path,size,mtime) キーで `<ledgerDir>/exe-hash-cache.json` にキャッシュ。`agent.rehashEveryStart:true` で毎回計算。
     **限界**: size と mtime が同一のまま差し替えられた場合は検知しない（cert の identity 照合は initialize の name@version でも行う）。厳格運用なら rehashEveryStart。
  3. 診断用 `DAB_TRACE_FILE`（本文・_meta 本体・MCP ヘッダ・トークンを含まない redact 済み wire 要約。未設定なら無効）。
- 修正後: `devin-dab` は `available`、モデル 197 件、Bypass 含む 5 モード。

## 2. 同等性（devin-acp のコピー vs devin-dab）— 推論なしで実測
profile 相当の指定（model / thinking / mode=bypass）で、同一の 3 パターンを両 provider に新規作成し、Paseo 側スナップショットと wire（redact 済みトレース）を確認。

| 指定 | devin-acp（コピー） | devin-dab |
|---|---|---|
| swe-2-1-medium / max / bypass | model・thinking=max・mode=bypass 反映 | 同左 |
| swe-2-high / max / bypass | 同左 | 同左 |
| swe-2-flash-medium / medium / bypass | 同左 | 同左 |

- wire 上は `session/set_config_option` が mode → model → thought_level の順に送られ、Devin の応答 `configOptions.current` で反映を確認（devin-dab）。**profile の 5 件のうち 4 件（devin-acp 使用分）が使う model/thinking/mode は同等に反映される。**
- 注意すべき差分（profile 現行値には影響しない）:
  - カタログ: devin-acp 70 件 / devin-dab 197 件。devin-dab は Fusion の組合せ 128 件を個別モデルとして列挙し、devin-acp 固有の `fusion` 単独項目は無い。
  - thinking の選択肢: swe-2-1-medium は devin-acp が low〜max の 5 段階、devin-dab は medium/high/max の 3 段階表示（Devin 側 wire は 5 段階を返しており、Paseo 側の汎用 ACP 表示の差）。既定値も異なる（devin-acp: medium、devin-dab: high）。**profile が thinking を明示している限り影響なし**。未指定の運用では既定値が変わる。
  - Speed（standard/fast）・Fusion 専用 UI・既存 plugin 固有の機能は devin-dab には無い（profile は未使用）。
  - 既定モード: 未指定時 devin-dab は accept-edits（profile は bypass 明示）。
- **未検証**: `devin-review` provider（SWE-check Reviewer、別起動引数）。実モデルでの反映後の挙動差（スナップショットと wire の一致のみで、推論の質・速度は未比較）。

## 3. 強制終了時の孤児プロセス
- 隔離 daemon（worker と supervisor）を PID 指定で `taskkill /F`（/T なし）した後 8 秒・28 秒で確認: **proxy 0 / devin 0**。stdin 切断を契機に DAB の猶予 kill が自分の子孫を終了した。
- proxy のみを `taskkill /F` した場合（猶予 kill が走れないケース）: devin は 2 秒以内に消滅（Devin 側が親の stdin/pipe 切断で終了）。
- 結論: 今回の 2 ケースで孤児は発生せず、Job Object 無しでも実害なし（サンプル各 1。PC 強制電源断・OS 強制終了は未検証）。

## 4. 再認定ドライバ `scripts/recertify.mjs`
- `--config <dab.json> [--turns N] [--days D] [--write]`。使い捨て台帳 + 15 分の試行 cert で実 proxy 経由に N 回の新規 session を作り、役割側だけの marker が返るかを判定。全件成功かつ他 marker 混入 0 の場合のみ、**`--write` 指定時に限り**対象台帳へ VERIFIED_APPROX を書く（既定は dry run）。失敗時は既存 cert を変更しない。pin 不一致なら中止（pin は人が更新）。
- 試験: mock agent で 3 件（成功→cert 作成 / dry run と失敗は無変更 / pin 不一致で中止）、実機 dry-run 1 turn（affogato@3000.17.1027、1/1、4.7 秒）。
- これで Devin 更新による cert 失効（fail-closed）後の復旧が 3〜6 turn で行える。

## 5. 副作用・後始末
- 隔離 daemon: 停止済み（強制終了試験のため PID 指定で kill）。自分が起動した proxy / devin の残存なし。本番 daemon（6767, PID 34300）と本番 devin 3 件は健在。
- 本番ファイル（config.json / plugins/sources.json / daemon-keypair.json）のハッシュは不変。`%LOCALAPPDATA%\DevinACPBridge` は未作成。
- 隔離 daemon 起動時の組込み provider probe により `~/.claude` 等のキャッシュ更新はあり得るが、他プロセスと区別不能（D1/D2 と同じ）。
- 本番 Devin の session store に試験 session が増加（devin-acp コピー 3 + devin-dab 6 の「推論なし」session 9、再認定 1 の計 10 件。累計 54 件以上）。いずれも delete していない。推論なしの session はモデル呼び出しなし。
- 一時ディレクトリ `dab-recert-*` は削除済み。

## 6. 判断ゲート G1
| 案 | 内容 | 評価 |
|---|---|---|
| **A（推奨）** | 現行 devin-dab のまま profile を 1 件ずつ切替 | profile の model/thinking/mode は同等に反映されることを wire で確認。Speed/Fusion UI を使っていないことが前提。`devin-review` は別途（SWE-check のみ。切替対象から除外し先送りも可）。 |
| B | devin-dab にカタログ整形（Fusion 整理・thinking 表示 5 段階化）を実装 | 現 profile には不要。必要になった時点で別レビュー付き。 |
| C | 導入せず Devin native 対応を待つ | 今も有効な選択肢（native 広告は未）。 |

推奨は **A**。ただし次の条件を D5-1 以降の承認時に確認する:
1. 本番 daemon の PATH で `node`（22.18+）が見つかること（未確認。隔離 daemon はこの端末の PATH を継承）。
2. 別の plugin の初回注入が無効であること（二重注入防止。未回答）。
3. 本番 `dab.json` の `agent.exe` に絶対パス、`sha256` pin、初回起動は hash キャッシュ未作成のため約 7 秒余分にかかる（startupTimeout 30 秒で吸収）。
4. 認定は隔離台帳のものを流用せず、本番台帳で `recertify.mjs --write` により新規作成する（推奨。3 turn、Free モデル）。
