# IMPLEMENTATION_DECISION（Gate A / 2026-12-21）

## Verdict: **CONDITIONAL GO**

> **B0 実測更新（2026-12-21）**: Devin 3000.17.1027 は systemPrompt を広告しない。native 経路（O3 の主目的）は現版で不成立のため、DAB が提供できるのは **system-level ではない近似（first-prompt / hook）のみ**となり、価値は「Paseo profile の自動配達＋重複防止＋純正対応時の自動停止/撤去」に縮小した。Verdict は CONDITIONAL GO を維持するが、条件 C1 は「否」で確定し、残る採否条件は C2（plugin 契約）と、近似方式の実機 marker 試験（3/3＋負対照 1/1）に変わった。native は Devin 側の対応待ち（O1 を常時監視）。

理由: (1) 問題 A（Paseo が本文を wire に出さない）は 0.22.1 で静的に再現され、既存 `devin-acp` plugin・汎用 ACP のどちらにも解消手段が無い＝DAB が埋めるべき隙間は実在する。(2) 一方、問題 B の核心（Devin 3000.17.1027 が systemPrompt を広告するか）は**未実測**で、バイナリ文字列は対応を示唆する。広告されれば DAB は「`_meta`→標準 `systemPrompt`(append) の変換薄層」に縮み、将来 Paseo が native 対応した時に no-op/撤去しやすい。(3) mock A6/A7 は PASS、保護対象への影響 0。NO-GO（純正で充足）には該当しない。

条件（Gate B で検証、1 つでも否なら方式見直し）:
- C1: 実 `initialize` で v1 `sessionCapabilities.systemPrompt`（append）が広告され、new/load/resume のどれが受理されるか。
- C2: 新規 plugin の `transformer.sessionOpen` が本番の `devin-acp` と共存・隔離でき、`_meta.dab` が Devin に無害。
- C3: 隔離環境で marker が C2（native）経路で 3/3 到達、負の対照 1/1 で非到達。

## 選択肢比較（工数は設計者の概算。実測ではない）

| 案 | 内容 | 到達範囲 | 工数目安 | 保守負担 | リスク | 判定 |
|---|---|---|---|---|---|---|
| O1 純正待ち | Paseo/Devin の対応を待つ | - | 0 | 0 | 時期不明。当面 profile 無効のまま | 併走（常時監視） |
| O2 手動初回契約（I5） | 現運用 | root ○、子は転記 | 0 | ユーザー負担 | 取りこぼし | 暫定として維持 |
| **O3 独立 plugin + DAB proxy（I2）native 優先** | plugin が sessionOpen で本文取得→`_meta`→proxy が `systemPrompt` append へ変換 | root ○（`devin-acp` 相当 provider のみ） | 2〜4 人日（proxy 既に PoC、plugin 薄型 + doctor） | 低〜中（Paseo plugin API・Devin 版に追随、認定 30 日） | plugin 契約型未確認、provider が別 ID になる UI 影響 | **推奨** |
| O4 hook 方式 | proxy が登録、Devin hook が additionalContext | 未測定 | +2〜3 人日 | 中（hook 設定の共有・隔離、優先度不明） | system-level でない・圧縮後不明 | native 不成立時のみ検討 |
| O5 first-prompt 近似 | proxy が初回 prompt に合成 | root ○ | 既に PoC（+0.5 人日で仕上げ） | 中（別の plugin と二重注入に注意） | system-level でない、圧縮で忘却 | native/hook 不成立時の同意制の保険 |
| O6 Paseo adapter 差分（I3） | 汎用 adapter に systemPrompt 送出 | `devin-review` も可 | 3〜5 人日＋上流追従 | 高（fork 維持） | 別承認事項。大改造は非推奨 | 上流 PR 化を将来検討（承認要） |

## 推奨

1. **O3（native 優先）+ O5 を同意制の保険として同梱**、hook は Gate B の測定結果次第。ポリシーは `AUTO`（未認定の近似は無言で使わず停止・計画提示）。
2. 子 Agent は DAB では救えない（転記依存）。運用として orchestrator の初手チェックリスト、または上流への `profile` パラメータ要望を別途。
3. `devin-review`（汎用 ACP）は O3 の対象外。必要なら review 用 profile を O3 系 provider へ移す（既存 config の書換えは別承認）。
4. 別の plugin の初回 prompt 注入と同時に有効化しない（要確認）。DAB 側は本文一致では判定せず、設定で責任を 1 か所に固定。

## 撤退条件

- Paseo が native systemPrompt を送り、Devin が広告 → 認定 PASS 後に role 機能 no-op、新規接続を直結へ（NATIVE_RETIREMENT_MATRIX）。
- C1 否（Devin 未広告）かつ hook 不成立 → O5 のみで続けるか、DAB 打切り（O2 継続）をユーザー判断。
- plugin 契約が `sessionOpen` 本文取得を保証しない（C2 否）→ O6 か NO-GO。

## 技術選定

TypeScript は Gate C で採用可（Paseo plugin SDK が TS）。PoC は依存ゼロの Node ESM のため、proxy・core は型注釈を足して移植可能。Windows 起動は `node` 直起動の argv 配列（shell 不使用）。


## Gate B 反映後の推奨（2026-12-21）

実測で first-prompt（4/4）と hook（3/3）がともに到達した。両者とも system-level ではない近似だが、純正 native が使えない現状の実用解として成立する。比較:

| 観点 | first-prompt | hook |
|---|---|---|
| 到達（試行） | 4/4 | 3/3 |
| 構成要素 | plugin(sessionOpen→`_meta`)＋stdio proxy が必須 | plugin＋hook スクリプト＋session 登録。proxy は不要（登録手段が別途必要）。hook は設定ファイルの扱いが課題（専用 workspace か user 設定への追記＝別承認） |
| 競合時（1 サンプル） | role 優先 | user 優先 |
| 副作用/保守 | 低（透過 proxy、`_meta` 除去、初回のみ合成） | 中（共有 hook 設定、SessionStart 競合、注入位置不明） |
| 圧縮後 | 未測定（初回メッセージが要約に残るかに依存） | 未測定（PostCompaction は additionalContext 非対応記載） |

推奨: **first-prompt を第一の実装対象（O5 を主軸に格上げ）**、hook は「user 設定を触らず専用 workspace 限定」で補助、native は Devin 対応時に自動切替。Gate C の最小実装は「plugin(sessionOpen) + proxy(first-prompt, 台帳, route 選択, doctor)」。残る実機確認: 子 Agent（`settings.systemPrompt` 経路）、load/resume、圧縮後（T14）、同時 4 role、`AcpTransformer.sessionOpen` 契約、別の plugin との二重注入。
