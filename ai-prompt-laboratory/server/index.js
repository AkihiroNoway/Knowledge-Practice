// AI Prompt Laboratory ローカルサーバー(Node.js 標準ライブラリのみ)
import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { loadEnvFile } from './env.js';
import { createApi, Store, APP_VERSION } from './api.js';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const PUBLIC = path.join(ROOT, 'public');
const MAX_BODY = 30 * 1024 * 1024;
const MIME = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8', '.json': 'application/json; charset=utf-8', '.svg': 'image/svg+xml', '.ico': 'image/x-icon', '.md': 'text/markdown; charset=utf-8' };
const SECURITY_HEADERS = {
  'x-content-type-options': 'nosniff',
  'x-frame-options': 'DENY',
  'referrer-policy': 'no-referrer',
  'content-security-policy': "default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data:; connect-src 'self'; object-src 'none'; base-uri 'none'; frame-ancestors 'none'",
};

export function createServer({ dataDir, host = '127.0.0.1', env = process.env, seedFile = path.join(ROOT, 'sample', 'sample-data.json') } = {}) {
  const store = new Store(dataDir, { seedFile });
  const api = createApi({ store, env });
  const allowedHosts = new Set(['localhost', '127.0.0.1', '[::1]', host]);

  const server = http.createServer(async (req, res) => {
    const send = (status, body, headers = {}) => {
      res.writeHead(status, { ...SECURITY_HEADERS, ...headers });
      res.end(body);
    };
    const sendJson = (status, obj, headers = {}) => send(status, JSON.stringify(obj), { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store', ...headers });
    try {
      // DNSリバインディング・他サイトからの操作を防ぐ
      const hostName = (req.headers.host || '').replace(/:\d+$/, '');
      if (!allowedHosts.has(hostName)) return sendJson(403, { error: '許可されていないホスト名です' });
      const url = new URL(req.url, `http://${req.headers.host}`);
      if (url.pathname.startsWith('/api/')) {
        if (req.method !== 'GET') {
          const origin = req.headers.origin;
          if (origin && new URL(origin).host !== req.headers.host) return sendJson(403, { error: '他のオリジンからの操作は許可されていません' });
          if (req.method !== 'DELETE' && !(req.headers['content-type'] || '').includes('application/json')) return sendJson(415, { error: 'Content-Type は application/json を指定してください' });
        }
        let body = null;
        if (req.method === 'POST' || req.method === 'PUT') {
          const chunks = []; let size = 0;
          for await (const ch of req) {
            size += ch.length;
            if (size > MAX_BODY) return sendJson(413, { error: `リクエストが大きすぎます(上限 ${MAX_BODY / 1024 / 1024}MB)` });
            chunks.push(ch);
          }
          const text = Buffer.concat(chunks).toString('utf8');
          if (text) {
            try { body = JSON.parse(text); } catch { return sendJson(400, { error: 'JSONの形式が不正です' }); }
          }
        }
        const r = await api(req, url, body);
        const headers = {};
        if (r.download) headers['content-disposition'] = `attachment; filename="${r.download}"`;
        return sendJson(r.status || 200, r.body, headers);
      }
      // 静的ファイル
      if (req.method !== 'GET' && req.method !== 'HEAD') return sendJson(405, { error: 'Method Not Allowed' });
      let rel = decodeURIComponent(url.pathname);
      if (rel === '/' || rel === '') rel = '/index.html';
      const file = path.resolve(PUBLIC, '.' + rel);
      if (!file.startsWith(PUBLIC + path.sep)) return send(403, 'Forbidden');
      if (!fs.existsSync(file) || !fs.statSync(file).isFile()) return send(404, 'Not Found', { 'content-type': 'text/plain; charset=utf-8' });
      const ext = path.extname(file).toLowerCase();
      res.writeHead(200, { ...SECURITY_HEADERS, 'content-type': MIME[ext] || 'application/octet-stream', 'cache-control': 'no-cache' });
      if (req.method === 'HEAD') return res.end();
      fs.createReadStream(file).pipe(res);
    } catch (e) {
      const status = e.status && e.status >= 400 && e.status < 600 ? e.status : 500;
      if (status === 500) console.error('[error]', e);
      sendJson(status, { error: status === 500 ? 'サーバー内部エラーが発生しました' : e.message, details: e.details || e.errors, code: e.code, existingId: e.existingId, count: e.count });
    }
  });
  return { server, store };
}

// 直接実行された場合のみ起動
if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  loadEnvFile(path.join(ROOT, '.env'));
  const port = Number(process.env.PORT || 8787);
  const host = process.env.HOST || '127.0.0.1';
  const dataDir = path.resolve(ROOT, process.env.LAB_DATA_DIR || 'data');
  const { server } = createServer({ dataDir, host });
  server.on('error', (e) => {
    if (e.code === 'EADDRINUSE') console.error(`ポート ${port} は使用中です。PORT=8788 などを指定して再起動してください。`);
    else console.error(e);
    process.exit(1);
  });
  server.listen(port, host, () => {
    console.log(`AI Prompt Laboratory v${APP_VERSION}`);
    console.log(`  URL:   http://${host === '0.0.0.0' ? 'localhost' : host}:${port}/`);
    console.log(`  データ: ${dataDir}`);
    console.log('  停止:   Ctrl+C');
  });
}
