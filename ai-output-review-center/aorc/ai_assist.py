"""AI補助レビュー。

外部AI APIは任意機能であり、使わない代替手段を2つ用意している。
  1. レビュー用プロンプトを生成し、利用者が任意のAIチャットに貼り付ける。
     その回答(JSON)を貼り戻して取り込む(API不要)。
  2. 自動ルールチェック(rules.py、API不要)。

API利用時は Anthropic 公式 Python SDK (anthropic パッケージ) を使う。
SDK未導入・認証情報未設定の場合は機能を無効化し、代替手段を案内する。
APIキーはDB・エクスポート・ログに一切保存しない(環境変数からSDKが読む)。
"""

import json
import os
import re

from . import constants as C
from .errors import AppError, ValidationError

DEFAULT_MODEL = "claude-opus-5-5"
MAX_CONTENT_FOR_PROMPT = 400_000

OUTPUT_SCHEMA_TEXT = """{
  "summary": "総評(200字程度)",
  "scores": [ {"criterion": "観点キー", "score": 1〜5の整数, "comment": "評価理由"} ],
  "findings": [
    {
      "criterion": "観点キー",
      "location": "該当箇所(行番号・見出し・引用など)",
      "problem": "問題内容",
      "evidence": "根拠(なぜ問題と言えるか。確認した事実・基準)",
      "impact": "影響(放置した場合に何が起きるか)",
      "suggestion": "具体的な修正案",
      "severity": "critical | major | minor | info",
      "defect_type": "不備分類(例: 根拠・出典不足)"
    }
  ]
}"""


def sdk_installed():
    try:
        import anthropic  # noqa: F401
        return True
    except ImportError:
        return False


def status():
    key = bool(os.environ.get("ANTHROPIC_API_KEY") or os.environ.get("ANTHROPIC_AUTH_TOKEN"))
    profile = os.environ.get("AORC_AI_USE_PROFILE") == "1"  # `ant auth login` のプロファイルを使う場合
    installed = sdk_installed()
    available = installed and (key or profile) and os.environ.get("AORC_AI_DISABLED") != "1"
    return {
        "available": bool(available),
        "sdk_installed": installed,
        "credentials_configured": key or profile,
        "default_model": os.environ.get("AORC_AI_MODEL", DEFAULT_MODEL),
        "note": "" if available else (
            "AI API は無効です。『プロンプト生成→任意のAIで実行→結果を貼り付け』または自動ルールチェックを利用できます。"
        ),
    }


def build_prompt(artifact, version, requirements, criteria, mode="assist"):
    """レビュー依頼プロンプトを生成する。mode: assist(第三者視点) / self(生成AIによる自己評価)"""
    crit_lines = "\n".join(f"- {c['key']}: {c['name']} — {c['description']}" for c in criteria) or "- (未選択)"
    req_lines = "\n".join(
        f"- [{C.label(C.REQUIREMENT_KINDS, r['kind'])}/{C.label(C.REQUIREMENT_PRIORITIES, r['priority'])}] {r['text']}"
        for r in requirements) or "- (未登録)"
    content = version["content"]
    if len(content) > MAX_CONTENT_FOR_PROMPT:
        raise ValidationError(f"本文が長すぎます({len(content)}文字)。分割してレビューしてください。")
    numbered = "\n".join(f"{i:>4}| {line}" for i, line in enumerate(content.replace("\r\n", "\n").split("\n"), 1))
    role = ("あなたは独立した立場の厳格なレビュアーです。" if mode == "assist"
            else "あなたはこの成果物を生成したAIです。自分の成果物を客観的に自己評価してください。")
    return f"""{role}
以下の成果物を、指定した評価観点と要求・完成条件に照らしてレビューしてください。

# 成果物
- タイトル: {artifact['title']}
- 種別: {C.label(C.ARTIFACT_TYPES, artifact['artifact_type'])}
- 目的・用途: {artifact.get('purpose') or '(未記入)'}
- 対象者: {artifact.get('audience') or '(未記入)'}
- バージョン: {version['version_label']}

# 要求・完成条件
{req_lines}

# 評価観点(キー: 名称 — 説明)
{crit_lines}

# 指示
- 事実と推測を区別し、確認できない事項は「要確認」として指摘に含めてください。
- 指摘には必ず該当箇所(行番号)、根拠、影響、修正案を書いてください。
- 重大度は critical(致命: 使用不可・重大な誤り・安全上の問題) / major(重大: 要求未達・誤解を招く) /
  minor(軽微: 品質低下) / info(参考: 改善提案) から選んでください。
- 各評価観点に1〜5の評点(5が最良)を付けてください。
- 出力は次のJSONのみとし、前後に説明文を付けないでください。

{OUTPUT_SCHEMA_TEXT}

# 成果物本文(行番号付き)
```
{numbered}
```
"""


def _extract_json(text):
    text = (text or "").strip()
    if not text:
        raise ValidationError("貼り付けられたテキストが空です")
    fence = re.search(r"```(?:json)?\s*(.*?)```", text, re.S)
    candidates = [fence.group(1)] if fence else []
    candidates.append(text)
    start = text.find("{")
    end = text.rfind("}")
    if start != -1 and end > start:
        candidates.append(text[start:end + 1])
    for c in candidates:
        try:
            return json.loads(c)
        except (json.JSONDecodeError, TypeError):
            continue
    raise ValidationError("JSONとして解析できませんでした。AIの回答のうちJSON部分を貼り付けてください。")


SEVERITY_ALIASES = {
    "critical": "critical", "致命": "critical", "blocker": "critical",
    "major": "major", "重大": "major", "high": "major",
    "minor": "minor", "軽微": "minor", "medium": "minor", "low": "minor",
    "info": "info", "参考": "info", "suggestion": "info", "trivial": "info",
}


def parse_response(text, criteria):
    """AIの回答(JSON)を検証済みの構造に変換する。不正な要素は理由付きで除外する。"""
    data = _extract_json(text)
    if isinstance(data, list):
        data = {"findings": data}
    if not isinstance(data, dict):
        raise ValidationError("JSONの最上位はオブジェクトである必要があります")
    by_key = {c["key"]: c for c in criteria}
    by_name = {c["name"]: c for c in criteria}

    def resolve(value):
        if not value:
            return None
        c = by_key.get(str(value)) or by_name.get(str(value))
        return c["id"] if c else None

    findings, skipped = [], []
    raw_findings = data.get("findings") or []
    if not isinstance(raw_findings, list):
        raise ValidationError("findings は配列である必要があります")
    for i, f in enumerate(raw_findings, 1):
        if not isinstance(f, dict):
            skipped.append(f"{i}件目: オブジェクトではありません")
            continue
        problem = str(f.get("problem") or "").strip()
        if not problem:
            skipped.append(f"{i}件目: problem が空です")
            continue
        sev = SEVERITY_ALIASES.get(str(f.get("severity") or "").strip().lower(), "minor")
        findings.append({
            "criterion_id": resolve(f.get("criterion")),
            "location": (str(f.get("location") or "").strip() or "(未指定)")[:2000],
            "problem": problem[:20000],
            "evidence": str(f.get("evidence") or "").strip()[:20000],
            "impact": str(f.get("impact") or "").strip()[:20000],
            "suggestion": str(f.get("suggestion") or "").strip()[:20000],
            "severity": sev,
            "defect_type": str(f.get("defect_type") or "").strip()[:60],
        })
    scores = []
    raw_scores = data.get("scores") or []
    if isinstance(raw_scores, list):
        for s in raw_scores:
            if not isinstance(s, dict):
                continue
            cid = resolve(s.get("criterion"))
            try:
                score = int(s.get("score"))
            except (TypeError, ValueError):
                continue
            if cid and 1 <= score <= 5:
                scores.append({"criterion_id": cid, "score": score, "comment": str(s.get("comment") or "")[:2000]})
    summary = str(data.get("summary") or "").strip()[:20000]
    return {"summary": summary, "findings": findings, "scores": scores, "skipped": skipped}


def call_api(prompt, model=None):
    """Anthropic API を呼び出し、テキスト応答を返す。"""
    st = status()
    if not st["available"]:
        raise AppError("AI API は利用できません。" + st["note"])
    import anthropic

    client = anthropic.Anthropic(timeout=600.0)
    model = model or st["default_model"]
    try:
        with client.beta.messages.stream(
            model=model,
            max_tokens=32000,
            betas=["server-side-fallback-2026-07-01"],
            fallbacks="default",
            output_config={"effort": "medium"},
            messages=[{"role": "user", "content": prompt}],
        ) as stream:
            response = stream.get_final_message()
    except anthropic.AuthenticationError:
        raise AppError("APIの認証に失敗しました。APIキーまたはサインイン状態を確認してください。")
    except anthropic.PermissionDeniedError:
        raise AppError("APIキーにこの操作の権限がありません。")
    except anthropic.NotFoundError:
        raise AppError(f"モデル {model} が見つかりません。設定のAIモデルを確認してください。")
    except anthropic.RateLimitError:
        raise AppError("APIの利用上限に達しました。時間をおいて再実行してください。")
    except anthropic.BadRequestError as e:
        raise AppError(f"APIへのリクエストが不正です: {e.message}")
    except anthropic.APIStatusError as e:
        raise AppError(f"APIエラー(HTTP {e.status_code})。時間をおいて再実行してください。")
    except anthropic.APIConnectionError:
        raise AppError("APIに接続できません。ネットワーク設定を確認してください。")
    if response.stop_reason == "refusal":
        raise AppError("AIがこの依頼への回答を辞退しました。手動レビューまたはルールチェックを利用してください。")
    text = "".join(b.text for b in response.content if getattr(b, "type", "") == "text")
    if response.stop_reason == "max_tokens":
        raise AppError("AIの回答が長すぎて途中で終了しました。本文を分割してレビューしてください。")
    return text, getattr(response, "model", model)
