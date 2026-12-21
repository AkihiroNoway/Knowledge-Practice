"""言語アダプターの共通インターフェース。

新しい言語(例: Java)を追加するときは LanguageAdapter を継承し、
`run()` が docs/TRACE_FORMAT.md のトレース形式を返すように実装する。
画面側(static/js)はトレース形式だけに依存し、言語固有の処理を持たない。
"""

import hashlib


TRACE_SCHEMA = "pev-trace"
TRACE_VERSION = 1


class LanguageAdapter:
    id = "base"
    name = "base"
    available = False
    note = ""
    file_extension = ""

    def info(self):
        return {"id": self.id, "name": self.name, "available": self.available, "note": self.note,
                "file_extension": self.file_extension}

    def run(self, code, stdin, limits):  # pragma: no cover - インターフェース定義
        raise NotImplementedError

    @staticmethod
    def normalize(code):
        """登録済みコード照合用の正規化(改行コード・行末空白・末尾空行の差を無視)。"""
        lines = code.replace("\r\n", "\n").replace("\r", "\n").split("\n")
        return "\n".join(line.rstrip() for line in lines).strip("\n")

    @classmethod
    def fingerprint(cls, code):
        return hashlib.sha256(cls.normalize(code).encode("utf-8")).hexdigest()


def empty_trace(language, code, status, error, stdout=""):
    return {
        "schema": TRACE_SCHEMA, "version": TRACE_VERSION, "language": language, "source": code,
        "status": status, "error": error, "stdout": stdout, "steps": [], "meta": {"step_count": 0},
    }
