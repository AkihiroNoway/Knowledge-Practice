"""AI 調査結果の比較と、任意の外部 AI API 呼び出し。

方針
- 比較分析(analyze_responses)は API を使わずローカルで動作する。回答は手動で貼り付ければよい。
- 外部 API 呼び出しは既定で無効。WORKBENCH_ENABLE_AI_API=1 と各社の API キーを
  環境変数または .env ファイルで設定した場合のみ有効になる(課金が発生するため明示的な有効化を要する)。
- API キーはブラウザへ返さない。設定状況は「設定済みか否か」だけを返す。
"""
import json
import os
import re
import urllib.error
import urllib.request
from collections import Counter

from .checks import extract_urls, norm_url

PROVIDERS = {
    "ChatGPT": {"key_env": "OPENAI_API_KEY", "model_env": "OPENAI_MODEL", "base_env": "OPENAI_BASE_URL",
                "default_base": "https://api.openai.com/v1", "default_model": None},
    "Claude": {"key_env": "ANTHROPIC_API_KEY", "model_env": "ANTHROPIC_MODEL", "base_env": "ANTHROPIC_BASE_URL",
               "default_base": "https://api.anthropic.com", "default_model": "claude-opus-5-5"},
    "Gemini": {"key_env": "GEMINI_API_KEY", "model_env": "GEMINI_MODEL", "base_env": "GEMINI_BASE_URL",
               "default_base": "https://generativelanguage.googleapis.com/v1beta", "default_model": None},
}


class AIError(Exception):
    pass


def load_env_file(path):
    """KEY=VALUE 形式の .env を読み、未設定の環境変数だけを補う。値はログに出さない。"""
    if not path or not os.path.isfile(path):
        return
    with open(path, encoding="utf-8") as fh:
        for line in fh:
            line = line.strip()
            if not line or line.startswith("#") or "=" not in line:
                continue
            k, v = line.split("=", 1)
            k = k.strip()
            v = v.strip().strip('"').strip("'")
            if k and k not in os.environ:
                os.environ[k] = v


def api_enabled():
    return os.environ.get("WORKBENCH_ENABLE_AI_API", "0") == "1"


def provider_status():
    out = {"enabled": api_enabled(), "providers": {}}
    for name, cfg in PROVIDERS.items():
        model = os.environ.get(cfg["model_env"]) or cfg["default_model"]
        out["providers"][name] = {
            "key_configured": bool(os.environ.get(cfg["key_env"])),
            "model": model,
            "ready": api_enabled() and bool(os.environ.get(cfg["key_env"])) and bool(model),
        }
    return out


def _post_json(url, headers, body, timeout):
    data = json.dumps(body).encode("utf-8")
    req = urllib.request.Request(url, data=data, method="POST",
                                 headers={"Content-Type": "application/json", **headers})
    try:
        with urllib.request.urlopen(req, timeout=timeout) as resp:
            return json.loads(resp.read().decode("utf-8"))
    except urllib.error.HTTPError as e:
        detail = e.read()[:500].decode("utf-8", "replace")
        raise AIError(f"APIエラー HTTP {e.code}: {detail}") from None
    except (urllib.error.URLError, TimeoutError, OSError) as e:
        raise AIError(f"API に接続できません: {e}") from None
    except json.JSONDecodeError:
        raise AIError("API の応答を解釈できません") from None


def call_provider(provider, prompt, timeout=180):
    """指定サービスへプロンプトを送り、(model, text) を返す。"""
    if provider not in PROVIDERS:
        raise AIError("未対応のサービスです")
    if not api_enabled():
        raise AIError("外部AI APIは無効です。手動貼付を使うか、.env で WORKBENCH_ENABLE_AI_API=1 を設定してください")
    cfg = PROVIDERS[provider]
    key = os.environ.get(cfg["key_env"])
    model = os.environ.get(cfg["model_env"]) or cfg["default_model"]
    base = (os.environ.get(cfg["base_env"]) or cfg["default_base"]).rstrip("/")
    if not key:
        raise AIError(f"{cfg['key_env']} が設定されていません")
    if not model:
        raise AIError(f"{cfg['model_env']} にモデル名を設定してください")
    if not prompt or not prompt.strip():
        raise AIError("プロンプトが空です")

    if provider == "ChatGPT":
        res = _post_json(f"{base}/chat/completions", {"Authorization": f"Bearer {key}"},
                         {"model": model, "messages": [{"role": "user", "content": prompt}]}, timeout)
        try:
            text = res["choices"][0]["message"]["content"]
        except (KeyError, IndexError, TypeError):
            raise AIError("ChatGPT の応答形式が想定と異なります") from None
    elif provider == "Claude":
        res = _post_json(f"{base}/v1/messages",
                         {"x-api-key": key, "anthropic-version": "2023-06-01"},
                         {"model": model, "max_tokens": 16000, "messages": [{"role": "user", "content": prompt}]},
                         timeout)
        if res.get("stop_reason") == "refusal":
            raise AIError("Claude が回答を辞退しました(stop_reason=refusal)")
        blocks = res.get("content") or []
        text = "\n".join(b.get("text", "") for b in blocks if isinstance(b, dict) and b.get("type") == "text")
    else:  # Gemini
        res = _post_json(f"{base}/models/{model}:generateContent", {"x-goog-api-key": key},
                         {"contents": [{"parts": [{"text": prompt}]}]}, timeout)
        try:
            parts = res["candidates"][0]["content"]["parts"]
            text = "\n".join(p.get("text", "") for p in parts)
        except (KeyError, IndexError, TypeError):
            raise AIError("Gemini の応答形式が想定と異なります") from None
    if not text.strip():
        raise AIError("空の回答が返されました")
    return model, text


# ---------------------------------------------------------------- ローカル比較分析
HEDGES = ["可能性", "と考えられ", "かもしれ", "と思われ", "推測", "示唆", "一概には", "場合があ", "傾向", "とされ", "諸説"]
ASSERTIVE = ["必ず", "絶対", "間違いなく", "確実に", "常に", "すべての", "全ての", "証明されている", "明らかに"]
_TERM_RE = re.compile(r"[ァ-ヴー]{3,}|[一-龥々]{2,}|[A-Za-z][A-Za-z0-9\-]{2,}")
_NUM_SENT_RE = re.compile(r"[^。\n!?！？]*\d[\d,\.]*\s*(?:%|％|割|倍|人|件|年|時間|分|点|円|ドル|万|億)[^。\n!?！？]*[。!?！？]?")
STOP_TERMS = {"ため", "こと", "もの", "よう", "これ", "それ", "場合", "以下", "以上", "一方", "また", "the", "and", "for", "with", "that", "this"}


def _terms(text):
    text = re.sub(r"https?://\S+", " ", text or "")
    return Counter(t for t in _TERM_RE.findall(text or "") if t.lower() not in STOP_TERMS)


def analyze_responses(responses, registered_urls=()):
    """複数の AI 回答を比較するための指標を算出する(API 不使用)。"""
    registered = {norm_url(u) for u in registered_urls}
    per = []
    term_sets = {}
    for r in responses:
        text = r.get("response") or ""
        urls = extract_urls(text)
        terms = _terms(text)
        label = f"{r.get('provider')}#{r.get('id')}"
        term_sets[label] = set(t for t, _ in terms.most_common(40))
        per.append({
            "id": r.get("id"), "provider": r.get("provider"), "model": r.get("model"), "label": label,
            "chars": len(text),
            "paragraphs": len([p for p in re.split(r"\n\s*\n", text) if p.strip()]),
            "urls": [{"url": u, "registered": norm_url(u) in registered} for u in urls],
            "hedges": sum(text.count(h) for h in HEDGES),
            "assertive": sum(text.count(a) for a in ASSERTIVE),
            "numeric_statements": [s.strip() for s in _NUM_SENT_RE.findall(text)][:15],
            "top_terms": [t for t, _ in terms.most_common(15)],
        })
    common = set.intersection(*term_sets.values()) if len(term_sets) >= 2 else set()
    for p in per:
        others = set().union(*(v for k, v in term_sets.items() if k != p["label"])) if len(term_sets) >= 2 else set()
        p["unique_terms"] = sorted(term_sets[p["label"]] - others)[:20]
    notes = []
    if len(per) >= 2:
        no_url = [p["provider"] for p in per if not p["urls"]]
        if no_url:
            notes.append("出典URLを示していない回答: " + "、".join(no_url))
        unreg = [p["provider"] for p in per if any(not u["registered"] for u in p["urls"])]
        if unreg:
            notes.append("未登録の出典URLを含む回答(実在・内容の確認が必要): " + "、".join(unreg))
        strong = [p["provider"] for p in per if p["assertive"] > p["hedges"] and p["assertive"] >= 2]
        if strong:
            notes.append("断定表現が多い回答(過度な一般化に注意): " + "、".join(strong))
        if any(p["numeric_statements"] for p in per):
            notes.append("数値を含む記述があります。回答間で値・時点・定義が一致するか確認してください")
    notes.append("この分析は表層的な指標です。正確性は原典との照合でのみ判断できます")
    return {"responses": per, "common_terms": sorted(common)[:30], "notes": notes}
