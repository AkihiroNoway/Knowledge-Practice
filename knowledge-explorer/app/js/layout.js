// 力学モデルによるグラフ配置(依存ライブラリなし・乱数シード固定で再現可能)

export function seededRandom(seed = 1) {
  let s = seed >>> 0 || 1;
  return () => {
    s ^= s << 13; s >>>= 0;
    s ^= s >> 17;
    s ^= s << 5; s >>>= 0;
    return s / 4294967296;
  };
}

// nodes: [{id, group}], edges: [{from, to}]
// 戻り値: Map(id → {x, y})。座標は (0,0)〜(width,height) に収まる
export function forceLayout(nodes, edges, { width = 1200, height = 800, iterations = 300, seed = 7, previous = null } = {}) {
  const rand = seededRandom(seed);
  const n = nodes.length;
  const pos = new Map();
  if (!n) return pos;
  const groups = [...new Set(nodes.map((d) => d.group || ''))];
  const cx = width / 2;
  const cy = height / 2;
  const groupCenter = new Map(groups.map((g, i) => {
    const a = (2 * Math.PI * i) / Math.max(1, groups.length);
    const r = groups.length > 1 ? Math.min(width, height) * 0.36 : 0;
    return [g, { x: cx + r * Math.cos(a), y: cy + r * Math.sin(a) }];
  }));
  const P = nodes.map((d) => {
    const prev = previous && previous.get(d.id);
    if (prev) return { id: d.id, x: prev.x, y: prev.y, g: groupCenter.get(d.group || '') };
    const gc = groupCenter.get(d.group || '');
    return { id: d.id, x: gc.x + (rand() - 0.5) * 120, y: gc.y + (rand() - 0.5) * 120, g: gc };
  });
  const index = new Map(P.map((p, i) => [p.id, i]));
  const E = edges.map((e) => [index.get(e.from), index.get(e.to)]).filter(([a, b]) => a !== undefined && b !== undefined && a !== b);
  const area = width * height;
  const k = Math.sqrt(area / n) * 0.9;
  let temp = Math.min(width, height) / 8;
  const cool = temp / (iterations + 1);
  const dx = new Float64Array(n);
  const dy = new Float64Array(n);
  for (let it = 0; it < iterations; it++) {
    dx.fill(0); dy.fill(0);
    for (let i = 0; i < n; i++) {
      for (let j = i + 1; j < n; j++) {
        let ddx = P[i].x - P[j].x;
        let ddy = P[i].y - P[j].y;
        let d2 = ddx * ddx + ddy * ddy;
        if (d2 < 0.01) { ddx = rand() - 0.5; ddy = rand() - 0.5; d2 = 0.01; }
        const f = (k * k) / d2;
        dx[i] += ddx * f; dy[i] += ddy * f;
        dx[j] -= ddx * f; dy[j] -= ddy * f;
      }
    }
    for (const [a, b] of E) {
      const ddx = P[a].x - P[b].x;
      const ddy = P[a].y - P[b].y;
      const d = Math.sqrt(ddx * ddx + ddy * ddy) || 0.01;
      const f = d / k;
      dx[a] -= ddx * f; dy[a] -= ddy * f;
      dx[b] += ddx * f; dy[b] += ddy * f;
    }
    for (let i = 0; i < n; i++) {
      // 分野ごとのまとまりを保つ弱い引力
      dx[i] += (P[i].g.x - P[i].x) * 0.04 * k / 10;
      dy[i] += (P[i].g.y - P[i].y) * 0.04 * k / 10;
      const d = Math.sqrt(dx[i] * dx[i] + dy[i] * dy[i]) || 1;
      const step = Math.min(d, temp);
      P[i].x += (dx[i] / d) * step;
      P[i].y += (dy[i] / d) * step;
    }
    temp = Math.max(temp - cool, 0.5);
  }
  // 画面に収める
  let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity;
  for (const p of P) { minX = Math.min(minX, p.x); minY = Math.min(minY, p.y); maxX = Math.max(maxX, p.x); maxY = Math.max(maxY, p.y); }
  const margin = 60;
  const sx = (width - 2 * margin) / Math.max(1, maxX - minX);
  const sy = (height - 2 * margin) / Math.max(1, maxY - minY);
  const s = Math.min(sx, sy, 1.5);
  // 縦横比を保ったまま width × height に収める
  const ox = (width - (maxX - minX) * s) / 2;
  const oy = (height - (maxY - minY) * s) / 2;
  for (const p of P) { p.x = ox + (p.x - minX) * s; p.y = oy + (p.y - minY) * s; }
  // ノード矩形の重なりを解消する(w, h が与えられた場合)
  if (nodes.some((d) => d.w)) {
    const gap = 10;
    for (let pass = 0; pass < 80; pass++) {
      let moved = false;
      for (let i = 0; i < n; i++) {
        for (let j = i + 1; j < n; j++) {
          const wi = (nodes[i].w || 60) / 2 + (nodes[j].w || 60) / 2 + gap;
          const hi = (nodes[i].h || 28) / 2 + (nodes[j].h || 28) / 2 + gap;
          const ddx = P[j].x - P[i].x;
          const ddy = P[j].y - P[i].y;
          const ox = wi - Math.abs(ddx);
          const oy = hi - Math.abs(ddy);
          if (ox > 0 && oy > 0) {
            moved = true;
            // 重なりの小さい軸方向に半分ずつ押し離す
            if (ox / wi < oy / hi) {
              const sgn = ddx === 0 ? (rand() < 0.5 ? -1 : 1) : Math.sign(ddx);
              P[i].x -= (sgn * ox) / 2; P[j].x += (sgn * ox) / 2;
            } else {
              const sgn = ddy === 0 ? (rand() < 0.5 ? -1 : 1) : Math.sign(ddy);
              P[i].y -= (sgn * oy) / 2; P[j].y += (sgn * oy) / 2;
            }
          }
        }
      }
      if (!moved) break;
    }
  }
  for (const p of P) pos.set(p.id, { x: p.x, y: p.y });
  return pos;
}
