# Personal Digital Research Library

ローカルPC上で動作する個人用電子図書館です。スキャナで電子化したサーチャブルPDFを登録し、
書誌管理・全文検索・読書記録・引用管理・AI調査用のMarkdown出力までを、インターネットに接続せずに行えます。

- 原本PDFは変更しません (読み取りのみ。OCRは別ファイルを作成)
- このPCの中だけで動きます (127.0.0.1 限定。外部公開・外部送信なし)
- 外部AI APIやAPIキーは不要です

## 主な機能

| 機能 | 概要 |
|---|---|
| フォルダ登録 | PDFのあるフォルダを登録してスキャン。追加・更新・移動・所在不明を自動検出 |
| 書誌管理 | タイトル・著者・ISBN (検証付き)・出版社・刊行年・分類・タグ |
| 全文検索 | SQLite FTS5 (trigram) による日本語の部分一致。AND・フレーズ・除外語、資料横断 |
| 該当ページを開く | 検索結果から本文表示、またはPDFを該当ページで表示 |
| 読書管理 | 読書状況・読書位置・日付・評価・読書メモ・重要箇所 |
| 引用管理 | 出典とページ番号を保持。論点別に整理し出典付きでコピー |
| 関連リンク | 資料間 (双方向表示) と URL / DOI / ファイルパス |
| AI用出力 | 書誌・メモ・重要箇所・引用・検索ヒットを参照キー `[D3 p.45]` 付きMarkdownに |
| 重複検出 | 内容のハッシュ一致、ISBN・タイトル一致の候補 |
| OCR | テキストのないPDFを識別し、選んでOCR (任意導入) |
| バックアップ | ZIPで保存・検査・復元 (復元前に自動バックアップ)、目録CSV/JSON出力 |

## 動作環境

- Python 3.10 以上 (Windows / macOS / Linux)
- 必須ライブラリ: `pypdf` のみ
- 任意 (OCR): Tesseract 本体 + 日本語データ、`ocrmypdf` (または `pypdfium2`)
- ブラウザ: Chrome / Edge / Firefox / Safari の最新版

## セットアップと起動

### Windows

```bat
scripts\setup.bat            :: 初回のみ (OCRも使う場合: scripts\setup.bat --with-ocr)
scripts\start.bat            :: 起動 → ブラウザで http://127.0.0.1:8765/ が開く
scripts\start-demo.bat       :: サンプルで試す (実データとは別の demo-data を使用、ポート8766)
```

### macOS / Linux

```bash
scripts/setup.sh             # 初回のみ (OCRも使う場合: scripts/setup.sh --with-ocr)
scripts/start.sh             # 起動
scripts/start-demo.sh        # サンプルで試す
```

終了はコンソールで `Ctrl+C` です。データは `data/` (デモは `demo-data/`) に保存されます。

### 最初の操作

1. 左メニュー「取込・フォルダ」で、PDFを保存しているフォルダのパスを貼り付けて「登録してスキャン」。
2. 上部の検索欄 (`/` キー) で検索し、結果の「本文」または「PDF」で該当ページを開く。
3. 本文で文章を選択し「選択範囲を引用」で出典付きの引用を登録。

詳しくは [USER_GUIDE.md](USER_GUIDE.md) を参照してください。

## コマンドライン

```bash
python -m pdrl serve [--port 8765] [--no-browser]
python -m pdrl add-folder "D:\Scans\Books"
python -m pdrl scan
python -m pdrl search 保存則 エネルギー
python -m pdrl ocr 12
python -m pdrl export-context --docs 3,5 --query 保存則 --out context.md
python -m pdrl backup --note "取込前"
python -m pdrl restore pdrl-backup-20261217-120000.zip
python -m pdrl load-samples | remove-samples | check
# 共通オプション: --data-dir <フォルダ>
```

## テスト

```bash
scripts/setup.sh --dev
scripts/test.sh                       # 自動テスト (pytest) 71件
node tests/e2e/ui_smoke.js            # 画面スモークテスト (任意、Playwright必要)
```

結果は [QA_REPORT.md](QA_REPORT.md) に記載しています。

## ドキュメント

| ファイル | 内容 |
|---|---|
| [REQUIREMENTS.md](REQUIREMENTS.md) | 目的・機能要件・非機能要件・完成条件 |
| [ARCHITECTURE.md](ARCHITECTURE.md) | 技術選定の比較、構成、データモデル、安全設計 |
| [USER_GUIDE.md](USER_GUIDE.md) | 利用者向け操作説明 |
| [QA_REPORT.md](QA_REPORT.md) | 品質検査報告書 |
| [BACKLOG.md](BACKLOG.md) | 今後の改善バックログ |
| [CHANGELOG.md](CHANGELOG.md) | 変更履歴 |

## 著作権と取り扱い

スキャンした書籍は私的利用の範囲で扱ってください。本アプリはこのPC外へ配信しない設計ですが、
出力したMarkdownやバックアップには本文の抜粋が含まれます。公開・再配布はせず、AIサービスへ入力する場合は
そのサービスのデータ取扱いを確認してください。同梱のサンプルPDFは本アプリ用に作成した架空の資料です
(ISBNは書式のみ正しい架空番号)。
