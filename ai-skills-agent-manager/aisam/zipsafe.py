"""ZIPファイルの安全な解析。

ZIPを展開せずメモリ上で検査し、安全と判断したエントリだけを読み出す。
ディスクへ展開しないため、パストラバーサルによるファイル上書きは原理的に発生しない。
そのうえで、危険なエントリは「拒否」、注意が必要なものは「警告」として報告する。

検査項目:
- パストラバーサル (../、絶対パス、ドライブ文字、UNCパス、バックスラッシュ)
- シンボリックリンク (Unix属性)
- 暗号化エントリ
- 展開後サイズ・エントリ数・圧縮率の上限 (ZIP爆弾対策)
- 重複パス (大文字小文字違いを含む)
- 制御文字を含むファイル名
- OSが自動生成する不要ファイル (__MACOSX/、.DS_Store、Thumbs.db) の除外
- 入れ子ZIP・実行形式ファイルの警告
- 共通のトップレベルフォルダの検出 (例: my-skill/SKILL.md)
"""

from __future__ import annotations

import io
import posixpath
import stat
import zipfile
from dataclasses import dataclass, field


@dataclass
class Limits:
    max_zip_bytes: int = 50 * 1024 * 1024          # 入力ZIP自体の上限
    max_total_uncompressed: int = 200 * 1024 * 1024  # 展開後合計の上限
    max_file_uncompressed: int = 50 * 1024 * 1024    # 1ファイルの上限
    max_entries: int = 2000
    max_ratio: float = 200.0                          # 圧縮率の上限 (展開後/圧縮後)
    max_depth: int = 20
    max_path_len: int = 255


IGNORED_NAMES = {".DS_Store", "Thumbs.db", "desktop.ini"}
IGNORED_PREFIXES = ("__MACOSX/",)
EXECUTABLE_EXT = {".exe", ".dll", ".bat", ".cmd", ".com", ".scr", ".msi", ".ps1", ".vbs", ".jar", ".app"}
ARCHIVE_EXT = {".zip", ".7z", ".rar", ".tar", ".gz", ".tgz", ".bz2", ".xz"}


@dataclass
class Issue:
    level: str  # "error"(拒否) / "warning"(警告) / "info"
    code: str
    path: str
    message: str

    def to_dict(self):
        return {"level": self.level, "code": self.code, "path": self.path, "message": self.message}


@dataclass
class ZipReport:
    ok: bool = True
    files: dict = field(default_factory=dict)  # 正規化パス -> bytes
    issues: list = field(default_factory=list)
    stripped_root: str = ""
    entry_count: int = 0
    total_uncompressed: int = 0

    def to_dict(self):
        return {
            "ok": self.ok,
            "file_count": len(self.files),
            "entry_count": self.entry_count,
            "total_uncompressed": self.total_uncompressed,
            "stripped_root": self.stripped_root,
            "issues": [i.to_dict() for i in self.issues],
            "paths": sorted(self.files.keys()),
        }


class UnsafeZipError(Exception):
    def __init__(self, report: ZipReport):
        self.report = report
        msgs = [i.message for i in report.issues if i.level == "error"]
        super().__init__("; ".join(msgs[:5]) or "安全でないZIPです。")


def normalize_member_path(name: str):
    """ZIPエントリ名を検査し、(正規化パス, エラーメッセージ) を返す。"""
    if any(ord(c) < 32 or ord(c) == 127 for c in name):
        return None, "ファイル名に制御文字が含まれています。"
    if "\\" in name:
        return None, "バックスラッシュを含むパスは受け付けません(Windows形式のパス区切り)。"
    if name.startswith("/"):
        return None, "絶対パスは受け付けません。"
    if len(name) >= 2 and name[1] == ":":
        return None, "ドライブ文字付きのパスは受け付けません。"
    parts = name.split("/")
    if any(p == ".." for p in parts):
        return None, "親ディレクトリ参照(..)を含むパスは受け付けません。"
    norm = posixpath.normpath(name)
    if norm in (".", "") or norm.startswith("../") or norm == "..":
        return None, "空または不正なパスです。"
    return norm, None


def is_symlink(info: zipfile.ZipInfo) -> bool:
    mode = (info.external_attr >> 16) & 0xFFFF
    return info.create_system == 3 and stat.S_ISLNK(mode)


def analyze_zip(data: bytes, limits: Limits | None = None, strip_common_root: bool = True) -> ZipReport:
    """ZIPのバイト列を検査し、安全なファイルのみを返す。

    error が1件でもあれば report.ok は False となり、ファイルは返さない。
    """
    limits = limits or Limits()
    rep = ZipReport()

    def add(level, code, path, message):
        rep.issues.append(Issue(level, code, path, message))
        if level == "error":
            rep.ok = False

    if len(data) > limits.max_zip_bytes:
        add("error", "zip_too_large", "", f"ZIPファイルが上限({limits.max_zip_bytes:,}バイト)を超えています。")
        return rep
    try:
        zf = zipfile.ZipFile(io.BytesIO(data))
    except zipfile.BadZipFile:
        add("error", "bad_zip", "", "ZIPファイルとして読み込めません(破損しているか、ZIP形式ではありません)。")
        return rep
    except Exception as e:  # noqa: BLE001
        add("error", "bad_zip", "", f"ZIPファイルを開けません: {e}")
        return rep

    infos = zf.infolist()
    rep.entry_count = len(infos)
    if len(infos) > limits.max_entries:
        add("error", "too_many_entries", "", f"エントリ数({len(infos)})が上限({limits.max_entries})を超えています。")
        return rep

    seen_lower = {}
    selected = []
    total = 0
    for info in infos:
        raw = info.filename
        if info.flag_bits & 0x1:
            add("error", "encrypted", raw, "暗号化されたエントリは扱えません。")
            continue
        if is_symlink(info):
            add("error", "symlink", raw, "シンボリックリンクは受け付けません。")
            continue
        norm, err = normalize_member_path(raw.rstrip("/") if info.is_dir() else raw)
        if err:
            add("error", "unsafe_path", raw, err)
            continue
        if info.is_dir():
            continue
        if raw.startswith(IGNORED_PREFIXES) or posixpath.basename(norm) in IGNORED_NAMES:
            add("info", "ignored", raw, "OSが自動生成するファイルのため除外しました。")
            continue
        if len(norm) > limits.max_path_len:
            add("error", "path_too_long", raw, f"パスが長すぎます({len(norm)}文字)。")
            continue
        if norm.count("/") + 1 > limits.max_depth:
            add("error", "too_deep", raw, "フォルダ階層が深すぎます。")
            continue
        key = norm.lower()
        if key in seen_lower:
            if seen_lower[key] == norm:
                add("error", "duplicate", raw, "同じパスのエントリが重複しています。")
            else:
                add("error", "case_conflict", raw, f"大文字小文字だけが異なるパスがあります({seen_lower[key]})。")
            continue
        seen_lower[key] = norm
        if info.file_size > limits.max_file_uncompressed:
            add("error", "file_too_large", raw, f"展開後サイズ({info.file_size:,}バイト)が1ファイルの上限を超えています。")
            continue
        if info.compress_size > 0 and info.file_size / info.compress_size > limits.max_ratio and info.file_size > 1024 * 1024:
            add("error", "suspicious_ratio", raw, "圧縮率が極端に高く、ZIP爆弾の可能性があります。")
            continue
        total += info.file_size
        if total > limits.max_total_uncompressed:
            add("error", "total_too_large", raw, "展開後の合計サイズが上限を超えています。")
            break
        ext = posixpath.splitext(norm)[1].lower()
        if ext in EXECUTABLE_EXT:
            add("warning", "executable", norm, "実行形式のファイルです。内容を確認してから利用してください。")
        if ext in ARCHIVE_EXT:
            add("warning", "nested_archive", norm, "入れ子のアーカイブです。中身は検査していません。")
        selected.append((info, norm))

    rep.total_uncompressed = total
    if not rep.ok:
        return rep

    files = {}
    for info, norm in selected:
        # 宣言サイズを信用せず、上限+1バイトまでしか読まない
        with zf.open(info) as fh:
            content = fh.read(limits.max_file_uncompressed + 1)
        if len(content) > limits.max_file_uncompressed:
            add("error", "file_too_large", norm, "実際の展開後サイズが上限を超えています。")
            return rep
        files[norm] = content

    if strip_common_root and files:
        tops = {p.split("/", 1)[0] for p in files}
        if len(tops) == 1 and all("/" in p for p in files):
            root = tops.pop()
            rep.stripped_root = root
            files = {p.split("/", 1)[1]: c for p, c in files.items()}
    if not files:
        add("error", "empty", "", "取り込めるファイルがありません。")
    rep.files = files
    return rep


def build_zip(files: dict, root: str = "") -> bytes:
    """{パス: bytes} からZIPを生成する。root を指定するとその下に格納する。

    日時は固定値とし、同じ内容から同じZIPが生成される(再現性)。
    """
    buf = io.BytesIO()
    with zipfile.ZipFile(buf, "w", compression=zipfile.ZIP_DEFLATED) as zf:
        for path in sorted(files):
            norm, err = normalize_member_path(path)
            if err:
                raise ValueError(f"{path}: {err}")
            arc = f"{root}/{norm}" if root else norm
            info = zipfile.ZipInfo(arc, date_time=(2020, 1, 1, 0, 0, 0))
            info.compress_type = zipfile.ZIP_DEFLATED
            info.external_attr = (0o644 & 0xFFFF) << 16
            data = files[path]
            if isinstance(data, str):
                data = data.encode("utf-8")
            zf.writestr(info, data)
    return buf.getvalue()
