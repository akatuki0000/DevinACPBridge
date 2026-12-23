# DAB：機能選択・自動バイパス・利用終了仕様
版 0.1 / 2026-12-21

## 1. 基本理念

DAB は不足を補うために存在する。純正 Devin と Client（例えば Paseo）が同等の要件を満たした時点で、その機能の DAB 介入を自動で止める。独自実装を温存するために純正機能を抑制しない。

「DAB を使わなくする」には次の3段階がある。

1. **機能別 no-op**：同等の純正機能のみを使用し、DAB の当該注入・補完を無効化する。他の必要な機能は維持する。
2. **接続経路バイパス**：すべての有効機能が不要になり、client の正規直接接続が認定済みなら、新規セッションの接続経路から DAB を外す。
3. **完全退役・アンインストール**：現存セッションの関連・設定差分・復元方法を確認し、ユーザーが明示承認して DAB 所有物のみ撤去する。

1 と 2 は事前に同意した Auto の範囲内で自動化する。3 は破壊を伴い得るため勝手には実行しない。

## 2. 方式ポリシー

| ポリシー | 動作 |
|---|---|
| AUTO（初期推奨） | 正規で確認済みの方式を優先。近似方式はユーザーの事前許諾と当該環境での検証が揃った場合だけ。未知の場合は説明して停止または explicit なしで通常 mode を選ばない。 |
| NATIVE_ONLY | 正規 append または profile 不要な直結のみ。unsupported/unknown の場合は role が失われる前に拒否。 |
| CONTEXT_ALLOWED | Auto と同じ優先順位で、検証済み Hooks による context の追加も許可。 |
| PROMPT_FALLBACK_ALLOWED | Auto の優先順位で、Hooks 不可時の検証済み first-prompt 近似も許可。 |
| DISABLED | DAB に role 注入させない。client が正規 native で送る場合は妨げない。client の profile が失われる場合は警告。 |

実装設定は policy enum + allowHookContext / allowFirstPrompt の明示 boolean に整理してよい。近似の同意は scope（対象Provider/環境）、version、用途を保存。未承認の新方式に自動拡張しない。strict な role 必須タスクは黙って role 無しで実行しない。ただし profile 自体を求めない通常セッションは素通しでよい。

## 3. capability/compatibility 判定

### 3.1 機能別の状態

| 状態 | 意味 |
|---|---|
| UNKNOWN | 未調査、結果不確実、バージョン変更、証跡期限切れ |
| UNSUPPORTED | 対応 capability がなく正規経路不成立 |
| ADVERTISED | Agent の正規通知あり（それだけでは実効性未確認） |
| VERIFIED_ROUTED | DAB/connector を介した正規経路で検証 PASS |
| VERIFIED_DIRECT | Client の直接接続で E2E とライフサイクル検証 PASS |
| VERIFIED_APPROX | 近似方式で目標を満たす。system-level を保証する意味ではない |
| REGRESSION | 既知条件で機能欠落、衝突、transport 異常 |
| RETIRED | 利用者承認・適用済みで、独自介入が不要として管理される |

実際には support 状態（unknown/unsupported/advertised）、route 検証状態、retired フラグを別々に記録してよい。VERIFIED_DIRECT が最も強い根拠だが、全有効機能が揃うまでは DAB 自体を撤去しない。

native 認定キー：
- client 名/版/build・provider ID（devin と devin-acp を区別）。
- provider/plugin/connector の版または revision、ACP SDK 版と negotiate された wire version。
- Agent 実 exe の version・digest/identity（Desktop 同梱と standalone を分ける）、関連設定 fingerprint。
- 対象 feature ID、new/load/resume、root/child coverage、実行環境 OS。
- 認定日時、テスト記録 ID、検証用 profile digest、P/F 結果、known limits、認定期限。

初期認定の有効期間提案：30 日（version/config/identity 変更では即失効）。認定更新を目的とした推論を自動実行しない。initialize の観測、ローカル version 情報、既存の安全な起動契機でのみ差分確認。network polling/自動アップデートは初期範囲外。

### 3.2 認定条件（profile delivery）

N1：実測 initialize で当該 wire version の standard append に対応。例 v1 では agentCapabilities.sessionCapabilities.systemPrompt があること。v2 と構造を混同しない。例外的に独自 extension を使うなら公式仕様と正式な capability が必要で別承認。
N2：Client が profile 本文を正規経路で送ること（保存しているだけでは不十分）。SDK serialization の結果を fake ACP で検証。
N3：Agent が native setup を受理し、実際の content 到達が sentinel テストで確認できること。sentinel だけで system-level precedence を確定しない。
N4：new + 対応する load/resume、root + 子 Agent、二 role の同時実行、権限/MCP 維持、二重注入なし、既存セッション保護の regression PASS。
N5：DAB の Hook/fallback を OFF にした条件でも N1〜N4 が成立。
N6：直接接続が DAB なしで使えること（設定可能な正規 provider、対応 method、対象の実行ファイル/モデル）。wrapper が必要な場合は VERIFIED_ROUTED に留まる。
N7：当該バージョンの手順・制約を記録し、認定を承認。unsupported method は対象外を明記し、該当 use case を利用する際は別 route を評価する。

N1〜N5 + N7 が DAB の role 介入停止条件。N6 も満たして、他有効機能に必要な中継がなければ接続経路バイパス候補。native 宣伝や release note だけでは認定しない。

## 4. 自動選択アルゴリズム

新規セッションの開始前に一度選択。active turn の途中で方式を変更しない。再開した既存セッションは最後に確認した方式・profile revision を尊重し、変更は後述。

```text
入力: feature, policy, client/agent 実identity, profile要求, current_session
  1. profile指定なし / feature OFF:
       role作用なし。元clientの正規native送信は妨げない。
  2. 既存sessionでbinding不明:
       import/resume既定は追加注入なし。変更/role適用要求は明示確認。
  3. clientとagentの新identityを検出:
       過去の認定を失効させる。必要なcapabilityを安全に再確認。
  4. VERIFIED_DIRECT かつ runtime capabilityが認定条件と一致:
       feature = BYPASS_NATIVE; DAB固有注入0回
       全featureが直接/不要なら、新規sessionでDIRECT_ROUTE候補
  5. VERIFIED_ROUTED かつ runtime capabilityが認定条件と一致:
       feature = NATIVE; Hook/first-promptを停止
  6. ADVERTISED だが未認定:
       native検証の計画を提示; 有料実証は承認を待つ。
       strictな本番roleでは無言に未認定routeを選ばない。
       既認定の近似routeが現版でも有効・競合なく・同意済みなら
       明示してそのrouteを選択可能。
  7. native不成立 + Hook検証済み + 許可:
       feature = HOOK_CONTEXT
  8. 上記不成立 + first-prompt検証済み + 許可:
       feature = FIRST_PROMPT
  9. それ以外:
       FEATURE_UNAVAILABLE。必要なroleが配達できないと報告し停止。
```

この自動選択は DAB 独自機能の範囲内に限る。client がすでに native や別の fallback で同じ profile を処理する場合は二重介入しない。未知・重複の恐れがあれば起動前に configuration conflict を提示する。native と近似の両方に profile を同時に載せない。

Native setup が明示的に拒絶された場合：セッション作成されていないことを確認できる時のみ、事前許可済み近似の新規セットアップを検討できる。ネットワーク断、応答不明、既に推論が始まった等の場合は自動的に task を再送・再作成しない。AMBIGUOUS として利用者へ通知する。

## 5. 上流更新に伴うバイパス判定

| 変更シナリオ | 自動処理 |
|---|---|
| Devin だけが native append 対応 | client 未対応なら DAB/connector の正規ルートへ。Hooks は認定後停止。 |
| Paseo だけが native append 対応 | Devin 未対応なら DAB の許可済み近似は依然候補。client 自身の適用状況と競合を検証。 |
| Paseo が公式の first-prompt fallback を追加 | 近似の品質・既存 role/permission 条件も同等か比較。正規 system-level と見なさない。同等の近似機能でユーザー要件を満たす場合のみ DAB の重複 fallback を自動停止。 |
| Client と Devin が native 対応、直接認定 PASS | role 機能を自動 no-op。他に中継機能がなければ新規接続を直接ルートに切替可能。 |
| DAB の将来機能（usage/lifecycle 等）だけ純正で充足 | 該当 feature の独自補完を個別停止。他 feature の継続を妨げない。 |
| バージョン更新、capability 消失、native 回帰 | 認定失効、警告。fallback が再検証済み・事前許可済みなら次の新規 session で復帰可能。稼働中は勝手に切替しない。 |
| DAB が不要になった後に利用環境が変わる | 退役した DAB を自動再インストールしない。互換性診断/再導入提案のみ。 |

### 5.1 接続ルートの自動バイパス

全ての要求 feature の pure-native/不要状態が実測済み、client の直接起動先が同じ正規 exe・同じ認証/環境・同じ workspace scope、切替テスト PASS、利用者が Auto-route switch に事前同意していること。

- 外部 client が動的 route 選択を提供するなら、新規セッションのみ直接接続にする。実際の connector が提供できない場合は設定変更 plan を出し、ユーザーに一回承認を求める。実装不能なのに自動切替済みと表示しない。
- 子プロジェクトも profile 伝達が必要。UI 直結しか成立しない場合は全体バイパス条件未達。
- bridge process の単なる透過中継は「機能バイパス」であって「直接ルート」ではない。表示を区別。
- idle 確認、旧セッションの reopen 経路保全、切替後のダッシュボード/doctor 結果、fallback 無効のままを確認。
- 既存の Devin/Paseo の設定を書き換える必要がある時は特定の差分を preview し、書換え前 hash とバックアップを保存する。

## 6. 利用終了・完全退役

完全退役の条件：
1. 全ての利用中 feature が VERIFIED_DIRECT または利用不要として承認されている。
2. バイパスした新規 session と子 session で認定テストを行い、不要な DAB hook/process/注入が 0。
3. DAB のみで保持していたデータ（セッション→プロファイル紐付け、設定履歴等）の要否を確認し、必要ならユーザーが保存可能。
4. 既存セッション ID を維持したまま直接 reopen できるか、DAB 経由に限定されるセッションがないか確認。未解決なら RETIRE_PENDING に留まる。
5. 差分プラン、バックアップ、rollback 手順をユーザーに提示して明示承認。
6. DAB 管理の connector/hook/設定項目だけ無効化・削除。shared Hook ファイル全体を消さない。設置後に第三者が修正した箇所は衝突として中断。
7. pure-native 接続と既存 MCP/Rules/Skills/Hooks の動作確認、余分な起動経路もなくなったことを確認。
8. 台帳は保存またはユーザー選択で削除。Devin セッションや user profile の元データは保持。
9. RETIRED と記録。DAB の自動更新や常駐プロセスを残さない。

rollback：保存した DAB 所有設定を差分復元する。新規 user データは元に戻さない。正規 route へ移したセッションの履歴は消さない。退役済みソフト・バージョンを自動インストールすることはない。

## 7. 受け入れ観点

- status で feature ごとに route、support 証拠、期限、未達条件、利用中/停止/直接を説明できる。
- native capability の mock を追加しただけで誤って退役しない。
- 実機認定が済むと自動的に近似方式が 0 回となる。
- 1 つの機能が純正化しても、未充足の別機能は正常に使用できる。
- 退役プランは既存セッション・認証・user settings を削除対象に含めない。
- 失効時も突然動作中のセッションに異なる role を入れない。
