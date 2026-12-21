# Book Scan Quality Inspector(bsqi)

書籍をスキャンして作った PDF(CZUR ET MAX などのブックスキャナ出力を想定)の品質を検査し、問題ページを
サムネイル一覧で強調表示するツールです。原本には一切手を加えず、並べ替え・回転・差し替え・サイズ統一を
施した新しい PDF と、修正履歴・検査報告書を出力します。

## できること

| 検査項目 | 方法 | 判定の例 |
|---|---|---|
| ページ数 | 総数・奇数判定・想定ページ数との照合 | `--expected-pages` と不一致なら確定 |
| ページサイズの不統一 | 多数派サイズとの差 | 3mm 超で確定。約2倍幅は見開き・折込として要確認 |
| 縦横方向の不整合 | 表示上の縦横・回転属性 + OCR による天地判定 | 横向き・天地逆を確定、回転角も提案 |
| 白紙・類似・重複ページ | 印字率 / dHash → テキスト一致度・画像相関 | 重複は確定、類似は要確認 |
| ページ番号の連続性・順序 | テキスト層または Tesseract でノンブルを読み、近傍との多数決で採用 | 欠落・入れ替え・誤挿入を確定、重複番号・再開は要確認 |
| OCR テキストの有無・極端に少ないページ | テキスト層の文字数と印字量の比較 | 0 文字は確定、少ないページは要確認 |
| 画像解像度 | 埋め込み画像の画素数 ÷ 表示寸法 | 300dpi 未満で確定 |
| 余白・傾き・大きな黒い領域 | 内容の外接矩形 / 投影プロファイル法 / 暗部の連結成分 | 2° 以上の傾きは確定、余白・黒領域は要確認 |

扉・目次・章間の白紙のように意図的な構成と区別できない事象は、次の 3 区分で報告します。

| 区分 | 意味 | 例 |
|---|---|---|
| 確定 | 計測値や複数の根拠から不備と言えるもの。修正・再スキャンが必要 | ノンブル p.19 → p.21(p.20 欠落)、同一ページの重複 |
| 要確認 | 意図的な構成と区別できないもの。目視で判断 | 位置づけ不明の白紙、余白の大きなずれ、端部の黒い影 |
| 参考 | 書籍の構成として想定される事象 | 扉裏・章末の白紙(ノンブルと整合)、章扉の文字数の少なさ |

## 導入

Python 3.10 以上と、ノンブル読み取り・天地判定用の Tesseract OCR(日本語データ含む)を使います。
Tesseract がなくても動きますが、その場合はテキスト層にないノンブルの読み取りと天地判定を省略します。

```bash
cd book-scan-quality-inspector
python -m venv .venv
# Windows: .venv\Scripts\activate   macOS/Linux: source .venv/bin/activate
pip install -e .
```

Tesseract の入れ方:

- Windows: UB Mannheim 版インストーラ(https://github.com/UB-Mannheim/tesseract/wiki)を使い、追加言語で Japanese を選択。
  PATH に入れない場合は環境変数 `BSQI_TESSERACT` に `C:\Program Files\Tesseract-OCR\tesseract.exe` を設定します。
- macOS: `brew install tesseract tesseract-lang`
- Ubuntu: `sudo apt install tesseract-ocr tesseract-ocr-jpn`

## 使い方(基本の流れ)

```bash
# 1. 検査(原本は読み取りのみ)
bsqi inspect book.pdf                      # → book_inspection/ に報告書一式
bsqi inspect book.pdf --expected-pages 256 # 奥付などから分かる総ページ数と照合

# 2. book_inspection/report.html をブラウザで開いて確認
#    ・ページ一覧: 実線枠=確定、破線枠=要確認。クリックで拡大と計測値
#    ・修正(編集プラン)タブ: 提案の一括適用、ドラッグで並べ替え、回転、削除、
#      再スキャンPDFでの差し替え・挿入、サイズ統一 → 「編集プランを保存」

# 3. 編集プランを適用して新しい PDF を作る(再検査つき)
bsqi apply book_plan.json -o book_fixed.pdf --reinspect
```

HTML を使わずにコマンドだけで編集プランを作ることもできます(作業の再現・自動化向け)。

```bash
# 確定した提案(順序修正・重複削除・回転)を適用し、サイズを多数派に統一
bsqi plan --pdf book.pdf --suggest book_inspection/inspection.json --unify-size majority -o plan.json

# 個別操作(位置はその時点の並びで 1 始まり。指定順に適用)
#   --replace 23=rescan.pdf:1  位置 23 を rescan.pdf の 1 ページ目で差し替え
#   --insert 40=rescan.pdf:2   位置 40 の後ろに挿入(0 で先頭)
bsqi plan --base plan.json -o plan.json \
  --replace 23=rescan.pdf:1 --insert 40=rescan.pdf:2 \
  --move 12:15 --rotate 30:180 --delete 7 \
  --reason "p.20 再スキャン分を反映"
bsqi apply plan.json -o book_fixed.pdf
```

## 出力物

| ファイル | 内容 |
|---|---|
| `<名前>_inspection/report.html` | サムネイル一覧(問題ページを強調)、指摘事項、ノンブル解析、編集プラン作成 |
| `<名前>_inspection/report.md` | 検査報告書(概要・判定サマリ・確定/要確認/参考の一覧・判定基準・限界) |
| `<名前>_inspection/issues.csv` | 指摘事項一覧(Excel で開ける UTF-8 BOM 付き) |
| `<名前>_inspection/inspection.json` | 全ページの計測値と判定結果(再利用・集計用) |
| `<出力>.pdf` | 修正済み PDF(原本は変更しない。しおりは新しいページ位置に付け替え) |
| `<出力>.history.md` / `.history.json` | 修正履歴(原本の SHA-256 保全確認、変更内容、操作ログ、ページ対応表) |
| `bsqi_history.jsonl` | 出力フォルダ内の累積ログ(1 行 1 回の出力) |

## 動作確認用サンプル

```bash
bsqi sample -o sample/sample_book.pdf   # 12 種類の不備を仕込んだ 44 ページの PDF
bsqi inspect sample/sample_book.pdf
pip install -e ".[test]" && pytest -q
```

開発環境(4 コア)では 44 ページの検査が約 12 秒、仕込んだ不備 12 件すべてを検出し、
確定提案の適用後の再検査で、順序・重複・向き・サイズの不備が解消されることを確認しています(欠落・低解像度などは再スキャンが必要なため残ります)。

## しきい値の調整

`bsqi inspect book.pdf --config my.json` で上書きできます。項目と既定値は `bsqi/config.py`、
判定方法の詳細は [docs/検査仕様.md](docs/検査仕様.md) を参照してください。

```json
{ "min_dpi": 400, "size_tolerance_mm": 2.0, "skew_confirm_deg": 1.5 }
```

## 限界

- 欠落・順序の判定はノンブルの検出に依存します。ノンブルが上下端以外にある、漢数字、装飾書体などでは検出率が下がり、判定は要確認に寄ります(報告書に検出率を表示)。
- 意図的に省いた白紙ページも欠落として検出されます。
- 天地判定は OCR 認識スコアの比較です。縦書きの本では正常ページの結果を基準角度として相対判定しますが、図版のみのページは判定できません。
- 傾き・余白・黒い領域は画像処理による推定で、写真や図版の多いページでは誤検出があります。
- OCR テキストの正確さ(誤認識率)は評価しません。
