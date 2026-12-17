"""CSV 入出力(UTF-8 BOM 付き、Excel で文字化けしない)。"""
from __future__ import annotations

import csv
import io

from . import correct_label

BASE_COLS = ["public_id", "exam_code", "field", "syllabus_code", "syllabus_title", "syllabus_detail",
             "learning_objective", "stem"]
TAIL_COLS = ["correct_label", "explanation", "estimated_difficulty", "measured_level", "p_correct", "n_responses",
             "prerequisites", "author", "review_status", "reviewer", "originality_basis", "originality_declared",
             "tags", "is_sample", "revision", "updated_at"]
HEADER_JA = {
    "public_id": "問題ID", "exam_code": "試験", "field": "分野", "syllabus_code": "シラバス番号",
    "syllabus_title": "シラバス項目", "syllabus_detail": "小分類・詳細", "learning_objective": "学習目標",
    "stem": "問題文", "correct_label": "正答", "explanation": "解説", "estimated_difficulty": "推定難易度",
    "measured_level": "実測難易度", "p_correct": "正答率", "n_responses": "回答数", "prerequisites": "前提知識",
    "author": "作問者", "review_status": "レビュー状態", "reviewer": "レビュアー", "originality_basis": "作問根拠",
    "originality_declared": "オリジナル宣言", "tags": "タグ", "is_sample": "サンプル", "revision": "改訂番号",
    "updated_at": "更新日時",
}
DANGEROUS = ("=", "+", "-", "@", "\t", "\r")


def _safe(v, excel_safe: bool):
    s = "" if v is None else str(v)
    if excel_safe and s and s[0] in DANGEROUS and not _is_number(s):
        return "'" + s
    return s


def _is_number(s: str) -> bool:
    try:
        float(s)
        return True
    except ValueError:
        return False


def export_questions(questions, syl, stats, excel_safe: bool = True) -> str:
    n_choices = max([4] + [len(q["choices"]) for q in questions])
    cols = list(BASE_COLS)
    for i in range(1, n_choices + 1):
        cols += [f"choice{i}_label", f"choice{i}_text", f"choice{i}_rationale"]
    cols += TAIL_COLS
    buf = io.StringIO()
    buf.write("\ufeff")
    w = csv.writer(buf, lineterminator="\r\n")
    w.writerow(cols)
    for q in questions:
        s = syl.get(q.get("syllabus_item_id")) or {}
        st = stats.get(q["id"]) or {}
        row = {
            "public_id": q["public_id"], "exam_code": q["exam_code"], "field": s.get("field", ""),
            "syllabus_code": s.get("code", ""), "syllabus_title": s.get("title", ""),
            "syllabus_detail": q.get("syllabus_detail", ""), "learning_objective": q.get("learning_objective", ""),
            "stem": q["stem"], "correct_label": correct_label(q), "explanation": q["explanation"],
            "estimated_difficulty": q.get("estimated_difficulty") or "", "measured_level": st.get("measured_level") or "",
            "p_correct": "" if st.get("p") is None else f"{st['p']:.4f}", "n_responses": st.get("n", 0),
            "prerequisites": q.get("prerequisites", ""), "author": q.get("author", ""),
            "review_status": q["review_status"], "reviewer": q.get("reviewer", ""),
            "originality_basis": q.get("originality_basis", ""),
            "originality_declared": 1 if q.get("originality_declared") else 0, "tags": q.get("tags", ""),
            "is_sample": 1 if q.get("is_sample") else 0, "revision": q.get("revision", 1),
            "updated_at": q.get("updated_at", ""),
        }
        for i in range(1, n_choices + 1):
            c = q["choices"][i - 1] if i <= len(q["choices"]) else {}
            row[f"choice{i}_label"] = c.get("label", "")
            row[f"choice{i}_text"] = c.get("text", "")
            row[f"choice{i}_rationale"] = c.get("rationale", "")
        w.writerow([_safe(row[c], excel_safe) for c in cols])
    return buf.getvalue()


def _unsafe(s: str) -> str:
    if s and s[0] == "'" and len(s) > 1 and s[1] in DANGEROUS:
        return s[1:]
    return s


def parse_questions(text: str) -> tuple[list[dict], list[str]]:
    """CSV から問題辞書のリストを作る。列名は英語キー/日本語見出しの両方を受け付ける。"""
    text = text.lstrip("\ufeff")
    reader = csv.DictReader(io.StringIO(text))
    if not reader.fieldnames:
        return [], ["CSV にヘッダ行がありません。"]
    ja2en = {v: k for k, v in HEADER_JA.items()}
    items, errors = [], []
    for ln, raw in enumerate(reader, 2):
        r = {ja2en.get(k.strip(), k.strip()): _unsafe((v or "").strip("\ufeff")) for k, v in raw.items() if k}
        if not any(v.strip() for v in r.values()):
            continue
        choices = []
        correct = {x.strip() for x in (r.get("correct_label") or "").replace("、", ",").split(",") if x.strip()}
        for i in range(1, 11):
            label = (r.get(f"choice{i}_label") or "").strip()
            text_ = r.get(f"choice{i}_text") or ""
            if not label and not text_.strip():
                continue
            choices.append({"label": label, "text": text_, "rationale": r.get(f"choice{i}_rationale") or "",
                            "is_correct": label in correct})
        if correct and not any(c["is_correct"] for c in choices):
            errors.append(f"{ln}行目: 正答 {','.join(correct)} に対応する選択肢ラベルがありません。")
        d = r.get("estimated_difficulty", "").strip()
        if d and not (d.isdigit() and 1 <= int(d) <= 5):
            errors.append(f"{ln}行目: 推定難易度は1〜5です({d})。")
            d = ""
        items.append({
            "public_id": r.get("public_id", "").strip(), "exam_code": r.get("exam_code", "").strip(),
            "syllabus_code": r.get("syllabus_code", "").strip(), "syllabus_detail": r.get("syllabus_detail", ""),
            "learning_objective": r.get("learning_objective", ""), "stem": r.get("stem", ""), "choices": choices,
            "explanation": r.get("explanation", ""), "estimated_difficulty": int(d) if d else None,
            "prerequisites": r.get("prerequisites", ""), "author": r.get("author", ""),
            "review_status": r.get("review_status", "draft").strip() or "draft", "reviewer": r.get("reviewer", ""),
            "originality_basis": r.get("originality_basis", ""),
            "originality_declared": r.get("originality_declared", "").strip() in ("1", "true", "TRUE", "はい", "○"),
            "tags": r.get("tags", ""), "is_sample": r.get("is_sample", "").strip() == "1",
        })
    return items, errors


def export_rows(headers: list[str], rows: list[list], excel_safe: bool = True) -> str:
    buf = io.StringIO()
    buf.write("\ufeff")
    w = csv.writer(buf, lineterminator="\r\n")
    w.writerow(headers)
    for r in rows:
        w.writerow([_safe(v, excel_safe) for v in r])
    return buf.getvalue()


def parse_results(text: str) -> list[dict]:
    """外部実施結果 CSV: 問題ID,実施日,実施名,回答数,正答数,選択肢別人数(例 ア:10;イ:3)"""
    text = text.lstrip("\ufeff")
    reader = csv.DictReader(io.StringIO(text))
    keymap = {"問題ID": "public_id", "実施日": "administered_on", "実施名": "context", "回答数": "n_total",
              "正答数": "n_correct", "選択肢別人数": "choice_counts"}
    out = []
    for raw in reader:
        r = {keymap.get((k or "").strip(), (k or "").strip()): (v or "").strip() for k, v in raw.items()}
        if any(r.values()):
            out.append(r)
    return out
