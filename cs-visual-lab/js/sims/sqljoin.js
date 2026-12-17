/* 12. SQL・テーブル結合 */
(function (CSL) {
  'use strict';
  var esc = CSL.util.esc, L = CSL.logic.sqlmini;

  function cell(v) { return v === null || v === undefined ? '<td class="null">NULL</td>' : '<td class="' + (typeof v === 'number' ? 'num' : '') + '">' + esc(v) + '</td>'; }
  function headerFor(scope, width) {
    var hs = [];
    for (var t = 0; t < width; t++) scope[t].columns.forEach(function (c) { hs.push(scope[t].alias + '.' + c); });
    return hs;
  }
  function flat(row, scope, width) {
    var out = [];
    for (var t = 0; t < width; t++) {
      var r = row[t];
      scope[t].columns.forEach(function (c, ci) { out.push(r ? r[ci] : null); });
    }
    return out;
  }
  /** rows: 結合行(表ごとの配列)。opts.hl: 強調行番号, opts.rowCls(i) */
  function combinedTable(title, scope, width, rows, opts) {
    opts = opts || {};
    var head = headerFor(scope, width);
    var body = rows.map(function (row, i) {
      var cls = opts.rowCls ? opts.rowCls(i) : (i === opts.hl ? 'hl' : '');
      return '<tr class="' + cls + '"><td class="rn">' + (i + 1) + '</td>' + flat(row, scope, width).map(cell).join('') + '</tr>';
    }).join('');
    if (!rows.length) body = '<tr><td class="rn"></td><td colspan="' + head.length + '" class="muted">(0 行)</td></tr>';
    return '<div class="tbl-block"><h4 class="viz-h">' + esc(title) + '</h4><div class="scroll-x"><table class="data-table sql"><thead><tr><th class="rn">#</th>' + head.map(function (x) { return '<th>' + esc(x) + '</th>'; }).join('') + '</tr></thead><tbody>' + body + '</tbody></table></div></div>';
  }
  function plainTable(title, cols, rows, hl, rowCls) {
    var body = rows.map(function (r, i) { return '<tr class="' + (rowCls ? rowCls(i) : (i === hl ? 'hl' : '')) + '"><td class="rn">' + (i + 1) + '</td>' + r.map(cell).join('') + '</tr>'; }).join('');
    if (!rows.length) body = '<tr><td class="rn"></td><td colspan="' + cols.length + '" class="muted">(0 行)</td></tr>';
    return '<div class="tbl-block"><h4 class="viz-h">' + esc(title) + '</h4><div class="scroll-x"><table class="data-table sql"><thead><tr><th class="rn">#</th>' + cols.map(function (x) { return '<th>' + esc(x) + '</th>'; }).join('') + '</tr></thead><tbody>' + body + '</tbody></table></div></div>';
  }

  var SAMPLE_TABLES = '# emp\nid,name,dept_id,salary\n1,佐藤,10,300\n2,鈴木,20,280\n3,高橋,10,350\n4,田中,NULL,260\n5,伊藤,30,310\n\n# dept\nid,dept_name\n10,営業\n20,開発\n40,総務';

  CSL.registerSim({
    id: 'sqljoin', no: 12, category: 'db', title: 'SQL・テーブル結合',
    summary: 'SELECT 文を実行し、INNER / LEFT / RIGHT / FULL / CROSS JOIN の組み合わせ照合、WHERE の三値論理、ORDER BY を1行ずつ追跡します。',
    keywords: ['SQL', 'JOIN', '結合', '内部結合', '外部結合', 'LEFT JOIN', 'NULL', 'SELECT', 'WHERE', 'データベース', 'RDB'],
    priority: true,
    logic: L,
    fields: [
      { key: 'tables', label: '表データ(「# 表名」の次の行に列名、以降 CSV)', type: 'textarea', rows: 12, mono: true, help: '空欄・NULL は NULL。"…" で囲むと文字列(カンマを含められます)。各表 30 行・8 列まで。' },
      { key: 'query', label: 'SQL(SELECT 文)', type: 'textarea', rows: 4, mono: true, help: '対応: SELECT [DISTINCT] / FROM / 各種 JOIN … ON / WHERE / ORDER BY / LIMIT。集計関数・GROUP BY は未対応。' }
    ],
    samples: [
      { name: 'INNER JOIN(一致する行だけ)', input: { tables: SAMPLE_TABLES, query: 'SELECT e.name, d.dept_name\nFROM emp e\nINNER JOIN dept d ON e.dept_id = d.id' } },
      { name: 'LEFT JOIN(左の全行を残す)', input: { tables: SAMPLE_TABLES, query: 'SELECT e.name, d.dept_name\nFROM emp e\nLEFT JOIN dept d ON e.dept_id = d.id\nORDER BY e.id' } },
      { name: 'FULL OUTER JOIN', input: { tables: SAMPLE_TABLES, query: 'SELECT e.name, d.dept_name\nFROM emp e\nFULL OUTER JOIN dept d ON e.dept_id = d.id' } },
      { name: '反結合: 部署に所属しない社員', input: { tables: SAMPLE_TABLES, query: 'SELECT e.name\nFROM emp e\nLEFT JOIN dept d ON e.dept_id = d.id\nWHERE d.id IS NULL' } },
      { name: 'WHERE と NULL(<> は NULL 行を返さない)', input: { tables: SAMPLE_TABLES, query: 'SELECT name, dept_id\nFROM emp\nWHERE dept_id <> 10' } },
      { name: 'CROSS JOIN(直積)', input: { tables: '# size\nsize\nS\nM\nL\n\n# color\ncolor\n赤\n青', query: 'SELECT s.size, c.color\nFROM size s\nCROSS JOIN color c' } },
      { name: '3表の結合', input: { tables: SAMPLE_TABLES + '\n\n# project\npid,dept_id,title\n1,10,新規開拓\n2,20,基盤刷新\n3,10,既存深耕', query: 'SELECT e.name, d.dept_name, p.title\nFROM emp e\nJOIN dept d ON e.dept_id = d.id\nJOIN project p ON p.dept_id = d.id\nORDER BY e.id, p.pid' } }
    ],
    render: function (f, out) {
      var st = out.stages[f.stage], scope = out.scope, html = '', state = [];
      if (f.phase === 'from') {
        html = combinedTable('FROM ' + scope[0].name, scope, 1, st.rows);
        state = [['段階', 'FROM'], ['行数', st.rows.length]];
      } else if (st.kind === 'join') {
        var r = st.rightTable;
        var condCls = f.cond === true ? 'match' : f.cond === false ? 'nomatch' : f.cond === null ? 'unknown' : '';
        html = '<div class="sql-join">' +
          combinedTable('左: ' + (st.joinIndex === 0 ? scope[0].name : (st.joinIndex) + ' 番目までの結合結果'), scope, st.width - 1, st.left, { rowCls: function (i) { return i === f.li ? 'hl ' + condCls : ''; } }) +
          plainTable('右: ' + r.name + (r.alias !== r.name ? '(' + r.alias + ')' : ''), r.columns.map(function (c) { return r.alias + '.' + c; }), st.right, null, function (i) { return i === f.ri ? 'hl ' + condCls : ''; }) +
          '</div>' +
          '<p class="sql-cond">' + esc(st.type) + ' JOIN … ON <span class="mono">' + esc(st.onText) + '</span>' + (f.phase === 'join' && f.ri >= 0 ? ' → <span class="truth ' + condCls + '">' + L.truthLabel(f.cond) + '</span>' : '') + (f.phase === 'pad' ? ' → <span class="truth unknown">NULL で補完</span>' : '') + '</p>' +
          combinedTable('出力(' + (f.outLen != null ? f.outLen : st.out.length) + ' 行)', scope, st.width, st.out.slice(0, f.outLen != null ? f.outLen : st.out.length), { hl: (f.phase === 'pad' || (f.phase === 'join' && f.cond === true)) ? f.outLen - 1 : -1 });
        state = [['段階', (st.joinIndex + 1) + ' 番目の ' + st.type + ' JOIN'], ['左の行', f.li >= 0 && f.li != null ? f.li + 1 : '-'], ['右の行', f.ri >= 0 && f.ri != null ? f.ri + 1 : '-'], ['ON 条件の評価', f.phase === 'join' && f.ri >= 0 ? L.truthLabel(f.cond) : '-'], ['出力行数', f.outLen != null ? f.outLen : st.out.length]];
      } else if (st.kind === 'where') {
        html = combinedTable('WHERE ' + st.text + ' の評価', scope, st.width, st.input, { rowCls: function (i) {
          if (i > f.idx) return '';
          var v = st.values[i];
          return (i === f.idx ? 'hl ' : '') + (v === true ? 'match' : v === false ? 'nomatch dim' : 'unknown dim');
        } }) + combinedTable('残った行(' + f.keptLen + ' 行)', scope, st.width, st.kept.slice(0, f.keptLen));
        state = [['段階', 'WHERE'], ['評価中の行', f.idx >= 0 ? f.idx + 1 : '-'], ['評価結果', f.idx >= 0 ? L.truthLabel(f.value) : '-'], ['残った行数', f.keptLen]];
      } else if (st.kind === 'order') {
        html = combinedTable('ORDER BY ' + st.text, scope, st.width, st.rows);
        state = [['段階', 'ORDER BY'], ['行数', st.rows.length]];
      } else {
        html = plainTable('実行結果', st.result.labels, st.result.rows);
        state = [['段階', 'SELECT(射影)'], ['列数', st.result.columns.length], ['行数', st.result.rows.length]];
      }
      return { viz: html, state: state };
    },
    resultRows: function (out) {
      var r = out.result;
      return [['結果の行数', r.rows.length], ['結果の列', r.labels.join(', ')], ['結果', plainTable('', r.labels, r.rows), true]];
    },
    content: {
      definition: '<p><b>結合(JOIN)</b>は、複数の表の行を条件に基づいて組み合わせ、1つの表を作る操作です。<b>内部結合</b>は条件に一致する組み合わせだけを返し、<b>外部結合</b>(LEFT / RIGHT / FULL)は一致する相手がない行も NULL で補って返します。<b>CROSS JOIN</b> はすべての組み合わせ(直積)です。</p>',
      principle: '<ul><li>論理的には「直積 → ON 条件で選択」が内部結合です。このシミュレーターは、左の各行に対して右の全行を照合する<b>ネステッドループ結合</b>で実行過程を示します。</li><li>LEFT JOIN は、右に一致する行が1つもない左の行を、右側の列を NULL にして出力します。RIGHT はその逆、FULL は両方です。</li><li>SQL の比較は<b>三値論理</b>です。NULL を含む比較(NULL = 10、NULL &lt;&gt; 10)は TRUE でも FALSE でもなく <b>UNKNOWN</b> になり、ON・WHERE では TRUE の行だけが残ります。NULL の判定には IS NULL を使います。</li><li>論理的な処理順序は FROM/JOIN → WHERE → SELECT → ORDER BY → LIMIT です(このシミュレーターは ORDER BY を射影の前に表示しますが、結果は同じです)。</li></ul>',
      example: '<p>社員表 emp(5行)と部署表 dept(3行)で <span class="mono">emp e LEFT JOIN dept d ON e.dept_id = d.id</span> を実行すると、部署が登録されていない伊藤(dept_id=30)や dept_id が NULL の田中も、dept_name = NULL として残ります。WHERE d.id IS NULL を付けると「対応する部署がない社員」だけを取り出せます(反結合)。</p>',
      points: '<ul><li>外部結合の右表に対する条件を WHERE に書くと、NULL 補完した行が除外され内部結合と同じ結果になることがあります。外部結合の相手表の条件は ON に書くのが基本です。</li><li>結果の行の並び順は ORDER BY を指定しない限り保証されません。</li><li>可視化と結果の正しさは、別方式の参照実装(直積→選択→外部行の追加)との照合で毎回検証しています。開発時には SQLite との大量照合テストも行っています。</li></ul>',
      quiz: [
        { q: 'A表(4行)と B表(3行)の CROSS JOIN の結果は何行?', choices: ['3行', '4行', '7行', '12行'], answer: 3, explain: '直積なので 4 × 3 = 12 行です。' },
        { q: 'emp(5行)を左にした LEFT JOIN の結果行数について、常に正しいのは?', choices: ['必ず5行', '5行以上(一致が複数あれば増える)', '5行以下', '右表の行数と同じ'], answer: 1, explain: '左の各行は最低1行出力されます。右に一致する行が複数あればその分だけ増えるため、5行以上です。' },
        { q: 'dept_id が NULL の行は、WHERE dept_id <> 10 で返される?', choices: ['返される', '返されない', 'エラーになる', 'DBMS の設定で必ず返される'], answer: 1, explain: 'NULL <> 10 は UNKNOWN で TRUE ではないため返されません。NULL も含めるには WHERE dept_id <> 10 OR dept_id IS NULL とします。' }
      ]
    }
  });
}(CSL));
