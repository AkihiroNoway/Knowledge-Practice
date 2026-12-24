# アーキテクチャ設計書 — AI Output Review Center

版: 1.0.0 / 作成日: 2026-12-17

## 1. 技術選定

### 1.1 比較

評価軸は、依頼の方針(ローカル利用、過剰な依存の回避、変更容易性)に合わせて設定した。

| 案 | 構成 | 導入の手間 | 依存・保守負荷 | オフライン | 拡張性 | 評価 |
|---|---|---|---|---|---|---|
| A | Python 標準ライブラリ(http.server + sqlite3)+ 素の JavaScript | Python のみ | 最小(外部パッケージ0) | 可 | 中 | 採用 |
| B | Flask/FastAPI + React(Vite) | pip + npm + ビルド | 大(数百パッケージ、更新追従) | 可 | 高 | 不採用 |
| C | Electron デスクトップアプリ | 配布物が大きい | 大 | 可 | 高 | 不採用 |
| D | スプレッドシート + マクロ | 低 | 中 | 可 | 低(差分・ゲート・分析が困難) | 不採用 |
| E | SaaS(クラウドDB + Webホスティング) | アカウント・課金 | 中 | 不可 | 高 | 不採用(外部公開・課金・機密データの外部保存が発生) |

採用理由: Python 3.9 以降があれば追加インストールなしで起動でき、研修・社内環境の制約(パッケージ導入不可、オフライン)でも動作する。データは単一の SQLite ファイルで、バックアップ・移行が容易。

代償と別案が優れる条件: 多人数の同時利用、認証、大規模データが必要になった場合は案Bが適する。業務ロジックを `services.py` に分離しているため、HTTP層の差し替えで移行できる(バックログ B-01)。

### 1.2 主な技術

| 領域 | 技術 | 理由 |
|---|---|---|
| サーバー | `http.server.ThreadingHTTPServer` | 標準ライブラリ。ローカル少人数利用に十分 |
| DB | SQLite(WAL、外部キー有効) | 単一ファイル、トランザクション、オンラインバックアップAPI |
| 差分 | `difflib.SequenceMatcher` | 行単位+文字単位差分。外部依存なし |
| 画面 | 素の JavaScript(ES2017)、CSS 変数 | ビルド不要。ハッシュルーティングの SPA |
| AI(任意) | Anthropic 公式 Python SDK | 未導入でも他機能は動作。遅延 import |

## 2. 構成

```
 ブラウザ (static/index.html + js/*.js)
   │  fetch (JSON)  ※変更系は X-AORC-Request ヘッダー必須
   ▼
 server.py ── ルーティング・Host検査・CSP・エラー変換
   │
   ├─ services.py   業務ロジック(成果物/版/要求/レビュー/指摘/判定/ワークフロー/ゲート)
   ├─ diffing.py    差分計算
   ├─ rules.py      自動ルールチェック(API不要)
   ├─ ai_assist.py  プロンプト生成・回答解析・API呼び出し(任意)
   ├─ analytics.py  不備分析・改善提案
   ├─ transfer.py   エクスポート/インポート/CSV/Markdownレポート
   └─ backup.py     バックアップ・復元
   │
   ▼
 data/aorc.db (SQLite)   data/backups/*.db
```

設計方針:

- 業務ルール(状態遷移、完成判定、検証の制約)はすべて `services.py` に集約し、画面は表示と入力に専念する。画面で制御を省略しても、サーバー側で必ず拒否される。
- リクエストごとに DB 接続を開閉し、スレッド間で接続を共有しない。
- 入力検証は `validation.py` に統一し、エラーは `{"error", "details": {"field"}}` 形式で返す。画面は該当入力欄にエラーを表示する。

## 3. データモデル

```
artifacts 1─* versions 1─* reviews 1─* findings 1─* finding_verifications
    │            │            ├─* review_scores ─ criteria
    │            │            └─* requirement_checks ─ requirements
    ├─* requirements
    ├─* artifact_criteria ─ criteria
    ├─* decisions (version_id, gate_snapshot)
    └─* events
improvements(改善策)  settings(設定)  schema_meta(スキーマ版)
```

| テーブル | 主な列 | 補足 |
|---|---|---|
| artifacts | title, artifact_type, author, purpose, audience, tags, confidentiality, status, is_sample, archived | status はワークフロー操作で自動更新 |
| versions | version_no, version_label, content, content_format, ai_model, prompt, generated_at, created_by, change_note | レビュー済みの版は本文変更不可 |
| requirements | kind(要求/完成条件/制約), priority(必須/推奨/任意), text, verification | |
| criteria | key, name, description, is_builtin, active | 既定8観点は削除不可・無効化可 |
| reviews | version_id, round_no, review_type, reviewer, summary, verdict, status | review_type で独立/参考を区別 |
| review_scores | review_id, criterion_id, score(1〜5), comment | |
| requirement_checks | review_id, requirement_id, result(充足/一部/未充足/対象外) | |
| findings | finding_no, source, location, problem, evidence, impact, suggestion, severity, priority, defect_type, status, fixed_in_version_id, resolution_note | 成果物内で通し番号 F-001 |
| finding_verifications | finding_id, review_id, version_id, result, note, verified_by | 再レビューの検証履歴 |
| decisions | version_id, decision, reason, judged_by, gate_snapshot | 判定時の条件評価をJSONで保存 |
| events | artifact_id, entity_type, action, summary, actor | 操作履歴 |

### 3.1 指摘の状態遷移

```
                 (独立レビューで登録)
 [候補] ─採用→ [未対応] ─修正版で修正済に→ [修正済・未検証] ─検証済→ [検証済]
   │  (AI/ルール)    │                          │
   └─不採用→[不採用]  └─対応不要(理由必須)       └─再指摘(内容必須)→ [再指摘] ─修正版→ …
```

- 検証済への変更は独立レビューの「検証」操作でのみ可能。
- 採用済みの指摘は削除できない(不採用・対応不要として理由を残す)。

### 3.2 完成判定ゲート(最新版に対して評価)

| 条件 | 種別 |
|---|---|
| バージョンが登録されている | 必須 |
| 最新版に完了済みの独立レビューがある | 必須 |
| 要求・完成条件が1件以上ある | 必須 |
| 「必須」の要求がすべて充足(最新版の独立レビューで判定) | 必須 |
| 選択した評価観点がすべて評価済み(最新版の独立レビュー) | 必須 |
| 致命・重大の指摘がすべて検証済/対応不要/不採用 | 必須 |
| 推奨・任意の要求の充足、低評点(2以下)、軽微の未解決、未採否の候補、根拠・修正案の未記入 | 警告 |

必須条件が1つでも未充足なら「完成(合格)」は記録できない。条件付き完成・差戻し・保留は理由の記入を条件に記録できる。

## 4. API 一覧(抜粋)

| メソッド | パス | 内容 |
|---|---|---|
| GET | /api/meta | 列挙値、評価基準、AI状態、設定 |
| GET/POST | /api/artifacts | 一覧(q, type, status, sample, archived, sort, order)/登録 |
| GET/PUT/DELETE | /api/artifacts/{id} | 詳細(ワークフロー・ゲート含む)/更新/削除(タイトル確認+自動バックアップ) |
| POST | /api/artifacts/{id}/versions | 版の登録(fixed_finding_ids で修正済に) |
| POST | /api/artifacts/{id}/requirements | 要求の登録 |
| PUT | /api/artifacts/{id}/criteria | 評価基準の選択 |
| POST | /api/artifacts/{id}/reviews | レビュー開始 |
| GET/PUT | /api/reviews/{id} | レビュー(前回指摘 carry_over を含む)/評点・充足・総評・判定 |
| POST | /api/reviews/{id}/complete, /reopen | 完了/再開 |
| POST | /api/reviews/{id}/findings | 指摘登録 |
| GET | /api/findings | 横断検索(status=unresolved/closed 等) |
| PUT | /api/findings/{id} | 指摘の更新 |
| POST | /api/findings/{id}/verify, /adopt | 検証/候補の採否 |
| GET | /api/diff?from=&to= | 差分(JSON)、/api/diff.txt(unified diff) |
| POST | /api/artifacts/{id}/decisions | 完成判定 |
| POST | /api/artifacts/{id}/rule-check | 自動ルールチェック |
| GET | /api/artifacts/{id}/ai-prompt | AIレビュー用プロンプト |
| POST | /api/artifacts/{id}/ai-import, /ai-run | 回答取り込み/API実行 |
| GET | /api/analytics, /api/analytics.md | 分析/改善レポート |
| GET/POST/PUT/DELETE | /api/improvements | 改善策 |
| GET | /api/export.json, /api/findings.csv, /api/artifacts/{id}/report.md | 出力 |
| POST | /api/import | 取り込み(追加のみ、自動バックアップ) |
| GET/POST | /api/backups, /restore, /download, /upload | バックアップ |
| POST/DELETE | /api/sample/load, /api/sample | サンプルの読込/削除 |

## 5. セキュリティ設計

| 脅威 | 対策 |
|---|---|
| 外部からの接続 | 既定で 127.0.0.1 のみ待ち受け。それ以外を指定すると警告 |
| CSRF(悪意あるサイトからの変更要求) | 変更系APIに独自ヘッダー `X-AORC-Request: 1` を必須化(単純リクエストでは付与できない) |
| DNSリバインディング | Host ヘッダーを localhost / 127.0.0.1 / [::1] に限定(`AORC_ALLOWED_HOSTS` で追加可) |
| XSS | 画面は DOM API と textContent のみで描画(innerHTML 不使用)。CSP `default-src 'self'`、インラインスクリプト禁止 |
| クリックジャッキング | `X-Frame-Options: DENY`、CSP `frame-ancestors 'none'` |
| パストラバーサル | 静的ファイルは static 配下に限定。バックアップ名は厳格な正規表現で検証 |
| SQLインジェクション | すべてパラメータ化クエリ。並べ替え列はホワイトリスト |
| CSV数式インジェクション | `= + - @` で始まるセルに `'` を付与 |
| 不正なDBファイルの復元 | SQLiteヘッダー、integrity_check、必須テーブルを検査 |
| APIキー漏えい | キーは環境変数/SDKプロファイルのみ。DB・エクスポート・ログ・画面に出さない |
| 機密成果物の外部送信 | 「機密」区分は確認なしにAPI送信しない。エクスポートで本文・プロンプトを除外可能 |
| ルールチェック結果からの二次漏えい | 検出した秘密情報・個人情報はマスクして記録 |

認証機能はない(ローカル単独利用の前提)。ネットワーク公開時のリスクは README と起動時の警告で明示する。

## 6. 画面構成

| 画面 | ルート | 主な機能 |
|---|---|---|
| ダッシュボード | #/ | 件数、未解決の致命・重大、要対応成果物、最近の操作 |
| 成果物一覧 | #/artifacts | 検索・絞り込み・並べ替え |
| 成果物登録 | #/artifacts/new | 基本情報・初版・要求・評価基準を一括登録 |
| 成果物詳細 | #/artifacts/{id}?tab= | 8工程の進捗バー、9タブ(概要/版/要求/評価基準/レビュー/指摘/差分/判定/履歴) |
| レビュー作業 | #/reviews/{id} | 本文(行番号クリックで指摘)、前回指摘の検証、指摘、評点・充足・判定 |
| 指摘一覧 | #/findings | 全成果物横断の検索・絞り込み・CSV |
| 分析・改善 | #/analytics | 集計、繰り返し不備、自己評価との差、改善提案、改善アクション |
| 評価基準 | #/criteria | 既定・独自観点の管理 |
| データ管理 | #/data | エクスポート、取り込み、バックアップ・復元、サンプル |
| 設定 | #/settings | レビュアー名、AIモデル、テーマ、文字サイズ、AI状態 |

デザイン方針: 濃紺(#17365D)を主色、アクセント1色、白・灰基調。角丸・影・グラデーションを使わず、罫線と余白で構造を示す。重大度や状態は色に加え必ず文字ラベルで示す。

## 7. 将来の移行

- スキーマ版は `schema_meta.schema_version` で管理し、変更時は起動時マイグレーションを追加する。
- エクスポート形式は `format_version` を持ち、新しい形式のファイルは古いアプリで取り込まない。
