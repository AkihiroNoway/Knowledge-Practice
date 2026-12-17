# アーキテクチャ(ARCHITECTURE)

## 1. 技術選定

| 候補 | 長所 | 短所 | 判断 |
|---|---|---|---|
| Node.js 標準ライブラリ + 素の ES Modules(採用) | 依存ゼロ、インストール不要、長期保守が容易、ブラウザとサーバーで同じロジックを共有可能 | UI 部品を自作する必要 | 研修・個人利用でのセットアップ容易性と保守性を最優先し採用 |
| React/Vite + SQLite | 部品が豊富、クエリが柔軟 | npm 依存・ビルド工程・ネイティブモジュール(SQLite)の導入負荷 | 不採用 |
| Python(Flask/Streamlit) | データ分析が容易 | 仮想環境の準備、UI の自由度(Streamlit) | 不採用 |
| ブラウザのみ(IndexedDB) | サーバー不要 | APIキーを安全に扱えない、ファイルとしてのバックアップが困難 | 不採用 |

保存形式は JSON ファイルとした。データ量の想定(数千〜数万件の実行記録)では全件メモリ保持で十分に高速であり、人が読める形式でバックアップ・移行・差分確認ができる利点を優先した。件数が大幅に増えた場合は SQLite への移行をバックログに記載している。

## 2. 全体構成

```
ブラウザ(SPA, ES Modules)                       Node.js サーバー(127.0.0.1)
┌───────────────────────────────┐        ┌──────────────────────────────────┐
│ views/  画面(ハッシュルーティング)│ HTTP   │ index.js  静的配信・セキュリティ    │
│ state.js ワークスペース全データ保持  │──JSON──│ api.js    REST・参照整合性・業務規則 │
│ core/   純粋関数(サーバーと共有)    │        │ validate.js 入力検証(ホワイトリスト)│
│   template / analysis / diff ...  │        │ store.js  原子的保存・バックアップ   │
└───────────────────────────────┘        │ providers.js 外部AI API(任意)      │
                                          └──────────┬───────────────────────┘
                                                     │
                              data/workspaces/*.json, data/backups/<ws>/*.json
```

- `public/js/core/` は DOM に依存しない純粋関数で、ブラウザとサーバー(コスト推定)とテストで共有する。
- クライアントは起動時と更新後にワークスペース全体を取得し、集計はクライアント側で行う。
- サーバーは書き込みをワークスペース単位で直列化し、一時ファイル + fsync + rename で原子的に保存する。

## 3. ディレクトリ

```
ai-prompt-laboratory/
├── server/            index.js, api.js, store.js, validate.js, providers.js, env.js
├── public/
│   ├── index.html, css/app.css
│   └── js/  app.js, api.js, state.js, ui.js, theme-init.js
│       ├── core/      constants, template, condition, analysis, stats, similarity, diff, sensitive, export-md
│       └── views/     dashboard, prompts, experiments, runs, compare, evaluation, analysis, data, help, common
├── sample/sample-data.json   サンプルデータ(scripts/generate-sample.mjs で生成)
├── scripts/           start.sh, start.bat, backup.mjs, generate-sample.mjs
├── tests/  unit/, api/, e2e/
└── docs/   QA_REPORT.md, BACKLOG.md
```

## 4. データモデル

ワークスペース(`main`=実データ、`sample`=サンプル)ごとに1ファイル。

```
Workspace { schemaVersion, workspace, kind: real|sample, settings, prompts[], versions[], experiments[], runs[], rubrics[], evaluations[], blindSessions[] }
```

| エンティティ | 主な項目 | 関係 |
|---|---|---|
| Prompt | title, taskType, purpose, tags[], status(draft/active/archived), sensitivity(normal/confidential) | 1 : N Version |
| Version | promptId, versionNo, systemText, body, variables[{name, description, defaultValue, required}], changeNote, parentVersionId, status(draft/candidate/adopted/rejected) | 本文・変数構成は作成後不変 |
| Experiment | title, objective, hypothesis, taskType, promptVersionIds[], variableSets[{id,label,values}], targets[{id, provider, model, channel, settings}], repetitions, rubricId, constraints, status | 1 : N Run |
| Run | experimentId?, targetId?, variableSetId?, promptId, promptVersionId?, variables{}, systemText, inputText(展開後), provider, model, channel(web/api/other), settings{temperature, topP, maxTokens, effort, mode, other}, executedAt, output, status(ok/error), errorMessage, durationSec, inputTokens, outputTokens, cost, costSource(manual/estimated), fixMinutes, source(manual/api), replicateNo, tags, notes | 1 : N Evaluation |
| Rubric | name, scaleMin, scaleMax, criteria[{key, label, description, weight, anchors{点数: 説明}}] | 評価済みなら尺度変更・観点削除不可 |
| Evaluation | runId, rubricId, sessionId?, evaluator, blind, scores{観点キー: 点数|null}, comment | |
| BlindSession | title, experimentId?, rubricId, evaluator, runIds[](作成時に無作為化し固定), showPrompt, revealed | 開示は取り消し不可 |
| Settings | currency, evaluatorName, taskTypes[], modelCandidates{provider: []}, prices[], profiles[{id, name, weights{}, constraints{maxCost, maxDurationSec, maxFixMinutes}}] | |

### 同一条件の定義(再現性)

`conditionKey = 版ID | 変数値(キー順に正規化) | 提供元 | モデル(小文字・前後空白除去) | 利用経路 | 設定(空値を除外して正規化)`

### スコアの扱い

- 評価値はルーブリックの尺度から 0〜100 に正規化(`(v - min) / (max - min) × 100`)。異なる尺度のルーブリックを横断集計できる。
- 1実行に複数評価がある場合は観点ごとの平均。
- 用途スコアは観点の重み付き平均。未評価の観点は除外し、重みの充足率を表示する。
- 評価済み件数が閾値(既定3)未満の集計行は「参考値」と表示する。

## 5. REST API

すべて `/api/ws/{main|sample}` 配下。本文は JSON。

| メソッド | パス | 内容 |
|---|---|---|
| GET | `/api/health` | 稼働状況・API キー設定有無(値は返さない) |
| GET | `/api/ws/:ws` | ワークスペース全体 |
| POST/PUT/DELETE | `/api/ws/:ws/{prompts,versions,experiments,runs,rubrics,evaluations,blindSessions}[/:id]` | 作成・更新・削除。削除は参照チェックあり。実験は `?cascade=1` で実行記録ごと削除 |
| PUT | `/api/ws/:ws/settings` | 設定 |
| GET | `/api/ws/:ws/export` | エクスポート |
| POST | `/api/ws/:ws/import` | `{mode: replace|merge, data, allowSample}` |
| GET/POST | `/api/ws/:ws/backups` | 一覧・手動作成 |
| POST | `/api/ws/:ws/backups/:name/restore` | 復元(復元前に自動バックアップ) |
| GET | `/api/ws/:ws/backups/:name/download` | バックアップのダウンロード |
| POST | `/api/ws/sample/reset` | サンプル初期化(実データは不可) |
| POST | `/api/ws/:ws/llm/complete` | 外部AI API 実行(任意) |

エラーは `{error, details?, code?}` と HTTP ステータス(400 検証、403 禁止、404、409 競合・参照あり、413、415、503 データ破損)で返す。

## 6. 外部AI API(任意機能)

| 提供元 | エンドポイント | 備考 |
|---|---|---|
| OpenAI | `POST https://api.openai.com/v1/responses` | `instructions`、`max_output_tokens`、`reasoning.effort` |
| Anthropic | `POST https://api.anthropic.com/v1/messages`(`anthropic-version: 2026-10-21`) | この版では temperature/top_p を送ると400になるため送信しない。effort は `output_config.effort` |
| Google | `POST https://generativelanguage.googleapis.com/v1beta/models/{model}:generateContent` | `systemInstruction`、`generationConfig` |

各社 SDK は依存ゼロ方針のため使用せず、Node.js 標準の `fetch` で公式 REST API を呼ぶ。モデルIDは利用者が入力する(候補は設定で管理)。仕様変更時は `server/providers.js` のみを修正すればよい構造にしている。

## 7. セキュリティと保全

| 脅威 | 対策 |
|---|---|
| APIキー漏えい | `.env` のみ、サーバー内で使用、レスポンス・保存データに含めない |
| 他サイトからの操作(CSRF)・DNSリバインディング | Host ヘッダーの許可リスト、Origin 検査、JSON 以外の Content-Type 拒否、127.0.0.1 待受 |
| XSS | 出力時の全面エスケープ(`esc`)、CSP `script-src 'self'` |
| パストラバーサル | 静的配信のルート外拒否、バックアップ名の正規表現検査 |
| 書き込み中断・同時書き込み | 一時ファイル + fsync + rename、ワークスペース単位の直列化キュー |
| 破損データの上書き | 読込失敗時は書き込み停止(503)、復元時に破損ファイルを `corrupt` として退避 |
| 誤削除・誤インポート | 自動バックアップ(削除・インポート・復元・初期化前、日次)、確認ダイアログ、参照中データの削除拒否 |
| サンプルの混入 | ワークスペース分離、サンプルのエクスポートを実データへ取り込む際の確認 |
