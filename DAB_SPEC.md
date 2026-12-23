# Devin ACP Bridge (DAB) — 開発仕様書
版 0.1 / 2026-12-21 / 独立プロジェクト提案

## 1. 背景・問題定義

開発者は Devin Desktop 同梱の devin.exe のローカルモデル（SWE 系等）を ACP 経由で使用し、Paseo の User Agent Profile を用いた複数 AI のオーケストレーションを運用している。目的は高性能な司令塔、実働、独立レビュー、補助作業の役割分担を低コストで安定して運用することである。

別の環境ではオーケストレーション動作実績があるが、プロファイル設定が実際に伝達されているとは限らない。対象の環境でオーケストレーションが期待通り動かなかったことを契機に、伝達経路の不備が疑われた。

現地の Paseo/Devin 調査報告：
- User Agent Profile の systemPrompt は agent config に保存され、plugin provider 境界には届く。
- 当該 Paseo の generic ACP adapter は session setup の JSON-RPC に載せていないと報告された。
- 当該 devin acp の initialize は protocolVersion 1、systemPrompt capability は未通知と報告された。
- 一方、初回の initialPrompt に直接記述した役割契約に従って子 Agent が動く実績がある。
- 別の paseo-sidebar-enhanced に、初回 prompt へ役割指示を追加する近似対策がある。

これらは現地報告であり、DAB の最新実機実測結果ではない。版・接続 Provider・実行ファイル・構成を固定し、再現すること。Agent が「YES、受信した」と回答したことだけでは証拠にならない。

### 二つの問題は別々に扱う

A. **Client→Bridge の入力不足**：Paseo 内で保持しても ACP transport に送出されなければ、DAB は内容を取得できない。
B. **Bridge→Devin の適用不足**：role 内容を受け取っても、Devin が system-level 指示追加をサポートしなければ同じ優先度で渡せない。

両方の解決が必要。Paseo 側を改修しただけで B が解決するとは限らず、Devin の外部 Wrapper だけで A が解決するとも限らない。

## 2. 目的と非目的

### 2.1 目的

- G1：純正 Devin の認証、利用契約、モデルリスト、権限、セッション永続化、既存 Rules/Skills/MCP/Hooks を維持する。
- G2：ユーザーが選んだ role/profile を root agent と Paseo が起動する子 Agent のそれぞれに伝達する。
- G3：配達ルート・結果・制約を把握し、無言の欠落、二重注入、役割の混同を防止する。
- G4：外部クライアントに依存しない共通の Bridge/Hook 処理と、必要に応じた薄い client connector に分離する。
- G5：機能ごとに純正対応の進捗を判定し、不要な独自処理を自動バイパスする。
- G6：純正のみに復帰できること。DAB の存在を必須化しない。
- G7：付加処理による余分な推論・クオータ消費とローカル CPU/RAM を最小化する。

### 2.2 非目的（初期範囲外）

- Devin のサービス、推論 API、認証、課金、モデル制限を再実装・迂回すること。
- devin.exe のパッチ、認証情報抽出、私的クラウド API、身元偽装、制限解除。
- PaseoEnhanced、標準 Paseo、既存別の plugin の無断改変。
- セッション UI、フォルダグループ、全自動 discovery/import/fork、MCP 管理機能を最初から移植すること。
- 「システムプロンプトを送った」と装い、user-level fallback を native として広告すること。
- DAB の指示を強制するために DevIn/Paseo のセキュリティ境界を弱めること。
- モデルの全指示遵守、真の system prompt 内容の取得を保証すること。

## 3. 現行仕様の根拠

ACP v1 の安定仕様にも sessionCapabilities.systemPrompt がある（2026-11-06 の安定化告知）。v2 移行は必須ではない。SDK のパッケージ番号と wire protocol 番号は別で、現地の pin がそのフィールドを型・シリアライズ両方で扱えるか確認する。

- v1：agentCapabilities.sessionCapabilities.systemPrompt と対応 mode を確認。session/new、load、resume のうち実際に対応する method で使用。
- v2：capabilities.session.systemPrompt と mode、session/new、resume の仕様に従う。対応する protocol が negotiate された場合のみ。
- append は agent 自身の指示を維持した追加であり、DAB はこれを選ぶ。override は既定で一切使用しない。
- 未広告の method/mode/field を正規対応として送らない。
- Devin Hooks の additionalContext は公式の context 注入手段。SessionStart、UserPromptSubmit、PostToolUse で利用可能との記述がある。system-level precedence は未確認。
- PostCompaction はイベントの存在・再注入への用途が記載されているが、additionalContext の対応イベント一覧には明示されていない。対象版で実測するまで直接再注入可能としない。
- Windows sandbox/trust、MCP、Rules 等の元の挙動を変更しない。

参照先は DAB_SOURCES.md。仕様書中の方式・モジュール名、閾値は提案値であり、実現確認済みではない。

## 4. システム構成（論理設計）

```text
 ┌────────────────── 外部 ACP Client ────────────────────┐
 │   Paseo / 将来の別 Client                              │
 │   Profile UI / orchestrator / Provider config         │
 └────────────────┬──────────────────────────────────────┘
                  │ A: profile 受け渡し
          Client Connector (必要時のみ)
                  │
       ┌──────────▼──── DAB ──────────────────────────┐
       │ Profile Intake / Session Binding            │
       │ Capability & Route Selector                │
       │ Transport Proxy (必要時のみ)                │
       │ Delivery State / Feature Registry           │
       │ Diagnostic / Lifecycle / Compatibility      │
       └──────────┬───────────────┬──────────────────┘
                  │ 正規 ACP       │ ローカル role registry
                  ▼               ▼
        devin.exe acp (純正)   Hook Context Adapter (任意)
                  │               │ 純正 Hook API
                  └───────┬───────┘
                          ▼
                 Devin Agent / Models
```

原則として DAB を 1 つの CLI/ローカル部品として扱う。恒久 daemon や GUI は MVP では不要。Transport Proxy、Hook は必要性が実証された場合のみ導入する。Client Connector により直接解決できるなら余計な中継プロセスを作らない。

### 4.1 接続形態候補（選定は Gate A/B）

| ID | 形態 | 条件 | 注意事項 |
|---|---|---|---|
| I1 | Client の正規 native systemPrompt | Client と Agent 双方対応 | 最優先、DAB 自体不要になり得る |
| I2 | Client plugin/provider 内で profile を取得し DAB に渡す | 拡張 API で root/子の両経路を捕捉可能 | 本家改造を避ける第一候補 |
| I3 | 必要最小限の generic ACP adapter 差分 | I2 が不可か不十分 | 別 test checkout で実証。既存 fork への適用は別承認 |
| I4 | 明示 CLI profile 入力 + Wrapper | ACP の launch/config 指定が可能 | ACP Client 全般向け。GUI profile の自動取得は別要件 |
| I5 | 役割契約を initialPrompt に明示する運用 | connector 不成立 | 暫定手動対策。正式 DAB 自動対応とは別扱い |

Generic ACP adapter の大規模 rewrite は非推奨。公開 plugin/provider API を先に調査。任意 exe を指定できない client の場合は対応する正規のカスタム provider 登録方法を調査する。プロファイル叩き台と接続設定は DAB が作成しても、ユーザーの設定に勝手に追記しない。

### 4.2 Profile Intake

要求情報（内部 DTO の案。ACP 標準 wire を示すものではない）：

```json
{
  "schemaVersion": 1,
  "clientInstanceId": "<trusted-local-client>",
  "clientAgentId": "<unique-id>",
  "profileId": "supervisor",
  "profileRevision": "<revision>",
  "role": "supervisor",
  "instruction": "<user-approved profile content>",
  "deliveryPolicy": "auto",
  "sessionIntent": "new"
}
```

- 信頼された client 設定・UI から受け取ったもののみ role contract として扱う。user text、モデル出力、ツール結果、過去履歴を勝手に役割定義に昇格させない。
- 既定はプロファイル本文をセッション開始時のスナップショットとして固定。正規バイト列の SHA-256、profile id/revision を生成する。
- プロファイルの変更は自動で過去セッションに適用しない。新規セッションが既定。
- 接続ごとに登録した client agent ID と実際の Devin session ID を相関させる。cwd・名前・モデル名・PID 単体から推測しない。
- 空/無指定 profile は正常なパススルー。profile が指定されたが本文が受け取れない場合は明示エラー。黙って空の指示に置換しない。
- プロファイル本文は機密として扱い、コマンドライン引数に本文や認証秘密を載せない。必要なら権限限定のローカルファイルまたは既存の信頼済み IPC を使う。
- hook が使用する profile registry は明示的に DAB に登録したセッションだけに有効。他セッションに影響を与えない。
- 親 Agent の role を子へ暗黙継承しない。同じ cwd にいる Supervisor/Implementer/Reviewer/Assistant へ各自の profile を渡す。

## 5. 初期実装対象（MVP）

| 要件ID | 要件 | 優先度 |
|---|---|---|
| F01 | 公式 ACP / Devin capability・version の read-only discovery | 必須 |
| F02 | profile intake と root/子別の session binding | 必須 |
| F03 | native append を使用可能な場合の正規伝達およびバイパス | 必須（mock + 実機条件付き） |
| F04 | Devin 純正 Hook additionalContext による context delivery の実現性 | 必須調査、効果確認後採用 |
| F05 | client/bridge による first-prompt fallback（明示同意） | Hook 不成立時等の候補 |
| F06 | 実際の伝達方式と結果の診断、二重注入防止 | 必須 |
| F07 | session new/load/resume/close・再試行・同時起動処理 | 必須 |
| F08 | profile の圧縮後維持／必要時の安全な再補足 | 必須検証、保証できない場合明示 |
| F09 | 自動バイパス、機能単位の無効化・退役 | 必須 |
| F10 | 既存設定を保護する隔離導入・アンインストール | 必須 |
| F11 | 通常の ACP メッセージ、キャンセル、ツールの pass-through | Proxy 採用時必須 |
| F12 | 機能別の互換性・バージョン認定、ローカル状態確認 | 必須 |

### 5.1 正規伝達（NATIVE）

- negotiate された ACP version と Agent capability の組を確認する。
- client の systemPrompt を公式仕様の append mode で渡す。純正 system prompt を消去しない。
- 受理された request とその結果を記録する（本文ではなく hash）。capability、受理、モデルの挙動を区別。
- v1 SDK が field を落とす場合は正規版への最小更新/型確認等を別 checkout で調査する。v2 移行をこのためだけに強制しない。
- session/new/load/resume は対象 Agent が対応するものだけ使用。黙って別 method にフォールバックして空セッションを作らない。
- client 直結で正規伝達が成立していれば、DAB による追加注入は 0 回とする。
- profile 未指定や import 過去セッションは元のまま扱う。
- append をサポートしていない Agent に送信しない。native transport エラー時の fallback は DAB_BYPASS_RETIREMENT.md に従う。

### 5.2 公式 Hooks による context delivery（HOOK_CONTEXT）

候補機能。公式に context 注入ができることは確認されているが、ACP セッションでの発火、役割の優先度、daemon の共有状態は未検証。

- Command Hook を採用し、LLM prompt hook は新たな推論負担を生むため初期採用しない。
- SessionStart、UserPromptSubmit を第一候補とする。UserPromptSubmit は session/new 成功後、実際のセッション ID を登録してから発火させる案を優先する。SessionStart は登録前に発火する可能性があるので、確実な結合ができる時のみ利用する。
- stdin の session_id、prompt_id、hook_event_name を照合。登録のない ID、異なるプロファイル、期限切れ、破損等は no-op または明示的に不成立とする。共有 cwd による推測は禁止。
- 出力は公式の hookSpecificOutput.additionalContext を使用し、権限の自動承認・変更は行わない。例（形式のみ、実装コードではない）：

```json
{
  "hookSpecificOutput": {
    "hookEventName": "UserPromptSubmit",
    "additionalContext": "<bound role instructions>"
  }
}
```

- role を送る初回タイミング、再開時、圧縮時の扱いを PoC で決める。毎ターン全文を注入するのはトークン効率が悪いので既定にしない。
- hooks で得られる context の階層は実証まで UNKNOWN。到達・継続性の検証が PASS しても native systemPrompt と表示しない。
- 純正 Hook 設定を上書きしない。試験では専用 workspace の隔離設定を使用。実運用で user-level/shared hook が必要なら、限定条件と既存構成の合成・復元方法を別承認する。
- devin daemon が per-process config/env を共有する可能性を考慮する。環境変数上書きや別 cwd を安易に「隔離」とみなさない。
- Hook が動作しなかった、同じ role が別セッションに注入された、元のルール/MCP/Hook が消えた、という場合はこの方式を採用しない。

### 5.3 初回 prompt fallback（FIRST_PROMPT）

- native/Hook 方式が使えない場合の補助手段。ユーザーによる近似伝達の事前同意を必要とする。
- client agent の最初の session/prompt に role contract を明確に区切って prepend する。元 user prompt の内容・順序・添付などを保つ。
- タグ例は <dab_role_contract>...</dab_role_contract>。これは system message ではない。特別な権限を持つタグと誤認させない。
- 独立した追加の「役割設定プロンプト」でモデルを走らせない。通常の初回 turn に重ねる。
- client 側の既存 fallback と重複しないよう、連携側で責任を 1 か所に固定する。本文の偶然の一致だけで「送信済み」を決めない。
- 既存セッション import/resume 時に初回だったと誤認して追加しない。未確定なら利用者に明示する。
- 送信成功を確認する前に「完了」にしない。切断/タイムアウトで受理の有無が不明なら AMBIGUOUS とし、勝手に元 task を再送しない。
- 自動圧縮による忘却は fallback 単独では解決保証しない。必要時の安全な再補足を別途 PoC で評価する。
- 配達後も高優先度のルールや permission と競合してはならない。

### 5.4 配達状態とセッション生命周期

状態は CREATED / BOUND / READY / SENDING / DELIVERED / AMBIGUOUS / FAILED / CLOSED を基本とする。方式（NATIVE/HOOK_CONTEXT/FIRST_PROMPT/DIRECT/PASSTHROUGH）と成功状態を別フィールドとし、モデルの遵守結果も別に管理する。

- binding key：ユーザー/環境を識別するローカル namespace、client instance、client agent ID、実 Devin session ID の確認済み相関。
- 同時に別 role に bind しない。既に同 ID で別 profile hash の場合は衝突と扱う。
- unique transaction id、profile digest、delivery event、確定/未確定を台帳化。初回注入は論理的に一度、曖昧時に無条件 retry しない。
- session close は通常の ACP semantics に従い、close を delete に読み替えない。active task の停止やユーザーセッションの削除を DAB の退出のために勝手に行わない。
- 自動再開のセッションで配達状態が欠落していたら UNKNOWN とし、無断注入しない。
- profile 更新時は新規セッションを既定。既存 role の変更は idle で明示承認し、構成・方式・履歴の影響を提示する。
- fork/compact による新規 ID は lineage と role binding を区別。親 role の継承は自動推測しない。
- hook/bridge の process close / cancellation / teardown は DAB 所有物に限定。既存 daemon や他の node/Devin を一括終了しない。

## 6. 安全性・保存・診断

| ID | 要件 |
|---|---|
| S01 | 正規認証を利用し、DAB が credential を読み出す必要がない設計。認証・課金を変更しない。 |
| S02 | ACP JSON-RPC の非対象メソッド・通知・未知拡張を破壊しない。stdio の stdout は protocol 専用。診断は stderr/ローカル台帳へ。 |
| S03 | プロファイルは信頼済み client からのみ供給。ローカル IPC はアクセス制限し、外部公開や relay は既定なし。 |
| S04 | 最初は独立した test config・test workspace を利用。既存設定・セッション・本番 daemon は変更なし。 |
| S05 | 原プロファイルの保存先と元 identity を検証し、容量制限を設ける。ログに本文、token、auth header、MCP secret、会話全文を出さない。 |
| S06 | registry は atomic write / 一意制約・整合性検査。破損時 fail-closed、失効済み binding を復活させない。 |
| S07 | コマンドの実行は argv 配列、ファイル経路は正規化・境界確認。Windows の文字コード・スペース・日本語・symlink/junction を試験。 |
| S08 | 正規の workspace trust / ASK / 許可規則、MCP 起動と shutdown を尊重する。 |
| S09 | fallback を security enforcement として扱わない。重大な権限制約は既存 permission policy 等で実装する。 |
| S10 | 本番導入に際して設定差分を preview、hash 付き backup、原子的適用、個別変更の rollback、並行変更時の停止。 |
| S11 | 接続先の executable の出所、バージョン、実ファイル identity を記録。既存 exe, PATH, shell profile を無断置換しない。 |
| S12 | ローカル状態の TTL/GC は DAB 管理データのみ。Devin セッションや既存 MCP ファイルを削除しない。 |

診断情報（例）：
- client/provider version、Devin 同梱 exe の version と SHA-256（初回・更新時に取得。毎 turn 全 hash は不要）。
- protocol version、capability 有無と normed mode、route reason、profile digest、session id のローカル匿名 ID。
- 送信イベント回数、hook 発火回数、delivery status、fallback/duplicate prevented 数、duration、再試行の結果、error code。
- 余分な推論呼び出し、既定なし。利用量が provider から取得できれば任意で記録。日週枠からセッション消費量を推定しない。
- 「本文配達可」「ネイティブ」「圧縮後維持」「子セッション伝達」は独立した検証項目。
- 診断の export はユーザー許可で行い、個人情報と秘密のない形式にする。

推奨の初期ガード値（PoC で調整し根拠記録。既存の有効 payload を無断 truncate しない）：
- profile 64 KiB UTF-8、over-limit は明示エラー。
- 追加 Hook コマンドの timeout 2 秒目標、上限 5 秒。通常の追加 latency p95 250ms 以下を目標。
- 診断ログ 10 MiB × 3、本文は保存しない。binding 台帳は未解決状態を GC しない。
- 同時 role セッション 8 の検証を目標。超過は admission error または client 既存上限に従う。
- Proxy の frame/queue/timeout は既存 ACP 実機値に基づき設定。破損 frame は停止、backpressure / streaming / stdio UTF-8 を保証。ユーザー task の推論時間に固定短い timeout を適用しない。
- 起動・discovery では推論/MCP セッション開始なし。active 0 の状態で余分な常駐 process を増やさないことを目標。

## 7. 実装技術と成果物

第一候補：TypeScript / Node.js（依存関係は必要最少、ACP 公式 SDK の対象 wire 対応を確認）。Windows での起動・プロセス終了を優先する。純粋な Hook 実装に適した言語が別にある場合は根拠を示し採用を提案してよい。言語や packaging は Gate A の判断事項。

想定構造（未作成）：
```text
DevinACPBridge/
  docs/
  src/core/            # capability / route / binding
  src/transport/       # 必要な場合のみ
  src/connectors/      # Paseo 等の薄い接続部品
  src/hooks/           # 公式 context injection のみ
  src/state/           # DAB 設定と台帳
  src/cli/             # doctor/status/plan 等
  tests/               # mock ACP / unit / integration
  fixtures/            # synthetic data
  .artifacts/          # ローカル検証証跡・gitignore
  PROJECT_CONTEXT.md
```

CLI の仮設計：dab doctor、dab status、dab plan、dab run、dab disable <feature>、dab retire --plan、dab uninstall --plan。実装済みコマンドではない。設定適用・uninstall は plan と apply を分離し、無断適用しない。

MVP リリース候補には Windows 用起動方法、依存関係、固定バージョンと digest、隔離セットアップ、公開インターフェース、同意事項、機能別リスク、検証結果、rollback/uninstall が必要。

## 8. 将来候補（MVP に混入させない）

- F20：使用量・context の正規 ACP 更新補完。観測できない項目を推定と実値と混同しない。
- F21：セッション lifecycle / 資源管理の不足補完。開いていない session の MCP 起動を増やさない。
- F22：Devin 固有 Fork/lineage/metadata operation の公開可否。非公開状態の編集は対象外。
- F23：Rules/Skills/MCP/Hooks の情報表示・診断。管理、インストール機能は別計画。
- F24：他 ACP Client の connector。Paseo 成功後 1 つずつ検証。

各追加機能は独立した native 充足判定、バイパス、撤去条件を必須とする。DAB_POC_TEST_PLAN.md の Gate と DAB_BYPASS_RETIREMENT.md を満たしてから開始する。
