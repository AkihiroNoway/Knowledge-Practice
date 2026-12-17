"""PowerPoint の構造検査。"""
from __future__ import annotations

from collections import defaultdict

from ..model import Location
from ..ooxml import EMU_PER_PT, NS, element_path, local_name, q
from ..pptx_model import TITLE_TYPES, PartInfo, PptxModel, text_width_pt
from ..rules import check

SCOPE_JA = {"slide": "スライド", "layout": "レイアウト", "master": "スライドマスター"}


def _loc(pinfo: PartInfo, el=None, shape: str = "") -> Location:
    return Location(part=pinfo.part, slide=pinfo.slide_no, shape=shape, scope=pinfo.scope,
                    xpath=element_path(el) if el is not None else "")


def _targets(m: PptxModel, include_templates: bool):
    for pi in m.slides:
        yield pi
    if include_templates:
        for pi in m.layouts.values():
            yield pi
        for pi in m.masters.values():
            yield pi


def _template_note(pi: PartInfo) -> str:
    if pi.scope == "slide":
        return ""
    name = f"「{pi.name}」" if pi.name else ""
    used = "使用中" if pi.used else "未使用"
    return f"[{SCOPE_JA[pi.scope]}{name}・{used}] "


def _sev_for(rule, pi: PartInfo):
    # 未使用のレイアウト・マスター内の問題は実害が小さいため情報に下げる
    return "info" if (pi.scope != "slide" and not pi.used) else None


# ---------------------------------------------------------------- スライドサイズ・背景
@check("pptx.slide_size", "pptx", {"ratio": "16:9", "tolerance": 0.01})
def slide_size(ctx, rule):
    """スライドの縦横比を検査する。"""
    m: PptxModel = ctx.pptx
    a, b = (float(x) for x in rule.p("ratio").split(":"))
    actual = m.slide_w / m.slide_h if m.slide_h else 0
    if abs(actual - a / b) > rule.p("tolerance"):
        yield rule.finding(Location(part=m.pres_part, scope="presentation"),
                           f"スライドの縦横比が {rule.p('ratio')} ではありません",
                           f"p:sldSz cx={m.slide_w} cy={m.slide_h}(比 {actual:.3f}、期待 {a / b:.3f})",
                           "デザイン>スライドのサイズで「ワイド画面(16:9)」を指定し、配置を確認してください")


@check("pptx.background", "pptx", {"allowed": ["FFFFFF"], "include_templates": True})
def background(ctx, rule):
    """背景の塗り(単色・白)を検査する。グラデーション・パターン・画像背景を検出。"""
    m: PptxModel = ctx.pptx
    allowed = {c.upper() for c in rule.p("allowed")}
    for pi in _targets(m, rule.p("include_templates")):
        bg = pi.root.find("./p:cSld/p:bg", NS)
        if bg is None:
            continue
        bgpr = bg.find("p:bgPr", NS)
        bgref = bg.find("p:bgRef", NS)
        sev = _sev_for(rule, pi)
        if bgpr is not None:
            fill = next((c for c in bgpr if local_name(c) != "effectLst"), None)
            kind = local_name(fill) if fill is not None else ""
            if kind == "solidFill" and len(fill):
                col, desc = m.resolve_color(fill[0], pi)
                if col and col not in allowed:
                    yield rule.finding(_loc(pi, bg), f"{_template_note(pi)}背景色が規定外です", f"p:bg/p:bgPr/a:solidFill {desc}",
                                       "背景を白(#FFFFFF)の単色にしてください", fixable=True, severity=sev)
            elif kind in ("gradFill", "pattFill", "blipFill"):
                ja = {"gradFill": "グラデーション", "pattFill": "パターン(模様)", "blipFill": "画像"}[kind]
                yield rule.finding(_loc(pi, bg), f"{_template_note(pi)}背景が{ja}です", f"p:bg/p:bgPr/a:{kind}",
                                   "背景を白(#FFFFFF)の単色にしてください", fixable=kind != "blipFill", severity=sev)
        elif bgref is not None:
            idx = int(bgref.get("idx", "0"))
            th = m.theme_for(pi)
            if idx >= 1001 and idx - 1001 < len(th.bg_fill_styles):
                st = th.bg_fill_styles[idx - 1001]
                if local_name(st) in ("gradFill", "pattFill", "blipFill"):
                    yield rule.finding(_loc(pi, bg), f"{_template_note(pi)}背景がテーマの{local_name(st)}を参照しています(継承)",
                                       f"p:bgRef idx={idx} → {th.part} a:bgFillStyleLst[{idx - 1000}] = a:{local_name(st)}",
                                       "背景を白の単色(p:bgPr/a:solidFill FFFFFF)に置き換えてください", fixable=True, severity=sev)


# ---------------------------------------------------------------- フォント
@check("pptx.font_family", "pptx", {"allowed": ["Meiryo UI"], "code_fonts": ["Cascadia Code", "Consolas"]})
def font_family(ctx, rule):
    """全文字ランの実効書体(継承・テーマフォント解決後)を検査する。"""
    m: PptxModel = ctx.pptx
    allowed = set(rule.p("allowed")) | set(rule.p("code_fonts"))
    for pi in m.slides:
        for si in m.shapes(pi):
            bad = defaultdict(list)
            bodies = [(None, None)]
            if si.is_table:
                bodies = [(tc, tc.find("a:txBody", NS)) for tc in si.el.iterfind(".//a:tc", NS)]
            for _, body in bodies:
                for r in m.runs(pi, si, body):
                    if not r.text.strip():
                        continue
                    for kind, face in (("英数字(latin)", r.latin), ("日本語(ea)", r.ea)):
                        if face and face not in allowed:
                            bad[(kind, face, r.font_src)].append(r.text)
            for (kind, face, src), texts in bad.items():
                sample = "".join(texts)[:30]
                yield rule.finding(_loc(pi, si.el, m.shape_label(si.el)),
                                   f"規定外の書体「{face}」が使われています({kind})",
                                   f"実効書体={face}(決定元: {src})/許可={', '.join(sorted(allowed))}/対象文字列「{sample}」",
                                   f"書体を「{rule.p('allowed')[0]}」に変更してください(コードは {', '.join(rule.p('code_fonts'))} を使用可)",
                                   fixable=True)


@check("pptx.theme_fonts", "pptx", {"allowed": ["Meiryo UI"]})
def theme_fonts(ctx, rule):
    """テーマの見出し/本文フォント(継承元)を検査する。"""
    m: PptxModel = ctx.pptx
    allowed = set(rule.p("allowed"))
    for mp, th in m.themes.items():
        if th.root is None:
            continue
        for key, face in th.fonts.items():
            if face and face not in allowed:
                label = {"major_latin": "見出し(英数字)", "major_ea": "見出し(日本語)",
                         "minor_latin": "本文(英数字)", "minor_ea": "本文(日本語)"}[key]
                yield rule.finding(Location(part=th.part, scope="theme", xpath=""),
                                   f"テーマの{label}フォントが「{face}」です(全スライドへ継承されます)",
                                   f"{th.part} a:fontScheme {key}={face}(マスター {mp})",
                                   f"デザイン>バリエーション>フォントで「{rule.p('allowed')[0]}」を指定してください",
                                   fixable=True)


@check("pptx.font_size", "pptx", {"min_pt": 10.0, "title_range": [26, 40], "body_min_pt": 14.0, "table_min_pt": 12.0})
def font_size(ctx, rule):
    """実効文字サイズ(継承解決後)の下限と、タイトルの範囲を検査する。"""
    m: PptxModel = ctx.pptx
    mn = float(rule.p("min_pt"))
    tr = rule.p("title_range")
    for pi in m.slides:
        for si in m.shapes(pi):
            if si.ph_type in ("sldNum", "dt", "ftr"):
                continue
            bodies = [(None, None)]
            if si.is_table:
                bodies = [(tc, tc.find("a:txBody", NS)) for tc in si.el.iterfind(".//a:tc", NS)]
            sizes = defaultdict(list)
            for _, body in bodies:
                for r in m.runs(pi, si, body):
                    if r.text.strip():
                        sizes[(r.size_pt, r.size_src)].append(r.text)
            for (sz, src), texts in sizes.items():
                sample = "".join(texts)[:30]
                ev = f"実効サイズ={sz:g}pt(決定元: {src})/対象「{sample}」"
                if sz < mn:
                    yield rule.finding(_loc(pi, si.el, m.shape_label(si.el)), f"文字サイズ {sz:g}pt が下限 {mn:g}pt 未満です", ev,
                                       "文字を {:g}pt 以上にし、収まらない場合は短文化・分割してください".format(mn), severity="error")
                elif si.ph_type in TITLE_TYPES and not (tr[0] <= sz <= tr[1]):
                    yield rule.finding(_loc(pi, si.el, m.shape_label(si.el)), f"タイトルの文字サイズ {sz:g}pt が推奨範囲 {tr[0]}～{tr[1]}pt 外です", ev,
                                       f"タイトルを {tr[0]}～{tr[1]}pt にしてください", severity="warning")
                elif si.is_table and sz < rule.p("table_min_pt"):
                    yield rule.finding(_loc(pi, si.el, m.shape_label(si.el)), f"表の文字サイズ {sz:g}pt が推奨 {rule.p('table_min_pt'):g}pt 未満です", ev,
                                       "表を分割・要約し、文字サイズを確保してください", severity="warning")
                elif si.is_placeholder and si.ph_type not in TITLE_TYPES and sz < rule.p("body_min_pt"):
                    yield rule.finding(_loc(pi, si.el, m.shape_label(si.el)), f"本文の文字サイズ {sz:g}pt が推奨 {rule.p('body_min_pt'):g}pt 未満です", ev,
                                       "本文を推奨サイズ以上にし、情報量を整理してください", severity="warning")


@check("pptx.title_consistency", "pptx", {})
def title_consistency(ctx, rule):
    """同じ役割(タイトル)の文字サイズ・書体がスライド間で統一されているか。"""
    m: PptxModel = ctx.pptx
    seen = defaultdict(list)
    for pi in m.slides:
        for si in m.shapes(pi):
            if si.ph_type == "title":
                rs = [r for r in m.runs(pi, si) if r.text.strip()]
                if rs:
                    seen[(rs[0].size_pt, rs[0].ea)].append(pi.slide_no)
    if len(seen) > 1:
        main = max(seen.items(), key=lambda kv: len(kv[1]))[0]
        for (sz, face), slides in seen.items():
            if (sz, face) == main:
                continue
            for s in slides:
                yield rule.finding(Location(part=m.slides[s - 1].part, slide=s, scope="slide"),
                                   f"タイトル書式が他のスライドと異なります({sz:g}pt / {face})",
                                   f"多数派={main[0]:g}pt / {main[1]}(スライド {', '.join(map(str, seen[main]))})",
                                   "直接書式を解除し、レイアウト・マスターの書式に揃えてください")


# ---------------------------------------------------------------- 配色
COLOR_PATHS = ("a:solidFill", )


@check("pptx.color_palette", "pptx", {"allowed": ["FFFFFF", "000000", "17365D", "404040", "0070C0", "F2F2F2", "D9D9D9"],
                                       "max_accent_colors": 1, "ignore_in_pictures": True})
def color_palette(ctx, rule):
    """文字・塗り・線の色が規定パレット内か、アクセント色の数を検査する。"""
    m: PptxModel = ctx.pptx
    allowed = {c.upper() for c in rule.p("allowed")}
    deck_extra = defaultdict(set)
    for pi in m.slides:
        per_shape = defaultdict(set)
        for sf in pi.root.iter(q("a:solidFill")):
            if not len(sf):
                continue
            col, desc = m.resolve_color(sf[0], pi)
            if not col or col in allowed:
                continue
            sp = m.shape_of(sf)
            per_shape[(m.shape_label(sp), col)].add(desc)
            deck_extra[col].add(pi.slide_no)
        for (label, col), descs in per_shape.items():
            yield rule.finding(Location(part=pi.part, slide=pi.slide_no, shape=label, scope="slide"),
                               f"規定パレット外の色 #{col} が使われています",
                               f"{'; '.join(sorted(descs))}/許可色={', '.join(sorted(allowed))}",
                               "主色#17365D・本文#404040・アクセント#0070C0等の規定色に置き換えるか、警告・データ等の必要な色なら例外登録してください")
    mx = rule.p("max_accent_colors")
    if len(deck_extra) > mx:
        yield rule.finding(Location(part=m.pres_part, scope="presentation"),
                           f"規定外の色が {len(deck_extra)} 色使われています(上限 {mx})",
                           "; ".join(f"#{c}: スライド{','.join(map(str, sorted(s)))}" for c, s in sorted(deck_extra.items())),
                           "アクセント色は原則1色に絞り、同じ意味には同じ色を使ってください", severity="info")


# ---------------------------------------------------------------- 図形
@check("pptx.prohibited_shapes", "pptx", {
    "prohibited": ["roundRect", "round1Rect", "round2SameRect", "round2DiagRect", "snipRoundRect",
                   "wedgeRoundRectCallout", "flowChartAlternateProcess", "flowChartTerminator", "plaque",
                   "wedgeRectCallout", "wedgeEllipseCallout", "cloudCallout", "ribbon", "ribbon2",
                   "ellipseRibbon", "ellipseRibbon2", "wave", "doubleWave", "cloud", "star5", "bevel", "cube"],
    "replace_with": "rect", "include_templates": True, "flag_custom_geometry": True})
def prohibited_shapes(ctx, rule):
    """角丸・吹き出し・リボン等の禁止図形、カスタムジオメトリを検出する。"""
    m: PptxModel = ctx.pptx
    bad = set(rule.p("prohibited"))
    for pi in _targets(m, rule.p("include_templates")):
        for g in pi.root.iter(q("a:prstGeom")):
            prst = g.get("prst")
            if prst in bad:
                sp = m.shape_of(g)
                rnd = prst.lower().startswith("round") or "Round" in prst or prst in ("flowChartAlternateProcess", "flowChartTerminator", "plaque")
                yield rule.finding(_loc(pi, g, m.shape_label(sp)),
                                   f"{_template_note(pi)}禁止図形「{prst}」{'(角丸系)' if rnd else ''}が使われています",
                                   f"a:prstGeom/@prst=\"{prst}\"",
                                   f"位置・寸法・文字を保持したまま直角矩形(prst=\"{rule.p('replace_with')}\")に置き換えてください",
                                   fixable=True, severity=_sev_for(rule, pi))
        if rule.p("flag_custom_geometry"):
            for g in pi.root.iter(q("a:custGeom")):
                sp = m.shape_of(g)
                has_curve = any(True for _ in g.iter(q("a:cubicBezTo"), q("a:quadBezTo"), q("a:arcTo")))
                yield rule.finding(_loc(pi, g, m.shape_label(sp)),
                                   f"{_template_note(pi)}カスタムジオメトリ(フリーフォーム){'・曲線を含む' if has_curve else ''}があります",
                                   f"a:custGeom(曲線要素: {'あり' if has_curve else 'なし'})",
                                   "角丸・曲線装飾でないか目視確認し、必要がなければ直角矩形・直線に置き換えてください",
                                   severity="warning" if has_curve else "info")


@check("pptx.conditional_shapes", "pptx", {"shapes": ["ellipse", "triangle", "rtTriangle", "diamond", "pie", "arc",
                                                       "chord", "donut", "blockArc", "can", "flowChartDecision",
                                                       "flowChartConnector", "curvedRightArrow", "curvedLeftArrow"]})
def conditional_shapes(ctx, rule):
    """円・三角・ひし形・曲線矢印など、用途を限定して許可する図形を報告する。"""
    m: PptxModel = ctx.pptx
    cond = set(rule.p("shapes"))
    for pi in m.slides:
        for g in pi.root.iter(q("a:prstGeom")):
            if g.get("prst") in cond:
                sp = m.shape_of(g)
                yield rule.finding(_loc(pi, g, m.shape_label(sp)),
                                   f"条件付き許可の図形「{g.get('prst')}」があります",
                                   f"a:prstGeom/@prst=\"{g.get('prst')}\"",
                                   "数学・工学・フロー・集合等の意味がある場合のみ使用し、装飾目的なら直角矩形・直線へ置き換えてください")


# ---------------------------------------------------------------- 効果
EFFECT_TAGS = {"outerShdw": "外側の影", "innerShdw": "内側の影", "prstShdw": "影(既定)", "glow": "光彩",
               "reflection": "反射", "softEdge": "ソフトエッジ", "blur": "ぼかし"}


@check("pptx.prohibited_effects", "pptx", {
    "effects": ["outerShdw", "innerShdw", "prstShdw", "glow", "reflection", "softEdge", "blur"],
    "gradient": True, "pattern": True, "three_d": True, "include_templates": True, "theme_references": True})
def prohibited_effects(ctx, rule):
    """影・光彩・反射・ぼかし・グラデーション・3D 等を、テーマ参照の継承も含めて検出する。"""
    m: PptxModel = ctx.pptx
    effects = set(rule.p("effects"))
    for pi in _targets(m, rule.p("include_templates")):
        sev = _sev_for(rule, pi)
        note = _template_note(pi)
        for el in pi.root.iter(q("a:effectLst"), q("a:effectDag")):
            for c in el:
                ln = local_name(c)
                if ln in effects:
                    sp = m.shape_of(el)
                    yield rule.finding(_loc(pi, c, m.shape_label(sp)), f"{note}禁止効果「{EFFECT_TAGS.get(ln, ln)}」が設定されています",
                                       f"{local_name(el.getparent())}/a:{local_name(el)}/a:{ln}",
                                       "効果を解除してください(書式設定>効果>なし)", fixable=True, severity=sev)
        if rule.p("gradient"):
            for g in pi.root.iter(q("a:gradFill")):
                if g.getparent().tag == q("p:bgPr"):
                    continue  # 背景は background で検査
                sp = m.shape_of(g)
                yield rule.finding(_loc(pi, g, m.shape_label(sp)), f"{note}グラデーションが使われています",
                                   f"{local_name(g.getparent())}/a:gradFill(色分岐 {len(g.findall('.//a:gs', NS))})",
                                   "単色塗り(先頭の色)に変更してください", fixable=True, severity=sev)
        if rule.p("pattern"):
            for g in pi.root.iter(q("a:pattFill")):
                if g.getparent().tag == q("p:bgPr"):
                    continue
                sp = m.shape_of(g)
                yield rule.finding(_loc(pi, g, m.shape_label(sp)), f"{note}パターン塗り(模様)が使われています",
                                   f"a:pattFill prst={g.get('prst')}", "単色塗りにしてください", fixable=True, severity=sev)
        if rule.p("three_d"):
            for el in pi.root.iter(q("a:sp3d")):
                if len(el) or any(k in el.attrib for k in ("extrusionH", "contourW", "z")) or el.get("prstMaterial") not in (None, "warmMatte"):
                    sp = m.shape_of(el)
                    detail = ",".join([local_name(c) for c in el] + [f"{k}={v}" for k, v in el.attrib.items()])
                    yield rule.finding(_loc(pi, el, m.shape_label(sp)), f"{note}立体(3D)書式が設定されています",
                                       f"a:sp3d({detail})", "3-D 書式を解除してください", fixable=True, severity=sev)
            for el in pi.root.iter(q("a:scene3d")):
                cam = el.find("a:camera", NS)
                if cam is not None and cam.get("prst", "orthographicFront") != "orthographicFront":
                    sp = m.shape_of(el)
                    yield rule.finding(_loc(pi, el, m.shape_label(sp)), f"{note}3D回転(遠近)が設定されています",
                                       f"a:scene3d/a:camera prst={cam.get('prst')}", "3-D 回転を解除してください",
                                       fixable=True, severity=sev)
        if rule.p("theme_references"):
            th = m.theme_for(pi)
            for st in pi.root.iter(q("p:style")):
                sp = st.getparent()
                er = st.find("a:effectRef", NS)
                if er is not None and int(er.get("idx", "0")) > 0:
                    idx = int(er.get("idx"))
                    own = sp.find("./p:spPr/a:effectLst", NS)
                    if own is None and 0 < idx <= len(th.effect_styles):
                        lst = th.effect_styles[idx - 1].find("a:effectLst", NS)
                        kinds = [local_name(c) for c in lst] if lst is not None else []
                        kinds = [k for k in kinds if k in effects]
                        if kinds:
                            yield rule.finding(_loc(pi, er, m.shape_label(sp)),
                                               f"{note}テーマの効果スタイル参照により「{'・'.join(EFFECT_TAGS.get(k, k) for k in kinds)}」が適用されます(継承)",
                                               f"p:style/a:effectRef idx={idx} → {th.part} a:effectStyleLst[{idx}] = {','.join(kinds)}",
                                               "図形の効果を明示的に「なし」(空の a:effectLst)にするか、効果参照を 0 にしてください",
                                               fixable=True, severity=sev)
                fr = st.find("a:fillRef", NS)
                if fr is not None and 0 < int(fr.get("idx", "0")) < 1000:
                    idx = int(fr.get("idx"))
                    sppr = sp.find("p:spPr", NS)
                    explicit = sppr is not None and any(sppr.find(f"a:{k}", NS) is not None
                                                        for k in ("solidFill", "noFill", "gradFill", "blipFill", "pattFill", "grpFill"))
                    if not explicit and idx <= len(th.fill_styles) and local_name(th.fill_styles[idx - 1]) == "gradFill":
                        yield rule.finding(_loc(pi, fr, m.shape_label(sp)),
                                           f"{note}テーマの塗りスタイル参照によりグラデーションが適用されます(継承)",
                                           f"p:style/a:fillRef idx={idx} → {th.part} a:fillStyleLst[{idx}] = a:gradFill",
                                           "図形に単色塗りを明示してください", fixable=True, severity=sev)


@check("pptx.transparency", "pptx", {"min_alpha_pct": 100})
def transparency(ctx, rule):
    """不要な透明度(a:alpha)の使用を報告する。"""
    m: PptxModel = ctx.pptx
    for pi in m.slides:
        for a in pi.root.iter(q("a:alpha")):
            v = int(a.get("val", "100000")) / 1000
            if v < rule.p("min_alpha_pct"):
                sp = m.shape_of(a)
                yield rule.finding(_loc(pi, a, m.shape_label(sp)), f"透明度 {100 - v:g}% が設定されています",
                                   f"a:alpha val={a.get('val')}", "重ね合わせが不要なら不透明にしてください")


# ---------------------------------------------------------------- 継承
@check("pptx.inheritance", "pptx", {"max_masters": 1, "report_unused_layouts": True, "direct_override_ratio": 0.5})
def inheritance(ctx, rule):
    """マスター/レイアウトの構成、プレースホルダーの継承切れ、直接書式の多用を検査する。"""
    m: PptxModel = ctx.pptx
    if len(m.masters) > rule.p("max_masters"):
        yield rule.finding(Location(part=m.pres_part, scope="presentation"),
                           f"スライドマスターが {len(m.masters)} 個あります(推奨 {rule.p('max_masters')} 個以下)",
                           "; ".join(f"{p}「{mi.name}」{'使用中' if mi.used else '未使用'}" for p, mi in m.masters.items()),
                           "未使用マスターを削除し、書式を1つのマスターに集約してください")
    if rule.p("report_unused_layouts"):
        unused = [li for li in m.layouts.values() if not li.used]
        if unused:
            yield rule.finding(Location(part=m.pres_part, scope="presentation"),
                               f"未使用のレイアウトが {len(unused)} 個あります",
                               ", ".join(f"「{li.name}」" for li in unused[:15]) + (" ほか" if len(unused) > 15 else ""),
                               "テンプレートの整理として未使用レイアウトの削除を検討してください", severity="info")
    for pi in m.slides:
        if not pi.layout_part:
            yield rule.finding(_loc(pi), "スライドにレイアウトが関連付けられていません", "slideLayout リレーションなし",
                               "スライドにレイアウトを適用し直してください", severity="error")
            continue
        lay = m.layouts.get(pi.layout_part)
        total = direct = 0
        for si in m.shapes(pi):
            if si.is_placeholder and si.ph_type not in ("sldNum", "dt", "ftr"):
                src = m.find_placeholder(lay.root, si.ph_type, si.ph_idx) if lay else None
                if src is None:
                    msrc = m.find_placeholder(m.masters[pi.master_part].root, si.ph_type, si.ph_idx) if pi.master_part in m.masters else None
                    if msrc is None:
                        yield rule.finding(_loc(pi, si.el, m.shape_label(si.el)),
                                           "プレースホルダーの継承元がレイアウト・マスターにありません(継承切れ)",
                                           f"p:ph type={si.ph_type} idx={si.ph_idx} / レイアウト {pi.layout_part}",
                                           "レイアウトを再適用(ホーム>リセット)するか、通常のテキストボックスに変換してください")
                for r in m.runs(pi, si):
                    if not r.text.strip():
                        continue
                    total += 1
                    if r.rpr is not None and (r.rpr.get("sz") or r.rpr.find("a:latin", NS) is not None or r.rpr.find("a:ea", NS) is not None):
                        direct += 1
        if total >= 4 and direct / total > rule.p("direct_override_ratio"):
            yield rule.finding(_loc(pi), f"プレースホルダーの直接書式が多用されています({direct}/{total} ラン)",
                               "a:rPr の sz / a:latin / a:ea による上書き", "書式はレイアウト・マスターで定義し、直接書式を解除してください",
                               severity="info")


# ---------------------------------------------------------------- 配置
@check("pptx.off_slide", "pptx", {"tolerance_emu": 0})
def off_slide(ctx, rule):
    """図形がスライドの外へはみ出していないか(グループ座標変換を考慮)。"""
    m: PptxModel = ctx.pptx
    tol = rule.p("tolerance_emu")
    for pi in m.slides:
        for si in m.shapes(pi):
            if not si.has_xfrm or si.in_group and si.kind == "grpSp":
                continue
            x0, y0, x1, y1 = si.bbox
            over = []
            if x0 < -tol: over.append(f"左 {-x0 / EMU_PER_PT:.1f}pt")
            if y0 < -tol: over.append(f"上 {-y0 / EMU_PER_PT:.1f}pt")
            if x1 > m.slide_w + tol: over.append(f"右 {(x1 - m.slide_w) / EMU_PER_PT:.1f}pt")
            if y1 > m.slide_h + tol: over.append(f"下 {(y1 - m.slide_h) / EMU_PER_PT:.1f}pt")
            if over:
                yield rule.finding(_loc(pi, si.el, m.shape_label(si.el)), f"図形がスライド外にはみ出しています({'、'.join(over)})",
                                   f"絶対座標(EMU) x={x0} y={y0} w={si.w} h={si.h} / スライド {m.slide_w}×{m.slide_h}",
                                   "図形をスライド内に収まるよう移動・縮小してください")


@check("pptx.margin", "pptx", {"min_ratio": 0.04, "ignore_full_size": True})
def margin(ctx, rule):
    """左右上下の余白(既定 4%)に図形が入り込んでいないか。"""
    m: PptxModel = ctx.pptx
    mx, my = m.slide_w * rule.p("min_ratio"), m.slide_h * rule.p("min_ratio")
    for pi in m.slides:
        for si in m.shapes(pi):
            if not si.has_xfrm or si.kind == "grpSp" or si.ph_type in ("sldNum", "dt", "ftr"):
                continue
            x0, y0, x1, y1 = si.bbox
            if x0 < 0 or y0 < 0 or x1 > m.slide_w or y1 > m.slide_h:
                continue  # off_slide で報告
            if rule.p("ignore_full_size") and si.w >= m.slide_w * 0.98 and si.h >= m.slide_h * 0.98:
                continue
            sides = []
            if x0 < mx: sides.append("左")
            if x1 > m.slide_w - mx: sides.append("右")
            if y0 < my: sides.append("上")
            if y1 > m.slide_h - my: sides.append("下")
            if sides:
                yield rule.finding(_loc(pi, si.el, m.shape_label(si.el)), f"図形が余白({rule.p('min_ratio') * 100:g}%)に入り込んでいます({'・'.join(sides)})",
                                   f"x={x0} y={y0} 右端={x1} 下端={y1} / 余白 {mx:.0f}×{my:.0f} EMU",
                                   "グリッドに合わせ、左右余白4～5%を確保してください")


@check("pptx.overlap", "pptx", {"min_overlap_ratio": 0.05, "ignore_container": True})
def overlap(ctx, rule):
    """文字を含む図形どうし、文字と画像・表の重なりを検出する。"""
    m: PptxModel = ctx.pptx
    th = rule.p("min_overlap_ratio")
    for pi in m.slides:
        items = [s for s in m.shapes(pi) if s.has_xfrm and s.kind != "grpSp" and not s.is_line and s.w > 0 and s.h > 0]
        texty = lambda s: bool(s.text.strip()) or s.is_table or s.kind == "pic" or s.is_chart  # noqa: E731
        for i in range(len(items)):
            for j in range(i + 1, len(items)):
                a, b = items[i], items[j]
                if not (texty(a) and texty(b)):
                    continue
                ix = max(0, min(a.bbox[2], b.bbox[2]) - max(a.bbox[0], b.bbox[0]))
                iy = max(0, min(a.bbox[3], b.bbox[3]) - max(a.bbox[1], b.bbox[1]))
                inter = ix * iy
                if not inter:
                    continue
                small = min(a.w * a.h, b.w * b.h)
                ratio = inter / small if small else 0
                if ratio < th:
                    continue
                if rule.p("ignore_container"):
                    # 文字なしの囲み図形が他を包含する場合は除外(texty 判定で除外済み)
                    pass
                yield rule.finding(Location(part=pi.part, slide=pi.slide_no, scope="slide",
                                            shape=f"{m.shape_label(a.el)} × {m.shape_label(b.el)}", xpath=element_path(b.el)),
                                   f"図形どうしが重なっています(小さい側の {ratio * 100:.0f}%)",
                                   f"A bbox={a.bbox} / B bbox={b.bbox}(EMU)/重なり {ix}×{iy}",
                                   "重なりを解消するよう配置・寸法を調整してください(意図的な重ねは例外登録)")


@check("pptx.text_overflow", "pptx", {"tolerance": 1.05, "line_spacing": 1.2, "report_autofit_shrink": True})
def text_overflow(ctx, rule):
    """文字量・サイズ・図形寸法から文字切れ(はみ出し)を推定する。自動縮小の発生も報告。"""
    m: PptxModel = ctx.pptx
    for pi in m.slides:
        for si in m.shapes(pi):
            if si.kind != "sp" or not si.has_xfrm or si.w <= 0:
                continue
            body = si.el.find("p:txBody", NS)
            if body is None or not si.text.strip():
                continue
            bp = body.find("a:bodyPr", NS)
            autofit_shape = bp is not None and bp.find("a:spAutoFit", NS) is not None
            na = bp.find("a:normAutofit", NS) if bp is not None else None
            if na is not None and na.get("fontScale") and rule.p("report_autofit_shrink"):
                fs = int(na.get("fontScale")) / 1000
                yield rule.finding(_loc(pi, si.el, m.shape_label(si.el)), f"自動調整により文字が {fs:g}% に縮小表示されています",
                                   f"a:bodyPr/a:normAutofit fontScale={na.get('fontScale')}",
                                   "縮小ではなく文章の整理・分割で収めてください", severity="warning")
            lins = int(bp.get("lIns", 91440)) if bp is not None else 91440
            rins = int(bp.get("rIns", 91440)) if bp is not None else 91440
            tins = int(bp.get("tIns", 45720)) if bp is not None else 45720
            bins = int(bp.get("bIns", 45720)) if bp is not None else 45720
            avail_w = (si.w - lins - rins) / EMU_PER_PT
            avail_h = (si.h - tins - bins) / EMU_PER_PT
            if avail_w <= 0:
                continue
            wrap = (bp.get("wrap") if bp is not None else None) != "none"
            scale = (int(na.get("fontScale")) / 100000) if na is not None and na.get("fontScale") else 1.0
            runs = m.runs(pi, si)
            paras = defaultdict(list)
            for r in runs:
                paras[r.para_index].append(r)
            n_para = len(body.findall("a:p", NS))
            need_h = 0.0
            max_w = 0.0
            for idx in range(n_para):
                rs = paras.get(idx, [])
                size = max((r.size_pt for r in rs), default=18.0) * scale
                width = sum(text_width_pt(r.text, r.size_pt * scale) for r in rs)
                lines = max(1, -(-width // avail_w)) if wrap else 1
                max_w = max(max_w, width)
                need_h += lines * size * rule.p("line_spacing")
            tol = rule.p("tolerance")
            if autofit_shape:
                # 「図形を文字に合わせる」: 編集時に図形が伸びるが、保存寸法を超える文字は他要素と重なり得る
                if need_h > avail_h * max(tol, 1.3) and avail_h > 0:
                    yield rule.finding(_loc(pi, si.el, m.shape_label(si.el)),
                                       f"文字量が図形の保存寸法を超えています(推定 必要{need_h:.0f}pt / 保存寸法{avail_h:.0f}pt)",
                                       "a:bodyPr/a:spAutoFit(図形を文字に合わせる)/保存時の寸法で推定",
                                       "下の要素と重ならないか確認し、文章を短くするか配置を調整してください(視覚検査で確認推奨)")
                continue
            if need_h > avail_h * tol and avail_h > 0:
                yield rule.finding(_loc(pi, si.el, m.shape_label(si.el)),
                                   f"文字が図形の高さに収まらない可能性があります(推定 必要{need_h:.0f}pt / 有効{avail_h:.0f}pt)",
                                   f"段落{n_para}・推定幅計算(全角=1em, 半角≈0.52em, 行間{rule.p('line_spacing')})/図形 {si.w}×{si.h} EMU",
                                   "文章を短くする・スライドを分割する・図形を拡大するのいずれかで対応してください(視覚検査で確認推奨)")
            elif not wrap and max_w > avail_w * tol:
                yield rule.finding(_loc(pi, si.el, m.shape_label(si.el)),
                                   f"折り返しなしの文字が図形幅を超える可能性があります(推定 {max_w:.0f}pt / 有効{avail_w:.0f}pt)",
                                   "a:bodyPr wrap=\"none\"", "折り返しを有効にするか文字を短くしてください")


@check("pptx.table_readability", "pptx", {"max_rows": 12, "max_cols": 7, "max_cell_chars": 60, "require_header": True})
def table_readability(ctx, rule):
    """表の行数・列数・セル文字量・見出し行を検査する。"""
    m: PptxModel = ctx.pptx
    for pi in m.slides:
        for si in m.shapes(pi):
            if not si.is_table:
                continue
            tbl = si.el.find(".//a:tbl", NS)
            rows = tbl.findall("a:tr", NS)
            cols = tbl.findall("a:tblGrid/a:gridCol", NS)
            loc = _loc(pi, si.el, m.shape_label(si.el))
            if len(rows) > rule.p("max_rows"):
                yield rule.finding(loc, f"表の行数が {len(rows)} 行です(推奨 {rule.p('max_rows')} 行以下)", f"a:tr × {len(rows)}",
                                   "表を分割するか、要点に絞ってください")
            if len(cols) > rule.p("max_cols"):
                yield rule.finding(loc, f"表の列数が {len(cols)} 列です(推奨 {rule.p('max_cols')} 列以下)", f"a:gridCol × {len(cols)}",
                                   "列を統合・削減するか、資料を分けてください")
            tp = tbl.find("a:tblPr", NS)
            if rule.p("require_header") and (tp is None or tp.get("firstRow") not in ("1", "true")):
                yield rule.finding(loc, "表に見出し行の指定がありません", "a:tblPr/@firstRow 未設定",
                                   "テーブルデザインで「タイトル行」を有効にし、見出しを濃紺/薄灰で区別してください", severity="info")
            for ri, tr in enumerate(rows, 1):
                for ci, tc in enumerate(tr.findall("a:tc", NS), 1):
                    txt = "".join(t.text or "" for t in tc.iter(q("a:t")))
                    if len(txt) > rule.p("max_cell_chars"):
                        yield rule.finding(Location(part=pi.part, slide=pi.slide_no, shape=m.shape_label(si.el), scope="slide",
                                                    xpath=element_path(tc)),
                                           f"表のセル({ri}行{ci}列)の文字数が {len(txt)} 字です(推奨 {rule.p('max_cell_chars')} 字以下)",
                                           f"「{txt[:30]}…」", "セルの文章を短くし、詳細は本文や配布資料へ移してください")


@check("pptx.animation", "pptx", {"allow_transitions": False, "allow_animations": False})
def animation(ctx, rule):
    """画面切替・アニメーションの有無を検査する。"""
    m: PptxModel = ctx.pptx
    for pi in m.slides:
        tr = pi.root.find("p:transition", NS)
        if tr is None:
            alt = pi.root.find("mc:AlternateContent", NS)
            if alt is not None and alt.find(".//p:transition", NS) is not None:
                tr = alt.find(".//p:transition", NS)
        if tr is not None and not rule.p("allow_transitions") and len(tr):
            yield rule.finding(_loc(pi, tr), "画面切り替え効果が設定されています",
                               f"p:transition/{','.join(local_name(c) for c in tr)}", "画面切り替えを「なし」にしてください", fixable=True)
        tm = pi.root.find("p:timing", NS)
        if tm is not None and not rule.p("allow_animations") and tm.find(".//p:par", NS) is not None:
            n = len(tm.findall(".//p:cTn[@presetClass]", NS))
            yield rule.finding(_loc(pi, tm), f"アニメーションが設定されています({n} 件)", "p:timing/…/p:cTn[@presetClass]",
                               "アニメーションを削除してください(説明順序は分割スライドで表現)", fixable=True)


@check("pptx.slide_number", "pptx", {"skip_first": True, "position": "bottom-right"})
def slide_number(ctx, rule):
    """スライド番号(右下)の有無と位置を検査する。"""
    m: PptxModel = ctx.pptx
    for pi in m.slides:
        if rule.p("skip_first") and pi.slide_no == 1:
            continue
        nums = [s for s in m.shapes(pi) if s.ph_type == "sldNum"]
        if not nums:
            yield rule.finding(_loc(pi), "スライド番号がありません", "p:ph type=\"sldNum\" なし",
                               "挿入>スライド番号で番号を表示してください(表紙は除外可)")
            continue
        s = nums[0]
        if s.has_xfrm and (s.x + s.w / 2 < m.slide_w / 2 or s.y + s.h / 2 < m.slide_h / 2):
            yield rule.finding(_loc(pi, s.el, m.shape_label(s.el)), "スライド番号が右下にありません",
                               f"中心座標 x={s.x + s.w // 2} y={s.y + s.h // 2}", "スライド番号をスライドの右下に配置してください")


@check("pptx.images", "pptx", {"max_per_slide": 3})
def images(ctx, rule):
    """画像の使用数を報告し、装飾目的の画像がないか確認を促す。"""
    m: PptxModel = ctx.pptx
    for pi in m.slides:
        pics = [s for s in m.shapes(pi) if s.kind == "pic"]
        if len(pics) > rule.p("max_per_slide"):
            yield rule.finding(_loc(pi), f"画像が {len(pics)} 点あります(目安 {rule.p('max_per_slide')} 点以下)",
                               ", ".join(m.shape_label(p.el) for p in pics), "装飾目的の画像は削除し、必要な画像に絞ってください")
        for p in pics:
            descr = p.el.find("./p:nvPicPr/p:cNvPr", NS)
            if descr is not None and not (descr.get("descr") or "").strip():
                yield rule.finding(_loc(pi, p.el, m.shape_label(p.el)), "画像に代替テキストがありません",
                                   "p:cNvPr/@descr 未設定", "画像の内容・目的を代替テキストに記入してください", severity="info")
