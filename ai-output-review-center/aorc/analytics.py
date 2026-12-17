"""繰り返し発生する不備の分析と、プロンプト・制作工程の改善提案。"""

from . import constants as C

ADOPTED = "f.status NOT IN ('candidate','rejected')"


def _sample_clause(sample):
    if sample == "real":
        return " AND a.is_sample=0"
    if sample == "sample":
        return " AND a.is_sample=1"
    return ""


def analyze(conn, sample="all", since=""):
    sc = _sample_clause(sample)
    args = []
    period = ""
    if since:
        period = " AND f.created_at >= ?"
        args.append(since)

    def q(sql, extra=()):
        return [dict(r) for r in conn.execute(sql, tuple(args) + tuple(extra)).fetchall()]

    base = f"FROM findings f JOIN artifacts a ON a.id=f.artifact_id JOIN versions v ON v.id=f.version_id " \
           f"LEFT JOIN criteria c ON c.id=f.criterion_id WHERE {ADOPTED}{sc}{period}"

    total = q(f"SELECT COUNT(*) AS n, COUNT(DISTINCT f.artifact_id) AS artifacts {base}")[0]

    by_criterion = q(
        f"SELECT COALESCE(c.key,'') AS key, COALESCE(c.name,'(観点なし)') AS name, COUNT(*) AS n,"
        f" SUM(f.severity='critical') AS critical, SUM(f.severity='major') AS major,"
        f" SUM(f.severity='minor') AS minor, SUM(f.severity='info') AS info,"
        f" COUNT(DISTINCT f.artifact_id) AS artifacts {base} GROUP BY c.id ORDER BY n DESC")

    by_defect = q(
        f"SELECT f.defect_type AS defect_type, COUNT(*) AS n, COUNT(DISTINCT f.artifact_id) AS artifacts,"
        f" SUM(f.severity IN ('critical','major')) AS blocking,"
        f" GROUP_CONCAT(DISTINCT COALESCE(c.name,'')) AS criteria {base} AND f.defect_type<>''"
        f" GROUP BY f.defect_type ORDER BY n DESC")
    recurring = [d for d in by_defect if d["artifacts"] >= 2 or d["n"] >= 3]

    by_model = q(
        f"SELECT CASE WHEN v.ai_model='' THEN '(未記録)' ELSE v.ai_model END AS ai_model, COUNT(*) AS n,"
        f" COUNT(DISTINCT f.artifact_id) AS artifacts,"
        f" SUM(f.severity IN ('critical','major')) AS blocking {base} GROUP BY v.ai_model ORDER BY n DESC")

    model_criterion = q(
        f"SELECT CASE WHEN v.ai_model='' THEN '(未記録)' ELSE v.ai_model END AS ai_model,"
        f" COALESCE(c.name,'(観点なし)') AS criterion, COUNT(*) AS n {base}"
        f" GROUP BY v.ai_model, c.id ORDER BY ai_model, n DESC")

    by_type = q(
        f"SELECT a.artifact_type AS artifact_type, COUNT(*) AS n, COUNT(DISTINCT f.artifact_id) AS artifacts"
        f" {base} GROUP BY a.artifact_type ORDER BY n DESC")
    for r in by_type:
        r["label"] = C.label(C.ARTIFACT_TYPES, r["artifact_type"])

    # AI自己評価と独立レビューの評点差 (同一バージョンで比較)
    self_gap = [dict(r) for r in conn.execute(
        f"""
        SELECT c.key, c.name,
          ROUND(AVG(s_self.score), 2) AS self_avg,
          ROUND(AVG(s_ind.score), 2) AS independent_avg,
          ROUND(AVG(s_self.score - s_ind.score), 2) AS gap,
          COUNT(*) AS pairs
        FROM reviews r_self
        JOIN reviews r_ind ON r_ind.version_id=r_self.version_id AND r_ind.review_type='independent'
        JOIN artifacts a ON a.id=r_self.artifact_id
        JOIN review_scores s_self ON s_self.review_id=r_self.id
        JOIN review_scores s_ind ON s_ind.review_id=r_ind.id AND s_ind.criterion_id=s_self.criterion_id
        JOIN criteria c ON c.id=s_self.criterion_id
        WHERE r_self.review_type='ai_self' AND s_self.score IS NOT NULL AND s_ind.score IS NOT NULL{sc}
        GROUP BY c.id ORDER BY gap DESC
        """).fetchall()]

    # AI補助・ルールチェック・自己評価で挙がった候補の採用率
    candidate_quality = [dict(r) for r in conn.execute(
        f"""
        SELECT f.source, COUNT(*) AS total,
          SUM(f.status NOT IN ('candidate','rejected')) AS adopted,
          SUM(f.status='rejected') AS rejected,
          SUM(f.status='candidate') AS pending
        FROM findings f JOIN artifacts a ON a.id=f.artifact_id
        WHERE f.source<>'independent'{sc}
        GROUP BY f.source
        """).fetchall()]
    for r in candidate_quality:
        decided = (r["adopted"] or 0) + (r["rejected"] or 0)
        r["adoption_rate"] = round(100 * r["adopted"] / decided, 1) if decided else None
        r["label"] = C.label(C.REVIEW_TYPES, r["source"])

    # 修正・再レビューの効率
    verif = conn.execute(
        f"SELECT SUM(fv.result='verified') AS ok, SUM(fv.result='reopened') AS ng FROM finding_verifications fv"
        f" JOIN findings f ON f.id=fv.finding_id JOIN artifacts a ON a.id=f.artifact_id WHERE 1=1{sc}").fetchone()
    ok, ng = (verif["ok"] or 0), (verif["ng"] or 0)
    approvals = [dict(r) for r in conn.execute(
        f"""
        SELECT a.id, v.version_no FROM decisions d JOIN artifacts a ON a.id=d.artifact_id
        JOIN versions v ON v.id=d.version_id
        WHERE d.decision IN ('approved','conditional'){sc}
        AND d.id=(SELECT MAX(id) FROM decisions d2 WHERE d2.artifact_id=a.id)
        """).fetchall()]
    process = {
        "verifications": ok + ng,
        "fix_success_rate": round(100 * ok / (ok + ng), 1) if ok + ng else None,
        "reopened": ng,
        "approved_artifacts": len(approvals),
        "avg_versions_to_approval": round(sum(a["version_no"] for a in approvals) / len(approvals), 2)
        if approvals else None,
        "first_pass": sum(1 for a in approvals if a["version_no"] == 1),
    }

    suggestions = build_suggestions(by_criterion, recurring, self_gap)
    return {
        "filters": {"sample": sample, "since": since},
        "total": total,
        "by_criterion": by_criterion,
        "by_defect_type": by_defect,
        "recurring": recurring,
        "by_model": by_model,
        "model_criterion": model_criterion,
        "by_artifact_type": by_type,
        "self_eval_gap": self_gap,
        "candidate_quality": candidate_quality,
        "process": process,
        "suggestions": suggestions,
    }


def build_suggestions(by_criterion, recurring, self_gap):
    """集計結果から改善策を提案する。根拠(件数)を必ず添える。"""
    out = []
    for row in by_criterion:
        key = row["key"]
        if not key or row["n"] < 2:
            continue
        hints = C.IMPROVEMENT_HINTS.get(key)
        if not hints:
            continue
        basis = f"{row['name']}の指摘 {row['n']}件({row['artifacts']}成果物、致命・重大 {(row['critical'] or 0) + (row['major'] or 0)}件)"
        for target in ("prompt", "process"):
            out.append({
                "target": target, "criterion_key": key, "defect_type": "",
                "title": f"{row['name']}の不備を減らす({C.label(C.IMPROVEMENT_TARGETS, target)})",
                "description": hints[target], "basis": basis,
            })
    for d in recurring[:5]:
        out.append({
            "target": "checklist", "criterion_key": "", "defect_type": d["defect_type"],
            "title": f"「{d['defect_type']}」をチェックリストに追加",
            "description": f"「{d['defect_type']}」が繰り返し発生している。生成直後の自己点検項目とレビューチェックリストに追加し、"
                           f"プロンプトにも『{d['defect_type']}がないか確認してから出力せよ』と明記する。",
            "basis": f"{d['n']}件 / {d['artifacts']}成果物",
        })
    for g in self_gap:
        if g["gap"] is not None and g["gap"] >= 1.0:
            out.append({
                "target": "process", "criterion_key": g["key"], "defect_type": "",
                "title": f"{g['name']}はAI自己評価を参考扱いに限定する",
                "description": f"AI自己評価が独立レビューより平均 {g['gap']} 点高く、過大評価の傾向がある。"
                               f"この観点は自己評価を完成判断に用いず、独立レビューを必須とする。",
                "basis": f"比較 {g['pairs']}組: 自己 {g['self_avg']} / 独立 {g['independent_avg']}",
            })
    return out


def to_markdown(result):
    """分析結果をMarkdownの改善レポートに変換する。"""
    L = ["# AI成果物 不備分析・改善レポート", ""]
    f = result["filters"]
    L.append(f"- 対象データ: {'実データのみ' if f['sample'] == 'real' else 'サンプルのみ' if f['sample'] == 'sample' else '全データ'}")
    if f["since"]:
        L.append(f"- 期間: {f['since']} 以降")
    L.append(f"- 採用済み指摘: {result['total']['n']}件 / 対象成果物 {result['total']['artifacts']}件")
    L += ["", "## 評価観点別の指摘件数", "", "| 観点 | 件数 | 致命 | 重大 | 軽微 | 参考 | 成果物数 |", "|---|---:|---:|---:|---:|---:|---:|"]
    for r in result["by_criterion"]:
        L.append(f"| {r['name']} | {r['n']} | {r['critical'] or 0} | {r['major'] or 0} | {r['minor'] or 0} | {r['info'] or 0} | {r['artifacts']} |")
    L += ["", "## 繰り返し発生している不備", ""]
    if result["recurring"]:
        L += ["| 不備分類 | 件数 | 成果物数 | 致命・重大 |", "|---|---:|---:|---:|"]
        for r in result["recurring"]:
            L.append(f"| {r['defect_type']} | {r['n']} | {r['artifacts']} | {r['blocking'] or 0} |")
    else:
        L.append("該当なし(2成果物以上、または3件以上で発生した不備分類はありません)")
    L += ["", "## AIモデル別の指摘件数", "", "| AIモデル | 件数 | 成果物数 | 致命・重大 |", "|---|---:|---:|---:|"]
    for r in result["by_model"]:
        L.append(f"| {r['ai_model']} | {r['n']} | {r['artifacts']} | {r['blocking'] or 0} |")
    L += ["", "## AI自己評価と独立レビューの差", ""]
    if result["self_eval_gap"]:
        L += ["| 観点 | 自己評価平均 | 独立レビュー平均 | 差(自己-独立) | 比較数 |", "|---|---:|---:|---:|---:|"]
        for r in result["self_eval_gap"]:
            L.append(f"| {r['name']} | {r['self_avg']} | {r['independent_avg']} | {r['gap']} | {r['pairs']} |")
    else:
        L.append("比較可能なデータがありません(同一バージョンにAI自己評価と独立レビューの評点が必要)")
    p = result["process"]
    L += ["", "## 修正・再レビューの状況", "",
          f"- 再レビューでの検証件数: {p['verifications']}件(修正成功率 {p['fix_success_rate'] if p['fix_success_rate'] is not None else '-'}%、再指摘 {p['reopened']}件)",
          f"- 完成判定済み: {p['approved_artifacts']}件(平均到達版数 {p['avg_versions_to_approval'] if p['avg_versions_to_approval'] is not None else '-'}、初版で完成 {p['first_pass']}件)"]
    L += ["", "## 改善提案", ""]
    if result["suggestions"]:
        for i, s in enumerate(result["suggestions"], 1):
            L += [f"### {i}. {s['title']}", "", f"- 対象: {C.label(C.IMPROVEMENT_TARGETS, s['target'])}",
                  f"- 根拠: {s['basis']}", f"- 内容: {s['description']}", ""]
    else:
        L.append("提案できるだけのデータがありません。")
    L.append("")
    L.append("注: 件数は登録された指摘に基づく集計であり、レビューの網羅性に依存します。")
    return "\n".join(L) + "\n"
