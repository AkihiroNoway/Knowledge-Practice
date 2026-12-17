"""エクスポート・インポート・レポート出力。

JSONエクスポートは成果物単位の入れ子構造とし、IDはファイル内参照(ref)としてのみ使う。
インポートは常に「新規追加(マージ)」であり、既存データを上書き・削除しない。
"""

import csv
import io
import json

from . import constants as C
from .db import now_iso
from .errors import ValidationError

REDACTED = "[機密区分のためエクスポート対象外]"


def _rows(conn, sql, args=()):
    return [dict(r) for r in conn.execute(sql, args).fetchall()]


def export_data(conn, redact_confidential=False, include_samples=True, artifact_ids=None):
    criteria = _rows(conn, "SELECT key, name, description, is_builtin, active, sort_order FROM criteria ORDER BY sort_order, id")
    crit_key = {r["id"]: r["key"] for r in _rows(conn, "SELECT id, key FROM criteria")}
    where, args = [], []
    if not include_samples:
        where.append("is_sample=0")
    if artifact_ids:
        where.append("id IN (%s)" % ",".join("?" * len(artifact_ids)))
        args += list(artifact_ids)
    arts = _rows(conn, "SELECT * FROM artifacts" + (" WHERE " + " AND ".join(where) if where else "") + " ORDER BY id", args)
    out_artifacts = []
    redacted_count = 0
    for a in arts:
        aid = a["id"]
        confidential = redact_confidential and a["confidentiality"] == "confidential"
        versions = _rows(conn, "SELECT * FROM versions WHERE artifact_id=? ORDER BY version_no", (aid,))
        if confidential:
            redacted_count += 1
            for v in versions:
                v["content"] = REDACTED
                v["prompt"] = REDACTED if v["prompt"] else ""
        reviews = _rows(conn, "SELECT * FROM reviews WHERE artifact_id=? ORDER BY id", (aid,))
        for r in reviews:
            r["scores"] = [{"criterion": crit_key.get(s["criterion_id"]), "score": s["score"], "comment": s["comment"]}
                           for s in _rows(conn, "SELECT * FROM review_scores WHERE review_id=?", (r["id"],))]
            r["checks"] = _rows(conn, "SELECT requirement_id, result, note FROM requirement_checks WHERE review_id=?",
                                (r["id"],))
        findings = _rows(conn, "SELECT * FROM findings WHERE artifact_id=? ORDER BY finding_no", (aid,))
        for f in findings:
            f["criterion"] = crit_key.get(f.pop("criterion_id"))
            f["verifications"] = _rows(conn, "SELECT review_id, version_id, result, note, verified_by, created_at"
                                             " FROM finding_verifications WHERE finding_id=? ORDER BY id", (f["id"],))
        out_artifacts.append({
            **a,
            "criteria": [crit_key[r["criterion_id"]] for r in
                         _rows(conn, "SELECT criterion_id FROM artifact_criteria WHERE artifact_id=?", (aid,))],
            "versions": versions,
            "requirements": _rows(conn, "SELECT * FROM requirements WHERE artifact_id=? ORDER BY sort_order, id", (aid,)),
            "reviews": reviews,
            "findings": findings,
            "decisions": _rows(conn, "SELECT * FROM decisions WHERE artifact_id=? ORDER BY id", (aid,)),
            "events": _rows(conn, "SELECT entity_type, action, summary, actor, created_at FROM events"
                                  " WHERE artifact_id=? ORDER BY id", (aid,)),
        })
    imp_where = "" if include_samples else " WHERE is_sample=0"
    return {
        "format": C.EXPORT_FORMAT,
        "format_version": C.EXPORT_FORMAT_VERSION,
        "app_version": C.APP_VERSION,
        "exported_at": now_iso(),
        "redacted_confidential": redact_confidential,
        "redacted_artifacts": redacted_count,
        "criteria": criteria,
        "artifacts": out_artifacts,
        "improvements": _rows(conn, "SELECT * FROM improvements" + imp_where + " ORDER BY id"),
    }


def import_data(conn, data, force_sample=None):
    """全件を1トランザクションで取り込む。途中で失敗した場合は何も登録しない。"""
    try:
        return _import_data(conn, data, force_sample)
    except ValidationError:
        conn.rollback()
        raise
    except (KeyError, TypeError, ValueError, AttributeError) as e:
        conn.rollback()
        raise ValidationError(f"ファイルの内容が不正です({type(e).__name__}: {e})")
    except Exception:
        conn.rollback()
        raise


def _import_data(conn, data, force_sample=None):
    """エクスポートJSONを新規データとして取り込む。戻り値は件数の要約。

    force_sample: True ならすべてサンプルとして、False なら実データとして登録。None なら元の区分を維持。
    """
    if not isinstance(data, dict) or data.get("format") != C.EXPORT_FORMAT:
        raise ValidationError("AI Output Review Center のエクスポートファイルではありません")
    if int(data.get("format_version", 0)) > C.EXPORT_FORMAT_VERSION:
        raise ValidationError("新しい形式のファイルです。アプリを更新してから取り込んでください。")
    ts = now_iso()
    crit_id = {r["key"]: r["id"] for r in _rows(conn, "SELECT id, key FROM criteria")}
    crit_name = {r["name"]: r["id"] for r in _rows(conn, "SELECT id, name FROM criteria")}
    created_criteria = 0
    for c in data.get("criteria", []):
        if c.get("key") in crit_id:
            continue
        if c.get("name") in crit_name:
            crit_id[c["key"]] = crit_name[c["name"]]
            continue
        cur = conn.execute(
            "INSERT INTO criteria(key, name, description, is_builtin, active, sort_order, created_at) VALUES(?,?,?,0,?,?,?)",
            ("tmp", str(c.get("name") or "名称未設定")[:60], str(c.get("description") or ""), int(bool(c.get("active", 1))),
             int(c.get("sort_order") or 100), ts))
        conn.execute("UPDATE criteria SET key=? WHERE id=?", (f"custom_{cur.lastrowid}", cur.lastrowid))
        crit_id[c["key"]] = cur.lastrowid
        crit_name[c.get("name")] = cur.lastrowid
        created_criteria += 1

    counts = {"artifacts": 0, "versions": 0, "findings": 0, "reviews": 0, "improvements": 0,
              "criteria": created_criteria}
    valid_types = set(C.keys(C.ARTIFACT_TYPES))
    for a in data.get("artifacts", []):
        if not isinstance(a, dict) or not str(a.get("title") or "").strip():
            raise ValidationError("タイトルのない成果物が含まれています")
        is_sample = int(bool(a.get("is_sample"))) if force_sample is None else int(force_sample)
        cur = conn.execute(
            "INSERT INTO artifacts(title, artifact_type, author, description, purpose, audience, tags, confidentiality,"
            " status, is_sample, archived, created_at, updated_at) VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?)",
            (str(a["title"])[:200], a.get("artifact_type") if a.get("artifact_type") in valid_types else "other",
             a.get("author", ""), a.get("description", ""), a.get("purpose", ""), a.get("audience", ""),
             a.get("tags", ""),
             a.get("confidentiality") if a.get("confidentiality") in C.keys(C.CONFIDENTIALITY) else "internal",
             a.get("status") if a.get("status") in C.keys(C.ARTIFACT_STATUSES) else "draft",
             is_sample, int(bool(a.get("archived"))), a.get("created_at") or ts, a.get("updated_at") or ts))
        aid = cur.lastrowid
        counts["artifacts"] += 1
        for key in a.get("criteria", []):
            if key in crit_id:
                conn.execute("INSERT OR IGNORE INTO artifact_criteria(artifact_id, criterion_id) VALUES(?,?)",
                             (aid, crit_id[key]))
        vmap, rmap, reqmap, fmap = {}, {}, {}, {}
        for v in a.get("versions", []):
            cur = conn.execute(
                "INSERT INTO versions(artifact_id, version_no, version_label, content, content_format, ai_model, prompt,"
                " generated_at, created_by, change_note, created_at) VALUES(?,?,?,?,?,?,?,?,?,?,?)",
                (aid, int(v["version_no"]), v.get("version_label") or f"v{v['version_no']}", v.get("content", ""),
                 v.get("content_format") if v.get("content_format") in C.keys(C.CONTENT_FORMATS) else "text",
                 v.get("ai_model", ""), v.get("prompt", ""), v.get("generated_at", ""), v.get("created_by", ""),
                 v.get("change_note", ""), v.get("created_at") or ts))
            vmap[v.get("id")] = cur.lastrowid
            counts["versions"] += 1
        for r in a.get("requirements", []):
            cur = conn.execute(
                "INSERT INTO requirements(artifact_id, kind, priority, text, verification, sort_order, created_at, updated_at)"
                " VALUES(?,?,?,?,?,?,?,?)",
                (aid, r.get("kind", "requirement"), r.get("priority", "must"), r["text"], r.get("verification", ""),
                 int(r.get("sort_order") or 0), r.get("created_at") or ts, r.get("updated_at") or ts))
            reqmap[r.get("id")] = cur.lastrowid
        for r in a.get("reviews", []):
            if r.get("version_id") not in vmap:
                raise ValidationError("レビューの対象バージョンが見つかりません(ファイル破損の可能性)")
            cur = conn.execute(
                "INSERT INTO reviews(artifact_id, version_id, round_no, review_type, reviewer, summary, verdict, status,"
                " started_at, completed_at) VALUES(?,?,?,?,?,?,?,?,?,?)",
                (aid, vmap[r["version_id"]], int(r.get("round_no") or 1),
                 r.get("review_type") if r.get("review_type") in C.keys(C.REVIEW_TYPES) else "independent",
                 r.get("reviewer", ""), r.get("summary", ""), r.get("verdict", ""), r.get("status", "completed"),
                 r.get("started_at") or ts, r.get("completed_at", "")))
            rid = cur.lastrowid
            rmap[r.get("id")] = rid
            counts["reviews"] += 1
            for s in r.get("scores", []):
                if s.get("criterion") in crit_id:
                    conn.execute("INSERT OR REPLACE INTO review_scores(review_id, criterion_id, score, comment) VALUES(?,?,?,?)",
                                 (rid, crit_id[s["criterion"]], s.get("score"), s.get("comment", "")))
            for ch in r.get("checks", []):
                if ch.get("requirement_id") in reqmap:
                    conn.execute("INSERT OR REPLACE INTO requirement_checks(review_id, requirement_id, result, note)"
                                 " VALUES(?,?,?,?)", (rid, reqmap[ch["requirement_id"]], ch["result"], ch.get("note", "")))
        for f in a.get("findings", []):
            if f.get("review_id") not in rmap or f.get("version_id") not in vmap:
                raise ValidationError("指摘の参照先が見つかりません(ファイル破損の可能性)")
            cur = conn.execute(
                "INSERT INTO findings(artifact_id, review_id, version_id, finding_no, criterion_id, source, location, problem,"
                " evidence, impact, suggestion, severity, priority, defect_type, status, fixed_in_version_id,"
                " resolution_note, created_at, updated_at) VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)",
                (aid, rmap[f["review_id"]], vmap[f["version_id"]], int(f["finding_no"]), crit_id.get(f.get("criterion")),
                 f.get("source", "independent"), f.get("location", ""), f["problem"], f.get("evidence", ""),
                 f.get("impact", ""), f.get("suggestion", ""),
                 f.get("severity") if f.get("severity") in C.keys(C.SEVERITIES) else "minor",
                 f.get("priority", "P3"), f.get("defect_type", ""),
                 f.get("status") if f.get("status") in C.keys(C.FINDING_STATUSES) else "open",
                 vmap.get(f.get("fixed_in_version_id")), f.get("resolution_note", ""),
                 f.get("created_at") or ts, f.get("updated_at") or ts))
            fmap[f.get("id")] = cur.lastrowid
            counts["findings"] += 1
            for fv in f.get("verifications", []):
                conn.execute(
                    "INSERT INTO finding_verifications(finding_id, review_id, version_id, result, note, verified_by, created_at)"
                    " VALUES(?,?,?,?,?,?,?)",
                    (cur.lastrowid, rmap.get(fv.get("review_id")), vmap.get(fv.get("version_id")), fv["result"],
                     fv.get("note", ""), fv.get("verified_by", ""), fv.get("created_at") or ts))
        for d in a.get("decisions", []):
            if d.get("version_id") in vmap:
                conn.execute(
                    "INSERT INTO decisions(artifact_id, version_id, decision, reason, judged_by, gate_snapshot, created_at)"
                    " VALUES(?,?,?,?,?,?,?)",
                    (aid, vmap[d["version_id"]], d["decision"], d.get("reason", ""), d.get("judged_by", ""),
                     d.get("gate_snapshot", "{}"), d.get("created_at") or ts))
        for e in a.get("events", []):
            conn.execute("INSERT INTO events(artifact_id, entity_type, entity_id, action, summary, actor, created_at)"
                         " VALUES(?,?,NULL,?,?,?,?)",
                         (aid, e.get("entity_type", "artifact"), e.get("action", ""), e.get("summary", ""),
                          e.get("actor", ""), e.get("created_at") or ts))
        conn.execute("INSERT INTO events(artifact_id, entity_type, entity_id, action, summary, actor, created_at)"
                     " VALUES(?, 'artifact', ?, 'import', ?, '', ?)",
                     (aid, aid, "インポートにより登録" + ("(サンプル)" if is_sample else ""), ts))
    for i in data.get("improvements", []):
        is_sample = int(bool(i.get("is_sample"))) if force_sample is None else int(force_sample)
        conn.execute(
            "INSERT INTO improvements(title, target, description, criterion_key, defect_type, status, effect_note,"
            " is_sample, created_at, updated_at) VALUES(?,?,?,?,?,?,?,?,?,?)",
            (i["title"], i.get("target", "prompt"), i.get("description", ""), i.get("criterion_key", ""),
             i.get("defect_type", ""), i.get("status", "proposed"), i.get("effect_note", ""), is_sample,
             i.get("created_at") or ts, i.get("updated_at") or ts))
        counts["improvements"] += 1
    conn.commit()
    return counts


def delete_samples(conn):
    n = conn.execute("SELECT COUNT(*) FROM artifacts WHERE is_sample=1").fetchone()[0]
    m = conn.execute("SELECT COUNT(*) FROM improvements WHERE is_sample=1").fetchone()[0]
    conn.execute("DELETE FROM artifacts WHERE is_sample=1")
    conn.execute("DELETE FROM improvements WHERE is_sample=1")
    conn.execute("INSERT INTO events(artifact_id, entity_type, entity_id, action, summary, actor, created_at)"
                 " VALUES(NULL, 'sample', NULL, 'delete', ?, '', ?)",
                 (f"サンプルデータを削除(成果物{n}件、改善策{m}件)", now_iso()))
    conn.commit()
    return {"artifacts": n, "improvements": m}


FINDING_CSV_COLUMNS = [
    ("artifact_title", "成果物"), ("finding_no", "指摘番号"), ("found_version_label", "検出版"),
    ("source", "指摘元"), ("criterion_name", "評価観点"), ("location", "該当箇所"), ("problem", "問題内容"),
    ("evidence", "根拠"), ("impact", "影響"), ("suggestion", "修正案"), ("severity", "重大度"),
    ("priority", "優先順位"), ("defect_type", "不備分類"), ("status", "状態"),
    ("fixed_version_label", "修正版"), ("resolution_note", "対応メモ"), ("ai_model", "AIモデル"),
    ("is_sample", "サンプル"), ("created_at", "登録日時"), ("updated_at", "更新日時"),
]


def _csv_safe(value):
    """表計算ソフトでの数式インジェクションを防ぐ。"""
    s = "" if value is None else str(value)
    if s and s[0] in ("=", "+", "-", "@", "\t", "\r"):
        return "'" + s
    return s


def findings_csv(findings):
    buf = io.StringIO()
    w = csv.writer(buf, lineterminator="\r\n")
    w.writerow([lbl for _, lbl in FINDING_CSV_COLUMNS])
    for f in findings:
        row = []
        for key, _ in FINDING_CSV_COLUMNS:
            v = f.get(key)
            if key == "source":
                v = C.label(C.REVIEW_TYPES, v)
            elif key == "severity":
                v = C.label(C.SEVERITIES, v)
            elif key == "status":
                v = C.label(C.FINDING_STATUSES, v)
            elif key == "finding_no":
                v = f"F-{v:03d}"
            elif key == "is_sample":
                v = "サンプル" if v else ""
            row.append(_csv_safe(v))
        w.writerow(row)
    return "\ufeff" + buf.getvalue()  # Excel で文字化けしないよう BOM を付与


def _md_cell(s):
    return str(s or "").replace("|", "\\|").replace("\n", " ")


def artifact_report_md(detail, events):
    a = detail["artifact"]
    L = [f"# レビュー報告書: {a['title']}", ""]
    if a["is_sample"]:
        L += ["> この成果物はサンプルデータです。", ""]
    L += ["## 1. 成果物情報", "", "| 項目 | 内容 |", "|---|---|",
          f"| 種別 | {C.label(C.ARTIFACT_TYPES, a['artifact_type'])} |",
          f"| 作成者 | {_md_cell(a['author'])} |",
          f"| 目的・用途 | {_md_cell(a['purpose'])} |",
          f"| 対象者 | {_md_cell(a['audience'])} |",
          f"| 機密区分 | {C.label(C.CONFIDENTIALITY, a['confidentiality'])} |",
          f"| 状態 | {C.label(C.ARTIFACT_STATUSES, a['status'])} |", ""]
    L += ["## 2. バージョン履歴", "", "| 版 | AIモデル | 生成日時 | 作成者 | 変更内容 |", "|---|---|---|---|---|"]
    for v in detail["versions"]:
        L.append(f"| {_md_cell(v['version_label'])} | {_md_cell(v['ai_model'])} | {_md_cell(v['generated_at'])} |"
                 f" {_md_cell(v['created_by'])} | {_md_cell(v['change_note'])} |")
    L += ["", "## 3. 要求・完成条件", "", "| 区分 | 重要度 | 内容 |", "|---|---|---|"]
    for r in detail["requirements"]:
        L.append(f"| {C.label(C.REQUIREMENT_KINDS, r['kind'])} | {C.label(C.REQUIREMENT_PRIORITIES, r['priority'])} |"
                 f" {_md_cell(r['text'])} |")
    L += ["", "## 4. 評価基準", "", "、".join(c["name"] for c in detail["criteria"]) or "(未選択)", ""]
    L += ["## 5. レビュー履歴", "", "独立レビューのみが完成判定の根拠です。AI自己評価・AI補助・自動チェックは参考情報として区別しています。", "",
          "| 回 | 種別 | 対象版 | レビュアー | 判定 | 状態 | 評点 |", "|---|---|---|---|---|---|---|"]
    for r in detail["reviews"]:
        scores = " ".join(f"{s['criterion_name']}:{s['score']}" for s in r["scores"] if s["score"] is not None)
        L.append(f"| {r['round_no']} | {C.label(C.REVIEW_TYPES, r['review_type'])} | v{r['version_no']} |"
                 f" {_md_cell(r['reviewer'])} | {C.label(C.REVIEW_VERDICTS, r['verdict'])} |"
                 f" {'完了' if r['status'] == 'completed' else '実施中'} | {_md_cell(scores)} |")
    L += ["", "## 6. 指摘一覧", ""]
    for f in detail["findings"]:
        L += [f"### F-{f['finding_no']:03d} [{C.label(C.SEVERITIES, f['severity'])}/{f['priority']}] "
              f"{C.label(C.FINDING_STATUSES, f['status'])}", "",
              f"- 指摘元: {C.label(C.REVIEW_TYPES, f['source'])} / 検出版: {f['found_version_label']}"
              + (f" / 修正版: {f['fixed_version_label']}" if f.get("fixed_version_label") else ""),
              f"- 評価観点: {f.get('criterion_name') or '-'} / 不備分類: {f['defect_type'] or '-'}",
              f"- 該当箇所: {f['location']}", f"- 問題内容: {f['problem']}", f"- 根拠: {f['evidence'] or '(未記入)'}",
              f"- 影響: {f['impact'] or '(未記入)'}", f"- 修正案: {f['suggestion'] or '(未記入)'}"]
        if f["resolution_note"]:
            L.append(f"- 対応メモ: {f['resolution_note']}")
        L.append("")
    g = detail["gate"]
    L += ["## 7. 完成判定条件(最新版: %s)" % (g["version_label"] or "-"), "", "| 条件 | 結果 | 詳細 |", "|---|---|---|"]
    mark = {"pass": "充足", "fail": "未充足", "warn": "要確認"}
    for c in g["checks"]:
        L.append(f"| {c['label']} | {mark[c['status']]} | {_md_cell(c['detail'])} |")
    L += ["", "## 8. 完成判定履歴", ""]
    if detail["decisions"]:
        L += ["| 日時 | 対象版 | 判定 | 判定者 | 理由 |", "|---|---|---|---|---|"]
        for d in detail["decisions"]:
            L.append(f"| {d['created_at']} | v{d['version_no']} | {C.label(C.DECISIONS, d['decision'])} |"
                     f" {_md_cell(d['judged_by'])} | {_md_cell(d['reason'])} |")
    else:
        L.append("未判定")
    L += ["", "## 9. 操作履歴", "", "| 日時 | 内容 |", "|---|---|"]
    for e in reversed(events):
        L.append(f"| {e['created_at']} | {_md_cell(e['summary'])} |")
    return "\n".join(L) + "\n"


def to_json_bytes(data):
    return json.dumps(data, ensure_ascii=False, indent=2).encode("utf-8")
