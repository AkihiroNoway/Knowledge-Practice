// 関係の自動推定(AI推定)。
// 既定は外部 API を使わないローカル推定器(テキスト言及・名称包含・タグ類似度)。
// 外部 AI を使う推定器を追加する場合も、同じ入出力(候補配列)で providers に登録する設計とし、
// API が使えない環境では常に local にフォールバックする。
import { relationKey } from './model.js';

const FIELD_WEIGHTS = [
  ['definition', 0.65, '定義'],
  ['principle', 0.5, '原理'],
  ['conditions', 0.4, '使用条件'],
];

function terms(c) {
  return [c.name, ...c.aliases].filter((t) => t && t.length >= 2);
}

function jaccard(a, b) {
  const A = new Set(a);
  const B = new Set(b);
  let inter = 0;
  for (const x of A) if (B.has(x)) inter++;
  const union = A.size + B.size - inter;
  return { score: union ? inter / union : 0, inter };
}

export function inferLocal(data, { maxResults = 50, minConfidence = 0.3, scopeIds = null } = {}) {
  const related = new Set();
  const rejectedKeys = new Set();
  for (const r of data.relations) {
    if (r.status === 'rejected') { rejectedKeys.add(relationKey(r)); continue; }
    related.add(`${r.from}|${r.to}`);
    related.add(`${r.to}|${r.from}`);
  }
  const scope = scopeIds ? new Set(scopeIds) : null;
  const best = new Map();
  const propose = (cand) => {
    if (cand.confidence < minConfidence) return;
    if (related.has(`${cand.from}|${cand.to}`)) return;
    if (rejectedKeys.has(relationKey(cand))) return;
    if (scope && !scope.has(cand.from) && !scope.has(cand.to)) return;
    const pairKey = [cand.from, cand.to].sort().join('|');
    const prev = best.get(pairKey);
    if (!prev || prev.confidence < cand.confidence) best.set(pairKey, cand);
  };

  const cs = data.concepts;
  for (const a of cs) {
    const aTerms = terms(a);
    for (const b of cs) {
      if (a.id === b.id) continue;
      // 名称包含:「探索」⊂「二分探索」→ 上位概念候補
      if (aTerms.some((t) => b.name !== t && b.name.includes(t))) {
        propose({ type: 'hypernym', from: a.id, to: b.id, confidence: 0.4, reason: `「${b.name}」の名称に「${a.name}」が含まれる` });
      }
      // テキスト言及:B の説明で A に言及 → A は B の前提知識候補
      for (const [field, w, label] of FIELD_WEIGHTS) {
        const text = b[field];
        if (!text) continue;
        const hit = aTerms.find((t) => text.includes(t));
        if (hit) {
          propose({ type: 'prerequisite', from: a.id, to: b.id, confidence: w, reason: `「${b.name}」の${label}で「${hit}」に言及` });
          break;
        }
      }
    }
  }
  // タグ類似度:共通タグ2個以上かつ Jaccard 0.5 以上 → 類似概念候補
  for (let i = 0; i < cs.length; i++) {
    for (let j = i + 1; j < cs.length; j++) {
      const { score, inter } = jaccard(cs[i].tags, cs[j].tags);
      if (inter >= 2 && score >= 0.5) {
        propose({ type: 'similar', from: cs[i].id, to: cs[j].id, confidence: Math.round(score * 0.6 * 100) / 100, reason: `タグの一致度 ${Math.round(score * 100)}%(共通 ${inter} 個)` });
      }
    }
  }
  return [...best.values()]
    .sort((x, y) => y.confidence - x.confidence || x.from.localeCompare(y.from) || x.to.localeCompare(y.to))
    .slice(0, maxResults);
}

export const providers = Object.freeze({
  local: { label: 'ローカル推定(外部通信なし)', infer: inferLocal },
});
