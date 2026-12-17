"""品質検査(未確認の主張・根拠不足・リンク切れ等の検出)。

検査はデータを変更しない読み取り専用の処理である。
各検出結果は severity(error / warning / info)、規則コード、対象、メッセージ、対処方法を持つ。
"""
import datetime as _dt
import re

URL_RE = re.compile(r"https?://[^\s<>\"'()\[\]{}、。」』]+")

RULES = {
    "C01": ("warning", "未確認の主張", "原典で確認し、確認状態を「確認済」に更新してください"),
    "C02": ("error", "根拠が対応付けられていない主張", "「主張と根拠」画面で支持するエビデンスを対応付けてください"),
    "C03": ("warning", "反証のある主張が確認済になっている", "反証エビデンスを検討し、主張を修正するか反論を記録してください"),
    "C04": ("warning", "事実主張の根拠が低信頼の情報源のみ", "信頼性A〜Cの情報源で裏付けてください"),
    "C05": ("error", "AI出力由来の主張が未確認", "AIの回答は一次情報で必ず裏付けてください"),
    "E01": ("error", "引用に情報源または所在(頁等)がない", "情報源と所在を登録してください"),
    "E02": ("warning", "事実・引用のエビデンスが原典未確認", "原典を確認し「原典で確認済み」にしてください"),
    "E03": ("warning", "事実のエビデンスに情報源がない", "情報源を登録して対応付けてください"),
    "S01": ("warning", "URL・DOI・添付PDFのいずれもない情報源", "所在を特定できる情報を登録してください"),
    "S02": ("warning", "発行主体が未記録", "発行主体を記録してください"),
    "S03": ("warning", "発行日が未記録", "発行日(年のみ可)を記録してください"),
    "S04": ("warning", "信頼性が未評価", "信頼性評価と根拠を記録してください"),
    "S05": ("error", "リンク切れ", "代替URL・アーカイブを探すか、情報源を差し替えてください"),
    "S06": ("warning", "リンク確認でエラー・到達不能", "時間をおいて再確認するか、手動で確認してください"),
    "S07": ("info", "リンク未確認", "「リンク検査」を実行してください"),
    "S08": ("warning", "URLが重複している情報源", "重複登録でないか確認してください"),
    "S09": ("info", "発行から5年以上経過した情報源", "より新しい情報がないか確認してください"),
    "S10": ("info", "Web情報源の参照日が未記録", "参照日を記録してください(内容が変わるため)"),
    "S11": ("info", "エビデンスに使われていない情報源", "必要なエビデンスを抽出するか、不要なら削除してください"),
    "H01": ("warning", "仮説に検証方法がない", "検証方法と必要データを記入してください"),
    "H02": ("warning", "仮説に反証条件がない", "何が見つかれば棄却するかを記入してください"),
    "H03": ("error", "判定済の仮説に根拠が対応付けられていない", "判定の根拠となるエビデンスを対応付けてください"),
    "H04": ("info", "主仮説に対立仮説・代替仮説がない", "別の説明が成り立たないか検討してください"),
    "H05": ("warning", "検証期限を過ぎた未判定の仮説", "検証を進めるか期限を見直してください"),
    "X01": ("warning", "未対応の反証・反例・限界", "対応・反論を記録してください"),
    "X02": ("warning", "未解決の矛盾・相違点", "原因を分析し、結論または併記の方針を記録してください"),
    "A01": ("warning", "AI回答に含まれるURLが情報源に未登録", "URLの実在と内容を確認し、必要なら情報源に登録してください"),
    "R01": ("info", "本文が空のレポート節", "本文を執筆するか、主張を割り当ててください"),
    "R02": ("error", "レポート節が未確認・撤回の主張を引用", "主張を確認するか、引用を外してください"),
    "R03": ("error", "レポート節が存在しない主張IDを参照", "主張IDを見直してください"),
    "Q01": ("info", "仮説が設定されていないリサーチクエスチョン", "検証可能な仮説を立ててください"),
    "Q02": ("warning", "主リサーチクエスチョンがない", "テーマの中心となる問いを1つ設定してください"),
}

SEVERITY_ORDER = {"error": 0, "warning": 1, "info": 2}


def parse_id_list(text):
    ids = []
    if not text:
        return ids
    for part in re.split(r"[,\s、]+", str(text)):
        if part.isdigit():
            ids.append(int(part))
    return ids


def norm_url(url):
    return (url or "").strip().rstrip(".,;:").rstrip("/").lower()


def extract_urls(text):
    return sorted({u.rstrip(".,;:") for u in URL_RE.findall(text or "")})


def _short(text, n=60):
    text = (text or "").replace("\n", " ")
    return text if len(text) <= n else text[: n - 1] + "…"


def run_checks(bundle, today=None):
    today = today or _dt.date.today()
    findings = []

    def add(code, entity, row, title=None, detail=""):
        sev, label, fix = RULES[code]
        findings.append({
            "severity": sev, "code": code, "rule": label, "entity": entity,
            "id": row.get("id") if row else None, "title": _short(title), "detail": detail, "fix": fix,
        })

    sources = {s["id"]: s for s in bundle["sources"]}
    evidence = {e["id"]: e for e in bundle["evidence"]}
    claims = {c["id"]: c for c in bundle["claims"]}
    hyps = {h["id"]: h for h in bundle["hypotheses"]}
    links = [l for l in bundle["links"] if l["evidence_id"] in evidence]

    def links_for(ttype, tid):
        return [l for l in links if l["target_type"] == ttype and l["target_id"] == tid]

    # ---- 主張
    for c in claims.values():
        if c["status"] == "撤回":
            continue
        ls = links_for("claim", c["id"])
        support = [l for l in ls if l["relation"] == "支持"]
        refute = [l for l in ls if l["relation"] == "反証"]
        if c["status"] == "未確認":
            add("C01", "claims", c, c["text"])
        if not support and c["kind"] in ("事実", "引用", "解釈", "推測"):
            add("C02", "claims", c, c["text"], f"記述区分: {c['kind']}")
        if refute and c["status"] == "確認済":
            add("C03", "claims", c, c["text"], f"反証 {len(refute)} 件")
        if c["kind"] == "事実" and support:
            levels = []
            for l in support:
                src = sources.get(evidence[l["evidence_id"]].get("source_id"))
                levels.append(src["reliability"] if src else "未評価")
            if all(lv in ("D", "E", "未評価") for lv in levels):
                add("C04", "claims", c, c["text"], "根拠の信頼性: " + ", ".join(levels))
        if c.get("origin") == "AI出力" and c["status"] != "確認済":
            add("C05", "claims", c, c["text"])

    # ---- エビデンス
    for e in evidence.values():
        if e["kind"] == "引用" and (not e.get("source_id") or not e.get("locator")):
            add("E01", "evidence", e, e["content"])
        if e["kind"] in ("事実", "引用") and not e.get("verified"):
            add("E02", "evidence", e, e["content"])
        if e["kind"] == "事実" and not e.get("source_id"):
            add("E03", "evidence", e, e["content"])

    # ---- 情報源
    url_count = {}
    for s in sources.values():
        if s.get("url"):
            key = norm_url(s["url"])
            url_count.setdefault(key, []).append(s)
    used_sources = {e.get("source_id") for e in evidence.values()}
    used_sources |= {c.get("source_a_id") for c in bundle["conflicts"]} | {c.get("source_b_id") for c in bundle["conflicts"]}
    for s in sources.values():
        if not (s.get("url") or s.get("doi") or s.get("file_id")) and s["source_type"] != "書籍":
            add("S01", "sources", s, s["title"])
        if not s.get("publisher"):
            add("S02", "sources", s, s["title"])
        if not s.get("published_date"):
            add("S03", "sources", s, s["title"])
        if s.get("reliability") in (None, "未評価"):
            add("S04", "sources", s, s["title"])
        if s.get("url"):
            st = s.get("link_status") or "未確認"
            if st == "リンク切れ":
                add("S05", "sources", s, s["title"], s.get("link_detail") or "")
            elif st in ("エラー", "到達不能"):
                add("S06", "sources", s, s["title"], s.get("link_detail") or "")
            elif st == "未確認":
                add("S07", "sources", s, s["title"])
            if len(url_count.get(norm_url(s["url"]), [])) > 1:
                add("S08", "sources", s, s["title"], s["url"])
            if s["source_type"] in ("Webページ", "報道") and not s.get("accessed_date"):
                add("S10", "sources", s, s["title"])
        pd = s.get("published_date")
        if pd and int(pd[:4]) <= today.year - 5:
            add("S09", "sources", s, s["title"], f"発行: {pd}")
        if s["id"] not in used_sources:
            add("S11", "sources", s, s["title"])

    # ---- 仮説
    alt_parents = {h.get("parent_id") for h in hyps.values() if h["role"] in ("対立仮説", "代替仮説")}
    for h in hyps.values():
        if not h.get("plan_method"):
            add("H01", "hypotheses", h, h["statement"])
        if not h.get("refute_criteria"):
            add("H02", "hypotheses", h, h["statement"])
        if h["status"] in ("支持", "部分的に支持", "棄却") and not links_for("hypothesis", h["id"]):
            add("H03", "hypotheses", h, h["statement"], f"判定: {h['status']}")
        if h["role"] == "主仮説" and h["id"] not in alt_parents:
            add("H04", "hypotheses", h, h["statement"])
        if h.get("due_date") and h["status"] in ("未検証", "検証中") and len(h["due_date"]) == 10:
            if h["due_date"] < today.isoformat():
                add("H05", "hypotheses", h, h["statement"], f"期限: {h['due_date']}")

    # ---- 反証・矛盾
    for x in bundle["challenges"]:
        if x["status"] in ("未対応", "検討中"):
            add("X01", "challenges", x, x["content"], x["kind"])
    for x in bundle["conflicts"]:
        if x["status"] in ("未解決", "調査中"):
            add("X02", "conflicts", x, x["topic"], x["kind"])

    # ---- AI回答
    registered = {norm_url(s["url"]) for s in sources.values() if s.get("url")}
    for r in bundle["ai_responses"]:
        missing = [u for u in extract_urls(r["response"]) if norm_url(u) not in registered]
        if missing:
            add("A01", "ai_responses", r, f"{r['provider']} の回答", "未登録URL: " + ", ".join(missing[:5]))

    # ---- レポート
    for sec in bundle["report_sections"]:
        ids = parse_id_list(sec.get("claim_ids"))
        if not (sec.get("body") or "").strip() and not ids:
            add("R01", "report_sections", sec, sec["title"])
        bad = [i for i in ids if i in claims and claims[i]["status"] in ("未確認", "撤回")]
        if bad:
            add("R02", "report_sections", sec, sec["title"], "主張ID: " + ", ".join(map(str, bad)))
        missing = [i for i in ids if i not in claims]
        if missing:
            add("R03", "report_sections", sec, sec["title"], "主張ID: " + ", ".join(map(str, missing)))

    # ---- リサーチクエスチョン
    qs = bundle["questions"]
    for q in qs:
        if not any(h.get("question_id") == q["id"] for h in hyps.values()):
            add("Q01", "questions", q, q["text"])
    if qs and not any(q["level"] == "主RQ" for q in qs):
        add("Q02", "projects", bundle["project"], bundle["project"]["title"])
    if not qs:
        add("Q02", "projects", bundle["project"], bundle["project"]["title"])

    findings.sort(key=lambda f: (SEVERITY_ORDER[f["severity"]], f["code"], f["id"] or 0))
    summary = {"error": 0, "warning": 0, "info": 0}
    for f in findings:
        summary[f["severity"]] += 1
    return {"summary": summary, "findings": findings, "checked_at": _dt.datetime.now().replace(microsecond=0).isoformat()}


def conflict_candidates(bundle):
    """同じ主張・仮説に「支持」と「反証」のエビデンスが混在する箇所を矛盾候補として抽出する。"""
    evidence = {e["id"]: e for e in bundle["evidence"]}
    sources = {s["id"]: s for s in bundle["sources"]}
    targets = {}
    for l in bundle["links"]:
        if l["evidence_id"] not in evidence or l["relation"] not in ("支持", "反証"):
            continue
        targets.setdefault((l["target_type"], l["target_id"]), []).append(l)
    titles = {("claim", c["id"]): c["text"] for c in bundle["claims"]}
    titles.update({("hypothesis", h["id"]): h["statement"] for h in bundle["hypotheses"]})
    registered = {(c.get("source_a_id"), c.get("source_b_id")) for c in bundle["conflicts"]}
    out = []
    for key, ls in targets.items():
        if key not in titles:
            continue
        sup = [l for l in ls if l["relation"] == "支持"]
        ref = [l for l in ls if l["relation"] == "反証"]
        for a in sup:
            for b in ref:
                ea, eb = evidence[a["evidence_id"]], evidence[b["evidence_id"]]
                sa, sb = ea.get("source_id"), eb.get("source_id")
                out.append({
                    "target_type": key[0], "target_id": key[1], "target_title": _short(titles[key], 80),
                    "evidence_a": {"id": ea["id"], "content": _short(ea["content"], 120), "source_id": sa,
                                   "source_title": sources[sa]["title"] if sa in sources else None},
                    "evidence_b": {"id": eb["id"], "content": _short(eb["content"], 120), "source_id": sb,
                                   "source_title": sources[sb]["title"] if sb in sources else None},
                    "already_registered": (sa, sb) in registered or (sb, sa) in registered,
                })
    return out
