// コマンドラインからのバックアップ(サーバー停止中でも実行可能)
// 使い方: npm run backup  → data/backups/<ws>/ に現在のワークスペースを複製
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const dataDir = path.resolve(ROOT, process.env.LAB_DATA_DIR || 'data');
const stamp = new Date().toISOString().replace(/[:.]/g, '-');
let n = 0;
for (const ws of ['main', 'sample']) {
  const src = path.join(dataDir, 'workspaces', `${ws}.json`);
  if (!fs.existsSync(src)) continue;
  try { JSON.parse(fs.readFileSync(src, 'utf8')); } catch { console.warn(`警告: ${src} は JSON として読み込めません(そのまま退避します)`); }
  const dir = path.join(dataDir, 'backups', ws);
  fs.mkdirSync(dir, { recursive: true });
  const dest = path.join(dir, `${stamp}_cli_${Math.random().toString(16).slice(2, 6)}.json`);
  fs.copyFileSync(src, dest);
  console.log(`バックアップ: ${dest}`); n++;
}
if (!n) console.log('バックアップ対象のデータがありません。');
