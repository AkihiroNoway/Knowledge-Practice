// 出力テキストの類似度(文字バイグラムの Dice 係数)。日本語にも分かち書きなしで適用できる。
export function normalizeText(t) {
  return String(t ?? '').replace(/\s+/g, ' ').trim().toLowerCase();
}

function bigrams(t) {
  const s = normalizeText(t);
  const map = new Map();
  if (s.length < 2) { if (s) map.set(s, 1); return map; }
  for (let i = 0; i < s.length - 1; i++) {
    const g = s.slice(i, i + 2);
    map.set(g, (map.get(g) || 0) + 1);
  }
  return map;
}

function profile(t) {
  const map = bigrams(t);
  let size = 0;
  for (const v of map.values()) size += v;
  return { map, size };
}

function diceOf(A, B) {
  if (A.size === 0 && B.size === 0) return 1;
  if (A.size === 0 || B.size === 0) return 0;
  const [small, large] = A.map.size <= B.map.size ? [A.map, B.map] : [B.map, A.map];
  let inter = 0;
  for (const [g, c] of small) { const d = large.get(g); if (d) inter += Math.min(c, d); }
  return (2 * inter) / (A.size + B.size);
}

/** 0〜1。両方空なら 1 */
export function diceSimilarity(a, b) {
  return diceOf(profile(a), profile(b));
}

/** 大量の出力でも計算量を抑えるため、比較対象は先頭 maxItems 件までとする */
export const MAX_PAIRWISE_ITEMS = 40;

/** 全ペアの類似度(各テキストの特徴は1回だけ計算) */
export function pairwiseSimilarity(texts, maxItems = MAX_PAIRWISE_ITEMS) {
  const profiles = texts.slice(0, maxItems).map(profile);
  const out = [];
  for (let i = 0; i < profiles.length; i++)
    for (let j = i + 1; j < profiles.length; j++) out.push(diceOf(profiles[i], profiles[j]));
  return out;
}
