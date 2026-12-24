"""国立国会図書館サーチ(NDLサーチ) OpenSearch API による書誌情報の取得。

利用条件(2026-12 時点で確認。詳細は docs/bibliographic-sources.md):
  - 非営利・無収益の利用は申請不要。営利目的は利用申請が必要。
  - 継続的にアクセスする場合は申請フォームから連絡するよう求められている。
  - NDLサーチのAPIを利用している旨をアプリに明記する(ATTRIBUTION)。
  - 同時リクエスト数に上限があり、大量アクセスは遮断される場合がある
    → 本モジュールは逐次実行・最小1秒間隔で呼び出す。

方針: レスポンスに存在する項目だけを使う。欠けている項目は None のまま返し、推測で補わない。
"""

import datetime as dt
import re
import time
import urllib.error
import urllib.parse
import urllib.request
import xml.etree.ElementTree as ET

ENDPOINT = "https://ndlsearch.ndl.go.jp/api/opensearch"
USER_AGENT = "BookDiscoveryEngine/0.1 (personal, non-commercial)"
MIN_INTERVAL_SEC = 1.0
ATTRIBUTION = (
    "書誌情報の一部は国立国会図書館サーチ(https://ndlsearch.ndl.go.jp/)のAPIを利用して取得し、"
    "本アプリで加工して表示しています。"
)

_last_call = 0.0


class NDLError(Exception):
    """APIがエラー応答(<error><code/><message/></error>)を返した場合。
    例: code=429 は同時アクセス数の上限による制限。時間をおいて再実行する。"""

    def __init__(self, code, message):
        super().__init__(f"NDLサーチがエラーを返しました(code {code}): {message}")
        self.code = code


def build_url(isbn=None, title=None, creator=None, publisher=None, cnt=10):
    params = {}
    if isbn:
        params["isbn"] = isbn
    if title:
        params["title"] = title
    if creator:
        params["creator"] = creator
    if publisher:
        params["publisher"] = publisher
    if not params:
        raise ValueError("isbn / title / creator / publisher のいずれかを指定してください")
    params["cnt"] = str(max(1, min(int(cnt), 500)))  # API仕様上の上限 500
    return ENDPOINT + "?" + urllib.parse.urlencode(params)


def fetch(url, timeout=40):
    global _last_call
    wait = MIN_INTERVAL_SEC - (time.monotonic() - _last_call)
    if wait > 0:
        time.sleep(wait)
    req = urllib.request.Request(url, headers={"User-Agent": USER_AGENT})
    try:
        with urllib.request.urlopen(req, timeout=timeout) as res:
            return res.read()
    except urllib.error.HTTPError as e:
        body = e.read()
        if body.lstrip().startswith(b"<"):
            return body  # <error> 応答は parse_opensearch で NDLError に変換する
        raise
    finally:
        _last_call = time.monotonic()


def _local(tag):
    return tag.rsplit("}", 1)[-1] if "}" in tag else tag.split(":")[-1]


def _xsi_type(el):
    for k, v in el.attrib.items():
        if _local(k) == "type":
            return v.split(":")[-1]
    return None


def parse_opensearch(xml_bytes, retrieved_at=None):
    """RSS 2.0 レスポンスを書誌レコードのリストに変換する。
    要素は名前空間に依存せずローカル名で判定する(DC-NDL の dc:/dcterms:/dcndl: 要素)。"""
    retrieved_at = retrieved_at or dt.datetime.now().isoformat(timespec="seconds")
    root = ET.fromstring(xml_bytes)
    if _local(root.tag) == "error":
        code = (root.findtext("code") or "").strip()
        msg = (root.findtext("message") or "").strip()
        raise NDLError(code, msg)
    records = []
    for item in root.iter():
        if _local(item.tag) != "item":
            continue
        rec = {
            "title": None, "authors": [], "publisher": None, "published": None, "isbn": None,
            "pages": None, "ndc": None, "link": None, "retrieved_at": retrieved_at,
        }
        rss_title = None
        for el in item:
            name, text = _local(el.tag), (el.text or "").strip()
            if not text:
                continue
            ns = el.tag.split("}")[0] if "}" in el.tag else ""
            is_dc = "purl.org/dc" in ns or "ndl.go.jp/dcndl" in ns
            if name == "title" and is_dc and rec["title"] is None:
                rec["title"] = text
            elif name == "title" and not is_dc:
                rss_title = text
            elif name == "creator" and is_dc:
                rec["authors"].append(text)
            elif name == "publisher" and is_dc and rec["publisher"] is None:
                rec["publisher"] = text
            elif name == "issued" and rec["published"] is None:
                rec["published"] = text
            elif name == "identifier" and _xsi_type(el) == "ISBN" and rec["isbn"] is None:
                rec["isbn"] = text
            elif name == "subject" and (_xsi_type(el) or "").startswith("NDC") and rec["ndc"] is None:
                rec["ndc"] = f"{_xsi_type(el)}: {text}"
            elif name == "extent" and rec["pages"] is None:
                m = re.search(r"(\d+)\s*p", text)
                if m:
                    rec["pages"] = int(m.group(1))
            elif name == "link" and not is_dc:
                rec["link"] = text
        if rec["title"] is None:
            rec["title"] = rss_title
        if rec["title"]:
            records.append(rec)
    return records


def search(**kwargs):
    url = build_url(**kwargs)
    return parse_opensearch(fetch(url)), url


def apply_record(conn, rec, book_id=None, overwrite=False, extra=None):
    """取得レコードを書籍として登録、または既存書籍の空欄を補完する。
    overwrite=False の場合、手入力済みの値は上書きしない。"""
    from . import repo

    attrs = {
        "isbn": rec.get("isbn"), "published": rec.get("published"), "pages": rec.get("pages"),
        "bib_source": "ndlsearch", "bib_source_url": rec.get("link"),
        "bib_retrieved_at": rec.get("retrieved_at"),
    }
    notes = []
    if rec.get("ndc"):
        notes.append(f"[NDLサーチ] {rec['ndc']}")
    if attrs["isbn"]:
        try:
            attrs["isbn"] = repo.normalize_isbn(attrs["isbn"])
        except ValueError:
            notes.append(f"[NDLサーチ] ISBN表記(検証不可): {attrs['isbn']}")
            attrs["isbn"] = None
    if notes:
        attrs["notes"] = " / ".join(notes)
    if book_id is None:
        attrs.update(extra or {})
        return repo.add_book(conn, rec["title"], authors=rec.get("authors") or (),
                             publisher=rec.get("publisher"), **{k: v for k, v in attrs.items() if v is not None})
    lib = repo.load_library(conn)
    b = lib.books[book_id]
    upd = {}
    for k in ("isbn", "published", "pages"):
        if attrs[k] is not None and (overwrite or getattr(b, k) in (None, "")):
            upd[k] = attrs[k]
    if "notes" in attrs and not b.notes:
        upd["notes"] = attrs["notes"]
    upd.update({k: attrs[k] for k in ("bib_source", "bib_source_url", "bib_retrieved_at") if attrs[k]})
    publisher = rec.get("publisher") if rec.get("publisher") and (overwrite or not b.publisher) else None
    authors = rec.get("authors") if rec.get("authors") and (overwrite or not b.authors) else None
    repo.update_book(conn, book_id, publisher=publisher, authors=authors, **upd)
    return book_id
