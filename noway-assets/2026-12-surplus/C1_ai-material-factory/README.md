# AI教材制作工場 MVP (C1)

Markdown の教材原稿から、NoWay 規約に沿った PPTX(スライド)と DOCX(受講者テキスト)を生成し、
構造検査 → 自動修正 → 再検査 → LibreOffice による描画検査 → レポート(Markdown / JSON)までをコマンド1つで行います。

## 1. すぐ使う

```bash
pip install python-pptx python-docx lxml pillow pymupdf   # LibreOffice(soffice)は描画検査に必要
make all            # テスト(ログを logs/ に保存)+ サンプル原稿のビルド
# または
python factory.py build samples/git_basics.md --out out/git_basics
```

出力(`--out` 配下。ファイル名は `YYYYMMDD_<ID>_<原稿名>`):

| ファイル | 内容 |
|---|---|
| `..._<原稿名>.pptx` | スライド(修正があった場合は修正後。修正前は `_修正前.pptx`) |
| `..._受講者テキスト.docx` | 受講者テキスト(講師ノートは含まない。`--with-notes` で講師用) |
| `..._QAレポート.md / .json` | 検査頁数・発見数・修正数・残存・未検査項目・互換性の注記 |
| `render/*.pdf`, `render/*_一覧.png` | LibreOffice の PDF と全頁の一覧画像(検出がある頁は赤枠) |

## 2. コマンド

| コマンド | 用途 |
|---|---|
| `python factory.py build 原稿.md [--out DIR] [--id C1] [--date YYYYMMDD] [--no-render] [--with-notes]` | 生成から報告まで一括 |
| `python factory.py audit 既存.pptx [--fix 修正版.pptx] [--render DIR] [--md R.md] [--json R.json]` | 既存PPTXの検査・修正(元ファイルは変更しない) |
| `python factory.py parse 原稿.md` | 原稿の解析結果(JSON)と書式エラーの確認 |
| `python mfactory/ooxml_audit.py deck.pptx [--fix out.pptx]` | 構造検査の単独実行(依存は lxml のみ) |
| `python mfactory/docx_audit.py text.docx` | DOCX構造検査の単独実行(依存は lxml のみ) |

終了コード: 0 = 構造エラーなし、1 = 構造エラーが残存、2 = 原稿エラーで生成中止。
描画検査の検出は終了コードではなく、レポートの判定欄(「要確認」)で示します。

## 3. 構成

```text
factory.py               CLI(build / audit / parse)
mfactory/
  style.py               規約の定数(色・書体・寸法・文字サイズ)
  model.py               中間データ: Deck → Chapter → Slide → Block
  md_parser.py           Markdown 原稿の解析と書式検査
  pptx_builder.py        PPTX 生成(ネイティブ要素のみ、テーマ清浄化、p:style 削除)
  docx_builder.py        DOCX 生成(スタイルで書体・改ページ・間隔を管理)
  ooxml_audit.py         PPTX 構造検査・自動修正(独立実行可)
  docx_audit.py          DOCX 構造検査(独立実行可)
  render_check.py        LibreOffice → PDF → PNG、はみ出し・重なり検出、一覧画像
  report.py              レポート(Markdown / JSON)
config/fonts.conf        描画検査用の代替フォント指定(Meiryo UI → IPA Pゴシック 等)
docs/manuscript_spec.md  原稿の書式仕様書
samples/git_basics.md    サンプル原稿(Git入門、本文8枚+表紙・目次・章扉)
tests/                   pytest(fixtures/make_violations.py は違反仕込みPPTXの生成器)
deliverables/            サンプルと違反サンプルの実行結果一式
logs/                    テスト実行ログ
```

## 4. 構造検査の考え方(ooxml_audit.py)

- PPTX を ZIP として開き、rels を辿って slide → slideLayout → slideMaster → theme を解決します。XML は lxml で名前空間を解決して解析します。
- 実効(実際に描画される)かどうかで判定します。図形の spPr の直接指定、`p:style` の fillRef / lnRef / effectRef → テーマ fmtScheme、プレースホルダー → レイアウト → マスターの継承、grpFill → 親グループ、背景(スライド → レイアウト → マスター、bgRef の色)、レイアウト・マスター上で描画される図形(showMasterSp を考慮)を辿ります。
- どこからも参照されないテーマ定義・未使用レイアウト・継承されないプレースホルダーは info(実効なし)として報告し、エラーにしません。
- 対象: 角丸系 prstGeom(roundRect, round1Rect, round2SameRect, round2DiagRect, snipRoundRect, wedgeRoundRectCallout, flowChartAlternateProcess, flowChartTerminator)、gradFill(塗り・線・文字・表セル・背景・グラフ)、outerShdw / innerShdw / prstShdw / glow / reflection / softEdge / blur(effectLst・effectDag)、scene3d / sp3d / bevel、cell3D、3Dグラフ、グループ内部、表、グラフ、SmartArt の描画キャッシュ、背景色、書体、10pt未満、16:9、頁番号、スライド外、文字図形の重なり、アニメーション、外部リンク。
- 自動修正(`--fix`、別名で出力): 角丸 → 直角(位置・寸法・文字を保持し、角丸で狭まっていた文字領域の分を内側余白に加算)、継承された角丸はスライド側で直角を明示、グラデーション → 最初の色で単色化、禁止効果の削除、継承効果は effectRef を 0 にして空の effectLst を明示、3D の削除、背景はスライド側で白を明示。テーマ・未使用レイアウト・継承元は変更しません(テンプレート保護)。
- 自動修正しないもの: 3Dグラフ(2D化は手作業)、カスタムジオメトリ、吹き出し・リボン等の装飾図形(意味の確認が必要)、表スタイル由来の装飾、書体。

## 5. 制約と注意(必ず読む)

- 描画検査は LibreOffice のみで行っています。PowerPoint・Word 本体での表示・互換性は未保証です。
- Meiryo UI と Cascadia Code が無い環境では `config/fonts.conf` の代替フォントで描画するため、実機では字幅・改行位置が変わります。生成時の文字量の見積りも近似です。
- はみ出し検出は「PDF上の文字が、所属する図形の枠を越えるか、どの枠にも入らないか」で判定します。色・コントラスト・見た目の釣り合いは一覧画像での目視が必要です。
- 角丸の文字領域の補正は近似式です。吹き出しを直角にすると指示先(しっぽ)が失われます。
- 教育内容の正確性・到達目標との対応はこのツールの対象外です。サンプル原稿の内容も講師による確認が必要です。

## 6. テスト

```bash
make test     # python -m pytest -q tests を実行し logs/ にログを保存
```

`tests/fixtures/make_violations.py` が、角丸・直接の影・p:style 経由で継承される影とグラデーション・文字の光彩・3D・グループ内部・表・背景・レイアウトから継承される効果と背景・グラフ・未使用レイアウトを仕込んだPPTXを作り、検出・修正・再検査・描画を確かめます。
