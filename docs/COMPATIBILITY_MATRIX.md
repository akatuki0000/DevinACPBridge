# COMPATIBILITY_MATRIX（Gate A / 2026-12-21）

状態語は DAB_BYPASS_RETIREMENT §3.1。**ここに VERIFIED_* は一つも無い**（実機認定は Gate B 以降。mock 台帳の認定は実機に流用しない）。

識別: Paseo 0.22.1 / ACP SDK 0.17.1 / devin-next 3000.17.1027 (sha256 383A5E62…C7496) / devin-provider 0.1.0 (91f033c) / Windows 11。

## 1. 層別の対応

| 層 | 項目 | 状態 | 根拠 |
|---|---|---|---|
| Devin | systemPrompt capability（v1 パス） | **UNSUPPORTED（B0 実測: 未広告）** | docs/evidence-b0-initialize.response.jsonl |
| Devin | `_meta` 受理 | UNKNOWN | 未実測 |
| Devin | Hooks（ACP 発火） | UNKNOWN | 公式に記載なし |
| Paseo core | profile → config.systemPrompt → plugin 境界 | 確認（静読） | DISCOVERY §2 |
| Paseo core | systemPrompt を ACP session setup へ送出 | **UNSUPPORTED**（0.22.1） | connection.js:726-760 |
| Paseo core | transformer.sessionOpen へ本文を渡す | 確認（静読）／契約型は未確認 | connection.js:657 |
| ACP SDK 0.17.1 | systemPrompt 型 | UNSUPPORTED（型無し） | schema 0 件 |
| ACP SDK 0.17.1 | 追加フィールドのシリアライズ | 可能（looseObject・無検証送信） | acp.js:468 / zod.gen.js:597 |
| devin-acp plugin 0.1.0 | profile 伝達 | UNSUPPORTED（sessionOpen 無し） | provider.ts |
| 汎用 ACP (`devin`, `devin-review`) | profile 伝達 | UNSUPPORTED | acp-agent.js |

## 2. Provider/Client × Agent × 方式

| 経路 | 伝達方式 | root | 子 Agent | resume/load | 位置づけ | 現状 |
|---|---|---|---|---|---|---|
| Paseo native 直結 | NATIVE（BYPASS） | ✕ Paseo 未送出 | ✕ | ✕ | 本命だが Paseo 待ち | UNSUPPORTED |
| 新規 plugin + DAB proxy（I2） | NATIVE（routed）→ **現 Devin では不成立**（B03）。proxy は未広告なら送らず fallback 選択のみ | 近似のみ | △ 転記依存（profile→create_agent は orchestrator が本文転記） | v1 のみ load。v2 は resume | 推奨候補 | mock のみ PASS |
| 同上 + Hook | HOOK_CONTEXT | 未測定 | 未測定 | 未測定 | native 不成立時の近似。system-level ではない | UNKNOWN |
| 同上 + first-prompt | FIRST_PROMPT | ○（mock） | △同上 | 初回のみ。既存は注入しない | 近似・要同意 | mock のみ |
| 汎用 ACP + adapter 差分（I3） | NATIVE | 別 checkout 要 | 同上 | | `devin-review` を救う唯一の道 | 未着手 |
| 手動初回契約（I5） | 手動 | ○（実績あり） | ○ | - | 現行の暫定運用 | 実績（ユーザー報告） |
| 別の plugin（初回 prompt 注入） | FIRST_PROMPT 相当 | 未確認 | 未確認 | 未確認 | 参照のみ。DAB と併用で二重注入リスク | 実装未読 |

## 3. UI / 子セッション観点

- UI: DAB は UI を持たない。Paseo 側 UI 表示（native / 近似の区別）は `dab status` 相当の CLI 出力に限定（未実装、Gate C）。
- 子セッション: Paseo の `create_agent` は profile を受け取らないため、**子の role は orchestrator が `list_profiles` の本文を転記**した場合のみ到達する。DAB は転記されなかった内容を補えない（取得不能）。orchestrator の転記漏れ検出は DAB の対象外とし、運用上のチェックリストで扱う。
- 同一 cwd 複数 role: セッション別 binding（clientAgentId→digest）で分離（mock T08/T09）。

## 4. 認定キー（将来用）

`client(Paseo 0.22.1)` × `plugin rev` × `ACP SDK 0.17.1 / wire v1` × `devin sha256 383A5E62…` × `feature=profile_delivery` × `new/load/resume` × `root/child` × `OS=win11`。いずれか変化で失効（mock B07 確認済み）。期限案 30 日。


## 5. Gate B 反映（2026-12-21）

| 経路 | 状態 | 根拠 |
|---|---|---|
| Devin native systemPrompt | UNSUPPORTED | B0 |
| DAB first-prompt（root） | **VERIFIED_APPROX 候補**（trial、未認定）: 4/4、負対照 1/1、2 ターン目保持 | POC_EVIDENCE Gate B |
| Devin Hook additionalContext（`devin acp`、root） | **VERIFIED_APPROX 候補**（trial、未認定）: 3/3、保持 2/2。SessionStart は登録前発火のため UserPromptSubmit を使用 | 同上 |
| 子 Agent / resume・load / 圧縮後 / 同時 4 role | 未実測 | |

認定には、再現性（別日・別版）、子 Agent、load/resume、圧縮、二 role 同時、共存試験が必要。現時点の「VERIFIED_APPROX 候補」は ledger 上の認定ではない。

追記（続行試験）: first-prompt は **同一 cwd 4 role 同時 4/4（交差 0）**、**session/load で追加注入 0 かつ元 role を保持**を確認。圧縮後・子 Agent・hook の load/resume は未実測。

追記: 圧縮後（手動 /compact）も first-prompt・hook とも marker 保持（再注入なし、各 1 サンプル）。
