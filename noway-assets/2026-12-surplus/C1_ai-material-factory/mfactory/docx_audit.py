#!/usr/bin/env python3
"""DOCX 構造検査(独立実行可能。依存: lxml)。

検査項目:
  - 書体: 段落スタイルの継承(basedOn)・文字スタイル・直接書式・docDefaults を辿った実効書体が
          Meiryo UI(コードは Cascadia Code)か。テーマ書体参照(asciiTheme等)は明示書体より優先されるため検出する。
  - 章見出し(見出し1): 実効の「段落前で改ページ」が有効か。手動改ページ(w:br type=page)の使用。
  - 空段落による位置調整(空段落の連続、章見出し直前の空段落)。
  - 練習問題見出し・解説見出しの段落前間隔(12pt以上)。
  - コード段落が Cascadia Code か。8pt未満の文字。
"""
from __future__ import annotations

import argparse
import json
import sys
import zipfile

from lxml import etree

W = "http://schemas.openxmlformats.org/wordprocessingml/2006/main"
NS = {"w": W}
ALLOWED = {"Meiryo UI", "Cascadia Code"}
CODE_FONT = "Cascadia Code"
THEME_ATTRS = ("asciiTheme", "hAnsiTheme", "eastAsiaTheme", "cstheme")


def w(tag):
    return "{%s}%s" % (W, tag)


class DocxAudit:
    def __init__(self, path):
        z = zipfile.ZipFile(path)
        self.doc = etree.fromstring(z.read("word/document.xml"))
        self.styles = etree.fromstring(z.read("word/styles.xml"))
        self.findings = []
        self.st = {}
        for s in self.styles.findall("w:style", NS):
            sid = s.get(w("styleId"))
            name = s.find("w:name", NS)
            based = s.find("w:basedOn", NS)
            self.st[sid] = dict(el=s, type=s.get(w("type")), name=name.get(w("val")) if name is not None else sid,
                                based=based.get(w("val")) if based is not None else None,
                                default=s.get(w("default")) == "1")
        self.default_para = next((k for k, v in self.st.items() if v["type"] == "paragraph" and v["default"]), "Normal")
        self.name_to_id = {v["name"]: k for k, v in self.st.items()}

    def add(self, severity, rule, detail, where=""):
        self.findings.append(dict(severity=severity, rule=rule, detail=detail, where=where))

    def chain(self, sid):
        seen = []
        while sid and sid in self.st and sid not in seen:
            seen.append(sid)
            sid = self.st[sid]["based"]
        return seen

    def style_find(self, sid, xpath):
        for s in self.chain(sid):
            x = self.st[s]["el"].find(xpath, NS)
            if x is not None:
                return x
        return None

    def defaults_rfonts(self):
        return self.styles.find("w:docDefaults/w:rPrDefault/w:rPr/w:rFonts", NS)

    def eff_font(self, run, p_style, attr):
        """attr: ascii / eastAsia。テーマ属性が見つかったら 'THEME:<値>' を返す。"""
        cands = []
        rPr = run.find("w:rPr", NS)
        if rPr is not None:
            cands.append(rPr.find("w:rFonts", NS))
            rs = rPr.find("w:rStyle", NS)
            if rs is not None:
                for s in self.chain(rs.get(w("val"))):
                    cands.append(self.st[s]["el"].find("w:rPr/w:rFonts", NS))
        for s in self.chain(p_style):
            cands.append(self.st[s]["el"].find("w:rPr/w:rFonts", NS))
        cands.append(self.defaults_rfonts())
        theme_attr = {"ascii": "asciiTheme", "eastAsia": "eastAsiaTheme"}[attr]
        for rf in cands:
            if rf is None:
                continue
            if rf.get(w(theme_attr)):
                return "THEME:" + rf.get(w(theme_attr))
            if rf.get(w(attr)):
                return rf.get(w(attr))
        return None

    def eff_ppr(self, p, p_style, tag):
        pPr = p.find("w:pPr", NS)
        if pPr is not None and pPr.find(f"w:{tag}", NS) is not None:
            return pPr.find(f"w:{tag}", NS)
        return self.style_find(p_style, f"w:pPr/w:{tag}")

    def run(self):
        for el in self.styles.iter(w("rFonts")):
            bad = [a for a in THEME_ATTRS if el.get(w(a))]
            if bad:
                st = el.getparent().getparent()
                self.add("error", "FONT-THEME", f"スタイルにテーマ書体参照 {bad}(明示書体より優先される)",
                         st.get(w("styleId"), "docDefaults"))
        h1 = self.name_to_id.get("heading 1", "Heading1")
        stats = dict(paragraphs=0, headings1=0, code_paragraphs=0, exercises=0, runs=0, empty_paragraphs=0)
        body = self.doc.find("w:body", NS)
        paras = list(body.iter(w("p")))
        prev_empty = 0
        for i, p in enumerate(paras):
            stats["paragraphs"] += 1
            ps = p.find("w:pPr/w:pStyle", NS)
            sid = ps.get(w("val")) if ps is not None else self.default_para
            sname = self.st.get(sid, {}).get("name", sid)
            text = "".join(t.text or "" for t in p.iter(w("t")))
            where = f"段落{i + 1}「{text[:20]}」"
            if not text.strip() and sname != "コード" and p.find(".//w:drawing", NS) is None and p.getparent().tag != w("tc") \
                    and p.find(".//w:fldChar", NS) is None and p.find("w:pPr/w:sectPr", NS) is None:
                stats["empty_paragraphs"] += 1
                prev_empty += 1
                if prev_empty == 2:
                    self.add("warning", "EMPTY-PARA", "空段落が連続(空行で位置調整している可能性)", where)
            else:
                if sid == h1 and prev_empty:
                    self.add("warning", "EMPTY-PARA", "章見出しの直前に空段落", where)
                prev_empty = 0
            if p.find(".//w:br[@w:type='page']", NS) is not None:
                self.add("warning", "MANUAL-BREAK", "手動改ページ(w:br type=page)を使用", where)
            if h1 in self.chain(sid):   # 見出し1 またはそれを基にしたスタイル
                stats["headings1"] += 1
                pb = self.eff_ppr(p, sid, "pageBreakBefore")
                on = pb is not None and pb.get(w("val"), "1") not in ("0", "false")
                if not on:
                    self.add("error", "H1-PAGEBREAK", "章見出しに「段落前で改ページ」が効いていない", where)
            if sname in ("練習問題見出し", "解説見出し"):
                stats["exercises"] += 1
                sp = self.eff_ppr(p, sid, "spacing")
                before = int(sp.get(w("before"), "0")) if sp is not None else 0
                pb = self.eff_ppr(p, sid, "pageBreakBefore")
                if before < 240 and not (pb is not None and pb.get(w("val"), "1") != "0"):
                    self.add("warning", "EXERCISE-GAP", f"練習問題・解説の段落前間隔が {before / 20:.0f}pt(12pt以上を推奨)", where)
            is_code = sname == "コード"
            if is_code:
                stats["code_paragraphs"] += 1
            for r in p.iter(w("r")):
                if not "".join(t.text or "" for t in r.iter(w("t"))).strip():
                    continue
                stats["runs"] += 1
                for attr in ("ascii", "eastAsia"):
                    f = self.eff_font(r, sid, attr)
                    if f is None or f.startswith("THEME:"):
                        self.add("error", "FONT", f"{attr} 書体が {f or '未指定'}(テーマ依存)", where)
                    elif f not in ALLOWED:
                        self.add("error", "FONT", f"{attr} 書体が {f}", where)
                    elif is_code and attr == "ascii" and f != CODE_FONT:
                        self.add("error", "CODE-FONT", f"コード段落の書体が {f}", where)
                sz = r.find("w:rPr/w:sz", NS)
                if sz is not None and int(sz.get(w("val"))) < 16:
                    self.add("warning", "FONT-SIZE", f"文字サイズ {int(sz.get(w('val'))) / 2}pt", where)
        # 重複を集約
        seen, uniq = set(), []
        for f in self.findings:
            k = (f["rule"], f["detail"], f["where"])
            if k not in seen:
                seen.add(k); uniq.append(f)
        self.findings = uniq
        cnt = {s: sum(1 for f in uniq if f["severity"] == s) for s in ("error", "warning", "info")}
        return dict(stats=stats, counts=cnt, findings=uniq)


def audit_docx(path):
    return DocxAudit(path).run()


def main(argv=None):
    ap = argparse.ArgumentParser(description="DOCX構造検査(書体・章改ページ・空段落・練習問題間隔)")
    ap.add_argument("docx")
    ap.add_argument("--json")
    a = ap.parse_args(argv)
    res = audit_docx(a.docx)
    if a.json:
        with open(a.json, "w", encoding="utf-8") as f:
            json.dump(res, f, ensure_ascii=False, indent=2)
    print(json.dumps(dict(stats=res["stats"], counts=res["counts"]), ensure_ascii=False))
    for f in res["findings"]:
        print(f"[{f['severity']}] {f['rule']} {f['where']}: {f['detail']}")
    return 1 if res["counts"]["error"] else 0


if __name__ == "__main__":
    sys.exit(main())
