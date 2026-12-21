"""非破壊編集: 編集プラン(JSON)の作成と、新規 PDF への適用・修正履歴の生成。

編集プランは「出力 PDF のページ並び」を宣言的に書く。
    {
      "schema": "bsqi-plan/1",
      "sources": {"orig": {"path": "book.pdf", "sha256": "..."}, "s1": {"path": "rescan.pdf", "sha256": "..."}},
      "pages":   [{"src": "orig", "page": 1, "rotate": 0}, ...],   # page は 1 始まり、rotate は時計回り追加角
      "unify_size": null | {"mode": "majority" | "A5" | ... | "custom", "width_mm": 148, "height_mm": 210},
      "log": [{"time": "...", "op": "move", ...}]                     # 操作の記録(履歴に転記)
    }
原本は読み取り専用で開き、適用前後の SHA-256 が一致することを確認して履歴に残す。
"""
from __future__ import annotations

import datetime as _dt
import json
import os
from collections import Counter
from pathlib import Path

import pymupdf

from . import __version__
from .analyze import PT_PER_MM, sha256_file

SIZE_PRESETS_MM = {
    "A4": (210, 297), "A5": (148, 210), "A6": (105, 148),
    "B5": (182, 257), "B6": (128, 182),
    "四六判": (127, 188), "菊判": (150, 220), "新書": (103, 182), "文庫": (105, 148),
}


def _now() -> str:
    return _dt.datetime.now().astimezone().isoformat(timespec="seconds")


# ------------------------------------------------------------------ プラン作成
class Plan:
    def __init__(self, data: dict, base_dir: Path):
        self.data = data
        self.base_dir = base_dir

    @property
    def pages(self) -> list[dict]:
        return self.data["pages"]

    @classmethod
    def identity(cls, pdf_path: str, base_dir: str | None = None) -> "Plan":
        pdf = Path(pdf_path).resolve()
        base = Path(base_dir).resolve() if base_dir else pdf.parent
        with pymupdf.open(pdf) as d:
            n = d.page_count
        data = {
            "schema": "bsqi-plan/1",
            "created": _now(),
            "tool_version": __version__,
            "sources": {"orig": {"path": os.path.relpath(pdf, base), "sha256": sha256_file(pdf), "pages": n}},
            "pages": [{"src": "orig", "page": i + 1, "rotate": 0} for i in range(n)],
            "unify_size": None,
            "log": [],
        }
        return cls(data, base)

    @classmethod
    def load(cls, path: str) -> "Plan":
        p = Path(path).resolve()
        data = json.loads(p.read_text(encoding="utf-8"))
        if data.get("schema") != "bsqi-plan/1":
            raise ValueError("編集プランの形式が不正です(schema が bsqi-plan/1 ではありません)")
        return cls(data, p.parent)

    def save(self, path: str) -> None:
        p = Path(path).resolve()
        # 保存先が変わる場合はソースの相対パスを付け替える
        for s in self.data["sources"].values():
            s["path"] = os.path.relpath((self.base_dir / s["path"]).resolve(), p.parent)
        self.base_dir = p.parent
        p.write_text(json.dumps(self.data, ensure_ascii=False, indent=2), encoding="utf-8")

    def source_path(self, alias: str) -> Path:
        return (self.base_dir / self.data["sources"][alias]["path"]).resolve()

    def _log(self, op: str, **kw) -> None:
        self.data["log"].append({"time": _now(), "op": op, **kw})

    def _check_pos(self, pos: int) -> int:
        if not 1 <= pos <= len(self.pages):
            raise ValueError(f"位置 {pos} は範囲外です(1〜{len(self.pages)})")
        return pos - 1

    def add_source(self, path: str, alias: str | None = None) -> str:
        p = Path(path).resolve()
        for a, s in self.data["sources"].items():
            if self.source_path(a) == p:
                return a
        alias = alias or f"s{len(self.data['sources'])}"
        with pymupdf.open(p) as d:
            n = d.page_count
        self.data["sources"][alias] = {"path": os.path.relpath(p, self.base_dir), "sha256": sha256_file(p), "pages": n}
        return alias

    # --- 操作(位置はすべて「その時点のプラン上の位置」, 1 始まり) ---
    def move(self, frm: int, to: int, reason: str = "") -> None:
        i = self._check_pos(frm)
        item = self.pages.pop(i)
        j = max(0, min(len(self.pages), to - 1))
        self.pages.insert(j, item)
        self._log("move", **{"from": frm, "to": to, "page": item, "reason": reason})

    def rotate(self, pos: int, angle: int, reason: str = "") -> None:
        if angle % 90:
            raise ValueError("回転角は 90 の倍数で指定してください")
        i = self._check_pos(pos)
        self.pages[i]["rotate"] = (self.pages[i].get("rotate", 0) + angle) % 360
        self._log("rotate", pos=pos, angle=angle, page=dict(self.pages[i]), reason=reason)

    def delete(self, pos: int, reason: str = "") -> None:
        i = self._check_pos(pos)
        item = self.pages.pop(i)
        self._log("delete", pos=pos, page=item, reason=reason)

    def replace(self, pos: int, src_path: str, src_page: int, reason: str = "") -> None:
        i = self._check_pos(pos)
        alias = self.add_source(src_path)
        self._check_src_page(alias, src_page)
        old = self.pages[i]
        self.pages[i] = {"src": alias, "page": src_page, "rotate": 0, "replaces": {"src": old["src"], "page": old["page"]}}
        self._log("replace", pos=pos, old=old, new=dict(self.pages[i]), reason=reason)

    def insert(self, after: int, src_path: str, src_page: int, reason: str = "") -> None:
        if not 0 <= after <= len(self.pages):
            raise ValueError(f"挿入位置 {after} は範囲外です")
        alias = self.add_source(src_path)
        self._check_src_page(alias, src_page)
        item = {"src": alias, "page": src_page, "rotate": 0}
        self.pages.insert(after, item)
        self._log("insert", after=after, page=item, reason=reason)

    def _check_src_page(self, alias: str, page: int) -> None:
        n = self.data["sources"][alias]["pages"]
        if not 1 <= page <= n:
            raise ValueError(f"{alias} のページ {page} は範囲外です(1〜{n})")

    def set_unify_size(self, spec: str | None) -> None:
        if spec in (None, "", "none"):
            self.data["unify_size"] = None
        elif spec == "majority":
            self.data["unify_size"] = {"mode": "majority"}
        elif spec in SIZE_PRESETS_MM:
            w, h = SIZE_PRESETS_MM[spec]
            self.data["unify_size"] = {"mode": spec, "width_mm": w, "height_mm": h}
        elif "x" in spec.lower():
            w, h = (float(v) for v in spec.lower().split("x"))
            self.data["unify_size"] = {"mode": "custom", "width_mm": w, "height_mm": h}
        else:
            raise ValueError(f"サイズ指定が不正です: {spec}(majority / {' / '.join(SIZE_PRESETS_MM)} / 幅x高さmm)")
        self._log("unify_size", spec=self.data["unify_size"])

    # --- 検査結果の提案を一括適用 ---
    def apply_suggestions(self, inspection: dict, levels: set[str]) -> list[str]:
        """順序修正(移動)・重複削除・回転の提案を適用する。原本と同じ並びのプランにのみ適用可能。"""
        if [(p["src"], p["page"]) for p in self.pages] != [("orig", i + 1) for i in range(len(self.pages))]:
            raise ValueError("提案の一括適用は、未編集(原本どおり)のプランに対してのみ行えます")
        applied = []
        keys = {i + 1: float(i + 1) for i in range(len(self.pages))}
        deletes, rotates = set(), {}
        for it in inspection["issues"]:
            sg = it.get("suggestion")
            if not sg or it["severity"] not in levels:
                continue
            if sg["action"] == "move":
                keys[sg["page"]] = sg["key"]
                applied.append(f"{it['id']} 移動: PDF {sg['page']} → 位置キー {sg['key']}")
            elif sg["action"] == "delete" and it["category"] == "duplicate":
                deletes.add(sg["page"])
                applied.append(f"{it['id']} 削除(重複): PDF {sg['page']}")
            elif sg["action"] == "rotate" and it["category"] == "orientation" and "angle" in sg:
                rotates[sg["page"]] = sg["angle"]
                applied.append(f"{it['id']} 回転: PDF {sg['page']} を {sg['angle']}°")
        order = sorted(keys, key=lambda p: (keys[p], p))
        new_pages = []
        for p in order:
            if p in deletes:
                continue
            new_pages.append({"src": "orig", "page": p, "rotate": rotates.get(p, 0) % 360})
        self.data["pages"] = new_pages
        self._log("apply_suggestions", levels=sorted(levels), items=applied)
        return applied


def parse_ops(plan: Plan, ops: list[tuple[str, str]], reason: str = "") -> None:
    """CLI 引数の操作列を順に適用する。"""
    for kind, arg in ops:
        if kind == "move":
            a, b = arg.split(":")
            plan.move(int(a), int(b), reason)
        elif kind == "rotate":
            a, b = arg.split(":")
            plan.rotate(int(a), int(b), reason)
        elif kind == "delete":
            plan.delete(int(arg), reason)
        elif kind == "replace":
            pos, rest = arg.split("=", 1)
            f, pg = rest.rsplit(":", 1)
            plan.replace(int(pos), f, int(pg), reason)
        elif kind == "insert":
            pos, rest = arg.split("=", 1)
            f, pg = rest.rsplit(":", 1)
            plan.insert(int(pos), f, int(pg), reason)


# ------------------------------------------------------------------ 適用
def _target_size(plan: Plan, docs: dict) -> tuple[float, float] | None:
    spec = plan.data.get("unify_size")
    if not spec:
        return None
    if spec["mode"] == "majority":
        c, exact = Counter(), {}
        for e in plan.pages:
            r = docs[e["src"]][e["page"] - 1].rect
            key = (round(min(r.width, r.height)), round(max(r.width, r.height)))
            c[key] += 1
            exact.setdefault(key, (min(r.width, r.height), max(r.width, r.height)))
        return exact[c.most_common(1)[0][0]]
    w, h = spec["width_mm"] * PT_PER_MM, spec["height_mm"] * PT_PER_MM
    return (min(w, h), max(w, h))


def apply_plan(plan: Plan, out_path: str, note: str = "") -> dict:
    out = Path(out_path).resolve()
    sources = {a: plan.source_path(a) for a in plan.data["sources"]}
    for a, p in sources.items():
        if p == out:
            raise ValueError("出力先が原本と同じです。原本保護のため別名で出力してください")
        if not p.exists():
            raise FileNotFoundError(f"ソース {a}: {p} が見つかりません")
    before = {a: sha256_file(p) for a, p in sources.items()}
    for a, h in before.items():
        expected = plan.data["sources"][a].get("sha256")
        if expected and expected != h:
            raise ValueError(f"ソース {a} の内容がプラン作成時から変わっています(SHA-256 不一致)")

    docs = {a: pymupdf.open(p) for a, p in sources.items()}
    target = _target_size(plan, docs)
    dst = pymupdf.open()
    page_map = []
    for k, e in enumerate(plan.pages, 1):
        if e["src"] not in docs:
            raise ValueError(f"出力 {k} ページ: ソース別名 {e['src']} が sources にありません")
        src = docs[e["src"]]
        pno = e["page"] - 1
        if not 0 <= pno < src.page_count:
            raise ValueError(f"出力 {k} ページ: {e['src']} のページ {e['page']} は範囲外です(1〜{src.page_count})")
        rot = e.get("rotate", 0) % 360
        resized = False
        if target is None:
            dst.insert_pdf(src, from_page=pno, to_page=pno)
            dp = dst[-1]
            if rot:
                dp.set_rotation((dp.rotation + rot) % 360)
        else:
            tmp = pymupdf.open()
            tmp.insert_pdf(src, from_page=pno, to_page=pno)
            tp = tmp[0]
            if rot:
                tp.set_rotation((tp.rotation + rot) % 360)
            tp.remove_rotation()  # 表示どおりの向きで焼き込む
            tmp = pymupdf.open("pdf", tmp.tobytes())
            r = tmp[0].rect
            tw, th = target
            if r.width > r.height:  # 横長の内容は横長の用紙に
                tw, th = th, tw
            resized = abs(r.width - tw) > 0.5 or abs(r.height - th) > 0.5
            np_ = dst.new_page(width=tw, height=th)
            np_.show_pdf_page(np_.rect, tmp, 0, keep_proportion=True)
            tmp.close()
        dr = dst[-1].rect
        page_map.append({
            "out_page": k, "src": e["src"], "src_page": e["page"], "rotate": rot,
            "replaces": e.get("replaces"), "resized": resized,
            "size_mm": [round(dr.width / PT_PER_MM, 1), round(dr.height / PT_PER_MM, 1)],
        })

    # しおり(目次)を新しいページ位置に付け替え
    orig_doc = docs.get("orig")
    if orig_doc is not None:
        first_pos = {}
        for m in page_map:
            if m["src"] == "orig":
                first_pos.setdefault(m["src_page"], m["out_page"])
        toc = [[lvl, title, first_pos[pg]] for lvl, title, pg, *_ in orig_doc.get_toc(simple=False)
               if pg in first_pos]
        if toc:
            try:
                fixed, last = [], 0
                for lvl, t, pg in toc:  # 階層の飛びを補正
                    lvl = min(lvl, last + 1)
                    fixed.append([lvl, t, pg])
                    last = lvl
                dst.set_toc(fixed)
            except Exception:  # noqa: BLE001 しおり付け替えは補助機能のため失敗しても出力は続行
                pass
        meta = dict(orig_doc.metadata or {})
        meta["producer"] = f"Book Scan Quality Inspector {__version__} (PyMuPDF)"
        meta["modDate"] = pymupdf.get_pdf_now()
        dst.set_metadata({k: v for k, v in meta.items() if k in (
            "title", "author", "subject", "keywords", "creator", "producer", "creationDate", "modDate")})

    out.parent.mkdir(parents=True, exist_ok=True)
    dst.save(out, garbage=3, deflate=True)
    dst.close()
    for d in docs.values():
        d.close()
    after = {a: sha256_file(p) for a, p in sources.items()}

    history = build_history(plan, page_map, sources, before, after, out, target, note)
    hp = out.with_suffix(".history.json")
    hp.write_text(json.dumps(history, ensure_ascii=False, indent=2), encoding="utf-8")
    out.with_suffix(".history.md").write_text(history_markdown(history), encoding="utf-8")
    # 同じフォルダの累積ログ(1 行 1 回の出力)
    with open(out.parent / "bsqi_history.jsonl", "a", encoding="utf-8") as f:
        f.write(json.dumps({k: history[k] for k in ("time", "output", "summary")}, ensure_ascii=False) + "\n")
    return history


def _lis_keep(seq: list[int]) -> set[int]:
    """最長増加部分列(相対順序が保たれたページ)を返す。それ以外が『移動』したページ。"""
    import bisect
    tails, tails_idx, prev = [], [], [-1] * len(seq)
    for i, v in enumerate(seq):
        j = bisect.bisect_left(tails, v)
        if j == len(tails):
            tails.append(v)
            tails_idx.append(i)
        else:
            tails[j] = v
            tails_idx[j] = i
        prev[i] = tails_idx[j - 1] if j > 0 else -1
    keep, k = set(), tails_idx[-1] if tails_idx else -1
    while k >= 0:
        keep.add(seq[k])
        k = prev[k]
    return keep


def build_history(plan: Plan, page_map, sources, before, after, out: Path, target, note: str) -> dict:
    n_orig = plan.data["sources"]["orig"]["pages"]
    orig_seq = [m["src_page"] for m in page_map if m["src"] == "orig"]
    used = Counter(orig_seq)
    deleted = [p for p in range(1, n_orig + 1) if p not in used]
    duplicated = [p for p, c in used.items() if c > 1]
    keep = _lis_keep(orig_seq)
    moved = sorted({p for p in orig_seq if p not in keep})
    replaced = [m for m in page_map if m["replaces"]]
    inserted = [m for m in page_map if m["src"] != "orig" and not m["replaces"]]
    rotated = [m for m in page_map if m["rotate"]]
    resized = [m for m in page_map if m["resized"]]
    changes = []
    for p in deleted:
        changes.append({"type": "削除", "detail": f"原本 {p} ページを出力から除外"})
    for p in moved:
        outs = [m["out_page"] for m in page_map if m["src"] == "orig" and m["src_page"] == p]
        changes.append({"type": "移動", "detail": f"原本 {p} ページ → 出力 {', '.join(map(str, outs))} ページ"})
    for m in replaced:
        changes.append({"type": "差し替え", "detail": f"出力 {m['out_page']} ページ: {m['replaces']['src']} {m['replaces']['page']} ページ → {m['src']} {m['src_page']} ページ"})
    for m in inserted:
        changes.append({"type": "挿入", "detail": f"出力 {m['out_page']} ページに {m['src']} {m['src_page']} ページを挿入"})
    for m in rotated:
        changes.append({"type": "回転", "detail": f"出力 {m['out_page']} ページ({m['src']} {m['src_page']})を時計回りに {m['rotate']}°"})
    if target:
        changes.append({"type": "サイズ統一", "detail": f"{round(target[0] / PT_PER_MM, 1)}×{round(target[1] / PT_PER_MM, 1)}mm に統一(変更 {len(resized)} ページ、縦横比維持・中央配置)"})
    for p in duplicated:
        changes.append({"type": "複製", "detail": f"原本 {p} ページを複数回使用"})
    return {
        "schema": "bsqi-history/1",
        "time": _now(),
        "tool_version": __version__,
        "note": note,
        "output": {"path": str(out), "sha256": sha256_file(out), "pages": len(page_map)},
        "sources": {a: {"path": str(p), "sha256_before": before[a], "sha256_after": after[a],
                        "unchanged": before[a] == after[a]} for a, p in sources.items()},
        "unify_size": plan.data.get("unify_size"),
        "summary": {"original_pages": n_orig, "output_pages": len(page_map), "deleted": len(deleted),
                    "moved": len(moved), "replaced": len(replaced), "inserted": len(inserted),
                    "rotated": len(rotated), "resized": len(resized)},
        "changes": changes,
        "operation_log": plan.data.get("log", []),
        "page_map": page_map,
    }


def history_markdown(h: dict) -> str:
    s = h["summary"]
    L = [
        "# 修正履歴", "",
        f"- 作成日時: {h['time']}",
        f"- ツール: Book Scan Quality Inspector {h['tool_version']}",
        f"- 出力: `{Path(h['output']['path']).name}`({h['output']['pages']} ページ)",
        f"- 出力 SHA-256: `{h['output']['sha256']}`",
    ]
    if h.get("note"):
        L.append(f"- メモ: {h['note']}")
    L += ["", "## 原本の保全確認", "", "| 別名 | ファイル | 適用前後のSHA-256一致 |", "|---|---|---|"]
    for a, s_ in h["sources"].items():
        L.append(f"| {a} | `{Path(s_['path']).name}` | {'一致(変更なし)' if s_['unchanged'] else '不一致'} |")
    L += ["", "## 変更の要約", "", "| 項目 | 件数 |", "|---|---:|",
          f"| 原本ページ数 | {s['original_pages']} |", f"| 出力ページ数 | {s['output_pages']} |",
          f"| 削除 | {s['deleted']} |", f"| 移動 | {s['moved']} |", f"| 差し替え | {s['replaced']} |",
          f"| 挿入 | {s['inserted']} |", f"| 回転 | {s['rotated']} |", f"| サイズ変更 | {s['resized']} |", ""]
    L += ["## 変更内容", ""]
    if h["changes"]:
        L += ["| No. | 種別 | 内容 |", "|---:|---|---|"]
        L += [f"| {i} | {c['type']} | {c['detail']} |" for i, c in enumerate(h["changes"], 1)]
    else:
        L.append("変更はありません(原本と同じ並び)。")
    L += ["", "## 操作ログ", ""]
    if h["operation_log"]:
        L += ["| 日時 | 操作 | 内容 | 理由 |", "|---|---|---|---|"]
        for e in h["operation_log"]:
            body = {k: v for k, v in e.items() if k not in ("time", "op", "reason")}
            L.append(f"| {e['time']} | {e['op']} | `{json.dumps(body, ensure_ascii=False)[:160]}` | {e.get('reason', '')} |")
    else:
        L.append("記録された操作はありません。")
    L += ["", "## ページ対応表", "", "| 出力 | ソース | ソース頁 | 回転 | サイズ(mm) |", "|---:|---|---:|---:|---|"]
    for m in h["page_map"]:
        L.append(f"| {m['out_page']} | {m['src']} | {m['src_page']} | {m['rotate']} | {m['size_mm'][0]}×{m['size_mm'][1]}{' (変更)' if m['resized'] else ''} |")
    return "\n".join(L) + "\n"
