# DAB 運用ガイド（成果物・使い方・更新）

状態: 2026-12-23 時点。plugin 単体化とワンタッチ更新を実装済み（本番は GitHub 版へ移行済み）。Supervisor / Implementer / Reviewer / Assistant の 4 profile が `devin-dab`、SWE-check Reviewer が `devin-dab-review`（全 5 profile が DAB 経由）。新規導入は [INSTALL.md](INSTALL.md)。

## 1. 本番に置かれているもの
| 場所 | 内容 |
|---|---|
| `~/.paseo/config.json` | `plugins.devin-dab`（GitHub から取得）の追加と、profile の `provider`。バックアップは `config.json.bak-dab-*`（元／各 profile 変更前） |
| `…\.devin-acp-bridge\runtime\` | plugin が起動時に展開する proxy（plugin 本体は Paseo の管理下に Git から取得）。旧 `plugin\` は戻し用に残置 |
| `…\dab.json` / `…\ledger\` | 設定（agent.exe 絶対パス、`agent.sha256` 固定、`deliveryOwner=dab`）／台帳（digest のみ、本文なし）・認定 `certs.real.json` |
| `…\review\` | `devin-dab-review` 用の別設定・台帳・認定（devin-review 相当） |
| リポジトリ `C:\Users\<user>\projects\DevinACPBridge` | ソース、試験、`scripts/`、`docs/`。GitHub: akatuki0000/DevinACPBridge（private） |

※ `%LOCALAPPDATA%` / `%APPDATA%` 配下にアプリ経由で作ったフォルダは Claude デスクトップアプリ専用のコピーになり、Paseo からは見えない。状態ディレクトリはそのため `%USERPROFILE%` 直下。

## 2. 日常の使い方
- profile（Supervisor 等）から agent を起動するだけ。新規 session の最初の prompt に `<dab_role_contract>` として役割が合成される（user-level の近似であり system-level ではない）。2 回目以降・resume では再注入しない。
- 先頭が `/` の prompt（スラッシュコマンド）には合成せず、次の通常 prompt へ繰り延べる。
- 子 Agent の役割は、Supervisor が `create_agent` の `settings.systemPrompt` に本文を渡したときだけ届く（DAB では補えない）。
- 状態確認（読み取り専用・agent は起動しない）:
  `node src/cli/dab.ts status --config C:\Users\<user>\.devin-acp-bridge\dab.json`（同 `doctor`）
- 台帳: `…\ledger\ledger.jsonl`。session ごとに BOUND → SENDING → DELIVERED。再起動後に SENDING が残れば AMBIGUOUS（自動再送しない）。

## 3. 失敗の見え方（fail-closed）
認定が無効だと profile 付き session は **黙って役割なしで動かず**明示エラーになる。
- `DAB: FEATURE_UNAVAILABLE: no certified+permitted route` → 認定の期限切れ／Devin の版・exe 変更／認定なし。§4 の再認定へ。
- `agent sha256 mismatch … refusing to start`（終了コード 3）→ Devin の exe が更新された。§4 へ。
- `did not initialize` → 起動 30 秒超過（既定。`DAB_STARTUP_TIMEOUT_MS` で調整）。
- 認定や経路の問題では、profile なしの agent は素通し。ただし **exe の sha256 が固定値と違う場合は、profile の有無に関係なく `devin-dab` 系の全 session が起動しない**。
- 更新が必要な間は、サイドバーに「DAB: 要更新」（設定が無ければ「DAB: 未設定」）が出続け（解消すると消える）、通知も 1 回送る。通知そのものの表示時間は Paseo と OS が決め、固定表示の指定はできない。

## 4. 今後の更新
| きっかけ | やること |
|---|---|
| **Devin の更新 / 認定の期限**（30 日、3 日前から表示） | サイドバー「DAB: 要更新」→「更新を実行」。署名確認（Exafunction）→ provider ごとに 3 turn → 合格した分だけ `dab.json` と認定を更新。不合格なら変更せず、profile は起動しないまま |
| **Devin が systemPrompt に対応** | 広告だけでは切り替えない。Paseo 側が送るようになるかも別に確認が要る |
| **Paseo の更新**（要件 `>=0.22.0 <0.23.0`） | `paseo provider ls` で available を確認。0.23 以降は `sessionOpen` 契約を再確認してから範囲を更新 |
| **DAB のコード変更** | `npm run bundle` → `npm run typecheck` → `npm test` → commit / push → `paseo plugin update devin-dab`（差分を確認して取り込む） |

- **Devin CLI の場所**: 「Devin CLI」プラグインの共有状態（`~/.paseo-devin-cli/state.json`）→ 公式の標準位置の順に探す。Desktop 同梱版は探さない。設定中の Devin と違えば「更新が必要」になり、合格するまで設定中の Devin を使い続ける（再起動は不要。開いている会話は前の版のまま）。
- **版の選択**: 画面で「共通の設定に従う / NEXT / 無印」を選ぶ（`<state>\settings.json`）。NEXT と無印は会話の保存先が別なので、切り替えると以前の会話は再開できない。
- ワンタッチ更新の試験 session は `<state>\recert-workspace` を作業フォルダにする（そこで `devin ls` すれば一覧できる）。
- 以前の設定は `dab.json.bak-<日時>` に残る。
- コマンドで行う場合は `scripts\recertify.mjs`（exe が変わった後は、先に `dab.json` の `sha256` を手で更新する）。

## 5. 戻し方・撤去
- profile 単位: UI で provider を `devin-acp` に戻す。または対応する `config.json.bak-dab-profile-*` の該当項目を戻して `paseo reload`。
- 全体: 4 profile を戻した後 `paseo plugin remove devin-dab` → 必要なら `.devin-acp-bridge` を削除。元のバックアップ `config.json.bak-dab-20261221-151641` と照合可能。手順の一覧: `node src/cli/dab.ts plan uninstall --config …`。
- 試験用の Devin session と Paseo agent は 2026-12-21 に削除済み（専用試験フォルダ配下の 48 件と agent 7 件。一時フォルダで作った再認定の session 数件は特定できず残る可能性がある）。

## 6. 既知の限界
- user-level の近似（モデルが契約を疑う挙動が観測された例あり）。形式衝突時の優先関係は未確定（サンプル各 1）。
- 圧縮後の保持は限定サンプル（手動 `/compact` 各 1〜2）。自動圧縮・複数回圧縮は未測定。
- 認定は環境 1・モデル 1・小サンプルの `VERIFIED_APPROX`。resume の本番実測、hook 経路（無効）、Job Object（強制終了時の孤児は 2 ケースで未発生）は未対応。
- Speed/Fusion/料金は `devin-dab` で使える（末尾の節）。thinking の表示段階が 3 段階（Devin は 5 段階）。
- agent は `.exe` のみ解決（`.cmd` シム不可）。

## 7. staging 方式から GitHub 版への移行（本番は 2026-12-23 に実施済み）
`devin-dab` を使う agent が動いていない時に行う。設定・台帳・認定は状態ディレクトリにあり、そのまま使う。profile の provider ID は変わらない。
```powershell
paseo plugin remove devin-dab
paseo plugin install --id devin-dab https://github.com/akatuki0000/DevinACPBridge.git:plugin
paseo provider ls
```
Windows 版 Paseo Desktop では Git URL を最後に置く（詳細は [導入手順](INSTALL.md)）。
戻す場合は `paseo plugin remove devin-dab` の後、`paseo plugin install "$env:USERPROFILE\.devin-acp-bridge\plugin"`（旧 staging フォルダは残しておく）。

## モデル選択・Speed・Fusion・料金（2026-12-24 追加）
- 専用のモデル選択画面は持たない。Paseo 標準の一覧と設定項目（Speed、Fusion の Lead / Sidekick）を使う。
- Paseo 標準の一覧に `· 🟢 FREE(標準速度)` と単価を出す。新規 agent の下書きで選んだ速度は一覧側から分からないため、標準速度と明記している。会話中に Speed を上げると `有料の速度` とその速度の単価に変わる。`… Priority` は別の有料モデル。Paseo は一覧を保存するので、plugin の更新直後は provider の再読み込みまで古い表記が残る。
- 料金の一覧は 1 分ごとに取り直す。1 時間取り直せなければ、FREE も単価も出さない。
- 会話と turn ごとの料金・トークン数は、Devin の記録（`%APPDATA%\devin\cli-next\sessions.db` など）を読み取り専用で集計する。読むのはトークン数とモデル名だけで、本文は読み出さない。長い会話は最初だけ小分けに読み、読み終わるまで表示しない。
- 金額は一覧の単価からの計算値で、請求額そのものではない。単価が不明なモデルが混ざる会話では金額を出さない。Devin 内部の要約（`compactor`・`summarizer`）は単価が公開されていないため、金額に含めない。Adaptive は、振り分け先が無料モデルでも Adaptive の単価で計算する。
- 限界: 速度は、記録を読んだ時点で選ばれているものを使う。daemon の再起動前に有料の速度を使い、その後標準に戻した会話では、過去分が安く出る可能性がある（応答側の記録に速度が残るかは、有料の実測をしていないため未確認）。
- 役割を設定していない agent も `devin-dab` で使える。依頼文には何も足さず、巻き戻しも使える（実測）。
- 元のコードは paseo-plugin-devin v0.2.2（MIT）。`plugin/THIRD_PARTY_NOTICES.md` を参照。`devin-dab-review` は対象外。
