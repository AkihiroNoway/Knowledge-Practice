// 横断検索: 概念・問題・参考書。
import { api, dataTable, h, levelTag, section } from '../ui.js';
import { go, sampleParam, state } from '../app.js';
import { pageHead } from './common.js';

export async function render(root, parts, query) {
  const q = (query.q || '').trim();
  const sp = sampleParam();
  const enc = encodeURIComponent(q);
  const [concepts, questions, books] = q ? await Promise.all([
    api('GET', `/api/concepts?q=${enc}&${sp}`), api('GET', `/api/questions?q=${enc}&${sp}`), api('GET', `/api/books?q=${enc}&${sp}`),
  ]) : [[], [], []];
  document.getElementById('global-search').value = q;
  root.appendChild(pageHead(`検索: ${q || '(未入力)'}`, '概念名・キーワード・要約、問題名・出典・メモ、参考書名・著者・出版社を対象に検索します。'));
  root.appendChild(section(`概念 (${concepts.length})`, dataTable([
    { key: 'name', label: '概念' }, { key: 'syllabus_label', label: '分類' },
    { key: 'understanding', label: '理解度', render: (c) => levelTag(c.understanding, state.meta.understanding_levels, 'lv') },
  ], concepts, { onOpen: (c) => go(`concepts/${c.id}`) })));
  root.appendChild(section(`問題 (${questions.length})`, dataTable([
    { key: 'source', label: '出典' }, { key: 'title', label: '問題' },
    { key: 'stage', label: '段階', render: (x) => levelTag(x.stage, state.meta.question_stages, 'st') },
  ], questions, { onOpen: (x) => go(`questions/${x.id}`) })));
  root.appendChild(section(`参考書 (${books.length})`, dataTable([
    { key: 'title', label: '書名' }, { key: 'author', label: '著者' },
  ], books, { onOpen: (b) => go(`books/${b.id}`) })));
}
