"""7種類の出力の生成。

方針:
- 文章は登録データの事実から組み立て、形容詞や比較表現を付け足さない。
- 数値は単位・基準・測定方法とともに示し、測定方法が無い数値には注記を付ける。
- 貢献範囲(単独/主担当/分担/支援)を必ず併記し、チームの成果を個人の成果として書かない。
- 市場価値・年収・適合率などの数値スコアは算出しない。
- データの読み出しはすべて policy.View を通し、読者に応じた除外を一箇所で保証する。
"""

from __future__ import annotations

from datetime import date

from . import matching
from .document import Document
from .policy import View
from .schema import (AUDIENCES, CERT_STATUS, COLLECTIONS, CONTRIBUTION, CONTRIBUTION_PHRASE,
                     DELIVERABLE_CATEGORY, EMPLOYMENT, EVALUATION_SOURCE, LEARNING_STATUS,
                     LEVEL_SHORT, LEVELS, PROVABILITY, PROVABILITY_SHORT, REPRODUCIBILITY,
                     REPRODUCIBILITY_SHORT, SKILL_COLLECTIONS)
from .store import Store, collection_of
from .validate import date_key

REPORTS = {
    "resume": {"label": "職務経歴書", "default_audience": "application"},
    "skillmap": {"label": "スキルマップ", "default_audience": "application"},
    "portfolio": {"label": "ポートフォリオ", "default_audience": "public"},
    "summary": {"label": "職務経歴の要約", "default_audience": "application"},
    "job_match": {"label": "求人要件との対応表", "default_audience": "private", "needs_job": True},
    "gap_plan": {"label": "不足技能と習得計画", "default_audience": "private", "uses_job": True},
    "interview": {"label": "面接準備用の経験整理", "default_audience": "private", "uses_job": True},
}

DRAFT_NOTE = "この文章は登録データから機械的に組み立てた下書きです。提出前に本人が事実関係と表現を確認してください。"


# ---------------------------------------------------------------------------
# 共通の書式ヘルパー
# ---------------------------------------------------------------------------

def ym(s) -> str:
    if not s:
        return ""
    s = str(s)
    if len(s) >= 7:
        return f"{s[:4]}年{int(s[5:7])}月"
    return f"{s[:4]}年"


def period(it) -> str:
    s, e = it.get("start"), it.get("end")
    if not s and not e:
        return ""
    return f"{ym(s)}～{ym(e) if e else '現在'}"


def by_start_desc(items, key="start"):
    return sorted(items, key=lambda x: date_key(x.get(key)), reverse=True)


def metric_text(it) -> str:
    """数値を、単位・基準・測定方法と一体で文字列化する。"""
    v = it.get("metric_value")
    if not v:
        return ""
    s = f"{v}{it.get('metric_unit') or ''}"
    extra = []
    if it.get("baseline"):
        extra.append(f"基準: {it['baseline']}")
    if it.get("measurement"):
        extra.append(f"測定: {it['measurement']}")
    else:
        extra.append("測定方法未記入")
    return f"{s}({'、'.join(extra)})"


def before_after(it) -> str:
    b, a = it.get("before"), it.get("after")
    if not (b or a):
        return ""
    s = f"{b or '(未記入)'} → {a or '(未記入)'}"
    s += f"(測定: {it['measurement']})" if it.get("measurement") else "(測定方法未記入)"
    return s


def contribution(it) -> str:
    return CONTRIBUTION_PHRASE.get(it.get("contribution"), "")


def evidence_label(it) -> str:
    p = it.get("provability")
    if not p:
        return ""
    s = f"根拠: {PROVABILITY_SHORT[p]}"
    return s


def achievement_line(it, show_evidence: bool) -> str:
    parts = [it.get("statement") or it.get("name") or ""]
    m = metric_text(it) if collection_of(it["id"]) == "achievements" else before_after(it)
    if m:
        parts.append(m)
    c = contribution(it)
    if c:
        parts.append(f"[{c}]")
    if show_evidence and it.get("provability"):
        parts.append(f"[{evidence_label(it)}]")
    return " ".join(p for p in parts if p)


def title_of(it) -> str:
    col = collection_of(it["id"])
    return it.get(COLLECTIONS[col]["title_field"]) or it["id"]


def skill_names(view: View, item_id: str) -> str:
    names = []
    for col in SKILL_COLLECTIONS:
        names += [s["name"] for s in view.related(item_id, col)]
    return "、".join(names)


class Ctx:
    def __init__(self, store: Store, audience: str, options: dict | None = None):
        self.store = store
        self.view = View(store, audience)
        self.audience = audience
        self.options = options or {}
        self.warnings: list[str] = []

    @property
    def private(self):
        return self.audience == "private"

    def provable(self, items):
        """応募用・公開用では本人記録のみ(D)の実績を既定で除外する。"""
        if self.private or self.options.get("include_unverified"):
            return items
        return [x for x in items if x.get("provability") in ("A", "B", "C")]

    def all_skills(self):
        out = []
        for col in SKILL_COLLECTIONS:
            for s in self.view.items(col):
                out.append((col, s))
        return out

    def job(self):
        jid = self.options.get("job")
        if not jid:
            return None
        job = self.store.get(jid)  # 求人は本人の管理用なので View を通さない
        if job is None:
            raise ValueError(f"求人 {jid} が見つかりません")
        return job

    def evidence_of_skill(self, skill_id):
        out = {}
        for col in ("achievements", "improvements", "deliverables", "certifications",
                    "evaluations", "projects"):
            items = self.view.related(skill_id, col)
            if col in ("achievements", "improvements"):
                items = self.provable(items)
            out[col] = items
        return out

    def positions_of(self, item_id):
        """項目が属する職務経歴(直接、またはプロジェクト経由)。"""
        found = {p["id"]: p for p in self.view.related(item_id, "positions")}
        for prj in self.view.related(item_id, "projects"):
            for p in self.view.related(prj["id"], "positions"):
                found[p["id"]] = p
        return list(found.values())


def header(ctx: Ctx, title: str) -> Document:
    name = ctx.view.display_name()
    sub = f"{date.today().year}年{date.today().month}月{date.today().day}日現在"
    if name:
        sub += f"　氏名: {name}"
    doc = Document(title, sub)
    if ctx.private:
        doc.note(f"出力区分: {AUDIENCES[ctx.audience]}。非公開・機密の項目も含みます。外部に提出しないでください。")
    return doc


# ---------------------------------------------------------------------------
# 1. 職務経歴書
# ---------------------------------------------------------------------------

def build_resume(ctx: Ctx) -> Document:
    v = ctx.view
    doc = header(ctx, "職務経歴書")

    doc.h(1, "職務要約")
    if v.profile.get("summary"):
        doc.p(v.profile["summary"])
    else:
        doc.p(summary_paragraph(ctx))
        ctx.warnings.append("職務要約が未記入のため、登録データから下書きを生成しました。" + DRAFT_NOTE)

    strong_skills = [(c, s) for c, s in ctx.all_skills() if int(s.get("level") or 0) >= 3]
    if strong_skills:
        doc.h(1, "活かせる経験・知識・スキル")
        by_domain = {}
        for c, s in strong_skills:
            by_domain.setdefault(s.get("domain") or "その他", []).append(s)
        for dom, items in by_domain.items():
            lines = []
            for s in sorted(items, key=lambda x: -int(x.get("level") or 0)):
                line = f"{s['name']}({LEVEL_SHORT[str(s['level'])]})"
                if s.get("description"):
                    line += f": {s['description']}"
                lines.append(line)
            doc.h(3, dom)
            doc.ul(lines)

    doc.h(1, "職務経歴")
    positions = by_start_desc(v.items("positions"))
    used_projects, used_ach = set(), set()
    for pos in positions:
        doc.h(2, f"{period(pos)}　{pos.get('organization', '')}")
        doc.kv([("職種・役職", pos.get("title")), ("部署", pos.get("department")),
                ("雇用形態", EMPLOYMENT.get(pos.get("employment_type"), ""))])
        doc.p(pos.get("summary", ""))
        if pos.get("responsibilities"):
            doc.h(4, "主な担当業務")
            doc.ul(pos["responsibilities"])
        projects = by_start_desc(v.related(pos["id"], "projects"))
        rows = []
        for prj in projects:
            used_projects.add(prj["id"])
            rows.append(project_row(ctx, prj, used_ach))
        if rows:
            doc.h(4, "主なプロジェクト")
            doc.table(["期間", "内容・役割", "自分が行ったこと", "結果・実績"], rows, [16, 34, 28, 30])
        direct = ctx.provable(v.related(pos["id"], "achievements") + v.related(pos["id"], "improvements"))
        direct = [a for a in direct if a["id"] not in used_ach]
        if direct:
            doc.h(4, "主な実績・改善事例")
            doc.ul([achievement_line(a, ctx.private) for a in by_start_desc(direct)])
            used_ach.update(a["id"] for a in direct)

    rest = [p for p in v.items("projects") if p["id"] not in used_projects]
    if rest:
        doc.h(2, "その他のプロジェクト")
        doc.table(["期間", "内容・役割", "自分が行ったこと", "結果・実績"],
                  [project_row(ctx, p, used_ach) for p in by_start_desc(rest)], [16, 34, 28, 30])
    loose = ctx.provable(v.items("achievements") + v.items("improvements"))
    loose = [a for a in loose if a["id"] not in used_ach]
    if loose:
        doc.h(2, "その他の実績・改善事例")
        doc.ul([achievement_line(a, ctx.private) for a in by_start_desc(loose)])
        used_ach.update(a["id"] for a in loose)

    certs = [c for c in v.items("certifications") if c.get("status") in ("acquired", "scheduled")]
    if certs:
        doc.h(1, "資格")
        rows = []
        for c in sorted(certs, key=lambda x: (x.get("status") != "acquired", date_key(x.get("acquired")))):
            when = ym(c.get("acquired")) if c.get("status") == "acquired" else CERT_STATUS["scheduled"]
            row = [when, c["name"], c.get("issuer", "")]
            if ctx.private:
                row.append(c.get("credential_id", ""))
            rows.append(row)
        doc.table(["取得", "資格名", "認定機関"] + (["登録番号"] if ctx.private else []), rows)

    dels = v.items("deliverables")
    if dels:
        doc.h(1, "主な制作物")
        doc.table(["時期", "名称", "種類・規模", "担当範囲"],
                  [[ym(d.get("created")), d["name"],
                    "、".join(x for x in [DELIVERABLE_CATEGORY.get(d.get("category"), ""),
                                         d.get("scale", "")] if x),
                    d.get("my_role", "")] for d in by_start_desc(dels, "created")])

    learn = [x for x in v.items("learning") if x.get("status") in ("completed", "ongoing")]
    if learn:
        doc.h(1, "自己研鑽・学習歴")
        doc.table(["期間", "内容", "提供元", "状態"],
                  [[period(x) or ym(x.get("end")), x["name"], x.get("provider", ""),
                    LEARNING_STATUS.get(x.get("status"), "")] for x in by_start_desc(learn)])

    if v.profile.get("education"):
        doc.h(1, "学歴")
        doc.ul(v.profile["education"])

    if v.profile.get("self_pr"):
        doc.h(1, "自己PR")
        doc.p(v.profile["self_pr"])

    if ctx.private:
        ach = v.items("achievements") + v.items("improvements")
        if ach:
            doc.h(1, "【本人用】実績の根拠一覧")
            doc.table(["実績・事例", "証明可能性", "根拠資料", "再現性"],
                      [[title_of(a), PROVABILITY.get(a.get("provability"), "未設定"),
                        "\n".join(a.get("evidence") or []) or "未記入",
                        REPRODUCIBILITY.get(a.get("reproducibility"), "未設定")] for a in ach])
    return doc


def project_row(ctx: Ctx, prj, used_ach):
    v = ctx.view
    head = [prj.get("name", "")]
    if prj.get("client_public"):
        head.append(f"対象: {prj['client_public']}")
    if prj.get("overview"):
        head.append(prj["overview"])
    role = [x for x in [prj.get("role"),
                        f"{prj['team_size']}名体制" if prj.get("team_size") else "",
                        CONTRIBUTION.get(prj.get("contribution"), "")] if x]
    if role:
        head.append("役割: " + " / ".join(role))
    if prj.get("technologies"):
        head.append("技術・手法: " + "、".join(prj["technologies"]))
    acts = "\n".join(f"・{a}" for a in prj.get("actions") or [])
    results = [f"・{r}" for r in prj.get("results") or []]
    linked = ctx.provable(v.related(prj["id"], "achievements") + v.related(prj["id"], "improvements"))
    for a in linked:
        used_ach.add(a["id"])
        results.append("・" + achievement_line(a, ctx.private))
    return [period(prj), "\n".join(head), acts, "\n".join(results)]


# ---------------------------------------------------------------------------
# 2. スキルマップ
# ---------------------------------------------------------------------------

def build_skillmap(ctx: Ctx) -> Document:
    v = ctx.view
    doc = header(ctx, "スキルマップ")
    doc.note("水準は本人の自己評価です。各水準の判断根拠として、関連付けた実績・成果物・資格等の件数と、"
             "そのうち最も強い証明可能性を併記しています。市場価値や他者との比較を表すものではありません。")
    doc.h(1, "水準の定義")
    doc.table(["水準", "定義"], [[k, LEVELS[k][2:]] for k in LEVELS])

    skills = ctx.all_skills()
    by_domain = {}
    for col, s in skills:
        by_domain.setdefault(s.get("domain") or "その他", []).append((col, s))

    doc.h(1, "分野別の水準と根拠")
    unsupported = []
    for dom in sorted(by_domain):
        rows = []
        for col, s in sorted(by_domain[dom], key=lambda x: (-int(x[1].get("level") or 0), x[1]["name"])):
            ev = ctx.evidence_of_skill(s["id"])
            counts = [("実績", len(ev["achievements"])), ("改善", len(ev["improvements"])),
                      ("成果物", len(ev["deliverables"])), ("資格", len(ev["certifications"])),
                      ("評価", len(ev["evaluations"])), ("PJ", len(ev["projects"]))]
            count_txt = " ".join(f"{k}{n}" for k, n in counts if n) or "未登録"
            provs = [e.get("provability") for e in ev["achievements"] + ev["improvements"]
                     if e.get("provability")]
            best = min(provs) if provs else ""
            if ev["certifications"] or ev["deliverables"]:
                best_txt = "A/B相当(資格・成果物あり)" if not best or best > "B" else PROVABILITY_SHORT[best]
            else:
                best_txt = PROVABILITY_SHORT.get(best, "-")
            lv = str(s.get("level") or "")
            tl = str(s.get("target_level") or "")
            rows.append([s["name"], "知識" if col == "knowledge" else "技能",
                         f"{lv} {LEVEL_SHORT.get(lv, '')}".strip(),
                         f"{tl} {LEVEL_SHORT.get(tl, '')}".strip() if tl else "-",
                         count_txt, best_txt, str(s.get("last_used") or "-")])
            if int(lv or 0) >= 3 and count_txt == "未登録":
                unsupported.append(s["name"])
        doc.h(2, dom)
        doc.table(["名称", "区分", "現在", "目標", "根拠の件数", "最も強い根拠", "最終使用"], rows)

    positions = by_start_desc(v.items("positions"))
    if positions and skills:
        doc.h(1, "職務経歴との対応")
        doc.note("● はその職務経歴で使用した根拠(プロジェクト・実績・成果物等の関連付け)があることを示します。")
        heads = ["名称"] + [f"{p.get('organization', '')}\n{ym(p.get('start'))}～" for p in positions]
        rows = []
        for col, s in skills:
            used = set()
            for p in ctx.positions_of(s["id"]):
                used.add(p["id"])
            for c in ("achievements", "improvements", "deliverables", "evaluations"):
                for e in v.related(s["id"], c):
                    for p in ctx.positions_of(e["id"]):
                        used.add(p["id"])
            rows.append([s["name"]] + ["●" if p["id"] in used else "" for p in positions])
        doc.table(heads, rows)

    if ctx.private and unsupported:
        doc.h(1, "【本人用】根拠が未登録の水準3以上")
        doc.ul(unsupported)
    return doc


# ---------------------------------------------------------------------------
# 3. ポートフォリオ
# ---------------------------------------------------------------------------

def build_portfolio(ctx: Ctx) -> Document:
    v = ctx.view
    doc = header(ctx, "ポートフォリオ")
    if v.profile.get("headline"):
        doc.p(v.profile["headline"])

    dels = v.items("deliverables")
    doc.h(1, "制作物")
    if not dels:
        doc.p("この出力区分で掲載できる制作物はありません。")
    by_cat = {}
    for d in dels:
        by_cat.setdefault(d.get("category") or "other", []).append(d)
    for cat in DELIVERABLE_CATEGORY:
        if cat not in by_cat:
            continue
        doc.h(2, DELIVERABLE_CATEGORY[cat])
        for d in by_start_desc(by_cat[cat], "created"):
            doc.h(3, d["name"])
            evals = v.related(d["id"], "evaluations")
            doc.kv([("制作時期", ym(d.get("created"))), ("対象者", d.get("audience")),
                    ("分量・規模", d.get("scale")), ("担当範囲", d.get("my_role")),
                    ("関連スキル", skill_names(v, d["id"])),
                    ("公開URL", d.get("public_url")),
                    ("サンプル", "提示可能(ご要望に応じて)" if d.get("sample_available") else "")])
            doc.p(d.get("description", ""))
            for e in evals:
                doc.ul([evaluation_line(e)])

    ach = ctx.provable(v.items("achievements"))
    imps = ctx.provable(v.items("improvements"))
    if ach or imps:
        doc.h(1, "実績・改善事例")
        doc.note("各項目に、根拠の証明可能性(第三者検証可/記録あり・提示可/記録あり・提示不可)を併記しています。")
        for a in by_start_desc(ach):
            doc.h(3, a["statement"].split("\n")[0][:60])
            doc.kv([("時期", period(a)), ("内容", a["statement"]), ("数値", metric_text(a)),
                    ("貢献範囲", CONTRIBUTION.get(a.get("contribution"), "")),
                    ("根拠", PROVABILITY_SHORT.get(a.get("provability"), "")),
                    ("再現性", REPRODUCIBILITY_SHORT.get(a.get("reproducibility"), "")),
                    ("関連スキル", skill_names(v, a["id"]))])
        for i in by_start_desc(imps):
            doc.h(3, i["name"])
            doc.kv([("時期", period(i)), ("課題", i.get("problem")), ("施策", i.get("action")),
                    ("改善前後", before_after(i)),
                    ("貢献範囲", CONTRIBUTION.get(i.get("contribution"), "")),
                    ("根拠", PROVABILITY_SHORT.get(i.get("provability"), "")),
                    ("再現性", REPRODUCIBILITY_SHORT.get(i.get("reproducibility"), "")),
                    ("転用できる知見", i.get("lesson"))])

    evals = [e for e in v.items("evaluations") if not v.related(e["id"], "deliverables")]
    if evals:
        doc.h(1, "第三者からの評価")
        doc.ul([evaluation_line(e) for e in by_start_desc(evals, "date")])

    certs = [c for c in v.items("certifications") if c.get("status") == "acquired"]
    if certs:
        doc.h(1, "資格")
        doc.table(["取得", "資格名", "認定機関", "確認先"],
                  [[ym(c.get("acquired")), c["name"], c.get("issuer", ""), c.get("verify_url", "")]
                   for c in certs])
    return doc


def evaluation_line(e) -> str:
    who = e.get("evaluator_public") or EVALUATION_SOURCE.get(e.get("source_type"), "")
    s = f"{who}({ym(e.get('date'))}): {e.get('summary', '')}"
    if e.get("metric_value"):
        s += f" / {e['metric_value']}{e.get('metric_unit') or ''}"
        if e.get("sample_size"):
            s += f"(n={e['sample_size']})"
    if e.get("quote"):
        s += f" 原文:「{e['quote']}」"
    return s


# ---------------------------------------------------------------------------
# 4. 職務経歴の要約
# ---------------------------------------------------------------------------

def career_years(positions) -> float:
    """職務経歴の期間の和集合(重複期間は二重に数えない)。年単位、小数1桁。"""
    def to_month(s, end=False):
        s = str(s)
        y = int(s[:4])
        m = int(s[5:7]) if len(s) >= 7 else (12 if end else 1)
        return y * 12 + m - 1
    today = date.today()
    spans = []
    for p in positions:
        if not p.get("start"):
            continue
        s = to_month(p["start"])
        e = to_month(p["end"], True) if p.get("end") else today.year * 12 + today.month - 1
        if e >= s:
            spans.append((s, e))
    spans.sort()
    total, cur = 0, None
    for s, e in spans:
        if cur is None or s > cur[1] + 1:
            if cur:
                total += cur[1] - cur[0] + 1
            cur = [s, e]
        else:
            cur[1] = max(cur[1], e)
    if cur:
        total += cur[1] - cur[0] + 1
    return round(total / 12, 1)


def top_domains(ctx: Ctx, limit=4):
    score = {}
    for col, s in ctx.all_skills():
        if int(s.get("level") or 0) < 3:
            continue
        ev = ctx.evidence_of_skill(s["id"])
        n = sum(len(x) for x in ev.values())
        d = s.get("domain") or "その他"
        score[d] = score.get(d, 0) + n + 1
    return [d for d, _ in sorted(score.items(), key=lambda x: -x[1])][:limit]


def summary_paragraph(ctx: Ctx) -> str:
    v = ctx.view
    positions = sorted(v.items("positions"), key=lambda x: date_key(x.get("start")))
    sents = []
    if positions:
        first = positions[0]
        chain = "、".join(f"{p.get('organization', '')}での{p.get('title', '')}" for p in positions)
        sents.append(f"{ym(first.get('start'))}以降、{chain}として業務に従事してきました。")
    doms = top_domains(ctx)
    if doms:
        sents.append(f"独力で実務に適用できる水準として登録している主な分野は、{'、'.join(doms)}です。")
    ach = [a for a in ctx.provable(v.items("achievements")) if a.get("provability") in ("A", "B", "C")]
    ach.sort(key=lambda a: (a.get("provability"), -len(v.related(a["id"]))))
    if ach:
        quoted = "、".join(
            f"「{a['statement'].rstrip('。')}」({CONTRIBUTION_PHRASE.get(a.get('contribution'), '')})"
            for a in ach[:2])
        sents.append(f"主な実績として、{quoted}があります。")
    n_del = len(v.items("deliverables"))
    n_cert = len([c for c in v.items("certifications") if c.get("status") == "acquired"])
    tail = []
    if n_del:
        tail.append(f"制作物{n_del}件")
    if n_cert:
        tail.append(f"資格{n_cert}件")
    if tail:
        sents.append(f"本書には{'、'.join(tail)}を記載しています。")
    return "".join(sents) or "登録データが不足しているため要約を生成できません。"


def build_summary(ctx: Ctx) -> Document:
    v = ctx.view
    doc = header(ctx, "職務経歴の要約")
    positions = sorted(v.items("positions"), key=lambda x: date_key(x.get("start")))
    if v.profile.get("summary"):
        doc.h(1, "本人記述の職務要約")
        doc.p(v.profile["summary"])
    doc.h(1, "登録データからの要約(下書き)")
    doc.note(DRAFT_NOTE)
    doc.h(2, "一文版")
    years = career_years(positions)
    doms = top_domains(ctx, 3)
    one = v.profile.get("headline") or ""
    one = (one + "。") if one and not one.endswith("。") else one
    if years:
        one += f"職務経歴の通算は約{years}年(登録した在籍期間の合計、重複期間は除く)"
        one += f"で、主な分野は{'、'.join(doms)}です。" if doms else "です。"
    doc.p(one or "登録データが不足しています。")
    doc.h(2, "標準版(3～5文)")
    doc.p(summary_paragraph(ctx))
    if positions:
        doc.h(2, "経歴の流れ")
        doc.table(["期間", "勤務先", "職種・役職", "業務概要"],
                  [[period(p), p.get("organization", ""), p.get("title", ""), p.get("summary", "")]
                   for p in positions])
    doc.h(2, "要約に使った根拠")
    lines = []
    for a in ctx.provable(v.items("achievements"))[:5]:
        lines.append(achievement_line(a, True))
    doc.ul(lines or ["実績が未登録です。"])
    return doc


# ---------------------------------------------------------------------------
# 5. 求人要件との対応表
# ---------------------------------------------------------------------------

def build_job_match(ctx: Ctx) -> Document:
    job = ctx.job()
    if job is None:
        raise ValueError("求人要件との対応表には求人(job)の指定が必要です")
    doc = header(ctx, "求人要件との対応表")
    doc.kv([("職種", job.get("title")), ("企業", job.get("company")), ("求人URL", job.get("source_url"))])
    doc.note("判定は登録データとの語の一致による一次判定です。「根拠あり」= 対応スキルが水準3以上で、"
             "第三者に示せる根拠(資格・成果物・評価・証明可能性A～Cの実績)がある。"
             "「部分的」= 対応する登録はあるが水準または根拠が不足。「該当なし」= 対応する登録がない。"
             "適合率などの数値スコアは算出しません。最終判断は本人が行ってください。")
    results = matching.match_job(ctx.view, job)
    rows = []
    tally = {}
    for r in results:
        req = r["requirement"]
        key = (req["priority_label"], r["status"])
        tally[key] = tally.get(key, 0) + 1
        sk = "\n".join(f"{s['name']}(水準{s.get('level')})" for s in r["skills"]) or "-"
        ev = "\n".join(f"{title_of(e)[:40]}" + (f"[{PROVABILITY_SHORT[e['provability']]}]"
                                                 if e.get("provability") else "")
                       for e in r["evidence"][:6]) or "-"
        rows.append([req["priority_label"], req["text"], r["status"], sk, ev, "、".join(r["reasons"])])
    doc.h(1, "件数")
    trows = []
    for pr in ("必須", "歓迎"):
        n = [tally.get((pr, s), 0) for s in (matching.STATUS_OK, matching.STATUS_PARTIAL,
                                             matching.STATUS_NONE)]
        if sum(n):
            trows.append([pr, str(sum(n))] + [str(x) for x in n])
    doc.table(["区分", "要件数", "根拠あり", "部分的", "該当なし"], trows)
    doc.h(1, "要件ごとの対応")
    doc.table(["区分", "要件", "判定", "対応するスキル", "根拠", "不足している点"], rows)
    return doc


# ---------------------------------------------------------------------------
# 6. 不足技能と習得計画
# ---------------------------------------------------------------------------

STEPS_SKILL = [
    "到達基準を定める: 目標水準「{target}」に達したと判断できる行動・成果物を1文で書き、計画メモに記録する",
    "学習する: {learning}",
    "実践する: 実務または演習課題で適用し、プロジェクト経験・改善事例として記録する",
    "成果物にする: 第三者に見せられる形(公開可能なコード、教材サンプル、記事など)にまとめ、制作物として登録して関連付ける",
    "証明する: 資格、第三者評価(引用同意つき)、公開URLなど、証明可能性A/Bの根拠を得て関連付ける",
]
STEPS_PROOF = [
    "既存の根拠を棚卸しする: 関連する実績の根拠資料の名称・所在を記入し、証明可能性を見直す",
    "機密に触れない形で再構成する: 勤務先資料を使わず、一般化した題材でサンプル(教材・コード・手順書)を作り、制作物として登録する",
    "第三者の評価を得る: 受講者アンケート、推薦、レビュー等を記録し、引用の同意を確認する",
    "資格の要否を検討する: 求人要件や業界で一般に参照される資格があれば、学習履歴に「計画」として登録する",
]
STEPS_MISSING = [
    "要件の意味を確認する: 求人票の文脈から、求められている業務・水準を具体化する",
    "登録漏れを確認する: 過去の職務・プロジェクトに該当経験がないか見直し、あれば登録して関連付ける",
]


def collect_gaps(ctx: Ctx):
    gaps = []
    job = ctx.job()
    if job:
        for r in matching.match_job(ctx.view, job):
            if r["status"] == matching.STATUS_OK:
                continue
            kind = "求人要件: 該当なし" if r["status"] == matching.STATUS_NONE else "求人要件: 部分的"
            gaps.append({"name": r["requirement"]["text"], "kind": kind,
                         "priority": r["requirement"]["priority_label"],
                         "current": "、".join(
                             [f"{s['name']}(水準{s.get('level')})" for s in r["skills"]]
                             + [title_of(e)[:30] for e in r["evidence"][:2]]) or "対応する登録なし",
                         "target": "求人要件を満たす水準", "date": "要設定",
                         "skills": r["skills"], "reasons": r["reasons"]})
    for col, s in ctx.all_skills():
        lv, tl = int(s.get("level") or 0), int(s.get("target_level") or 0)
        if tl > lv:
            gaps.append({"name": s["name"], "kind": "技能: 目標水準に未達", "priority": "-",
                         "current": f"水準{lv} {LEVEL_SHORT.get(str(lv), '')}",
                         "target": f"水準{tl} {LEVEL_SHORT.get(str(tl), '')}",
                         "date": s.get("target_date") or "要設定", "skills": [s], "reasons": []})
        ev = ctx.evidence_of_skill(s["id"])
        strong = [e for e in ev["achievements"] + ev["improvements"] if e.get("provability") in ("A", "B")]
        strong += ev["certifications"] + ev["deliverables"] + ev["evaluations"]
        if lv >= 3 and not strong:
            gaps.append({"name": s["name"], "kind": "証明: 根拠が不足", "priority": "-",
                         "current": f"水準{lv}(自己評価)、第三者に示せる根拠なし",
                         "target": "証明可能性A/Bの根拠を1件以上",
                         "date": s.get("target_date") or "要設定", "skills": [s], "reasons": []})
    return gaps


def build_gap_plan(ctx: Ctx) -> Document:
    doc = header(ctx, "不足技能と習得計画")
    doc.note("不足の判定は、登録データ(水準・目標水準・根拠の関連付け)と、指定した求人要件から機械的に抽出しています。"
             "所要期間や工数は推定しません。目標時期は各スキルの「目標時期」に本人が設定してください。")
    job = ctx.job()
    if job:
        doc.kv([("対象の求人", f"{job.get('title', '')} {job.get('company', '') or ''}".strip())])
    gaps = collect_gaps(ctx)
    if not gaps:
        doc.p("抽出された不足はありません。目標水準や求人を登録すると、不足と計画を作成できます。")
        return doc
    doc.h(1, "不足の一覧")
    doc.table(["項目", "種類", "求人での区分", "現状", "目標", "目標時期"],
              [[g["name"], g["kind"], g["priority"], g["current"], g["target"], g["date"]] for g in gaps])
    doc.h(1, "項目別の習得・証明計画")
    for g in gaps:
        doc.h(2, f"{g['name']}({g['kind']})")
        learning = []
        for s in g["skills"]:
            learning += [x for x in ctx.view.related(s["id"], "learning")]
        learn_txt = ("登録済みの学習: " + "、".join(
            f"{x['name']}({LEARNING_STATUS.get(x.get('status'), '')})" for x in learning)) if learning \
            else "教材・講座を選び、学習履歴に「計画」として登録して関連付ける"
        target = g["target"]
        if g["kind"].startswith("証明"):
            steps = STEPS_PROOF
        elif g["kind"].endswith("該当なし"):
            steps = STEPS_MISSING + [s.format(target=target, learning=learn_txt) for s in STEPS_SKILL]
        else:
            steps = [s.format(target=target, learning=learn_txt) for s in STEPS_SKILL]
        if g["reasons"]:
            doc.p("不足している点: " + "、".join(g["reasons"]))
        doc.blocks.append({"t": "ul", "items": [f"手順{i + 1}. {s}" for i, s in enumerate(steps)]})
        memos = [s.get("plan") for s in g["skills"] if s.get("plan")]
        if memos and ctx.private:
            doc.p("本人の計画メモ: " + " / ".join(memos))
    return doc


# ---------------------------------------------------------------------------
# 7. 面接準備用の経験整理
# ---------------------------------------------------------------------------

def follow_up_questions(it) -> list[str]:
    qs = []
    col = collection_of(it["id"])
    c = it.get("contribution")
    if c in ("shared", "support", "lead"):
        qs.append("チームの中で、あなた自身が担当した範囲と判断した事項は何ですか。")
    if (it.get("metric_value") or it.get("after")) and not it.get("measurement"):
        qs.append("その数値はどのように測定しましたか。(測定方法が未記入です。答えを準備してください)")
    elif it.get("metric_value") or it.get("after"):
        qs.append("比較の基準は何で、他の要因の影響はどう切り分けましたか。")
    r = it.get("reproducibility")
    if r in ("low", "unknown", None):
        qs.append("同じ方法は別の組織・条件でも通用しますか。通用しない場合、何を変えますか。")
    else:
        qs.append("再現するための前提条件は何ですか。")
    if col == "improvements":
        qs.append("原因をどのように特定しましたか。他の選択肢と比べて、その施策を選んだ理由は何ですか。")
    qs.append("うまくいかなかった点と、そこから何を学びましたか。")
    if it.get("confidential"):
        qs.append("(守秘)顧客名・数値・固有名を伏せた説明の仕方を事前に決めておく。")
    return qs


def star_for(ctx: Ctx, it):
    v = ctx.view
    col = collection_of(it["id"])
    if col == "improvements":
        return {"S": it.get("problem"), "T": it.get("cause"), "A": it.get("action"),
                "R": before_after(it) or "(改善前後が未記入)"}
    prjs = v.related(it["id"], "projects")
    prj = prjs[0] if prjs else {}
    return {"S": prj.get("overview") or "(関連プロジェクトの概要を記入または関連付け)",
            "T": prj.get("role") or "(担当した役割)",
            "A": "\n".join(prj.get("actions") or []) or "(自分が行ったこと)",
            "R": "\n".join(x for x in [it.get("statement"), metric_text(it)] if x)}


def build_interview(ctx: Ctx) -> Document:
    v = ctx.view
    doc = header(ctx, "面接準備用の経験整理")
    doc.note("STAR(状況・課題・行動・結果)で経験を整理し、根拠と再現性、想定される深掘り質問を添えています。"
             "数値と貢献範囲は登録内容を超えて話さないこと。")
    job = ctx.job()
    if job:
        doc.h(1, f"求人要件と話す経験: {job.get('title', '')}")
        rows = []
        for r in matching.match_job(v, job):
            talk = [title_of(e)[:40] for e in r["evidence"]
                    if collection_of(e["id"]) in ("achievements", "improvements", "projects", "deliverables")]
            rows.append([r["requirement"]["priority_label"], r["requirement"]["text"], r["status"],
                         "\n".join(talk[:4]) or "(話せる経験が未登録)"])
        doc.table(["区分", "要件", "判定", "話す経験の候補"], rows)

    items = by_start_desc(v.items("achievements") + v.items("improvements"))
    doc.h(1, "経験ごとの整理")
    if not items:
        doc.p("実績・改善事例が未登録です。")
    for it in items:
        doc.h(2, title_of(it).split("\n")[0][:60])
        star = star_for(ctx, it)
        ev = it.get("evidence") or []
        doc.kv([("状況(S)", star["S"]), ("課題(T)", star["T"]), ("行動(A)", star["A"]),
                ("結果(R)", star["R"]),
                ("自分の貢献範囲", CONTRIBUTION.get(it.get("contribution"), "未設定")),
                ("根拠", f"{PROVABILITY.get(it.get('provability'), '未設定')}"
                        + (("\n" + "\n".join(ev)) if ev else "")),
                ("再現性", REPRODUCIBILITY.get(it.get("reproducibility"), "未設定")
                 + (f"\n条件: {it['reproducibility_conditions']}" if it.get("reproducibility_conditions") else "")),
                ("関連スキル", skill_names(v, it["id"])),
                ("転用できる知見", it.get("lesson"))])
        doc.h(4, "想定される深掘り質問")
        doc.ul(follow_up_questions(it))

    gaps = collect_gaps(ctx)
    if gaps:
        doc.h(1, "不足として問われうる点と回答の準備")
        doc.note("ごまかさずに、(1)現状の事実、(2)補っている方法・近い経験、(3)習得計画と時期、の順で答えを準備します。")
        doc.table(["項目", "種類", "現状の事実", "補っている方法・近い経験(記入)", "習得計画"],
                  [[g["name"], g["kind"], g["current"], "", f"目標: {g['target']} / 時期: {g['date']}"]
                   for g in gaps])

    doc.h(1, "共通質問の準備")
    doc.ul([
        "職務経歴の要約(1分版): 「職務経歴の要約」出力の一文版・標準版を声に出して確認する。",
        "異なる分野(例: 研究開発、コンサルティング、教育)を経験した理由と、分野をまたいで一貫している能力を、具体的な実績と結び付けて説明する。",
        "退職・転職の理由: 事実と、次の職務で実現したいことを分けて述べる。",
        "守秘義務: 勤務先・顧客の情報は一般化して話す方針を、最初に一言で伝えられるようにする。",
    ])
    return doc


BUILDERS = {
    "resume": build_resume,
    "skillmap": build_skillmap,
    "portfolio": build_portfolio,
    "summary": build_summary,
    "job_match": build_job_match,
    "gap_plan": build_gap_plan,
    "interview": build_interview,
}


def generate(store: Store, kind: str, audience: str | None = None, options: dict | None = None):
    """出力を生成し、伏せ字処理と漏えい検査を行う。

    戻り値: (Document, warnings)
    """
    if kind not in BUILDERS:
        raise ValueError(f"未知の出力: {kind}")
    audience = audience or REPORTS[kind]["default_audience"]
    ctx = Ctx(store, audience, options)
    doc = BUILDERS[kind](ctx)
    doc.map_text(ctx.view.redact)
    leaks = ctx.view.leak_check(doc.plain_text())
    warnings = list(ctx.warnings) + leaks
    if audience == "private":
        doc.warnings = list(warnings)
    return doc, warnings
