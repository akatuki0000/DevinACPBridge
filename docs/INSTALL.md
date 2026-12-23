# DAB 導入手順（新規環境向け）

動作確認済みの環境: Windows 11 / Paseo 0.22.x / Devin CLI `affogato@3000.17.1027` / Node 24。
`<user>` は自分の Windows ユーザー名に読み替える。**本番の Paseo 設定を変更するのは 4・8 のみ**。

## 0. 前提
- Paseo 0.22.x（plugin 要件は `>=0.22.0 <0.23.0`）と Devin CLI（`devin.exe`）が導入済み。
- Paseo daemon の PATH で `node`（22.18 以上）が見つかること（`node -v`。システム PATH に置く）。
- Node 22.18 以上でこのリポジトリを動かせること（`.ts` を type stripping で実行する）。

## 1. 取得・検証
```powershell
git clone https://github.com/akatuki0000/DevinACPBridge.git
cd DevinACPBridge
npm ci
npm run typecheck
npm test
```
試験は mock agent のみを使い、Devin も Paseo も本番も触らない。

## 2. 状態ディレクトリ
`C:\Users\<user>\.devin-acp-bridge` を使う（`DAB_STATE_DIR` で変更可）。
**`%LOCALAPPDATA%` / `%APPDATA%` 配下には置かない**（Claude デスクトップアプリ経由で作ると、アプリ専用のコピーになり Paseo から見えない）。

## 3. 設定ファイル `dab.json`
`fixtures/dab.example.json` を `<state>\dab.json` にコピーして編集する。
```json
{
  "ledgerDir": "C:\\Users\\<user>\\.devin-acp-bridge\\ledger",
  "policy": "AUTO",
  "allowFirstPrompt": true,
  "deliveryOwner": "dab",
  "agent": { "exe": "C:\\...\\devin.exe", "args": ["acp"], "sha256": "<下記で取得した値>" }
}
```
```powershell
(Get-FileHash "C:\...\devin.exe" -Algorithm SHA256).Hash.ToLower()
```
- `deliveryOwner`: 他の plugin が初回 prompt に役割を注入している場合は `"external"`（二重注入を避ける）。無ければ `"dab"`。
- `agent.sha256` は固定値。Devin が更新されて exe が変わると起動を拒否する（意図的に人が更新して再認定する）。

## 4. Paseo への install（Git から）
```powershell
Copy-Item "$env:USERPROFILE\.paseo\config.json" "$env:USERPROFILE\.paseo\config.json.bak-dab-$(Get-Date -Format yyyyMMdd-HHmmss)"
paseo plugin install "https://github.com/akatuki0000/DevinACPBridge.git:plugin" --id devin-dab
paseo provider ls
```
`plugin/` フォルダだけで動く（proxy は起動時に `<state>\runtime\` へ展開される）。private リポジトリなので、daemon を動かすユーザーの git 認証で取得できる必要がある（GitHub からの取得は未確認。隔離環境で確認したのは `file://` の Git URL）。
取得できない場合は、clone したフォルダの `plugin` を `paseo plugin install <clone>\plugin` で入れる。

## 5. 認定（実 Devin、新規 session のみ）
Paseo のサイドバー「DAB: 要更新」→「更新を実行」。署名を確認し、provider ごとに 3 turn 試して、合格した場合だけ `dab.json` の `sha256` と認定を書く。
コマンドで行う場合は、clone したフォルダで次を実行する（`--write` なしは dry run）。
```powershell
node scripts\recertify.mjs --config "$env:USERPROFILE\.devin-acp-bridge\dab.json" --turns 3 --model swe-2-1-medium --write
```
認定が無いと、profile 付き session は役割なしで動かず明示エラーで起動しない（fail-closed）。

## 7. （任意）SWE-check Reviewer 用 `devin-dab-review`
`<state>\review\dab.json` を作ると、同じ plugin が第 2 provider を登録する。
`agent.args` を `["acp","--agent-type","review","--model","swe-check"]`、`ledgerDir` を `<state>\review\ledger` にする。作成後に reload し、「更新を実行」で認定する。
```powershell
paseo plugin reload devin-dab
```

## 8. profile の provider 切替（1 件ずつ）
- 推奨: Paseo の UI で、対象 profile の provider を `devin-dab`（Review 用は `devin-dab-review`）に変更する。
- 直接編集する場合: `config.json` をバックアップし、対象 profile の `"provider"` 1 項目だけを置換して JSON として読めることを確認し、`paseo reload`。
- model / thinking / mode は両 provider で同じに反映される（実測済み）。Speed / Fusion の専用 UI は `devin-dab` に無い。

## 9. 動作確認
profile の systemPrompt に、役割の一文を入れておく。その profile から新規 agent を作り、「あなたの役割で禁止されていることは何か」と尋ねて、その一文が引用されること。
台帳 `<state>\ledger\ledger.jsonl` に `BOUND → SENDING → DELIVERED` と `first_prompt_result ok` が追記され、digest は systemPrompt の sha256 と一致し、本文は含まれない。
状態確認（読み取り専用）: `node src\cli\dab.ts status --config <dab.json>`。

## 戻し方・撤去
profile の provider を `devin-acp` 等に戻す → `paseo plugin remove devin-dab` → 必要なら `.devin-acp-bridge` を削除。運用・更新は [OPERATIONS.md](OPERATIONS.md) を参照。
