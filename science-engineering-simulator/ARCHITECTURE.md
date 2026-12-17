# アーキテクチャ設計書(ARCHITECTURE)

## 1. 技術選定

| 観点 | 案A:素の HTML/CSS/JS(採用) | 案B:React + グラフライブラリ(Plotly 等) | 案C:Python(Jupyter / Streamlit) |
|---|---|---|---|
| 導入の手間 | ファイルを開くだけ。ビルド不要 | Node.js・ビルドが必要 | Python 環境・パッケージ導入が必要 |
| 外部依存 | なし | 多数(更新・脆弱性対応が継続的に必要) | NumPy/SciPy/Matplotlib 等 |
| オフライン・研修室での配布 | 容易(フォルダをコピー) | ビルド成果物なら可 | 環境差で動かないリスク |
| 数値計算の透明性 | 解法をすべて自前実装(学習者が読める) | 同左 | ライブラリ内部はブラックボックス化しやすい |
| アニメーション・対話性 | Canvas で十分 | 高い | Streamlit は再描画が重い |
| 保守・拡張 | 実験定義を1ファイル追加 | コンポーネント設計が必要 | 同程度 |
| 弱点 | UI 部品を自作する量が増える | 依存の重さ | ブラウザだけで完結しない |

採用理由:「特定技術への過剰な依存を避ける」「ローカルで利用可能」「学習用に計算の中身が見える」を最も満たす。グラフ描画・FFT・ODE ソルバ・行列指数関数などは小規模で自作可能であり、自作することで検証可能性(単体テスト)も確保できる。

テストは Node.js 標準の `node:test`(依存なし)、ブラウザ E2E のみ Playwright(任意)を使う。

## 2. 全体構成

```
┌──────────────── index.html(単一ページ) ────────────────┐
│ js/app.js  画面制御                                          │
│   一覧(検索/フィルタ/並べ替え)・入力フォーム生成・計算実行   │
│   グラフ/アニメーション描画・解説タブ・データ管理ダイアログ    │
├──────────────────────────────────────────────┤
│ js/experiments/*.js  実験定義(宣言的オブジェクト)            │
│   params / presets / validate / theory / assumptions /         │
│   conditions / verification / limits / applications /          │
│   exercises / compute(params) → { metrics, checks, plots,      │
│                                    anim, table }               │
├──────────────────────────────────────────────┤
│ js/core/numerics.js  数値計算(UI 非依存、Node.js でテスト可能) │
│ js/core/registry.js  実験登録・パラメータ検証・判定ヘルパ       │
│ js/core/plot.js      Canvas グラフ(線形/対数軸、ヒートマップ) │
│ js/core/draw.js      ばね・ダンパー・質量などの図記号描画       │
│ js/core/store.js     保存・エクスポート/インポート・バックアップ │
└──────────────────────────────────────────────┘
          ↓ localStorage(ブラウザ内のみ、外部送信なし)
```

- すべて classic script(`<script src>`)で読み込むため、`file://` でも動作する(ES Modules は file:// で CORS 制約を受けるため不採用)。
- 各ファイルは `globalThis.SES` 名前空間に登録し、Node.js では `require` で同じコードを読み込んでテストする(`tests/unit/load.js` が index.html の読込順を再現)。
- CSP:`script-src 'self'`、`connect-src 'none'` により外部スクリプト・外部通信を禁止。

## 3. 実験定義(拡張ポイント)

```js
SES.registry.define({
  id, order, category, title, summary, tags,
  params: [{ key, label, symbol, unit, type: 'number'|'select'|'bool', min, max, step, default, integer, showIf, help }],
  presets: [{ name, params, note, demo }],   // demo: 誤差・不安定を観察する条件(検証不合格が正常)
  validate(p) → { errors: {key: msg}, warnings: [msg] },   // 実験固有の整合性・計算量チェック
  theory, verification, limits: HTML 文字列,
  assumptions, applications, exercises: 配列,
  conditions: { initial, boundary },
  compute(p) → {
    metrics: [{ label, value, unit }],
    checks:  [{ label, analytic, numeric, error, tol, pass }],   // 解析解・参照解との比較
    plots:   [plotSpec],
    anim:    { duration, rate, draw(ctx, w, h, t) },
    table:   { columns, rows },                                 // CSV 出力
    warnings, raw
  }
});
```

新しい実験は `js/experiments/` にファイルを追加し、index.html に `<script>` を1行追加するだけで、一覧・入力フォーム・検証表示・解説タブ・CSV 出力・自動テストの対象になる。

## 4. 数値計算コア(numerics.js)

| 機能 | 手法 | 検証方法(単体テスト) |
|---|---|---|
| ODE 固定刻み | 前進Euler・半陰的Euler(シンプレクティック)・Heun・RK4 | 観測収束次数、エネルギー有界性 |
| ODE 適応刻み | Dormand–Prince 5(4)、PI なしの標準刻み制御 | 解析解との誤差 |
| FFT | 基数2 Cooley–Tukey(in-place) | 直接 DFT・逆変換 |
| 線形代数 | ガウス消去(部分ピボット)、Thomas 法、行列指数関数(スケーリング&スクエアリング+Taylor)、2×2 一般化固有値 | 相互比較・既知解 |
| 複素数 | 四則・絶対値・偏角、複素連立方程式 | 伝達関数の極限値 |
| 乱数 | mulberry32(シード付き)、Box–Muller、逆関数法、Knuth 法 | 再現性・平均 |
| 特殊関数 | erf(級数+連分数)、lgamma(Lanczos) | 既知値 |
| 最適化 | 勾配降下・モーメンタム・Newton・Nelder–Mead | 既知の最小点 |

## 5. データモデル

### 5.1 利用者データ(localStorage キー `ses.state.v1`)

```json
{
  "schema": "ses-userdata", "version": 1, "savedAt": "ISO 8601",
  "settings": { "theme": "auto|light|dark", "autoRun": true, "animSpeed": 1 },
  "lastExperiment": "sho", "tab": "theory", "recent": ["sho", "..."],
  "params":  { "<実験ID>": { "<key>": 値 } },
  "presets": [{ "id": "p…", "expId": "sho", "name": "…", "params": {…}, "createdAt": "…", "origin": "user|sample", "note": "…" }],
  "notes":   { "<実験ID>": "考察メモ(最大 20,000 字)" }
}
```

- エクスポートファイルには `dataKind: "user"`、サンプルファイルには `dataKind: "sample"` を付与。サンプルから取り込んだ条件は `origin: "sample"` となり、画面で「[サンプル]」と表示される。
- 組込みのサンプル条件(各実験の `presets`)はコード内にあり、利用者データには含まれず変更・削除できない。

### 5.2 バックアップ(キー `ses.backups.v1`)
`[{ id, createdAt, reason, data: <利用者データ> }]` を新しい順に最大 10 件。インポート・復元・初期化・条件削除の直前に自動作成。

### 5.3 読込時の検証(sanitize)
schema・version を確認し、未知の実験 ID、範囲外のパラメータ、不正な条件、長すぎる文字列を除去・既定値化し、その内容を利用者に通知する。JSON として壊れている場合は `ses.corrupt.<時刻>` に退避して初期状態で起動する(元データを消さない)。

## 6. 画面設計

```
┌ 上部バー:タイトル/保存状態/データ管理/テーマ/ヘルプ ─────────────────┐
├ 実験一覧 ──────┬ 実験名・分野・概要・タグ ─────────────────────────┤
│ 検索 [/]        │┌ パラメータ入力 ─┐┌ 通知・計算状態・注意 ──────────┐│
│ 分野・並べ替え  ││ 条件セット      ││ 主要な結果(指標表)+検証サマリ ││
│ ─────────     ││ 入力(スライダー ││ アニメーション(再生/時刻/速度)  ││
│ 実験1           ││  +数値・単位)  ││ グラフ(2列、カーソル座標表示、  ││
│ 実験2 …         ││ 計算実行/既定値 ││        PNG 保存、CSV 出力)      ││
│                 │└────────┘└──────────────────┘│
│                 │ 解説タブ:1理論 2仮定・条件 3比較 4誤差・限界 5応用 6課題・メモ │
└────────┴─────────────────────────────────┘
```

- 1024px 以下(タブレット):一覧はドロワー(「一覧」ボタンで開閉)、入力とグラフは縦積み、グラフは1列。
- 配色:白/濃紺(#17365D)主体、アクセント #0070C0、罫線 #D9D9D9。ダークモードは彩度を抑えた紺系。グラフ系列は色覚多様性に配慮した配色に加え、線種(実線/破線)とマーカーで区別。
- 解析解は「実線」、数値解は「破線+マーカー」、アニメーションでは数値解を塗り、解析解を破線枠で表示する規約で統一。

## 7. 処理の流れ

1. 起動:保存データ読込(検証)→ テーマ適用 → URL ハッシュまたは最後の実験を表示
2. 入力:入力ごとに検証 → エラーは項目に表示し計算しない → 正常なら保存し、自動再計算(300 ms デバウンス)
3. 計算:`compute` → 指標・検証・グラフ・アニメーションを描画(UI をブロックしないよう 10 ms 遅延で実行)
4. 保存:変更の都度 localStorage に保存(失敗時は通知しエクスポートを促す)

## 8. セキュリティ・情報管理

- 外部通信なし(CSP)。APIキー・個人情報は扱わない。
- インポートファイルは JSON.parse のみで評価し、5 MB 上限、構造検証を実施。表示文字列は textContent または HTML エスケープで出力(解説 HTML はコード内の固定文字列のみ)。
- 簡易サーバは 127.0.0.1 のみで待ち受け、ルート外・.git へのアクセスを拒否。
