// .env 読み込み(外部ライブラリ不使用)。既に環境変数にある値は上書きしない。
import fs from 'node:fs';

export function loadEnvFile(file) {
  if (!fs.existsSync(file)) return {};
  const loaded = {};
  for (const line of fs.readFileSync(file, 'utf8').split(/\r?\n/)) {
    const m = line.match(/^\s*([A-Za-z_][A-Za-z0-9_]*)\s*=\s*(.*)\s*$/);
    if (!m) continue;
    let v = m[2];
    if ((v.startsWith('"') && v.endsWith('"')) || (v.startsWith("'") && v.endsWith("'"))) v = v.slice(1, -1);
    if (process.env[m[1]] === undefined) { process.env[m[1]] = v; loaded[m[1]] = true; }
  }
  return loaded;
}
