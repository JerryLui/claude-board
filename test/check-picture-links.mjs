// A press on a picture's name shows that picture (src/picture-link.mjs): every kind the
// outline lists, from the board holding it and from another board of its mission, in a sent
// round, on a question page and on a saved board; what Back finds after it; and what a name
// two pictures share says. The boards are posted to a real daemon on a temporary store, and
// each page is its real markup and script, its stages' scripts included, over
// test/dom-stand-in.mjs. Where a picture stands on the screen is test/browser-check-outline.mjs's.

import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { startServer } from '../src/server.mjs';
import { SECRET_HEADER } from '../src/secret.mjs';
import { Element, StandInEvent, parseHTML } from './dom-stand-in.mjs';
import { check, pageHarness, postBoard, rawRequest, runMain, secretHome, waitFor, writeHeaders } from './support.mjs';

const { home, secret: SECRET } = secretHome('claude-board-picture-links-');
const { loadBoard, click } = await pageHarness();

const mock = (text, fields) => ({ kind: 'html', html: `<p>${text}</p>`, ...fields });
const figure = name => `<figure aria-label="${name}. And what it says."></figure>`;
const graph = title => ({ kind: 'mermaid', title, text: 'flowchart LR\n  a --> b' });
const PLAN = [
  { kind: 'markdown', text: 'The shed as it stands.' },
  { kind: 'strip', title: 'Screens', shots: ['Front', 'Back', 'Roof'].map(title => ({ title, after: mock(title), before: mock(`${title} before`) })) },
  graph('Order of work'),
  { kind: 'compare', title: 'Door', left: { label: 'Now', block: mock('a door') }, right: { label: 'After', block: mock('a wider door') } },
  { kind: 'markdown', text: 'Bought in this order. '.repeat(200) + '\n\n```mermaid\nflowchart LR\n  felt --> nails\n```' },
  { kind: 'html', html: '<p>Built in this order.</p><pre class="mermaid">flowchart LR\n  floor --&gt; walls</pre>' },
  mock('the yard', { title: 'The yard' }),
];
const GO = [
  { kind: 'html', page: 'go', html: `<section data-part="The plan">${figure('How the roof goes on')}<div>${figure('What it holds')}</div></section><details><summary>More</summary>${figure('Every nail')}</details>` },
  { kind: 'question', prompt: 'Build it?', widget: 'single', options: [{ label: 'Fire' }, { label: 'Hold' }], action: 'fire' },
];
const ASKS = [
  { kind: 'question', prompt: 'Which roof?', widget: 'choose-between-rendered-variants', options: [{ label: 'Flat', block: mock('flat') }, { label: 'Pitched', block: mock('pitched') }], today: { html: '<p>no roof</p>' } },
  { kind: 'question', prompt: 'Which paint?', widget: 'single', options: [{ label: 'Red' }, { label: 'Blue' }], context: [graph('How it dries'), { kind: 'html', title: 'Colours', html: `<p>Colours</p>${figure('The palette')}` }] },
];

/** Each picture of the board: its name, its round, and what a press on that name shows. */
const PICTURES = [
  ['Front', 1, { screen: 'Front' }],
  ['Back', 1, { screen: 'Back' }],
  ['Roof', 1, { screen: 'Roof' }],
  ['Order of work', 1, { ringed: 'Order of work' }],
  ['Door: Now', 1, { ringed: 'Now' }],
  ['Door: After', 1, { ringed: 'After' }],
  ['Graph 1', 1, { ringed: 'flowchart LR felt --> nails' }],
  ['Graph 2', 1, { ringed: 'flowchart LR floor --> walls' }],
  ['The yard', 1, { ringed: 'The yard' }],
  ['How the roof goes on', 2, { ringed: 'How the roof goes on' }],
  ['What it holds', 2, { ringed: 'What it holds' }],
  ['Every nail', 2, { ringed: 'Every nail' }],
  ['Flat', 3, { asked: 'Which roof? Flat' }],
  ['Pitched', 3, { asked: 'Which roof? Pitched' }],
  ['Today', 3, { asked: 'Which roof? Today' }],
  ['How it dries', 3, { asked: 'Which paint? How it dries' }],
  ['Colours', 3, { asked: 'Which paint? Colours' }],
  ['The palette', 3, { asked: 'Which paint? Colours', ringed: 'The palette' }],
];

let server, port;
const get = async url => {
  const r = await rawRequest(port, 'GET', url, { headers: { [SECRET_HEADER]: SECRET } });
  assert.equal(r.status, 200, `setup: GET ${url} answered ${r.status}`);
  return r.body;
};
const post = async (route, body) => {
  const r = await rawRequest(port, 'POST', route, { headers: writeHeaders(SECRET), body: JSON.stringify(body) });
  assert.equal(r.status, 200, `setup: ${route} answered ${r.status}: ${r.body}`);
};
const round = async (title, blocks, boardId) => (await postBoard(port, SECRET, { title, blocks, mission: 'SHED', ...(boardId ? { boardId } : { fresh: true }) })).boardId;

/** The elements the page rang, in order: a stand-in has no animations of its own. */
let rings = [];
Element.prototype.animate = function () { rings.push(this); };
const ringName = el => (el.getAttribute('aria-label') || '').split('.')[0]
  || (el.querySelector('.compare-label') || el.querySelector('.card-title') || el).textContent.replace(/\s+/g, ' ').trim();

/** The page of `html` opened at `hash`, over a history of its own. */
function open(html, { hash = '', protocol = 'http:' } = {}) {
  rings = [];
  const location = { protocol, hash, pathname: '/b/x', search: '' };
  const document = loadBoard(html, { location });
  const window = document.defaultView;
  const entries = [hash];
  window.history = {
    replaceState: (_s, _t, to) => { entries[entries.length - 1] = to; location.hash = to; },
    pushState: (_s, _t, to) => { entries.push(to); location.hash = to; },
  };
  document.readyState = 'complete';
  window.dispatchEvent(new StandInEvent('load'));
  const back = () => { entries.pop(); location.hash = entries.at(-1); window.dispatchEvent(new StandInEvent('hashchange')); };
  const onScreen = () => document.querySelector('.round-current');
  /** Loads the stages of the round on screen, the held ones once the page has read them. */
  const settle = async () => {
    const frames = () => onScreen().querySelectorAll('iframe.html-stage');
    await waitFor(() => frames().every(f => f.hasAttribute('srcdoc')), { what: 'the round\'s stages' });
    for (const f of frames()) if (!f.contentWindow.parent.postMessage || f.contentWindow.parent === f.contentWindow) f.loadSrcdoc();
  };
  const name = text => document.querySelectorAll('.outline-picture').find(a => a.querySelector('.outline-label').textContent === text);
  /** The round on screen and what of it: the strip's screen, the question and the picture
   * beside it, the one thing rung. */
  const seen = () => {
    const at = onScreen();
    const asked = at.querySelectorAll('.ask-question').find(q => q.classList.contains('is-asked'));
    const screen = at.querySelector('.strip-shot-current .strip-shot-title');
    return {
      round: Number(at.getAttribute('data-round')),
      ...(screen ? { screen: screen.textContent } : {}),
      ...(asked ? { asked: `${asked.querySelector('.question-prompt').textContent} ${asked.querySelector('.ask-picture.is-shown .ask-picture-name').textContent}` } : {}),
      ...(rings.length ? { ringed: rings.map(ringName).join(', ') } : {}),
    };
  };
  return { document, window, location, entries, back, settle, seen, name };
}
/** What a press shows, with the strip's screen where the round draws one. */
const expected = (n, want) => ({ round: n, ...(n === 1 ? { screen: 'Front' } : {}), ...want });

async function main() {
  ({ server, port } = await startServer({ home, port: 0 }));
  const realFetch = globalThis.fetch;
  globalThis.DOMParser = class { parseFromString(text) { return parseHTML(text); } };
  globalThis.fetch = async (url, opts) => {
    if (opts && opts.method === 'POST') return { ok: true, status: 200, json: async () => ({}) };
    const r = await rawRequest(port, 'GET', url, { headers: { [SECRET_HEADER]: SECRET } });
    return { ok: r.status === 200, status: r.status, text: async () => r.body, json: async () => JSON.parse(r.body) };
  };

  await post('/api/mission/SHED', { title: 'A shed that stands', state: 'working' });
  const a = await round('Shed: the plan', PLAN);
  for (const [n, title, blocks] of [[2, 'Shed: ready to build', GO], [3, 'Shed: two questions', ASKS], [4, 'Shed: a last word', [{ kind: 'markdown', text: 'Built.' }]]]) {
    await post(`/api/board/${a}/submit`, { action: 'send', round: n - 1, answers: [], comments: [] });
    await round(title, blocks, a);
  }
  const b = await round('Shed: the fence', [graph('Fence posts')]);

  await check('a press on each picture\'s name shows it on the page of its own board, whose rounds are sent: a strip\'s screen, a graph, a compare side, a figure in a stage, folded away or not, and a question with that picture beside it (ablation: drop `at` from a strip picture)', async () => {
    const html = await get(`/b/${a}`);
    const got = [];
    for (const [name] of PICTURES) {
      const page = open(html);
      click(page.name(name));
      await page.settle();
      got.push([name, page.seen()]);
    }
    assert.deepEqual(got, PICTURES.map(([name, n, want]) => [name, expected(n, want)]));
  });

  await check('from another board of the mission the name links to the picture itself, and the page opened there shows it once its stages are in', async () => {
    const from = open(await get(`/b/${b}`));
    const html = await get(`/b/${a}`);
    const got = [];
    for (const [name] of PICTURES) {
      const [address, hash] = from.name(name).getAttribute('href').split('#');
      assert.equal(address, `/b/${a}`);
      const page = open(html, { hash: `#${hash}` });
      await page.settle();
      got.push([name, page.seen()]);
    }
    assert.deepEqual(got, PICTURES.map(([name, n, want]) => [name, expected(n, want)]));
  });

  await check('a saved board shows its own pictures the same way', async () => {
    const html = readFileSync(path.join(home, 'pages', `${a}.html`), 'utf8');
    const picks = PICTURES.filter(([name]) => ['Back', 'What it holds', 'The palette'].includes(name));
    for (const [name, n, want] of picks) {
      const page = open(html, { protocol: 'file:' });
      click(page.name(name));
      await page.settle();
      assert.deepEqual([name, page.seen()], [name, expected(n, want)]);
    }
  });

  await check('a figure folded away in its stage is unfolded', async () => {
    const page = open(await get(`/b/${a}`));
    click(page.name('Every nail'));
    await page.settle();
    assert.equal(rings[0].closest('details').open, true);
  });

  await check('a graph under the fold of its text is unfolded', async () => {
    const page = open(await get(`/b/${a}`));
    const text = page.document.querySelectorAll('.markdown-block').find(b => b.textContent.includes('felt'));
    assert.equal(text.classList.contains('folded'), true, 'setup: a text long enough to fold');
    click(page.name('Graph 1'));
    assert.equal(text.classList.contains('folded'), false);
  });

  await check('Back goes to the round the press was made on, then a second picture\'s Back to the first; a move inside a question page adds nothing to go back through', async () => {
    const page = open(await get(`/b/${a}`));
    click(page.name('Back'));
    click(page.name('What it holds'));
    await page.settle();
    assert.deepEqual(page.entries.map(e => e.replace(/:[a-z]+\d+/, ':x')), ['#round:4', '#picture:1:x:2', '#picture:2:x:2']);
    page.back();
    assert.deepEqual([page.seen().round, page.seen().screen], [1, 'Back']);
    page.back();
    assert.equal(page.seen().round, 4);
    click(page.name('Pitched'));
    click(page.name('How it dries'));
    assert.deepEqual([page.seen().asked, page.entries.length], ['Which paint? How it dries', 2]);
    page.back();
    assert.equal(page.seen().round, 4);
  });

  await check('a page left for another board keeps the round it stood on in its address, and one opened in a new tab moves nothing', async () => {
    const page = open(await get(`/b/${a}`));
    const link = page.name('Fence posts');
    link.dispatchEvent(new StandInEvent('click', { metaKey: true }));
    assert.equal(page.location.hash, '');
    const press = new StandInEvent('click');
    link.dispatchEvent(press);
    assert.deepEqual([press.defaultPrevented, page.location.hash], [false, '#round:4']);
  });

  await check('an address naming a picture its board no longer holds shows the round, and one naming a round it does not hold moves nothing', async () => {
    const html = await get(`/b/${a}`);
    for (const [hash, shown] of [['#picture:2:h999:1', 2], ['#picture:9:h1', 4]]) assert.equal(open(html, { hash }).seen().round, shown, hash);
  });

  await check('two pictures of one name are told apart: by a number inside a round, by the round between rounds, and by its day too between two boards\' rounds of one number', async () => {
    await post('/api/mission/TWINS', { title: 'Twins' });
    const twin = async (title, blocks, boardId) => (await postBoard(port, SECRET, { title, blocks, mission: 'TWINS', ...(boardId ? { boardId } : { fresh: true }) })).boardId;
    const one = await twin('Twins: one', [graph('Plan'), graph('Alone'), { kind: 'html', html: figure('Same') + figure('Same') }]);
    const listed = async () => open(await get(`/b/${one}`)).document.querySelectorAll('.outline-picture').map(p => [p.querySelector('.outline-label').textContent, p.querySelector('small')?.textContent ?? '']);
    await twin('Twins: two', [graph('Plan')], one);
    assert.deepEqual(await listed(), [['Plan', 'Round 2'], ['Plan', 'Round 1'], ['Alone', ''], ['Same', ''], ['Same 2', '']]);
    await twin('Twins: elsewhere', [graph('Plan')]);
    const notes = (await listed()).filter(([name]) => name === 'Plan').map(([, note]) => note);
    assert.deepEqual(notes.map(n => n.replace(/, \d+ \w{3}$/, ', <day>')), ['Round 1, <day>', 'Round 2', 'Round 1, <day>']);
  });

  globalThis.fetch = realFetch;
}

await runMain('check-picture-links', main, {
  cleanup: () => server && new Promise(r => server.close(r)),
});
