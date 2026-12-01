// The Missions view, the board's home page (`GET /`): a column per derived state with the
// queued shown under waiting, a card's Fire and Merge buttons only while a round on the
// mission's own board still asks for that answer, a click on Fire answering that round
// with option 0 and Merge a link to the round's merge question that answers nothing, Stop asked once and then posted as an order (a Cmd-click posts it at
// once), a note on a card posted as a comment order, and the columns re-read when the
// daemon-wide stream says a mission changed. Plus the question `action` field those buttons read, accepted and refused at
// post time.
//
// One layer: a real daemon on a temporary store and ephemeral port, the page it serves
// parsed by test/dom-stand-in.mjs, and the REAL indexScript run against it with its fetches
// sent to that daemon under the browser's session cookie (test/support.mjs's
// `loadIndexAgainstDaemon`, as test/check-index-live.mjs drives the boards list). What is
// asserted after a click is what the daemon stored, read back with the secret. Layout is
// test/browser-check-missions.mjs's, in a real Chrome.
//
// Rounds posted here wait on an answer and no board is ever opened, the stranded rule's
// shape: the PATH stub and the day-long grace keep any banner off the screen.

import assert from 'node:assert/strict';
import http from 'node:http';
import { mkdirSync, rmSync } from 'node:fs';
import path from 'node:path';
import { SECRET_HEADER } from '../src/secret.mjs';
import { startServer } from '../src/server.mjs';
import { readBoard, readMission } from '../src/store.mjs';
import { renderMissionsPage } from '../src/indexpage.mjs';
import { missionsOverview } from '../src/missions.mjs';
import { StandInEvent, fetchSettler, parseHTML } from './dom-stand-in.mjs';
import { check, deadPid, runMain, secretHome, writeStub, rawRequest, writeHeaders, pageHarness, postBoard } from './support.mjs';

const { loadIndexAgainstDaemon } = await pageHarness();

const { home: workDir, secret: SECRET } = secretHome('claude-board-missions-view-', { secret: 'f'.repeat(64), setHome: false });
const home = path.join(workDir, 'store');
mkdirSync(home, { recursive: true });
process.env.CLAUDE_BOARD_HOME = home;
process.env.CLAUDE_BOARD_STRANDED_GRACE_MS = String(24 * 60 * 60 * 1000);
const stubDir = path.join(workDir, 'bin');
writeStub(stubDir, 'osascript', '#!/bin/sh\nexit 0\n');
process.env.PATH = `${stubDir}:${process.env.PATH}`;

let port;
const settler = fetchSettler();

async function post(route, body) {
  const r = await rawRequest(port, 'POST', route, { headers: writeHeaders(SECRET), body: JSON.stringify(body) });
  return { status: r.status, body: r.body ? JSON.parse(r.body) : null };
}

async function mission(key) {
  const r = await rawRequest(port, 'GET', `/api/mission/${key}`, { headers: { [SECRET_HEADER]: SECRET } });
  assert.equal(r.status, 200, `setup: reading mission ${key}: ${r.body}`);
  return JSON.parse(r.body);
}

/** A mission with a session bound to `pid` (this process is alive for the whole file). */
async function liveMission(key, fields = {}) {
  assert.equal((await post(`/api/mission/${key}`, { title: key, phase: 'direct', state: 'working', ...fields })).status, 200);
  assert.equal((await post(`/api/mission/${key}/session`, { pid: process.pid, id: `sess-${key}` })).status, 200);
}

/** A round on `key`'s own board holding one question with `action`, beside an ordinary one. */
async function actionRound(key, action, labels) {
  const posted = await postBoard(port, SECRET, {
    title: `${key} board`,
    mission: key,
    blocks: [
      { kind: 'question', prompt: 'Go?', widget: 'single', action, options: labels.map(label => ({ label })) },
      { kind: 'question', prompt: 'Anything else?', widget: 'text' },
    ],
  });
  const board = readBoard(posted.boardId, home);
  const question = board.blocks.find(b => b.action === action);
  return { boardId: posted.boardId, round: question.round, questionId: question.id };
}

/** The served Missions page with the real indexScript running in it, its stream a stand-in
 * the check pushes real daemon events into. */
async function openMissionsTab() {
  const page = await rawRequest(port, 'GET', '/', { headers: { [SECRET_HEADER]: SECRET } });
  assert.equal(page.status, 200);
  const tab = loadIndexAgainstDaemon(port, { secret: SECRET, html: page.body, stream: true, settler });
  await settler.settle();
  return {
    document: tab.document,
    async push(name, data) {
      const listeners = tab.stream && tab.stream.listeners.get(name);
      assert.ok(listeners && listeners.length, `the Missions page must listen for '${name}' on the daemon-wide stream`);
      tab.stream.dispatch(name, JSON.stringify(data));
      await settler.settle();
    },
    async click(el) {
      assert.ok(el, 'setup: the element to click is on the page');
      el.dispatchEvent(new StandInEvent('click'));
      await settler.settle();
    },
    restoreFetch: tab.restoreFetch,
  };
}

const cardFor = (doc, key) => doc.querySelectorAll('article.mission-card').find(c => c.getAttribute('data-mission-key') === key) || null;
const actionButtons = card => card.querySelectorAll('.mission-act').map(b => ({ kind: b.getAttribute('data-action'), label: b.textContent }));

/** Column name to the keys its cards carry, in order, for every column on the page. */
function columns(doc) {
  const out = {};
  for (const col of doc.querySelectorAll('section.mission-col')) {
    out[col.getAttribute('data-col')] = col.querySelectorAll('article.mission-card').map(c => c.getAttribute('data-mission-key')).sort();
  }
  return out;
}

/** A second subscriber on `GET /api/events`, so a push fed to the page is one the daemon
 * really sent (the shape test/check-index-live.mjs's own wire stream has). */
function openWireStream() {
  const events = [];
  let raw = '';
  let pending = '';
  // Each wait is re-tried on every chunk the stream delivers, so it resolves on the frame
  // itself; the timeout only bounds a stream that never sends it.
  const waits = new Set();
  const req = http.request({
    host: '127.0.0.1', port, method: 'GET', path: '/api/events',
    headers: { host: `127.0.0.1:${port}`, [SECRET_HEADER]: SECRET },
  }, res => {
    res.setEncoding('utf8');
    res.on('data', chunk => {
      raw += chunk;
      pending += chunk;
      const frames = pending.split('\n\n');
      pending = frames.pop();
      for (const frame of frames) {
        const name = /^event: (.+)$/m.exec(frame);
        const data = /^data: (.*)$/m.exec(frame);
        if (name && data) events.push({ name: name[1], data: JSON.parse(data[1]) });
      }
      for (const wait of waits) wait();
    });
  });
  req.on('error', () => {});
  req.end();
  const until = (what, ready) => new Promise((resolve, reject) => {
    const timer = setTimeout(() => {
      waits.delete(wait);
      reject(new Error(`${what} never arrived: ${JSON.stringify(raw)}`));
    }, 30_000);
    const wait = () => {
      const hit = ready();
      if (!hit) return;
      waits.delete(wait);
      clearTimeout(timer);
      resolve(hit);
    };
    waits.add(wait);
    wait();
  });
  return {
    connected: () => until('the stream connecting', () => raw.includes(': connected') || null),
    next: name => until(`a '${name}' event`, () => {
      const i = events.findIndex(e => e.name === name);
      return i === -1 ? null : events.splice(i, 1)[0];
    }),
    close() { req.destroy(); },
  };
}

async function main() {
  const started = await startServer({ home, port: 0 });
  const { server } = started;
  port = started.port;
  try {
    await check('a question carries action fire or merge on a single widget; any other value, or another widget, is refused', async () => {
      const ok = await postBoard(port, SECRET, { title: 'Action accepted', blocks: [
        { kind: 'question', prompt: 'Fire?', widget: 'single', action: 'fire', options: [{ label: 'Fire' }, { label: 'Not yet' }] },
        { kind: 'question', prompt: 'Merge?', action: 'merge', options: [{ label: 'Merge' }] },
        { kind: 'question', prompt: 'Plain?', widget: 'single', options: [{ label: 'Yes' }] },
      ] });
      const stored = readBoard(ok.boardId, home).blocks.map(b => b.action);
      assert.deepEqual(stored, ['fire', 'merge', undefined]);

      for (const [block, message] of [
        [{ kind: 'question', prompt: 'Deploy?', widget: 'single', action: 'deploy', options: [{ label: 'Yes' }] },
          'unknown question action: "deploy" (expected one of fire, merge)'],
        [{ kind: 'question', prompt: 'Fire?', widget: 'multi', action: 'fire', options: [{ label: 'Yes' }] },
          "question action 'fire' needs widget 'single', not 'multi'"],
      ]) {
        const r = await post('/api/board', { title: 'Action refused', blocks: [block] });
        assert.equal(r.status, 400);
        assert.equal(r.body.error, message);
      }
    });

    // The fixtures the rest of the file shares: one mission per column, and queued.
    await liveMission('WORKING_ONE');
    await liveMission('WORKING_TWO', { summary: 'Wave 2 of 3', waitingOn: 'checks on #12', next: 'merge',
      prs: [{ repo: 'service', number: 12, url: 'https://github.com/o/service/pull/12' },
        { repo: 'service', number: 13, url: 'https://github.com/o/service/pull/13', state: 'green' },
        { repo: 'service', number: 14, url: 'https://github.com/o/service/pull/14' }] });
    assert.equal((await post('/api/mission/WORKING_TWO/facts', { prs: [
      { repo: 'service', number: 12, state: 'green', head: 'a1b2c3', checkedAt: new Date().toISOString() },
      { repo: 'service', number: 13, state: 'red', head: 'd4e5f6', checkedAt: new Date().toISOString() },
      { repo: 'service', number: 14, state: 'closed', head: '0c1d2e', checkedAt: new Date().toISOString() },
    ] })).status, 200);
    assert.equal((await post('/api/mission/WAITING_ONE', { title: 'Waiting one', state: 'waiting', phase: 'landing',
      prs: [{ repo: 'admin', number: 7, url: 'javascript:alert(1)', state: 'open' }] })).status, 200);
    assert.equal((await post('/api/mission/QUEUED_ONE', { title: 'Queued one', state: 'queued', phase: 'direct' })).status, 200);
    assert.equal((await post('/api/mission/RELEASED_ONE', { title: 'Released one', state: 'released', phase: 'landing' })).status, 200);
    assert.equal((await post('/api/mission/STALLED_ONE', { title: 'Stalled one', state: 'working', phase: 'direct' })).status, 200);
    assert.equal((await post('/api/mission/STALLED_ONE/session', { pid: await deadPid() })).status, 200);
    const parkedBoard = await postBoard(port, SECRET, { title: 'Parked board', mission: 'PARKED_ONE', blocks: [{ kind: 'markdown', text: 'Shown.' }] });
    assert.equal((await post('/api/mission/PARKED_ONE', { title: 'Parked one', state: 'working', phase: 'direct' })).status, 200);
    assert.equal((await post('/api/mission/PARKED_ONE/session', { pid: await deadPid() })).status, 200);
    assert.equal((await post('/api/mission/PARKED_ONE', { state: 'parked', waitingOn: 'PostgreSQL lands', next: 'start PARKED_ONE' })).status, 200);
    const needsBoard = await postBoard(port, SECRET, { title: 'Needs board', mission: 'NEEDS_ONE',
      blocks: [{ kind: 'question', prompt: 'Which?', widget: 'single', options: [{ label: 'A' }, { label: 'B' }] }] });
    // Retired (ADR 147), each with a round still asking and its session gone: one with a PR
    // open, one with its only PR merged and its waitingOn left from before.
    const retiredAt = '2026-11-03T15:45:01Z';
    for (const [key, number, fact] of [['RETIRED_OPEN', 21, 'open'], ['RETIRED_DONE', 22, 'merged']]) {
      assert.equal((await post(`/api/mission/${key}`, { title: key, state: 'working', phase: 'landing', waitingOn: 'round 3', retiredAt,
        prs: [{ repo: 'service', number, url: `https://github.com/o/service/pull/${number}` }] })).status, 200);
      assert.equal((await post(`/api/mission/${key}/session`, { pid: await deadPid() })).status, 200);
      assert.equal((await post(`/api/mission/${key}/facts`, { prs: [{ repo: 'service', number, state: fact, head: 'a1b2c3' }] })).status, 200);
      await postBoard(port, SECRET, { title: `${key} board`, mission: key,
        blocks: [{ kind: 'question', prompt: 'Import?', widget: 'single', options: [{ label: 'Yes' }, { label: 'No' }] }] });
    }

    const expected = {
      'needs-you': ['NEEDS_ONE'],
      working: ['WORKING_ONE', 'WORKING_TWO'],
      waiting: ['QUEUED_ONE', 'RETIRED_OPEN', 'WAITING_ONE'],
      parked: ['PARKED_ONE'],
      stalled: ['STALLED_ONE'],
      released: ['RELEASED_ONE'],
    };

    await check('each mission shows in its derived state\'s column, queued and retired with open work under waiting, parked in its own column with what it waits for and its resume line, retired with none nowhere, on first paint and once live', async () => {
      const page = await rawRequest(port, 'GET', '/', { headers: { [SECRET_HEADER]: SECRET } });
      const served = parseHTML(page.body);
      assert.deepEqual(columns(served), expected);
      assert.deepEqual(served.querySelectorAll('h2.mission-col-head span.mission-badge').map(n => n.textContent),
        ['Needs you', 'Working', 'Waiting', 'Parked', 'Stalled', 'Released'], 'the last column reads Released (ADR 130)');
      const parked = cardFor(served, 'PARKED_ONE');
      assert.deepEqual(parked.querySelectorAll('p.mission-fact').map(n => [n.querySelector('span.mission-label').textContent, n.textContent]),
        [['Waiting on', 'Waiting onPostgreSQL lands'], ['Resume', 'Resumestart PARKED_ONE']], 'its session gone on purpose, never said to have gone');
      assert.equal(parked.querySelector('span.mission-tag'), null, 'its column says Parked, so no tag repeats it');
      assert.equal(parked.querySelector('a.mission-link').getAttribute('href'), `/b/${parkedBoard.boardId}`);
      assert.equal(cardFor(served, 'QUEUED_ONE').querySelector('span.mission-tag').textContent, 'Queued');
      const retired = cardFor(served, 'RETIRED_OPEN');
      assert.deepEqual([retired.querySelector('span.mission-tag').textContent, retired.querySelector('span.mission-tag').getAttribute('title')],
        ['Retired', `Retired ${retiredAt}`], 'a retired card is tagged so, the time in its tooltip');
      assert.equal(retired.querySelector('p[data-gone]'), null, 'its session is expected to be gone, so the card never says it went');
      assert.equal(served.querySelector('p.empty-state'), null, 'no empty state once a mission exists');

      const tab = await openMissionsTab();
      try {
        assert.deepEqual(columns(tab.document), expected);
        const card = cardFor(tab.document, 'WORKING_TWO');
        assert.equal(card.querySelector('b.mission-title').textContent, 'WORKING_TWO');
        assert.equal(card.querySelector('span.mission-key').textContent, 'direct', 'a title that is the key is not said twice');
        assert.equal(cardFor(tab.document, 'WAITING_ONE').querySelector('span.mission-key').textContent, 'WAITING_ONE / landing');
        assert.equal(card.querySelector('p.mission-summary').textContent, 'Wave 2 of 3');
        assert.deepEqual(card.querySelectorAll('p.mission-fact').map(n => [n.querySelector('span.mission-label').textContent, n.textContent]),
          [['Waiting on', 'Waiting onchecks on #12'], ['Next', 'Nextmerge']]);
        const prs = card.querySelectorAll('a.mission-pr');
        assert.equal(prs[0].getAttribute('href'), 'https://github.com/o/service/pull/12');
        assert.deepEqual(prs.map(p => [p.textContent, p.getAttribute('data-state'), p.getAttribute('title')]), [
          ['✓service #12', 'green', 'service #12: green'],
          ['✕service #13', 'red', 'service #13: red'],
          ['⊘service #14', 'closed', 'service #14: closed'],
        ], 'each PR shows its state from the facts, the session\'s green on #13 left unread, #14 closed without merging');
        const odd = cardFor(tab.document, 'WAITING_ONE').querySelector('.mission-pr');
        assert.deepEqual([odd.tagName, odd.getAttribute('href'), odd.textContent, odd.getAttribute('data-state')], ['SPAN', null, '○admin #7', 'checking'],
          'a url that is not a web address is shown, never linked, and with no fact yet the PR is checking');
        const needs = cardFor(tab.document, 'NEEDS_ONE');
        assert.deepEqual([needs.querySelector('b.mission-title a.mission-link').getAttribute('href'), needs.getAttribute('tabindex')],
          [`/b/${needsBoard.boardId}#round:1`, null], 'the card\'s title is the link to the round waiting on the PM, the one stop for Tab');
        assert.equal(needs.querySelector('a.mission-btn'), null, 'no Open board button');
        assert.ok(cardFor(tab.document, 'WORKING_ONE').querySelector('button.mission-stop'), 'a live session offers Stop');
        assert.equal(cardFor(tab.document, 'STALLED_ONE').querySelector('button.mission-stop'), null, 'a stalled one does not');
        const gone = cardFor(tab.document, 'STALLED_ONE').querySelector('p[data-gone]');
        assert.deepEqual([gone.textContent, gone.getAttribute('title')], ['Session gone, last seen just now', `Last seen ${(await mission('STALLED_ONE')).session.seenAt}`],
          'a gone session says so, with the time it was last seen');
        assert.equal(cardFor(tab.document, 'STALLED_ONE').querySelector('button[data-recheck]').textContent, 'Check again');
        assert.equal(card.querySelector('p[data-gone]'), null, 'a live one does not');
        assert.equal(card.querySelector('button[data-recheck]'), null);
        assert.equal(cardFor(tab.document, 'RELEASED_ONE').querySelector('button.mission-stop'), null);
      } finally {
        tab.restoreFetch();
      }
    });

    for (const [kind, label, labels] of [['fire', 'Fire', ['Fire /direct', 'Not yet']]]) {
      await check(`${label} shows while the round asks for it, and a click answers that round with option 0, recorded on the mission as a card's Fire`, async () => {
        const key = `${kind.toUpperCase()}_CLICK`;
        await liveMission(key);
        const { boardId, round, questionId } = await actionRound(key, kind, labels);
        const tab = await openMissionsTab();
        try {
          const card = cardFor(tab.document, key);
          assert.deepEqual(actionButtons(card), [{ kind, label }]);
          assert.equal(card.querySelector('a.mission-link').getAttribute('href'), `/b/${boardId}#round:${round}`, 'the card opens the round waiting on the PM');
          assert.equal(card.querySelector('a.mission-btn'), null, 'no Open round button');
          await tab.click(card.querySelector('button.mission-act'));

          const board = readBoard(boardId, home);
          assert.equal(board.rounds.find(r => r.n === round).status, 'sent');
          assert.deepEqual(board.answers[questionId], { id: questionId, status: 'answered', choice: labels[0], note: '' });
          const { fire } = await mission(key);
          assert.equal(fire?.by, 'card', `the click records a card's Fire: ${JSON.stringify(fire)}`);
          assert.deepEqual(actionButtons(cardFor(tab.document, key)), [], 'the answered round offers the button no more');
          assert.equal(cardFor(tab.document, key).querySelector('p.mission-error'), null);
        } finally {
          tab.restoreFetch();
        }
      });
    }

    // ADR 142: Merge opens the brief at its merge question and answers nothing.
    await check('Merge shows while the round asks for it as a link to that round\'s merge question, and a click posts nothing', async () => {
      await liveMission('MERGE_CLICK');
      const { boardId, round, questionId } = await actionRound('MERGE_CLICK', 'merge', ['Merge both', 'Hold']);
      const tab = await openMissionsTab();
      const sent = [];
      const pageFetch = globalThis.fetch;
      globalThis.fetch = (url, opts) => { sent.push([(opts && opts.method) || 'GET', url]); return pageFetch(url, opts); };
      try {
        const card = cardFor(tab.document, 'MERGE_CLICK');
        assert.deepEqual(actionButtons(card), [{ kind: 'merge', label: 'Merge' }]);
        const merge = card.querySelector('.mission-act');
        assert.deepEqual([merge.tagName, merge.getAttribute('href')], ['A', `/b/${boardId}#question:${round}:${questionId}`]);
        await tab.click(merge);

        assert.deepEqual(sent.filter(([method]) => method !== 'GET'), [], 'the click posts no answer');
        const board = readBoard(boardId, home);
        assert.equal(board.rounds.find(r => r.n === round).status, 'open');
        assert.equal(board.answers[questionId], undefined);
        assert.equal((await mission('MERGE_CLICK')).fire, undefined, 'a Merge records no Fire');
        assert.deepEqual(actionButtons(cardFor(tab.document, 'MERGE_CLICK')), [{ kind: 'merge', label: 'Merge' }], 'the round still asks, so Merge stays');
      } finally {
        globalThis.fetch = pageFetch;
        tab.restoreFetch();
      }
    });

    await check('Check again on a gone session\'s card posts its recheck and re-reads the columns', async () => {
      const tab = await openMissionsTab();
      const sent = [];
      const pageFetch = globalThis.fetch;
      globalThis.fetch = (url, opts) => { sent.push([(opts && opts.method) || 'GET', url]); return pageFetch(url, opts); };
      try {
        await tab.click(cardFor(tab.document, 'STALLED_ONE').querySelector('button[data-recheck]'));
        assert.deepEqual(sent, [['POST', '/api/mission/STALLED_ONE/recheck'], ['GET', '/api/missions']]);
        const card = cardFor(tab.document, 'STALLED_ONE');
        assert.equal(card.querySelector('p.mission-error'), null, 'the daemon took the recheck from the page');
        assert.ok(card.querySelector('p[data-gone]'), 'still gone, so still said');
      } finally {
        globalThis.fetch = pageFetch;
        tab.restoreFetch();
      }
    });

    await check('a round sent from its board, or abandoned, takes the button off the card', async () => {
      await liveMission('SENT_ELSEWHERE');
      const sent = await actionRound('SENT_ELSEWHERE', 'merge', ['Merge', 'Hold']);
      await liveMission('ABANDONED');
      const abandoned = await actionRound('ABANDONED', 'fire', ['Fire', 'Not yet']);
      const tab = await openMissionsTab();
      const wire = openWireStream();
      try {
        await wire.connected();
        assert.deepEqual(actionButtons(cardFor(tab.document, 'SENT_ELSEWHERE')), [{ kind: 'merge', label: 'Merge' }]);
        assert.deepEqual(actionButtons(cardFor(tab.document, 'ABANDONED')), [{ kind: 'fire', label: 'Fire' }]);

        const r = await post(`/api/board/${sent.boardId}/submit`, { round: sent.round,
          answers: [{ id: sent.questionId, status: 'answered', choice: 'Hold', note: '' }] });
        assert.equal(r.status, 200);
        assert.equal((await post(`/api/board/${abandoned.boardId}/abandon`, {})).status, 200);
        await tab.push('waiting', (await wire.next('waiting')).data);
        assert.deepEqual(actionButtons(cardFor(tab.document, 'SENT_ELSEWHERE')), []);
        assert.deepEqual(actionButtons(cardFor(tab.document, 'ABANDONED')), []);
      } finally {
        wire.close();
        tab.restoreFetch();
      }
    });

    await check('Stop asks once, then posts a stop order, and the card says so until the order is acked', async () => {
      await liveMission('STOP_ME');
      const tab = await openMissionsTab();
      const wire = openWireStream();
      try {
        await wire.connected();
        await tab.click(cardFor(tab.document, 'STOP_ME').querySelector('button.mission-stop'));
        const asking = cardFor(tab.document, 'STOP_ME');
        assert.equal(asking.querySelector('p.mission-confirm-text').textContent,
          'Stop this session? It finishes its step, writes its Handoff and ends.');
        assert.deepEqual(asking.querySelectorAll('div.mission-confirm button').map(b => [b.textContent, b.getAttribute('aria-label')]),
          [['Stop', 'Stop this session'], ['Keep', 'Keep it working']]);
        assert.deepEqual((await mission('STOP_ME')).orders, [], 'the first click only asks');

        await tab.click(asking.querySelector('button.mission-stop-confirm'));
        const orders = (await mission('STOP_ME')).orders;
        assert.deepEqual(orders.map(o => [o.kind, o.by, o.relayedAt]), [['stop', 'card', undefined]]);
        let card = cardFor(tab.document, 'STOP_ME');
        assert.equal(card.querySelector('p.mission-order').textContent, 'Stop asked: waiting for the Master Chief to relay it');
        assert.equal(card.querySelector('button.mission-stop'), null, 'no second Stop while one is on its way');
        assert.equal(card.querySelector('div.mission-confirm'), null);

        assert.equal((await post(`/api/mission/STOP_ME/order/${orders[0].id}/ack`, {})).status, 200);
        await wire.next('missions'); // the order's own broadcast, from the click
        await tab.push('missions', (await wire.next('missions')).data);
        card = cardFor(tab.document, 'STOP_ME');
        assert.equal(card.querySelector('p.mission-order').textContent, 'Stop relayed: the session finishes its step, writes its Handoff and ends');
      } finally {
        wire.close();
        tab.restoreFetch();
      }
    });

    await check('the PM\'s newest order shows on its card as sent, then as seen once the bound session marks it', async () => {
      await liveMission('PM_SEEN');
      const first = (await post('/api/mission/PM_SEEN/order', { kind: 'pm', text: 'Wait for the review.' })).body.order;
      const tab = await openMissionsTab();
      const wire = openWireStream();
      try {
        await wire.connected();
        assert.deepEqual(cardFor(tab.document, 'PM_SEEN').querySelectorAll('p.mission-order').map(p => p.textContent), ['PM\u2019s order sent, not seen yet']);
        assert.equal((await post(`/api/mission/PM_SEEN/order/${first.id}/seen`, { id: 'sess-PM_SEEN' })).status, 200);
        await tab.push('missions', (await wire.next('missions')).data);
        assert.deepEqual(cardFor(tab.document, 'PM_SEEN').querySelectorAll('p.mission-order').map(p => p.textContent), ['PM\u2019s order seen']);
      } finally {
        wire.close();
        tab.restoreFetch();
      }
    });

    await check('a Cmd-click on Stop posts one stop order at once, with no question, and leaves no Stop to click while the order is out', async () => {
      await liveMission('STOP_AT_ONCE');
      const tab = await openMissionsTab();
      try {
        const stop = cardFor(tab.document, 'STOP_AT_ONCE').querySelector('button.mission-stop');
        assert.equal(stop.getAttribute('title'), 'Stop: finish the step, hand off, end. Cmd-click stops at once');
        stop.dispatchEvent(new StandInEvent('click', { metaKey: true, button: 0 }));
        const sending = cardFor(tab.document, 'STOP_AT_ONCE');
        assert.equal(sending.querySelector('p.mission-order').textContent, 'Stop asked: waiting for the Master Chief to relay it',
          'the card says so while the order is in flight');
        assert.equal(sending.querySelector('button.mission-stop'), null, 'no Stop left to click while it is in flight');
        await settler.settle();
        assert.deepEqual((await mission('STOP_AT_ONCE')).orders.map(o => [o.kind, o.by]), [['stop', 'card']]);
        const card = cardFor(tab.document, 'STOP_AT_ONCE');
        assert.equal(card.querySelector('div.mission-confirm'), null, 'no question');
        assert.equal(card.querySelector('p.mission-order').textContent, 'Stop asked: waiting for the Master Chief to relay it');
        assert.equal(card.querySelector('button.mission-stop'), null, 'no second Stop while one is on its way');
      } finally {
        tab.restoreFetch();
      }
    });

    await check('a Stop click with Ctrl, Shift or Alt held only asks, as a plain one does', async () => {
      for (const held of ['ctrlKey', 'shiftKey', 'altKey']) {
        const key = `STOP_${held.toUpperCase()}`;
        await liveMission(key);
        const tab = await openMissionsTab();
        try {
          const stop = cardFor(tab.document, key).querySelector('button.mission-stop');
          stop.dispatchEvent(new StandInEvent('click', { [held]: true, button: 0 }));
          await settler.settle();
          assert.ok(cardFor(tab.document, key).querySelector('div.mission-confirm'), `${held}: the question shows`);
          assert.deepEqual((await mission(key)).orders, [], `${held}: nothing is posted`);
        } finally {
          tab.restoreFetch();
        }
      }
    });

    await check('Keep closes the Stop question and posts nothing', async () => {
      await liveMission('STOP_KEPT');
      const tab = await openMissionsTab();
      try {
        await tab.click(cardFor(tab.document, 'STOP_KEPT').querySelector('button.mission-stop'));
        await tab.click(cardFor(tab.document, 'STOP_KEPT').querySelector('button.mission-stop-cancel'));
        assert.equal(cardFor(tab.document, 'STOP_KEPT').querySelector('div.mission-confirm'), null);
        assert.deepEqual((await mission('STOP_KEPT')).orders, []);
      } finally {
        tab.restoreFetch();
      }
    });

    await check('with Comment on, a note on a card posts a comment order for that mission', async () => {
      await liveMission('COMMENT_ME');
      const tab = await openMissionsTab();
      try {
        const toggle = tab.document.querySelector('button#comment-mode-toggle');
        assert.equal(toggle.getAttribute('disabled'), null, 'Comment is on offer while a card is shown');
        await tab.click(cardFor(tab.document, 'COMMENT_ME').querySelector('b.mission-title'));
        assert.equal(cardFor(tab.document, 'COMMENT_ME').querySelector('textarea'), null, 'with Comment off a click opens nothing');

        await tab.click(toggle);
        assert.equal(toggle.getAttribute('aria-pressed'), 'true');
        assert.ok(tab.document.body.classList.contains('comment-mode'));
        await tab.click(cardFor(tab.document, 'COMMENT_ME').querySelector('b.mission-title'));
        const box = cardFor(tab.document, 'COMMENT_ME').querySelector('textarea.mission-comment-text');
        assert.equal(box.getAttribute('aria-label'), 'Comment for COMMENT_ME');
        box.value = 'Split the second PR before merging';
        box.dispatchEvent(new StandInEvent('input'));
        await tab.click(cardFor(tab.document, 'COMMENT_ME').querySelector('button.mission-comment-send'));

        assert.deepEqual((await mission('COMMENT_ME')).orders.map(o => [o.kind, o.text, o.by]),
          [['comment', 'Split the second PR before merging', 'card']]);
        const card = cardFor(tab.document, 'COMMENT_ME');
        assert.equal(card.querySelector('textarea'), null, 'the note closes once sent');
        assert.equal(card.querySelector('p.mission-order').textContent, 'Comment waiting for the Master Chief');
        assert.deepEqual((await mission('WORKING_ONE')).orders, [], 'no other mission got it');
      } finally {
        tab.restoreFetch();
      }
    });

    /** A tab with Comment on and `key`'s note open, holding `text`. */
    async function openNote(key, text) {
      const tab = await openMissionsTab();
      await tab.click(tab.document.querySelector('button#comment-mode-toggle'));
      await tab.click(cardFor(tab.document, key).querySelector('b.mission-title'));
      const box = cardFor(tab.document, key).querySelector('textarea.mission-comment-text');
      box.value = text;
      box.dispatchEvent(new StandInEvent('input'));
      return tab;
    }

    await check('a comment the daemon refuses shows its error on the open note, which keeps its text', async () => {
      await liveMission('COMMENT_REFUSED');
      const text = 'x'.repeat(4097);
      const tab = await openNote('COMMENT_REFUSED', text);
      try {
        await tab.click(cardFor(tab.document, 'COMMENT_REFUSED').querySelector('button.mission-comment-send'));
        assert.deepEqual((await mission('COMMENT_REFUSED')).orders, [], 'setup: a comment over 4096 bytes is refused');
        const card = cardFor(tab.document, 'COMMENT_REFUSED');
        assert.equal(card.querySelector('p.mission-error').textContent, 'Could not send the comment (400)');
        assert.equal(card.querySelector('textarea.mission-comment-text').value, text, 'the note stays open with what was written');
        assert.equal(card.querySelector('button.mission-comment-send').getAttribute('disabled'), null, 'and can be sent again');
      } finally {
        tab.restoreFetch();
      }
    });

    await check('with a note open on the card, Stop asks there and Keep shuts the question, the note keeping its text', async () => {
      await liveMission('STOP_NOTED');
      const tab = await openNote('STOP_NOTED', 'Half a thought');
      try {
        await tab.click(cardFor(tab.document, 'STOP_NOTED').querySelector('button.mission-stop'));
        let card = cardFor(tab.document, 'STOP_NOTED');
        assert.equal(card.querySelector('p.mission-confirm-text').textContent,
          'Stop this session? It finishes its step, writes its Handoff and ends.');
        assert.equal(card.querySelector('button.mission-stop').getAttribute('aria-expanded'), 'true');
        assert.deepEqual((await mission('STOP_NOTED')).orders, [], 'the click only asks');

        await tab.click(card.querySelector('button.mission-stop-cancel'));
        card = cardFor(tab.document, 'STOP_NOTED');
        assert.equal(card.querySelector('div.mission-confirm'), null);
        assert.equal(card.querySelector('button.mission-stop').getAttribute('aria-expanded'), 'false');
        assert.equal(card.querySelector('textarea.mission-comment-text').value, 'Half a thought');
        assert.deepEqual((await mission('STOP_NOTED')).orders, []);
      } finally {
        tab.restoreFetch();
      }
    });

    await check('a second click on Send while the first is out sends nothing more, and Send is disabled meanwhile', async () => {
      await liveMission('COMMENT_TWICE');
      const tab = await openNote('COMMENT_TWICE', 'Once only');
      try {
        const send = cardFor(tab.document, 'COMMENT_TWICE').querySelector('button.mission-comment-send');
        send.dispatchEvent(new StandInEvent('click'));
        assert.equal(send.getAttribute('disabled'), '', 'Send is disabled while its request is out');
        // The stand-in delivers a click to a disabled button, which a browser would not.
        send.dispatchEvent(new StandInEvent('click'));
        await settler.settle();
        assert.deepEqual((await mission('COMMENT_TWICE')).orders.map(o => [o.kind, o.text]), [['comment', 'Once only']]);
        assert.equal(cardFor(tab.document, 'COMMENT_TWICE').querySelector('textarea'), null, 'the note closes once sent');
      } finally {
        tab.restoreFetch();
      }
    });

    await check('a missions event on the daemon-wide stream re-reads the columns', async () => {
      const tab = await openMissionsTab();
      const wire = openWireStream();
      try {
        await wire.connected();
        assert.equal(cardFor(tab.document, 'ARRIVES_LATE'), null);
        assert.equal((await post('/api/mission/ARRIVES_LATE', { title: 'Arrives late', state: 'waiting', phase: 'grill' })).status, 200);
        await tab.push('missions', (await wire.next('missions')).data);
        assert.ok(columns(tab.document).waiting.includes('ARRIVES_LATE'));
        assert.equal(tab.document.querySelector('section.mission-col[data-col="waiting"] span.mission-col-count').textContent,
          String(columns(tab.document).waiting.length));
      } finally {
        wire.close();
        tab.restoreFetch();
      }
    });
    await check('Stop and comment on a tab card post orders to that session, and the card says each waits for the Master Chief until relayed (ADR 131)', async () => {
      const snapshot = sessions => post('/api/sessions', { intervalMs: 30000, sessions });
      const listed = { id: 'tab-orders', pid: 50101, procStart: '2026-10-29T08:00:00Z', kind: 'interactive', jobId: null, cwd: '/Users/pm/Documents/arkivia', login: '/Users/pm/.claude', name: 'catchup', status: 'idle', reason: null };
      const tabOrders = async () => {
        const r = await rawRequest(port, 'GET', '/api/missions', { headers: { [SECRET_HEADER]: SECRET } });
        return JSON.parse(r.body).tabs.find(t => t.id === listed.id).orders;
      };
      const key = `tab:${listed.id}`;
      assert.equal((await snapshot([listed])).status, 200);
      const tab = await openMissionsTab();
      const wire = openWireStream();
      try {
        await wire.connected();
        await tab.click(tab.document.querySelector('button#comment-mode-toggle'));
        await tab.click(cardFor(tab.document, key).querySelector('b.mission-title'));
        const box = cardFor(tab.document, key).querySelector('textarea.mission-comment-text');
        assert.equal(box.getAttribute('aria-label'), 'Comment for catchup');
        box.value = 'Park the rollout until Monday';
        box.dispatchEvent(new StandInEvent('input'));
        await tab.click(cardFor(tab.document, key).querySelector('button.mission-comment-send'));
        assert.deepEqual((await tabOrders()).map(o => [o.kind, o.text]), [['comment', 'Park the rollout until Monday']]);
        assert.equal(cardFor(tab.document, key).querySelector('p.mission-order').textContent, 'Comment waiting for the Master Chief');

        await tab.click(cardFor(tab.document, key).querySelector('button.mission-stop'));
        assert.equal(cardFor(tab.document, key).querySelector('p.mission-confirm-text').textContent,
          'Stop this session? It finishes its step, writes its Handoff and ends.');
        assert.equal((await tabOrders()).length, 1, 'the first Stop click only asks');
        await tab.click(cardFor(tab.document, key).querySelector('button.mission-stop-confirm'));
        const orders = await tabOrders();
        assert.deepEqual(orders.map(o => [o.kind, o.relayedAt]), [['comment', undefined], ['stop', undefined]]);
        let card = cardFor(tab.document, key);
        assert.deepEqual(card.querySelectorAll('p.mission-order').map(p => p.textContent),
          ['Stop asked: waiting for the Master Chief to relay it', 'Comment waiting for the Master Chief']);
        assert.equal(card.querySelector('button.mission-stop'), null, 'no second Stop while one is on its way');
        assert.deepEqual((await mission('WORKING_ONE')).orders, [], 'no mission got either order');

        assert.equal((await post(`/api/session/${listed.id}/order/${orders[1].id}/ack`, {})).status, 200);
        await tab.push('missions', (await wire.next('missions')).data);
        card = cardFor(tab.document, key);
        assert.equal(card.querySelector('p.mission-order').textContent, 'Stop relayed: the session finishes its step, writes its Handoff and ends');
      } finally {
        wire.close();
        tab.restoreFetch();
        await snapshot([]);
      }
    });

    await check('a card whose session the watcher lists under a new id in its process says it needs /mission again, the time in its tooltip, until the session joins under that id', async () => {
      const start = '2026-10-30T08:00:00Z';
      const snapshot = sessions => post('/api/sessions', { intervalMs: 30000, sessions });
      const listed = { id: 'rejoin-after-clear', pid: process.pid, procStart: start, kind: 'interactive', jobId: null, cwd: '/Users/pm/Documents/arkivia', login: null, name: null, status: 'idle', reason: null };
      assert.equal((await post('/api/mission/REJOIN_ONE/join', { id: 'rejoin-before-clear', pid: process.pid, procStart: start, phase: 'direct' })).status, 200);
      assert.equal((await snapshot([listed])).status, 200);
      try {
        let tab = await openMissionsTab();
        try {
          const line = cardFor(tab.document, 'REJOIN_ONE').querySelector('p[data-rejoin]');
          assert.deepEqual([line.textContent, line.getAttribute('title')],
            ['Session needs /mission again, just now', `Since ${(await mission('REJOIN_ONE')).rejoin.since}`]);
          assert.equal(cardFor(tab.document, 'REJOIN_ONE').querySelector('p[data-gone]'), null, 'its process lives: not gone');
        } finally {
          tab.restoreFetch();
        }
        assert.equal((await post('/api/mission/REJOIN_ONE/join', { id: listed.id, pid: process.pid, procStart: start })).status, 200);
        tab = await openMissionsTab();
        try {
          assert.equal(cardFor(tab.document, 'REJOIN_ONE').querySelector('p[data-rejoin]'), null, 'joined under its new id, it needs nothing');
        } finally {
          tab.restoreFetch();
        }
      } finally {
        await snapshot([]);
      }
    });

    await check('each of a card\'s newest three recovered hangs is a line naming the agent, how long ago and the outcome, the whole time in its tooltip, the older ones one count; a mission with none shows no such line', async () => {
      const ago = ms => new Date(Date.now() - ms).toISOString();
      const minute = 60 * 1000;
      const hour = 60 * minute;
      const hangs = [
        { agent: 'Build the card', at: ago(4 * 24 * hour + 30 * minute), outcome: 'resumed' },
        { agent: 'Build the card', at: ago(2 * 24 * hour + 12 * hour), outcome: 'replaced' },
        { agent: 'Build the card', at: ago(3 * hour + 30 * minute), outcome: 'resumed' },
        { agent: 'Build the card', at: ago(5 * minute + 30 * 1000), outcome: 'replaced' },
        { agent: '<b>Fresh</b> card', at: ago(10 * 1000), outcome: 'reported' },
      ];
      assert.equal((await post('/api/mission/HUNG_ONE', { title: 'Hung one', state: 'waiting', hangs })).status, 200);
      assert.equal((await post('/api/mission/HUNG_NONE', { title: 'Quiet one', state: 'waiting' })).status, 200);
      const expectedLines = [
        'Hung: Build the card, 3 h ago, resumed',
        'Hung: Build the card, 5 min ago, replaced by a fresh agent',
        'Hung: <b>Fresh</b> card, just now, left for the PM',
      ];
      const page = await rawRequest(port, 'GET', '/', { headers: { [SECRET_HEADER]: SECRET } });
      const served = parseHTML(page.body);
      const tab = await openMissionsTab();
      try {
        for (const doc of [served, tab.document]) {
          const card = cardFor(doc, 'HUNG_ONE');
          const lines = card.querySelectorAll('p.mission-fact[data-hang]');
          assert.deepEqual(lines.map(l => l.textContent), expectedLines, 'the newest three, the agent named as text');
          assert.deepEqual(lines.map(l => l.getAttribute('title')), hangs.slice(2).map(h => `Hung at ${h.at}`));
          const older = card.querySelectorAll('p.mission-fact[data-hang-older]');
          assert.deepEqual(older.map(l => l.textContent), ['2 earlier hangs']);
          assert.equal(older[0].getAttribute('title'), 'Hung: Build the card, 4 d ago, resumed\nHung: Build the card, 2 d ago, replaced by a fresh agent');
          const none = cardFor(doc, 'HUNG_NONE');
          assert.equal(none.querySelector('p[data-hang]'), null, 'no hangs, no line');
          assert.equal(none.querySelector('p[data-hang-older]'), null);
          assert.ok(!none.textContent.includes('Hung'), 'nothing on the card speaks of a hang');
        }
      } finally {
        tab.restoreFetch();
      }
    });

    await check('a stored hang that is not well formed is left off its card, and every card still renders', async () => {
      const good = { agent: 'Build the card', at: new Date(Date.now() - 5 * 60 * 1000 - 30 * 1000).toISOString(), outcome: 'resumed' };
      assert.equal((await post('/api/mission/HUNG_BAD', { title: 'Hung bad', state: 'waiting', hangs: [good] })).status, 200);
      assert.equal((await post('/api/mission/HUNG_BESIDE', { title: 'Beside it', state: 'waiting' })).status, 200);
      const stored = { ...readMission('HUNG_BAD', home), hangs: [null, 'Build the card', { ...good, outcome: 'retried' }, { ...good, at: '2026-02-30T10:00:00Z' }, good] };
      const doc = parseHTML(renderMissionsPage({ overview: missionsOverview({ home, records: [stored, readMission('HUNG_BESIDE', home)] }) }));
      assert.deepEqual(cardFor(doc, 'HUNG_BAD').querySelectorAll('p[data-hang]').map(l => l.textContent), ['Hung: Build the card, 5 min ago, resumed']);
      assert.equal(cardFor(doc, 'HUNG_BAD').querySelector('p[data-hang-older]'), null, 'the malformed entries are not counted either');
      assert.ok(cardFor(doc, 'HUNG_BESIDE'), 'the card beside it renders');
    });

    await check('a tab whose blocked job ended reads ended under Released with when it leaves and no Stop, never needs you; one quiet 24 hours is gone; one blocked on a usage limit, a browser sign-in or a question needs you; the counts follow the columns', async () => {
      const missionCounts = async () => JSON.parse((await rawRequest(port, 'GET', '/api/missions', { headers: { [SECRET_HEADER]: SECRET } })).body).counts;
      const before = await missionCounts();
      const ago = ms => new Date(Date.now() - ms).toISOString();
      const job = (id, fields) => ({ id, pid: null, procStart: null, kind: 'bg', jobId: id.slice(0, 8), cwd: '/Users/pm/work/repo-a', login: null,
        name: id, status: 'blocked', reason: 'awaiting your yes', lastActiveAt: ago(3 * 3600_000 + 30_000), ...fields });
      assert.equal((await post('/api/sessions', { intervalMs: 600_000, sessions: [
        job('e0000001-ended', {}),
        job('e0000002-a-day-quiet', { lastActiveAt: ago(24 * 3600_000 + 1000) }),
        job('e0000003-usage-limit', { blockedOn: 'usage-limit', reason: 'weekly limit' }),
        job('e0000004-sign-in', { blockedOn: 'browser-sign-in', reason: 'sign in in Chrome' }),
        job('e0000005-question', { blockedOn: 'question', lastActiveAt: ago(25 * 3600_000), reason: 'reply yes to merge' }),
      ] })).status, 200);
      const after = await missionCounts();
      assert.deepEqual(Object.fromEntries(Object.keys(after).filter(k => after[k] !== (before[k] || 0)).map(k => [k, after[k] - (before[k] || 0)])),
        { released: 1, needsYou: 3 });
      const page = await rawRequest(port, 'GET', '/', { headers: { [SECRET_HEADER]: SECRET } });
      const tab = await openMissionsTab();
      try {
        for (const doc of [parseHTML(page.body), tab.document]) {
          const cols = columns(doc);
          const where = key => Object.keys(cols).filter(c => cols[c].includes(key));
          assert.deepEqual(['e0000001-ended', 'e0000002-a-day-quiet', 'e0000003-usage-limit', 'e0000004-sign-in', 'e0000005-question'].map(id => where(`tab:${id}`)),
            [['released'], [], ['needs-you'], ['needs-you'], ['needs-you']]);
          const ended = cardFor(doc, 'tab:e0000001-ended');
          assert.deepEqual([ended.querySelector('p[data-ended]').textContent, ended.querySelector('p.tab-reason').textContent],
            ['Ended 3 h ago · leaves in 21 h', 'Last blocked: awaiting your yes']);
          assert.equal(ended.querySelector('button.mission-stop'), null, 'an ended job has no session to stop');
          assert.equal(cardFor(doc, 'tab:e0000003-usage-limit').querySelector('p[data-ended]'), null);
        }
      } finally {
        tab.restoreFetch();
        await post('/api/sessions', { intervalMs: 600_000, sessions: [] });
      }
    });
  } finally {
    server.close();
    server.closeIdleConnections?.();
    server.closeAllConnections?.();
  }
}

runMain('missions-view', main, { cleanup: () => rmSync(workDir, { recursive: true, force: true }) });
