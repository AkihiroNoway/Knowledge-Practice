# AI Skills & Agent Manager

ChatGPT・Claude・GitHub Copilot 向けのスキル、エージェント、カスタム指示、再利用可能なプロンプトを、ローカルで制作・管理・検証するアプリケーションです。

![ファイル編集画面](docs/screenshots/01_files_pc.png)

## 特長

- 原本を壊さない版管理: 取り込んだ内容は版1(原本)として保持。変更は下書き → 変更理由つきで確定し、差分を自動記録。
- 安全なZIP取込: 展開せずに検査し、パストラバーサル・シンボリックリンク・ZIP爆弾などを拒否。
- 検査: 必須ファイル、フロントマター、リンク切れ・参照切れ、冗長な記述、秘密情報、プラットフォーム別ルール。
- テスト: 6分類(正常系・境界条件・異常系・指示の競合・不足情報・意図しない動作)のシナリオ、結果記録、回帰検査。
- 出力: Agent Skills 標準 / Claude / ChatGPT・Codex / GitHub Copilot(スキル・指示・プロンプト・エージェント)/ AGENTS.md / GPT手動設定用。
- 仕様は設定ファイルに分離し、公式文書の URL と確認日を記録。未確認の互換性は保証しません。
- 外部AI API不使用、外部ライブラリ不使用、データはローカルのみ。

## 必要環境

- Python 3.10 以上(標準ライブラリのみ。`pip install` は不要)
- モダンブラウザ(Chrome / Edge / Firefox / Safari)

## クイックスタート

```bash
# macOS / Linux
./scripts/start.sh --with-samples --open
# Windows
scripts\start.bat --with-samples --open
```

ブラウザで `http://localhost:8765/` が開きます。使い方は [USER_GUIDE.md](USER_GUIDE.md) を参照してください。

## テスト

```bash
./scripts/test.sh          # 単体・結合テスト(97件)
./scripts/test.sh --e2e    # 画面のE2E確認も実行(Node.js と Playwright が必要)
```

## フォルダ構成

```
ai-skills-agent-manager/
├── run.py                 起動エントリポイント
├── aisam/                 アプリ本体(Python)
├── web/                   画面(HTML/CSS/JS)
├── config/platforms/      プラットフォーム仕様(根拠・確認日つき)
├── samples/               サンプルデータ(サンプルとして登録される)
├── tests/                 単体・結合テスト、e2e/ 画面テスト
├── scripts/               起動・テストスクリプト
├── docs/                  品質検査報告書、改善バックログ、画面写真
└── data/                  実行時データ(自動作成、Git管理外)
```

## ドキュメント

| 文書 | 内容 |
|---|---|
| [REQUIREMENTS.md](REQUIREMENTS.md) | 目的、機能・非機能要件、完成条件 |
| [ARCHITECTURE.md](ARCHITECTURE.md) | 技術選定、構成、データモデル、設計判断 |
| [USER_GUIDE.md](USER_GUIDE.md) | 操作方法 |
| [CHANGELOG.md](CHANGELOG.md) | 変更履歴 |
| [docs/QUALITY_REPORT.md](docs/QUALITY_REPORT.md) | 品質検査報告書 |
| [docs/BACKLOG.md](docs/BACKLOG.md) | 今後の改善バックログ |

## セキュリティ上の注意

- 既定で 127.0.0.1 のみで待ち受けます。認証機能はないため、`--host` で外部に公開しないでください。
- APIキーは保存しません。パッケージ内のAPIキーらしき文字列は検査でエラーになります。
