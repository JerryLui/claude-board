// Full size (src/full-size.mjs): which picture it opens on, the names of the others, the parts,
// what the bar offers, the keys, and where Esc comes back to, for a picture standing alone too. Driven on the real page script and
// the real stage script over the DOM stand-in. Sizes, focus after a real click and the exact
// scroll places are test/browser-check-full-size.mjs's, run by hand.

import assert from 'node:assert/strict';
import { addRound, amendRound, applySubmit, createBoard } from '../src/board.mjs';
import { buildRoundPushPayload, buildSubmittedPushPayload } from '../src/server.mjs';
import { renderBoardPage } from '../src/render.mjs';
import { StandInEvent, pressByKeyboard } from './dom-stand-in.mjs';
import { check, finish, flush, pageHarness } from './support.mjs';

const { loadBoard, loadBoardWithEventSource, click, withFetchCapture } = await pageHarness();

const mock = html => ({ kind: 'html', html });
const HEADED = '<main><h1>Rows</h1><h2>The <em>top</em></h2><h3> </h3><h2>The foot</h2></main>';
const LONG = `→ ${'A heading that says a good deal more than a name of a part has room for, '.repeat(2)}`.trim();
const MARKED = '<main><h1>Covers</h1><section data-part="The wall"><h2>A wall</h2></section><section data-part="The map"></section><section data-part="The desk"></section></main>';
const DESIGNS = {
  kind: 'question', prompt: 'Which shelf page?', widget: 'choose-between-rendered-variants',
  options: [{ label: 'Rows', block: mock(HEADED) }, { label: 'Covers', block: mock(MARKED) }, { label: 'Neither', block: null }],
  context: [{ kind: 'markdown', text: '# The cases\n\nLate.\n\n## Very late\n\nLater.\n\n## Lost\n\nGone.' }], today: { html: '<p>As it is</p>' },
};
const CALLS = {
  kind: 'question', prompt: 'Which calls?', widget: 'multi', options: [{ label: 'Short', preview: 'find(id)' }, { label: 'Photo', preview: 'https://example.com/shelf.png' }],
  context: [{ kind: 'code', text: 'shelf.block(7);' }],
};
const STRIP = { kind: 'strip', title: 'The screens', shots: [
  { title: 'The shelf', after: mock(HEADED) }, { title: 'The desk', after: mock(MARKED), before: mock('<p>The old desk</p>') }, { title: 'The door', after: mock('<p>Door</p>') }] };
const boardOf = (blocks, title = 'Shelves') => createBoard({ title, blocks });

/** The page of `board`, its mocks loaded, with what a reader does at full size. */
function open(board, opts = {}) {
  const saved = opts.protocol === 'file:' && loadBoard(renderBoardPage(board), opts);
  const { document, window, es } = saved ? { document: saved, window: saved.defaultView } : loadBoardWithEventSource(renderBoardPage(board), opts);
  const load = () => document.querySelectorAll('iframe.html-stage').forEach(f => {
    if (!f.contentDocument?.querySelector('main, p')) f.loadSrcdoc();
    window.dispatchEvent({ type: 'message', data: { cb: 'cb-stage', type: 'ready' }, origin: 'null', source: f.contentWindow });
  });
  load();
  const bar = act => document.querySelector(`.fs-bar [data-fs="${act}"]`);
  const row = sel => ({ names: document.querySelectorAll(`${sel} button`).map(b => b.textContent), at: document.querySelector(`${sel} [aria-current]`)?.textContent ?? null });
  const press = (key, more = {}) => {
    const ev = Object.assign(new StandInEvent('keydown', { bubbles: true }), { key, ...more });
    (document.activeElement || document.body).dispatchEvent(ev);
    return ev;
  };
  const question = () => document.querySelectorAll('.ask-question').find(q => q.classList.contains('is-asked'));
  const beside = () => [question().querySelector('.question-prompt').textContent, question().querySelector('.ask-tab[aria-current]').textContent];
  const inView = () => document.querySelector('.fs-on .is-shown, .fs-on .strip-shot-current');
  const frame = () => inView().querySelector('iframe');
  const inFrame = key => { const ev = Object.assign(new StandInEvent('keydown', { bubbles: true }), { key }); frame().contentDocument.body.dispatchEvent(ev); return ev; };
  return { document, window, es, load, bar, row, press, question, beside, inView, frame, inFrame,
    on: () => document.body.classList.contains('full-size'),
    names: () => row('.fs-names'), parts: () => row('.fs-parts'),
    full: name => { if (name) click(question().querySelectorAll('.ask-tab').find(t => t.textContent === name)); click(question().querySelector('.ask-full')); },
    picked: () => question().querySelectorAll('.selected').map(o => o.getAttribute('data-choice')) };
}

check('full size opens on the picture in view, with the names of the others, and left and right go round them: Esc and Back are at the same question, on the picture then in view', () => {
  const p = open(boardOf([{ kind: 'question', prompt: 'First?', widget: 'text' }, DESIGNS]));
  click(p.document.querySelectorAll('.ask-step')[1]);
  p.full('Covers');
  assert.deepEqual([p.on(), p.names()], [true, { names: ['The cases', 'Rows', 'Covers', 'Today'], at: 'Covers' }]);
  assert.equal(p.bar('back').textContent.trim(), 'Which shelf page?');
  const seen = [];
  for (const key of ['ArrowRight', 'ArrowRight', 'ArrowLeft', 'ArrowLeft', 'ArrowLeft']) { p.press(key); seen.push(p.names().at); }
  assert.deepEqual(seen, ['Today', 'The cases', 'Today', 'Covers', 'Rows']);
  p.press('Escape');
  assert.deepEqual([p.on(), p.beside(), p.document.querySelectorAll('.fs-bars, .fs-on').length], [false, ['Which shelf page?', 'Rows'], 0]);
  assert.equal(p.document.activeElement, p.question().querySelector('.ask-full'));
  p.full();
  click(p.document.querySelectorAll('.fs-names button')[3]);
  click(p.bar('back'));
  assert.deepEqual([p.on(), p.beside()], [false, ['Which shelf page?', 'Today']]);
});

check('text, code, a snippet and an image open too, each with no part, no Download, no Comment and its option to pick', () => {
  const p = open(boardOf([CALLS]));
  p.full();
  const seen = [];
  for (let i = 0; i < 3; i++) { seen.push([p.names().at, p.parts().names, p.bar('download').hidden, p.bar('comment').hidden, p.bar('pick').hidden ? null : p.bar('pick').textContent.trim()]); p.press('ArrowRight'); }
  assert.deepEqual(seen, [['Code', [], true, true, null], ['Short', [], true, true, 'Pick Short'], ['Photo', [], true, true, 'Pick Photo']]);
  assert.equal(p.press('ArrowDown').defaultPrevented, false, 'with no part to go to, down scrolls');
});

check('the list holds a mock\'s marked parts, else its headings, and a text\'s headings, named from the stored page; up and down go from one to the next and stop at the ends', () => {
  const p = open(boardOf([DESIGNS]));
  const told = [];
  p.full('Rows');
  assert.deepEqual(p.parts().names, ['Rows', 'The top', 'The foot'], 'the headings, one with no words left out');
  p.press('ArrowRight');
  assert.deepEqual(p.parts(), { names: ['The wall', 'The map', 'The desk'], at: 'The wall' });
  p.frame().contentWindow.addEventListener('message', ev => { if (ev.data.type === 'part') told.push([ev.data.of, ev.data.at]); });
  const walked = ['ArrowUp', 'ArrowDown', 'ArrowDown', 'ArrowDown', 'ArrowUp'].map(key => { p.press(key); return p.parts().at; });
  assert.deepEqual(walked, ['The wall', 'The map', 'The desk', 'The desk', 'The map']);
  assert.deepEqual(told, [['parts', 0], ['parts', 1], ['parts', 2], ['parts', 2], ['parts', 1]], 'and the mock is asked to go there');
  click(p.document.querySelectorAll('.fs-parts button')[2]);
  assert.equal(p.parts().at, 'The desk');
  p.press('ArrowRight');
  assert.deepEqual(p.parts().names, [], 'a page naming nothing has no list');
  p.press('ArrowRight');
  p.inView().scrollTo = () => {};
  assert.deepEqual(p.parts().names, ['The cases', 'Very late', 'Lost']);
  p.press('ArrowDown');
  assert.equal(p.parts().at, 'Very late');
});

check('a heading is listed as the mock has it, its signs and all, a long one as far as 120 characters', () => {
  const p = open(createBoard({ title: 'Long', blocks: [{ ...DESIGNS, options: [{ label: 'Long', block: mock(`<main><h1>${LONG}</h1><h2>Short</h2></main>`) }, { label: 'Neither', block: null }] }] }));
  p.full('Long');
  assert.deepEqual(p.parts().names, [LONG.slice(0, 120), 'Short']);
});

check('a page whose script adds a heading lists none, and its marked parts still stand', () => {
  const p = open(boardOf([DESIGNS]));
  p.full('Rows');
  const say = data => p.window.dispatchEvent({ type: 'message', data: { cb: 'cb-stage', type: 'parts', ...data }, origin: 'null', source: p.frame().contentWindow });
  const at = n => Array.from({ length: n }, (_, i) => ({ top: i * 50, height: 20 }));
  say({ parts: [], steps: [], headings: at(3) });
  assert.equal(p.parts().names.length, 3);
  say({ parts: [], steps: [], headings: [...at(2), { top: 5, height: 0 }] });
  assert.deepEqual(p.parts().names, ['Rows', 'The top'], 'one that is not drawn is left out');
  for (const headings of [at(4), undefined, [...at(2), { top: 'x', height: 1 }]]) {
    say({ parts: [], steps: [], headings });
    assert.deepEqual(p.parts().names, []);
  }
});

check('the keys work with the focus inside the mock, where opening puts it, and the mock leaves up and down to the board only at full size', () => {
  const p = open(boardOf([DESIGNS]));
  p.full('Covers');
  assert.equal(p.document.activeElement, p.frame());
  assert.equal(p.inFrame('ArrowDown').defaultPrevented, true);
  assert.equal(p.parts().at, 'The map');
  p.inFrame('ArrowLeft');
  assert.deepEqual([p.names().at, p.document.activeElement === p.frame()], ['Rows', true]);
  const rows = p.frame();
  p.inFrame('Escape');
  assert.deepEqual([p.on(), p.beside()], [false, ['Which shelf page?', 'Rows']]);
  p.document.activeElement = rows;
  const ev = Object.assign(new StandInEvent('keydown', { bubbles: true }), { key: 'ArrowDown' });
  rows.contentDocument.body.dispatchEvent(ev);
  assert.deepEqual([ev.defaultPrevented, p.on()], [false, false]);
});

check('Comment pressed from the keyboard at full size opens the box on the whole picture in view; it keeps its arrows, a chord sends nothing, and Esc does nothing while it holds text, closes it empty, and only then goes back', () => {
  const board = boardOf([DESIGNS]);
  const p = open(board);
  p.full('Rows');
  pressByKeyboard(p.bar('comment'));
  const field = p.inView().querySelector('.comment-form input[type=text]');
  assert.deepEqual([p.document.activeElement, field.closest('.comment-form').getAttribute('data-anchor-kind')], [field, 'block']);
  field.value = 'keep the search';
  p.press('ArrowRight');
  assert.equal(p.names().at, 'Rows');
  assert.equal(withFetchCapture(() => p.press('Enter', { metaKey: true })).length, 0);
  assert.equal(p.document.querySelector('#send-status').textContent, '');
  p.press('Escape');
  p.inFrame('Escape');
  const box = () => p.question().querySelector('.comment-form.open input[type=text]');
  assert.deepEqual([p.on(), box().value], [true, 'keep the search']);
  field.value = '';
  p.press('Escape');
  assert.deepEqual([p.on(), box()], [true, null]);
  p.press('Escape');
  assert.equal(p.on(), false);
});

check('Pick picks the option of the picture in view and goes back; Today and a context\'s picture have none, nor has a sent round or a saved page; it picks with Comment on', () => {
  const board = boardOf([DESIGNS]);
  const p = open(board);
  p.full('The cases');
  const offers = () => ['The cases', 'Rows', 'Covers', 'Today'].map(name => { const o = p.bar('pick').hidden ? null : p.bar('pick').textContent.trim(); assert.equal(p.names().at, name); p.press('ArrowRight'); return o; });
  assert.deepEqual(offers(), [null, 'Pick Rows', 'Pick Covers', null]);
  p.press('ArrowRight');
  click(p.bar('comment'));
  assert.deepEqual([p.bar('comment').getAttribute('aria-pressed'), p.bar('pick').disabled], ['true', false]);
  p.press('ArrowRight');
  click(p.bar('pick'));
  assert.deepEqual([p.on(), p.picked(), p.beside()], [false, ['Covers'], ['Which shelf page?', 'Covers']]);
  p.full();
  assert.equal(p.bar('pick').textContent.trim(), 'Picked Covers');

  const calls = open(boardOf([CALLS]));
  calls.full('Short');
  click(calls.bar('pick'));
  calls.full('Photo');
  click(calls.bar('pick'));
  assert.deepEqual(calls.picked(), ['Short', 'Photo'], 'a question that takes several keeps both');
  calls.full();
  assert.equal(calls.bar('pick').textContent.trim(), 'Unpick Photo');
  click(calls.bar('pick'));
  assert.deepEqual(calls.picked(), ['Short']);

  const [q] = board.blocks;
  applySubmit(board, { action: 'send', answers: [{ id: q.id, status: 'answered', choice: 'Covers', note: '' }], comments: [] }, 1);
  for (const opts of [{}, { protocol: 'file:' }]) {
    const sent = open(board, opts);
    sent.full('Covers');
    assert.deepEqual([sent.on(), sent.bar('pick').hidden, sent.bar('comment').hidden], [true, true, true]);
  }
});

check('a comment made at full size is the one beside the question: the same form, one pin, listed under the same mock', () => {
  const p = open(boardOf([DESIGNS]));
  p.full('Rows');
  const frame = p.frame();
  click(p.bar('comment'));
  p.window.dispatchEvent({ type: 'message', data: { cb: 'cb-stage', type: 'click', ref: '1.2', tag: 'H2', text: 'The top' }, origin: 'null', source: frame.contentWindow });
  const form = p.inView().querySelector('.comment-form.open');
  form.querySelector('input[type=text]').value = 'Say copies';
  form.dispatchEvent(new StandInEvent('submit'));
  assert.equal(p.inView().querySelectorAll('.comment-item').length, 1);
  p.press('Escape');
  assert.equal(p.question().querySelector('.is-shown iframe'), frame, 'the mock was never moved or loaded again');
  assert.equal(p.question().querySelector('.is-shown .comment-item').textContent.includes('Say copies'), true);
});

check('a strip opens on the screen in view and moves between its screens the same way, its before one press away; Esc is at the screen then in view', () => {
  const p = open(boardOf([STRIP, { kind: 'markdown', text: 'x' }]));
  click(p.document.querySelectorAll('.strip-jump')[1]);
  click(p.document.querySelector('.strip-shot-current .pull-out'));
  assert.deepEqual([p.names(), p.parts().names, p.bar('back').textContent.trim(), p.bar('pick').hidden], [{ names: ['The shelf', 'The desk', 'The door'], at: 'The desk' }, ['The wall', 'The map', 'The desk'], 'The screens', true]);
  click(p.bar('before'));
  assert.deepEqual([p.inView().querySelector('.strip-before').open, p.bar('before').getAttribute('aria-expanded')], [true, 'true']);
  p.press('ArrowRight');
  assert.deepEqual([p.names().at, p.bar('before').hidden], ['The door', true]);
  p.press('ArrowRight');
  assert.equal(p.names().at, 'The shelf');
  p.press('Escape');
  assert.deepEqual([p.on(), p.document.querySelector('.strip-at').textContent], [false, '1 of 3']);
});

check('an amend and a new round leave it open on its picture, with the parts the picture has now; a question that goes, or is sent elsewhere, takes away what went with it', () => {
  const board = boardOf([DESIGNS, { kind: 'question', prompt: 'Then?', widget: 'text' }]);
  const p = open(board);
  p.full('Covers');
  const push = (round, mode, ids) => p.es.dispatch('round', JSON.stringify(buildRoundPushPayload(board, round, mode, ids)));
  const [q] = board.blocks;
  p.document.activeElement = p.document.body;
  const covers = mock(MARKED.replace('<section data-part="The map"></section>', ''));
  push(1, 'amend', amendRound(board, { blocks: [{ ...DESIGNS, id: q.id, options: [DESIGNS.options[0], { label: 'Covers', block: covers }, DESIGNS.options[2]] }] }).blockIds);
  p.load();
  assert.deepEqual([p.on(), p.names().at, p.parts().names], [true, 'Covers', ['The wall', 'The desk']]);
  assert.equal(p.inFrame('ArrowDown').defaultPrevented, true, 'the new document is told it is at full size, and has the focus');
  const n = addRound(board, { title: 'Next', blocks: [{ kind: 'question', prompt: 'Next?', widget: 'text' }] });
  push(n, 'new-round', [board.blocks.at(-1).id]);
  assert.deepEqual([p.on(), p.names().at], [true, 'Covers']);
  applySubmit(board, { action: 'send', answers: [], comments: [] }, 1);
  p.es.dispatch('submitted', JSON.stringify(buildSubmittedPushPayload(board, 1)));
  assert.deepEqual([p.on(), p.bar('pick').hidden], [true, true], 'a round sent from another tab takes no pick');
});

check('an amend that leaves the question no picture closes it at that question, in comment mode too', () => {
  for (const commenting of [false, true]) {
    const board = boardOf([DESIGNS]);
    const p = open(board);
    p.full('Rows');
    if (commenting) click(p.bar('comment'));
    const { blockIds } = amendRound(board, { blocks: [{ id: board.blocks[0].id, kind: 'question', prompt: 'Which page, in words?', widget: 'text' }] });
    p.es.dispatch('round', JSON.stringify(buildRoundPushPayload(board, 1, 'amend', blockIds)));
    assert.deepEqual([p.on(), p.document.querySelectorAll('.fs-bars, .fs-on').length, p.question().querySelector('.question-prompt').textContent],
      [false, 0, 'Which page, in words?'], commenting ? 'in comment mode' : 'out of it');
  }
});

await check('a mock and a diagram standing alone open the same way, one picture with no names: a mock\'s parts, a comment, up and down, and Esc is at its Pull-out', async () => {
  const p = open(boardOf([{ kind: 'markdown', text: 'x' }, { ...mock(HEADED), title: 'The rows' }, { kind: 'mermaid', text: 'flowchart LR\n  a --> b' }]), { mermaid: { initialize() {}, async run({ nodes }) { nodes.forEach(n => { n.innerHTML = '<svg></svg>'; }); } } });
  await flush();
  const [block, graph] = [p.document.querySelector('.html-block'), p.document.querySelector('.mermaid-block')];
  const frame = block.querySelector('iframe');
  click(block.querySelector('.pull-out'));
  assert.deepEqual([p.document.querySelector('.fs-on') === block, p.document.querySelector('.fs-names').hidden, p.bar('back').textContent.trim(), p.bar('pick').hidden, p.bar('download').hidden],
    [true, true, 'Back', true, false]);
  assert.deepEqual(p.parts(), { names: ['Rows', 'The top', 'The foot'], at: 'Rows' });
  p.press('ArrowDown');
  assert.equal(p.parts().at, 'The top');
  p.press('ArrowRight');
  assert.equal(p.on(), true);
  assert.equal(p.bar('comment').hidden, false, 'it takes comments');
  click(p.bar('comment'));
  p.window.dispatchEvent({ type: 'message', data: { cb: 'cb-stage', type: 'click', ref: '1.2', tag: 'H2', text: 'The top' }, origin: 'null', source: frame.contentWindow });
  const form = block.querySelector('.comment-form.open');
  form.querySelector('input[type=text]').value = 'Say copies';
  form.dispatchEvent(new StandInEvent('submit'));
  assert.equal(block.querySelectorAll('.comment-item').length, 1);
  p.press('Escape');
  assert.deepEqual([p.on(), p.document.activeElement === block.querySelector('.pull-out'), block.querySelector('iframe') === frame, p.document.querySelectorAll('.fs-on, .fs-alone').length], [false, true, true, 0]);

  click(graph.querySelector('.pull-out'));
  assert.deepEqual([p.document.querySelector('.fs-on') === graph, p.parts().names, p.bar('comment').hidden, graph.querySelectorAll('.lens-stage').length], [true, [], false, 1]);
  p.press('Escape');
  assert.deepEqual([p.on(), graph.querySelectorAll('.lens-stage').length], [false, 0]);
});

check('a mock standing alone, amended while it is open, leaves no gap where it stood', () => {
  const board = boardOf([{ kind: 'markdown', text: 'x' }, { ...mock(HEADED), title: 'The rows' }]);
  const p = open(board);
  click(p.document.querySelector('.html-block .pull-out'));
  const holders = () => p.document.querySelector('.round-current').children.filter(el => el.tagName === 'DIV' && !el.className).length;
  assert.deepEqual([p.on(), holders()], [true, 1], 'setup: one holds its place');
  p.document.activeElement = p.document.body;
  const { blockIds } = amendRound(board, { blocks: [{ id: board.blocks[1].id, title: 'The rows', ...mock('<main><h1>Fewer rows</h1></main>') }] });
  p.es.dispatch('round', JSON.stringify(buildRoundPushPayload(board, 1, 'amend', blockIds)));
  assert.deepEqual([p.on(), holders()], [true, 1]);
  p.press('Escape');
  assert.deepEqual([p.on(), holders()], [false, 0]);
});

check('a key the mock sends moves the picture and leaves Pick dead for a moment, so it cannot change what a press under way picks; the reader\'s own key does not', () => {
  const p = open(boardOf([DESIGNS]));
  p.full('Rows');
  p.inFrame('ArrowRight');
  assert.equal(p.bar('pick').textContent.trim(), 'Pick Covers');
  click(p.bar('pick'));
  assert.deepEqual([p.on(), p.picked()], [true, []]);
  const { now } = Date;
  try {
    Date.now = () => now() + 700;
    click(p.bar('pick'));
  } finally { Date.now = now; }
  assert.deepEqual([p.on(), p.picked()], [false, ['Covers']], 'and it picks again once that has passed');
  p.full();
  p.press('ArrowLeft');
  click(p.bar('pick'));
  assert.deepEqual([p.on(), p.picked()], [false, ['Rows']]);
});

check('an amend that turns the round into a go page leaves a picture open, and the page is read again once it closes', () => {
  const board = boardOf([DESIGNS]);
  const location = { protocol: 'http:', count: 0, reload() { this.count++; } };
  const p = open(board, { location });
  p.full('Covers');
  const { blockIds } = amendRound(board, { blocks: [{ kind: 'question', prompt: 'Build it?', widget: 'single', options: [{ label: 'Fire' }, { label: 'Hold' }], action: 'fire' }] });
  p.es.dispatch('round', JSON.stringify(buildRoundPushPayload(board, 1, 'amend', blockIds)));
  assert.deepEqual([p.on(), p.names().at, location.count], [true, 'Covers', 0]);
  p.press('Escape');
  assert.deepEqual([p.on(), location.count], [false, 1]);
});

check('Esc on the way to a part puts the mock at that part at once; one the reader moved in since stays where they took it', () => {
  for (const [strays, moves] of [[false, ['smooth', 'instant']], [true, ['smooth']]]) {
    const p = open(boardOf([DESIGNS]));
    p.full('Covers');
    const doc = p.frame().contentDocument, seen = [];
    doc.documentElement.setAttribute('data-standin-scroll-height', '4000');
    doc.documentElement.setAttribute('data-standin-client-height', '800');
    doc.documentElement.scrollTo = to => seen.push(to.behavior);
    p.inFrame('ArrowDown');
    if (strays) doc.body.dispatchEvent(new StandInEvent('wheel'));
    p.inFrame('Escape');
    assert.deepEqual([p.on(), seen], [false, moves], strays ? 'moved since' : 'on the way');
  }
});

check('nothing opens or moves while Show is open', () => {
  const p = open(boardOf([{ ...mock('<header data-part="Top" data-bit="Top"><h1>Go</h1></header>'), page: 'go' }, STRIP]));
  click(p.document.querySelector('button#show-open'));
  click(p.document.querySelector('.strip-shot-current .pull-out'));
  assert.deepEqual([p.document.body.classList.contains('showing'), p.on()], [true, false]);
});

await flush();
finish('full-size', { failText: n => `${n} full-size check(s) failed` });
