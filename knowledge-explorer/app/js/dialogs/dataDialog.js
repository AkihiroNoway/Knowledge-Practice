// データ管理ダイアログ:エクスポート、インポート(事前確認つき)、バックアップと復元、サンプル管理
import { h, add, clear, openDialog, confirmDialog, download, toast, timestampForFile, formatDate } from '../ui.js';
import { exportJSON, exportMarkdown, parseJSON, parseMarkdown, mergeData } from '../io.js';
import { countData, emptyData } from '../model.js';

export async function openDataDialog(app) {
  const root = h('div');
  let pending = null; // インポート待ちの解析結果

  function render() {
    clear(root);
    const cnt = countData(app.data);
    const usage = app.store.usageBytes();
    add(root, 
      h('fieldset', {}, h('legend', { text: '概要' }),
        h('div', { class: 'stats' },
          stat('概念', cnt.concepts), stat('うち実データ', cnt.userConcepts), stat('うちサンプル', cnt.sampleConcepts),
          stat('関係', cnt.relations), stat('AI推定・未検証', cnt.aiUnverified), stat('保存領域の使用量', `${(usage / 1024).toFixed(0)} KB`)),
        h('p', { class: 'muted small-text', text: `データはこのブラウザの localStorage に自動保存されます(最終保存 ${formatDate(app.data.meta.updatedAt)})。ブラウザのデータ消去で失われるため、定期的にファイルへ保存してください。` })),

      h('fieldset', {}, h('legend', { text: 'エクスポート' }),
        h('label', {}, h('input', { type: 'checkbox', id: 'exp-user-only' }), ' 実データのみ(サンプルを除く)'),
        h('div', { class: 'btnrow' },
          h('button', { type: 'button', class: 'btn', text: 'JSON で保存', on: { click: () => doExport('json') } }),
          h('button', { type: 'button', class: 'btn', text: 'Markdown で保存', on: { click: () => doExport('md') } }))),

      h('fieldset', {}, h('legend', { text: 'インポート(JSON / Markdown)' }),
        h('div', { class: 'form-grid' },
          h('label', { for: 'imp-file', text: 'ファイル' }), h('input', { type: 'file', id: 'imp-file', accept: '.json,.md,.markdown,.txt,application/json,text/markdown', on: { change: onFile } }),
          h('label', { for: 'imp-mode', text: '取り込み方法' }), h('select', { id: 'imp-mode', on: { change: renderPreview } },
            h('option', { value: 'merge-skip', text: '統合(同じIDは既存を優先)' }),
            h('option', { value: 'merge-overwrite', text: '統合(同じIDは取り込み内容で上書き)' }),
            h('option', { value: 'replace', text: '全置換(現在のデータを置き換える)' }))),
        h('div', { id: 'imp-preview' }),
        h('p', { class: 'muted small-text', text: '取り込み前に現在のデータを自動バックアップします。検証エラーが1件でもあるファイルは取り込みません。' })),

      h('fieldset', {}, h('legend', { text: 'バックアップと復元' }),
        h('div', { class: 'btnrow' },
          h('button', { type: 'button', class: 'btn', text: '今すぐバックアップ', on: { click: () => { const r = app.store.createBackup(app.data, '手動バックアップ'); toast(r.ok ? 'バックアップを作成しました' : r.error, { type: r.ok ? 'info' : 'error' }); render(); } } }),
          h('button', { type: 'button', class: 'btn', text: '全データをファイルに保存', on: { click: () => { download(`knowledge-explorer-backup-${timestampForFile()}.json`, exportJSON(app.data)); toast('バックアップファイルを保存しました'); } } })),
        backupTable(),
        h('p', { class: 'muted small-text', text: `ブラウザ内に最大 ${app.store.maxBackups} 件まで保持し、古いものから削除します。ファイルからの復元は上の「インポート」で「全置換」を選択してください。` })),

      h('fieldset', {}, h('legend', { text: 'サンプルデータ' }),
        h('p', { class: 'small-text', text: 'サンプルデータは「サンプル」区分で管理され、実データとは区別して表示・エクスポート・削除できます。' }),
        h('div', { class: 'btnrow' },
          h('button', { type: 'button', class: 'btn', text: 'サンプルを追加読み込み', on: { click: loadSample } }),
          h('button', { type: 'button', class: 'btn danger', text: 'サンプルデータを削除', disabled: !cnt.sampleConcepts, on: { click: removeSample } }))),

      quarantineBox(),

      h('fieldset', {}, h('legend', { text: '初期化' }),
        h('div', { class: 'btnrow' },
          h('button', { type: 'button', class: 'btn danger', text: 'すべてのデータを削除', on: { click: resetAll } })),
        h('p', { class: 'muted small-text', text: '削除前に自動バックアップを作成します。バックアップから復元できます。' })),
    );
    renderPreview();
  }

  function stat(k, v) {
    return h('div', { class: 'stat' }, h('div', { class: 'v', text: String(v) }), h('div', { class: 'k', text: k }));
  }

  function doExport(kind) {
    const userOnly = root.querySelector('#exp-user-only').checked;
    const ids = userOnly ? app.data.concepts.filter((c) => c.origin !== 'sample').map((c) => c.id) : null;
    if (userOnly && !ids.length) { toast('実データの概念がありません'); return; }
    const stamp = timestampForFile();
    if (kind === 'json') download(`knowledge-explorer-${userOnly ? 'user-' : ''}${stamp}.json`, exportJSON(app.data, { conceptIds: ids }));
    else download(`knowledge-explorer-${userOnly ? 'user-' : ''}${stamp}.md`, exportMarkdown(app.data, { conceptIds: ids }), 'text/markdown');
    toast(`${kind === 'json' ? 'JSON' : 'Markdown'} で保存しました`);
  }

  async function onFile(e) {
    const file = e.target.files[0];
    pending = null;
    if (!file) { renderPreview(); return; }
    if (file.size > 20 * 1024 * 1024) { pending = { name: file.name, result: { data: null, errors: ['ファイルが大きすぎます(上限 20MB)'], warnings: [] } }; renderPreview(); return; }
    const text = await file.text();
    const isJson = /\.json$/i.test(file.name) || /^\s*[[{]/.test(text);
    pending = { name: file.name, kind: isJson ? 'JSON' : 'Markdown', result: isJson ? parseJSON(text) : parseMarkdown(text) };
    renderPreview();
  }

  function renderPreview() {
    const box = root.querySelector('#imp-preview');
    if (!box) return;
    clear(box);
    if (!pending) return;
    const { result } = pending;
    if (result.errors.length) {
      box.append(h('div', { class: 'errors' }, h('strong', { text: `「${pending.name}」は取り込めません(${result.errors.length} 件のエラー)` }),
        h('ul', {}, result.errors.slice(0, 50).map((x) => h('li', { text: x })), result.errors.length > 50 ? h('li', { text: `ほか ${result.errors.length - 50} 件` }) : null)));
      return;
    }
    const mode = root.querySelector('#imp-mode').value;
    const c = countData(result.data);
    box.append(h('p', {}, `「${pending.name}」(${pending.kind}): 概念 ${c.concepts} 件(サンプル ${c.sampleConcepts}・実データ ${c.userConcepts})、関係 ${c.relations} 件。`));
    if (mode !== 'replace') {
      const ids = new Set(app.data.concepts.map((x) => x.id));
      const dup = result.data.concepts.filter((x) => ids.has(x.id)).length;
      box.append(h('p', { class: 'small-text', text: `既存と同じ ID の概念: ${dup} 件(${mode === 'merge-skip' ? '既存を優先して取り込みません' : '取り込み内容で上書きします'})` }));
    } else {
      box.append(h('p', { class: 'small-text', text: `現在のデータ(概念 ${app.data.concepts.length} 件)はバックアップ後に置き換えられます。` }));
    }
    if (result.warnings.length) box.append(h('div', { class: 'warnings' }, h('strong', { text: `警告 ${result.warnings.length} 件` }), h('ul', {}, result.warnings.slice(0, 30).map((x) => h('li', { text: x })))));
    box.append(h('button', { type: 'button', class: 'btn primary', id: 'imp-run', text: '取り込みを実行', on: { click: runImport } }));
  }

  async function runImport() {
    const mode = root.querySelector('#imp-mode').value;
    if (mode === 'replace' && !(await confirmDialog('現在のデータを取り込んだデータで置き換えます。実行前に自動バックアップを作成します。', { okLabel: '置き換える', danger: true }))) return;
    const merged = mergeData(app.data, pending.result.data, { mode: mode === 'replace' ? 'replace' : 'merge', conflict: mode === 'merge-overwrite' ? 'overwrite' : 'skip' });
    if (!merged.data) { toast(`統合結果の検証に失敗したため中止しました: ${(merged.errors || []).join(' / ')}`, { type: 'error' }); return; }
    const ok = app.replaceData(merged.data, `インポート前の自動バックアップ(${pending.name})`, 'インポート');
    if (!ok) return;
    const r = merged.report;
    toast(mode === 'replace' ? `全置換しました(概念 ${r.added} 件・関係 ${r.relationsAdded} 件)` : `取り込みました: 追加 ${r.added}・上書き ${r.updated}・スキップ ${r.skipped}(関係 追加 ${r.relationsAdded}・上書き ${r.relationsUpdated}・スキップ ${r.relationsSkipped})`);
    pending = null;
    render();
  }

  function backupTable() {
    const list = app.store.backupSummaries();
    if (!list.length) return h('p', { class: 'muted small-text', text: 'ブラウザ内のバックアップはまだありません。' });
    return h('table', { class: 'grid', id: 'backup-table' },
      h('thead', {}, h('tr', {}, ['日時', '理由', '概念', '関係', '操作'].map((t) => h('th', { text: t })))),
      h('tbody', {}, list.map((b) => h('tr', {},
        h('td', { class: 'small-text', text: formatDate(b.createdAt) }),
        h('td', { class: 'small-text', text: b.reason }),
        h('td', { class: 'num', text: String(b.counts?.concepts ?? '') }),
        h('td', { class: 'num', text: String(b.counts?.relations ?? '') }),
        h('td', {},
          h('button', { type: 'button', class: 'btn small', text: '復元', on: { click: () => restore(b) } }), ' ',
          h('button', { type: 'button', class: 'btn small', text: '保存', on: { click: () => { const full = app.store.getBackup(b.id); download(`knowledge-explorer-backup-${b.id}.json`, JSON.stringify(full.data, null, 2)); } } }), ' ',
          h('button', { type: 'button', class: 'btn small', text: '削除', on: { click: async () => { if (await confirmDialog(`${formatDate(b.createdAt)} のバックアップを削除しますか。`, { okLabel: '削除', danger: true })) { app.store.deleteBackup(b.id); render(); } } } }))))));
  }

  async function restore(b) {
    if (!(await confirmDialog(`${formatDate(b.createdAt)}(${b.reason})の状態に復元します。現在のデータは復元前に自動バックアップされます。`, { okLabel: '復元する' }))) return;
    const res = app.store.restoreBackup(b.id, app.data);
    if (!res.ok) { toast(res.error, { type: 'error' }); return; }
    app.adoptData(res.data, '復元');
    toast('バックアップから復元しました');
    render();
  }

  async function loadSample() {
    const sample = await app.fetchSample();
    if (!sample) return;
    const merged = mergeData(app.data, sample, { mode: 'merge', conflict: 'skip' });
    if (!merged.data) { toast('サンプルの読み込みに失敗しました', { type: 'error' }); return; }
    if (app.replaceData(merged.data, 'サンプル追加読み込み前の自動バックアップ', 'サンプル追加')) {
      toast(`サンプルを読み込みました(追加 ${merged.report.added} 件、既存のためスキップ ${merged.report.skipped} 件)`);
      render();
    }
  }

  async function removeSample() {
    const n = app.data.concepts.filter((c) => c.origin === 'sample').length;
    if (!(await confirmDialog(`サンプル区分の概念 ${n} 件と、それらに関わる関係を削除します。実データの概念は残ります。削除前に自動バックアップを作成します。`, { okLabel: '削除する', danger: true }))) return;
    const next = JSON.parse(JSON.stringify(app.data));
    const removed = new Set(next.concepts.filter((c) => c.origin === 'sample').map((c) => c.id));
    next.concepts = next.concepts.filter((c) => !removed.has(c.id));
    next.relations = next.relations.filter((r) => !removed.has(r.from) && !removed.has(r.to) && r.origin !== 'sample');
    if (app.replaceData(next, 'サンプル削除前の自動バックアップ', 'サンプル削除')) { toast(`サンプル ${n} 件を削除しました`); render(); }
  }

  async function resetAll() {
    if (!(await confirmDialog('すべての概念と関係を削除します。削除前に自動バックアップを作成します。', { okLabel: 'すべて削除', danger: true }))) return;
    const next = emptyData();
    next.domains = app.data.domains.map((d) => ({ ...d }));
    if (app.replaceData(next, '初期化前の自動バックアップ', '初期化')) { toast('すべてのデータを削除しました(バックアップから復元できます)'); render(); }
  }

  function quarantineBox() {
    const q = app.store.getQuarantine();
    if (!q) return null;
    return h('fieldset', {}, h('legend', { text: '破損データの退避' }),
      h('p', { class: 'small-text', text: `${formatDate(q.savedAt)} に読み込めなかった保存データを退避しています(理由: ${String(q.reason).slice(0, 200)})。` }),
      h('button', { type: 'button', class: 'btn small', text: '退避データをファイルに保存', on: { click: () => download(`knowledge-explorer-quarantine-${timestampForFile()}.txt`, q.raw, 'text/plain') } }));
  }

  render();
  await openDialog({ title: 'データ管理', body: root, wide: true, id: 'data-dialog', buttons: [{ label: '閉じる', value: null, primary: true }] });
}
