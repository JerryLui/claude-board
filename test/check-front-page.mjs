// A mission's front page and its two addresses: `GET /track/<key>` opens the round that has
// waited longest on the PM, else the front page, `GET /track/<key>/front`, which shows each
// thing a mission holds and nothing for what it does not. One layer: a real daemon on a
// temporary store and an ephemeral port, the page it serves parsed by test/dom-stand-in.mjs,
// and the real indexScript run against it. Layout and the drawn graph are
// test/browser-check-front-page.mjs's, in a real Chrome.

import assert from 'node:assert/strict';
import { mkdirSync, rmSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { SECRET_HEADER } from '../src/secret.mjs';
import { startServer } from '../src/server.mjs';
import { roundGraph } from '../src/front-page.mjs';
import { readBoard, readMission, writeBoard, writeMission } from '../src/store.mjs';
import { StandInEvent, fetchSettler, parseHTML } from './dom-stand-in.mjs';
import { check, deadPid, pageHarness, postBoard, rawRequest, runMain, secretHome, sessionCookieHeader, writeHeaders, writeStub } from './support.mjs';

const { loadIndexAgainstDaemon } = await pageHarness();
const { home: workDir, secret: SECRET } = secretHome('claude-board-front-page-', { secret: 'e'.repeat(64), setHome: false });
const home = path.join(workDir, 'store');
mkdirSync(home, { recursive: true });
process.env.CLAUDE_BOARD_HOME = home;
process.env.CLAUDE_BOARD_STRANDED_GRACE_MS = String(24 * 60 * 60 * 1000);
const stubDir = path.join(workDir, 'bin');
writeStub(stubDir, 'osascript', '#!/bin/sh\nexit 0\n');
process.env.PATH = `${stubDir}:${process.env.PATH}`;

const PARTS = ['head', 'alerts', 'now', 'steps', 'plan', 'cards', 'prs'];
const TODAY = (() => { const d = new Date(); return `${d.getDate()} ${['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'][d.getMonth()]}`; })();
const minutesAgo = n => new Date(Date.now() - n * 60_000 - 30_000).toISOString();
const text = el => (el ? el.textContent : null);
const step = (id, kind, holder, more = {}) => ({ id, label: `Step ${id}`, kind, holder, ...more });

const settler = fetchSettler();
let port;

async function post(route, body) {
  const r = await rawRequest(port, 'POST', route, { headers: writeHeaders(SECRET), body: JSON.stringify(body) });
  assert.equal(r.status, 200, `setup: ${route} answered ${r.status}: ${r.body}`);
  return JSON.parse(r.body);
}

const get = (pathName, headers = { [SECRET_HEADER]: SECRET }) => rawRequest(port, 'GET', pathName, { headers });
const store = (key, fields) => post(`/api/mission/${key}`, { title: `Work ${key}`, phase: 'direct', state: 'working', ...fields });
const round = (mission, title, blocks, more = {}) => postBoard(port, SECRET, { title, mission, blocks, ...more });
const asks = (prompt = 'Which?', more = {}) => ({ kind: 'question', prompt, widget: 'single', options: [{ label: 'Yes' }, { label: 'No' }], ...more });
const send = (boardId, n) => post(`/api/board/${boardId}/submit`, { round: n, answers: [{ id: `q${n}`, status: 'answered', choice: 'Yes', note: '' }] });
const opened = async key => {
  const r = await get(`/track/${key}`);
  return [r.status, r.headers.location];
};

/** Mission `key`, whose session asked round 1, whose wait lapsed, then round 2. */
async function askedPast(key) {
  const by = { session: { pid: 73001, procStart: '2026-01-01T10:00:00Z' } };
  await store(key);
  const { boardId } = await round(key, 'Which shelf', [asks()], by);
  const board = readBoard(boardId, home);
  board.rounds[0].awaitDeadline = new Date(Date.now() - 1000).toISOString();
  writeBoard(board, home);
  assert.equal((await round(key, 'Which shelf, again', [asks()], { boardId, ...by })).round, 2, 'setup: a round of its own');
  return boardId;
}

async function served(key) {
  const r = await get(`/track/${key}/front`);
  assert.equal(r.status, 200, `setup: the front page of ${key} answered ${r.status}`);
  return parseHTML(r.body);
}

const part = (doc, name) => doc.querySelector(`div[data-front="${name}"]`);
const shown = doc => PARTS.filter(name => part(doc, name).innerHTML !== '');
const facts = doc => doc.querySelectorAll('dl.front-now dt').map((dt, i) => [text(dt), text(doc.querySelectorAll('dl.front-now dd')[i])]);
const cards = doc => doc.querySelectorAll('a.front-card').map(a => [a.getAttribute('data-card'), text(a.querySelector('b')), text(a.querySelector('small')), a.getAttribute('href')]);
const alerts = doc => doc.querySelectorAll('ul.front-alerts li').map(li => text(li.childNodes[0]).trim());
const buttons = doc => doc.querySelectorAll('div.front-acts button').map(text);
const takesComment = doc => !doc.querySelector('form.front-comment').hasAttribute('hidden');
const sessionShown = doc => !doc.querySelector('section.front-session').hasAttribute('hidden');

async function openTab(key, more = {}) {
  const tab = loadIndexAgainstDaemon(port, { secret: SECRET, html: (await get(`/track/${key}/front`)).body, stream: true, settler, ...more });
  await settler.settle();
  return tab;
}

const button = (doc, label) => doc.querySelectorAll('div.front-acts button').find(b => text(b) === label);
async function press(el) {
  el.dispatchEvent(new StandInEvent('click', { bubbles: true }));
  await settler.settle();
}
async function keyDown(el, name, more = {}) {
  el.dispatchEvent(new StandInEvent('keydown', { key: name, bubbles: true, cancelable: true, ...more }));
  await settler.settle();
}

const FLOW = 'flowchart LR\n  A[Loan asked] --> B{On shelf?}\n  B -->|no| C["Wait & tell"]';
const escaped = FLOW.replace(/&/g, '&amp;').replace(/>/g, '&gt;').replace(/</g, '&lt;');

async function main() {
  const daemon = await startServer({ home, port: 0, secret: SECRET });
  ({ port } = daemon);
  const { server } = daemon;
  try {
    await check('a mission opens on the round that has waited longest on the PM, of all its boards; with none waiting, and once it is finished, on its front page, whose own address opens it whatever waits', async () => {
      await store('OPENS');
      assert.deepEqual(await opened('OPENS'), [302, '/track/OPENS/front']);
      const by = pid => ({ session: { pid, procStart: '2026-01-01T10:00:00Z' } });
      const loose = await postBoard(port, SECRET, { title: 'First', blocks: [asks()], ...by(71000) });
      const { boardId } = await round('OPENS', 'Second', [asks()], by(71001));
      await round('OPENS', 'Third', [asks()], { boardId, ...by(71002) });
      const m = readMission('OPENS', home);
      writeMission({ ...m, boards: [...m.boards, { ...m.boards[0], id: loose.boardId }] }, home);
      assert.deepEqual(await opened('OPENS'), [302, `/b/${loose.boardId}#round:1`]);
      assert.equal(text((await served('OPENS')).querySelector('h2.front-title')), 'Work OPENS');
      await send(loose.boardId, 1);
      assert.deepEqual(await opened('OPENS'), [302, `/b/${boardId}#round:1`]);
      await send(boardId, 1);
      assert.deepEqual(await opened('OPENS'), [302, `/b/${boardId}#round:2`]);
      await send(boardId, 2);
      assert.deepEqual(await opened('OPENS'), [302, '/track/OPENS/front']);

      await store('ENDED');
      await round('ENDED', 'Left open', [asks()]);
      await store('ENDED', { state: 'released', phase: 'landing' });
      assert.deepEqual(await opened('ENDED'), [302, '/track/ENDED/front']);
      assert.deepEqual(cards(await served('ENDED')), [], 'a finished mission asks nothing');
    });

    await check('a mission opens on the question its session asked last, never on an older one of that session whose wait lapsed', async () => {
      const boardId = await askedPast('ASKED_PAST');
      assert.deepEqual(await opened('ASKED_PAST'), [302, `/b/${boardId}#round:2`]);
    });

    await check('a question its session has asked past is no open question on the front page', async () => {
      const boardId = await askedPast('COUNTED_PAST');
      assert.deepEqual(cards(await served('COUNTED_PAST')), [['question', 'Open question', 'Which shelf, again', `/b/${boardId}#round:2`]]);
    });

    await check('both addresses open under the browser\'s cookie, refuse a caller with none, and are a 404 for a key no mission holds', async () => {
      const cookie = { accept: 'text/html', cookie: sessionCookieHeader(SECRET) };
      for (const [address, status] of [['/track/OPENS', 302], ['/track/OPENS/front', 200]]) {
        assert.equal((await get(address, cookie)).status, status, address);
        const refused = await get(address, { accept: 'text/html' });
        assert.deepEqual([refused.status, refused.body.includes('Work OPENS')], [401, false], address);
      }
      for (const key of ['NOBODY', 'bad%20key']) {
        for (const end of ['', '/front']) assert.deepEqual([(await get(`/track/${key}${end}`, cookie)).status], [404], key + end);
      }
      assert.equal((await get('/track/OPENS/back', cookie)).status, 404);
    });

    await check('a mission that holds nothing yet has a front page: its title, state, key and phase, its phase in four marks, and no other part', async () => {
      await store('BARE', { phase: 'grill', state: 'waiting' });
      const doc = await served('BARE');
      assert.deepEqual(shown(doc), ['head', 'steps']);
      assert.deepEqual([text(doc.querySelector('h2.front-title')), doc.querySelectorAll('p.front-ident span').map(text), doc.querySelector('p.front-lead')],
        ['Work BARE', ['Waiting', 'BARE', 'grill'], null]);
      assert.deepEqual(doc.querySelectorAll('ol.front-phase li').map(l => [text(l.querySelector('b')), l.getAttribute('data-mark')]),
        [['Questions', 'lit'], ['Go page', 'to-come'], ['Build', 'to-come'], ['Landing', 'to-come']]);
      assert.equal(sessionShown(doc), false);
    });

    await check('it says what the mission is, what it waits on and what comes next, and for a parked one the line that resumes it', async () => {
      const said = { summary: 'Loans that nobody can lose', waitingOn: 'the shelf count', next: 'build the check' };
      await store('SAID', said);
      const doc = await served('SAID');
      assert.deepEqual([text(doc.querySelector('p.front-lead')), facts(doc)], [said.summary, [['Waits on', said.waitingOn], ['Next', said.next]]]);
      await store('SAID', { state: 'parked', waitingOn: null, next: 'resume at the third check' });
      assert.deepEqual(facts(await served('SAID')), [['Resume', 'resume at the third check']]);
    });

    await check('a day that is all a mission waits on or has next, or that opens it with its reason after, reads on its front page as every other day; one inside a sentence stays as it was written', async () => {
      await store('DAYS', { waitingOn: '2099-12-23', next: '2099-01-05, once the shelf is bound' });
      assert.deepEqual(facts(await served('DAYS')), [['Waits on', '23 Dec 2099'], ['Next', '2099-01-05, once the shelf is bound']]);
      await store('REASONED', { waitingOn: '2099-12-30, because the glue dries; 2099-12-31, because the paint does', next: 'the count; 2099-01-05, because the shelf is bound' });
      assert.deepEqual(facts(await served('REASONED')), [['Waits on', '30 Dec 2099, because the glue dries; 2099-12-31, because the paint does'], ['Next', 'the count; 2099-01-05, because the shelf is bound']]);
    });

    await check('a mission\'s state reads the same on its front page and in the outline beside it, on its boards and on its line in Boards, one retired as Retired and one released as Finished, retired after or not', async () => {
      await store('STATE');
      const { boardId } = await round('STATE', 'Shelves: a note', [{ kind: 'markdown', text: 'x' }]);
      const outlineSays = async at => text(parseHTML((await get(at)).body).querySelector('.outline-state'));
      const lineSays = async () => text(parseHTML((await get('/boards')).body).querySelectorAll('.mission-line').find(l => text(l.querySelector('.mission-line-title')) === 'Work STATE').querySelector('.line-state')).replace(/ \d+ \w+( \d{4})?$/, '');
      const said = [];
      for (const fields of [{ state: 'parked' }, { state: 'waiting', retiredAt: '2026-12-20T10:00:00Z' }, { state: 'released' }, { state: 'released', retiredAt: null }]) {
        await store('STATE', fields);
        said.push([text((await served('STATE')).querySelector('span.front-state')), await outlineSays('/track/STATE/front'), await outlineSays(`/b/${boardId}`), await lineSays()]);
      }
      assert.deepEqual(said, ['Parked', 'Retired', 'Finished', 'Finished'].map(word => [word, word, word, word]));
    });

    await check('its steps, each at the address another mission links to: what it reads, its reason or what it waits on, where the PM does it, its PR, and the day a done one was done; the current one marked', async () => {
      await store('OTHER');
      await post('/api/mission/OTHER/track', { steps: [step('ship', 'deploy', 'agent', { state: 'now' })] });
      await store('STEPS', { prs: [{ repo: 'service', number: 41, url: 'https://github.com/o/service/pull/41' }] });
      const now = new Date().toISOString();
      await post('/api/mission/STEPS/session', { pid: process.pid, id: 'front-steps' });
      await post('/api/mission/STEPS/track', { steps: [
        step('decide', 'script', 'agent', { state: 'done', doneAt: now }),
        step('build', 'script', 'agent', { state: 'now', reason: 'second review', pr: 'https://github.com/o/service/pull/41' }),
        step('own', 'apply', 'you', { waitsOn: 'step:build' }),
        step('held', 'script', 'other', { waitsOn: 'step:OTHER/ship' }),
        step('dated', 'check', 'clock', { waitsOn: 'date:2099-01-05' }),
        step('told', 'click', 'you', { state: 'waiting', waitsOn: 'two quiet weeks', open: 'https://console.example.com/windows' }),
        step('lost', 'script', 'other', { waitsOn: 'step:OTHER/nope' }),
      ] });
      const doc = await served('STEPS');
      const row = id => {
        const li = doc.querySelector(`li#step-${id}`);
        return ['small', 'b', 'span.front-step-reason', 'span.front-step-wait', '.mission-pr'].map(s => text(li.querySelector(s)));
      };
      assert.deepEqual(['decide', 'build', 'own', 'held', 'dated', 'told', 'lost'].map(row), [
        [`Done ${TODAY}`, 'Step decide', null, null, null],
        ['Agent is on it', 'Step build', 'second review', null, '○service #41'],
        ['You, later', 'Step own', null, 'after step 2: Step build', null],
        ['Other work', 'Step held', null, 'after Work OTHER, step 1: Step ship', null],
        ['On the clock', 'Step dated', null, 'after 5 Jan 2099', null],
        ['Waits on you', 'Step told', null, 'two quiet weeks', null],
        ['Broken link', 'Step lost', null, 'broken link: step:OTHER/nope', null],
      ]);
      const link = doc.querySelector('li#step-told a.front-step-open');
      assert.deepEqual([text(link), link.getAttribute('href')], ['Open console.example.com', 'https://console.example.com/windows']);
      assert.equal(doc.querySelector('li#step-held a').getAttribute('href'), '/track/OTHER/front#step-ship');
      assert.deepEqual(doc.querySelectorAll('li[aria-current="step"]').map(l => l.getAttribute('id')), ['step-build']);
      assert.equal(text(doc.querySelector('h3.front-hd small')), '1 of 7 done');
    });

    await check('the first graph of its newest go page stands with the way there, whether a page of the kit, a page\'s own markup or a diagram block holds it, and nothing else of that page; a go page without one is a link', async () => {
      const kit = `<div class="hood"><h2>Under the hood</h2><figure aria-label="A drawing"><svg></svg></figure><figure class="graph" aria-label="How a loan works. The shelf is read first."><pre class="mermaid">${escaped}</pre></figure><pre class="mermaid">graph TD\nX--&gt;Y</pre></div>`;
      const shapes = {
        KIT: [[{ kind: 'markdown', text: 'The story' }, { kind: 'html', html: kit }], 'How a loan works'],
        BLOCK: [[{ kind: 'mermaid', text: FLOW, title: 'The loan' }], 'The loan'],
        ASKED: [[asks('Start?', { action: 'fire', context: [{ kind: 'html', html: `<div class="big mermaid">${escaped}</div>` }] })], null],
      };
      for (const [key, [blocks, name]] of Object.entries(shapes)) {
        await store(key);
        await round(key, 'Loans: ready to build', [{ kind: 'mermaid', text: 'graph TD\n  Old --> Page' }]);
        const { boardId } = await round(key, 'Loans, again: ready to build', blocks);
        const doc = await served(key);
        const n = (await get(`/track/${key}/front`)).body.match(/#round:(\d+)">/)[1];
        const plan = part(doc, 'plan');
        assert.deepEqual([text(plan.querySelector('pre')), text(plan.querySelector('p')), plan.querySelector('a.front-open').getAttribute('href')],
          [FLOW, `${name ? `${name}, from` : 'From'} the go page, ${TODAY}`, `/b/${boardId}#round:${n}`], key);
        assert.equal(cards(doc).some(([kind]) => kind === 'go'), false, key);
      }
      await store('PLAIN');
      const { boardId } = await round('PLAIN', 'Loans: ready to build', [{ kind: 'markdown', text: 'No drawing.' }]);
      const doc = await served('PLAIN');
      assert.deepEqual([shown(doc).includes('plan'), cards(doc)], [false, [['go', 'Go page', `Posted ${TODAY}`, `/b/${boardId}#round:1`]]]);
    });

    await check('a go page\'s graph runs left to right on a wide window, whatever direction its source names, and top to bottom under 720px', async () => {
      await store('TURNS');
      const tab = await openTab('TURNS');
      const asked = [];
      tab.document.defaultView.mermaid = { initialize() {}, render: async (id, source) => { asked.push(source); return { svg: '<svg></svg>' }; } };
      try {
        for (const [width, sent, drawn] of [[1288, 'flowchart TB', 'flowchart LR'], [719, 'flowchart LR', 'flowchart TB']]) {
          tab.document.documentElement.clientWidth = width;
          asked.length = 0;
          await round('TURNS', 'Loans: ready to build', [{ kind: 'mermaid', text: `${sent}\n  Asked --> Lent` }]);
          tab.stream.dispatch('missions', '{}');
          await settler.settle();
          assert.deepEqual(asked[0]?.match(/^flowchart.*$/gm), [drawn], `${width}px`);
        }
      } finally {
        tab.restoreFetch();
      }
    });

    await check('a stage is read for its graph once, however often its page is, one with no graph too', () => {
      for (const [sha, html, name] of [['front-graph-1', `<figure aria-label="The loan"><pre class="mermaid">${escaped}</pre></figure>`, 'The loan'], ['front-graph-2', '<p>No mermaid here.</p>', undefined]]) {
        let reads = 0;
        const stage = { kind: 'html', round: 1, sha, get html() { reads += 1; return html; } };
        assert.equal(roundGraph([stage], 1)?.name, name);
        const first = reads;
        assert.equal(roundGraph([stage], 1)?.name, name);
        assert.equal(reads, first, sha);
      }
    });

    await check('its latest landing by number and brief, and its open question: the one that has waited longest named, how many there are, a Merge\'s round opened at its top', async () => {
      await store('LANDS', { phase: 'landing' });
      const at = pid => ({ session: { pid, procStart: '2026-01-01T10:00:00Z' } });
      const { boardId } = await round('LANDS', 'Loans: landing brief', [{ kind: 'markdown', text: 'Built.' }], at(72001));
      assert.deepEqual(cards(await served('LANDS')), [['landing', 'Landing', `Posted ${TODAY}`, `/b/${boardId}#round:1`]]);
      await round('LANDS', 'Loans: landing brief 2', [asks('Merge?', { action: 'merge' })], { boardId, ...at(72001) });
      assert.deepEqual(cards(await served('LANDS')), [['landing', 'Landing, second brief', 'Waits on your answer', `/b/${boardId}#round:2`],
        ['question', 'Open question', 'Loans: landing brief 2', `/b/${boardId}#round:2`]]);
      await round('LANDS', 'Two names to pick', [asks()], { boardId, ...at(72002) });
      assert.deepEqual(cards(await served('LANDS'))[1], ['question', '2 open questions', 'Loans: landing brief 2', `/b/${boardId}#round:2`]);
    });

    await check('the drawing engine, which runs an agent\'s graph in the page\'s own origin, is never handed a securityLevel, so its own strict one holds', async () => {
      await store('STRICT');
      await round('STRICT', 'Loans: ready to build', [{ kind: 'mermaid', text: FLOW }]);
      const tab = await openTab('STRICT');
      try {
        const configs = [];
        tab.document.defaultView.mermaid = {
          initialize(config) { configs.push(config); },
          async render(id) { return { svg: `<svg id="${id}"></svg>` }; },
        };
        await round('STRICT', 'Loans, again: ready to build', [{ kind: 'mermaid', text: 'flowchart LR\n  Shelf --> Desk' }]);
        tab.stream.dispatch('missions', '{}');
        await settler.settle();
        assert.ok(configs.length > 0, 'setup: the new graph was not drawn');
        assert.deepEqual(configs.filter(config => 'securityLevel' in config), []);
      } finally {
        tab.restoreFetch();
      }
    });

    await check('its pull requests, each a link with how its checks stand in words', async () => {
      const prs = ['green', 'red', 'open', 'draft', 'merged', 'closed', null].map((state, i) => ({ repo: 'service', number: i + 1, url: `https://github.com/o/service/pull/${i + 1}`, state }));
      await store('PRS', { prs: prs.map(({ state: _state, ...pr }) => pr) });
      const facts = prs.filter(pr => pr.state).map(({ repo, number, state }) => ({ repo, number, state, head: 'a'.repeat(40), checkedAt: new Date().toISOString() }));
      await post('/api/mission/PRS/facts', { prs: facts });
      const doc = await served('PRS');
      assert.deepEqual(doc.querySelectorAll('ul.front-prs li').map(li => text(li.children[1])),
        ['Checks green', 'Checks red', 'Checks not done', 'Draft', 'Merged', 'Closed without a merge', 'Checks not read yet']);
      assert.equal(doc.querySelector('ul.front-prs a').getAttribute('href'), 'https://github.com/o/service/pull/1');
    });

    await check('a session that needs /mission again, and each call an agent left for the PM and has not moved on from, newest first', async () => {
      const id = 'front-rejoin';
      await store('NEEDS', { hangs: [
        { agent: 'Checker', at: minutesAgo(200), outcome: 'reported' }, { agent: 'Builder', at: minutesAgo(120), outcome: 'reported' },
        { agent: 'Checker', at: minutesAgo(60), outcome: 'replaced' }, { agent: 'Walker', at: minutesAgo(5), outcome: 'reported' }, { agent: 'Reader', at: minutesAgo(3), outcome: 'resumed' }] });
      assert.deepEqual(alerts(await served('NEEDS')), ['Hung: Walker, 5 min ago, left for the PM', 'Hung: Builder, 2 h ago, left for the PM']);
      await store('NEEDS', { hangs: [] });
      const procStart = '2026-01-01T10:00:00Z';
      await post('/api/mission/NEEDS/session', { pid: process.pid, procStart, id });
      await post('/api/sessions', { intervalMs: 600_000, sessions: [{ id: `${id}-cleared`, pid: process.pid, procStart, kind: 'interactive', jobId: null, cwd: '/Users/pm/shed', login: null, name: null, status: 'idle', reason: null }] });
      try {
        assert.deepEqual(alerts(await served('NEEDS')), ['Session needs /mission again, just now']);
      } finally {
        await post('/api/sessions', { intervalMs: 600_000, sessions: [] });
        await post('/api/mission/NEEDS/leave', { id });
      }
    });

    await check('the command a session needs again has a copy button beside it, which copies its exact text and says so; a hung call has none', async () => {
      const id = 'front-copies';
      const procStart = '2026-01-01T10:00:00Z';
      await store('COPIES', { hangs: [{ agent: 'Walker', at: minutesAgo(5), outcome: 'reported' }] });
      await post('/api/mission/COPIES/session', { pid: process.pid, procStart, id });
      await post('/api/sessions', { intervalMs: 600_000, sessions: [{ id: `${id}-cleared`, pid: process.pid, procStart, kind: 'interactive', jobId: null, cwd: '/Users/pm/shed', login: null, name: null, status: 'idle', reason: null }] });
      const navigator = Object.getOwnPropertyDescriptor(globalThis, 'navigator');
      const copied = [];
      Object.defineProperty(globalThis, 'navigator', { configurable: true, value: { clipboard: { writeText: async words => { copied.push(words); } } } });
      const tab = await openTab('COPIES');
      const copies = () => tab.document.querySelectorAll('ul.front-alerts button').map(text);
      try {
        assert.deepEqual(copies(), ['Copy /mission COPIES']);
        await press(tab.document.querySelector('ul.front-alerts button'));
        assert.deepEqual([copied, copies()], [['/mission COPIES'], ['Copied']]);
      } finally {
        Object.defineProperty(globalThis, 'navigator', navigator);
        tab.restoreFetch();
        await post('/api/sessions', { intervalMs: 600_000, sessions: [] });
        await post('/api/mission/COPIES/leave', { id });
      }
    });

    await check('a live session takes a Stop, asked for twice, and a comment, each shown until it is passed on; a repaint keeps what is typed', async () => {
      await store('LIVE');
      await post('/api/mission/LIVE/session', { pid: process.pid, id: 'front-live' });
      const tab = await openTab('LIVE');
      const { document } = tab;
      const press = async label => {
        const button = document.querySelectorAll('div.front-acts button').find(b => text(b) === label);
        button.dispatchEvent(new StandInEvent('click', { bubbles: true }));
        await settler.settle();
      };
      const orders = () => JSON.parse(JSON.stringify(readMission('LIVE', home).orders || [])).map(o => [o.kind, o.text]);
      const lines = () => document.querySelectorAll('p.front-order').map(text);
      try {
        assert.deepEqual([buttons(document), takesComment(document), sessionShown(document)], [['Stop the session'], true, true]);
        const box = document.querySelector('textarea');
        box.value = 'Keep the old shelf';
        await store('LIVE', { next: 'moved on' });
        tab.stream.dispatch('missions', '{}');
        await settler.settle();
        assert.deepEqual([facts(document), box.value], [[['Next', 'moved on']], 'Keep the old shelf']);
        document.querySelector('form.front-comment').dispatchEvent(new StandInEvent('submit', { bubbles: true, cancelable: true }));
        await settler.settle();
        assert.deepEqual([orders(), lines(), box.value], [[['comment', 'Keep the old shelf']], ['Comment waiting for the Master Chief'], '']);
        await press('Stop the session');
        await press('Keep it working');
        assert.deepEqual([orders().length, buttons(document)], [1, ['Stop the session']]);
        await press('Stop the session');
        await press('Stop it');
        assert.deepEqual([orders()[1], lines(), buttons(document)],
          [['stop', undefined], ['Stop asked: waiting for the Master Chief to relay it', 'Comment waiting for the Master Chief'], []]);
        const relayed = readMission('LIVE', home).orders;
        for (const { id } of relayed) await post(`/api/mission/LIVE/order/${id}/ack`, {});
        assert.deepEqual((await served('LIVE')).querySelectorAll('p.front-order').map(text), ['Stop relayed: the session finishes its step, writes its Handoff and ends']);
      } finally {
        tab.restoreFetch();
      }
    });

    await check('Cmd+Enter in the comment sends it, and Escape takes back the question whether to stop', async () => {
      await store('KEYS');
      await post('/api/mission/KEYS/session', { pid: process.pid, id: 'front-keys' });
      const tab = await openTab('KEYS');
      const orders = () => (readMission('KEYS', home).orders || []).map(o => [o.kind, o.text]);
      const box = tab.document.querySelector('textarea');
      try {
        box.value = 'Keep the old shelf';
        await keyDown(box, 'Enter');
        assert.deepEqual([orders(), box.value], [[], 'Keep the old shelf'], 'Enter alone is a line break');
        await keyDown(box, 'Enter', { metaKey: true });
        assert.deepEqual([orders(), box.value], [[['comment', 'Keep the old shelf']], '']);
        await press(button(tab.document, 'Stop the session'));
        assert.deepEqual(buttons(tab.document), ['Stop it', 'Keep it working'], 'setup: it asks first');
        await keyDown(button(tab.document, 'Stop it'), 'Escape');
        assert.deepEqual([buttons(tab.document), orders().length], [['Stop the session'], 1]);
      } finally {
        tab.restoreFetch();
      }
    });

    await check('a comment or a Stop the daemon refuses says so on the page, which keeps what was typed and offers the Stop again', async () => {
      await store('REFUSED');
      await post('/api/mission/REFUSED/session', { pid: process.pid, id: 'front-refused' });
      const tab = await openTab('REFUSED', { noCookieFor: ['/api/mission/REFUSED/order'] });
      const { document } = tab;
      const said = () => document.querySelectorAll('p.mission-error').map(text);
      try {
        assert.deepEqual(said(), []);
        document.querySelector('textarea').value = 'Keep the old shelf';
        document.querySelector('form.front-comment').dispatchEvent(new StandInEvent('submit', { bubbles: true, cancelable: true }));
        await settler.settle();
        assert.deepEqual([said(), document.querySelector('textarea').value], [['Could not send the comment (401)'], 'Keep the old shelf']);
        await press(button(document, 'Stop the session'));
        await press(button(document, 'Stop it'));
        assert.deepEqual([said(), buttons(document), document.querySelectorAll('p.front-order').length], [['Could not send the stop (401)'], ['Stop the session'], 0]);
      } finally {
        tab.restoreFetch();
      }
    });

    await check('a session that is gone offers Check again in place of Stop and the comment, and reads as it is once checked', async () => {
      await store('GONE');
      await post('/api/mission/GONE/session', { pid: await deadPid(), id: 'front-gone' });
      const tab = await openTab('GONE');
      try {
        assert.deepEqual([text(tab.document.querySelector('div.front-act p')), buttons(tab.document), takesComment(tab.document)], ['Session gone, last seen just now', ['Check again'], false]);
        const m = readMission('GONE', home);
        writeMission({ ...m, session: { ...m.session, pid: process.pid } }, home);
        tab.document.querySelector('button[data-act="recheck"]').dispatchEvent(new StandInEvent('click', { bubbles: true }));
        await settler.settle();
        assert.deepEqual([buttons(tab.document), takesComment(tab.document)], [['Stop the session'], true]);
      } finally {
        tab.restoreFetch();
      }
    });

    await check('a mission whose session\'s turn is over and whose agents run says so on the step it prepares, or beside its state when no step does', async () => {
      const session = { id: 'front-runs', pid: process.pid, procStart: '2026-01-01T10:00:00Z' };
      await store('RUNS', { state: 'waiting' });
      await post('/api/mission/RUNS/session', session);
      await post('/api/mission/RUNS/track', { steps: [step('pick', 'click', 'you'), step('ship', 'deploy', 'agent')] });
      const read = async running => {
        await post('/api/sessions', { intervalMs: 600_000, sessions: [{ ...session, kind: 'bg', jobId: null, cwd: '/Users/pm/shed', login: null, name: null, status: 'idle', reason: null, ...(running ? { running } : {}) }] });
        const doc = await served('RUNS');
        return [...doc.querySelectorAll('p.front-ident span').map(text), text(doc.querySelector('li#step-pick small'))];
      };
      try {
        assert.deepEqual(await read({ agents: 3, commands: 0 }), ['Agent is on it', 'RUNS', 'direct', '3 agents at work']);
        assert.deepEqual(await read({ agents: 0, commands: 1 }), ['Agent is on it', 'RUNS', 'direct', 'Waits on a command it started']);
        assert.deepEqual(await read(), ['Waiting', 'RUNS', 'direct', 'Agent idle, nothing asked']);
        await post('/api/mission/RUNS/step/pick', { state: 'done' });
        assert.deepEqual(await read({ agents: 2, commands: 2 }), ['Agent is on it', 'RUNS', 'direct', '2 agents at work, 2 commands running', `Done ${TODAY}`]);
      } finally {
        await post('/api/sessions', { intervalMs: 600_000, sessions: [] });
        await post('/api/mission/RUNS/leave', { id: session.id });
      }
    });

    await check('a hand-started mission has a front page with no Stop and no comment, its session live', async () => {
      const session = { id: 'front-hand', pid: process.pid, procStart: '2026-01-01T10:00:00Z' };
      await post('/api/sessions', { intervalMs: 600_000, sessions: [{ ...session, kind: 'interactive', jobId: null, cwd: '/Users/pm/shed', login: null, name: null, status: 'busy', reason: null }] });
      try {
        await post('/api/mission/HAND/track', { steps: [step('sort', 'script', 'agent', { state: 'now' })], session: { id: session.id } });
        const doc = await served('HAND');
        assert.deepEqual([JSON.parse((await get('/api/mission/HAND')).body).live, sessionShown(doc), buttons(doc), takesComment(doc), text(doc.querySelector('li#step-sort b')), doc.querySelectorAll('p.front-ident span').map(text)],
          [true, false, [], false, 'Step sort', ['Waiting', 'started by hand']]);
      } finally {
        await post('/api/sessions', { intervalMs: 600_000, sessions: [] });
      }
    });

    await check('a mission whose stored board will not read opens, with what its other boards hold', async () => {
      await store('TORN');
      const { boardId } = await round('TORN', 'Loans: ready to build', [{ kind: 'mermaid', text: FLOW }]);
      const torn = `b_${'7'.repeat(32)}`;
      const m = readMission('TORN', home);
      writeMission({ ...m, boards: [{ ...m.boards[0], id: torn }, ...m.boards] }, home);
      writeFileSync(path.join(home, 'boards', `${torn}.json`), '{ "id": ');
      const realError = console.error;
      console.error = () => {};
      try {
        assert.deepEqual(await opened('TORN'), [302, '/track/TORN/front']);
        assert.equal(part(await served('TORN'), 'plan').querySelector('a').getAttribute('href'), `/b/${boardId}#round:1`);
        writeFileSync(path.join(home, 'boards', `${boardId}.json`), '{ "id": ');
        assert.deepEqual(shown(await served('TORN')), ['head', 'steps']);
      } finally {
        console.error = realError;
      }
    });

    await check('an open front page redraws on the stream\'s missions event with one read of its own address, only the parts that moved, and the outline beside it with them', async () => {
      await store('DRAWS', { next: 'first' });
      await round('DRAWS', 'Loans: ready to build', [{ kind: 'mermaid', text: FLOW }]);
      const tab = await openTab('DRAWS');
      const harnessFetch = globalThis.fetch;
      const reads = [];
      globalThis.fetch = (url, opts) => { reads.push(String(url)); return harnessFetch(url, opts); };
      try {
        const source = tab.document.querySelector('div.front-graph pre');
        const beside = () => ['.outline-head b', '.outline-item.is-current', '.outline-group[data-group="go"] .outline-label'].map(sel => text(tab.document.querySelector(sel)));
        assert.deepEqual(beside(), ['Work DRAWS', 'Front page', 'Go page']);
        await store('DRAWS', { next: 'second', title: 'Loans that draw' });
        reads.length = 0;
        tab.stream.dispatch('missions', '{}');
        await settler.settle();
        assert.deepEqual([facts(tab.document), reads.filter(u => u !== '/api/waiting')], [[['Next', 'second']], ['/track/DRAWS/front?parts']]);
        assert.ok(tab.document.querySelector('div.front-graph pre') === source, 'the graph is not drawn again');
        assert.deepEqual(beside(), ['Loans that draw', 'Front page', 'Go page']);
      } finally {
        globalThis.fetch = harnessFetch;
        tab.restoreFetch();
      }
    });
  } finally {
    server.close();
    server.closeIdleConnections?.();
    server.closeAllConnections?.();
  }
}

runMain('front-page', main, { cleanup: () => rmSync(workDir, { recursive: true, force: true }) });
