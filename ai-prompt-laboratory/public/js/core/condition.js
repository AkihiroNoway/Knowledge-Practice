// 実行条件キー: 同一条件(プロンプト版・変数値・提供元・モデル・設定・利用経路)の実行をまとめる
function stable(obj) {
  if (obj === null || typeof obj !== 'object') return JSON.stringify(obj ?? null);
  if (Array.isArray(obj)) return '[' + obj.map(stable).join(',') + ']';
  const keys = Object.keys(obj).filter((k) => obj[k] !== undefined && obj[k] !== '' && obj[k] !== null).sort();
  return '{' + keys.map((k) => JSON.stringify(k) + ':' + stable(obj[k])).join(',') + '}';
}

export function conditionKey(run) {
  return [
    run.promptVersionId || '-',
    stable(run.variables || {}),
    run.provider || '-',
    (run.model || '-').trim().toLowerCase(),
    run.channel || '-',
    stable(run.settings || {}),
  ].join('|');
}

export function settingsSummary(settings = {}) {
  const parts = [];
  if (settings.temperature !== undefined && settings.temperature !== null && settings.temperature !== '') parts.push(`temperature=${settings.temperature}`);
  if (settings.topP !== undefined && settings.topP !== null && settings.topP !== '') parts.push(`top_p=${settings.topP}`);
  if (settings.maxTokens) parts.push(`max_tokens=${settings.maxTokens}`);
  if (settings.effort) parts.push(`effort=${settings.effort}`);
  if (settings.mode) parts.push(`モード=${settings.mode}`);
  if (settings.other) parts.push(settings.other);
  return parts.join(' / ') || '既定';
}
