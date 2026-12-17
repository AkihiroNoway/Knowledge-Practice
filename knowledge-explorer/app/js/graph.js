// グラフ構造の解析:隣接インデックス、前提知識抽出、学習順序、循環検出、階層ツリー
import { RELATION_TYPES, UNDERSTOOD_THRESHOLD } from './model.js';

const jaCollator = new Intl.Collator('ja');

export function buildIndex(data) {
  const byId = new Map(data.concepts.map((c) => [c.id, c]));
  const out = new Map();
  const inn = new Map();
  for (const c of data.concepts) { out.set(c.id, []); inn.set(c.id, []); }
  for (const r of data.relations) {
    if (!byId.has(r.from) || !byId.has(r.to)) continue;
    out.get(r.from).push(r);
    inn.get(r.to).push(r);
  }
  return { byId, out, in: inn };
}

// 関係フィルタ。includeUnverified=false なら検証済みのみ。却下は常に除外(includeRejected 指定時のみ含む)
export function relationFilter({ types = null, includeUnverified = true, includeRejected = false } = {}) {
  const typeSet = types ? new Set(types) : null;
  return (r) => {
    if (typeSet && !typeSet.has(r.type)) return false;
    if (r.status === 'rejected') return includeRejected;
    if (r.status !== 'verified' && !includeUnverified) return false;
    return true;
  };
}

// 理解に必要な関係(from が to の理解に必要)を種別ごとに定義
// prerequisite: from(前提) → to / component: from(構成要素) → to(全体) / hypernym: from(上位) → to(下位)
export const DEPENDENCY_TYPES = Object.freeze(['prerequisite', 'component', 'hypernym']);

// targetId の理解に必要な概念を再帰的に抽出する
export function extractPrerequisites(data, targetId, { types = ['prerequisite'], includeUnverified = true } = {}) {
  const idx = buildIndex(data);
  if (!idx.byId.has(targetId)) throw new Error(`概念「${targetId}」が存在しません`);
  const ok = relationFilter({ types, includeUnverified });
  const nodes = new Set([targetId]);
  const edges = [];
  const distance = new Map([[targetId, 0]]);
  const queue = [targetId];
  while (queue.length) {
    const id = queue.shift();
    for (const r of idx.in.get(id)) {
      if (!ok(r)) continue;
      edges.push(r);
      if (!nodes.has(r.from)) {
        nodes.add(r.from);
        distance.set(r.from, distance.get(id) + 1);
        queue.push(r.from);
      }
    }
  }
  return { nodes, edges, distance, index: idx };
}

// Tarjan の強連結成分分解(反復実装:深いグラフでもスタックあふれしない)
export function stronglyConnectedComponents(nodeIds, edges) {
  const adj = new Map([...nodeIds].map((id) => [id, []]));
  for (const e of edges) if (adj.has(e.from) && adj.has(e.to)) adj.get(e.from).push(e.to);
  let index = 0;
  const idx = new Map();
  const low = new Map();
  const onStack = new Set();
  const stack = [];
  const result = [];
  for (const start of adj.keys()) {
    if (idx.has(start)) continue;
    const work = [[start, 0]];
    idx.set(start, index); low.set(start, index); index++;
    stack.push(start); onStack.add(start);
    while (work.length) {
      const frame = work[work.length - 1];
      const [v, i] = frame;
      const nbrs = adj.get(v);
      if (i < nbrs.length) {
        frame[1]++;
        const w = nbrs[i];
        if (!idx.has(w)) {
          idx.set(w, index); low.set(w, index); index++;
          stack.push(w); onStack.add(w);
          work.push([w, 0]);
        } else if (onStack.has(w)) {
          low.set(v, Math.min(low.get(v), idx.get(w)));
        }
      } else {
        work.pop();
        if (work.length) {
          const parent = work[work.length - 1][0];
          low.set(parent, Math.min(low.get(parent), low.get(v)));
        }
        if (low.get(v) === idx.get(v)) {
          const comp = [];
          let w;
          do { w = stack.pop(); onStack.delete(w); comp.push(w); } while (w !== v);
          result.push(comp);
        }
      }
    }
  }
  return result;
}

export function detectCycles(data, opts = { types: ['prerequisite'] }) {
  const ok = relationFilter(opts);
  const edges = data.relations.filter(ok);
  const comps = stronglyConnectedComponents(data.concepts.map((c) => c.id), edges);
  return comps.filter((c) => c.length > 1).map((c) => c.sort());
}

// 学習順序:前提知識の部分グラフをトポロジカルソートする。
// 循環は強連結成分として1グループにまとめ、警告として返す。
// 同じ段階内は「段階(最長前提チェーン長)→名称」で決定的に並べる。
export function learningPath(data, targetId, { types = ['prerequisite'], includeUnverified = true, hideUnderstood = false, threshold = UNDERSTOOD_THRESHOLD } = {}) {
  const { nodes, edges, distance, index } = extractPrerequisites(data, targetId, { types, includeUnverified });
  const comps = stronglyConnectedComponents(nodes, edges);
  const compOf = new Map();
  comps.forEach((comp, i) => comp.forEach((id) => compOf.set(id, i)));
  const cAdj = comps.map(() => new Set());
  const indeg = comps.map(() => 0);
  for (const e of edges) {
    const a = compOf.get(e.from);
    const b = compOf.get(e.to);
    if (a === b || cAdj[a].has(b)) continue;
    cAdj[a].add(b);
    indeg[b]++;
  }
  const level = comps.map(() => 0);
  const name = (id) => index.byId.get(id).name;
  const compName = (i) => comps[i].map(name).sort(jaCollator.compare)[0];
  let ready = comps.map((_, i) => i).filter((i) => indeg[i] === 0);
  const order = [];
  while (ready.length) {
    ready.sort((a, b) => level[a] - level[b] || jaCollator.compare(compName(a), compName(b)));
    const i = ready.shift();
    order.push(i);
    for (const j of cAdj[i]) {
      level[j] = Math.max(level[j], level[i] + 1);
      if (--indeg[j] === 0) ready.push(j);
    }
  }
  const steps = [];
  const cycles = [];
  for (const ci of order) {
    const members = comps[ci].slice().sort((a, b) => jaCollator.compare(name(a), name(b)));
    if (members.length > 1) cycles.push(members);
    for (const id of members) {
      const c = index.byId.get(id);
      const understood = c.understanding >= threshold;
      const isTarget = id === targetId;
      if (hideUnderstood && understood && !isTarget) continue;
      const via = edges.filter((e) => e.to === id).map((e) => e.from);
      steps.push({
        id,
        name: c.name,
        level: level[ci],
        distance: distance.get(id),
        understanding: c.understanding,
        understood,
        isTarget,
        inCycle: members.length > 1,
        requires: [...new Set(via)],
        unverifiedEdges: edges.filter((e) => e.to === id && e.status !== 'verified').length,
      });
    }
  }
  // 対象概念は必ず最後に置く(循環に含まれる場合も含めて)
  const ti = steps.findIndex((s) => s.isTarget);
  if (ti >= 0 && ti !== steps.length - 1) steps.push(steps.splice(ti, 1)[0]);
  return {
    targetId,
    steps,
    cycles,
    totalPrerequisites: nodes.size - 1,
    unverifiedEdgeCount: edges.filter((e) => e.status !== 'verified').length,
  };
}

// 階層ツリー:axis で親子の向きを定める
export const TREE_AXES = Object.freeze({
  hypernym: { label: '上位・下位概念', parentOf: (r) => ({ parent: r.from, child: r.to }) },
  component: { label: '全体・構成要素', parentOf: (r) => ({ parent: r.to, child: r.from }) },
  prerequisite: { label: '前提知識 → 発展先', parentOf: (r) => ({ parent: r.from, child: r.to }) },
  domain: { label: '分野別', parentOf: null },
});

export function buildTree(data, { axis = 'hypernym', includeUnverified = true, conceptFilter = null } = {}) {
  const visible = data.concepts.filter((c) => !conceptFilter || conceptFilter(c));
  const visibleIds = new Set(visible.map((c) => c.id));
  const byId = new Map(data.concepts.map((c) => [c.id, c]));
  const sortIds = (ids) => ids.sort((a, b) => jaCollator.compare(byId.get(a).name, byId.get(b).name));

  if (axis === 'domain') {
    const roots = data.domains.map((d) => ({
      group: true,
      id: `domain:${d.id}`,
      label: d.label,
      children: sortIds(visible.filter((c) => c.domain === d.id).map((c) => c.id)).map((id) => ({ id, children: [] })),
    })).filter((g) => g.children.length);
    const none = visible.filter((c) => !c.domain || !data.domains.some((d) => d.id === c.domain));
    if (none.length) roots.push({ group: true, id: 'domain:', label: '分野未設定', children: sortIds(none.map((c) => c.id)).map((id) => ({ id, children: [] })) });
    return { roots, isolated: [] };
  }

  const def = TREE_AXES[axis];
  if (!def) throw new Error(`未対応の軸: ${axis}`);
  const ok = relationFilter({ types: [axis], includeUnverified });
  const children = new Map();
  const hasParent = new Set();
  const involved = new Set();
  for (const r of data.relations) {
    if (!ok(r)) continue;
    const { parent, child } = def.parentOf(r);
    if (!visibleIds.has(parent) || !visibleIds.has(child)) continue;
    if (!children.has(parent)) children.set(parent, []);
    children.get(parent).push(child);
    hasParent.add(child);
    involved.add(parent); involved.add(child);
  }
  for (const list of children.values()) sortIds(list);

  const expanded = new Set();
  const build = (id, path) => {
    if (path.has(id)) return { id, children: [], cycle: true };
    if (expanded.has(id)) return { id, children: [], duplicate: true, hasChildren: (children.get(id) || []).length > 0 };
    expanded.add(id);
    path.add(id);
    const node = { id, children: (children.get(id) || []).map((ch) => build(ch, path)) };
    path.delete(id);
    return node;
  };
  let rootIds = sortIds([...involved].filter((id) => !hasParent.has(id)));
  const roots = rootIds.map((id) => build(id, new Set()));
  // 循環のみで構成され根を持たない成分も表示する
  for (const id of sortIds([...involved])) {
    if (!expanded.has(id)) roots.push(build(id, new Set()));
  }
  const isolated = sortIds(visible.filter((c) => !involved.has(c.id)).map((c) => c.id));
  return { roots, isolated };
}

// 指定概念から depth ステップ以内の近傍(グラフのフォーカス表示用、向きは無視)
export function neighborhood(data, centerId, depth = 1, filter = () => true) {
  const idx = buildIndex(data);
  const seen = new Map([[centerId, 0]]);
  let frontier = [centerId];
  for (let d = 1; d <= depth; d++) {
    const next = [];
    for (const id of frontier) {
      for (const r of [...(idx.out.get(id) || []), ...(idx.in.get(id) || [])]) {
        if (!filter(r)) continue;
        const other = r.from === id ? r.to : r.from;
        if (!seen.has(other)) { seen.set(other, d); next.push(other); }
      }
    }
    frontier = next;
  }
  return seen;
}

export function relationsOf(data, id) {
  const groups = [];
  for (const key of Object.keys(RELATION_TYPES)) {
    const def = RELATION_TYPES[key];
    const outgoing = data.relations.filter((r) => r.type === key && r.from === id);
    const incoming = data.relations.filter((r) => r.type === key && r.to === id);
    if (def.symmetric) {
      const all = [...outgoing.map((r) => ({ r, other: r.to })), ...incoming.map((r) => ({ r, other: r.from }))];
      if (all.length) groups.push({ type: key, label: def.outLabel, items: all });
    } else {
      if (incoming.length) groups.push({ type: key, label: def.inLabel, items: incoming.map((r) => ({ r, other: r.from })) });
      if (outgoing.length) groups.push({ type: key, label: def.outLabel, items: outgoing.map((r) => ({ r, other: r.to })) });
    }
  }
  return groups;
}

export function degreeMap(data) {
  const m = new Map(data.concepts.map((c) => [c.id, 0]));
  for (const r of data.relations) {
    if (r.status === 'rejected') continue;
    if (m.has(r.from)) m.set(r.from, m.get(r.from) + 1);
    if (m.has(r.to)) m.set(r.to, m.get(r.to) + 1);
  }
  return m;
}
