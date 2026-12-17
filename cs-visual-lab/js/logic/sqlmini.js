/*
 * 学習用ミニSQLエンジン(SELECT と各種 JOIN)
 *
 * 対応構文:
 *   SELECT [DISTINCT] (* | t.* | 列 [AS 別名] | リテラル [AS 別名]) [, ...]
 *   FROM 表 [[AS] 別名]
 *   { [INNER | LEFT [OUTER] | RIGHT [OUTER] | FULL [OUTER] | CROSS] JOIN 表 [[AS] 別名] [ON 条件] } ...
 *   [WHERE 条件] [ORDER BY 列 [ASC|DESC], ...] [LIMIT n]
 * 条件: = <> != < <= > >=、IS [NOT] NULL、AND / OR / NOT、括弧
 * NULL は三値論理(TRUE / FALSE / UNKNOWN)で評価し、WHERE・ON は TRUE の行だけを残す。
 * 型の異なる値の比較・並べ替えは SQLite(型親和性なしの列)と同じく 数値 < 文字列 とする。
 */
(function (root, factory) {
  if (typeof module === 'object' && module.exports) { module.exports = factory(); }
  else { root.CSL = root.CSL || {}; root.CSL.logic = root.CSL.logic || {}; root.CSL.logic.sqlmini = factory(); }
}(typeof globalThis !== 'undefined' ? globalThis : this, function () {
  'use strict';

  var LIMITS = { tables: 8, rows: 30, cols: 8, detailPairs: 1500 };
  var IDENT_RE = /^[\p{L}_][\p{L}\p{N}_]*$/u;
  var KEYWORDS = ['SELECT', 'DISTINCT', 'FROM', 'WHERE', 'ORDER', 'BY', 'ASC', 'DESC', 'LIMIT', 'JOIN', 'INNER', 'LEFT', 'RIGHT', 'FULL', 'OUTER', 'CROSS', 'ON', 'AS', 'AND', 'OR', 'NOT', 'IS', 'NULL'];

  function SqlError(msg) { this.message = msg; }

  /* ---------- 表データの読み込み ---------- */
  function parseCsvLine(line) {
    var out = [], cur = '', q = false, quoted = false;
    for (var i = 0; i < line.length; i++) {
      var c = line.charAt(i);
      if (q) {
        if (c === '"') { if (line.charAt(i + 1) === '"') { cur += '"'; i++; } else q = false; }
        else cur += c;
      } else if (c === '"') { q = true; quoted = true; }
      else if (c === ',') { out.push({ text: cur, quoted: quoted }); cur = ''; quoted = false; }
      else cur += c;
    }
    out.push({ text: cur, quoted: quoted });
    return out;
  }
  function cellValue(cell) {
    if (cell.quoted) return cell.text;
    var t = cell.text.trim();
    if (t === '' || t.toUpperCase() === 'NULL') return null;
    if (/^-?\d+(\.\d+)?$/.test(t)) return Number(t);
    return t;
  }

  /** 「# 表名」行で始まるブロックごとに CSV(1行目は列名)を読み込む */
  function parseTables(text) {
    var tables = {}, order = [], errors = [], cur = null;
    String(text == null ? '' : text).split(/\r?\n/).forEach(function (raw, idx) {
      var line = raw.replace(/\s+$/, '');
      var no = (idx + 1) + ' 行目: ';
      if (/^\s*$/.test(line)) return;
      var h = line.match(/^\s*#\s*(.+)$/);
      if (h) {
        var name = h[1].trim();
        if (!IDENT_RE.test(name)) { errors.push(no + '表名「' + name + '」には英数字・日本語・_ を使い、数字で始めないでください。'); cur = null; return; }
        if (tables[name.toLowerCase()]) { errors.push(no + '表 ' + name + ' が重複しています。'); cur = null; return; }
        cur = { name: name, columns: null, rows: [] };
        tables[name.toLowerCase()] = cur; order.push(name.toLowerCase());
        return;
      }
      if (!cur) { errors.push(no + 'データの前に「# 表名」の行が必要です。'); return; }
      var cells = parseCsvLine(line);
      if (!cur.columns) {
        var cols = cells.map(function (c) { return c.text.trim(); });
        var seen = {};
        cols.forEach(function (c) {
          if (!IDENT_RE.test(c)) errors.push(no + '表 ' + cur.name + ' の列名「' + c + '」が不正です。');
          if (seen[c.toLowerCase()]) errors.push(no + '表 ' + cur.name + ' の列名「' + c + '」が重複しています。');
          seen[c.toLowerCase()] = true;
        });
        if (cols.length > LIMITS.cols) errors.push(no + '列は ' + LIMITS.cols + ' 列以内にしてください。');
        cur.columns = cols;
        return;
      }
      if (cells.length !== cur.columns.length) { errors.push(no + '表 ' + cur.name + ' は ' + cur.columns.length + ' 列ですが、この行は ' + cells.length + ' 項目です。'); return; }
      cur.rows.push(cells.map(cellValue));
    });
    order.forEach(function (k) {
      var t = tables[k];
      if (!t.columns) errors.push('表 ' + t.name + ' に列名の行がありません。');
      if (t.rows.length > LIMITS.rows) errors.push('表 ' + t.name + ' の行数は ' + LIMITS.rows + ' 行以内にしてください。');
    });
    if (order.length > LIMITS.tables) errors.push('表は ' + LIMITS.tables + ' 個以内にしてください。');
    if (!order.length && !errors.length) errors.push('表を1つ以上定義してください。');
    return { tables: tables, order: order, errors: errors };
  }

  /* ---------- 字句解析 ---------- */
  function tokenize(sql) {
    var toks = [], i = 0, s = String(sql == null ? '' : sql);
    while (i < s.length) {
      var c = s.charAt(i);
      if (/\s/.test(c)) { i++; continue; }
      if (c === '-' && s.charAt(i + 1) === '-') { while (i < s.length && s.charAt(i) !== '\n') i++; continue; }
      var start = i;
      if (c === "'") {
        var v = ''; i++;
        while (true) {
          if (i >= s.length) throw new SqlError('文字列リテラルが閉じていません(位置 ' + (start + 1) + ')。');
          if (s.charAt(i) === "'") { if (s.charAt(i + 1) === "'") { v += "'"; i += 2; continue; } i++; break; }
          v += s.charAt(i++);
        }
        toks.push({ t: 'str', v: v, pos: start }); continue;
      }
      if (c === '"') {
        var e = s.indexOf('"', i + 1);
        if (e < 0) throw new SqlError('識別子の " が閉じていません(位置 ' + (start + 1) + ')。');
        toks.push({ t: 'id', v: s.slice(i + 1, e), pos: start }); i = e + 1; continue;
      }
      var m;
      var rest = s.slice(i);
      if ((m = rest.match(/^\d+(\.\d+)?/))) { toks.push({ t: 'num', v: Number(m[0]), pos: start }); i += m[0].length; continue; }
      if ((m = rest.match(/^[\p{L}_][\p{L}\p{N}_]*/u))) {
        var up = m[0].toUpperCase();
        toks.push(KEYWORDS.indexOf(up) >= 0 ? { t: 'kw', v: up, pos: start } : { t: 'id', v: m[0], pos: start });
        i += m[0].length; continue;
      }
      if ((m = rest.match(/^(<>|!=|<=|>=|=|<|>|,|\.|\(|\)|\*|;|-)/))) { toks.push({ t: 'op', v: m[0], pos: start }); i += m[0].length; continue; }
      throw new SqlError('解釈できない文字「' + c + '」があります(位置 ' + (start + 1) + ')。');
    }
    toks.push({ t: 'eof', v: '', pos: s.length });
    return toks;
  }

  /* ---------- 構文解析 ---------- */
  function parse(sql) {
    var toks = tokenize(sql), p = 0;
    function peek(k) { return toks[p + (k || 0)]; }
    function isKw(v, k) { var t = peek(k); return t.t === 'kw' && t.v === v; }
    function isOp(v) { var t = peek(); return t.t === 'op' && t.v === v; }
    function desc(t) { return t.t === 'eof' ? '文末' : '「' + (t.t === 'str' ? "'" + t.v + "'" : t.v) + '」'; }
    function expectKw(v) { if (!isKw(v)) throw new SqlError(v + ' が必要ですが ' + desc(peek()) + ' があります(位置 ' + (peek().pos + 1) + ')。'); p++; }
    function expectOp(v) { if (!isOp(v)) throw new SqlError('「' + v + '」が必要ですが ' + desc(peek()) + ' があります(位置 ' + (peek().pos + 1) + ')。'); p++; }
    function ident(what) { var t = peek(); if (t.t !== 'id') throw new SqlError(what + 'が必要ですが ' + desc(t) + ' があります(位置 ' + (t.pos + 1) + ')' + (t.t === 'kw' ? '。予約語を名前に使う場合は "…" で囲んでください' : '') + '。'); p++; return t.v; }

    function primary() {
      var t = peek();
      if (isOp('(')) { p++; var e = expr(); expectOp(')'); return e; }
      if (isOp('-') && peek(1).t === 'num') { p += 2; return { type: 'lit', value: -peek(-1).v }; }
      if (t.t === 'num' || t.t === 'str') { p++; return { type: 'lit', value: t.v }; }
      if (isKw('NULL')) { p++; return { type: 'lit', value: null }; }
      if (t.t === 'id') {
        p++;
        if (isOp('.')) { p++; var c = ident('列名'); return { type: 'col', table: t.v, column: c }; }
        return { type: 'col', table: null, column: t.v };
      }
      throw new SqlError('値・列名が必要ですが ' + desc(t) + ' があります(位置 ' + (t.pos + 1) + ')。');
    }
    function comparison() {
      var left = primary();
      if (isKw('IS')) {
        p++; var neg = false;
        if (isKw('NOT')) { p++; neg = true; }
        expectKw('NULL');
        return { type: 'isnull', not: neg, expr: left };
      }
      var t = peek();
      if (t.t === 'op' && ['=', '<>', '!=', '<', '<=', '>', '>='].indexOf(t.v) >= 0) {
        p++;
        return { type: 'cmp', op: t.v === '!=' ? '<>' : t.v, left: left, right: primary() };
      }
      return left;
    }
    function notExpr() { if (isKw('NOT')) { p++; return { type: 'not', expr: notExpr() }; } return comparison(); }
    function andExpr() { var l = notExpr(); while (isKw('AND')) { p++; l = { type: 'and', left: l, right: notExpr() }; } return l; }
    function expr() { var l = andExpr(); while (isKw('OR')) { p++; l = { type: 'or', left: l, right: andExpr() }; } return l; }

    function tableRef() {
      var name = ident('表名'), alias = null;
      if (isKw('AS')) { p++; alias = ident('別名'); }
      else if (peek().t === 'id') alias = ident('別名');
      return { name: name, alias: alias || name };
    }

    expectKw('SELECT');
    var q = { distinct: false, items: [], joins: [], where: null, orderBy: [], limit: null };
    if (isKw('DISTINCT')) { p++; q.distinct = true; }
    do {
      if (q.items.length) p++; // ,
      if (isOp('*')) { p++; q.items.push({ kind: 'star', table: null }); continue; }
      if (peek().t === 'id' && peek(1).t === 'op' && peek(1).v === '.' && peek(2).t === 'op' && peek(2).v === '*') {
        q.items.push({ kind: 'star', table: peek().v }); p += 3; continue;
      }
      var e = primary();
      if (e.type !== 'col' && e.type !== 'lit') throw new SqlError('SELECT 句には列名・リテラル・* を指定してください。');
      var alias = null;
      if (isKw('AS')) { p++; alias = ident('別名'); }
      else if (peek().t === 'id') alias = ident('別名');
      q.items.push({ kind: 'expr', expr: e, alias: alias });
    } while (isOp(','));
    expectKw('FROM');
    q.from = tableRef();
    while (true) {
      var type = null;
      if (isKw('JOIN')) type = 'INNER';
      else if (isKw('INNER') && isKw('JOIN', 1)) { p++; type = 'INNER'; }
      else if (isKw('CROSS') && isKw('JOIN', 1)) { p++; type = 'CROSS'; }
      else if (isKw('LEFT') || isKw('RIGHT') || isKw('FULL')) {
        type = peek().v; p++;
        if (isKw('OUTER')) p++;
        if (!isKw('JOIN')) throw new SqlError(type + ' の後には JOIN が必要です。');
      }
      if (!type) break;
      expectKw('JOIN');
      var tr = tableRef(), on = null;
      if (isKw('ON')) {
        if (type === 'CROSS') throw new SqlError('CROSS JOIN には ON 条件を付けません。');
        p++; on = expr();
      } else if (type !== 'CROSS') throw new SqlError(type + ' JOIN には ON 条件が必要です(表 ' + tr.name + ')。');
      q.joins.push({ type: type, table: tr, on: on });
    }
    if (isOp(',')) throw new SqlError('カンマによる結合(FROM a, b)は未対応です。CROSS JOIN または JOIN … ON を使ってください。');
    if (isKw('WHERE')) { p++; q.where = expr(); }
    if (isKw('ORDER')) {
      p++; expectKw('BY');
      do {
        if (q.orderBy.length) p++;
        var oe = primary();
        if (oe.type !== 'col') throw new SqlError('ORDER BY には列名を指定してください。');
        var d = false;
        if (isKw('ASC')) p++; else if (isKw('DESC')) { p++; d = true; }
        q.orderBy.push({ expr: oe, desc: d });
      } while (isOp(','));
    }
    if (isKw('LIMIT')) {
      p++;
      var lt = peek();
      if (lt.t !== 'num' || !Number.isInteger(lt.v)) throw new SqlError('LIMIT には0以上の整数を指定してください。');
      p++; q.limit = lt.v;
    }
    if (isOp(';')) p++;
    if (peek().t !== 'eof') throw new SqlError('文の終わりに余分な ' + desc(peek()) + ' があります(位置 ' + (peek().pos + 1) + ')。未対応の構文の可能性があります。');
    return q;
  }

  /* ---------- 評価 ---------- */
  function cmpValues(a, b) {
    var ta = typeof a, tb = typeof b;
    if (ta === 'number' && tb === 'number') return a < b ? -1 : a > b ? 1 : 0;
    if (ta === 'string' && tb === 'string') return a < b ? -1 : a > b ? 1 : 0;
    return ta === 'number' ? -1 : 1; // 数値 < 文字列
  }
  /** ORDER BY 用: NULL は最小として扱う(SQLite と同じ) */
  function sortCompare(a, b) {
    if (a === null && b === null) return 0;
    if (a === null) return -1;
    if (b === null) return 1;
    return cmpValues(a, b);
  }

  function bind(node, scope, visible, where) {
    if (!node) return null;
    switch (node.type) {
      case 'lit': return node;
      case 'col': {
        var found = [];
        for (var i = 0; i < visible; i++) {
          var s = scope[i];
          if (node.table && s.alias.toLowerCase() !== node.table.toLowerCase()) continue;
          var ci = s.columns.map(function (c) { return c.toLowerCase(); }).indexOf(node.column.toLowerCase());
          if (ci >= 0) found.push({ ti: i, ci: ci });
        }
        if (node.table && !scope.slice(0, visible).some(function (s) { return s.alias.toLowerCase() === node.table.toLowerCase(); })) {
          throw new SqlError(where + 'で表・別名「' + node.table + '」は参照できません' + (scope.some(function (s) { return s.alias.toLowerCase() === node.table.toLowerCase(); }) ? '(まだ結合されていない表です)' : '(FROM / JOIN に指定されていません)') + '。');
        }
        if (!found.length) throw new SqlError(where + 'の列「' + (node.table ? node.table + '.' : '') + node.column + '」が見つかりません。');
        if (found.length > 1) throw new SqlError(where + 'の列「' + node.column + '」が複数の表にあり曖昧です。「表名.列名」の形で指定してください。');
        return { type: 'col', ti: found[0].ti, ci: found[0].ci, label: scope[found[0].ti].alias + '.' + scope[found[0].ti].columns[found[0].ci] };
      }
      case 'cmp': return { type: 'cmp', op: node.op, left: bind(node.left, scope, visible, where), right: bind(node.right, scope, visible, where) };
      case 'isnull': return { type: 'isnull', not: node.not, expr: bind(node.expr, scope, visible, where) };
      case 'not': return { type: 'not', expr: bind(node.expr, scope, visible, where) };
      default: return { type: node.type, left: bind(node.left, scope, visible, where), right: bind(node.right, scope, visible, where) };
    }
  }

  /** 戻り値: 値 / true / false / null(UNKNOWN) */
  function evaluate(node, row) {
    switch (node.type) {
      case 'lit': return node.value;
      case 'col': return row[node.ti] ? row[node.ti][node.ci] : null;
      case 'cmp': {
        var a = evaluate(node.left, row), b = evaluate(node.right, row);
        if (a === null || b === null) return null;
        if (typeof a === 'boolean') a = a ? 1 : 0;
        if (typeof b === 'boolean') b = b ? 1 : 0;
        var c = cmpValues(a, b);
        switch (node.op) { case '=': return c === 0; case '<>': return c !== 0; case '<': return c < 0; case '<=': return c <= 0; case '>': return c > 0; default: return c >= 0; }
      }
      case 'isnull': { var v = evaluate(node.expr, row); return node.not ? v !== null : v === null; }
      case 'not': { var n = truth(evaluate(node.expr, row)); return n === null ? null : !n; }
      case 'and': {
        var l = truth(evaluate(node.left, row)), r = truth(evaluate(node.right, row));
        if (l === false || r === false) return false;
        if (l === null || r === null) return null;
        return true;
      }
      case 'or': {
        var l2 = truth(evaluate(node.left, row)), r2 = truth(evaluate(node.right, row));
        if (l2 === true || r2 === true) return true;
        if (l2 === null || r2 === null) return null;
        return false;
      }
    }
    return null;
  }
  /** 値を真偽値に変換(数値は 0 以外が真、文字列は数値として解釈) */
  function truth(v) {
    if (v === null || typeof v === 'boolean') return v;
    if (typeof v === 'number') return v !== 0;
    var n = parseFloat(v); return isNaN(n) ? false : n !== 0;
  }

  function exprText(node) {
    if (!node) return '';
    switch (node.type) {
      case 'lit': return node.value === null ? 'NULL' : typeof node.value === 'string' ? "'" + node.value + "'" : String(node.value);
      case 'col': return node.label || ((node.table ? node.table + '.' : '') + node.column);
      case 'cmp': return exprText(node.left) + ' ' + node.op + ' ' + exprText(node.right);
      case 'isnull': return exprText(node.expr) + ' IS ' + (node.not ? 'NOT ' : '') + 'NULL';
      case 'not': return 'NOT (' + exprText(node.expr) + ')';
      case 'and': return '(' + exprText(node.left) + ' AND ' + exprText(node.right) + ')';
      case 'or': return '(' + exprText(node.left) + ' OR ' + exprText(node.right) + ')';
    }
    return '';
  }
  function fmt(v) { return v === null ? 'NULL' : v === true ? 'TRUE' : v === false ? 'FALSE' : typeof v === 'string' ? "'" + v + "'" : String(v); }
  function truthLabel(v) { return v === true ? 'TRUE' : v === false ? 'FALSE' : 'UNKNOWN'; }

  /* ---------- 準備(構文解析と名前解決) ---------- */
  function prepare(input) {
    var errors = [];
    var t = parseTables(input.tables);
    errors = errors.concat(t.errors);
    if (errors.length) return { ok: false, errors: errors };
    var q;
    try { q = parse(input.query); } catch (e) { if (e instanceof SqlError) return { ok: false, errors: ['SQL: ' + e.message] }; throw e; }
    try {
      var refs = [q.from].concat(q.joins.map(function (j) { return j.table; }));
      var scope = refs.map(function (r) {
        var tb = t.tables[r.name.toLowerCase()];
        if (!tb) throw new SqlError('表「' + r.name + '」は定義されていません(定義済み: ' + t.order.map(function (k) { return t.tables[k].name; }).join(', ') + ')。');
        return { name: tb.name, alias: r.alias, columns: tb.columns, rows: tb.rows };
      });
      var seenAlias = {};
      scope.forEach(function (s) {
        if (seenAlias[s.alias.toLowerCase()]) throw new SqlError('表・別名「' + s.alias + '」が重複しています。同じ表を2回使う場合は別名を付けてください。');
        seenAlias[s.alias.toLowerCase()] = true;
      });
      var all = scope.length;
      var joins = q.joins.map(function (j, k) { return { type: j.type, on: j.on ? bind(j.on, scope, k + 2, (k + 1) + ' 番目の JOIN の ON 条件') : null }; });
      var where = bind(q.where, scope, all, 'WHERE 句');
      var orderBy = q.orderBy.map(function (o) {
        // ORDER BY は SELECT の別名も参照可能
        if (!o.expr.table) {
          var hit = q.items.filter(function (it) { return it.kind === 'expr' && it.alias && it.alias.toLowerCase() === o.expr.column.toLowerCase(); })[0];
          if (hit && hit.expr.type === 'col') return { expr: bind(hit.expr, scope, all, 'ORDER BY 句'), desc: o.desc };
          if (hit) return { expr: hit.expr, desc: o.desc };
        }
        return { expr: bind(o.expr, scope, all, 'ORDER BY 句'), desc: o.desc };
      });
      var columns = [];
      q.items.forEach(function (it) {
        if (it.kind === 'star') {
          var any = false;
          scope.forEach(function (s, ti) {
            if (it.table && s.alias.toLowerCase() !== it.table.toLowerCase()) return;
            any = true;
            s.columns.forEach(function (c, ci) { columns.push({ name: c, label: s.alias + '.' + c, node: { type: 'col', ti: ti, ci: ci } }); });
          });
          if (!any) throw new SqlError('SELECT 句の「' + it.table + '.*」の表・別名が見つかりません。');
        } else {
          var bn = bind(it.expr, scope, all, 'SELECT 句');
          columns.push({ name: it.alias || (bn.type === 'col' ? scope[bn.ti].columns[bn.ci] : exprText(bn)), label: it.alias || exprText(bn), node: bn });
        }
      });
      return { ok: true, scope: scope, joins: joins, where: where, orderBy: orderBy, columns: columns, distinct: q.distinct, limit: q.limit, query: q };
    } catch (e) {
      if (e instanceof SqlError) return { ok: false, errors: ['SQL: ' + e.message] };
      throw e;
    }
  }

  function validate(input) { var p = prepare(input); return { ok: p.ok, errors: p.errors || [] }; }

  /* ---------- 実行(ネステッドループ結合を1ステップずつ記録) ---------- */
  function run(input) {
    var P = prepare(input);
    if (!P.ok) return { ok: false, errors: P.errors };
    var scope = P.scope, frames = [], stages = [];
    var current = scope[0].rows.map(function (r) { return [r]; });
    stages.push({ kind: 'from', width: 1, rows: current });
    frames.push({ phase: 'from', stage: 0, desc: 'FROM: 表 ' + scope[0].name + (scope[0].alias !== scope[0].name ? '(別名 ' + scope[0].alias + ')' : '') + ' の ' + current.length + ' 行から開始します。' });

    P.joins.forEach(function (j, k) {
      var right = scope[k + 1], left = current, out = [];
      var stage = { kind: 'join', joinIndex: k, type: j.type, width: k + 2, left: left, right: right.rows, rightTable: right, out: out, onText: j.on ? exprText(j.on) : '(条件なし)' };
      var si = stages.push(stage) - 1;
      var detailed = left.length * right.rows.length <= LIMITS.detailPairs;
      var rightMatched = new Array(right.rows.length).fill(false);
      frames.push({ phase: 'joinStart', stage: si, outLen: 0, desc: (k + 1) + ' 番目の結合: ' + j.type + ' JOIN ' + right.name + ' ON ' + stage.onText + '。左 ' + left.length + ' 行 × 右 ' + right.rows.length + ' 行の組み合わせを順に調べます(ネステッドループ結合)。' + (detailed ? '' : '※組み合わせが多いため、左の行ごとにまとめて表示します。') });
      left.forEach(function (lrow, li) {
        var matched = 0;
        right.rows.forEach(function (rrow, ri) {
          var combined = lrow.concat([rrow]);
          var v = j.on ? truth(evaluate(j.on, combined)) : true;
          if (v === true) { out.push(combined); matched++; rightMatched[ri] = true; }
          if (detailed) frames.push({ phase: 'join', stage: si, li: li, ri: ri, cond: v, outLen: out.length, desc: '左 ' + (li + 1) + ' 行目 × 右 ' + (ri + 1) + ' 行目: ' + stage.onText + ' → ' + truthLabel(v) + (v === true ? '。結合して出力' : v === null ? '(NULL を含む比較は UNKNOWN、一致しない扱い)' : '') });
        });
        if ((j.type === 'LEFT' || j.type === 'FULL') && matched === 0) {
          out.push(lrow.concat([null]));
          frames.push({ phase: 'pad', stage: si, li: li, ri: -1, side: 'left', outLen: out.length, desc: '左 ' + (li + 1) + ' 行目は右に一致する行がないため、右側の列を NULL で埋めて出力します(' + j.type + ' JOIN)。' });
        } else if (!detailed) {
          frames.push({ phase: 'join', stage: si, li: li, ri: -1, cond: matched > 0, outLen: out.length, desc: '左 ' + (li + 1) + ' 行目: 右の ' + right.rows.length + ' 行と照合し、' + matched + ' 行が一致しました。' });
        }
      });
      if (j.type === 'RIGHT' || j.type === 'FULL') {
        rightMatched.forEach(function (m, ri) {
          if (m) return;
          var pad = new Array(k + 1).fill(null);
          out.push(pad.concat([right.rows[ri]]));
          frames.push({ phase: 'pad', stage: si, li: -1, ri: ri, side: 'right', outLen: out.length, desc: '右 ' + (ri + 1) + ' 行目はどの左の行とも一致しなかったため、左側の列を NULL で埋めて出力します(' + j.type + ' JOIN)。' });
        });
      }
      frames.push({ phase: 'joinEnd', stage: si, outLen: out.length, desc: (k + 1) + ' 番目の結合が完了: ' + out.length + ' 行。' });
      current = out;
    });

    if (P.where) {
      var kept = [], wtext = exprText(P.where);
      var ws = { kind: 'where', width: scope.length, input: current, kept: kept, text: wtext, values: [] };
      var wi = stages.push(ws) - 1;
      frames.push({ phase: 'whereStart', stage: wi, idx: -1, keptLen: 0, desc: 'WHERE ' + wtext + ' で ' + current.length + ' 行を絞り込みます(TRUE の行だけを残す)。' });
      current.forEach(function (row, i) {
        var v = truth(evaluate(P.where, row));
        ws.values.push(v);
        if (v === true) kept.push(row);
        frames.push({ phase: 'where', stage: wi, idx: i, value: v, keptLen: kept.length, desc: (i + 1) + ' 行目: ' + wtext + ' → ' + truthLabel(v) + (v === true ? '(残す)' : '(除外)') });
      });
      current = kept;
    }
    if (P.orderBy.length) {
      var keyed = current.map(function (row, i) { return { row: row, i: i }; });
      keyed.sort(function (x, y) {
        for (var k = 0; k < P.orderBy.length; k++) {
          var o = P.orderBy[k];
          var c = sortCompare(evaluate(o.expr, x.row), evaluate(o.expr, y.row));
          if (c !== 0) return o.desc ? -c : c;
        }
        return x.i - y.i;
      });
      current = keyed.map(function (x) { return x.row; });
      var otext = P.orderBy.map(function (o) { return exprText(o.expr) + (o.desc ? ' DESC' : ' ASC'); }).join(', ');
      var oi = stages.push({ kind: 'order', width: scope.length, rows: current, text: otext }) - 1;
      frames.push({ phase: 'order', stage: oi, desc: 'ORDER BY ' + otext + ' で並べ替えました(NULL は最小値として扱います)。' });
    }
    var projected = current.map(function (row) { return P.columns.map(function (c) { var v = evaluate(c.node, row); return typeof v === 'boolean' ? (v ? 1 : 0) : v; }); });
    var distinctRemoved = 0;
    if (P.distinct) {
      var seen = {}, uniq = [];
      projected.forEach(function (r) { var key = JSON.stringify(r); if (!seen[key]) { seen[key] = true; uniq.push(r); } });
      distinctRemoved = projected.length - uniq.length;
      projected = uniq;
    }
    var limited = P.limit != null ? projected.slice(0, P.limit) : projected;
    var result = { columns: P.columns.map(function (c) { return c.name; }), labels: P.columns.map(function (c) { return c.label; }), rows: limited };
    var pi = stages.push({ kind: 'project', result: result }) - 1;
    frames.push({ phase: 'project', stage: pi, done: true, desc: 'SELECT: ' + result.labels.join(', ') + ' を取り出し' + (P.distinct ? '、DISTINCT で重複 ' + distinctRemoved + ' 行を除去' : '') + (P.limit != null ? '、LIMIT ' + P.limit + ' を適用' : '') + 'しました。結果は ' + limited.length + ' 行です。' });
    return { ok: true, frames: frames, stages: stages, scope: scope.map(function (s) { return { name: s.name, alias: s.alias, columns: s.columns }; }), result: result };
  }

  /* ---------- 参照実装(集合演算による定義どおりの計算) ---------- */
  function reference(input) {
    var P = prepare(input);
    if (!P.ok) return null;
    var scope = P.scope;
    var rel = scope[0].rows.map(function (r) { return [r]; });
    P.joins.forEach(function (j, k) {
      var right = scope[k + 1].rows;
      // 直積 → 条件で選択(内部結合の定義)
      var product = [];
      rel.forEach(function (l) { right.forEach(function (r) { product.push(l.concat([r])); }); });
      var inner = product.filter(function (row) { return !j.on || truth(evaluate(j.on, row)) === true; });
      var res = inner.slice();
      if (j.type === 'LEFT' || j.type === 'FULL') {
        rel.forEach(function (l) { if (!inner.some(function (row) { return row.slice(0, k + 1).every(function (x, i) { return x === l[i]; }); })) res.push(l.concat([null])); });
      }
      if (j.type === 'RIGHT' || j.type === 'FULL') {
        right.forEach(function (r) { if (!inner.some(function (row) { return row[k + 1] === r; })) res.push(new Array(k + 1).fill(null).concat([r])); });
      }
      rel = res;
    });
    if (P.where) rel = rel.filter(function (row) { return truth(evaluate(P.where, row)) === true; });
    if (P.orderBy.length) {
      rel = rel.map(function (row, i) { return { row: row, i: i }; }).sort(function (x, y) {
        for (var k = 0; k < P.orderBy.length; k++) { var c = sortCompare(evaluate(P.orderBy[k].expr, x.row), evaluate(P.orderBy[k].expr, y.row)); if (c) return P.orderBy[k].desc ? -c : c; }
        return 0;
      }).map(function (x) { return x.row; });
    }
    var rows = rel.map(function (row) { return P.columns.map(function (c) { var v = evaluate(c.node, row); return typeof v === 'boolean' ? (v ? 1 : 0) : v; }); });
    if (P.distinct) { var seen = {}; rows = rows.filter(function (r) { var key = JSON.stringify(r); if (seen[key]) return false; seen[key] = true; return true; }); }
    return { rows: rows, ordered: P.orderBy.length > 0, orderKeys: P.orderBy, hasLimit: P.limit != null, limit: P.limit };
  }

  function canonical(rows) { return rows.map(function (r) { return JSON.stringify(r); }).sort(); }

  function verify(input, out) {
    var ref = reference(input);
    var got = out.result.rows;
    var checks = [];
    if (!ref.hasLimit || ref.ordered) {
      var expRows = ref.hasLimit ? ref.rows.slice(0, ref.limit) : ref.rows;
      var a = canonical(expRows), b = canonical(got);
      checks.push({ label: '結果の行集合 = 参照実装(直積→選択→外部行の追加 による定義どおりの計算)', ok: a.join('\n') === b.join('\n'), expected: expRows.length + ' 行', actual: got.length + ' 行' });
    } else {
      checks.push({ label: '結果の行数 = 参照実装(ORDER BY なしの LIMIT は行の選ばれ方が不定のため件数のみ比較)', ok: Math.min(ref.rows.length, ref.limit) === got.length, expected: String(Math.min(ref.rows.length, ref.limit)), actual: String(got.length) });
    }
    if (ref.ordered) {
      var okOrder = true;
      // 並び順: 隣接行で ORDER BY キーが逆転していないこと
      var P = prepare(input);
      var keyIdx = P.orderBy.map(function (o) { return P.columns.findIndex(function (c) { return c.node.type === 'col' && o.expr.type === 'col' && c.node.ti === o.expr.ti && c.node.ci === o.expr.ci; }); });
      if (keyIdx.every(function (k) { return k >= 0; })) {
        for (var i = 1; i < got.length; i++) {
          for (var k = 0; k < keyIdx.length; k++) {
            var c = sortCompare(got[i - 1][keyIdx[k]], got[i][keyIdx[k]]);
            if (P.orderBy[k].desc) c = -c;
            if (c < 0) break;
            if (c > 0) { okOrder = false; break; }
          }
        }
        checks.push({ label: 'ORDER BY の並び順が守られている', ok: okOrder, expected: '昇順/降順どおり', actual: okOrder ? 'どおり' : '逆転あり' });
      }
    }
    var lastFrame = out.frames[out.frames.length - 1];
    checks.push({ label: '最終フレームの行数 = 結果の行数', ok: out.stages[lastFrame.stage].result.rows.length === got.length, expected: String(got.length), actual: String(out.stages[lastFrame.stage].result.rows.length) });
    return { ok: checks.every(function (c) { return c.ok; }), checks: checks };
  }

  return { LIMITS: LIMITS, parseTables: parseTables, tokenize: tokenize, parse: parse, prepare: prepare, validate: validate, run: run, reference: reference, verify: verify, fmt: fmt, exprText: exprText, truthLabel: truthLabel };
}));
