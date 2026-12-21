"""サンプル PDF(不備を仕込んだもの)での結合テスト: 検査 → 編集プラン → 適用 → 再検査。"""
import json
import shutil

import pymupdf
import pytest

from bsqi import ocr
from bsqi.analyze import sha256_file
from bsqi.config import Config
from bsqi.edit import Plan, apply_plan
from bsqi.pipeline import inspect_pdf
from bsqi.sample import generate

HAS_TESS = ocr.available()


@pytest.fixture(scope="module")
def sample(tmp_path_factory):
    d = tmp_path_factory.mktemp("bsqi")
    pdf = d / "book.pdf"
    generate(str(pdf))
    res = inspect_pdf(str(pdf), str(d / "out"), Config())
    return d, pdf, res


def find(res, category, page=None, severity=None):
    return [i for i in res["issues"] if i["category"] == category
            and (page is None or page in i["pages"]) and (severity is None or i["severity"] == severity)]


# 物理ページ番号(PDF ページ)と仕込んだ不備の対応は sample.py の構成から決まる
def test_reports_written(sample):
    d, _, _ = sample
    for f in ("report.html", "report.md", "issues.csv", "inspection.json", "pages/t0001.jpg", "pages/p0044.jpg"):
        assert (d / "out" / f).exists(), f
    html = (d / "out" / "report.html").read_text(encoding="utf-8")
    assert "/*__BSQI_DATA__*/" not in html


def test_structural_defects(sample):
    _, _, r = sample
    assert r["document"]["page_count"] == 44
    assert find(r, "duplicate", 14, "confirmed")
    assert find(r, "size", 22, "confirmed")
    assert find(r, "skew", 24, "confirmed")
    assert find(r, "resolution", 33, "confirmed")
    assert find(r, "ocr_none", 16, "confirmed")
    assert find(r, "ocr_low", 20, "review")
    assert find(r, "orientation", 38, "confirmed")
    assert find(r, "black", 27, "review")


def test_context_aware_blank_pages(sample):
    _, _, r = sample
    # 扉裏・章末の白紙は「参考」に留め、不備にしない
    for p in (2, 18, 31):
        assert find(r, "blank", p, "info"), p
        assert not find(r, "blank", p, "confirmed")


@pytest.mark.skipif(not HAS_TESS, reason="Tesseract が必要")
def test_pagenum_defects(sample):
    _, _, r = sample
    assert find(r, "missing", 25, "confirmed")       # p.20 の欠落
    assert find(r, "order", 29, "confirmed") and find(r, "order", 30, "confirmed")  # p.24/25 入れ替え
    assert find(r, "order", 5, "confirmed")          # p.35 の誤挿入
    assert not find(r, "missing", 39)                # 誤挿入分を欠落と二重計上しない
    assert find(r, "orientation", 35, "confirmed")   # 天地逆


@pytest.mark.skipif(not HAS_TESS, reason="Tesseract が必要")
def test_plan_apply_and_reinspect(sample, tmp_path):
    d, pdf, r = sample
    before = sha256_file(pdf)
    plan = Plan.identity(str(pdf))
    plan.apply_suggestions(r, {"confirmed"})
    plan.set_unify_size("majority")
    plan.save(str(tmp_path / "plan.json"))
    plan = Plan.load(str(tmp_path / "plan.json"))
    out = tmp_path / "fixed.pdf"
    h = apply_plan(plan, str(out), "test")
    assert sha256_file(pdf) == before and all(s["unchanged"] for s in h["sources"].values())
    assert h["summary"]["deleted"] == 1 and h["summary"]["rotated"] == 2
    assert (tmp_path / "fixed.history.md").exists() and (tmp_path / "bsqi_history.jsonl").exists()
    with pymupdf.open(out) as o:
        assert o.page_count == 43
        sizes = {(round(p.rect.width), round(p.rect.height)) for p in o}
        assert sizes == {(420, 595)}
    r2 = inspect_pdf(str(out), str(tmp_path / "out2"), Config())
    assert not find(r2, "duplicate") and not find(r2, "order") and not find(r2, "size")
    assert not find(r2, "orientation", severity="confirmed")
    assert find(r2, "missing", severity="confirmed")  # 欠落は再スキャンしない限り残る


def test_edit_operations(tmp_path):
    src = tmp_path / "a.pdf"
    doc = pymupdf.open()
    for i in range(5):
        doc.new_page(width=200, height=300).insert_text((20, 50), f"page{i + 1}")
    doc.save(src)
    extra = tmp_path / "rescan.pdf"
    d2 = pymupdf.open()
    d2.new_page(width=200, height=300).insert_text((20, 50), "rescan")
    d2.save(extra)
    plan = Plan.identity(str(src))
    plan.move(5, 1)
    plan.rotate(2, 90)
    plan.delete(3)
    plan.replace(3, str(extra), 1)
    plan.insert(4, str(extra), 1)
    out = tmp_path / "o.pdf"
    h = apply_plan(plan, str(out))
    with pymupdf.open(out) as o:
        texts = [p.get_text().strip() for p in o]
        assert texts == ["page5", "page1", "rescan", "page4", "rescan"]
        assert o[1].rotation == 90
    kinds = {c["type"] for c in h["changes"]}
    assert {"削除", "移動", "差し替え", "挿入", "回転"} <= kinds
    with pytest.raises(ValueError):
        apply_plan(plan, str(src))          # 原本への上書きは拒否
    data = json.loads((tmp_path / "o.history.json").read_text(encoding="utf-8"))
    assert data["output"]["pages"] == 5


def test_works_without_tesseract(tmp_path):
    pdf = tmp_path / "b.pdf"
    generate(str(pdf))
    cfg = Config(tesseract_cmd="no-such-tesseract-binary")
    r = inspect_pdf(str(pdf), str(tmp_path / "out"), cfg)
    assert r["tesseract"] is False
    assert find(r, "duplicate", 14, "confirmed")
    shutil.rmtree(tmp_path / "out")
