"""業務ロジック層。HTTPサーバーとCLIの双方から利用する。

設計上の約束:
- 原本ファイルは読み取りのみ。削除・移動・上書きを行うコードは存在しない。
- 「資料の削除」はデータベース上の登録解除のみ (原本は残る)。
- DB操作は1本の接続を RLock で直列化する (個人用途のため十分な性能)。
  時間のかかるPDF解析はロックの外で行い、結果の書き込みだけをロック内で行う。
"""

from __future__ import annotations

import datetime as _dt
import logging
import os
import re
import sqlite3
import threading
import unicodedata
from dataclasses import dataclass, field
from pathlib import Path
from typing import Any, Callable, Iterable

from . import db as dbmod
from .config import OCR_STATUSES, READING_STATUSES, Paths
from .extractor import Extraction, extract_pdf, sha256_file
from .textutil import (
    count_hits,
    find_isbns,
    fts_phrase,
    guess_title_from_filename,
    like_escape,
    make_snippet,
    normalize_isbn,
    parse_query,
)

log = logging.getLogger(__name__)

ProgressFn = Callable[[int, int, str], None]


class ValidationError(ValueError):
    """入力値が不正。画面には message をそのまま表示する。"""


class NotFoundError(LookupError):
    pass


@dataclass
class ScanResult:
    folder: str = ""
    found: int = 0
    added: int = 0
    updated: int = 0
    moved: int = 0
    unchanged: int = 0
    missing: int = 0
    errors: list[str] = field(default_factory=list)

    def as_dict(self) -> dict:
        return self.__dict__.copy()

    def summary(self) -> str:
        s = (
            f"検出 {self.found} 件 / 新規 {self.added} / 更新 {self.updated} / 移動 {self.moved} / "
            f"変更なし {self.unchanged} / 所在不明 {self.missing}"
        )
        if self.errors:
            s += f" / エラー {len(self.errors)}"
        return s


def _now() -> str:
    return _dt.datetime.now().strftime("%Y-%m-%d %H:%M:%S")


def _rows(cur) -> list[dict]:
    return [dict(r) for r in cur.fetchall()]


_BAD_META_AUTHORS = re.compile(r"^(anonymous|unknown|author|user|admin(istrator)?|owner|不明)$", re.I)
_BAD_META_TITLES = re.compile(r"^(untitled|無題|document\d*|scan\d*|img\d*|microsoft word - .*)$", re.I)

DOC_FIELDS_EDITABLE = (
    "title", "author", "isbn", "publisher", "pub_year", "classification",
    "reading_status", "current_page", "started_on", "finished_on", "rating", "memo",
)

SORT_COLUMNS = {
    "title": "d.title COLLATE NOCASE",
    "author": "d.author COLLATE NOCASE",
    "pub_year": "d.pub_year",
    "created_at": "d.created_at",
    "updated_at": "d.updated_at",
    "page_count": "d.page_count",
    "reading_status": "d.reading_status",
    "classification": "d.classification COLLATE NOCASE",
}


class Library:
    def __init__(self, data_dir: Path | str):
        self.paths = Paths(Path(data_dir).expanduser().resolve()).ensure()
        if not dbmod.fts5_available():
            raise RuntimeError("このPythonのSQLiteはFTS5 (trigram) に対応していません。Python 3.10以降を使用してください。")
        self.lock = threading.RLock()
        self.conn = dbmod.connect(self.paths.db)
        dbmod.migrate(self.conn)
        self._recover_jobs()

    # ------------------------------------------------------------ 基盤
    def close(self) -> None:
        with self.lock:
            if self.conn is not None:
                self.conn.close()
                self.conn = None  # type: ignore[assignment]

    def reopen(self) -> None:
        with self.lock:
            self.conn = dbmod.connect(self.paths.db)
            dbmod.migrate(self.conn)

    def _q(self, sql: str, params: Iterable = ()) -> list[dict]:
        with self.lock:
            return _rows(self.conn.execute(sql, tuple(params)))

    def _one(self, sql: str, params: Iterable = ()) -> dict | None:
        with self.lock:
            r = self.conn.execute(sql, tuple(params)).fetchone()
            return dict(r) if r else None

    def _recover_jobs(self) -> None:
        with self.lock:
            self.conn.execute(
                "UPDATE jobs SET status='interrupted', message='アプリ終了により中断', finished_at=? "
                "WHERE status IN ('queued','running')",
                (_now(),),
            )
            self.conn.commit()

    def get_setting(self, key: str, default: str = "") -> str:
        r = self._one("SELECT value FROM settings WHERE key=?", (key,))
        return r["value"] if r else default

    def set_setting(self, key: str, value: str) -> None:
        with self.lock:
            self.conn.execute(
                "INSERT INTO settings(key,value) VALUES(?,?) ON CONFLICT(key) DO UPDATE SET value=excluded.value",
                (key, value),
            )
            self.conn.commit()

    # ------------------------------------------------------------ 統計
    def stats(self) -> dict:
        r = self._one(
            """SELECT COUNT(*) AS documents,
                      COALESCE(SUM(page_count),0) AS pages,
                      COALESCE(SUM(is_sample),0) AS samples,
                      COALESCE(SUM(CASE WHEN ocr_status IN ('none','partial') THEN 1 ELSE 0 END),0) AS need_ocr,
                      COALESCE(SUM(is_missing),0) AS missing,
                      COALESCE(SUM(CASE WHEN reading_status='reading' THEN 1 ELSE 0 END),0) AS reading,
                      COALESCE(SUM(CASE WHEN reading_status='done' THEN 1 ELSE 0 END),0) AS done
               FROM documents"""
        ) or {}
        r["quotes"] = self._one("SELECT COUNT(*) c FROM quotes")["c"]
        r["highlights"] = self._one("SELECT COUNT(*) c FROM highlights")["c"]
        r["tags"] = self._one("SELECT COUNT(*) c FROM tags")["c"]
        r["folders"] = self._one("SELECT COUNT(*) c FROM folders")["c"]
        return r

    # ------------------------------------------------------------ フォルダ
    def add_folder(self, path: str, recursive: bool = True, is_sample: bool = False) -> dict:
        if not path or not str(path).strip():
            raise ValidationError("フォルダのパスを入力してください。")
        p = Path(str(path).strip().strip('"')).expanduser()
        if not p.exists():
            raise ValidationError(f"フォルダが見つかりません: {p}")
        if not p.is_dir():
            raise ValidationError(f"フォルダではありません: {p}")
        p = p.resolve()
        if p == self.paths.data_dir or self.paths.data_dir in p.parents:
            raise ValidationError("アプリのデータフォルダは登録できません。")
        with self.lock:
            existing = self.conn.execute("SELECT * FROM folders WHERE path=?", (str(p),)).fetchone()
            if existing:
                raise ValidationError(f"既に登録済みのフォルダです: {p}")
            cur = self.conn.execute(
                "INSERT INTO folders(path, recursive, is_sample) VALUES(?,?,?)",
                (str(p), 1 if recursive else 0, 1 if is_sample else 0),
            )
            self.conn.commit()
            return self.get_folder(cur.lastrowid)

    def get_folder(self, folder_id: int) -> dict:
        r = self._one(
            """SELECT f.*, (SELECT COUNT(*) FROM documents d WHERE d.folder_id=f.id) AS doc_count
               FROM folders f WHERE f.id=?""",
            (folder_id,),
        )
        if not r:
            raise NotFoundError("フォルダが見つかりません。")
        r["exists"] = Path(r["path"]).is_dir()
        return r

    def list_folders(self) -> list[dict]:
        rows = self._q(
            """SELECT f.*, (SELECT COUNT(*) FROM documents d WHERE d.folder_id=f.id) AS doc_count
               FROM folders f ORDER BY f.is_sample, f.path"""
        )
        for r in rows:
            r["exists"] = Path(r["path"]).is_dir()
        return rows

    def remove_folder(self, folder_id: int, remove_documents: bool = False) -> dict:
        """フォルダの登録を解除する。原本ファイルには一切触れない。"""
        self.get_folder(folder_id)
        with self.lock:
            removed = 0
            if remove_documents:
                ids = [r[0] for r in self.conn.execute("SELECT id FROM documents WHERE folder_id=?", (folder_id,))]
                for i in ids:
                    self._delete_document_locked(i)
                removed = len(ids)
            self.conn.execute("DELETE FROM folders WHERE id=?", (folder_id,))
            self.conn.commit()
        return {"removed_documents": removed}

    @staticmethod
    def iter_pdfs(root: Path, recursive: bool = True) -> list[Path]:
        out: list[Path] = []
        if recursive:
            for dirpath, dirnames, filenames in os.walk(root, followlinks=False):
                dirnames[:] = sorted(d for d in dirnames if not d.startswith("."))
                for fn in sorted(filenames):
                    if fn.lower().endswith(".pdf") and not fn.startswith("."):
                        out.append(Path(dirpath) / fn)
        else:
            for fp in sorted(root.iterdir()):
                if fp.is_file() and fp.name.lower().endswith(".pdf") and not fp.name.startswith("."):
                    out.append(fp)
        return out

    def scan_folder(self, folder_id: int, progress: ProgressFn | None = None) -> ScanResult:
        folder = self.get_folder(folder_id)
        root = Path(folder["path"])
        res = ScanResult(folder=str(root))
        if not root.is_dir():
            res.errors.append(f"フォルダが見つかりません: {root}")
            return res
        files = self.iter_pdfs(root, bool(folder["recursive"]))
        res.found = len(files)
        seen: set[str] = set()
        for i, fp in enumerate(files, 1):
            if progress:
                progress(i, len(files), fp.name)
            try:
                key = str(fp.resolve())
                seen.add(key)
                outcome = self.register_file(fp, folder_id=folder_id, is_sample=bool(folder["is_sample"]))
                setattr(res, outcome, getattr(res, outcome) + 1)
            except Exception as e:  # 1ファイルの失敗で全体を止めない
                log.exception("scan error: %s", fp)
                res.errors.append(f"{fp.name}: {e}")
        with self.lock:
            rows = self.conn.execute(
                "SELECT id, file_path FROM documents WHERE folder_id=? AND is_missing=0", (folder_id,)
            ).fetchall()
            for r in rows:
                if r["file_path"] not in seen and not Path(r["file_path"]).exists():
                    self.conn.execute("UPDATE documents SET is_missing=1, updated_at=? WHERE id=?", (_now(), r["id"]))
                    res.missing += 1
            self.conn.execute("UPDATE folders SET last_scan=? WHERE id=?", (_now(), folder_id))
            self.conn.commit()
        return res

    def scan_all(self, progress: ProgressFn | None = None) -> list[ScanResult]:
        return [self.scan_folder(f["id"], progress) for f in self.list_folders()]

    # ------------------------------------------------------------ 登録・索引
    def register_file(self, path: Path, folder_id: int | None = None, is_sample: bool = False) -> str:
        """1ファイルを登録または更新する。戻り値は ScanResult の属性名。"""
        path = Path(path).resolve()
        st = path.stat()
        key = str(path)
        existing = self._one("SELECT * FROM documents WHERE file_path=?", (key,))
        if existing and existing["file_size"] == st.st_size and abs(existing["file_mtime"] - st.st_mtime) < 1e-6:
            if existing["is_missing"] or existing["folder_id"] != folder_id and folder_id is not None:
                with self.lock:
                    self.conn.execute(
                        "UPDATE documents SET is_missing=0, folder_id=COALESCE(?, folder_id) WHERE id=?",
                        (folder_id, existing["id"]),
                    )
                    self.conn.commit()
            return "unchanged"

        sha = sha256_file(path)
        if existing:
            if existing["sha256"] == sha:
                with self.lock:
                    self.conn.execute(
                        "UPDATE documents SET file_size=?, file_mtime=?, is_missing=0 WHERE id=?",
                        (st.st_size, st.st_mtime, existing["id"]),
                    )
                    self.conn.commit()
                return "unchanged"
            ex = extract_pdf(path)
            with self.lock:
                self.conn.execute(
                    """UPDATE documents SET file_size=?, file_mtime=?, sha256=?, is_missing=0,
                       ocr_path=NULL, ocr_message=NULL, updated_at=? WHERE id=?""",
                    (st.st_size, st.st_mtime, sha, _now(), existing["id"]),
                )
                self._store_extraction_locked(existing["id"], ex)
                self.conn.commit()
            return "updated"

        # 所在不明になっている同一内容の資料があれば「移動」とみなし、メモや引用を引き継ぐ
        # (同一スキャン中に移動先が先に見つかる場合もあるため、is_missing ではなく実在で判定する)
        moved = next(
            (r for r in self._q("SELECT * FROM documents WHERE sha256=? ORDER BY id", (sha,))
             if not Path(r["file_path"]).exists()),
            None,
        )
        if moved:
            with self.lock:
                self.conn.execute(
                    """UPDATE documents SET file_path=?, file_name=?, file_size=?, file_mtime=?, is_missing=0,
                       folder_id=COALESCE(?, folder_id), updated_at=? WHERE id=?""",
                    (key, path.name, st.st_size, st.st_mtime, folder_id, _now(), moved["id"]),
                )
                self.conn.commit()
            return "moved"

        ex = extract_pdf(path)
        author = "" if _BAD_META_AUTHORS.match(ex.meta_author or "") else ex.meta_author
        title = ex.meta_title if ex.meta_title and not _BAD_META_TITLES.match(ex.meta_title) else ""
        title = title or guess_title_from_filename(path.name)
        isbn = ""
        if ex.page_texts:
            probe = " ".join(ex.page_texts[:5] + ex.page_texts[-5:])
            found = find_isbns(probe)
            isbn = found[0] if found else ""
        with self.lock:
            cur = self.conn.execute(
                """INSERT INTO documents(file_path, file_name, file_size, file_mtime, sha256, title, author,
                       isbn, is_sample, folder_id)
                   VALUES(?,?,?,?,?,?,?,?,?,?)""",
                (key, path.name, st.st_size, st.st_mtime, sha, title[:500], author[:500], isbn,
                 1 if is_sample else 0, folder_id),
            )
            self._store_extraction_locked(cur.lastrowid, ex)
            self.conn.commit()
        return "added"

    def _store_extraction_locked(self, doc_id: int, ex: Extraction, ocr_done: bool = False) -> None:
        self.conn.execute("DELETE FROM pages WHERE doc_id=?", (doc_id,))
        self.conn.executemany(
            "INSERT INTO pages(doc_id, page_no, text) VALUES(?,?,?)",
            [(doc_id, i + 1, t) for i, t in enumerate(ex.page_texts)],
        )
        status = ex.ocr_status()
        if ocr_done:
            status = "ocr_done" if ex.text_pages > 0 else "ocr_failed"
        self.conn.execute(
            """UPDATE documents SET page_count=?, text_pages=?, text_chars=?, ocr_status=?,
                   ocr_message=CASE WHEN ?<>'' THEN ? ELSE ocr_message END, indexed_at=?
               WHERE id=?""",
            (ex.page_count, ex.text_pages, ex.text_chars, status, ex.error, ex.error, _now(), doc_id),
        )

    def reindex_document(self, doc_id: int) -> dict:
        d = self.get_document(doc_id, detail=False)
        if d["ocr_status"] == "ocr_done" and not d.get("ocr_path"):
            # Tesseract方式 (派生PDFなし) のOCR結果は原本から再抽出すると失われるため保持する
            return self.get_document(doc_id)
        src = Path(d["ocr_path"]) if d.get("ocr_path") and Path(d["ocr_path"]).exists() else Path(d["file_path"])
        if not src.exists():
            raise ValidationError("ファイルが見つかりません。フォルダを再スキャンしてください。")
        ex = extract_pdf(src)
        with self.lock:
            self._store_extraction_locked(doc_id, ex, ocr_done=src != Path(d["file_path"]))
            self.conn.commit()
        return self.get_document(doc_id)

    def apply_ocr_result(self, doc_id: int, ocr_pdf: Path | None, page_texts: list[str] | None, message: str) -> None:
        """OCR結果を反映する。ocr_pdf はデータフォルダ内の派生ファイル。原本は変更しない。"""
        if ocr_pdf is not None:
            ex = extract_pdf(ocr_pdf)
        else:
            ex = Extraction(page_texts=page_texts or [])
        with self.lock:
            self._store_extraction_locked(doc_id, ex, ocr_done=True)
            self.conn.execute(
                "UPDATE documents SET ocr_path=?, ocr_message=?, updated_at=? WHERE id=?",
                (str(ocr_pdf) if ocr_pdf else None, message, _now(), doc_id),
            )
            self.conn.commit()

    def set_ocr_failed(self, doc_id: int, message: str) -> None:
        with self.lock:
            self.conn.execute(
                "UPDATE documents SET ocr_status='ocr_failed', ocr_message=?, updated_at=? WHERE id=?",
                (message[:2000], _now(), doc_id),
            )
            self.conn.commit()

    # ------------------------------------------------------------ 資料
    def list_documents(
        self,
        q: str = "",
        tag: str = "",
        status: str = "",
        ocr: str = "",
        sample: str = "all",
        missing: str = "",
        sort: str = "title",
        order: str = "asc",
        limit: int = 200,
        offset: int = 0,
    ) -> dict:
        where, params = ["1=1"], []
        pq = parse_query(q)
        for term in pq.include:
            like = f"%{like_escape(term)}%"
            where.append(
                """(d.title LIKE ? ESCAPE '\\' OR d.author LIKE ? ESCAPE '\\' OR d.publisher LIKE ? ESCAPE '\\'
                    OR d.isbn LIKE ? ESCAPE '\\' OR d.classification LIKE ? ESCAPE '\\' OR d.memo LIKE ? ESCAPE '\\'
                    OR d.file_name LIKE ? ESCAPE '\\'
                    OR EXISTS (SELECT 1 FROM document_tags dt JOIN tags t ON t.id=dt.tag_id
                               WHERE dt.doc_id=d.id AND t.name LIKE ? ESCAPE '\\'))"""
            )
            params += [like] * 8
        for term in pq.exclude:
            like = f"%{like_escape(term)}%"
            where.append("NOT (d.title LIKE ? ESCAPE '\\' OR d.author LIKE ? ESCAPE '\\')")
            params += [like, like]
        if tag:
            where.append(
                "EXISTS (SELECT 1 FROM document_tags dt JOIN tags t ON t.id=dt.tag_id WHERE dt.doc_id=d.id AND t.name=?)"
            )
            params.append(tag)
        if status:
            if status not in READING_STATUSES:
                raise ValidationError("読書状況の値が不正です。")
            where.append("d.reading_status=?")
            params.append(status)
        if ocr:
            if ocr == "need":
                where.append("d.ocr_status IN ('none','partial','ocr_failed')")
            elif ocr in OCR_STATUSES:
                where.append("d.ocr_status=?")
                params.append(ocr)
            else:
                raise ValidationError("OCR状態の値が不正です。")
        if sample == "real":
            where.append("d.is_sample=0")
        elif sample == "sample":
            where.append("d.is_sample=1")
        if missing == "1":
            where.append("d.is_missing=1")
        col = SORT_COLUMNS.get(sort)
        if not col:
            raise ValidationError("並べ替え項目が不正です。")
        direction = "DESC" if str(order).lower() == "desc" else "ASC"
        limit = max(1, min(int(limit), 1000))
        offset = max(0, int(offset))
        wsql = " AND ".join(where)
        total = self._one(f"SELECT COUNT(*) c FROM documents d WHERE {wsql}", params)["c"]
        rows = self._q(
            f"""SELECT d.id, d.title, d.author, d.isbn, d.publisher, d.pub_year, d.classification,
                       d.reading_status, d.page_count, d.text_pages, d.ocr_status, d.is_sample, d.is_missing,
                       d.file_name, d.created_at, d.updated_at, d.rating, d.current_page,
                       (SELECT group_concat(t.name, '\x1f') FROM document_tags dt JOIN tags t ON t.id=dt.tag_id
                        WHERE dt.doc_id=d.id) AS tag_list,
                       (SELECT COUNT(*) FROM quotes q WHERE q.doc_id=d.id) AS quote_count,
                       (SELECT COUNT(*) FROM highlights h WHERE h.doc_id=d.id) AS highlight_count
                FROM documents d WHERE {wsql}
                ORDER BY {col} {direction}, d.id {direction} LIMIT ? OFFSET ?""",
            params + [limit, offset],
        )
        for r in rows:
            r["tags"] = sorted((r.pop("tag_list") or "").split("\x1f")) if r.get("tag_list") else []
        return {"total": total, "items": rows, "limit": limit, "offset": offset}

    def get_document(self, doc_id: int, detail: bool = True) -> dict:
        d = self._one("SELECT * FROM documents WHERE id=?", (doc_id,))
        if not d:
            raise NotFoundError("資料が見つかりません。")
        d["file_exists"] = Path(d["file_path"]).exists()
        d["has_ocr_file"] = bool(d.get("ocr_path")) and Path(d["ocr_path"]).exists()
        if detail:
            d["tags"] = [r["name"] for r in self._q(
                "SELECT t.name FROM document_tags dt JOIN tags t ON t.id=dt.tag_id WHERE dt.doc_id=? ORDER BY t.name",
                (doc_id,))]
            d["links"] = self.list_links(doc_id)
            d["highlight_count"] = self._one("SELECT COUNT(*) c FROM highlights WHERE doc_id=?", (doc_id,))["c"]
            d["quote_count"] = self._one("SELECT COUNT(*) c FROM quotes WHERE doc_id=?", (doc_id,))["c"]
            d["citation"] = self.citation(d)
            d["duplicates"] = self._q(
                "SELECT id, title, file_path FROM documents WHERE sha256=? AND id<>?", (d["sha256"], doc_id)
            )
        return d

    def update_document(self, doc_id: int, data: dict) -> dict:
        cur = self.get_document(doc_id, detail=False)
        vals = self._validate_document_fields(data, cur)
        if vals:
            sets = ", ".join(f"{k}=?" for k in vals) + ", updated_at=?"
            with self.lock:
                self.conn.execute(f"UPDATE documents SET {sets} WHERE id=?", list(vals.values()) + [_now(), doc_id])
                self.conn.commit()
        if "tags" in data:
            self.set_tags(doc_id, data["tags"])
        return self.get_document(doc_id)

    def _validate_document_fields(self, data: dict, cur: dict) -> dict:
        out: dict[str, Any] = {}
        limits = {"title": 500, "author": 500, "publisher": 200, "classification": 100, "memo": 200_000}
        for k in DOC_FIELDS_EDITABLE:
            if k not in data:
                continue
            v = data[k]
            if k in limits:
                v = "" if v is None else str(v)
                if k != "memo":
                    v = unicodedata.normalize("NFC", v).strip()
                if len(v) > limits[k]:
                    raise ValidationError(f"{_LABELS[k]}は{limits[k]}文字以内で入力してください。")
                if k == "title" and not v:
                    raise ValidationError("タイトルは必須です。")
            elif k == "isbn":
                v = "" if v in (None, "") else str(v).strip()
                if v:
                    n = normalize_isbn(v)
                    if not n:
                        raise ValidationError("ISBNが不正です (10桁または13桁、チェックディジットを確認してください)。")
                    v = n
            elif k == "pub_year":
                v = _opt_int(v, "刊行年")
                if v is not None and not (1000 <= v <= _dt.date.today().year + 1):
                    raise ValidationError("刊行年は1000〜翌年の範囲で入力してください。")
            elif k == "reading_status":
                if v not in READING_STATUSES:
                    raise ValidationError("読書状況の値が不正です。")
            elif k == "current_page":
                v = _opt_int(v, "読書中のページ")
                if v is not None and not (1 <= v <= max(1, cur.get("page_count") or 1)):
                    raise ValidationError(f"読書中のページは1〜{cur.get('page_count')}の範囲で入力してください。")
            elif k in ("started_on", "finished_on"):
                v = (v or "").strip() or None
                if v:
                    try:
                        _dt.date.fromisoformat(v)
                    except ValueError:
                        raise ValidationError("日付は YYYY-MM-DD 形式で入力してください。")
            elif k == "rating":
                v = _opt_int(v, "評価")
                if v is not None and not (1 <= v <= 5):
                    raise ValidationError("評価は1〜5で入力してください。")
            out[k] = v
        s, f = out.get("started_on", cur.get("started_on")), out.get("finished_on", cur.get("finished_on"))
        if s and f and f < s:
            raise ValidationError("読了日は開始日以降の日付を入力してください。")
        return out

    def delete_document(self, doc_id: int) -> None:
        """登録を解除する。原本ファイルは削除しない。OCR派生ファイルのみ削除する。"""
        self.get_document(doc_id, detail=False)
        with self.lock:
            self._delete_document_locked(doc_id)
            self.conn.commit()

    def _delete_document_locked(self, doc_id: int) -> None:
        r = self.conn.execute("SELECT ocr_path FROM documents WHERE id=?", (doc_id,)).fetchone()
        if r and r["ocr_path"]:
            p = Path(r["ocr_path"])
            # 安全策: データフォルダ内の派生ファイルに限って削除する
            if self.paths.ocr_dir in p.resolve().parents and p.exists():
                p.unlink()
        self.conn.execute("DELETE FROM documents WHERE id=?", (doc_id,))

    def get_page(self, doc_id: int, page_no: int, q: str = "") -> dict:
        d = self.get_document(doc_id, detail=False)
        if not (1 <= page_no <= max(1, d["page_count"])):
            raise ValidationError(f"ページ番号は1〜{d['page_count']}の範囲で指定してください。")
        r = self._one("SELECT text FROM pages WHERE doc_id=? AND page_no=?", (doc_id, page_no))
        text = r["text"] if r else ""
        from .textutil import highlight_segments
        terms = parse_query(q).include
        return {
            "doc_id": doc_id, "page_no": page_no, "page_count": d["page_count"], "text": text,
            "segments": highlight_segments(text, terms) if terms else [[text, False]],
            "chars": len(text),
        }

    def resolve_file(self, doc_id: int, variant: str = "original") -> Path:
        d = self.get_document(doc_id, detail=False)
        if variant == "ocr":
            if not d.get("ocr_path"):
                raise NotFoundError("OCR版のファイルはありません。")
            p = Path(d["ocr_path"])
        else:
            p = Path(d["file_path"])
        if not p.exists():
            raise NotFoundError("ファイルが見つかりません。移動または削除された可能性があります。")
        return p

    # ------------------------------------------------------------ タグ
    def set_tags(self, doc_id: int, names: list[str] | str) -> list[str]:
        if isinstance(names, str):
            names = re.split(r"[,、，\n]", names)
        clean: list[str] = []
        for n in names or []:
            n = unicodedata.normalize("NFKC", str(n)).strip().lstrip("#")
            if not n:
                continue
            if len(n) > 50:
                raise ValidationError("タグは50文字以内で入力してください。")
            if n.casefold() not in (c.casefold() for c in clean):
                clean.append(n)
        if len(clean) > 50:
            raise ValidationError("1資料あたりのタグは50個までです。")
        self.get_document(doc_id, detail=False)
        with self.lock:
            self.conn.execute("DELETE FROM document_tags WHERE doc_id=?", (doc_id,))
            for n in clean:
                self.conn.execute("INSERT OR IGNORE INTO tags(name) VALUES(?)", (n,))
                tid = self.conn.execute("SELECT id FROM tags WHERE name=?", (n,)).fetchone()[0]
                self.conn.execute("INSERT OR IGNORE INTO document_tags(doc_id, tag_id) VALUES(?,?)", (doc_id, tid))
            self.conn.commit()
        return clean

    def list_tags(self) -> list[dict]:
        return self._q(
            """SELECT t.id, t.name, COUNT(dt.doc_id) AS doc_count FROM tags t
               LEFT JOIN document_tags dt ON dt.tag_id=t.id GROUP BY t.id ORDER BY t.name COLLATE NOCASE"""
        )

    def rename_tag(self, tag_id: int, name: str) -> dict:
        name = unicodedata.normalize("NFKC", name or "").strip().lstrip("#")
        if not name or len(name) > 50:
            raise ValidationError("タグ名は1〜50文字で入力してください。")
        with self.lock:
            if not self.conn.execute("SELECT 1 FROM tags WHERE id=?", (tag_id,)).fetchone():
                raise NotFoundError("タグが見つかりません。")
            other = self.conn.execute("SELECT id FROM tags WHERE name=? AND id<>?", (name, tag_id)).fetchone()
            if other:  # 既存タグへ統合
                self.conn.execute(
                    "INSERT OR IGNORE INTO document_tags(doc_id, tag_id) SELECT doc_id, ? FROM document_tags WHERE tag_id=?",
                    (other[0], tag_id),
                )
                self.conn.execute("DELETE FROM tags WHERE id=?", (tag_id,))
                tag_id = other[0]
            else:
                self.conn.execute("UPDATE tags SET name=? WHERE id=?", (name, tag_id))
            self.conn.commit()
        return {"id": tag_id, "name": name}

    def delete_tag(self, tag_id: int) -> None:
        with self.lock:
            self.conn.execute("DELETE FROM tags WHERE id=?", (tag_id,))
            self.conn.commit()

    # ------------------------------------------------------------ 関連リンク
    def list_links(self, doc_id: int) -> list[dict]:
        out = self._q(
            """SELECT l.*, d.title AS target_title, 'out' AS direction FROM links l
               LEFT JOIN documents d ON d.id=l.target_doc WHERE l.doc_id=? ORDER BY l.id""",
            (doc_id,),
        )
        back = self._q(
            """SELECT l.*, d.title AS source_title, 'in' AS direction FROM links l
               JOIN documents d ON d.id=l.doc_id WHERE l.target_doc=? ORDER BY l.id""",
            (doc_id,),
        )
        return out + back

    def add_link(self, doc_id: int, target_doc: int | None = None, url: str = "", label: str = "", note: str = "") -> dict:
        self.get_document(doc_id, detail=False)
        url = (url or "").strip()
        tdoc = _opt_int(target_doc, "関連資料")
        if tdoc is None and not url:
            raise ValidationError("関連資料かURL/パスのどちらかを指定してください。")
        if tdoc is not None:
            if tdoc == doc_id:
                raise ValidationError("自分自身へのリンクは作成できません。")
            self.get_document(tdoc, detail=False)
        if url and not re.match(r"^(https?://|file:|[A-Za-z]:\\|/|\\\\|doi:)", url):
            raise ValidationError("URLは http(s)://、doi:、またはファイルパスで入力してください。")
        if len(url) > 2000 or len(label) > 200 or len(note) > 2000:
            raise ValidationError("入力が長すぎます。")
        with self.lock:
            cur = self.conn.execute(
                "INSERT INTO links(doc_id, target_doc, url, label, note) VALUES(?,?,?,?,?)",
                (doc_id, tdoc, url, label.strip(), note.strip()),
            )
            self.conn.commit()
            return dict(self.conn.execute("SELECT * FROM links WHERE id=?", (cur.lastrowid,)).fetchone())

    def delete_link(self, link_id: int) -> None:
        with self.lock:
            n = self.conn.execute("DELETE FROM links WHERE id=?", (link_id,)).rowcount
            self.conn.commit()
        if not n:
            raise NotFoundError("リンクが見つかりません。")

    # ------------------------------------------------------------ 重要箇所・引用
    def _check_page(self, doc_id: int, page: Any, label: str = "ページ") -> int:
        d = self.get_document(doc_id, detail=False)
        p = _opt_int(page, label)
        if p is None:
            raise ValidationError(f"{label}を入力してください。")
        if not (1 <= p <= max(1, d["page_count"])):
            raise ValidationError(f"{label}は1〜{d['page_count']}の範囲で入力してください。")
        return p

    def list_highlights(self, doc_id: int | None = None, q: str = "", include_sample: bool = True) -> list[dict]:
        where, params = ["1=1"], []
        if doc_id:
            where.append("h.doc_id=?")
            params.append(doc_id)
        for t in parse_query(q).include:
            where.append("(h.text LIKE ? ESCAPE '\\' OR h.note LIKE ? ESCAPE '\\')")
            params += [f"%{like_escape(t)}%"] * 2
        if not include_sample:
            where.append("d.is_sample=0")
        return self._q(
            f"""SELECT h.*, d.title, d.author FROM highlights h JOIN documents d ON d.id=h.doc_id
                WHERE {' AND '.join(where)} ORDER BY d.title, h.page_no, h.id""",
            params,
        )

    def add_highlight(self, doc_id: int, page_no: Any, text: str, note: str = "", importance: Any = 2) -> dict:
        p = self._check_page(doc_id, page_no)
        text, note = (text or "").strip(), (note or "").strip()
        if not text:
            raise ValidationError("重要箇所の本文を入力してください。")
        if len(text) > 10000 or len(note) > 10000:
            raise ValidationError("10000文字以内で入力してください。")
        imp = _opt_int(importance, "重要度") or 2
        if imp not in (1, 2, 3):
            raise ValidationError("重要度は1〜3で指定してください。")
        with self.lock:
            cur = self.conn.execute(
                "INSERT INTO highlights(doc_id, page_no, text, note, importance) VALUES(?,?,?,?,?)",
                (doc_id, p, text, note, imp),
            )
            self.conn.commit()
            return dict(self.conn.execute("SELECT * FROM highlights WHERE id=?", (cur.lastrowid,)).fetchone())

    def update_highlight(self, hid: int, data: dict) -> dict:
        h = self._one("SELECT * FROM highlights WHERE id=?", (hid,))
        if not h:
            raise NotFoundError("重要箇所が見つかりません。")
        page = self._check_page(h["doc_id"], data.get("page_no", h["page_no"]))
        text = str(data.get("text", h["text"])).strip()
        note = str(data.get("note", h["note"])).strip()
        imp = _opt_int(data.get("importance", h["importance"]), "重要度")
        if not text:
            raise ValidationError("重要箇所の本文を入力してください。")
        if imp not in (1, 2, 3):
            raise ValidationError("重要度は1〜3で指定してください。")
        with self.lock:
            self.conn.execute(
                "UPDATE highlights SET page_no=?, text=?, note=?, importance=?, updated_at=? WHERE id=?",
                (page, text, note, imp, _now(), hid),
            )
            self.conn.commit()
        return self._one("SELECT * FROM highlights WHERE id=?", (hid,))

    def delete_highlight(self, hid: int) -> None:
        with self.lock:
            n = self.conn.execute("DELETE FROM highlights WHERE id=?", (hid,)).rowcount
            self.conn.commit()
        if not n:
            raise NotFoundError("重要箇所が見つかりません。")

    def list_quotes(self, doc_id: int | None = None, q: str = "", topic: str = "", include_sample: bool = True) -> list[dict]:
        where, params = ["1=1"], []
        if doc_id:
            where.append("q.doc_id=?")
            params.append(doc_id)
        if topic:
            where.append("q.topic=?")
            params.append(topic)
        for t in parse_query(q).include:
            where.append("(q.text LIKE ? ESCAPE '\\' OR q.comment LIKE ? ESCAPE '\\' OR d.title LIKE ? ESCAPE '\\')")
            params += [f"%{like_escape(t)}%"] * 3
        if not include_sample:
            where.append("d.is_sample=0")
        rows = self._q(
            f"""SELECT q.*, d.title, d.author, d.publisher, d.pub_year, d.isbn, d.is_sample
                FROM quotes q JOIN documents d ON d.id=q.doc_id
                WHERE {' AND '.join(where)} ORDER BY q.topic, d.title, q.page_start, q.id""",
            params,
        )
        for r in rows:
            r["citation"] = self.citation(r, r["page_start"], r["page_end"])
        return rows

    def quote_topics(self) -> list[str]:
        return [r["topic"] for r in self._q("SELECT DISTINCT topic FROM quotes WHERE topic<>'' ORDER BY topic")]

    def add_quote(self, doc_id: int, page_start: Any, text: str, page_end: Any = None, comment: str = "", topic: str = "") -> dict:
        ps = self._check_page(doc_id, page_start, "開始ページ")
        pe = None
        if page_end not in (None, ""):
            pe = self._check_page(doc_id, page_end, "終了ページ")
            if pe < ps:
                raise ValidationError("終了ページは開始ページ以降を指定してください。")
            if pe == ps:
                pe = None
        text = (text or "").strip()
        if not text:
            raise ValidationError("引用文を入力してください。")
        if len(text) > 20000 or len(comment or "") > 10000 or len(topic or "") > 100:
            raise ValidationError("入力が長すぎます。")
        with self.lock:
            cur = self.conn.execute(
                "INSERT INTO quotes(doc_id, page_start, page_end, text, comment, topic) VALUES(?,?,?,?,?,?)",
                (doc_id, ps, pe, text, (comment or "").strip(), (topic or "").strip()),
            )
            self.conn.commit()
            qid = cur.lastrowid
        return self.get_quote(qid)

    def get_quote(self, qid: int) -> dict:
        rows = [r for r in self._q("SELECT id FROM quotes WHERE id=?", (qid,))]
        if not rows:
            raise NotFoundError("引用が見つかりません。")
        r = self._one(
            """SELECT q.*, d.title, d.author, d.publisher, d.pub_year, d.isbn FROM quotes q
               JOIN documents d ON d.id=q.doc_id WHERE q.id=?""",
            (qid,),
        )
        r["citation"] = self.citation(r, r["page_start"], r["page_end"])
        return r

    def update_quote(self, qid: int, data: dict) -> dict:
        cur = self.get_quote(qid)
        ps = self._check_page(cur["doc_id"], data.get("page_start", cur["page_start"]), "開始ページ")
        pe_raw = data.get("page_end", cur["page_end"])
        pe = None
        if pe_raw not in (None, ""):
            pe = self._check_page(cur["doc_id"], pe_raw, "終了ページ")
            if pe < ps:
                raise ValidationError("終了ページは開始ページ以降を指定してください。")
            if pe == ps:
                pe = None
        text = str(data.get("text", cur["text"])).strip()
        if not text:
            raise ValidationError("引用文を入力してください。")
        with self.lock:
            self.conn.execute(
                "UPDATE quotes SET page_start=?, page_end=?, text=?, comment=?, topic=?, updated_at=? WHERE id=?",
                (ps, pe, text, str(data.get("comment", cur["comment"])).strip(),
                 str(data.get("topic", cur["topic"])).strip(), _now(), qid),
            )
            self.conn.commit()
        return self.get_quote(qid)

    def delete_quote(self, qid: int) -> None:
        with self.lock:
            n = self.conn.execute("DELETE FROM quotes WHERE id=?", (qid,)).rowcount
            self.conn.commit()
        if not n:
            raise NotFoundError("引用が見つかりません。")

    @staticmethod
    def citation(d: dict, page_start: int | None = None, page_end: int | None = None) -> str:
        """日本語文献の一般的な形式: 著者『書名』出版社, 刊行年, p.xx。"""
        parts = []
        author = (d.get("author") or "").strip()
        title = (d.get("title") or "").strip() or "(書名未設定)"
        head = f"{author}『{title}』" if author else f"『{title}』"
        parts.append(head)
        tail = []
        if d.get("publisher"):
            tail.append(d["publisher"])
        if d.get("pub_year"):
            tail.append(f"{d['pub_year']}年")
        if page_start:
            tail.append(f"pp.{page_start}-{page_end}" if page_end and page_end != page_start else f"p.{page_start}")
        s = head + ("、" + "、".join(tail) if tail else "")
        if d.get("isbn"):
            s += f" (ISBN {d['isbn']})"
        return s

    # ------------------------------------------------------------ 全文検索
    def search(
        self,
        q: str,
        doc_ids: list[int] | None = None,
        tag: str = "",
        sample: str = "all",
        group: bool = True,
        limit: int = 50,
        offset: int = 0,
        per_doc: int = 20,
        max_rows: int = 20000,
    ) -> dict:
        """複数資料を横断してページ単位で全文検索する。

        3文字以上の語は FTS5 trigram 索引で絞り込み、3文字未満の語は LIKE で照合する。
        結果はヒット数の多い順。group=True なら資料ごとにまとめる。
        """
        pq = parse_query(q)
        if pq.empty:
            raise ValidationError("検索語を入力してください。")
        if any(len(t) > 200 for t in pq.include + pq.exclude):
            raise ValidationError("検索語が長すぎます (200文字まで)。")
        long_terms = [t for t in pq.include if len(t) >= 3]
        short_terms = [t for t in pq.include if len(t) < 3]
        where, params = [], []
        if long_terms:
            where.append("p.rowid IN (SELECT rowid FROM pages_fts WHERE pages_fts MATCH ?)")
            params.append(" AND ".join(fts_phrase(t) for t in long_terms))
        for t in short_terms:
            where.append("p.text LIKE ? ESCAPE '\\'")
            params.append(f"%{like_escape(t)}%")
        for t in pq.exclude:
            where.append("p.text NOT LIKE ? ESCAPE '\\'")
            params.append(f"%{like_escape(t)}%")
        if doc_ids:
            where.append(f"p.doc_id IN ({','.join('?' * len(doc_ids))})")
            params += [int(i) for i in doc_ids]
        if tag:
            where.append(
                "EXISTS (SELECT 1 FROM document_tags dt JOIN tags t ON t.id=dt.tag_id WHERE dt.doc_id=p.doc_id AND t.name=?)"
            )
            params.append(tag)
        if sample == "real":
            where.append("d.is_sample=0")
        elif sample == "sample":
            where.append("d.is_sample=1")
        sql = f"""SELECT p.doc_id, p.page_no, p.text, d.title, d.author, d.publisher, d.pub_year,
                         d.is_sample, d.page_count, d.ocr_status
                  FROM pages p JOIN documents d ON d.id=p.doc_id
                  WHERE {' AND '.join(where)} LIMIT ?"""
        try:
            rows = self._q(sql, params + [max_rows + 1])
        except sqlite3.OperationalError as e:
            raise ValidationError(f"検索語を解釈できません: {e}")
        truncated = len(rows) > max_rows
        rows = rows[:max_rows]
        terms = pq.include
        hits = []
        for r in rows:
            r["hits"] = count_hits(r["text"], terms)
            hits.append(r)
        limit = max(1, min(int(limit), 500))
        offset = max(0, int(offset))
        total_pages = len(hits)
        if group:
            groups: dict[int, dict] = {}
            for r in hits:
                g = groups.setdefault(r["doc_id"], {
                    "doc_id": r["doc_id"], "title": r["title"], "author": r["author"],
                    "publisher": r["publisher"], "pub_year": r["pub_year"], "is_sample": r["is_sample"],
                    "page_count": r["page_count"], "hit_pages": 0, "hits": 0, "pages": [],
                })
                g["hit_pages"] += 1
                g["hits"] += r["hits"]
                g["pages"].append(r)
            ordered = sorted(groups.values(), key=lambda g: (-g["hits"], g["title"]))
            page_slice = ordered[offset: offset + limit]
            for g in page_slice:
                g["pages"].sort(key=lambda r: r["page_no"])
                g["pages_truncated"] = len(g["pages"]) > per_doc
                g["pages"] = [
                    {"page_no": r["page_no"], "hits": r["hits"], "snippet": make_snippet(r["text"], terms)}
                    for r in g["pages"][:per_doc]
                ]
            return {
                "query": q, "terms": terms, "exclude": pq.exclude, "total_pages": total_pages,
                "total_docs": len(ordered), "truncated": truncated, "groups": page_slice,
                "limit": limit, "offset": offset,
                "index_mode": "fts5+like" if long_terms and short_terms else ("fts5" if long_terms else "like"),
            }
        hits.sort(key=lambda r: (-r["hits"], r["title"], r["page_no"]))
        items = [
            {"doc_id": r["doc_id"], "title": r["title"], "author": r["author"], "page_no": r["page_no"],
             "hits": r["hits"], "is_sample": r["is_sample"], "snippet": make_snippet(r["text"], terms)}
            for r in hits[offset: offset + limit]
        ]
        return {"query": q, "terms": terms, "exclude": pq.exclude, "total_pages": total_pages,
                "total_docs": len({r["doc_id"] for r in hits}), "truncated": truncated, "items": items,
                "limit": limit, "offset": offset}

    # ------------------------------------------------------------ 重複検出
    def find_duplicates(self) -> dict:
        exact = []
        for g in self._q(
            "SELECT sha256, COUNT(*) c FROM documents GROUP BY sha256 HAVING c>1 ORDER BY c DESC"
        ):
            docs = self._q(
                "SELECT id, title, file_path, file_size, page_count, is_sample, is_missing FROM documents WHERE sha256=? ORDER BY id",
                (g["sha256"],),
            )
            exact.append({"reason": "ファイル内容が完全一致 (SHA-256)", "key": g["sha256"][:12], "documents": docs})
        cand = []
        seen_pairs: set[tuple] = set()

        def add(reason: str, key: str, docs: list[dict]):
            shas = {d["sha256"] for d in docs}
            if len(shas) < 2:
                return
            ids = tuple(sorted(d["id"] for d in docs))
            if ids in seen_pairs:
                return
            seen_pairs.add(ids)
            cand.append({"reason": reason, "key": key, "documents": docs})

        for g in self._q("SELECT isbn FROM documents WHERE isbn<>'' GROUP BY isbn HAVING COUNT(*)>1"):
            add("ISBNが一致 (版違い・再スキャンの可能性)", g["isbn"], self._q(
                "SELECT id, title, file_path, file_size, page_count, sha256, is_sample, is_missing FROM documents WHERE isbn=? ORDER BY id",
                (g["isbn"],)))
        all_docs = self._q("SELECT id, title, file_path, file_size, page_count, sha256, is_sample, is_missing FROM documents")
        by_title: dict[str, list[dict]] = {}
        for d in all_docs:
            k = _title_key(d["title"])
            if len(k) >= 2:
                by_title.setdefault(k, []).append(d)
        for k, docs in by_title.items():
            if len(docs) > 1:
                add("タイトルが一致 (表記揺れを正規化して比較)", k, docs)
        for d in exact:
            for x in d["documents"]:
                x.pop("sha256", None)
        for c in cand:
            for x in c["documents"]:
                x.pop("sha256", None)
        return {"exact": exact, "candidates": cand}

    # ------------------------------------------------------------ サンプル
    def remove_samples(self) -> int:
        with self.lock:
            ids = [r[0] for r in self.conn.execute("SELECT id FROM documents WHERE is_sample=1")]
            for i in ids:
                self._delete_document_locked(i)
            self.conn.execute("DELETE FROM folders WHERE is_sample=1")
            self.conn.execute("DELETE FROM tags WHERE id NOT IN (SELECT tag_id FROM document_tags)")
            self.conn.commit()
        return len(ids)

    # ------------------------------------------------------------ ジョブ記録
    def job_create(self, kind: str, target: str) -> int:
        with self.lock:
            cur = self.conn.execute("INSERT INTO jobs(kind, target) VALUES(?,?)", (kind, target))
            self.conn.commit()
            return cur.lastrowid

    def job_update(self, job_id: int, **kw) -> None:
        if not kw:
            return
        if kw.get("status") in ("done", "failed"):
            kw["finished_at"] = _now()
        sets = ", ".join(f"{k}=?" for k in kw)
        with self.lock:
            self.conn.execute(f"UPDATE jobs SET {sets} WHERE id=?", list(kw.values()) + [job_id])
            self.conn.commit()

    def list_jobs(self, limit: int = 30) -> list[dict]:
        return self._q("SELECT * FROM jobs ORDER BY id DESC LIMIT ?", (limit,))


_LABELS = {"title": "タイトル", "author": "著者", "publisher": "出版社", "classification": "分類", "memo": "読書メモ"}


def _opt_int(v: Any, label: str) -> int | None:
    if v is None or (isinstance(v, str) and not v.strip()):
        return None
    try:
        if isinstance(v, bool):
            raise ValueError
        if isinstance(v, float) and not v.is_integer():
            raise ValueError
        return int(str(v).strip()) if not isinstance(v, (int, float)) else int(v)
    except (TypeError, ValueError):
        raise ValidationError(f"{label}は整数で入力してください。")


def _title_key(title: str) -> str:
    t = unicodedata.normalize("NFKC", title or "").casefold()
    t = re.sub(r"[\s\-_・:：,.、。()（）\[\]【】「」『』〈〉<>!?！？~〜]+", "", t)
    return t
