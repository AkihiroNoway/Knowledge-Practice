# CS Visual Laboratory

コンピュータサイエンスの原理を、入力条件を変えながら「処理過程・内部状態・計算結果」の変化として観察する学習用シミュレーター集です。企業研修・職業訓練・自習の教材として使えます。

- インストール不要・サーバー不要: `index.html` をブラウザで開くだけで動作します(インターネット接続不要)。
- 外部ライブラリ・外部 API・AI API を使用しません。データはブラウザ内(localStorage)にのみ保存し、外部へ送信しません。
- 各シミュレーターに 定義・原理・具体例・確認問題 を収録。
- 再生・一時停止・1ステップ・1つ戻る・リセット・最後へ・任意位置へのシーク。
- 可視化の結果を、独立した参照実装と実行のたびに照合して「検証」欄に表示します。

## 実装状況(v0.1.0)

| No. | シミュレーター | 状態 |
|---:|---|---|
| 1 | 2進数・10進数・16進数の変換 | 実装済み |
| 2 | ビット演算 | 実装済み |
| 3 | 論理回路 | 実装予定 |
| 4 | ソートアルゴリズム(6方式) | 実装済み(重点) |
| 5 | 探索アルゴリズム(線形・二分) | 実装済み(重点) |
| 6 | スタック・キュー(リングバッファ含む) | 実装済み |
| 7 | 木構造・グラフ | 実装予定 |
| 8 | 有限オートマトン | 実装予定 |
| 9 | 待ち行列理論 | 実装予定 |
| 10 | IPアドレス・サブネット | 実装済み(重点) |
| 11 | ネットワーク上のパケット転送 | 実装済み(重点) |
| 12 | SQL・テーブル結合 | 実装済み(重点) |
| 13 | データベース正規化 | 実装予定 |
| 14 | トランザクション | 実装予定 |
| 15 | CPUスケジューリング | 実装済み |
| 16 | メモリ管理(ページ置換) | 実装済み |

実装予定の6分野は一覧・検索に表示され、概要のみ閲覧できます。計画は [BACKLOG.md](BACKLOG.md) を参照してください。

## 起動方法

| 方法 | 手順 |
|---|---|
| 直接開く(推奨) | `index.html` をダブルクリック、またはブラウザにドラッグ&ドロップ |
| 起動スクリプト | Windows: `scripts\start.bat` / macOS・Linux: `sh scripts/start.sh` |
| ローカルサーバー(任意) | `node scripts/serve.js` → http://127.0.0.1:8080/ |

対応ブラウザ: Chrome / Edge / Firefox / Safari の最新版。PC とタブレット(横幅 768px 以上)を想定。

## テスト

```sh
sh scripts/test.sh            # すべて(環境にないものは「未実行」と表示して省略)
node --test tests/unit/*.test.js          # 単体テスト(Node.js 18 以上)
python3 tests/oracle/sqlite_oracle.py 600 # SQL を SQLite と照合(Python 3 + SQLite 3.39 以上)
node --test tests/e2e/*.test.js           # 画面の自動検査(Playwright + Chromium)
```

結果は [docs/QUALITY_REPORT.md](docs/QUALITY_REPORT.md) にまとめています。

## ドキュメント

| 文書 | 内容 |
|---|---|
| [REQUIREMENTS.md](REQUIREMENTS.md) | 目的・機能要件・非機能要件・完成条件 |
| [ARCHITECTURE.md](ARCHITECTURE.md) | 技術選定、構成、データモデル、画面設計、シミュレーターの追加方法 |
| [USER_GUIDE.md](USER_GUIDE.md) | 利用者・講師向けの操作説明、研修での使い方 |
| [CHANGELOG.md](CHANGELOG.md) | 変更履歴 |
| [BACKLOG.md](BACKLOG.md) | 今後の改善バックログ |
| [docs/QUALITY_REPORT.md](docs/QUALITY_REPORT.md) | 品質検査報告書 |
| [samples/README.md](samples/README.md) | サンプルデータ |

## ディレクトリ構成

```
cs-visual-lab/
├── index.html            画面(起動ファイル)
├── css/app.css           スタイル(ライト/ダーク)
├── js/core/              共通基盤(登録簿、再生制御、保存、ユーティリティ)
├── js/logic/             計算ロジック(DOM 非依存、Node.js でテスト可能)
├── js/sims/              各シミュレーターの画面定義・解説・確認問題
├── js/app.js             画面遷移・入力フォーム・データ管理
├── tests/unit/           単体テスト(node:test)
├── tests/oracle/         SQLite との照合テスト
├── tests/e2e/            画面の自動検査(Playwright)
├── samples/              サンプルデータ(インポート用)
├── scripts/              起動・テストスクリプト
└── docs/                 品質検査報告書
```
