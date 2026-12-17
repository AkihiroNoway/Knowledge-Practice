# アーキテクチャ設計書 (ARCHITECTURE)

版: 1.0.0

## 1. 技術選定

### 1.1 比較

| 案 | 構成 | 長所 | 短所 | 評価 |
|---|---|---|---|---|
| A | Python 標準ライブラリ(http.server + sqlite3)+ 素の HTML/CSS/JS | 追加インストール不要、オフライン可、依存の脆弱性・更新負荷が小さい、研修 PC にも導入しやすい | UI 部品を自作する必要、大規模・多人数利用には不向き | 採用 |
| B | FastAPI / Flask + React | 開発効率・拡張性が高い | pip/npm 依存とビルド工程が必要、企業 PC で導入制限に当たりやすい | 不採用 |
| C | Excel + VBA | 利用者が慣れている | 多対多関連・履歴・差分の実装が困難、マクロ制限、テスト自動化が難しい | 不採用 |
| D | Electron 等のデスクトップアプリ | 配布形態が分かりやすい | 配布物が大きい、ビルド・署名の負荷 | 不採用 |
| E | SaaS(Jira、要求管理ツール等) | 機能が豊富 | 課金・外部送信・研修設計向けの調整が必要 | 不採用 |

### 1.2 採用理由

目的は「研修設計者が自分の PC で、外部サービスに依存せず、要求から評価までを追跡できること」である。案 A は依存がなく(NFR-01/02)、データが 1 ファイルに収まり(バックアップ容易)、テストも標準ライブラリで完結する。UI は 1 画面アプリとして素の JavaScript で実装し、ビルド工程を持たない。Excel 出力も標準ライブラリ(zipfile + XML)で実装し、openpyxl 等への依存を避けた。

変更容易性: ドメイン層(store / analysis)は HTTP 層から独立しているため、将来 FastAPI 等へ移す場合もドメイン層はそのまま使える。

## 2. 構成

```
ブラウザ (static/index.html, app.js, app.css)
   │  fetch(JSON)  ※変更系は X-TTM-Request ヘッダー必須
   ▼
server.py  ── Api(ルーティング・入出力変換)
   │
   ├── store.py     データ操作・入力検証・採番・履歴・承認・ベースライン・JSON入出力
   ├── analysis.py  グラフ構築・トレース・対応表・検出ルール・影響分析
   ├── exporter.py  Excel ブック構成  ──  xlsx.py(OOXML 書き出し)
   └── service.py   バックアップ/復元・全体入出力・サンプル投入(破壊的操作の前に自動バックアップ)
   │
   ▼
db.py ── SQLite (data/ttm.sqlite3, WAL)   バックアップ: data/backups/*.sqlite3
```

- 1 プロセス・マルチスレッド(ThreadingHTTPServer)。SQLite 接続は 1 本を共有し、RLock で直列化する(単一利用者・少人数を想定)。
- 更新処理は `Store.tx()` で `BEGIN IMMEDIATE` ～ `COMMIT`。例外時は `ROLLBACK`。本体の更新と履歴の記録は同じトランザクションで行う。

## 3. データモデル

```
projects 1 ──< items >── links ──< items     (links: source_id, target_id で多対多)
projects 1 ──< history                      (項目・関連・プロジェクト・ベースラインの操作記録)
projects 1 ──< baselines                    (スナップショット JSON)
projects 1 ──< id_counters                  (種別ごとの次番号。再利用しない)
meta                                         (schema_version)
```

| テーブル | 主な列 | 備考 |
|---|---|---|
| projects | code(一意), name, customer, description, total_minutes, days, is_sample | code は ID の接頭辞。作成後は変更不可 |
| items | uid(一意), type, title, description, status, progress, priority, owner, minutes, tags, attrs(JSON), version, deleted, approved_by, approved_at | attrs は種別固有属性。deleted は論理削除 |
| links | source_id, target_id, kind, note | UNIQUE(source_id, target_id)。逆向きの重複も禁止 |
| history | entity, entity_id, uid, action, actor, comment, before, after, diff | before/after は JSON スナップショット、diff はフィールド単位 |
| baselines | name, note, created_by, snapshot | snapshot は uid をキーとした項目と関連の一覧 |

### 関連の向きの正規化

各種別に上流→下流の順位(rank)を定義し、関連は常に rank の小さい側を source として保存する。

```
FB(0) → CHG(1) → CR(2) → CON(3), LP(3) → TR(4) → OBJ(5) → CUR(6) → MAT(7) → EX(8) → EV(9)
```

関連種別は型の組から既定値を与える(例: CR→TR は「派生」、CUR→MAT は「使用」、EX→EV は「評価」)。利用者が変更できる。

## 4. トレース方式

`analysis.Graph.trace(start, direction, via, targets)` は、指定した経由種別(via)だけを通り、rank が単調に増加(下流)または減少(上流)する経路で目的種別(targets)を探す幅優先探索である。

単調性の制約を設ける理由: 関連を無向グラフとして単純に探索すると、`CR1 → TR1 → OBJ1 ← TR2 ← CR2` のように兄弟要素を経由して、本来関係のない要求と教材が「つながっている」と誤判定される。上流→下流の単調な経路に限定することで、意味のある追跡だけを残す。同種の項目間(詳細化)は横方向として辿ることを許す。

| 用途 | 起点 | 方向 | 経由 | 目的 |
|---|---|---|---|---|
| 要求×教材の間接対応 | CR, TR | 下流 | TR, OBJ, CUR | MAT |
| 対応教材のない到達目標 | OBJ | 下流 | CUR | MAT |
| 評価されない到達目標 | OBJ | 下流 | EX | EV |
| 要求との関係が不明な教材 | MAT | 上流 | CUR, OBJ, TR | TR, CR |
| 変更影響 | CHG の関連先 | 下流 | すべて(CHG, FB を除く) | - |

教材×演習、演習×評価の間接対応は、それぞれ「同じカリキュラム項目または到達目標に紐づく」「同じ到達目標に紐づく」ことで判定する(○ 表示)。

## 5. 履歴・承認・ベースライン

- 操作: create / update / delete / restore / submit / approve / reject / obsolete / reopen / import。
- 差分: `diff_items` が項目スナップショットを比較し、attrs はキー単位で展開する。
- 戻す: 履歴の after スナップショットの内容を `update_item` で書き戻す(戻す操作も履歴に残る)。
- 再承認: 承認済み項目で CONTENT_FIELDS(タイトル、説明、時間、属性)が変わると状態を下書きに戻し、コメントで理由を残す。対応状況・優先度・担当者・タグの変更は再承認不要。
- 楽観的排他: 画面は編集開始時の version を送り、不一致なら 409 を返す。
- ベースライン: その時点の全項目・関連を JSON で保存。`compare_snapshots` で追加・削除・変更を算出する。

## 6. バックアップと復元

| 操作 | 方式 | 安全策 |
|---|---|---|
| DB バックアップ | SQLite オンラインバックアップ API でファイル複製 | ファイル名規則 `ttm-YYYYMMDD-HHMMSS-理由.sqlite3` |
| DB 復元 | バックアップ API で現 DB へ書き戻し | 整合性検査、必須テーブル確認、復元前の自動バックアップ |
| JSON エクスポート | プロジェクト単位 / 全体(項目、関連、履歴、ベースライン) | - |
| JSON インポート(追加) | 新規プロジェクトとして登録。コード重複時は新コードを指定し ID を書き換え | 既存データを変更しない。失敗時は全取消 |
| JSON インポート(置換) | 全プロジェクトを置換 | 実行前の自動バックアップ、画面で確認語入力 |
| プロジェクト削除 | 物理削除 | コード入力による確認、自動バックアップ |

## 7. API 一覧

| メソッド | パス | 内容 |
|---|---|---|
| GET | /api/meta | 種別・状態・関連種別・ルール定義 |
| GET/POST | /api/projects | 一覧 / 作成 |
| GET/PUT/DELETE | /api/projects/{id} | 取得 / 更新 / 削除(`?confirm=コード`) |
| GET/POST | /api/projects/{id}/items | 一覧(`?include_deleted=1`)/ 作成 |
| GET/PUT/DELETE | /api/items/{id} | 詳細(関連・履歴)/ 更新(`expected_version`)/ 論理削除 |
| POST | /api/items/{id}/restore, /approval, /revert | 復元 / 承認操作 / 履歴へ戻す |
| POST | /api/items/bulk-approval | 一括承認操作 |
| GET/POST | /api/projects/{id}/links | 一覧 / 作成 |
| PUT/DELETE | /api/links/{id} | 種別・備考変更 / 解除 |
| GET | /api/projects/{id}/matrix | `?preset=req_mat` (mat_ex, ex_ev) または `?rows=..&cols=..&indirect=1` |
| GET | /api/projects/{id}/analysis | 検出結果と時間集計 |
| GET | /api/projects/{id}/impact?item_id= | 影響分析 |
| GET | /api/projects/{id}/dashboard | 集計 |
| GET | /api/projects/{id}/history | 履歴(`limit`, `offset`) |
| GET/POST | /api/projects/{id}/baselines | 一覧 / 作成 |
| GET | /api/baselines/{id}/diff | 現在(または `?other=`)との差分 |
| GET | /api/projects/{id}/export.xlsx, export.json | Excel / JSON 出力 |
| GET | /api/export.json | 全体 JSON 出力 |
| POST | /api/import | `?mode=add` または `replace`、`&code=` |
| GET/POST | /api/backups | 一覧 / 作成 |
| POST | /api/backups/restore | 復元 |
| POST | /api/samples/reset | サンプル再投入 |

エラーは `{"error": "日本語メッセージ"}` と HTTP 状態(400 入力不正、403 CSRF/Host、404、409 競合・重複、413 サイズ超過、500)で返す。利用者名は `X-TTM-Actor` ヘッダー(URL エンコード)で送る。

## 8. セキュリティ

- 待受は既定で 127.0.0.1。外部公開時は Host 検査を無効化するため、起動時に警告を表示する。
- 変更系メソッドは `X-TTM-Request: 1` を必須とし、他サイトからのフォーム送信(CSRF)を防ぐ。CORS ヘッダーは返さない。
- Host ヘッダー検査で DNS リバインディングを防ぐ。
- CSP(script は自サイトのみ)、X-Frame-Options、nosniff、Referrer-Policy を付与。
- 画面出力はすべてエスケープ(`esc()`)。静的配信はパス正規化後に配信ディレクトリ外を拒否。
- 本文サイズ上限 20MB。

## 9. 拡張ポイント

| 拡張 | 変更箇所 |
|---|---|
| 種別・属性の追加 | `constants.ITEM_TYPES`(rank と fields)。画面は自動追従 |
| 検出ルールの追加 | `analysis.RULES` と `run_rules` |
| 対応表の追加 | `analysis.MATRIX_PRESETS` |
| Excel シートの追加 | `exporter.build_workbook` |
| スキーマ変更 | `db.SCHEMA_VERSION` を上げ、`init_schema` に移行処理を追加 |
