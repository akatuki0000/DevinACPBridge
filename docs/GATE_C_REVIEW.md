# GATE_C_REVIEW（独立レビュー記録 / 2026-12-21）

レビュア: 独立サブエージェント 1 名（読み取り専用・同時 1・推論/導入/変更なし）。入力はコードと `npm test` 結果のみ。
一次判定: **PASS-WITH-NOTES**（blocker 0 / major 5 / minor 7 / nit 7）。以下は作成者による対応状況。レビュア出力は未検証の主張を含むため、各項目は修正後にテストで再確認した。

| ID | 指摘 | 対応 | 証跡 |
|---|---|---|---|
| M1 | 台帳 I/O 例外で proxy が落ち、応答が欠落 | **修正**: `bind()` は I/O 失敗で throw せず false を返す。SENDING を記録できない first prompt は送らず明示エラー、setup 応答は常に転送。ハンドラ全体を try/catch（DTO を含む行は内部エラー応答、それ以外は素通し） | review.test「M1」 |
| M2 | sha256 ピンが plugin 構成で不成立、cert の sha が常に null | **修正**: proxy が agent を PATH のみで絶対パスに解決（cwd は探さない）→ 実際に spawn するファイルをハッシュ → `identity.sha` は検証済みハッシュ。plugin は `--` を渡さず `dab.json` の `agent.exe` を使う | review.test「M2」x2（検証済み sha に束縛した cert で native 経路が有効化） |
| M3 | 明示 `--config` が無いと既定値で続行（ピン消失） | **修正**: 明示 config 欠落は exit 3、agent 未起動。plugin は `DAB_CONFIG` 明示時のみ強制、未指定時は既定ファイルが存在する場合のみ渡す | review.test「M3」x2 |
| M4 | first prompt の error 応答で役割が永久喪失 | **修正**: error 応答 → 本文を保持して BOUND に戻し次回送信。`stopReason:cancelled` → AMBIGUOUS（再送しない） | review.test「M4」 |
| M5 | `exit` 打ち切り、孤児プロセス | **一部修正**: `close` を使用（出力ドレイン後）、生存中のみ自 PID を tree kill、stdin 終了後は猶予（既定 5 s）後に kill、孫プロセス試験を追加。**未解決**: Paseo が proxy を `TerminateProcess` で強制終了した場合の孤児化（Job Object 未実装） | review.test「M5」 |
| m1 | 末尾の途中書き行で全拒否 | **修正**: 末尾の未完行のみ許容し次回追記前に切り詰め。行中の破損は fail-closed のまま | review.test「m1」 |
| m2 | 複数プロセスで台帳キャッシュが古い | **一部修正**: `get()` は毎回再読込、ローテーションは再読込後・プロセス別 tmp。**未解決**: 厳密な排他ロックなし（再読込〜追記の競合窓は残る） | review.test「m2」 |
| m3 | 束縛済み route が setup で使われない（B09） | **修正**: FIRST_PROMPT に束縛済みの session は native 認定後も route を変えない | review.test「m3」 |
| m4 | cert 検証が緩い | **修正**: real では kind=real・key 必須・expiresAt 必須・state 許可集合、`VERIFIED_*` 以外は無効 | review.test「m4」 |
| m5 | 非オブジェクト JSON / EPIPE / spawn error / non-JSON 行 | **修正**: 型ガード、stream error ハンドラ、spawn error → exit 127、agent の non-JSON 出力は stderr へ（stdout は protocol 専用）。**未対応**: `.cmd` シム（`.exe` のみ解決。解決不能なら明示エラー）、write のバックプレッシャ | review.test「m5」 |
| m6 | load が `result:null` で役割欠落 | **修正**（成功条件を「error なし」に） | review.test「m6」 |
| m7 | `sessionOpen`→`_meta.dab` の写像が未検証 | **未対応（Gate D）**: Paseo 本体の wire ログでの確認が必要 | - |
| nit | fork で DTO 漏洩 / `_meta` 非オブジェクト / B12 正規表現 | **修正** | review.test「nit」、dab.test B12 |
| nit | digest が無塩 / structuredClone の添付複製 / 本文が履歴に残り load 再表示の恐れ / §5.4 の CREATED・READY・CLOSED・transaction id / S10 適用 | **未対応・記録のみ** | - |

## 修正後の検証
- `npm run typecheck`: エラー 0。`npm test`: **55 tests（dab 38 + plugin 3 + review 14）pass 55 / fail 0**（`.artifacts/test-run-gatec-after-review.txt`）。
- 修正後の実機再現（製品版 proxy、新規 session のみ、swe-2-1-medium、Free、追加 3 turn）: first-prompt **2 試行中 1 到達、1 件は応答なしでドライバがタイムアウト**。`/context` 先頭 → 繰延 → 次の ask で marker 到達 **1/1**。
  - **追加調査（2026-12-21）**: 同一条件で proxy 経由 4 回と Devin 直結（proxy なし、役割テキストをドライバが同形式で前置）4 回を交互に実施 → **8/8 応答あり・marker 到達**。応答時間は proxy 3.1/22.5/8.9/5.5 秒、直結 6.2/3.4/3.6/14.7 秒で、どちらも数秒〜20 秒台のばらつきがあり差は見えない。停止は再現せず（累計 1/10）。stall 時のトレース（各 update の時刻）は取得できていない。結論: **原因は特定できていない**。proxy が prompt を転送しなかった可能性は、SENDING 記録直後に同期で write する実装から低いと考えるが、wire ログがなく証明はできない。Devin/モデル側（Free モデルの待ち行列等）の一過性停止という仮説は未検証。ドライバに時刻付きトレースと DIRECT 対照を追加済み（再発時に切り分け可能）。
  - 失敗 1 件の事実: prompt は送信され SENDING が記録され、Devin から応答が返らなかった（約 4 分）。ドライバが強制終了したため `onDisconnect` は走らず、台帳は SENDING のまま（再起動後は AMBIGUOUS として読まれ再送しない＝設計どおり）。Devin 側の停止か proxy 側の問題かは **切り分けていない**（再現させていない）。Gate B・修正前の実機では 0/1 件。
