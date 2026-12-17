# アーキテクチャ

## 1. 技術選定

| 観点 | 採用案: Python 標準ライブラリ + SQLite + 素の HTML/JS | 比較案 A: Flask/FastAPI + React | 比較案 B: Excel/VBA | 比較案 C: クラウド SaaS |
|---|---|---|---|---|
| 導入 | Python のみ。pip 不要 | pip・npm・ビルドが必要 | Office 必須 | アカウント・課金 |
| 依存・保守 | 依存ゼロ。更新追従の負担なし | 依存更新・脆弱性対応が継続的に必要 | マクロ制限・版差 | サービス終了リスク |
| ローカル完結 | 可 | 可 | 可 | 不可 |
| 画面の表現力 | 十分(SPA を手書き) | 高い | 低い | 高い |
| Word/Excel 出力 | OOXML を直接生成(zipfile) | ライブラリで容易 | Excel は容易・Word は困難 | サービス依存 |
| 変更容易性 | 中(コード量はやや増える) | 高 | 低 | 低 |

結論: 研修現場の PC で「インストール不要・ネット不要・長期保守」を最優先し、採用案とした。
Word/Excel は標準ライブラリで OOXML を生成し、テスト時のみ python-docx・openpyxl で読込検証する。

## 2. 構成

```
exam-question-studio/
  eqs/                    アプリ本体(Python パッケージ)
    server.py             HTTP サーバ・ルーティング・App(複合ビュー)
    db.py                 SQLite 接続、スキーマ(user_version で移行管理)
    master.py             試験・試験形式・出題範囲・既定設定のマスタ
    repository.py         問題・レビュー・模擬試験・受験・結果取込の業務ルール
    quality.py            品質チェック(ルールベース)
    textutil.py           正規化・類似度・表記ルール解析
    stats.py              正答率・実測難易度・識別力・誤答肢分析
    builder.py            模擬試験の自動編成
    backup.py             バックアップ・復元・JSON 入出力・サンプル管理
    export_service.py     出力対象の解決と形式選択、控えの保存
    exporters/            HTML・CSV・Word(.docx)・Excel(.xlsx) 生成
  static/                 画面(index.html、app.js、style.css)
  sample/                 サンプル問題(架空)
  tests/                  自動テスト(unittest)、e2e/ 画面スモークテスト
  scripts/                起動・テストスクリプト
  data/                   実行時データ(Git 管理外)
```

処理の流れ: ブラウザ(SPA, ハッシュルーティング) → JSON API(`/api/...`) → Repository / 各ロジック → SQLite。

## 3. データモデル

```
exams 1─* exam_sections            試験と試験形式(問題数・時間の既定値)
exams 1─* syllabus_items           出題範囲(分野・大分類・番号・項目名・根拠資料)
syllabus_items 1─* questions       問題(選択肢は JSON 列)
questions 1─* question_revisions   改訂前スナップショット
questions 1─* review_logs          状態遷移の記録
mock_exams 1─* mock_exam_items *─1 questions   編成時の改訂番号も保持
mock_exams 1─* attempts 1─* responses *─1 questions   アプリ内受験
questions 1─* result_imports       外部実施の集計(回答数・正答数・選択肢別人数)
settings / audit_log               設定と操作記録
```

`questions` の主な列

| 列 | 内容 |
|---|---|
| public_id | 表示用 ID。実データ `Q-{試験}-000001`、サンプル `SMP-{試験}-000001` |
| syllabus_item_id / syllabus_detail | 出題分野・シラバス項目 / 小分類・用語 |
| learning_objective, stem, explanation, prerequisites | 学習目標、問題文、解説、前提知識 |
| choices_json | `[{label, text, is_correct, rationale}]`。rationale が誤答選択肢の解説 |
| estimated_difficulty | 作問時の推定難易度(1〜5)。実測値はここに書き戻さない |
| review_status, reviewer, review_comment | レビュー状態 |
| originality_basis, originality_declared | 作問根拠、オリジナル作問の宣言 |
| is_sample | サンプル区分 |
| revision, deleted_at | 改訂番号、ゴミ箱(論理削除) |

正答率・出題履歴・実測難易度は保存せず、`responses` と `result_imports` から都度算出する(二重管理による不整合を防ぐ)。

## 4. 主要ロジック

### 4.1 品質チェック(`quality.py`)

| コード | 重大度 | 判定方法 |
|---|---|---|
| E001 | エラー | 問題文・解説・学習目標・シラバス項目・選択肢本文の未入力、選択肢 2 未満 |
| E002 / E003 | エラー | 正答 0 件 / 2 件以上(解答の一意性) |
| E004 | エラー | 選択肢の同一(NFKC 正規化・小文字化・空白と句読点除去後に一致) |
| E005 | エラー | 選択肢ラベルの重複 |
| E006 | エラー | 解説中の「正解は○」「正答は○」が設定正答と不一致 |
| E007 | エラー | オリジナル作問の宣言なし、作問根拠なし |
| E008 | エラー | 問題文と選択肢集合が正規化後に同一の問題が他にある |
| W101 | 警告 | 選択肢の類似度(difflib)がしきい値以上(12 文字以上の選択肢のみ) |
| W102 | 警告 | 誤答選択肢の解説が未入力 |
| W103 | 警告 | 選択肢解説の肯定・否定表現が正誤と逆(問題文が「適切でないもの」型なら反転して判定) |
| W104 / I201 | 警告 / 参考 | 表記ルール(推奨=揺れ)で、推奨と揺れの混在 / 揺れのみ使用 |
| W105 | 警告 | 問題文の文字 3-gram Jaccard 係数がしきい値以上 |
| W106 | 警告 | 推定難易度が未設定 |
| W107 | 警告 | 選択肢数が試験形式の既定と異なる(FE は科目B で可変のため対象外) |
| I202 / I203 | 参考 | 全角英数字・半角カナ / 「、。」と「，．」の混在(コードブロック内は除外) |
| I204 | 参考 | 正答だけが極端に長い(手掛かりになる作問上の癖) |
| I205 | 参考 | 「すべて」「いずれでもない」型の選択肢 |
| I206 | 参考 | 推定難易度と実測難易度の差が 2 以上 |

承認(approved)はエラー 0 件のときだけ可能。承認済の問題の内容(問題文・選択肢・解説・分野)を変更すると、自動で「レビュー中」に戻る。

### 4.2 統計(`stats.py`)

- 正答率 p = 正答数 / 回答数(アプリ内受験 + 外部実施の合算。無回答は不正解)。
- 実測難易度 = p を既定しきい値 0.85 / 0.70 / 0.50 / 0.30 で 1〜5 に区分。回答数が最小標本数(既定 10)未満なら算出しない。
- 識別力 = 正誤(0/1)と「その問題を除いた得点率」の点双列相関(アプリ内受験のみ、最小標本数以上)。
- 誤答肢分析: 選択率 5% 未満の誤答肢、正答より多く選ばれた誤答肢を指摘。

### 4.3 模擬試験の編成(`builder.py`)

1. 試験・レビュー状態・データ区分・難易度範囲・既出除外で候補を絞る(除外理由ごとに件数を記録)。
2. 配分: 自動(候補がある項目へ均等、在庫不足分を他項目へ再配分)/ 分野指定 / 項目指定。
3. 各グループ内で乱数シード付きシャッフル → 出題回数の少ない順に整列 → 難易度構成の目標(最大剰余法で整数化)に沿って選択し、不足時は目標平均に近い難易度で補う。
4. 要求との差、難易度構成の差を警告として返す。制限時間は未指定なら試験形式の 1 問あたり時間から按分。
5. 保存時に各問題の改訂番号を記録し、後で問題が更新されても「どの版で出題したか」を追跡できる。

## 5. API(抜粋)

| メソッド・パス | 内容 |
|---|---|
| GET `/api/meta` | 試験・出題範囲・状態・設定・チェック項目 |
| GET/POST `/api/questions` | 一覧(絞り込み・並べ替えはクエリ)/ 作成 |
| GET/PUT `/api/questions/{id}` | 詳細(チェック結果・統計・履歴)/ 更新 |
| POST `/api/questions/{id}/status`, `/delete`, `/restore`, `/purge`, `/duplicate`, `/revert` | 状態変更・ゴミ箱・復元・完全削除・複製・版戻し |
| POST `/api/check/preview` | 未保存内容の品質チェック |
| GET `/api/quality`, `/api/analytics` | 一括チェック、分析 |
| POST `/api/builder/preview`, GET/POST `/api/mock-exams` | 編成、模擬試験 |
| GET `/api/mock-exams/{id}/take`, POST `/attempts` | 受験用(正答・解説を含まない)、採点 |
| POST `/api/export`, `/api/import/csv`, `/api/import/json`, `/api/results/import` | 出力・取込 |
| GET/POST `/api/backups`, POST `/restore`, `/upload`, GET `/json` | バックアップ・復元 |
| POST `/api/samples/load`, `/remove` | サンプル投入・削除 |

## 6. セキュリティ

- 既定で 127.0.0.1 のみ待受。Host ヘッダを検査(DNS リバインディング対策)、状態変更要求は Origin が同一でなければ拒否。
- 静的ファイルはパス正規化で static 配下に限定。CSP で外部スクリプト読込を禁止。画面の全出力は HTML エスケープ。
- CSV 出力は Excel の数式注入対策として、`= + - @` で始まる文字列セルに `'` を付ける(取込時に除去)。Excel 出力は常に文字列セル。
- 外部への通信を一切行わない。受験者名は任意の仮名ラベルとし、実名入力を推奨しない。

## 7. 外部 AI API の扱い

現版は外部 AI API を使用しない。品質チェックはすべてルールベースで、オフラインで完結する。
AI による作問補助・レビュー補助を追加する場合は次を守る(バックログ B-07)。

- 既定は無効。API キーは環境変数でのみ受け取り、DB・ログ・出力に保存しない。
- 送信内容を画面で確認してから送信する。機能が使えない場合はルールベースのチェックで代替できる。
