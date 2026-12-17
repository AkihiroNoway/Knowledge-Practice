"""パッケージの静的検査。

- 共通検査: 必須ファイル、フロントマター、リンク切れ・参照切れ、冗長な記述、
  秘密情報らしき文字列、未完成の記述、文字コード
- プラットフォーム検査: config/platforms/*.json のルールを適用

結果は Finding のリスト。level は error / warning / info / unverified。
unverified は「公式仕様で未確認のルールに抵触する可能性」を示し、合否判定には使わない。
"""

from __future__ import annotations

import difflib
import posixpath
import re
from collections import defaultdict

from . import frontmatter
from .platforms import ENTRY_BY_KIND, entry_file_for

TEXT_EXT = {".md", ".markdown", ".txt", ".yaml", ".yml", ".json", ".py", ".js", ".ts", ".sh", ".ps1",
            ".html", ".css", ".csv", ".xml", ".toml", ".ini", ".cfg", ".sql", ".java", ".rb", ".go", ".rs"}
MD_EXT = {".md", ".markdown"}

LINK_RE = re.compile(r"!?\[([^\]]*)\]\(\s*<?([^)\s>]+)>?(?:\s+\"[^\"]*\")?\s*\)")
REF_LINK_DEF_RE = re.compile(r"^\s*\[[^\]]+\]:\s*(\S+)", re.M)
CODE_REF_RE = re.compile(r"`((?:\./)?(?:[A-Za-z0-9_.\-]+/)+[A-Za-z0-9_.\-]+\.[A-Za-z0-9]{1,6})`")
HEADING_RE = re.compile(r"^(#{1,6})\s+(.+?)\s*#*\s*$")
FENCE_RE = re.compile(r"^\s*(```|~~~)")

SECRET_PATTERNS = [
    ("Anthropic APIキー", re.compile(r"sk-ant-[A-Za-z0-9_\-]{20,}")),
    ("OpenAI APIキー", re.compile(r"\bsk-(?:proj-)?[A-Za-z0-9]{20,}")),
    ("GitHubトークン", re.compile(r"\b(?:ghp|gho|ghu|ghs|ghr)_[A-Za-z0-9]{30,}|github_pat_[A-Za-z0-9_]{40,}")),
    ("AWSアクセスキー", re.compile(r"\bAKIA[0-9A-Z]{16}\b")),
    ("Google APIキー", re.compile(r"\bAIza[0-9A-Za-z_\-]{35}\b")),
    ("秘密鍵", re.compile(r"-----BEGIN (?:RSA |EC |OPENSSH |DSA )?PRIVATE KEY-----")),
    ("パスワード・キーの直書き", re.compile(r"(?i)\b(?:api[_-]?key|secret|password|passwd|token)\s*[:=]\s*['\"][^'\"\s]{8,}['\"]")),
]
PLACEHOLDER_RE = re.compile(r"\b(TODO|TBD|FIXME|XXX)\b|【要記入】|（要記入）|\(要記入\)|ここに.{0,10}を記入")
TIME_SENSITIVE_RE = re.compile(
    r"(20\d\d年\d{1,2}月(?:以降|以前|まで|から))|((?:before|after|until) (?:January|February|March|April|May|June|July|"
    r"August|September|October|November|December) 20\d\d)|(現時点で(?:は)?最新)",
    re.I,
)
WIN_PATH_RE = re.compile(r"(?<![\\\w])(?:[A-Za-z0-9_.\-]+\\)+[A-Za-z0-9_.\-]+\.[A-Za-z0-9]{1,6}\b")


def finding(level, category, message, path="", line=None, rule=None, source=None, status=None, platform=None):
    return {
        "level": level, "category": category, "message": message, "path": path, "line": line,
        "rule": rule, "source": source, "status": status, "platform": platform,
    }


def decode(content: bytes):
    try:
        return content.decode("utf-8")
    except UnicodeDecodeError:
        return None


def is_text_path(path: str) -> bool:
    ext = posixpath.splitext(path)[1].lower()
    return ext in TEXT_EXT or posixpath.basename(path) in ("LICENSE", "README", "Makefile")


def _strip_code_blocks(text: str):
    """コードブロック内を空行に置き換えた行リストを返す(行番号を保つ)。"""
    out, in_fence = [], False
    for ln in text.split("\n"):
        if FENCE_RE.match(ln):
            in_fence = not in_fence
            out.append("")
            continue
        out.append("" if in_fence else ln)
    return out


def extract_references(path: str, text: str):
    """Markdown中のローカル参照を (行番号, 参照先, 種別) で返す。"""
    refs = []
    lines = _strip_code_blocks(text)
    for i, ln in enumerate(lines, 1):
        for m in LINK_RE.finditer(ln):
            refs.append((i, m.group(2), "link"))
        for m in CODE_REF_RE.finditer(ln):
            refs.append((i, m.group(1), "code"))
    for m in REF_LINK_DEF_RE.finditer("\n".join(lines)):
        line_no = "\n".join(lines)[: m.start()].count("\n") + 1
        refs.append((line_no, m.group(1), "link"))
    return refs


def resolve_ref(src_path: str, target: str):
    """参照先を正規化する。外部URL・アンカーのみの場合は None。"""
    t = target.strip()
    if re.match(r"^[a-zA-Z][a-zA-Z0-9+.\-]*:", t) or t.startswith("//"):
        return None
    if t.startswith("#") or not t:
        return None
    t = t.split("#", 1)[0].split("?", 1)[0]
    if not t:
        return None
    if t.startswith("/"):
        return ("abs", t)
    base = posixpath.dirname(src_path)
    joined = posixpath.normpath(posixpath.join(base, t)) if base else posixpath.normpath(t)
    if joined.startswith("../") or joined == "..":
        return ("outside", joined)
    return ("ok", joined)


def check_links(files: dict, texts: dict):
    out = []
    paths = set(files)
    dirs = {posixpath.dirname(p) for p in paths}
    expanded = set()
    for d in dirs:
        while d:
            expanded.add(d)
            d = posixpath.dirname(d)
    for path, text in texts.items():
        if posixpath.splitext(path)[1].lower() not in MD_EXT:
            continue
        for line, target, kind in extract_references(path, text):
            r = resolve_ref(path, target)
            if r is None:
                continue
            state, resolved = r
            if state == "abs":
                out.append(finding("warning", "link", f"絶対パスの参照です: {target}(パッケージ外を参照している可能性)", path, line))
                continue
            if state == "outside":
                out.append(finding("error", "link", f"パッケージ外を参照しています: {target}", path, line))
                continue
            if "\\" in target:
                out.append(finding("warning", "link", f"バックスラッシュ区切りの参照です: {target}", path, line))
                continue
            if resolved in paths or resolved in expanded:
                continue
            # コード表記の参照はパッケージルート基準でも探す
            if kind == "code" and posixpath.normpath(target.lstrip("./")) in paths:
                continue
            label = "リンク切れ" if kind == "link" else "参照切れ"
            out.append(finding("error" if kind == "link" else "warning", "link", f"{label}: {target} が見つかりません。", path, line))
    return out


def reference_graph(entry: str, texts: dict, files: dict):
    """エントリファイルからの参照深さ {path: depth} を返す。"""
    depth = {entry: 0}
    queue = [entry]
    while queue:
        cur = queue.pop(0)
        text = texts.get(cur)
        if text is None or posixpath.splitext(cur)[1].lower() not in MD_EXT:
            continue
        for _, target, _ in extract_references(cur, text):
            r = resolve_ref(cur, target)
            if not r or r[0] != "ok":
                continue
            tgt = r[1]
            if tgt in files and tgt not in depth:
                depth[tgt] = depth[cur] + 1
                queue.append(tgt)
    return depth


LIST_MARK_RE = re.compile(r"^\s*(?:[-*+]|\d+[.)、])\s*")


def _norm_sentence(s: str) -> str:
    s = LIST_MARK_RE.sub("", s)
    return re.sub(r"[\s、。,.・:：;；!！?？「」『』()（）\-*_`#>|]+", "", s).lower()


def _shingles(s: str, n=2):
    return {s[i:i + n] for i in range(max(1, len(s) - n + 1))}


def check_redundancy(texts: dict, similarity_threshold=0.85, min_len=20):
    out = []
    md = {p: t for p, t in texts.items() if posixpath.splitext(p)[1].lower() in MD_EXT or p.endswith(".txt")}
    # 1. 同一行の重複(ファイル横断)
    seen = defaultdict(list)
    for p, t in md.items():
        for i, ln in enumerate(_strip_code_blocks(t), 1):
            s = ln.strip()
            if len(_norm_sentence(s)) >= min_len and not s.startswith("|"):
                seen[_norm_sentence(s)].append((p, i, s))
    for key, occ in seen.items():
        if len(occ) > 1:
            first = occ[0]
            for p, i, s in occ[1:]:
                out.append(finding("warning", "redundancy",
                                   f"同じ記述が重複しています({first[0]}:{first[1]}行目と同一): {s[:60]}", p, i))
    # 2. 類似文(同一ではないが似ている)
    sentences = []
    for p, t in md.items():
        for i, ln in enumerate(_strip_code_blocks(t), 1):
            for sent in re.split(r"(?<=[。.!?！？])\s*", ln):
                n = _norm_sentence(sent)
                if len(n) >= 30:
                    sentences.append((p, i, sent.strip(), n, _shingles(n)))
    if len(sentences) <= 1500:  # 計算量を抑える(O(n^2))
        reported = set()
        for a in range(len(sentences)):
            pa, ia, sa, na, sha = sentences[a]
            for b in range(a + 1, len(sentences)):
                pb, ib, sb, nb, shb = sentences[b]
                if na == nb or (pb, ib) in reported:
                    continue
                if abs(len(na) - len(nb)) > max(len(na), len(nb)) * 0.3:
                    continue
                # 2文字単位の重なりで候補を絞り込んでから、編集距離に近い類似度で判定する
                union = len(sha | shb)
                if not union or len(sha & shb) / union < 0.5:
                    continue
                ratio = difflib.SequenceMatcher(None, na, nb, autojunk=False).ratio()
                if ratio >= similarity_threshold:
                    reported.add((pb, ib))
                    out.append(finding("info", "redundancy",
                                       f"よく似た記述があります({pa}:{ia}行目、類似度{ratio:.2f}): {sb[:60]}", pb, ib))
    # 3. 見出しの重複(同一ファイル内)
    for p, t in md.items():
        heads = defaultdict(list)
        for i, ln in enumerate(_strip_code_blocks(t), 1):
            m = HEADING_RE.match(ln)
            if m:
                heads[(len(m.group(1)), m.group(2).strip())].append(i)
        for (lvl, h), lines in heads.items():
            if len(lines) > 1:
                out.append(finding("info", "redundancy", f"同じ見出し「{h}」が{len(lines)}回あります(行 {', '.join(map(str, lines))})。", p, lines[1]))
    # 4. 同一内容のファイル
    by_content = defaultdict(list)
    for p, t in texts.items():
        if t.strip():
            by_content[t.strip()].append(p)
    for ps in by_content.values():
        if len(ps) > 1:
            out.append(finding("warning", "redundancy", f"内容が同一のファイルがあります: {', '.join(sorted(ps))}", sorted(ps)[1]))
    return out


def check_content(texts: dict, files: dict):
    out = []
    for p, content in files.items():
        if p in texts:
            t = texts[p]
            if not t.strip():
                out.append(finding("warning", "content", "空のファイルです。", p))
            for i, ln in enumerate(t.split("\n"), 1):
                for label, rx in SECRET_PATTERNS:
                    if rx.search(ln):
                        out.append(finding("error", "secret", f"{label}らしき文字列があります。公開・共有前に除去してください。", p, i))
                        break
                if PLACEHOLDER_RE.search(ln):
                    out.append(finding("warning", "content", f"未完成の記述があります: {ln.strip()[:50]}", p, i))
                if TIME_SENSITIVE_RE.search(ln):
                    out.append(finding("info", "content", f"時期に依存する記述です。陳腐化に注意してください: {ln.strip()[:50]}", p, i))
        elif is_text_path(p):
            out.append(finding("warning", "encoding", "UTF-8として読めないテキストファイルです。", p))
    return out


def text_map(files: dict) -> dict:
    out = {}
    for p, c in files.items():
        if is_text_path(p):
            t = decode(c)
            if t is not None:
                out[p] = t.replace("\r\n", "\n")
    return out


def check_common(files: dict, kind: str, name: str):
    """プラットフォームに依存しない検査。"""
    out = []
    texts = text_map(files)
    entry = ENTRY_BY_KIND.get(kind, "SKILL.md")
    if entry not in files:
        out.append(finding("error", "required", f"必須ファイル {entry} がありません(種別: {kind})。", entry))
    else:
        text = texts.get(entry)
        if text is None:
            out.append(finding("error", "encoding", f"{entry} をUTF-8として読めません。", entry))
        else:
            fm = frontmatter.parse(text)
            for e in fm.errors:
                out.append(finding("error", "frontmatter", e, entry, 1))
            if kind == "skill" and not fm.present:
                out.append(finding("error", "frontmatter", "SKILL.md にフロントマター(--- で囲まれたname/description)がありません。", entry, 1))
            if fm.present and not fm.body.strip():
                out.append(finding("warning", "content", "本文がありません。", entry, fm.body_start_line))
        depth = reference_graph(entry, texts, files)
        for p in sorted(files):
            if p not in depth and posixpath.splitext(p)[1].lower() in MD_EXT and p != entry:
                out.append(finding("info", "orphan", "エントリファイルから参照されていない文書です(読み込まれない可能性)。", p))
    out += check_links(files, texts)
    out += check_redundancy(texts)
    out += check_content(texts, files)
    return out


def _fm_of(files, entry):
    t = decode(files.get(entry, b"")) if entry in files else None
    return frontmatter.parse(t.replace("\r\n", "\n")) if t is not None else None


def apply_platform(files: dict, kind: str, name: str, profile: dict):
    """プラットフォーム設定のルールを適用する。"""
    out = []
    pid = profile["id"]
    if kind not in profile["kinds"]:
        out.append(finding("info", "platform", f"{profile['label']} は種別「{kind}」を対象としていません。", platform=pid))
        return out
    entry = entry_file_for(profile, kind)
    fm = _fm_of(files, entry)
    data = fm.data if fm else {}
    body = fm.body if fm else ""
    texts = text_map(files)
    entry_lines = texts.get(entry, "").split("\n")

    def field_line(field):
        if not fm or not fm.present or not field:
            return None
        for i, ln in enumerate(entry_lines[: fm.body_start_line - 1], 1):
            if ln.startswith(f"{field}:"):
                return i
        return 1

    for r in profile["rules"]:
        msg = None
        line = field_line(r.get("field"))
        path = entry
        t = r["type"]
        val = data.get(r.get("field")) if r.get("field") else None
        if t == "required_file":
            if r["path"] not in files:
                msg = r["message"]
                path = r["path"]
        elif t == "fm_present":
            if fm is not None and not fm.present:
                msg = r["message"]
        elif t == "fm_required":
            if fm is not None and (val is None or (isinstance(val, str) and not val.strip())):
                msg = r["message"]
        elif t == "fm_recommended":
            if fm is not None and not val:
                msg = r["message"]
        elif t == "fm_max_length":
            if isinstance(val, str) and len(val) > r["max"]:
                msg = f"{r['message']}(現在 {len(val)} 文字)"
        elif t == "fm_pattern":
            if isinstance(val, str) and val and not re.fullmatch(r["pattern"], val):
                msg = f"{r['message']}(現在: {val})"
        elif t == "fm_forbidden_words":
            if isinstance(val, str) and any(w in val.lower() for w in r["words"]):
                msg = f"{r['message']}(現在: {val})"
        elif t == "fm_no_xml":
            if isinstance(val, str) and re.search(r"<[A-Za-z/][^>]*>", val):
                msg = r["message"]
        elif t == "fm_matches_package_name":
            if isinstance(val, str) and val and val != name:
                msg = f"{r['message']}(name: {val} / パッケージ名: {name})"
        elif t == "fm_value_not_contains":
            sval = " ".join(val) if isinstance(val, list) else (val if isinstance(val, str) else "")
            if sval and any(re.search(rf"\b{re.escape(w)}\b", sval, re.I) for w in r["words"]):
                msg = r["message"]
        elif t == "fm_any_of":
            if fm is not None and not any(data.get(f) for f in r["fields"]):
                msg = r["message"]
        elif t == "fm_enum_or_free":
            pass  # 自由入力も許されるため検査しない(情報提供のみ)
        elif t == "body_max_lines":
            n = len(body.rstrip("\n").split("\n")) if body else 0
            if n > r["max"]:
                msg = f"{r['message']}(現在 {n} 行)"
        elif t == "body_max_chars":
            if len(body.strip()) > r["max"]:
                msg = f"{r['message']}(現在 {len(body.strip())} 文字)"
        elif t == "reference_depth":
            depth = reference_graph(entry, texts, files)
            for p, d in sorted(depth.items()):
                if d > r["max"]:
                    out.append(_mk(r, profile, f"{r['message']}({p} は{d}階層目)", p, None))
            continue
        elif t == "no_windows_paths":
            for p, tx in texts.items():
                if posixpath.splitext(p)[1].lower() not in MD_EXT:
                    continue
                for i, ln in enumerate(_strip_code_blocks(tx), 1):
                    m = WIN_PATH_RE.search(ln)
                    if m:
                        out.append(_mk(r, profile, f"{r['message']}({m.group(0)})", p, i))
            continue
        elif t == "single_file_only":
            others = [p for p in files if p != entry]
            if others:
                msg = f"{r['message']}(対象外: {', '.join(sorted(others)[:5])}{' ほか' if len(others) > 5 else ''})"
        elif t == "max_files":
            n = len([p for p in files if not (r.get("exclude_entry") and p == entry)])
            if n > r["max"]:
                msg = f"{r['message']}(現在 {n} 件)"
        if msg:
            out.append(_mk(r, profile, msg, path, line))
    return out


def _mk(rule, profile, msg, path, line):
    level = rule["severity"] if rule["status"] == "verified" else "unverified"
    src = next((s for s in profile["sources"] if s["id"] == rule["source"]), None)
    return finding(level, "platform", msg, path, line, rule=rule["id"],
                   source=src and {"title": src["title"], "url": src["url"], "checked_on": src["checked_on"]},
                   status=rule["status"], platform=profile["id"])


def run_all(files: dict, kind: str, name: str, profiles: dict, platform_ids=None):
    res = {"common": check_common(files, kind, name), "platforms": {}}
    for pid, prof in profiles.items():
        if platform_ids and pid not in platform_ids:
            continue
        if kind not in prof["kinds"]:
            continue
        res["platforms"][pid] = apply_platform(files, kind, name, prof)
    summary = defaultdict(int)
    for f in res["common"]:
        summary[f["level"]] += 1
    res["summary"] = dict(summary)
    res["platform_summary"] = {}
    for pid, fs in res["platforms"].items():
        s = defaultdict(int)
        for f in fs:
            s[f["level"]] += 1
        common_err = res["summary"].get("error", 0)
        verdict = "不適合" if s.get("error", 0) + common_err else ("要確認" if s.get("warning", 0) or s.get("unverified", 0) else "適合(確認済みルールの範囲)")
        res["platform_summary"][pid] = {**dict(s), "verdict": verdict}
    return res
