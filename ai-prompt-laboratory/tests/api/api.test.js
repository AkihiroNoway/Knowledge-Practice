import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { startServer } from './helpers.js';

let s;
const W = '/api/ws/main';
before(async () => { s = await startServer({ env: { LAB_ENABLE_MOCK: '1' } }); });
after(async () => { await s.close(); fs.rmSync(s.dir, { recursive: true, force: true }); });

async function mkPrompt(extra = {}) {
  const p = await s.post(`${W}/prompts`, { title: 'テスト', taskType: '要約', tags: 'a, b,a', ...extra });
  assert.equal(p.status, 201, JSON.stringify(p.body));
  const v = await s.post(`${W}/versions`, { promptId: p.body.id, body: '{{x}}を要約', variables: [{ name: 'x', description: '', defaultValue: 'D', required: true }] });
  assert.equal(v.status, 201, JSON.stringify(v.body));
  return { p: p.body, v: v.body };
}

test('health と初期ワークスペース(既定ルーブリック7観点、実データは空)', async () => {
  const h = await s.get('/api/health');
  assert.equal(h.status, 200);
  assert.equal(h.body.providers.openai, false);
  const d = await s.get(W);
  assert.equal(d.body.kind, 'real');
  assert.equal(d.body.prompts.length, 0);
  assert.deepEqual(d.body.rubrics[0].criteria.map((c) => c.label), ['正確性', '指示遵守', '網羅性', '論理性', '実用性', '成果物完成度', '再現性']);
});

test('サンプルと実データの分離', async () => {
  const smp = await s.get('/api/ws/sample');
  assert.equal(smp.body.kind, 'sample');
  assert.ok(smp.body.prompts.length > 0);
  const main = await s.get(W);
  assert.ok(!main.body.prompts.some((p) => p.id.startsWith('p_sample')));
  assert.equal((await s.get('/api/ws/other')).status, 404);
  assert.equal((await s.get('/api/ws/__proto__')).status, 404);
});

test('プロンプト: 正常系・タグ正規化・入力検証(必須/長さ/型/列挙)', async () => {
  const { p } = await mkPrompt();
  assert.deepEqual(p.tags, ['a', 'b']);
  assert.equal(p.status, 'draft');
  let r = await s.post(`${W}/prompts`, { title: '   ' });
  assert.equal(r.status, 400); assert.match(r.body.error, /タイトルは必須/);
  r = await s.post(`${W}/prompts`, { title: 'x'.repeat(201) });
  assert.equal(r.status, 400); assert.match(r.body.error, /200文字以内/);
  assert.equal((await s.post(`${W}/prompts`, { title: 'x'.repeat(200) })).status, 201, '境界値200文字は可');
  r = await s.post(`${W}/prompts`, { title: 1 });
  assert.equal(r.status, 400);
  r = await s.post(`${W}/prompts`, { title: 'x', status: 'deleted' });
  assert.equal(r.status, 400);
  r = await s.post(`${W}/prompts`, { title: 'x', evil: '<script>', id: 'p_fixed' });
  assert.equal(r.status, 201); assert.equal(r.body.evil, undefined); assert.notEqual(r.body.id, 'p_fixed');
  r = await s.call('POST', `${W}/prompts`, '{broken');
  assert.equal(r.status, 400); assert.match(r.body.error, /JSON/);
  r = await s.call('POST', `${W}/prompts`, 'title=x', { 'content-type': 'application/x-www-form-urlencoded' });
  assert.equal(r.status, 415);
});

test('バージョン: 自動採番・本文不変・変数名検証・存在しない親', async () => {
  const { p, v } = await mkPrompt();
  assert.equal(v.versionNo, 1);
  const v2 = await s.post(`${W}/versions`, { promptId: p.id, body: 'v2 {{x}}', parentVersionId: v.id });
  assert.equal(v2.body.versionNo, 2);
  let r = await s.put(`${W}/versions/${v.id}`, { ...v, body: '書き換え' });
  assert.equal(r.status, 409);
  r = await s.put(`${W}/versions/${v.id}`, { ...v, status: 'adopted', changeNote: '採用' });
  assert.equal(r.status, 200); assert.equal(r.body.status, 'adopted'); assert.equal(r.body.versionNo, 1);
  r = await s.post(`${W}/versions`, { promptId: p.id, body: 'x', variables: [{ name: 'a b' }] });
  assert.equal(r.status, 400);
  r = await s.post(`${W}/versions`, { promptId: p.id, body: 'x', variables: [{ name: 'a' }, { name: 'a' }] });
  assert.equal(r.status, 400); assert.match(r.body.error, /重複/);
  r = await s.post(`${W}/versions`, { promptId: 'p_none', body: 'x' });
  assert.equal(r.status, 400);
  r = await s.post(`${W}/versions`, { promptId: p.id, body: '' });
  assert.equal(r.status, 400);
});

test('実験・実行記録・評価・ブラインド評価・参照整合性', async () => {
  const { p, v } = await mkPrompt();
  let r = await s.post(`${W}/experiments`, { title: 'E', promptVersionIds: [], targets: [] });
  assert.equal(r.status, 400); assert.equal(r.body.details.length, 2);
  r = await s.post(`${W}/experiments`, { title: 'E', promptVersionIds: [v.id], targets: [{ id: 't1', provider: 'openai', model: 'm', settings: { temperature: 3 } }] });
  assert.equal(r.status, 400, 'temperature の上限超過');
  r = await s.post(`${W}/experiments`, { title: 'E', promptVersionIds: [v.id], repetitions: 21, targets: [{ id: 't1', provider: 'openai', model: 'm' }] });
  assert.equal(r.status, 400, '反復回数の上限超過');
  const exp = (await s.post(`${W}/experiments`, { title: 'E', taskType: '要約', promptVersionIds: [v.id], repetitions: 2, rubricId: 'rb_default', targets: [{ id: 't1', provider: 'openai', model: 'm', settings: { temperature: 0 } }, { id: 't2', provider: 'anthropic', model: 'n' }] })).body;
  assert.equal(exp.targets[0].settings.temperature, 0, '0 は有効な値');

  const base = { experimentId: exp.id, targetId: 't1', promptVersionId: v.id, inputText: 'D を要約', provider: 'openai', model: 'm', executedAt: new Date().toISOString() };
  r = await s.post(`${W}/runs`, { ...base, output: '' });
  assert.equal(r.status, 400, '正常時は出力必須');
  r = await s.post(`${W}/runs`, { ...base, status: 'error', errorMessage: 'timeout', output: '' });
  assert.equal(r.status, 201, 'エラー時は出力なしで可');
  r = await s.post(`${W}/runs`, { ...base, output: 'o', executedAt: '2099-01-01T00:00:00Z' });
  assert.equal(r.status, 400, '未来日時');
  r = await s.post(`${W}/runs`, { ...base, output: 'o', durationSec: -1 });
  assert.equal(r.status, 400, '負の所要時間');
  r = await s.post(`${W}/runs`, { ...base, output: 'o', targetId: 'tx' });
  assert.equal(r.status, 400, '実験にない対象');
  const run1 = (await s.post(`${W}/runs`, { ...base, output: '出力1', durationSec: 0, fixMinutes: 5, cost: 0 })).body;
  assert.equal(run1.promptId, p.id); assert.equal(run1.durationSec, 0); assert.equal(run1.costSource, 'manual');
  const run2 = (await s.post(`${W}/runs`, { ...base, targetId: 't2', provider: 'anthropic', model: 'n', output: '出力2' })).body;

  // 評価: 尺度外・観点外・全空
  r = await s.post(`${W}/evaluations`, { runId: run1.id, rubricId: 'rb_default', scores: { accuracy: 6 } });
  assert.equal(r.status, 400);
  r = await s.post(`${W}/evaluations`, { runId: run1.id, rubricId: 'rb_default', scores: { unknown: 3 } });
  assert.equal(r.status, 400);
  r = await s.post(`${W}/evaluations`, { runId: run1.id, rubricId: 'rb_default', scores: { accuracy: null } });
  assert.equal(r.status, 400);
  r = await s.post(`${W}/evaluations`, { runId: run1.id, rubricId: 'rb_default', scores: { accuracy: 1, logic: 5, coverage: '' } });
  assert.equal(r.status, 201); assert.equal(r.body.scores.coverage, null);

  // ブラインド評価: 2件未満は不可、提示順は固定、開示は取り消せない
  r = await s.post(`${W}/blindSessions`, { title: 'B', rubricId: 'rb_default', runIds: [run1.id] });
  assert.equal(r.status, 400);
  const bs = (await s.post(`${W}/blindSessions`, { title: 'B', rubricId: 'rb_default', evaluator: 'X', runIds: [run1.id, run2.id] })).body;
  assert.deepEqual([...bs.runIds].sort(), [run1.id, run2.id].sort());
  const ev = await s.post(`${W}/evaluations`, { runId: run2.id, rubricId: 'rb_default', sessionId: bs.id, evaluator: 'X', scores: { accuracy: 4 } });
  assert.equal(ev.status, 201); assert.equal(ev.body.blind, true);
  r = await s.post(`${W}/evaluations`, { runId: run2.id, rubricId: 'rb_default', sessionId: bs.id, evaluator: 'X', scores: { accuracy: 2 } });
  assert.equal(r.status, 409, '同一セッション・同一評価者の重複');
  r = await s.put(`${W}/blindSessions/${bs.id}`, { ...bs, runIds: [run2.id, run1.id], revealed: true });
  assert.deepEqual(r.body.runIds, bs.runIds); assert.equal(r.body.revealed, true);
  r = await s.put(`${W}/blindSessions/${bs.id}`, { ...bs, revealed: false });
  assert.equal(r.body.revealed, true);
  r = await s.put(`${W}/evaluations/${ev.body.id}`, { ...ev.body, scores: { accuracy: 5 } });
  assert.equal(r.body.blind, false, '開示後の編集は非ブラインド扱い');

  // 参照中の削除は拒否、実験は cascade が必要
  assert.equal((await s.del(`${W}/prompts/${p.id}`)).status, 409);
  assert.equal((await s.del(`${W}/versions/${v.id}`)).status, 409);
  assert.equal((await s.del(`${W}/rubrics/rb_default`)).status, 409);
  r = await s.del(`${W}/experiments/${exp.id}`);
  assert.equal(r.status, 409); assert.equal(r.body.code, 'NEEDS_CASCADE');
  r = await s.del(`${W}/experiments/${exp.id}?cascade=1`);
  assert.equal(r.status, 200);
  const d = (await s.get(W)).body;
  assert.ok(!d.runs.some((x) => x.experimentId === exp.id));
  assert.ok(!d.evaluations.some((e) => e.runId === run1.id));
  assert.ok(d.blindSessions.find((x) => x.id === bs.id).runIds.length === 0);
  assert.equal((await s.del(`${W}/runs/r_none`)).status, 404);
  assert.equal((await s.del(`${W}/runs/..%2Fx`)).status, 400);
});

test('ルーブリック: 評価済みは尺度変更・観点削除不可', async () => {
  const rb = (await s.post(`${W}/rubrics`, { name: 'R', scaleMin: 0, scaleMax: 10, criteria: [{ key: 'q', label: '品質' }, { key: 'r', label: '速さ' }] })).body;
  assert.equal((await s.post(`${W}/rubrics`, { name: 'R', scaleMin: 5, scaleMax: 5, criteria: [{ key: 'q', label: 'q' }] })).status, 400);
  assert.equal((await s.post(`${W}/rubrics`, { name: 'R', criteria: [{ key: '1x', label: 'q' }] })).status, 400);
  const { v } = await mkPrompt();
  const run = (await s.post(`${W}/runs`, { promptVersionId: v.id, inputText: 'i', output: 'o', provider: 'other', model: 'x', executedAt: new Date().toISOString() })).body;
  assert.equal((await s.post(`${W}/evaluations`, { runId: run.id, rubricId: rb.id, scores: { q: 0 } })).status, 201, '最小値0');
  assert.equal((await s.put(`${W}/rubrics/${rb.id}`, { ...rb, scaleMax: 5 })).status, 409);
  assert.equal((await s.put(`${W}/rubrics/${rb.id}`, { ...rb, criteria: [rb.criteria[0]] })).status, 409);
  assert.equal((await s.put(`${W}/rubrics/${rb.id}`, { ...rb, criteria: [...rb.criteria, { key: 's', label: '追加' }] })).status, 200, '観点の追加は可');
});

test('単価表によるコスト推定・設定の検証', async () => {
  const cur = (await s.get(W)).body.settings;
  let r = await s.put(`${W}/settings`, { ...cur, prices: [{ provider: 'openai', model: 'gpt-x', inputPer1M: 1000, outputPer1M: 2000 }] });
  assert.equal(r.status, 200);
  r = await s.put(`${W}/settings`, { ...cur, prices: [{ provider: 'openai', model: '', inputPer1M: -1 }] });
  assert.equal(r.status, 400);
  const run = (await s.post(`${W}/runs`, { inputText: 'i', output: 'o', provider: 'openai', model: 'GPT-X', inputTokens: 1000, outputTokens: 500, executedAt: new Date().toISOString() })).body;
  assert.equal(run.cost, 2); assert.equal(run.costSource, 'estimated');
});

test('API実行: キー未設定は400、モックは記録可能、機密プロンプトは403', async () => {
  let r = await s.post(`${W}/llm/complete`, { provider: 'openai', model: 'gpt', prompt: 'hi' });
  assert.equal(r.status, 400); assert.match(r.body.error, /APIキー/);
  r = await s.post(`${W}/llm/complete`, { provider: 'openai', model: 'mock-1', prompt: 'こんにちは' });
  assert.equal(r.status, 200); assert.match(r.body.output, /疑似応答/); assert.ok(r.body.durationSec >= 0);
  const { p } = await mkPrompt({ sensitivity: 'confidential' });
  r = await s.post(`${W}/llm/complete`, { provider: 'openai', model: 'mock-1', prompt: 'x', promptId: p.id });
  assert.equal(r.status, 403);
});

test('セキュリティ: ホスト名・オリジン検査、パストラバーサル、セキュリティヘッダー', async () => {
  const http = await import('node:http');
  const status = await new Promise((resolve, reject) => {
    const req = http.request(s.base + '/api/health', { headers: { host: 'evil.example.com' } }, (res) => { res.resume(); resolve(res.statusCode); });
    req.on('error', reject); req.end();
  });
  assert.equal(status, 403, 'DNSリバインディング対策');
  let r;
  r = await s.call('POST', `${W}/prompts`, { title: 'x' }, { origin: 'http://evil.example.com' });
  assert.equal(r.status, 403);
  r = await s.get('/../server/index.js');
  assert.notEqual(r.status, 200);
  r = await s.get('/%2e%2e/package.json');
  assert.ok([403, 404].includes(r.status));
  r = await s.get('/');
  assert.match(r.headers.get('content-security-policy'), /default-src 'self'/);
  assert.equal(r.headers.get('x-frame-options'), 'DENY');
  r = await s.get(`${W}/backups/..%2F..%2Fx.json/download`);
  assert.ok([400, 404].includes(r.status));
});

test('エクスポート→インポート(置換/統合)・検証・サンプル混入防止', async () => {
  const exp = await s.get(`${W}/export`);
  assert.equal(exp.status, 200);
  assert.match(exp.headers.get('content-disposition'), /attachment/);
  assert.equal(exp.body.app, 'ai-prompt-laboratory');
  assert.ok(!JSON.stringify(exp.body).includes('API_KEY'));
  const before = (await s.get(W)).body;

  // 不正データは拒否し、既存データは変わらない
  let r = await s.post(`${W}/import`, { mode: 'replace', data: { prompts: [{ id: 'bad id!', title: 'x' }] } });
  assert.equal(r.status, 400); assert.ok(r.body.details.length > 0);
  r = await s.post(`${W}/import`, { mode: 'replace', data: [] });
  assert.equal(r.status, 400);
  assert.equal((await s.get(W)).body.prompts.length, before.prompts.length);

  // サンプルのエクスポートを実データへ: 確認が必要
  const sample = (await s.get('/api/ws/sample/export')).body;
  r = await s.post(`${W}/import`, { mode: 'replace', data: sample });
  assert.equal(r.status, 409); assert.equal(r.body.code, 'SAMPLE_TO_REAL');

  // 置換 → 元に戻る
  r = await s.post(`${W}/import`, { mode: 'replace', data: exp.body });
  assert.equal(r.status, 200, JSON.stringify(r.body)); assert.deepEqual(r.body.integrity, []);
  const after1 = (await s.get(W)).body;
  assert.deepEqual(after1.prompts.map((x) => x.id), before.prompts.map((x) => x.id));
  assert.deepEqual(after1.versions, before.versions);

  // 統合: 既存IDはスキップ
  r = await s.post(`${W}/import`, { mode: 'merge', data: exp.body });
  assert.equal(r.status, 200); assert.equal(r.body.added.prompts, 0); assert.equal(r.body.skipped.prompts, before.prompts.length);
});

test('バックアップ・復元: 削除前の自動バックアップから復元できる', async () => {
  const { p } = await mkPrompt({ title: '復元対象' });
  await s.post(`${W}/prompts`, { title: '削除するもの' });
  const target = (await s.get(W)).body.prompts.find((x) => x.title === '削除するもの');
  await s.post(`${W}/backups`);
  assert.equal((await s.del(`${W}/prompts/${target.id}`)).status, 200);
  const list = (await s.get(`${W}/backups`)).body;
  const pre = list.find((b) => b.reason === 'before-delete-prompts');
  assert.ok(pre, JSON.stringify(list.map((b) => b.reason)));
  assert.ok(list.some((b) => b.reason === 'manual'));
  const r = await s.post(`${W}/backups/${pre.name}/restore`);
  assert.equal(r.status, 200);
  const d = (await s.get(W)).body;
  assert.ok(d.prompts.some((x) => x.id === target.id));
  assert.ok(d.prompts.some((x) => x.id === p.id));
  assert.ok((await s.get(`${W}/backups`)).body.some((b) => b.reason === 'before-restore'));
  assert.equal((await s.post(`${W}/backups/nope.json/restore`)).status, 404);
  assert.equal((await s.post(`${W}/reset`)).status, 403, '実データの初期化は不可');
  assert.equal((await s.post('/api/ws/sample/reset')).status, 200);
});

test('同時書き込みでも欠落しない(直列化)', async () => {
  const n = 25;
  const before = (await s.get(W)).body.prompts.length;
  const res = await Promise.all(Array.from({ length: n }, (_, i) => s.post(`${W}/prompts`, { title: `並列${i}` })));
  assert.ok(res.every((r) => r.status === 201));
  assert.equal((await s.get(W)).body.prompts.length, before + n);
});

test('再起動後の状態復元と、破損ファイルを上書きしないこと', async () => {
  const s2 = await startServer();
  const { p } = await (async () => { const r = await s2.post(`${W}/prompts`, { title: '永続化確認' }); return { p: r.body }; })();
  await s2.close();
  const s3 = await startServer({ dataDir: s2.dir });
  const d = (await s3.get(W)).body;
  assert.ok(d.prompts.some((x) => x.id === p.id), '再起動後も残る');
  await s3.close();
  // 破損させる
  const file = path.join(s2.dir, 'workspaces', 'main.json');
  fs.writeFileSync(file, '{ broken json');
  const s4 = await startServer({ dataDir: s2.dir });
  let r = await s4.get(W);
  assert.equal(r.status, 503); assert.equal(r.body.code, 'DATA_CORRUPT');
  r = await s4.post(`${W}/prompts`, { title: 'x' });
  assert.equal(r.status, 503);
  assert.equal(fs.readFileSync(file, 'utf8'), '{ broken json', '破損ファイルは上書きされない');
  // バックアップから復元(日次バックアップは最初の更新時に作成済み)
  const list = (await s4.get(`${W}/backups`)).body;
  assert.ok(list.length > 0);
  r = await s4.post(`${W}/backups/${list[list.length - 1].name}/restore`);
  assert.equal(r.status, 200);
  assert.equal((await s4.get(W)).status, 200);
  assert.ok((await s4.get(`${W}/backups`)).body.some((b) => b.reason === 'corrupt'), '破損ファイルは退避される');
  await s4.close();
  fs.rmSync(s2.dir, { recursive: true, force: true });
});
