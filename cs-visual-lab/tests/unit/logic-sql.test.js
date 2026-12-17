// ミニSQLエンジンの単体テスト
'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const sql = require('../../js/logic/sqlmini.js');

const TABLES = `# emp
id,name,dept_id,salary
1,佐藤,10,300
2,鈴木,20,280
3,高橋,10,350
4,田中,NULL,260
5,伊藤,30,310

# dept
id,dept_name
10,営業
20,開発
40,総務`;

function q(query, tables = TABLES) {
  const input = { tables, query };
  const out = sql.run(input);
  assert.equal(out.ok, true, JSON.stringify(out.errors));
  const v = sql.verify(input, out);
  assert.equal(v.ok, true, JSON.stringify(v.checks.filter(c => !c.ok)));
  return out.result;
}

test('INNER JOIN', () => {
  const r = q('SELECT e.name, d.dept_name FROM emp e INNER JOIN dept d ON e.dept_id = d.id ORDER BY e.id');
  assert.deepEqual(r.rows, [['佐藤', '営業'], ['鈴木', '開発'], ['高橋', '営業']]);
});
test('LEFT JOIN(NULL の外部キーと対応なしの行が残る)', () => {
  const r = q('SELECT e.name, d.dept_name FROM emp e LEFT JOIN dept d ON e.dept_id = d.id ORDER BY e.id');
  assert.deepEqual(r.rows, [['佐藤', '営業'], ['鈴木', '開発'], ['高橋', '営業'], ['田中', null], ['伊藤', null]]);
});
test('RIGHT / FULL JOIN', () => {
  assert.equal(q('SELECT * FROM emp e RIGHT JOIN dept d ON e.dept_id = d.id').rows.length, 4);
  assert.equal(q('SELECT * FROM emp e FULL OUTER JOIN dept d ON e.dept_id = d.id').rows.length, 6);
});
test('CROSS JOIN は直積', () => {
  assert.equal(q('SELECT * FROM emp CROSS JOIN dept').rows.length, 15);
});
test('WHERE の三値論理(NULL との比較は UNKNOWN)', () => {
  assert.equal(q('SELECT name FROM emp WHERE dept_id <> 10').rows.length, 2);
  assert.deepEqual(q('SELECT name FROM emp WHERE dept_id IS NULL').rows, [['田中']]);
  assert.equal(q('SELECT name FROM emp WHERE NOT (dept_id = 10)').rows.length, 2);
  assert.equal(q('SELECT name FROM emp WHERE dept_id = 10 OR salary > 300').rows.length, 3);
});
test('ORDER BY(DESC・複数キー・NULL は最小)・LIMIT・DISTINCT・別名', () => {
  assert.deepEqual(q('SELECT name FROM emp ORDER BY salary DESC LIMIT 2').rows, [['高橋'], ['伊藤']]);
  assert.deepEqual(q('SELECT dept_id FROM emp ORDER BY dept_id').rows.map(r => r[0]), [null, 10, 10, 20, 30]);
  assert.deepEqual(q('SELECT DISTINCT dept_id AS d FROM emp ORDER BY d').rows.map(r => r[0]), [null, 10, 20, 30]);
});
test('3表の結合と自己結合', () => {
  const t = TABLES + '\n\n# proj\npid,dept_id,title\n1,10,A\n2,20,B\n3,10,C';
  assert.equal(q('SELECT e.name, d.dept_name, p.title FROM emp e JOIN dept d ON e.dept_id = d.id JOIN proj p ON p.dept_id = d.id', t).rows.length, 5);
  assert.equal(q('SELECT a.name, b.name FROM emp a JOIN emp b ON a.dept_id = b.dept_id AND a.id < b.id').rows.length, 1);
});
test('文字列リテラル・引用符付き値・数値と文字列の比較', () => {
  assert.deepEqual(q("SELECT id FROM emp WHERE name = '鈴木'").rows, [[2]]);
  const t = '# t\na,b\n"1",1\n"x,y",2';
  assert.equal(q("SELECT b FROM t WHERE a = 1", t).rows.length, 0); // 文字列 '1' と数値 1 は等しくない
  assert.deepEqual(q("SELECT a FROM t WHERE b = 2", t).rows, [['x,y']]);
});
test('構文エラー・意味エラーは日本語メッセージで拒否', () => {
  const bad = [
    'SELEC * FROM emp', 'SELECT * FROM nothing', 'SELECT id FROM emp JOIN dept ON emp.dept_id = dept.id',
    'SELECT * FROM emp JOIN dept', 'SELECT * FROM emp CROSS JOIN dept ON 1 = 1', 'SELECT x FROM emp',
    "SELECT * FROM emp WHERE name = 'abc", 'SELECT * FROM emp, dept', 'SELECT * FROM emp e JOIN emp e ON e.id = e.id',
    'SELECT * FROM emp LIMIT -1', 'SELECT * FROM emp GROUP BY id', 'SELECT * FROM emp WHERE @',
    'SELECT * FROM emp e JOIN dept d ON d.id = p.x'
  ];
  for (const s of bad) {
    const r = sql.run({ tables: TABLES, query: s });
    assert.equal(r.ok, false, s);
    assert.match(r.errors[0], /SQL: /);
  }
});
test('表定義の異常系', () => {
  for (const t of ['id,name\n1,a', '# t\nid,id\n1,2', '# t\nid,name\n1', '# 1t\na\n1', '# t\na\n1\n# t\na\n2', ''])
    assert.equal(sql.run({ tables: t, query: 'SELECT * FROM t' }).ok, false, t);
});
test('フレーム: 内部結合は 左×右 回の照合フレームを持つ', () => {
  const out = sql.run({ tables: TABLES, query: 'SELECT * FROM emp JOIN dept ON emp.dept_id = dept.id' });
  assert.equal(out.frames.filter(f => f.phase === 'join').length, 15);
  assert.equal(out.frames.filter(f => f.phase === 'join' && f.cond === null).length, 3); // dept_id が NULL の行 × 3
});
