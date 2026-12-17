# アーキテクチャ設計書

## 1. 技術選定

| 観点 | 案A: Python標準ライブラリ + SQLite + 素のJS(採用) | 案B: FastAPI + React | 案C: Electron |
| --- | --- | --- | --- |
| 依存 | なし(AI評価のみ任意で SDK) | pip・npm 依存多数 | npm 依存多数、配布物が大きい |
| 導入の手間 | Python があれば即起動 | ビルド工程・仮想環境が必要 | ビルド・署名が必要 |
| 長期保守 | 標準ライブラリの互換性が高い | ライブラリ更新への追従が必要 | 同左 |
| 機能面の制約 | ルーティング・UI部品を自作 | 豊富 | 豊富、ファイル操作が容易 |

研修環境や社内PCでも追加導入なしで動くこと、外部依存を避けることを優先して案Aを採用した。UI部品は少数(一覧、フォーム、ダイアログ)に限定し、自作のコストを抑えた。

## 2. 全体構成

```
ブラウザ (static/index.html, app.js, style.css)
   │  fetch (JSON, X-ARS-Client ヘッダー)
   ▼
ars/server.py  … HTTPサーバー、ルーティング、エラー変換、CSRF/Host/CSP
   ├─ ars/repo.py        … データアクセス(SQLはここに集約)
   ├─ ars/validation.py  … 入力検証・正規化(列名の別名、日本語の形式名)
   ├─ ars/evaluation.py  … APIを使わない簡易照合(文字バイグラム、数値照合)
   ├─ ars/srs.py         … 間隔反復と習熟度
   ├─ ars/recommend.py   … 前提知識・類似問題の推薦
   ├─ ars/importers.py   … Markdown/CSV/JSON の解析と書き出し
   ├─ ars/backup.py      … エクスポート・バックアップ・復元
   ├─ ars/ai.py          … AI評価(任意、Anthropic SDK)
   └─ ars/db.py          … 接続、スキーマ移行、トランザクション
        ▼
data/ars.sqlite3, data/backups/*.json, data/secrets.json
```

- 書き込み系APIはプロセス内ロックで直列化し、複数更新は `transaction()` で一括確定・一括取消する。
- 画面はハッシュルーティングの単一ページ。DOMは文字列連結ではなく `h()` で生成し、XSSを防ぐ。CSPで inline script/style を禁止している。

## 3. データモデル

| テーブル | 主な列 | 説明 |
| --- | --- | --- |
| domains | id, name(一意・大小無視), description, sort_order, is_sample, archived | 学習分野 |
| questions | id, domain_id, qtype, title, prompt, figure_text, figure_image, model_answer, key_points[JSON], misconceptions[JSON], related, concept, prerequisites[JSON], tags[JSON], difficulty, answer_value, tolerance, unit, source, is_sample, archived | 問題 |
| attempts | id, question_id, answer, explanation, duration_sec, auto_eval[JSON], self_score, checked_points[JSON], confidence, reflection, review_before[JSON], ai_eval[JSON], created_at, rated_at | 解答。自己評価と AI評価は別列 |
| review_state | question_id, ease, interval_days, reps, lapses, mastery, last_score, due_at | 復習スケジュール |
| settings | key, value[JSON] | 表示・AI設定(APIキーは含まない) |
| schema_version | version | スキーマ版 |

設計上の判断:

- 問題・分野は物理削除せずアーカイブする(履歴を保持)。物理削除はサンプル削除のみで、事前に自動バックアップを取る。
- `review_before` に評価前の状態を保存し、同じ解答を再評価しても二重カウントしない。再評価できるのは最新の解答のみ。
- 推薦は「概念(concept)」と「前提知識(prerequisites: 概念名の配列)」で知識の依存関係を表す。問題間の直接リンクではないため、問題の追加・削除に強い。

## 4. 主要アルゴリズム

- 間隔反復: 自己評価 0 は10分後、1 は1日後、2 は 1→3日→間隔×易しさ係数、3 は 3→7日→間隔×係数×1.3(上限365日)。係数は 1.3〜3.0。
- 習熟度: 自己評価/3 の指数移動平均(α=0.5)。0.5未満を「苦手」、0.8以上を「定着」とする。
- 簡易照合: 正規化(NFKC・記号除去)した文字バイグラムの一致率が0.6以上なら「含む」と表示。計算問題は「答え:」行の数値、なければ最後の数値を許容誤差(既定1%)で照合。
- 推薦: 自己評価0-1は前提知識の概念を持つ問題(習熟度の低い順)と同じ形式の類似問題。2-3は同じ概念の別形式を優先。

## 5. API

| メソッド | パス | 内容 |
| --- | --- | --- |
| GET | /api/meta, /api/stats | 形式・タグ・概念一覧、統計と推薦 |
| GET/POST/PUT | /api/domains[/{id}] | 分野 |
| GET/POST/PUT | /api/questions[/{id}] | 問題(`?study=1` で解答を伏せる)、検索・絞込・並替 |
| POST | /api/questions/{id}/archive | アーカイブ・復元 |
| GET | /api/study/queue | 出題キュー(mixed/due/new/weak/random) |
| POST/GET | /api/attempts[/{id}] | 解答の提出・履歴 |
| PUT | /api/attempts/{id}/self | 自己評価(推薦を返す) |
| POST | /api/attempts/{id}/ai | AI評価(任意) |
| GET | /api/recommendations/{id} | 問題別の推薦 |
| POST | /api/import/preview, /api/import/commit | 一括登録 |
| GET | /api/export, /api/export/questions | 全データ / 問題のみ |
| GET/POST | /api/backups, POST /api/restore | バックアップ・復元 |
| POST | /api/samples/load, /api/samples/remove | サンプル |
| GET/PUT | /api/settings, PUT /api/settings/api-key | 設定 |

変更系は `X-ARS-Client: 1` ヘッダー必須。エラーは `{"error": "...", "errors": [...]}` で返す(422=入力不備、404、400、503=AI利用不可)。

## 6. 画面設計

| 画面 | 主な要素 |
| --- | --- |
| ホーム | 復習期限・未学習・苦手・定着・今日の解答数、おすすめ問題、分野別・形式別の習熟度、14日間の解答数 |
| 学習する | 出題条件 → 問題(形式別ガイド、解答欄、自己説明欄、経過時間) → 答え合わせ(自分の解答と模範解答の並置、重要な要素のチェック、誤解しやすい点、関連知識、自己評価、AI評価(任意)、推薦) |
| 問題一覧 | 検索、絞込(分野・形式・難易度・状況・データ種別・タグ・アーカイブ)、並替、キーボード操作 |
| 問題の作成・編集 | 必須項目、図(テキスト・画像)、重要な要素等、概念・前提知識、数値解答 |
| 一括登録 | ファイル/貼付、事前確認表(行番号・エラー・警告・重複)、テンプレート |
| 解答履歴 | 自己評価と AI評価を別列で表示、詳細展開 |
| 学習分野 | 追加・名称変更・アーカイブ |
| 設定・データ | 表示、AI評価、エクスポート、バックアップ・復元、サンプル |

配色は白・濃紺(#17365D)・アクセント青(#0070C0)を基調とし、AI評価は紫系、自己評価は濃紺の左罫線で区別する。角丸・影・グラデーションは使わない。

## 7. AI評価の設計

- 公式 Anthropic Python SDK を任意導入。未導入でも本体は動作し、画面に導入方法を表示する。
- 構造化出力(`output_config.format` の JSON Schema)で score/verdict/不足要素/誤解/次の学習を受け取る。
- 学習者の解答はタグで囲み、その中の指示に従わないよう system で指定する(プロンプトインジェクション対策)。
- 認証は SDK 標準(環境変数 `ANTHROPIC_API_KEY`、`ant auth login` のプロファイル)または画面で保存したキー。
- 拒否・途中終了・認証エラー等は日本語メッセージで返し、学習は自己評価で継続できる。
