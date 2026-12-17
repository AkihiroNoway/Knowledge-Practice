# AI Output Review Center

生成AIが作成した文章・教材・コード・調査報告書などを、要求と評価基準に照らして体系的にレビューし、修正・再レビューを経て完成判定まで管理するローカル Web アプリケーションです。繰り返し発生する不備を集計し、プロンプトや制作工程の改善につなげます。

![レビュー作業画面](docs/images/review.png)

## 特長

- 8工程のワークフロー: 成果物の登録 → 要求・完成条件 → 評価基準の選択 → 指摘登録 → 重大度・優先順位 → 修正前後の差分 → 再レビュー → 完成判定
- 成果物ごとに作成者・AIモデル・プロンプト・生成日時・バージョン・レビュー履歴・操作履歴を記録
- 8観点(要件適合性、事実の正確性、論理、構成、実用性、再現性、表記、セキュリティ)+独自観点
- 指摘ごとに該当箇所・問題内容・根拠・影響・修正案・重大度・優先順位・不備分類を記録
- AI自己評価・AI補助レビュー・自動ルールチェックを「参考」として独立レビューと区別し、完成判定の根拠は独立レビューに限定
- 繰り返し不備、AIモデル別傾向、AI自己評価と独立レビューの評点差を分析し、改善提案とプロンプト追記文を生成
- 外部AI APIは任意。API不要の代替手段(プロンプト生成→任意のAIに貼り付け→回答を取り込み、自動ルールチェック)を標準装備
- JSON/CSV/Markdownのエクスポート、取り込み(追加のみ)、バックアップと復元(操作前の自動バックアップ付き)
- サンプルデータと実データを区別して表示・集計・削除
- 日本語UI、ライト/ダーク、PC・タブレット対応、検索・絞り込み・並べ替え・キーボード操作

## 動作環境

| 項目 | 要件 |
|---|---|
| Python | 3.9 以降(標準ライブラリのみで動作。追加インストール不要) |
| ブラウザ | Chrome / Edge / Firefox / Safari の最新版 |
| OS | Windows / macOS / Linux |
| 任意 | `anthropic` パッケージ(AI補助レビューを API で自動実行する場合のみ) |

## セットアップと起動

```sh
# macOS / Linux
./start.sh --open

# Windows(エクスプローラーから start.bat をダブルクリックでも可)
start.bat --open
```

ブラウザで http://127.0.0.1:8765/ を開きます。初回はダッシュボードの案内から「データ管理」→「サンプルを読み込む」で操作を確認できます。

主なオプション:

| オプション / 環境変数 | 内容 | 既定値 |
|---|---|---|
| `--port` / `AORC_PORT` | 待ち受けポート | 8765 |
| `--host` / `AORC_HOST` | 待ち受けアドレス(既定はこのPCのみ) | 127.0.0.1 |
| `--data-dir` / `AORC_DATA_DIR` | データ保存先 | `./data` |
| `--open` | 起動後にブラウザを開く | - |

## AI補助レビュー(任意)

API を使わなくても、成果物の「レビュー」タブ →「AI補助・AI自己評価」で生成したプロンプトを任意の AI チャットに貼り付け、回答(JSON)を取り込めます。

Anthropic API で自動実行する場合:

```sh
pip install -r requirements-optional.txt
ant auth login            # または環境変数 ANTHROPIC_API_KEY を設定
export AORC_AI_USE_PROFILE=1   # ant auth login のプロファイルを使う場合のみ
./start.sh
```

- 既定モデルは `claude-opus-5-5`(設定画面または `AORC_AI_MODEL` で変更可)。API 利用料金が発生します。
- APIキーは環境変数または SDK のプロファイルから読み込み、アプリの DB・エクスポート・ログには保存しません。
- 機密区分「機密」の成果物は、明示的な確認なしに外部 API へ送信しません。
- `AORC_AI_DISABLED=1` で API 機能を完全に無効化できます。

## コマンドライン

```sh
python3 -m aorc backup              # バックアップ作成
python3 -m aorc backups             # バックアップ一覧
python3 -m aorc restore <ファイル名>  # 復元(復元前の状態は自動バックアップ)
python3 -m aorc export out.json [--redact]   # エクスポート(既存ファイルは上書きしない)
python3 -m aorc import in.json [--as real|sample|keep]
```

## テスト

```sh
./run_tests.sh      # Windows は run_tests.bat
```

単体・API テスト(Python unittest)を実行し、Playwright が導入済みなら画面 E2E テストも実行します。結果は [docs/QUALITY_REPORT.md](docs/QUALITY_REPORT.md) を参照してください。

## ドキュメント

| 文書 | 内容 |
|---|---|
| [REQUIREMENTS.md](REQUIREMENTS.md) | 目的、機能要件、非機能要件、完成条件 |
| [ARCHITECTURE.md](ARCHITECTURE.md) | 技術選定の比較、構成、データモデル、API、セキュリティ設計 |
| [USER_GUIDE.md](USER_GUIDE.md) | 操作手順、運用の勧め、トラブル対応 |
| [CHANGELOG.md](CHANGELOG.md) | 変更履歴 |
| [docs/QUALITY_REPORT.md](docs/QUALITY_REPORT.md) | 品質検査報告書 |
| [docs/BACKLOG.md](docs/BACKLOG.md) | 今後の改善バックログ |

## ディレクトリ構成

```
ai-output-review-center/
├── aorc/                 アプリケーション本体(Python パッケージ)
│   ├── server.py         HTTP サーバーと API ルーティング
│   ├── services.py       業務ロジック(ワークフロー・完成判定)
│   ├── db.py             SQLite スキーマ
│   ├── diffing.py        差分計算
│   ├── rules.py          自動ルールチェック
│   ├── ai_assist.py      AI補助(プロンプト生成・回答解析・API呼び出し)
│   ├── analytics.py      不備分析・改善提案
│   ├── transfer.py       エクスポート・インポート・レポート
│   ├── backup.py         バックアップ・復元
│   └── static/           画面(HTML / CSS / JavaScript、ビルド不要)
├── sample_data/          サンプルデータ(架空)
├── scripts/              サンプル生成スクリプト
├── tests/                単体・API・E2E テスト
├── docs/                 品質検査報告書・バックログ・画面画像
└── data/                 実データ(自動作成、Git 管理対象外)
```

## データの扱い

- データはすべてローカルの SQLite ファイル(`data/aorc.db`)に保存し、外部送信は AI 補助の API 実行時のみです。
- `data/` は `.gitignore` 済みです。実データをリポジトリに含めないでください。
- 認証機能はありません。既定ではこの PC からのみ接続できます。`--host 0.0.0.0` 等で公開する場合は信頼できるネットワークに限定してください。
