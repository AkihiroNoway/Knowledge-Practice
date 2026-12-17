# Knowledge Explorer

知識を「概念」単位で登録し、概念どうしの関係(前提知識・上位/下位・原因/結果・類似/対立・応用・構成要素)をグラフ構造で管理・探索するローカル Web アプリケーションです。指定した概念の理解に必要な前提知識を抽出し、学習順序を提示します。

- 外部サービス・外部ライブラリに依存しません(ブラウザと Node.js または Python のみで動作)
- データはブラウザ内(localStorage)に保存し、外部へ送信しません
- JSON と Markdown でインポート・エクスポートでき、自動バックアップと復元に対応します
- 初期データとして、コンピュータサイエンス・ネットワーク・データベース・数学の基本概念 66 件と関係 130 件を収録しています

## 画面

| 表示 | 用途 |
|---|---|
| グラフ | 概念と関係の全体像。関係種別は線の色、検証状態は線種(実線・破線・点線)で区別 |
| 階層ツリー | 上位・下位概念/全体・構成要素/前提知識→発展先/分野別の階層 |
| 一覧 | 検索・絞り込み・並べ替え。キーボード(j/k)で移動 |

詳細パネルで定義・原理・具体例・使用条件・関連数式・誤解しやすい点・参考文献・理解度・確認問題と、関係(出典と検証状態つき)を確認・編集できます。

## 動作環境

- ブラウザ: Chrome / Edge / Firefox / Safari の最新版(PC・タブレット)
- 配信用: Node.js 18 以上(推奨)または Python 3
- テスト: Node.js 18 以上(単体テスト)、Playwright(E2E テスト・任意)

## 起動方法

ES Modules を使用するため、`index.html` をファイルとして直接開くのではなく、付属の起動スクリプトでローカル配信してください。

Windows:

```bat
scripts\start.bat
```

macOS / Linux:

```sh
./scripts/start.sh
```

Node.js がある場合(共通):

```sh
npm start            # http://127.0.0.1:8765/
node server.mjs --port 8766   # ポートを変える場合
```

ブラウザで `http://127.0.0.1:8765/` を開きます。サーバは既定で 127.0.0.1 のみで待ち受けるため、同じ PC 以外からは接続できません。npm パッケージのインストールは不要です。

初回起動時はサンプルデータを自動で読み込みます。サンプルは「サンプル」区分として実データと区別され、「データ管理」から一括削除できます。

## テスト

```sh
npm test            # 単体テスト(57 件)
npm run test:e2e    # E2E テスト(12 件、Playwright が必要)
./scripts/test.sh   # 単体テスト + E2E(Playwright がなければ E2E を省略)
```

Playwright を導入する場合は `npm i -D playwright && npx playwright install chromium` を実行してください。

## ディレクトリ構成

```
knowledge-explorer/
├── app/                    配信されるアプリケーション本体
│   ├── index.html
│   ├── css/app.css
│   ├── data/sample-data.json   サンプルデータ(tools/ で生成)
│   └── js/
│       ├── model.js        データモデル・正規化・検証
│       ├── graph.js        前提知識抽出・学習順序・循環検出・階層ツリー
│       ├── io.js           JSON / Markdown の入出力・統合
│       ├── store.js        保存・自動バックアップ・復元
│       ├── infer.js        関係の自動推定(ローカル、外部通信なし)
│       ├── layout.js       グラフ配置(力学モデル)
│       ├── ui.js           DOM・ダイアログ部品
│       ├── app.js          状態管理・描画・キーボード操作
│       ├── views/          グラフ・ツリー・一覧・詳細パネル
│       └── dialogs/        編集・学習順序・関係推定・データ管理
├── server.mjs              ローカル配信用サーバ(依存なし)
├── scripts/                起動・テストスクリプト
├── tests/unit/             単体テスト(node:test)
├── tests/e2e/              E2E テスト(Playwright)
├── tools/build-sample-data.mjs  サンプルデータ生成
└── docs/                   品質検査報告書・改善バックログ
```

## ドキュメント

| 文書 | 内容 |
|---|---|
| [REQUIREMENTS.md](REQUIREMENTS.md) | 目的・機能要件・非機能要件・完成条件 |
| [ARCHITECTURE.md](ARCHITECTURE.md) | 技術選定、構成、データモデル、主要アルゴリズム |
| [USER_GUIDE.md](USER_GUIDE.md) | 操作方法、データ形式、バックアップ運用 |
| [CHANGELOG.md](CHANGELOG.md) | 変更履歴 |
| [docs/QUALITY_REPORT.md](docs/QUALITY_REPORT.md) | 品質検査報告書(テスト結果・未検証事項・残存リスク) |
| [docs/BACKLOG.md](docs/BACKLOG.md) | 今後の改善バックログ |

## データの取り扱い

- データは使用中のブラウザの localStorage に保存されます。ブラウザの閲覧データ消去で失われるため、「データ管理」→「全データをファイルに保存」で定期的にファイルへ保存してください。
- 外部 API・外部 CDN・アクセス解析は使用していません。Content-Security-Policy で外部への通信を禁止しています。
- サンプルデータの参考文献は代表的な文献・規格を示したものです。版や該当箇所は原典で確認してください。サンプルの理解度の値は機能確認用の仮の値です。
