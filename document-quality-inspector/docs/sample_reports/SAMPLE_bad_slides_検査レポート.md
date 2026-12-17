# 品質検査レポート:SAMPLE_bad_slides.pptx

- 判定:不合格(エラー 28 / 警告 13 / 情報 3)
- 検査日時:2026-12-17T08:15:44
- 種別:pptx/サイズ 32,930 バイト/SHA-256 dc28e56d9b034ff1…
- ルールセット:NoWay教材制作標準(v1.0)/実行ルール 23 件
- データ区分:サンプル
- 検出:46 件(要対応 44 / 例外適用 2 / 自動修正可 26)
- 検査方法別:構造検査 41 件/視覚検査 3 件
- 描画検査:実施(LibreOffice 24.2.7.2 420(Build:2)、4 頁、1.5 秒)

## 文書の概要

| 項目 | 値 |
|---|---|
| スライド数 | 4 |
| レイアウト数 | 11 |
| マスター数 | 1 |
| スライドサイズ(EMU) | 12192000×6858000 |

## ルール別集計

| ルールID | 区分 | 件数(要対応) | 名称 |
|---|---|---:|---|
| PPT-FONT-001 | 必須 | 12 | 書体 Meiryo UI(コードは Cascadia Code 等) |
| PPT-EFFECT-001 | 禁止 | 7 | 禁止効果(影・光彩・反射・ぼかし・グラデーション・3D・模様) |
| PPT-FONT-002 | 必須 | 4 | テーマフォント Meiryo UI(継承元) |
| PPT-FSIZE-001 | 必須 | 3 | 文字サイズ(下限10pt・題26～40pt・本文14pt以上・表12pt以上) |
| PPT-NUM-001 | 推奨 | 3 | スライド番号(右下) |
| PPT-SHAPE-001 | 禁止 | 2 | 禁止図形(角丸・吹き出し・リボン・波形等) |
| PPT-TABLE-001 | 推奨 | 2 | 表の可読性(行数・列数・セル文字量・見出し行) |
| PPT-VIS-001 | 禁止 | 2 | 【視覚】描画上のはみ出し・文字切れ |
| PPT-ANIM-001 | 禁止 | 1 | アニメーション・画面切替なし |
| PPT-COLOR-001 | 推奨 | 1 | 規定配色(白黒灰・濃紺主体、アクセント1色) |
| PPT-EFFECT-002 | 推奨 | 1 | 不要な透明度 |
| PPT-INH-001 | 推奨 | 1 | マスター・レイアウト・テーマの継承 |
| PPT-LAYOUT-001 | 禁止 | 1 | スライド外へのはみ出し |
| PPT-LAYOUT-002 | 推奨 | 1 | 余白(左右上下 4%) |
| PPT-LAYOUT-003 | 禁止 | 1 | 図形・文字の重なり |
| PPT-TEXT-001 | 禁止 | 1 | 文字切れ・自動縮小(推定) |
| PPT-VIS-003 | 推奨 | 1 | 【視覚】描画時の代替書体 |

## 構造検査の結果(43 件)

| # | 重大度 | 区分 | 状態 | ルール | 検出箇所 | 内容 | 検出根拠 | 修正案 |
|---:|---|---|---|---|---|---|---|---|
| 1 | エラー | 必須 | 要対応 | PPT-FONT-002 | テーマ | テーマの見出し(英数字)フォントが「Calibri」です(全スライドへ継承されます) | ppt/theme/theme1.xml a:fontScheme major_latin=Calibri(マスター ppt/slideMasters/slideMaster1.xml) | デザイン>バリエーション>フォントで「Meiryo UI」を指定してください(自動修正可) |
| 2 | エラー | 必須 | 要対応 | PPT-FONT-002 | テーマ | テーマの見出し(日本語)フォントが「ＭＳ Ｐゴシック」です(全スライドへ継承されます) | ppt/theme/theme1.xml a:fontScheme major_ea=ＭＳ Ｐゴシック(マスター ppt/slideMasters/slideMaster1.xml) | デザイン>バリエーション>フォントで「Meiryo UI」を指定してください(自動修正可) |
| 3 | エラー | 必須 | 要対応 | PPT-FONT-002 | テーマ | テーマの本文(英数字)フォントが「Calibri」です(全スライドへ継承されます) | ppt/theme/theme1.xml a:fontScheme minor_latin=Calibri(マスター ppt/slideMasters/slideMaster1.xml) | デザイン>バリエーション>フォントで「Meiryo UI」を指定してください(自動修正可) |
| 4 | エラー | 必須 | 要対応 | PPT-FONT-002 | テーマ | テーマの本文(日本語)フォントが「ＭＳ Ｐゴシック」です(全スライドへ継承されます) | ppt/theme/theme1.xml a:fontScheme minor_ea=ＭＳ Ｐゴシック(マスター ppt/slideMasters/slideMaster1.xml) | デザイン>バリエーション>フォントで「Meiryo UI」を指定してください(自動修正可) |
| 5 | エラー | 必須 | 要対応 | PPT-FONT-001 | スライド1 / 図形「Title 1(id=2)」 | 規定外の書体「Calibri」が使われています(英数字(latin)) | 実効書体=Calibri(決定元: マスターのtitleStyle)/許可=Cascadia Code, Consolas, Meiryo UI/対象文字列「SAMPLE 不適合例:Python 入門」 | 書体を「Meiryo UI」に変更してください(コードは Cascadia Code, Consolas を使用可)(自動修正可) |
| 6 | エラー | 必須 | 要対応 | PPT-FONT-001 | スライド1 / 図形「Title 1(id=2)」 | 規定外の書体「ＭＳ Ｐゴシック」が使われています(日本語(ea)) | 実効書体=ＭＳ Ｐゴシック(決定元: マスターのtitleStyle)/許可=Cascadia Code, Consolas, Meiryo UI/対象文字列「SAMPLE 不適合例:Python 入門」 | 書体を「Meiryo UI」に変更してください(コードは Cascadia Code, Consolas を使用可)(自動修正可) |
| 7 | エラー | 必須 | 要対応 | PPT-FONT-001 | スライド1 / 図形「Subtitle 2(id=3)」 | 規定外の書体「Calibri」が使われています(英数字(latin)) | 実効書体=Calibri(決定元: マスターのbodyStyle)/許可=Cascadia Code, Consolas, Meiryo UI/対象文字列「テーマフォント未変更・角丸・影・グラデーションの例」 | 書体を「Meiryo UI」に変更してください(コードは Cascadia Code, Consolas を使用可)(自動修正可) |
| 8 | エラー | 必須 | 要対応 | PPT-FONT-001 | スライド1 / 図形「Subtitle 2(id=3)」 | 規定外の書体「ＭＳ Ｐゴシック」が使われています(日本語(ea)) | 実効書体=ＭＳ Ｐゴシック(決定元: マスターのbodyStyle)/許可=Cascadia Code, Consolas, Meiryo UI/対象文字列「テーマフォント未変更・角丸・影・グラデーションの例」 | 書体を「Meiryo UI」に変更してください(コードは Cascadia Code, Consolas を使用可)(自動修正可) |
| 9 | エラー | 禁止 | 要対応 | PPT-EFFECT-001 | スライド2 / 図形「Rectangle 3(id=4)」 | 禁止効果「外側の影」が設定されています | spPr/a:effectLst/a:outerShdw | 効果を解除してください(書式設定>効果>なし)(自動修正可) |
| 10 | エラー | 禁止 | 要対応 | PPT-EFFECT-001 | スライド2 / 図形「Rectangle 3(id=4)」 | 禁止効果「光彩」が設定されています | spPr/a:effectLst/a:glow | 効果を解除してください(書式設定>効果>なし)(自動修正可) |
| 11 | エラー | 禁止 | 要対応 | PPT-EFFECT-001 | スライド2 / 図形「Rectangle 3(id=4)」 | グラデーションが使われています | spPr/a:gradFill(色分岐 2) | 単色塗り(先頭の色)に変更してください(自動修正可) |
| 12 | エラー | 禁止 | 要対応 | PPT-EFFECT-001 | スライド2 / 図形「Rounded Rectangle 2(id=3)」 | テーマの効果スタイル参照により「外側の影」が適用されます(継承) | p:style/a:effectRef idx=2 → ppt/theme/theme1.xml a:effectStyleLst[2] = outerShdw | 図形の効果を明示的に「なし」(空の a:effectLst)にするか、効果参照を 0 にしてください(自動修正可) |
| 13 | エラー | 禁止 | 要対応 | PPT-EFFECT-001 | スライド2 / 図形「Rounded Rectangle 2(id=3)」 | テーマの塗りスタイル参照によりグラデーションが適用されます(継承) | p:style/a:fillRef idx=3 → ppt/theme/theme1.xml a:fillStyleLst[3] = a:gradFill | 図形に単色塗りを明示してください(自動修正可) |
| 14 | エラー | 禁止 | 要対応 | PPT-EFFECT-001 | スライド2 / 図形「Rounded Rectangular Callout 4(id=5)」 | テーマの効果スタイル参照により「外側の影」が適用されます(継承) | p:style/a:effectRef idx=2 → ppt/theme/theme1.xml a:effectStyleLst[2] = outerShdw | 図形の効果を明示的に「なし」(空の a:effectLst)にするか、効果参照を 0 にしてください(自動修正可) |
| 15 | エラー | 禁止 | 要対応 | PPT-EFFECT-001 | スライド2 / 図形「Rounded Rectangular Callout 4(id=5)」 | テーマの塗りスタイル参照によりグラデーションが適用されます(継承) | p:style/a:fillRef idx=3 → ppt/theme/theme1.xml a:fillStyleLst[3] = a:gradFill | 図形に単色塗りを明示してください(自動修正可) |
| 16 | エラー | 必須 | 要対応 | PPT-FONT-001 | スライド2 / 図形「TextBox 1(id=2)」 | 規定外の書体「MS ゴシック」が使われています(英数字(latin)) | 実効書体=MS ゴシック(決定元: 文字ラン直接指定)/許可=Cascadia Code, Consolas, Meiryo UI/対象文字列「変数とデータ型」 | 書体を「Meiryo UI」に変更してください(コードは Cascadia Code, Consolas を使用可)(自動修正可) |
| 17 | エラー | 必須 | 要対応 | PPT-FONT-001 | スライド2 / 図形「TextBox 1(id=2)」 | 規定外の書体「MS ゴシック」が使われています(日本語(ea)) | 実効書体=MS ゴシック(決定元: 文字ラン直接指定)/許可=Cascadia Code, Consolas, Meiryo UI/対象文字列「変数とデータ型」 | 書体を「Meiryo UI」に変更してください(コードは Cascadia Code, Consolas を使用可)(自動修正可) |
| 18 | エラー | 必須 | 要対応 | PPT-FONT-001 | スライド2 / 図形「Rounded Rectangle 2(id=3)」 | 規定外の書体「Calibri」が使われています(英数字(latin)) | 実効書体=Calibri(決定元: プレゼンテーション既定スタイル)/許可=Cascadia Code, Consolas, Meiryo UI/対象文字列「角丸の囲み」 | 書体を「Meiryo UI」に変更してください(コードは Cascadia Code, Consolas を使用可)(自動修正可) |
| 19 | エラー | 必須 | 要対応 | PPT-FONT-001 | スライド2 / 図形「Rounded Rectangle 2(id=3)」 | 規定外の書体「ＭＳ Ｐゴシック」が使われています(日本語(ea)) | 実効書体=ＭＳ Ｐゴシック(決定元: プレゼンテーション既定スタイル)/許可=Cascadia Code, Consolas, Meiryo UI/対象文字列「角丸の囲み」 | 書体を「Meiryo UI」に変更してください(コードは Cascadia Code, Consolas を使用可)(自動修正可) |
| 20 | エラー | 必須 | 要対応 | PPT-FONT-001 | スライド2 / 図形「Rectangle 3(id=4)」 | 規定外の書体「Calibri」が使われています(英数字(latin)) | 実効書体=Calibri(決定元: プレゼンテーション既定スタイル)/許可=Cascadia Code, Consolas, Meiryo UI/対象文字列「グラデーションの箱」 | 書体を「Meiryo UI」に変更してください(コードは Cascadia Code, Consolas を使用可)(自動修正可) |
| 21 | エラー | 必須 | 要対応 | PPT-FONT-001 | スライド2 / 図形「Rectangle 3(id=4)」 | 規定外の書体「ＭＳ Ｐゴシック」が使われています(日本語(ea)) | 実効書体=ＭＳ Ｐゴシック(決定元: プレゼンテーション既定スタイル)/許可=Cascadia Code, Consolas, Meiryo UI/対象文字列「グラデーションの箱」 | 書体を「Meiryo UI」に変更してください(コードは Cascadia Code, Consolas を使用可)(自動修正可) |
| 22 | エラー | 必須 | 要対応 | PPT-FONT-001 | スライド2 / 図形「Rounded Rectangular Callout 4(id=5)」 | 規定外の書体「Calibri」が使われています(英数字(latin)) | 実効書体=Calibri(決定元: プレゼンテーション既定スタイル)/許可=Cascadia Code, Consolas, Meiryo UI/対象文字列「吹き出し」 | 書体を「Meiryo UI」に変更してください(コードは Cascadia Code, Consolas を使用可)(自動修正可) |
| 23 | エラー | 必須 | 要対応 | PPT-FONT-001 | スライド2 / 図形「Rounded Rectangular Callout 4(id=5)」 | 規定外の書体「ＭＳ Ｐゴシック」が使われています(日本語(ea)) | 実効書体=ＭＳ Ｐゴシック(決定元: プレゼンテーション既定スタイル)/許可=Cascadia Code, Consolas, Meiryo UI/対象文字列「吹き出し」 | 書体を「Meiryo UI」に変更してください(コードは Cascadia Code, Consolas を使用可)(自動修正可) |
| 24 | エラー | 必須 | 要対応 | PPT-FSIZE-001 | スライド2 / 図形「TextBox 5(id=6)」 | 文字サイズ 8pt が下限 10pt 未満です | 実効サイズ=8pt(決定元: 文字ラン直接指定)/対象「注:型は自動で決まる」 | 文字を 10pt 以上にし、収まらない場合は短文化・分割してください |
| 25 | エラー | 禁止 | 要対応 | PPT-SHAPE-001 | スライド2 / 図形「Rounded Rectangle 2(id=3)」 | 禁止図形「roundRect」(角丸系)が使われています | a:prstGeom/@prst="roundRect" | 位置・寸法・文字を保持したまま直角矩形(prst="rect")に置き換えてください(自動修正可) |
| 26 | エラー | 禁止 | 要対応 | PPT-SHAPE-001 | スライド2 / 図形「Rounded Rectangular Callout 4(id=5)」 | 禁止図形「wedgeRoundRectCallout」(角丸系)が使われています | a:prstGeom/@prst="wedgeRoundRectCallout" | 位置・寸法・文字を保持したまま直角矩形(prst="rect")に置き換えてください(自動修正可) |
| 27 | エラー | 禁止 | 要対応 | PPT-LAYOUT-001 | スライド3 / 図形「TextBox 4(id=5)」 | 図形がスライド外にはみ出しています(右 144.0pt) | 絶対座標(EMU) x=9753600 y=4114800 w=4267200 h=1371600 / スライド 12192000×6858000 | 図形をスライド内に収まるよう移動・縮小してください |
| 28 | エラー | 必須 | 要対応 | PPT-FSIZE-001 | スライド4 / 図形「Table 2(id=3)」 | 文字サイズ 9pt が下限 10pt 未満です | 実効サイズ=9pt(決定元: 文字ラン直接指定)/対象「f00f01f02f03f04f05f06f07f08f10」 | 文字を 10pt 以上にし、収まらない場合は短文化・分割してください |
| 29 | 警告 | 必須 | 要対応 | PPT-FSIZE-001 | スライド1 / 図形「Title 1(id=2)」 | タイトルの文字サイズ 44pt が推奨範囲 26～40pt 外です | 実効サイズ=44pt(決定元: マスターのtitleStyle)/対象「SAMPLE 不適合例:Python 入門」 | タイトルを 26～40pt にしてください |
| 30 | 警告 | 禁止 | 要対応 | PPT-ANIM-001 | スライド2 | 画面切り替え効果が設定されています | p:transition/fade | 画面切り替えを「なし」にしてください(自動修正可) |
| 31 | 警告 | 推奨 | 要対応 | PPT-COLOR-001 | スライド2 / 図形「TextBox 5(id=6)」 | 規定パレット外の色 #00B050 が使われています | srgbClr 00B050/許可色=000000, 0070C0, 17365D, 404040, D9D9D9, F2F2F2, FFFFFF | 主色#17365D・本文#404040・アクセント#0070C0等の規定色に置き換えるか、警告・データ等の必要な色なら例外登録してください |
| 32 | 警告 | 推奨 | 要対応 | PPT-NUM-001 | スライド2 | スライド番号がありません | p:ph type="sldNum" なし | 挿入>スライド番号で番号を表示してください(表紙は除外可) |
| 33 | 警告 | 禁止 | 要対応 | PPT-LAYOUT-003 | スライド3 / 図形「TextBox 2(id=3) × TextBox 3(id=4)」 | 図形どうしが重なっています(小さい側の 16%) | A bbox=(609600, 1508760, 4876800, 2743200) / B bbox=(3657600, 2057400, 7924800, 3429000)(EMU)/重なり 1219200×685800 | 重なりを解消するよう配置・寸法を調整してください(意図的な重ねは例外登録) |
| 34 | 警告 | 推奨 | 要対応 | PPT-NUM-001 | スライド3 | スライド番号がありません | p:ph type="sldNum" なし | 挿入>スライド番号で番号を表示してください(表紙は除外可) |
| 35 | 警告 | 禁止 | 要対応 | PPT-TEXT-001 | スライド3 / 図形「TextBox 2(id=3)」 | 文字量が図形の保存寸法を超えています(推定 必要264pt / 保存寸法90pt) | a:bodyPr/a:spAutoFit(図形を文字に合わせる)/保存時の寸法で推定 | 下の要素と重ならないか確認し、文章を短くするか配置を調整してください(視覚検査で確認推奨) |
| 36 | 警告 | 推奨 | 要対応 | PPT-LAYOUT-002 | スライド4 / 図形「TextBox 1(id=2)」 | 図形が余白(4%)に入り込んでいます(上) | x=609600 y=137160 右端=11582400 下端=685800 / 余白 487680×274320 EMU | グリッドに合わせ、左右余白4～5%を確保してください |
| 37 | 警告 | 推奨 | 要対応 | PPT-NUM-001 | スライド4 | スライド番号がありません | p:ph type="sldNum" なし | 挿入>スライド番号で番号を表示してください(表紙は除外可) |
| 38 | 警告 | 推奨 | 要対応 | PPT-TABLE-001 | スライド4 / 図形「Table 2(id=3)」 | 表の行数が 15 行です(推奨 12 行以下) | a:tr × 15 | 表を分割するか、要点に絞ってください |
| 39 | 警告 | 推奨 | 要対応 | PPT-TABLE-001 | スライド4 / 図形「Table 2(id=3)」 | 表の列数が 9 列です(推奨 7 列以下) | a:gridCol × 9 | 列を統合・削減するか、資料を分けてください |
| 40 | 情報 | 推奨 | 要対応 | PPT-INH-001 | プレゼンテーション | 未使用のレイアウトが 9 個あります | 「Title and Content」, 「Section Header」, 「Two Content」, 「Comparison」, 「Title Only」, 「Content with Caption」, 「Picture with Caption」, 「Title and Vertical Text」, 「Vertical Title and Text」 | テンプレートの整理として未使用レイアウトの削除を検討してください |
| 41 | 情報 | 推奨 | 要対応 | PPT-EFFECT-002 | スライド2 / 図形「Rectangle 3(id=4)」 | 透明度 60% が設定されています | a:alpha val=40000 | 重ね合わせが不要なら不透明にしてください |
| 42 | 警告 | 推奨 | 例外適用(EX-SAMPLE-001: 警告・エラー表示の赤は意味のある色として許可(規約「必要な警告色は可」)) | PPT-COLOR-001 | スライド3 / 図形「TextBox 1(id=2)」 | 規定パレット外の色 #FF0000 が使われています | srgbClr FF0000/許可色=000000, 0070C0, 17365D, 404040, D9D9D9, F2F2F2, FFFFFF | 主色#17365D・本文#404040・アクセント#0070C0等の規定色に置き換えるか、警告・データ等の必要な色なら例外登録してください |
| 43 | 情報 | 推奨 | 例外適用(EX-SAMPLE-001: 警告・エラー表示の赤は意味のある色として許可(規約「必要な警告色は可」)) | PPT-COLOR-001 | プレゼンテーション | 規定外の色が 2 色使われています(上限 1) | #00B050: スライド2; #FF0000: スライド3 | アクセント色は原則1色に絞り、同じ意味には同じ色を使ってください |

## 視覚検査の結果(3 件)

| # | 重大度 | 区分 | 状態 | ルール | 検出箇所 | 内容 | 検出根拠 | 修正案 |
|---:|---|---|---|---|---|---|---|---|
| 1 | 警告 | 禁止 | 要対応 | PPT-VIS-001 | スライド2 / 描画2頁 / 図形「Rounded Rectangular Callout 4(id=5)」 | 描画結果で、図形の枠外に文字・図形が描かれています(はみ出し・文字切れ) | 枠外画素 90 px/範囲 x=352～391pt, y=412～418pt/描画 801×450px | 文字量を減らす・図形を拡大する・スライドを分割してください(代替書体での描画の場合は実機で再確認) |
| 2 | 警告 | 禁止 | 要対応 | PPT-VIS-001 | スライド3 / 描画3頁 / 図形「TextBox 2(id=3)」 | 描画結果で、図形の枠外に文字・図形が描かれています(はみ出し・文字切れ) | 枠外画素 8107 px/範囲 x=55～367pt, y=223～409pt/描画 801×450px | 文字量を減らす・図形を拡大する・スライドを分割してください(代替書体での描画の場合は実機で再確認) |
| 3 | 情報 | 推奨 | 要対応 | PPT-VIS-003 | 描画結果 | 描画環境に「Meiryo UI」がなく、代替書体で描画されました | PDF 内の書体: Carlito-Regular, Inter-Regular, WenQuanYiZenHei | 文字幅が変わるため、はみ出し等の視覚検査結果は参考値です。最終確認は書体を導入した環境(PowerPoint/Word)で行ってください |

## 注意事項

- 構造検査は OOXML(XML)を名前空間解決して解析した結果です。文字切れ・重なりの一部は寸法からの推定値を含みます。
- 視覚検査は互換レンダラー(LibreOffice)の描画結果に基づきます。PowerPoint/Word/Excel 本体での表示を保証するものではありません。
- 例外適用の項目は、ルールファイルの exceptions に定義された理由により対応不要と判断されたものです。

_Document Quality Inspector v1.0.0 により生成_
