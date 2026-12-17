// 設定・データ管理: 試験日・科目B選択分野・表示、エクスポート/インポート、バックアップ/復元、サンプルデータ。
import { api, buildForm, confirmDialog, dataTable, download, h, handleError, kv, section, toast } from '../ui.js';
import { applySettings, refresh, state } from '../app.js';
import { pageHead } from './common.js';

export async function render(root) {
  const [settings, backups, sample] = await Promise.all([api('GET', '/api/settings'), api('GET', '/api/backups'), api('GET', '/api/sample')]);
  root.appendChild(pageHead('設定・データ', 'データはこのPCの data フォルダ内の SQLite ファイルに保存され、外部へ送信されません。'));

  const bSelected = new Set((settings.b_fields || '').split(',').filter(Boolean));
  const form = buildForm([
    { name: 'exam_date', label: '受験予定日', type: 'date', help: '30日前以内になると学習計画の演習比率を上げます' },
    { name: 'daily_mode', label: '既定の学習プログラム', type: 'select', required: true, options: state.meta.plan_modes.map((m) => ({ value: m.value, label: `${m.label}(${m.minutes}分)` })) },
    { name: 'theme', label: '配色', type: 'select', required: true, options: [{ value: 'light', label: 'ライト' }, { value: 'dark', label: 'ダーク' }] },
    { name: 'density', label: '表示の密度', type: 'select', required: true, options: [{ value: 'compact', label: '簡潔(文章量を抑える)' }, { value: 'detail', label: '詳細(解説・根拠を表示)' }] },
  ], settings, {
    submitLabel: '設定を保存',
    onSubmit: async (data) => {
      const b = [...form.querySelectorAll('input[name=bf]:checked')].map((x) => x.value);
      state.settings = await api('PUT', '/api/settings', { ...data, b_fields: b.join(',') });
      applySettings();
      toast('設定を保存しました', 'ok');
    },
  });
  const bBox = h('fieldset', { class: 'form-row full', style: 'border:1px solid var(--line);padding:8px 12px;margin-top:10px' },
    h('legend', { class: 'small' }, '科目Bで選択する予定の分野(問1 情報セキュリティは必須)'),
    h('div', { class: 'form-grid' }, state.meta.b_fields.map((b) => h('label', { class: 'small' },
      h('input', { type: 'checkbox', name: 'bf', value: b.id, checked: b.required || bSelected.has(b.id), disabled: b.required }), ` ${b.name}`))));
  form.querySelector('.form-grid').after(bBox);
  root.appendChild(section('学習設定', form));

  // ---- エクスポート
  root.appendChild(section('エクスポート(バックアップ用JSON)',
    h('p', { class: 'small muted' }, '全データをJSONファイルとして保存します。別のPCへの移行や長期保管に使えます。ファイルには学習記録が含まれるため、取り扱いに注意してください。'),
    h('div', { class: 'toolbar' },
      h('button', { class: 'btn btn-primary', onclick: () => exportData('include') }, 'すべてエクスポート'),
      h('button', { class: 'btn', onclick: () => exportData('exclude') }, '実データのみエクスポート(サンプル除外)'))));

  // ---- インポート
  const file = h('input', { type: 'file', accept: '.json,application/json', 'aria-label': 'インポートするJSONファイル' });
  const result = h('div', { class: 'small' });
  root.appendChild(section('インポート(復元)',
    h('div', { class: 'notice warn small' }, 'インポートすると現在の全データがファイルの内容に置き換わります。実行前に自動でバックアップを作成するため、下の「バックアップ」から元に戻せます。'),
    h('div', { class: 'toolbar' }, file, h('button', { class: 'btn', onclick: importData }, '検証して取り込む')), result));

  async function importData() {
    if (!file.files[0]) { toast('ファイルを選択してください', 'error'); return; }
    let data;
    try {
      data = JSON.parse(await file.files[0].text());
    } catch (e) { toast('JSONとして読み込めません', 'error'); return; }
    try {
      const v = await api('POST', '/api/import/validate', data);
      const lines = Object.entries(v.summary).map(([t, n]) => `${t}: ${n}件`).join('\n');
      if (!(await confirmDialog('インポートの確認', `検証に成功しました。次の内容で現在のデータを置き換えます。\n\n${lines}\n\n実行前に現在のデータを自動バックアップします。`, '置き換える', true))) return;
      const res = await api('POST', '/api/import', data);
      toast(`取り込みました(事前バックアップ: ${res.backup})`, 'ok');
      refresh();
    } catch (e) {
      result.textContent = `取り込めませんでした: ${e.message}`;
      handleError(e);
    }
  }

  // ---- バックアップ
  root.appendChild(section('バックアップと復元',
    h('p', { class: 'small muted' }, 'バックアップは data/backups フォルダに保存されます。起動時(1日1回)、インポート・復元・サンプル削除の前に自動作成されます。古いバックアップは自動削除しません。'),
    h('div', { class: 'toolbar' }, h('button', { class: 'btn btn-primary', onclick: async () => {
      try { const b = await api('POST', '/api/backups'); toast(`作成しました: ${b.name}`, 'ok'); refresh(); } catch (e) { handleError(e); }
    } }, '今すぐバックアップ')),
    dataTable([
      { key: 'name', label: 'ファイル名', render: (b) => h('span', { class: 'mono small' }, b.name) },
      { key: 'created_at', label: '作成日時', render: (b) => b.created_at.replace('T', ' ') },
      { key: 'size', label: 'サイズ', num: true, render: (b) => `${(b.size / 1024).toFixed(0)} KB` },
      { key: 'ops', label: '', sort: false, render: (b) => h('button', { class: 'btn btn-small', onclick: async () => {
        if (!(await confirmDialog('バックアップから復元', `${b.name} の内容で現在のデータを置き換えます。\n実行前に現在のデータを自動バックアップします。`, '復元する', true))) return;
        try { const r = await api('POST', '/api/backups/restore', { name: b.name }); toast(`復元しました(事前バックアップ: ${r.backup})`, 'ok'); refresh(); } catch (e) { handleError(e); }
      } }, '復元') },
    ], backups, { emptyText: 'バックアップはまだありません', initialSort: { key: 'created_at', dir: -1 } })));

  // ---- サンプル
  root.appendChild(section('サンプルデータ',
    h('p', { class: 'small muted' }, 'サンプルデータは架空の参考書・問題・学習履歴で、画面上に「サンプル」と表示されます。実データとは is_sample フラグで区別され、削除してもあなたが登録したデータは削除されません(サンプル問題に記録した演習履歴はサンプルとともに削除されます)。'),
    kv(Object.entries(sample.counts).map(([k, v]) => [{ concepts: '概念', books: '参考書', questions: '問題', attempts: '演習記録', study_sessions: '学習記録' }[k], `${v}件`])),
    h('div', { class: 'toolbar' },
      h('button', { class: 'btn', disabled: sample.loaded, onclick: async () => {
        try { await api('POST', '/api/sample/load'); toast('サンプルデータを読み込みました', 'ok'); refresh(); } catch (e) { handleError(e); }
      } }, 'サンプルデータを読み込む'),
      h('button', { class: 'btn btn-danger', disabled: !sample.loaded, onclick: async () => {
        if (!(await confirmDialog('サンプルデータの削除', 'サンプルデータ(架空)をすべて削除します。実データは削除されません。実行前に自動バックアップを作成します。', '削除', true))) return;
        try { const r = await api('POST', '/api/sample/clear'); toast(`削除しました(事前バックアップ: ${r.backup})`, 'ok'); refresh(); } catch (e) { handleError(e); }
      } }, 'サンプルデータを削除'))));

  root.appendChild(section('このアプリについて', kv([
    ['バージョン', state.meta.app_version],
    ['知識体系', state.meta.syllabus_source],
    ['試験形式', `科目A ${state.meta.exam_format.A.minutes}分・${state.meta.exam_format.A.style}${state.meta.exam_format.A.questions}問 / 科目B ${state.meta.exam_format.B.minutes}分・${state.meta.exam_format.B.style}(${state.meta.exam_format.B.note})`],
    ['出典', state.meta.exam_format.source],
    ['外部通信', 'なし(外部AI・外部サービスを使用しません)'],
  ])));
}

async function exportData(sample) {
  try {
    const res = await fetch(`/api/export?sample=${sample}`);
    if (!res.ok) throw new Error(`エクスポートに失敗しました (${res.status})`);
    const text = await res.text();
    download(`apls-export-${state.meta.today}${sample === 'exclude' ? '-real' : ''}.json`, text);
    toast('エクスポートしました', 'ok');
  } catch (e) { handleError(e); }
}
