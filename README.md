# JSer.info Status API

JSer.infoの投稿ステータスを返すCloudflare Workerです。

```shell
$ curl http://localhost:8787/
{
    "average": 18.581143740340032,
    "median": 18,
    "current": 13
}
```

- `average`: 今までの記事に含まれる平均アイテム数
- `median`: 今までの記事に含まれるアイテム数の中央値
- `current`: 現在の未公開アイテム数

集計ロジックは[JSer.infoのステータスページ](https://jser.info/status-of-post/)と同じです。

## 構成

通常のレスポンスは各拠点のWorker Cacheから返します。
キャッシュが古い場合もレスポンスは待たせず、バックグラウンドで単一のDurable Objectへ更新を依頼します。

Durable Objectは最後に成功した集計結果をSQLiteストレージへ保存し、2分ごとにJSer.infoのデータ更新を確認します。
更新元が一時的に失敗した場合は、最大24時間まで前回の結果を返します。Workers KVは使用しません。

## 開発

```shell
$ pnpm install
$ pnpm dev
```

別のターミナルから動作を確認します。

```shell
$ curl http://localhost:8787/
```

型チェックとテストをまとめて実行できます。

```shell
$ pnpm check
```

## デプロイ

Cloudflareへログインした状態で次を実行します。

```shell
$ pnpm deploy
```

`wrangler.jsonc`の`exports`設定により、SQLiteストレージを使うDurable Objectが初回デプロイ時に作成されます。
デプロイ後のURLはWranglerの出力に表示されます。

## LICENSE

MIT
