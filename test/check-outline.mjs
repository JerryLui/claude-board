// The outline left of the page (src/outline.mjs): every round of every board a mission links,
// each once, in groups that open and close; what waits on the PM in amber; the parts of the
// page being read; and its reading again when any of those boards changes. Beside it, the list
// of rounds (src/rounds-list.mjs): the same rounds newest first, each with what was answered,
// the button that opens it, and the yellow one back to the round that waits (src/left-round.mjs).
// The boards are posted to a real daemon on a temporary store, and the page is its real markup
// and script over test/dom-stand-in.mjs. Where it stands and how it looks at four widths is
// test/browser-check-outline.mjs's.

import assert from 'node:assert/strict';
import { readFileSync, rmSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { startServer } from '../src/server.mjs';
import { createBoard, addRound, abandonOpenRounds, applySubmit } from '../src/board.mjs';
import { cameFromScript } from '../src/came-from.mjs';
import { LEFT_KEY, roundToReturnTo } from '../src/left-round.mjs';
import { oneAtATime } from '../src/one-at-a-time.mjs';
import { makeOutline, OUTLINE_GROUPS_KEY, OUTLINE_KEY, outlineBootScript } from '../src/outline.mjs';
import { renderBoardPage, renderRoundSection, groupCommentsByBlock } from '../src/render.mjs';
import { boardVersionOf } from '../src/browser-stream.mjs';
import { SECRET_HEADER } from '../src/secret.mjs';
import { readBoard, writeBoard } from '../src/store.mjs';
import { parseHTML, StandInEvent, StandInHistory, StandInLocalStorage } from './dom-stand-in.mjs';
import { rowsLanding } from './fixtures/kit-pages.mjs';
import { sentAnswer, withSendClock } from './send-clock.mjs';
import { check, connectStream, flush, openSseClient, pageHarness, postBoard, rawRequest, runMain, secretHome, waitFor, writeHeaders } from './support.mjs';

const { home, secret: SECRET } = secretHome('claude-board-outline-');
const { loadBoard, loadBoardWithEventSource, click, answerSingle } = await pageHarness();

const ask = (labels, action) => ({ kind: 'question', prompt: 'And now?', widget: 'single', options: labels.map(label => ({ label })), ...(action ? { action } : {}) });
const PICK = ask(['One', 'Two']);
const FIRE = ask(['Fire', 'Hold'], 'fire');
const MERGE = ask(['Merge', 'Hold'], 'merge');
const note = (text, fields) => ({ kind: 'markdown', text, ...fields });
const GO = [
  { kind: 'html', page: 'go', html: '<header data-part="Top">Shed</header><section data-part="What happens today"><figure aria-label="How the roof goes on. Rafters first."></figure></section>' },
  note('Everything else', { title: 'The checklist' }),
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
  return JSON.parse(r.body);
};
const round = (mission, title, blocks, boardId) => postBoard(port, SECRET, { title, blocks, ...(mission ? { mission } : {}), ...(boardId ? { boardId } : { fresh: true }) });
const send = (boardId, n) => post(`/api/board/${boardId}/submit`, { action: 'send', round: n, answers: [], comments: [] });

/** Boards A, B and C of one mission: two answered questions and a fired go page; a sketch, a
 * landing's first brief, held, and a question that waits; the second brief, which waits too. */
async function mission(key, title = 'A shed that stands') {
  await post(`/api/mission/${key}`, { title, state: 'working' });
  const a = (await round(key, 'Shed: two questions', [PICK])).boardId;
  await send(a, 1);
  await round(key, 'Shed: which roof', [PICK], a);
  await send(a, 2);
  await round(key, 'Shed: ready to build', [...GO, FIRE], a);
  await send(a, 3);
  const b = (await round(key, 'Shed: a sketch', [{ kind: 'mermaid', title: 'Order of work', text: 'flowchart LR\n a --> b' }])).boardId;
  await round(key, 'Shed: landing brief', [note('Built'), MERGE], b);
  await send(b, 2);
  const c = (await round(key, 'Shed: landing brief 2', [note('Built again'), MERGE])).boardId;
  await round(key, 'Shed: one more question', [PICK], b);
  return { a, b, c };
}

const outline = document => document.querySelector('aside.outline');
const rowsOf = root => [...root.querySelectorAll('.outline-entry, .outline-entry-row')].filter(a => !a.hasAttribute('data-picture'));
const said = a => a.querySelector('.outline-label').textContent.replace(', waits on you', '');
const group = (root, id) => root.querySelector(`.outline-group[data-group="${id}"]`);
const inGroup = (root, id, cls) => {
  const list = group(root, id).querySelector(`.${cls}`);
  return list ? rowsOf(list).map(said) : [];
};
const row = (root, id) => group(root, id).querySelector('.outline-item');
const entry = (document, n) => rowsOf(outline(document)).find(a => a.getAttribute('data-round') === String(n) && a.getAttribute('href').startsWith('#'));
const onScreen = document => document.querySelector('.round-current').getAttribute('data-round');
const press = (document, key, props) => {
  const ev = new StandInEvent('keydown', { key, ...props });
  document.dispatchEvent(ev);
  return ev;
};
const isOpen = (document, id) => group(outline(document), id).classList.contains('is-open');

/** Each line of the list of rounds in `root`, top to bottom: the element, and what its second
 * line says, a tick as "✓ " and "and N more" after a bar, its own element. */
const linesOf = root => [...root.querySelectorAll('.rounds-list a.rounds-line')];
const secondLine = a => {
  const part = cls => a.querySelector(`.rounds-said .${cls}`)?.textContent ?? '';
  return `${a.querySelector('.rounds-tick') ? '✓ ' : ''}${part('rounds-entries')}${part('rounds-more') && ` | ${part('rounds-more')}`}`;
};
/** The buttons that open the list, one for each place of the header: how each stands. */
const openers = document => document.querySelectorAll('button.rounds-open').map(b => (b.hasAttribute('hidden') ? null : `${b.textContent}${b.getAttribute('aria-expanded') === 'true' ? ', open' : ''}`));
const shut = others => Array(3).fill(others === null ? null : `Earlier rounds · ${others}`);
const listOpen = document => !document.querySelector('.rounds-list').hasAttribute('hidden');
const lineTo = (document, board, n) => linesOf(document).find(l => l.getAttribute('data-board') === board && l.getAttribute('data-round') === String(n));
/** Presses `el` as a mouse does, and answers what the browser is left to do: 'nothing', or the
 * tab the link opens in. */
const follow = (el, props) => {
  el.dispatchEvent(new StandInEvent('pointerdown'));
  const ev = new StandInEvent('click', props);
  el.dispatchEvent(ev);
  return ev.defaultPrevented ? 'nothing' : `${el.getAttribute('target') ?? 'this tab'}${el.getAttribute('rel') ? ` ${el.getAttribute('rel')}` : ''}`;
};
/** The elements `GET <route>` answers side by side, by class. */
const answers = async route => {
  const { children } = parseHTML(`<main>${await get(route)}</main>`).querySelector('main');
  return Object.fromEntries([...children].map(el => [el.className, el]));
};

/** The yellow button in each place of the header: its whole and its short words and where it
 * leads, null while hidden. */
const backs = document => document.querySelectorAll('a.rounds-back').map(a => {
  if (a.hasAttribute('hidden')) return null;
  assert.deepEqual([a.getAttribute('aria-label'), a.getAttribute('title')], Array(2).fill(a.querySelector('.rounds-back-whole').textContent));
  return `${a.querySelector('.rounds-back-whole').textContent} | ${a.querySelector('.rounds-back-short').textContent} | ${a.getAttribute('href')}`;
});
const NO_WAY_BACK = [null, null, null];
const toQuestion = href => Array(3).fill(`Back to the open question | Open question | ${href}`);

/** One tab of a browser: `open(address)` loads a page of the daemon in it, leaving the one it
 * showed; `press()` follows the yellow button; `sent()` sends the round on screen and answers
 * the address the page goes to, or `#<round>` where it stays; `beside(link)` presses a link that
 * opens a new tab as an opener and answers that tab, which the browser gives a copy of this one's
 * session (test/browser-check-outline.mjs holds that it does). `storage` is the browser's own. */
function browserTab(storage = new StandInLocalStorage(), session = new StandInLocalStorage()) {
  const tab = { document: null, location: null };
  tab.open = async address => {
    if (tab.document) tab.document.defaultView.dispatchEvent(new StandInEvent('pagehide'));
    const [pathname, hash = ''] = address.split(/(?=#)/);
    tab.location = { protocol: 'http:', pathname, search: '', hash };
    if (!pathname.startsWith('/b/')) {
      tab.document = loadBoard('<p></p>', { session, location: tab.location, script: cameFromScript });
      return;
    }
    tab.document = loadBoard(await get(pathname), { session, storage, location: tab.location });
    tab.document.defaultView.dispatchEvent(new StandInEvent('load'));
  };
  tab.press = async () => {
    const [button] = tab.document.querySelectorAll('a.rounds-back');
    assert.equal(button.hasAttribute('hidden'), false, 'setup: there is a way back');
    if (follow(button) === 'this tab') await tab.open(button.getAttribute('href'));
  };
  tab.beside = async link => {
    assert.equal(follow(link), '_blank opener');
    const copy = new StandInLocalStorage();
    for (const [k, v] of session.map) copy.setItem(k, v);
    const fresh = browserTab(undefined, copy);
    await fresh.open(link.getAttribute('href'));
    return fresh;
  };
  tab.sent = async () => {
    const { document, location } = tab;
    const id = location.pathname.slice('/b/'.length);
    const n = Number(onScreen(document));
    await withSendClock(({ method }) => (method === 'POST' ? sentAnswer(readBoard(id, home), n) : { ok: false, status: 500 }), async clock => {
      const button = document.getElementById('send-btn');
      click(button);
      if (button.classList.contains('warn')) click(button);
      await flush();
      assert.equal(clock.posts.filter(p => p.url.endsWith('/submit')).length, 1, 'setup: it went out');
      clock.elapse(1100);
      await flush();
    });
    return location.href ?? `#${onScreen(document)}`;
  };
  return tab;
}

/** Three boards of one mission: `older` with a question that waits, the oldest that does; `main`
 * with a question asked past, a note and two questions that wait; `done` with two answered. */
async function detour(key) {
  await post(`/api/mission/${key}`, { title: 'A shed with a detour', state: 'working' });
  const done = (await round(key, 'Shed: long ago', [PICK])).boardId;
  await send(done, 1);
  await round(key, 'Shed: ago', [PICK], done);
  await send(done, 2);
  const older = (await round(key, 'Shed: an older question', [PICK])).boardId;
  const main = (await round(key, 'Shed: asked past', [PICK])).boardId;
  // Posted, the next round would amend the question still open.
  const board = readBoard(main, home);
  addRound(board, { title: 'Shed: a note', blocks: [note('Read me')] });
  addRound(board, { title: 'Shed: two questions', blocks: [PICK, { ...PICK, prompt: 'And then?' }] });
  writeBoard(board, home);
  return { done, older, main };
}

/** A stand-in for the browser's storage, over `kept`. */
const storage = (kept = {}) => ({
  kept,
  getItem: k => (Object.hasOwn(kept, k) ? kept[k] : null),
  setItem: (k, v) => { kept[k] = String(v); },
  removeItem: k => { delete kept[k]; },
});

/** Runs `fn` with the page's reads going to the daemon, and answers what it read. */
async function reading(fn) {
  const original = globalThis.fetch;
  const read = [];
  globalThis.fetch = async (url, opts) => {
    // The page's word that it is looked at, which a refusal would have it repeat for good.
    if (opts && opts.method === 'POST') return { ok: true, status: 200, json: async () => ({}) };
    read.push(url);
    const r = await rawRequest(port, 'GET', url, { headers: { [SECRET_HEADER]: SECRET } });
    return { ok: r.status === 200, status: r.status, text: async () => r.body, json: async () => JSON.parse(r.body) };
  };
  try {
    await fn(read);
  } finally {
    globalThis.fetch = original;
  }
  return read;
}

async function main() {
  ({ server, port } = await startServer({ home, port: 0 }));
  const { a, b, c } = await mission('SHED');

  await check('each of a mission\'s three boards lists every round of all three, once, its own by fragment and the others\' by address, under the mission\'s name, state, Flow and front page (ablation: list only the current board\'s rounds)', async () => {
    const all = [[a, 1], [a, 2], [a, 3], [b, 1], [b, 2], [b, 3], [c, 1]];
    for (const [board, newest] of [[a, 3], [b, 3], [c, 1]]) {
      const root = outline(parseHTML(await get(`/b/${board}`)));
      const rows = rowsOf(root);
      assert.deepEqual(rows.map(r => `${r.getAttribute('data-board')} ${r.getAttribute('data-round')}`).sort(), all.map(r => r.join(' ')).sort());
      for (const r of rows) {
        const [id, n] = [r.getAttribute('data-board'), r.getAttribute('data-round')];
        assert.equal(r.getAttribute('href'), id === board ? `#round:${n}` : `/b/${id}#round:${n}`);
      }
      assert.deepEqual(rows.filter(r => r.getAttribute('aria-current')).map(r => [r.getAttribute('data-board'), r.getAttribute('data-round')]), [[board, String(newest)]]);
      assert.deepEqual([root.querySelector('.outline-head b').textContent, root.querySelector('.outline-state').textContent], ['A shed that stands', 'Waits on you']);
      assert.equal(root.querySelector('a.outline-home').getAttribute('href'), '/');
      assert.equal(row(root, 'front').getAttribute('href'), '/track/SHED/front');
    }
  });

  await check('rounds stand in groups: the go page and the landing by their marks, a later brief under its landing, the pictures by name, an answered question folded under a count and a waiting one on its own', async () => {
    const root = outline(parseHTML(await get(`/b/${b}`)));
    assert.deepEqual([...root.querySelectorAll('.outline-group')].map(g => [g.getAttribute('data-group'), said(g.querySelector('.outline-item'))]), [
      ['front', 'Front page'], ['go', 'Go page'], ['landing', 'Landing'], ['pictures', 'Pictures'], ['questions', 'Questions'], ['others', 'Other rounds'],
    ]);
    assert.equal(row(root, 'landing').querySelector('small').textContent, '2 briefs');
    assert.deepEqual(inGroup(root, 'landing', 'outline-entries'), ['First brief', 'Brief 2']);
    assert.deepEqual([...group(root, 'pictures').querySelectorAll('a[data-picture]')].map(p => [said(p), p.getAttribute('href')]), [
      ['Order of work', '#picture:1:m1'], ['How the roof goes on', `/b/${a}#picture:3:h1:1`],
    ]);
    assert.equal(row(root, 'questions').querySelector('small').textContent, '2 answered');
    assert.deepEqual([inGroup(root, 'questions', 'outline-waiting'), inGroup(root, 'questions', 'outline-entries')], [['One more question'], ['Which roof', 'Two questions']]);
    assert.deepEqual(rowsOf(root).filter(r => r.classList.contains('is-waiting')).map(said), ['Brief 2', 'One more question']);
    assert.deepEqual(['go', 'landing', 'questions'].map(id => group(root, id).classList.contains('has-waiting')), [false, true, true]);
    assert.equal(row(root, 'questions').getAttribute('href'), '#round:3', 'its row goes to the question that waits');
  });

  await check('two landings are listed by the work each lands, the newest first, a later brief of one under it', async () => {
    await post('/api/mission/TWO', { title: 'Shed and fence' });
    const id = (await round('TWO', 'Shed: landing brief', [MERGE])).boardId;
    const board = readBoard(id, home);
    const [question] = board.blocks;
    applySubmit(board, { action: 'send', answers: [{ questionId: question.id, blockId: question.id, choice: 'Merge' }], comments: [] }, 1);
    board.answers[question.id] = { ...board.answers[question.id], choice: 'Merge' };
    writeBoard(board, home);
    await round('TWO', 'Fence: landing brief', [MERGE], id);
    await send(id, 2);
    await round('TWO', 'Fence: landing brief 2', [MERGE], id);
    const root = outline(parseHTML(await get(`/b/${id}`)));
    assert.deepEqual([said(row(root, 'landing')), row(root, 'landing').querySelector('small').textContent], ['Landings', '2']);
    assert.deepEqual(inGroup(root, 'landing', 'outline-entries'), ['Fence', 'Brief 2', 'Shed']);
    assert.deepEqual(inGroup(root, 'landing', 'outline-later'), ['Brief 2']);
  });

  await check('a board of no mission shows its own rounds; one round alone shows none, unless it is a go page or a landing', () => {
    const drawn = board => {
      const document = parseHTML(renderBoardPage(board));
      return [document.body.classList.contains('has-outline'), rowsOf(outline(document)).map(r => r.getAttribute('data-round'))];
    };
    const one = createBoard({ title: 'Shed', blocks: [PICK] });
    assert.deepEqual(drawn(one), [false, []]);
    addRound(one, { title: 'Shed: again', blocks: [PICK] });
    assert.deepEqual(drawn(one), [true, ['1', '2']]);
    for (const [title, blocks] of [['Shed', GO], ['Shed: ready to build', [note('x')]], ['Shed', [MERGE]]]) {
      assert.deepEqual(drawn(createBoard({ title, blocks })), [true, ['1']], title);
    }
  });

  await check('a click on a round of the board on screen flips to it without a load, from the served page and from a saved one; one of another board is left to the browser', async () => {
    for (const protocol of ['http:', 'file:']) {
      const document = loadBoard(protocol === 'file:' ? readFileSync(path.join(home, 'pages', `${a}.html`), 'utf8') : await get(`/b/${a}`), { protocol });
      const to = n => {
        const ev = new StandInEvent('click');
        entry(document, n).dispatchEvent(ev);
        return ev.defaultPrevented;
      };
      assert.deepEqual([onScreen(document), to(1), onScreen(document)], ['3', true, '1'], protocol);
      assert.deepEqual(rowsOf(outline(document)).filter(r => r.classList.contains('is-current')).map(said), ['Two questions'], protocol);
      assert.equal(group(outline(document), 'questions').querySelector('button.outline-fold').disabled, false, `${protocol} a group opens on a saved page too`);
      assert.deepEqual([to(3), onScreen(document)], [true, '3'], protocol);
    }
    const document = loadBoard(await get(`/b/${a}`));
    const ev = new StandInEvent('click');
    rowsOf(outline(document)).find(r => r.getAttribute('data-board') === c).dispatchEvent(ev);
    assert.deepEqual([ev.defaultPrevented, onScreen(document)], [false, '3']);
    const beside = new StandInEvent('click', { metaKey: true });
    entry(document, 1).dispatchEvent(beside);
    assert.deepEqual([beside.defaultPrevented, onScreen(document)], [false, '3'], 'Cmd-click opens a tab');
  });

  await check('a saved board draws the outline of its own rounds alone, and reads nothing', () => {
    const file = readFileSync(path.join(home, 'pages', `${a}.html`), 'utf8');
    assert.deepEqual(rowsOf(outline(parseHTML(file))).map(r => r.getAttribute('data-board')), [a, a, a]);
    const original = globalThis.fetch;
    const read = [];
    globalThis.fetch = url => { read.push(url); return new Promise(() => {}); };
    const kept = storage({ 'cb-outline': 'slim' });
    try {
      const document = loadBoard(file, { protocol: 'file:', storage: kept });
      click(outline(document).querySelector('button.outline-shrink'));
      assert.equal(document.documentElement.getAttribute('data-outline'), 'slim', 'it shrinks for as long as the page is open');
    } finally {
      globalThis.fetch = original;
    }
    assert.deepEqual([read, kept.kept], [[], { 'cb-outline': 'slim' }]);
  });

  await check('the arrow keys flip no round', async () => {
    const document = loadBoard(await get(`/b/${a}`));
    entry(document, 2).dispatchEvent(new StandInEvent('click'));
    for (const key of ['ArrowLeft', 'ArrowRight']) assert.deepEqual([press(document, key).defaultPrevented, onScreen(document)], [false, '2'], key);
  });

  await check('the header and the tab name the round on screen, whatever its kind, and the board only on a round without a title; a flip renames both', () => {
    const board = createBoard({ title: 'Shed', blocks: [note('Old')] });
    const rounds = [['Shed: which roof', [PICK]], ['Shed: ready to build', [...GO, FIRE]], ['Shed: a note', [note('x')]], ['Shed: landing brief', [MERGE]]];
    for (const [title, blocks] of rounds) addRound(board, { title, blocks });
    board.rounds[0].title = '';
    const html = renderBoardPage(board);
    const heading = d => d.querySelector('.board-head h1').textContent;
    const served = parseHTML(html);
    assert.deepEqual([heading(served), served.querySelector('title').textContent], ['Shed: landing brief', 'Shed: landing brief']);
    const document = loadBoard(html);
    const said = n => {
      click(entry(document, n));
      return [heading(document), document.title, document.querySelector('.head-round .head-round-label').textContent];
    };
    for (const [n, name] of [[2, 'Shed: which roof'], [3, 'Shed: ready to build'], [4, 'Shed: a note'], [1, 'Shed'], [5, 'Shed: landing brief']]) {
      assert.deepEqual(said(n), [name, name, `Round ${n}`]);
    }
  });

  await check('a board opened at #round:<n> shows round n though a later one is the newest, inert on one it does not hold, and its address follows a flip', async () => {
    const html = await get(`/b/${a}`);
    for (const [hash, shown, after] of [['#round:1', '1', '#round:2'], ['#round:9', '3', '#round:2'], ['', '3', '']]) {
      const location = { protocol: 'http:', hash };
      const document = loadBoard(html, { location });
      document.defaultView.history = { replaceState: (_state, _title, to) => { location.hash = to; } };
      document.defaultView.dispatchEvent(new StandInEvent('load'));
      assert.equal(onScreen(document), shown, hash);
      entry(document, 2).dispatchEvent(new StandInEvent('click'));
      assert.equal(location.hash, after, `${hash} after a flip`);
    }
  });

  await check('a change on another board of the mission reaches an open page, which reads its outline alone and keeps the round on screen, the open group and the focus (ablation: drop the page\'s missions listener)', async () => {
    const boards = await mission('LIVE', 'A live shed');
    const { document, es } = loadBoardWithEventSource(await get(`/b/${boards.a}`));
    entry(document, 1).dispatchEvent(new StandInEvent('click'));
    click(group(outline(document), 'others').querySelector('button.outline-fold'));
    click(document.querySelector('button.rounds-open'));
    document.querySelector('.rounds-list').scrollTop = 40;
    row(outline(document), 'go').focus();
    const sse = await openSseClient(port, boards.a, { secret: SECRET, query: '?stages=held' });
    try {
      assert.deepEqual(inGroup(outline(document), 'questions', 'outline-waiting'), ['One more question']);
      const read = await reading(async () => {
        await send(boards.b, 3);
        await round('LIVE', 'Shed: and a door', [PICK], boards.b);
        const told = await waitFor(() => sse.events.filter(e => e.event === 'missions' && e.data.key === 'LIVE').length >= 2 && sse.events, { what: 'the change on this board\'s stream' });
        for (const { event, data } of told.filter(e => e.event === 'missions')) es.dispatch(event, JSON.stringify(data));
        await waitFor(() => inGroup(outline(document), 'questions', 'outline-waiting')[0] === 'And a door', { what: 'the outline drawn again' });
        await flush();
      });
      assert.deepEqual([...new Set(read)], [`/b/${boards.a}?outline`]);
      assert.deepEqual(inGroup(outline(document), 'questions', 'outline-waiting'), ['And a door']);
      assert.equal(row(outline(document), 'questions').querySelector('small').textContent, '3 answered');
      assert.deepEqual([onScreen(document), said(outline(document).querySelector('a.is-current')), isOpen(document, 'others')], ['1', 'Two questions', true]);
      assert.equal(document.activeElement, row(outline(document), 'go'), 'the focus stands on the same entry');
      assert.deepEqual([openers(document), listOpen(document), lineTo(document, boards.a, 1).getAttribute('aria-current')], [shut(7).map(s => `${s}, open`), true, 'page'], 'the list of rounds took the same reading, still open');
      assert.deepEqual(linesOf(document).slice(0, 2).map(l => [l.querySelector('.rounds-title').textContent, secondLine(l)]), [['And a door', 'Waits on you'], ['One more question', 'No answer']]);
    } finally {
      sse.req.destroy();
    }
  });

  await check('a round arriving on the board being read, while an earlier one is on screen, joins the outline in amber; the first second round brings the outline itself', async () => {
    const id = (await round(null, 'Lone shed', [PICK])).boardId;
    const { document, es } = loadBoardWithEventSource(await get(`/b/${id}`));
    assert.equal(document.body.classList.contains('has-outline'), false, 'setup: one round, no outline');
    assert.deepEqual(openers(document), shut(null));
    const arrive = async (title, n) => {
      await round(null, title, [PICK], id);
      const board = readBoard(id, home);
      await reading(async () => {
        es.dispatch('round', JSON.stringify({ round: n, mode: 'new-round', blockIds: [], board, html: renderRoundSection(board, n, groupCommentsByBlock([])) }));
        await waitFor(() => entry(document, n), { what: `round ${n} in the outline` });
      });
    };
    await send(id, 1);
    await arrive('Lone shed: a second', 2);
    assert.deepEqual([document.body.classList.contains('has-outline'), onScreen(document), said(outline(document).querySelector('a.is-current'))], [true, '2', 'A second']);
    assert.deepEqual([openers(document), linesOf(document).length, listOpen(document)], [shut(1), 2, false], 'and the list of rounds with its button');
    await send(id, 2);
    entry(document, 1).dispatchEvent(new StandInEvent('click'));
    await arrive('Lone shed: a third', 3);
    assert.equal(onScreen(document), '1', 'the round being read stays');
    assert.deepEqual(inGroup(outline(document), 'questions', 'outline-waiting'), ['A third']);
    assert.equal(document.querySelector('button.outline-open').classList.contains('has-waiting'), true, 'the button of a closed drawer says so too');
  });

  await check('a hand-started work\'s first track write makes the boards its session posted the work\'s: each lists the rounds of both, and the step it stands on moves on an open page with the work', async () => {
    const start = '2026-12-14T08:00:00Z';
    const session = { pid: process.pid, procStart: start };
    await post('/api/sessions', { intervalMs: 600_000, sessions: [{ id: 'hand-tab', ...session, kind: 'interactive', jobId: null, cwd: '/Users/pm/work', login: null, name: null, status: 'idle', reason: null }] });
    try {
      const boards = [];
      for (const title of ['Gate: older', 'Gate: newer']) boards.push((await postBoard(port, SECRET, { title, blocks: [PICK], session })).boardId);
      assert.equal(new Set(boards).size, 2, 'setup: two boards');
      const steps = [['dig', 'done'], ['hang', 'now'], ['paint', undefined]].map(([id, state]) => ({ id, label: id, kind: 'click', holder: 'you', ...(state ? { state } : {}) }));
      await post('/api/mission/HAND/track', { steps, session: { id: 'hand-tab' } });
      for (const id of boards) {
        assert.deepEqual(rowsOf(outline(parseHTML(await get(`/b/${id}`)))).map(r => r.getAttribute('data-board')).sort(), [...boards].sort());
      }
      const { document, es } = loadBoardWithEventSource(await get(`/b/${boards[0]}`));
      const step = () => outline(document).querySelector('.outline-state em').textContent;
      assert.equal(step(), 'Step 2 of 3');
      await reading(async () => {
        await post('/api/mission/HAND/step/hang', { state: 'done' });
        es.dispatch('missions', JSON.stringify({ key: 'HAND' }));
        await waitFor(() => step() === 'Step 3 of 3', { what: 'the step the work moved to' });
      });
    } finally {
      await post('/api/sessions', { intervalMs: 600_000, sessions: [] });
    }
  });

  await check('a page reads its outline on a missions event naming its mission or none, never another\'s; on a board of no mission only on one naming a mission, which may link it; and on a connect that skips the catch-up', async () => {
    const lone = (await round(null, 'Unlinked shed', [PICK])).boardId;
    for (const [id, keys] of [[a, { null: 1, SHED: 1, LIVE: 0 }], [lone, { null: 0, LIVE: 1 }]]) {
      const { es } = loadBoardWithEventSource(await get(`/b/${id}`));
      for (const [key, times] of Object.entries(keys)) {
        const read = await reading(async () => {
          es.dispatch('missions', JSON.stringify({ key: key === 'null' ? null : key }));
          await flush();
        });
        assert.deepEqual(read, Array(times).fill(`/b/${id}?outline`), `${id === a ? 'linked' : 'unlinked'}, ${key}`);
      }
    }
    const { es } = loadBoardWithEventSource(await get(`/b/${a}`));
    const read = await reading(async () => {
      connectStream(es, boardVersionOf(readBoard(a, home)));
      await flush();
    });
    assert.deepEqual(read, [`/b/${a}?outline`]);
  });

  await check('a catch-up draws the outline the page it read carries, with no read of its own', async () => {
    const boards = await mission('CATCH');
    const { document, es } = loadBoardWithEventSource(await get(`/b/${boards.a}`));
    click(document.querySelector('button.rounds-open'));
    lineTo(document, boards.b, 2).focus();
    await round('CATCH', 'Shed: a late question', [PICK], boards.b);
    const parser = globalThis.DOMParser;
    globalThis.DOMParser = class { parseFromString(text) { return parseHTML(text); } };
    try {
      const read = await reading(async () => {
        connectStream(es, 'another version');
        await waitFor(() => inGroup(outline(document), 'questions', 'outline-waiting').includes('A late question'), { what: 'the outline drawn again' });
        await flush();
      });
      assert.deepEqual(read, [`/b/${boards.a}?stages=held`]);
      assert.equal(outline(document).querySelector('a.is-current').getAttribute('data-round'), '3', 'and the round on screen is still marked');
      assert.deepEqual([openers(document)[0], linesOf(document)[0].querySelector('.rounds-title').textContent, document.activeElement === lineTo(document, boards.b, 2)],
        ['Earlier rounds · 6, open', 'A late question', true], 'the list of rounds, open, with the focus on the same line');
    } finally { globalThis.DOMParser = parser; }
  });

  await check('one read of the outline is out at a time, the changes while it is out reading once more after it', async () => {
    const { es } = loadBoardWithEventSource(await get(`/b/${a}`));
    const original = globalThis.fetch;
    const out = [];
    globalThis.fetch = url => new Promise(resolve => out.push(() => resolve({ ok: true, status: 200, text: async () => '' })) && url);
    try {
      for (let i = 0; i < 3; i++) es.dispatch('missions', JSON.stringify({ key: 'SHED' }));
      const seen = [out.length];
      out[0]();
      await flush();
      seen.push(out.length);
      out[1]();
      await flush();
      seen.push(out.length);
      assert.deepEqual(seen, [1, 2, 2]);
    } finally {
      globalThis.fetch = original;
    }
  });

  await check('one button shrinks and widens it, the browser keeps that, and a kept choice is drawn before the page is', async () => {
    const kept = storage();
    const html = await get(`/b/${a}`);
    const document = loadBoard(html, { storage: kept });
    const slim = d => d.documentElement.getAttribute('data-outline') === 'slim';
    const button = outline(document).querySelector('button.outline-shrink');
    click(button);
    assert.deepEqual([slim(document), kept.kept['cb-outline'], button.getAttribute('aria-label')], [true, 'slim', 'Widen the outline']);
    const next = parseHTML(html);
    next.defaultView.localStorage = kept;
    new Function('document', 'window', 'location', 'EventSource', outlineBootScript)(next, next.defaultView, { protocol: 'http:' }, undefined);
    assert.equal(slim(next), true, 'the head\'s own script draws it shrunk');
    click(button);
    assert.deepEqual([slim(document), kept.kept['cb-outline'], button.getAttribute('aria-label')], [false, undefined, 'Shrink the outline']);
  });

  await check('a page that asks for the room shrinks it only while it is on screen and leaves the kept choice alone, and the button still widens it there', async () => {
    const kept = storage();
    const document = parseHTML(await get(`/b/${a}`));
    document.defaultView.localStorage = kept;
    const made = new Function('document', 'window', 'location', 'EventSource', `return (${makeOutline.toString()});`)(document, document.defaultView, { protocol: 'http:' }, undefined);
    const resized = [];
    const it = made({ keys: { slim: OUTLINE_KEY, groups: OUTLINE_GROUPS_KEY }, beside: 1000, kept: true, url: '/x', oneAtATime, board: a, go() {}, spots: () => [], clear: () => 0, resized: () => resized.push(1) });
    const slim = () => document.documentElement.getAttribute('data-outline') === 'slim';
    const seen = [];
    for (const act of [() => it.shrink(true), () => it.shrink(false), () => it.shrink(true), () => click(outline(document).querySelector('button.outline-shrink')), () => it.shrink(false)]) {
      act();
      seen.push(slim());
    }
    assert.deepEqual([seen, kept.kept, resized.length], [[true, false, true, false, false], {}, 4]);
  });

  await check('a group opens and closes, one closed by hand stays so on the next page, and the one holding the page on screen stands open', async () => {
    const kept = storage();
    const document = loadBoard(await get(`/b/${a}`), { storage: kept });
    const fold = id => group(outline(document), id).querySelector('button.outline-fold');
    assert.deepEqual(['go', 'landing', 'pictures', 'questions'].map(id => isOpen(document, id)), [true, false, false, false]);
    click(fold('pictures'));
    assert.deepEqual([isOpen(document, 'pictures'), fold('pictures').getAttribute('aria-expanded')], [true, 'true']);
    entry(document, 1).dispatchEvent(new StandInEvent('click'));
    assert.deepEqual([isOpen(document, 'questions'), isOpen(document, 'go')], [true, false], 'the page moved to a question');
    click(fold('questions'));
    assert.equal(isOpen(document, 'questions'), false);
    const next = loadBoard(await get(`/b/${c}`), { storage: kept });
    assert.deepEqual(['go', 'landing', 'pictures', 'questions'].map(id => isOpen(next, id)), [false, true, true, false]);
  });

  await check('the open page lists its parts, a click goes to one, a stage\'s once the stage has said where it is, and the part in view is marked', async () => {
    const document = loadBoard(await get(`/b/${a}`));
    const moves = [];
    document.defaultView.scrollTo = to => moves.push(to.top);
    const parts = group(outline(document), 'go').querySelectorAll('button.outline-part');
    assert.deepEqual(parts.map(p => p.textContent), ['Top', 'What happens today', 'The checklist']);
    assert.equal(outline(parseHTML(await get(`/b/${c}`))).querySelectorAll('button.outline-part').length, 0, 'another board\'s page lists none');

    const stage = document.querySelector('.round-current iframe.html-stage');
    stage.getBoundingClientRect = () => ({ top: 100, left: 0, right: 0, bottom: 1300, width: 800, height: 1200 });
    const checklist = [...document.querySelectorAll('.round-current .block')].find(el => el.textContent.includes('Everything else'));
    checklist.getBoundingClientRect = () => ({ top: 1300, left: 0, right: 0, bottom: 1500, width: 800, height: 200 });
    click(parts[2]);
    assert.deepEqual(moves, [1300 - 88], 'a block that is no stage is one part, under its title');
    click(parts[1]);
    assert.equal(moves.length, 1, 'the stage has not said where its parts are');
    document.defaultView.dispatchEvent(new StandInEvent('message', { source: stage.contentWindow, origin: 'null', data: { cb: 'cb-stage', type: 'ready' } }));
    const asked = [];
    stage.contentWindow.postMessage = data => { if (data.type === 'picture') asked.push(data); };
    document.defaultView.dispatchEvent(new StandInEvent('message', {
      source: stage.contentWindow, origin: 'null', data: { cb: 'cb-stage', type: 'parts', parts: [{ top: 0, height: 600 }, { top: 600, height: 600 }], steps: [] },
    }));
    document.defaultView.dispatchEvent(new StandInEvent('message', { source: stage.contentWindow, origin: 'null', data: { cb: 'cb-stage', type: 'link', top: 600, picture: asked.at(-1).id } }));
    assert.deepEqual(moves.slice(1), [700 - 88], 'and is gone to when it does');
    const marked = () => parts.filter(p => p.classList.contains('is-on')).map(p => p.textContent);
    assert.deepEqual(marked(), ['Top']);
    stage.getBoundingClientRect = () => ({ top: -520, left: 0, right: 0, bottom: 680, width: 800, height: 1200 });
    document.defaultView.dispatchEvent(new StandInEvent('scroll'));
    assert.deepEqual([marked(), parts[1].getAttribute('aria-current'), moves.length], [['What happens today'], 'true', 2]);
  });

  await check('a part that is a closed row, a picture in a tab and a comment\'s name each open what they point into, and a strip\'s name its row', async () => {
    const id = (await round(null, 'Shed: landing brief', rowsLanding().map(({ id: _id, ...b }, i) => (i ? b : { ...b, page: 'landing' })))).boardId;
    const hood = readBoard(id, home).blocks.at(-1).id;
    await post(`/api/board/${id}/submit`, { action: 'send', round: 1, answers: [], comments: [{ blockId: hood, anchor: { kind: 'dom', ref: '1.1.2.3.1.1', hint: 'We undo the merge.' }, text: 'By whom?' }] });
    const page = await get(`/b/${id}`);
    const pressed = find => {
      const document = loadBoard(page);
      document.defaultView.scrollTo = () => {};
      const frames = document.querySelectorAll('.html-block.bare iframe[data-kit]');
      frames.forEach(f => f.loadSrcdoc());
      const target = find(document);
      target.dispatchEvent(new StandInEvent(...(target.tagName === 'SPAN' ? ['keydown', { bubbles: true, key: 'Enter' }] : ['click', { bubbles: true }])));
      const bodies = frames.map(f => f.contentDocument.body);
      return [bodies.flatMap(b => b.querySelectorAll('details.row').filter(d => d.open).map(d => d.getAttribute('data-part'))), bodies.at(-1).querySelectorAll('.kit-tab').find(t => t.getAttribute('aria-selected') === 'true').textContent, document.querySelector('.strip-fold').open];
    };
    const named = (sel, name) => document => outline(document).querySelectorAll(sel).find(el => el.textContent.startsWith(name));
    assert.deepEqual(pressed(named('.outline-part', 'Top')), [[], 'How it flows', false]);
    assert.deepEqual(pressed(named('.outline-part', 'What nobody has seen')), [['What nobody has seen'], 'How it flows', false]);
    assert.deepEqual(pressed(named('.outline-part', 'Pictures')), [[], 'How it flows', true]);
    assert.deepEqual(pressed(named('.outline-picture', 'A refusal')), [['Under the hood'], 'What changes', false]);
    assert.deepEqual(pressed(named('.outline-picture', 'The desk')), [[], 'How it flows', true]);
    assert.deepEqual(pressed(document => document.querySelector('.comment-anchor')), [['Under the hood'], 'The way back', false]);
  });

  await check('a round that is no page lists its parts too, under its question or on its own; one only read as a go page or a landing lists none', () => {
    const titled = [note('The yard', { title: 'What we know' }), note('The fence', { title: 'What we do not' })];
    const parts = (title, blocks) => {
      const board = createBoard({ title: 'Shed', blocks: [PICK] });
      addRound(board, { title, blocks });
      return outline(parseHTML(renderBoardPage(board))).querySelectorAll('button.outline-part').map(p => p.textContent);
    };
    const both = ['What we know', 'What we do not'];
    assert.deepEqual([parts('Shed: a note', titled), parts('Shed: a question', [...titled, PICK])], [both, both]);
    assert.deepEqual([parts('Shed: ready to build', titled), parts('Shed: landing brief', titled)], [[], []]);
  });

  await check('on a page that asks, a part of what stands before the questions is marked only while that is on screen, and a click on it goes back there', () => {
    const board = createBoard({ title: 'Shed', blocks: [PICK] });
    addRound(board, { title: 'Shed: a question', blocks: [note('The yard', { title: 'What we know' }), PICK] });
    const document = loadBoard(renderBoardPage(board));
    const moves = [];
    // The part stands a little over 300px down the stand-in's page: in the window, under no bar.
    Object.assign(document.defaultView, { innerHeight: 800, scrollTo: to => moves.push(to) });
    document.defaultView.dispatchEvent(new StandInEvent('scroll'));
    const seen = () => [document.querySelector('.round-current').classList.contains('asks-lead'), outline(document).querySelectorAll('.outline-part.is-on').map(p => p.textContent)];
    assert.deepEqual(seen(), [true, ['What we know']]);
    click(document.querySelectorAll('button.ask-step')[1]);
    assert.deepEqual(seen(), [false, []]);
    click(outline(document).querySelector('button.outline-part'));
    assert.deepEqual([seen(), moves.length], [[true, ['What we know']], 1], 'marked at once: a page already at its top does not scroll');
  });

  await check('a day of another year than the newest round\'s carries its year', () => {
    const board = createBoard({ title: 'Shed', blocks: [PICK] });
    addRound(board, { title: 'Shed: again', blocks: [PICK] });
    ['2024-09-03T12:00:00.000Z', '2026-09-04T12:00:00.000Z'].forEach((at, i) => { board.rounds[i].postedAt = at; });
    const document = parseHTML(renderBoardPage(board));
    const days = rowsOf(outline(document)).map(r => [r.getAttribute('data-round'), r.querySelector('small').textContent]).sort();
    assert.deepEqual(days, [['1', '3 Sep 2024'], ['2', '4 Sep']]);
    assert.deepEqual(linesOf(document).map(l => l.querySelector('.rounds-day').textContent), ['4 Sep', '3 Sep 2024'], 'and in the list of rounds');
  });

  await check('under the drawer\'s width the button opens it, the page behind it inert, Tab stays in it, and Esc, the shade or a pick closes it with the focus back on the button', async () => {
    const document = loadBoard(await get(`/b/${a}`));
    const opener = document.querySelector('button.outline-open');
    const drawn = () => [outline(document).classList.contains('is-drawn'), opener.getAttribute('aria-expanded'), document.querySelector('.board-shell').hasAttribute('inert')];
    const closers = {
      Esc: () => press(document, 'Escape'),
      shade: () => click(document.querySelector('.outline-shade')),
      pick: () => entry(document, 2).dispatchEvent(new StandInEvent('click')),
    };
    for (const [how, close] of Object.entries(closers)) {
      click(opener);
      assert.deepEqual(drawn(), [true, 'true', true], how);
      assert.equal(document.activeElement, outline(document).querySelector('a.is-current'), `${how}: the focus moves in`);
      close();
      assert.deepEqual(drawn(), [false, 'false', false], how);
      assert.equal(document.activeElement, opener, how);
    }
    assert.equal(onScreen(document), '2', 'the pick flipped the page');
    click(opener);
    const stops = outline(document).querySelectorAll('a, button');
    stops[stops.length - 1].focus();
    assert.deepEqual([press(document, 'Tab').defaultPrevented, document.activeElement], [true, stops[0]]);
    assert.deepEqual([press(document, 'Tab', { shiftKey: true }).defaultPrevented, document.activeElement], [true, stops[stops.length - 1]]);
  });

  await check('the list of rounds holds every round of every board once, newest first by when each was posted, each under its kind, with its title, what was answered and how it stands; two of one title say their number (ablation: list only the current board\'s rounds)', async () => {
    const boards = await mission('LIST');
    const posted = [['a', 1], ['a', 2], ['a', 3], ['b', 1], ['b', 2], ['c', 1], ['b', 3], ['c', 2]];
    for (const key of ['a', 'b', 'c']) {
      const board = readBoard(boards[key], home);
      // Past the brief still open there, which a post would amend.
      if (key === 'c') addRound(board, { title: 'Fence: two questions', blocks: [PICK] });
      board.rounds.forEach(r => { r.postedAt = new Date(Date.UTC(2026, 11, 20, posted.findIndex(([k, n]) => k === key && n === r.n))).toISOString(); });
      writeBoard(board, home);
    }
    const list = (await answers(`/b/${boards.b}?outline`))['rounds-list'];
    assert.equal(list.getAttribute('data-others'), '7');
    assert.deepEqual(linesOf(list).map(l => [l.getAttribute('href'), l.querySelector('.rounds-mark').getAttribute('data-kind'), l.querySelector('.rounds-title').textContent, secondLine(l)]), [
      [`/b/${boards.c}#round:2`, 'questions', 'Two questions Round 2', 'Waits on you'],
      ['#round:3', 'questions', 'One more question', 'Waits on you'],
      [`/b/${boards.c}#round:1`, 'landing', 'Shed: landing brief 2', 'Not answered'],
      ['#round:2', 'landing', 'Shed: landing brief', 'No answer'],
      ['#round:1', 'others', 'A sketch', 'Asked nothing'],
      [`/b/${boards.a}#round:3`, 'go', 'Ready to build', 'No answer'],
      [`/b/${boards.a}#round:2`, 'questions', 'Which roof', 'No answer'],
      [`/b/${boards.a}#round:1`, 'questions', 'Two questions Round 1', 'No answer'],
    ]);
    const where = l => `${l.getAttribute('data-board')} ${l.getAttribute('data-round')}`;
    assert.deepEqual(linesOf(list).filter(l => l.classList.contains('is-owed')).map(where), [`${boards.c} 2`, `${boards.b} 3`]);
    assert.deepEqual([linesOf(list).filter(l => l.hasAttribute('aria-current')).map(where), linesOf(list).filter(l => !l.querySelector('.rounds-here').hasAttribute('hidden')).map(where)], [[`${boards.b} 3`], [`${boards.b} 3`]]);
  });

  /** One board, on no mission, with a round for each way a second line reads, and what each
   * reads; the last still owed. */
  function secondLines() {
    const one = (widget, labels) => ({ kind: 'question', prompt: 'And now?', widget, ...(labels ? { options: labels.map(label => ({ label })) } : {}) });
    const sent = (blocks, given, action = 'send') => ({ blocks, given, action });
    const rows = [
      [sent([one('single', ['a) Keep it as it is (Recommended)', 'b) Drop it'])], [{ choice: 'a) Keep it as it is (Recommended)' }]), '✓ Keep it as it is'],
      [sent([one('single', ['<i>Cut</i> & go', 'No'])], [{ choice: '<i>Cut</i> & go' }]), '✓ <i>Cut</i> & go'],
      [sent([one('multi', ['a) North', 'b) South (recommended)', 'c) West'])], [{ choice: ['a) North', 'b) South (recommended)'] }]), '✓ North, South'],
      [sent([one('rank', ['a) Roof', 'b) Door'])], [{ choice: ['b) Door', 'a) Roof'] }]), '✓ Door'],
      [sent([one('text')], [{ choice: 'b) is mine,\n not the board\'s (recommended)' }]), '✓ b) is mine, not the board\'s (recommended)'],
      [sent([one('text')], [{ choice: `${'shed '.repeat(15)}stands on the old stones` }]), `✓ ${'shed '.repeat(14)}shed…`],
      [sent([PICK], [{ status: 'deferred', choice: 'One' }]), 'Deferred'],
      [sent([PICK], [{ note: 'Ask the neighbour' }]), '✓ Note only'],
      [sent([PICK], [{ images: ['a.png'] }]), '✓ Note only'],
      [sent([PICK], [{}]), 'No answer'],
      [sent([PICK, PICK, PICK, PICK], [{ choice: 'One' }, { status: 'deferred' }, { choice: 'Two' }, {}]), '✓ One · Deferred | · and 2 more'],
      [sent([PICK, PICK, PICK], [{ choice: 'One' }, {}, { choice: 'Two' }], 'discuss'), 'Discussed in chat · One · No answer | · and 1 more'],
      [sent([PICK, PICK, PICK], [], 'discuss'), 'Discussed in chat'],
      [sent([note('Built')], []), 'Asked nothing'],
      [{ blocks: [PICK], closed: true }, 'Closed by its session, can still be sent'],
      [{ blocks: [note('Built')], closed: true }, 'Closed by its session, asked nothing'],
      [{ blocks: [note('Built')] }, 'Asked nothing'],
      [{ blocks: [PICK] }, 'Not answered'],
      [{ blocks: [PICK] }, 'Waits on you'],
    ];
    const board = createBoard({ title: 'Shed', blocks: rows[0][0].blocks });
    rows.forEach(([{ blocks, given, action, closed }], i) => {
      const n = i ? addRound(board, { title: `Shed: ${i}`, blocks }) : 1;
      if (closed) abandonOpenRounds(board);
      if (!given) return;
      const asked = board.blocks.filter(q => q.round === n && q.kind === 'question');
      applySubmit(board, { action, answers: given.map((g, k) => ({ id: asked[k].id, ...g })), comments: [] }, n);
      given.forEach((g, k) => { if (g.images) board.answers[asked[k].id].images = g.images; });
    });
    return { board, reads: rows.map(([, said]) => said) };
  }

  await check('a line\'s second line is one entry per question in order, two and how many more: the bare pick, a multi\'s picks, a ranking\'s first, a text\'s opening words, Deferred over any pick, a note alone; and a round discussed, closed, asked past or asking nothing says so (ablation: keep no answer\'s status in the summary)', async () => {
    const { board, reads } = secondLines();
    writeBoard(board, home);
    const lines = linesOf((await answers(`/b/${board.id}?outline`))['rounds-list']);
    assert.deepEqual(lines.map(secondLine).reverse(), reads);
  });

  await check('a page carries the list its ?outline answers, as served and as a catch-up reads it, hidden and outside the outline; a front page carries none, in its page or its parts', async () => {
    const { 'rounds-list': list } = await answers(`/b/${b}?outline`);
    for (const route of [`/b/${b}`, `/b/${b}?stages=held`]) {
      const document = parseHTML(await get(route));
      assert.deepEqual(document.querySelectorAll('.rounds-list').map(el => el.outerHTML), [list.outerHTML], route);
      assert.equal(outline(document).querySelector('.rounds-list'), null, route);
    }
    assert.equal(list.hasAttribute('hidden'), true);
    assert.equal(parseHTML(await get('/track/SHED/front')).querySelector('.rounds-list'), null);
    assert.equal(parseHTML(`<main>${JSON.parse(await get('/track/SHED/front?parts')).outline}</main>`).querySelector('.rounds-list'), null);
  });

  await check('a saved board lists its own rounds by fragment, none owed and none said to wait; a round saved alone holds no list', async () => {
    const file = readFileSync(path.join(home, 'pages', `${b}.html`), 'utf8');
    const list = parseHTML(file).querySelector('.rounds-list');
    assert.deepEqual([list.getAttribute('data-others'), linesOf(list).map(l => [l.getAttribute('href'), l.classList.contains('is-owed'), secondLine(l)])], ['2', [
      ['#round:3', false, 'Not answered'], ['#round:2', false, 'No answer'], ['#round:1', false, 'Asked nothing'],
    ]]);
    const { board, reads } = secondLines();
    const saved = { 'Waits on you': 'Not answered', 'Closed by its session, can still be sent': 'Closed by its session' };
    assert.deepEqual(linesOf(parseHTML(renderBoardPage(board))).map(secondLine).reverse(), reads.map(said => saved[said] ?? said));

    const document = loadBoard(await get(`/b/${a}`));
    entry(document, 1).dispatchEvent(new StandInEvent('click'));
    const create = document.createElement.bind(document);
    document.createElement = tag => Object.assign(create(tag), String(tag).toLowerCase() === 'a' ? { click() {} } : {});
    document.styleSheets = [];
    const [createURL, timeout, parser] = [URL.createObjectURL, globalThis.setTimeout, globalThis.DOMParser];
    globalThis.DOMParser = class { parseFromString(text) { return parseHTML(text); } };
    const files = [];
    URL.createObjectURL = blob => { files.push(blob); return 'blob:stub/1'; };
    globalThis.setTimeout = (fn, ms, ...rest) => (files.length && ms >= 1000 ? 0 : timeout(fn, ms, ...rest));
    try {
      click(document.querySelector('.round[data-round="1"] .round-download'));
      await waitFor(() => files.length, { what: 'the saved round' });
    } finally {
      URL.createObjectURL = createURL;
      globalThis.setTimeout = timeout;
      globalThis.DOMParser = parser;
    }
    const alone = parseHTML(await files[0].text());
    assert.deepEqual([alone.querySelectorAll('section.export-round').length, alone.querySelectorAll('.rounds-list, .rounds-line, .rounds-open').length], [1, 0]);

    const disk = loadBoard(file, { protocol: 'file:' });
    const [button] = disk.querySelectorAll('button.rounds-open');
    assert.deepEqual([openers(disk), button.disabled], [shut(2), false]);
    click(button);
    assert.equal(listOpen(disk), true);
    assert.deepEqual([follow(lineTo(disk, b, 1)), onScreen(disk), listOpen(disk)], ['nothing', '1', false], 'its button and its lines work');
    assert.deepEqual(backs(disk), NO_WAY_BACK, 'and the question it left open calls nobody back');
  });

  await check('every board of a mission has a button that says how many other rounds the mission holds, in each place of its header; a lone round, the front page, Flow and Boards show none (ablation: count this board\'s rounds alone)', async () => {
    for (const board of [a, b, c]) assert.deepEqual(openers(parseHTML(await get(`/b/${board}`))), shut(6));
    const lone = (await round(null, 'Lone', [PICK])).boardId;
    assert.deepEqual(openers(loadBoard(await get(`/b/${lone}`))), shut(null));
    for (const route of ['/track/SHED/front', '/', '/boards']) assert.deepEqual(openers(parseHTML(await get(route))), [], route);
  });

  await check('the button opens the list on the line of the round on screen and closes it again, as Escape does with the focus back on the button, a press outside, one inside a mock, which the page hears only as the focus going there; another window in front leaves it open', async () => {
    const document = loadBoard(await get(`/b/${a}`));
    const [button] = document.querySelectorAll('button.rounds-open');
    const down = el => el.dispatchEvent(new StandInEvent('pointerdown'));
    const away = async () => { document.defaultView.dispatchEvent(new StandInEvent('blur')); await new Promise(done => setTimeout(done, 5)); };
    const closers = {
      'the button': () => { down(button); click(button); },
      Escape: () => assert.equal(press(document, 'Escape').defaultPrevented, true),
      'a press outside': () => down(document.querySelector('#blocks')),
      'a press in a mock': async () => { document.querySelector('.round-current iframe').focus(); await away(); },
    };
    for (const [how, close] of Object.entries(closers)) {
      click(button);
      down(linesOf(document)[0]);
      await away();
      assert.deepEqual([listOpen(document), openers(document), document.activeElement], [true, shut(6).map(s => `${s}, open`), lineTo(document, a, 3)], how);
      await close();
      assert.deepEqual([listOpen(document), openers(document)], [false, shut(6)], how);
      if (['the button', 'Escape'].includes(how)) assert.equal(document.activeElement, button, how);
    }
    assert.equal(press(document, 'Escape').defaultPrevented, false, 'closed, it leaves the key alone');
  });

  await check('a line of the board on screen shows its round in place, and the mark goes with every flip; one of another board is left to the browser, in this tab, with Back finding this round; a press with Cmd or the middle button is the browser\'s own; each closes the list', async () => {
    const location = { protocol: 'http:', hash: '' };
    const document = loadBoard(await get(`/b/${a}`), { location });
    document.defaultView.history = { replaceState: (_state, _title, to) => { location.hash = to; } };
    const pressed = (board, n, props) => {
      click(document.querySelector('button.rounds-open'));
      return [follow(lineTo(document, board, n), props), onScreen(document), listOpen(document)];
    };
    const here = () => linesOf(document).filter(l => l.classList.contains('is-current') && l.getAttribute('aria-current') === 'page' && !l.querySelector('.rounds-here').hasAttribute('hidden')).map(l => l.getAttribute('data-round'));
    assert.deepEqual([here(), pressed(a, 1), here()], [['3'], ['nothing', '1', false], ['1']]);
    click(entry(document, 2));
    assert.deepEqual(here(), ['2'], 'flipped from the outline');
    assert.deepEqual(pressed(a, 1, { metaKey: true }), ['this tab', '2', false]);
    click(document.querySelector('button.rounds-open'));
    const middle = new StandInEvent('auxclick', { button: 1 });
    lineTo(document, a, 1).dispatchEvent(middle);
    assert.deepEqual([middle.defaultPrevented, onScreen(document), listOpen(document)], [false, '2', false], 'the middle button');
    assert.equal(location.hash, '');
    assert.deepEqual([pressed(c, 1), location.hash], [['this tab', '2', false], '#round:2']);
  });

  await check('while this tab alone holds something unsent, a line, an outline entry and a picture of another board each open in a new tab, one of this board in place; with it kept in the browser they open here again (ablation: never look at what is unsent)', async () => {
    const { a: own, b: other } = await mission('UNSENT');
    await round('UNSENT', 'Shed: a last question', [PICK], own);
    const html = await get(`/b/${own}`);
    for (const [storage_, tab] of [[undefined, '_blank opener'], [storage(), 'this tab']]) {
      const document = loadBoard(html, { storage: storage_ });
      const picture = () => outline(document).querySelectorAll('a[data-picture]').find(p => p.getAttribute('data-board') === other);
      const all = () => {
        click(document.querySelector('button.rounds-open'));
        return [follow(lineTo(document, other, 3)), follow(rowsOf(outline(document)).find(r => r.getAttribute('data-board') === other)), follow(picture())];
      };
      assert.deepEqual(all(), Array(3).fill('this tab'), 'nothing unsent');
      answerSingle(document.querySelector('.round-current .question-block'), 'One');
      assert.deepEqual(all(), Array(3).fill(tab));
      click(document.querySelector('button.rounds-open'));
      assert.deepEqual([follow(lineTo(document, own, 1)), onScreen(document)], ['nothing', '1']);
    }
    const reader = globalThis.FileReader;
    globalThis.FileReader = class { readAsDataURL() {} };
    try {
      const document = loadBoard(html, { storage: storage() });
      document.querySelector('.round-current [data-note-for]').dispatchEvent(new StandInEvent('paste', { clipboardData: { files: [new File(['x'], 'shot.png', { type: 'image/png' })] } }));
      assert.equal(follow(lineTo(document, other, 3)), '_blank opener', 'a pasted picture is still being read');
    } finally {
      globalThis.FileReader = reader;
    }
  });

  await check('the round to go back to is the last one left that is still owed, else the owed one that has waited longest; one left with something unsent counts closed or asked past, never sent; on it there is none (ablation: always the one that has waited longest)', () => {
    const [OLD, NEW, CLOSED, SENT, PAST] = [['x', 1], ['y', 2], ['y', 1], ['x', 2], ['z', 1]];
    const facts = [[NEW, { owed: true }], [PAST, {}], [SENT, { sent: true }], [OLD, { owed: true }], [CLOSED, {}]];
    const rounds = facts.map(([[board, n], is]) => ({ board, n, owed: false, sent: false, ...is }));
    const left = (...views) => views.map(([[board, n], unsent = false]) => ({ board, n, unsent }));
    for (const [what, views, on, want] of [
      ['none left', [], SENT, OLD],
      ['none left, on the newest', [], NEW, OLD],
      ['none left, on it', [], OLD, null],
      ['the newer one left last', [[SENT], [NEW], [OLD]], PAST, NEW],
      ['on the one left last', [[SENT], [NEW]], NEW, null],
      ['a closed one with a pick', [[CLOSED, true], [NEW]], SENT, CLOSED],
      ['a closed one with nothing', [[CLOSED], [NEW]], SENT, NEW],
      ['one asked past with a pick', [[PAST, true]], SENT, PAST],
      ['a sent one, what it held gone out', [[SENT, true]], PAST, OLD],
      ['one of no board of the work', [[['w', 1], true]], SENT, OLD],
    ]) {
      const to = roundToReturnTo(rounds, left(...views), { board: on[0], n: on[1] });
      assert.deepEqual(to && [to.board, to.n], want, what);
    }
    assert.equal(roundToReturnTo(rounds.filter(r => !r.owed), [], { board: 'x', n: 2 }), null, 'nothing owed');
  });

  await check('a yellow button beside the list\'s leads back, from a round asked past or answered, on this board in place and from another by its address, to the round left, which has none itself; a round no page of the tab has shown yet leads to the one that has waited longest', async () => {
    const { done, older, main } = await detour('YELLOW');
    const tab = browserTab();
    await tab.open(`/b/${done}`);
    assert.deepEqual(backs(tab.document), toQuestion(`/b/${older}#round:1`));
    await tab.open(`/b/${main}#round:1`);
    assert.deepEqual([onScreen(tab.document), backs(tab.document)], ['1', toQuestion(`/b/${older}#round:1`)], 'the newest, painted before the address was read, was never left');
    click(entry(tab.document, 3));
    assert.deepEqual(backs(tab.document), toQuestion(`/b/${older}#round:1`));
    await tab.open(`/b/${main}#round:3`);
    assert.deepEqual(backs(tab.document), toQuestion(`/b/${older}#round:1`), 'a reload leaves nothing');
    for (const n of [2, 1]) {
      click(entry(tab.document, n));
      assert.deepEqual(backs(tab.document), toQuestion('#round:3'), `round ${n}`);
    }
    await tab.press();
    assert.deepEqual([onScreen(tab.document), backs(tab.document)], ['3', NO_WAY_BACK]);
    await tab.open(`/b/${done}#round:1`);
    assert.deepEqual(backs(tab.document), toQuestion(`/b/${main}#round:3`));
    await tab.open('/');
    await tab.open(`/b/${main}`);
    assert.deepEqual(backs(tab.document), NO_WAY_BACK, 'on it again by another way');

    const awaited = (...ns) => {
      const board = readBoard(main, home);
      for (const r of board.rounds) {
        const waits = ns.includes(r.n);
        Object.assign(r, { awaited: waits, awaitDeadline: waits ? new Date(Date.now() + 3600e3).toISOString() : null });
      }
      writeBoard(board, home);
    };
    const leavesEarly = async (hash, what) => {
      const early = loadBoard(await get(`/b/${main}`), { location: { protocol: 'http:', hash } });
      click(entry(early, 1));
      assert.deepEqual(backs(early), toQuestion('#round:3'), `${hash}, ${what}, left before the page had loaded`);
    };
    for (const hash of ['#round:3', '#open-round']) await leavesEarly(hash, 'the one its address names');
    awaited();
    await leavesEarly('#stranded-round', 'no round awaited');
    awaited(3);
    await leavesEarly('#stranded-round', 'the oldest awaited');
    awaited(1, 3);
    const banner = browserTab();
    await banner.open(`/b/${main}#stranded-round`);
    assert.deepEqual([onScreen(banner.document), backs(banner.document)], ['1', toQuestion(`/b/${older}#round:1`)], 'the newest, painted before a banner\'s press was read, was never left');
  });

  await check('a page the browser\'s Back brings as it was leads to the round the tab has left since', async () => {
    const { done, older, main } = await detour('RESTORED');
    const session = new StandInLocalStorage();
    const document = loadBoard(await get(`/b/${done}`), { session });
    assert.deepEqual(backs(document), toQuestion(`/b/${older}#round:1`));
    session.setItem(LEFT_KEY, JSON.stringify({ at: { board: main, n: 3, unsent: false }, left: [] }));
    document.defaultView.dispatchEvent(new StandInEvent('pageshow', { persisted: true }));
    assert.deepEqual(backs(document), toQuestion(`/b/${main}#round:3`));
  });

  await check('it goes to a page that asks nothing in those words, and with Cmd is the browser\'s own', async () => {
    await post('/api/mission/PAGE', { title: 'A shed drawn', state: 'working' });
    const id = (await round('PAGE', 'Shed: which', [PICK])).boardId;
    await send(id, 1);
    await postBoard(port, SECRET, { title: 'Shed: drawn', mission: 'PAGE', boardId: id, wait: true, blocks: [{ kind: 'html', html: '<p>A shed</p>' }] });
    const tab = browserTab();
    await tab.open(`/b/${id}#round:1`);
    assert.deepEqual(backs(tab.document), Array(3).fill('Back to the page that waits | Page that waits | #round:2'));
    assert.deepEqual([follow(tab.document.querySelector('a.rounds-back'), { metaKey: true }), onScreen(tab.document)], ['this tab', '1']);
    await tab.press();
    assert.equal(onScreen(tab.document), '2');
  });

  await check('a round left with a pick is gone back to though its session closed it, one left with none is not', async () => {
    for (const [key, picks, want] of [['SHUTPICK', true, toQuestion('#round:2')], ['SHUTBARE', false, NO_WAY_BACK]]) {
      await post(`/api/mission/${key}`, { title: 'A shed shut', state: 'working' });
      const id = (await round(key, 'Shed: first', [PICK])).boardId;
      await send(id, 1);
      await round(key, 'Shed: second', [PICK], id);
      const { document, es } = loadBoardWithEventSource(await get(`/b/${id}`));
      if (picks) answerSingle(document.querySelector('.round-current .question-block'), 'One');
      click(entry(document, 1));
      assert.deepEqual(backs(document), toQuestion('#round:2'), `setup: ${key} is owed`);
      const board = readBoard(id, home);
      abandonOpenRounds(board);
      writeBoard(board, home);
      await reading(async () => {
        es.dispatch('missions', JSON.stringify({ key }));
        await waitFor(() => secondLine(lineTo(document, id, 2)).startsWith('Closed'), { what: 'the closed round in the list' });
      });
      assert.deepEqual(backs(document), want, key);
    }
  });

  await check('it follows a round answered elsewhere, on another board of the mission by a push and after a lost connection by a catch-up', async () => {
    const { done, older, main } = await detour('FOLLOW');
    const { document, es } = loadBoardWithEventSource(await get(`/b/${done}`));
    assert.deepEqual(backs(document), toQuestion(`/b/${older}#round:1`));
    await send(older, 1);
    await reading(async () => {
      es.dispatch('missions', JSON.stringify({ key: 'FOLLOW' }));
      await waitFor(() => backs(document)[0]?.endsWith(`/b/${main}#round:3`), { what: 'the next one that waits' });
    });
    await send(main, 3);
    document.querySelector('a.rounds-back').focus();
    const parser = globalThis.DOMParser;
    globalThis.DOMParser = class { parseFromString(text) { return parseHTML(text); } };
    try {
      await reading(async () => {
        connectStream(es, 'another version');
        await waitFor(() => backs(document)[0] === null, { what: 'the button gone' });
      });
    } finally { globalThis.DOMParser = parser; }
    assert.deepEqual([backs(document), document.activeElement], [NO_WAY_BACK, document.querySelector('button.rounds-open')], 'the focus goes to the button beside it');
  });

  await check('a Send the page hears of by its own answer alone, on a board of no mission with the live connection down, shows in the list', async () => {
    const id = (await round(null, 'Lone: first', [PICK])).boardId;
    await send(id, 1);
    await round(null, 'Lone: second', [PICK], id);
    const document = loadBoard(await get(`/b/${id}`), { location: { protocol: 'http:' } });
    const line = () => secondLine(lineTo(document, id, 2));
    assert.equal(line(), 'Waits on you');
    answerSingle(document.querySelector('.round-current .is-asked'), 'Two');
    await withSendClock(async ({ url, method, body }) => {
      if (method === 'POST' && !url.endsWith('/submit')) return { ok: true, status: 200, json: async () => ({}) };
      const r = await rawRequest(port, method ?? 'GET', url, method ? { headers: writeHeaders(SECRET), body: JSON.stringify(body) } : { headers: { [SECRET_HEADER]: SECRET } });
      return { ok: r.status === 200, status: r.status, text: async () => r.body, json: async () => JSON.parse(r.body) };
    }, async () => {
      click(document.getElementById('send-btn'));
      await waitFor(() => line() !== 'Waits on you', { what: 'the sent round in the list' });
    });
    assert.equal(line(), '✓ Two');
  });

  await check('after a detour over rounds of this board and another the button opens the question it was left on with its pick, and Send goes where it would have gone without the detour (ablation: count the way back as a step on)', async () => {
    const { done, older, main } = await detour('SENDS');
    const asked = document => document.querySelector('.round-current .is-asked');
    const flipTo = n => tab => click(entry(tab.document, n));
    const load = address => tab => tab.open(address);
    const flips = Array.from({ length: 24 }, (_, i) => flipTo(1 + i % 2));
    for (const [what, first, over, want] of [
      ['from Flow, over two rounds here and two elsewhere', [load('/'), load(`/b/${main}`)], [flipTo(1), flipTo(2), load(`/b/${done}#round:1`), flipTo(2)], '/'],
      ['from Boards, over one round here', [load('/boards'), load(`/b/${main}`)], [flipTo(1)], '/boards'],
      ['from Flow, over Flow and another board', [load('/'), load(`/b/${main}`)], [load('/boards'), load(`/b/${done}`)], '/'],
      ['from another round of its board', [load('/'), load(`/b/${main}#round:2`), flipTo(3)], [flipTo(1), load(`/b/${done}`)], '#2'],
      ['from another round of its board, over one opened twice', [load('/'), load(`/b/${main}#round:2`), flipTo(3)], [flipTo(1), flipTo(2), flipTo(1)], '#2'],
      ['from another board, over a round opened twice', [load('/'), load(`/b/${done}#round:2`), load(`/b/${main}`)], [flipTo(1), flipTo(2), flipTo(1)], `/b/${done}#round:2`],
      ['from Boards, over 24 flips and a reload', [load('/boards'), load(`/b/${main}`)], [...flips, load(`/b/${main}#round:2`)], '/boards'],
      ['from another round of its board, over 24 flips and another board', [load('/boards'), load(`/b/${main}#round:2`), flipTo(3)], [...flips, load(`/b/${done}`)], '#2'],
    ]) {
      const tab = browserTab();
      for (const step of first) await step(tab);
      click(tab.document.querySelector('.round-current .is-asked .ask-move[data-ask-move="1"]'));
      answerSingle(asked(tab.document), 'Two');
      const left = asked(tab.document).getAttribute('data-block-id');
      for (const step of over) await step(tab);
      await tab.press();
      const step = tab.document.querySelector('.ask-steps .ask-step[aria-current]').textContent;
      assert.deepEqual([tab.location.pathname, onScreen(tab.document), asked(tab.document).getAttribute('data-block-id'), step], [`/b/${main}`, '3', left, '2Two'], what);
      assert.equal(await tab.sent(), want, what);
    }
    const tab = browserTab();
    for (const address of ['/track/SENDS/front', `/b/${main}#round:2`, `/b/${done}#round:1`]) await tab.open(address);
    click(entry(tab.document, 2));
    await tab.press();
    assert.deepEqual([tab.location.pathname, onScreen(tab.document)], [`/b/${older}`, '1'], 'a round the tab never showed');
    assert.equal(await tab.sent(), '/track/SENDS/front');
  });

  await check('while this tab alone holds something unsent, the way back opens in a new tab as this one left it: on the question left, its Send going where this tab came from; this tab goes on as if it had not been pressed (ablation: write nothing before the new tab opens)', async () => {
    const { done, older, main } = await detour('APART');
    const full = new StandInLocalStorage();
    full.setItem = () => { throw new Error('full'); };
    const tab = browserTab(full);
    const asked = ({ document }) => document.querySelector('.round-current .is-asked');
    for (const address of ['/boards', `/b/${main}`]) await tab.open(address);
    click(asked(tab).querySelector('.ask-move[data-ask-move="1"]'));
    const left = asked(tab).getAttribute('data-block-id');
    await tab.open(`/b/${older}`);
    answerSingle(asked(tab), 'One');
    const [button] = tab.document.querySelectorAll('a.rounds-back');
    const fresh = await tab.beside(button);
    assert.deepEqual([fresh.location.pathname, onScreen(fresh.document), asked(fresh).getAttribute('data-block-id')], [`/b/${main}`, '3', left]);
    assert.equal(await fresh.sent(), '/boards');

    const line = lineTo(tab.document, done, 1);
    assert.equal(follow(line), '_blank opener');
    delete full.setItem;
    answerSingle(asked(tab), 'Two');
    assert.equal(follow(line), 'this tab', 'the browser keeps the pick');
    await tab.open(line.getAttribute('href'));
    assert.deepEqual(backs(tab.document), toQuestion(`/b/${older}#round:1`));
    await tab.press();
    assert.equal(await tab.sent(), `/b/${main}#round:3`);
  });

  await check('an address naming a question that is gone opens its round, and names the round the reader goes on to', async () => {
    const { main } = await detour('NAMED');
    const location = { protocol: 'http:', hash: '#question:1:zz9' };
    const document = loadBoard(await get(`/b/${main}`), { location });
    document.defaultView.history = new StandInHistory(location);
    document.defaultView.dispatchEvent(new StandInEvent('load'));
    assert.deepEqual([onScreen(document), location.hash], ['1', '#question:1:zz9']);
    click(entry(document, 2));
    assert.deepEqual([onScreen(document), location.hash], ['2', '#round:2']);
  });

  await check('a round posted today is said to be of today on a served page and of its date on a saved one; a page left open past midnight reads its list again as it is opened', async () => {
    const days = document => [...new Set(linesOf(document).map(l => l.querySelector('.rounds-day').textContent))];
    const RealDate = globalThis.Date;
    const setClock = (...at) => {
      const now = new RealDate(...at).getTime();
      globalThis.Date = class extends RealDate {
        constructor(...args) { super(...(args.length ? args : [now])); }
        static now() { return now; }
      };
    };
    try {
      setClock(2026, 11, 30, 12);
      const board = createBoard({ title: 'Shed', blocks: [PICK] });
      addRound(board, { title: 'Shed: again', blocks: [PICK] });
      writeBoard(board, home);
      const document = loadBoard(await get(`/b/${board.id}`));
      assert.deepEqual([days(document), days(parseHTML(renderBoardPage(board)))], [['Today'], ['30 Dec']]);
      const opened = () => reading(async () => { click(document.querySelector('button.rounds-open')); await flush(); press(document, 'Escape'); });
      assert.deepEqual(await opened(), []);
      setClock(2026, 11, 31, 12);
      assert.deepEqual(await opened(), [`/b/${board.id}?outline`]);
    } finally {
      globalThis.Date = RealDate;
    }
  });

  await check('an answer with no list in it takes the list and its button off the page, and leaves the outline', async () => {
    const { document, es } = loadBoardWithEventSource(await get(`/b/${a}`));
    const { 'outline-nav': nav } = await answers(`/b/${a}?outline`);
    const original = globalThis.fetch;
    globalThis.fetch = async () => ({ ok: true, status: 200, text: async () => nav.outerHTML });
    try {
      es.dispatch('missions', JSON.stringify({ key: 'SHED' }));
      await waitFor(() => openers(document)[0] === null, { what: 'the button gone' });
    } finally {
      globalThis.fetch = original;
    }
    assert.deepEqual([openers(document), document.querySelector('.rounds-list'), rowsOf(outline(document)).length], [shut(null), null, 7]);
  });

  await check('GET /b/<id>?outline answers the outline and after it the list, the outline alone where one round is all there is, nothing for a board that draws neither, a 404 for one not stored; the outline is the page\'s own; a mission whose record will not read leaves the board its own rounds (ablation: answer the outline without the list)', async () => {
    const both = await answers(`/b/${a}?outline`);
    assert.deepEqual(Object.keys(both), ['outline-nav', 'rounds-list']);
    assert.equal(rowsOf(both['outline-nav']).length, 7);
    assert.equal(both['outline-nav'].outerHTML, parseHTML(await get(`/b/${a}`)).querySelector('aside.outline nav.outline-nav').outerHTML);
    const single = (await round(null, 'Shed', GO)).boardId;
    assert.deepEqual(Object.keys(await answers(`/b/${single}?outline`)), ['outline-nav']);
    const lone = (await round(null, 'Alone', [PICK])).boardId;
    assert.equal(await get(`/b/${lone}?outline`), '');
    const missing = await rawRequest(port, 'GET', '/b/b_not_stored?outline', { headers: { [SECRET_HEADER]: SECRET } });
    assert.deepEqual([missing.status, missing.body], [404, 'board not found']);

    const { a: own } = await mission('TORN');
    writeFileSync(path.join(home, 'missions', 'TORN.json'), '{');
    const error = console.error;
    const logged = [];
    console.error = line => logged.push(line);
    try {
      assert.deepEqual(rowsOf(parseHTML(await get(`/b/${own}?outline`))).map(r => r.getAttribute('data-board')), [own, own, own]);
    } finally {
      console.error = error;
      rmSync(path.join(home, 'missions', 'TORN.json'));
    }
    assert.equal(logged.length, 1);
    assert.match(logged[0], new RegExp(`^claude-board: mission TORN could not be read for board ${own}'s outline: `));
  });
}

await runMain('check-outline', main, {
  cleanup: () => server && new Promise(r => server.close(r)),
});
