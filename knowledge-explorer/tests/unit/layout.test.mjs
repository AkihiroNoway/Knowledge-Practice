import { test } from 'node:test';
import assert from 'node:assert/strict';
import { forceLayout } from '../../app/js/layout.js';
import { loadSample } from './helpers.mjs';

test('配置は決定的で、すべての座標が有限値', () => {
  const d = loadSample();
  const nodes = d.concepts.map((c) => ({ id: c.id, group: c.domain }));
  const a = forceLayout(nodes, d.relations, { width: 1000, height: 700 });
  const b = forceLayout(nodes, d.relations, { width: 1000, height: 700 });
  assert.deepEqual([...a], [...b]);
  for (const p of a.values()) { assert.ok(Number.isFinite(p.x) && Number.isFinite(p.y)); assert.ok(p.x >= 0 && p.x <= 1000 && p.y >= 0 && p.y <= 700); }
});

test('ノード寸法を与えると矩形の重なりを解消する', () => {
  const d = loadSample();
  const nodes = d.concepts.map((c) => ({ id: c.id, group: c.domain, w: 100, h: 28 }));
  const pos = forceLayout(nodes, d.relations, { width: 1100, height: 720 });
  const P = [...pos.values()];
  let overlaps = 0;
  for (let i = 0; i < P.length; i++) for (let j = i + 1; j < P.length; j++) if (Math.abs(P[i].x - P[j].x) < 100 && Math.abs(P[i].y - P[j].y) < 28) overlaps++;
  assert.equal(overlaps, 0);
});

test('境界値: 0件・1件・同一座標の多数ノード', () => {
  assert.equal(forceLayout([], []).size, 0);
  assert.equal(forceLayout([{ id: 'a' }], []).size, 1);
  const many = Array.from({ length: 30 }, (_, i) => ({ id: `n${i}` }));
  const prev = new Map(many.map((n) => [n.id, { x: 5, y: 5 }]));
  for (const p of forceLayout(many, [], { previous: prev }).values()) assert.ok(Number.isFinite(p.x));
});
