# DISCOVERY_REPORT（Gate A / 2026-12-21）

範囲: read-only 調査。Paseo・Devin・既存プラグイン・`~/.paseo`・Devin 設定は一切変更していない。`devin acp` は起動していない（ヘルプ表示 `acp --help` と `--version` のみ）。Paseo の app.asar はスクラッチパッドへ**コピー展開**して読んだ（原本は未変更）。

凡例: [実測]=この環境のファイル/バイナリを直接確認 / [公式]=公開ドキュメント（サブエージェントが取得、2026-12-21）/ [未確定]=未実測。

## 1. 対象版（A1）

| 対象 | 値 | 区分 |
|---|---|---|
| Paseo desktop | 0.22.1（`C:\Program Files\Paseo`、`@getpaseo/{server,plugin,cli}` 0.22.1） | [実測] |
| ACP SDK | `@agentclientprotocol/sdk` 0.17.1（Paseo 同梱） | [実測] |
| Devin | `devin-next 3000.17.1027 (42de450d5a72)`、Desktop 同梱 `...\Devin Next\resources\app\extensions\windsurf\devin\bin\devin.exe` | [実測] |
| devin.exe SHA-256 | `383A5E620105264F5068C7057CC0B2F72D4A2A259E323C8001BD6B2F6E4C7496`（261,132,296 B） | [実測] |
| devin-provider plugin | `paseo-plugin-devin` 0.1.0、commit `91f033c2d43c62260a54eab25d460aa18cac287f`（edynasty、2026-11-29）、provider id `devin-acp`、`runAcpProvider({command:["devin","acp"]})` | [実測] |
| 他プラグイン | knock / paseo-safe-tabs / tree-sidebar / turnline（profile 経路に無関係、未精査） | [実測] |
| 登録 provider | `devin-acp`（plugin）、`devin`・`devin-review`（config.json の `extends: acp` による汎用 ACP） | [実測] |
| 登録 profile | 5 件（devin-acp ×4、devin-review ×1）。systemPrompt 2.0〜5.0 KB、いずれも 64 KiB 未満。本文は読んでいない | [実測] |

## 2. Profile → wire の経路（A2）

行番号は `@getpaseo/*` 0.22.1 の `dist` 上のもの（版依存）。

1. **保存**: `AgentProfileSchema.systemPrompt` は「creation-only」（protocol `agent-profile.js`）。新規 agent 作成時に `config.systemPrompt` へコピーされる。
2. **daemon**: `agent-manager.js:76,182,457` が config に保持・復元。
3. **plugin provider 境界**: `plugin-provider.js:1936` `mapSessionConfig` が `combineSystemPrompts(profile, daemonAppend, ...pluginAppend)` を 1 本の文字列にして plugin 側 `config.systemPrompt` へ渡す。`supportsAppendSystemPrompt: true`（:1894）。
4. **ACP adapter（ここで止まる）**: `plugin/dist/server/acp-internal/connection.js:652-669` `open()`。`systemPrompt` は **`transformer.sessionOpen({persistence, systemPrompt, agentMetadata})` にだけ**渡される。`newSession` / `loadSession` の引数は `{cwd, mcpServers, _meta?}` のみ（:726-760）。`_meta` は transformer が返した `metadata` だけ。
5. **インストール済み `devin-acp` プラグイン**は `discover/configure/config` の transformer しか持たず `sessionOpen` が無い（`server/provider.ts:212-409`）。→ profile 本文は wire に出ない。
6. **汎用 ACP（`devin` / `devin-review`）**: `providers/acp-agent.js`・`generic-acp-agent.js` に systemPrompt の処理なし、`newSession`/`loadSession`/`unstable_resumeSession` は SDK 呼び出しのみ。→ 同様に未送出。`devin-review` の profile はこの経路。
7. **ACP SDK 0.17.1**: schema に systemPrompt の型・zod 定義は 0 件。ただし `zNewSessionRequest` は `z.looseObject`、client の `sendRequest` は params を無検証で送るため、**フィールドを足せばシリアライズ自体は可能**（型は無い）。Paseo 側が足していない。
8. **子 Agent**（補足: orchestrator が `create_agent` の `settings.systemPrompt` に本文を渡せば、子の config.systemPrompt も 1〜4 と同じ経路に乗るため、DAB の plugin/proxy は子にも適用できる。DAB が救えないのは「orchestrator が渡さなかった」場合のみ）: `tools/paseo-tools.js:718-724,931` の `create_agent` は `settings.systemPrompt` を受ける。`list_profiles`（:3075-3081）の説明は「profile の systemPrompt を `settings.systemPrompt` にコピーして create_agent へ」。**profile→子 Agent の伝達は orchestrator モデルが本文を転記することに依存する**（`profile` パラメータ無し）。転記後の経路は 1〜4 と同一で、同じ箇所で止まる。 [実測・静読]
9. **resume/import**: `connection.js:726` で `loadSession`（`_meta` 付与可）。persistence の無い再開では native session id が無く新規作成になる。 [静読]

結論（A 問題）: 現地報告「systemPrompt は provider 境界まで届き、ACP session setup には載らない」は **0.22.1 の静的読解で再現**した。wire キャプチャは未実施（Gate B）。

## 3. native capability（A3）

- 公式 [公式]: 安定化 2026-11-06。v1 は `agentCapabilities.sessionCapabilities.systemPrompt`、v2 は `capabilities.session.systemPrompt`。リクエストは `systemPrompt:{mode:"append"|"override", content:[{type:"text",text}]}`（空配列禁止）。広告されたモードのみ使用、未広告は送らない。v1 は new/load/resume、v2 は new/resume（session-setup 節に load 記載なし）。
- **【B0 実測・2026-12-21 13:01】** `devin acp`（3000.17.1027）の実 `initialize` 応答: `protocolVersion:1`、`agentCapabilities.sessionCapabilities = {list, delete, additionalDirectories, close}`、`loadSession:true`、`agentInfo.name="affogato"`。**`systemPrompt` は広告されていない**（証跡: `docs/evidence-b0-initialize.response.jsonl`）。現地報告を再現。下記のバイナリ文字列は別用途の語（または未公開）で、capability の根拠にならない。→ **native append は現 Devin では UNSUPPORTED**（`_meta` の受理は session/new が要認証のため未確認）。
- （参考・上記により棄却）devin.exe 3000.17.1027 のバイナリ文字列に `sessionCapabilities … list delete systemPrompt close`、`mode/override` 周辺語が存在**（`rg -a`）。これは**静的な文字列証拠**であり、実際の `initialize` 応答で広告されるかは未確認。現地報告（「systemPrompt 未通知」）は旧版または別構成の可能性があり、**版差の確認が Gate B の最優先**。 [実測・静的／広告は未確定]
- Paseo 側: SDK 型なし、adapter が送らない（§2）。**Devin が対応していても Paseo 経由では届かない**（A と B は独立）。

## 4. Devin Hooks（A4）[公式のみ、実機未測定]

- 設定: project は `.devin/hooks.v1.json` 等、user は Windows `%APPDATA%\devin\config.json`、`~/.claude/settings.json` 等も読む（read_config_from.claude 既定有効）。user/project/workspace 間の優先順位は**記載なし**。Desktop ページに Restricted Mode では hooks を読まない旨あり。
- `additionalContext` を返せるのは SessionStart / UserPromptSubmit / PostToolUse。PreCompact / PostCompaction は**記載なし**（PostCompaction は再注入の用途例のみ）。
- stdin: `hook_event_name`, `session_id`（セッション内安定）, `prompt_id`（SessionStart 等では欠落）。timeout 既定値は記載なし、exit 2=block、他=ログのみ。
- 注入位置（system / user）、`devin acp` での発火、daemon 共有 config は**記載なし＝未確定**。→ HOOK 方式は Gate B 実測まで「近似・未認定」。
- 重要な制約: 共有ユーザー設定の hook を使うと別セッションに影響し得るため、DAB の hook は「登録済み session_id のみ有効、未登録は no-op」設計（PoC T05/T11 で確認）。

## 5. 別の plugin（参照のみ、A5）

`akatuki0000/paseo-sidebar-enhanced`（HEAD `4a35390…` 2026-12-20、alpha.32）。コミット `2357981…`（alpha.31）のメッセージに "Deliver Paseo profile system prompts to Devin sessions through the first message" があるが、**diff は未読で実装所在は未確認**。ローカルに複製は見つからず、`~/.paseo/plugins` にも無い。参照のみ・改変なし。DAB の FIRST_PROMPT と機能が重なるため、**同時有効化すると二重注入**になり得る（§ NATIVE_RETIREMENT B08）。Gate B 前に当該プラグインの有効/無効状態をユーザーに確認する。

## 6. 供給方式の評価（A5）

Wrapper（`devin acp` を包む stdio プロキシ）は、**Paseo が送らない本文を知り得ない**。供給は次のいずれか:
- **I2（推奨候補）**: Paseo の公開 transformer API `sessionOpen` で profile 本文を取得し `_meta.dab.profile` として session/new 等に載せる**新規の独立 provider plugin**（既存 `devin-provider` の改変は禁止のため別 ID・別プラグイン）。command は `node proxy -- devin acp`。プロキシが `_meta` を除去し native `systemPrompt` へ変換（または fallback）。
- I3: Paseo 汎用 adapter の差分（別 checkout）。`devin-review`（汎用 ACP）を使い続けるなら必要。大改造は非推奨。
- 注意: `sessionOpen` が受け取る `systemPrompt` は profile + daemon append + 他 plugin append の**結合済み文字列**。profile 単独は取れない（これ自体は「Paseo が agent に与えたい system 指示全体」として許容可）。

## 7. 未確定（Gate B 送り）

1. ~~実 initialize 応答の systemPrompt 広告~~ → B0 で**未広告**と確定（§3）。
2. `@getpaseo/plugin` の `AcpTransformer.sessionOpen` 型定義の正確な契約（同梱 `dist` に d.ts なし。devin-provider checkout の `node_modules/@getpaseo/plugin@0.18.1` と 0.22.1 の差も要確認）
3. `_meta` が Devin 側で無害に無視されること
4. Hooks の ACP 発火・注入優先度・圧縮後挙動
5. 別の plugin の実装と有効状態
6. 子 Agent の転記経路を DAB でどう補うか（orchestrator 転記依存は残る）
