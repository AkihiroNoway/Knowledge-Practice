"""OOXML パッケージ(ZIP + XML)の読み取りユーティリティ。

- 名前空間を解決して XML を lxml で解析する(文字列検索に依存しない)。
- リレーションシップ(.rels)を解決し、スライド→レイアウト→マスター→テーマ等の
  継承関係を辿れるようにする。
- 原本ファイルは読み取り専用で開き、決して書き換えない。
"""
from __future__ import annotations

import posixpath
import zipfile
from dataclasses import dataclass, field
from pathlib import Path

from lxml import etree

NS = {
    "a": "http://schemas.openxmlformats.org/drawingml/2006/main",
    "p": "http://schemas.openxmlformats.org/presentationml/2006/main",
    "r": "http://schemas.openxmlformats.org/officeDocument/2006/relationships",
    "w": "http://schemas.openxmlformats.org/wordprocessingml/2006/main",
    "s": "http://schemas.openxmlformats.org/spreadsheetml/2006/main",
    "c": "http://schemas.openxmlformats.org/drawingml/2006/chart",
    "dgm": "http://schemas.openxmlformats.org/drawingml/2006/diagram",
    "pic": "http://schemas.openxmlformats.org/drawingml/2006/picture",
    "wp": "http://schemas.openxmlformats.org/drawingml/2006/wordprocessingDrawing",
    "mc": "http://schemas.openxmlformats.org/markup-compatibility/2006",
    "pr": "http://schemas.openxmlformats.org/package/2006/relationships",
    "ct": "http://schemas.openxmlformats.org/package/2006/content-types",
    "x14": "http://schemas.microsoft.com/office/spreadsheetml/2009/9/main",
    "xm": "http://schemas.microsoft.com/office/excel/2006/main",
}

RT = {
    "slide": "http://schemas.openxmlformats.org/officeDocument/2006/relationships/slide",
    "slideLayout": "http://schemas.openxmlformats.org/officeDocument/2006/relationships/slideLayout",
    "slideMaster": "http://schemas.openxmlformats.org/officeDocument/2006/relationships/slideMaster",
    "theme": "http://schemas.openxmlformats.org/officeDocument/2006/relationships/theme",
    "officeDocument": "http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument",
    "styles": "http://schemas.openxmlformats.org/officeDocument/2006/relationships/styles",
    "worksheet": "http://schemas.openxmlformats.org/officeDocument/2006/relationships/worksheet",
    "sharedStrings": "http://schemas.openxmlformats.org/officeDocument/2006/relationships/sharedStrings",
    "externalLink": "http://schemas.openxmlformats.org/officeDocument/2006/relationships/externalLink",
    "hyperlink": "http://schemas.openxmlformats.org/officeDocument/2006/relationships/hyperlink",
    "image": "http://schemas.openxmlformats.org/officeDocument/2006/relationships/image",
    "chart": "http://schemas.openxmlformats.org/officeDocument/2006/relationships/chart",
}

EMU_PER_PT = 12700
EMU_PER_INCH = 914400

_PARSER = etree.XMLParser(resolve_entities=False, no_network=True, huge_tree=False, remove_blank_text=False)


class OOXMLError(Exception):
    """OOXML として読み取れないファイル。"""


def q(tag: str) -> str:
    """'a:rPr' → '{ns}rPr' に変換する。"""
    prefix, local = tag.split(":", 1)
    return "{%s}%s" % (NS[prefix], local)


def local_name(el) -> str:
    return etree.QName(el).localname


@dataclass
class Rel:
    rid: str
    rtype: str
    target: str  # パッケージ内の絶対パス(外部の場合は URL)
    external: bool


@dataclass
class Package:
    path: Path
    names: list[str] = field(default_factory=list)
    _zip: zipfile.ZipFile | None = None
    _cache: dict = field(default_factory=dict)
    _rels_cache: dict = field(default_factory=dict)

    @classmethod
    def open(cls, path: str | Path) -> "Package":
        p = Path(path)
        if not p.exists():
            raise OOXMLError(f"ファイルが見つかりません: {p}")
        if p.stat().st_size == 0:
            raise OOXMLError("ファイルが空です(0バイト)")
        if not zipfile.is_zipfile(p):
            with open(p, "rb") as f:
                head = f.read(8)
            if head.startswith(b"\xd0\xcf\x11\xe0"):
                raise OOXMLError("旧形式(.ppt/.doc/.xls)またはパスワード保護されたファイルです。OOXML形式(.pptx/.docx/.xlsx)で保存し直してください")
            raise OOXMLError("ZIP形式ではありません。OOXMLファイルではないか、破損しています")
        try:
            z = zipfile.ZipFile(p, "r")
            bad = z.testzip()
        except (zipfile.BadZipFile, OSError) as e:
            raise OOXMLError(f"ZIPの読み取りに失敗しました: {e}") from e
        if bad:
            raise OOXMLError(f"ZIP内のファイルが破損しています: {bad}")
        if "[Content_Types].xml" not in z.namelist():
            raise OOXMLError("[Content_Types].xml がありません。OOXMLパッケージではありません")
        return cls(path=p, names=z.namelist(), _zip=z)

    def close(self):
        if self._zip:
            self._zip.close()
            self._zip = None

    def __enter__(self):
        return self

    def __exit__(self, *exc):
        self.close()

    def has(self, name: str) -> bool:
        return name.lstrip("/") in self.names

    def read_bytes(self, name: str) -> bytes:
        return self._zip.read(name.lstrip("/"))

    def xml(self, name: str):
        name = name.lstrip("/")
        if name not in self._cache:
            if name not in self.names:
                self._cache[name] = None
            else:
                try:
                    self._cache[name] = etree.fromstring(self._zip.read(name), _PARSER)
                except etree.XMLSyntaxError as e:
                    raise OOXMLError(f"XML解析エラー: {name}: {e}") from e
        return self._cache[name]

    def rels(self, part: str) -> list[Rel]:
        part = part.lstrip("/")
        if part in self._rels_cache:
            return self._rels_cache[part]
        d, b = posixpath.split(part)
        rels_name = posixpath.join(d, "_rels", b + ".rels") if part else "_rels/.rels"
        out: list[Rel] = []
        root = self.xml(rels_name)
        if root is not None:
            for r in root.findall(q("pr:Relationship")):
                mode = r.get("TargetMode")
                tgt = r.get("Target", "")
                if mode == "External":
                    out.append(Rel(r.get("Id"), r.get("Type"), tgt, True))
                else:
                    if tgt.startswith("/"):
                        full = tgt.lstrip("/")
                    else:
                        full = posixpath.normpath(posixpath.join(d, tgt))
                    out.append(Rel(r.get("Id"), r.get("Type"), full, False))
        self._rels_cache[part] = out
        return out

    def rel_target(self, part: str, rid: str) -> Rel | None:
        for r in self.rels(part):
            if r.rid == rid:
                return r
        return None

    def rels_of_type(self, part: str, rtype_key: str) -> list[Rel]:
        t = RT[rtype_key]
        return [r for r in self.rels(part) if r.rtype == t]

    def main_part(self) -> str:
        for r in self.rels(""):
            if r.rtype == RT["officeDocument"]:
                return r.target
        raise OOXMLError("メイン文書パートが見つかりません")


def detect_kind(path: str | Path) -> str:
    ext = Path(path).suffix.lower()
    if ext in (".pptx", ".pptm", ".potx"):
        return "pptx"
    if ext in (".docx", ".docm", ".dotx"):
        return "docx"
    if ext in (".xlsx", ".xlsm", ".xltx"):
        return "xlsx"
    return ""


def element_path(el) -> str:
    """要素の XPath(修正計画の安定 ID に使用)。"""
    return el.getroottree().getpath(el)
