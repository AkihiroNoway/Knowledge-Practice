# トレース形式 仕様(schema: pev-trace, version: 1)

言語アダプターが返し、画面が描画に使う JSON の仕様です。新しい言語を追加するときは、この形式を出力すれば画面と差分計算をそのまま利用できます。

## 最上位

| 項目 | 型 | 説明 |
|---|---|---|
| schema | "pev-trace" | 固定 |
| version | 1 | 形式のバージョン |
| language | string | 言語 ID(python / java) |
| source | string | 実行したコード(改行は LF に正規化) |
| status | string | 下表 |
| error | object / null | `{type, message, line, col?, hint?, step?, problems?}`。step は例外が最初に発生したステップ番号 |
| stdout | string | 標準出力の全体 |
| steps | Step[] | 実行の各時点 |
| meta | object | `{step_count, duration_ms, limits}` |
| registered | object / null | 同梱教材と一致した場合 `{kind, id}`(サーバーが付与) |

### status の値

| 値 | 意味 | steps |
|---|---|---|
| ok | 正常終了 | あり |
| exception | 処理されない例外で停止 | あり |
| step_limit / time_limit / output_limit | 上限に達して打ち切り | あり(打ち切り時点まで) |
| syntax_error | 文法エラー | なし |
| policy_error | 静的検査で禁止事項を検出 | なし |
| rejected | サンプル限定モードで未登録コード | なし |
| internal_error / busy / unsupported | 実行環境の異常 / 混雑 / 未対応言語 | なし |

## Step

| 項目 | 型 | 説明 |
|---|---|---|
| index | int | 0 始まりの番号 |
| event | "line" / "call" / "return" / "exception" | line は「これから実行する行」の直前の状態 |
| line | int | 対象の行番号(1 始まり) |
| prev_line | int / null | 同じ表示で「直前に実行した行」として示す行 |
| frame_id | int | このイベントが起きたフレームの ID |
| func | string | 関数名(最上位は `<module>`) |
| frames | Frame[] | 外側(グローバル)から内側(現在)の順 |
| heap | {id: HeapObject} | このステップで参照されているオブジェクト |
| stdout_len | int | この時点までの標準出力の文字数 |
| return_value | Value | event=return のときの戻り値 |
| by_exception | bool | 例外によって関数を抜けた return |
| exception | `{type, message}` | event=exception のとき |
| condition | `{src, value, names}` | 条件式の事前評価(副作用のない式のみ) |
| decisions | Decision[] | 直前の判定(if/elif/for/while)の結果 |
| loops | `[{kind, line, iteration}]` | この時点で実行中のループ |
| changes | Changes | 直前のステップからの差分 |
| explanation | `{kind, title, result[], next}` | 解説文 |

### Frame

`{id, name, kind: "global" | "function" | "class", line, vars: [[name, Value], ...], free_vars?, globals_used?}`

### Value

- プリミティブ: `{"t": "int" | "float" | "str" | "bool" | "None" | "complex", "v": 値}`。大きな整数は `big: true` で文字列化、長い文字列は `truncated: true`。
- 参照: `{"ref": 3}`(heap["3"] を指す)

### HeapObject

| type | 項目 |
|---|---|
| list / tuple / set / frozenset / array | `items: Value[]`, `len`, `truncated` |
| dict | `entries: [[Value, Value], ...]`, `len`, `truncated` |
| object | `class`, `attrs: [[name, Value], ...]` |
| function | `name`, `params[]`, `line` |
| class / module / builtin / method | `name` |
| range / other | `repr` |

### Decision

- if / elif: `{kind, line, test, result, values: [[name, repr]], has_else}`
- for: `{kind: "for", line, result, iteration?, iterations?, target, iter}`(result=false は終了、iterations は合計回数)
- while: `{kind: "while", line, result, iteration?, iterations?, test, values}`

### Changes

```json
{
  "vars": [{"frame": 1, "frame_name": "<module>", "name": "x", "kind": "new|changed|deleted", "before": Value, "after": Value}],
  "heap": [{"id": 3, "paths": [2], "detail": {"type": "list", "op": "append|truncate|set_items|mixed|dict|attrs|replace", ...}}],
  "aliases": [{"name": "b", "frame": 1, "ref": 3, "shared_with": [{"frame": 1, "frame_name": "<module>", "name": "a"}]}]
}
```

dict の `paths` は、キーの Value を「キーをソートした区切りなし JSON」にした文字列です(画面側の強調表示に使用)。
