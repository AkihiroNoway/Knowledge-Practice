import hashlib
import io
import shutil
import sys
import zipfile
from pathlib import Path

import pytest

ROOT = Path(__file__).resolve().parent.parent
sys.path.insert(0, str(ROOT))
SAMPLES = ROOT / "samples"


@pytest.fixture
def samples(tmp_path):
    """サンプルを一時フォルダへコピー(原本サンプルを汚さない)。"""
    d = tmp_path / "samples"
    shutil.copytree(SAMPLES, d)
    return d


@pytest.fixture
def ruleset():
    from dqi.rules import default_rules_path, load_ruleset
    return load_ruleset(default_rules_path())


def sha(p: Path) -> str:
    return hashlib.sha256(Path(p).read_bytes()).hexdigest()


def rewrite_part(src: Path, dest: Path, part: str, fn):
    """ZIP 内の1パートを書き換えた複製を作る(テストデータ作成用)。"""
    zin = zipfile.ZipFile(src)
    buf = io.BytesIO()
    with zipfile.ZipFile(buf, "w", zipfile.ZIP_DEFLATED) as zout:
        for it in zin.infolist():
            data = zin.read(it.filename)
            if it.filename == part:
                data = fn(data)
            zout.writestr(it, data)
    dest.write_bytes(buf.getvalue())
    return dest


def ids(result, rule_id=None, method=None, status="open"):
    return [f for f in result.findings if (rule_id is None or f.rule_id == rule_id)
            and (method is None or f.method == method) and (status is None or f.status == status)]
