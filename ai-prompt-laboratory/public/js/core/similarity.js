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

/** 0〜1。両方空なら 1 */
export function diceSimilarity(a, b) {
  const A = bigrams(a), B = bigrams(b);
  let sizeA = 0, sizeB = 0, inter = 0;
  for (const v of A.values()) sizeA += v;
  for (const v of B.values()) sizeB += v;
  if (sizeA === 0 && sizeB === 0) return 1;
  if (sizeA === 0 || sizeB === 0) return 0;
  for (const [g, c] of A) if (B.has(g)) inter += Math.min(c, B.get(g));
  return (2 * inter) / (sizeA + sizeB);
}

/** 全ペアの類似度 */
export function pairwiseSimilarity(texts) {
  const out = [];
  for (let i = 0; i < texts.length; i++)
    for (let j = i + 1; j < texts.length; j++) out.push(diceSimilarity(texts[i], texts[j]));
  return out;
}
