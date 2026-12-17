import json
import threading
import urllib.error
import urllib.request
from pathlib import Path

import pytest

from conftest import SAMPLES
from dqi.server import make_server


@pytest.fixture
def server(tmp_path):
    def start(data):
        srv = make_server("127.0.0.1", 0, data)
        t = threading.Thread(target=srv.serve_forever, daemon=True)
        t.start()
        return srv, f"http://127.0.0.1:{srv.server_address[1]}"
    servers = []

    def factory(data=tmp_path / "data"):
        s, base = start(data)
        servers.append(s)
        return s, base
    yield factory
    for s in servers:
        s.shutdown()
        s.server_close()


def req(base, path, method="GET", data=None, headers=None):
    r = urllib.request.Request(base + path, data=data, method=method, headers=headers or {})
    try:
        with urllib.request.urlopen(r, timeout=120) as resp:
            body = resp.read()
            ct = resp.headers.get("Content-Type", "")
            return resp.status, (json.loads(body) if "json" in ct else body), resp.headers
    except urllib.error.HTTPError as e:
        return e.code, json.loads(e.read()), e.headers


def test_end_to_end(server):
    srv, base = server()
    st, info, _ = req(base, "/api/info")
    assert st == 200 and info["app"] == "Document Quality Inspector"
    st, page, _ = req(base, "/")
    assert st == 200 and "Document Quality Inspector".encode() in page
    body = (SAMPLES / "SAMPLE_bad_slides.pptx").read_bytes()
    st, res, _ = req(base, "/api/inspect?name=%E6%95%99%E6%9D%90.pptx&visual=0", "POST", body)
    assert st == 200 and res["file_name"] == "教材.pptx" and res["is_sample"] is False
    rid = res["id"]
    st, lst, _ = req(base, "/api/results")
    assert [x["id"] for x in lst] == [rid]
    for fmt in ("md", "html", "xlsx", "json"):
        st, b, h = req(base, f"/api/results/{rid}/report/{fmt}")
        assert st == 200 and "attachment" in h.get("Content-Disposition", "")
    st, plan, _ = req(base, f"/api/results/{rid}/fix/preview", "POST", b"{}")
    assert plan["count"] > 0
    ids = [a["id"] for a in plan["actions"]][:3]
    st, err, _ = req(base, f"/api/results/{rid}/fix/apply", "POST", json.dumps({"ids": ids}).encode())
    assert st == 400 and "承認" in err["error"]
    st, fx, _ = req(base, f"/api/results/{rid}/fix/apply", "POST", json.dumps({"ids": ids, "approved": True}).encode())
    assert st == 200 and fx["applied_count"] == 3
    st, b, _ = req(base, f"/api/results/{rid}/fixed/{urllib.request.quote(fx['output_name'])}")
    assert st == 200 and b[:2] == b"PK"
    # 再起動後も履歴・修正版が残る
    srv.shutdown()
    srv.server_close()
    _, base2 = server(Path(srv.RequestHandlerClass.storage.root))
    st, r2, _ = req(base2, f"/api/results/{rid}")
    assert st == 200 and r2["meta"]["fixed"][0]["output_name"] == fx["output_name"]


def test_sample_and_rules_api(server):
    _, base = server()
    st, samples, _ = req(base, "/api/samples")
    assert {s["name"] for s in samples} >= {"SAMPLE_bad_slides.pptx", "SAMPLE_good_text.docx"}
    st, res, _ = req(base, "/api/samples/SAMPLE_good_text.docx/inspect?visual=0", "POST")
    assert res["is_sample"] is True
    st, r, _ = req(base, "/api/samples/..%2Fsecret/inspect", "POST")
    assert st in (404, 400)
    st, v, _ = req(base, "/api/rulesets/validate", "POST", b"rules: [")
    assert v["valid"] is False
    text = req(base, "/api/rulesets/default")[1]["text"].encode()
    st, saved, _ = req(base, "/api/rulesets/mine", "PUT", text)
    assert st == 200 and saved["rules"] > 40
    st, e, _ = req(base, "/api/rulesets/default", "PUT", text)
    assert st == 400
    st, e, _ = req(base, "/api/rulesets/bad", "PUT", b"rules: [")
    assert st == 422


def test_guards_and_errors(server):
    _, base = server()
    st, e, _ = req(base, "/api/info", headers={"Host": "evil.example"})
    assert st == 403
    st, e, _ = req(base, "/api/inspect?name=a.pptx", "POST", b"x", headers={"Origin": "http://evil.example"})
    assert st == 403
    st, e, _ = req(base, "/api/inspect?name=a.pptx", "POST", b"")
    assert st == 400
    st, e, _ = req(base, "/api/inspect?name=a.pptx&visual=0", "POST", b"not a zip")
    assert st == 200 and e["errors"]
    st, e, _ = req(base, "/api/results/zzz")
    assert st == 400
    st, e, _ = req(base, "/static/../server.py")
    assert st == 404
    st, e, _ = req(base, "/api/restore", "POST", b"x")
    assert st == 400 and "確認" in e["error"]


def test_backup_restore_api(server):
    _, base = server()
    req(base, "/api/samples/SAMPLE_good_text.docx/inspect?visual=0", "POST")
    st, b, _ = req(base, "/api/backup", "POST")
    st, zipbytes, _ = req(base, f"/api/backups/{b['name']}")
    _, base2 = server(Path(base.replace("http://", "/tmp/") + "_x").with_name("restore_target"))
    st, r, _ = req(base2, "/api/restore?confirm=1", "POST", zipbytes)
    assert st == 200 and r["results"] == 1
