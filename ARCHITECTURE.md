# アーキテクチャ — NoWay Knowledge Cockpit

## 1. 技術選定

### 1.1 比較

| 観点 | 採用案: Python 標準ライブラリ + SQLite + 素の JS | 案B: FastAPI + React(Vite) | 案C: Electron + SQLite | 案D: Notion 等の SaaS |
|---|---|---|---|---|
| 導入の手間 | Python のみ。pip 不要 | pip + npm + ビルド | npm + ネイティブモジュール | アカウントのみ |
| 実行時依存 | なし | 多い(フレームワーク更新の追従が必要) | 多い(Chromium 同梱、約150MB) | サービス継続に依存 |
| ローカル完結 | 完全 | 完全 | 完全 | 不可 |
| データの所有 | 1ファイル(SQLite)を自分で保持 | 同左 | 同左 | 事業者側 |
| 画面の表現力 | 中(手書き DOM) | 高 | 高 | 中(定型) |
| 長期保守 | 高(標準ライブラリは後方互換が強い) | 中 | 中 | 事業者次第 |
| 他アプリ連携 | REST + JSON で可 | 同左 | IPC/HTTP | API 制約あり |

### 1.2 結論

個人用で長期に使い続けること、ローカル完結とデータ所有、依存の少なさを最重視し、採用案を選んだ。代償は画面実装の手間(仮想 DOM なし)で、汎用リソース画面(項目定義から一覧・編集フォームを自動生成)により緩和している。利用者が数千件を超え UI が複雑化した場合は、API を保ったまま画面だけを他技術へ置き換えられる。

| 技術 | 版 | 用途 |
|---|---|---|
| Python | 3.10 以上(3.13 で検証) | HTTP サーバー(http.server)、業務処理 |
| SQLite | 3.30 以上(NULLS LAST を使用) | 永続化(WAL モード) |
| HTML/CSS/JavaScript | ES2020 モジュール、ビルドなし | 画面 |
| Playwright(任意) | テスト時のみ | E2E テスト |
| anthropic SDK(任意) | 外部AIを使う場合のみ | Claude API 呼び出し |

## 2. 全体構成

```
ブラウザ(static/)                         サーバー(app/)
┌─────────────────────────┐   HTTP/JSON   ┌───────────────────────────────────┐
│ app.js      ルーティング・ショートカット │ ───────────▶ │ server.py  ルーティング・検証・セキュリティ │
│ views/                                  │  /api/v1/... │ core.py    ユースケース(App)           │
│  dashboard.js  ダッシュボード            │              │ resource.py 汎用CRUD・入力検証          │
│  resource.js   汎用 一覧+編集            │              │ modules/   機能モジュール定義            │
│  extensions.js モジュール固有の追加機能  │              │ services/  ダッシュボード・移行・AI      │
│  data.js / help.js                      │              │ db.py      接続・マイグレーション・バックアップ │
└─────────────────────────┘              └───────────────┬───────────────────┘
                                                                   │
                                                  data/cockpit.db(SQLite)
                                                  data/backups/kc-*.db
```

### 2.1 層の責務

| 層 | ファイル | 責務 |
|---|---|---|
| 表示 | static/ | 画面描画、入力、キーボード操作。値の正当性は最終的にサーバーが判定する |
| HTTP | app/server.py | URL の解釈、Host/CSRF 検証、JSON の入出力、エラーの HTTP 変換 |
| ユースケース | app/core.py | トランザクション、事前バックアップ、横断処理の呼び出し。HTTP に依存しない(CLI・テスト・将来の連携アプリから再利用可) |
| ドメイン | app/resource.py, app/modules/ | 項目定義、入力検証、モジュール別の業務ルール |
| 横断サービス | app/services/ | ダッシュボード集計、横断検索、期間集計、エクスポート/インポート、AI |
| 永続化 | app/db.py | 接続設定、マイグレーション、バックアップ/復元 |

## 3. モジュール設計

各モジュールは `MODULE`(表示名等)、`RESOURCES`(項目定義)、`MIGRATIONS`(スキーマの版管理)を持つ独立した Python ファイルである。`app/modules/__init__.py` に登録すると、API(/api/v1/r/<resource>)、一覧・編集画面、エクスポート、CSV、横断検索が自動的に有効になる。

| モジュール | リソース | 主な業務ルール |
|---|---|---|
| projects | projects, tasks | 期限 ≧ 開始日、完了時に進捗100%、タスク完了時に完了日時を自動記録/解除 |
| learning | learning_plans, learning_logs | 目標日 ≧ 開始日、学習日は未来不可、時間 1〜1440 分、累計時間・最終学習日を計算 |
| knowledge | notes | 種別と整理状態、未処理をダッシュボードへ |
| reading | books | 読了日 ≧ 開始日、現在ページ ≦ 総ページ、読了時に現在ページ=総ページ |
| ai | ai_requests | 目的・状態・評価、関連プロジェクト |
| reviews | reviews | 週次は月曜・月次は1日始まり、同一周期・同一期間の重複不可 |
| interests | interests | 問い・活動記録・次の一歩 |

### 3.1 モジュールの追加手順

1. `app/modules/<name>.py` を作り、`MODULE`、`RESOURCES`(Field の一覧)、`MIGRATIONS`(`(モジュールID, 1, "CREATE TABLE ...")`)を定義する。共通列は `COMMON_DDL` を使う。
2. `app/modules/__init__.py` の `MODULES` に追加する(参照先モジュールより後)。
3. 画面のサイドバーに出す場合は `static/js/app.js` の `NAV` に1行追加する。固有ボタンが必要なら `static/js/views/extensions.js` の `EXT` に追加する。
4. `tests/test_api.py` の `SchemaConsistencyTest` が項目と列の一致を自動検査する。

### 3.2 スキーマ変更(マイグレーション)

既存モジュールの列追加は、`MIGRATIONS` に版数を増やした行(例: `("projects", 2, "ALTER TABLE projects ADD COLUMN ...")`)を追加する。起動時に未適用分のみ適用し、既存データがある場合は適用前に `kc-*-pre-migration.db` を自動作成する(テストで確認済み)。

## 4. データモデル

### 4.1 共通列(全テーブル)

| 列 | 型 | 説明 |
|---|---|---|
| id | INTEGER PK | 端末内の連番。画面・API の参照に使用 |
| uid | TEXT UNIQUE | 不変ID(UUID)。エクスポート/インポート、他アプリ連携の参照に使用 |
| is_sample | INTEGER | 1 = サンプルデータ |
| created_at / updated_at | TEXT | ISO 8601(タイムゾーン付き) |
| deleted_at | TEXT NULL | ゴミ箱へ移動した日時(論理削除) |

### 4.2 関連

```
projects 1 ──< tasks            (tasks.project_id, 任意)
projects 1 ──< notes            (notes.project_id, 任意)
projects 1 ──< ai_requests      (ai_requests.project_id, 任意)
learning_plans 1 ──< learning_logs (learning_logs.plan_id, 必須)
learning_plans 1 ──< notes      (notes.plan_id, 任意)
books, reviews, interests       (独立)
```

- タグは JSON 配列文字列で保存する(例: `["Java","研修"]`)。カンマ・引用符・改行は使用不可。
- 列挙値(状態、優先度等)は項目定義の順序で並べ替える(優先度は 高→中→低)。
- 完全削除時: 任意参照は NULL にして参照元を残す。必須参照(学習記録→学習テーマ)がある場合は完全削除を拒否する。

各テーブルの列は `app/modules/*.py` の Field 定義と MIGRATIONS を正とする。`GET /api/v1/meta` でも取得できる。

## 5. API

ベース URL: `http://127.0.0.1:8765/api/v1`。応答は JSON(UTF-8)。更新系(POST/PATCH/DELETE)は `X-KC-Client` ヘッダー(任意の値)が必須。

| メソッド | パス | 内容 |
|---|---|---|
| GET | /health | 稼働確認 |
| GET | /meta | 版、スキーマ版、モジュール、全リソースの項目定義、AI 設定状態 |
| GET | /r/{resource} | 一覧。q(AND検索), 列挙項目(`|`区切りで複数), ref項目(`none`で未設定), tags, `<日付>_from/_to`, today, sort, order, sample(all/real/sample), trash, limit(≦1000), offset |
| POST | /r/{resource} | 作成 |
| GET | /r/{resource}/{id} | 取得(参照先の `<項目>__title` / `__uid` / `__deleted` と計算列を含む) |
| PATCH | /r/{resource}/{id} | 部分更新。`_expected_updated_at` を付けると他画面での更新を検出(409) |
| DELETE | /r/{resource}/{id} | ゴミ箱へ移動。`?purge=1` でゴミ箱内のものを完全削除 |
| POST | /r/{resource}/{id}/restore | ゴミ箱から復元 |
| GET | /dashboard | ダッシュボード集計 |
| GET | /search?q= | 横断検索 |
| GET | /reviews-summary?period=&start= | 期間実績の集計 |
| POST | /ai/assist | {action: summarize/keywords/prompt/run, text, purpose, title} |
| GET | /export | JSON エクスポート(include_sample=1 でサンプル含む)。format=csv&resource= で CSV |
| POST | /import | JSON インポート(事前バックアップ、全件検証後に一括反映) |
| POST / DELETE | /samples | サンプル読込 / サンプル一括削除 |
| GET / POST | /backups | 一覧 / 作成 |
| POST | /backups/{name}/restore | 復元(復元前に現在の DB を退避) |
| GET | /backups/{name}/download | ダウンロード |

エラー形式: `{"error": {"code": "validation", "message": "...", "fields": {"項目": "理由"}}}`。HTTP 400(検証)、403(Host/CSRF)、404、409(競合・ゴミ箱内編集等)、413(サイズ超過)、500。

### 5.1 他アプリとの連携方針

- 読み取り: `/api/v1/meta` で項目定義を取得し、`/api/v1/r/{resource}` を利用する。
- 書き込み: 同じ API に `X-KC-Client: <アプリ名>` を付けて送る。
- 一括移行: エクスポート JSON(`format: noway-knowledge-cockpit-export`)。参照は `<項目名>__uid` で表し、取込先で ID を解決する。同じファイルを再取込しても重複しない(冪等)。
- 将来: Webhook、API トークン、Markdown/Obsidian 形式の入出力を BACKLOG に記載。

## 6. 画面設計

### 6.1 レイアウト

| 幅 | ダッシュボード | 一覧画面 | サイドバー |
|---|---|---|---|
| 1600px 以上(1920×720 等) | 5列・画面の高さいっぱい。列内スクロールでページ全体はスクロールしない | 一覧(可変)+ 編集パネル(560px)を常時並置 | 表示(折りたたみ可) |
| 1280〜1599px(1366×768 等) | 3列 × 2段、ページスクロール | 一覧 + 編集パネル(480px) | 表示 |
| 901〜1279px(タブレット横) | 2列 | 編集パネルは右から重ねて表示 | 表示(160px) |
| 900px 以下(タブレット縦) | 1列 | 同上、フォームは1列 | ≡ ボタンで重ねて表示 |

### 6.2 デザイン方針

- 装飾(影、グラデーション、角丸カード、アイコン)を使わず、罫線・余白・整列・見出しで構造を示す。角は 2px。
- 配色: 主色 #17365D(濃紺)、アクセント #0070C0、罫線 #D9D9D9、本文 #262B31。ダークは低彩度の濃灰(#15191E)基調。長時間の利用を考え、純白・純黒の大面積を避ける。
- 書体: Meiryo UI(未搭載時は Yu Gothic UI 等に代替)。本文 14px、表 13.5px、補足 12px。数値は等幅数字。
- 状態は色だけでなく文字でも示す(「1日超過」「高」「サンプル」「ゴミ箱」)。
- 未保存の変更があると、編集パネル見出しの下線で示し、移動・終了時に確認する。

### 6.3 画面遷移

ハッシュルーティング: `#/dashboard`、`#/r/<resource>`、`#/r/<resource>/<id>`、`#/r/<resource>/new`、`#/data`、`#/help`。URL を共有・ブックマークすると該当レコードを直接開ける。

## 7. セキュリティと情報管理

| 脅威 | 対策 |
|---|---|
| 他端末からのアクセス | 既定で 127.0.0.1 のみ待受。変更時は起動時に警告 |
| DNS リバインディング | Host ヘッダーを localhost/127.0.0.1/[::1](+ KC_ALLOWED_HOSTS)に限定 |
| CSRF(悪意あるサイトからの送信) | 更新系に独自ヘッダー X-KC-Client を必須化(単純フォーム送信では付与できない) |
| XSS | 画面は textContent のみで描画(innerHTML 不使用)、CSP で外部・インラインスクリプトを禁止 |
| パストラバーサル | 静的ファイルは static/ 配下のみ、バックアップ名は正規表現で検証 |
| 大量データ送信 | 本文 5MB(インポート 50MB)上限、413 で接続を閉じる |
| SQL インジェクション | 値はすべてプレースホルダ、並べ替え項目は許可リスト |
| APIキー漏えい | 環境変数/.env のみ。DB・画面・エクスポートに保存しない。.env は .gitignore |
| 外部AIへの機密送信 | 外部AIは既定で無効。有効時も送信前に確認ダイアログ |

## 8. AI 支援の構成

| 機能 | ローカル処理(既定) | 外部AI(KC_AI_PROVIDER=anthropic) |
|---|---|---|
| 要約 | 頻出語スコアによる抽出型要約(元の文を順序どおり抽出) | Claude による要約。失敗時はローカル結果へフォールバック |
| キーワード | 漢字・カタカナ・英数字の連続を語とみなし頻度で抽出 | Claude による抽出 |
| プロンプト雛形 | 目的別テンプレート(教材作成・調査・文章・コード) | 同左(ローカル) |
| 実行 | プロンプトをコピーして任意のAIツールで実行し、結果を貼り付け | Claude Messages API で実行し、生成結果欄へ設定(保存は利用者が確認後) |

外部AIは `anthropic` SDK を任意依存として読み込み、認証情報は SDK が環境変数(または `ant auth login` のプロファイル)から解決する。未導入・未認証・通信失敗のいずれでもアプリは動作を継続する。
