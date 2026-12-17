# アーキテクチャ(ARCHITECTURE)

対象: Knowledge Explorer 1.0.0

## 1. 技術選定

| 観点 | 案A: 素の HTML/JS(ES Modules)+ localStorage | 案B: React/Vite + グラフライブラリ(Cytoscape.js 等) | 案C: Python(Flask)+ SQLite + テンプレート |
|---|---|---|---|
| 導入の手間 | なし(ブラウザと Node か Python のみ) | npm 依存の導入・ビルドが必要 | Python 環境と依存の導入が必要 |
| 外部依存 | なし | 多い(更新・脆弱性対応が継続的に必要) | 中 |
| オフライン・社内環境 | そのまま動く | ビルド成果物なら可 | 可 |
| 保存容量 | localStorage(約 5MB) | 同左または IndexedDB | 実質無制限 |
| グラフ描画の質 | 自作(力学モデル+重なり解消) | 高機能 | 別途ライブラリが必要 |
| 保守性 | ロジックを純粋関数化すれば高い | 高いが依存の追従が必要 | 中 |

採用: 案A。要件の「過剰な依存を避ける」「ローカルで利用可能」を最優先し、初期データ規模(数十〜数千概念)では localStorage と自作描画で十分と判断した。容量と描画性能の限界は品質検査報告書に実測値を示し、IndexedDB 化などは改善バックログに置いた。

## 2. 全体構成

```
┌──────────────── ブラウザ ────────────────┐
│ app.js(状態管理・描画の調停・キーボード)        │
│   ├ views/  graphView / treeView / listView / detailPanel │
│   └ dialogs/ editor / pathDialog / inferDialog / dataDialog │
│        │ すべての変更は app.mutate() を経由               │
│        ▼                                                │
│ ロジック層(DOM 非依存・単体テスト対象)                 │
│   model.js  正規化・検証・定数                           │
│   graph.js  インデックス・前提抽出・学習順序・SCC・ツリー │
│   io.js     JSON / Markdown 入出力・統合                 │
│   store.js  保存・バックアップ・復元・破損データ退避     │
│   infer.js  関係推定(ローカル)                         │
│   layout.js 力学モデル配置・重なり解消                   │
│        ▼                                                │
│ localStorage                                            │
└────────────────────────────────────────┘
        ▲ 静的ファイル配信のみ(GET/HEAD)
server.mjs(127.0.0.1:8765)または python -m http.server
```

## 3. データモデル

保存・エクスポートの単位は1つの JSON 文書です。

```json
{
  "format": "knowledge-explorer",
  "schemaVersion": 1,
  "meta": { "title": "…", "updatedAt": "ISO8601" },
  "domains": [{ "id": "cs", "label": "コンピュータサイエンス" }],
  "concepts": [Concept],
  "relations": [Relation]
}
```

Concept:

| 項目 | 型 | 説明 |
|---|---|---|
| id | string | 一意な ID |
| name | string | 名称(必須) |
| aliases, tags | string[] | 別名、タグ |
| domain | string | 分野 ID |
| definition, principle, examples, conditions, formulas, misconceptions | string | 定義、原理、具体例、使用条件、関連数式、誤解しやすい点 |
| references | {title, author, year, url, note}[] | 参考文献 |
| understanding | 0〜5 | 理解度 |
| quiz | {question, answer, explanation}[] | 確認問題 |
| origin | "sample" / "user" | データ区分 |
| createdAt, updatedAt | ISO8601 | 作成・更新日時 |

Relation:

| 項目 | 型 | 説明 |
|---|---|---|
| id | string | 一意な ID |
| type | 下表の 7 種 | 関係種別 |
| from, to | 概念 ID | 向き付きの端点 |
| provenance | "human" / "ai" | 出典 |
| status | "verified" / "unverified" / "rejected" | 検証状態 |
| confidence | 0〜1 / null | 推定の確信度 |
| note | string | メモ・推定根拠 |
| origin | "sample" / "user" | データ区分 |
| createdAt, updatedAt, verifiedAt | ISO8601 | 日時 |

関係種別と向き(from → to の意味):

| type | 意味 | 学習順序での扱い |
|---|---|---|
| prerequisite | from は to の前提知識 | 常に使用 |
| hypernym | from は to の上位概念(to は下位概念) | 任意(上位概念を先に学ぶ) |
| cause | from は to の原因(to は結果) | 使用しない |
| similar | 類似(対称) | 使用しない |
| opposite | 対立(対称) | 使用しない |
| application | to は from の応用先 | 使用しない |
| component | from は to の構成要素 | 任意(構成要素を先に学ぶ) |

「AI 推定」と「人間による検証」は出典と状態の2軸で表します。表示上の区分は次の5つです。

| 区分 | provenance | status | グラフの線 |
|---|---|---|---|
| 人間登録・検証済み | human | verified | 実線 |
| AI推定・人間検証済み | ai | verified | 実線 |
| AI推定・未検証 | ai | unverified | 破線 |
| 人間登録・未検証 | human | unverified | 点線 |
| 却下 | any | rejected | 既定で非表示(表示時は薄い点線) |

却下した関係は削除せず保持し、関係推定で同じ候補を再提案しないために使います。

## 4. 主要な処理

### 4.1 変更の経路

すべての編集は `app.mutate(label, fn)` を通ります。

1. 現在データの複製に変更を適用
2. `validateData` で全体を正規化・検証(失敗なら中止)
3. localStorage に保存(失敗なら中止し、画面にも反映しない)
4. 変更前のデータを取り消し履歴(最大 30 件)に積み、再描画

インポート・サンプル削除・初期化は `replaceData` を使い、上記の前に自動バックアップを作成します。バックアップに失敗した場合は操作を中止します。

### 4.2 学習順序

1. 目標概念から依存関係(前提知識。任意で構成要素・上位概念)を逆向きに幅優先探索し、必要な概念を推移的に抽出
2. 抽出した部分グラフを Tarjan 法(反復実装)で強連結成分に分解し、循環を1グループに縮約
3. 縮約後の DAG を Kahn 法でトポロジカルソート。各概念の「段階」は最長前提チェーン長とし、同じ準備状態の候補は段階 → 名称順で決定的に並べる
4. 目標概念を末尾に置き、循環・未検証の関係・理解済み(理解度 3 以上)を印として付ける

計算量は抽出部分グラフの頂点数 V、辺数 E に対して O((V + E) log V)。2,000 段の連鎖でもスタックあふれしないことを単体テストで確認しています。

### 4.3 階層ツリー

軸ごとに親子の向きを決め(上位→下位、全体→構成要素、前提→発展、分野→概念)、親を持たない概念を根として展開します。複数の親を持つ概念は2回目以降を「再掲」、循環は「循環」と表示して展開を止めます。

### 4.4 関係推定(ローカル)

| 手がかり | 推定する関係 | 確信度 |
|---|---|---|
| B の定義に A の名称・別名が現れる | A は B の前提知識 | 0.65 |
| B の原理に現れる | 同上 | 0.50 |
| B の使用条件に現れる | 同上 | 0.40 |
| B の名称が A の名称を含む | A は B の上位概念 | 0.40 |
| タグの共通 2 個以上かつ Jaccard 係数 0.5 以上 | 類似 | 係数 × 0.6 |

既に何らかの関係がある組、却下済みの候補は除外し、同じ組の候補は確信度が最も高い1件にまとめます。外部 AI を使う推定器を追加する場合は、`infer.js` の `providers` に同じ入出力(候補配列)で登録し、AI の出力も必ず「AI推定・未検証」として登録します。

### 4.5 保存と破損対策

| キー | 内容 |
|---|---|
| knowledge-explorer:v1:data | 現在のデータ |
| knowledge-explorer:v1:backups | バックアップ(新しい順、最大 10 件) |
| knowledge-explorer:v1:ui | 表示状態(表示の種類、選択、絞り込み、並べ替え、テーマ等) |
| knowledge-explorer:v1:quarantine | 読み込めなかった保存データの退避 |

起動時に検証できない保存データは退避キーへ複製し、元データにも手を付けずに空の状態で起動します。容量超過時はバックアップを古い順に削って保存を試みます。

### 4.6 Markdown 形式

人が読み書きでき、かつ JSON と往復変換できる形式です(仕様は USER_GUIDE.md)。本文中の行頭 `#` は `\#` に退避し、表のセル区切り `|` は `\|` に退避します。

## 5. セキュリティ

- 利用者入力の描画は `textContent` と `createElement` のみ(`innerHTML` 不使用)
- CSP: `default-src 'self'`、インラインスクリプト禁止、`connect-src 'self'`
- 参考文献の URL は http(s) のみリンク化し、`rel="noopener noreferrer"` を付与
- 配信サーバ: 既定で 127.0.0.1 のみ、GET/HEAD のみ、パスの正規化によるディレクトリトラバーサル防止、`X-Content-Type-Options: nosniff`

## 6. テスト構成

| 種別 | 対象 | 実行 |
|---|---|---|
| 単体(57 件) | model / graph / io / store / infer / layout / サンプルデータ / server | `npm test`(node:test、依存なし) |
| E2E(12 件) | 実ブラウザでの画面操作、保存、再起動後の復元、インポート、バックアップ、タブレット幅 | `npm run test:e2e`(Playwright) |

`window.__ke` は E2E テストと動作確認のためにアプリ本体を公開する参照です。

## 7. 拡張の指針

- 関係種別の追加: `model.js` の `RELATION_TYPES` に追加し、CSS の `--r-<種別>` 色を定義
- 項目の追加: `normalizeConcept` と `CONCEPT_TEXT_FIELDS` に追加(Markdown 入出力・詳細表示・編集画面に自動で反映)
- スキーマ変更: `schemaVersion` を上げ、`validateData` の前段に移行処理を追加
