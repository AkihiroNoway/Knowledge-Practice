import http.client
import json

import pytest

from conftest import doc_by_file
from pdrl.server import serve_in_thread


@pytest.fixture
def srv(loaded):
    httpd, app = serve_in_thread(loaded)
    yield httpd.server_address[1], app
    httpd.shutdown()
    httpd.server_close()


def call(port, method, path, body=None, headers=None, raw=None):
    c = http.client.HTTPConnection("127.0.0.1", port, timeout=30)
    h = {"Host": f"127.0.0.1:{port}"}
    if method not in ("GET", "HEAD"):
        h["X-PDRL-Request"] = "1"
    data = raw
    if body is not None:
        data = json.dumps(body).encode()
        h["Content-Type"] = "application/json"
    h.update(headers or {})
    c.request(method, path, body=data, headers=h)
    r = c.getresponse()
    payload = r.read()
    ctype = r.getheader("Content-Type", "")
    c.close()
    return r.status, (json.loads(payload) if "json" in ctype else payload), ctype


def test_status_and_static(srv):
    port, _ = srv
    s, d, _ = call(port, "GET", "/api/status")
    assert s == 200 and d["stats"]["documents"] == 5
    s, html, ctype = call(port, "GET", "/")
    assert s == 200 and b"Personal Digital Research Library" in html and "text/html" in ctype
    s, _, _ = call(port, "GET", "/static/../library.py")
    assert s == 404


def test_security_headers_and_csrf(srv):
    port, _ = srv
    s, d, _ = call(port, "POST", "/api/scan", body={}, headers={"X-PDRL-Request": ""})
    assert s == 403
    s, d, _ = call(port, "GET", "/api/status", headers={"Host": "evil.example:80"})
    assert s == 403


def test_document_crud_and_errors(srv, loaded):
    port, _ = srv
    did = doc_by_file(loaded, "物理学の考え方_サンプル.pdf")["id"]
    s, d, _ = call(port, "PUT", f"/api/documents/{did}", body={"pub_year": "abc"})
    assert s == 400 and "刊行年" in d["error"]
    s, d, _ = call(port, "PUT", f"/api/documents/{did}", body={"pub_year": 2021, "tags": ["物理"]})
    assert s == 200 and d["pub_year"] == 2021 and d["tags"] == ["物理"]
    s, d, _ = call(port, "PUT", f"/api/documents/{did}", raw=b"{broken", headers={"Content-Type": "application/json"})
    assert s == 400
    s, d, _ = call(port, "GET", "/api/documents/9999")
    assert s == 404
    s, d, _ = call(port, "GET", "/api/nothing")
    assert s == 404


def test_search_page_and_pdf(srv, loaded):
    port, _ = srv
    s, d, _ = call(port, "GET", "/api/search?q=%E4%BF%9D%E5%AD%98%E5%89%87")
    assert s == 200 and d["total_docs"] == 3
    g = d["groups"][0]
    s, pg, _ = call(port, "GET", f"/api/documents/{g['doc_id']}/pages/{g['pages'][0]['page_no']}?q=%E4%BF%9D%E5%AD%98%E5%89%87")
    assert s == 200 and any(hit for _, hit in pg["segments"])
    s, pdf, ctype = call(port, "GET", f"/api/documents/{g['doc_id']}/file")
    assert s == 200 and ctype == "application/pdf" and pdf.startswith(b"%PDF")
    s, d, _ = call(port, "GET", "/api/search?q=")
    assert s == 400


def test_quote_export_backup_endpoints(srv, loaded):
    port, app = srv
    did = doc_by_file(loaded, "物理学の考え方_サンプル.pdf")["id"]
    s, q, _ = call(port, "POST", "/api/quotes", body={"doc_id": did, "page_start": 1, "text": "保存則"})
    assert s == 200 and "p.1" in q["citation"]
    s, d, _ = call(port, "POST", "/api/quotes", body={"doc_id": did, "page_start": 99, "text": "x"})
    assert s == 400
    s, d, _ = call(port, "POST", "/api/export/context", body={"doc_ids": [did]})
    assert s == 200 and "[D" in d["markdown"]
    s, d, _ = call(port, "POST", "/api/export/context", body={})
    assert s == 400
    s, b, _ = call(port, "POST", "/api/backups", body={"note": "api"})
    assert s == 200
    s, z, ctype = call(port, "GET", f"/api/backups/{b['name']}")
    assert s == 200 and z[:2] == b"PK"
    s, d, _ = call(port, "GET", "/api/backups/..%2Flibrary.db")
    assert s in (400, 404)
    s, d, _ = call(port, "POST", "/api/backups/restore", body={"name": b["name"]})
    assert s == 200 and d["pre_restore_backup"]
    s, d, _ = call(port, "POST", "/api/backups/import", raw=b"junk")
    assert s == 400
    s, csv_bytes, ctype = call(port, "GET", "/api/export/catalog?format=csv")
    assert s == 200 and csv_bytes.startswith("\ufeff".encode())


def test_folder_scan_job(srv, tmp_path):
    port, app = srv
    s, d, _ = call(port, "POST", "/api/folders", body={"path": str(tmp_path / "nope")})
    assert s == 400
    empty = tmp_path / "empty"
    empty.mkdir()
    s, d, _ = call(port, "POST", "/api/folders", body={"path": str(empty)})
    assert s == 200 and d["job_id"]
    assert app.jobs.wait_idle(60)
    s, d, _ = call(port, "GET", "/api/jobs")
    assert d["items"][0]["status"] == "done"
