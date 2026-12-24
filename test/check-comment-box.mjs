// The comment box (src/comment-box.mjs): where it stands, as numbers, and what opens, moves,
// closes and empties it, through the real client script in the DOM stand-in. That it is drawn
// there, over a real mock that scrolls, is test/browser-check-part-comment.mjs's.

import assert from 'node:assert/strict';
import { addRound, amendRound, applySubmit, createBoard } from '../src/board.mjs';
import { placeBox } from '../src/comment-box.mjs';
import { renderBoardPage } from '../src/render.mjs';
import { buildRoundPushPayload } from '../src/server.mjs';
import { StandInEvent, StandInLocalStorage } from './dom-stand-in.mjs';
import { check, checkAsync, finish, flush, pageHarness } from './support.mjs';

const { loadBoardWithEventSource, loadBoard, click, enableCommentMode } = await pageHarness();

const rect = (left, top, right, bottom) => ({ left, top, right, bottom });

check('the box stands under its part and somewhat to the right, then over, then beside, at the nearest edge once the part is out of view, and never past the window or its mock\'s sides', () => {
  const size = { width: 300, height: 160 };
  const seen = rect(100, 80, 1100, 900), room = rect(8, 88, 1272, 892);
  const rows = [
    ['under a word', rect(200, 200, 280, 220), seen, room, { left: 294, top: 230 }],
    ['under a wide row', rect(120, 200, 1080, 240), seen, room, { left: 394, top: 250 }],
    ['over a wide row with no room under it', rect(120, 700, 1080, 860), seen, room, { left: 394, top: 530 }],
    ['under a word at the mock\'s right edge', rect(1040, 200, 1090, 220), seen, room, { left: 792, top: 230 }],
    ['right of a part with no room under or over it', rect(120, 200, 400, 800), seen, room, { left: 410, top: 200 }],
    ['left of one that stands at the right', rect(700, 200, 1080, 800), seen, room, { left: 390, top: 200 }],
    ['inside a part that fills the view', rect(120, 90, 1080, 2000), seen, room, { left: 792, top: 722 }],
    ['on the whole mock', null, seen, room, { left: 792, top: 722 }],
    ['at the top edge, its part above', rect(200, -300, 280, -280), seen, room, { left: 294, top: 88 }],
    ['at the bottom edge, its part below', rect(200, 1500, 280, 1520), seen, room, { left: 294, top: 732 }],
    ['past the foot of a short mock', rect(110, 100, 1090, 130), rect(100, 90, 1100, 150), room, { left: 384, top: 140 }],
    ['over a word at the window\'s foot', rect(200, 880, 280, 899), seen, room, { left: 294, top: 710 }],
    ['a place outside its mock', rect(9e9, 9e9, 9e9 + 1, 9e9 + 1), seen, room, { left: 792, top: 732 }],
    ['a place far to the left', rect(-9e9, -9e9, -8e9, -8e9), seen, room, { left: 114, top: 88 }],
  ];
  for (const [what, part, view, limits, at] of rows) assert.deepEqual(placeBox(part, view, size, limits), at, what);
});

const MOCK = '<h2>Först</h2><p>Ett</p><section><h2>Sen</h2><ul><li><b>Skicka</b> kallelser</li><li>Hämta</li></ul></section>';
const QUESTION = { kind: 'question', prompt: 'Ship it?', widget: 'single', options: [{ label: 'Yes' }, { label: 'No' }] };
const WORD = { type: 'click', ref: '3.2.1.1', tag: 'B', text: 'Skicka', heading: 1, holds: -1 };
const LIST = { ref: '3.2', tag: 'UL', text: 'Skicka kallelser Hämta', heading: 1, holds: -1 };
const WHOLE = { ref: null, whole: true, heading: -1, holds: -1 };

/** A board of two mocks and a question with comment mode on. `mocks[i]` says what its frame says
 * (`say`; a click there has the focus in the frame, as a press leaves it, and one in `forge` does
 * not), and holds what its frame was asked (`asked`, which nothing answers but `say`), its
 * form as the page now has it and what its open box reads. */
function open(board = createBoard({ title: 'Boxes', blocks: [{ kind: 'html', html: MOCK }, { kind: 'html', html: MOCK }, QUESTION] }), { on = true, ...opts } = {}) {
  const { document, es } = opts.protocol ? { document: loadBoard(renderBoardPage(board), opts) } : loadBoardWithEventSource(renderBoardPage(board), opts);
  if (on) enableCommentMode(document);
  const mocks = document.querySelectorAll('.html-stage').map(frame => {
    frame.loadSrcdoc();
    const id = 'comment-form-' + frame.closest('.html-block').getAttribute('data-block-id');
    const formNow = () => document.getElementById(id);
    const asked = [];
    frame.contentWindow.postMessage = message => asked.push(message);
    const forge = data => document.defaultView.dispatchEvent({ type: 'message', data: { cb: 'cb-stage', ...data }, origin: 'null', source: frame.contentWindow });
    return {
      frame, forge,
      get form() { return formNow(); },
      get field() { return formNow().querySelector('input[type=text]'); },
      say: data => { if (data.type === 'click') document.activeElement = frame; forge(data); },
      asks: () => asked.filter(m => m.type === 'around'),
      told: type => asked.filter(m => m.type === type).at(-1),
      pins: () => frame.closest('.html-block').querySelectorAll('.anchor-pin'),
      items: () => frame.closest('.html-block').querySelectorAll('.comment-item'),
      read: () => { const el = frame.closest('.html-block').querySelector('.comment-said'); return el && el.children.map(c => c.textContent); },
      reads: () => (formNow().classList.contains('open') ? formNow().querySelector('.comment-on').textContent : null),
      press: name => click(formNow().querySelector(name === 'Add' ? '[type=submit]' : `.comment-${name}`)),
      add: () => formNow().dispatchEvent(new StandInEvent('submit')),
      pictures: () => formNow().querySelectorAll('.thumb').length,
    };
  });
  return {
    document, mocks, es,
    queued: () => document.querySelectorAll('.comment-pending').map(el => el.textContent),
    escape: more => document.dispatchEvent(Object.assign(new StandInEvent('keydown'), { key: 'Escape', ...more })),
    toggle: () => click(document.getElementById('comment-mode-toggle')),
  };
}

const NUMBER_ON = (board, comments) => {
  comments.forEach((c, i) => board.comments.push({ n: i + 1, round: 1, blockId: board.blocks[0].id, resolved: true, ...c }));
  return board;
};
const oneMock = () => createBoard({ title: 'Numbers', blocks: [{ kind: 'html', html: MOCK }, QUESTION] });
/** Answers the mock's latest ask of where its numbers' parts are. */
const place = (mock, positions, nodes) => mock.say({ type: 'positions', requestId: mock.told('locate').requestId, positions, nodes });
const queue = (mock, data, text) => { mock.say(data); mock.field.value = text; mock.add(); };
const answer = (mock, data) => mock.say({ type: 'around', requestId: mock.asks().at(-1).requestId, ...data });

check('Bigger part takes only the answer to its own ask, and only a step outward: no other message moves the box, its words or a queued comment', () => {
  const p = open();
  const [mock, other] = p.mocks;
  mock.say(WORD);
  mock.field.value = 'Kortare';
  mock.add();
  const queued = p.queued();
  assert.equal(queued.length, 1, 'setup failure: nothing was queued');
  mock.say(WORD);
  assert.equal(mock.field.value, '', 'a second click on the part starts a new comment, never the queued one');
  mock.field.value = 'Under arbete';
  for (const requestId of ['around1', '__proto__', undefined]) mock.say({ type: 'around', ...WHOLE, requestId });
  assert.deepEqual([mock.reads(), mock.field.value, p.queued()], ['Skicka in Sen', 'Under arbete', queued], 'an answer nothing asked for');
  mock.press('bigger');
  const stale = mock.asks().at(-1).requestId;
  mock.press('bigger');
  const { requestId, ref } = mock.asks().at(-1);
  assert.equal(ref, '3.2.1.1');
  const held = what => assert.deepEqual([mock.reads(), mock.field.value, p.queued()], ['Skicka in Sen', 'Under arbete', queued], what);
  const forged = [
    ['stale', { ...LIST, requestId: stale }],
    ['unasked', { ...LIST, requestId: 'around999' }],
    ['no id', { ...LIST, requestId: undefined }],
    ['the prototype', { ...LIST, requestId: '__proto__' }],
    ['inward', { ...LIST, requestId, ref: '3.2.1.1.1' }],
    ['the same part', { ...LIST, requestId, ref: '3.2.1.1' }],
    ['sideways', { ...LIST, requestId, ref: '3.2.2' }],
    ['another branch', { ...LIST, requestId, ref: '1' }],
    ['no path', { ...LIST, requestId, ref: '3.x' }],
    ['a whole with a path', { ...WHOLE, requestId, ref: '3' }],
  ];
  for (const [what, data] of forged) { mock.say({ type: 'around', ...data }); held(what); }
  other.say({ type: 'around', ...LIST, requestId });
  held('from another mock');
  mock.say({ type: 'around', ...LIST, requestId });
  assert.deepEqual([mock.reads(), mock.field.value, p.queued()], ['Skicka kallelser Hämta in Sen', 'Under arbete', queued]);
  mock.say({ type: 'around', ...WHOLE, requestId });
  assert.equal(mock.reads(), 'Skicka kallelser Hämta in Sen', 'an answer is taken once');

  mock.press('bigger');
  const late = mock.asks().at(-1).requestId;
  mock.press('cancel');
  mock.say(WORD);
  mock.say({ type: 'around', ...WHOLE, requestId: late });
  assert.equal(mock.reads(), 'Skicka in Sen', 'the answer to a box since closed moves no other');
});

check('Bigger part keeps what is written, comes back to the part first clicked after the whole mock, and steps past a part whose comment is sent', () => {
  const board = createBoard({ title: 'Sent', blocks: [{ kind: 'html', html: MOCK }, QUESTION] });
  const [{ id }] = board.blocks;
  board.comments.push({ n: 1, round: 1, blockId: id, anchor: { kind: 'dom', ref: '3.2', hint: 'Skicka kallelserHämta in Sen' }, text: 'Redan sagt', resolved: true });
  const { mocks: [mock] } = open(board);
  mock.say({ ...WORD, box: { left: 1, top: 2, width: 3, height: 4 } });
  mock.field.value = 'Kortare';
  mock.press('bigger');
  answer(mock, LIST);
  assert.deepEqual([mock.reads(), mock.asks().at(-1).ref], ['Skicka in Sen', '3.2'], 'the list carries a sent comment, so what is around it is asked for');
  answer(mock, { ...LIST, ref: '3', tag: 'SECTION', heading: -1, holds: 1 });
  assert.equal(mock.reads(), 'Sen');
  mock.press('bigger');
  answer(mock, WHOLE);
  assert.equal(mock.reads(), 'The whole mock');
  mock.press('bigger');
  assert.deepEqual([mock.reads(), mock.field.value, mock.form.getAttribute('data-anchor-ref')], ['Skicka in Sen', 'Kortare', '3.2.1.1']);
});

check('a box opened on the whole mock has no bigger part to go to', () => {
  const { mocks: [mock] } = open();
  mock.say({ type: 'click', ...WHOLE });
  assert.deepEqual([mock.reads(), mock.form.querySelector('.comment-bigger').disabled], ['The whole mock', true]);
  mock.say(WORD);
  assert.deepEqual([mock.reads(), mock.form.querySelector('.comment-bigger').disabled], ['Skicka in Sen', false]);
});

check('from a node of a page\'s graph Bigger part goes to the whole graph, then to what is around it', () => {
  const html = '<h2>Under</h2><figure aria-label="How a loan works."><pre class="mermaid">flowchart LR\n  a[Ana] --&gt; b[Bo]</pre></figure>';
  const { mocks: [mock] } = open(createBoard({ title: 'Kit', blocks: [{ kind: 'html', html, page: 'go' }, { kind: 'markdown', text: 'x' }] }));
  mock.say({ type: 'click', ref: '2.1', tag: 'PRE', text: 'Ana', heading: 0, holds: -1 });
  assert.equal(mock.reads(), 'How a loan works: Ana in Under');
  mock.press('bigger');
  assert.deepEqual([mock.reads(), mock.asks()], ['How a loan works in Under', []]);
  mock.press('bigger');
  assert.equal(mock.asks().at(-1).ref, '2.1');
});

// The stand-in has no FileReader: this one answers when the row lets it.
const reads = [];
globalThis.FileReader = class { readAsDataURL() { reads.push(() => { this.result = 'data:image/png;base64,AAAA'; this.onload(); }); } };
const paste = el => el.dispatchEvent(new StandInEvent('paste', { clipboardData: { files: [new File(['x'], 'clip', { type: 'image/png' })] } }));
const land = async () => { reads.splice(0).forEach(done => done()); await flush(); };

await checkAsync('while a box holds text or a picture, one still loading too, a click elsewhere in its mock, Escape and turning Comment off change nothing; empty, each moves or closes it', async () => {
  const holds = {
    text: mock => { mock.field.value = 'Kortare'; },
    'a picture still loading': mock => paste(mock.field),
    'a picture': async mock => { paste(mock.field); await land(); },
    nothing: mock => { mock.field.value = '  '; },
  };
  for (const [what, fill] of Object.entries(holds)) {
    const empty = what === 'nothing';
    const p = open();
    const [mock, other] = p.mocks;
    const start = async () => { mock.say(WORD); await fill(mock); };
    await start();
    for (const [spot, name] of [[LIST, 'Skicka kallelser Hämta in Sen'], [WHOLE, 'The whole mock']]) {
      mock.say({ type: 'click', ...spot });
      assert.equal(mock.reads(), empty ? name : 'Skicka in Sen', `${what}: a click elsewhere`);
    }
    p.escape({ isComposing: true });
    assert.notEqual(mock.reads(), null, `${what}: Escape that ends a composition`);
    p.escape();
    assert.equal(mock.reads(), empty ? null : 'Skicka in Sen', `${what}: Escape`);
    if (empty) await start();
    other.say(WORD);
    assert.deepEqual([mock.reads(), other.reads()], [empty ? null : 'Skicka in Sen', 'Skicka in Sen'], `${what}: another mock opens its own`);
    if (empty) await start();
    p.toggle();
    assert.deepEqual([mock.reads(), other.reads()], [empty ? null : 'Skicka in Sen', null], `${what}: Comment turned off`);
    await land();
  }
});

await checkAsync('Cancel drops the words and the pictures, one still loading and an Add held for it too', async () => {
  const p = open();
  const [mock] = p.mocks;
  mock.say(WORD);
  mock.field.value = 'Kortare';
  paste(mock.field);
  await land();
  paste(mock.field);
  mock.add();
  assert.deepEqual([mock.pictures(), mock.reads()], [1, 'Skicka in Sen'], 'setup: one picture in, one loading, and Add waits for it');
  mock.press('cancel');
  await land();
  assert.deepEqual([mock.reads(), p.queued()], [null, []]);
  mock.say(WORD);
  assert.deepEqual([mock.field.value, mock.pictures()], ['', 0]);
});

check('Add, Cancel and Escape give the focus back to where the reader was', () => {
  const p = open();
  const [mock] = p.mocks;
  for (const [what, leave] of [['Add', () => { mock.field.value = 'Kortare'; mock.add(); }], ['Cancel', () => mock.press('cancel')], ['Escape', p.escape]]) {
    p.document.activeElement = mock.frame;
    mock.say(WORD);
    assert.equal(p.document.activeElement, mock.field, `${what}: the box took the focus`);
    leave();
    assert.deepEqual([mock.reads(), p.document.activeElement === mock.frame], [null, true], what);
  }
});

check('a click no one made takes no one out of a note, one still empty too, and leaves another mock\'s empty box open', () => {
  for (const words of ['Mitt i en', '']) {
    const p = open();
    const [mock, other] = p.mocks;
    other.say(WORD);
    const note = p.document.querySelector('textarea[data-note-for]');
    note.value = words;
    note.focus();
    mock.forge({ type: 'click', ...LIST });
    assert.deepEqual([mock.reads(), other.reads(), p.document.activeElement === note], ['Skicka kallelser Hämta in Sen', 'Skicka in Sen', true], words);
  }
});

check('a mock out of sight, or in a round already sent, opens no box', () => {
  const p = open();
  const [mock, other] = p.mocks;
  other.say(WORD);
  mock.frame.closest('.stage-wrap').checkVisibility = () => false;
  mock.say(WORD);
  assert.deepEqual([mock.reads(), other.reads()], [null, 'Skicka in Sen']);

  const board = oneMock();
  board.rounds[0].status = 'sent';
  addRound(board, { blocks: [{ kind: 'html', html: MOCK }, QUESTION] });
  const { mocks: [sent, now] } = open(board);
  sent.say(WORD);
  assert.equal(sent.reads(), null);
  now.say(WORD);
  assert.equal(now.reads(), 'Skicka in Sen');
});

/** Sends the board's first mock again as it was, as an update does that changes something else. */
function sendAgain(p, board) {
  const { blockIds } = amendRound(board, { blocks: [{ id: board.blocks[0].id, kind: 'html', html: MOCK }] });
  p.es.dispatch('round', JSON.stringify(buildRoundPushPayload(board, 1, 'amend', blockIds)));
}

check('a box open while an update sends its mock again as it was still asks that mock for the bigger part and gives the focus back to it', () => {
  const board = oneMock();
  const p = open(board);
  const [mock] = p.mocks;
  mock.say(WORD);
  mock.field.value = 'Kortare';
  mock.field.dispatchEvent(new StandInEvent('input'));
  const { form } = mock;
  sendAgain(p, board);
  assert.notEqual(mock.form, form, 'setup: the update drew the form anew');
  mock.press('bigger');
  answer(mock, LIST);
  assert.deepEqual([mock.reads(), mock.field.value], ['Skicka kallelser Hämta in Sen', 'Kortare']);
  mock.field.focus();
  mock.press('cancel');
  assert.deepEqual([mock.reads(), p.document.activeElement === mock.field], [null, false]);
});

await checkAsync('an Add held for a picture still loading queues the comment on the part it was pressed for, once, whatever moves the box or draws it anew meanwhile', async () => {
  for (const [what, meanwhile] of [
    ['Bigger part', mock => { mock.press('bigger'); answer(mock, LIST); }],
    ['an update that sends the mock again', (mock, p, board) => sendAgain(p, board)],
  ]) {
    const board = oneMock();
    const p = open(board);
    const [mock] = p.mocks;
    mock.say(WORD);
    mock.field.value = 'Kortare';
    mock.field.dispatchEvent(new StandInEvent('input'));
    paste(mock.field);
    mock.add();
    meanwhile(mock, p, board);
    assert.deepEqual(p.queued(), [], `setup: ${what}: Add waits`);
    await land();
    assert.deepEqual([mock.reads(), mock.field.value, mock.items().map(el => [el.querySelector('.comment-anchor').textContent, el.querySelectorAll('.thumb').length])], [null, '', [['#1 · Skicka in Sen', 1]]], what);
  }
});

check('a comment opened from the list by the keyboard gives the focus back to its entry, drawn anew by Save', () => {
  const p = open();
  const [mock] = p.mocks;
  p.document.defaultView.scrollTo = () => {};
  queue(mock, WORD, 'Kortare');
  queue(mock, { type: 'click', ...LIST }, 'Längre');
  const entry = () => mock.items()[1].querySelector('.comment-anchor');
  const was = entry();
  was.focus();
  was.dispatchEvent(new StandInEvent('keydown', { bubbles: true, key: 'Enter' }));
  mock.field.value = 'Mycket längre';
  mock.add();
  assert.deepEqual([entry() === was, p.document.activeElement === entry()], [false, true]);
});

check('a press on a sent comment shown over an option\'s card reads it and picks nothing', () => {
  // Under this title options stand as cards and not as pictures with tabs.
  const board = createBoard({ title: 'Which look: ready to build', blocks: [{ kind: 'question', prompt: 'Which look?', widget: 'choose-between-rendered-variants', options: ['Plain', 'Loud'].map(label => ({ label, block: { kind: 'mermaid', text: 'flowchart LR\n  A --> B' } })) }, QUESTION] });
  board.comments.push({ n: 1, round: 1, blockId: board.blocks[0].options[0].block.id, anchor: { kind: 'block' }, text: 'Redan sagt', resolved: true });
  const { document } = open(board, { on: false });
  document.defaultView.scrollTo = () => {};
  const card = document.querySelector('.choice-variant');
  click(card.querySelector('.comment-item .comment-anchor'));
  click(card.querySelector('.comment-said .comment-text'));
  assert.equal(card.classList.contains('selected'), false);
  click(card);
  assert.equal(card.classList.contains('selected'), true, 'a press on the card itself still picks');
});

check('a press on an unsent comment\'s number opens that comment to be changed or deleted, Comment on or off, and a click in the mock on the same part never does', () => {
  const p = open();
  const [mock] = p.mocks;
  queue(mock, WORD, 'Kortare');
  queue(mock, { type: 'click', ...LIST }, 'Längre');
  queue(mock, { type: 'click', ...WHOLE }, 'Allt');
  place(mock, { '3.2.1.1': { left: 5, top: 6 }, '3.2': { left: 90, top: 80 } });
  assert.deepEqual(mock.pins().map(el => [el.tagName, el.textContent, el.getAttribute('aria-label')]), [
    ['BUTTON', '1', 'Comment 1 on Skicka in Sen'], ['BUTTON', '2', 'Comment 2 on Skicka kallelser Hämta in Sen'],
  ], 'a comment on the whole mock has no number');
  p.toggle();
  mock.say(WORD);
  assert.equal(mock.reads(), null, 'setup: Comment is off');
  click(mock.pins()[1]);
  const acts = () => mock.form.querySelectorAll('.comment-acts button').filter(b => !b.hasAttribute('hidden')).map(b => b.textContent);
  assert.deepEqual([mock.reads(), mock.field.value, acts()], ['Changing your comment on: Skicka kallelser Hämta in Sen', 'Längre', ['Bigger part', 'Delete', 'Cancel', 'Save']]);
  mock.field.value = 'Mycket längre';
  mock.add();
  assert.deepEqual(p.queued().map(t => t.includes('Mycket längre')), [false, true, false], 'changed in its place');
  click(mock.pins()[0]);
  mock.press('remove');
  assert.deepEqual([mock.reads(), p.queued().length, mock.told('locate').refs], [null, 2, ['3.2']]);
  place(mock, { '3.2': { left: 90, top: 80 } });
  assert.deepEqual([mock.pins()[0].textContent, mock.items().map(el => el.querySelector('.comment-anchor').textContent)],
    ['1', ['#1 · Skicka kallelser Hämta in Sen', '#2 · The whole mock']], 'a number says what the list does');

  p.toggle();
  mock.say({ type: 'click', ...LIST });
  assert.deepEqual([mock.reads(), mock.field.value, acts()], ['Skicka kallelser Hämta in Sen', '', ['Bigger part', 'Cancel', 'Add']], 'a frame picks no queued comment');
  mock.field.value = 'Ny';
  click(mock.pins()[0]);
  assert.deepEqual([mock.reads(), mock.field.value, p.queued().length], ['Skicka kallelser Hämta in Sen', 'Ny', 2], 'a box that holds text stays');
});

await checkAsync('while the box holds a picture, one still loading too, a press on a number or on an entry changes nothing', async () => {
  for (const landed of [false, true]) {
    const p = open();
    const [mock] = p.mocks;
    queue(mock, WORD, 'Kortare');
    place(mock, { '3.2.1.1': { left: 5, top: 6 } });
    mock.say({ type: 'click', ...LIST });
    paste(mock.field);
    if (landed) await land();
    click(mock.pins()[0]);
    click(mock.items()[0].querySelector('.comment-anchor'));
    assert.deepEqual([mock.reads(), mock.field.value], ['Skicka kallelser Hämta in Sen', ''], `landed ${landed}`);
    await land();
    assert.equal(mock.pictures(), 1);
  }
});

check('a sent comment\'s number and entry show its words and pictures, nothing to change, on the open round, in a sent one and in a saved file; Close and Escape take them away', () => {
  const comments = [
    { anchor: { kind: 'dom', ref: '3.2.1.1', hint: 'Skicka in Sen' }, text: 'Redan sagt', images: ['a.png'] },
    { anchor: { kind: 'block' }, text: 'Allt' },
    { anchor: { kind: 'dom', ref: '9.9', hint: 'Borta' }, text: 'Var?', resolved: false },
  ];
  const sentRound = () => { const b = NUMBER_ON(oneMock(), comments); b.rounds[0].status = 'sent'; return b; };
  for (const [what, board, opts] of [['open', NUMBER_ON(oneMock(), comments), {}], ['sent', sentRound(), {}], ['a saved file', sentRound(), { protocol: 'file:' }]]) {
    const p = open(board, { on: false, ...opts });
    const [mock] = p.mocks;
    const locate = mock.told('locate');
    if (locate) place(mock, { '3.2.1.1': { left: 5, top: 6 } });
    else { mock.say({ type: 'ready' }); place(mock, { '3.2.1.1': { left: 5, top: 6 } }); }
    assert.deepEqual(mock.pins().map(el => [el.getAttribute('aria-label'), el.disabled === true || el.hasAttribute('disabled'), el.classList.contains('pin-lost')]),
      [['Comment 1 on Skicka in Sen', false, false], ['Comment 3, lost: Borta', false, true]], what);
    click(mock.pins()[0]);
    assert.deepEqual([mock.read(), mock.reads()], [['Comment 1 on Skicka in Sen', 'Redan sagt', '', 'Close'], null], what);
    const said = p.document.querySelector('.comment-said');
    assert.deepEqual([said.querySelector('img').getAttribute('src'), said.querySelectorAll('input, form').length, said.querySelector('.comment-close').disabled === true], [`${board.id}/a.png`, 0, false], what);
    click(said.querySelector('.comment-close'));
    assert.equal(mock.read(), null, what);
    const [part, whole, lost] = mock.items().map(el => el.querySelector('.comment-anchor'));
    click(whole);
    assert.deepEqual(mock.read(), ['Comment 2 on The whole mock', 'Allt', 'Close'], what);
    click(part);
    assert.equal(mock.read()[1], 'Redan sagt', what);
    p.escape();
    assert.equal(mock.read(), null, what);
    assert.deepEqual([lost.textContent, lost.hasAttribute('role')], ['#3 · lost: Borta', false], what);
    click(lost);
    assert.equal(mock.read(), null, what);
    if (what !== 'open') continue;
    p.toggle();
    mock.say({ type: 'click', ...LIST });
    mock.field.value = 'Under arbete';
    click(mock.pins()[0]);
    click(part);
    assert.deepEqual([mock.read(), mock.reads(), mock.field.value], [null, 'Skicka kallelser Hämta in Sen', 'Under arbete'], 'a box that holds text stays alone');
  }
});

check('a round sent from another tab keeps the number of a comment queued here live, to be read and not changed', () => {
  const board = oneMock();
  const p = open(board);
  const [mock] = p.mocks;
  queue(mock, WORD, 'Kortare');
  place(mock, { '3.2.1.1': { left: 5, top: 6 } });
  const [pin] = mock.pins();
  applySubmit(board, { action: 'send', answers: [{ id: board.blocks[1].id, status: 'answered', choice: 'Yes', note: '' }], comments: [] }, 1);
  const n = addRound(board, { blocks: [QUESTION] });
  p.es.dispatch('round', JSON.stringify(buildRoundPushPayload(board, n, 'new-round', board.blocks.filter(b => b.round === n).map(b => b.id))));
  assert.equal(mock.field.disabled, true, 'setup: the round is locked');
  assert.deepEqual([mock.pins()[0] === pin, pin.disabled === true], [true, false]);
  click(pin);
  assert.deepEqual([mock.read(), mock.reads()], [['Comment 1 on Skicka in Sen (not sent)', 'Kortare', 'Close'], null]);
});

check('an entry opens its unsent comment, one on the whole mock too, by the keyboard as well, and asks the mock to bring the part into view', () => {
  const p = open();
  const [mock] = p.mocks;
  p.document.defaultView.scrollTo = () => {};
  queue(mock, { type: 'click', ...WHOLE }, 'Allt');
  queue(mock, WORD, 'Kortare');
  p.toggle();
  const entry = i => mock.items()[i].querySelector('.comment-anchor');
  click(entry(0));
  assert.deepEqual([mock.reads(), mock.field.value], ['Changing your comment on: The whole mock', 'Allt']);
  assert.equal(mock.told('picture'), undefined, 'the whole mock is no part of it');
  mock.press('cancel');
  entry(1).dispatchEvent(new StandInEvent('keydown', { bubbles: true, key: 'Enter' }));
  assert.deepEqual([mock.reads(), mock.field.value, mock.told('picture').ref], ['Changing your comment on: Skicka in Sen', 'Kortare', '3.2.1.1']);
  mock.press('cancel');
  click(mock.items()[0].querySelector('.comment-delete'));
  assert.deepEqual([mock.reads(), p.queued().length], [null, 1], 'its x deletes it, and opens nothing');
});

check('a sent comment on one node of a mock\'s graph, or on the whole graph, leaves the rest of the graph open to comment', () => {
  const html = '<h2>Under</h2><figure aria-label="How a loan works."><pre class="mermaid">flowchart LR\n  a[Ana] --&gt; b[Bo]</pre></figure>';
  const board = hint => NUMBER_ON(createBoard({ title: 'Kit', blocks: [{ kind: 'html', html, page: 'go' }, QUESTION] }), [{ anchor: { kind: 'dom', ref: '2.1', hint }, text: 'Redan sagt' }]);
  const press = text => ({ type: 'click', ref: '2.1', tag: 'PRE', text, heading: 0, holds: -1 });
  for (const [hint, text, shut, free] of [
    ['How a loan works: Ana in Under', 'Ana', ['Ana'], ['Bo', '']],
    ['How a loan works: in Under', '', [''], ['Ana', 'Bo']],
  ]) {
    const { mocks: [mock] } = open(board(hint));
    mock.say({ type: 'ready' });
    const { sentRefs, sentNodes } = mock.told('mode');
    assert.deepEqual([sentRefs, sentNodes], [[], [{ ref: '2.1', text }]], hint);
    for (const node of shut) { mock.say(press(node)); assert.equal(mock.reads(), null, `${hint}: ${node || 'the whole'}`); }
    for (const node of free) {
      mock.say(press(node));
      assert.equal(mock.reads(), `How a loan works${node && `: ${node}`} in Under`, hint);
      mock.press('cancel');
    }
  }
  const { mocks: [mock] } = open(board('How a loan works: in Under'));
  mock.say(press('Ana'));
  mock.press('bigger');
  assert.equal(mock.asks().at(-1).ref, '2.1', 'and Bigger part steps past a whole graph whose comment is sent');
});

check('a box kept by an earlier version comes back on its part, and Bigger part still ends at the part first clicked', () => {
  const graphed = '<h2>Under</h2><figure aria-label="How a loan works."><pre class="mermaid">flowchart LR\n  a[Ana] --&gt; b[Bo]</pre></figure>';
  const whole = { kind: 'dom', ref: '2.1', hint: 'How a loan works: in Under', part: 'How a loan works in Under' };
  const node = { kind: 'dom', ref: '2.1', hint: 'How a loan works: Ana in Under', part: '', sha: 'abc', domRef: '', time: null, editing: null };
  const rows = [
    ['one that named no section', MOCK, { kind: 'dom', ref: '3.2.1.1', hint: 'Skicka', domRef: '', time: null, editing: null }, ['Skicka'], { kind: 'dom', ref: '3.2.1.1', hint: 'Skicka' }],
    ['the one before, on a part', MOCK, { kind: 'dom', ref: '3.2', hint: 'Skicka kallelserHämta in Sen', part: 'Skicka kallelser Hämta in Sen', sha: 'abc', domRef: '', time: null, editing: null },
      ['Skicka kallelser Hämta in Sen'], { kind: 'dom', ref: '3.2', hint: 'Skicka kallelserHämta in Sen', part: 'Skicka kallelser Hämta in Sen', sha: 'abc' }],
    ['the one before, stepped out to the whole', MOCK, { kind: 'block', ref: '', hint: '', part: '', sha: '', domRef: '', time: null, editing: null, first: { kind: 'dom', ref: '3.2.1.1', hint: 'Skicka in Sen', sha: 'abc', editing: null } },
      ['The whole mock', 'Skicka in Sen'], { kind: 'dom', ref: '3.2.1.1', hint: 'Skicka in Sen', sha: 'abc' }],
    ['the one before, on a graph\'s node', graphed, { ...node, node: 'Ana', graph: whole, inset: { x: 0, y: 0, width: 1, height: 1 } }, ['How a loan works: Ana in Under', 'How a loan works in Under'], { ...whole, sha: 'abc' }],
  ];
  for (const [what, html, v, names, anchor] of rows) {
    const storage = new StandInLocalStorage();
    const board = createBoard({ title: 'Kept', blocks: [{ kind: 'html', html, ...(html === graphed ? { page: 'go' } : {}) }, QUESTION] });
    const { mocks: [mock] } = open(board, { storage });
    mock.say({ type: 'click', ...WHOLE });
    mock.field.value = 'Kortare';
    mock.field.dispatchEvent(new StandInEvent('input'));
    const kept = kind => [...storage.map.keys()].filter(k => k.includes(`:${kind}:`)).map(k => [k, JSON.parse(storage.getItem(k))])[0];
    const [key, field] = kept('form');
    storage.setItem(key, JSON.stringify({ ...field, v: { ...v, text: 'Kortare' } }));
    const { mocks: [back] } = open(board, { storage });
    const read = [back.reads()];
    if (names.length > 1) { back.press('bigger'); read.push(back.reads()); }
    assert.deepEqual([read, back.field.value], [names, 'Kortare'], what);
    back.add();
    assert.deepEqual(kept('comment')[1].v.anchor, anchor, what);
  }
});

finish('comment-box');
