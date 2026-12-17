// 概念の新規作成・編集ダイアログ(検証エラーは保存前に表示し、未保存の変更は破棄確認)
import { h, clear, openDialog, confirmDialog } from '../ui.js';
import { CONCEPT_TEXT_FIELDS, UNDERSTANDING_LEVELS, normalizeConcept, validateConcept, isValidId, generateId, nowIso } from '../model.js';

const PLACEHOLDERS = {
  definition: 'その概念が何であるかを1〜3文で',
  principle: 'なぜそうなるのか、仕組み・成り立ち',
  examples: '具体的な例・数値例・使用例',
  conditions: 'どのような条件・場面で使えるか/使えないか',
  formulas: '例: O(log n)、a² + b² = c²(1行に1式)',
  misconceptions: 'つまずきやすい点・よくある誤り',
};

export async function openEditor(app, conceptId = null) {
  const existing = conceptId ? app.byId(conceptId) : null;
  const c = existing ? JSON.parse(JSON.stringify(existing)) : normalizeConcept({ id: '', name: '', domain: app.data.domains[0]?.id || '', origin: 'user' });
  const errorsBox = h('div', { role: 'alert' });

  const f = {};
  f.name = h('input', { type: 'text', value: c.name, maxlength: '100', required: true, id: 'ed-name' });
  f.id = h('input', { type: 'text', value: c.id, placeholder: '空欄なら自動採番', disabled: !!existing, id: 'ed-id' });
  f.domain = h('select', { id: 'ed-domain' }, h('option', { value: '', text: '(未設定)' }), app.data.domains.map((d) => h('option', { value: d.id, text: d.label, selected: d.id === c.domain })));
  f.newDomain = h('input', { type: 'text', placeholder: '新しい分野を追加する場合は名称を入力', 'aria-label': '新しい分野' });
  f.aliases = h('input', { type: 'text', value: c.aliases.join(', '), placeholder: 'カンマ区切り', id: 'ed-aliases' });
  f.tags = h('input', { type: 'text', value: c.tags.join(', '), placeholder: 'カンマ区切り', id: 'ed-tags' });
  f.understanding = h('select', { id: 'ed-understanding' }, UNDERSTANDING_LEVELS.map((l) => h('option', { value: String(l.value), text: `${l.value}: ${l.label}`, selected: l.value === c.understanding })));
  f.origin = h('select', { id: 'ed-origin' }, h('option', { value: 'user', text: '実データ', selected: c.origin !== 'sample' }), h('option', { value: 'sample', text: 'サンプル', selected: c.origin === 'sample' }));
  for (const tf of CONCEPT_TEXT_FIELDS) {
    f[tf.key] = h('textarea', { id: `ed-${tf.key}`, rows: tf.key === 'definition' ? '3' : '3', placeholder: PLACEHOLDERS[tf.key], value: c[tf.key], class: tf.key === 'formulas' ? 'mono' : '' });
  }

  const refs = c.references.map((r) => ({ ...r }));
  const quiz = c.quiz.map((q) => ({ ...q }));
  const refBox = h('div', { class: 'subrows' });
  const quizBox = h('div', { class: 'subrows' });
  const renderRefs = () => {
    clear(refBox);
    refs.forEach((r, i) => refBox.append(h('div', { class: 'subrow' },
      h('div', { class: 'rowbar' }, `文献 ${i + 1}`, h('button', { type: 'button', class: 'btn small', text: '削除', on: { click: () => { refs.splice(i, 1); renderRefs(); } } })),
      inputBound(r, 'title', 'タイトル(必須)', 'full'), inputBound(r, 'author', '著者'), inputBound(r, 'year', '発行年'),
      inputBound(r, 'url', 'URL(https://…)', 'full'), inputBound(r, 'note', 'メモ', 'full'))));
    refBox.append(h('button', { type: 'button', class: 'btn small', text: '+ 参考文献を追加', on: { click: () => { refs.push({ title: '', author: '', year: '', url: '', note: '' }); renderRefs(); } } }));
  };
  const renderQuiz = () => {
    clear(quizBox);
    quiz.forEach((q, i) => quizBox.append(h('div', { class: 'subrow' },
      h('div', { class: 'rowbar' }, `問題 ${i + 1}`, h('button', { type: 'button', class: 'btn small', text: '削除', on: { click: () => { quiz.splice(i, 1); renderQuiz(); } } })),
      areaBound(q, 'question', '問題文(必須)'), areaBound(q, 'answer', '解答'), areaBound(q, 'explanation', '解説'))));
    quizBox.append(h('button', { type: 'button', class: 'btn small', text: '+ 確認問題を追加', on: { click: () => { quiz.push({ question: '', answer: '', explanation: '' }); renderQuiz(); } } }));
  };
  renderRefs();
  renderQuiz();

  const row = (label, el, req = false) => [h('label', { for: el.id || null, class: req ? 'req' : '', text: label }), el];
  const body = h('div', {},
    errorsBox,
    h('div', { class: 'form-grid' },
      row('名称', f.name, true),
      row('ID', f.id),
      row('分野', h('div', {}, f.domain, h('div', { style: null }, f.newDomain))),
      row('別名', f.aliases),
      row('タグ', f.tags),
      row('理解度', f.understanding),
      row('データ区分', f.origin),
      CONCEPT_TEXT_FIELDS.map((tf) => row(tf.label, f[tf.key])),
      h('label', { text: '参考文献' }), refBox,
      h('label', { text: '確認問題' }), quizBox));

  const snapshot = () => JSON.stringify(collect());
  let initial = '';
  let saved = false;

  function collect() {
    const out = {
      ...c,
      name: f.name.value,
      id: existing ? c.id : f.id.value.trim(),
      domain: f.domain.value,
      aliases: f.aliases.value,
      tags: f.tags.value,
      understanding: Number(f.understanding.value),
      origin: f.origin.value,
      references: refs.filter((r) => Object.values(r).some((v) => String(v).trim())),
      quiz: quiz.filter((q) => Object.values(q).some((v) => String(v).trim())),
    };
    for (const tf of CONCEPT_TEXT_FIELDS) out[tf.key] = f[tf.key].value;
    return out;
  }

  const result = await openDialog({
    title: existing ? `概念を編集: ${existing.name}` : '概念を新規作成',
    body,
    wide: true,
    id: 'editor-dialog',
    buttons: [{ label: 'キャンセル', value: null }, { label: '保存 (Ctrl+Enter)', value: 'save', primary: true }],
    onOpen: (dlg, close) => {
      initial = snapshot();
      f.name.focus();
      dlg.addEventListener('keydown', (e) => { if (e.key === 'Enter' && (e.ctrlKey || e.metaKey)) { e.preventDefault(); close('save'); } });
    },
    beforeClose: async (value) => {
      if (value !== 'save') {
        if (saved || snapshot() === initial) return true;
        return confirmDialog('保存していない変更があります。破棄して閉じますか。', { okLabel: '破棄して閉じる', danger: true });
      }
      const draft = collect();
      let newDomain = null;
      const nd = f.newDomain.value.trim();
      if (nd) {
        const found = app.data.domains.find((d) => d.label === nd || d.id === nd);
        if (found) draft.domain = found.id;
        else {
          let id = nd.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '');
          if (!isValidId(id) || app.data.domains.some((d) => d.id === id)) id = generateId('d', (x) => app.data.domains.some((d) => d.id === x));
          newDomain = { id, label: nd };
          draft.domain = id;
        }
      }
      if (!draft.id) draft.id = generateId('c', (x) => !!app.byId(x));
      const norm = normalizeConcept({ ...draft, updatedAt: nowIso(), createdAt: existing ? existing.createdAt : nowIso() });
      const errs = validateConcept(norm, { domains: newDomain ? [...app.data.domains, newDomain] : app.data.domains });
      if (!existing && app.byId(norm.id)) errs.push(`ID「${norm.id}」は既に使われています`);
      if (app.data.concepts.some((x) => x.id !== norm.id && x.name === norm.name)) errs.push(`同じ名称「${norm.name}」の概念が既にあります(別名や分野名を付けて区別してください)`);
      if (errs.length) {
        clear(errorsBox).append(h('div', { class: 'errors' }, h('strong', { text: '入力内容を確認してください' }), h('ul', {}, errs.map((e) => h('li', { text: e })))));
        errorsBox.scrollIntoView({ block: 'start' });
        return false;
      }
      const ok = app.mutate(existing ? `「${norm.name}」を更新` : `「${norm.name}」を追加`, (d) => {
        if (newDomain) d.domains.push(newDomain);
        const i = d.concepts.findIndex((x) => x.id === norm.id);
        if (i >= 0) d.concepts[i] = norm; else d.concepts.push(norm);
      });
      if (!ok) return false;
      saved = true;
      app.select(norm.id);
      return true;
    },
  });
  return result;
}

function inputBound(obj, key, placeholder, cls = '') {
  return h('input', { type: 'text', class: cls, value: obj[key] || '', placeholder, 'aria-label': placeholder, on: { input: (e) => { obj[key] = e.target.value; } } });
}
function areaBound(obj, key, placeholder) {
  return h('textarea', { class: 'full', rows: '2', value: obj[key] || '', placeholder, 'aria-label': placeholder, on: { input: (e) => { obj[key] = e.target.value; } } });
}
