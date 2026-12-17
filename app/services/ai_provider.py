"""AI 支援機能のプロバイダー切替。

- local(既定): 外部通信なし。抽出型要約・キーワード抽出・プロンプト雛形をローカルで生成する。
- anthropic: 環境変数 KC_AI_PROVIDER=anthropic かつ anthropic SDK が導入済みの場合のみ有効。
  認証情報(ANTHROPIC_API_KEY 等)は SDK が環境変数から読む。本アプリは保存・表示しない。

外部APIが使えない・失敗した場合は、常に local の結果へフォールバックする。
"""
from __future__ import annotations

from . import textproc

MAX_INPUT_CHARS = 50_000


class AIProvider:
    def __init__(self, provider: str = "local", model: str = "claude-opus-5-5"):
        self.requested = provider
        self.model = model
        self._client = None
        self.reason = ""
        if provider == "anthropic":
            try:
                import anthropic  # type: ignore  # 任意依存

                self._client = anthropic.Anthropic()
            except Exception as exc:  # SDK未導入・認証情報なし等
                self.reason = f"Anthropic SDK を初期化できません({type(exc).__name__})。ローカル処理を使用します。"
                self._client = None

    @property
    def active(self) -> str:
        return "anthropic" if self._client is not None else "local"

    def status(self) -> dict:
        return {
            "provider": self.active, "requested": self.requested,
            "model": self.model if self.active == "anthropic" else None,
            "external": self.active == "anthropic", "note": self.reason,
        }

    # ---- ローカル処理(常に利用可能)
    @staticmethod
    def local(action: str, text: str, purpose: str = "", title: str = "") -> dict:
        if action == "summarize":
            sents = textproc.summarize(text)
            return {"provider": "local", "result": "\n".join(f"- {s}" for s in sents) or "(要約できる文がありません)"}
        if action == "keywords":
            kws = textproc.keywords(text)
            return {"provider": "local", "result": "、".join(k["word"] for k in kws) or "(キーワードなし)",
                    "keywords": kws}
        if action == "prompt":
            return {"provider": "local", "result": textproc.build_prompt(purpose, title, text)}
        raise ValueError("action は summarize / keywords / prompt / run のいずれかです。")

    # ---- 実行
    def assist(self, action: str, text: str, purpose: str = "", title: str = "") -> dict:
        text = text or ""
        if len(text) > MAX_INPUT_CHARS:
            raise ValueError(f"入力は{MAX_INPUT_CHARS}文字以内にしてください。")
        if action == "run":
            if self._client is None:
                return {"provider": "local", "result": "",
                        "note": "外部AIは無効です。プロンプトをコピーして任意のAIツールで実行し、結果を「生成結果」に貼り付けてください。"}
            return self._run_anthropic(text)
        if action in ("summarize", "keywords") and self._client is not None:
            instruction = ("次の文章を日本語で3行以内の箇条書きに要約してください。" if action == "summarize"
                           else "次の文章の重要キーワードを日本語で最大10個、読点区切りで出力してください。")
            out = self._run_anthropic(f"{instruction}\n\n---\n{text}")
            if out.get("error"):
                fallback = self.local(action, text, purpose, title)
                fallback["note"] = out["error"] + " ローカル処理の結果を表示します。"
                return fallback
            return out
        return self.local(action, text, purpose, title)

    def _run_anthropic(self, prompt: str) -> dict:
        try:
            response = self._client.beta.messages.create(
                model=self.model,
                max_tokens=16000,
                output_config={"effort": "medium"},
                betas=["server-side-fallback-2026-07-01"],
                fallbacks="default",
                messages=[{"role": "user", "content": prompt}],
            )
        except Exception as exc:  # 通信失敗・認証失敗等
            return {"provider": "anthropic", "result": "", "error": f"外部AIの呼び出しに失敗しました({type(exc).__name__})。"}
        if response.stop_reason == "refusal":
            return {"provider": "anthropic", "result": "", "error": "外部AIが依頼を処理しませんでした(refusal)。"}
        text = "".join(getattr(b, "text", "") for b in response.content if getattr(b, "type", "") == "text")
        note = "出力が上限で途切れています。" if response.stop_reason == "max_tokens" else ""
        return {"provider": "anthropic", "result": text, "model": self.model, "note": note}
