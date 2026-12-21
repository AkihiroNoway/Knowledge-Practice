# アーキテクチャ

## 1. 技術選定

| 観点 | 採用 | 比較した候補 | 採用理由 |
|---|---|---|---|
| 実行エンジン | Python 標準の `sys.settrace` | Pyodide(ブラウザ内 Python)、bdb/pdb、外部トレーサー | 追加依存なし。line/call/return/exception を正確に取得でき、学習用途に十分。Pyodide は約 10MB の取得が必要でオフライン配布が重い |
| 隔離 | 子プロセス + OS リソース制限 + 監査フック + 静的検査 | Docker、seccomp、WebAssembly | ローカルで追加ソフトなしに動く範囲で多層防御。完全な隔離は保証できないため、既定はサンプル限定モード |
| サーバー | `http.server`(標準ライブラリ) | Flask、FastAPI | 依存ゼロ・セットアップ不要。単一利用者・ローカル用途に十分 |
| 画面 | HTML + CSS + JavaScript(ES Modules、ビルドなし) | React、Vue | ビルド工程と依存を持たず、教材として中身を読める |
| 保存 | JSON ファイル | SQLite | エクスポート形式と同一で、バックアップ・目視確認が容易。データ量が小さい |

## 2. 全体構成

```
ブラウザ(static/)
  app.js     画面制御(一覧・エディター・ステップ操作・問題・データ管理)
  viz.js     フレーム/ヒープ/矢印の描画(トレース形式のみに依存)
  highlight.js, api.js, dom.js
      │  JSON over HTTP(127.0.0.1)
      ▼
サーバー(pev/server.py)
  ├─ ContentStore(pev/content.py)   同梱教材の読み込み、登録済みコードの照合(SHA-256)
  ├─ UserStore(pev/storage.py)      利用者データ、エクスポート/インポート、バックアップ
  └─ languages/                      言語アダプター登録簿
        ├─ python/adapter.py   静的検査 → 子プロセス実行 → 後処理
        │     ├─ policy.py     静的検査(AST)
        │     ├─ runner.py     子プロセス内のトレーサー(sys.settrace)
        │     └─ explain.py    分岐・ループ判定と解説文の生成
        └─ java/adapter.py     将来対応の枠組み(未実装を返す)
  core/
        ├─ sandbox.py          子プロセス起動・時間制限・同時実行数制限(言語非依存)
        └─ diff.py             ステップ間の変数・オブジェクト差分(言語非依存)
```

### 実行の流れ(Python)

1. 画面が `POST /api/run` にコードと標準入力を送る(トークン付き)。
2. サンプル限定モードでは、コードを正規化して SHA-256 を計算し、同梱教材と一致しなければ実行せず `rejected` を返す。
3. `policy.check()` で構文と禁止事項を検査する(違反は `policy_error`)。
4. `sandbox.run_child()` が `python -I -S runner.py` を空の一時ディレクトリで起動し、JSON を標準入力で渡す。
5. runner がリソース制限・監査フック・制限付き組み込み関数を設定してから学習者コードを実行し、各イベントで状態(フレーム・ヒープ・出力長)を記録する。上限に達したら、その時点までの結果を書き出して即終了する。
6. 親プロセスで後処理を行う: `diff.compute_changes`(差分)→ `explain.annotate_control_flow`(分岐・ループ)→ `explain.explain_steps`(解説)。
7. 画面はトレースを受け取り、ステップ番号に応じて描画する(以降の操作でサーバー通信は不要)。

## 3. データモデル

### 3.1 トレース(言語非依存)

[docs/TRACE_FORMAT.md](docs/TRACE_FORMAT.md) に仕様を記載。要点:

- `steps[]` の各要素が1時点の完全なスナップショット(`frames`、`heap`、`stdout_len`)を持つ。戻る操作は配列の添字を戻すだけで済む。
- 値はプリミティブならインライン `{"t":"int","v":5}`、それ以外は参照 `{"ref":3}`。参照先は `heap["3"]`。
- 後処理で `changes`(差分)、`decisions`(分岐・ループの判定)、`loops`(実行中のループ)、`explanation`(解説)を付与する。

### 3.2 利用者データ(data/userdata.json)

```json
{
  "schema": "pev-userdata", "version": 1,
  "snippets": [{"id": "u-xxxxxxxxxxxx", "origin": "user", "title": "...", "language": "python",
                "code": "...", "stdin": "", "tags": [], "created": "ISO8601", "updated": "ISO8601"}],
  "progress": {"q-range-sum": {"status": "correct", "attempts": 2, "last_answer": "10", "updated": "ISO8601"}},
  "settings": {}
}
```

- `status`: correct / incorrect(予測問題)、passed / failed(演習)、viewed(閲覧のみ)。
- エクスポートファイルも同じ形式。インポート時は schema・version・型・長さ・id 形式・重複を検証し、正規化したものだけを取り込む。
- バックアップは `data/backups/userdata-YYYYMMDD-HHMMSS-ffffff-<理由>.json`(最新 30 件)。

### 3.3 同梱教材(pev/content/*.json)

| ファイル | 主な項目 |
|---|---|
| samples.json | id, title, category, level(1〜3), description, points[], code, stdin |
| quizzes.json | id, title, category, level, code, question, type(choice/output), choices[], answer, expected_stdout, explanation |
| exercises.json | id, title, category, level, description, starter, tests[{stdin, expected_stdout}], hints[], solution, explanation |

すべて読み込み時に `origin: "sample"` が付与され、利用者データとは混在しない。

### 3.4 画面側の保存(ブラウザの localStorage)

| キー | 内容 |
|---|---|
| `pev.ui` | テーマ、矢印・関数表示、再生速度、一覧の表示、最後に開いた教材 |
| `pev.draft.<種類>.<id>` | 編集中のコードと標準入力(下書き)。元のコードと同じになれば削除 |
| `pev.draft.exercises.<id>.mine` | 模範解答を表示する前の自分のコード |

## 4. 画面設計

```
┌ ヘッダー: タイトル / 言語 / モード / データ管理 / ヘルプ / 表示切替 ───────────┐
├ 教材一覧 ──────┬ コード列 ───────────────────┬ 状態列 ─────────────────────┤
│ タブ(4種)     │ 教材名・説明・学習ポイント   │ 解説(結果 / 次の処理 / ループ) │
│ 検索・絞り込み │ コード(編集 / 実行表示)      │ 例外・エラー                  │
│ 並べ替え       │ 標準入力                     │ コールスタック                │
│ 一覧           │ ステップ操作・スライダー     │ フレーム │ ヒープ(矢印)     │
│                │ 予測問題 / 演習パネル        │ 標準出力                      │
└────────────────┴──────────────────────────────┴───────────────────────────────┘
```

- 幅 1100px 以下では1列に積み重ね、一覧は高さを制限してスクロール、ボタンを 40px 以上にする(タブレット)。
- 角丸・影・グラデーションを使わず、罫線・余白・見出しで構造を示す。主色 #17365D、アクセント #0070C0、罫線 #D9D9D9。
- 状態は色だけでなく記号(→ ▸ × ● *)とテキストでも示す。

## 5. 安全性

### 5.1 多層防御(自由入力モード)

| 層 | 内容 | 防ぐもの |
|---|---|---|
| 1. 静的検査 | import の許可リスト、`open`/`eval`/`exec`/`__import__` 等の禁止、`_` で始まる属性・フレーム関連属性の禁止、async 禁止、400 行・2 万文字まで | 典型的な危険操作と内部構造への到達 |
| 2. 子プロセス | `python -I -S`、空の一時ディレクトリ、最小限の環境変数、新しいセッション | サーバー本体への影響、環境変数の漏えい |
| 3. 組み込み関数の制限 | 許可した組み込みのみ。`getattr` 等は `_` で始まる名前を拒否、`print(file=)` 禁止、`input` は与えた標準入力のみ | 静的検査のすり抜け |
| 4. 監査フック | 学習者コード実行中の `open`、`os.*`、`socket.*`、`subprocess.*`、`ctypes.*`、`import` 等の監査イベントを拒否 | 型階層をたどる等の高度な抜け道からのファイル・プロセス・ネットワーク操作 |
| 5. OS リソース制限 | CPU 秒、メモリ(既定 512MB)、ファイル書き込みサイズ 0、プロセス生成 0、コアダンプ 0 | 計算資源の占有、ファイル作成 |
| 6. 実行上限 | ステップ数、標準出力文字数、再帰の深さ、実時間(子プロセス内のタイマーと親プロセスの強制終了) | 無限ループ・大量出力・深い再帰 |
| 7. サーバー | 127.0.0.1 のみ(custom)、Host ヘッダー検査、書き込み API はページ埋め込みトークン必須、CSP、同時実行 2 件、要求サイズ上限 | 他サイトからの実行要求(CSRF・DNS リバインディング)、過負荷 |

### 5.2 限界

- CPython 内部の未知の抜け道や、監査イベントを発生させない操作までは防げない。
- Windows では `resource` モジュールがなく OS リソース制限を使えないため、自由入力モードは起動できない(自動でサンプル限定モードになる)。
- 監査フックによる遮断は「プロセス内」の対策であり、コンテナ等の OS レベルの隔離ではない。

以上の理由から、隔離を保証できない前提で既定をサンプル限定モードとした。複数人が使うサーバーとして公開する場合は、コンテナ(ネットワーク無効・読み取り専用ファイルシステム・非特権ユーザー)での実行を追加すること(BACKLOG 参照)。

## 6. Java への拡張

画面と差分計算は言語非依存のため、Java の追加は主に `pev/languages/java/` の実装で完結する。

1. `JavaAdapter.run()` を実装する。
   - 静的検査: パッケージ宣言・`java.io` / `java.net` / `Runtime` / リフレクション等の使用を拒否。
   - コンパイル: 一時ディレクトリで `javac`。
   - トレース: JDI(Java Debug Interface)を使う小さなトレーサー(Java 製)を子プロセスで起動し、`StepEvent`(line)、`MethodEntryEvent`(call)、`MethodExitEvent`(return、戻り値)、`ExceptionEvent`(exception)を [トレース形式](docs/TRACE_FORMAT.md) の JSON に変換して標準出力へ書く。
   - 値の表現: `int` / `double` / `boolean` / `char` はインライン、配列は `{"type":"array","items":[...]}`、オブジェクトは `{"type":"object","class":...,"attrs":[...]}`、`String` は Python 版と同様にインライン(参照の学習用に切り替え可能にする)。
   - 制限: `-Xmx`、`-Xss`、実時間、ステップ数。Security Manager は JDK 24 で恒久的に無効化された(JEP 486)ため、コンテナでの隔離を前提とする。
2. `core/diff.compute_changes()` をそのまま適用する。
3. Java 用の `explain`(文の種類に応じた解説、分岐・ループ判定)を実装する。AST の取得には JavaParser 等を Java トレーサー側で使う。
4. `JavaAdapter.available = True` にし、`pev/content/` に Java 用の教材(`"language": "java"`)を追加する。画面の言語選択はアダプター登録簿から自動で作られる。
