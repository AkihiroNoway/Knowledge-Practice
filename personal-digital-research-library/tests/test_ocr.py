import pytest

from conftest import doc_by_file, sha
from pdrl import ocr
from pdrl.jobs import JobManager

caps = ocr.capabilities()
need_ocr = pytest.mark.skipif(not (caps["available"] and caps["japanese"]),
                              reason="Tesseract(jpn)/OCRmyPDF が未導入のため OCR 実行テストをスキップ")

SCAN = "スキャン資料_テキストなし_サンプル.pdf"


def test_capabilities_shape():
    for k in ("available", "mode", "ocrmypdf", "tesseract", "languages", "help"):
        assert k in caps


@need_ocr
def test_ocr_job_creates_derived_pdf_and_keeps_original(loaded, books):
    lib = loaded
    d = doc_by_file(lib, SCAN)
    orig = sha(books / SCAN)
    assert lib.search("気温")["total_pages"] == 0
    jm = JobManager(lib)
    jm.ocr(d["id"])
    assert jm.wait_idle(300)
    job = lib.list_jobs()[0]
    assert job["status"] == "done", job
    nd = lib.get_document(d["id"])
    assert nd["ocr_status"] == "ocr_done" and nd["text_pages"] == 1
    assert sha(books / SCAN) == orig  # 原本は変更されない
    if nd["ocr_path"]:
        assert lib.paths.ocr_dir.as_posix() in nd["ocr_path"].replace("\\", "/")
    assert lib.search("気温")["total_pages"] == 1
    assert lib.search("防寒具")["total_pages"] == 1
    # 再索引しても OCR 結果が保持される
    lib.reindex_document(d["id"])
    assert lib.search("気温")["total_pages"] == 1
    # 登録解除で派生ファイルのみ削除、原本は残る
    lib.delete_document(d["id"])
    assert (books / SCAN).exists()


def test_ocr_rejects_output_over_original(tmp_path, books):
    if not caps["available"]:
        pytest.skip("OCR未導入")
    with pytest.raises(RuntimeError):
        ocr.run_ocr(books / SCAN, books, SCAN)


def test_ocr_unknown_language(books, tmp_path):
    if not caps["available"] or not caps["languages"]:
        pytest.skip("OCR未導入")
    with pytest.raises(ocr.OcrUnavailable):
        ocr.run_ocr(books / SCAN, tmp_path, "x.pdf", language="zzz")
