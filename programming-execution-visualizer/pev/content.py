"""同梱の学習コンテンツ(サンプル・予測問題・演習)の読み込みと、登録済みコードの照合。

同梱コンテンツは読み取り専用の「サンプルデータ」であり、利用者のデータ(data/)とは別に管理する。
"""

import json
import os

from .languages.base import LanguageAdapter

CONTENT_DIR = os.path.join(os.path.dirname(os.path.abspath(__file__)), "content")
FILES = {"samples": "samples.json", "quizzes": "quizzes.json", "exercises": "exercises.json"}


class ContentStore:
    def __init__(self, content_dir=CONTENT_DIR):
        self.content_dir = content_dir
        self.data = {}
        self.registered = {}   # fingerprint -> {"kind", "id"}
        self.load()

    def load(self):
        for key, name in FILES.items():
            with open(os.path.join(self.content_dir, name), encoding="utf-8") as fp:
                doc = json.load(fp)
            for item in doc["items"]:
                item["origin"] = "sample"
                item.setdefault("language", doc.get("language", "python"))
            self.data[key] = doc["items"]
        self.registered.clear()
        for item in self.data["samples"]:
            self._register(item["code"], "sample", item["id"])
        for item in self.data["quizzes"]:
            self._register(item["code"], "quiz", item["id"])
        for item in self.data["exercises"]:
            self._register(item["solution"], "exercise-solution", item["id"])
            self._register(item["starter"], "exercise-starter", item["id"])

    def _register(self, code, kind, item_id):
        self.registered[LanguageAdapter.fingerprint(code)] = {"kind": kind, "id": item_id}

    def lookup(self, code):
        """登録済み(同梱)コードと一致すればその情報を、一致しなければ None を返す。"""
        return self.registered.get(LanguageAdapter.fingerprint(code))

    def public(self):
        return {key: items for key, items in self.data.items()}

    def find(self, kind, item_id):
        for item in self.data.get(kind, []):
            if item["id"] == item_id:
                return item
        return None
