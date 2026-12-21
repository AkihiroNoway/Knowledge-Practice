"""データの読み書き。1つの JSON ファイルに全データを保存する。

保存形式:
{
  "format": "career-asset-studio/1",
  "profile": {...},
  "positions": [ {...}, ... ],
  ...
  "links": [ {"id": "lnk-...", "a": "<id>", "b": "<id>", "note": ""} ]
}
"""

from __future__ import annotations

import copy
import json
import os
import secrets
import shutil
import tempfile
import threading
from datetime import datetime
from pathlib import Path

from .schema import COLLECTIONS, ID_PREFIX, PREFIX_TO_COLLECTION

FORMAT = "career-asset-studio/1"
BACKUP_KEEP = 10


def empty_data():
    data = {"format": FORMAT, "profile": {}, "links": []}
    for name in COLLECTIONS:
        data[name] = []
    return data


def new_id(collection: str) -> str:
    return f"{ID_PREFIX[collection]}-{secrets.token_hex(4)}"


def collection_of(item_id: str) -> str | None:
    prefix = item_id.split("-", 1)[0]
    return PREFIX_TO_COLLECTION.get(prefix)


class StoreError(ValueError):
    pass


class Store:
    """メモリ上のデータと、そのファイルへの保存を扱う。"""

    def __init__(self, data: dict | None = None, path: Path | None = None):
        self.path = Path(path) if path else None
        self.data = normalize(data if data is not None else empty_data())
        self._lock = threading.RLock()

    # ---------------- ファイル入出力 ----------------
    @classmethod
    def load(cls, path) -> "Store":
        path = Path(path)
        if path.exists():
            with path.open(encoding="utf-8") as f:
                data = json.load(f)
        else:
            data = empty_data()
        return cls(data, path)

    def save(self):
        if not self.path:
            return
        with self._lock:
            self.path.parent.mkdir(parents=True, exist_ok=True)
            if self.path.exists():
                self._backup()
            fd, tmp = tempfile.mkstemp(dir=self.path.parent, prefix=".tmp-", suffix=".json")
            with os.fdopen(fd, "w", encoding="utf-8") as f:
                json.dump(self.data, f, ensure_ascii=False, indent=2)
                f.write("\n")
            os.replace(tmp, self.path)

    def _backup(self):
        bdir = self.path.parent / ".backup"
        bdir.mkdir(exist_ok=True)
        stamp = datetime.now().strftime("%Y%m%d-%H%M%S-%f")
        shutil.copy2(self.path, bdir / f"{self.path.stem}-{stamp}.json")
        backups = sorted(bdir.glob(f"{self.path.stem}-*.json"))
        for old in backups[:-BACKUP_KEEP]:
            old.unlink()

    # ---------------- 参照 ----------------
    def items(self, collection: str) -> list[dict]:
        return self.data[collection]

    def get(self, item_id: str) -> dict | None:
        col = collection_of(item_id)
        if not col or col == "links":
            return None
        for it in self.data[col]:
            if it.get("id") == item_id:
                return it
        return None

    def linked_ids(self, item_id: str) -> list[str]:
        out = []
        for ln in self.data["links"]:
            if ln["a"] == item_id:
                out.append(ln["b"])
            elif ln["b"] == item_id:
                out.append(ln["a"])
        return out

    # ---------------- 更新 ----------------
    def create(self, collection: str, item: dict) -> dict:
        self._check_collection(collection)
        with self._lock:
            item = copy.deepcopy(item)
            item["id"] = new_id(collection)
            _stamp(item)
            self.data[collection].append(item)
            return item

    def update(self, collection: str, item_id: str, item: dict) -> dict:
        self._check_collection(collection)
        with self._lock:
            for i, cur in enumerate(self.data[collection]):
                if cur.get("id") == item_id:
                    new = copy.deepcopy(item)
                    new["id"] = item_id
                    new["created_at"] = cur.get("created_at")
                    _stamp(new)
                    self.data[collection][i] = new
                    return new
            raise StoreError(f"{item_id} が見つかりません")

    def delete(self, collection: str, item_id: str):
        self._check_collection(collection)
        with self._lock:
            before = len(self.data[collection])
            self.data[collection] = [x for x in self.data[collection] if x.get("id") != item_id]
            if len(self.data[collection]) == before:
                raise StoreError(f"{item_id} が見つかりません")
            self.data["links"] = [
                ln for ln in self.data["links"] if item_id not in (ln["a"], ln["b"])
            ]

    def set_profile(self, profile: dict):
        with self._lock:
            self.data["profile"] = copy.deepcopy(profile)

    def link(self, a: str, b: str, note: str = "") -> dict:
        with self._lock:
            if a == b:
                raise StoreError("同じ項目どうしは関連付けできません")
            for x in (a, b):
                if self.get(x) is None:
                    raise StoreError(f"{x} が見つかりません")
            for ln in self.data["links"]:
                if {ln["a"], ln["b"]} == {a, b}:
                    return ln
            ln = {"id": new_id("links"), "a": a, "b": b, "note": note}
            self.data["links"].append(ln)
            return ln

    def unlink(self, link_id: str = None, a: str = None, b: str = None):
        with self._lock:
            if link_id:
                self.data["links"] = [ln for ln in self.data["links"] if ln["id"] != link_id]
            else:
                self.data["links"] = [
                    ln for ln in self.data["links"] if {ln["a"], ln["b"]} != {a, b}
                ]

    def _check_collection(self, collection):
        if collection not in COLLECTIONS:
            raise StoreError(f"未知のコレクション: {collection}")


def _stamp(item):
    now = datetime.now().isoformat(timespec="seconds")
    item.setdefault("created_at", now)
    if item.get("created_at") is None:
        item["created_at"] = now
    item["updated_at"] = now


def normalize(data: dict) -> dict:
    """欠けているコレクションを補い、旧形式・手書きJSONの揺れを吸収する。"""
    base = empty_data()
    out = {**base, **{k: v for k, v in data.items() if v is not None}}
    out["format"] = FORMAT
    for name in list(COLLECTIONS) + ["links"]:
        if not isinstance(out.get(name), list):
            out[name] = []
    if not isinstance(out.get("profile"), dict):
        out["profile"] = {}
    # ID の無い項目に ID を振る(手書き JSON への配慮)
    for name in COLLECTIONS:
        for it in out[name]:
            if not it.get("id"):
                it["id"] = new_id(name)
    return out
