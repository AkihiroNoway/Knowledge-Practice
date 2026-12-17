#!/usr/bin/env python3
"""サンプルデータ(sample_data.json)の生成スクリプト。

注意:
- サンプルは操作説明用である。各テーマの主張・エビデンスは文献の要旨を筆者が要約した
  「例示」であり、原典での確認は未了(verified=0)として登録している。
- 文献は実在する著名な文献を選んだが、書誌情報・内容は利用者自身が原典で確認すること。
- AI回答はすべて説明用に作成した架空の回答例であり、実際のサービスの出力ではない。
- リンク検査の動作例として、存在しないことが保証された .invalid ドメインのURLを1件含む。

実行: python samples/build_samples.py  → samples/sample_data.json を上書き生成
"""
import json
import os

OUT = os.path.join(os.path.dirname(os.path.abspath(__file__)), "sample_data.json")


class B:
    """テーマ単位でIDを採番しながらレコードを積み上げる小さなビルダー。"""

    def __init__(self, project):
        self.data = {"project": project}
        self.seq = {}

    def add(self, entity, **row):
        rows = self.data.setdefault(entity, [])
        self.seq[entity] = self.seq.get(entity, 0) + 1
        row["id"] = self.seq[entity]
        rows.append(row)
        return row["id"]

    def link(self, ev, ttype, tid, relation="支持", note=None):
        return self.add("links", evidence_id=ev, target_type=ttype, target_id=tid, relation=relation, note=note)


def theme_genai():
    b = B({"title": "生成AIの教育利用", "status": "分析中", "tags": "生成AI,教育,ガイドライン",
           "purpose": "学校教育・企業研修で生成AIを学習支援に使う際の効果とリスクを整理し、利用方針の判断材料を作る。",
           "scope": "対象: 中等教育〜社会人教育。対象外: 生成AIの技術的仕組み、著作権法の詳細解釈。",
           "audience": "研修企画担当者・教員"})
    q1 = b.add("questions", text="生成AIを学習に使うと、学習成果は向上するのか。どのような条件で低下するのか。", level="主RQ", priority="高", status="調査中")
    q2 = b.add("questions", text="教育機関・公的機関は生成AIの教育利用にどのような条件を示しているか。", level="副RQ", priority="中", status="調査中")
    h1 = b.add("hypotheses", statement="答えを直接提示しない設計(ガードレール付き)の生成AIは、自力の問題解決力を損なわずに練習成績を高める。",
               question_id=q1, role="主仮説", status="検証中", confidence=55,
               plan_method="ガードレールの有無を比較した実験研究を収集し、練習時と非使用時(試験)の成績を分けて比較する。",
               plan_data="無作為化比較試験、準実験研究。対象年齢・教科・評価方法を記録。",
               support_criteria="ガードレール条件で、非使用時の成績が統制群と同等以上である研究が複数ある。",
               refute_criteria="ガードレール条件でも非使用時の成績が統制群より有意に低い研究が複数ある。",
               due_date="2027-01-31")
    h2 = b.add("hypotheses", statement="生成AIの効果は設計よりも学習者の既有知識に強く依存する(既有知識が高い学習者のみ恩恵を受ける)。",
               question_id=q1, role="対立仮説", parent_id=h1, status="未検証", confidence=35,
               plan_method="既有知識(事前テスト)で層別した分析を含む研究を探す。")
    h3 = b.add("hypotheses", statement="公的ガイドラインは全面禁止ではなく、条件付き利用(年齢・目的・評価方法の配慮)を求めている。",
               question_id=q2, role="主仮説", status="支持", confidence=80,
               plan_method="文部科学省・UNESCOのガイドライン本文を確認し、利用条件を抽出する。",
               refute_criteria="主要ガイドラインが一律禁止を推奨している。")
    s1 = b.add("sources", title="初等中等教育段階における生成AIの利用に関する暫定的なガイドライン", source_type="公的資料",
               publisher="文部科学省", published_date="2023-07", reliability="A", is_primary=1,
               reliability_note="所管官庁による公式文書(一次資料)。ただし「暫定的」と明記され、後続版で改訂されている点に注意。",
               notes="サンプル: URLは利用者が文部科学省サイトで確認して登録すること。後続版(Ver.2.0)の有無も確認。")
    s2 = b.add("sources", title="Guidance for generative AI in education and research", source_type="報告書",
               publisher="UNESCO", authors="Miao, F., Holmes, W.", published_date="2023",
               url="https://unesdoc.unesco.org/ark:/48223/pf0000386693", accessed_date="2026-12-01",
               reliability="A", reliability_note="国際機関の公式ガイダンス。", is_primary=1)
    s3 = b.add("sources", title="ChatGPT for good? On opportunities and challenges of large language models for education",
               source_type="学術論文", authors="Kasneci, E. ほか", publisher="Learning and Individual Differences (Elsevier)",
               published_date="2023", doi="10.1016/j.lindif.2023.102274", url="https://doi.org/10.1016/j.lindif.2023.102274",
               accessed_date="2026-12-01", reliability="B", reliability_note="査読誌の論考(実証研究ではなく展望論文)。")
    s4 = b.add("sources", title="Generative AI Can Harm Learning (working paper)", source_type="学術論文",
               authors="Bastani, H. ほか", publisher="SSRN / The Wharton School", published_date="2024",
               url="https://papers.ssrn.com/sol3/papers.cfm?abstract_id=4895486", accessed_date="2026-12-01",
               reliability="B", reliability_note="大規模なフィールド実験。査読前ワーキングペーパーの版であり、査読版の有無を確認する。")
    s5 = b.add("sources", title="(リンク検査の動作例)存在しないURLの資料", source_type="Webページ",
               url="https://sample-link-check.invalid/genai-education", publisher="サンプル",
               reliability="D", notes="サンプル: .invalid ドメインは必ず名前解決に失敗するため、リンク検査で「到達不能」と判定される。")
    e1 = b.add("evidence", content="生成AIの教育利用について、一律の禁止ではなく、活用が適切でない場面と適切な場面を例示し、段階的・限定的な取組から始めることを示している。",
               kind="事実", source_id=s1, locator="(要確認: 該当頁)", verified=0, strength="強", notes="サンプル要約。原典で確認すること。")
    e2 = b.add("evidence", content="教室での生成AIツールの利用について年齢下限(13歳)の設定を提案している。",
               kind="事実", source_id=s2, locator="(要確認: 該当節)", verified=0, strength="強")
    e3 = b.add("evidence", content="大規模言語モデルは個別化学習やフィードバックに機会をもたらす一方、過度の依存・バイアス・誤情報などの課題があり、教員の能力育成が必要だと論じている。",
               kind="事実", source_id=s3, verified=0, strength="中")
    e4 = b.add("evidence", content="高校数学のフィールド実験で、制約のない生成AI支援は練習中の成績を高めたが、AIなしの試験では統制群を下回った。答えを直接示さない設計の支援ではこの低下が緩和された。",
               kind="事実", source_id=s4, locator="(要確認: 結果の節)", verified=0, strength="強")
    e5 = b.add("evidence", content="(ここに原文を正確に引用し、所在欄に頁番号を記録する。引用は要約と区別する)",
               kind="引用", source_id=s2, verified=0, strength="中", notes="サンプル: 所在未記入のため検査で E01 が検出される例。")
    e6 = b.add("evidence", content="練習中の成績向上は、学習の定着(AIなしでの遂行能力)を意味しない可能性がある。",
               kind="解釈", source_id=s4, verified=0, strength="中")
    b.link(e4, "hypothesis", h1, "支持", "ガードレール条件で低下が緩和された")
    b.link(e1, "hypothesis", h3, "支持")
    b.link(e2, "hypothesis", h3, "支持")
    c1 = b.add("claims", text="生成AIの学習効果は「練習中の成績」と「AIなしでの遂行能力」を分けて評価する必要がある。",
               kind="解釈", question_id=q1, hypothesis_id=h1, status="確認済", confidence=75)
    c2 = b.add("claims", text="主要な公的ガイドラインは、生成AIの全面禁止ではなく条件付きの利用を示している。",
               kind="事実", question_id=q2, hypothesis_id=h3, status="未確認", confidence=80)
    c3 = b.add("claims", text="研修では、答えを直接出さずにヒントを段階的に示す設定で生成AIを使わせるべきである。",
               kind="提案", question_id=q1, hypothesis_id=h1, status="未確認", confidence=60)
    c4 = b.add("claims", text="生成AIを使うと、どの学習者でも学習時間が半分になる。",
               kind="推測", question_id=q1, status="未確認", confidence=20, origin="AI出力",
               notes="サンプル: AI回答から抜き出した未検証の主張の例。根拠がないため検査で検出される。")
    b.link(e4, "claim", c1, "支持")
    b.link(e6, "claim", c1, "支持")
    b.link(e1, "claim", c2, "支持")
    b.link(e2, "claim", c2, "支持")
    b.link(e4, "claim", c3, "支持")
    b.link(e3, "claim", c3, "補足")
    b.add("challenges", content="フィールド実験は特定の国・教科・学年で行われており、企業研修(成人学習者)にそのまま一般化できない可能性がある。",
          kind="方法上の限界", target_type="claim", target_id=c3, status="検討中",
          response="成人学習者を対象とした研究を追加で探す。")
    b.add("challenges", content="既有知識の高い学習者ほどAIの誤りに気付けるため、効果の差は設計ではなく既有知識で説明できるかもしれない。",
          kind="代替説明", target_type="hypothesis", target_id=h1, status="未対応")
    b.add("conflicts", topic="生成AIは学習成果を高めるか", kind="解釈の相違", source_a_id=s3,
          statement_a="個別化学習・フィードバックの機会として肯定的な可能性を論じる。", source_b_id=s4,
          statement_b="制約のない利用は、AIなしでの成績を下げうるという実験結果を示す。",
          analysis="A は展望論文で可能性を論じ、B は特定条件下の実証結果。主張の種類(可能性と実証)と評価指標(練習成績か定着か)が異なる。",
          status="併記", resolution="レポートでは「設計条件によって効果が逆転しうる」として両者を併記する。")
    cmp1 = b.add("ai_comparisons", title="生成AIは学習効果を高めるか(3サービス比較)",
                 prompt="生成AIを授業や研修で使うと学習効果は高まりますか。根拠となる研究と出典URLを示して、条件ごとに説明してください。",
                 question_id=q1, summary="サンプル: 3つの回答はいずれも説明用の架空例。出典の示し方と断定の強さの違いを比較する練習に使う。")
    b.add("ai_responses", comparison_id=cmp1, provider="ChatGPT", model="(サンプル)", obtained_at="2026-12-01", method="手動貼付",
          response="生成AIは学習効果を高める可能性があります。特に個別のフィードバックを即座に得られる点が利点です。\n\n"
                   "ただし、答えをそのまま写すと定着しない可能性があると考えられます。研究によって結果は異なります。\n\n"
                   "参考: https://doi.org/10.1016/j.lindif.2023.102274",
          rating_accuracy=3, rating_evidence=3, rating_usefulness=3, notes="サンプル: 架空の回答例。")
    b.add("ai_responses", comparison_id=cmp1, provider="Claude", model="(サンプル)", obtained_at="2026-12-01", method="手動貼付",
          response="結論は「設計と評価方法による」です。\n\n"
                   "高校数学のフィールド実験では、制約のないAI支援で練習中の成績は上がった一方、AIなしの試験では成績が下がったと報告されています。ヒント中心の設計ではこの低下が緩和されたとされます。\n\n"
                   "練習時の成績と定着を分けて測ることを勧めます。出典: https://papers.ssrn.com/sol3/papers.cfm?abstract_id=4895486",
          rating_accuracy=4, rating_evidence=4, rating_usefulness=4, notes="サンプル: 架空の回答例。")
    b.add("ai_responses", comparison_id=cmp1, provider="Gemini", model="(サンプル)", obtained_at="2026-12-01", method="手動貼付",
          response="生成AIを使えば学習効果は必ず高まります。すべての学習者で学習時間が50%短縮されることが証明されています。\n\n"
                   "詳しくは https://example.com/ai-learning-study を参照してください。",
          rating_accuracy=1, rating_evidence=1, rating_usefulness=2,
          notes="サンプル: 断定的で根拠不明な回答の例(架空)。URLは未登録のため検査で検出される。")
    b.add("report_sections", title="はじめに", level=1, position=10, purpose="背景と問いの提示", status="下書き",
          body="生成AIの普及により、学習支援への活用が急速に広がっている。本レポートは、学習成果への影響と利用条件を整理する。")
    b.add("report_sections", title="学習成果への影響", level=1, position=20, purpose="RQ1への回答", status="下書き",
          claim_ids=f"{c1}, {c3}")
    b.add("report_sections", title="公的ガイドラインの示す利用条件", level=1, position=30, purpose="RQ2への回答", status="未着手",
          claim_ids=f"{c2}")
    b.add("report_sections", title="研修設計への示唆", level=1, position=40, purpose="提案", status="未着手")
    return b.data


def theme_programming():
    b = B({"title": "効果的なプログラミング教育", "status": "調査中", "tags": "プログラミング,教授法,初学者",
           "purpose": "初学者向けプログラミング研修で、限られた時間で自力でコードを書ける状態に到達させる教授法を選ぶ。",
           "scope": "対象: 初学者(大学初年次・社会人研修)。対象外: 小学校段階、競技プログラミング。",
           "audience": "IT研修講師"})
    q1 = b.add("questions", text="初学者に対して、どの教授法が自力でコードを書く力の獲得に有効か。", level="主RQ", priority="高", status="調査中")
    q2 = b.add("questions", text="ペアプログラミングは個人の習得度を高めるか。", level="副RQ", priority="中", status="未着手")
    h1 = b.add("hypotheses", statement="初学者には、自由な問題解決より、解説付き例題(worked example)と段階的な足場かけを先に与えるほうが習得が速い。",
               question_id=q1, role="主仮説", status="検証中", confidence=70,
               plan_method="認知負荷理論と例題効果に関する実証研究・レビューを収集する。",
               plan_data="教育心理学・計算機教育(SIGCSE等)の研究",
               support_criteria="初学者で例題学習群が問題解決のみ群を上回る結果が複数ある。",
               refute_criteria="初学者でも差がない、または問題解決先行が上回る結果が複数ある。")
    h2 = b.add("hypotheses", statement="先に問題解決に挑戦させてから解説する(生産的失敗)ほうが、概念理解と転移に有利である。",
               question_id=q1, role="対立仮説", parent_id=h1, status="未検証", confidence=40)
    h3 = b.add("hypotheses", statement="ペアプログラミングは課題の完成度と継続率を高めるが、個人試験の成績への効果は小さい。",
               question_id=q2, role="主仮説", status="未検証", confidence=50, plan_method="",
               refute_criteria="")
    s1 = b.add("sources", title="Cognitive load during problem solving: Effects on learning", source_type="学術論文",
               authors="Sweller, J.", publisher="Cognitive Science", published_date="1988", doi="10.1207/s15516709cog1202_4",
               url="https://doi.org/10.1207/s15516709cog1202_4", accessed_date="2026-12-01", reliability="A",
               reliability_note="査読誌・認知負荷理論の基礎文献。", is_primary=1)
    s2 = b.add("sources", title="Why minimal guidance during instruction does not work", source_type="学術論文",
               authors="Kirschner, P. A., Sweller, J., Clark, R. E.", publisher="Educational Psychologist", published_date="2006",
               doi="10.1207/s15326985ep4102_1", url="https://doi.org/10.1207/s15326985ep4102_1", accessed_date="2026-12-01",
               reliability="A", reliability_note="査読誌のレビュー論文。反論論文も多い点に留意。")
    s3 = b.add("sources", title="Parson's programming puzzles: a fun and effective learning tool for first programming courses",
               source_type="学術論文", authors="Parsons, D., Haden, P.", publisher="Proceedings of the 8th Australasian Conference on Computing Education",
               published_date="2006", reliability="B", reliability_note="会議録。小規模な実践報告。",
               notes="サンプル: URL・DOI未登録のため検査で S01 が検出される例。")
    s4 = b.add("sources", title="The effects of pair-programming on performance in an introductory programming course",
               source_type="学術論文", authors="McDowell, C., Werner, L., Bullock, H., Fernald, J.", publisher="SIGCSE 2002 (ACM)",
               published_date="2002", reliability="B", reliability_note="会議録の実証研究。単一大学のデータ。")
    s5 = b.add("sources", title="プログラミング学習のコツまとめ(個人ブログの例)", source_type="Webページ",
               publisher="", reliability="未評価", notes="サンプル: 発行主体・日付・信頼性が未記録の情報源の例。")
    e1 = b.add("evidence", content="手段目標分析による問題解決は認知負荷が高く、スキーマ獲得を妨げうると論じている。",
               kind="事実", source_id=s1, verified=0, strength="強", locator="(要確認)")
    e2 = b.add("evidence", content="初学者に対しては、最小限の指導よりも明示的な指導(例題等)のほうが有効だとする研究を整理している。",
               kind="事実", source_id=s2, verified=0, strength="強")
    e3 = b.add("evidence", content="コード行を並べ替えるパズル形式の課題を、初年次の授業で用いた実践を報告している。",
               kind="事実", source_id=s3, verified=0, strength="弱")
    e4 = b.add("evidence", content="ペアで学んだ学生は、プログラミング課題の成績や科目の継続率で個人学習の学生を上回ったと報告している。",
               kind="事実", source_id=s4, verified=0, strength="中")
    e5 = b.add("evidence", content="同研究では、期末試験の成績には明確な差が見られなかったと報告している。",
               kind="事実", source_id=s4, verified=0, strength="中", notes="サンプル要約。差の有無と統計的有意性を原典で確認すること。")
    e6 = b.add("evidence", content="とにかく毎日たくさんコードを書けば誰でも上達する。", kind="推測", source_id=s5, verified=0, strength="弱")
    b.link(e1, "hypothesis", h1, "支持")
    b.link(e2, "hypothesis", h1, "支持")
    b.link(e4, "hypothesis", h3, "支持")
    b.link(e5, "hypothesis", h3, "支持")
    c1 = b.add("claims", text="初学者研修の前半は、解説付き例題→穴埋め→並べ替え→自力記述の順で足場を外していく構成が妥当である。",
               kind="提案", question_id=q1, hypothesis_id=h1, status="未確認", confidence=65)
    c2 = b.add("claims", text="初学者にとって、例題なしの問題解決は認知負荷が高く、学習を妨げうる。",
               kind="事実", question_id=q1, hypothesis_id=h1, status="確認済", confidence=75)
    c3 = b.add("claims", text="ペアプログラミングは試験成績も大きく向上させる。", kind="推測", question_id=q2, hypothesis_id=h3,
               status="確認済", confidence=40, notes="サンプル: 反証エビデンスがあるのに確認済になっている例(C03)。")
    b.link(e1, "claim", c2, "支持")
    b.link(e2, "claim", c2, "支持")
    b.link(e2, "claim", c1, "支持")
    b.link(e3, "claim", c1, "補足")
    b.link(e4, "claim", c3, "支持")
    b.link(e5, "claim", c3, "反証")
    b.add("challenges", content="例題効果は学習者の熟達に伴い逆転する(熟達化逆転効果)ため、研修後半では自力の問題解決を増やすべきかもしれない。",
          kind="反証", target_type="claim", target_id=c1, status="受容して修正",
          response="研修後半で足場を外し、自力記述と誤り修正の比率を上げる構成に修正した。")
    b.add("conflicts", topic="ペアプログラミングの成績への効果", kind="方法の相違", source_a_id=s4,
          statement_a="課題成績・継続率は向上", source_b_id=s4, statement_b="期末試験成績は明確な差なし",
          analysis="同一研究内で評価指標(共同成果物か個人試験か)が異なる。", status="調査中")
    b.add("report_sections", title="結論の要約", level=1, position=10, status="未着手")
    b.add("report_sections", title="推奨する研修構成", level=1, position=20, claim_ids=f"{c1}, {c2}", status="下書き",
          body="以下の主張に基づき、研修の前半と後半で指導の比重を変える。")
    b.add("report_sections", title="ペアプログラミングの扱い", level=2, position=30, claim_ids=f"{c3}", status="未着手")
    return b.data


def theme_km():
    b = B({"title": "知識管理手法", "status": "計画中", "tags": "ナレッジマネジメント,ノート術,学習法",
           "purpose": "個人と組織の知識管理手法を比較し、研修教材と業務ノウハウを再利用可能な形で蓄積する仕組みを選ぶ。",
           "scope": "対象: 個人の知識管理(ノート術)と組織の知識共有。対象外: 特定ツールの機能比較。",
           "audience": "教材制作者・チームリーダー"})
    q1 = b.add("questions", text="個人の知識を再利用可能にする方法として、どの手法がどの条件で有効か。", level="主RQ", priority="高", status="未着手")
    q2 = b.add("questions", text="暗黙知を組織で共有するには何が必要か。", level="副RQ", priority="中", status="未着手")
    h1 = b.add("hypotheses", statement="知識は保存するだけでは再利用されず、検索・想起・他者への説明の機会を設計した場合に再利用が増える。",
               question_id=q1, role="主仮説", status="未検証", confidence=60,
               plan_method="学習科学(想起練習・分散学習)と知識管理研究を照合する。",
               refute_criteria="保存のみで再利用・成果が向上したという研究が主流である。")
    h2 = b.add("hypotheses", statement="暗黙知の共有には文書化よりも共同作業・対話の場が先に必要である。",
               question_id=q2, role="主仮説", status="未検証", confidence=55)
    s1 = b.add("sources", title="The Knowledge-Creating Company", source_type="書籍", authors="Nonaka, I., Takeuchi, H.",
               publisher="Oxford University Press", published_date="1995", reliability="A",
               reliability_note="知識創造理論(SECIモデル)の基本文献。", is_primary=1)
    s2 = b.add("sources", title="Review: Knowledge Management and Knowledge Management Systems: Conceptual Foundations and Research Issues",
               source_type="学術論文", authors="Alavi, M., Leidner, D. E.", publisher="MIS Quarterly", published_date="2001",
               doi="10.2307/3250961", url="https://doi.org/10.2307/3250961", accessed_date="2026-12-01", reliability="A",
               reliability_note="査読誌のレビュー論文。")
    s3 = b.add("sources", title="Improving Students' Learning With Effective Learning Techniques", source_type="学術論文",
               authors="Dunlosky, J. ほか", publisher="Psychological Science in the Public Interest", published_date="2013",
               doi="10.1177/1529100612453266", url="https://doi.org/10.1177/1529100612453266", accessed_date="2026-12-01",
               reliability="A", reliability_note="査読誌の大規模レビュー。")
    s4 = b.add("sources", title="How to Take Smart Notes", source_type="書籍", authors="Ahrens, S.", publisher="(自費出版・版により異なる)",
               published_date="2017", reliability="C", reliability_note="実践書。ルーマンの事例は逸話的で、効果の実証研究ではない。")
    e1 = b.add("evidence", content="暗黙知と形式知の相互変換(共同化・表出化・連結化・内面化)により組織的に知識が創造されるというモデルを提示している。",
               kind="事実", source_id=s1, verified=0, strength="強")
    e2 = b.add("evidence", content="練習テスト(想起)と分散学習は有用性が高く、再読やハイライトは有用性が低いと評価している。",
               kind="事実", source_id=s3, verified=0, strength="強")
    e3 = b.add("evidence", content="カード型のノートを相互に結び付ける手法(ツェッテルカステン)が多産な執筆を支えたという事例を紹介している。",
               kind="事実", source_id=s4, verified=0, strength="弱")
    e4 = b.add("evidence", content="ノートの相互リンクは、想起と再構成の機会を増やすことで再利用を促している可能性がある。",
               kind="推測", source_id=s4, verified=0, strength="弱")
    b.link(e2, "hypothesis", h1, "支持")
    b.link(e4, "hypothesis", h1, "補足")
    b.link(e1, "hypothesis", h2, "支持")
    c1 = b.add("claims", text="教材・ノウハウの蓄積は、保存の仕組みだけでなく定期的な想起と再編集の手順を含めて設計すべきである。",
               kind="提案", question_id=q1, hypothesis_id=h1, status="未確認", confidence=65)
    c2 = b.add("claims", text="ツェッテルカステンは生産性を高めることが実証されている。", kind="事実", question_id=q1,
               status="未確認", confidence=30, notes="サンプル: 根拠が逸話的(信頼性C)な事実主張の例。")
    b.link(e2, "claim", c1, "支持")
    b.link(e3, "claim", c2, "支持")
    b.add("challenges", content="学習科学の知見(個人の記憶)を、組織の知識再利用にそのまま適用できるとは限らない。",
          kind="前提への疑問", target_type="hypothesis", target_id=h1, status="未対応")
    b.add("report_sections", title="手法の比較", level=1, position=10, status="未着手", claim_ids=f"{c1}, {c2}")
    return b.data


def main():
    data = {
        "format": "ai-research-workbench", "version": 1, "exported_at": "2026-12-17T00:00:00",
        "note": "サンプルデータ。操作説明用であり、主張・エビデンスは原典未確認の例示である。AI回答は架空の例。",
        "projects": [theme_genai(), theme_programming(), theme_km()],
        "files": {},
    }
    for p in data["projects"]:
        p["project"]["is_sample"] = 1
    with open(OUT, "w", encoding="utf-8") as fh:
        json.dump(data, fh, ensure_ascii=False, indent=1)
    print("written:", OUT)


if __name__ == "__main__":
    main()
