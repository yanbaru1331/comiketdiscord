# C108 購入希望の確認画面

C108 1日目の西1・2ホール向けに設定した購入希望チャンネルを対象とする。Botの `!list`、Google Sheets、購入報告チャンネルとは独立している。確認画面での確定・除外はサーバー上の SQLite にのみ保存する。

## 1. Discordログインの準備

[Discord Developer Portal](https://discord.com/developers/applications) で、既存の `DISCORD_APPLICATION_ID` に対応するアプリを開く。OAuth2 の Redirects に使用する URL を登録して保存する。

- SSH経由の手元確認には `http://127.0.0.1:3180/auth/callback` を登録する。Mac でいつもの SSH 接続に `-L 3180:127.0.0.1:3180` を追加してポート転送し、ブラウザで `http://127.0.0.1:3180` を開く。
- Cloudflare Tunnel 経由では、専用ホスト名を `http://127.0.0.1:3180` に転送する。元の Host ヘッダーを保持する。例えばホスト名が `review.example.com` なら Redirects は `https://review.example.com/auth/callback`。アプリをサブパスには配置しない。
- [Cloudflare の Cache Rules](https://developers.cloudflare.com/cache/how-to/cache-rules/) で専用ホスト全体を「Bypass cache」にする。CSS・JavaScript を含むすべてのパスをこのサーバーに転送する。

プロジェクト直下 で `chmod 600 .env` を実行し、エディターで既存の `.env` に次の項目を追加する。Client Secret は OAuth2 のものを使い、チャットやリポジトリに貼らない。

```dotenv
DISCORD_CLIENT_SECRET=
REVIEW_ROLE_ID=
REVIEW_CATEGORY_ID=
REVIEW_CHANNEL_ID=
REVIEW_SINGLE_BOOK_EMOJI_ID=
REVIEW_ORIGIN=http://127.0.0.1:3180
REVIEW_PORT=3180
```

`REVIEW_ORIGIN` はブラウザで開く URL の末尾のスラッシュを除いたもの。Tunnel 経由なら上の例で `https://review.example.com` を指定する。変更後は確認画面のプロセスを再起動する。

既存の `DISCORD_APPLICATION_ID` と `DISCORD_GUILD_ID` を設定し、取り込み用に `DISCORD_TOKEN` を用意する。`REVIEW_CATEGORY_ID` はアーカイブのカテゴリー、`REVIEW_CHANNEL_ID` は取り込むテキストチャンネル、`REVIEW_SINGLE_BOOK_EMOJI_ID` は新刊単品のカスタム絵文字の ID を指定する。実際の値は `.env` だけに保存する。

## 2. 起動

Node.js 22.24.0、pnpm 11 で確認済み。プロジェクト直下で以下を実行する。

```sh
pnpm install --frozen-lockfile
pnpm run build
pnpm run review:import
pnpm run review
```

Web サーバーは 127.0.0.1 のみで待ち受ける。認証設定が不完全なときはデータを返さない。セッションはサーバーのメモリにだけ保存し、最長8時間で失効する。再起動後には再ログインが必要。

未ログインで `/` を開くと HTTP 403 の本文に「Discordでログイン」が表示される。認証前に処理するのはログイン開始の `GET /auth/login` と Discord から戻る `GET /auth/callback` のみ。認証の失敗・キャンセル、セッション切れ、Discord との通信障害で権限を確認できない場合は 403 を返す。公開時は Cookie なしで `/`、`/app.css`、`/app.js`、`/api/reviews`、存在しないパスがすべて 403 になることを確認する。

## 3. 確認と再取り込み

- `DISCORD_GUILD_ID` で指定したサーバーの参加者のうち、`REVIEW_ROLE_ID` で指定したロールを持つ人だけが閲覧・修正・確定可能。元チャンネルの個別閲覧権限は照合しない。参加審査中のアカウントは拒否する。
- Discord OAuth2 の `identify` と `guilds.members.read` を使う。ログイン時および各リクエストで参加状況とロールを照合する。ログイン後に脱退した場合やロールが外れた場合、次のリクエストからアクセスを拒否する。既に表示された情報は回収できない。
- 1 投稿を 1 件として、元の本文・リンクプレビュー・画像リンク・リアクション別のユーザーを確認できる。画像の有効期限が切れたら元投稿を開く。配置は本文とプレビューからの推定。画像解析や外部の投稿APIによる補完はしていない。
- 新刊単品の指定絵文字を押した人を新刊単品の希望者候補とし、1人1冊と仮定する。ほかのリアクションは手動確認。希望者の編集欄は表示名のテキストで、取得時のユーザー ID は元データに保持される。
- 商品が複数ある場合は「商品を追加」を使う。配置・サークル名・各商品の名前、単価、数量、希望者をそろえると確定できる。除外した投稿は「除外」から未確定に戻せる。同時編集で競合したときは、編集内容を控えて再読込する。

再取り込みは必要なときだけ次を実行する。Bot のトークンと、対象チャンネルの閲覧・履歴読み取り・本文取得権限が必要。

```sh
pnpm run review:import
```

設定したチャンネルのサーバーと親カテゴリーを照合する。DB は初回に設定したサーバーとチャンネルに紐づき、異なる組み合わせでは開けない。通常投稿と返信を取得し、Bot と Webhook の投稿を除く。全件取得成功後に `data/c108-west1.sqlite3` を更新する。元データの変更時は手修正を残して未確定に戻す。削除済みの投稿は自動削除しない。必要に応じて画面で除外する。DB は端末内の個人情報を含むので外部共有しない。
