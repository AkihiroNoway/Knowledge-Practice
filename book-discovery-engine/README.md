# Book Discovery Engine

個人の知識体系と読書履歴をもとに、次に読む書籍を探索するコマンドラインアプリです。
おすすめの本を受け取るだけのツールではありません。何を知っていて、何が足りず、どの本とどの本がつながっているかを、データとして蓄積して探索します。

- 動作環境: Python 3.10 以上。標準ライブラリのみで動き、追加インストールは不要です。
- データ保存: SQLite(既定は `bde.sqlite3`。`--db` または環境変数 `BDE_DB` で変更できます)
- 推薦理由は、すべて登録データから計算した具体的な根拠です。データがない評価軸は「評価対象外」と表示し、推測で理由を作りません。

## 1. 全体像

```
 登録データ                         分析                          出力
 ─────────                         ────                          ────
 書籍(所有/既読/未読/読みたい)  ┐   知識状態の推定(根拠付き)     次に読む候補(4戦略)
 著者・出版社・分野・分類・難易度 ├─→ 知識不足(ギャップ)の検出  ─→ 読書計画(前提順・日程)
 前提知識・扱う内容・共通原理    │   内容重複の検出                購入候補
 得られた知識・読書目的         │   分野横断の共通原理・経路探索   テーマ別書籍リスト
 書籍間の関係・関心・テーマ      ┘                                 (Markdown / CSV / JSON)
        ↑
 国立国会図書館サーチAPI(任意。取得できた書誌項目だけを補完)
```

## 2. 管理する情報

| 要件 | 管理方法 |
|---|---|
| 所有書籍 | `--owned`(読書状態とは独立した軸) |
| 既読・未読書籍 | `--status unread/reading/read`(未読・読書中・既読)。読了は `read` コマンド |
| 読みたい書籍 | `--want` |
| 著者 | `-a`(複数可。著者マスタで正規化) |
| 出版社 | `--publisher`(出版社マスタで正規化) |
| 分野 | `-f`(複数可) |
| 難易度 | `-d 1〜5`(1 やさしい 〜 5 非常に難) |
| 前提知識 | `--prereq トピック:レベル` |
| 関連書籍 | `relate` コマンド(前提書・続編・発展・比較・内容重複・共通原理・参照) |
| 読書目的 | `--purpose`(書籍ごと)、`theme --purpose`(テーマごと) |
| 得られた知識 | `read ID -g トピック:レベル --note 内容` |
| 書籍分類 | `-c 入門 / 体系的教科書 / 専門書 / 原典 / 実務書 / 歴史・思想` |

トピックの知識レベルは 1=概要を知っている、2=基礎を説明できる、3=応用・実践できる、の3段階です。
トピックには「概念」と、分野をまたいで現れる「共通原理」(`--principle`)の2種類があります。

## 3. クイックスタート

```bash
cd book-discovery-engine
python3 -m bde sample                 # 架空のサンプルデータで試す(空のDBのみ)
python3 -m bde recommend              # 次に読む候補
python3 -m bde report --dir output    # 全出力をまとめて書き出す
```

自分のデータで始める場合:

```bash
export BDE_DB=~/books.sqlite3

# 書籍の登録(書誌情報は手入力、または 6章の NDLサーチ連携で補完)
python3 -m bde add "書名" -a 著者 --publisher 出版社 -c 体系的教科書 -d 3 -f 物理学 \
    --covers 変分原理:2 --prereq 微分積分:2 --principle 最適化:2 --owned --purpose "解析力学の学び直し"

# 読了と得られた知識の記録
python3 -m bde read 1 -g 変分原理:2 --note "最小作用の原理から運動方程式を導く流れを理解"

# 読書以外で得た知識、関心領域、書籍間の関係、テーマ
python3 -m bde know プログラミング 3
python3 -m bde interest --field 情報科学 --weight 5
python3 -m bde relate 1 2 prerequisite_of
python3 -m bde theme "AIの数理基盤" --purpose "生成AIを原理から説明する" --book 2 --book 3

# CSV で一括登録(templates/books_template.csv を参照。複数値は ; 区切り)
python3 -m bde import my_books.csv
```

## 4. 探索・推薦

```bash
python3 -m bde recommend -s balanced     # 均衡型(既定)
python3 -m bde recommend -s gap          # 不足補完型: 読みたい本の前提を埋める
python3 -m bde recommend -s deepen       # 深化型: 既読分野を段階的に深める
python3 -m bde recommend -s explore      # 越境型: 共通原理を手がかりに別分野へ
python3 -m bde recommend --scope owned   # 積読(所有・未読)から選ぶ
python3 -m bde knowledge                 # 現在の知識体系(推定)と根拠
python3 -m bde gaps                      # 知識不足と、それを補う登録書籍
python3 -m bde overlaps                  # 内容重複の検出
python3 -m bde explore principles        # 2分野以上にまたがる共通原理
python3 -m bde explore book 10           # ある本から分野を越えた関連書籍
python3 -m bde explore path 10 11        # 2冊を結ぶ知識経路
```

推薦は次の7軸で評価します。計算方法は [docs/design.md](docs/design.md) にあります。

| 評価軸 | 根拠となるデータ |
|---|---|
| 前提知識の充足 | 書籍の前提知識と、推定した知識レベルの比較 |
| 知識不足の補完 | 他の読みたい・所有書籍の不足前提や関心トピックを、その本が扱うか |
| 関心領域との一致 | 登録した関心分野・関心トピックとその重み |
| 既読・目標書籍との関係 | 登録された関係(既読書籍からの続編・発展・比較、読みたい・所有書籍の前提書など) |
| 新規性 | 扱う内容のうち、すでに習得済みの割合(内容重複) |
| 難易度・段階の適合 | 同分野の既読書籍の最高難易度と学習段階(入門→体系的教科書→専門書→原典) |
| 分野横断性 | 別分野の既読書籍と、共通原理・共通概念を共有するか |

## 5. 出力

```bash
python3 -m bde plan --pages-per-day 20 --start 2027-01-04 -o output/plan.md   # 読書計画
python3 -m bde plan --theme "物理の学び直し"                                    # テーマで計画
python3 -m bde purchase --csv -o output/purchase.csv                           # 購入候補
python3 -m bde themes -o output/themes.md                                      # テーマ別リスト
python3 -m bde report --dir output                                             # 一括出力
python3 -m bde export -o backup.json                                           # バックアップ
```

- 読書計画は前提関係(登録関係と、先に読む本が後の本の不足前提を扱うか)を守る順に並べ、頁数÷1日の頁数で日程を割り当てます。頁数が未登録の本は14日と仮定し、その旨を表に書きます。
- 購入候補には価格・在庫を載せません。取得根拠がないためです。
- CSV は Excel で開けるよう BOM 付き UTF-8 で出力します。
- 出力例(架空データ): [examples/report.md](examples/report.md)

## 6. 書誌情報サービスとの連携

国立国会図書館サーチ(NDLサーチ)の OpenSearch API に対応しています。利用条件の確認結果と採否の理由は [docs/bibliographic-sources.md](docs/bibliographic-sources.md) にまとめています。

```bash
python3 -m bde lookup --isbn 9784xxxxxxxxx           # 検索結果を表示
python3 -m bde lookup --isbn 9784xxxxxxxxx --add 1   # 1件目を新規登録
python3 -m bde lookup --title 解析力学 --apply 1 5   # 1件目で書籍ID 5 の空欄を補完
```

- APIのレスポンスに含まれる項目だけを使います。欠けている項目は「記載なし」「未登録」のままにし、推測で埋めません。
- 手入力した値は上書きしません(`--overwrite` を指定した場合を除く)。
- 取得元・取得日時・資料URLを書籍ごとに記録し、レポートにNDLサーチ利用の旨を表示します。
- 分類・難易度・前提知識・共通原理は書誌データからは判定できないため、利用者が登録します。NDC(日本十進分類法)の値は、分野を決める参考としてメモに残します。
- 個人の非営利利用を前提にしています。営利目的で使う場合や継続的にアクセスする場合は、NDLへの利用申請・連絡が必要です。

## 7. テスト

```bash
python3 -m unittest discover -s tests -v
```

## 8. ディレクトリ構成

```
bde/
  constants.py  分類・状態・関係種別の定義
  db.py         SQLite スキーマ
  repo.py       登録・更新・読み出し
  knowledge.py  知識状態の推定、知識不足・内容重複
  recommend.py  推薦(7軸 × 4戦略)
  explore.py    分野横断探索(共通原理マップ・関連書籍・知識経路)
  plan.py       読書計画・購入候補・テーマ別リスト
  outputs.py    Markdown / CSV / JSON 出力
  ndl.py        国立国会図書館サーチ連携
  importer.py   JSON / CSV 取り込み
  sample.py     架空のサンプルデータ
  cli.py        コマンドライン
docs/           設計書、書誌情報源の利用条件の確認記録
templates/      CSV 一括登録テンプレート
examples/       架空データによる出力例
tests/          自動テスト
```
