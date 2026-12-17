// データ管理: バックアップ/復元、エクスポート/インポート、サンプルデータ、AI設定の確認
import { api } from '../api.js';
import { h, toast, confirmDialog, download, fmtDateTime } from '../util.js';

const KIND_LABEL = {
  manual: '手動', auto: '自動', 'pre-restore': '復元前退避', 'pre-import': 'インポート前', 'pre-migration': '更新前', 'pre-sample': 'サンプル操作前',
};

function section(title, desc, ...body) {
  return h('section', { class: 'panel data-section' }, h('h2', {}, title), desc ? h('p', { class: 'muted' }, desc) : null, ...body);
}

export async function renderData(main, state) {
  const token = location.hash; // 描画完了前に別画面へ移動した場合は描画しない
  const rerender = () => { if (location.hash === token) renderData(main, state); };
  let backups = { items: [], dir: '' };
  let dash = { sample_count: 0 };
  try { [backups, dash] = await Promise.all([api.backups(), api.dashboard()]); } catch (e) { toast(e.message, 'error'); }

  // ---- バックアップ
  const backupTable = h('table', { class: 'data-table compact', 'aria-label': 'バックアップ一覧' },
    h('thead', {}, h('tr', {}, ['ファイル名', '種類', '作成日時', 'サイズ', '操作'].map((t) => h('th', { scope: 'col' }, t)))),
    h('tbody', {}, backups.items.map((b) => h('tr', {},
      h('td', { class: 'mono' }, b.name), h('td', {}, KIND_LABEL[b.kind] || b.kind), h('td', { class: 'num' }, fmtDateTime(b.created_at)),
      h('td', { class: 'num' }, `${(b.size / 1024).toFixed(0)} KB`),
      h('td', {},
        h('a', { class: 'btn btn-tiny', href: api.backupUrl(b.name), download: b.name }, 'ダウンロード'), ' ',
        h('button', { type: 'button', class: 'btn btn-tiny btn-danger-outline', onclick: async () => {
          const ok = await confirmDialog(`バックアップ「${b.name}」の内容で現在のデータを置き換えます。復元の直前に現在のデータを自動で退避(復元前退避)するため、元に戻すこともできます。`, { title: 'バックアップから復元', okLabel: '復元する', danger: true });
          if (!ok) return;
          try {
            const r = await api.restoreBackup(b.name);
            toast(`復元しました。復元前のデータは ${r.safety_backup} に退避しました。`, 'success', 6000);
            rerender();
          } catch (e) { toast(e.message, 'error'); }
        } }, '復元'))))));

  const backupSec = section('バックアップと復元',
    'データベースは1ファイル(SQLite)です。起動時に24時間ごとの自動バックアップを作成し、インポート・復元・サンプル操作・スキーマ更新の前にも自動で退避します。手動バックアップは自動削除されません。',
    h('div', { class: 'row-actions' },
      h('button', { type: 'button', class: 'btn btn-primary', onclick: async () => {
        try { const r = await api.createBackup(); toast(`バックアップを作成しました: ${r.name}`, 'success'); rerender(); } catch (e) { toast(e.message, 'error'); }
      } }, '今すぐバックアップ'),
      h('span', { class: 'muted mono' }, `保存先: ${backups.dir}`)),
    backups.items.length ? h('div', { class: 'table-scroll' }, backupTable) : h('p', { class: 'empty' }, 'バックアップはまだありません。'));

  // ---- エクスポート/インポート
  const includeSample = h('input', { type: 'checkbox', class: 'checkbox', id: 'exp-sample' });
  const fileInput = h('input', { type: 'file', accept: '.json,application/json', class: 'input', 'aria-label': 'インポートするJSONファイル' });
  const exportSec = section('エクスポートとインポート',
    'JSON形式で全モジュールのデータを書き出します。参照は不変ID(UID)で表現されるため、別のPCへの移行や他アプリとの連携に使えます。インポートはUIDをキーに統合し、取込側が新しい場合のみ更新します(既存データは削除しません)。',
    h('div', { class: 'row-actions' },
      h('label', { class: 'check-label', for: 'exp-sample' }, includeSample, ' サンプルデータも含める'),
      h('button', { type: 'button', class: 'btn btn-primary', onclick: async () => {
        try {
          const data = await api.exportJson(includeSample.checked);
          const stamp = data.exported_at.slice(0, 19).replace(/[-:]/g, '').replace('T', '-');
          download(`kc-export-${stamp}.json`, JSON.stringify(data, null, 1));
          toast('エクスポートしました。', 'success');
        } catch (e) { toast(e.message, 'error'); }
      } }, 'JSONエクスポート')),
    h('div', { class: 'row-actions' }, fileInput,
      h('button', { type: 'button', class: 'btn', onclick: async () => {
        const file = fileInput.files[0];
        if (!file) { toast('ファイルを選択してください。', 'error'); return; }
        let payload;
        try { payload = JSON.parse(await file.text()); } catch { toast('JSONとして読み込めません。', 'error'); return; }
        const counts = payload && payload.data ? Object.entries(payload.data).map(([k, v]) => `${state.meta.resources[k]?.label || k} ${Array.isArray(v) ? v.length : '?'}件`).join('、') : '';
        const ok = await confirmDialog(`「${file.name}」を取り込みます(${counts})。取込前に自動でバックアップを作成します。`, { okLabel: 'インポート' });
        if (!ok) return;
        try {
          const r = await api.importJson(payload);
          const sum = Object.entries(r.summary).filter(([, v]) => v.created || v.updated)
            .map(([k, v]) => `${state.meta.resources[k].label}: 追加${v.created} 更新${v.updated}`).join(' / ') || '変更なし';
          toast(`インポート完了(${sum})。事前バックアップ: ${r.backup}`, 'success', 8000);
          rerender();
        } catch (e) { toast(e.fields && e.fields.file ? e.fields.file : e.message, 'error', 8000); }
      } }, 'インポート')),
    h('p', { class: 'muted' }, 'CSV(Excel対応・BOM付きUTF-8)は各一覧画面の「CSV出力」から書き出せます。'));

  // ---- サンプルデータ
  const sampleSec = section('サンプルデータ',
    'サンプルデータは「サンプル」の印が付き、実データと区別されます。一括削除はサンプルの印が付いたデータのみを対象とし、実データには影響しません(実データからサンプルへの参照は解除されます)。',
    h('p', {}, '現在のサンプルデータ: ', h('strong', { class: 'num' }, `${dash.sample_count}件`)),
    h('div', { class: 'row-actions' },
      h('button', { type: 'button', class: 'btn', onclick: async () => {
        try { const r = await api.loadSamples(); const n = Object.values(r.summary).reduce((s, v) => s + v.created, 0); toast(`サンプルデータを${n}件読み込みました。`, 'success'); rerender(); (await import('../app.js')).refreshSampleIndicator(); }
        catch (e) { toast(e.message, 'error'); }
      } }, 'サンプルデータを読み込む'),
      h('button', { type: 'button', class: 'btn btn-danger-outline', disabled: !dash.sample_count, onclick: async () => {
        const ok = await confirmDialog(`サンプルデータ ${dash.sample_count}件を削除します。サンプルを編集していた場合、その変更も削除されます。実データは削除されません。事前に自動バックアップを作成します。`, { okLabel: 'サンプルを削除', danger: true });
        if (!ok) return;
        try { const r = await api.removeSamples(); const n = Object.values(r.removed).reduce((s, v) => s + v, 0); toast(`サンプルデータを${n}件削除しました。`, 'success'); rerender(); (await import('../app.js')).refreshSampleIndicator(); }
        catch (e) { toast(e.message, 'error'); }
      } }, 'サンプルデータを一括削除')));

  // ---- AI とシステム情報
  const ai = state.meta.ai || {};
  const sysSec = section('AI支援とシステム情報', null,
    h('dl', { class: 'kv' },
      h('dt', {}, 'AI処理'), h('dd', {}, ai.provider === 'anthropic' ? `外部AI(Anthropic API, モデル ${ai.model})` : 'ローカル処理(外部通信なし)', ai.note ? h('div', { class: 'warn' }, ai.note) : null),
      h('dt', {}, '設定方法'), h('dd', {}, '外部AIを使う場合は .env に KC_AI_PROVIDER=anthropic を設定し、anthropic パッケージを導入して認証情報(ANTHROPIC_API_KEY 等)を環境変数で与えます。キーは画面・データベース・エクスポートに保存されません。'),
      h('dt', {}, 'バージョン'), h('dd', {}, `${state.meta.app} v${state.meta.version} / API ${state.meta.api_version}`),
      h('dt', {}, 'スキーマ'), h('dd', { class: 'mono' }, Object.entries(state.meta.schema).map(([k, v]) => `${k}:v${v}`).join('  ')),
      h('dt', {}, 'データ保存先'), h('dd', { class: 'mono' }, state.meta.data_dir),
      h('dt', {}, '連携API'), h('dd', {}, h('span', { class: 'mono' }, 'GET /api/v1/meta'), ' でモジュール・項目定義を取得できます(詳細は ARCHITECTURE.md)。')));

  if (location.hash !== token) return;
  main.replaceChildren(h('div', { class: 'view view-data' },
    h('div', { class: 'view-head' }, h('h1', {}, 'データ管理')),
    h('div', { class: 'data-grid' }, backupSec, h('div', { class: 'data-col' }, exportSec, sampleSec, sysSec))));
}
