# アーキテクチャ設計書(ARCHITECTURE)

## 1. 技術選定

| 案 | 長所 | 短所 | 判定 |
|---|---|---|---|
| A. 依存なしの静的 HTML + 素の JavaScript(採用) | ダブルクリックで起動、ビルド不要、研修 PC の制約(インストール不可・ネット制限)に強い、長期保守で依存更新が不要 | 大規模 UI の状態管理は手作業 | 採用 |
| B. React/Vue + ビルドツール | 部品化しやすい | Node.js 環境とビルドが必要、依存の更新負荷 | 不採用 |
| C. サーバー型(Python/Node + DB) | 複数端末で共有可能 | 起動・運用の手間、外部公開時のセキュリティ対応 | 不採用(将来の選択肢) |

- ES モジュール(`import`)は file:// で読み込めないブラウザがあるため、各ファイルを通常のスクリプトとし、グローバル名前空間 `CSL` に登録する。計算ロジックは UMD 形式で、Node.js からは `require` で読み込める。
- 保存は localStorage(5MB 程度)。サーバーなしで再起動後の復元を実現し、移行・バックアップは JSON エクスポートで行う。

## 2. 全体構成

```
index.html
 ├─ js/core/util.js        DOM 生成・エスケープ・ダウンロード等
 ├─ js/core/registry.js    シミュレーター登録簿(CSL.registerSim)
 ├─ js/core/player.js      再生制御(DOM 非依存)
 ├─ js/core/storage.js     保存・検証・エクスポート/インポート・バックアップ(DOM 非依存)
 ├─ js/logic/*.js          計算ロジック(DOM 非依存、run / reference / verify)
 ├─ js/sims/*.js           画面定義(入力項目・サンプル・描画・結果表・解説・確認問題)
 └─ js/app.js              画面遷移、一覧、入力フォーム、再生 UI、解説、確認問題、データ管理
```

処理の流れ:

```
入力変更 → logic.run(input) ──┬─ ok:false → エラー表示(再生操作を無効化)
                              └─ ok:true → frames[] と result
                                   ├─ logic.verify(input, out) … 参照実装と照合 → 検証欄
                                   ├─ sim.resultRows(out)      … 計算結果欄
                                   └─ Player.load(frames)       … 再生制御
                                         └─ onChange → sim.render(frame) → 可視化・内部状態・ログ
```

## 3. 計算ロジックの共通インターフェース

| 関数 | 役割 |
|---|---|
| `validate(input)` | 入力検証。`{ ok, errors[] }`(日本語メッセージ) |
| `run(input)` | `{ ok:true, frames[], result }` または `{ ok:false, errors[] }`。frames は各ステップの状態のスナップショット(`desc` に日本語説明) |
| `reference(input)` | 可視化用とは別の方法で結果を求める参照実装 |
| `verify(input, out)` | `{ ok, checks:[{ label, ok, expected, actual }] }` |

参照実装の例:

| 分野 | 可視化用の実装 | 参照実装・検証方法 |
|---|---|---|
| 基数変換 | 桁ごとの重み、割り算の繰り返し | BigInt リテラル解析と `toString(基数)` |
| ビット演算 | ビットごとの論理演算・1ビットずつのシフト | BigInt のビット演算子 |
| ソート | 比較・交換・書き込みの記録 | `Array.prototype.sort`、全フレームで値の集合が保存されること |
| 探索 | lo/hi/mid の追跡 | `indexOf`/`includes`、二分探索の比較回数上限 |
| スタック・キュー | 1操作ずつの状態、リングバッファ | 配列の push/pop/shift のみの実装 |
| サブネット | ビット演算(AND/OR) | ブロックサイズによる整数除算 |
| パケット転送 | 経路を上から照合し最長一致を更新 | プレフィックス長の降順に並べて最初の一致を採用 |
| SQL 結合 | ネステッドループ結合 | 直積 → 選択 → 外部行の追加(定義どおり)。開発時は SQLite と照合 |
| CPU スケジューリング | 単位時間ごとのシミュレーション | 非横取り方式はイベント駆動計算、全方式で不変条件 |
| ページ置換 | 枠ごとの状態 | キュー/スタック距離/集合による回数計算、OPT 以上であること |

## 4. データモデル(localStorage `cs-visual-lab:v1`)

```json
{
  "schemaVersion": 1,
  "settings": { "theme": "system|light|dark", "speed": 1-10, "lastSim": "sort", "lastTab": "sim|learn|quiz" },
  "inputs":    { "<simId>": { "<入力項目>": "値" } },
  "positions": { "<simId>": 12 },
  "presets":   { "<simId>": [ { "name": "研修用", "input": { }, "createdAt": "ISO8601" } ] },
  "quiz":      { "<simId>": { "0": { "choice": 2, "correct": true, "at": "ISO8601" } } },
  "updatedAt": "ISO8601"
}
```

- バックアップ: `cs-visual-lab:v1:backups` に `[{ at, reason, data }]` を最大5世代。
- エクスポート形式: `{ app: "cs-visual-lab", kind: "user-data", isSample: false, schemaVersion: 1, exportedAt, data }`。
- 読み込み時は `sanitize()` で型・長さ・件数を検査し、不正な項目は取り除く。`app`・`kind`・`schemaVersion` が一致しないファイルは拒否し、データを変更しない。
- サンプル(組み込み)は js/sims/*.js の `samples` にあり保存対象外。マイデータのみ `presets` に保存する。

## 5. 画面設計

```
┌ ヘッダー: ブランド | 検索 | 一覧 データ管理 使い方 | テーマ ┐
├ サイドバー: 分野/状態/並べ替え、シミュレーター一覧(確認問題の正解数) ┤
└ 本文:
   見出し(No.・分野・名称・概要)
   タブ: 1.シミュレーション | 2.解説 | 3.確認問題
   [シミュレーション]
     左: 入力条件(データの選択[サンプル/マイデータ]、入力項目、保存・削除)
     右: 再生操作(固定表示)→ 可視化 → 内部状態 | 処理ログ → 計算結果 → 検証
```

- 1180px 未満で入力条件を上に積み、900px 未満でサイドバーを「メニュー」ボタンで開閉する。
- 色だけに頼らず、文字(一致/不一致、TRUE/FALSE/UNKNOWN、○/×)と凡例を併記する。

## 6. シミュレーターの追加方法

1. `js/logic/xxx.js` に `validate / run / reference / verify` を実装し、`tests/unit/` にテストを追加する。
2. `js/sims/xxx.js` で `CSL.registerSim({ id, no, category, title, summary, keywords, logic, fields, samples, render, resultRows, content })` を呼ぶ。
   - `fields`: `{ key, label, type: text|textarea|number|select|checkbox, options, help, showIf, actions, number, mono }`
   - `render(frame, out, input)` は `{ viz: HTML, state: [[項目, 値]] }` を返す。利用者入力は必ず `CSL.util.esc()` を通す。
3. `index.html` に2つの `<script>` を追加し、planned.js から同じ id を削除する。
4. `tests/e2e/ui.test.js` の `SIMS` に id を追加する。

## 7. セキュリティ

- Content-Security-Policy: `script-src 'self'`(インラインスクリプト禁止)、`connect-src 'none'`(通信禁止)。
- innerHTML に入れる利用者由来の文字列(SQL の値、ルーター名、操作の値など)はすべてエスケープする。
- インポートは 2MB 上限、JSON 構造と型を検査。
