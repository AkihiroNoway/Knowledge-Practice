"""レポート構成から Markdown を生成する。"""
import datetime as _dt

from .checks import parse_id_list, run_checks

DEFAULT_OPTIONS = {
    "show_kind_labels": True,      # 主張に [事実] [解釈] 等の区分ラベルを付ける
    "include_questions": True,
    "include_hypotheses": True,
    "include_challenges": True,
    "include_conflicts": True,
    "include_open_issues": True,   # 未確認事項(検査結果の error / warning)
    "include_all_sources": False,  # False: 引用された情報源のみ
}


def _cell(text):
    return (str(text) if text is not None else "").replace("|", "\\|").replace("\r", "").replace("\n", "<br>")


def _one_line(text):
    return " ".join((text or "").split())


def build_markdown(bundle, options=None, today=None):
    opts = dict(DEFAULT_OPTIONS)
    opts.update(options or {})
    p = bundle["project"]
    sources = {s["id"]: s for s in bundle["sources"]}
    evidence = {e["id"]: e for e in bundle["evidence"]}
    claims = {c["id"]: c for c in bundle["claims"]}
    links = [l for l in bundle["links"] if l["evidence_id"] in evidence]

    cite_no = {}

    def cite(source_id):
        if source_id not in sources:
            return ""
        if source_id not in cite_no:
            cite_no[source_id] = len(cite_no) + 1
        return f"[{cite_no[source_id]}]"

    def citations_for(ttype, tid, relation="支持"):
        marks = []
        for l in links:
            if l["target_type"] == ttype and l["target_id"] == tid and l["relation"] == relation:
                m = cite(evidence[l["evidence_id"]].get("source_id"))
                if m and m not in marks:
                    marks.append(m)
        return "".join(marks)

    def claim_line(c):
        label = f"[{c['kind']}] " if opts["show_kind_labels"] else ""
        status = ""
        if c["status"] != "確認済":
            status = f" (確認状態: {c['status']})"
        refs = citations_for("claim", c["id"])
        if not refs:
            refs = " (根拠未登録)"
        return f"- {label}{_one_line(c['text'])}{refs}{status}"

    lines = []
    gen = (today or _dt.datetime.now()).strftime("%Y-%m-%d %H:%M")
    lines.append(f"# {_one_line(p['title'])}")
    lines.append("")
    meta = [f"作成日時: {gen}", f"状態: {p.get('status') or '-'}"]
    if p.get("audience"):
        meta.append(f"想定読者: {_one_line(p['audience'])}")
    lines.append("> " + " / ".join(meta))
    if p.get("is_sample"):
        lines.append(">")
        lines.append("> 注意: このレポートはサンプルデータから生成されています。内容は操作説明用の例示であり、実際の調査結果ではありません。")
    if opts["show_kind_labels"]:
        lines.append(">")
        lines.append("> 記述区分: [事実] 確認可能な事実 / [引用] 原文の引用 / [推測] 根拠からの推定 / "
                     "[仮説] 検証前の命題 / [解釈] 筆者の解釈 / [提案] 推奨・提言。番号 [n] は参考文献に対応します。")
    lines.append("")

    if p.get("purpose") or p.get("scope"):
        lines.append("## 調査の目的と範囲")
        lines.append("")
        if p.get("purpose"):
            lines.append(p["purpose"].strip())
            lines.append("")
        if p.get("scope"):
            lines.append("調査範囲: " + p["scope"].strip())
            lines.append("")

    if opts["include_questions"] and bundle["questions"]:
        lines.append("## リサーチクエスチョン")
        lines.append("")
        for q in bundle["questions"]:
            ans = f" 暫定回答: {_one_line(q['answer_summary'])}" if q.get("answer_summary") else ""
            lines.append(f"- {q['level']} RQ{q['id']}: {_one_line(q['text'])} (状態: {q['status']}){ans}")
        lines.append("")

    for sec in sorted(bundle["report_sections"], key=lambda s: (s.get("position") or 0, s["id"])):
        level = min(max(int(sec.get("level") or 1), 1), 3)
        lines.append("#" * (level + 1) + " " + _one_line(sec["title"]))
        lines.append("")
        if sec.get("body"):
            lines.append(sec["body"].strip())
            lines.append("")
        ids = parse_id_list(sec.get("claim_ids"))
        listed = [claims[i] for i in ids if i in claims and claims[i]["status"] != "撤回"]
        if not sec.get("body") and not listed:
            lines.append("(この節は未執筆です)")
            lines.append("")
        if listed:
            for c in listed:
                lines.append(claim_line(c))
            lines.append("")

    if opts["include_hypotheses"] and bundle["hypotheses"]:
        lines.append("## 仮説と検証結果")
        lines.append("")
        lines.append("| ID | 種別 | 仮説 | 検証状態 | 確信度 | 根拠 | 反証 |")
        lines.append("|---:|---|---|---|---:|---|---|")
        for h in bundle["hypotheses"]:
            lines.append("| {} | {} | {} | {} | {} | {} | {} |".format(
                h["id"], h["role"], _cell(h["statement"]), h["status"], h.get("confidence") if h.get("confidence") is not None else "-",
                citations_for("hypothesis", h["id"]) or "-", citations_for("hypothesis", h["id"], "反証") or "-"))
        lines.append("")

    if opts["include_challenges"] and bundle["challenges"]:
        lines.append("## 反証・代替説明と対応")
        lines.append("")
        lines.append("| 種別 | 内容 | 対応状況 | 対応・反論 |")
        lines.append("|---|---|---|---|")
        for x in bundle["challenges"]:
            ref = cite(x.get("source_id")) if x.get("source_id") else ""
            lines.append(f"| {x['kind']} | {_cell(x['content'])}{ref} | {x['status']} | {_cell(x.get('response') or '-')} |")
        lines.append("")

    if opts["include_conflicts"] and bundle["conflicts"]:
        lines.append("## 資料間の矛盾・相違点")
        lines.append("")
        lines.append("| 論点 | 種別 | 記述A | 記述B | 原因分析 | 状態・扱い |")
        lines.append("|---|---|---|---|---|---|")
        for x in bundle["conflicts"]:
            a = _cell(x.get("statement_a") or "-") + (cite(x["source_a_id"]) if x.get("source_a_id") else "")
            b = _cell(x.get("statement_b") or "-") + (cite(x["source_b_id"]) if x.get("source_b_id") else "")
            res = x["status"] + (": " + _cell(x["resolution"]) if x.get("resolution") else "")
            lines.append(f"| {_cell(x['topic'])} | {x['kind']} | {a} | {b} | {_cell(x.get('analysis') or '-')} | {res} |")
        lines.append("")

    if opts["include_open_issues"]:
        result = run_checks(bundle)
        issues = [f for f in result["findings"] if f["severity"] in ("error", "warning")]
        lines.append("## 未確認事項・残存リスク")
        lines.append("")
        if issues:
            lines.append(f"出力時点の自動検査で、要対応 {result['summary']['error']} 件、注意 {result['summary']['warning']} 件が検出されています。")
            lines.append("")
            for f in issues[:100]:
                mark = "要対応" if f["severity"] == "error" else "注意"
                detail = f" ({f['detail']})" if f["detail"] else ""
                lines.append(f"- {mark} {f['code']} {f['rule']}: {_cell(f['title'])}{detail}")
            if len(issues) > 100:
                lines.append(f"- ほか {len(issues) - 100} 件")
        else:
            lines.append("出力時点の自動検査で、要対応・注意の項目は検出されませんでした。")
        lines.append("")

    if opts["include_all_sources"]:
        for sid in sources:
            cite(sid)
    if cite_no:
        lines.append("## 参考文献")
        lines.append("")
        for sid, no in sorted(cite_no.items(), key=lambda kv: kv[1]):
            lines.append(f"{no}. " + format_source(sources[sid]))
        lines.append("")
    return "\n".join(lines).rstrip() + "\n"


def format_source(s):
    parts = []
    if s.get("authors"):
        parts.append(_one_line(s["authors"]))
    year = f"({s['published_date']})" if s.get("published_date") else "(発行日不明)"
    parts.append(year)
    parts.append(_one_line(s["title"]) + ".")
    if s.get("publisher"):
        parts.append(_one_line(s["publisher"]) + ".")
    text = " ".join(parts)
    if s.get("doi"):
        text += f" {s['doi']}."
    if s.get("url"):
        text += f" <{s['url']}>"
        if s.get("accessed_date"):
            text += f" (参照日: {s['accessed_date']})"
    if s.get("file_name"):
        text += f" 添付: {s['file_name']}"
    text += f" 信頼性: {s.get('reliability') or '未評価'}"
    if s.get("link_status") in ("リンク切れ", "エラー", "到達不能"):
        text += f" リンク状態: {s['link_status']}"
    return text
