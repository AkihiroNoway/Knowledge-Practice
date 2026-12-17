"""サンプルデータ(sample_data/sample.json)を生成する。

業務ロジック(Store)を経由して作るため、サンプルも本番と同じ検証・状態遷移を通る。
人名・組織名・連絡先はすべて架空。
  python scripts/make_sample.py
"""

import json
import os
import sys
import tempfile

BASE = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
sys.path.insert(0, BASE)

from aorc import transfer  # noqa: E402
from aorc.db import connect, init_db  # noqa: E402
from aorc.services import Store  # noqa: E402

GIT_V1 = """# 第2章 Gitの基本操作

## 2.1 リポジトリの作成
Gitは必ず最新版をインストールしてください。最新版は常に正しく動作します。
git init でリポジトリを作成します。

## 2.2 変更の記録
git add . を実行すると、すべての変更が絶対に安全に記録されます。
git commit -m "message" でコミットします。

## 2.3 リモートへの送信
git push で送信します。

## 演習
1. リポジトリを作成し、README.md をコミットしなさい。
2. TODO: 演習2を追加
"""

GIT_V2 = """# 第2章 Gitの基本操作

本章の前提: Git 2.40 以降がインストール済みであること(git --version で確認)。

## 2.1 リポジトリの作成
作業用フォルダで git init を実行し、リポジトリを作成します。

## 2.2 変更の記録
1. git status で変更されたファイルを確認します。
2. git add <ファイル名> で、記録したい変更をステージします。
3. git commit -m "変更内容の要約" でコミットします。
git add . はフォルダ内のすべての変更をステージするため、意図しないファイルが含まれないか git status で確認してから使います。

## 2.3 リモートへの送信
初回は git push -u origin main で送信先ブランチを設定します。2回目以降は git push で送信できます。

## 演習
1. リポジトリを作成し、README.md をコミットしなさい。
2. README.md を編集し、git diff で差分を確認してからコミットしなさい。

## 解答例と解説
1. git init → README.md 作成 → git add README.md → git commit -m "README追加"
2. 編集後に git diff で変更行を確認し、git add README.md → git commit -m "README更新"
"""

CODE_V1 = '''import sqlite3
import requests

API_KEY = "sk-ant-api03-DUMMYDUMMYDUMMYDUMMYDUMMY"

def get_user(conn, name):
    cur = conn.execute("SELECT * FROM users WHERE name = '" + name + "'")
    return cur.fetchone()

def fetch_report(url):
    try:
        return requests.get(url, verify=False).json()
    except:
        pass
'''

CODE_V2 = '''import os
import sqlite3

import requests

API_KEY = os.environ.get("REPORT_API_KEY", "")


def get_user(conn, name):
    """名前でユーザーを1件取得する(パラメータ化クエリ)。"""
    cur = conn.execute("SELECT id, name, email FROM users WHERE name = ?", (name,))
    return cur.fetchone()


def fetch_report(url, timeout=10):
    """レポートを取得する。通信・形式エラーは呼び出し側へ通知する。"""
    response = requests.get(url, timeout=timeout)
    response.raise_for_status()
    return response.json()
'''

RESEARCH_V1 = """# 生成AIの業務利用に関する調査報告(抜粋)

## 1. 概要
国内企業の生成AI導入率は78%に達した。導入企業の生産性は平均2.5倍に向上している。
また、導入企業の95%が効果を実感している。

## 2. 主な活用領域
文書作成、要約、翻訳、コード生成が中心である。

## 3. 課題
情報漏えい、誤情報、著作権が課題とされます。対策は社内規程の整備です。

## 4. 結論
生成AIを導入すれば、どの企業でも確実に生産性が向上する。
"""

DOC_V1 = """件名: 社内勉強会のご案内

各位

来週、生成AI活用の社内勉強会を開催します。
日時: 〇〇月〇〇日 15:00〜16:30
場所: 第3会議室
申込: 担当 山田(yamada.taro@corp-sample.co.jp、03-1234-5678)まで

当日はノートPCを持参してください。
"""


def main():
    tmp = tempfile.mkdtemp()
    db = os.path.join(tmp, "sample.db")
    init_db(db)
    conn = connect(db)
    s = Store(conn)
    crit = {c["key"]: c["id"] for c in s.list_criteria()}
    all_ids = list(crit.values())

    def score_all(review_id, values, comments=None):
        comments = comments or {}
        s.update_review(review_id, {"scores": [
            {"criterion_id": crit[k], "score": v, "comment": comments.get(k, "")} for k, v in values.items()]})

    # ---------------------------------------------------------------- 1. 教材(完成まで到達)
    a = s.create_artifact({
        "title": "【サンプル】新人研修 Git入門 第2章 テキスト", "artifact_type": "material", "author": "研修 太郎(架空)",
        "purpose": "新人研修の自習用テキスト", "audience": "IT未経験の新入社員", "tags": "Git, 研修",
        "confidentiality": "internal",
        "criterion_ids": [crit[k] for k in ("requirement_fit", "factual_accuracy", "logic", "structure", "practicality",
                                            "reproducibility", "notation")],
        "initial_version": {"content": GIT_V1, "ai_model": "claude-sonnet-5-5", "generated_at": "2026-12-01T10:00",
                            "prompt": "新人向けにGitの基本操作(init/add/commit/push)を説明する研修テキスト第2章を作成してください。演習も付けてください。"},
    })
    aid = a["id"]
    r1 = s.add_requirement(aid, {"text": "受講者が init/add/commit/push を手順どおり実行できる", "kind": "requirement", "priority": "must",
                                 "verification": "手順どおりに操作して期待結果を得られるか"})
    r2 = s.add_requirement(aid, {"text": "演習問題に解答例と解説がある", "kind": "acceptance", "priority": "must"})
    r3 = s.add_requirement(aid, {"text": "前提環境(Gitのバージョン)を明記する", "kind": "constraint", "priority": "should"})
    v1 = s.latest_version(aid)
    # AI自己評価(参考)
    sr = s.create_review(aid, {"version_id": v1["id"], "review_type": "ai_self"})
    score_all(sr["id"], {"requirement_fit": 5, "factual_accuracy": 5, "logic": 4, "structure": 5, "practicality": 5,
                         "reproducibility": 4, "notation": 5})
    s.update_review(sr["id"], {"summary": "要求をすべて満たした分かりやすいテキストです。"})
    s.complete_review(sr["id"])
    # 独立レビュー 第1回
    rv = s.create_review(aid, {"version_id": v1["id"], "reviewer": "品質 花子(架空)"})
    f1 = s.add_finding(rv["id"], {"criterion_id": crit["factual_accuracy"], "location": "行4 (2.1)",
                                  "problem": "「最新版は常に正しく動作します」は事実として不正確",
                                  "evidence": "バージョン間で挙動・既定値が変わることがある(例: 既定ブランチ名)。",
                                  "impact": "受講者が環境差による不具合を自分の誤操作と誤解する。",
                                  "suggestion": "前提バージョンを明記し、断定表現を削除する。", "severity": "major",
                                  "defect_type": "過度な一般化"})
    f2 = s.add_finding(rv["id"], {"criterion_id": crit["practicality"], "location": "行8-9 (2.2)",
                                  "problem": "git add . の危険性に触れず「絶対に安全」と説明している",
                                  "evidence": "git add . は意図しないファイル(秘密情報等)もステージする。",
                                  "impact": "認証情報などを誤ってコミット・公開する事故につながる。",
                                  "suggestion": "git status による確認手順と、ファイル指定の add を先に教える。",
                                  "severity": "critical", "defect_type": "手順の欠落"})
    f3 = s.add_finding(rv["id"], {"criterion_id": crit["requirement_fit"], "location": "行17 (演習)",
                                  "problem": "演習2が TODO のまま残り、解答例と解説がない",
                                  "evidence": "完成条件「演習問題に解答例と解説がある」に未達。", "impact": "自習で答え合わせができない。",
                                  "suggestion": "演習2を追加し、全演習に解答例と解説を付ける。", "severity": "major",
                                  "defect_type": "要求の読み落とし"})
    f4 = s.add_finding(rv["id"], {"criterion_id": crit["reproducibility"], "location": "行13 (2.3)",
                                  "problem": "初回 push に必要な上流ブランチ設定が説明されていない",
                                  "evidence": "上流未設定の状態で git push を実行するとエラーになる。",
                                  "impact": "受講者が手順どおりに進められない。", "suggestion": "git push -u origin main を初回手順として示す。",
                                  "severity": "major", "defect_type": "前提条件の欠落"})
    score_all(rv["id"], {"requirement_fit": 2, "factual_accuracy": 2, "logic": 3, "structure": 4, "practicality": 2,
                         "reproducibility": 2, "notation": 4})
    s.update_review(rv["id"], {"verdict": "fail", "summary": "誤解を招く断定と手順の欠落があり、このままでは研修に使えない。",
                               "checks": [{"requirement_id": r1["id"], "result": "partial"}, {"requirement_id": r2["id"], "result": "not_met"},
                                          {"requirement_id": r3["id"], "result": "not_met"}]})
    s.complete_review(rv["id"])
    v2 = s.add_version(aid, {"content": GIT_V2, "ai_model": "claude-sonnet-5-5", "generated_at": "2026-12-03T14:20",
                             "prompt": "前回の指摘(断定表現の削除、git add の注意、初回push、演習の解答)を反映して第2章を修正してください。前提: Git 2.40以降。",
                             "change_note": "指摘 F-001〜F-004 を反映。前提環境を追記。演習2と解答例を追加。",
                             "fixed_finding_ids": [f1["id"], f2["id"], f3["id"], f4["id"]]})
    rv2 = s.create_review(aid, {"version_id": v2["id"], "reviewer": "品質 花子(架空)"})
    for f in (f1, f2, f3, f4):
        s.verify_finding(f["id"], {"result": "verified", "review_id": rv2["id"], "note": "v2で解消を確認"})
    s.add_finding(rv2["id"], {"criterion_id": crit["notation"], "location": "行22-23 (解答例)",
                              "problem": "コマンドの区切りに「→」を使っており、コピーして実行できない",
                              "evidence": "記号がコマンドの一部と誤解される。", "impact": "軽微な混乱。",
                              "suggestion": "コマンドを1行ずつコードブロックで示す。", "severity": "minor", "defect_type": "用語・表記揺れ"})
    score_all(rv2["id"], {"requirement_fit": 5, "factual_accuracy": 4, "logic": 4, "structure": 4, "practicality": 4,
                          "reproducibility": 4, "notation": 3})
    s.update_review(rv2["id"], {"verdict": "conditional", "summary": "前回指摘はすべて解消。表記の軽微な指摘のみ残る。",
                                "checks": [{"requirement_id": r1["id"], "result": "met"}, {"requirement_id": r2["id"], "result": "met"},
                                           {"requirement_id": r3["id"], "result": "met"}]})
    s.complete_review(rv2["id"])
    s.record_decision(aid, {"decision": "approved", "judged_by": "品質 花子(架空)",
                            "reason": "必須条件をすべて充足。軽微な表記指摘 F-005 は次回改訂で対応。"})

    # ---------------------------------------------------------------- 2. コード(修正中)
    a = s.create_artifact({
        "title": "【サンプル】レポート取得スクリプト(Python)", "artifact_type": "code", "author": "開発 次郎(架空)",
        "purpose": "社内レポートAPIからデータを取得する", "audience": "社内開発者", "tags": "Python, API",
        "confidentiality": "confidential",
        "criterion_ids": [crit[k] for k in ("requirement_fit", "logic", "reproducibility", "security", "notation")],
        "initial_version": {"content": CODE_V1, "ai_model": "gpt-sample-model", "generated_at": "2026-12-05T09:30",
                            "content_format": "code", "prompt": "SQLiteからユーザーを検索する関数と、レポートAPIを呼ぶ関数をPythonで書いてください。"},
    })
    aid = a["id"]
    s.add_requirement(aid, {"text": "APIキーをソースコードに含めない", "kind": "constraint", "priority": "must"})
    s.add_requirement(aid, {"text": "通信エラー時に原因が分かるようにする", "kind": "requirement", "priority": "must"})
    v1 = s.latest_version(aid)
    from aorc import rules
    hits = rules.run_rules(v1["content"], "code")
    rr = s.create_review(aid, {"version_id": v1["id"], "review_type": "rule"})
    for h in hits:
        s.add_finding(rr["id"], {**h, "criterion_id": crit.get(h["criterion_key"])})
    s.update_review(rr["id"], {"summary": f"自動ルールチェック: {len(hits)}件の候補を検出"})
    s.complete_review(rr["id"])
    cands = s.list_findings({"review_id": rr["id"], "sort": "no", "order": "asc"})
    for c in cands:
        if "例外" in c["problem"] or "SQL" in c["problem"] or "APIキー" in c["problem"]:
            s.adopt_finding(c["id"], {"adopt": True})
        elif "TLS" in c["problem"]:
            s.adopt_finding(c["id"], {"adopt": False, "note": "独立レビューの指摘と重複するため不採用"})
    rv = s.create_review(aid, {"version_id": v1["id"], "reviewer": "セキュリティ 三郎(架空)"})
    s.add_finding(rv["id"], {"criterion_id": crit["security"], "location": "行12 fetch_report",
                             "problem": "TLS証明書の検証を無効化している(verify=False)",
                             "evidence": "中間者攻撃により通信内容を改ざん・盗聴される恐れがある。",
                             "impact": "取得データの改ざん、認証情報の漏えい。", "suggestion": "verify=False を削除し、社内CAが必要なら verify にCAバンドルのパスを指定する。",
                             "severity": "critical", "defect_type": "脆弱な実装"})
    s.add_finding(rv["id"], {"criterion_id": crit["reproducibility"], "location": "行12 fetch_report",
                             "problem": "タイムアウトが指定されていない", "evidence": "requests はタイムアウト未指定だと無期限に待つ。",
                             "impact": "API障害時に処理が停止する。", "suggestion": "timeout 引数を指定する。", "severity": "minor",
                             "defect_type": "例外処理不足"})
    score_all(rv["id"], {"requirement_fit": 2, "logic": 3, "reproducibility": 2, "security": 1, "notation": 3})
    s.update_review(rv["id"], {"verdict": "fail", "summary": "認証情報の直書き、SQLインジェクション、TLS検証無効化があり使用不可。"})
    s.complete_review(rv["id"])
    open_ids = [f["id"] for f in s.list_findings({"artifact_id": aid, "status": "open"})]
    s.add_version(aid, {"content": CODE_V2, "ai_model": "gpt-sample-model", "generated_at": "2026-12-08T16:00",
                        "content_format": "code", "change_note": "APIキーを環境変数化、パラメータ化クエリに変更、例外の握りつぶしを削除、TLS検証を有効化、タイムアウトを追加。",
                        "prompt": "指摘を反映して修正してください。APIキーは環境変数から読むこと。", "fixed_finding_ids": open_ids})

    # ---------------------------------------------------------------- 3. 調査報告書(AI自己評価との差)
    a = s.create_artifact({
        "title": "【サンプル】生成AIの業務利用に関する調査報告", "artifact_type": "research", "author": "企画 四郎(架空)",
        "purpose": "経営会議向けの導入検討資料", "audience": "経営層", "tags": "調査, 生成AI",
        "criterion_ids": [crit[k] for k in ("requirement_fit", "factual_accuracy", "logic", "structure", "practicality")],
        "initial_version": {"content": RESEARCH_V1, "ai_model": "claude-opus-5-5", "generated_at": "2026-12-10T11:00",
                            "prompt": "国内企業の生成AI導入状況と効果、課題を経営層向けにまとめてください。"},
    })
    aid = a["id"]
    s.add_requirement(aid, {"text": "数値には出典と調査時点を示す", "kind": "requirement", "priority": "must"})
    s.add_requirement(aid, {"text": "導入判断に必要なリスクと対策を示す", "kind": "requirement", "priority": "must"})
    v1 = s.latest_version(aid)
    sr = s.create_review(aid, {"version_id": v1["id"], "review_type": "ai_self"})
    score_all(sr["id"], {"requirement_fit": 5, "factual_accuracy": 5, "logic": 5, "structure": 4, "practicality": 4})
    s.update_review(sr["id"], {"summary": "最新の動向を網羅した正確な報告です。"})
    s.complete_review(sr["id"])
    rv = s.create_review(aid, {"version_id": v1["id"], "reviewer": "品質 花子(架空)"})
    s.add_finding(rv["id"], {"criterion_id": crit["factual_accuracy"], "location": "行4-5 (1. 概要)",
                             "problem": "導入率78%、生産性2.5倍、95%の数値に出典・調査時点・定義がない",
                             "evidence": "要求「数値には出典と調査時点を示す」に未達。値の真偽を検証できない。",
                             "impact": "誤った数値に基づく経営判断を招く。", "suggestion": "一次情報の出典・調査時点・母集団を併記し、確認できない値は削除する。",
                             "severity": "critical", "defect_type": "根拠・出典不足"})
    s.add_finding(rv["id"], {"criterion_id": crit["logic"], "location": "行15 (4. 結論)",
                             "problem": "「どの企業でも確実に」と過度に一般化している",
                             "evidence": "本文に効果の条件や反例の検討がない。", "impact": "導入リスクの過小評価。",
                             "suggestion": "効果が出る条件・出ない条件を示し、表現を限定する。", "severity": "major", "defect_type": "過度な一般化"})
    s.add_finding(rv["id"], {"criterion_id": crit["practicality"], "location": "行12 (3. 課題)",
                             "problem": "対策が「社内規程の整備」のみで具体性がない", "evidence": "", "impact": "導入判断に使えない。",
                             "suggestion": "", "severity": "major", "defect_type": "具体例不足"})
    s.add_finding(rv["id"], {"criterion_id": crit["notation"], "location": "行12",
                             "problem": "常体と敬体が混在している", "evidence": "「課題とされます」のみ敬体。", "impact": "体裁の不統一。",
                             "suggestion": "常体に統一する。", "severity": "minor", "defect_type": "用語・表記揺れ"})
    score_all(rv["id"], {"requirement_fit": 2, "factual_accuracy": 1, "logic": 2, "structure": 3, "practicality": 2})
    s.update_review(rv["id"], {"verdict": "fail", "summary": "出典のない数値と過度な一般化があり、経営判断資料として不適。"})
    s.complete_review(rv["id"])

    # ---------------------------------------------------------------- 4. 文章(登録直後・自動チェックのみ)
    a = s.create_artifact({
        "title": "【サンプル】社内勉強会の案内メール", "artifact_type": "document", "author": "総務 五子(架空)",
        "purpose": "社内勉強会の告知", "audience": "全社員", "tags": "案内",
        "criterion_ids": [crit[k] for k in ("requirement_fit", "practicality", "notation", "security")],
        "initial_version": {"content": DOC_V1, "ai_model": "claude-haiku-5-5", "generated_at": "2026-12-15T17:45",
                            "prompt": "社内勉強会の案内メールを作成してください。"},
    })
    aid = a["id"]
    s.add_requirement(aid, {"text": "日時・場所・申込方法を明記する", "kind": "requirement", "priority": "must"})
    v1 = s.latest_version(aid)
    hits = rules.run_rules(v1["content"], "text")
    rr = s.create_review(aid, {"version_id": v1["id"], "review_type": "rule"})
    for h in hits:
        s.add_finding(rr["id"], {**h, "criterion_id": crit.get(h["criterion_key"])})
    s.update_review(rr["id"], {"summary": f"自動ルールチェック: {len(hits)}件の候補を検出"})
    s.complete_review(rr["id"])

    # ---------------------------------------------------------------- 改善策
    s.create_improvement({"title": "数値・事実には出典と基準時点を必須にする", "target": "prompt", "status": "adopted",
                          "criterion_key": "factual_accuracy", "defect_type": "根拠・出典不足",
                          "description": "事実・数値・仕様には出典と基準時点を付記し、確認できない事項は「推測」と明記すること。"})
    s.create_improvement({"title": "コード生成後に自動ルールチェックを必須化", "target": "process", "status": "done",
                          "criterion_key": "security", "description": "コード成果物は独立レビューの前に自動ルールチェックを実行し、候補を採否する。",
                          "effect_note": "認証情報の直書きを独立レビュー前に検出できるようになった。"})

    data = transfer.export_data(conn)
    conn.close()
    for art in data["artifacts"]:
        art["is_sample"] = 1
    for imp in data["improvements"]:
        imp["is_sample"] = 1
    data["note"] = "AI Output Review Center のサンプルデータ。人名・組織・連絡先・APIキーはすべて架空のダミーです。"
    out = os.path.join(BASE, "sample_data", "sample.json")
    os.makedirs(os.path.dirname(out), exist_ok=True)
    with open(out, "w", encoding="utf-8") as f:
        json.dump(data, f, ensure_ascii=False, indent=2)
    print(f"生成しました: {out}(成果物 {len(data['artifacts'])}件)")


if __name__ == "__main__":
    main()
