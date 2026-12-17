// 基本統計(null/undefined/NaN は除外して計算)
export const nums = (arr) => arr.filter((x) => typeof x === 'number' && Number.isFinite(x));

export function mean(arr) {
  const a = nums(arr);
  return a.length ? a.reduce((s, x) => s + x, 0) / a.length : null;
}

/** 標本標準偏差(n-1)。要素2未満は null */
export function stddev(arr) {
  const a = nums(arr);
  if (a.length < 2) return null;
  const m = mean(a);
  return Math.sqrt(a.reduce((s, x) => s + (x - m) ** 2, 0) / (a.length - 1));
}

export function median(arr) {
  const a = nums(arr).sort((x, y) => x - y);
  if (!a.length) return null;
  const mid = Math.floor(a.length / 2);
  return a.length % 2 ? a[mid] : (a[mid - 1] + a[mid]) / 2;
}

export function sum(arr) {
  const a = nums(arr);
  return a.length ? a.reduce((s, x) => s + x, 0) : null;
}

/** 変動係数 = 標準偏差 / 平均。平均0や算出不能は null */
export function cv(arr) {
  const m = mean(arr), s = stddev(arr);
  return m && s !== null ? s / Math.abs(m) : null;
}

export function groupBy(arr, keyFn) {
  const map = new Map();
  for (const item of arr) {
    const k = keyFn(item);
    if (!map.has(k)) map.set(k, []);
    map.get(k).push(item);
  }
  return map;
}

export function round(x, digits = 1) {
  if (x === null || x === undefined || !Number.isFinite(x)) return null;
  const f = 10 ** digits;
  return Math.round(x * f) / f;
}
