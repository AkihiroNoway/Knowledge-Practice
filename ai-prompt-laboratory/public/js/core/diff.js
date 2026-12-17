// 行単位の差分(LCS)。大きすぎる入力は計算量を抑えるため簡易比較にフォールバックする。
const MAX_CELLS = 4_000_000;

export function diffLines(a, b) {
  const A = String(a ?? '').split(/\r?\n/);
  const B = String(b ?? '').split(/\r?\n/);
  // 先頭・末尾の共通部分を除外
  let start = 0;
  while (start < A.length && start < B.length && A[start] === B[start]) start++;
  let endA = A.length - 1, endB = B.length - 1;
  while (endA >= start && endB >= start && A[endA] === B[endB]) { endA--; endB--; }
  const head = A.slice(0, start).map((t) => ({ type: 'same', text: t }));
  const tail = A.slice(endA + 1).map((t) => ({ type: 'same', text: t }));
  const midA = A.slice(start, endA + 1);
  const midB = B.slice(start, endB + 1);
  let mid;
  if (midA.length * midB.length > MAX_CELLS) {
    mid = [...midA.map((t) => ({ type: 'del', text: t })), ...midB.map((t) => ({ type: 'add', text: t }))];
  } else {
    mid = lcsDiff(midA, midB);
  }
  return [...head, ...mid, ...tail];
}

function lcsDiff(A, B) {
  const n = A.length, m = B.length;
  const dp = Array.from({ length: n + 1 }, () => new Uint32Array(m + 1));
  for (let i = n - 1; i >= 0; i--) {
    for (let j = m - 1; j >= 0; j--) {
      dp[i][j] = A[i] === B[j] ? dp[i + 1][j + 1] + 1 : Math.max(dp[i + 1][j], dp[i][j + 1]);
    }
  }
  const out = [];
  let i = 0, j = 0;
  while (i < n && j < m) {
    if (A[i] === B[j]) { out.push({ type: 'same', text: A[i] }); i++; j++; }
    else if (dp[i + 1][j] >= dp[i][j + 1]) { out.push({ type: 'del', text: A[i] }); i++; }
    else { out.push({ type: 'add', text: B[j] }); j++; }
  }
  while (i < n) out.push({ type: 'del', text: A[i++] });
  while (j < m) out.push({ type: 'add', text: B[j++] });
  return out;
}

export function diffStats(parts) {
  let add = 0, del = 0, same = 0;
  for (const p of parts) { if (p.type === 'add') add++; else if (p.type === 'del') del++; else same++; }
  return { add, del, same };
}
