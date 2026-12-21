import sys
from pathlib import Path

import pytest

ROOT = Path(__file__).resolve().parent.parent
sys.path.insert(0, str(ROOT))
sys.path.insert(0, str(ROOT / "tests" / "fixtures"))

SAMPLE = ROOT / "samples" / "git_basics.md"


@pytest.fixture(scope="session")
def sample_deck():
    from mfactory.md_parser import parse_file
    return parse_file(SAMPLE)


@pytest.fixture(scope="session")
def built(tmp_path_factory, sample_deck):
    from mfactory.docx_builder import build_docx
    from mfactory.pptx_builder import build_pptx
    d = tmp_path_factory.mktemp("built")
    issues, smap = build_pptx(sample_deck, d / "s.pptx")
    build_docx(sample_deck, d / "s.docx")
    return dict(dir=d, pptx=d / "s.pptx", docx=d / "s.docx", issues=issues, smap=smap)


@pytest.fixture(scope="session")
def violations(tmp_path_factory):
    import make_violations
    d = tmp_path_factory.mktemp("viol")
    p = d / "violations.pptx"
    make_violations.build(p)
    return p
