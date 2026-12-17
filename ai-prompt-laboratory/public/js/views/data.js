// データ管理・設定: エクスポート/インポート/バックアップ/復元/サンプル初期化/各種設定
import { esc, fmtDate, pageHead, toast, showError, confirmDialog, download, options, formValues, openModal, closeModal } from '../ui.js';
import { api } from '../api.js';
import { state, wsPath, settings, loadData } from '../state.js';
import { PROVIDERS } from '../core/constants.js';

export async function render(main, { refresh }) {
  const s = settings();
  let backups = [];
  try { backups = await api.get(wsPath('/backups')); } catch (e) { showError(e, 'バックアップ一覧を取得できません'); }
  const prov = state.health?.providers || {};
  const counts = state.data ? ['prompts', 'versions', 'experiments', 'runs', 'evaluations', 'rubrics', 'blindSessions'].map((c) => `${c}: ${state.data[c].length}`).join(' / ') : '読み込みエラー';
  const reasonLabel = (r) => ({ daily: '日次自動', manual: '手動', 'before-import': 'インポート前', 'before-merge': '統合前', 'before-restore': '復元前', 'before-reset': '初期化前', corrupt: '障害時退避' }[r] || (r.startsWith('before-delete') ? '削除前' : r));

  main.innerHTML = pageHead('データ管理・設定', '', `現在のワークスペース: <strong>${state.ws === 'sample' ? 'サンプル' : '実データ'}</strong>(${esc(counts)})`) + `
    <h2>エクスポート・インポート</h2>
    <div class="actions">
      <button class="btn btn-primary" id="export">全データをJSONでエクスポート</button>
      <label class="btn">JSONをインポート(置換)<input type="file" accept=".json,application/json" id="import-replace" hidden></label>
      <label class="btn">JSONをインポート(統合: 既存IDは維持)<input type="file" accept=".json,application/json" id="import-merge" hidden></label>
    </div>
    <p class="help">インポート前に自動バックアップを作成します。APIキーはデータに含まれません。サンプルのエクスポートファイルを実データへ取り込む場合は確認が表示されます。</p>
    <h2>バックアップ・復元</h2>
    <div class="actions"><button class="btn" id="backup-now">今すぐバックアップ</button></div>
    <p class="help">削除・インポート・復元の前と、1日の最初の更新前に自動でバックアップします(最新50件を保持。障害時退避は自動削除しません)。保存先: <code>data/backups/${esc(state.ws)}/</code></p>
    <div class="table-wrap" style="max-height:320px;overflow:auto"><table class="data-table"><thead><tr><th>作成日時</th><th>種別</th><th class="num">サイズ</th><th>ファイル</th><th></th></tr></thead><tbody>
      ${backups.map((b) => `<tr><td class="nowrap">${fmtDate(b.createdAt)}</td><td>${esc(reasonLabel(b.reason))}</td><td class="num">${(b.size / 1024).toFixed(1)} KB</td><td class="mono small">${esc(b.name)}</td><td class="nowrap"><a class="btn btn-small" href="${wsPath(`/backups/${encodeURIComponent(b.name)}/download`)}">ダウンロード</a> <button class="btn btn-small" data-restore="${esc(b.name)}">この時点に復元</button></td></tr>`).join('') || '<tr><td colspan="5" class="empty">バックアップはまだありません</td></tr>'}
    </tbody></table></div>
    ${state.ws === 'sample' ? `<h2>サンプルの初期化</h2><p><button class="btn btn-danger" id="reset-sample">サンプルデータを初期状態に戻す</button></p><p class="help">サンプルワークスペースのみ対象です。実データには影響しません。</p>` : ''}
    ${state.data ? settingsHtml(s, prov) : ''}`;

  main.querySelector('#export').addEventListener('click', async () => {
    try {
      const payload = await api.get(wsPath('/export'));
      download(`prompt-lab_${state.ws}_${new Date().toISOString().slice(0, 19).replace(/[:T]/g, '-')}.json`, JSON.stringify(payload, null, 2));
      toast('エクスポートしました', 'ok');
    } catch (e) { showError(e); }
  });
  for (const [id, mode] of [['#import-replace', 'replace'], ['#import-merge', 'merge']]) {
    main.querySelector(id).addEventListener('change', async (e) => {
      const file = e.target.files[0]; e.target.value = '';
      if (!file) return;
      let parsed;
      try { parsed = JSON.parse(await file.text()); } catch { toast('JSONファイルとして読み込めません', 'error'); return; }
      const msg = mode === 'replace' ? `「${file.name}」で現在のワークスペース(${state.ws === 'sample' ? 'サンプル' : '実データ'})を置き換えます。\n現在のデータは自動バックアップされます。` : `「${file.name}」のデータを統合します(同じIDのデータは既存を優先)。`;
      if (!await confirmDialog({ title: 'インポート', message: msg, okLabel: 'インポートする', danger: mode === 'replace' })) return;
      const doImport = async (allowSample) => api.post(wsPath('/import'), { mode, data: parsed, allowSample });
      try {
        let r;
        try { r = await doImport(false); }
        catch (err) {
          if (err.code !== 'SAMPLE_TO_REAL') throw err;
          if (!await confirmDialog({ title: 'サンプルデータの取り込み', message: err.message, okLabel: '取り込む', danger: true })) return;
          r = await doImport(true);
        }
        toast(`インポートしました${r.integrity?.length ? `(参照整合性の警告 ${r.integrity.length} 件)` : ''}`, r.integrity?.length ? 'info' : 'ok');
        await refresh();
      } catch (err) { showError(err, 'インポートできません'); }
    });
  }
  main.querySelector('#backup-now').addEventListener('click', async () => {
    try { await api.post(wsPath('/backups')); toast('バックアップを作成しました', 'ok'); render(main, { refresh }); } catch (e) { showError(e); }
  });
  main.querySelectorAll('[data-restore]').forEach((b) => b.addEventListener('click', async () => {
    if (!await confirmDialog({ title: '復元', message: `バックアップ「${b.dataset.restore}」の時点に復元します。\n現在のデータは復元前に自動バックアップされます。`, okLabel: '復元する', danger: true })) return;
    try { await api.post(wsPath(`/backups/${encodeURIComponent(b.dataset.restore)}/restore`)); toast('復元しました', 'ok'); await refresh(); } catch (e) { showError(e, '復元できません'); }
  }));
  main.querySelector('#reset-sample')?.addEventListener('click', async () => {
    if (!await confirmDialog({ title: 'サンプルの初期化', message: 'サンプルワークスペースを初期状態に戻します(初期化前に自動バックアップを作成します)。', okLabel: '初期化する', danger: true })) return;
    try { await api.post(wsPath('/reset')); toast('サンプルを初期化しました', 'ok'); await refresh(); } catch (e) { showError(e); }
  });
  if (state.data) bindSettings(main, refresh);
}

function settingsHtml(s, prov) {
  return `<h2>設定</h2>
  <form id="settings-form">
    <div class="form-grid">
      <label class="field"><span>通貨</span><select name="currency">${options([{ id: 'JPY', label: '円(JPY)' }, { id: 'USD', label: 'ドル(USD)' }], s.currency)}</select></label>
      <label class="field"><span>既定の評価者名</span><input type="text" name="evaluatorName" value="${esc(s.evaluatorName || '')}"></label>
      <label class="check field"><input type="checkbox" name="hideSensitiveWarnings" ${s.hideSensitiveWarnings ? 'checked' : ''}> 機密情報の検出警告を表示しない</label>
      <label class="field wide"><span>タスク種別(1行に1つ)</span><textarea name="taskTypes" rows="5">${esc((s.taskTypes || []).join('\n'))}</textarea></label>
      ${PROVIDERS.map((p) => `<label class="field"><span>${esc(p.label)} のモデル候補(1行に1つ)</span><textarea name="mc_${p.id}" rows="4" class="code">${esc((s.modelCandidates?.[p.id] || []).join('\n'))}</textarea></label>`).join('')}
    </div>
    <h3>単価表(100万トークンあたり, ${esc(s.currency)})</h3>
    <p class="help">トークン数を記録した実行のコストを推定します。単価は変動するため、各社の公式料金ページで確認して入力してください(既定では空)。</p>
    <div class="table-wrap"><table class="data-table"><thead><tr><th>提供元</th><th>モデル</th><th>入力単価</th><th>出力単価</th><th>備考(確認日など)</th><th></th></tr></thead><tbody id="price-body">
      ${(s.prices || []).map(priceRow).join('')}</tbody></table></div>
    <button type="button" class="btn btn-small" id="add-price" style="margin-top:6px">行を追加</button>
    <div class="form-actions"><button type="submit" class="btn btn-primary">設定を保存</button></div>
  </form>
  <h2>API連携(任意)</h2>
  <p>APIキーはこの画面では設定しません。<code>.env</code> ファイル(Git管理外)に記載してサーバーを再起動してください。キーはサーバー内でのみ使用され、画面・データファイル・エクスポートには含まれません。</p>
  <table class="data-table" style="max-width:480px"><tbody>
    <tr><td>ChatGPT(OPENAI_API_KEY)</td><td>${prov.openai ? '設定済み' : '未設定'}</td></tr>
    <tr><td>Claude(ANTHROPIC_API_KEY)</td><td>${prov.anthropic ? '設定済み' : '未設定'}</td></tr>
    <tr><td>Gemini(GEMINI_API_KEY)</td><td>${prov.google ? '設定済み' : '未設定'}</td></tr></tbody></table>
  <p class="help">未設定でも、各AIの画面に貼り付けて回答を手動記録することで全機能を利用できます。</p>`;
}

const priceRow = (p = {}) => `<tr>
  <td><select data-p="provider" aria-label="提供元">${options(PROVIDERS.map((x) => ({ id: x.id, label: x.label })), p.provider || 'openai')}</select></td>
  <td><input type="text" data-p="model" value="${esc(p.model || '')}" aria-label="モデル"></td>
  <td><input type="number" data-p="inputPer1M" min="0" step="any" value="${p.inputPer1M ?? ''}" style="width:110px" aria-label="入力単価"></td>
  <td><input type="number" data-p="outputPer1M" min="0" step="any" value="${p.outputPer1M ?? ''}" style="width:110px" aria-label="出力単価"></td>
  <td><input type="text" data-p="note" value="${esc(p.note || '')}" aria-label="備考"></td>
  <td><button type="button" class="btn btn-small" data-rm-price>削除</button></td></tr>`;

function bindSettings(main, refresh) {
  const form = main.querySelector('#settings-form');
  main.querySelector('#add-price').addEventListener('click', () => main.querySelector('#price-body').insertAdjacentHTML('beforeend', priceRow()));
  main.querySelector('#price-body').addEventListener('click', (e) => { if (e.target.closest('[data-rm-price]')) e.target.closest('tr').remove(); });
  form.addEventListener('submit', async (e) => {
    e.preventDefault();
    const fv = formValues(form);
    const lines = (t) => String(t || '').split(/\r?\n/).map((x) => x.trim()).filter(Boolean);
    const prices = [...main.querySelectorAll('#price-body tr')].map((tr) => {
      const g = (k) => tr.querySelector(`[data-p="${k}"]`).value;
      return { provider: g('provider'), model: g('model').trim(), inputPer1M: g('inputPer1M') === '' ? 0 : Number(g('inputPer1M')), outputPer1M: g('outputPer1M') === '' ? 0 : Number(g('outputPer1M')), note: g('note') };
    }).filter((p) => p.model);
    const payload = {
      ...settings(), currency: fv.currency, evaluatorName: fv.evaluatorName, hideSensitiveWarnings: fv.hideSensitiveWarnings,
      taskTypes: lines(fv.taskTypes), modelCandidates: Object.fromEntries(PROVIDERS.map((p) => [p.id, lines(fv[`mc_${p.id}`])])), prices,
    };
    try { await api.put(wsPath('/settings'), payload); toast('設定を保存しました', 'ok'); await refresh(); } catch (err) { showError(err, '保存できません'); }
  });
}
