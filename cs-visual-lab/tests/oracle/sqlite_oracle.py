"""ミニSQLエンジンの結果を SQLite(Python 標準ライブラリ)と照合するランダムテスト。

使い方: python3 tests/oracle/sqlite_oracle.py [ケース数] [乱数シード]
SQLite 3.39 以上(RIGHT / FULL JOIN 対応)が必要。
"""
import json, os, random, sqlite3, subprocess, sys

HERE = os.path.dirname(os.path.abspath(__file__))
N = int(sys.argv[1]) if len(sys.argv) > 1 else 600
SEED = int(sys.argv[2]) if len(sys.argv) > 2 else 20261217
rnd = random.Random(SEED)

def rand_value():
    r = rnd.random()
    if r < 0.15: return None
    if r < 0.75: return rnd.randint(0, 5)
    return rnd.choice(['a', 'b', 'c', 'x'])

def make_tables():
    tables = {}
    for name in ['t1', 't2', 't3']:
        cols = ['k', 'v'] if name != 't3' else ['k', 'w']
        rows = [[rand_value() for _ in cols] for _ in range(rnd.randint(0, 6))]
        tables[name] = (cols, rows)
    return tables

def to_text(tables):
    out = []
    for name, (cols, rows) in tables.items():
        out.append('# ' + name)
        out.append(','.join(cols))
        for r in rows:
            cells = []
            for v in r:
                if v is None: cells.append('NULL')
                elif isinstance(v, str): cells.append('"' + v + '"')
                else: cells.append(str(v))
            out.append(','.join(cells))
        out.append('')
    return '\n'.join(out)

def rand_cond(aliases):
    def col():
        a = rnd.choice(aliases)
        return a + '.' + rnd.choice(['k', 'v'] if a in ('a', 'b') else ['k', 'w'])
    def atom():
        r = rnd.random()
        if r < 0.15: return col() + rnd.choice([' IS NULL', ' IS NOT NULL'])
        rhs = col() if rnd.random() < 0.6 else rnd.choice(['1', '3', "'a'", "'x'", 'NULL'])
        return col() + ' ' + rnd.choice(['=', '<>', '<', '<=', '>', '>=']) + ' ' + rhs
    c = atom()
    for _ in range(rnd.randint(0, 2)):
        c = '(' + c + ') ' + rnd.choice(['AND', 'OR']) + ' ' + ('NOT ' if rnd.random() < 0.2 else '') + '(' + atom() + ')'
    return c

def make_query():
    jt = rnd.choice(['INNER JOIN', 'JOIN', 'LEFT JOIN', 'LEFT OUTER JOIN', 'RIGHT JOIN', 'FULL OUTER JOIN', 'CROSS JOIN'])
    q = 'SELECT a.k, a.v, b.k, b.v FROM t1 a '
    if jt == 'CROSS JOIN': q += 'CROSS JOIN t2 b'
    else: q += jt + ' t2 b ON ' + rand_cond(['a', 'b'])
    aliases = ['a', 'b']
    if rnd.random() < 0.3:
        jt2 = rnd.choice(['JOIN', 'LEFT JOIN', 'RIGHT JOIN', 'FULL JOIN'])
        q = q.replace('SELECT a.k, a.v, b.k, b.v', 'SELECT a.k, a.v, b.k, b.v, c.k, c.w')
        q += ' ' + jt2 + ' t3 c ON ' + rand_cond(['a', 'b', 'c'])
        aliases.append('c')
    if rnd.random() < 0.5: q += ' WHERE ' + rand_cond(aliases)
    if rnd.random() < 0.15: q = q.replace('SELECT ', 'SELECT DISTINCT ', 1)
    return q

cases = []
for _ in range(N):
    t = make_tables()
    cases.append({'tables_obj': t, 'tables': to_text(t), 'query': make_query()})

proc = subprocess.run(['node', os.path.join(HERE, 'run_sqlmini.js')], input=json.dumps([{'tables': c['tables'], 'query': c['query']} for c in cases]), capture_output=True, text=True, check=True)
results = json.loads(proc.stdout)

def key(row):
    return json.dumps([v if not isinstance(v, float) or not v.is_integer() else int(v) for v in row], ensure_ascii=False)

fail = 0
for c, r in zip(cases, results):
    db = sqlite3.connect(':memory:')
    for name, (cols, rows) in c['tables_obj'].items():
        db.execute('CREATE TABLE %s (%s)' % (name, ', '.join(cols)))  # 型宣言なし = 型親和性なし
        db.executemany('INSERT INTO %s VALUES (%s)' % (name, ','.join('?' * len(cols))), rows)
    expected = sorted(key(x) for x in db.execute(c['query']).fetchall())
    if not r['ok']:
        fail += 1; print('NG (エラー)', c['query'], r['errors']); continue
    got = sorted(key(x) for x in r['rows'])
    if got != expected or not r['verified']:
        fail += 1
        if fail <= 5: print('NG', c['query'], '\n  sqlite:', expected, '\n  mini  :', got, '\n  verify:', r['verified'])
print('SQLite %s との照合: %d ケース中 %d 件不一致 (seed=%d)' % (sqlite3.sqlite_version, len(cases), fail, SEED))
sys.exit(1 if fail else 0)
