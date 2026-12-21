"""バックグラウンドジョブ (フォルダスキャン、OCR、再索引)。

1本のワーカースレッドで順番に処理する。PDF解析やOCRはCPU・I/O負荷が高いため、
並列化せず画面操作 (検索・編集) の応答性を優先する。
"""

from __future__ import annotations

import logging
import queue
import threading
from typing import Callable

from . import ocr as ocrmod

log = logging.getLogger(__name__)


class JobManager:
    def __init__(self, lib):
        self.lib = lib
        self.q: queue.Queue = queue.Queue()
        self._active = 0
        self._cv = threading.Condition()
        self.thread = threading.Thread(target=self._worker, name="pdrl-jobs", daemon=True)
        self.thread.start()

    @property
    def busy(self) -> bool:
        with self._cv:
            return self._active > 0 or not self.q.empty()

    def wait_idle(self, timeout: float = 120) -> bool:
        with self._cv:
            return self._cv.wait_for(lambda: self._active == 0 and self.q.empty(), timeout=timeout)

    def submit(self, kind: str, target: str, fn: Callable[[int], str]) -> int:
        job_id = self.lib.job_create(kind, target)
        with self._cv:
            self._active += 1
        self.q.put((job_id, fn))
        return job_id

    def _worker(self) -> None:
        while True:
            job_id, fn = self.q.get()
            try:
                self.lib.job_update(job_id, status="running")
                msg = fn(job_id)
                self.lib.job_update(job_id, status="done", message=(msg or "完了")[:2000])
            except Exception as e:
                log.exception("job %s failed", job_id)
                try:
                    self.lib.job_update(job_id, status="failed", message=f"{type(e).__name__}: {e}"[:2000])
                except Exception:
                    pass
            finally:
                with self._cv:
                    self._active -= 1
                    self._cv.notify_all()

    def _progress(self, job_id: int):
        def cb(i: int, n: int, label: str = ""):
            self.lib.job_update(job_id, progress=i, total=n, message=label[:200])
        return cb

    # ---- ジョブ種別
    def scan(self, folder_id: int | None = None) -> int:
        target = f"folder:{folder_id}" if folder_id else "all"

        def run(job_id: int) -> str:
            if folder_id:
                results = [self.lib.scan_folder(folder_id, self._progress(job_id))]
            else:
                results = self.lib.scan_all(self._progress(job_id))
            lines = [r.summary() for r in results]
            errs = [e for r in results for e in r.errors][:20]
            return " / ".join(lines) + ("\nエラー: " + "; ".join(errs) if errs else "")

        return self.submit("scan", target, run)

    def reindex(self, doc_id: int) -> int:
        def run(job_id: int) -> str:
            d = self.lib.reindex_document(doc_id)
            return f"再索引完了: {d['title']} ({d['text_pages']}/{d['page_count']} ページにテキスト)"

        return self.submit("reindex", f"doc:{doc_id}", run)

    def ocr(self, doc_id: int, language: str | None = None) -> int:
        d = self.lib.get_document(doc_id, detail=False)
        lang = language or self.lib.get_setting("ocr_language", "jpn+eng")

        def run(job_id: int) -> str:
            src = self.lib.resolve_file(doc_id, "original")
            try:
                out, texts, msg = ocrmod.run_ocr(
                    src, self.lib.paths.ocr_dir, f"doc{doc_id}-{d['sha256'][:12]}.pdf", lang,
                    progress=self._progress(job_id),
                )
            except Exception as e:
                self.lib.set_ocr_failed(doc_id, str(e))
                raise
            self.lib.apply_ocr_result(doc_id, out, texts, msg)
            nd = self.lib.get_document(doc_id, detail=False)
            return f"{msg}: {nd['text_pages']}/{nd['page_count']} ページでテキストを取得"

        return self.submit("ocr", f"doc:{doc_id}", run)
