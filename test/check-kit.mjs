// The page kit (src/kit.mjs) and a named round drawn as one page. What a browser alone
// can answer (graphs, widths, the clipboard) is test/browser-check-kit.mjs, run by hand.

import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createBoard, addRound, amendRound, applySubmit, resolveComments } from '../src/board.mjs';
import { buildRoundPushPayload } from '../src/server.mjs';
import {
  boardForClient, buildStageSrcdoc, renderBoardPage, renderRoundSection, renderStageFrames, groupCommentsByBlock, stageAgentScript, STAGE_MARGIN_RESET,
} from '../src/render.mjs';
import { kitStyle, STAGE_KEYS } from '../src/kit.mjs';
import { buildSteps, resolveDomAnchor, stepsToPath, extractHint } from '../src/anchor.mjs';
import { parseHTML, StandInEvent } from './dom-stand-in.mjs';
import { check, finish, pageHarness } from './support.mjs';
import { goBlocks, landingBlocks, pictureStrip, rowsLanding, COMMAND } from './fixtures/kit-pages.mjs';

const { loadBoard, loadBoardWithEventSource, enableCommentMode, withFetchCapture, click, computed } = await pageHarness();
const posted = blocks => blocks.map(({ id: _id, ...block }) => block);
const PICTURE = '<p>A picture of the shelf</p>';

/** A board whose only round holds `blocks` and, with `page`, is named it. */
function boardOf(blocks, page, title = 'Lost books') {
  const [first, ...rest] = posted(blocks);
  return createBoard({ title, blocks: [page ? { ...first, page } : first, ...rest] });
}
const sectionOf = (board, n = 1) => renderRoundSection(board, n, groupCommentsByBlock([]));
const parsed = html => parseHTML(`<!doctype html><html><body>${html}</body></html>`);
const srcdocs = root => [...root.querySelectorAll('iframe.html-stage')].map(f => f.getAttribute('srcdoc'));
const strip = { kind: 'strip', title: 'The screens', shots: [{ title: 'The shelf', after: { kind: 'html', html: PICTURE }, before: { kind: 'html', html: PICTURE } }] };
const asks = {
  kind: 'question', widget: 'single', prompt: 'Which shelf?', options: [{ label: 'The first' }, { label: 'The second' }],
  context: [{ kind: 'html', html: PICTURE }],
};

for (const [page, blocks] of [['go', [...goBlocks(), strip]], ['landing', [...landingBlocks(), strip]]]) {
  check(`a round named ${page} is drawn as one page: no card, no frame, no fold`, () => {
    const document = parsed(sectionOf(boardOf(blocks, page)));
    const round = document.querySelector('.round');
    assert.equal(round.classList.contains('round-named'), true, 'the round is marked named');
    assert.equal(round.getAttribute('data-page'), page);
    const top = [...round.children].filter(el => el.classList.contains('block'));
    assert.equal(top.length, blocks.length);
    assert.deepEqual(top.filter(el => !el.classList.contains('bare')).map(el => el.getAttribute('data-block-kind')), [], 'no card: every block is bare');
    const stages = top.filter(el => el.getAttribute('data-block-kind') === 'html');
    for (const stage of stages) {
      assert.equal(stage.querySelectorAll('.card-head, .pull-out').length, 0, 'no card head and no Pull-out on a stage');
      assert.equal(stage.querySelector('iframe').hasAttribute('data-kit'), true, 'its frame is the kit\'s, which draws none');
    }
    assert.equal(round.querySelectorAll('.stage-fold, .fold-toggle, .foldable, .folded').length, 0, 'no fold');
  });
}

check('a round only read as a go page from its title keeps, byte for byte, the markup any other title gets, and says what it reads as', () => {
  const blocks = [...goBlocks().filter(b => b.kind !== 'question'), strip];
  const name = 'Lost books: ready to build';
  const board = boardOf(blocks, null, name);
  const read = sectionOf(board);
  board.rounds[0].title = 'Lost books, a plan';
  assert.equal(read.replaceAll(name, 'Lost books, a plan').replace(' data-read="go"', ''), sectionOf(board));
  assert.equal(parsed(read).querySelector('.round').getAttribute('data-read'), 'go');
  const stages = srcdocs(parsed(read));
  assert.equal(stages[0], STAGE_MARGIN_RESET + blocks[0].html + stageAgentScript(), 'its stages carry the agent script alone');
  assert.equal(parsed(read).querySelectorAll('.bare, .round-named, [data-kit], [data-page]').length, 0);
});

check('the kit is in the top-level stages of a named round and in its strip\'s pictures drawn with it, in that page\'s colour, and in no other stage', () => {
  const board = boardOf([{ kind: 'html', html: '<p>The page</p>' }, strip, asks], 'go');
  applySubmit(board, { action: 'send', answers: [], comments: [] }, 1);
  addRound(board, { title: 'Later', blocks: [{ kind: 'html', html: '<p>The page</p>' }, asks] });
  const kitted = n => srcdocs(parsed(sectionOf(board, n))).map(s => s.includes(kitStyle('go')));
  assert.deepEqual(kitted(1), [true, false, false, false], 'the page itself, no screen that is no picture of the kit\'s, nor a question\'s');
  assert.deepEqual(kitted(2), [false, false]);
  const shots = pictureStrip();
  const pictures = page => parsed(sectionOf(boardOf([{ kind: 'html', html: '<p>The page</p>' }, shots], page)));
  assert.deepEqual([...pictures('landing').querySelectorAll('.strip-shot iframe')].map(f => [f.hasAttribute('data-kit') && f.getAttribute('title'), f.getAttribute('srcdoc').includes(kitStyle('landing'))]),
    [['The shelf', true], ['The shelf, before', true], [false, false]], 'a screen that draws itself keeps its own look');
  assert.deepEqual(srcdocs(pictures(null)).filter(s => s.includes('<style data-kit>')), [], 'and a round with no name gives none');
  board.rounds[0].page = 'landing';
  assert.equal(srcdocs(parsed(sectionOf(board, 1)))[0].includes(kitStyle('landing')), true);
  assert.notEqual(kitStyle('go'), kitStyle('landing'));
});

check('a fill answers the same html with the kit or without it, by the name its frame carries', () => {
  const board = boardOf([{ kind: 'html', html: '<p>The page</p>' }, asks], 'go');
  const named = parsed(sectionOf(board)).querySelector('iframe').getAttribute('data-sha');
  const bare = board.blocks[0].sha;
  assert.notEqual(named, bare);
  const fill = names => [...parsed(renderStageFrames(board.blocks, new Set(names))).querySelectorAll('iframe')]
    .map(f => [f.getAttribute('data-sha'), f.getAttribute('srcdoc').includes(kitStyle('go'))]);
  assert.deepEqual(fill([named]), [[named, true]]);
  assert.deepEqual(fill([bare]), [[bare, false]]);
});

check('a named page says its ids, its round and Download round in the corner menu alone; another round of its board says them in its header and over its blocks', () => {
  const board = boardOf([{ kind: 'html', html: '<p>The page</p>' }, { kind: 'markdown', text: 'x' }], 'go');
  addRound(board, { title: 'Later', blocks: [{ kind: 'markdown', text: 'y' }] });
  const document = loadBoard(renderBoardPage(board));
  const drawn = sel => document.querySelectorAll(sel).filter(el => {
    for (let at = el; at; at = at.parentElement) if (computed(at, 'display') === 'none') return false;
    return true;
  });
  const said = () => ({ ids: drawn('.board-head .meta').length, over: drawn('.round .round-label').map(el => el.textContent), downloads: drawn('.round .round-download').length, more: drawn('.corner-more').length });
  assert.deepEqual(said(), { ids: 1, over: ['Round 2 · Later'], downloads: 1, more: 0 });
  click(document.querySelector('.outline-nav a[data-round="1"]'));
  assert.deepEqual(said(), { ids: 0, over: [], downloads: 0, more: 1 });
  const line = document.querySelector('.corner-menu .corner-round');
  assert.deepEqual([line.querySelector('.head-round-label').textContent, computed(line, 'display')], ['Round 1 · Lost books', 'block']);
  assert.deepEqual(document.querySelectorAll('.corner-menu .corner-item').filter(el => !el.hasAttribute('data-proxy')).map(el => el.querySelector('.corner-item-label')?.textContent ?? el.textContent.trim()), ['Download round', 'Board', 'Thread']);
});

check('a named round of one stage is still a page of blocks, not a full-window page board', () => {
  const one = [{ kind: 'html', html: '<p>The page</p>' }];
  assert.equal(renderBoardPage(boardOf(one, null)).includes('<body class="page-board'), true, 'setup: unnamed, it is a page board');
  const document = loadBoard(renderBoardPage(boardOf(one, 'go')));
  assert.equal(document.body.classList.contains('page-board'), false);
  assert.equal(document.querySelectorAll('.page-comments').length, 0);
});

// --- a stage in a live page ---

function mount(board) {
  const document = loadBoard(renderBoardPage(board));
  const frame = document.querySelector('.html-stage');
  frame.loadSrcdoc();
  const say = data => document.defaultView.dispatchEvent({
    type: 'message', data: { cb: 'cb-stage', ...data }, origin: 'null', source: frame.contentWindow,
  });
  return { document, frame, say };
}

/** What a comment-mode click on each element of a stage's own reports, `[ref, text]`, and
 * the ref each element has in the page as sent. */
function clicksIn(html, page) {
  const { document, frame } = mount(boardOf([{ kind: 'html', html }, { kind: 'markdown', text: 'x' }], page));
  enableCommentMode(document);
  const heard = [];
  document.defaultView.addEventListener('message', ev => { if (ev.data && ev.data.type === 'click') heard.push([ev.data.ref, ev.data.text]); });
  const body = frame.contentDocument.body;
  const own = [...body.querySelectorAll('*')].filter(el => !['SCRIPT', 'STYLE'].includes(el.tagName) && !el.classList.contains('kit-copy') && !el.classList.contains('kit-lines') && !el.closest('.kit-tabs'));
  own.forEach(el => el.dispatchEvent(new StandInEvent('click', { bubbles: true })));
  // Where the stage says each of those refs stands: the element it found, by its place in 'own'.
  own.forEach((el, i) => { el.getBoundingClientRect = () => ({ left: i, top: 0 }); });
  const found = [];
  document.defaultView.addEventListener('message', ev => { if (ev.data && ev.data.type === 'positions' && ev.data.requestId === 'here') found.push(...Object.values(ev.data.positions).map(p => p?.left)); });
  // One at a time, each opened first: in a closed row or a tab not picked it stands elsewhere.
  for (const [ref] of heard.slice()) {
    frame.contentWindow.postMessage({ cb: 'cb-stage', type: 'picture', ref, ring: false }, '*');
    frame.contentWindow.postMessage({ cb: 'cb-stage', type: 'locate', requestId: 'here', refs: [ref] }, '*');
  }
  return { heard, body, own, found };
}

check('a comment\'s path and words are the same with the kit and without it, and hold against the stored html; a press on a row\'s heading, which opens it, is no comment, and one on a difference\'s heading is', () => {
  const html = `<h1>Top</h1><section><p>Before</p><pre>${COMMAND}</pre><p>After</p></section><div><pre><code>two</code><ins>three</ins></pre></div><p>Last</p>
    <details class="row"><summary>More <small>2</small></summary><div class="tabs"><section data-tab="One"><p>First</p><pre>${COMMAND}</pre></section><section data-tab="Two"><div class="tabs"><p>Loose</p><section data-tab="In"><p>Deep</p></section><section data-tab="Out"><b>Deeper</b></section></div></section></div></details><div class="diffs"><details><summary>A difference</summary><p>Why</p></details></div>`;
  const plain = clicksIn(html, null);
  const kitted = clicksIn(html, 'go');
  assert.equal(kitted.body.querySelectorAll('.kit-copy').length, 3, 'setup: the kit added its buttons');
  assert.equal(kitted.body.querySelectorAll('.kit-tabs').length, 2, 'setup: and its tabs');
  assert.equal(plain.heard.length, plain.own.length, 'setup: every element answered');
  const rowHeading = ref => ['5.1', '5.1.1'].includes(ref);
  assert.deepEqual(kitted.heard, plain.heard.filter(([ref]) => !rowHeading(ref)));
  assert.ok(kitted.heard.some(([, text]) => text === 'A difference'));
  assert.deepEqual(kitted.found, plain.own.map((_el, i) => i).filter(i => !rowHeading(plain.heard[i][0])), 'and each path leads back to its element');
  kitted.body.querySelector('.kit-copy').dispatchEvent(new StandInEvent('click', { bubbles: true }));
  assert.equal(kitted.heard.length, plain.heard.length - 2, 'a press on a copy button is no comment');
  const pressed = el => { const ev = new StandInEvent('click', { bubbles: true }); el.dispatchEvent(ev); return ev.defaultPrevented; };
  const second = kitted.body.querySelectorAll('.kit-tab')[1];
  assert.deepEqual([pressed(second), second.getAttribute('aria-selected')], [false, 'true'], 'a tab turns');
  assert.equal(kitted.heard.length, plain.heard.length - 2, 'and is no comment');
  assert.deepEqual([pressed(kitted.body.querySelector('.row summary')), pressed(kitted.body.querySelector('.diffs summary'))], [false, true], 'a row opens by its heading, and nothing else does');
  assert.equal(kitted.heard.pop()[1], 'A difference');
  kitted.body.querySelector('.kit-lines').dispatchEvent(new StandInEvent('click', { bubbles: true }));
  assert.deepEqual(kitted.heard.pop(), plain.heard.find(([ref]) => ref === '2.2'), 'one on the box the kit puts round the lines is on the code block');
  for (const [ref, text] of kitted.heard) assert.equal(resolveDomAnchor(html, ref, extractHint(text)), true, `${ref} resolves`);
  const pre = kitted.body.querySelector('pre');
  assert.equal(stepsToPath(buildSteps(kitted.body, pre)), '2.2');
});

const HOOD = '<details class="row hood" data-part="Under the hood"><summary>Under the hood</summary><div class="tabs"><section data-tab="How it flows"><p>One</p></section><section data-tab="What changes"><p>Two</p></section><section data-tab="The way back"><p>Three</p></section></div></details>';
const EXAMPLES = '<details class="row" data-part="Examples"><summary>Examples</summary><p>Four</p></details>';

check('the kit draws a tab per data-tab over one panel at a time, tied by role, turned by a press and by the arrow keys, which then reach nothing else', () => {
  const { document, frame } = mount(boardOf([{ kind: 'html', html: HOOD }, { kind: 'markdown', text: 'x' }], 'landing'));
  const keys = [];
  document.defaultView.addEventListener('message', ev => { if (ev.data && ev.data.type === 'key') keys.push(ev.data.key); });
  const inside = frame.contentDocument, body = inside.body;
  const tabs = body.querySelectorAll('[role="tablist"] [role="tab"]');
  const panels = body.querySelectorAll('[role="tabpanel"]');
  assert.deepEqual([tabs.map(t => t.textContent), body.querySelector('.kit-tabs').getAttribute('aria-label')], [['How it flows', 'What changes', 'The way back'], 'Under the hood']);
  assert.deepEqual(panels.map(p => p.getAttribute('data-tab')), ['How it flows', 'What changes', 'The way back']);
  assert.deepEqual(tabs.map(t => t.getAttribute('aria-controls')), panels.map(p => p.id));
  assert.deepEqual(panels.map(p => p.getAttribute('aria-labelledby')), tabs.map(t => t.id));
  const at = () => [tabs.map(t => [t.getAttribute('aria-selected'), t.getAttribute('tabindex')].join()).indexOf('true,0'), tabs.filter(t => t.getAttribute('tabindex') === '0').length, panels.map(p => !p.hidden).indexOf(true), panels.filter(p => !p.hidden).length];
  assert.deepEqual(at(), [0, 1, 0, 1]);
  click(tabs[1]);
  assert.deepEqual(at(), [1, 1, 1, 1]);
  for (const [key, want] of [['ArrowRight', 2], ['ArrowRight', 0], ['ArrowLeft', 2], ['Home', 0], ['End', 2]]) {
    tabs.find(t => t.getAttribute('tabindex') === '0').dispatchEvent(Object.assign(new StandInEvent('keydown', { bubbles: true }), { key }));
    assert.deepEqual([at(), inside.activeElement], [[want, 1, want, 1], tabs[want]], key);
  }
  assert.deepEqual(keys, [], 'the board hears none of them');
});

check('a comment in a closed row stands on the row, one in a tab not picked on that tab, and each where it is once it shows, its pin moved as a tab turns', () => {
  const board = boardOf([{ kind: 'html', html: HOOD + EXAMPLES }, { kind: 'markdown', text: 'x' }], 'landing');
  applySubmit(board, { action: 'send', answers: [], comments: [{ blockId: board.blocks[0].id, anchor: { kind: 'dom', ref: '1.2.2.1' }, text: 'why?' }] }, 1);
  const { document, frame } = mount(board);
  const body = frame.contentDocument.body;
  const [hood, examples] = body.querySelectorAll('details');
  body.querySelectorAll('summary, .kit-tab, p').forEach((el, i) => { el.getBoundingClientRect = () => ({ left: i, top: 0 }); });
  const names = body.querySelectorAll('summary, .kit-tab, p').map(el => el.textContent);
  let said = null;
  document.defaultView.addEventListener('message', ev => { if (ev.data && ev.data.type === 'positions') said = ev.data.positions; });
  const standsOn = ref => { frame.contentWindow.postMessage({ cb: 'cb-stage', type: 'locate', requestId: 'here', refs: [ref] }, '*'); return names[said[ref].left]; };
  assert.deepEqual([standsOn('1.2.2.1'), standsOn('2.2')], ['Under the hood', 'Examples']);
  hood.open = examples.open = true;
  assert.deepEqual([standsOn('1.2.2.1'), standsOn('2.2')], ['What changes', 'Four']);
  said = null;
  click(body.querySelectorAll('.kit-tab')[1]);
  assert.equal(names[said['1.2.2.1'].left], 'Two');
});

const MERGE = { kind: 'question', widget: 'single', action: 'merge', prompt: 'Merge?', options: [{ label: 'Merge' }, { label: 'Hold' }] };
check('a landing\'s strip after its merge question is a closed row naming how many screens it has; one before it, and one of any other round, is drawn as it was', () => {
  const page = { kind: 'html', html: '<p>The page</p>' };
  const drawn = (blocks, name) => parsed(sectionOf(boardOf(blocks, name))).querySelector('.strip-block');
  const row = drawn([page, MERGE, strip], 'landing').querySelector('details');
  assert.deepEqual([row.className, row.open, row.querySelector('.strip-fold-title').textContent, row.querySelector('summary small').textContent], ['strip-fold', false, 'The screens', '1 screen']);
  assert.equal(row.querySelectorAll('.strip-bar, .strip-row').length, 2, 'all of the strip is in it');
  for (const [blocks, name, why] of [[[page, strip, MERGE], 'landing', 'before it'], [[page, asks, strip], 'landing', 'after a question that is no merge'], [[page, MERGE, strip], 'go', 'on a go page'], [[page, MERGE, strip], null, 'in a round with no name']]) {
    assert.deepEqual(drawn(blocks, name).children.map(el => el.className), ['card-head', 'strip-bar', 'strip-row'], why);
  }
});

check('a strip\'s row the reader opened stays open through a push that redraws it, and its screens move by the arrow keys only while it is', () => {
  const board = boardOf(rowsLanding(), 'landing');
  const { document, es } = loadBoardWithEventSource(renderBoardPage(board));
  const row = () => document.querySelector('.strip-fold');
  const press = () => row().querySelector('summary').dispatchEvent(Object.assign(new StandInEvent('keydown', { bubbles: true }), { key: 'ArrowRight' }));
  const at = () => document.querySelector('.strip-at').textContent;
  press();
  assert.equal(at(), '1 of 2');
  row().open = true;
  row().dispatchEvent(new StandInEvent('toggle'));
  press();
  assert.equal(at(), '2 of 2');
  const { id, round: _round, ...was } = board.blocks.find(b => b.kind === 'strip');
  for (const shots of [was.shots, was.shots.map(s => ({ ...s, after: { kind: 'html', html: `<p>${s.title}, again</p>` } }))]) {
    const { blockIds } = amendRound(board, { blocks: [{ id, kind: 'strip', title: 'Pictures again', shots: shots.map(({ title, after, before }) => ({ title, after: { kind: 'html', html: after.html }, ...(before ? { before: { kind: 'html', html: before.html } } : {}) })) }] });
    es.dispatch('round', JSON.stringify(buildRoundPushPayload(board, 1, 'amend', blockIds)));
    assert.deepEqual([row().querySelector('.strip-fold-title').textContent, row().open], ['Pictures again', true]);
  }
});

check('a named round\'s stage takes a tall height whole, and any other still folds', () => {
  const tall = (page, ...heights) => {
    const { frame, say } = mount(boardOf([{ kind: 'html', html: '<p>x</p>' }, { kind: 'markdown', text: 'x' }], page));
    heights.forEach(height => say({ type: 'height', height, view: 320 }));
    return [frame.style.height, frame.closest('.html-block').classList.contains('stage-folded')];
  };
  assert.deepEqual(tall('go', 4000), ['4000px', false]);
  assert.deepEqual(tall(null, 4000), ['600px', true]);
});

const NAMED = '<section data-part="Top &amp; tail"><div data-bit="One"></div><div data-own><p data-bit="Two"></p></div></section><section data-part=" "></section><section data-part="Under" data-hood data-bit="Three"></section>';
const at = (...tops) => tops.map(top => ({ top, height: 40 }));

check('the positions a stage reports carry no text, and the board joins them to the names of the page it stored', () => {
  const { document, frame, say } = mount(boardOf([{ kind: 'html', html: NAMED }, { kind: 'markdown', text: 'x' }], 'go'));
  const sent = [];
  document.defaultView.addEventListener('message', ev => { if (ev.data && ev.data.type === 'parts') sent.push(ev.data); });
  const heard = [];
  document.defaultView.addEventListener('cb-stage-parts', ev => heard.push(ev.detail));
  say({ type: 'ready' });
  assert.deepEqual(Object.keys(sent[0]).sort(), ['cb', 'parts', 'steps', 'type']);
  assert.deepEqual([sent[0].parts.length, sent[0].steps.length], [2, 3]);
  for (const mark of [...sent[0].parts, ...sent[0].steps]) {
    assert.deepEqual(Object.entries(mark).map(([k, v]) => [k, typeof v]), [['top', 'number'], ['height', 'number']]);
  }
  say({ type: 'parts', parts: at(0, 90), steps: at(5, 50, 90) });
  const joined = {
    parts: [{ name: 'Top & tail', own: false, hood: false, top: 0, height: 40 }, { name: 'Under', own: false, hood: true, top: 90, height: 40 }],
    steps: [{ name: 'One', own: false, hood: false, top: 5, height: 40 }, { name: 'Two', own: true, hood: false, top: 50, height: 40 }, { name: 'Three', own: false, hood: true, top: 90, height: 40 }],
  };
  assert.deepEqual(frame.__cbStageParts, joined);
  const last = heard.at(-1);
  assert.deepEqual({ parts: last.parts, steps: last.steps }, joined);
  assert.equal(last.frame, frame);
});

check('what is read out of a stage stands beside the page\'s blocks, never in one: a tab whose script reads none, open across an update, sees no block changed and redraws nothing typed in', () => {
  const board = boardOf([{ kind: 'html', html: NAMED }, asks, strip], 'go');
  const { marks, blocks } = boardForClient(board, []);
  const [stage, question, screens] = board.blocks;
  assert.deepEqual(Object.entries(marks).map(([id, m]) => [id, m.parts.map(p => p.name)]), [[stage.id, ['Top & tail', 'Under']]], 'only a stage that names something is there');
  const bare = b => { const { html: _html, ...rest } = b; return rest; };
  assert.deepEqual(blocks, [bare(stage), { ...question, context: question.context.map(bare) }, { ...screens, shots: screens.shots.map(s => ({ ...s, after: bare(s.after), before: bare(s.before) })) }]);
});

check('a repaint that changes nothing for a stage sends it nothing, so it does not say again where its parts are', () => {
  const { document, es } = loadBoardWithEventSource(renderBoardPage(boardOf([{ kind: 'html', html: NAMED }, { kind: 'markdown', text: 'x' }], 'go')));
  const frame = document.querySelector('.html-stage');
  frame.loadSrcdoc();
  const told = [], said = [];
  frame.contentWindow.addEventListener('message', ev => { if (ev.data && ev.data.type === 'mode') told.push(ev.data.commentMode); });
  document.defaultView.addEventListener('message', ev => { if (ev.data && ev.data.type === 'parts') said.push(ev.data); });
  withFetchCapture(() => { for (let i = 0; i < 3; i++) es.dispatch('awaitExpired', JSON.stringify({ round: 1 })); });
  assert.deepEqual([told, said.length], [[], 0]);
  enableCommentMode(document);
  assert.deepEqual([told, said.length], [[true], 1], 'and a change reaches it');
});

check('a hostile "parts" message is dropped whole and leaves the last good list standing', () => {
  const { document, frame, say } = mount(boardOf([{ kind: 'html', html: NAMED }, { kind: 'markdown', text: 'x' }], 'go'));
  say({ type: 'parts', parts: at(0, 90), steps: at(5, 50, 90) });
  const good = frame.__cbStageParts;
  const heard = [];
  document.defaultView.addEventListener('cb-stage-parts', ev => heard.push(ev.detail));
  const steps = at(1, 2, 3);
  for (const [parts, sentSteps] of [
    [at(1), steps], [at(1, 2, 3), steps], [at(1, 2), at(1, 2)], [[], []], [null, steps], [at(1, 2), undefined], ['ab', steps],
    [{ length: 2, 0: at(1)[0], 1: at(1)[0] }, steps], [[null, ...at(1)], steps],
    [[{ top: NaN, height: 1 }, ...at(1)], steps], [[{ top: '0', height: 1 }, ...at(1)], steps],
    [[{ top: 0, height: -1 }, ...at(1)], steps], [at(1, 2), [...at(1, 2), { top: 0, height: Infinity }]],
  ]) say({ type: 'parts', parts, steps: sentSteps });
  assert.equal(frame.__cbStageParts, good);
  assert.deepEqual(heard, [], 'and nothing is told of a dropped one');
  say({ type: 'parts', parts: at(1, 2).map(m => ({ ...m, name: 'Merge', own: true, copy: 'text to copy' })), steps });
  assert.deepEqual(frame.__cbStageParts.parts[0], { name: 'Top & tail', own: false, hood: false, top: 1, height: 40 }, 'a name or a flag a stage sends is never read');
});

check('a comment on a kit page\'s graph reads its name and the node clicked, never its source, and holds against the stored page', () => {
  const html = '<h2>Under</h2><figure aria-label="How a loan works. The check first."><pre class="mermaid">flowchart LR\n  a[Ana] --&gt; b[Bo]</pre></figure><div><pre class="mermaid">flowchart LR\n  c --&gt; d</pre></div>';
  const blocks = [{ kind: 'html', html }, { kind: 'markdown', text: 'x' }];
  const board = boardOf(blocks, 'go');
  const { document, say } = mount(board);
  enableCommentMode(document);
  const id = board.blocks[0].id;
  const target = document.getElementById(`comment-on-${id}`);
  const labelOf = (ref, text) => { say({ type: 'click', ref, tag: 'PRE', text }); return target.textContent; };
  for (const [ref, text, label] of [
    ['2.1', 'Ana', 'How a loan works: Ana'], ['2.1', '', 'How a loan works'], ['3.1', 'c', 'Graph: c'], ['3.1', '', 'Graph'],
  ]) {
    assert.ok(labelOf(ref, text).endsWith(label), `${ref} "${text}" reads "${target.textContent}"`);
    assert.equal(resolveDomAnchor(html, ref, label), true, `${label} resolves`);
  }
  const form = document.getElementById(`comment-form-${id}`);
  const inSection = [
    ['2.1', 'Ana', 'How a loan works: Ana in Under'], ['2.1', '', 'How a loan works in Under'], ['3.1', 'c', 'Graph: c in Under'], ['3.1', '', 'Graph in Under'],
  ].map(([ref, text, name]) => {
    say({ type: 'click', ref, tag: 'PRE', text, heading: 0, holds: -1 });
    assert.equal(target.textContent, `${name}`);
    return { blockId: id, anchor: { kind: 'dom', ref, hint: form.getAttribute('data-anchor-label') }, text: name };
  });
  const named = boardOf(blocks, 'go');
  applySubmit(named, { action: 'send', answers: [], comments: inSection.map(c => ({ ...c, blockId: named.blocks[0].id })) }, 1);
  assert.deepEqual(resolveComments(named, named.comments).map(c => [c.part, c.resolved]), inSection.map(c => [c.text, true]), 'a graph named with its section is found, and reads the same once sent');
  assert.equal(resolveDomAnchor(html, '2.1', 'Another graph: Ana'), false);
  applySubmit(board, { action: 'send', answers: [], comments: [{ blockId: id, anchor: { kind: 'dom', ref: '2.1', hint: 'How a loan works: Ana' }, text: 'Who is Ana?' }] }, 1);
  const sent = loadBoard(renderBoardPage(board)).querySelector('.comment-anchor');
  assert.deepEqual([sent.textContent, sent.classList.contains('comment-lost')], ['#1 · How a loan works: Ana', false], 'once sent it still stands on its graph');
  assert.equal(resolveDomAnchor(html, '1', 'How a loan works: Ana'), false, 'only a graph answers to its name');
});

check('a "key" message is taken only from the frame that holds the focus, and only for a navigation key', () => {
  const { document, frame, say } = mount(boardOf([{ kind: 'html', html: '<p>x</p>' }, { kind: 'question', widget: 'single', prompt: 'Fire?', options: [{ label: 'Fire' }] }], 'go'));
  const heard = [];
  document.defaultView.addEventListener('cb-stage-key', ev => heard.push(ev.detail.key));
  STAGE_KEYS.forEach(key => say({ type: 'key', key }));
  assert.deepEqual(heard, [], 'a frame the reader is not in has pressed no key');
  document.activeElement = frame;
  for (const key of ['Enter', ' ', 'a', 'T', '', null, 7, ['Escape'], { toString: () => 'Escape' }, 'constructor']) say({ type: 'key', key });
  assert.deepEqual(heard, []);
  STAGE_KEYS.forEach(key => say({ type: 'key', key }));
  assert.deepEqual(heard, ['ArrowLeft', 'ArrowRight', 'ArrowUp', 'ArrowDown', 'Escape', 't']);
  assert.equal(document.querySelectorAll('.card-choice.selected').length, 0, 'and none of them picks');
});

check('a key pressed in a stage is reported, but not from a field, with a modifier, or once the page took it', () => {
  const { document, frame } = mount(boardOf([{ kind: 'html', html: '<p>x</p><input><button>b</button>' }, { kind: 'markdown', text: 'x' }], null));
  const heard = [];
  document.defaultView.addEventListener('message', ev => { if (ev.data && ev.data.type === 'key') heard.push(ev.data.key); });
  const body = frame.contentDocument.body;
  const press = (el, key, more = {}) => {
    const ev = Object.assign(new StandInEvent('keydown', { bubbles: true }), { key, ...more });
    el.dispatchEvent(ev);
  };
  press(body.querySelector('input'), 't');
  press(body.querySelector('input'), 'ArrowLeft');
  press(body.querySelector('p'), 'ArrowLeft', { metaKey: true });
  press(body.querySelector('p'), 'ArrowLeft', { shiftKey: true });
  press(body.querySelector('p'), 'x');
  assert.deepEqual(heard, []);
  press(body.querySelector('p'), 'ArrowLeft');
  press(body.querySelector('button'), 'T', { shiftKey: true });
  assert.deepEqual(heard, ['ArrowLeft', 't']);
});

check('every class the protocol\'s kit samples use is one the kit draws, and no sample carries a style but a mark\'s place, or a script', () => {
  const text = readFileSync(new URL('../PROTOCOL.md', import.meta.url), 'utf8');
  const kit = text.slice(text.indexOf('\n## The page kit\n'), text.indexOf('\n## Saved files'));
  const samples = [...kit.matchAll(/```html\n([\s\S]*?)```/g)].map(m => m[1]).join('\n');
  const classes = new Set([...samples.matchAll(/class="([^"]+)"/g)].flatMap(m => m[1].split(' ')));
  assert.ok(classes.size > 30, `the samples hold ${classes.size} classes`);
  const css = kitStyle('go');
  assert.deepEqual([...classes].filter(c => !new RegExp(`\\.${c}(?![\\w-])`).test(css)), []);
  const marks = / class="(?:box|pointer (?:right|left))" style="(?:(?:left|top|width|height):[\d.]+%;?)+"/g;
  assert.equal(samples.match(marks).length, 2, 'a mark on a picture says where it stands');
  assert.doesNotMatch(samples.replace(marks, ''), /\sstyle=|<style|<script/);
});

finish('kit');
