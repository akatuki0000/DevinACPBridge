# GATE_C_DESIGN（最小実装の設計レビュー案 / 2026-12-21）

**本書は設計案であり、実装・導入の承認ではない。** Gate C の実装着手は本書へのユーザー承認後。Gate D（導入）は別承認。

## 1. 前提（Gate A/B で確定した事実）

| 事実 | 根拠 |
|---|---|
| Paseo 0.22.1 は profile 本文を ACP setup に載せない。本文は `transformer.sessionOpen` にのみ渡り、返した `metadata` が `_meta` として `session/new|load` に載る | DISCOVERY §2 |
| 利用可能な transformer フックは `discover/sessionOpen/command/config/configure/createSessionObserver/notification/toolCall/toolCallTimeline/turnEnd`。**prompt を書き換えるフックは無い** | `connection.js` の `transformer.*?.` 走査 |
| Devin 3000.17.1027 は systemPrompt を広告しない（native 不成立） | B0 |
| first-prompt 4/4、同時 4 role 交差 0、load で追加注入 0、圧縮後保持（限定）。hook 3/3（登録済み session のみ、初回のみ） | POC_EVIDENCE |
| 子 Agent は orchestrator が `settings.systemPrompt` に本文を渡した時のみ同経路に乗る | DISCOVERY §2-8 |

帰結: first-prompt の合成は **proxy でしか行えない**（plugin 単独では不可）。したがって最小構成は「plugin（本文取得）＋ proxy（route 判定・合成・台帳）」の 2 部品。

## 2. スコープ（Gate C で作る/作らない）

作る:
1. `dab-proxy`: stdio ACP proxy（PoC `src/transport/proxy.mjs` の製品化）。
2. `dab-plugin`: 独立 Paseo provider plugin（新 ID・新ディレクトリ。既存 `devin-provider` は不改変）。`runAcpProvider` で `devin acp` を proxy 経由で起動し、`sessionOpen` で `_meta.dab.profile` を返す。
3. 永続台帳（delivery state）、route 選択（native/first-prompt、hook は後述）、`dab doctor|status|plan`（read-only 診断）。
4. 自動停止: initialize が systemPrompt を広告し、かつ認定済みなら first-prompt を 0 回にする（B01〜B11 の挙動を実機認定台帳に接続）。

作らない（Gate C 外）: hook 方式の製品化、Paseo/既存 plugin の改変、UI、usage/lifecycle 等の F20 以降、自動インストール、retire の実行（plan 表示のみ）。

hook を外す理由: 到達は 3/3 だが、(a) 共有 hook 設定の追記が別承認、(b) SessionStart 競合、(c) 注入位置不明。first-prompt が全測定項目で上回るため、hook は「native も first-prompt も不可の場合の将来オプション」とし、台帳の route enum には残す（`HOOK_CONTEXT` は `UNAVAILABLE` 固定）。

## 3. アーキテクチャ

```
Paseo daemon ── dab-plugin (runAcpProvider, id: devin-dab)
                  └ command: node <dab>/proxy.mjs --config <dab.json> -- devin acp
                  └ transformer.sessionOpen({systemPrompt, persistence})
                        → metadata: { dab: { profile: DTO } }   // _meta として new/load に載る
proxy.mjs: initialize を観測 → capability 判定
           session/new|load|resume: _meta.dab を必ず除去（agent へ漏らさない）
             route=NATIVE（認定＋広告時のみ）→ params.systemPrompt{append}
             route=FIRST_PROMPT → 台帳に BOUND、最初の session/prompt に <dab_role_contract> を先頭合成
             それ以外 → 明示エラー（無言で role 無し実行しない）／profile 無し → 完全パススルー
devin acp (純正、無改変)
```

- DTO: DAB_SPEC §4.2。`clientAgentId` は plugin が Paseo の agent/session 識別子から付与（`sessionOpen` 入力に含まれる範囲を実装時に確認。無ければ `boundarySessionId`）。
- `systemPrompt`（Paseo 結合済み: profile + daemon append + plugin append）全体を role contract として扱う（分離不可、仕様化）。
- 1 ACP プロセスが複数 session を扱うため、binding は sessionId 単位（PoC 実装済み）。

## 4. 状態・台帳

- ファイル: `%LOCALAPPDATA%\DevinACPBridge\ledger.jsonl`（追記、atomic rename で compaction）＋ `bindings.json`。DAB 所有物のみ。本文は保存せず SHA-256・長さ・revision・route・state のみ（S05）。
- 状態遷移: CREATED→BOUND→SENDING→DELIVERED / FAILED / AMBIGUOUS。**プロセス再起動後に SENDING が残っていれば AMBIGUOUS として読み、自動再送しない**（T12、PoC はメモリ内のため Gate C で永続化）。
- load/resume で台帳に DELIVERED があれば「注入済み」、無ければ UNKNOWN＝注入しない（T10 は実機 PASS）。
- 破損・不整合は fail-closed（T18）。TTL/GC は DAB 管理データのみ、未解決状態は GC しない。
- mock 認定と実機認定は別ファイル（`certs.mock.json` / `certs.real.json`）。実 proxy は mock 台帳を読めない。

## 5. Route/認定/自動停止

- 実機認定の初期値: first-prompt = `VERIFIED_APPROX`（Gate B 実績を trial 記録として取り込み、認定条件の充足には Gate B 未実施項目＝子 Agent・plugin 実機を残す）、native = UNSUPPORTED。
- 認定キー: Paseo 版・plugin rev・devin exe SHA-256・SDK/wire 版・feature・OS（COMPATIBILITY §4）。変化で失効→ `doctor` が再検証手順を表示、**自動で推論しない**。
- 失効時の挙動: 認定が無い近似は使わず明示エラー（既定ポリシー AUTO）。ユーザーが `allowFirstPrompt: true` を設定済みで直近認定が有効な間のみ first-prompt を使う（同意の scope/version/用途を設定に保存）。
- 自動停止: initialize で systemPrompt 広告 + native 認定済み → first-prompt 0 回。広告のみは停止しない（B01）。
- 二重注入防止: 設定 `deliveryOwner: "dab" | "external"`。`external`（別の plugin 等が初回注入する運用）では DAB は注入せず、profile があっても NONE（警告付き）。本文一致での推定はしない。

## 6. 設定とセキュリティ

- 設定 `dab.json`（DAB 所有、ユーザー編集）: `policy`, `allowFirstPrompt`, `deliveryOwner`, `maxProfileBytes(65536)`, `ledgerDir`, `agent.exe`/期待 SHA-256（不一致なら起動せず diagnostics、PATH 置換なし）。
- argv 配列で起動（shell 不使用）、本文は argv に載せない（stdin JSON-RPC のみ）。stdout は protocol 専用、診断は stderr/台帳。
- 未知メソッド・通知・拡張はバイト保全で透過（T21）。ライフタイム: 子 `devin acp` の stdin close/終了に連動して終了、**自プロセスツリーのみ**終了（B0 で MCP 孫プロセスが残る件への対策として、Windows の Job Object 相当ではなく `taskkill /T` を使うのは proxy 所有の PID に限定）。
- ログに本文・token・MCP secret を出さない（S05）。

## 7. 技術選定・ビルド

- TypeScript（Paseo plugin SDK が TS）。proxy/core は PoC の JS を移植し型付け。依存は最小（`@getpaseo/plugin` は plugin のみ、proxy は Node 標準のみ）。
- 要承認事項: `@getpaseo/plugin@0.22.1`（`sessionOpen` の型・契約確認用）を npm から取得する必要がある（ダウンロード）。現環境の checkout には未インストール。独立フォルダ内に限定して実施。
- Windows build: `npm ci` ＋ `tsc` ＋ `node --test`、lock ファイル・版・digest を記録。クリーン環境再現を CI 相当のスクリプトで検証。

## 8. テスト計画（Gate C 完了条件）

| 区分 | 項目 | 方法 |
|---|---|---|
| 継続（PoC→製品） | T01,T03〜T06,T08〜T12,T17,T19,T22 / B01〜B07,B09〜B11 | mock + Gate B 実機再現 |
| 新規 | T13 close/cancel/restart、T15 profile 更新、T18 台帳破損、T20 プロセス解放、T21 permission/cancel/stream pass-through、B08 二重注入検出、B12/B13/B14（plan 出力） | mock |
| 実機（承認枠内） | plugin 経由の root、子 Agent（`settings.systemPrompt`）、4 role 同時、resume | 隔離 Paseo（別承認：plugin 導入・Paseo 起動） |

合格条件: 採用 route の必須項目に fail/blocker 無し。全項目を pass/skip/unsupported/fail/blocker で記録。PoC で NOT COVERED だった T13/T18/T20/B08/B12〜B14 を必ず埋める。

## 9. 独立レビュー

実 diff と実行証跡のみで判定（宣言では PASS にしない）。重大度別の残指摘と remediation を記録。レビュー担当（別 session/別モデル）の起動は、Gate C 承認時に許可範囲・上限（同時 1）を指定してもらう。

## 10. 工数・リスク（概算）

| 作業 | 目安 |
|---|---|
| proxy 製品化（TS 化・台帳永続・doctor） | 2〜3 人日 |
| plugin（sessionOpen・provider 登録・設定） | 1〜2 人日（契約型確認次第） |
| テスト拡充（T13/T18/T20/B08/B12–14 ほか） | 1.5〜2 人日 |
| 隔離実機（plugin 導入後、子 Agent・4 role・resume） | 1 人日＋推論枠 |

主リスク: (1) `sessionOpen` 入力に Paseo agent ID が無い場合の `clientAgentId` 付与、(2) Paseo 更新で plugin 契約が変わる（認定失効で検知）、(3) first-prompt が `/command` 先頭の prompt に当たる場合（スラッシュコマンドが先頭ブロックの合成で壊れる可能性 → **コマンドと判定される prompt には合成せず次の通常 prompt に繰延**、要試験）、(4) 近似であり system-level ではない（仕様に明記し続ける）。

## 11. 承認をいただきたい点

1. 本設計（plugin＋proxy、hook は Gate C 外）で Gate C 実装に進んでよいか。
2. `@getpaseo/plugin@0.22.1` の npm 取得（独立フォルダ内）。
3. 言語: TypeScript でよいか（現 PoC は JS）。
4. plugin の provider ID/表示名（案: `devin-dab` / "Devin (DAB)"）。本番の `devin-acp` とは別 ID、既存 profile の provider 切替は Gate D で別承認。
5. 別の plugin の初回注入の有効/無効状態（`deliveryOwner` の既定値を決めるため）。
6. 試験 session 23 件の扱い（残す/ユーザーが削除）。
