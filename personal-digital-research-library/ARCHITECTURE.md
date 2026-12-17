# アーキテクチャ (ARCHITECTURE)

## 1. 技術選定

### 1.1 アプリ形態

| 案 | 長所 | 短所 | 判断 |
|---|---|---|---|
| ローカルWebアプリ (Python + ブラウザ) | 追加ランタイム不要、PDF表示をブラウザに任せられる、タブレット幅にも対応 | ブラウザからフォルダ選択ができない (パス入力で代替) | 採用 |
| デスクトップGUI (Tkinter/Qt) | OS統合 | PDF表示・日本語組版の実装負担が大きい、Qtは依存が重い | 不採用 |
| Electron | UIの自由度 | 配布物が巨大、依存が多い | 不採用 |

### 1.2 全文検索

| 案 | 日本語 | 導入負荷 | 保守性 | 判断 |
|---|---|---|---|---|
| SQLite FTS5 + trigram | 部分一致可 (辞書不要) | なし (Python標準の sqlite3 に同梱、SQLite 3.34+) | 高 (単一ファイル、バックアップ容易) | 採用 |
| FTS5 + 形態素解析 (MeCab/Sudachi) | 語単位で高精度 | 辞書・ネイティブ拡張が必要 | 中 | 将来の選択肢 |
| Whoosh / Tantivy / Elasticsearch | 可 | 追加ライブラリ〜別サーバー | 低〜中 | 過剰 |
| LIKE のみ | 可 | なし | 高 | 規模が増えると遅い |

trigram の制約として「3文字未満の語は索引を使えない」ため、1〜2文字の語は `LIKE` で照合し、3文字以上の語と組み合わせて絞り込む方式にした (`search()` の `index_mode` が `fts5` / `like` / `fts5+like`)。

### 1.3 PDFテキスト抽出・OCR

| 用途 | 採用 | 理由 |
|---|---|---|
| 抽出 | pypdf (BSD、純Python) | ビルド不要で Windows/macOS/Linux で同じ動作。PyMuPDF は高速だが AGPL のため避けた |
| OCR (推奨) | OCRmyPDF + Tesseract | テキスト層付きの派生PDFを作り、原本は変えない。既存テキストページは `--skip-text` で保持 |
| OCR (代替) | Tesseract + pypdfium2 | OCRmyPDF が無い環境向け。テキストのみ取得し索引に格納 |

OCRはすべて任意機能。未導入なら画面に導入手順を表示する。

## 2. 構成

```
ブラウザ (static/index.html, app.js, app.css)
   │ fetch (JSON) / PDF表示 (#page=N)
   ▼
server.py   ローカルHTTP (127.0.0.1)・ルーティング・安全対策
   │
   ├─ jobs.py      バックグラウンド処理 (スキャン・OCR・再索引) 1ワーカー
   ├─ export.py    AI用Markdown、目録CSV/JSON
   ├─ backup.py    バックアップ・検査・復元
   ▼
library.py  業務ロジック (登録・書誌・検索・引用・重複…)  ← cli.py からも利用
   ├─ extractor.py  PDF抽出 (pypdf)、SHA-256
   ├─ ocr.py        OCR (OCRmyPDF / Tesseract)
   ├─ textutil.py   正規化・クエリ解析・スニペット・ISBN
   └─ db.py         SQLite スキーマ・マイグレーション (user_version)
```

- 画面は外部ライブラリを使わない単一ページ。ハッシュ (`#/doc/3?page=12&q=…`) で状態を表し、再読み込み・ブックマークで同じ画面に戻る。
- 利用者データは常に `textContent` で描画し `innerHTML` に入れない (XSS対策)。検索ハイライトはサーバーが `[文字列, ヒットか]` の配列で返す。

## 3. データの置き場所

| 種類 | 場所 | 備考 |
|---|---|---|
| 原本PDF | 利用者のフォルダ | 読み取りのみ |
| データベース | `data/library.db` | 書誌・本文索引・メモ・引用など全て |
| OCR派生PDF | `data/derived/ocr/` | 原本と別ファイル |
| バックアップ | `data/backups/*.zip` | |
| 出力 | `data/exports/*.md` | AI用コンテキスト |
| ログ | `data/logs/pdrl.log` | |

データフォルダは `--data-dir` または環境変数 `PDRL_DATA_DIR` で変更できる。デモは `demo-data/` を使い実データと物理的に分離する。

## 4. データモデル

```
folders 1──* documents 1──* pages ──(外部コンテンツ)── pages_fts (FTS5 trigram)
                 │ 1
                 ├──* highlights        (page_no, text, note, importance)
                 ├──* quotes            (page_start, page_end, text, comment, topic)
                 ├──* links ──0..1 documents (target_doc) / url
                 └──* document_tags *──1 tags
settings (key/value), jobs (処理履歴)
```

主な列 (documents):
`file_path`(一意) `sha256` `page_count` `text_pages` `ocr_status` (`text`/`partial`/`none`/`ocr_done`/`ocr_failed`/`error`) `ocr_path`
`title` `author` `isbn`(13桁) `publisher` `pub_year` `classification`
`reading_status` (`unread`/`reading`/`done`/`paused`/`reference`) `current_page` `started_on` `finished_on` `rating` `memo`
`is_sample` `is_missing` `folder_id`

- `pages_fts` は `pages` を外部コンテンツとするFTS5表。INSERT/UPDATE/DELETE トリガで同期する。
- 外部キーは `ON DELETE CASCADE`。資料の登録解除で関連データも消える (原本は消えない)。

## 5. 主要な処理

### 5.1 スキャン
1. フォルダを走査 (隠しファイル・シンボリックリンク先は除外)。
2. 既知パスでサイズと更新時刻が同じなら「変更なし」(ハッシュ計算を省略)。
3. 変化があれば SHA-256 を計算。内容が変わっていれば本文を再抽出し「更新」。
4. 新規パスで、同じハッシュの登録済み資料のファイルが実在しなければ「移動」とみなしレコードを引き継ぐ (メモ・引用を保持)。
5. それ以外は「新規」。メタデータ (Title/Author) とファイル名から書名を推定し、先頭・末尾5ページからISBNを抽出。
6. 走査で見つからなかった既存資料は「所在不明」にする (削除はしない)。

### 5.2 本文の正規化
NFKC正規化 → 和文字間の空白除去 (OCR由来の「保 存 則」対策) → 和文同士の改行を連結 → 連続空白の圧縮。検索語にも同じ正規化を適用する。

### 5.3 検索
検索語を AND・フレーズ (`"…"`)・除外 (`-語`) に分解 → 3文字以上は FTS5 MATCH、3文字未満は LIKE (ワイルドカードはエスケープ) → ページ単位で候補取得 (上限2万) → ヒット数で順位付け → 資料ごとにまとめて返す。AND条件は同一ページ内で判定する。

### 5.4 バックアップ・復元
SQLite のオンラインバックアップAPIで一貫した複製を取り、`manifest.json` (ハッシュ・件数・スキーマ版) と可読な `catalog.json` を同梱する。
復元は ZIP検査 → DBハッシュ照合 → `PRAGMA integrity_check` → 現状の自動バックアップ → 置換、の順で行い、失敗時は現状を変更しない。

## 6. 安全設計

| 脅威 | 対策 |
|---|---|
| LAN・インターネットへの公開 | 待受を 127.0.0.1 / localhost / ::1 に限定 (それ以外は起動しない) |
| DNSリバインディング | Host ヘッダが許可リスト外なら 403 |
| 他サイトからのCSRF | 更新系は `X-PDRL-Request: 1` ヘッダ必須 (単純リクエストでは付与できない) |
| 任意ファイルの読み出し | PDFは登録済み資料のIDから解決、静的ファイルは static 配下に限定、バックアップ名は正規表現で検証 |
| XSS | `textContent` のみで描画、CSP (`script-src 'self'`) |
| 原本の破損 | 書き込み系APIは原本パスを扱わない。OCR出力先が原本と同一・データフォルダ外なら拒否 |
| ZIPスリップ | 復元時は既知の名前のみ展開、派生PDF名を検証 |
| SQLインジェクション | すべてプレースホルダ。並べ替え列は許可リスト |
