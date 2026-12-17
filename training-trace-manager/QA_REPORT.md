# 品質検査報告書 (QA_REPORT)

対象: 研修要求トレーサビリティ管理 v1.0.0 / 実施日: 2026-12-17

## 1. 結論

| 区分 | 件数 | 結果 |
|---|---|---|
| 単体・結合テスト(Python unittest) | 81 件 | 81 件合格、失敗 0、省略 0 |
| 画面 E2E テスト(Playwright、Chromium) | 24 項目 | 24 項目合格 |
| Excel 出力の描画確認(LibreOffice で PDF 化して目視) | 1 ブック 10 シート | 文字化け・欠落なし |
| 画面の目視確認 | 9 画面 + 詳細パネル、ライト/ダーク、1440px / 1024px | 重大な崩れなし(発見事項は 5 章で修正済み) |
| 性能測定 | 項目 1,800 件・関連 5,300 件 | 解析 0.06 秒、要求×教材対応表 0.03 秒、Excel 出力 0.87 秒 |

完成条件(REQUIREMENTS.md 6 章)の 1〜8 を満たすことを確認した。未検証事項は 6 章に記載する。

## 2. 検査環境

| 項目 | 内容 |
|---|---|
| OS | Linux(クラウド上の検証用コンテナ) |
| Python / SQLite | 3.13.18 / 3.53.1 |
| ブラウザ | Chromium(Playwright 1.63.0、ヘッドレス) |
| Excel 互換 | openpyxl 3.1.5(読込検証)、LibreOffice(描画検証) |

## 3. 実行方法

```bash
python -m unittest discover -s tests -t . -v   # 単体・結合(81 件)
node tests/e2e/ui_e2e.js                        # 画面 E2E(24 項目、一時 DB で実サーバを起動)
./run_tests.sh                                  # 上記を一括実行
```

## 4. 観点別の検査内容

### 4.1 正常系

| 対象 | 主なテスト | 結果 |
|---|---|---|
| 11 種別の登録・ID 採番 | test_all_eleven_types, test_uid_format_and_sequence | 合格 |
| 多対多の関連 | test_many_to_many, test_direction_normalized_and_default_kind | 合格 |
| 対応表 3 種・カスタム・間接経路 | test_req_mat_indirect, test_direct_mark, test_custom_matrix | 合格 |
| 検出ルール | RuleTests 7 件、test_sample_detects_each_required_rule | 合格 |
| 変更影響分析 | ImpactTests 4 件 | 合格 |
| 承認ワークフロー・一括承認 | test_workflow, test_bulk_approval | 合格 |
| 履歴差分・時点復元・ベースライン | test_update_diff_and_version, test_revert, test_compare | 合格 |
| Excel / JSON 出力・取込 | ExcelTests 4 件、ImportExportTests 3 件、test_exports | 合格 |
| 画面操作一式 | E2E: 登録 → 関連付け → 承認 → 編集 → 履歴 → 対応表操作 → 検出 → 影響 → ベースライン → Excel | 合格 |

### 4.2 異常系

| 内容 | テスト | 結果 |
|---|---|---|
| 不正な種別・状態・対応状況・属性・関連種別 | test_invalid_type_status_progress, test_attrs_validation, test_invalid_kind_and_ids | 400 / ValidationError |
| 重複(コード、関連の逆向き重複)・自己参照・別プロジェクト間・削除済み項目との関連 | test_duplicate_code, test_duplicate_and_self, test_cross_project_and_deleted | 拒否 |
| 許可されない承認遷移、コメント・承認者なし | test_invalid_transitions, test_comment_and_actor_required | 拒否 |
| 古い版からの上書き | test_optimistic_lock、API 409 | 拒否 |
| 不正 JSON、配列本文、存在しない API・項目、許可されないメソッド | test_error_handling | 400 / 404 / 405 |
| 不正な取込ファイル、未知の関連先を含む取込 | test_invalid_imports | 拒否し、途中まで登録されない |
| 壊れたバックアップ、不正なバックアップ名(パス走査) | test_restore_rejects_broken_file, test_restore_rejects_bad_names | 拒否し、現データ無傷 |
| CSRF ヘッダーなし、不正 Host、静的ファイルのパス走査 | test_csrf_header_required_for_mutation, test_host_header_check, test_path_traversal_blocked | 403 / 404 |
| 実データと同じコードがある状態でのサンプル再投入 | test_reset_samples_refuses_when_code_used_by_real_data | 拒否 |

### 4.3 境界値

| 対象 | 確認した値 | 結果 |
|---|---|---|
| プロジェクトコード | 1 文字(否)、2 文字(可)、8 文字(可)、9 文字(否)、数字始まり・記号(否)、小文字(大文字化) | 合格 |
| タイトル | 空白のみ(否)、200 文字(可)、201 文字(否) | 合格 |
| 時間(分) | 0(可)、-1(否)、小数(否)、空(未設定)、100000(可)、100001(否)、真偽値(否) | 合格 |
| 日付属性 | 2026-02-30(否)、YYYY/MM/DD 形式(否) | 合格 |
| 演習時間とカリキュラム時間 | 合計が等しい(検出なし)、1 分超過(検出) | 合格 |
| 空のプロジェクト | 対応表・Excel 出力 | 合格 |
| Excel の列名・シート名 | A, Z, AA, ZZ, AAA、31 文字制限・禁止文字・重複名 | 合格 |
| 一括承認 | 0 件(否) | 合格 |

### 4.4 データ保存・再起動後の状態復元

| 内容 | テスト | 結果 |
|---|---|---|
| 再起動(DB 再接続)後に項目・関連・承認・ベースライン・履歴・採番が継続 | test_state_survives_restart | 合格 |
| サンプルは初回のみ投入、再起動で重複しない | test_samples_only_on_first_start | 合格 |
| エラー時のトランザクション取消(履歴も残らない) | test_transaction_rollback_on_error | 合格 |
| バックアップ → 復元 → 復元前状態への再復元 → 再起動 | test_backup_and_restore | 合格 |
| プロジェクト削除 → 自動バックアップから復元 | test_delete_project_requires_code_and_backs_up | 合格 |
| 論理削除 → 復元で関連も戻る | test_soft_delete_and_restore | 合格 |
| 画面: サーバ再起動後のデータ保持と選択プロジェクトの復元 | E2E | 合格 |

### 4.5 入力検証(画面)

E2E で、時間に負数を入力して登録したときにサーバ側検証のエラー文(「0以上」)がフォームに表示され、登録されないことを確認した(ブラウザ側の min 属性を外してサーバ側検証を確認)。

### 4.6 画面表示

| 内容 | 結果 |
|---|---|
| 9 画面・詳細パネルの表示、コンソールエラーなし | 合格(E2E) |
| キーボード操作(g i、j、n、Ctrl+S、Esc、対応表の矢印・Enter) | 合格(E2E で g i、j、n、Ctrl+S、Esc を確認) |
| 検索・並べ替え | 合格(E2E) |
| ダークモード | 合格(E2E、目視) |
| タブレット幅 1024px で横はみ出しなし、詳細パネルの重ね表示 | 合格(E2E、目視) |
| 状態を色だけでなく文字で表示 | 目視で確認 |

## 5. 発見した不具合と修正

| No | 発見方法 | 内容 | 修正 | 再検査 |
|---|---|---|---|---|
| 1 | サンプルでの検出結果確認 | 「評価されない到達目標」が、同じカリキュラム項目に属する別目標の演習・評価を経由して「評価済み」と判定され、見逃しが起きる | 判定経路を「評価項目への直接関連、または到達目標に直接紐づく演習経由」に限定 | 合格 |
| 2 | 画面目視(1440px) | 詳細パネルを開くと一覧のタイトル列が極端に狭くなる | タイトル列に最小幅、パネル表示中は担当者・更新日時列を非表示 | 合格 |
| 3 | 画面目視 | 対応表の行見出しが中央揃え・太字で読みにくい | 左揃え・標準の太さに変更 | 合格 |
| 4 | E2E(1024px) | 上部バーが横にはみ出す | 1180px 以下でアプリ名を省略し、選択欄を可変幅に | 合格 |
| 5 | E2E 画面写真 | 操作が続くと通知が画面を覆うほど溜まる | 通知の同時表示を最大 3 件に制限 | 合格 |
| 6 | 単体テスト作成時 | 壊れたバックアップファイルの復元で 500 エラーになる | 読込失敗を入力エラー(400)として日本語で通知 | 合格 |
| 7 | LibreOffice で PDF 化 | Excel を印刷すると幅の広い表が多数ページに分割される(67 頁) | 印刷時に横幅を 1 ページに合わせる設定を追加(24 頁) | 合格 |
| 8 | 静的コード確認 | インライン style 属性が CSP で無効化される | CSP の style-src に 'unsafe-inline' を許可(script は自サイトのみのまま) | 合格 |

## 6. 未検証事項と残存リスク

| 項目 | 状況 | リスクと対応 |
|---|---|---|
| Windows 実機での setup.bat / start.bat | 未実行(検証環境が Linux のため) | 文字コード(chcp 65001)や py ランチャーの有無で挙動差の可能性。BACKLOG No.5 |
| Microsoft Excel での表示 | 未検証。openpyxl での読込と LibreOffice での描画のみ確認 | 書式の細部(列幅・フォント)が異なる可能性。Meiryo UI 未搭載環境では代替書体で表示 |
| Safari / iPad 実機 | 未検証(Chromium のみ) | タッチ操作の細部、date 入力の見た目が異なる可能性 |
| Firefox | 未検証 | 標準 API のみ使用しており影響は小さい見込み |
| 多人数の同時利用 | 対象外 | 版番号で上書きは防ぐが、リアルタイム共有はない |
| 長期運用時のバックアップ容量 | 自動削除なし | data/backups が増え続ける。BACKLOG No.3 |
| 外部公開(--host 0.0.0.0) | 認証なし | 起動時に警告を表示。信頼できるネットワーク内に限定 |

## 7. 要求とテストの対応(抜粋)

| 要件 | 検証 |
|---|---|
| FR-02, FR-03 | test_all_eleven_types, test_uid_format_and_sequence, test_uid_not_reused_after_delete |
| FR-04 | LinkTests 6 件、E2E 関連の追加・対応表セル操作 |
| FR-05, FR-06 | MatrixTests 5 件、test_links_and_matrix |
| FR-07〜FR-12 | RuleTests、ImpactTests、test_sample_detects_each_required_rule |
| FR-13〜FR-17 | ApprovalTests、BaselineTests、test_update_diff_and_version、E2E 承認・再承認・履歴 |
| FR-18 | ExcelTests、E2E Excel ダウンロード、LibreOffice 描画確認 |
| FR-19 | BackupTests、ImportExportTests、test_import_and_backup_endpoints |
| FR-20 | SampleDataTests、test_reset_samples_keeps_real_data |
| FR-21 | E2E 検索・並べ替え・キーボード操作 |
| NFR-03〜06 | test_transaction_rollback_on_error、BackupTests、test_soft_delete_and_restore、test_optimistic_lock |
| NFR-07 | test_static_and_security_headers、test_host_header_check、test_csrf_header_required_for_mutation、test_path_traversal_blocked |
| NFR-12 | 性能測定(1 章) |
