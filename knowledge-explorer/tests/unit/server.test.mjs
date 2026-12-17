import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { createAppServer } from '../../server.mjs';

let server;
let base;
before(async () => {
  server = createAppServer();
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  base = `http://127.0.0.1:${server.address().port}`;
});
after(() => server.close());

test('index.html と JS・JSON を正しい Content-Type で配信', async () => {
  const r = await fetch(`${base}/`);
  assert.equal(r.status, 200);
  assert.match(r.headers.get('content-type'), /text\/html/);
  assert.match(await r.text(), /Knowledge Explorer/);
  assert.match((await fetch(`${base}/js/app.js`)).headers.get('content-type'), /javascript/);
  const s = await fetch(`${base}/data/sample-data.json`);
  assert.equal(s.status, 200);
  assert.equal((await s.json()).format, 'knowledge-explorer');
});

test('存在しないパスは 404、POST は 405、ディレクトリ外は拒否', async () => {
  assert.equal((await fetch(`${base}/nope.html`)).status, 404);
  assert.equal((await fetch(`${base}/`, { method: 'POST' })).status, 405);
  for (const p of ['/..%2fpackage.json', '/%2e%2e/server.mjs', '/js/..%2f..%2fserver.mjs']) {
    const r = await fetch(base + p);
    assert.ok([403, 404].includes(r.status), `${p} → ${r.status}`);
    assert.doesNotMatch(await r.text(), /createAppServer|"scripts"/);
  }
});
