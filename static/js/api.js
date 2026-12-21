// API クライアント。更新系には CSRF 対策の X-KC-Client ヘッダーを付ける。
export class ApiError extends Error {
  constructor(status, payload) {
    const err = (payload && payload.error) || {};
    super(err.message || `通信エラー(${status})`);
    this.status = status;
    this.code = err.code;
    this.fields = err.fields || {};
  }
}

async function request(method, path, body) {
  const opts = { method, headers: { Accept: 'application/json' } };
  if (method !== 'GET') opts.headers['X-KC-Client'] = 'web';
  if (body !== undefined) {
    opts.headers['Content-Type'] = 'application/json';
    opts.body = JSON.stringify(body);
  }
  let res;
  try {
    res = await fetch('/api/v1' + path, opts);
  } catch (e) {
    throw new ApiError(0, { error: { message: 'サーバーに接続できません。アプリが起動しているか確認してください。' } });
  }
  const text = await res.text();
  let data = null;
  try { data = text ? JSON.parse(text) : null; } catch { data = null; }
  if (!res.ok) throw new ApiError(res.status, data);
  return data;
}

const qs = (params) => {
  const u = new URLSearchParams();
  for (const [k, v] of Object.entries(params || {})) if (v !== '' && v !== null && v !== undefined) u.set(k, v);
  const s = u.toString();
  return s ? '?' + s : '';
};

export const api = {
  meta: () => request('GET', '/meta'),
  dashboard: () => request('GET', '/dashboard'),
  search: (q) => request('GET', '/search' + qs({ q })),
  list: (res, params) => request('GET', `/r/${res}` + qs(params)),
  get: (res, id) => request('GET', `/r/${res}/${id}`),
  create: (res, data) => request('POST', `/r/${res}`, data),
  update: (res, id, data) => request('PATCH', `/r/${res}/${id}`, data),
  remove: (res, id) => request('DELETE', `/r/${res}/${id}`),
  restore: (res, id) => request('POST', `/r/${res}/${id}/restore`),
  purge: (res, id) => request('DELETE', `/r/${res}/${id}?purge=1`),
  reviewSummary: (period, start) => request('GET', '/reviews-summary' + qs({ period, start })),
  aiAssist: (payload) => request('POST', '/ai/assist', payload),
  exportJson: (includeSample) => request('GET', '/export' + qs({ include_sample: includeSample ? 1 : 0 })),
  importJson: (payload) => request('POST', '/import', payload),
  loadSamples: () => request('POST', '/samples'),
  removeSamples: () => request('DELETE', '/samples'),
  backups: () => request('GET', '/backups'),
  createBackup: () => request('POST', '/backups'),
  restoreBackup: (name) => request('POST', `/backups/${encodeURIComponent(name)}/restore`),
  csvUrl: (res, includeSample) => `/api/v1/export${qs({ format: 'csv', resource: res, include_sample: includeSample ? 1 : 0 })}`,
  backupUrl: (name) => `/api/v1/backups/${encodeURIComponent(name)}/download`,
};
