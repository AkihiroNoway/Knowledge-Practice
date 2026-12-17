"""Excel の構造検査。"""
from __future__ import annotations

import re
import unicodedata
from collections import Counter, defaultdict

from ..model import Location
from ..ooxml import element_path
from ..rules import check
from ..xlsx_model import XlsxModel, num_to_col, parse_range

WS_CHARS = " \u3000\t"
ERRORS = ("#REF!", "#DIV/0!", "#VALUE!", "#NAME?", "#N/A", "#NUM!", "#NULL!", "#SPILL!", "#CALC!", "#GETTING_DATA")


TOTAL_RE = r"\s*(合計|総計|小計|計|total|sum|平均|average)\s*"


def _fmt(v) -> str:
    if isinstance(v, float) and v.is_integer():
        return str(int(v))
    return str(v)


def _is_total_row(s, r, c1, c2) -> bool:
    return any(isinstance(s.value(r, c), str) and re.fullmatch(TOTAL_RE, s.value(r, c), re.I) for c in range(c1, c2 + 1))


def _loc(s, cell=None, ref: str = "") -> Location:
    return Location(part=s.part, sheet=s.name, cell=(cell.ref if cell else ref), scope="sheet",
                    xpath=element_path(cell.el) if cell is not None else "",
                    context=_fmt(cell.value)[:40] if cell is not None and cell.value not in (None, "") else "")


@check("xlsx.formula_errors", "xlsx", {"errors": list(ERRORS), "ignore_na": False})
def formula_errors(ctx, rule):
    """セルの計算結果エラー(#REF!・#DIV/0! 等)と、数式中のエラー値を検出する。"""
    m: XlsxModel = ctx.xlsx
    errs = set(rule.p("errors"))
    if rule.p("ignore_na"):
        errs.discard("#N/A")
    for s in m.sheets:
        for cell in s.cells.values():
            if cell.t == "e" and cell.value in errs:
                yield rule.finding(_loc(s, cell), f"セルが {cell.value} エラーになっています",
                                   f"<c t=\"e\"><v>{cell.value}</v>" + (f"/数式 ={cell.formula}" if cell.formula else ""),
                                   _err_hint(cell.value), severity="error")
            elif cell.formula and any(e in cell.formula for e in ("#REF!",)):
                yield rule.finding(_loc(s, cell), "数式に #REF! が含まれています(削除された行・列・シートへの参照)",
                                   f"数式 ={cell.formula}", "参照先を指定し直してください", severity="error")


def _err_hint(e: str) -> str:
    return {"#REF!": "削除された行・列・シートへの参照です。参照先を指定し直してください",
            "#DIV/0!": "0 または空白で割っています。IF/IFERROR で分母を確認してください",
            "#VALUE!": "数値を期待する箇所に文字列があります。入力値・型を確認してください",
            "#NAME?": "関数名・名前定義の誤りです。綴りと名前の管理を確認してください",
            "#N/A": "検索値が見つかりません。検索範囲・表記揺れを確認してください",
            "#NUM!": "数値の範囲外・計算不能です。引数を確認してください",
            "#NULL!": "範囲の指定(スペース演算子)が不正です"}.get(e, "数式と参照先を確認してください")


SHEET_REF_RE = re.compile(r"(?:'((?:[^']|'')+)'|([A-Za-z0-9_\.\u3040-\u30ff\u3400-\u9fff\uff00-\uffef]+))!")


@check("xlsx.broken_references", "xlsx", {"flag_external_links": True})
def broken_references(ctx, rule):
    """存在しないシートへの参照、壊れた名前定義、外部ブック参照、入力規則の参照切れを検出する。"""
    m: XlsxModel = ctx.xlsx
    names = {s.name for s in m.sheets}
    for s in m.sheets:
        for cell in s.cells.values():
            if not cell.formula:
                continue
            f = re.sub(r"\"[^\"]*\"", "", cell.formula)
            for mt in SHEET_REF_RE.finditer(f):
                ref = (mt.group(1) or mt.group(2) or "").replace("''", "'")
                if ref.startswith("[") or re.match(r"^\[\d+\]", ref):
                    continue
                if ref and ref not in names:
                    yield rule.finding(_loc(s, cell), f"存在しないシート「{ref}」を参照しています",
                                       f"数式 ={cell.formula}/ブック内のシート: {', '.join(sorted(names))}",
                                       "参照先シート名を修正してください", severity="error")
            if rule.p("flag_external_links") and re.search(r"\[\d+\]|\[[^\]]+\.xls[xm]?\]", cell.formula):
                yield rule.finding(_loc(s, cell), "外部ブックを参照しています", f"数式 ={cell.formula}",
                                   "配布前に値貼り付けするか、参照先ブックを同梱してください", severity="warning")
        for v in s.validations:
            if "#REF!" in v.formula1 or "#REF!" in v.formula2:
                yield rule.finding(Location(part=s.part, sheet=s.name, cell=v.sqref_text, scope="sheet", xpath=element_path(v.el)),
                                   "入力規則の参照先が壊れています(#REF!)", f"dataValidation sqref={v.sqref_text} formula1={v.formula1}",
                                   "入力規則の参照範囲を設定し直してください", severity="error")
    for name, text, el in m.defined_names:
        if "#REF!" in text:
            yield rule.finding(Location(part=m.wb_part, scope="workbook", context=name, xpath=element_path(el)),
                               f"名前定義「{name}」の参照先が壊れています", f"definedName {name} = {text}",
                               "数式>名前の管理で参照範囲を修正するか、不要なら削除してください", severity="error")
        else:
            for mt in SHEET_REF_RE.finditer(text):
                ref = (mt.group(1) or mt.group(2) or "").replace("''", "'")
                if ref and not ref.startswith("[") and ref not in names:
                    yield rule.finding(Location(part=m.wb_part, scope="workbook", context=name, xpath=element_path(el)),
                                       f"名前定義「{name}」が存在しないシート「{ref}」を参照しています", f"definedName {name} = {text}",
                                       "参照範囲を修正してください", severity="error")
    if rule.p("flag_external_links") and m.external_links:
        yield rule.finding(Location(part=m.wb_part, scope="workbook"), f"外部リンクが {len(m.external_links)} 件あります",
                           ", ".join(r.target for r in m.external_links), "データ>リンクの編集で確認し、不要なら解除してください",
                           severity="warning")


def _norm_text(v) -> str:
    s = unicodedata.normalize("NFKC", str(v)).strip().lower()
    s = re.sub(r"[\s\u3000]+", "", s)
    s = re.sub(r"[‐‑‒–—―ー−-]", "-", s)
    s = s.replace("(株)", "株式会社").replace("㈱", "株式会社").replace("(有)", "有限会社")
    return s


def _row_key(s, r, c1, c2):
    return tuple(_norm_val(s.value(r, c)) for c in range(c1, c2 + 1))


def _norm_val(v):
    if isinstance(v, float) and v.is_integer():
        return int(v)
    if isinstance(v, str):
        return v.strip()
    return v


@check("xlsx.duplicates", "xlsx", {"key_header_regex": r"^(id|no\.?|番号|コード|code|社員番号|受講者id|管理番号|key)$",
                                    "full_row": True, "normalize": True})
def duplicates(ctx, rule):
    """表の重複行と、キー列(ID・番号等)の値の重複を検出する。"""
    m: XlsxModel = ctx.xlsx
    for s in m.sheets:
        for hrow, r1, c1, r2, c2, headers, label in m.data_regions(s):
            if rule.p("full_row"):
                seen = {}
                for r in range(r1, r2 + 1):
                    if _is_total_row(s, r, c1, c2):
                        continue
                    key = _row_key(s, r, c1, c2)
                    if all(k in (None, "") for k in key):
                        continue
                    if key in seen:
                        yield rule.finding(_loc(s, ref=f"{num_to_col(c1)}{r}:{num_to_col(c2)}{r}"),
                                           f"{label}の {r} 行目が {seen[key]} 行目と完全に重複しています",
                                           f"値: {', '.join(str(k) for k in key if k not in (None, ''))[:80]}",
                                           "重複行を削除するか、意図的な重複か確認してください", severity="warning")
                    else:
                        seen[key] = r
            for c, h in headers.items():
                if not re.match(rule.p("key_header_regex"), str(h).strip(), re.I):
                    continue
                seen = {}
                for r in range(r1, r2 + 1):
                    v = s.value(r, c)
                    if v in (None, ""):
                        continue
                    k = _norm_text(v) if rule.p("normalize") else v
                    if k in seen:
                        cell = s.cells.get((r, c))
                        yield rule.finding(_loc(s, cell), f"キー列「{h}」の値「{v}」が重複しています",
                                           f"{num_to_col(c)}{seen[k]} と {num_to_col(c)}{r}(正規化後の値で比較)",
                                           "キー値は一意にしてください", severity="error")
                    else:
                        seen[k] = r


@check("xlsx.data_validation", "xlsx", {"check_values": True, "require_on_headers_regex": ""})
def data_validation(ctx, rule):
    """入力規則に違反する既存値、規則の定義不備を検出する。"""
    m: XlsxModel = ctx.xlsx
    for s in m.sheets:
        for v in s.validations:
            if v.vtype == "list":
                allowed = _list_values(m, s, v.formula1)
                if allowed is None:
                    continue
                if not allowed:
                    yield rule.finding(Location(part=s.part, sheet=s.name, cell=v.sqref_text, scope="sheet", xpath=element_path(v.el)),
                                       "リスト形式の入力規則の候補が空です", f"formula1={v.formula1}", "候補リストの範囲を確認してください")
                    continue
                if not rule.p("check_values"):
                    continue
                for (r, c), cell in s.cells.items():
                    if not _in(v.sqref, r, c) or cell.value in (None, "") or cell.formula:
                        continue
                    if str(_norm_val(cell.value)) not in allowed:
                        yield rule.finding(_loc(s, cell), f"入力規則(リスト)にない値「{cell.value}」が入力されています",
                                           f"規則 {v.sqref_text}: 候補 {', '.join(sorted(allowed))[:80]}",
                                           "候補の値に修正するか、候補リストを更新してください", severity="error")
            elif v.vtype in ("whole", "decimal", "textLength") and rule.p("check_values"):
                try:
                    a = float(v.formula1) if v.formula1 else None
                    b = float(v.formula2) if v.formula2 else None
                except ValueError:
                    continue
                for (r, c), cell in s.cells.items():
                    if not _in(v.sqref, r, c) or cell.value in (None, "") or cell.formula:
                        continue
                    if v.vtype == "textLength":
                        x = len(str(cell.value))
                    else:
                        if not isinstance(cell.value, float):
                            yield rule.finding(_loc(s, cell), f"数値の入力規則のセルに文字列「{cell.value}」があります",
                                               f"規則 {v.sqref_text} type={v.vtype}", "数値で入力してください", severity="error")
                            continue
                        x = cell.value
                        if v.vtype == "whole" and not float(x).is_integer():
                            yield rule.finding(_loc(s, cell), f"整数の入力規則のセルに小数 {x:g} があります",
                                               f"規則 {v.sqref_text}", "整数で入力してください", severity="error")
                            continue
                    if not _cmp(v.operator, x, a, b):
                        yield rule.finding(_loc(s, cell), f"入力規則の範囲外の値「{_fmt(cell.value)}」があります",
                                           f"規則 {v.sqref_text} type={v.vtype} operator={v.operator} {v.formula1}{'～' + v.formula2 if v.formula2 else ''}",
                                           "規則の範囲内に修正してください", severity="error")
        pat = rule.p("require_on_headers_regex")
        if pat:
            for hrow, r1, c1, r2, c2, headers, label in m.data_regions(s):
                for c, h in headers.items():
                    if re.search(pat, str(h)) and not any(_in(v.sqref, r1, c) for v in s.validations):
                        yield rule.finding(_loc(s, ref=f"{num_to_col(c)}{r1}"), f"列「{h}」に入力規則が設定されていません",
                                           f"見出しが {pat} に一致", "データ>データの入力規則でリスト等を設定してください")


def _in(rngs, r, c) -> bool:
    return any(r1 <= r <= r2 and c1 <= c <= c2 for r1, c1, r2, c2 in rngs)


def _cmp(op, x, a, b) -> bool:
    if a is None:
        return True
    return {"between": lambda: a <= x <= (b if b is not None else a), "notBetween": lambda: not (a <= x <= (b if b is not None else a)),
            "equal": lambda: x == a, "notEqual": lambda: x != a, "greaterThan": lambda: x > a, "lessThan": lambda: x < a,
            "greaterThanOrEqual": lambda: x >= a, "lessThanOrEqual": lambda: x <= a}.get(op, lambda: True)()


def _list_values(m: XlsxModel, s, f1: str):
    f1 = f1.strip()
    if f1.startswith('"') and f1.endswith('"'):
        return {x.strip() for x in f1[1:-1].split(",")}
    mt = re.match(r"^=?(?:'((?:[^']|'')+)'|([^!]+))?!?(\$?[A-Z]+\$?\d+(?::\$?[A-Z]+\$?\d+)?)$", f1)
    if not mt:
        # 名前定義
        nm = next((t for n, t, _ in m.defined_names if n == f1.lstrip("=")), None)
        if nm:
            return _list_values(m, s, nm)
        return None
    sheet_name = (mt.group(1) or mt.group(2) or "").replace("''", "'") or s.name
    target = m.sheet(sheet_name)
    if target is None:
        return None
    r1, c1, r2, c2 = parse_range(mt.group(3))
    return {str(_norm_val(target.value(r, c))) for r in range(r1, r2 + 1) for c in range(c1, c2 + 1)
            if target.value(r, c) not in (None, "")}


@check("xlsx.notation_variance", "xlsx", {"report_whitespace": True, "report_width_mix": True, "min_group": 2})
def notation_variance(ctx, rule):
    """同じ列内の表記揺れ(全角/半角・大文字/小文字・空白・ハイフン・(株)等)を検出する。"""
    m: XlsxModel = ctx.xlsx
    for s in m.sheets:
        for hrow, r1, c1, r2, c2, headers, label in m.data_regions(s):
            for c in range(c1, c2 + 1):
                groups = defaultdict(lambda: defaultdict(list))
                for r in range(r1, r2 + 1):
                    cell = s.cells.get((r, c))
                    if cell is None or not isinstance(cell.value, str) or not cell.value.strip() or cell.formula:
                        continue
                    groups[_norm_text(cell.value)][cell.value].append(cell.ref)
                    stripped = cell.value.strip(WS_CHARS)
                    if rule.p("report_whitespace") and cell.value != stripped:
                        yield rule.finding(_loc(s, cell), f"値の前後に空白があります「{cell.value}」",
                                           f"列「{headers.get(c, c)}」/前後空白 {len(cell.value) - len(stripped)} 文字",
                                           "前後の空白を削除してください(TRIM)", fixable=True, severity="info")
                for key, variants in groups.items():
                    if len(variants) >= rule.p("min_group"):
                        parts = [f"「{v}」({', '.join(refs[:5])}{'…' if len(refs) > 5 else ''})" for v, refs in
                                 sorted(variants.items(), key=lambda kv: -len(kv[1]))]
                        major = max(variants.items(), key=lambda kv: len(kv[1]))[0]
                        first_ref = sorted((ref for v, refs in variants.items() if v != major for ref in refs))[0]
                        yield rule.finding(_loc(s, s.cells.get(_rc(first_ref))),
                                           f"列「{headers.get(c, num_to_col(c))}」に表記揺れがあります({len(variants)} 種類)",
                                           " / ".join(parts), f"表記を「{major.strip()}」等に統一してください(リスト入力規則の設定を推奨)",
                                           severity="warning")
                if rule.p("report_width_mix"):
                    raw = [v for g in groups.values() for v in g]
                    full = [v for v in raw if re.search(r"[０-９Ａ-Ｚａ-ｚ]", v)]
                    half = [v for v in raw if re.search(r"[0-9A-Za-z]", v)]
                    if full and half and len(full) < len(raw):
                        yield rule.finding(_loc(s, ref=f"{num_to_col(c)}{r1}:{num_to_col(c)}{r2}"),
                                           f"列「{headers.get(c, num_to_col(c))}」で全角英数字と半角英数字が混在しています",
                                           f"全角を含む値 {len(full)} 件(例「{full[0]}」)/半角を含む値 {len(half)} 件",
                                           "英数字は半角に統一してください", severity="info")


def _rc(ref):
    from ..xlsx_model import split_ref
    return split_ref(ref)


@check("xlsx.data_integrity", "xlsx", {"numeric_majority": 0.8, "report_blank_rows": True, "report_merged": True,
                                        "report_missing": True, "missing_majority": 0.8, "check_totals": True})
def data_integrity(ctx, rule):
    """列の型の一貫性(文字列の数値)・空行・必須値の欠落・結合セル・合計行の不一致を検査する。"""
    m: XlsxModel = ctx.xlsx
    for s in m.sheets:
        for hrow, r1, c1, r2, c2, headers, label in m.data_regions(s):
            data_rows = [r for r in range(r1, r2 + 1) if not _is_total_row(s, r, c1, c2)]
            nrows = len(data_rows)
            for c in range(c1, c2 + 1):
                cells = [s.cells.get((r, c)) for r in data_rows]
                vals = [x for x in cells if x is not None and x.value not in (None, "")]
                if not vals:
                    continue
                nums = [x for x in vals if isinstance(x.value, float)]
                textnums = [x for x in vals if isinstance(x.value, str) and re.fullmatch(r"\s*[-+]?[0-9０-９,，]+(\.[0-9０-９]+)?\s*", x.value)]
                if len(nums) + len(textnums) >= len(vals) * rule.p("numeric_majority") and nums and textnums:
                    for x in textnums[:20]:
                        yield rule.finding(_loc(s, x), f"数値列「{headers.get(c)}」に文字列として保存された数値「{x.value}」があります",
                                           f"セル型 t=\"{x.t}\"/列の数値セル {len(nums)} 件", "数値に変換してください(集計・並べ替えの誤りの原因)",
                                           fixable=False, severity="warning")
                others = [x for x in vals if not isinstance(x.value, float) and x not in textnums]
                if len(nums) >= len(vals) * rule.p("numeric_majority") and others and len(nums) >= 3:
                    for x in others[:10]:
                        if x.formula:
                            continue
                        yield rule.finding(_loc(s, x), f"数値列「{headers.get(c)}」に数値以外の値「{x.value}」があります",
                                           f"列の {len(nums)}/{len(vals)} 件が数値", "値の型を揃えてください", severity="warning")
                if rule.p("report_missing") and len(vals) >= nrows * rule.p("missing_majority") and len(vals) < nrows:
                    for r in data_rows:
                        x = s.cells.get((r, c))
                        if (x is None or x.value in (None, "")) and any(s.value(r, cc) not in (None, "") for cc in range(c1, c2 + 1)):
                            yield rule.finding(_loc(s, ref=f"{num_to_col(c)}{r}"), f"列「{headers.get(c)}」の値が空欄です",
                                               f"同じ列の {len(vals)}/{nrows} 行は入力済み", "値を入力するか、空欄の意味を明記してください",
                                               severity="info")
            if rule.p("report_blank_rows"):
                for r in range(r1, r2 + 1):
                    if all(s.value(r, c) in (None, "") for c in range(c1, c2 + 1)):
                        yield rule.finding(_loc(s, ref=f"{num_to_col(c1)}{r}:{num_to_col(c2)}{r}"), f"{label}の途中に空行があります({r} 行目)",
                                           "行内の全セルが空", "空行を削除してください(フィルター・並べ替え・集計の範囲が分断されます)")
            if rule.p("check_totals"):
                yield from _totals(rule, s, r1, c1, r2, c2, headers)
        if rule.p("report_merged") and s.merged:
            yield rule.finding(Location(part=s.part, sheet=s.name, cell=", ".join(s.merged[:10]), scope="sheet"),
                               f"結合セルが {len(s.merged)} 箇所あります", "mergeCell " + ", ".join(s.merged[:10]),
                               "データ表では結合せず「選択範囲内で中央」を使用してください", severity="info")


def _totals(rule, s, r1, c1, r2, c2, headers):
    """「合計」「計」行の値が、上の明細の合計と一致するか(キャッシュ値で検証)。"""
    for r in range(r1, r2 + 1):
        label_cells = [s.value(r, c) for c in range(c1, c2 + 1) if isinstance(s.value(r, c), str)]
        if not any(re.fullmatch(r"\s*(合計|総計|計|total|sum)\s*", v, re.I) for v in label_cells):
            continue
        for c in range(c1, c2 + 1):
            cell = s.cells.get((r, c))
            if cell is None or not isinstance(cell.value, float):
                continue
            detail = [s.value(rr, c) for rr in range(r1, r)]
            if any(isinstance(s.value(rr, cc), str) and re.fullmatch(r"\s*(小計|計)\s*", s.value(rr, cc))
                   for rr in range(r1, r) for cc in range(c1, c2 + 1)):
                continue  # 小計を含む構造は対象外
            nums = [v for v in detail if isinstance(v, float)]
            if len(nums) < 2:
                continue
            total = sum(nums)
            if abs(total - cell.value) > max(1e-6, abs(total) * 1e-9):
                yield rule.finding(_loc(s, cell), f"合計値 {_fmt(cell.value)} が明細の合計 {total:g} と一致しません",
                                   f"列「{headers.get(c)}」{r1}～{r - 1} 行の数値合計 = {total:g}" + (f"/数式 ={cell.formula}" if cell.formula else "/数式なし(固定値)"),
                                   "合計範囲・固定値入力を確認し、SUM 関数で算出してください", severity="error")
