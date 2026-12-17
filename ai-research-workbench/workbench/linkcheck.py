"""リンク検査(標準ライブラリ urllib のみ)。

判定:
- 2xx                    → 正常(最終URLが変わった場合はリダイレクト)
- 404 / 410              → リンク切れ
- その他の HTTP エラー    → エラー(403 等はボット拒否の可能性があるため手動確認を促す)
- 名前解決失敗・タイムアウト → 到達不能(オフライン環境では全件これになる)
"""
import concurrent.futures
import socket
import ssl
import urllib.error
import urllib.parse
import urllib.request

USER_AGENT = "Mozilla/5.0 (compatible; AIResearchWorkbench-LinkChecker/1.0)"
BROKEN_CODES = {404, 410}


def _request(url, method, timeout):
    req = urllib.request.Request(url, method=method, headers={"User-Agent": USER_AGENT, "Accept": "*/*"})
    ctx = ssl.create_default_context()
    return urllib.request.urlopen(req, timeout=timeout, context=ctx)


def check_url(url, timeout=8.0):
    """(link_status, detail) を返す。例外は送出しない。"""
    parsed = urllib.parse.urlparse(url or "")
    if parsed.scheme not in ("http", "https") or not parsed.netloc:
        return "対象外", "http/https 以外のURLは検査しません"
    last_error = None
    for method in ("HEAD", "GET"):
        try:
            with _request(url, method, timeout) as resp:
                code = resp.status
                final = resp.geturl()
                if method == "GET":
                    resp.read(1024)
            if final and final.rstrip("/") != url.rstrip("/"):
                return "リダイレクト", f"HTTP {code} 転送先: {final}"[:500]
            return "正常", f"HTTP {code}"
        except urllib.error.HTTPError as e:
            if e.code in BROKEN_CODES:
                return "リンク切れ", f"HTTP {e.code} {e.reason}"[:500]
            # HEAD を拒否するサーバーがあるため GET で再試行する
            last_error = ("エラー", f"HTTP {e.code} {e.reason}"[:500])
            if method == "HEAD" and e.code in (400, 403, 405, 429, 500, 501, 503):
                continue
            return last_error
        except (urllib.error.URLError, socket.timeout, TimeoutError, ConnectionError, ssl.SSLError, OSError) as e:
            reason = getattr(e, "reason", e)
            return "到達不能", f"{type(e).__name__}: {reason}"[:500]
        except ValueError as e:
            return "対象外", f"URL形式エラー: {e}"[:500]
    return last_error or ("エラー", "不明なエラー")


def check_many(urls, timeout=8.0, workers=6):
    """{url: (status, detail)} を返す。"""
    unique = list(dict.fromkeys(u for u in urls if u))
    results = {}
    if not unique:
        return results
    with concurrent.futures.ThreadPoolExecutor(max_workers=max(1, min(workers, len(unique)))) as ex:
        futures = {ex.submit(check_url, u, timeout): u for u in unique}
        for fut in concurrent.futures.as_completed(futures):
            results[futures[fut]] = fut.result()
    return results
