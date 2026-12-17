# アーキテクチャ

## 1. 技術選定

| 観点 | 採用 | 比較した代替 | 採用理由 |
|---|---|---|---|
| 言語 | Python 3.10+ | Node.js、C#(Open XML SDK) | 教材制作の自動化で既に使われ、Windows/Mac 双方で導入が容易。XML・Excel・画像処理の成熟したライブラリがある |
| OOXML 解析 | zipfile + lxml(名前空間付き XPath) | python-pptx / python-docx | 高水準ライブラリは継承・テーマ参照・効果要素などの低レベル情報を隠すため、規約検査には XML 直接解析が適する。修正時も元の XML 構造を保てる |
| ルール記述 | YAML(PyYAML safe_load) | JSON、Excel 表 | コメントを書け、人が編集しやすい。safe_load で任意コード実行を防ぐ |
| 描画 | LibreOffice(headless)+ poppler | PowerPoint COM、クラウド変換 | ローカル・無償・クロスプラットフォーム。COM は Windows+Office 必須、クラウドは外部送信になる |
| Web UI | 標準 http.server + 素の HTML/CSS/JS | Flask/FastAPI、React | 依存を増やさず、ビルド不要。単一利用者のローカル用途で十分 |
| レポート Excel | openpyxl | xlsxwriter | 読み書き両対応で、テストで再読込できる |
| 保存 | ファイル(JSON・YAML・原本控え) | SQLite | 中身を人が確認でき、バックアップは ZIP 1 つで完結。件数規模(数百〜数千件)で十分 |

## 2. 全体構成

```
           ┌────────── Web UI(dqi/web)──────────┐      ┌──── CLI(dqi/cli.py)────┐
           │ 検査 / 結果 / ルール / データ管理    │      │ inspect fix rules serve │
           └──────────────┬───────────────────────┘      │ backup restore          │
                          │ HTTP(127.0.0.1)              └───────────┬─────────────┘
                 dqi/server.py ──────────────┐                        │
                          │                  ▼                        ▼
                          │            dqi/service.py(保存付き検査・修正の業務処理)
                          ▼                  │
                 dqi/storage.py              ├── dqi/engine.py(検査実行・例外適用)
                 (dqi-data/)                 │       ├── dqi/rules.py(YAML 読込・検証・check 登録)
                                             │       ├── dqi/ooxml.py(ZIP・rels・XML)
                                             │       ├── *_model.py(pptx/docx/xlsx の継承解決)
                                             │       ├── checks/*_checks.py(構造検査)
                                             │       └── checks/visual_checks.py + render.py(視覚検査)
                                             ├── dqi/fixer.py(修正計画・適用・別名出力)
                                             └── dqi/report.py(md/html/xlsx/json)
```

## 3. 検査の流れ

1. `Package.open` が ZIP の健全性・[Content_Types].xml・メインパートの種別を確認(拡張子と中身の不一致も検出)
2. `Context` が形式別モデルを遅延生成(`ctx.pptx` 等)。描画は視覚ルール実行時に 1 回だけ行う
3. ルールごとに `REGISTRY[check]` の関数を実行し Finding を生成。例外発生時はそのルールのみ「未検査」として記録
4. `exceptions` に一致する Finding を「例外適用」に変更(削除しない)
5. 同一 ID の重複を除去し、統計・描画状況を付けて `InspectionResult` を返す

### 継承解決(PowerPoint)

文字ランの実効書式は次の順で最初に見つかった値を採用する。

文字ラン a:rPr → 図形 a:lstStyle → レイアウトの対応プレースホルダー → マスターの対応プレースホルダー → マスター txStyles(title / body / other)→ presentation の defaultTextStyle → テーマフォント(+mn-lt 等を解決)

効果は図形の a:effectLst に加え、p:style/a:effectRef・a:fillRef・p:bgRef からテーマの effectStyleLst・fillStyleLst・bgFillStyleLst を参照して実効値を判定する。テーマに定義があっても参照されていなければ報告しない(誤検出防止)。

### 継承解決(Word)

文字の直接書式 → 文字スタイル(basedOn を辿る)→ 段落スタイル(basedOn を辿る)→ docDefaults → テーマフォント(asciiTheme 等を theme1.xml で解決)。見出しレベルは outlineLvl(直接・スタイル)または「heading N」名で判定。

### 視覚検査

LibreOffice で PDF 化(原本を一時フォルダへ複製して変換)し、pdftoppm で PNG 化、pdffonts・pdftotext で書体と文字を取得する。

| 検査 | 方法 |
|---|---|
| 描画上のはみ出し(PPT) | 背景色と異なる画素のうち、スライド・レイアウト・マスターの全図形の外接矩形(余白付き)の外にある画素を検出し、はみ出し元を推定 |
| 頁数整合(PPT) | 非表示を除くスライド数と描画頁数の比較 |
| 代替書体 | 文書が指定する書体が PDF に現れない場合に情報として報告 |
| 白紙頁・本文外(Word) | 描画画素率、sectPr の左右余白帯の画素 |
| エラー表示(Word)・####(Excel) | PDF テキスト抽出 |

## 4. データモデル

```
Finding
  id            ルールID・箇所・内容から求めた安定ハッシュ(12桁)
  rule_id, title, category(required/prohibited/recommended), severity(error/warning/info)
  method        structure / visual
  location      part, slide, shape, paragraph, sheet, cell, page, scope, xpath, context
  message       何が起きているか
  evidence      検出根拠(XML 要素・属性値・実効値の決定元・閾値)
  suggestion    修正案
  fixable       自動修正の対象か
  status        open / excepted(exception_id, exception_reason)

InspectionResult
  file_name, file_kind, file_size, sha256, ruleset_name/version, started_at, finished_at
  findings[], summary(判定・重大度別・区分別・方法別・例外・修正可)
  visual(status, reason, renderer, pages[], fonts[], seconds)、stats、errors[]、rules_executed[]、is_sample

Rule(YAML)       id, target, check, category, severity, enabled, title, description, suggestion, params
ExceptionRule    id, rules[](ワイルドカード), files[], where{slide, paragraph, sheet, scope, *_regex}, reason
FixAction        id, rule_id, action, part, xpath, description, before, after, location
```

保存領域(dqi-data/)

```
results/<YYYYmmdd_HHMMSS_xxxxxx>/
  original/<原本の控え>     result.json   meta.json(修正履歴)
  render/(render.pdf, page-N.png)   reports/(md, html, xlsx, json)
  fixed/(*_修正版_*.ext, 修正後レポート)
rulesets/<名前>.yaml       settings.json(既定ルールセット等)
backups/(dqi_backup_*.zip、pre_restore_*.zip、ruleset_* の旧版)
trash/(削除した履歴・ルールセット、復元前の旧データ)
```

## 5. 自動修正の設計

1. `build_plan` が原本から修正候補(FixAction)を作る。ID はパート・XPath・操作・変更後値のハッシュで、同じ原本からは同じ ID になる
2. 利用者が候補を選択して承認(Web は approved: true と ID 一覧、CLI は確認プロンプトまたは --yes)
3. `apply_fixes` が原本から計画を再生成し、承認 ID の要素を XPath で先にすべて解決してから変更(削除による位置ずれを防止)
4. 変更パートのみ再シリアライズして新しい ZIP を一時名で作成し、ZIP・XML を再検証してから確定名へ移動
5. 原本の SHA-256 が処理前後で同一であることを確認

修正対象:禁止図形→直角矩形、禁止効果の削除、グラデーション・パターン→単色、3D 解除、テーマ効果参照の解除、背景の白単色化、規定外書体とテーマフォントの置換、画面切替・アニメーション削除、Word の書体・コード書体・見出し1スタイルへの「段落前で改ページ」設定、Excel の前後空白除去。
構成や意味が変わる修正(文章の短縮、図表番号の振り直し、空段落の削除、重複行の削除など)は自動化せず、修正案として報告する。

## 6. 画面設計

| 画面 | 主な要素 | キー操作 |
|---|---|---|
| 共通 | 上部タブ、左に検査履歴(検索・種別・区分・並べ替え)、表示テーマ切替 | Alt+1〜4 |
| 検査 | ドラッグ&ドロップ/ファイル選択(複数)、ルールセット・描画検査の選択、サンプル実行 | Enter/Space でファイル選択 |
| 結果 | 判定と件数、レポート 4 形式、検索・6 種フィルター・列見出しで並べ替え、詳細パネル(根拠・修正案・XPath・描画画像)、描画頁一覧、修正版一覧 | / 検索、j/k 行移動、Esc |
| 自動修正 | 候補一覧(チェック・絞り込み・全選択/解除)、確認ダイアログ後に別ファイル出力 | Esc で閉じる |
| ルール | YAML 編集(下書き自動保存)、検証、別名保存、既定に設定、ルール・例外・check 一覧 | Ctrl+S 保存 |
| データ管理 | バックアップ作成・ダウンロード、ZIP から復元(確認付き)、ごみ箱から元に戻す | |

状態の保持:タブ・選択中の結果・フィルター・並べ替え・テーマ・ルール編集の下書きは localStorage、検査履歴・ルール・設定はサーバー側のファイルに保存し、再起動後に復元する。

デザイン方針:Meiryo UI、濃紺 #17365D の見出し、アクセント #0070C0、角丸・影・グラデーションなし、低彩度の背景と十分なコントラスト。

## 7. セキュリティ

- 127.0.0.1 で待ち受け、Host ヘッダー(DNS リバインディング対策)と Origin(他サイトからの操作)を検査
- XML は外部実体解決なし(resolve_entities=False, no_network=True)
- YAML は safe_load。ルールに任意コードは書けない
- アップロード上限 200MB。ファイル名はベース名のみ使用。結果 ID・ルールセット名は書式を検証
- バックアップ復元は manifest 確認、パス検査(ZIP スリップ防止)、ルール検証後に実行
- 画面・HTML レポートの文字列はすべてエスケープ。CSP ヘッダーを付与
