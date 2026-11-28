# 永遠亭 Web受付（local / Node.js）

このブランチはNode.jsでローカル開発・動作確認するためのものです。本番用Cloudflare Workers実装は `main` ブランチで管理します。

## 必要環境

- Node.js 20以上
- GitHubのfine-grained personal access token
  - 対象リポジトリ：このリポジトリ
  - Repository permissions: Issues = Read and write

## 起動

```bash
cp .env.example .env
```

.env の `GITHUB_TOKEN` にトークンを設定し、次を実行します。

```bash
npm run dev
```

ブラウザーで http://127.0.0.1:3000 を開きます。

## API

- `GET /api/health` - ヘルスチェック
- `POST /api/reception` - GitHub Issueを作成

受付フォームから送信された内容は公開リポジトリのIssueになります。フォームにも注意書きを表示し、個人情報・連絡先・健康情報などを入力しないよう案内してください。

## セキュリティ

- トークンはサーバー側の環境変数だけに保存します。
- 実際の `.env` はGitにコミットしません。
- 公開Issueに個人情報や秘密を書かないでください。
- この簡易サーバーのインメモリ制限は開発用です。本番公開時はCloudflare側でTurnstile、レート制限、入力検証を改めて実装してください。
