# アーキテクチャ (ARCHITECTURE)

## 1. 技術選定

| 観点 | 案A: Python標準ライブラリ + SQLite + 素のJS (採用) | 案B: Node.js + React + SQLite | 案C: ブラウザのみ (IndexedDB) |
|---|---|---|---|
| 追加インストール | 不要 (Python のみ) | npm 依存多数・ビルド必要 | 不要 |
| データ保全 | ファイル単位でバックアップ・復元が容易 | 容易 | ブラウザのデータ削除で消える危険。バックアップはエクスポート頼み |
| 長期保守 | 依存更新の負荷がほぼない | 依存の更新・脆弱性対応が継続的に必要 | 負荷は低い |
| 開発効率 | 画面部品を自作する分やや低い | 高い | 中 |
| テスト | unittest (標準) + 任意の Playwright | Jest 等 | 画面テスト中心 |

採用理由: 「特定技術・外部サービスへの過剰な依存を避ける」「ローカルで利用」「バックアップと復元」の要求に最も適合する。代償は画面部品(表・フォーム・グラフ)の自作だが、小さな共通部品 (`static/js/ui.js`) にまとめて保守性を確保した。

## 2. 構成

```
ap-learning-studio/
├── apls/                 サーバー側 (Python パッケージ)
│   ├── server.py         HTTP サーバー、ルーティング、静的ファイル、セキュリティヘッダー
│   ├── db.py             SQLite スキーマ、接続、トランザクション(再入可能)
│   ├── syllabus.py       シラバス Ver.7.2 の知識体系、科目Bの分野、試験形式
│   ├── constants.py      理解度・段階・誤答原因などの列挙値
│   ├── validation.py     入力検証、例外、日付(テスト用に固定可能)
│   ├── services.py       業務ロジック (概念・参考書・問題・演習・復習・記録・設定)
│   ├── scheduler.py      復習スケジューラ (純粋関数)
│   ├── planner.py        学習プログラム生成 (ルールベース)
│   ├── analytics.py      分野別・期間別・誤答原因・苦手分野の集計
│   └── backup.py         エクスポート/インポート、バックアップ/復元、サンプル管理
├── static/               画面 (ビルド不要の ES Modules)
│   ├── index.html
│   ├── css/app.css       配色・レイアウト (ライト/ダーク、簡潔/詳細、タブレット)
│   └── js/
│       ├── app.js        状態管理、ハッシュルーター、キーボード操作
│       ├── ui.js         DOM生成、API呼出し、表、フォーム、ダイアログ
│       └── views/*.js    各画面
├── samples/sample_data.json   架空のサンプルデータ
├── scripts/              起動・テストスクリプト
├── tests/                単体・APIテスト (unittest)、e2e/ 画面テスト (Playwright)
└── data/                 実行時データ (Git 管理外)
```

層の依存方向: `server → services / planner / analytics / backup → db, scheduler, validation, constants, syllabus`。画面は HTTP JSON API のみに依存する。

## 3. データモデル

```
syllabus_nodes (id, parent_id, level[field|major|middle|minor], code, name, sort_order)
      ↑ syllabus_id
concepts (id, name, syllabus_id, summary, detail, keywords, understanding 0-4, my_explanation, is_sample)
  ├─ concept_prereqs (concept_id → prereq_id)      前提関係 (DAG、循環禁止)
  ├─ understanding_logs (concept_id, level, prev_level, note, logged_on)
  ├─ section_concepts (section_id, concept_id)
  └─ question_concepts (question_id, concept_id)
books (id, title, author, publisher, edition, total_pages, owned, note, is_sample)
  └─ book_sections (book_id, title, page_start, page_end, syllabus_id, status, in_scope, read_on, sort_order)
questions (id, exam_part[A|B], source, title, syllabus_id, b_field, stage 0-4, memo, explanation, book_ref, is_sample)
  └─ attempts (question_id, attempted_on, result, stage_before, stage_after, minutes, score, error_cause, note)
review_items (item_type[concept|question], item_id, due_on, interval_days, ease, reps, lapses, last_rating)
  └─ review_logs (review_item_id, reviewed_on, rating, interval_days)
study_sessions (studied_on, minutes, exam_part, activity, syllabus_id, book_id, note)
plans (plan_date, mode[full|short|min], title, content JSON, status, reflection)
settings (key, value) / meta (schema_version, syllabus_version)
```

- 全利用者テーブルに `is_sample` を持ち、サンプルと実データを区別する。サンプル問題への演習記録はサンプル扱い。
- 外部キー制約 (`PRAGMA foreign_keys=ON`) と CHECK 制約で整合性を担保する。
- シラバスは起動時に投入 (版が変われば更新)。概念・問題は小分類または中分類に紐づく。

## 4. 主要アルゴリズム

### 4.1 復習スケジューラ (scheduler.py)
SM-2 を簡略化した間隔反復。評価 0 忘れた / 1 あいまい / 2 できた / 3 余裕。
- 忘れた: 間隔1日、連続成功回数0、易しさ係数 −0.2
- あいまい: 間隔×1.2 (最低1日)、係数 −0.15
- できた: 1日 → 3日 → 前回間隔×係数
- 余裕: 「できた」の間隔×1.3、係数 +0.15
- 係数は 1.3〜3.0、間隔上限は180日
演習結果・理解度記録からも自動で評価を推定する (不正解→忘れた、自力説明可能→余裕 など)。復習で概念を「忘れた」と評価すると理解度を2に戻す。

### 4.2 苦手度 (analytics.py)
中分類ごとに、学習済み概念の平均理解度(重み0.4)、演習済み問題の平均段階(0.4)、直近60日の正答度(0.2)を、データのある項目だけで加重平均して習熟度とし、苦手度 = 1 − 習熟度。未学習(理解度0)の概念だけの分野は「未着手」として苦手度を算出しない。根拠 (誤答率・前提未習得・復習超過・再現率・平均理解度) と推奨行動 (最多の誤答原因の改善策など) を併記する。

### 4.3 学習プログラム生成 (planner.py)
1. 時間配分テンプレート (通常版180 / 短縮版60 / 最小版15分)。試験30日前以内は演習比率を上げる
2. 復習期限の来た項目を最優先 (複数日生成時は日をまたいで重複させない)
3. 重点分野: 苦手度0.25以上の分野 → 未着手分野 (参考書の節が登録済みの分野を優先) → 習熟分野 の順に日替わり
4. 対象概念: 重点分野で理解度3未満の概念を、前提概念が先に来る順 (深さ優先のトポロジカル順) で選ぶ。分野外でも未習得の前提を先頭に含める
5. 教材: 対象概念に紐づく未読の節 → 分野の未読の節 (要再読・読書中を優先)
6. 確認問題: 対象概念に紐づく問題 → 分野の問題。段階 1→2→0→3 の順。科目Bは選択予定分野のうち関連分野から
7. 学習目標・成果物は対象に応じて文章化 (目標は「説明できる」「自力正解する」など再現性の表現)
外部AIは使わない。生成結果はJSONで保存し、Markdown出力・印刷に対応。

### 4.4 前提マップのレイアウト (views/graph.js)
表示対象内での最長前提経路長で層を決め、左→右に配置。層内の順序は重心法を6往復して交差を減らす。接続線は直角の折れ線。

## 5. API 一覧 (抜粋)

| メソッド | パス | 内容 |
|---|---|---|
| GET | /api/meta | 列挙値・シラバス・試験形式 |
| GET | /api/syllabus | 集計付き知識体系ツリー |
| GET/POST | /api/concepts | 一覧(q, syllabus_id, level, sample, sort)・登録 |
| GET/PUT/DELETE | /api/concepts/{id} | 詳細・更新・削除 |
| POST | /api/concepts/{id}/understanding | 理解度の記録 |
| GET/POST | /api/books, /api/books/{id}/sections | 参考書・節 |
| PUT/DELETE | /api/sections/{id} | 節の更新・削除 |
| GET/POST | /api/questions | 問題一覧・登録 |
| POST | /api/questions/{id}/attempts | 演習の記録 |
| DELETE | /api/attempts/{id} | 最新の演習記録の取消 |
| GET/POST | /api/reviews, /api/reviews/{id} | 期限到来の復習・評価 |
| POST | /api/plans/generate | 学習プログラム生成 |
| GET/PUT/DELETE | /api/plans/{id} | 計画の参照・進捗/振り返り・削除 |
| GET | /api/analytics/{overview,fields,weakness,period,errors,bfields} | 分析 |
| GET | /api/export | 全データのJSON |
| POST | /api/import/validate, /api/import | 検証・置換インポート |
| GET/POST | /api/backups, /api/backups/restore | バックアップ一覧・作成・復元 |
| POST | /api/sample/load, /api/sample/clear | サンプルの読込・削除 |

一覧・分析系は `sample=include|exclude|only` でサンプルの扱いを切り替える。エラーは `{"error": "日本語メッセージ", "field": "項目名"}` で返す。

## 6. セキュリティ・プライバシー

- 既定で 127.0.0.1 のみで待受。Host ヘッダーが許可リスト外なら403 (DNSリバインディング対策)
- Content-Security-Policy `default-src 'self'` (インラインスクリプト不可)、X-Content-Type-Options、Referrer-Policy
- 画面は文字列を textContent で挿入し、HTML として解釈しない
- 静的ファイルは static/ 配下に限定 (パス正規化後に親ディレクトリを確認)
- JSONのみ受付 (Content-Type 検証、20MB上限)
- APIキー・認証情報は扱わない。外部通信なし

## 7. 拡張の指針

- スキーマ変更時は `db.SCHEMA_VERSION` を上げ、`init_schema` に移行処理を追加する
- シラバス改訂時は `syllabus.py` を更新し `SYLLABUS_VERSION` を変える (起動時に自動反映。既存ノードIDは維持すること)
- 外部AI連携を追加する場合は、APIキーを環境変数から読み、未設定時は現行のルールベース・依頼文コピーで動作させる
