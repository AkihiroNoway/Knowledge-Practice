# アーキテクチャ (ARCHITECTURE)

## 1. 技術選定

| 候補 | 利点 | 欠点 | 判定 |
|---|---|---|---|
| Python標準ライブラリ(http.server + sqlite3) + 素のHTML/JS | 追加インストール不要。依存の脆弱性・更新負荷がない。講習環境でも動く | 開発効率はフレームワークより劣る。大規模同時接続には不向き | 採用 |
| Python + FastAPI/Flask + React | 開発効率・拡張性が高い | pip/npm 依存。社内PCや研修環境で導入障壁 | 不採用(将来の選択肢) |
| Electron デスクトップアプリ | 配布形態が分かりやすい | 配布物が大きい。ビルド環境が必要 | 不採用 |
| Node.js + Express | JSで統一できる | npm依存。Node未導入のPCがある | 不採用 |

判断基準は「依存の少なさ」「ローカルで即動くこと」「保守の容易さ」。個人利用規模では標準ライブラリで性能上の問題はない。

## 2. 全体構成

```
ブラウザ (web/index.html, app.js, style.css)
   │  fetch /api/...  (状態変更は X-AISAM ヘッダー必須)
   ▼
aisam/server.py  HTTPサーバー・ルーティング・セキュリティ検査
   │
   ├─ store.py      SQLite 保存層(パッケージ・版・下書き・シナリオ・結果・監査ログ)
   ├─ zipsafe.py    ZIPの安全な解析・ZIP生成
   ├─ checks.py     共通検査・プラットフォーム検査
   ├─ platforms.py  config/platforms/*.json の読込・妥当性確認
   ├─ exporter.py   プラットフォーム別出力・出力レポート
   ├─ diffing.py    ファイル差分・内容差分
   ├─ autocheck.py  規則ベースの判定案(AI API不使用)
   ├─ backup.py     バックアップ・復元
   ├─ frontmatter.py YAMLフロントマターの最小パーサー
   └─ sample.py     サンプルデータ投入・削除
```

## 3. 重要な設計判断

### 3.1 版は不変、原本は版1

- versions テーブルには更新APIを設けない。変更は常に新しい版の追加。
- 取込・新規作成で作られる版1は is_original=1。復元も「新しい版」として記録し、履歴を消さない。
- 版の作成時に変更理由を必須とし、前の版との差分(追加・削除・変更・名前変更、追加行・削除行)を change_detail に保存する。

### 3.2 下書き

- 編集は drafts テーブル(1パッケージ1件)に保存し、確定するまで版を作らない。
- 下書きは基準版(base_version_id)を持ち、確定時に最新版と一致しなければ拒否する(他の取込・復元との競合防止)。
- ファイル保存時に expected_sha を送り、内容が変わっていれば 409 を返す(楽観的ロック)。

### 3.3 内容アドレス方式の保存

- ファイル内容は SHA-256 をキーとして blobs に1回だけ保存し、版・下書きは {パス: {sha, size}} の manifest を持つ。
- 版を重ねても同じ内容は重複保存されない。削除時は参照されない blob を回収する。

### 3.4 ZIPの安全な解析

- ZIPをディスクへ展開しない。メモリ上で検査し、安全なエントリの内容だけを読み出す。
- 宣言サイズを信用せず、上限+1バイトまでしか読まない(偽装されたZIP爆弾対策)。
- 1件でもエラーがあれば何も登録しない(部分的な取込をしない)。

### 3.5 プラットフォーム仕様の分離

- 仕様はコードに書かず config/platforms/<id>.json に置く。各ルールは次を持つ。
  - type(検査の種類。コードが解釈する語彙)、severity、message
  - source(sources 配列内の公式文書ID)、status(verified / unverified)
- プロファイルは spec_checked_on(仕様確認日)と sources(タイトル・URL・確認日・備考)を必須とする。
- platforms.validate_profile が「根拠のないルール」「未知の型」「日付形式」を検出し、設定画面と起動ログに表示する。
- unverified ルールの違反は level=unverified として報告し、合否判定に含めない。

### 3.6 外部AI APIを使わない検証

- 1.0.0 は外部AI APIを呼び出さない。テストは「テストシート出力 → 利用者がAIで実行 → 応答を貼り付け → 規則ベース判定案 → 人が最終判定」の流れ。
- 将来API連携を追加する場合も、この手動経路を代替手段として残す(バックログ B01)。

### 3.7 セキュリティ

| 脅威 | 対策 |
|---|---|
| 外部ネットワークからのアクセス | 既定で 127.0.0.1 のみ待受。別アドレス指定時は警告表示 |
| DNSリバインディング | Host ヘッダーが localhost / 127.0.0.1 / ::1 / 指定ホスト以外なら 403 |
| CSRF | 状態変更(POST/PUT/PATCH/DELETE)は X-AISAM: 1 ヘッダー必須。単純リクエストでは付与できない |
| XSS | 画面はすべて esc() でエスケープ。CSP で script-src 'self'、インラインスタイル・スクリプト禁止 |
| 静的ファイルのパストラバーサル | realpath で web/ 配下に限定 |
| ZIP経由の攻撃 | 3.4 参照 |
| 秘密情報の混入 | 検査で APIキー・トークン・秘密鍵らしき文字列をエラーとして検出 |

### 3.8 並行性

SQLite接続は1本を共有し、API処理は RLock で直列化する。単一利用者のローカル利用では十分で、同時要求による接続状態の競合を防ぐ(E2Eで発見した不具合の修正、品質検査報告書 D02)。

## 4. データモデル

```
packages 1 ─── n versions        (不変。number は連番、is_original は版1)
packages 1 ─── 0..1 drafts       (未確定の編集)
packages 1 ─── n scenarios       (無効化はするが削除しない)
packages 1 ─── n runs ─── n results ─── 1 scenarios
runs     n ─── 1 versions
versions/drafts ── manifest ──> blobs (SHA-256)
audit_log                         (全操作の記録)
meta                              (schema_version)
```

| 表 | 主な列 |
|---|---|
| packages | name(一意・小文字英数字とハイフン), display_name, kind, description, tags(JSON), is_sample, archived |
| versions | package_id, number, parent_id, manifest(JSON), manifest_sha, is_original, source(import/edit/restore/template/sample), reason, change_summary, change_detail(JSON), import_report(JSON) |
| drafts | package_id, base_version_id, manifest |
| blobs | sha, size, content |
| scenarios | category(normal/boundary/error/conflict/missing_info/unintended), priority, input, context, expected(JSON), forbidden(JSON), active |
| runs | version_id, platform, model, executor, note |
| results | run_id, scenario_id, verdict(pass/partial/fail/blocked/not_run), response, auto_check(JSON), note |
| audit_log | at, action, package_id, detail |

## 5. 種別と本体ファイル

| 種別 | 本体ファイル | 主な出力先 |
|---|---|---|
| スキル | SKILL.md | Agent Skills 標準 / Claude / ChatGPT・Codex / Copilot スキル / GPT手動設定 |
| エージェント | AGENT.md | Copilot カスタムエージェント / GPT手動設定 |
| カスタム指示 | INSTRUCTIONS.md | copilot-instructions.md / *.instructions.md / AGENTS.md / GPT手動設定 |
| プロンプト | PROMPT.md | Copilot プロンプトファイル / GPT手動設定 |

## 6. 画面構成

```
┌ ヘッダー: 新規作成 / ZIP取込 / バックアップ / 仕様設定 / 表示切替 / ヘルプ
├ 左: 検索・種別・データ区分・並べ替え・アーカイブ・タグ → パッケージ一覧
└ 右: パッケージ見出し・操作 / 下書きバー
      タブ 1ファイル(ツリー+エディタ) 2検査 3版・差分 4テスト(シナリオ・結果・回帰) 5出力 6履歴
```

## 7. API 一覧(抜粋)

| メソッド | パス | 用途 |
|---|---|---|
| POST | /api/import/analyze | ZIP解析のみ(登録しない) |
| POST | /api/packages/import | ZIPから登録(原本) |
| POST | /api/packages | テンプレートから新規作成 |
| GET | /api/packages | 一覧(q, kind, tag, sample, archived, sort) |
| GET | /api/packages/{id}/tree, /file | ツリー・ファイル(version=latest/draft/版ID) |
| PUT | /api/packages/{id}/draft/file | 下書きへ保存(expected_sha) |
| POST | /api/packages/{id}/draft/commit | 版として確定(reason必須) |
| POST | /api/packages/{id}/import-version | ZIPから新しい版 |
| POST | /api/packages/{id}/versions/{vid}/restore | 版の復元 |
| GET | /api/packages/{id}/diff | 差分(old, new=版ID/draft) |
| GET | /api/packages/{id}/check | 検査(version, platforms) |
| GET | /api/packages/{id}/export | 出力(platform, version, allow_errors, mode=preview/report) |
| GET/POST/PUT | /api/packages/{id}/scenarios... | シナリオ |
| GET/POST | /api/packages/{id}/runs..., /regression | 結果・回帰 |
| GET/POST | /api/backups... | バックアップ・復元 |
