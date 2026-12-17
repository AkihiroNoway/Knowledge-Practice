// 機密・個人情報らしき文字列の簡易検出(警告用。完全な検出は保証しない)
const RULES = [
  { type: 'APIキー(OpenAI/Anthropic形式)', re: /\bsk-(?:ant-)?[A-Za-z0-9_\-]{20,}/g },
  { type: 'APIキー(Google形式)', re: /\bAIza[0-9A-Za-z_\-]{30,}/g },
  { type: 'アクセストークン(GitHub形式)', re: /\bgh[pousr]_[A-Za-z0-9]{30,}/g },
  { type: 'メールアドレス', re: /[A-Za-z0-9._%+\-]+@[A-Za-z0-9.\-]+\.[A-Za-z]{2,}/g },
  { type: '電話番号', re: /(?<![\d-])0\d{1,4}-\d{1,4}-\d{3,4}(?![\d-])/g },
  { type: 'クレジットカード番号らしき数字', re: /(?<!\d)(?:\d{4}[ -]?){3}\d{4}(?!\d)/g },
  { type: '秘密鍵', re: /-----BEGIN [A-Z ]*PRIVATE KEY-----/g },
];

export function detectSensitive(text) {
  const s = String(text ?? '');
  const hits = [];
  for (const r of RULES) {
    const found = s.match(r.re);
    if (found && found.length) hits.push({ type: r.type, count: found.length, sample: mask(found[0]) });
  }
  return hits;
}

function mask(v) {
  if (v.length <= 6) return '***';
  return v.slice(0, 3) + '***' + v.slice(-2);
}
