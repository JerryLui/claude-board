// What is made on a board and not sent yet stays in the browser (src/drafts.mjs, hooked
// from src/ui.mjs): driven through the real client script in the DOM stand-in, a "reload"
// being the page rendered again over the same browser storage. What a Send then posts is
// the witness that everything came back. The stand-in has no IndexedDB, so the picture
// store here is a fake answering the few calls the page makes; a real reload, a real
// closed tab and the real picture store are test/browser-check-drafts.mjs, run by hand.

import assert from 'node:assert/strict';
import { createBoard, addRound, amendRound, applySubmit, abandonOpenRounds } from '../src/board.mjs';
import { renderBoardPage } from '../src/render.mjs';
import { renderFlowPage, renderIndexPage } from '../src/indexpage.mjs';
import { buildRoundPushPayload, buildSubmittedPushPayload } from '../src/server.mjs';
import { DRAFT_CHARS, DRAFT_DAYS, DRAFT_IMAGE_BYTES } from '../src/drafts.mjs';
import { StandInEvent, StandInLocalStorage, parseHTML } from './dom-stand-in.mjs';
import { withSendClock } from './send-clock.mjs';
import { check, checkAsync, finish, flush, pageHarness } from './support.mjs';

const { loadBoard, loadBoardWithEventSource, answerSingle, click, deferBlock, enableCommentMode } = await pageHarness();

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
 * and a transaction completes once its requests, and those they asked for, have. While
 * `deaf`, a read of a picture never answers. */
class FakePictureStore {
  constructor() { this.rows = new Map(); this.deaf = false; }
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
      get: id => (this.deaf ? {} : ask(() => this.rows.get(id))),
      getAllKeys: () => ask(() => [...this.rows.keys()]),
      delete: id => ask(() => { this.rows.delete(id); }),
    });
    return tx;
  }
}

/** A browser's storage holding `most` characters: a write past them is refused. */
class SmallStorage extends StandInLocalStorage {
  constructor(most) { super(); this.most = most; }
  setItem(key, value) {
    const others = [...this.map].reduce((sum, [k, v]) => sum + (k === key ? 0 : k.length + v.length), 0);
    if (others + key.length + String(value).length > this.most) throw new DOMException('full', 'QuotaExceededError');
    super.setItem(key, value);
  }
}

/** A browser: its storage outlives any one page. `open(board)` loads the board's page in
 * it, as a reload, a new tab or a visit does, and lets the kept pictures land; `load` leaves
 * them on their way. */
function browser({ storage = new StandInLocalStorage(), pictures = new FakePictureStore() } = {}) {
  return {
    storage,
    pictures,
    kept: () => [...storage.map.keys()].filter(k => k.startsWith('cb-draft:')),
    load: (board, opts) => loadBoardWithEventSource(renderBoardPage(board), { storage, indexedDB: pictures, ...opts }),
    async open(board, opts) {
      const tab = this.load(board, opts);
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

/** The daemon's answer to a submit `call`: `board` takes it, and the tab hears of it. */
function takeSubmit(board, call) {
  if (!String(call.url).endsWith('/submit')) throw new Error('no daemon');
  const { body } = call;
  applySubmit(board, { ...body, answers: body.answers.map(({ images, ...a }) => a), comments: body.comments.map(({ images, ...c }) => c) }, body.round);
  const submitted = JSON.parse(JSON.stringify(buildSubmittedPushPayload(board, body.round)));
  return { ok: true, status: 200, json: async () => ({ ok: true, submitted }) };
}

/** Presses Send (twice where the guard asks) with the daemon's own answer, and lets the
 * second after it pass. `meanwhile` runs while the Send is out. Answers the body posted. */
function send(tab, board, meanwhile = () => {}) {
  return withSendClock(call => {
    const answer = takeSubmit(board, call);
    meanwhile();
    return answer;
  }, async clock => {
    const btn = tab.document.querySelector('.page-board .page-send-btn') || tab.document.getElementById('send-btn');
    click(btn);
    if (!clock.posts.length && btn.classList.contains('warn')) click(btn);
    await flush();
    clock.elapse(1100);
    assert.equal(clock.posts.length, 1, 'setup failure: Send must post once');
    return clock.posts[0].body;
  });
}

const throws = () => { throw new DOMException('denied', 'SecurityError'); };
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
  click(question(document, look).querySelectorAll('.choice-single')[1]);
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
  assert.deepEqual(await boardsKept(), ['b_new'], 'over the pictures\' bytes a round with none stays: its words free nothing');
});

await checkAsync('the board on screen is never trimmed, however much it holds: another board\'s newer round goes in its place', async () => {
  const chrome = browser();
  const board = createBoard({ title: 'Long', blocks: [single('Ship it?'), single('And the docs?')] });
  const words = 'x'.repeat(DRAFT_CHARS * 0.6);
  const { document } = await chrome.open(board);
  for (const id of ['q1', 'q2']) type(note(document, id), words);
  chrome.storage.setItem('cb-draft:b_other:1:note:q1', JSON.stringify({ at: Date.now() + 1000, v: 'x' }));
  const back = await chrome.open(board);
  assert.deepEqual(['q1', 'q2'].map(id => note(back.document, id).value.length), [words.length, words.length]);
  assert.equal(chrome.storage.getItem('cb-draft:b_other:1:note:q1'), null);
});

await checkAsync('a write the browser refuses makes room by the longest untouched round of another board, and no more than it needs', async () => {
  const chrome = browser({ storage: new SmallStorage(3000) });
  const other = (id, at) => chrome.storage.setItem(`cb-draft:${id}:1:note:q1`, JSON.stringify({ at, v: 'x'.repeat(1000) }));
  other('b_newer', Date.now() - 1000);
  other('b_older', Date.now() - 2000);
  const board = createBoard({ title: 'Full', blocks: [single('Ship it?')] });
  const { document } = await chrome.open(board);
  type(note(document, 'q1'), 'y'.repeat(1200));
  assert.deepEqual(chrome.kept().map(k => k.split(':')[1]).sort(), ['b_newer', board.id].sort());
  const back = await chrome.open(board);
  assert.equal(note(back.document, 'q1').value, 'y'.repeat(1200));
});

for (const [what, storage, more] of [
  ['longer than the browser keeps', new StandInLocalStorage(), DRAFT_CHARS],
  ['that a full browser has no room for', new SmallStorage(500), 500],
]) {
  await checkAsync(`a note ${what} is not kept, and a reload brings back none of its older words as if they stood`, async () => {
    const chrome = browser({ storage });
    const board = createBoard({ title: 'Too long', blocks: [single('Ship it?')] });
    const { document } = await chrome.open(board);
    type(note(document, 'q1'), 'ship it');
    type(note(document, 'q1'), `do not ship it ${'x'.repeat(more)}`);
    assert.equal(note((await chrome.open(board)).document, 'q1').value, '');
  });
}

await checkAsync('what was typed under a question an amend took away goes, and the rest of its round stays', async () => {
  const asks = nested => ({ kind: 'question', prompt: 'Ship it?', widget: 'text', options: [], context: [{ kind: 'question', prompt: nested, widget: 'text', options: [] }] });
  const board = createBoard({ title: 'Nested', blocks: [asks('On Monday?'), single('And the docs?')] });
  const nested = board.blocks[0].context[0].id;
  const chrome = browser();
  const { document } = await chrome.open(board);
  for (const id of ['q1', nested]) type(note(document, id), `note on ${id}`);
  assert.equal(chrome.kept().length, 2, 'setup failure: both notes are kept');
  amendRound(board, { blocks: [{ id: 'q1', ...asks('On Tuesday?') }] });
  assert.notEqual(board.blocks[0].context[0].id, nested, 'setup failure: the amend must take the nested question away');
  await chrome.open(board);
  assert.deepEqual(chrome.kept(), [`cb-draft:${board.id}:1:note:q1`]);
});

for (const [name, html] of [['Flow', renderFlowPage()], ['Boards', renderIndexPage()]]) {
  await checkAsync(`${name} drops what 30 days have passed over, its picture too, and nothing newer, however much is kept`, async () => {
    const chrome = browser();
    const keep = (board, days, id, size) => {
      chrome.storage.setItem(`cb-draft:${board}:1:images:note:q1`, JSON.stringify({ at: Date.now() - days * 24 * 60 * 60 * 1000, images: [{ id, size }] }));
      chrome.pictures.rows.set(id, { id });
    };
    keep('b_expired', DRAFT_DAYS + 1, 'old', 1);
    keep('b_fresh', DRAFT_DAYS - 1, 'new', DRAFT_IMAGE_BYTES + 1);
    for (const script of parseHTML(html).querySelectorAll('script')) {
      if (script.getAttribute('type') || script.getAttribute('src')) continue;
      loadBoard(html, { storage: chrome.storage, session: new StandInLocalStorage(), indexedDB: chrome.pictures, location: { pathname: '/', search: '' }, script: script.textContent });
    }
    await flush();
    assert.deepEqual([chrome.kept().map(k => k.split(':')[1]), [...chrome.pictures.rows.keys()]], [['b_fresh'], ['new']]);
  });
}

await checkAsync('a push reads no other board\'s answers out of the store', async () => {
  const chrome = browser();
  const board = createBoard({ title: 'Reads', blocks: [single('Ship it?')] });
  const { document, es } = await chrome.open(board);
  type(note(document, 'q1'), 'mine');
  chrome.storage.setItem('cb-draft:b_other:1:note:q1', JSON.stringify({ at: Date.now(), v: 'theirs' }));
  const read = [];
  const getItem = chrome.storage.getItem.bind(chrome.storage);
  chrome.storage.getItem = key => { read.push(key); return getItem(key); };
  es.dispatch('round', JSON.stringify(buildRoundPushPayload(board, 1, 'amend', amendRound(board, { blocks: [single('And the docs?')] }).blockIds)));
  assert.deepEqual(read.filter(k => k.startsWith('cb-draft:b_other:')), []);
  assert.ok(read.some(k => k.startsWith(`cb-draft:${board.id}:`)), 'setup failure: the push must settle this board\'s own');
});

// --- what the store does not hold keeps the page after a Send ---

/** Round 1 with a question and a mock, round 2 with a question, both open, on round 2. */
function twoRounds() {
  const board = createBoard({ title: 'Two rounds', blocks: [single('Ship it?'), { kind: 'html', html: '<p>a mock</p>' }] });
  addRound(board, { title: 'Next', blocks: [single('And this?')] });
  return board;
}
function comment(document, id, text) {
  formOf(document, id).classList.add('open');
  type(fieldOf(document, id), text);
  add(document, id);
}
/** Reopens queued comment `n` on block `id` and adds it again as `text`. */
function editQueued(document, id, text, n = 0) {
  const form = formOf(document, id);
  form.setAttribute('data-editing-id', document.querySelectorAll('.comment-pending')[n].getAttribute('data-pending-id'));
  form.classList.add('open');
  type(fieldOf(document, id), text);
  add(document, id);
}
const sendSays = document => document.getElementById('send-status').textContent;
const STAYS = 'This page stays, as it alone holds what you have not sent';
const TAKEN = '1 comment was not sent, as an update took away what it was on: “bigger button”.';

const withToday = today => ({ ...single('Ship it?'), today: { html: `<p>${today}</p>` } });
/** Amends round `n` of `board` with `blocks`, each of `tabs` hearing the push. */
function amendIn(board, n, blocks, ...tabs) {
  const { blockIds } = amendRound(board, { blocks });
  const push = JSON.stringify(buildRoundPushPayload(board, n, 'amend', blockIds));
  for (const { es } of tabs) es.dispatch('round', push);
}

for (const [what, says, set] of [
  ['a comment a full browser kept no copy of', `${STAYS}: “bigger button”.`, () => {
    const board = twoRounds();
    const chrome = browser({ storage: Object.assign(new StandInLocalStorage(), { setItem: throws }) });
    return { board, chrome, make: ({ document }) => comment(document, 'h1', 'bigger button') };
  }],
  ['a note a browser with its storage off kept no copy of', `${STAYS}.`, () => ({
    board: twoRounds(), chrome: browser({ storage: null }), make: ({ document }) => type(note(document, 'q1'), 'not before Monday'),
  })],
  ['a comment another tab made room by', `${STAYS}: “bigger button”.`, () => {
    const chrome = browser();
    return { board: twoRounds(), chrome, make: ({ document }) => {
      comment(document, 'h1', 'bigger button');
      chrome.kept().forEach(key => chrome.storage.removeItem(key));
    } };
  }],
  ['a comment whose mock an amend took away', `${TAKEN} ${STAYS}.`, () => {
    const board = createBoard({ title: 'Amended', blocks: [withToday('as it was')] });
    return { board, chrome: browser(), make: tab => {
      comment(tab.document, board.blocks[0].today.id, 'bigger button');
      amendIn(board, 1, [{ id: 'q1', ...withToday('as it is') }], tab);
    } };
  }],
]) {
  await checkAsync(`after a Send the page stays where it alone holds ${what}, and says so`, async () => {
    const { board, chrome, make } = set();
    const tab = await chrome.open(board);
    make(tab);
    const body = await send(tab, board);
    assert.deepEqual(body.comments, [], 'none of it went out');
    assert.equal(tab.location.href, undefined);
    assert.equal(sendSays(tab.document), `Sent. ${says}`);
  });
}

await checkAsync('after a Send the page stays for a comment on a round another tab sent meanwhile, which no Send of this page took', async () => {
  const board = twoRounds();
  addRound(board, { title: 'Last', blocks: [single('And that?')] });
  const chrome = browser();
  const tab = await chrome.open(board, { location: { protocol: 'http:', hash: '#round:2' } });
  tab.window.dispatchEvent(new StandInEvent('load'));
  comment(tab.document, 'h1', 'bigger button');
  applySubmit(board, { action: 'send', answers: [], comments: [] }, 1);
  tab.es.dispatch('submitted', JSON.stringify(buildSubmittedPushPayload(board, 1)));
  assert.equal((await send(tab, board)).round, 2, 'setup failure: the older round must be the one sent');
  assert.deepEqual([tab.location.href, queued(tab.document)], [undefined, ['bigger button']]);
});

await checkAsync('a comment whose mock an amend took away is named where its Send goes back to another round, and stays on its question, through a reload, until it is deleted', async () => {
  const board = createBoard({ title: 'Taken away', blocks: [single('First?')] });
  addRound(board, { title: 'Next', blocks: [withToday('as it was'), single('And this?')] });
  addRound(board, { title: 'Last', blocks: [single('And that?')] });
  board.rounds[2].status = 'abandoned';
  const chrome = browser();
  const tab = await chrome.open(board);
  for (const n of [2, 1]) click(tab.document.querySelector(`.outline-nav a[data-round="${n}"]`));
  const asked = board.blocks.find(b => b.today);
  comment(tab.document, asked.today.id, 'bigger button');
  amendIn(board, 2, [{ id: asked.id, ...withToday('as it is') }], tab);
  assert.deepEqual((await send(tab, board)).comments, []);
  assert.equal(tab.document.querySelector('.round-current').getAttribute('data-round'), '2', 'setup failure: the Send must go back to the round it was opened from');
  assert.equal(sendSays(tab.document), TAKEN);

  const back = (await chrome.open(board)).document;
  const items = question(back, asked.id).querySelectorAll('.comment-pending');
  assert.deepEqual(items.map(el => [el.childNodes[0].textContent, el.childNodes[1].textContent]), [['#1 · lost: an update took away what it was on', 'bigger button']]);
  click(items[0].querySelector('.comment-delete'));
  assert.deepEqual(queued((await chrome.open(board)).document), []);
});

for (const [what, blocks, id] of [
  ['a question round', [single('Ship it?'), { kind: 'html', html: '<p>a mock</p>' }], 'h1'],
  ['a full-page mock', [{ kind: 'html', html: '<p>a page</p>' }], 'h1'],
]) {
  await checkAsync(`a comment added or reworded while the Send of ${what} is out stays queued as it reads, and the page with it`, async () => {
    const board = createBoard({ title: 'In flight', blocks, wait: true });
    const tab = await browser().open(board);
    comment(tab.document, id, 'first words');
    const body = await send(tab, board, () => {
      editQueued(tab.document, id, 'second words');
      comment(tab.document, id, 'one more');
    });
    assert.deepEqual(body.comments.map(c => c.text), ['first words']);
    assert.deepEqual(queued(tab.document), ['second words', 'one more']);
    assert.equal(tab.location.href, undefined);
  });
}

// --- a picture that does not come back ---

for (const [how, gone] of [
  ['the browser let go of', chrome => { chrome.pictures.rows.clear(); return chrome; }],
  ['the browser has not handed back in three seconds', chrome => browser({ storage: chrome.storage, pictures: { open: () => ({}) } })],
]) {
  await checkAsync(`a Send held for a picture ${how} does not go: the loss is said, both buttons are back, and the next press sends the words`, async () => {
    const board = createBoard({ title: 'Lost', blocks: [single('Ship it?'), { kind: 'html', html: '<p>a mock</p>' }] });
    const chrome = browser();
    const { document } = await chrome.open(board);
    answerSingle(question(document, 'q1'), 'Yes');
    type(note(document, 'q1'), 'see the shot');
    await paste(note(document, 'q1'), PNG, 'image/png');
    openForm(document, 'h1');
    await paste(fieldOf(document, 'h1'), GIF, 'image/gif');
    add(document, 'h1');
    await flush();

    await withSendClock(call => takeSubmit(board, call), async clock => {
      const back = gone(chrome).load(board).document;
      const [sendBtn, discussBtn] = ['send-btn', 'discuss-btn'].map(id => back.getElementById(id));
      click(sendBtn);
      assert.equal(discussBtn.disabled, true, 'setup failure: the press must be held for the pictures');
      await flush();
      clock.elapse(3100);
      await flush();
      assert.equal(clock.posts.length, 0, 'it does not go without them');
      assert.deepEqual([sendBtn.disabled, discussBtn.disabled], [false, false]);
      assert.equal(sendSays(back), '2 pasted images could not be brought back.');
      assert.deepEqual(queued(back), ['a picture that could not be brought back'], 'the comment that was a picture alone is still there');
      click(sendBtn);
      await flush();
      assert.deepEqual(clock.posts.map(p => [p.body.answers[0].note, p.body.comments]), [['see the shot', []]]);
    });
  });
}

for (const [what, texts, sent] of [
  ['sends every comment with words', ['about the page', 'with a picture', ''], [['about the page', 'with a picture']]],
  ['sends nothing where no comment has words', [''], []],
]) {
  await checkAsync(`the end of a full-page mock's wait ${what}, and keeps a comment that was only a picture the browser let go of`, async () => {
    const board = createBoard({ title: 'Page', blocks: [{ kind: 'html', html: '<p>a page</p>' }], wait: true });
    const chrome = browser();
    const { document } = await chrome.open(board);
    for (const text of texts) {
      formOf(document, 'h1').classList.add('open');
      type(fieldOf(document, 'h1'), text);
      if (text !== 'about the page') await paste(fieldOf(document, 'h1'), PNG, 'image/png');
      add(document, 'h1');
    }
    await flush();
    chrome.pictures.rows.clear();
    board.rounds[0].awaitDeadline = new Date(Date.now() - 1000).toISOString();
    await withSendClock(() => ({ ok: true, status: 200, json: async () => ({}) }), async clock => {
      const back = await chrome.open(board);
      assert.deepEqual(clock.posts.map(p => p.body.comments.map(c => c.text)), sent);
      assert.deepEqual(queued(back.document), ['a picture that could not be brought back']);
    });
  });
}

for (const [button, action] of [['.page-send-btn', 'send'], ['.page-discuss-btn', 'discuss']]) {
  await checkAsync(`a full-page mock's wait that ends while a press of its ${action} is held for a picture that does not come back sends the comments with words, and nothing where none has`, async () => {
    for (const [texts, sent] of [[['about the page', ''], [[action, ['about the page']]]], [[''], []]]) {
      const board = createBoard({ title: 'Page', blocks: [{ kind: 'html', html: '<p>a page</p>' }], wait: true });
      const chrome = browser();
      const { document } = await chrome.open(board);
      for (const text of texts) {
        formOf(document, 'h1').classList.add('open');
        type(fieldOf(document, 'h1'), text);
        if (!text) await paste(fieldOf(document, 'h1'), PNG, 'image/png');
        add(document, 'h1');
      }
      await flush();
      chrome.pictures.deaf = true;
      const realNow = Date.now;
      await withSendClock(call => takeSubmit(board, call), async clock => {
        const back = chrome.load(board);
        click(back.document.querySelector(button));
        try {
          Date.now = () => realNow() + 24 * 60 * 60 * 1000;
          back.es.dispatch('awaitExpired', '{}');
          assert.equal(back.document.querySelector('.page-comments').classList.contains('expired'), true, 'setup failure: the wait must end');
          assert.equal(clock.posts.length, 0, 'setup failure: the press must still be held');
          clock.elapse(3100);
          await flush();
        } finally {
          Date.now = realNow;
        }
        assert.deepEqual(clock.posts.map(p => [p.body.action, p.body.comments.map(c => c.text)]), sent);
      });
    }
  });
}

for (const [button, action] of [['send-btn', 'send'], ['discuss-btn', 'discuss']]) {
  await checkAsync(`a press of ${action} held for a picture sends no other round where the reader goes to one before it lands, and says so there and on the round it was for`, async () => {
    const board = twoRounds();
    const chrome = browser();
    const { document } = await chrome.open(board);
    answerSingle(question(document, 'q2'), 'Yes');
    await paste(note(document, 'q2'), PNG, 'image/png');
    await withSendClock(call => takeSubmit(board, call), async clock => {
      const back = chrome.load(board).document;
      click(back.getElementById(button));
      click(back.querySelector('.outline-nav a[data-round="1"]'));
      await flush();
      assert.deepEqual(clock.posts.map(p => p.body.round), []);
      assert.equal(back.getElementById(button).disabled, false, 'the press is over: the round on screen may be sent');
      const says = 'Round 2 was not sent, as you left it while its pictures were loading.';
      assert.equal(sendSays(back), says);
      click(back.getElementById('send-btn'));
      assert.notEqual(sendSays(back), says, 'setup failure: the guard must have spoken over it');
      click(back.querySelector('.outline-nav a[data-round="2"]'));
      assert.equal(sendSays(back), says);
    });
  });
}

await checkAsync('a queued comment opened for editing while its picture is on its way back shows the picture once it lands, and keeps it with its new words', async () => {
  const board = createBoard({ title: 'Edited early', blocks: [single('Ship it?'), { kind: 'mermaid', text: 'flowchart LR\n  A --> B' }] });
  const chrome = browser();
  const chart = board.blocks[1].id;
  const mermaid = { initialize() {}, async run({ nodes }) {
    for (const n of nodes) n.innerHTML = '<svg id="chart"><g class="node" id="chart-flowchart-A-0"><rect></rect><text class="nodeLabel">A</text></g></svg>';
  } };
  // A click on a node that has a queued comment opens that one.
  const openOnNode = async tab => {
    await flush();
    enableCommentMode(tab.document);
    click(tab.document.querySelector('pre.mermaid rect'));
  };
  const first = chrome.load(board, { mermaid });
  const { document } = first;
  await openOnNode(first);
  type(fieldOf(document, chart), 'see the shot');
  await paste(fieldOf(document, chart), PNG, 'image/png');
  add(document, chart);
  await flush();

  // The browser answers for its pictures only once told to.
  let answer;
  const asked = new Promise(resolve => { answer = resolve; });
  const late = { open() {
    const opening = {};
    asked.then(() => {
      const real = chrome.pictures.open();
      real.onsuccess = () => { opening.result = real.result; opening.onsuccess(); };
    });
    return opening;
  } };
  const tab = chrome.load(board, { mermaid, indexedDB: late });
  const early = tab.document;
  await openOnNode(tab);
  assert.equal(formOf(early, chart).hasAttribute('data-editing-id'), true, 'setup failure: the box must hold the queued comment');
  assert.equal(formOf(early, chart).querySelectorAll('.thumb-img').length, 0, 'setup failure: its picture must still be on its way');
  answer();
  await flush();
  assert.deepEqual(formOf(early, chart).querySelectorAll('.thumb-img').map(i => i.getAttribute('src')), [PNG_URL]);
  type(fieldOf(early, chart), 'like this');
  add(early, chart);
  await flush();
  for (const page of [early, (await chrome.open(board)).document]) {
    assert.deepEqual([queued(page), page.querySelectorAll('.comment-pending .thumb-img').map(i => i.getAttribute('src'))], [['like this'], [PNG_URL]]);
  }
});

for (const [what, change, seen] of [
  ['a queued comment reworded', async document => editQueued(document, 'h1', 'like this'), document => document.querySelector('.comment-pending')],
  ['a comment box added', async document => {
    type(fieldOf(document, 'h1'), 'like this');
    add(document, 'h1');
  }, document => document.querySelector('.comment-pending')],
  ['a note given another', async document => paste(note(document, 'q1'), GIF, 'image/gif'), document => question(document, 'q1')],
]) {
  await checkAsync(`${what} while its picture has not come back keeps that picture for the next load`, async () => {
    const board = createBoard({ title: 'Slow', blocks: [single('Ship it?'), { kind: 'html', html: '<p>a mock</p>' }] });
    const chrome = browser();
    const { document } = await chrome.open(board);
    if (what === 'a note given another') await paste(note(document, 'q1'), PNG, 'image/png');
    else {
      type(openForm(document, 'h1'), 'see the shot');
      await paste(fieldOf(document, 'h1'), PNG, 'image/png');
      if (what === 'a queued comment reworded') add(document, 'h1');
    }
    await flush();
    await withSendClock(() => { throw new Error('no daemon'); }, async clock => {
      chrome.pictures.deaf = true;
      const slow = chrome.load(board).document;
      clock.elapse(3100);
      await flush();
      await change(slow);
      await flush();
    });
    chrome.pictures.deaf = false;
    const back = (await chrome.open(board)).document;
    assert.deepEqual(seen(back).querySelectorAll('.thumb-img').map(i => i.getAttribute('src')), what === 'a note given another' ? [PNG_URL, GIF_URL] : [PNG_URL]);
    if (what !== 'a note given another') assert.deepEqual(queued(back), ['like this']);
  });
}

// --- a queued comment another tab changes ---

for (const [what, change, after, images] of [
  ['reworded', async document => editQueued(document, 'h1', 'much bigger button'), ['much bigger button'], [undefined]],
  ['given a picture', async document => {
    formOf(document, 'h1').setAttribute('data-editing-id', document.querySelector('.comment-pending').getAttribute('data-pending-id'));
    formOf(document, 'h1').classList.add('open');
    type(fieldOf(document, 'h1'), 'like this');
    await paste(fieldOf(document, 'h1'), PNG, 'image/png');
    add(document, 'h1');
  }, ['like this'], [[PNG_URL]]],
  ['deleted', async document => click(document.querySelector('.comment-pending .comment-delete')), [], []],
]) {
  await checkAsync(`a queued comment ${what} in one tab is so in the other, on screen and in what it sends, whether or not the browser told it`, async () => {
    for (const told of [true, false]) {
      const board = createBoard({ title: 'Two tabs', blocks: [single('Ship it?'), { kind: 'html', html: '<p>a mock</p>' }] });
      const chrome = browser();
      const first = await chrome.open(board);
      comment(first.document, 'h1', 'bigger button');
      const second = await chrome.open(board);
      await change(first.document);
      if (told) {
        for (const key of chrome.kept()) second.window.dispatchEvent(new StandInEvent('storage', { key }));
        await flush();
        assert.deepEqual(queued(second.document), after);
      }
      const { comments } = await send(second, board);
      assert.deepEqual([comments.map(c => c.text), comments.map(c => c.images)], [after, images], `told: ${told}`);
    }
  });
}

for (const [what, texts, sent, says] of [
  ['is not sent by the other in its old ones, which says so', ['x'.repeat(900)], [], 'Sent. 1 comment was not sent, as another tab holds its last words.'],
  ['goes from the other in its last ones, once they fit', ['x'.repeat(900), 'much bigger button'], ['much bigger button'], 'Sent.'],
]) {
  await checkAsync(`a queued comment reworded in one tab in words a full browser has no room for ${what}`, async () => {
    const board = createBoard({ title: 'Full', blocks: [single('Ship it?'), { kind: 'html', html: '<p>a mock</p>' }] });
    const chrome = browser({ storage: new SmallStorage(700) });
    const first = await chrome.open(board);
    comment(first.document, 'h1', 'bigger button');
    const second = await chrome.open(board);
    assert.deepEqual(queued(second.document), ['bigger button'], 'setup failure: the words must fit at first');
    for (const text of texts) editQueued(first.document, 'h1', text);
    const { comments } = await send(second, board);
    assert.deepEqual([comments.map(c => c.text), sendSays(second.document)], [sent, says]);
    assert.deepEqual(queued(second.document), [], 'the old words wait for no other Send');
    first.es.dispatch('submitted', JSON.stringify(buildSubmittedPushPayload(board, 1)));
    assert.deepEqual(queued(first.document), sent.length ? [] : texts, 'the tab that holds them still does');
  });
}

await checkAsync('the tab whose words a full browser refused stays after a Send, as it alone holds them', async () => {
  const board = twoRounds();
  const chrome = browser({ storage: new SmallStorage(700) });
  const tab = await chrome.open(board);
  comment(tab.document, 'h1', 'bigger button');
  editQueued(tab.document, 'h1', 'x'.repeat(900));
  await send(tab, board);
  assert.deepEqual([tab.location.href, sendSays(tab.document)], [undefined, `Sent. ${STAYS}: “${'x'.repeat(900)}”.`]);
});

await checkAsync('a comment on a strip\'s screen reworded in one tab keeps those words in the other, which hears of the strip\'s update and not of them', async () => {
  const strip = html => ({ kind: 'strip', title: 'Screens', shots: ['List', 'Settings'].map(title => ({ title, summary: title, after: { kind: 'html', html: `<p>${title} ${html}</p>` } })) });
  const board = createBoard({ title: 'Strip', blocks: [strip('v1'), single('Ship it?')] });
  const chrome = browser();
  const first = await chrome.open(board);
  comment(first.document, board.blocks[0].shots[1].after.id, 'bigger button');
  const second = await chrome.open(board);
  const amended = [{ id: board.blocks[0].id, ...strip('v2') }];
  const { blockIds } = amendRound(board, { blocks: amended });
  const push = JSON.stringify(buildRoundPushPayload(board, 1, 'amend', blockIds));
  first.es.dispatch('round', push);
  const now = board.blocks[0].shots[1].after.id;
  editQueued(first.document, now, 'much bigger button');
  second.es.dispatch('round', push);
  assert.deepEqual(queued((await chrome.open(board)).document), ['much bigger button'], 'the store holds the last words');
  assert.deepEqual((await send(second, board)).comments.map(c => [c.blockId, c.text]), [[now, 'much bigger button']]);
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
