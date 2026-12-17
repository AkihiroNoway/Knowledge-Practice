# アーキテクチャ設計書

## 1. 技術選定

### 1.1 比較

評価軸は、導入の手間、外部依存、長期保守、ローカル完結性、変更容易性とした。

| 案 | 構成 | 導入の手間 | 外部依存 | 長期保守 | ローカル完結 | 判定 |
|---|---|---|---|---|---|---|
| A | Python標準ライブラリ(http.server + sqlite3)+ 素のHTML/CSS/JS | Pythonのみ | なし | 依存更新が不要 | 可 | 採用 |
| B | Flask/FastAPI + React(ビルドあり) | pip、npm、ビルド | 多い | 依存の更新追従が必要 | 可 | 不採用 |
| C | ブラウザ単体(IndexedDB) | 不要 | なし | 可 | 可 | 不採用: CORSによりリンク検査とAI APIの代替が困難、PDFの大容量保存とバックアップが不安定 |
| D | Electron等のデスクトップアプリ | 配布物が大きい | 多い | 重い | 可 | 不採用 |
| E | クラウドSaaS(Notion等)の拡張 | アカウント必要 | 外部サービス | サービス側に依存 | 不可 | 不採用: 要件「ローカル」「外部依存を避ける」に反する |

### 1.2 採用案の代償と、別案が優れる条件

- 標準ライブラリの http.server は高負荷向けではない。個人利用(同時接続数件)を前提とし、多人数で共有する場合はB案(WSGI/ASGIサーバー)へ移行する
- フロントエンドはフレームワークを使わないため、画面が大きく増える場合は保守性が下がる。画面数が現在の2倍を超える段階でコンポーネント化(B案)を検討する
- SQLiteは単一ファイルでバックアップが容易な一方、同時書込は直列化される。個人利用では問題にならない

## 2. 構成

```
ブラウザ (static/index.html, app.js, markdown.js, style.css)
   │  fetch /api/...  (JSON, X-Workbench: 1)
   ▼
workbench/server.py   HTTP サーバー・ルーティング・入出力検証・セキュリティヘッダー
   ├─ db.py         汎用CRUD、入力検証、論理削除、SQLite
   ├─ schema.py     エンティティ定義(単一の情報源。テーブル生成・検証・画面フォームが共有)
   ├─ checks.py     品質検査(32規則)、矛盾候補の抽出。読み取り専用
   ├─ report.py     Markdown生成(区分ラベル、引用番号、参考文献、未確認事項)
   ├─ linkcheck.py  リンク検査(HEAD→GET再試行、並列6)
   ├─ ai.py         AI回答の比較分析(ローカル)、任意の外部API呼び出し
   └─ backup.py     バックアップ、復元、JSONエクスポート・インポート
データ: data/workbench.db, data/files/, data/backups/, data/exports/
```

設計上の要点:

- schema.py のフィールド定義からテーブル作成、サーバー側検証、画面の入力フォームを生成する。項目追加は schema.py の1行で済み、起動時に不足列を自動追加する(前方互換)
- 参照整合性はアプリ側で検証する(論理削除と両立させるため、SQLiteの外部キー制約は使わない)
- 検査とレポート生成は「テーマの全データ(bundle)」を入力とする純粋関数として実装し、単体テストを容易にした

## 3. データモデル

全テーブルに id、created_at、updated_at、deleted_at(論理削除)を持つ。projects 以外は project_id を持つ。

```
projects 1─* questions
projects 1─* hypotheses ─(parent_id)→ hypotheses   対立・代替仮説
projects 1─* sources 1─* evidence
projects 1─* claims ─→ questions, hypotheses
evidence *─* claims / hypotheses   (links: relation=支持|反証|補足)
projects 1─* challenges ─→ claims | hypotheses | テーマ全体, sources
projects 1─* conflicts ─→ sources(A), sources(B)
projects 1─* ai_comparisons 1─* ai_responses
projects 1─* report_sections ─(claim_ids)→ claims
files: 添付PDFのメタデータ(id=UUID, sha256, size)
meta : schema_version, initialized, last_startup_backup
```

| エンティティ | 主な項目 |
|---|---|
| projects | title, purpose, scope, audience, status, tags, due_date, is_sample |
| questions | text, level(主RQ/副RQ), priority, status, answer_summary |
| hypotheses | statement, question_id, role(主仮説/対立仮説/代替仮説), parent_id, status, confidence, plan_method, plan_data, support_criteria, refute_criteria, due_date, result_note |
| sources | title, source_type, url, doi, authors, publisher, published_date, accessed_date, reliability(A〜E/未評価), reliability_note, is_primary, file_id, link_status, link_checked_at |
| evidence | content, kind(6区分), source_id, locator, verified, strength |
| claims | text, kind(6区分), question_id, hypothesis_id, status(未確認/確認済/要修正/撤回), confidence, origin(自分の分析/文献/AI出力/関係者) |
| links | evidence_id, target_type(claim/hypothesis), target_id, relation, note |
| challenges | content, kind(反証/反例/代替説明/方法上の限界/前提への疑問), target_type, target_id, source_id, status, response |
| conflicts | topic, kind(矛盾/数値/定義/時点/方法/解釈の相違), source_a_id, statement_a, source_b_id, statement_b, analysis, status, resolution |
| ai_comparisons | title, prompt, question_id, summary |
| ai_responses | comparison_id, provider(ChatGPT/Claude/Gemini/その他), model, response, obtained_at, method(手動貼付/API), rating_* (1〜5) |
| report_sections | title, level(1〜3), position, purpose, body, claim_ids, status |

記述区分(STATEMENT_KINDS): 事実、引用、推測、仮説、解釈、提案。エビデンスと主張の両方に必須項目として持たせ、画面・レポート・検査で共通に用いる。

## 4. API

| メソッド | パス | 内容 |
|---|---|---|
| GET | /api/schema | エンティティ定義 |
| GET | /api/status | 版、データ保存先、件数、AI設定状況(キーは含まない) |
| GET/POST | /api/projects | テーマ一覧(件数付き)/作成 |
| GET/PATCH/DELETE | /api/projects/{id} | テーマの全データ/更新/ゴミ箱へ |
| GET/POST | /api/projects/{id}/{entity} | 一覧/作成 |
| GET/PATCH/DELETE | /api/{entity}/{id} | 取得/更新/ゴミ箱へ |
| POST | /api/{entity}/{id}/restore | 復元 |
| GET | /api/projects/{id}/checks | 品質検査 |
| GET | /api/projects/{id}/conflict-candidates | 矛盾候補 |
| POST | /api/projects/{id}/linkcheck | リンク検査(情報源を更新) |
| GET/POST | /api/projects/{id}/report | Markdown生成(download=1 でファイル、save で data/exports に保存) |
| POST | /api/projects/{id}/files | PDFアップロード(本文はPDFそのもの、X-File-Name) |
| GET | /api/projects/{id}/search?q= | テーマ内横断検索 |
| GET | /api/projects/{id}/trash, /api/trash | ゴミ箱 |
| GET | /api/files/{file_id} | PDF表示 |
| GET | /api/ai/status, /api/ai/analysis/{comparison_id} | AI設定状況、比較分析 |
| POST | /api/ai/run | 外部API取得(既定は無効で502) |
| GET | /api/export | JSONエクスポート(project_id, include_samples, include_files) |
| POST | /api/import | JSONインポート(新規テーマとして追加) |
| GET/POST | /api/backups | 一覧/作成 |
| POST | /api/backups/restore | 復元(直前に自動退避) |
| POST | /api/samples/load, /api/samples/remove | サンプル読込/ゴミ箱へ |

エラー応答: 400(形式不正)、403(ヘッダー・ホスト不正)、404、413(サイズ超過)、415(PDF以外)、422(検証エラー、errors に項目別メッセージ)、502(外部AI失敗)。

## 5. セキュリティ

| 脅威 | 対策 |
|---|---|
| 他サイトからの書込要求(CSRF) | 変更系APIに X-Workbench: 1 ヘッダーを必須化(単純なフォーム送信では付与できない) |
| DNSリバインディング | Hostヘッダーを 127.0.0.1/localhost/指定ホストに限定 |
| XSS | 動的文字列はすべてエスケープ。CSPで外部・インラインのスクリプトとスタイルを禁止。Markdownプレビューはエスケープ後に限定記法のみ変換し、リンクは http/https のみ |
| パストラバーサル | 静的ファイルは static/ 配下に正規化して限定。PDFは32桁16進のIDのみ受付 |
| 大容量送信 | JSON 30MB、PDF 50MB上限 |
| APIキー漏えい | .env/環境変数のみ。API応答・画面・エクスポートに含めない。.env は .gitignore 済み |
| データ消失 | 論理削除、自動バックアップ、復元前退避、インポートは追加のみ |

## 6. 画面設計

| 画面 | 構成 |
|---|---|
| 共通 | 上部バー(横断検索 Ctrl+K、操作一覧、表示テーマ、設定)、左サイドバー(実データ/サンプル別のテーマ一覧) |
| テーマ一覧 | 表形式。区分・状態で絞り込み、列見出しで並べ替え |
| テーマ画面 | 12タブ: 概要、RQ、仮説・検証計画、情報源、エビデンス、主張と根拠、反証・代替仮説、矛盾・相違点、AI比較、レポート、検査、ゴミ箱 |
| 主張と根拠 | 左に主張一覧、右に選択中の主張の根拠(支持・反証・補足)と反証。2画面分割 |
| 仮説 | 主仮説の下に対立・代替仮説を字下げして表示。検証計画を常時表示 |
| AI比較 | 共通プロンプト、各サービスの回答を横並び。文字数、出典URLの登録有無、ヘッジ・断定表現数、数値を含む記述、固有語 |
| レポート | 左に構成(並べ替え可)と出力オプション、右にプレビュー/Markdownソース |
| 設定 | 表示、サンプル、エクスポート/インポート、バックアップ/復元、ゴミ箱のテーマ、外部AIの状態 |

デザイン方針: 白・灰・濃紺を基調にアクセント1色(#0070C0)。角丸・影・グラデーションを使わない。本文15px、行間1.65。ダーク表示は低彩度の暗灰色背景。

記述区分の表示: 事実=実線、引用=二重線と「」、推測=破線、仮説=点線、解釈=左太線、提案=下太線。いずれも区分名の文字を必ず表示する。
