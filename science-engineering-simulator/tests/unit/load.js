/* Node.js でアプリのスクリプトを読み込むローダ(ブラウザと同じ順序) */
'use strict';
const fs = require('fs');
const path = require('path');
const ROOT = path.join(__dirname, '..', '..');
const html = fs.readFileSync(path.join(ROOT, 'index.html'), 'utf8');
const scripts = [...html.matchAll(/<script src="([^"]+)"><\/script>/g)].map((m) => m[1]).filter((s) => !s.endsWith('app.js') && !s.includes('ui/'));
for (const s of scripts) require(path.join(ROOT, s));
module.exports = { SES: globalThis.SES, scripts, ROOT };
