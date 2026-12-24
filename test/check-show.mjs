// Show (src/show.mjs): what it walks and leaves out, its keys, and the way back. Driven on
// the real page script and the real stage script over the DOM stand-in. Sizes, the full
// screen and the exact scroll place are test/browser-check-show.mjs's, run by hand.

import assert from 'node:assert/strict';
import { createBoard, addRound, amendRound, applySubmit } from '../src/board.mjs';
import { buildRoundPushPayload } from '../src/server.mjs';
import { renderBoardPage } from '../src/render.mjs';
import { StandInEvent } from './dom-stand-in.mjs';
import { check, finish, flush, pageHarness } from './support.mjs';
import { goBlocks, landingBlocks, rowsLanding } from './fixtures/kit-pages.mjs';

const { loadBoard, loadBoardWithEventSource, enableCommentMode } = await pageHarness();

const SCREENS = {
  kind: 'strip', title: 'The screens',
  shots: ['The shelf', 'The desk', 'The door'].map(title => ({ title, after: { kind: 'html', html: `<p>${title}</p>` } })),
};
const posted = blocks => blocks.map(({ id: _id, ...block }) => block);
/** The go page with a strip before its fold and its question. */
const goPage = () => { const blocks = posted(goBlocks()); blocks.splice(3, 0, SCREENS); return blocks; };
const boardOf = (blocks, page, title = 'Lost books') => createBoard({ title, blocks: blocks.map((b, i) => (i || !page ? b : { ...b, page })) });

/** The page of `board`, its stages loaded, scrolled to `y`, with what a reader does in Show. */
function open(board, { y = 0, fullscreen = false } = {}) {
  const { document, window, location, es } = loadBoardWithEventSource(renderBoardPage(board));
  const load = () => [...document.querySelectorAll('iframe[data-kit]')].forEach(f => { if (!f.contentWindow || !f.contentDocument?.querySelector('[data-bit]')) f.loadSrcdoc(); });
  load();
  window.pageYOffset = y;
  window.scrollTo = to => { window.pageYOffset = to.top; };
  if (fullscreen) {
    const turn = el => { document.fullscreenElement = el; document.dispatchEvent(new StandInEvent('fullscreenchange')); return Promise.resolve(); };
    document.documentElement.requestFullscreen = () => turn(document.documentElement);
    document.exitFullscreen = () => turn(null);
  }
  const button = document.querySelector('button#show-open');
  const click = (el, more = {}) => el.dispatchEvent(Object.assign(new StandInEvent('click', { bubbles: true }), more));
  const press = (key, more = {}) => {
    const ev = Object.assign(new StandInEvent('keydown', { bubbles: true }), { key, ...more });
    document.activeElement.dispatchEvent(ev);
    return ev;
  };
  const names = () => [...document.querySelectorAll('.show-names button')].map(b => b.textContent);
  const now = () => document.querySelector('.show-names [aria-current]')?.textContent ?? null;
  const shown = () => document.querySelectorAll('.show-cur');
  /** The one step drawn: the bar's name, then what stands alone in the block on screen. */
  const seen = () => {
    assert.equal(shown().length, 1, 'one block is on screen');
    const frame = shown()[0].querySelector('iframe[data-kit]');
    if (!frame) return [now(), shown()[0].querySelector('.strip-at').textContent];
    const alone = frame.contentDocument.querySelectorAll('.kit-cur');
    assert.equal(alone.length, 1, 'one step stands alone in its frame');
    return [now(), alone[0].getAttribute('data-bit')];
  };
  const walk = key => { const out = []; for (let i = 0; i < 40; i++) { out.push(seen()); const was = JSON.stringify(seen()); press(key); if (JSON.stringify(seen()) === was) break; } return out; };
  const act = name => document.querySelector(`.show-foot [data-show="${name}"]`);
  return { document, window, location, es, load, button, click, press, names, now, shown, seen, walk, act, on: () => document.body.classList.contains('showing') };
}

const GO = ['The idea', 'What happens today', 'What we decided', 'What you will see', 'What it does not do', 'The screens'];
const HOOD = ['How it works', 'What we change', 'What we turned down', 'How we\'ll know'];
const both = names => names.flatMap(n => (n === 'The screens' ? ['1 of 3', '2 of 3', '3 of 3'].map(at => [n, at]) : [[n, n]]));

check('Show walks a go page\'s parts in page order, a strip\'s screens inside its own part, and back again', () => {
  const p = open(boardOf(goPage(), 'go'));
  assert.equal(p.button.hidden, false);
  p.click(p.button);
  assert.equal(p.on(), true);
  assert.deepEqual(p.names(), GO);
  assert.equal(p.act('back').disabled, true);
  assert.deepEqual(p.walk('ArrowRight'), both(GO));
  assert.equal(p.act('next').disabled, true, 'the last screen of the last part is the end');
  assert.deepEqual(p.walk('ArrowLeft'), both(GO).reverse());
  p.click(p.act('next'));
  assert.deepEqual(p.seen(), ['What happens today', 'What happens today'], 'the buttons walk as the keys do');
  p.click(p.document.querySelectorAll('.show-names button')[5]);
  assert.deepEqual(p.seen(), ['The screens', '1 of 3']);
  p.click(p.document.querySelectorAll('.strip-jump')[2]);
  assert.deepEqual([p.seen(), p.act('next').disabled], [['The screens', '3 of 3'], true]);
});

check('a strip of pictures drawn with the kit is one step too: the strip has the focus and walks its screens, and no picture is told of a step', () => {
  const pictures = { ...SCREENS, shots: SCREENS.shots.map(({ title }) => ({ title, after: { kind: 'html', html: `<figure class="shot"><p class="note">${title}</p></figure>` } })) };
  const p = open(boardOf([posted(goBlocks())[0], pictures], 'go'));
  const frames = p.document.querySelectorAll('.strip-shot iframe[data-kit]');
  assert.equal(frames.length, 3, 'the kit is in each');
  const told = [];
  for (const f of frames) f.contentWindow.addEventListener('message', ev => { if (ev.data && ev.data.type === 'show') told.push(ev.data.step); });
  p.click(p.button);
  for (let i = 0; p.now() !== 'The screens' && i < 9; i++) p.press('ArrowRight');
  const strip = p.document.querySelector('.strip-block');
  const at = () => [p.now(), strip.querySelector('.strip-at').textContent, p.document.activeElement === strip];
  assert.deepEqual(at(), ['The screens', '1 of 3', true]);
  p.press('ArrowRight');
  assert.deepEqual([at(), told], [['The screens', '2 of 3', true], []]);
});

check('Show leaves out what is between the reader and the agent, on a landing too', () => {
  const p = open(boardOf(posted(landingBlocks()), 'landing'));
  p.click(p.button);
  assert.deepEqual(p.names(), ['The result', 'What changed', 'Shown working', 'The screens']);
  p.press('t');
  const all = p.walk('ArrowRight').map(([name]) => name);
  for (const left of ['Only you can clear', 'Your steps', 'Merge the pull request?']) assert.equal(all.includes(left), false, `${left} is left out`);
  const go = open(boardOf(goPage(), 'go'));
  go.click(go.button);
  go.press('t');
  for (const left of ['The steps to done', 'Settled', 'Start the build?']) assert.equal(go.names().includes(left), false, `${left} is left out`);
});

check('Show opens the closed row and picks the tab each part sits in, a strip\'s row too, and leaves them as the reader had them', () => {
  const p = open(boardOf(posted(rowsLanding()), 'landing'));
  const bodies = () => p.document.querySelectorAll('.html-block.bare iframe[data-kit]').map(f => f.contentDocument.body);
  const stands = () => [bodies().flatMap(b => b.querySelectorAll('details.row').map(d => d.open)), bodies().flatMap(b => b.querySelectorAll('.kit-tab').map(t => t.getAttribute('aria-selected'))), p.document.querySelector('.strip-fold').open];
  const inSight = el => { for (let at = el; at; at = at.parentElement) if (at.hidden || (at.parentElement?.tagName === 'DETAILS' && !at.parentElement.open && at.tagName !== 'SUMMARY')) return false; return true; };
  const nobody = bodies().flatMap(b => b.querySelectorAll('details.row')).find(d => d.getAttribute('data-part') === 'What nobody has seen');
  nobody.open = true;
  p.click(bodies().at(-1).querySelectorAll('.kit-tab')[2]);
  const was = stands();
  p.click(p.button);
  assert.deepEqual(p.names(), ['The result', 'What changed', 'What you will see', 'What nobody has seen', 'Pictures']);
  p.press('t');
  p.click(p.document.querySelectorAll('.show-names button')[0]);
  const walked = [];
  for (let i = 0; i < 20; i++) {
    const cur = p.shown()[0];
    const alone = p.now() === 'Pictures' ? cur.querySelector('.strip-row') : cur.querySelector('iframe[data-kit]').contentDocument.querySelector('.kit-cur');
    if (walked.at(-1) !== p.now()) walked.push(p.now());
    assert.equal(inSight(alone), true, `${p.now()} is on the screen`);
    if (p.act('next').disabled) break;
    p.press('ArrowRight');
  }
  assert.deepEqual(walked, ['The result', 'What changed', 'What you will see', 'What nobody has seen', 'Pictures', 'How it works', 'What we change', 'The pull request', 'The way back']);
  p.press('Escape');
  assert.deepEqual(stands(), was);
});

check('T adds the parts under the hood and lands on the first, and takes them out and goes back', () => {
  const p = open(boardOf(goPage(), 'go'));
  p.click(p.button);
  p.press('ArrowRight');
  p.press('T', { shiftKey: true });
  assert.deepEqual(p.names(), [...GO.slice(0, 5), ...HOOD, 'The screens']);
  assert.deepEqual([p.now(), p.act('hood').getAttribute('aria-pressed')], ['How it works', 'true']);
  p.press('ArrowRight');
  assert.deepEqual(p.seen(), ['What we change', 'What we change']);
  p.press('t');
  assert.deepEqual([p.names(), p.now()], [GO, 'What happens today'], 'back where it stood');
  p.click(p.act('hood'));
  p.press('ArrowLeft');
  p.click(p.act('hood'));
  assert.deepEqual([p.now(), p.act('hood').getAttribute('aria-pressed')], ['What it does not do', 'false'], 'a part that stays is stayed on');
  const flat = open(boardOf([posted(goBlocks())[0], SCREENS], 'go'));
  flat.click(flat.button);
  assert.equal(flat.act('hood').hidden, true, 'nothing under the hood, no button for it');
  flat.press('t');
  assert.deepEqual(flat.names(), GO);
});

check('Escape and Leave put the page back: its place, its frames, its strip, the focus on the Show button and comment mode', () => {
  for (const out of [p => p.press('Escape'), p => p.click(p.act('leave'))]) {
    const p = open(boardOf(goPage(), 'go'), { y: 1234 });
    enableCommentMode(p.document);
    p.click(p.document.querySelectorAll('.strip-jump')[1]);
    p.click(p.button);
    assert.equal(p.document.body.classList.contains('comment-mode'), false, 'nothing is commented on in Show');
    p.walk('ArrowRight');
    p.window.pageYOffset = 0;
    out(p);
    assert.deepEqual([p.on(), p.shown().length, p.document.querySelectorAll('.show-bars').length], [false, 0, 0]);
    assert.equal(p.window.pageYOffset, 1234);
    assert.equal(p.document.activeElement, p.button);
    assert.equal(p.document.querySelector('.strip-at').textContent, '2 of 3', 'the strip is on the screen it was on');
    assert.equal(p.document.body.classList.contains('comment-mode'), true);
    for (const f of p.document.querySelectorAll('iframe[data-kit]')) assert.equal(f.contentDocument.documentElement.hasAttribute('data-kit-show'), false);
  }
});

check('the keys work with the focus in a frame, where a step puts it, and the page under Show takes none', () => {
  const board = boardOf(goPage(), 'go');
  applySubmit(board, { action: 'send', answers: [], comments: [] }, 1);
  addRound(board, { title: 'Again', blocks: goPage().map((b, i) => (i ? b : { ...b, page: 'go' })) });
  const p = open(board);
  p.click(p.button);
  const frame = () => p.shown()[0].querySelector('iframe[data-kit]');
  assert.equal(p.document.activeElement, frame());
  const inFrame = key => frame().contentDocument.body.dispatchEvent(Object.assign(new StandInEvent('keydown', { bubbles: true }), { key }));
  inFrame('ArrowRight');
  assert.equal(p.now(), 'What happens today');
  inFrame('t');
  assert.deepEqual([p.now(), p.document.activeElement === frame()], ['How it works', true]);
  p.document.activeElement = null;
  assert.equal(p.press('ArrowLeft').defaultPrevented, true);
  assert.deepEqual([p.now(), p.document.querySelector('.round-current').getAttribute('data-round')], ['What it does not do', '2']);
  p.press('Enter', { metaKey: true });
  assert.equal(p.document.querySelector('#send-status').textContent, '', 'the send chord sends nothing');
  p.press('ArrowRight', { metaKey: true });
  assert.equal(p.now(), 'What it does not do', 'a chord is the browser\'s');
  p.document.activeElement = frame();
  inFrame('Escape');
  assert.equal(p.on(), false);
  assert.equal(p.press('ArrowLeft').defaultPrevented, false, 'and the page has its keys back');
});

check('Show asks for the full screen, and leaving that by the browser\'s own way leaves Show', () => {
  const p = open(boardOf(goPage(), 'go'), { y: 700, fullscreen: true });
  p.click(p.button);
  assert.equal(p.document.fullscreenElement, p.document.documentElement);
  p.window.pageYOffset = 0;
  p.document.exitFullscreen();
  assert.deepEqual([p.on(), p.window.pageYOffset], [false, 700]);
  p.click(p.button);
  p.press('Escape');
  assert.deepEqual([p.on(), p.document.fullscreenElement], [false, null], 'and leaving Show leaves it');
});

await check('Show stands over the window where the browser refuses the full screen, now or a moment later', async () => {
  for (const refuse of [() => { throw new TypeError('Permissions check failed'); }, () => Promise.reject(new TypeError('fullscreen error'))]) {
    const p = open(boardOf(goPage(), 'go'), { y: 700 });
    p.document.documentElement.requestFullscreen = refuse;
    p.click(p.button);
    await flush(1);
    assert.deepEqual([p.on(), p.seen()], [true, ['The idea', 'The idea']]);
    p.press('ArrowRight');
    assert.equal(p.now(), 'What happens today');
    p.window.pageYOffset = 0;
    p.press('Escape');
    assert.deepEqual([p.on(), p.window.pageYOffset], [false, 700]);
  }
});

check('an amend and a new round arriving leave Show open on its part, and a fresh stage is told its step', () => {
  const board = boardOf(goPage(), 'go');
  const p = open(board, { y: 40 });
  p.click(p.button);
  p.press('ArrowRight');
  p.press('ArrowRight');
  const story = board.blocks[0];
  const push = (round, mode, ids) => p.es.dispatch('round', JSON.stringify(buildRoundPushPayload(board, round, mode, ids)));
  const html = story.html.replace('data-bit="The idea"', 'data-bit="The thought"')
    .replace('</header>', '</header><section class="part"><div data-bit="One more"><h2>One more</h2></div></section>');
  p.document.activeElement = null; // as a browser leaves it when the focused frame goes
  push(1, 'amend', amendRound(board, { blocks: [{ id: story.id, kind: 'html', title: story.title, html }] }).blockIds);
  p.load();
  p.document.querySelectorAll('iframe[data-kit]').forEach(f => p.window.dispatchEvent({ type: 'message', data: { cb: 'cb-stage', type: 'ready' }, origin: 'null', source: f.contentWindow }));
  assert.deepEqual(p.names().slice(0, 4), ['The thought', 'One more', 'What happens today', 'What we decided']);
  assert.deepEqual(p.seen(), ['What we decided', 'What we decided']);
  assert.equal(p.document.activeElement, p.shown()[0].querySelector('iframe[data-kit]'), 'the new frame has the focus the old one had');
  applySubmit(board, { action: 'send', answers: [], comments: [] }, 1);
  addRound(board, { title: 'Next', blocks: [{ kind: 'question', widget: 'single', prompt: 'And now?', options: [{ label: 'A' }, { label: 'B' }] }] });
  push(2, 'new-round', board.blocks.filter(b => b.round === 2).map(b => b.id));
  assert.deepEqual([p.on(), p.now(), p.document.querySelector('.round-current').getAttribute('data-round')], [true, 'What we decided', '1']);
  p.press('Escape');
  assert.equal(p.window.pageYOffset, 40);
  assert.equal(p.button.hidden, false, 'a sent page has Show');
  p.location.hash = '#round:2';
  p.window.dispatchEvent(new StandInEvent('hashchange'));
  assert.equal(p.button.hidden, true, 'a round of questions has none');
});

check('an amend that names the page the other one leaves Show open, and the page is read again once it closes', () => {
  const board = boardOf(goPage(), 'go');
  const p = open(board);
  let reads = 0;
  p.location.reload = () => { reads++; };
  p.click(p.button);
  const { id, html, title } = board.blocks[0];
  p.document.activeElement = null; // as a browser leaves it when the focused frame goes
  p.es.dispatch('round', JSON.stringify(buildRoundPushPayload(board, 1, 'amend', amendRound(board, { blocks: [{ id, kind: 'html', title, html, page: 'landing' }] }).blockIds)));
  assert.deepEqual([p.on(), p.now(), reads], [true, 'The idea', 0]);
  p.press('Escape');
  assert.deepEqual([p.on(), reads], [false, 1]);
});

check('a round read as a go page only from its title has no Show', () => {
  const p = open(boardOf(goPage(), null, 'Lost books: ready to build'));
  assert.equal(p.button.hidden, true);
  p.click(p.button);
  assert.equal(p.on(), false);
});

check('a page opened from disk has Show, its button live among the disabled ones', () => {
  const document = loadBoard(renderBoardPage(boardOf(goPage(), 'go')), { protocol: 'file:' });
  document.querySelectorAll('iframe[data-kit]').forEach(f => f.loadSrcdoc());
  const button = document.querySelector('button#show-open');
  assert.deepEqual([button.hidden, button.disabled], [false, false]);
  button.dispatchEvent(new StandInEvent('click', { bubbles: true }));
  assert.equal(document.querySelectorAll('.show-names button').length, GO.length);
});

finish('show');
