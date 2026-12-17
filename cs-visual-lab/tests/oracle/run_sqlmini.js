// 標準入力の JSON 配列 [{tables, query}] を実行し、結果を JSON で出力する(SQLite 照合用)
'use strict';
const sql = require('../../js/logic/sqlmini.js');
let buf = '';
process.stdin.on('data', d => buf += d);
process.stdin.on('end', () => {
  const cases = JSON.parse(buf);
  const out = cases.map(c => { const r = sql.run(c); return r.ok ? { ok: true, rows: r.result.rows, verified: sql.verify(c, r).ok } : { ok: false, errors: r.errors }; });
  process.stdout.write(JSON.stringify(out));
});
