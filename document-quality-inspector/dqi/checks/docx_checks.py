"""Word の構造検査。"""
from __future__ import annotations

import re
import unicodedata
from collections import defaultdict

from ..docx_model import DocxModel, Para, wq
from ..model import Location
from ..ooxml import NS, element_path
from ..rules import check


def _loc(m: DocxModel, p: Para, el=None) -> Location:
    return Location(part=m.doc_part, paragraph=p.index, scope="document",
                    xpath=element_path(el if el is not None else p.el), context=p.text.strip()[:40])


def _code_style(name: str, pat: str) -> bool:
    return bool(re.search(pat, name or "", re.I))


CODE_TEXT_RE = (r"^\s*(public|private|protected|class|def|import|from\s+\S+\s+import|return|for\s*\(|while\s*\(|if\s*\(|"
                r"#include|System\.out|print\(|console\.log|SELECT\s|INSERT\s|UPDATE\s|CREATE\s|git\s|\$\s|>>>\s|pip\s|npm\s|cd\s|ls\s)|"
                r"[;{}]\s*$|^\s*[}\]]\s*$|=>|::|==|!=")


def _is_code_para(p: Para, rule) -> tuple[bool, str]:
    if _code_style(p.style_name, rule.p("code_style_regex")) or _code_style(p.style_id, rule.p("code_style_regex")):
        return True, f"段落スタイル「{p.style_name}」"
    for r, t, a, e, src in p.runs:
        rpr = r.find("w:rPr", NS)
        rs = rpr.find("w:rStyle", NS) if rpr is not None else None
        if rs is not None and _code_style(rs.get(wq("val")), rule.p("code_style_regex")):
            return True, f"文字スタイル「{rs.get(wq('val'))}」"
    if rule.p("detect_by_text") and p.text.strip() and p.level is None and re.search(rule.p("code_text_regex"), p.text):
        ascii_ratio = sum(1 for c in p.text if ord(c) < 128) / max(1, len(p.text))
        if ascii_ratio >= 0.8:
            return True, "文字列がコードの特徴に一致(推定)"
    return False, ""


# ---------------------------------------------------------------- フォント
@check("docx.font_family", "docx", {"allowed": ["Meiryo UI"], "code_fonts": ["Cascadia Code"],
                                     "code_style_regex": r"code|コード|ソース|source|program|console|command|ｺｰﾄﾞ",
                                     "code_text_regex": CODE_TEXT_RE, "detect_by_text": True})
def font_family(ctx, rule):
    """本文の実効書体(直接書式→文字/段落スタイル→既定→テーマ)を検査する。"""
    m: DocxModel = ctx.docx
    allowed = set(rule.p("allowed"))
    code = set(rule.p("code_fonts"))
    for p in m.paragraphs:
        is_code, _ = _is_code_para(p, rule)
        if is_code:
            continue  # コードは docx.code_font で検査
        bad = defaultdict(list)
        for r, t, a, e, src in p.runs:
            for kind, face in (("英数字", a), ("日本語", e)):
                if face and face not in allowed and face not in code:
                    bad[(kind, face, src)].append(t)
        for (kind, face, src), ts in bad.items():
            yield rule.finding(_loc(m, p), f"規定外の書体「{face}」({kind})が使われています",
                               f"実効書体={face}(決定元: {src})/許可={', '.join(sorted(allowed | code))}/「{''.join(ts)[:30]}」",
                               f"書体を「{rule.p('allowed')[0]}」にし、直接書式ではなくスタイルで指定してください", fixable=True)


@check("docx.style_fonts", "docx", {"allowed": ["Meiryo UI"], "code_fonts": ["Cascadia Code"]})
def style_fonts(ctx, rule):
    """文書既定・テーマ・使用中スタイルに定義された書体を検査する(継承元の検査)。"""
    m: DocxModel = ctx.docx
    allowed = set(rule.p("allowed")) | set(rule.p("code_fonts"))
    for key, face in m.theme_fonts.items():
        if key.endswith(("Ascii", "EastAsia")) and face and face not in allowed:
            yield rule.finding(Location(part=m.theme_part, scope="theme"), f"テーマフォント {key} が「{face}」です",
                               f"{m.theme_part} a:fontScheme {key}={face}", f"テーマのフォントを「{rule.p('allowed')[0]}」にしてください",
                               fixable=True, severity="warning")
    d = m._fonts_from(m.doc_defaults_rpr)
    for slot, face in d.items():
        if face and face not in allowed:
            yield rule.finding(Location(part=m.styles_part, scope="styles"), f"文書の既定フォント({slot})が「{face}」です",
                               f"w:docDefaults/w:rPrDefault/w:rFonts/@{slot}={face}", f"既定フォントを「{rule.p('allowed')[0]}」にしてください",
                               fixable=True)
    used = {p.style_id for p in m.paragraphs}
    for sid in sorted(used):
        st = m.styles.get(sid)
        if st is None:
            continue
        for slot, face in m._fonts_from(st.rpr).items():
            if face and face not in allowed:
                yield rule.finding(Location(part=m.styles_part, scope="styles", context=st.name),
                                   f"使用中の段落スタイル「{st.name}」の書体が「{face}」です",
                                   f"w:style[@w:styleId='{sid}']/w:rPr/w:rFonts/@{slot}={face}",
                                   f"スタイルの書体を「{rule.p('allowed')[0]}」(コード用は Cascadia Code)にしてください", fixable=True)


@check("docx.code_font", "docx", {"code_fonts": ["Cascadia Code"],
                                   "code_style_regex": r"code|コード|ソース|source|program|console|command|ｺｰﾄﾞ",
                                   "code_text_regex": CODE_TEXT_RE, "detect_by_text": True})
def code_font(ctx, rule):
    """ソースコード・コマンド部分が規定のコード書体か検査する。"""
    m: DocxModel = ctx.docx
    code = set(rule.p("code_fonts"))
    for p in m.paragraphs:
        is_code, why = _is_code_para(p, rule)
        if not is_code:
            continue
        faces = {a for _, _, a, _, _ in p.runs}
        bad = sorted(f for f in faces if f not in code)
        if bad:
            yield rule.finding(_loc(m, p), f"コード部分の書体が「{'、'.join(bad)}」です",
                               f"コード判定: {why}/実効書体(英数字)={', '.join(sorted(faces))}",
                               f"コード部分は「{rule.p('code_fonts')[0]}」にしてください(コード用段落スタイルの作成を推奨)",
                               fixable=True, severity=None if "推定" not in why else "warning")


# ---------------------------------------------------------------- 段落スタイル
@check("docx.paragraph_styles", "docx", {"max_direct_ratio": 0.3, "detect_pseudo_headings": True, "pseudo_heading_max_chars": 40})
def paragraph_styles(ctx, rule):
    """未定義スタイル、直接書式の多用、スタイルを使わない疑似見出しを検査する。"""
    m: DocxModel = ctx.docx
    total = direct = 0
    for p in m.paragraphs:
        if p.style_id and p.style_id not in m.styles:
            yield rule.finding(_loc(m, p), f"未定義の段落スタイル「{p.style_id}」が参照されています",
                               f"w:pStyle/@w:val={p.style_id}(styles.xml に定義なし)", "定義済みのスタイルを適用してください",
                               severity="error")
        for r, t, a, e, src in p.runs:
            total += 1
            rpr = r.find("w:rPr", NS)
            if rpr is not None and (rpr.find("w:rFonts", NS) is not None or rpr.find("w:sz", NS) is not None or rpr.find("w:color", NS) is not None):
                direct += 1
        if rule.p("detect_pseudo_headings") and p.level is None and not p.in_table and p.text.strip() and len(p.text.strip()) <= rule.p("pseudo_heading_max_chars"):
            rpr_all = [r.find("w:rPr", NS) for r, *_ in p.runs]
            bold = rpr_all and all(x is not None and x.find("w:b", NS) is not None and x.find("w:b", NS).get(wq("val"), "1") not in ("0", "false") for x in rpr_all)
            big = rpr_all and all(x is not None and x.find("w:sz", NS) is not None and int(x.find("w:sz", NS).get(wq("val"), "0")) >= 28 for x in rpr_all)
            if bold and big:
                yield rule.finding(_loc(m, p), "見出しスタイルを使わない疑似見出し(太字・大きい文字の直接書式)の可能性があります",
                                   f"段落スタイル「{p.style_name}」/全ランが太字かつ14pt以上の直接書式",
                                   "見出し1～3のスタイルを適用してください(目次・ナビゲーション・改ページ設定に必要)")
    if total >= 10 and direct / total > rule.p("max_direct_ratio"):
        yield rule.finding(Location(part=m.doc_part, scope="document"),
                           f"直接書式(書体・サイズ・色)のランが {direct}/{total}({direct / total * 100:.0f}%)あります",
                           f"w:rPr に w:rFonts / w:sz / w:color を持つラン(閾値 {rule.p('max_direct_ratio') * 100:.0f}%)",
                           "書式は段落スタイル・文字スタイルで定義し、直接書式を解除してください(Ctrl+Space)", severity="warning")


@check("docx.heading_hierarchy", "docx", {"first_level": 1, "max_level": 4})
def heading_hierarchy(ctx, rule):
    """見出しレベルの飛び、開始レベル、空見出し、深すぎる階層を検査する。"""
    m: DocxModel = ctx.docx
    prev = 0
    first = True
    for p in m.paragraphs:
        if p.level is None or p.in_table:
            continue
        if not p.text.strip():
            yield rule.finding(_loc(m, p), f"空の見出し(レベル{p.level})があります", f"段落スタイル「{p.style_name}」・本文なし",
                               "空の見出し段落を削除するか、本文スタイルに変更してください", severity="warning")
            continue
        if first and p.level != rule.p("first_level"):
            yield rule.finding(_loc(m, p), f"最初の見出しがレベル{p.level}です(レベル{rule.p('first_level')}から始めてください)",
                               f"段落スタイル「{p.style_name}」", f"文書の最初の見出しを見出し{rule.p('first_level')}にしてください")
        elif p.level > prev + 1 and not first:
            yield rule.finding(_loc(m, p), f"見出しレベルが {prev} → {p.level} に飛んでいます",
                               f"直前の見出しレベル {prev} / 当該「{p.style_name}」", f"見出し{prev + 1}を挟むか、レベルを見直してください")
        if p.level > rule.p("max_level"):
            yield rule.finding(_loc(m, p), f"見出しレベル{p.level}は深すぎます(推奨 {rule.p('max_level')} 以下)",
                               f"段落スタイル「{p.style_name}」", "構成を見直し、階層を浅くしてください", severity="info")
        prev = p.level
        first = False


@check("docx.chapter_page_break", "docx", {"chapter_level": 1, "prefer_style_setting": True, "skip_first": True})
def chapter_page_break(ctx, rule):
    """章(見出し1)の開始が改ページされているか。空行での位置調整・手動改ページも検出。"""
    m: DocxModel = ctx.docx
    lvl = rule.p("chapter_level")
    paras = m.paragraphs
    first_seen = False
    body_children = list(m.body)
    for i, p in enumerate(paras):
        if p.level != lvl or p.in_table:
            continue
        is_first_content = all(not q.text.strip() for q in paras[:i])
        if rule.p("skip_first") and (not first_seen and is_first_content):
            first_seen = True
            continue
        first_seen = True
        on, src = m.effective_ppr_flag(p.el, p.style_id, "pageBreakBefore")
        if on:
            if src == "段落の直接指定" and rule.p("prefer_style_setting"):
                yield rule.finding(_loc(m, p), "章見出しの改ページが段落の直接指定です", "w:pPr/w:pageBreakBefore(直接書式)",
                                   "見出し1スタイルの「段落前で改ページ」で設定してください", fixable=True, severity="info")
            continue
        # 直前要素の改ページ・セクション区切り
        prev_ok = ""
        empties = 0
        j = i - 1
        while j >= 0:
            q_ = paras[j]
            if q_.el.find(".//w:br[@w:type='page']", NS) is not None:
                prev_ok = "手動改ページ(w:br type=page)"
                break
            sp = q_.el.find("w:pPr/w:sectPr", NS)
            if sp is not None:
                t = sp.find("w:type", NS)
                if t is None or t.get(wq("val")) in ("nextPage", "oddPage", "evenPage"):
                    prev_ok = "セクション区切り(次のページから開始)"
                break
            if q_.text.strip() or q_.el.find(".//w:drawing", NS) is not None:
                break
            empties += 1
            j -= 1
        if j < 0 and not prev_ok:
            continue  # 文書冒頭
        if prev_ok:
            if prev_ok.startswith("手動") and rule.p("prefer_style_setting"):
                yield rule.finding(_loc(m, p), "章の改ページが手動改ページで行われています", prev_ok,
                                   "手動改ページを削除し、見出し1スタイルの「段落前で改ページ」を使用してください",
                                   fixable=True, severity="info")
            if empties >= 1:
                yield rule.finding(_loc(m, p), f"章見出しの前に空段落が {empties} 個あります(空行で位置調整)",
                                   f"{prev_ok} の後に空の w:p × {empties}", "空段落を削除し、段落前の間隔で調整してください",
                                   severity="warning")
            continue
        yield rule.finding(_loc(m, p), "章の開始が改ページされていません",
                           f"見出し{lvl}「{p.style_name}」: pageBreakBefore={src}/直前に改ページ・セクション区切りなし"
                           + (f"/直前に空段落 {empties} 個(空行で位置調整の疑い)" if empties else ""),
                           "見出し1スタイルに「段落前で改ページ」を設定してください(空行で調整しない)", fixable=True)


@check("docx.empty_paragraphs", "docx", {"max_consecutive": 2})
def empty_paragraphs(ctx, rule):
    """連続する空段落(空行による位置調整)を検出する。"""
    m: DocxModel = ctx.docx
    run = []
    for p in m.paragraphs + [None]:
        empty = p is not None and not p.text.strip() and not p.in_table and p.el.find(".//w:drawing", NS) is None \
            and p.el.find(".//w:br[@w:type='page']", NS) is None and p.el.find("w:pPr/w:sectPr", NS) is None
        if empty:
            run.append(p)
            continue
        if len(run) > rule.p("max_consecutive"):
            yield rule.finding(_loc(m, run[0]), f"空段落が {len(run)} 個連続しています(段落{run[0].index}～{run[-1].index})",
                               f"空の w:p × {len(run)}(上限 {rule.p('max_consecutive')})",
                               "空行ではなく段落前後の間隔・改ページで調整してください")
        run = []


# ---------------------------------------------------------------- 図表番号・参照
CAP_RE = r"^\s*(図|表|Figure|Fig\.|Table|リスト|コード)\s*([0-9０-９]+(?:[-‐.．][0-9０-９]+)?)"
REF_RE = r"(図|表|Figure|Fig\.|Table|リスト|コード)\s*([0-9０-９]+(?:[-‐.．][0-9０-９]+)?)"


def _norm_num(s: str) -> str:
    return unicodedata.normalize("NFKC", s).replace("‐", "-").replace("．", ".")


@check("docx.captions", "docx", {"caption_style_regex": r"caption|図表番号|キャプション",
                                  "caption_regex": CAP_RE, "reference_regex": REF_RE,
                                  "require_caption_style": True, "require_sequential": True, "report_unreferenced": True})
def captions(ctx, rule):
    """図表番号の連番・重複・スタイル、本文中の参照先の存在、相互参照(REF)の参照切れを検査する。"""
    m: DocxModel = ctx.docx
    caps: dict[str, list[tuple[str, Para]]] = defaultdict(list)
    cap_paras = set()
    for p in m.paragraphs:
        mt = re.match(rule.p("caption_regex"), p.text)
        is_cap_style = _code_style(p.style_name, rule.p("caption_style_regex")) or _code_style(p.style_id, rule.p("caption_style_regex"))
        if mt and not is_cap_style:
            # 本文中の「表1 に…。」のような文は図表番号とみなさない
            rest = p.text[mt.end():]
            if p.level is not None or p.text.strip().endswith(("。", ".")) or len(p.text.strip()) > 60 \
                    or (rest and not rest[0].isspace() and rest[0] not in ":::"):
                mt = None
        if mt:
            kind = {"Figure": "図", "Fig.": "図", "Table": "表"}.get(mt.group(1), mt.group(1))
            caps[kind].append((_norm_num(mt.group(2)), p))
            cap_paras.add(p.index)
            if rule.p("require_caption_style") and not is_cap_style:
                yield rule.finding(_loc(m, p), f"図表番号「{mt.group(0).strip()}」に図表番号スタイルが使われていません",
                                   f"段落スタイル「{p.style_name}」", "参考資料>図表番号の挿入(図表番号スタイル・SEQフィールド)を使用してください",
                                   severity="info")
    # 連番・重複
    for kind, items in caps.items():
        seen = {}
        for num, p in items:
            if num in seen:
                yield rule.finding(_loc(m, p), f"{kind}{num} が重複しています", f"段落{seen[num].index} と 段落{p.index}",
                                   "番号を振り直してください(SEQフィールドなら F9 で更新)", severity="error")
            seen[num] = p
        if rule.p("require_sequential"):
            simple = [(int(n), p) for n, p in items if n.isdigit()]
            for k, (n, p) in enumerate(simple, 1):
                if n != k:
                    yield rule.finding(_loc(m, p), f"{kind}番号が連番ではありません({k} 番目が {kind}{n})",
                                       f"出現順 {', '.join(str(x) for x, _ in simple)}",
                                       "図表番号を振り直してください(SEQフィールドの使用を推奨)", severity="warning")
                    break
    # 本文中の参照
    defined = {(k, n) for k, items in caps.items() for n, _ in items}
    referenced = set()
    for p in m.paragraphs:
        if p.index in cap_paras:
            continue
        for mt in re.finditer(rule.p("reference_regex"), p.text):
            kind = {"Figure": "図", "Fig.": "図", "Table": "表"}.get(mt.group(1), mt.group(1))
            num = _norm_num(mt.group(2))
            referenced.add((kind, num))
            if caps.get(kind) is not None and (kind, num) not in defined:
                yield rule.finding(_loc(m, p), f"本文で参照している「{kind}{num}」が存在しません(参照切れ)",
                                   f"参照「{mt.group(0)}」/定義済み {kind}: {', '.join(n for n, _ in caps[kind])}",
                                   "参照先の番号を修正するか、相互参照(参考資料>相互参照)を使用してください", severity="error")
            elif kind in ("図", "表") and caps.get(kind) is None:
                yield rule.finding(_loc(m, p), f"本文で「{kind}{num}」を参照していますが、{kind}番号付きの図表がありません",
                                   f"参照「{mt.group(0)}」", "図表番号を付けるか、参照表現を修正してください", severity="warning")
    if rule.p("report_unreferenced"):
        for kind, items in caps.items():
            for num, p in items:
                if (kind, num) not in referenced:
                    yield rule.finding(_loc(m, p), f"{kind}{num} は本文から参照されていません", "本文中に該当する参照表現なし",
                                       f"本文で「{kind}{num}」に言及し、図表の意図を説明してください", severity="info")
    # REF / PAGEREF フィールドとブックマーク
    bookmarks = {b.get(wq("name")) for b in m.doc.iter(wq("bookmarkStart"))}
    instrs = []
    for fs in m.doc.iter(wq("fldSimple")):
        instrs.append((fs.get(wq("instr")) or "", fs))
    cur, cur_el = "", None
    for it in m.doc.iter(wq("instrText")):
        instrs.append((it.text or "", it))
    for instr, el in instrs:
        mt = re.match(r"\s*(REF|PAGEREF|HYPERLINK\s+\\l)\s+\"?([^\s\"\\]+)", instr)
        if mt and mt.group(2) not in bookmarks:
            p_el = next((a for a in el.iterancestors() if a.tag == wq("p")), None)
            para = next((p for p in m.paragraphs if p.el is p_el), None)
            loc = _loc(m, para) if para else Location(part=m.doc_part, scope="document")
            yield rule.finding(loc, f"相互参照の参照先ブックマーク「{mt.group(2)}」がありません(参照切れ)",
                               f"フィールドコード「{instr.strip()}」", "相互参照を挿入し直し、F9 でフィールドを更新してください",
                               severity="error")
    for h in m.doc.iter(wq("hyperlink")):
        anc = h.get(wq("anchor"))
        if anc and anc not in bookmarks:
            p_el = next((a for a in h.iterancestors() if a.tag == wq("p")), None)
            para = next((p for p in m.paragraphs if p.el is p_el), None)
            yield rule.finding(_loc(m, para) if para else Location(part=m.doc_part), f"文書内リンクの参照先「{anc}」がありません",
                               f"w:hyperlink/@w:anchor={anc}", "リンク先の見出し・ブックマークを確認してください", severity="error")
    # 「エラー! 参照元が見つかりません」等の更新済みエラー表示
    for p in m.paragraphs:
        if re.search(r"エラー[!!]\s*参照元が見つかりません|Error! Reference source not found", p.text):
            yield rule.finding(_loc(m, p), "相互参照のエラー表示が残っています", "「エラー! 参照元が見つかりません」",
                               "相互参照を挿入し直してください", severity="error")


@check("docx.exercise_spacing", "docx", {"item_regex": r"^\s*(問題?|練習|演習|Q)\s*[0-9０-９]+|^\s*【?(解説|解答)",
                                          "min_space_before_pt": 6.0})
def exercise_spacing(ctx, rule):
    """練習問題・解説どうしの間に、空き(1行相当)が確保されているか。"""
    m: DocxModel = ctx.docx
    items = [p for p in m.paragraphs if re.match(rule.p("item_regex"), p.text)]
    paras = m.paragraphs
    for p in items[1:]:
        idx = p.index - 1
        prev = paras[idx - 1] if idx >= 1 else None
        if prev is None:
            continue
        if not prev.text.strip():
            continue  # 空行で区切られている
        pb, _ = m.effective_ppr_flag(p.el, p.style_id, "pageBreakBefore")
        if pb:
            continue
        before = 0.0
        ppr = p.el.find("w:pPr", NS)
        sp = ppr.find("w:spacing", NS) if ppr is not None else None
        if sp is None:
            for st in m.style_chain(p.style_id):
                if st.ppr is not None and st.ppr.find("w:spacing", NS) is not None:
                    sp = st.ppr.find("w:spacing", NS)
                    break
        if sp is not None:
            if sp.get(wq("before")):
                before = int(sp.get(wq("before"))) / 20
            elif sp.get(wq("beforeLines")):
                before = int(sp.get(wq("beforeLines"))) / 100 * 12
        if before < rule.p("min_space_before_pt"):
            yield rule.finding(_loc(m, p), "練習問題・解説の間隔が不足しています", f"段落前の間隔 {before:g}pt(推奨 {rule.p('min_space_before_pt'):g}pt 以上)・直前段落に本文あり",
                               "問題・解説の段落スタイルに「段落前 1行」以上の間隔を設定してください")
