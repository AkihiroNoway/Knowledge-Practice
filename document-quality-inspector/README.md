# Document Quality Inspector(DQI)

PowerPoint・Word・Excel 教材の品質検査を自動化するローカルアプリケーションです。
Office ファイルを OOXML(ZIP + XML)として構造解析し、利用者が編集できる YAML ルールに基づいて、検出箇所・重大度・検出根拠・修正案を報告します。自動修正はプレビューと承認を経て、原本とは別のファイルに出力します。

- 構造検査:XML を名前空間解決して解析し、テーマ・マスター・レイアウト・スタイルの継承を解決した「実効値」で判定
- 視覚検査:LibreOffice で描画(PDF・画像化)した結果を解析。構造検査とは結果を区別して表示
- レポート:Markdown / HTML / Excel / JSON
- 画面:日本語のローカル Web UI(検索・フィルター・並べ替え・キーボード操作・ライト/ダーク)と CLI
- 外部 AI API・外部サービスは使用しません。データはすべてこの PC 内に保存されます

## 動作環境

| 項目 | 内容 |
|---|---|
| Python | 3.10 以上(3.13 で動作確認) |
| ライブラリ | lxml、PyYAML、openpyxl、Pillow(requirements.txt) |
| 任意 | LibreOffice(描画検査)、poppler-utils(pdftoppm・pdffonts・pdftotext。描画画像化・書体確認) |
| OS | Windows / macOS / Linux(Linux で動作確認。Windows 用スクリプトは未実機検証) |

LibreOffice がない環境でも構造検査はすべて動作し、描画検査は「未実施(理由)」としてレポートに記録されます。

## セットアップと起動

Windows

```bat
scripts\setup.bat
scripts\start.bat
```

macOS / Linux

```bash
bash scripts/setup.sh          # 開発・テスト用は --dev
bash scripts/start.sh
```

ブラウザで http://127.0.0.1:8765/ が開きます(127.0.0.1 のみで待ち受け)。

## CLI の例

```bash
dqi inspect 教材フォルダ/ --out reports --fail-on error     # フォルダ一括検査(終了コードで合否)
dqi inspect 第1章.pptx --rules my_rules.yaml --no-visual    # 構造検査のみ
dqi fix 第1章.pptx                                          # 自動修正のプレビュー(ファイルは作らない)
dqi fix 第1章.pptx --apply --only 1a2b3c4d5e                # 承認した項目だけ別ファイルに出力
dqi rules validate my_rules.yaml                            # ルールの検証
dqi rules checks -v                                         # 利用できる検査処理とパラメータ
dqi backup / dqi restore backup.zip                         # バックアップと復元
```

インストールせずに使う場合は `python -m dqi ...` で同じ操作ができます。

## ドキュメント

| 文書 | 内容 |
|---|---|
| [REQUIREMENTS.md](REQUIREMENTS.md) | 目的・機能要件・非機能要件・完成条件 |
| [ARCHITECTURE.md](ARCHITECTURE.md) | 技術選定の比較、構成、データモデル、画面設計 |
| [USER_GUIDE.md](USER_GUIDE.md) | 利用手順、ルールの書き方、自動修正、バックアップ |
| [CHANGELOG.md](CHANGELOG.md) | 変更履歴 |
| [BACKLOG.md](BACKLOG.md) | 今後の改善バックログ |
| [docs/QA_REPORT.md](docs/QA_REPORT.md) | 品質検査報告書(テスト結果・検証範囲・残存リスク) |

## フォルダ構成

```
dqi/            アプリ本体(ooxml・各形式モデル・checks・fixer・report・storage・server・cli・web)
rules/          検査ルール(default.yaml = NoWay 教材制作標準)
samples/        サンプルデータ(SAMPLE_*、すべて架空)
scripts/        セットアップ・起動・テスト・サンプル生成
tests/          テストコード(pytest)
docs/           品質検査報告書
dqi-data/       実行時に作成される保存領域(Git 管理外)
```

## サンプルデータと実データ

`samples/` のファイルは名前が `SAMPLE_` で始まる架空データです。検査履歴では「サンプル」バッジで実データと区別されます。実データの検査結果・原本の控えは `dqi-data/` に保存され、`.gitignore` によりリポジトリには含まれません。
