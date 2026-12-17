# 要件定義

## 1. 目的

NoWay の教材制作プロセス(研修スライド・受講者テキスト・演習用 Excel)に組み込み、規約準拠の確認を自動化する。目視確認に頼っていた書体・図形・効果・継承・配置・見出し・図表番号・数式・データ整合性の検査を、再現性のある手順と根拠付きの報告に置き換え、修正の手戻りを減らす。

## 2. 利用者と利用場面

| 利用者 | 場面 | 期待 |
|---|---|---|
| 教材制作者(NoWay) | 納品前・改訂後の最終確認 | 不備の場所と直し方が分かる、修正版を安全に得る |
| 共同制作者・レビュアー | 受け取った教材の受入確認 | 同じ基準で判定し、レポートを共有できる |
| 自動化(バッチ・CI) | フォルダ一括検査 | 終了コードで合否を判定できる |

## 3. 機能要件

| ID | 要件 | 実装 |
|---|---|---|
| F-01 | OOXML を構造解析する(名前空間解決、rels 解決、文字列検索に依存しない) | dqi/ooxml.py、各 *_model.py |
| F-02 | PowerPoint:書体・文字サイズ・配色 | pptx.font_family / theme_fonts / font_size / title_consistency / color_palette / background |
| F-03 | PowerPoint:禁止図形・角丸図形 | pptx.prohibited_shapes(roundRect 系、吹き出し、リボン等、custGeom)、conditional_shapes |
| F-04 | PowerPoint:禁止効果・グラデーション・影 | pptx.prohibited_effects(effectLst / effectDag / gradFill / pattFill / sp3d / scene3d、テーマ effectRef・fillRef の継承)、transparency |
| F-05 | PowerPoint:マスター・テーマ・レイアウトの継承 | 実効書式の継承解決、pptx.inheritance、テンプレート内の禁止要素(未使用は情報に格下げ) |
| F-06 | PowerPoint:画面外へのはみ出し | pptx.off_slide(グループ座標変換を含む)、margin |
| F-07 | PowerPoint:重なり・文字切れ・表の可読性 | pptx.overlap / text_overflow(推定)/ table_readability、視覚検査 visual.pptx_overflow |
| F-08 | Word:フォント・段落スタイル | docx.font_family / style_fonts / paragraph_styles |
| F-09 | Word:見出し階層 | docx.heading_hierarchy |
| F-10 | Word:章開始時の改ページ | docx.chapter_page_break(スタイル・直接指定・手動改ページ・セクション区切り・空行調整を判別)、empty_paragraphs |
| F-11 | Word:コード部分の書体 | docx.code_font(スタイル名・文字スタイル・文字列の特徴で判定) |
| F-12 | Word:図表番号・参照関係 | docx.captions(連番・重複・スタイル・本文参照・REF/PAGEREF・文書内リンク・エラー表示) |
| F-13 | Excel:数式エラー・参照切れ | xlsx.formula_errors / broken_references(シート・名前定義・外部リンク・入力規則) |
| F-14 | Excel:重複・入力規則・表記揺れ・整合性 | xlsx.duplicates / data_validation / notation_variance / data_integrity |
| F-15 | 検査ルールを YAML で定義し利用者が変更できる | rules/*.yaml、画面のルール編集、dqi rules validate |
| F-16 | 区分:必須・禁止・推奨・例外 | category(required / prohibited / recommended)+ exceptions(理由必須、検出は削除せず「例外適用」) |
| F-17 | 検出箇所・重大度・検出根拠・修正案の報告 | Finding モデル(location / severity / evidence / suggestion) |
| F-18 | 自動修正はプレビューと承認を経て別ファイルへ | dqi/fixer.py(計画→選択承認→*_修正版_日時、原本ハッシュ検証) |
| F-19 | 描画検査を実装し、構造検査と区別 | dqi/render.py、checks/visual_checks.py、method = structure / visual |
| F-20 | Markdown・HTML・Excel・JSON のレポート | dqi/report.py |
| F-21 | エクスポート・バックアップ・復元 | レポート出力、dqi/storage.py(ZIP、復元前自動バックアップ、ごみ箱) |
| F-22 | サンプルデータと実データの区別 | SAMPLE_ 接頭辞、is_sample フラグ、画面のバッジ・絞り込み |
| F-23 | 外部 AI API を使う機能には代替手段 | 外部 AI API は使用しない(全機能がルールベースでローカル完結) |

## 4. 非機能要件

| 区分 | 要件 | 対応 |
|---|---|---|
| ローカル完結 | 外部送信をしない | 127.0.0.1 待ち受け、外部通信なし、Host/Origin 検査 |
| 安全性 | 原本を破壊しない | 原本は読み取りのみ。修正は別名、出力先が原本と同一なら拒否、既存ファイルは上書きしない |
| 可逆性 | 重要な変更に復元手段 | 削除はごみ箱へ移動、ルール上書き前にバックアップ、復元前に自動バックアップ |
| 依存最小 | 特定技術・サービスへの過剰依存を避ける | 必須依存 4 ライブラリ。Web は標準ライブラリ、描画は任意 |
| 機密 | 個人情報・社外秘・API キー | API キー不要。実データは dqi-data/(Git 管理外) |
| 性能 | 教材 1 ファイルを数秒で構造検査 | サンプルで構造検査 1 秒未満、描画込み約 2 秒 |
| 可用性 | 1 ルールの失敗で全体を止めない | ルール単位で例外捕捉し「未検査」として記録 |
| UI | 日本語、疲れにくい、PC・タブレット | 低彩度配色、角丸・影なし、ダーク対応、820px 幅でも操作可 |
| 保守性 | ルール追加が容易 | @check デコレーターで登録、YAML から参照 |

## 5. 完成条件

1. 3 形式の検査がサンプルで期待どおり検出し、良い例で誤検出しない(テストで確認)
2. ルール YAML の編集・検証・保存ができ、不正なルールは保存されない
3. 自動修正がプレビュー→承認→別ファイル出力の順でのみ動き、原本が変化しない
4. 描画検査が実施でき、未実施の場合は理由が記録される
5. 4 形式のレポートが出力され、Excel は開ける
6. 保存データが再起動後も復元され、バックアップから復元できる
7. 正常系・異常系・境界値・保存・入力検証・画面表示・再起動後の状態復元のテストを実行し、結果を報告書に記録する

## 6. 前提・仮定(合理的に判断した事項)

- 標準ルールはユーザー設定の「PowerPoint・Word 教材制作標準」を初期値とした(Meiryo UI、Cascadia Code、配色、文字サイズ、角丸・効果禁止など)
- 文字切れは構造情報からの推定(全角 1em、半角約 0.52em)であり、確定判定は視覚検査で補う
- 描画は LibreOffice による互換描画で、PowerPoint/Word 本体の表示を保証しない
- 対象は OOXML(.pptx / .docx / .xlsx と m 付き)。旧形式(.ppt 等)・パスワード保護ファイルはエラーとして案内する
