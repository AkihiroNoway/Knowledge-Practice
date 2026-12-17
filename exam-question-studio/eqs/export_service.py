"""出力の組み立て(対象の解決・形式の選択・ファイル保存)。"""
from __future__ import annotations

import os
import re
from datetime import datetime

from . import stats as stats_mod
from .exporters import correct_label, csv_io, docx_export, html_export, xlsx_export
from .repository import STATUSES, ValidationError

MIME = {
    "html": "text/html; charset=utf-8",
    "csv": "text/csv; charset=utf-8",
    "docx": "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
    "xlsx": "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
    "json": "application/json; charset=utf-8",
}


def safe_filename(name: str) -> str:
    name = re.sub(r'[\\/:*?"<>|\r\n\t]', "_", name).strip(" .") or "export"
    return name[:80]


def unique_path(directory: str, filename: str) -> str:
    """既存ファイルを上書きしないパスを返す。"""
    os.makedirs(directory, exist_ok=True)
    base, ext = os.path.splitext(filename)
    path = os.path.join(directory, filename)
    i = 2
    while os.path.exists(path):
        path = os.path.join(directory, f"{base} ({i}){ext}")
        i += 1
    return path


def resolve_scope(repo, req: dict) -> tuple[str, list[dict], int | None]:
    """出力対象を解決する。scope: mock | ids | filter"""
    scope = req.get("scope", "filter")
    if scope == "mock":
        m = repo.get_mock_exam(int(req["mock_exam_id"]))
        return m["title"], m["questions"], m["time_limit_min"]
    if scope == "ids":
        ids = [int(x) for x in req.get("ids") or []]
        if not ids:
            raise ValidationError(["出力する問題を選択してください。"])
        return req.get("title") or "問題集", [repo.get_question(i) for i in ids], None
    rows = repo.list_questions(req.get("filter") or {})
    return req.get("title") or "問題一覧", [repo.get_question(r["id"]) for r in rows], None


def build_export(repo, req: dict, export_dir: str | None = None) -> tuple[str, str, bytes]:
    fmt = req.get("format")
    if fmt not in MIME or fmt == "json":
        raise ValidationError(["出力形式は html / csv / docx / xlsx のいずれかです。"])
    title, questions, time_limit = resolve_scope(repo, req)
    if not questions:
        raise ValidationError(["出力対象の問題がありません。"])
    settings = repo.settings()
    syl = {s["id"]: s for s in repo.syllabus()}
    st = stats_mod.compute_item_stats(repo.db, settings, [q["id"] for q in questions])
    opts = dict(include_answers=req.get("include_answers", True), include_meta=req.get("include_meta", True),
                time_limit=time_limit, sample_note=any(q["is_sample"] for q in questions),
                subtitle=req.get("subtitle", ""))
    stamp = datetime.now().strftime("%Y%m%d-%H%M")
    fname = safe_filename(f"{title}_{stamp}") + "." + fmt
    if fmt == "html":
        data = html_export.render(title, questions, syl, st, **opts).encode("utf-8")
    elif fmt == "docx":
        data = docx_export.render(title, questions, syl, st, **opts)
    elif fmt == "csv":
        data = csv_io.export_questions(questions, syl, st, excel_safe=req.get("excel_safe", True)).encode("utf-8")
    else:
        data = xlsx_export.render(workbook_sheets(repo, questions, syl, st))
    if export_dir and req.get("save_copy", True):
        path = unique_path(export_dir, fname)
        with open(path, "wb") as f:
            f.write(data)
        fname = os.path.basename(path)
    return fname, MIME[fmt], data


def workbook_sheets(repo, questions, syl, st) -> list:
    from .quality import check_bank
    s1 = xlsx_export.Sheet("問題一覧", ["問題ID", "試験", "分野", "シラバス番号", "シラバス項目", "学習目標", "問題文",
                                     "正答", "解説", "推定難易度", "実測難易度", "正答率", "回答数", "前提知識", "作問者",
                                     "レビュー状態", "作問根拠", "オリジナル宣言", "サンプル", "改訂", "更新日時"],
                           [14, 6, 12, 8, 20, 30, 50, 6, 50, 8, 8, 8, 8, 24, 10, 10, 24, 8, 8, 6, 20], percent_cols=(11,))
    s2 = xlsx_export.Sheet("選択肢", ["問題ID", "ラベル", "選択肢", "正誤", "選択肢解説", "選択数", "選択率"],
                           [14, 6, 40, 6, 50, 8, 8], percent_cols=(6,))
    s3 = xlsx_export.Sheet("出題履歴", ["問題ID", "区分", "名称", "日時", "回答数", "正答数"], [14, 10, 30, 20, 8, 8])
    s4 = xlsx_export.Sheet("品質チェック", ["問題ID", "重大度", "コード", "項目", "内容"], [14, 8, 8, 28, 70])
    for q in questions:
        s = syl.get(q.get("syllabus_item_id")) or {}
        t = st.get(q["id"]) or {}
        s1.add([q["public_id"], q["exam_code"], s.get("field", ""), s.get("code", ""), s.get("title", ""),
                q["learning_objective"], q["stem"], correct_label(q), q["explanation"], q["estimated_difficulty"],
                t.get("measured_level"), t.get("p"), t.get("n", 0), q["prerequisites"], q["author"],
                STATUSES.get(q["review_status"], q["review_status"]), q["originality_basis"],
                "あり" if q["originality_declared"] else "なし", "サンプル" if q["is_sample"] else "実データ",
                q["revision"], q["updated_at"]])
        n = t.get("n", 0)
        cc = t.get("choice_counts") or {}
        for c in q["choices"]:
            cnt = cc.get(c["label"], 0) if cc else None
            s2.add([q["public_id"], c["label"], c["text"], "正答" if c["is_correct"] else "誤答", c.get("rationale", ""),
                    cnt, (cnt / n) if (cc and n) else None])
        for h in repo.usage_history(q["id"]):
            s3.add([q["public_id"], h["kind"], h.get("title", ""), h.get("created_at", ""),
                    h.get("n_total"), h.get("n_correct")])
        for i in repo.question_issues(q, item_stats=t):
            s4.add([q["public_id"], i["severity"], i["code"], i["title"], i["message"]])
    for i in check_bank(questions, repo.settings()):
        s4.add([i["public_id"], i["severity"], i["code"], i["title"], i["message"]])
    return [s1, s2, s3, s4]
