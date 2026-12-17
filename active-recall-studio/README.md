# Active Recall Studio

能動的想起(何も見ずに思い出す)と自己説明(なぜそう言えるかを自分の言葉で説明する)を中心にした学習アプリです。
ローカル環境だけで動作し、外部サービスやライブラリに依存しません。AIによる解答評価は任意機能です。

## 主な機能

- 9つの問題形式: 用語の定義、原理の説明、具体例の提示、類似概念の比較、図の説明、手順の再現、計算問題、誤りの指摘、実務場面への適用
- 解答後に、模範解答・重要な要素・誤解しやすい点・関連知識を確認
- 自己評価(0から3)と AI評価(任意)を区別して記録。復習間隔は自己評価だけで決まる
- APIを使わない簡易照合(重要な要素の文字一致率、計算問題の数値照合)
- 理解状況に応じた推薦: 想起が不十分なら前提知識の問題、十分なら同じ概念の別形式の問題
- 間隔反復(SM-2 を簡略化)による復習スケジュールと習熟度
- Markdown / CSV / JSON からの一括登録(事前検証・重複検出・自動バックアップ付き)
- 複数の学習分野(IT、英語、数学、物理、ビジネススキルなど)の管理
- 検索・フィルタ・並べ替え・キーボード操作、ライト/ダークモード、PC・タブレット対応
- エクスポート、バックアップ、復元。サンプルデータと実データを区別

## 動作環境

- Python 3.10 以上(標準ライブラリのみ。追加パッケージ不要)
- モダンブラウザ(Chrome、Edge、Firefox、Safari)
- AI評価を使う場合のみ: `anthropic` パッケージと Anthropic の認証情報

## セットアップと起動

macOS / Linux:

```bash
cd active-recall-studio
./scripts/setup.sh          # 環境確認(AI評価も使う場合: ./scripts/setup.sh --with-ai)
./scripts/start.sh          # http://localhost:8765/ がブラウザで開きます
```

Windows:

```bat
cd active-recall-studio
scripts\setup.bat
scripts\start.bat
```

直接起動する場合: `python3 run.py [--port 8765] [--data-dir data] [--no-browser]`

初回はホーム画面の「サンプル問題を読み込む」で、5分野・9形式のサンプル32問を試せます。

## データの保存先

| 内容 | 場所 |
| --- | --- |
| 問題・解答履歴・設定 | `data/ars.sqlite3` |
| バックアップ | `data/backups/ars-backup-日時-理由.json` |
| APIキー(画面から保存した場合のみ) | `data/secrets.json`(バックアップ・エクスポート対象外) |

`--data-dir` または環境変数 `ARS_DATA_DIR` で変更できます。`data/` は Git の管理対象外です。

## テスト

```bash
./scripts/run_tests.sh                 # 単体・API・再起動後復元テスト(標準 unittest)
node tests/e2e/e2e.mjs                 # ブラウザE2Eテスト(任意。Node.js と Playwright が必要)
```

## ドキュメント

| 文書 | 内容 |
| --- | --- |
| [USER_GUIDE.md](USER_GUIDE.md) | 利用者向けの操作説明、一括登録の書式 |
| [REQUIREMENTS.md](REQUIREMENTS.md) | 目的、機能要件、非機能要件、完成条件 |
| [ARCHITECTURE.md](ARCHITECTURE.md) | 技術選定、構成、データモデル、API、画面設計 |
| [CHANGELOG.md](CHANGELOG.md) | 変更履歴 |
| [docs/QA_REPORT.md](docs/QA_REPORT.md) | 品質検査報告書 |
| [docs/BACKLOG.md](docs/BACKLOG.md) | 今後の改善バックログ |

## セキュリティ上の注意

- 既定では `127.0.0.1` でのみ待ち受けます。認証機能はないため、`--host 0.0.0.0` などで公開する場合は信頼できるネットワークに限定してください。
- AI評価は、ボタンを押したときだけ問題・模範解答・解答を Anthropic の API に送信します。個人情報や機密情報を含む解答は送信しないでください。
