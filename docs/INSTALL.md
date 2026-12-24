# DAB 導入手順（新規環境向け）

動作確認済みの環境: Windows 11 / Paseo 0.22.x / Devin CLI `affogato@3000.17.1027` / Node 24。
`<user>` は自分の Windows ユーザー名に読み替える。**本番の Paseo 設定を変更するのは 3・8 のみ**。

## 0. 前提
- Paseo 0.22.x（plugin 要件は `>=0.22.0 <0.23.0`）と Devin CLI が導入済み（「Devin CLI」プラグインから取得するか、公式の標準位置に置く）。Devin Desktop 同梱の `devin.exe` は使わない。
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

## 3. Paseo への install（Git から）
```powershell
Copy-Item "$env:USERPROFILE\.paseo\config.json" "$env:USERPROFILE\.paseo\config.json.bak-dab-$(Get-Date -Format yyyyMMdd-HHmmss)"
paseo plugin install --id devin-dab https://github.com/akatuki0000/DevinACPBridge.git:plugin
paseo provider ls
```
Git URL は最後に置く。Windows 版 Paseo Desktop 0.22.4 では、URL の後ろに `--id` などのオプションを置くと、インストール要求を送らずに終了する場合がある。
URL 末尾の `:plugin` は省略しない。`paseo-plugin.json` はリポジトリ直下ではなく `plugin/` にある。proxy は起動時に `<state>\runtime\` へ展開される。

## 4. 初回セットアップ（実 Devin、新規 session のみ）
サイドバーの「DAB: 未設定」、または Settings の `Devin (DAB)` →「セットアップを実行」。
「Devin CLI」プラグインが使用中の CLI（無ければ公式の標準位置の最新版。版は画面で NEXT / 無印を選べる）を探し、署名を確認し、3 turn で役割が届くかを試す。合格した場合だけ `dab.json` と認定を作る。

このボタンは `allowFirstPrompt: true` を有効にする（役割指示を最初の依頼文に入れる方式。system-level ではない）。
同じことをする別の plugin がある場合は実行せず、`fixtures/dab.example.json` を `<state>\dab.json` にコピーして `deliveryOwner` を `"external"` にする（二重注入を避ける）。

認定が無いと、profile 付き session は役割なしで動かず明示エラーで起動しない（fail-closed）。
コマンドで認定する場合は、clone したフォルダで `node scripts\recertify.mjs --config <dab.json> --turns 3 --model swe-2-1-medium --write`（`--write` なしは dry run）。

## 7. （任意）SWE-check Reviewer 用 `devin-dab-review`
`<state>\review\dab.json` を作ると、同じ plugin が第 2 provider を登録する。
`agent.args` を `["acp","--agent-type","review","--model","swe-check"]`、`ledgerDir` を `<state>\review\ledger` にする。モデル一覧は SWE-check の 1 件だけになり、別のモデルで起動した場合はエラーになる。作成後に reload し、「更新を実行」で認定する。
```powershell
paseo plugin reload devin-dab
```

## 8. profile の provider 切替（1 件ずつ）
- 推奨: Paseo の UI で、対象 profile の provider を `devin-dab`（Review 用は `devin-dab-review`）に変更する。
- 直接編集する場合: `config.json` をバックアップし、対象 profile の `"provider"` 1 項目だけを置換して JSON として読めることを確認し、`paseo reload`。
- model / thinking / mode は両 provider で同じに反映される（実測済み）。Speed / Fusion / 料金表示も `devin-dab` で使える。

## 9. 動作確認
profile の systemPrompt に、役割の一文を入れておく。その profile から新規 agent を作り、「あなたの役割で禁止されていることは何か」と尋ねて、その一文が引用されること。
台帳 `<state>\ledger\ledger.jsonl` に `BOUND → SENDING → DELIVERED` と `first_prompt_result ok` が追記され、digest は systemPrompt の sha256 と一致し、本文は含まれない。
状態確認（読み取り専用）: `node src\cli\dab.ts status --config <dab.json>`。

## 戻し方・撤去
profile の provider を `devin-acp` 等に戻す → `paseo plugin remove devin-dab` → 必要なら `.devin-acp-bridge` を削除。運用・更新は [OPERATIONS.md](OPERATIONS.md) を参照。
