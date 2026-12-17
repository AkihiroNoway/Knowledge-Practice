"""サンプルデータの投入。

サンプルは is_sample=1 で登録し、画面上で「サンプル」と明示する。
実データと名前が衝突する場合は投入しない(実データを上書きしない)。
"""

from __future__ import annotations

import json
import os

from .store import Store, StoreError


def samples_dir() -> str:
    return os.path.join(os.path.dirname(os.path.dirname(os.path.abspath(__file__))), "samples")


def read_dir(path: str) -> dict:
    files = {}
    for root, _dirs, names in os.walk(path):
        for n in names:
            full = os.path.join(root, n)
            rel = os.path.relpath(full, path).replace(os.sep, "/")
            with open(full, "rb") as f:
                files[rel] = f.read()
    return files


def load_samples(store: Store, base: str | None = None) -> dict:
    base = base or samples_dir()
    with open(os.path.join(base, "samples.json"), encoding="utf-8") as f:
        spec = json.load(f)
    created, skipped = [], []
    for p in spec["packages"]:
        if store.conn.execute("SELECT 1 FROM packages WHERE name=?", (p["name"],)).fetchone():
            skipped.append(p["name"])
            continue
        files = read_dir(os.path.join(base, p["dir"]))
        pkg = store.create_package(p["name"], p["kind"], files, p["display_name"], p["description"], p["tags"],
                                   is_sample=True, source="sample", reason="[サンプル] 初回登録(原本)")
        pid = pkg["id"]
        sids = [store.create_scenario(pid, s)["id"] for s in p.get("scenarios", [])]
        versions = {1: pkg["latest_version"]["id"]}
        if p.get("edit"):
            e = p["edit"]
            text = files[e["path"]].decode("utf-8").replace(e["find"], e["replace"])
            store.draft_put_file(pid, e["path"], text.encode("utf-8"))
            v2 = store.commit_draft(pid, e["reason"])
            versions[2] = v2["id"]
        for r in p.get("runs", []):
            results = [{"scenario_id": sid, "verdict": v, "note": "サンプル"} for sid, v in zip(sids, r["verdicts"])]
            store.create_run(pid, versions[r["version"]], r["platform"], r["model"], "サンプル", r["note"], results)
        created.append(p["name"])
    return {"created": created, "skipped": skipped}


def remove_samples(store: Store) -> list:
    removed = []
    for (pid, name) in store.conn.execute("SELECT id, name FROM packages WHERE is_sample=1").fetchall():
        store.delete_package(pid, name)
        removed.append(name)
    return removed
