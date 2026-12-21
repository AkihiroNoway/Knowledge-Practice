"""重複・類似ページの検出。

段階1: 256bit dHash のハミング距離で候補を絞る(全ページ対、numpy で一括計算)
段階2: 候補対をテキスト 3-gram Jaccard 係数と、内容外接矩形で正規化した画像相関で判定
同一レイアウトの本文ページは粗いハッシュでは似てしまうため、段階2 を必須にしている。
"""
from __future__ import annotations

import numpy as np

from .config import Config


def _grams(text: str) -> set[str]:
    t = "".join(text.split())
    return {t[i:i + 3] for i in range(max(0, len(t) - 2))}


def _jaccard(a: set, b: set) -> float:
    if not a or not b:
        return 0.0
    return len(a & b) / len(a | b)


def _corr(a: bytes, b: bytes) -> float:
    x = np.frombuffer(a, np.uint8).astype(np.float32)
    y = np.frombuffer(b, np.uint8).astype(np.float32)
    if x.std() < 1 or y.std() < 1:
        return 0.0
    return float(np.corrcoef(x, y)[0, 1])


def find_similar(pages: list[dict], cfg: Config) -> list[dict]:
    idx = [i for i, p in enumerate(pages) if not p["is_blank"]]
    if len(idx) < 2:
        return []
    bits = np.array([np.unpackbits(np.frombuffer(bytes.fromhex(pages[i]["_dhash"]), np.uint8)) for i in idx],
                    dtype=np.uint8)
    grams = {i: _grams(pages[i]["text"]) for i in idx}
    pairs = []
    for a in range(len(idx)):
        d = (bits[a + 1:] != bits[a]).sum(axis=1)
        for off in np.where(d <= cfg.prefilter_hamming)[0]:
            b = a + 1 + int(off)
            i, j = idx[a], idx[b]
            pi, pj = pages[i], pages[j]
            corr = _corr(pi["_fine"], pj["_fine"])
            text_ok = pi["text_chars"] >= cfg.min_text_for_sim and pj["text_chars"] >= cfg.min_text_for_sim
            tsim = _jaccard(grams[i], grams[j]) if text_ok else None
            if tsim is not None:
                if tsim >= cfg.dup_text_sim and corr >= cfg.similar_image_corr:
                    kind = "duplicate"
                elif tsim >= cfg.similar_text_sim:
                    kind = "similar"
                else:
                    continue
            else:
                if corr >= cfg.dup_image_corr and int(d[off]) <= cfg.prefilter_hamming // 2:
                    kind = "duplicate"
                elif corr >= cfg.similar_image_corr:
                    kind = "similar"
                else:
                    continue
            pairs.append({"pages": [i + 1, j + 1], "kind": kind, "hamming": int(d[off]),
                          "image_corr": round(corr, 3), "text_sim": None if tsim is None else round(tsim, 3)})
    return pairs
