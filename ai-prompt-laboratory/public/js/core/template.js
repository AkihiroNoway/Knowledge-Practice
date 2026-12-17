// テンプレート変数の抽出と展開(ブラウザ・Node 共通の純粋関数)
// 変数記法: {{変数名}}  変数名は英数字・アンダースコア・日本語(ひらがな/カタカナ/漢字)・ハイフン
export const VAR_PATTERN = /\{\{\s*([A-Za-z0-9_\-\u3040-\u30ff\u3400-\u9fff]+)\s*\}\}/g;

/** テキスト中の変数名を出現順・重複なしで返す */
export function extractVariables(...texts) {
  const seen = new Set();
  const out = [];
  for (const text of texts) {
    if (typeof text !== 'string') continue;
    for (const m of text.matchAll(VAR_PATTERN)) {
      if (!seen.has(m[1])) { seen.add(m[1]); out.push(m[1]); }
    }
  }
  return out;
}

/**
 * 変数を展開する。値が未指定(undefined/null/空文字)の変数は {{名前}} のまま残し missing に記録する。
 * @returns {{text:string, missing:string[], used:string[]}}
 */
export function renderTemplate(text, values = {}) {
  const missing = new Set();
  const used = new Set();
  const result = String(text ?? '').replace(VAR_PATTERN, (whole, name) => {
    const v = values[name];
    if (v === undefined || v === null || v === '') { missing.add(name); return whole; }
    used.add(name);
    return String(v);
  });
  return { text: result, missing: [...missing], used: [...used] };
}

/** バージョン定義の変数一覧と本文中の変数を突き合わせる */
export function reconcileVariables(defined = [], body = '', system = '') {
  const found = extractVariables(system, body);
  const byName = new Map(defined.map((v) => [v.name, v]));
  const merged = found.map((name) => byName.get(name) || { name, description: '', defaultValue: '', required: true });
  const unused = defined.filter((v) => !found.includes(v.name)).map((v) => v.name);
  return { variables: merged, unused };
}

/** 変数の既定値とユーザー指定値を合成 */
export function resolveValues(variables = [], values = {}) {
  const out = {};
  for (const v of variables) {
    const given = values[v.name];
    out[v.name] = given !== undefined && given !== '' ? given : (v.defaultValue ?? '');
  }
  for (const [k, val] of Object.entries(values)) if (!(k in out)) out[k] = val;
  return out;
}
