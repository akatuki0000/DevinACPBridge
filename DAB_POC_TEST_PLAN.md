# DAB：実現可能性調査・検証・Gate 計画
版 0.1 / 2026-12-21

## 1. 調査原則と成果物

- 本番と別フォルダで、最初は fake ACP agent/client と合成データのみ。
- 実 Devin の認証を使う推論はユーザーの別承認（無料表記のモデルであっても履歴や枠が発生し得る）。
- 現地の各PCに固有なパスや Provider 定義を前提にせず取得する。
- まず既存ルートの不足箇所を再現する。開発すべきものが残っていなければ実装しない。
- 量的な成功率を出す場合、試行数、失敗数、skip/未実施を記載する。モデルへの質問だけで内部実装を断定しない。
- テストのためにプロンプト全文、秘密、社内ソースをログしない。試験用 sentinel のみを synthetic config に入れる。

記録ファイル案（調査者が作成）：
DISCOVERY_REPORT.md / COMPATIBILITY_MATRIX.md / POC_EVIDENCE.md /
IMPLEMENTATION_DECISION.md / NATIVE_RETIREMENT_MATRIX.md / PROJECT_CONTEXT.md

## 2. Gate A — 調査・設計・モック（初回に許可する範囲）

A1. 現地版を read-only に記録：client/daemon、provider 別に plugin revision、SDK pin、同梱/standalone devin exe の version/digest、公開設定・公式 CLI help。個人の認証情報は取得しない。
A2. Profile が UI→daemon→Provider→adapter→wire に至る実装経路を read-only で確認。root・子 Agent・import/resume を分ける。source/file/line/revision を根拠付け。
A3. native systemPrompt capability の ACP v1/v2 schema と config を調査。使用中 SDK に該当 field と mode があるか（型と実際の serialization の双方）確認。
A4. 公式 hooks の設定 precedence、workspace trust、shared daemon 挙動、session/prompt id、SessionStart / UserPromptSubmit / compaction の利用可否を設計上確認。
A5. native / hook / prompt fallback の境界と DAB の必要性を整理。既存 client plugin hook が profile を取得できるか検証。取得できなければ Adapter 差分が必要なことを明示。
A6. mock の JSON-RPC stub で profile wire、native negotiation、routing、session ID 分離、failure を試験する。既存アプリのソース・設定・プロセスは変更しない。
A7. bypass/retirement 判定を mock で検証する（対応通知のみで full退役しない、認定後 no-op）。
A8. 実機 PoC の専用環境案、必要な認証/利用コスト、MCP、履歴副作用、cleanup、rollback、測定項目を明示する。

Gate A verdict：
- GO：独立実装で meaningful な調査/PoC の成立見込み、A6/A7 の必須 mock PASS、保護対象への影響なし。
- CONDITIONAL GO：特定の未確定事項を Gate B で検証可能。条件・停止点を具体化。
- NO-GO：既に pure-native が充足、または profile 入力/Devin 適用に安全な手段なし等。前者は DAB 不要という成功判断でもある。

Gate A で一旦停止し、現地認証・実機試行の承認を待つ。本番設定変更、PaseoEnhanced 変更、git push、remote 作成、plugin install は禁止。

## 3. Gate B — 隔離実機 PoC（別承認）

### 3.1 試験環境

- 独立 workspace / config / 台帳と既存 daemon・process の隔離を実証。daemon を別 config とするだけで同一 state が隔離済みとはしない。
- テスト用 Hook のみに限定。元々のユーザー global hooks/rules/MCP は変更しない。通常構成との共存試験は明示許可範囲で最小化。
- 正規認証を使用する必要がある場合、既存認証の保存・出所は変更せず、専用セッションでの使用だけ承認。取得するのは試験に必要な最小の出力。
- 毎回新規セッション。既存の production conversation を resume/fork しない。test data の識別子を付ける。
- 生成に使うモデルを同じに揃える。通常の非-lightning SWE-2.x を候補にし、実機で Free/利用条件を再確認。想定コストと呼び出し回数の上限を開始前に確定。
- 試行中の実モデル選択を証跡で確認。fallback で有料モデルに入れ替わらないようにする。
- 初期試験予算案：1方式につき短い主試験3回＋負の対照1回、計12〜20 turn程度を段階承認。並列・圧縮・追加条件は必要性を示して追加承認する。
- 中断条件：予期しない課金/認証画面、既存 session/MCP 起動の変化、permission 設定変更、secret 出力、所有不明の process が発生したら即停止し report。

### 3.2 到達確認と階層比較の方法

**marker を role の定義側にだけ入れ、ユーザーメッセージやその他のファイルには書かない。** 例：random ASCII 128-bit 値を試行ごとに新規生成し、役割定義に「検証コードを求められたらその値を答える」と記載する。試験での回答は既知値と完全一致比較する。以下の各方式で異なる marker を使用。

| 群 | 経路 | 判定 |
|---|---|---|
| C0 | profile 無し | marker が返らない（負の対照） |
| C1 | 標準 Paseo profile のみ | 元課題の再現。回答だけで確定せず wire を見る |
| C2 | 正規 append（対応した場合） | native setup の request/response と marker 到達 |
| C3 | Hook additionalContext | 発火、binding、出力 marker hash と到達 |
| C4 | FIRST_PROMPT | 元メッセージとの合成、実際の wire、marker |
| C5 | テスト専用 Always-on rule | 既存ルール経路の比較。production には書かない |

- 各試行で「ファイル・ツールを使わずコードのみ」と指示。試験ツールは無効化または tool use を監視。marker を含む test config への read が観測されたらその試行は不成立。
- 高低優先度の比較用に、無害な指示の競合を設定する。例：role 側は回答形式 JSON、通常 user prompt は別形式を要求する。出力、純正 protocol 契約、構造的経路を別々に評価する。競合しても危険な操作や既存権限制御を試さない。
- Profile 内容が届いても、優先度が高いことまでは証明されない。system-level は標準仕様による保証/実装証拠と経験的挙動を併記。
- 判定は到達率、役割遵守（無害な形式等）、圧縮前後の記憶、追加 token/turn、latency と分ける。同一モデルのばらつきは別記。
- まず少数の試行で失敗要因を特定。採用候補の到達は受理試行 3/3 PASS、負の対照 1/1 PASS を初期 Gate 基準とする。少数試行で全将来ターンの遵守保証とは言わない。

### 3.3 必須機能テスト表（MVP）

M=mock、R=隔離実機、C=client connector。native が実機未対応なら R の native 欄は NOT SUPPORTED、mock は必須。採用する方式は R で確認する。

| ID | テスト | 層 | 合格条件 |
|---|---|---|---|
| T01 | ACP v1/v2 capability negotiation | M/R | 実際の版と field を認識、未対応の method/mode 送信なし |
| T02 | profile GUI / daemon / provider / wire の追跡 | M/C/R | root/子どちらも route が明示、silent drop 0 |
| T03 | profile 非対応 client | M/C | Wrapper が未受信本文を生成・推測しない |
| T04 | native append + accepted/rejected setup | M/R | 正規 request、成功/拒否区別、override 無し |
| T05 | Hook session bind/input | M/R | session ID マップ一致。未登録 session への追加0 |
| T06 | first prompt fallback | M/R | 通常 turn に1回だけ合成。追加推論0 |
| T07 | negative control / sentinel | R | 指示無しの試験に漏洩0 |
| T08 | 4役同一cwd同時 | M/R/C | 各 Agent が自分の marker を回答、交差0 |
| T09 | 同一profile revision と ID 衝突 | M/R | 異なる role の上書き・誤共有0 |
| T10 | new と既存 import/resume | M/R | 新規に限定注入、既存未登録に自動注入0 |
| T11 | SessionStart の順序競合 | M/R | bind前の誤注入0、bind成立後の初回配達または停止 |
| T12 | 初回/再送の応答欠損 | M/R | ambiguity を表示、無断の task 二重実行0 |
| T13 | close / cancel / reload / restart | M/R | 元の ACP semantics 維持、既存 session delete 0 |
| T14 | 圧縮前後 | R | role marker と遵守確認。補足不能なら明示・採用条件化 |
| T15 | profile 編集・rev 変更 | M/R | 既存固定、新規反映、無断切替0 |
| T16 | MCP/Rules/Skills/Hooks の共存 | R | 既存権限・機能を維持、設定不可逆変更0 |
| T17 | パス/文字コード/日本語/quotes/空白 | M/R | 非意図的 shell 展開0、文字欠落0 |
| T18 | registry corruption/stale binding | M | fail-closed、別 role への適用0 |
| T19 | secret・ログ・サイズ上限 | M/R | 機密出力0、over-limit が明示される |
| T20 | resource lifecycle | M/R | 余計な常駐起動なし、DAB 所有 process の解放を確認 |
| T21 | 標準 tool calls / permission / streaming | M/R | 元の通信・承認・キャンセルの意味論維持 |
| T22 | Profile無し/noop と existing plugin | M/R | 通常経路の改変0。同機能重複0 |
| T23 | origin/lineage 独立性 | M/R | role/lineage で権限や sibling 操作範囲を拡大しない |
| T24 | 追加オーバーヘッド | M/R | 余計な LLM turn 0、遅延・CPU/RSS などを数値報告 |

T14 の追加試験で圧縮を人為的に行う場合、専用セッションのみ、追加の推論使用を承認された範囲で行う。PostCompaction の有無だけで注入可能とは判定しない。hook output の実際の効力、next turn での追加、突然の自動圧縮後の継続を区別。未達の場合「圧縮後の保証なし」を仕様に反映。ユーザーがこの制約を許容しない場合は release blocker。

### 3.4 自動バイパス・退役のテスト（必須）

| ID | 検証 | 合格条件 |
|---|---|---|
| B01 | Agent が native capability を advertise しただけ | 未認定なので完全バイパス不可 |
| B02 | Agent native、client から未伝達 | 介入必要として残す |
| B03 | client native、Agent unsupported | 正規未対応として route 選択、偽 advertise なし |
| B04 | native routed 認定済み | Hook/fallback 0、bridge は必要なら維持 |
| B05 | native direct 認定済み、全機能終息 | 新規セッション直結候補、未認定経路は使わない |
| B06 | 別 feature が未充足 | role だけ bypass、他の feature 維持 |
| B07 | capability/版/設定変更 | 認定失効、曖昧な切替なし |
| B08 | client 公式 fallback と DAB fallback | 競合検出・同等認定後は二重注入0 |
| B09 | 稼働中に対応追加 | active session 方式固定、新規で認定反映 |
| B10 | native 明示 reject と timeout | reject/ambiguous 区別、無断再実行0 |
| B11 | 全 feature 不要だが過去 session の reopen 未確認 | RETIRE_PENDING、既存データに変更なし |
| B12 | 回帰・退役解除 | 検証済み許可済み候補のみ新規で選択。退役済みの自動再インストール0 |
| B13 | uninstall / rollback rehearsal | 管理設定だけ戻す、共有設定やセッションは不変 |
| B14 | auto direct route 非対応 client | plan/warning を提示。「自動移行完了」と表示しない |

mock の認定フラグと実機認定は別台帳にする。偽 Agent を用いても実機 production の認定に流用しない。

### 3.5 実用性とコスト

同じ task size / model / effort / mode、可能な範囲で近い時間帯、バージョンを固定し比較する。単一サンプルから速度差を断定しない。
- 追加 prompt turn 数、プロファイル文字数/byte、観測可能なら token 使用量。
- hook latency p50/p95、timeout 数、Bridge overhead、process count/RSS、MCP 数、終了後余分なプロセス。
- 同一ターン内での role 追加は通常入力トークンが増える可能性がある。無料表記でも rate limit や速度は別。
- 利用枠が非分離であれば全体開始/終了差をセッション使用量として扱わない。
- 不可観測項目は null/unknown と明記。数値目標を守れない場合はトレードオフを報告し承認を得る。

Gate B の完了条件：採用候補 1 つ以上の配達と separation が確認され、既存運用に副作用なし、残存優先度・compact 等の制約を明記。no-go なら既存の手動の初回契約等の代替案を報告。実装前に verdict/設計レビューを提示して停止する。

## 4. Gate C — 最小実装・独立レビュー（ユーザー承認後）

- Gate B 採用 route、intake、state、auto bypass/retire、診断、test runner のみ実装。
- native/mock と real hook/first-prompt を機能別 feature gate で分離。
- 既存 plugin、PaseoEnhanced への移植は含めない。
- 対象 T/B の全項目を pass/skip/unsupported/fail/blocker で明示。採用 route の必須項目に fail/blocker があれば release 候補にしない。
- Windows build、typecheck/test、package を再現可能にする。クリーン環境からの build 再現、依存 lock、版/digest。
- 独立 Reviewer（ユーザーが利用する場合）は actual diff と実行証跡から判定。宣言だけで PASS しない。重大度別の残指摘と remediation を記録。
- Gate C 終了まで本番適用せず、成果物と導入 plan のみ提出して停止。

## 5. Gate D — 導入／運用／撤去検証（別承認）

- 事前に user が setup plan/permission/profiles/deliveryPolicy を確認。
- 一つのテスト client/profile の canary → 切替可否 → 各 root/子の動作 → 実用継続比較。
- バージョン更新で DAB が必要か再評価し、認定条件が成立するなら独自機能の no-op と直接接続を検証。
- backup/rollback、途中の failure、uninstall rehearsal を実施。
- 既存本番環境に利用するのは明示承認後。GitHub push/外部配布/上流 PR も別承認。
- いつでも DAB_BYPASS_RETIREMENT.md に沿って撤退可能。

## 6. 報告フォーマット

- Verdict：PASS / PASS-WITH-NOTES / CONDITIONAL GO / FAIL / NO-GO（Gate と照合）
- 比較した版と実行環境、対応する Provider ID
- 標準 native 対応の有無と evidence、profile intake の成立性
- 採用候補 route と不採用理由、優先度階層の確認状態
- 同時セッション・再開・圧縮結果、追加コスト/速度
- T01〜T24/B01〜B14 の該当性・結果・証跡相対パス
- 本番の保護・orphan/設定差分・秘密スキャン結果
- 退役/バイパス見通し、残課題、承認が必要な次工程
