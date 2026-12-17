// テスト用の小さなデータを組み立てる補助関数
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

export function concept(id, name = id, extra = {}) {
  return { id, name, domain: 'cs', ...extra };
}
export function rel(id, type, from, to, extra = {}) {
  return { id, type, from, to, ...extra };
}
export function dataset(concepts, relations = []) {
  return { format: 'knowledge-explorer', schemaVersion: 1, concepts, relations };
}
export function loadSample() {
  return JSON.parse(readFileSync(fileURLToPath(new URL('../../app/data/sample-data.json', import.meta.url)), 'utf8'));
}
