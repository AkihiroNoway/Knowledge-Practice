# 書誌情報サービスの利用条件の確認記録

確認日: 2026-12-21。規約は変わることがあるため、利用前に各一次情報を再確認してください。

## 結論

| サービス | 採否 | 理由 |
|---|---|---|
| 国立国会図書館サーチ(NDLサーチ) API | 採用 | 非営利・無収益の利用は申請不要。NDL作成の書誌データは営利・非営利を問わず無償で利用できる。APIの利用明記などの条件をアプリで満たせる |
| openBD API(バージョン1) | 不採用 | 運営者が提供終了を発表済み。後継APIは収録範囲・内容が変わる見込みとされている |
| Google Books API | 不採用(現時点) | 利用者への課金に別途契約が必要、権利侵害の申立てがあったコンテンツの削除義務、ブランド表示ガイドラインなど条件が多い。国内書籍はNDLサーチで足りると判断 |

## 国立国会図書館サーチ API

出典:
- APIのご利用について: https://ndlsearch.ndl.go.jp/help/api
- API仕様の概要: https://ndlsearch.ndl.go.jp/help/api/specifications
- 外部提供インタフェース仕様書(2026-09-25版 PDF): https://ndlsearch.ndl.go.jp/file/help/api/specifications/ndlsearch_api_20260925.pdf
- 書誌データの利用方法: https://www.ndl.go.jp/data/data_service/quickguide
- コンテンツ利用規約: https://www.ndl.go.jp/jp/sitepolicy/terms.html

確認した条件と、アプリでの対応:

| 条件 | アプリでの対応 |
|---|---|
| 非営利・無収益の利用は申請不要。営利目的(広告収入を含む)は利用申請が必要 | 個人の非営利利用を前提にし、README に営利利用時の申請が必要と明記 |
| 継続的にアクセスする場合は、申請の要否にかかわらず申請フォームから連絡する | README に明記。アプリは利用者の操作時だけ検索し、定期取得はしない |
| NDLサーチのAPIを使っていることをアプリに明記する | `lookup` 実行時とレポート末尾に利用表示を出力(`ndl.ATTRIBUTION`) |
| 出典表示を求めている。編集・加工した場合は加工した旨を書き、NDLが作成したように見せない | 利用表示に「本アプリで加工して表示」と記載。書籍ごとに取得元・取得日時・資料URLを保存 |
| 同時リクエスト数に上限があり、大量アクセスは遮断されることがある(具体的な数値は非公開) | 逐次実行し、最小1秒間隔を空ける(1秒は本アプリが自主的に決めた値) |
| 第三者が作成したデータは提供元ごとの利用条件に従う | 取得元を記録し、利用者が提供元を確認できるようにする |
| OpenSearch: エンドポイント `https://ndlsearch.ndl.go.jp/api/opensearch`、パラメータ isbn / title / creator / publisher / cnt(既定200、上限500)ほか | `ndl.build_url` で実装。cnt は上限500に丸める |

## 未検証事項

- 開発環境から NDLサーチへの接続がネットワーク設定で許可されていなかったため、実際のAPIレスポンスでの動作は未確認です。
- 仕様書PDFにはレスポンス(RSS)の item 内の要素一覧が載っていませんでした。そこでパーサーは DC-NDL の要素(dc:title、dc:creator、dc:publisher、dcterms:issued、dc:identifier[xsi:type=dcndl:ISBN]、dc:subject[xsi:type=dcndl:NDC*]、dc:extent)を名前空間に依存せずローカル名で読むようにし、存在しない要素は空欄のままにしています。
- テスト用の `tests/fixtures/ndl_opensearch_sample.xml` は、この想定に基づいて手作業で作った架空のレスポンスです。実データではありません。
- 実環境で `python3 -m bde lookup --isbn <ISBN>` を実行し、項目が正しく取れるかを確認してください。取れない項目があれば、レスポンスの XML を保存して `--from-file` で再現できます。

## openBD

- 出典: カレントアウェアネス・ポータル「openBDプロジェクト、『openBD API(バージョン1)』の提供終了を発表」 https://current.ndl.go.jp/car/185804
- 2023年7月に提供終了と代替APIの提供予定が発表されました。後継APIの仕様と利用条件が確認できた時点で、追加するかを判断します。

## Google Books API

- 出典: https://developers.google.com/books/terms 、ブランド表示ガイドライン https://developers.google.com/books/branding
