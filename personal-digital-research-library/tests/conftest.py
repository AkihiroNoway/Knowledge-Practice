import hashlib
import shutil
import sys
from pathlib import Path

import pytest

ROOT = Path(__file__).resolve().parent.parent
sys.path.insert(0, str(ROOT))

from pdrl.library import Library  # noqa: E402

SAMPLES = ROOT / "samples" / "pdf"


def sha(p: Path) -> str:
    return hashlib.sha256(p.read_bytes()).hexdigest()


@pytest.fixture
def books(tmp_path) -> Path:
    """サンプルPDFを一時フォルダへ複製した「利用者の蔵書フォルダ」。"""
    d = tmp_path / "books"
    d.mkdir()
    for f in SAMPLES.glob("*.pdf"):
        shutil.copy2(f, d / f.name)
    return d


@pytest.fixture
def lib(tmp_path):
    L = Library(tmp_path / "data")
    yield L
    L.close()


@pytest.fixture
def loaded(lib, books):
    f = lib.add_folder(str(books))
    r = lib.scan_folder(f["id"])
    assert r.added == 5, r.as_dict()
    return lib


def doc_by_file(lib, name):
    r = lib._one("SELECT * FROM documents WHERE file_name=?", (name,))
    assert r, name
    return r
