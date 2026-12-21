# QAレポート samples/git_basics.md

- 生成日時: 2026-12-16T12:56:52  ツール: AI教材制作工場 v0.1.0
- 判定: 機械検査は合格(目視・内容レビューは別途必要)
- 互換性: 描画検査は LibreOffice による PDF 化のみで行った。PowerPoint・Word 本体での表示・互換性は未保証。Meiryo UI / Cascadia Code が無い環境では代替フォント(config/fonts.conf)で描画しており、実機では字幅・改行位置・行の高さが変わる可能性がある。

## 1. 概要

| 項目 | 値 |
|---|---:|
| PPTX 構造検査スライド数 | 12 |
| PPTX 描画検査頁数 | 12 |
| DOCX 構造検査段落数 | 113 |
| DOCX 描画検査頁数 | 5 |
| 発見数(警告以上) | 0 |
| 内訳: 原稿 | 0 |
| 内訳: 生成時の見積り | 0 |
| 内訳: PPTX構造(修正前) | 0 |
| 内訳: 描画検査 | 0 |
| 内訳: DOCX構造 | 0 |
| 自動修正数 | 0 |
| 残存(警告以上) | 0 |

件数の定義: 発見数は警告以上の検出件数(参考 info は含まない)。自動修正数は修正操作の件数で、1つの検出に複数の操作が対応することがある。残存は修正後の構造検査・描画検査・DOCX検査・原稿と生成時の指摘の合計。終了コードは構造エラーが残ったときだけ1になり、描画検査の検出は判定欄の「要確認」で示す。

## 2. 成果物

- pptx: deliverables/sample_git_basics/20261216_C1_git_basics.pptx
- docx: deliverables/sample_git_basics/20261216_C1_git_basics_受講者テキスト.docx
- pptx_pdf: deliverables/sample_git_basics/render/20261216_C1_git_basics.pdf
- pptx_contact_sheet: deliverables/sample_git_basics/render/20261216_C1_git_basics_一覧.png
- docx_pdf: deliverables/sample_git_basics/render/20261216_C1_git_basics_受講者テキスト.pdf
- docx_contact_sheet: deliverables/sample_git_basics/render/20261216_C1_git_basics_受講者テキスト_一覧.png
- report_md: deliverables/sample_git_basics/20261216_C1_git_basics_QAレポート.md
- report_json: deliverables/sample_git_basics/20261216_C1_git_basics_QAレポート.json

## 3. 原稿・生成時の指摘

指摘なし

## 4. PPTX 構造検査

- 修正前: エラー 0 / 警告 0 / 参考(実効なし) 0
- 自動修正: 0 件
- 修正後: エラー 0 / 警告 0 / 参考(実効なし) 0


## 5. 描画検査(LibreOffice)

- PPTX: 12 頁を PNG 化、検出 0 件、一覧画像 deliverables/sample_git_basics/render/20261216_C1_git_basics_一覧.png
- DOCX: 5 頁を PNG 化、検出 0 件、一覧画像 deliverables/sample_git_basics/render/20261216_C1_git_basics_受講者テキスト_一覧.png
  - 章見出しの開始頁: 第1章  Gitの全体像 = p.2, 第2章  共有と協働 = p.4

## 6. DOCX 構造検査

- 段落 113 / 章見出し 2 / コード段落 6 / 練習問題・解説見出し 6 / 空段落 0
- エラー 0 / 警告 0

## 7. 未検査項目(機械検査の対象外)

- PowerPoint / Word 本体での描画(LibreOffice の描画のみで確認)
- Meiryo UI・Cascadia Code での実際の字幅・改行(代替フォントで描画)
- 教育内容の正確性・到達目標との対応・演習の難易度(人によるレビューが必要)
- マスターの txStyles・lstStyle 経由で継承される文字属性(直接指定とテーマ書体のみ検査)
- SmartArt の内部構造(描画キャッシュの図形のみ検査)、埋め込み画像の中身
- 色のみで区別していないか、コントラストなどの視覚的な可読性(コンタクトシートで目視)

## 8. 実行環境

- python: 3.13.18
- python_pptx: 1.0.2
- python_docx: 1.2.0
- lxml: 6.1.3.0
- libreoffice: LibreOffice 24.2.7.2 420(Build:2)
- pymupdf: 2.2
- Meiryo UI の描画時代替: IPAPGothic,IPA Pゴシック,䥐䅐䝯瑨楣
- Cascadia Code の描画時代替: DejaVu Sans Mono
