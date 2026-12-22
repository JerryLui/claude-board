// What is made on a board and not sent yet stays in the browser (src/drafts.mjs, hooked
// from src/ui.mjs): driven through the real client script in the DOM stand-in, a "reload"
// being the page rendered again over the same browser storage. What a Send then posts is
// the witness that everything came back. The stand-in has no IndexedDB, so the picture
// store here is a fake answering the few calls the page makes; a real reload, a real
// closed tab and the real picture store are test/browser-check-drafts.mjs, run by hand.

import assert from 'node:assert/strict';
import { createBoard, addRound, amendRound, applySubmit, abandonOpenRounds } from '../src/board.mjs';
import { renderBoardPage } from '../src/render.mjs';
import { buildRoundPushPayload, buildSubmittedPushPayload } from '../src/server.mjs';
import { DRAFT_CHARS, DRAFT_DAYS, DRAFT_IMAGE_BYTES } from '../src/drafts.mjs';
import { StandInEvent, StandInLocalStorage } from './dom-stand-in.mjs';
import { check, checkAsync, finish, flush, pageHarness } from './support.mjs';

const { loadBoard, loadBoardWithEventSource, answerSingle, click, deferBlock } = await pageHarness();

const PNG = Buffer.from('89504e470d0a1a0a0000000d4948445200000001000000010806000000', 'hex');
const GIF = Buffer.from('474946383961010001000000002c00000000010001000002024401003b', 'hex');
const asUrl = (type, bytes) => `data:${type};base64,${bytes.toString('base64')}`;
const PNG_URL = asUrl('image/png', PNG);
const GIF_URL = asUrl('image/gif', GIF);

// The DOM stand-in has no FileReader: this one answers readAsDataURL as a browser does.
globalThis.FileReader ??= class {
  readAsDataURL(file) {
    file.arrayBuffer().then(b => { this.result = `data:${file.type};base64,${Buffer.from(b).toString('base64')}`; this.onload(); },
      err => { this.error = err; this.onerror(); });
  }
};

/** One origin's picture store: every request answers a tick later, as a browser's does,
 * and a transaction completes once its requests, and those they asked for, have. */
class FakePictureStore {
  constructor() { this.rows = new Map(); }
  open() {
    const opening = {};
    queueMicrotask(() => {
      opening.result = { createObjectStore() {}, close() {}, transaction: () => this.transaction() };
      opening.onupgradeneeded?.();
      opening.onsuccess();
    });
    return opening;
  }
  transaction() {
    const tx = {};
    let waiting = 0;
    const ask = answer => {
      const request = {};
      waiting++;
      queueMicrotask(() => {
        request.result = answer();
        request.onsuccess?.();
        if (!--waiting) tx.oncomplete();
      });
      return request;
    };
    tx.objectStore = () => ({
      put: row => ask(() => { this.rows.set(row.id, structuredClone(row)); }),
      get: id => ask(() => this.rows.get(id)),
      getAllKeys: () => ask(() => [...this.rows.keys()]),
      delete: id => ask(() => { this.rows.delete(id); }),
    });
    return tx;
  }
}

/** A browser: its storage outlives any one page. `open(board)` loads the board's page in
 * it, as a reload, a new tab or a visit does, and lets the kept pictures land. */
function browser({ storage = new StandInLocalStorage(), pictures = new FakePictureStore() } = {}) {
  return {
    storage,
    pictures,
    kept: () => [...storage.map.keys()].filter(k => k.startsWith('cb-draft:')),
    async open(board) {
      const tab = loadBoardWithEventSource(renderBoardPage(board), { storage, indexedDB: pictures });
      await flush();
      return tab;
    },
  };
}

const type = (el, text) => {
  assert.ok(el, 'setup failure: no field to type in');
  el.value = text;
  el.dispatchEvent(new StandInEvent('input'));
};
async function paste(el, bytes, mime) {
  assert.ok(el, 'setup failure: no field to paste on');
  el.dispatchEvent(new StandInEvent('paste', { clipboardData: { files: [new File([bytes], 'clip', { type: mime })] } }));
  await flush();
}
const question = (document, id) => document.querySelector(`.question-block[data-block-id="${id}"]`);
const note = (document, id) => document.querySelector(`textarea[data-note-for="${id}"]`);
const answerBox = (document, id) => document.querySelector(`textarea[data-answer-for="${id}"]`);
const formOf = (document, id) => document.querySelector(`form#comment-form-${id}`);
const fieldOf = (document, id) => formOf(document, id).querySelector('input[type=text]');
function openForm(document, id) {
  click(document.querySelector(`.comment-btn[data-block-id="${id}"]`));
  return fieldOf(document, id);
}
const add = (document, id) => formOf(document, id).dispatchEvent(new StandInEvent('submit'));
const queued = document => document.querySelectorAll('.comment-item.comment-pending').map(el => el.childNodes[1].textContent);

/** Presses Send (twice where the guard asks) with the daemon's own answer: `board` takes
 * the submit and the tab hears of it as it would. Answers the body posted. */
async function send(tab, board) {
  const original = globalThis.fetch;
  const bodies = [];
  globalThis.fetch = (url, opts) => {
    if (!String(url).endsWith('/submit')) return Promise.reject(new Error('no daemon'));
    const body = JSON.parse(opts.body);
    bodies.push(body);
    applySubmit(board, { ...body, answers: body.answers.map(({ images, ...a }) => a), comments: body.comments.map(({ images, ...c }) => c) }, body.round);
    const submitted = JSON.parse(JSON.stringify(buildSubmittedPushPayload(board, body.round)));
    return Promise.resolve({ ok: true, status: 200, json: async () => ({ ok: true, submitted }) });
  };
  try {
    const btn = tab.document.querySelector('.page-board .page-send-btn') || tab.document.getElementById('send-btn');
    click(btn);
    if (!bodies.length && btn.classList.contains('warn')) click(btn);
    await flush();
  } finally {
    globalThis.fetch = original;
  }
  assert.equal(bodies.length, 1, 'setup failure: Send must post once');
  return bodies[0];
}

const options = (...labels) => labels.map(label => ({ label }));
const single = (prompt, extra) => ({ kind: 'question', prompt, widget: 'single', options: options('Yes', 'No'), ...extra });
const EVERY_KIND = [
  single('Ship it?'),
  { kind: 'question', prompt: 'Which?', widget: 'multi', options: options('Left', 'Middle', 'Right') },
  { kind: 'question', prompt: 'Why?', widget: 'text', options: [] },
  { kind: 'question', prompt: 'In what order?', widget: 'rank', options: options('One', 'Two', 'Three') },
  { kind: 'question', prompt: 'Which look?', widget: 'choose-between-rendered-variants', options: [{ label: 'Plain', block: { kind: 'markdown', text: 'plain' } }, { label: 'Loud', block: { kind: 'markdown', text: 'loud' } }] },
  single('Later?'),
  { kind: 'html', html: '<p>a mock</p>' },
  { kind: 'html', html: '<p>another mock</p>' },
];

await checkAsync('picks, a note, an order, a defer, comments and pictures stand there again after a reload and after a visit to another board, and Send posts them all', async () => {
  const board = createBoard({ title: 'Kept', blocks: EVERY_KIND });
  const [yesNo, multi, words, rank, look, later, mock, other] = board.blocks.map(b => b.id);
  const chrome = browser();
  const { document } = await chrome.open(board);
  answerSingle(question(document, yesNo), 'No');
  type(note(document, yesNo), 'not before Monday');
  await paste(note(document, yesNo), PNG, 'image/png');
  for (const label of ['Right', 'Left']) click([...question(document, multi).querySelectorAll('.choice-multi')].find(el => el.textContent.trim() === label));
  type(answerBox(document, words), 'because');
  click(question(document, rank).querySelectorAll('li')[2].querySelector('.rank-move[data-move="up"]'));
  click(question(document, look).querySelectorAll('.choice-variant')[1]);
  deferBlock(question(document, later));
  type(openForm(document, mock), 'first remark');
  await paste(fieldOf(document, mock), GIF, 'image/gif');
  add(document, mock);
  type(openForm(document, mock), 'second remark');
  add(document, mock);
  type(openForm(document, other), 'half a rem');
  await paste(fieldOf(document, other), PNG, 'image/png');

  const elsewhere = createBoard({ title: 'Another board', blocks: [single('Ship it?'), { kind: 'html', html: '<p>a mock</p>' }] });
  const visit = await chrome.open(elsewhere);
  assert.equal(visit.document.querySelectorAll('.choice-single.selected').length, 0, 'another board shows nothing of this one\'s');
  assert.deepEqual(queued(visit.document), []);
  type(note(visit.document, 'q1'), 'on the other board');

  const back = await chrome.open(board);
  const page = back.document;
  assert.deepEqual(page.querySelectorAll('.round-open .question-block').map(q => q.querySelector('.answer-status').getAttribute('data-status')),
    ['answered', 'answered', 'answered', 'answered', 'answered', 'deferred'], 'the chips agree');
  assert.deepEqual(question(page, yesNo).querySelectorAll('.choice-single.selected').map(el => el.textContent.trim()), ['No']);
  assert.equal(note(page, yesNo).value, 'not before Monday');
  assert.equal(answerBox(page, words).value, 'because');
  assert.deepEqual(question(page, rank).querySelectorAll('li').map(li => li.getAttribute('data-choice')), ['One', 'Three', 'Two']);
  assert.deepEqual(question(page, rank).querySelectorAll('.rank-move').map(b => b.disabled), [true, false, false, false, false, true]);
  assert.equal(question(page, later).querySelector('.btn-defer').classList.contains('active'), true);
  assert.deepEqual(queued(page), ['first remark', 'second remark'], 'the queue is listed in the order it was made');
  assert.deepEqual(page.querySelectorAll('.comment-pending .thumb-img').map(i => i.getAttribute('src')), [GIF_URL]);
  assert.equal(formOf(page, other).classList.contains('open'), true, 'a comment still being typed comes back in its open form');
  assert.equal(fieldOf(page, other).value, 'half a rem');
  assert.deepEqual(formOf(page, other).querySelectorAll('.thumb-img').map(i => i.getAttribute('src')), [PNG_URL]);

  add(page, other);
  const body = await send(back, board);
  assert.deepEqual(body.answers, [
    { id: yesNo, status: 'answered', choice: 'No', note: 'not before Monday', images: [PNG_URL] },
    { id: multi, status: 'answered', choice: ['Right', 'Left'], note: '' },
    { id: words, status: 'answered', choice: 'because', note: '' },
    { id: rank, status: 'answered', choice: ['One', 'Three', 'Two'], note: '' },
    { id: look, status: 'answered', choice: 'Loud', note: '' },
    { id: later, status: 'deferred', choice: null, note: '' },
  ]);
  assert.deepEqual(body.comments.map(c => [c.text, c.images]), [['first remark', [GIF_URL]], ['second remark', undefined], ['half a rem', [PNG_URL]]]);
});

await checkAsync('a comment on an element comes back with its anchor, and one reopened for an edit still replaces the queued one', async () => {
  const board = createBoard({ title: 'Anchors', blocks: [{ kind: 'mermaid', text: 'flowchart LR\n  A --> B' }, single('Ship it?')] });
  const [chart] = board.blocks.map(b => b.id);
  const chrome = browser();
  const { document } = await chrome.open(board);
  const form = formOf(document, chart);
  openForm(document, chart);
  form.setAttribute('data-anchor-kind', 'mermaid');
  form.setAttribute('data-anchor-ref', 'A');
  form.setAttribute('data-anchor-label', 'the A box');
  form.setAttribute('data-anchor-domref', '0.1');
  type(fieldOf(document, chart), 'rename A');
  const typing = await chrome.open(board);
  assert.equal(typing.document.getElementById(`comment-target-${chart}`).textContent, 'commenting on: the A box');
  add(typing.document, chart);
  const id = Number(typing.document.querySelector('.comment-pending').getAttribute('data-pending-id'));
  formOf(typing.document, chart).setAttribute('data-editing-id', String(id));
  formOf(typing.document, chart).classList.add('open');
  type(fieldOf(typing.document, chart), 'rename A to Start');
  const editing = await chrome.open(board);
  add(editing.document, chart);
  assert.deepEqual(queued(editing.document), ['rename A to Start']);
  const { comments } = await send(editing, board);
  assert.deepEqual(comments, [{ blockId: chart, anchor: { kind: 'mermaid', ref: 'A', domRef: '0.1', hint: 'the A box' }, text: 'rename A to Start' }]);
});

/** A board whose first round holds a pick, a note, a queued comment and a picture, open
 * in one tab. */
async function filled() {
  const board = createBoard({ title: 'Going out', blocks: [single('Ship it?'), { kind: 'html', html: '<p>a mock</p>' }] });
  const chrome = browser();
  const tab = await chrome.open(board);
  answerSingle(question(tab.document, 'q1'), 'Yes');
  type(note(tab.document, 'q1'), 'mine alone');
  await paste(note(tab.document, 'q1'), PNG, 'image/png');
  type(openForm(tab.document, 'h1'), 'a remark');
  add(tab.document, 'h1');
  type(openForm(tab.document, 'h1'), 'one being typed');
  assert.deepEqual([chrome.kept().length, chrome.pictures.rows.size], [5, 1], 'setup failure: a pick, a note, a comment, a form and a picture are kept');
  return { board, chrome, tab };
}
const sentElsewhere = board => applySubmit(board, { action: 'send', answers: [{ id: 'q1', status: 'answered', choice: 'No', note: 'theirs' }], comments: [] }, 1);

for (const [how, goOut] of [
  ['this tab\'s own Send', ({ board, tab }) => send(tab, board)],
  ['a send from elsewhere this tab hears of', async ({ board, tab }) => {
    sentElsewhere(board);
    tab.es.dispatch('submitted', JSON.stringify(buildSubmittedPushPayload(board, 1)));
  }],
  ['a send from elsewhere while no tab was open', async ({ board }) => sentElsewhere(board)],
]) {
  await checkAsync(`nothing of a round is kept after ${how}`, async () => {
    const state = await filled();
    await goOut(state);
    const { document } = await state.chrome.open(state.board);
    assert.deepEqual([state.chrome.kept(), state.chrome.pictures.rows.size], [[], 0]);
    assert.deepEqual(queued(document), []);
    assert.equal(fieldOf(document, 'h1').value, '');
    assert.equal(note(document, 'q1').value, state.board.answers.q1.note, 'the record shows what went out');
  });
}

await checkAsync('a round closed unsent keeps what was made on it, since it still takes a late Send', async () => {
  const { board, chrome } = await filled();
  abandonOpenRounds(board);
  addRound(board, { title: 'Next', blocks: [single('And this?')] });
  const back = await chrome.open(board);
  assert.equal(note(back.document, 'q1').value, 'mine alone');
  assert.deepEqual(queued(back.document), ['a remark']);
});

for (const [when, amend] of [
  ['in the open tab', async (chrome, board, tab, id) => {
    tab.es.dispatch('round', JSON.stringify(buildRoundPushPayload(board, 1, 'amend', [id])));
    return tab;
  }],
  ['while no tab was open', (chrome, board) => chrome.open(board)],
]) {
  await checkAsync(`an amend ${when} drops the answer to the question it changes and no other`, async () => {
    const context = text => [{ kind: 'markdown', text }];
    const board = createBoard({ title: 'Amended', blocks: [single('Ship it?'), single('And the docs?', { context: context('as they were') }), single('And the tests?')] });
    const chrome = browser();
    const tab = await chrome.open(board);
    for (const id of ['q1', 'q2', 'q3']) {
      answerSingle(question(tab.document, id), 'Yes');
      type(note(tab.document, id), `note on ${id}`);
    }
    deferBlock(question(tab.document, 'q1'));
    // q1 asks something else; q2 asks the same beside another context.
    amendRound(board, { blocks: [{ id: 'q1', ...single('Ship half of it?') }] });
    await amend(chrome, board, tab, 'q1');
    amendRound(board, { blocks: [{ id: 'q2', ...single('And the docs?', { context: context('rewritten') }) }] });
    await amend(chrome, board, tab, 'q2');
    const { document } = await chrome.open(board);
    assert.deepEqual(['q1', 'q2', 'q3'].map(id => [
      question(document, id).querySelectorAll('.choice-single.selected').length, note(document, id).value,
      question(document, id).querySelector('.answer-status').getAttribute('data-status'),
    ]), [[0, '', 'unanswered'], [1, 'note on q2', 'answered'], [1, 'note on q3', 'answered']]);
  });
}

await checkAsync('a comment on a strip\'s screen follows that screen when the strip was posted again while no tab was open', async () => {
  const strip = html => ({ kind: 'strip', title: 'Screens', shots: ['List', 'Settings'].map(title => ({ title, summary: title, after: { kind: 'html', html: `<p>${title} ${html}</p>` } })) });
  const board = createBoard({ title: 'Strip', blocks: [strip('v1'), single('Ship it?')] });
  const chrome = browser();
  const { document } = await chrome.open(board);
  const was = board.blocks[0].shots[1].after.id;
  type(openForm(document, was), 'bigger button');
  add(document, was);
  amendRound(board, { blocks: [{ id: board.blocks[0].id, ...strip('v2') }] });
  const now = board.blocks[0].shots[1].after.id;
  assert.notEqual(now, was, 'setup failure: the amend must give the screen a new id');
  const back = await chrome.open(board);
  assert.deepEqual((await send(back, board)).comments.map(c => [c.blockId, c.text]), [[now, 'bigger button']]);
});

await checkAsync('with two tabs on one board the later change to a field wins, neither erases the other\'s, and a comment both brought back is sent once', async () => {
  const board = createBoard({ title: 'Two tabs', blocks: [single('Ship it?'), single('And the docs?'), { kind: 'html', html: '<p>a mock</p>' }] });
  const chrome = browser();
  const first = await chrome.open(board);
  type(openForm(first.document, 'h1'), 'said once');
  add(first.document, 'h1');
  const left = await chrome.open(board);
  const right = await chrome.open(board);
  answerSingle(question(left.document, 'q1'), 'Yes');
  type(note(left.document, 'q1'), 'left');
  answerSingle(question(right.document, 'q2'), 'No');
  type(note(right.document, 'q1'), 'right, later');
  const { document } = await chrome.open(board);
  assert.deepEqual(document.querySelectorAll('.choice-single.selected').map(el => el.textContent.trim()), ['Yes', 'No']);
  assert.equal(note(document, 'q1').value, 'right, later');

  type(openForm(right.document, 'h1'), 'in the right tab alone');
  add(right.document, 'h1');
  await send(left, board);
  right.es.dispatch('submitted', JSON.stringify(buildSubmittedPushPayload(board, 1)));
  assert.deepEqual(queued(right.document), ['in the right tab alone']);
});

const throws = () => { throw new DOMException('denied', 'SecurityError'); };
for (const [what, storage, pictures] of [
  ['refuses every call', { getItem: throws, setItem: throws, removeItem: throws, key: throws, get length() { return throws(); } }, { open: throws }],
  ['is full', Object.assign(new StandInLocalStorage(), { setItem: throws }), new FakePictureStore()],
  ['is absent', undefined, undefined],
]) {
  await checkAsync(`a browser store that ${what} never breaks the page: everything made still goes with Send`, async () => {
    const board = createBoard({ title: 'No store', blocks: [single('Ship it?'), { kind: 'html', html: '<p>a mock</p>' }] });
    const tab = loadBoardWithEventSource(renderBoardPage(board), { storage, indexedDB: pictures });
    answerSingle(question(tab.document, 'q1'), 'Yes');
    type(note(tab.document, 'q1'), 'typed');
    await paste(note(tab.document, 'q1'), PNG, 'image/png');
    type(openForm(tab.document, 'h1'), 'a remark');
    add(tab.document, 'h1');
    const body = await send(tab, board);
    assert.deepEqual(body.answers, [{ id: 'q1', status: 'answered', choice: 'Yes', note: 'typed', images: [PNG_URL] }]);
    assert.deepEqual(body.comments.map(c => c.text), ['a remark']);
  });
}

await checkAsync('a picture the browser let go of is said, and the words beside it come back', async () => {
  const { board, chrome } = await filled();
  chrome.pictures.rows.clear();
  const { document } = await chrome.open(board);
  assert.equal(document.getElementById('send-status').textContent, '1 pasted image could not be brought back.');
  assert.equal(note(document, 'q1').value, 'mine alone');
});

await checkAsync('drafts go 30 days after their round\'s last change, and past the caps the oldest rounds of other boards go first', async () => {
  const DAY = 24 * 60 * 60 * 1000;
  const chrome = browser();
  const keep = (board, days, field) => chrome.storage.setItem(`cb-draft:${board}:1:note:q1`, JSON.stringify({ at: Date.now() - days * DAY, ...field }));
  const board = createBoard({ title: 'Trim', blocks: [single('Ship it?')] });
  const boardsKept = async () => {
    await chrome.open(board);
    return chrome.kept().map(k => k.split(':')[1]);
  };
  keep('b_expired', DRAFT_DAYS + 1, { v: 'x' });
  keep('b_fresh', DRAFT_DAYS - 1, { v: 'x' });
  assert.deepEqual(await boardsKept(), ['b_fresh']);

  keep('b_old', 3, { v: 'x'.repeat(DRAFT_CHARS / 2) });
  keep('b_new', 2, { v: 'x'.repeat(DRAFT_CHARS / 2) });
  assert.deepEqual(await boardsKept(), ['b_new'], 'over the characters, the oldest go until it fits');

  keep('b_pictures', 1, { images: [{ id: 'p', size: DRAFT_IMAGE_BYTES + 1 }] });
  assert.deepEqual(await boardsKept(), [], 'and over the pictures\' bytes');
});

await checkAsync('a comment on a full-page mock is back in its tray after a reload, counted on its Send', async () => {
  const board = createBoard({ title: 'Page', blocks: [{ kind: 'html', html: '<p>a page</p>' }], wait: true });
  const chrome = browser();
  const { document } = await chrome.open(board);
  formOf(document, 'h1').classList.add('open');
  type(fieldOf(document, 'h1'), 'about the page');
  add(document, 'h1');
  const back = await chrome.open(board);
  assert.deepEqual(queued(back.document), ['about the page']);
  assert.equal(back.document.querySelector('.page-send-btn').textContent, 'Send 1 comment');
  assert.deepEqual((await send(back, board)).comments.map(c => c.text), ['about the page']);
});

await checkAsync('a comment kept from a full-page mock whose wait has ended since is sent by the next open of the page, picture and all', async () => {
  const board = createBoard({ title: 'Page', blocks: [{ kind: 'html', html: '<p>a page</p>' }], wait: true });
  const chrome = browser();
  const { document } = await chrome.open(board);
  formOf(document, 'h1').classList.add('open');
  type(fieldOf(document, 'h1'), 'about the page');
  await paste(fieldOf(document, 'h1'), PNG, 'image/png');
  add(document, 'h1');
  board.rounds[0].awaitDeadline = new Date(Date.now() - 1000).toISOString();
  const original = globalThis.fetch;
  const bodies = [];
  globalThis.fetch = (url, opts) => {
    if (String(url).endsWith('/submit')) bodies.push(JSON.parse(opts.body));
    return Promise.resolve({ ok: true, status: 200, json: async () => ({}) });
  };
  try { await chrome.open(board); } finally { globalThis.fetch = original; }
  assert.deepEqual(bodies.map(b => b.comments), [[{ blockId: 'h1', anchor: { kind: 'block' }, text: 'about the page', images: [PNG_URL] }]]);
});

check('a saved copy opened from disk reads and writes no draft', () => {
  const board = createBoard({ title: 'Saved', blocks: [single('Ship it?')] });
  const storage = new StandInLocalStorage();
  storage.setItem(`cb-draft:${board.id}:1:note:q1`, JSON.stringify({ at: Date.now(), v: 'x' }));
  const before = [...storage.map];
  const document = loadBoard(renderBoardPage(board), { protocol: 'file:', storage });
  assert.equal(note(document, 'q1').value, '');
  assert.deepEqual([...storage.map], before);
});

finish();
