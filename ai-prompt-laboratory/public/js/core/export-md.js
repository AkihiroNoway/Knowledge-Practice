// 成功プロンプトを再利用可能な Markdown テンプレートとして出力
import { providerLabel, labelOf, VERSION_STATUS } from './constants.js';

const yamlStr = (s) => JSON.stringify(String(s ?? ''));
const fmt = (x, d = 1) => (x === null || x === undefined || !Number.isFinite(x) ? '—' : x.toFixed(d));

/** Markdown 内のコードフェンスが本文の ``` と衝突しないよう、本文より長いフェンスを選ぶ */
export function fenceFor(text) {
  const runs = String(text ?? '').match(/`{3,}/g) || [];
  const maxLen = runs.reduce((m, r) => Math.max(m, r.length), 2);
  return '`'.repeat(maxLen + 1);
}

/**
 * @param {object} p {prompt, version, evidence:{rows, criteriaLabels}, generatedAt, workspaceKind}
 */
export function buildTemplateMarkdown({ prompt, version, evidence, generatedAt = new Date().toISOString(), workspaceKind = 'real' }) {
  const lines = [];
  lines.push('---');
  lines.push(`title: ${yamlStr(prompt.title)}`);
  lines.push(`version: ${version.versionNo}`);
  lines.push(`status: ${yamlStr(labelOf(VERSION_STATUS, version.status))}`);
  lines.push(`task_type: ${yamlStr(prompt.taskType || '')}`);
  lines.push(`tags: [${(prompt.tags || []).map(yamlStr).join(', ')}]`);
  lines.push(`variables: [${(version.variables || []).map((v) => yamlStr(v.name)).join(', ')}]`);
  lines.push(`exported_at: ${yamlStr(generatedAt)}`);
  lines.push(`source: "AI Prompt Laboratory"`);
  if (workspaceKind === 'sample') lines.push('data_kind: "sample"');
  lines.push('---');
  lines.push('');
  lines.push(`# ${prompt.title}(v${version.versionNo})`);
  lines.push('');
  if (workspaceKind === 'sample') { lines.push('> 注意: このテンプレートはサンプルデータから出力されました。'); lines.push(''); }
  if (prompt.purpose) { lines.push('## 目的・用途'); lines.push(''); lines.push(prompt.purpose); lines.push(''); }
  if (version.changeNote) { lines.push('## この版の変更点'); lines.push(''); lines.push(version.changeNote); lines.push(''); }

  lines.push('## 変数');
  lines.push('');
  if ((version.variables || []).length) {
    lines.push('| 変数 | 説明 | 必須 | 既定値 |');
    lines.push('|---|---|---|---|');
    for (const v of version.variables) {
      lines.push(`| \`{{${v.name}}}\` | ${cell(v.description)} | ${v.required ? '必須' : '任意'} | ${cell(v.defaultValue)} |`);
    }
  } else {
    lines.push('変数なし');
  }
  lines.push('');

  if (version.systemText) {
    const f = fenceFor(version.systemText);
    lines.push('## システムプロンプト');
    lines.push('');
    lines.push(f + 'text');
    lines.push(version.systemText);
    lines.push(f);
    lines.push('');
  }
  const f = fenceFor(version.body);
  lines.push('## プロンプト本文');
  lines.push('');
  lines.push(f + 'text');
  lines.push(version.body || '');
  lines.push(f);
  lines.push('');

  const rows = evidence?.rows || [];
  lines.push('## 検証結果(モデル別)');
  lines.push('');
  if (rows.length) {
    const keys = evidence.criteriaKeys || [];
    const labels = evidence.criteriaLabels || {};
    lines.push(`| モデル | 実行数 | 評価済 | ${keys.map((k) => labels[k] || k).join(' | ')} | 平均所要時間(秒) | 平均修正工数(分) |`);
    lines.push(`|---|---:|---:|${keys.map(() => '---:').join('|')}|---:|---:|`);
    for (const r of rows) {
      lines.push(`| ${cell(r.label)} | ${r.n} | ${r.evaluatedN} | ${keys.map((k) => fmt(r.scores[k])).join(' | ')} | ${fmt(r.duration)} | ${fmt(r.fix)} |`);
    }
    lines.push('');
    lines.push('スコアは評価尺度を 0〜100 に正規化した平均値。評価済が3件未満の値は参考値として扱うこと。');
  } else {
    lines.push('検証記録なし');
  }
  lines.push('');
  lines.push('## 使い方');
  lines.push('');
  lines.push('1. 変数 `{{…}}` を実際の値に置き換える。');
  lines.push('2. 推奨モデルと設定で実行し、出力を評価観点に沿って確認する。');
  lines.push('3. 結果を AI Prompt Laboratory に記録し、再現性を検証する。');
  lines.push('');
  return lines.join('\n');
}

function cell(s) {
  return String(s ?? '').replace(/\|/g, '\\|').replace(/\r?\n/g, ' ');
}
