// The Missions view, the board's home page (`GET /`): a column per derived state with the
// queued shown under waiting, a card's Fire and Merge buttons only while a round on the
// mission's own board still asks for that answer, a click on Fire answering that round
// with option 0 and Merge a link to the round's merge question that answers nothing, Stop asked once and then posted as an order (a Cmd-click posts it at
// once), a note on a card posted as a comment order, and the columns re-read when the
// daemon-wide stream says a mission changed, a card's track bar and one line (or a trackless
// card's one line) with the fields the track page holds left off. Plus the question `action` field those buttons read, accepted and refused at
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
import { readBoard, readMission, writeMission } from '../src/store.mjs';
import { renderFlowPage, renderMissionsPage } from '../src/indexpage.mjs';
import { flowParts } from '../src/flow.mjs';
import { holderChip } from '../src/track-bar.mjs';
import { missionsOverview } from '../src/missions.mjs';
import { styles } from '../src/styles.mjs';
import { StandInEvent, fetchSettler, parseHTML, resolveComputedProperty } from './dom-stand-in.mjs';
import { check, connectStream, deadPid, flush, openSseClient, runMain, secretHome, sessionCookieHeader, waitFor, writeStub, rawRequest, writeHeaders, pageHarness, postBoard as postAnyBoard } from './support.mjs';
import { boardVersionOf } from '../src/browser-stream.mjs';

const { loadBoardWithEventSource, loadIndexAgainstDaemon } = await pageHarness();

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

/** `postBoard`, storing a mission the body names first when there is none: a post names
 * only a stored mission (ADR 169). */
async function postBoard(boardPort, secret, body) {
  if (body.mission && !readMission(body.mission, home)) assert.equal((await post(`/api/mission/${body.mission}`, {})).status, 200);
  return postAnyBoard(boardPort, secret, body);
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
    assert.equal((await post('/api/mission/PARKED_ONE', { state: 'parked', waitingOn: 'the database move lands', next: 'start PARKED_ONE' })).status, 200);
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

    await check('each mission shows in its derived state\'s column, queued and retired with open work under waiting, parked in its own column with what it waits for as its one line, retired with none nowhere, on first paint and once live', async () => {
      const page = await rawRequest(port, 'GET', '/', { headers: { [SECRET_HEADER]: SECRET } });
      const served = parseHTML(page.body);
      assert.deepEqual(columns(served), expected);
      assert.deepEqual(served.querySelectorAll('h2.mission-col-head span.mission-badge').map(n => n.textContent),
        ['Needs you', 'Working', 'Waiting', 'Parked', 'Stalled', 'Released'], 'the last column reads Released (ADR 130)');
      const parked = cardFor(served, 'PARKED_ONE');
      assert.deepEqual(parked.querySelectorAll('.mission-line').map(n => n.textContent), ['the database move lands'], 'what it waits for, its Resume line the track page\'s');
      assert.deepEqual(parked.querySelectorAll('p.mission-fact'), [], 'its session gone on purpose, never said to have gone');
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
        assert.deepEqual(card.querySelectorAll('.mission-line').map(n => n.textContent), ['checks on #12'], 'a trackless card\'s one line: what it waits on, over what is next');
        assert.equal(card.querySelector('a.track-bar'), null, 'no track, no bar');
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
        assert.deepEqual(sent, [['POST', '/api/mission/STALLED_ONE/recheck'], ['GET', '/api/missions?steps=1']]);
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

    await check('each of a card\'s newest three hangs left for the PM is a line naming the agent, how long ago and the outcome, the whole time in its tooltip, the older ones one count; a hang an agent recovered is off the card; a mission with none shows no such line', async () => {
      const ago = ms => new Date(Date.now() - ms).toISOString();
      const minute = 60 * 1000;
      const hour = 60 * minute;
      const hangs = [
        { agent: 'Build the card', at: ago(4 * 24 * hour + 30 * minute), outcome: 'reported' },
        { agent: 'Recovered agent', at: ago(2 * 24 * hour + 12 * hour), outcome: 'resumed' },
        { agent: 'Build the card', at: ago(3 * hour + 30 * minute), outcome: 'reported' },
        { agent: 'Recovered agent', at: ago(5 * minute + 30 * 1000), outcome: 'replaced' },
        { agent: 'Build the card', at: ago(2 * minute + 30 * 1000), outcome: 'reported' },
        { agent: '<b>Fresh</b> card', at: ago(10 * 1000), outcome: 'reported' },
      ];
      assert.equal((await post('/api/mission/HUNG_ONE', { title: 'Hung one', state: 'waiting', hangs })).status, 200);
      assert.equal((await post('/api/mission/HUNG_NONE', { title: 'Quiet one', state: 'waiting' })).status, 200);
      const expectedLines = [
        'Hung: Build the card, 3 h ago, left for the PM',
        'Hung: Build the card, 2 min ago, left for the PM',
        'Hung: <b>Fresh</b> card, just now, left for the PM',
      ];
      const page = await rawRequest(port, 'GET', '/', { headers: { [SECRET_HEADER]: SECRET } });
      const served = parseHTML(page.body);
      const tab = await openMissionsTab();
      try {
        for (const doc of [served, tab.document]) {
          const card = cardFor(doc, 'HUNG_ONE');
          const lines = card.querySelectorAll('p.mission-fact[data-hang]');
          assert.deepEqual(lines.map(l => l.textContent), expectedLines, 'the newest three left for the PM, the agent named as text');
          assert.deepEqual(lines.map(l => l.getAttribute('title')), [hangs[2], hangs[4], hangs[5]].map(h => `Hung at ${h.at}`));
          const older = card.querySelectorAll('p.mission-fact[data-hang-older]');
          assert.deepEqual(older.map(l => l.textContent), ['1 earlier hang']);
          assert.equal(older[0].getAttribute('title'), 'Hung: Build the card, 4 d ago, left for the PM');
          assert.ok(!card.outerHTML.includes('Recovered agent'), 'a recovered hang is nowhere on the card, its tooltips included');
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
      const good = { agent: 'Build the card', at: new Date(Date.now() - 5 * 60 * 1000 - 30 * 1000).toISOString(), outcome: 'reported' };
      assert.equal((await post('/api/mission/HUNG_BAD', { title: 'Hung bad', state: 'waiting', hangs: [good] })).status, 200);
      assert.equal((await post('/api/mission/HUNG_BESIDE', { title: 'Beside it', state: 'waiting' })).status, 200);
      const stored = { ...readMission('HUNG_BAD', home), hangs: [null, 'Build the card', { ...good, outcome: 'retried' }, { ...good, at: '2026-02-30T10:00:00Z' }, good] };
      const doc = parseHTML(renderMissionsPage({ overview: missionsOverview({ home, records: [stored, readMission('HUNG_BESIDE', home)] }) }));
      assert.deepEqual(cardFor(doc, 'HUNG_BAD').querySelectorAll('p[data-hang]').map(l => l.textContent), ['Hung: Build the card, 5 min ago, left for the PM']);
      assert.equal(cardFor(doc, 'HUNG_BAD').querySelector('p[data-hang-older]'), null, 'the malformed entries are not counted either');
      assert.ok(cardFor(doc, 'HUNG_BESIDE'), 'the card beside it renders');
    });

    // A work's track on its card (src/track-bar.mjs's folded stops), drawn alike on the first
    // paint and on the page script's repaint.
    const setTrack = async (key, steps) => {
      const r = await post(`/api/mission/${key}/track`, { steps });
      assert.equal(r.status, 200, `setup: the track of ${key}: ${JSON.stringify(r.body)}`);
    };
    const step = (id, kind, holder, more = {}) => ({ id, label: `Step ${id}`, kind, holder, ...more });
    const GLYPH = {
      merge: 'M4 5.2v5.6M4 6c0 3 3 3 6.3 3',
      apply: 'M2 5l6-3 6 3-6 3zM2 8l6 3 6-3M2 11l6 3 6-3',
      script: 'M2 3h12v10H2zM4.5 6.5l2 1.5-2 1.5M8.5 10h2.5',
      click: 'M3 14c0-3 2.2-4.5 5-4.5s5 1.5 5 4.5',
      check: 'M5.5 8.2l1.8 1.8 3.2-3.5',
      tick: 'M3.5 8.5l3 3 6-7',
      link: 'M6.5 9.5l3-3M7 5.2l1.3-1.3a2.4 2.4 0 013.4 3.4L10.4 8.6M9 10.8l-1.3 1.3a2.4 2.4 0 01-3.4-3.4L5.6 7.4',
      clock: 'M8 4.5V8l2.5 1.5',
      unlink: 'M7 5.2l1.3-1.3a2.4 2.4 0 013.4 3.4L10.4 8.6M9 10.8l-1.3 1.3a2.4 2.4 0 01-3.4-3.4L5.6 7.4M2.5 2.5l2 2M13.5 13.5l-2-2',
    };
    const glyphOf = el => el.querySelectorAll('path').map(p => p.getAttribute('d')).pop();
    const stopsOf = bar => bar.querySelectorAll('span.track-stop').map(s => [s.getAttribute('class'), glyphOf(s), s.getAttribute('data-i')]);

    assert.equal((await post('/api/mission/OTHER_WORK', { title: 'Other work', state: 'working', phase: 'landing' })).status, 200);
    await setTrack('OTHER_WORK', [step('ship', 'deploy', 'agent')]);
    await liveMission('TRACK_CARD', { title: 'Preview copies', summary: 'The core landing is merged', waitingOn: 'the review depth on #31', next: 'merge #31, then the apply',
      prs: [{ repo: 'service', number: 30, url: 'https://github.com/o/service/pull/30' }],
      hangs: [{ agent: 'Verify F7', at: new Date(Date.now() - 10_000).toISOString(), outcome: 'reported' },
        { agent: 'Recovered agent', at: new Date(Date.now() - 20_000).toISOString(), outcome: 'resumed' }] });
    await setTrack('TRACK_CARD', [
      step('build', 'script', 'agent', { state: 'done' }),
      step('review', 'click', 'you', { state: 'done' }),
      step('merge', 'merge', 'you', { label: 'Merge the sweep fix', pr: 'https://github.com/o/service/pull/31', reason: 'pick the review depth' }),
      step('apply', 'apply', 'agent', { state: 'now' }),
      step('deploy', 'deploy', 'other', { waitsOn: 'step:OTHER_WORK/ship' }),
      step('evening', 'check', 'clock', { waitsOn: 'date:2099-01-01' }),
      step('switch', 'click', 'you'),
      step('sweep', 'script', 'agent'),
      step('ledger', 'script', 'other', { waitsOn: 'step:no-such-step' }),
      step('tidy', 'check', 'agent'),
      step('close', 'check', 'agent'),
      step('archive', 'check', 'agent'),
      step('late', 'check', 'you', { state: 'done' }),
    ]);
    const trackMerge = await actionRound('TRACK_CARD', 'merge', ['Merge', 'Hold']);
    assert.equal((await post('/api/mission/TRACK_CARD/order', { kind: 'pm', text: 'Wait for the review.' })).status, 200);
    await liveMission('TRACK_NOREASON', { title: 'No reason' });
    await setTrack('TRACK_NOREASON', [step('build', 'script', 'agent', { state: 'done' }), step('ship', 'deploy', 'agent', { label: 'Ship the service', state: 'now' })]);
    assert.equal((await post('/api/mission/TRACK_ALLDONE', { title: 'All done', state: 'working', phase: 'landing' })).status, 200);
    await setTrack('TRACK_ALLDONE', [step('a', 'script', 'agent', { state: 'done' }), step('b', 'check', 'you', { state: 'done' })]);
    assert.equal((await post('/api/mission/TRACK_BROKEN', { title: 'Broken', state: 'working', phase: 'landing' })).status, 200);
    await setTrack('TRACK_BROKEN', [step('rerun', 'script', 'agent', { label: 'Rerun the ledger', waitsOn: 'step:OTHER_WORK/nope' })]);
    assert.equal((await post('/api/mission/TRACK_GONE', { title: 'Gone', state: 'working', phase: 'landing' })).status, 200);
    assert.equal((await post('/api/mission/TRACK_GONE/session', { pid: await deadPid() })).status, 200);
    await setTrack('TRACK_GONE', [step('deploy', 'deploy', 'you')]);
    assert.equal((await post('/api/mission/TRACK_QUEUED', { title: 'Queued with a track', state: 'queued', phase: 'direct' })).status, 200);
    await setTrack('TRACK_QUEUED', [step('brief', 'click', 'you')]);
    // A current step with a wait and no reason, one work a form of wait.
    const thisYear = new Date().getFullYear();
    for (const [key, steps] of [
      ['WAIT_OTHER', [step('copy', 'deploy', 'other', { label: 'Copy the ledger', waitsOn: 'step:OTHER_WORK/ship' })]],
      ['WAIT_OWN', [step('check', 'check', 'agent', { label: 'Check the copy', waitsOn: 'step:copy' }), step('copy', 'script', 'agent')]],
      ['WAIT_DATE', [step('drop', 'script', 'clock', { label: 'Drop the instance', waitsOn: `date:${thisYear}-12-31` })]],
      ['WAIT_YEAR', [step('drop', 'script', 'clock', { label: 'Drop the old instance', waitsOn: 'date:2099-01-05' })]],
    ]) {
      assert.equal((await post(`/api/mission/${key}`, { title: key, state: 'working', phase: 'landing' })).status, 200);
      await setTrack(key, steps);
    }
    // A hand-started work whose session ended with its current step waiting and no reason.
    const handTab = { id: 'hand-gone-tab', pid: await deadPid(), procStart: '2026-12-14T08:00:00Z', kind: 'interactive', jobId: null,
      cwd: '/Users/pm/work', login: null, name: null, status: 'idle', reason: null };
    assert.equal((await post('/api/sessions', { intervalMs: 600_000, sessions: [handTab] })).status, 200);
    assert.equal((await post('/api/mission/HAND_GONE/track', { session: { id: handTab.id }, steps: [
      step('worktrees', 'script', 'agent', { state: 'done' }),
      step('prune', 'script', 'you', { label: 'Prune the branches', state: 'waiting', waitsOn: 'the release window' }),
    ] })).status, 200);
    assert.equal((await post('/api/sessions', { intervalMs: 600_000, sessions: [] })).status, 200);

    /** The served Missions page and the live one, each card drawn by the server and by the page script. */
    async function bothPaints(assertions) {
      const page = await rawRequest(port, 'GET', '/', { headers: { [SECRET_HEADER]: SECRET } });
      const tab = await openMissionsTab();
      try {
        for (const doc of [parseHTML(page.body), tab.document]) await assertions(doc);
      } finally {
        tab.restoreFetch();
      }
    }

    await check('the folded bar: a tracked card folds its done steps to one stack of green circles carrying their number, then a larger stop for the current step and one for each of the seven open steps after it, each reading by its class and icon, then +N for the rest; the whole bar one link to the work\'s track page', async () => {
      await bothPaints(doc => {
        const bar = cardFor(doc, 'TRACK_CARD').querySelector('a.track-bar');
        assert.deepEqual([bar.getAttribute('href'), bar.getAttribute('aria-label'), bar.getAttribute('data-form')],
          ['/track/TRACK_CARD', '3 of 13 steps done', 'folded']);
        const stack = bar.querySelector('span.track-done');
        assert.deepEqual([stack.querySelector('b').textContent, stack.querySelectorAll('i').length, stack.getAttribute('title')], ['3', 2, '3 done steps'],
          'every done step, the one after the current step too, is one stack carrying their number');
        assert.deepEqual(bar.querySelectorAll('span.track-stop.reads-done'), [], 'no done step is a stop');
        assert.deepEqual(stopsOf(bar), [
          ['track-stop reads-you holder-you track-current', GLYPH.merge, null],
          ['track-stop reads-agent holder-agent', GLYPH.apply, '1'],
          ['track-stop reads-held holder-other', GLYPH.link, '2'],
          ['track-stop reads-clock holder-clock', GLYPH.clock, '3'],
          ['track-stop reads-to-come holder-you', GLYPH.click, '4'],
          ['track-stop reads-to-come holder-agent', GLYPH.script, '5'],
          ['track-stop reads-broken holder-other', GLYPH.unlink, '6'],
          ['track-stop reads-to-come holder-agent', GLYPH.check, '7'],
        ]);
        assert.deepEqual(bar.querySelectorAll('span.track-stop').map(s => s.getAttribute('title')).slice(0, 4), [
          'Step 3 of 13: Merge the sweep fix, waits on you',
          'Step 4 of 13: Step apply, agent is on it',
          'Step 5 of 13: Step deploy, other work, after Other work, step 1',
          'Step 6 of 13: Step evening, on the clock',
        ]);
        assert.deepEqual(bar.querySelectorAll('span.track-more').map(m => [m.getAttribute('data-cut'), m.getAttribute('class'), m.textContent]), [
          ['0', 'track-more', '+9'], ['1', 'track-more', '+8'], ['2', 'track-more', '+7'], ['3', 'track-more', '+6'],
          ['4', 'track-more', '+5'], ['5', 'track-more', '+4'], ['6', 'track-more', '+3'], ['7', 'track-more track-rest', '+2'],
        ], 'the two steps past the seventh are the shown count; a narrower card drops stops from the end into a larger one');
        assert.equal(cardFor(doc, 'TRACK_CARD').querySelector('b.mission-title a.mission-link').getAttribute('href'), `/b/${trackMerge.boardId}#round:${trackMerge.round}`,
          'the title still opens the board');
        const done = cardFor(doc, 'TRACK_ALLDONE').querySelector('a.track-bar');
        assert.deepEqual([done.querySelector('span.track-done b').textContent, done.querySelectorAll('span.track-stop').length, done.querySelectorAll('span.track-more').length], ['2', 0, 0]);
      });
    });

    await check('the one line: a tracked card reads n of N, the current step\'s label and its reason, with no trailing comma when it has none, all steps done when none is open, and broken link on a broken wait', async () => {
      await bothPaints(doc => {
        const line = key => cardFor(doc, key).querySelectorAll('.mission-line').map(p => p.textContent);
        assert.deepEqual(line('TRACK_CARD'), ['3 of 13 · Merge the sweep fix, pick the review depth']);
        assert.deepEqual(line('TRACK_NOREASON'), ['2 of 2 · Ship the service']);
        assert.deepEqual(line('TRACK_ALLDONE'), ['2 of 2 · all steps done']);
        assert.deepEqual(line('TRACK_BROKEN'), ['1 of 1 · Rerun the ledger, broken link']);
      });
    });

    await check('the one line falls back to what the current step waits on when it has no reason: another work\'s step by its title and number, this work\'s step by number, a date (the year when it is not this one), free text as written', async () => {
      await bothPaints(doc => {
        const line = key => cardFor(doc, key).querySelectorAll('.mission-line').map(p => p.textContent);
        assert.deepEqual(['WAIT_OTHER', 'WAIT_OWN', 'WAIT_DATE', 'WAIT_YEAR'].map(line), [
          ['1 of 1 · Copy the ledger, after Other work, step 1'],
          ['1 of 2 · Check the copy, after step 2'],
          ['1 of 1 · Drop the instance, after 31 Dec'],
          ['1 of 1 · Drop the old instance, after 5 Jan 2099'],
        ]);
      });
    });

    await check('a hand-started work whose session ended reads Parked with its bar and, its current step giving no reason, what that step waits on as its one line', async () => {
      await bothPaints(doc => {
        assert.ok(columns(doc).parked.includes('HAND_GONE'), 'in the Parked column');
        const card = cardFor(doc, 'HAND_GONE');
        assert.ok(card.querySelector('a.track-bar span.track-stop.track-current'), 'its bar, its current stop on it');
        assert.deepEqual(card.querySelectorAll('.mission-line').map(p => p.textContent), ['2 of 2 · Prune the branches, the release window']);
      });
    });

    await check('a card\'s one line opens its track page, a trackless card\'s too, and a card with nothing to say reads Open the track ›; the title still opens its board', async () => {
      await bothPaints(doc => {
        const line = key => {
          const a = cardFor(doc, key).querySelector('a.mission-line');
          return a && [a.getAttribute('href'), a.textContent];
        };
        assert.deepEqual(['TRACK_CARD', 'PARKED_ONE', 'WORKING_TWO', 'WORKING_ONE'].map(line), [
          ['/track/TRACK_CARD', '3 of 13 · Merge the sweep fix, pick the review depth'],
          ['/track/PARKED_ONE', 'the database move lands'],
          ['/track/WORKING_TWO', 'checks on #12'],
          ['/track/WORKING_ONE', 'Open the track ›'],
        ]);
        assert.ok(cardFor(doc, 'PARKED_ONE').querySelector('a.mission-link').getAttribute('href').startsWith('/b/'), 'the title is the board\'s link');
      });
    });

    await check('with Comment on, a press on a card\'s one line follows it to the track page, as a press on its bar does, and opens no note', async () => {
      const tab = await openMissionsTab();
      try {
        await tab.click(tab.document.querySelector('button#comment-mode-toggle'));
        const press = new StandInEvent('click');
        cardFor(tab.document, 'WORKING_ONE').querySelector('a.mission-line').dispatchEvent(press);
        await settler.settle();
        assert.deepEqual([cardFor(tab.document, 'WORKING_ONE').querySelector('textarea'), press.defaultPrevented], [null, false]);
      } finally {
        tab.restoreFetch();
      }
    });

    await check('a tracked card\'s foot: who moves the current step, that step\'s PR alone, then its Merge; a card with no open step has no holder; a queued work whose current step reads Queued says it once', async () => {
      await bothPaints(doc => {
        const foot = cardFor(doc, 'TRACK_CARD').querySelector('div.mission-foot');
        assert.deepEqual(foot.children.map(c => [c.tagName, c.getAttribute('class'), c.textContent]), [
          ['SPAN', 'track-chip reads-you holder-you', 'Waits on you'],
          ['A', 'mission-pr', '○service #31'],
          ['A', 'mission-btn mission-act', 'Merge'],
        ], 'service #30, on the work\'s list but no step\'s, is the track page\'s');
        assert.equal(foot.querySelector('a.mission-pr').getAttribute('href'), 'https://github.com/o/service/pull/31');
        const chip = key => cardFor(doc, key).querySelectorAll('span.track-chip').map(c => c.textContent);
        assert.deepEqual([chip('TRACK_NOREASON'), chip('TRACK_BROKEN'), chip('TRACK_ALLDONE')], [['Agent is on it'], ['Broken link'], []]);
        assert.deepEqual(cardFor(doc, 'TRACK_QUEUED').querySelector('div.mission-foot').children.map(c => [c.getAttribute('class'), c.textContent]),
          [['track-chip reads-queued holder-you', 'Queued']]);
      });
    });

    await check('the fields off the card: no card shows its summary, Next or Resume, Waiting on as a labelled line, or a hang an agent recovered; its Stop, order lines, a hang left for the PM, and a gone session with Check again stay', async () => {
      await bothPaints(doc => {
        for (const card of doc.querySelectorAll('article.mission-card')) {
          assert.deepEqual([card.querySelector('p.mission-summary:not(.tab-reason)'), card.querySelector('span.mission-label')], [null, null],
            `${card.getAttribute('data-mission-key')}: no summary, no labelled field`);
        }
        const card = cardFor(doc, 'TRACK_CARD');
        for (const gone of ['The core landing is merged', 'the review depth on #31', 'merge #31, then the apply', 'Recovered agent']) {
          assert.ok(!card.outerHTML.includes(gone), `"${gone}" is the track page's`);
        }
        assert.ok(card.querySelector('button.mission-stop'), 'Stop stays');
        assert.deepEqual(card.querySelectorAll('p.mission-order').map(p => p.textContent), ['PM’s order sent, not seen yet']);
        assert.deepEqual(card.querySelectorAll('p[data-hang]').map(p => p.textContent), ['Hung: Verify F7, just now, left for the PM']);
        const gone = cardFor(doc, 'TRACK_GONE');
        assert.deepEqual([!!gone.querySelector('a.track-bar'), gone.querySelector('p[data-gone]').textContent, gone.querySelector('button[data-recheck]').textContent],
          [true, 'Session gone, last seen just now', 'Check again']);
      });
    });

    await check('a step that moves redraws its card\'s bar and one line from the page script, on the stream\'s missions event', async () => {
      const tab = await openMissionsTab();
      const wire = openWireStream();
      try {
        await wire.connected();
        assert.equal((await post('/api/mission/TRACK_NOREASON/step/ship', { state: 'done' })).status, 200);
        await tab.push('missions', (await wire.next('missions')).data);
        const card = cardFor(tab.document, 'TRACK_NOREASON');
        assert.deepEqual([card.querySelector('.mission-line').textContent, card.querySelector('span.track-done').textContent, card.querySelectorAll('span.track-stop').length],
          ['2 of 2 · all steps done', '2', 0]);
      } finally {
        wire.close();
        tab.restoreFetch();
        assert.equal((await post('/api/mission/TRACK_NOREASON/step/ship', { state: 'now' })).status, 200);
      }
    });

    await check('a hand-started work\'s card draws its text, track bar, one line and foot as a mission\'s card does', async () => {
      const overview = missionsOverview({ home, steps: true, records: [readMission('TRACK_NOREASON', home)] });
      const draw = views => cardFor(parseHTML(renderMissionsPage({ overview: { ...overview, missions: views } })), 'TRACK_NOREASON');
      const mission = draw(overview.missions);
      const hand = draw(overview.missions.map(m => ({ ...m, handStarted: true })));
      assert.ok(hand.querySelector('a.track-bar span.track-stop.track-current'), 'its bar, its current stop on it');
      for (const part of ['div.mission-text', 'div.mission-foot']) assert.equal(hand.querySelector(part).outerHTML, mission.querySelector(part).outerHTML, part);
    });

    await check('a live hand-started work\'s card offers no Stop and, with Comment on, a press on it opens its board rather than a note: its session is the PM\'s own tab, which no order reaches', async () => {
      await liveMission('HAND_LIVE');
      await postBoard(port, SECRET, { title: 'Hand board', mission: 'HAND_LIVE', blocks: [{ kind: 'markdown', text: 'Shown.' }] });
      await setTrack('HAND_LIVE', [step('deploy', 'deploy', 'you')]);
      writeMission({ ...readMission('HAND_LIVE', home), handStarted: true }, home);
      const page = await rawRequest(port, 'GET', '/', { headers: { [SECRET_HEADER]: SECRET } });
      assert.equal(cardFor(parseHTML(page.body), 'HAND_LIVE').querySelector('button.mission-stop'), null, 'no Stop on the first paint');
      const tab = await openMissionsTab();
      try {
        const card = cardFor(tab.document, 'HAND_LIVE');
        assert.deepEqual([card.querySelector('button.mission-stop'), !!card.querySelector('a.track-bar')], [null, true], 'its session lives, and still no Stop');
        await tab.click(tab.document.querySelector('button#comment-mode-toggle'));
        const press = new StandInEvent('click');
        cardFor(tab.document, 'HAND_LIVE').querySelector('a.mission-link').dispatchEvent(press);
        await settler.settle();
        assert.deepEqual([cardFor(tab.document, 'HAND_LIVE').querySelector('textarea'), press.defaultPrevented], [null, false]);
        await tab.click(cardFor(tab.document, 'WORKING_ONE').querySelector('b.mission-title'));
        assert.ok(cardFor(tab.document, 'WORKING_ONE').querySelector('textarea.mission-comment-text'), 'a mission\'s card beside it still takes a note');
      } finally {
        tab.restoreFetch();
      }
    });

    // --- the track page (`GET /track/<key>`), drawn by the server and by the page script ---
    const year = new Date().getFullYear();
    const doneThisYear = new Date(year, 0, 11, 12).toISOString();
    const doneLastYear = new Date(year - 1, 11, 11, 12).toISOString();
    const minutesAgo = n => new Date(Date.now() - n * 60_000 - 30_000).toISOString();
    assert.equal((await post('/api/mission/OLD_WORK', { title: 'Old work', state: 'working', phase: 'landing' })).status, 200);
    await setTrack('OLD_WORK', [step('ship', 'deploy', 'agent', { state: 'done' })]);
    const longAgo = new Date(Date.now() - 2 * 24 * 3600_000).toISOString();
    writeMission({ ...readMission('OLD_WORK', home), state: 'released', releasedAt: longAgo, updatedAt: longAgo }, home);
    assert.equal((await post('/api/mission/TRACK_PAGE', { title: 'Preview copies and the capacity plan', state: 'working', phase: 'landing',
      summary: 'The core landing is merged', waitingOn: 'the review depth on #41', next: 'merge #41, then the apply',
      prs: [{ repo: 'service', number: 40, url: 'https://github.com/o/service/pull/40' }],
      hangs: [{ agent: 'Verify F7', at: minutesAgo(120), outcome: 'reported' }, { agent: 'Walk the page', at: minutesAgo(5), outcome: 'replaced' },
        { agent: 'Build the card', at: minutesAgo(30), outcome: 'resumed' }] })).status, 200);
    await setTrack('TRACK_PAGE', [
      step('decide', 'script', 'agent', { label: 'Workspace decision merged', state: 'done', doneAt: doneThisYear }),
      step('moved', 'deploy', 'you', { label: 'Test database moved', state: 'done', doneAt: doneLastYear }),
      step('merge', 'merge', 'you', { label: 'Merge the sweep fix', pr: 'https://github.com/o/service/pull/41', state: 'waiting', reason: 'pick the review depth', open: 'https://github.com/o/service/pull/41' }),
      step('slowlog', 'apply', 'you', { label: 'Slow-query log on production', waitsOn: 'step:merge' }),
      step('ledger', 'script', 'other', { label: 'Usage ledger rerun', waitsOn: 'step:OTHER_WORK/ship' }),
      step('cleanup', 'check', 'clock', { label: 'Delete the old instance', waitsOn: 'date:2099-01-05' }),
      step('windows', 'click', 'you', { label: 'Script path on production', state: 'waiting', waitsOn: 'two access windows', open: 'https://console.example.com/access-windows' }),
      step('broken', 'script', 'other', { label: 'Sweep the ledger', waitsOn: 'step:OTHER_WORK/nope' }),
      step('rerun', 'script', 'other', { label: 'Rerun the old ship', waitsOn: 'step:OLD_WORK/ship' }),
      step('close', 'check', 'agent', { label: 'Close the spec', state: 'now' }),
    ]);
    assert.equal((await post('/api/mission/TRACK_LESS', { title: 'No track here', state: 'parked', phase: 'direct',
      summary: 'Spun down for the night', waitingOn: 'the spin-down', next: 'pick up wave 3',
      prs: [{ repo: 'client', number: 7, url: 'https://github.com/o/client/pull/7' }],
      hangs: [{ agent: 'Verify F2', at: minutesAgo(5), outcome: 'resumed' }] })).status, 200);

    const trackGet = (key, headers = { [SECRET_HEADER]: SECRET }) => rawRequest(port, 'GET', `/track/${key}`, { headers });
    async function openTrackTab(key) {
      const page = await trackGet(key);
      assert.equal(page.status, 200, `setup: the track page of ${key}`);
      const tab = loadIndexAgainstDaemon(port, { secret: SECRET, html: page.body, stream: true, settler });
      await settler.settle();
      return tab;
    }
    /** The served track page of `key` and the page script's redraw of it after a missions event. */
    async function bothTrackPaints(key, assertions) {
      const page = await trackGet(key);
      const tab = await openTrackTab(key);
      try {
        tab.stream.dispatch('missions', JSON.stringify({ key, now: Date.now() }));
        await settler.settle();
        for (const doc of [parseHTML(page.body), tab.document]) await assertions(doc);
      } finally {
        tab.restoreFetch();
      }
    }
    const rowOf = (doc, id) => doc.querySelector(`li#step-${id}`);
    const textOf = el => (el ? el.textContent : null);
    const factsOf = doc => doc.querySelectorAll('div.track-fact').map(f => [textOf(f.querySelector('dt')), textOf(f.querySelector('dd'))]);

    await check('the track page: 200 under the browser\'s cookie on the Missions tab, the credential refusal without it, a 404 for a key no work holds, and a page for a work the missions list has let go', async () => {
      const cookie = { accept: 'text/html', cookie: sessionCookieHeader(SECRET) };
      const page = await trackGet('TRACK_PAGE', cookie);
      assert.deepEqual([page.status, page.headers['x-frame-options']], [200, 'DENY']);
      const doc = parseHTML(page.body);
      assert.deepEqual([textOf(doc.querySelector('a.view-tab[aria-current="page"]')), doc.querySelector('a.track-back').getAttribute('href'),
        doc.querySelector('section#track-page').getAttribute('data-key')], ['Missions', '/', 'TRACK_PAGE']);
      const refused = await trackGet('TRACK_PAGE', { accept: 'text/html' });
      assert.equal(refused.status, 401);
      assert.ok(!refused.body.includes('Preview copies'), 'the refusal names nothing of the work');
      for (const key of ['NO_SUCH_WORK', 'bad%20key']) assert.deepEqual([(await trackGet(key, cookie)).status, (await trackGet(key, cookie)).body], [404, 'mission not found'], key);
      const old = parseHTML((await trackGet('OLD_WORK', cookie)).body);
      assert.equal(textOf(old.querySelector('h2.track-title')), 'Old work');
    });

    await check('the track page\'s head: the work\'s title, its key and phase, and the counts line by reading: done of the total, waits on you, on other work, on the clock, broken links', async () => {
      await bothTrackPaints('TRACK_PAGE', doc => {
        assert.deepEqual(['h2.track-title', 'p.track-ident', 'p.track-counts'].map(s => textOf(doc.querySelector(s))), [
          'Preview copies and the capacity plan', 'TRACK_PAGE · landing',
          '2 of 10 done · 2 wait on you · 1 on other work · 1 on the clock · 1 broken link',
        ]);
      });
      const one = parseHTML((await trackGet('TRACK_NOREASON')).body);
      assert.equal(textOf(one.querySelector('p.track-counts')), '1 of 2 done', 'a zero part is left out');
    });

    await check('the track page\'s full bar: every step a stop in order, each a link to its row named as the kit names it', async () => {
      await bothTrackPaints('TRACK_PAGE', doc => {
        const bar = doc.querySelector('div.track-bar');
        assert.deepEqual([bar.getAttribute('data-form'), bar.getAttribute('role'), bar.getAttribute('aria-label')], ['full', 'group', '2 of 10 steps done']);
        const stops = bar.querySelectorAll('a.track-stop');
        assert.deepEqual(stops.map(s => s.getAttribute('href')), ['decide', 'moved', 'merge', 'slowlog', 'ledger', 'cleanup', 'windows', 'broken', 'rerun', 'close'].map(id => `#step-${id}`));
        assert.deepEqual([stops[0].getAttribute('aria-label'), stops[2].getAttribute('aria-label'), stops[2].getAttribute('class')],
          ['Step 1 of 10: Workspace decision merged, done', 'Step 3 of 10: Merge the sweep fix, waits on you', 'track-stop reads-you holder-you track-current']);
        assert.deepEqual(stops.filter(s => s.getAttribute('class').includes('reads-done')).map(s => glyphOf(s)), [GLYPH.tick, GLYPH.tick]);
      });
    });

    await check('the track page\'s timeline: an ordered list of every step, each row its number, its stop, its label, its reason, its PR, its holder and on a done row the done date', async () => {
      await bothTrackPaints('TRACK_PAGE', doc => {
        assert.deepEqual(doc.querySelectorAll('ol.track-steps li.track-step').map(r => textOf(r.querySelector('span.track-step-n'))),
          ['1', '2', '3', '4', '5', '6', '7', '8', '9', '10']);
        const merge = rowOf(doc, 'merge');
        assert.deepEqual([merge.querySelector('span.track-stop').getAttribute('class'), glyphOf(merge.querySelector('span.track-stop')),
          textOf(merge.querySelector('b.track-step-label')), textOf(merge.querySelector('span.track-reason'))],
        ['track-stop reads-you holder-you track-current', GLYPH.merge, 'Merge the sweep fix', ' · pick the review depth']);
        assert.deepEqual(merge.querySelector('div.track-step-side').children.map(c => [c.tagName, c.getAttribute('class'), c.textContent]), [
          ['A', 'mission-pr', '○service #41'], ['SPAN', 'track-chip reads-you holder-you', 'Waits on you'],
        ]);
        assert.equal(merge.querySelector('a.mission-pr').getAttribute('href'), 'https://github.com/o/service/pull/41');
        assert.deepEqual(['ledger', 'cleanup', 'windows', 'close', 'rerun'].map(id => textOf(rowOf(doc, id).querySelector('span.track-chip'))),
          ['Other work', 'On the clock', 'Waits on you', 'Agent is on it', 'Other work']);
        const kind = rowOf(doc, 'ledger').querySelector('span.track-step-kind');
        assert.deepEqual([kind.getAttribute('aria-label'), glyphOf(kind), rowOf(doc, 'slowlog').querySelector('span.track-step-kind')], ['Script', GLYPH.script, null],
          'a stop showing a mark names its kind beside the label; one showing its kind does not twice');
      });
    });

    await check('every row of the track page starts its label on one edge: the kind icon sits in a slot of its own out of the text\'s flow, drawn or empty, and "You are here", the label and what it waits on follow in that order', async () => {
      await bothTrackPaints('TRACK_PAGE', doc => {
        const read = (el, prop) => resolveComputedProperty(styles, el, false, prop);
        const rows = doc.querySelectorAll('li.track-step');
        const kinds = rows.map(r => r.querySelector('span.track-step-kind')).filter(Boolean);
        assert.ok(kinds.length > 0 && kinds.length < rows.length, 'setup: rows with and without a kind icon');
        assert.deepEqual([...new Set(kinds.map(k => `${read(k, 'position')} ${read(k, 'left')}`))], ['absolute -18px']);
        assert.deepEqual([read(rows[0].querySelector('div.track-step-what'), 'padding-left'), read(rows[0].querySelector('span.track-step-line'), 'position')], ['18px', 'relative']);
        const wrong = rows.flatMap(r => {
          const what = r.querySelector('div.track-step-what');
          const order = what.children.map(c => c.getAttribute('class').split(' ')[0]);
          const line = what.querySelector('span.track-step-line').children.map(c => c.getAttribute('class').split(' ')[0]);
          const ok = /^(track-here,)?track-step-line(,track-step-wait)?$/.test(order.join(',')) && /^(track-step-kind,)?track-step-text$/.test(line.join(','));
          return ok ? [] : [`${r.getAttribute('id')}: ${order.join(' ')} / ${line.join(' ')}`];
        });
        assert.deepEqual(wrong, []);
      });
    });

    await check('the track page\'s done rows are dimmed and dated with no holder chip, the year added when it is not this one and the whole time in the title', async () => {
      await bothTrackPaints('TRACK_PAGE', doc => {
        assert.deepEqual(doc.querySelectorAll('li.track-step.is-done').map(r => r.getAttribute('id')), ['step-decide', 'step-moved']);
        assert.deepEqual(['decide', 'moved'].map(id => rowOf(doc, id).querySelector('div.track-step-side').children.map(c => c.tagName)), [['TIME'], ['TIME']],
          'the tick, the dimming and the date say done: no "Done" chip beside them');
        assert.deepEqual(['decide', 'moved'].map(id => {
          const t = rowOf(doc, id).querySelector('time.track-step-date');
          return [t.textContent, t.getAttribute('title')];
        }), [['11 Jan', `Done ${doneThisYear}`], [`11 Dec ${year - 1}`, `Done ${doneLastYear}`]]);
        assert.equal(doc.querySelectorAll('time.track-step-date').length, 2, 'no open row is dated');
        assert.equal(rowOf(doc, 'decide').querySelector('span.track-step-kind').getAttribute('aria-label'), 'Script', 'a done row, its stop a tick, still names its kind');
      });
    });

    await check('the track page marks the current step\'s row alone "You are here", as the current step', async () => {
      await bothTrackPaints('TRACK_PAGE', doc => {
        const merge = rowOf(doc, 'merge');
        assert.deepEqual([textOf(merge.querySelector('span.track-here')), merge.getAttribute('aria-current'), merge.getAttribute('class')],
          ['You are here', 'step', 'track-step is-current']);
        assert.deepEqual([doc.querySelectorAll('span.track-here').length, doc.querySelectorAll('li[aria-current]').length], [1, 1]);
      });
    });

    await check('the track page says what each waiting step waits on: another work\'s step by its title, number and label as a link to its track page, this work\'s step by number and label, a date, free text as written, and a broken link in the critical tone', async () => {
      await bothTrackPaints('TRACK_PAGE', doc => {
        const wait = id => textOf(rowOf(doc, id).querySelector('p.track-step-wait'));
        assert.deepEqual(['slowlog', 'ledger', 'cleanup', 'windows', 'broken', 'rerun', 'merge'].map(wait), [
          'after step 3: Merge the sweep fix', 'after Other work, step 1: Step ship', 'after 5 Jan 2099', 'two access windows',
          'broken link: step:OTHER_WORK/nope', 'after Old work, step 1: Step ship', null,
        ]);
        assert.deepEqual(['ledger', 'rerun'].map(id => rowOf(doc, id).querySelector('a.track-step-link').getAttribute('href')),
          ['/track/OTHER_WORK#step-ship', '/track/OLD_WORK#step-ship']);
        assert.equal(textOf(rowOf(doc, 'ledger').querySelector('a.track-step-link')), 'Other work, step 1: Step ship', 'the link covers the label');
        assert.deepEqual([rowOf(doc, 'ledger').querySelector('span.track-stop').getAttribute('title'), doc.querySelector('div.track-bar a.track-stop[href="#step-ledger"]').getAttribute('aria-label')],
          Array(2).fill('Step 5 of 10: Usage ledger rerun, other work, after Other work, step 1'), 'a held stop is named with what holds it');
        const broken = rowOf(doc, 'broken').querySelector('p.track-step-wait');
        assert.deepEqual([broken.getAttribute('class'), glyphOf(broken), broken.querySelector('a')], ['track-step-wait mission-error', GLYPH.unlink, null]);
      });
    });

    await check('a work with no track has a page: its head reads No track, and it holds the summary, Waiting on, Resume for a parked work, its PRs and every hung call, newest first', async () => {
      await bothTrackPaints('TRACK_LESS', doc => {
        assert.deepEqual([textOf(doc.querySelector('p.track-counts')), doc.querySelector('div.track-bar'), doc.querySelector('ol.track-steps')], ['No track', null, null]);
        assert.deepEqual(factsOf(doc), [
          ['Summary', 'Spun down for the night'], ['Waiting on', 'the spin-down'], ['Resume', 'pick up wave 3'], ['PRs', '○client #7'],
          ['Hung calls', 'Hung: Verify F2, 5 min ago, resumed'],
        ]);
      });
    });

    await check('a tracked work\'s page holds what left its card too: the summary, Waiting on, Next, every PR on the work and its hung calls newest first, recovered and left for the PM alike', async () => {
      await bothTrackPaints('TRACK_PAGE', doc => {
        assert.deepEqual(factsOf(doc), [
          ['Summary', 'The core landing is merged'], ['Waiting on', 'the review depth on #41'], ['Next', 'merge #41, then the apply'],
          ['PRs', '○service #40○service #41'],
          ['Hung calls', 'Hung: Walk the page, 5 min ago, replaced by a fresh agentHung: Build the card, 30 min ago, resumedHung: Verify F7, 2 h ago, left for the PM'],
        ]);
        assert.deepEqual(doc.querySelectorAll('ul.track-hangs li').map(l => l.getAttribute('title').slice(0, 8)), ['Hung at ', 'Hung at ', 'Hung at ']);
      });
    });

    await check('a step that moves redraws the track page on the stream\'s missions event; a work the list has let go keeps the page as drawn', async () => {
      const tab = await openTrackTab('TRACK_PAGE');
      const old = await openTrackTab('OLD_WORK');
      const wire = openWireStream();
      try {
        await wire.connected();
        assert.equal((await post('/api/mission/TRACK_PAGE/step/windows', { state: 'done' })).status, 200);
        const event = (await wire.next('missions')).data;
        for (const t of [tab, old]) {
          t.stream.dispatch('missions', JSON.stringify(event));
          await settler.settle();
        }
        assert.deepEqual([textOf(tab.document.querySelector('p.track-counts')), rowOf(tab.document, 'windows').getAttribute('class')],
          ['3 of 10 done · 1 waits on you · 1 on other work · 1 on the clock · 1 broken link', 'track-step is-done']);
        assert.equal(textOf(old.document.querySelector('h2.track-title')), 'Old work');
      } finally {
        wire.close();
        tab.restoreFetch();
        old.restoreFetch();
        assert.equal((await post('/api/mission/TRACK_PAGE/step/windows', { state: 'waiting', reason: 'two access windows' })).status, 200);
      }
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

    // The Flow tab (src/flow.mjs): one line of stops a tracked work, arrows between works,
    // what waits on the PM above them, and the trackless works counted under them.
    const FLOW = { CELL: 34, PITCH: 56, ROW: 82, TOP: 24, RADIUS: 12, CURRENT_RADIUS: 17, CAPTION: 20, CAPTION_W: 5 * 56, SLOT: 4 };
    const flowSteps = {
      FLOW_A: [
        step('a1', 'merge', 'agent', { label: 'Merge the copy', state: 'done' }),
        step('a2', 'check', 'clock', { label: 'Location check', waitsOn: 'date:2099-01-01' }),
        step('a3', 'deploy', 'other', { label: 'Deploy the move', waitsOn: 'step:FLOW_B/b2' }),
        step('a4', 'script', 'agent', { label: 'Move the files', waitsOn: 'The database move' }),
        step('a5', 'click', 'you', { label: 'Open the window', state: 'waiting', reason: 'pick a window', open: 'https://console.example.com/windows' }),
      ],
      FLOW_B: [
        step('b1', 'merge', 'you', { label: 'Merge the previews', state: 'waiting', reason: 'pick the review depth', open: 'https://github.com/o/service/pull/50' }),
        step('b2', 'apply', 'agent', { label: 'Apply the gate' }),
        step('b3', 'click', 'you', { label: 'Slow log on', state: 'waiting', reason: 'yes on the slow-query log', open: 'https://console.example.com/slow-log' }),
        step('b4', 'script', 'agent', { label: 'Search moves', waitsOn: '  the database move ' }),
        step('b5', 'check', 'agent', { label: 'Check the gate', waitsOn: 'step:b2' }),
        step('b6', 'check', 'agent', { label: 'Rerun the ledger', waitsOn: 'step:FLOW_A/nope' }),
      ],
      FLOW_C: [
        step('c1', 'script', 'agent', { label: 'Build', state: 'done' }),
        step('c2', 'script', 'agent', { label: 'Memory fix', state: 'now', reason: 'then the access window' }),
        step('c3', 'deploy', 'other', { label: 'Deploy the schema', waitsOn: 'step:FLOW_A/a1' }),
        step('c4', 'check', 'agent', { label: 'Lone wait', waitsOn: 'only this step waits on it' }),
      ],
      FLOW_D: [step('d1', 'script', 'agent', { label: 'Rerun the copy', waitsOn: 'step:FLOW_C/missing' })],
      FLOW_E: [step('e1', 'script', 'other', { label: 'Reindex search', waitsOn: 'step:FLOW_REL/r2' })],
    };
    const flowTitles = { FLOW_A: 'Flow region move', FLOW_B: 'Flow preview copies', FLOW_C: 'Flow schema procedure', FLOW_D: 'Flow broken copy', FLOW_E: 'Flow search reindex',
      FLOW_ASK: 'Flow roles', FLOW_REL: 'Flow released' };
    // Released with its second step still open: a step of another work waits on it.
    assert.equal((await post('/api/mission/FLOW_REL', { title: flowTitles.FLOW_REL, state: 'working', phase: 'landing' })).status, 200);
    await setTrack('FLOW_REL', [step('r1', 'deploy', 'you', { state: 'done' }), step('r2', 'apply', 'agent', { label: 'Apply the index' })]);
    for (const key of Object.keys(flowSteps)) {
      assert.equal((await post(`/api/mission/${key}`, { title: flowTitles[key], state: 'working', phase: 'direct' })).status, 200);
      await setTrack(key, flowSteps[key]);
    }
    assert.equal((await post('/api/mission/FLOW_REL', { state: 'released' })).status, 200);
    const askBoard = await postBoard(port, SECRET, { title: 'Flow roles board', mission: 'FLOW_ASK',
      blocks: [{ kind: 'question', prompt: 'Land it?', widget: 'single', options: [{ label: 'Yes' }] }] });
    assert.equal((await post('/api/mission/FLOW_ASK', { title: flowTitles.FLOW_ASK, waitingOn: 'the landing brief', next: 'land' })).status, 200);
    // Three works with a round owed on a board of their own: a step of the PM's waiting by its
    // GitHub link too, a step of the PM's with nothing but the round, and an agent's step.
    const flowAsking = {
      FLOW_PAIR: ['Flow pair', [step('p1', 'merge', 'you', { label: 'Merge the pair', state: 'waiting', reason: 'your merge yes', open: 'https://github.com/o/service/pull/77' }),
        step('p2', 'deploy', 'agent', { label: 'Deploy the pair' })]],
      FLOW_ROUND: ['Flow round', [step('o1', 'click', 'you', { label: 'Pick the window' }), step('o2', 'script', 'agent', { label: 'Run it' })]],
      FLOW_AGENT: ['Flow agent asks', [step('g1', 'script', 'agent', { label: 'Copy the rows', state: 'now' }), step('g2', 'click', 'you', { label: 'Approve the copy' })]],
    };
    const flowBoards = {};
    for (const [key, [title, steps]] of Object.entries(flowAsking)) {
      assert.equal((await post(`/api/mission/${key}`, { title, state: 'working', phase: 'landing' })).status, 200);
      await setTrack(key, steps);
      flowBoards[key] = (await postBoard(port, SECRET, { title: `${title} board`, mission: key,
        blocks: [{ kind: 'question', prompt: 'Go?', widget: 'single', options: [{ label: 'Yes' }] }] })).boardId;
    }
    const flowViews = async () => JSON.parse((await rawRequest(port, 'GET', '/api/missions?steps=1', { headers: { [SECRET_HEADER]: SECRET } })).body).missions;
    {
      const views = Object.fromEntries((await flowViews()).map(m => [m.key, m]));
      assert.deepEqual(['FLOW_A', 'FLOW_B', 'FLOW_C', 'FLOW_D', 'FLOW_ASK', 'FLOW_REL'].map(k => views[k].view),
        ['needs-you', 'needs-you', 'working', 'working', 'needs-you', 'released'], 'setup: the Flow fixtures\' states');
      assert.deepEqual(views.FLOW_B.steps.map(s => s.reads), ['you', 'to-come', 'you', 'to-come', 'to-come', 'broken'], 'setup: FLOW_B\'s readings');
      assert.deepEqual([views.FLOW_REL.view, views.FLOW_E.steps[0].reads, views.FLOW_E.steps[0].link.key], ['released', 'held', 'FLOW_REL'], 'setup: FLOW_E held by a released work');
      assert.deepEqual(['FLOW_PAIR', 'FLOW_ROUND', 'FLOW_AGENT'].map(k => [views[k].waiting && views[k].waiting.board, views[k].steps.map(s => [s.reads, (s.opens || []).map(o => o.label).join(' ')])]), [
        [flowBoards.FLOW_PAIR, [['you', 'GitHub Board'], ['to-come', '']]],
        [flowBoards.FLOW_ROUND, [['you', 'Board'], ['to-come', '']]],
        [flowBoards.FLOW_AGENT, [['agent', ''], ['to-come', '']]],
      ], 'setup: the owed rounds\' works');
    }

    /** The served Flow page with the real indexScript running in it. */
    async function openFlowTab() {
      const page = await rawRequest(port, 'GET', '/flow', { headers: { [SECRET_HEADER]: SECRET } });
      assert.equal(page.status, 200);
      const tab = loadIndexAgainstDaemon(port, { secret: SECRET, html: page.body, stream: true, settler });
      await settler.settle();
      return {
        document: tab.document,
        location: tab.location,
        async click(el) {
          assert.ok(el, 'setup: the element to click is on the page');
          el.dispatchEvent(new StandInEvent('click'));
          await settler.settle();
        },
        async push(name, data) {
          const listeners = tab.stream && tab.stream.listeners.get(name);
          assert.ok(listeners && listeners.length, `the Flow page must listen for '${name}' on the daemon-wide stream`);
          tab.stream.dispatch(name, JSON.stringify(data));
          await settler.settle();
        },
        restoreFetch: tab.restoreFetch,
      };
    }

    async function bothFlowPaints(assertions) {
      const page = await rawRequest(port, 'GET', '/flow', { headers: { [SECRET_HEADER]: SECRET } });
      const tab = await openFlowTab();
      try {
        for (const doc of [parseHTML(page.body), tab.document]) await assertions(doc);
      } finally {
        tab.restoreFetch();
      }
    }

    const flowLines = doc => doc.querySelectorAll('div.flow-line');
    const flowLine = (doc, key) => flowLines(doc).find(l => l.getAttribute('data-key') === key) || null;
    const rowIndex = (doc, attr, value) => flowLines(doc).findIndex(l => l.getAttribute(attr) === value);
    /** A Flow line's columns in order: each stop, its done steps' stack and its "+N", the gaps left out. */
    const flowCols = line => line.querySelector('span.track-row').children.filter(c => !c.getAttribute('class').startsWith('track-gap'));
    /** The column step `id` of work `key` sits at on `doc`'s map: its stop's, else the fold's holding it. */
    const colAt = (doc, key, id) => flowCols(flowLine(doc, key)).findIndex(c => c.getAttribute('data-stop') === id
      || (c.getAttribute('data-holds') || '').split(' ').includes(id));
    const flowOverview = async () => JSON.parse((await rawRequest(port, 'GET', '/api/missions?steps=1', { headers: { [SECRET_HEADER]: SECRET } })).body);
    const pathEnds = g => {
      const nums = g.querySelector('path').getAttribute('d').match(/-?\d+(\.\d+)?/g).map(Number);
      return [nums[0], nums[1], nums[nums.length - 2], nums[nums.length - 1]];
    };
    /** An arrow's route as its corners: the path's start, each rounded corner's vertex (a Q
     * command's control point) and its end; any command but M, L and Q is refused. */
    const routeOf = g => {
      const d = g.querySelector('path').getAttribute('d');
      const parts = d.match(/[A-Za-z]|-?\d+(\.\d+)?/g);
      const points = [];
      for (let i = 0; i < parts.length;) {
        const cmd = parts[i];
        const n = { M: 2, L: 2, Q: 4 }[cmd];
        assert.ok(n, `the arrow's path holds only M, L and Q commands: ${d}`);
        const v = parts.slice(i + 1, i + 1 + n).map(Number);
        if (cmd === 'M') points.push({ x: v[0], y: v[1] });
        if (cmd === 'Q') points.push({ x: v[0], y: v[1] });
        i += 1 + n;
      }
      const nums = d.match(/-?\d+(\.\d+)?/g).map(Number);
      points.push({ x: nums[nums.length - 2], y: nums[nums.length - 1] });
      return points;
    };
    const captionAt = label => Number(/--flow-at:(-?[\d.]+)px/.exec(label.getAttribute('style'))[1]);
    /** The left edge, from its line's left, of caption `label` drawn `width` px wide where the
     * stylesheet places it. */
    const captionLeft = (label, width) => {
      const read = prop => resolveComputedProperty(styles, label, false, prop);
      const at = captionAt(label);
      const shift = { 'translateX(max(-50%, calc(-1 * var(--flow-at))))': Math.max(-width / 2, -at), 'translateX(-50%)': -width / 2, none: 0 }[read('transform')];
      assert.ok(shift !== undefined && read('left') === 'var(--flow-at)', `a caption placed at --flow-at: left ${read('left')}, transform ${read('transform')}`);
      return at + shift;
    };
    /** The map's stops and captions as boxes, from the served markup on the grid: a stop on
     * its cell's centre, the current one a cell wide; a caption a line under the cells, its
     * Broken link chip beside it. */
    const flowBoxes = doc => {
      const stops = [];
      const captions = [];
      flowLines(doc).forEach((line, r) => {
        const y = r * FLOW.ROW + FLOW.TOP + FLOW.CELL / 2;
        if (!line.querySelector('span.track-row')) return;
        flowCols(line).forEach((s, i) => {
          const cls = s.getAttribute('class');
          const half = (cls.includes('track-current') ? FLOW.CELL : 24) / 2;
          const wide = cls === 'track-later' ? FLOW.CELL / 2 : half;
          const x = i * FLOW.PITCH + FLOW.CELL / 2;
          stops.push({ name: `${line.getAttribute('data-key')} column ${i + 1}`, x0: x - wide, x1: x + wide, y0: y - half, y1: y + half });
        });
        const label = line.querySelector('span.flow-label');
        if (!label) return;
        const x0 = Math.max(0, captionAt(label) - FLOW.CAPTION_W / 2);
        const top = r * FLOW.ROW + FLOW.TOP + FLOW.CELL + 3;
        captions.push({ name: `${line.getAttribute('data-key')} caption`, x0, x1: x0 + FLOW.CAPTION_W + (label.querySelector('span.track-chip') ? 106 : 0), y0: top, y1: top + FLOW.CAPTION });
      });
      return { stops, captions };
    };
    const crosses = (a, b, box) => {
      const [x0, x1, y0, y1] = [Math.min(a.x, b.x), Math.max(a.x, b.x), Math.min(a.y, b.y), Math.max(a.y, b.y)];
      return x0 < box.x1 - 0.5 && x1 > box.x0 + 0.5 && y0 < box.y1 - 0.5 && y1 > box.y0 + 0.5;
    };
    const flowItems = (doc, list) => doc.querySelector(`section.flow-list[data-list="${list}"]`).querySelectorAll('li.flow-item').map(li => [
      li.querySelector('b.flow-item-work').textContent, li.querySelector('span.flow-item-line').textContent,
      li.querySelector('.flow-item-link').getAttribute('href') || li.querySelector('.flow-item-link').getAttribute('data-href'), li.querySelectorAll('span.track-chip').map(c => c.textContent).join(''),
    ]);
    const mine = items => items.filter(i => i[0].startsWith('Flow '));

    await check('Flow is served at /flow to a signed-in browser and to the secret, and refused with no credential', async () => {
      const bare = await rawRequest(port, 'GET', '/flow', { headers: {} });
      assert.equal(bare.status, 401);
      assert.equal(parseHTML(bare.body).querySelector('section#flow'), null, 'nothing of the view leaks into the refusal');
      for (const headers of [{ cookie: sessionCookieHeader(SECRET) }, { [SECRET_HEADER]: SECRET }]) {
        const page = await rawRequest(port, 'GET', '/flow', { headers });
        assert.equal(page.status, 200);
        assert.ok(parseHTML(page.body).querySelector('main#flow-view section#flow div.flow-map'), 'the map in the Flow view');
      }
    });

    await check('Flow draws one line for each work with a track that is not released, none for a released or a trackless one: its title, the current step\'s number of the total and the phase, its done steps one stack before its first open stop, and every other step a stop', async () => {
      const expected = (await flowViews()).filter(m => m.track && m.view !== 'released').map(m => m.key).sort();
      await bothFlowPaints(doc => {
        const keys = flowLines(doc).map(l => l.getAttribute('data-key')).filter(Boolean);
        assert.deepEqual([...keys].sort(), expected, 'one line a tracked open work, each once');
        for (const key of ['FLOW_A', 'FLOW_B', 'FLOW_C', 'FLOW_D', 'TRACK_CARD']) assert.ok(keys.includes(key), key);
        for (const key of ['FLOW_REL', 'FLOW_ASK', 'WORKING_ONE']) assert.ok(!keys.includes(key), `${key} has no line`);
        const line = flowLine(doc, 'FLOW_A');
        assert.deepEqual([line.querySelector('a.flow-title').textContent, line.querySelector('a.flow-sub').textContent], ['Flow region move', '2 of 5 · direct']);
        assert.deepEqual(flowCols(line).map(c => [c.tagName.toLowerCase(), c.getAttribute('class'), c.getAttribute('data-stop') || c.getAttribute('data-holds')]), [
          ['button', 'track-done', 'a1'],
          ['a', 'track-stop reads-clock holder-clock track-current', 'a2'],
          ['a', 'track-stop reads-held holder-other', 'a3'],
          ['a', 'track-stop reads-to-come holder-agent', 'a4'],
          ['a', 'track-stop reads-you holder-you', 'a5'],
        ]);
        const card = flowCols(flowLine(doc, 'TRACK_CARD'));
        assert.deepEqual([card[0].getAttribute('data-holds'), card[0].querySelector('b').textContent, card.filter(c => c.getAttribute('class').includes('reads-done')).length],
          ['build review late', '3', 0], 'a done step after the current one folds into the stack too');
        assert.deepEqual(card.map((s, i) => (s.getAttribute('class').includes('track-current') ? [i, s.getAttribute('aria-label')] : null)).filter(Boolean),
          [[1, 'Step 3 of 13: Merge the sweep fix, waits on you']], 'the current stop is the first not done, and only it');
      });
    });

    await check('Flow labels the current stop of each line that asks nothing of the PM with its holder and label, the long form in its tooltip, and a broken current step carries broken link beside it; a line that asks draws no label', async () => {
      await bothFlowPaints(doc => {
        const label = key => {
          const l = flowLine(doc, key).querySelector('span.flow-label');
          return [l.querySelector('span.flow-label-text').textContent, l.getAttribute('title'), l.querySelectorAll('span.track-chip').map(c => c.textContent)];
        };
        for (const key of ['FLOW_A', 'FLOW_B', 'FLOW_AGENT']) assert.equal(flowLine(doc, key).querySelector('span.flow-label'), null, key);
        assert.deepEqual(label('FLOW_E'), ['Other work: Reindex search', 'Other work: Reindex search', []]);
        assert.deepEqual(label('FLOW_C'), ['Agent: Memory fix', 'Agent is on it: Memory fix', []]);
        assert.deepEqual(label('FLOW_D'), ['Agent: Rerun the copy', 'Broken link: Rerun the copy', ['Broken link']]);
      });
    });

    const arrowsTo = doc => Object.fromEntries(doc.querySelectorAll('svg.flow-arrows g.flow-arrow')
      .filter(g => g.getAttribute('data-from') && g.getAttribute('data-to').startsWith('FLOW_')).map(g => [g.getAttribute('data-to'), g]));
    await check('Flow draws an arrow from a step to each step of another work that waits on it, each end on its stop\'s top edge straight above its centre; none from a done step folded in its stack, one drawn done once the stack is open; none for a wait on the same work or a broken link', async () => {
      const x = (doc, key, id) => colAt(doc, key, id) * FLOW.PITCH + FLOW.CELL / 2;
      const top = (doc, key) => rowIndex(doc, 'data-key', key) * FLOW.ROW + FLOW.TOP + FLOW.CELL / 2 - FLOW.RADIUS;
      await bothFlowPaints(doc => {
        const byTo = arrowsTo(doc);
        assert.deepEqual(Object.keys(byTo).sort(), ['FLOW_A/a3'], 'no arrow to c3 (a1 is done, in its stack), b5 (its own work), b6 and d1 (broken links) or e1 (its work released, with no line)');
        assert.equal(flowLine(doc, 'FLOW_E').querySelector('a.track-stop').getAttribute('aria-label'), 'Step 1 of 1: Reindex search, other work, after Flow released, step 2',
          'a step held by a work with no line says what holds it');
        assert.deepEqual([byTo['FLOW_A/a3'].getAttribute('data-from'), byTo['FLOW_A/a3'].getAttribute('class'), byTo['FLOW_A/a3'].getAttribute('aria-label')],
          ['FLOW_B/b2', 'flow-arrow', 'Flow region move: Deploy the move cannot start before Flow preview copies: Apply the gate']);
        assert.deepEqual(pathEnds(byTo['FLOW_A/a3']), [x(doc, 'FLOW_B', 'b2'), top(doc, 'FLOW_B'), x(doc, 'FLOW_A', 'a3'), top(doc, 'FLOW_A')]);
      });
      const doc = parseHTML(flowParts(await flowOverview(), { FLOW_A: true }).html);
      const open = arrowsTo(doc)['FLOW_C/c3'];
      assert.deepEqual([open.getAttribute('data-from'), open.getAttribute('class'), open.getAttribute('aria-label')],
        ['FLOW_A/a1', 'flow-arrow is-done', 'Flow schema procedure: Deploy the schema cannot start before Flow region move: Merge the copy']);
      assert.equal(colAt(doc, 'FLOW_A', 'a1'), 1, 'setup: a1 shows beside its open stack');
      assert.deepEqual(pathEnds(open), [x(doc, 'FLOW_A', 'a1'), top(doc, 'FLOW_A'), x(doc, 'FLOW_C', 'c3'), top(doc, 'FLOW_C')]);
    });

    /** Each leg of each arrow on `doc`'s map that crosses a stop or a caption, leaves a right
     * angle, runs across outside a channel's clear band or up or down outside a lane's gap. */
    const routeFaults = doc => {
      const { stops, captions } = flowBoxes(doc);
      const inChannel = y => { const at = ((y % FLOW.ROW) + FLOW.ROW) % FLOW.ROW; return at > 0 && at < FLOW.TOP; };
      const inLane = x => { const off = ((x - FLOW.CELL - (FLOW.PITCH - FLOW.CELL) / 2) % FLOW.PITCH + FLOW.PITCH) % FLOW.PITCH; return Math.min(off, FLOW.PITCH - off) <= 2 * FLOW.SLOT; };
      const wrong = [];
      for (const g of doc.querySelectorAll('svg.flow-arrows g.flow-arrow')) {
        const route = routeOf(g);
        route.slice(1).forEach((b, k) => {
          const a = route[k];
          const leg = `${g.getAttribute('data-to')} leg ${k + 1} ${a.x},${a.y} to ${b.x},${b.y}`;
          const first = k === 0;
          const last = k === route.length - 2;
          if (a.x !== b.x && a.y !== b.y) wrong.push(`${leg}: not at a right angle`);
          for (const box of [...stops, ...captions]) if (crosses(a, b, box)) wrong.push(`${leg}: crosses ${box.name}`);
          if (a.y === b.y && !inChannel(a.y)) wrong.push(`${leg}: across outside a channel`);
          if (a.x === b.x && !inLane(a.x) && !first && !last) wrong.push(`${leg}: up or down outside a lane`);
          if (a.x === b.x && (first || last) && !inLane(a.x) && !(Math.abs(a.y - b.y) < FLOW.TOP + FLOW.CELL / 2)) wrong.push(`${leg}: a stop's own leg runs past its channel`);
        });
      }
      return wrong;
    };
    /** Each pair of overlapping runs in one lane or channel, less than 4px apart, from two
     * sources (a step, or a shared wait's line): runs of one source share their trunk. */
    const runsOnTop = doc => {
      const owner = g => g.getAttribute('data-from') || `wait ${g.getAttribute('data-wait')}`;
      const legs = doc.querySelectorAll('svg.flow-arrows g.flow-arrow').flatMap(g => {
        const route = routeOf(g);
        return route.slice(1).map((b, k) => ({ g, a: route[k], b, k, n: route.length - 1 }));
      }).filter(l => l.k > 0 && l.k < l.n - 1);
      const flat = l => (l.a.y === l.b.y ? ['y', l.a.y, Math.min(l.a.x, l.b.x), Math.max(l.a.x, l.b.x)] : ['x', l.a.x, Math.min(l.a.y, l.b.y), Math.max(l.a.y, l.b.y)]);
      const wrong = [];
      legs.forEach((p, i) => legs.slice(i + 1).forEach(q => {
        if (owner(p.g) === owner(q.g)) return;
        const [pa, pv, p0, p1] = flat(p);
        const [qa, qv, q0, q1] = flat(q);
        if (pa === qa && Math.abs(pv - qv) < FLOW.SLOT && p0 < q1 && q0 < p1) wrong.push(`${p.g.getAttribute('data-to')} and ${q.g.getAttribute('data-to')} on ${pa} ${pv} and ${qv}`);
      }));
      return wrong;
    };

    await check('no arrow of the Flow map crosses a stop or a caption: each runs at right angles, across only in the clear channel above a line\'s stops and up or down only in a lane midway between two columns, leaving and entering its stops at their tops', async () => {
      await bothFlowPaints(doc => {
        assert.ok(doc.querySelectorAll('svg.flow-arrows g.flow-arrow').length >= 4 && flowBoxes(doc).captions.length > 3, 'setup: arrows and captions on the map');
        assert.deepEqual(routeFaults(doc), []);
      });
    });

    await check('two arrows never draw on top of each other: runs of two sources sharing a lane or a channel sit 4px apart', async () => {
      await bothFlowPaints(doc => assert.deepEqual(runsOnTop(doc), []));
    });

    // Works drawn straight through flowParts, the renderer the page and the server share:
    // `waiters` works whose one step waits on a step of the work in row 0. Several sources sit
    // right of the two free lanes past the waiters' captions, so their runs to either overlap.
    const flowDoc = (sources, waiters) => {
      const view = (key, steps) => ({ key, title: `Work ${key}`, view: 'working', phase: 'direct',
        track: { count: steps.length, done: 0, current: steps[0] }, steps });
      const first = Math.ceil(FLOW.CAPTION_W / FLOW.PITCH) + 2;
      const hubSteps = Array.from({ length: sources + first }, (_, i) => ({ n: i + 1, id: `h${i + 1}`, label: `Hub step ${i + 1}`, kind: 'script',
        holder: 'agent', reads: i ? 'to-come' : 'agent' }));
      const works = [view('HUB', hubSteps)];
      for (let w = 0; w < waiters; w++) {
        const at = sources === 1 ? 0 : first + (w % sources);
        works.push(view(`W${w}`, [{ n: 1, id: 'w1', label: `Waits on the hub ${w}`, kind: 'deploy', holder: 'other', reads: 'held',
          waitsOn: `step:HUB/h${at + 1}`, link: { key: 'HUB', id: `h${at + 1}`, n: at + 1, label: `Hub step ${at + 1}`, title: 'Work HUB' } }]));
      }
      return parseHTML(flowParts({ now: new Date().toISOString(), missions: works }).html);
    };

    await check('ten works waiting on one step: their arrows share one trunk that forks, every run inside its lane\'s gap and its channel\'s clear band, none over a run of another source', () => {
      const doc = flowDoc(1, 10);
      assert.equal(doc.querySelectorAll('svg.flow-arrows g.flow-arrow').length, 10, 'setup: ten arrows');
      assert.deepEqual(routeFaults(doc), []);
      assert.deepEqual(runsOnTop(doc), []);
    });

    await check('a lane holds five overlapping runs of different steps and a sixth takes the next lane; a channel holds five, and a sixth shares its least-loaded slot, the one overlap the map allows', () => {
      const doc = flowDoc(6, 6);
      const arrows = doc.querySelectorAll('svg.flow-arrows g.flow-arrow');
      assert.equal(new Set(arrows.map(g => g.getAttribute('data-from'))).size, 6, 'setup: six sources');
      assert.deepEqual(routeFaults(doc), []);
      const lanes = arrows.map(g => routeOf(g)[2].x);
      const laneOf = x => Math.round((x - 45) / FLOW.PITCH);
      const byLane = lanes.reduce((n, x) => ({ ...n, [laneOf(x)]: (n[laneOf(x)] || 0) + 1 }), {});
      assert.deepEqual(Object.values(byLane).sort(), [1, 5], `five runs in one lane, the sixth in the next: ${lanes.join(', ')}`);
      const over = runsOnTop(doc);
      assert.equal(over.length, 1, over.join('; '));
      assert.match(over[0], / on y 12 and 12$/, 'in the channel above row 0, on its middle slot');
    });

    await check('a current stop\'s caption is centred under it, at most five pitches wide, one line cut with an ellipsis, and never starts left of its line: near the line\'s start it starts at the line\'s edge', async () => {
      const CAP = FLOW.CAPTION_W;
      await bothFlowPaints(doc => {
        const read = (el, prop) => resolveComputedProperty(styles, el, false, prop);
        const wrong = [];
        for (const line of flowLines(doc).filter(l => l.querySelector('span.flow-label'))) {
          const label = line.querySelector('span.flow-label');
          const at = flowCols(line).findIndex(s => s.getAttribute('class').includes('track-current'));
          const x = at * FLOW.PITCH + FLOW.CELL / 2;
          if (captionAt(label) !== x || captionLeft(label, CAP) !== Math.max(0, x - CAP / 2)) wrong.push(`${line.getAttribute('data-key')}: at ${captionAt(label)}, left ${captionLeft(label, CAP)}`);
        }
        assert.deepEqual(wrong, []);
        const label = doc.querySelector('span.flow-label');
        assert.deepEqual(['max-width', 'box-sizing', 'white-space'].map(p => read(label, p)), ['calc(5 * (var(--track-cell) + var(--track-gap)))', 'border-box', 'nowrap']);
        assert.deepEqual(['overflow', 'text-overflow'].map(p => read(label.querySelector('span.flow-label-text'), p)), ['hidden', 'ellipsis']);
      });
      const long = 'A label long enough to fill the caption to its cap and past it';
      const work = (key, done) => {
        const steps = [...Array(done)].map((_, i) => ({ n: i + 1, id: `d${i}`, label: 'Done', kind: 'check', holder: 'agent', reads: 'done' }))
          .concat([{ n: done + 1, id: 'now', label: long, kind: 'script', holder: 'agent', reads: 'agent' }]);
        return { key, title: key, view: 'working', phase: 'direct', track: { count: steps.length, done, current: steps[done] }, steps };
      };
      const doc = parseHTML(flowParts({ now: new Date().toISOString(), missions: [work('AT_ZERO', 0), work('AT_ONE', 1), work('AT_TWO', 1), work('AT_THREE', 2)] },
        { AT_TWO: true, AT_THREE: true }).html);
      assert.deepEqual(['AT_ZERO', 'AT_ONE', 'AT_TWO', 'AT_THREE'].map(k => flowCols(flowLine(doc, k)).findIndex(c => c.getAttribute('class').includes('track-current'))), [0, 1, 2, 3],
        'setup: the current stop in the first four columns, after a stack and its open done steps');
      assert.deepEqual(['AT_ZERO', 'AT_ONE', 'AT_TWO', 'AT_THREE'].map(k => captionLeft(flowLine(doc, k).querySelector('span.flow-label'), CAP)), [0, 0, 0, 185 - 140],
        'at the cap, the captions of the first three columns start at the line\'s edge, the fourth\'s is centred');
    });

    await check('each Flow line\'s second line counts as the lists do: the current step\'s number of the total and the phase, a work with every step done "<N> of <N> done"', async () => {
      await bothFlowPaints(doc => {
        const moving = flowItems(doc, 'moving');
        assert.ok(moving.length > 2, 'setup: works moving without you');
        const wrong = moving.flatMap(([title, line]) => {
          const sub = flowLines(doc).find(l => l.querySelector('a.flow-title') && l.querySelector('a.flow-title').textContent === title).querySelector('a.flow-sub').textContent;
          return sub.split(' · ')[0] === line.split(' · ')[0] ? [] : [`${title}: "${sub}" by "${line}"`];
        });
        assert.deepEqual(wrong, []);
        assert.equal(flowLine(doc, 'TRACK_ALLDONE').querySelector('a.flow-sub').textContent.split(' · ')[0], '2 of 2 done');
      });
    });

    await check('a Flow line\'s name and its second line are each one line cut with an ellipsis inside the name column, the second line\'s whole text in its title', async () => {
      await bothFlowPaints(doc => {
        const read = (el, prop) => resolveComputedProperty(styles, el, false, prop);
        const subs = doc.querySelectorAll('div.flow-name .flow-sub');
        assert.ok(subs.length > 5, 'setup: the lines');
        assert.deepEqual(subs.filter(s => s.getAttribute('title') !== s.textContent).map(s => s.textContent), []);
        for (const el of [subs[0], doc.querySelector('div.flow-name .flow-title')]) {
          assert.deepEqual(['overflow', 'text-overflow', 'white-space'].map(p => read(el, p)), ['hidden', 'ellipsis', 'nowrap'], el.getAttribute('class'));
        }
      });
    });

    await check('every Flow list item has one shape: the work\'s title, then what it opens on a tracked row of "On you now" and its holder chip on the other two boxes, then the one line, its whole text in its title', async () => {
      await bothFlowPaints(doc => {
        const wrong = [];
        assert.ok(doc.querySelector('section.flow-list[data-list="nobody"]'), 'setup: a work nobody is on');
        for (const list of ['you', 'moving', 'nobody']) {
          for (const li of doc.querySelector(`section.flow-list[data-list="${list}"]`).querySelectorAll('li.flow-item')) {
            const link = li.children[0];
            const shape = [li.children.length, ...link.children.map(c => `${c.tagName.toLowerCase()}.${c.getAttribute('class').split(' ')[0]}`)];
            const middle = list !== 'you' ? ['span.track-chip'] : link.tagName.toLowerCase() === 'div' ? ['span.flow-item-opens'] : [];
            const want = [1, 'b.flow-item-work', ...middle, 'span.flow-item-line'];
            const line = link.querySelector('span.flow-item-line');
            if (JSON.stringify(shape) !== JSON.stringify(want) || line.getAttribute('title') !== line.textContent) wrong.push(`${list}: ${shape.join(' ')}, title "${line.getAttribute('title')}"`);
          }
        }
        assert.deepEqual(wrong, []);
        const read = (sel, prop) => resolveComputedProperty(styles, doc.querySelector(sel), false, prop);
        assert.deepEqual([read('span.flow-item-line', '-webkit-line-clamp'), read('b.flow-item-work', 'white-space'), read('div.flow-lists', 'align-items')],
          ['2', 'nowrap', 'stretch'], 'the one line two lines at most, the title one, the two lists one height');
      });
    });

    await check('one pitch: the full bar on a round\'s page, on the track page and on a Flow line lays its stops in one cell and gap, the pitch Flow\'s arrows are drawn on, packed in a grid whose connectors never stretch', async () => {
      const pitchBoard = await postBoard(port, SECRET, { title: 'Flow pitch board', mission: 'FLOW_B', blocks: [{ kind: 'markdown', text: 'Shown.' }] });
      const served = async route => parseHTML((await rawRequest(port, 'GET', route, { headers: { [SECRET_HEADER]: SECRET } })).body);
      const bars = {
        round: (await served(`/b/${pitchBoard.boardId}`)).querySelector('div.round-track .track-bar'),
        track: (await served('/track/FLOW_B')).querySelector('section#track-page .track-bar'),
        flow: flowLine(await served('/flow'), 'FLOW_B').querySelector('.track-bar'),
      };
      const read = (el, prop) => resolveComputedProperty(styles, el, false, prop);
      for (const [view, bar] of Object.entries(bars)) {
        const row = bar.querySelector('span.track-row');
        assert.deepEqual([bar.getAttribute('data-form'), read(bar, '--track-cell'), read(bar, '--track-gap'), read(row, 'display'), read(row, 'grid-auto-rows'), read(row, 'row-gap')],
          ['full', `${FLOW.CELL}px`, `${FLOW.PITCH - FLOW.CELL}px`, 'grid', 'var(--track-cell)', 'var(--track-gap)'], view);
      }
      assert.deepEqual(['round', 'track'].map(view => read(bars[view].querySelector('span.track-row'), 'grid-template-columns')),
        ['repeat(auto-fill, var(--track-cell) var(--track-gap))', 'repeat(auto-fill, var(--track-cell) var(--track-gap))'], 'left-packed, wrapping on the pitch');
      assert.deepEqual(['grid-template-columns', 'grid-auto-flow', 'grid-auto-columns'].map(p => read(bars.flow.querySelector('span.track-row'), p)),
        ['none', 'column', 'var(--track-cell) var(--track-gap)'], 'a Flow line keeps one row on the same pitch');
    });

    /** Each row of "On you now": its title, one line, where a click on it goes and whether in a
     * new tab, then each button as [text, href or Done's key/id, target, rel, hover text]. */
    const askRows = doc => doc.querySelector('section.flow-list[data-list="you"]').querySelectorAll('li.flow-item').map(li => {
      const row = li.querySelector('.flow-item-link');
      return [li.querySelector('b.flow-item-work').textContent, li.querySelector('span.flow-item-line').textContent,
        row.getAttribute('href') || row.getAttribute('data-href'), row.hasAttribute('data-blank'),
        row.querySelectorAll('a.flow-open, button.flow-done').map(b => [b.textContent, b.getAttribute('href') || `${b.getAttribute('data-done')}/${b.getAttribute('data-done-id')}`,
          b.getAttribute('target'), b.getAttribute('rel'), b.getAttribute('title')])];
    });

    await check('"On you now" lists every step that waits on the PM and every work owing a round, each row opening what it waits on, its buttons Board, GitHub (github.com alone) or Link with the host in their hover text, a link in a new tab, both on a step with a link while a round is open, and Done beside a link alone; then each trackless work in needs you; its heading counts them', async () => {
      const ext = ['_blank', 'noopener noreferrer'];
      const board = key => `/b/${flowBoards[key]}#round:1`;
      const round = key => ['Board', board(key), null, null, 'Round 1 of its board'];
      await bothFlowPaints(doc => {
        const rows = askRows(doc);
        assert.deepEqual(rows.filter(r => r[0].startsWith('Flow ')).slice().sort(), [
          ['Flow agent asks', '1 of 2 · Copy the rows', board('FLOW_AGENT'), false, [round('FLOW_AGENT')]],
          ['Flow pair', '1 of 2 · Merge the pair, your merge yes', 'https://github.com/o/service/pull/77', true,
            [['GitHub', 'https://github.com/o/service/pull/77', ...ext, 'github.com'], round('FLOW_PAIR'), ['Done', 'FLOW_PAIR/p1', null, null, null]]],
          ['Flow preview copies', '1 of 6 · Merge the previews, pick the review depth', 'https://github.com/o/service/pull/50', true,
            [['GitHub', 'https://github.com/o/service/pull/50', ...ext, 'github.com'], ['Done', 'FLOW_B/b1', null, null, null]]],
          ['Flow preview copies', '3 of 6 · Slow log on, yes on the slow-query log', 'https://console.example.com/slow-log', true,
            [['Link', 'https://console.example.com/slow-log', ...ext, 'console.example.com'], ['Done', 'FLOW_B/b3', null, null, null]]],
          ['Flow region move', '5 of 5 · Open the window, pick a window', 'https://console.example.com/windows', true,
            [['Link', 'https://console.example.com/windows', ...ext, 'console.example.com'], ['Done', 'FLOW_A/a5', null, null, null]]],
          ['Flow roles', 'the landing brief', `/b/${askBoard.boardId}#round:1`, false, []],
          ['Flow round', '1 of 2 · Pick the window', board('FLOW_ROUND'), false, [round('FLOW_ROUND')]],
        ]);
        const firstTrackless = rows.findIndex(r => r[0] === 'Flow roles');
        assert.ok(firstTrackless > 0 && rows.slice(firstTrackless).every(r => !r[4].length), 'the tracked works first, then the trackless ones');
        assert.equal(doc.querySelector('section.flow-list[data-list="you"] span.mission-col-count').textContent, String(rows.length));
        assert.equal(doc.querySelector('section.flow-list[data-list="you"] span.mission-badge').textContent, 'On you now');
      });
    });

    await check('"Moving without you" lists the current step of each tracked work that asks nothing of the PM, with its holder, a work with no board opening its track page; a work that asks is not there', async () => {
      await bothFlowPaints(doc => {
        const items = mine(flowItems(doc, 'moving'));
        assert.deepEqual(items.slice().sort(), [
          ['Flow broken copy', '1 of 1 · Rerun the copy, broken link', '/track/FLOW_D', 'Broken link'],
          ['Flow schema procedure', '2 of 4 · Memory fix, then the access window', '/track/FLOW_C', 'Agent is on it'],
          ['Flow search reindex', '1 of 1 · Reindex search, after Flow released, step 2', '/track/FLOW_E', 'Other work'],
        ]);
        assert.equal(doc.querySelector('section.flow-list[data-list="moving"] span.mission-badge').textContent, 'Moving without you');
      });
    });

    // Long works drawn straight through flowParts: `n` steps, the first `done` done, the next one
    // the current step reading `current`, `you` the indexes of later steps that wait on the PM,
    // every other step to-come, its holders taking turns; `waits` maps an index to a link.
    const longWork = (key, n, { done = 2, current = 'agent', you = [], waits = {} } = {}) => {
      const holders = ['you', 'agent', 'other', 'clock'];
      const steps = Array.from({ length: n }, (_, i) => {
        const id = `s${i + 1}`;
        const reads = i < done ? 'done' : i === done ? current : you.includes(i) ? 'you' : waits[i] ? 'held' : 'to-come';
        const link = waits[i] && { key: waits[i][0], id: waits[i][1], n: Number(waits[i][1].slice(1)), label: `Step ${waits[i][1]}`, title: `Work ${waits[i][0]}` };
        return { n: i + 1, id, label: `Step ${id}`, kind: 'script', holder: you.includes(i) ? 'you' : holders[i % 4], reads,
          ...(link ? { waitsOn: `step:${link.key}/${link.id}`, link } : {}) };
      });
      return { key, title: `Work ${key}`, view: 'working', phase: 'direct', track: { count: n, done, current: steps[done] }, steps };
    };
    const drawn = (works, opened) => parseHTML(flowParts({ now: new Date().toISOString(), missions: works }, opened).html);
    const colsOf = (doc, key) => flowCols(flowLine(doc, key)).map(c => c.getAttribute('class') === 'track-done' ? `stack ${c.querySelector('b').textContent}`
      : c.getAttribute('class') === 'track-later' ? `${c.textContent} ${c.getAttribute('data-holds')}` : c.getAttribute('data-stop'));

    await check('every line that waits on the PM is yellow and above every line that does not: a step of theirs waiting by its link, a later one too, or a round its work owes whoever holds its next step, its Board under the done stack when every step is done', async () => {
      const read = (el, prop) => resolveComputedProperty(styles, el, false, prop);
      await bothFlowPaints(doc => {
        const lines = flowLines(doc).filter(l => l.getAttribute('data-key'));
        const yellow = lines.map(l => l.getAttribute('class').split(' ').includes('flow-on-you'));
        const keys = lines.map(l => l.getAttribute('data-key'));
        assert.deepEqual(['FLOW_A', 'FLOW_B', 'FLOW_PAIR', 'FLOW_ROUND', 'FLOW_AGENT', 'FLOW_C', 'FLOW_D', 'FLOW_E'].map(k => [k, yellow[keys.indexOf(k)]]),
          [['FLOW_A', true], ['FLOW_B', true], ['FLOW_PAIR', true], ['FLOW_ROUND', true], ['FLOW_AGENT', true], ['FLOW_C', false], ['FLOW_D', false], ['FLOW_E', false]]);
        assert.ok(yellow.includes(false), 'setup: lines that wait on nobody');
        assert.equal(yellow.indexOf(false), yellow.lastIndexOf(true) + 1, `the yellow lines first: ${keys.map((k, i) => `${k}${yellow[i] ? '*' : ''}`).join(' ')}`);
        const line = flowLine(doc, 'FLOW_A');
        assert.deepEqual([read(line, 'background'), read(line.querySelector('div.flow-name'), 'box-shadow')],
          ['var(--warning-soft)', 'inset 3px 0 0 var(--warning), inset 0 0 0 999px var(--warning-soft)']);
      });
      const parkedAsks = longWork('PARKED_ASKS', 3, { done: 0, current: 'agent', you: [2] });
      parkedAsks.steps[2].opens = [{ kind: 'link', href: 'https://github.com/o/a/pull/1', label: 'GitHub', host: 'github.com' }];
      const order = drawn([longWork('WORKING_FIRST', 3), { ...parkedAsks, view: 'parked' }]);
      assert.deepEqual(flowLines(order).map(l => [l.getAttribute('data-key'), l.getAttribute('class')]),
        [['PARKED_ASKS', 'flow-line flow-on-you'], ['WORKING_FIRST', 'flow-line']], 'a waiting line from a later column first');
      const finished = longWork('ALL_DONE', 3, { done: 3 });
      const owed = drawn([longWork('WORKING_FIRST', 3), { ...finished, track: { count: 3, done: 3, current: null }, waiting: { board: 'b_done', round: 2 } }]);
      assert.deepEqual([flowLines(owed).map(l => [l.getAttribute('data-key'), l.getAttribute('class')]), flowItems(owed, 'you').map(([title, line, href]) => [title, line, href]),
        flowLine(owed, 'ALL_DONE').querySelectorAll('span.flow-opens a.flow-open').map(b => [b.textContent, b.getAttribute('href')])],
      [[['ALL_DONE', 'flow-line flow-on-you'], ['WORKING_FIRST', 'flow-line']], [['Work ALL_DONE', '3 of 3 · all steps done', '/b/b_done#round:2']], [['Board', '/b/b_done#round:2']]],
      'a work with every step done that owes a round');
    });

    await check('on the map an unfilled button sits under each stop that waits on the PM, centred on it, in place of its step\'s text, which its stop\'s hover text keeps; the stop opens what the button opens; an owed round on an agent\'s next step hangs its Board under that blue stop; Done is never on the map', async () => {
      const read = (el, prop) => resolveComputedProperty(styles, el, false, prop);
      await bothFlowPaints(doc => {
        const under = key => flowLine(doc, key).querySelectorAll('span.flow-opens').map(g => [Number(/--flow-at:(-?[\d.]+)px/.exec(g.getAttribute('style'))[1]),
          g.querySelectorAll('a.flow-open').map(b => [b.textContent, b.getAttribute('href'), b.getAttribute('target')])]);
        const x = (key, id) => colAt(doc, key, id) * FLOW.PITCH + FLOW.CELL / 2;
        const stopOf = (key, id) => flowCols(flowLine(doc, key)).find(c => c.getAttribute('data-stop') === id);
        const pair = `/b/${flowBoards.FLOW_PAIR}#round:1`;
        assert.deepEqual(under('FLOW_PAIR'), [[x('FLOW_PAIR', 'p1'), [['GitHub', 'https://github.com/o/service/pull/77', '_blank'], ['Board', pair, null]]]]);
        assert.deepEqual(under('FLOW_A'), [[x('FLOW_A', 'a5'), [['Link', 'https://console.example.com/windows', '_blank']]]], 'a later step\'s');
        assert.deepEqual(under('FLOW_B').map(g => g[0]), [x('FLOW_B', 'b1'), x('FLOW_B', 'b3')], 'one under each');
        assert.deepEqual(under('FLOW_AGENT'), [[x('FLOW_AGENT', 'g1'), [['Board', `/b/${flowBoards.FLOW_AGENT}#round:1`, null]]]]);
        const p1 = stopOf('FLOW_PAIR', 'p1');
        assert.deepEqual([p1.getAttribute('href'), p1.getAttribute('target'), p1.getAttribute('rel'), p1.getAttribute('title')],
          ['https://github.com/o/service/pull/77', '_blank', 'noopener noreferrer', 'Step 1 of 2: Merge the pair, waits on you']);
        const g1 = stopOf('FLOW_AGENT', 'g1');
        assert.deepEqual([g1.getAttribute('class'), g1.getAttribute('href')], ['track-stop reads-agent holder-agent track-current', `/b/${flowBoards.FLOW_AGENT}#round:1`]);
        assert.deepEqual([doc.querySelector('div.flow-map').querySelectorAll('button.flow-done').length, doc.querySelectorAll('section.flow-list[data-list="you"] button.flow-done').length > 0],
          [0, true], 'Done in "On you now" alone');
        const button = doc.querySelector('span.flow-opens a.flow-open');
        assert.deepEqual(['background', 'border', 'color'].map(prop => read(button, prop)), ['none', '1.5px solid var(--warning)', 'var(--warning)']);
        const group = doc.querySelector('span.flow-opens');
        assert.deepEqual(['position', 'top', 'left', 'transform'].map(prop => read(group, prop)),
          ['absolute', 'calc(var(--flow-top) + var(--track-cell) + 3px)', 'var(--flow-at)', 'translateX(max(-50%, calc(-1 * var(--flow-at))))']);
      });
      const asking = (opens, extra = {}) => {
        const w = longWork('ASKS', 3, { done: 0, current: 'you' });
        w.steps[0] = { ...w.steps[0], holder: 'you', state: 'waiting', opens };
        return { ...w, ...extra };
      };
      const plainLink = drawn([asking([{ kind: 'link', href: 'http://plain.example/x', label: 'Link', host: 'plain.example' },
        { kind: 'link', href: 'javascript:alert(1)', label: 'Link', host: '' }])]);
      assert.deepEqual([plainLink.querySelectorAll('a.flow-open').length, flowCols(flowLine(plainLink, 'ASKS'))[0].getAttribute('href')], [0, '/track/ASKS'],
        'a link that is not https is drawn nowhere');
    });

    await check('Done sits beside the link of a step stored waiting by it, and never beside a merge step naming a PR, which only that PR\'s merge moves', () => {
      const link = { kind: 'link', href: 'https://github.com/o/service/pull/9', label: 'GitHub', host: 'github.com' };
      const waitingBy = (key, more) => {
        const w = longWork(key, 2, { done: 0, current: 'you' });
        w.steps[0] = { ...w.steps[0], kind: 'merge', holder: 'you', state: 'waiting', opens: [link], ...more };
        return w;
      };
      const doc = drawn([waitingBy('BY_LINK', {}), waitingBy('BY_PR', { pr: 'https://github.com/o/service/pull/9' })]);
      const row = title => doc.querySelector('section.flow-list[data-list="you"]').querySelectorAll('li.flow-item')
        .find(li => li.querySelector('b.flow-item-work').textContent === title);
      assert.deepEqual(['Work BY_LINK', 'Work BY_PR'].map(t => row(t).querySelector('span.flow-item-opens').children.map(b => b.textContent)),
        [['GitHub', 'Done'], ['GitHub']]);
    });

    await check('the three boxes: an agent preparing the PM\'s next step and a work queued for launch move without the PM, in blue; an idle session and none at all are "Nobody on it", grey, each row opening the track page, and so is a retired work, never yellow even with a round owed; with no such work the box is not drawn', async () => {
      const work = (key, current, extra = {}) => {
        const w = longWork(key, 3, { done: 0, current });
        w.steps[0] = { ...w.steps[0], holder: 'you', reason: `${key.toLowerCase()} reason` };
        return { ...w, track: { ...w.track, current: w.steps[0] }, ...extra };
      };
      const boards = [{ id: 'b_old' }, { id: 'b_new' }];
      const doc = drawn([work('PREPARING', 'preparing', { boards }), work('QUEUED', 'queued'), work('IDLE', 'idle', { boards }), work('GONE', 'nobody'),
        work('RETIRED', 'nobody', { retired: true, boards, waiting: { board: 'b_new', round: 2 } })]);
      const box = list => flowItems(doc, list).map(([title, line, href, chip]) => [title, line, href, chip]);
      assert.deepEqual(box('moving'), [['Work PREPARING', '1 of 3 · Step s1, preparing reason', '/b/b_new', 'Agent preparing it'],
        ['Work QUEUED', '1 of 3 · Step s1, queued reason', '/track/QUEUED', 'Queued']]);
      assert.deepEqual(box('nobody'), [['Work IDLE', '1 of 3 · Step s1, idle reason', '/track/IDLE', 'Agent idle, nothing asked'],
        ['Work GONE', '1 of 3 · Step s1, gone reason', '/track/GONE', 'No agent on it'], ['Work RETIRED', '1 of 3 · Step s1, retired reason', '/track/RETIRED', 'No agent on it']]);
      assert.deepEqual([doc.querySelector('section.flow-list[data-list="nobody"] span.mission-badge').textContent, flowItems(doc, 'you'), doc.querySelectorAll('div.flow-line.flow-on-you').length],
        ['Nobody on it', [], 0]);
      assert.deepEqual(doc.querySelectorAll('section.flow-list[data-list="moving"] span.track-chip').map(c => c.getAttribute('class')),
        ['track-chip reads-preparing holder-you', 'track-chip reads-queued holder-you']);
      assert.deepEqual(doc.querySelectorAll('section.flow-list[data-list="nobody"] span.track-chip').map(c => c.getAttribute('class')),
        ['track-chip reads-idle holder-you', 'track-chip reads-nobody holder-you', 'track-chip reads-nobody holder-you']);
      assert.equal(drawn([work('PREPARING', 'preparing')]).querySelector('section.flow-list[data-list="nobody"]'), null);
    });

    await check('a click on a line anywhere but its links opens its board at its newest round, a boardless one its track page; its "n of N" opens its track page; a click on a row of "On you now" opens what it waits on, a link in a new tab', async () => {
      const tab = await openFlowTab();
      const win = tab.document.defaultView;
      const opened = [];
      const before = win.open;
      win.open = (...args) => { opened.push(args); };
      try {
        const landed = async el => {
          tab.location.href = '';
          await tab.click(el);
          return tab.location.href;
        };
        const pair = flowLine(tab.document, 'FLOW_PAIR');
        assert.equal(await landed(pair.querySelector('i.track-gap')), `/b/${flowBoards.FLOW_PAIR}#round:1`, 'a gap on a line owing a round');
        assert.equal(await landed(pair.querySelector('div.flow-name')), `/b/${flowBoards.FLOW_PAIR}#round:1`, 'the name column');
        assert.equal(await landed(flowLine(tab.document, 'FLOW_C').querySelector('span.flow-label')), '/track/FLOW_C', 'a boardless line\'s caption');
        assert.equal(await landed(pair.querySelector('a.track-stop')), '', 'a stop is a link of its own');
        assert.deepEqual([pair.querySelector('a.flow-title').getAttribute('href'), pair.querySelector('a.flow-sub').getAttribute('href'), pair.querySelector('a.flow-sub').textContent],
          [`/b/${flowBoards.FLOW_PAIR}#round:1`, '/track/FLOW_PAIR', '1 of 2 · landing']);
        const row = title => tab.document.querySelector('section.flow-list[data-list="you"]').querySelectorAll('li.flow-item')
          .find(li => li.querySelector('b.flow-item-work').textContent === title);
        assert.equal(await landed(row('Flow round').querySelector('span.flow-item-line')), `/b/${flowBoards.FLOW_ROUND}#round:1`);
        assert.equal(await landed(row('Flow pair').querySelector('span.flow-item-line')), '');
        assert.deepEqual(opened, [['https://github.com/o/service/pull/77', '_blank', 'noopener,noreferrer']]);
        assert.equal(await landed(row('Flow pair').querySelector('a.flow-open')), '', 'a button is a link of its own');
        assert.equal(opened.length, 1);
        const boards = [{ id: 'b_old' }, { id: 'b_new' }];
        const newest = drawn([{ ...longWork('NEWEST', 2, { done: 0 }), boards }]);
        assert.equal(flowLine(newest, 'NEWEST').getAttribute('data-href'), '/b/b_new', 'with no round owed, its newest board');
      } finally {
        win.open = before;
        tab.restoreFetch();
      }
    });

    await check('steps of different works waiting on the same free text, spelled apart only by case and spaces, share one dashed line named by it with an arrow to each; a text one step waits on draws none', async () => {
      await bothFlowPaints(doc => {
        const rows = flowLines(doc).filter(l => l.getAttribute('class') === 'flow-line flow-wait');
        assert.deepEqual(rows.map(r => r.getAttribute('data-wait').toLowerCase()), ['the database move']);
        const name = rows[0].getAttribute('data-wait');
        assert.deepEqual([rows[0].querySelector('span.flow-wait-name').textContent, rows[0].querySelector('span.flow-sub').textContent], [name, '2 steps wait on it']);
        const line = doc.querySelectorAll('svg.flow-arrows line.flow-wait-line').filter(l => l.getAttribute('data-wait') === name);
        assert.equal(line.length, 1, 'one dashed line');
        const at = rowIndex(doc, 'data-wait', name) * FLOW.ROW + FLOW.TOP + FLOW.CELL / 2;
        assert.equal(Number(line[0].getAttribute('y1')), at);
        const arrows = doc.querySelectorAll('svg.flow-arrows g.flow-arrow').filter(g => g.getAttribute('data-wait') === name);
        assert.deepEqual(arrows.map(g => g.getAttribute('data-to')).sort(), ['FLOW_A/a4', 'FLOW_B/b4']);
        const [x1, x2] = ['x1', 'x2'].map(a => Number(line[0].getAttribute(a)));
        for (const g of arrows) {
          const [key, id] = g.getAttribute('data-to').split('/');
          const x = colAt(doc, key, id) * FLOW.PITCH + FLOW.CELL / 2;
          const [sx, sy, ex, ey] = pathEnds(g);
          assert.ok(sy === at && sx > x1 && sx < x2, `${key}/${id} starts on the dashed line: ${sx},${sy}`);
          assert.deepEqual([ex, ey], [x, rowIndex(doc, 'data-key', key) * FLOW.ROW + FLOW.TOP + FLOW.CELL / 2 - FLOW.RADIUS], `${key}/${id} ends on its stop's top`);
        }
        assert.ok(!flowLines(doc).some(l => /only this step/i.test(l.getAttribute('data-wait') || '')), 'a text one step holds has no line');
        assert.ok(!doc.querySelectorAll('svg.flow-arrows [data-wait]').some(el => /only this step/i.test(el.getAttribute('data-wait'))));
      });
    });

    await check('a shared wait\'s dashed line starts at the line\'s first column and runs to the furthest lane its arrows rise in, both waiting steps in one lane included', () => {
      const work = key => {
        const steps = Array.from({ length: 6 }, (_, i) => ({ n: i + 1, id: `s${i + 1}`, label: `Step ${i + 1}`, kind: 'script', holder: 'agent', reads: i ? 'to-come' : 'agent' }));
        steps[5] = { ...steps[5], kind: 'deploy', holder: 'other', waitsOn: 'A shared outage window' };
        return { key, title: `Work ${key}`, view: 'working', phase: 'direct', track: { count: 6, done: 0, current: steps[0] }, steps };
      };
      const doc = parseHTML(flowParts({ now: new Date().toISOString(), missions: [work('ONE_LANE_A'), work('ONE_LANE_B')] }).html);
      const starts = doc.querySelectorAll('svg.flow-arrows g.flow-arrow').map(g => pathEnds(g)[0]);
      assert.equal(new Set(starts).size, 1, `setup: both arrows rise in one lane: ${starts.join(', ')}`);
      const line = doc.querySelector('svg.flow-arrows line.flow-wait-line');
      assert.deepEqual(['x1', 'x2'].map(a => Number(line.getAttribute(a))), [0, starts[0] + (FLOW.PITCH - FLOW.CELL) / 2]);
    });

    await check('a line folds its later steps past eleven columns into one "+N" at its end, every step it holds in its title with its holder; a step that waits on the PM folds only when such steps leave no column for the "+N", the furthest first, its button then in "On you now" alone; opening the done steps folds more of the later ones', () => {
      const work = longWork('LONG', 14, { you: [12] });
      const closed = drawn([work]);
      assert.deepEqual(colsOf(closed, 'LONG'), ['stack 2', 's3', 's4', 's5', 's6', 's7', 's8', 's9', 's10', 's13', '+3 s11 s12 s14']);
      const more = flowLine(closed, 'LONG').querySelector('span.track-later');
      assert.deepEqual([more.getAttribute('role'), more.getAttribute('title').split('\n')],
        ['img', ['Step 11 of 14: Step s11, other work', 'Step 12 of 14: Step s12, on the clock', 'Step 14 of 14: Step s14, agent, later']]);
      assert.equal(more.getAttribute('aria-label'), `3 later steps: ${more.getAttribute('title').split('\n').join('; ')}`);
      const open = drawn([work], { LONG: true });
      assert.deepEqual(colsOf(open, 'LONG'), ['stack 2', 's1', 's2', 's3', 's4', 's5', 's6', 's7', 's8', 's13', '+5 s9 s10 s11 s12 s14']);
      const yellow = longWork('YELLOW', 20, { done: 0, you: [4, 9, 14, 19] });
      const shown = colsOf(drawn([yellow]), 'YELLOW');
      assert.deepEqual([shown.length, ['s5', 's10', 's15', 's20'].filter(id => shown.includes(id))], [11, ['s5', 's10', 's15', 's20']], 'every step on the PM shows, the last ones too');
      const packed = longWork('PACKED', 12, { done: 1, you: [2, 3, 4, 5, 6, 7, 8, 9, 10] });
      packed.steps.forEach(s => { if (s.reads === 'you') s.opens = [{ kind: 'link', href: `https://example.com/${s.id}`, label: 'Link', host: 'example.com' }]; });
      const full = drawn([packed]);
      assert.deepEqual([colsOf(full, 'PACKED'), Number(/--flow-width:(\d+)px/.exec(full.querySelector('div.flow-grid').getAttribute('style'))[1]) <= 663,
        flowLine(full, 'PACKED').querySelectorAll('span.flow-opens').map(g => g.getAttribute('data-stop')), flowItems(full, 'you').length],
      [['stack 1', 's2', 's3', 's4', 's5', 's6', 's7', 's8', 's9', 's10', '+2 s11 s12'], true, ['s3', 's4', 's5', 's6', 's7', 's8', 's9', 's10'], 9],
      'nine steps on the PM after the current one: the ninth folds with the later step');
      const short = longWork('SHORT', 11, { done: 1 });
      assert.deepEqual(colsOf(drawn([short]), 'SHORT'), ['stack 1', 's2', 's3', 's4', 's5', 's6', 's7', 's8', 's9', 's10', 's11'], 'a line that fits folds nothing past its stack');
    });

    await check('an open stack shows no more done steps than keep the current step\'s caption inside the 1000px room: the current stop at most in column 9, in column 7 beside a broken link\'s chip, the map 663px wide at most', () => {
      const width = doc => Number(/--flow-width:(\d+)px/.exec(doc.querySelector('div.flow-grid').getAttribute('style'))[1]);
      const current = (doc, key) => flowCols(flowLine(doc, key)).findIndex(c => c.getAttribute('class').includes('track-current'));
      const plain = longWork('MANY_DONE', 13, { done: 12 });
      const broken = longWork('BROKEN_DONE', 14, { done: 12, current: 'broken' });
      for (const [work, at] of [[plain, 9], [broken, 7]]) {
        const doc = drawn([work], { [work.key]: true });
        assert.deepEqual([current(doc, work.key), colsOf(doc, work.key)[0], width(doc) <= 663], [at, 'stack 12', true], work.key);
      }
    });

    await check('an arrow to or from a step folded into a "+N" or a stack ends on that fold\'s top, over its centre; none leaves a done step in its stack, and one leaves it drawn done once the stack is open', () => {
      const hub = longWork('HUB', 14);
      const works = [hub,
        longWork('FROM_FOLD', 1, { done: 0, current: 'held', waits: { 0: ['HUB', 's13'] } }),
        longWork('TO_FOLD', 14, { waits: { 12: ['HUB', 's4'] } }),
        longWork('FROM_DONE', 1, { done: 0, current: 'held', waits: { 0: ['HUB', 's1'] } })];
      const ends = (doc, to) => pathEnds(doc.querySelectorAll('svg.flow-arrows g.flow-arrow').find(g => g.getAttribute('data-to') === to));
      const topOf = (doc, key, col, radius = FLOW.RADIUS) => [col * FLOW.PITCH + FLOW.CELL / 2, rowIndex(doc, 'data-key', key) * FLOW.ROW + FLOW.TOP + FLOW.CELL / 2 - radius];
      const doc = drawn(works);
      assert.deepEqual(doc.querySelectorAll('svg.flow-arrows g.flow-arrow').map(g => g.getAttribute('data-to')).sort(), ['FROM_FOLD/s1', 'TO_FOLD/s13'], 'none from HUB/s1, done in its stack');
      assert.deepEqual([colAt(doc, 'HUB', 's13'), colAt(doc, 'TO_FOLD', 's13')], [10, 10], 'setup: HUB/s13 and TO_FOLD/s13 in their lines\' "+N"');
      assert.deepEqual(ends(doc, 'FROM_FOLD/s1').slice(0, 2), topOf(doc, 'HUB', 10), 'leaves HUB\'s "+N"');
      assert.deepEqual(ends(doc, 'TO_FOLD/s13'), [...topOf(doc, 'HUB', colAt(doc, 'HUB', 's4')), ...topOf(doc, 'TO_FOLD', 10)], 'ends on TO_FOLD\'s "+N"');
      const open = drawn(works, { HUB: true });
      const g = open.querySelectorAll('svg.flow-arrows g.flow-arrow').find(a => a.getAttribute('data-to') === 'FROM_DONE/s1');
      assert.deepEqual([g.getAttribute('class'), ends(open, 'FROM_DONE/s1').slice(0, 2)], ['flow-arrow is-done', topOf(open, 'HUB', 1)]);
      const into = longWork('INTO_STACK', 3, { done: 2, waits: {} });
      into.steps[1] = { ...into.steps[1], waitsOn: 'step:HUB/s3', link: { key: 'HUB', id: 's3', n: 3, label: 'Step s3', title: 'Work HUB' } };
      const stacked = drawn([hub, into]);
      assert.deepEqual(ends(stacked, 'INTO_STACK/s2').slice(2), topOf(stacked, 'INTO_STACK', 0), 'a done step waiting on another ends on its stack');
    });

    await check('each reading draws its class and words on a stop, a chip and the legend: Agent preparing it, Queued, Agent idle, nothing asked and No agent on it; a later step reads to-come whoever holds it, its holder in its title and accessible name', () => {
      const works = [['preparing', 'Agent preparing it'], ['queued', 'Queued'], ['idle', 'Agent idle, nothing asked'], ['nobody', 'No agent on it']]
        .map(([reads]) => longWork(reads.toUpperCase(), 3, { done: 0, current: reads }));
      works.forEach(w => { w.steps[0].holder = 'you'; });
      const doc = drawn(works);
      const said = { PREPARING: 'agent preparing it', QUEUED: 'queued', IDLE: 'agent idle, nothing asked', NOBODY: 'no agent on it' };
      for (const [key, words] of Object.entries(said)) {
        const [now, later] = flowLine(doc, key).querySelectorAll('a.track-stop');
        assert.deepEqual([now.getAttribute('class'), now.getAttribute('aria-label')], [`track-stop reads-${key.toLowerCase()} holder-you track-current`, `Step 1 of 3: Step s1, ${words}`]);
        assert.deepEqual([later.getAttribute('class'), later.getAttribute('title'), later.getAttribute('aria-label')],
          ['track-stop reads-to-come holder-agent', 'Step 2 of 3: Step s2, agent, later', 'Step 2 of 3: Step s2, agent, later']);
        const chip = parseHTML(holderChip(works.find(w => w.key === key).steps[0])).querySelector('span.track-chip');
        assert.deepEqual([chip.getAttribute('class'), chip.textContent], [`track-chip reads-${key.toLowerCase()} holder-you`, words.charAt(0).toUpperCase() + words.slice(1)]);
      }
      const youLater = flowLine(drawn([longWork('LATER', 5, { done: 0 })]), 'LATER').querySelectorAll('a.track-stop')[4];
      assert.deepEqual([youLater.getAttribute('class'), youLater.getAttribute('title'), youLater.getAttribute('aria-label')],
        ['track-stop reads-to-come holder-you', 'Step 5 of 5: Step s5, you, later', 'Step 5 of 5: Step s5, you, later']);
      assert.deepEqual(doc.querySelectorAll('.flow-legend span.flow-key').map(k => k.textContent), ['Done', 'Waits on you', 'Agent is on it', 'Agent preparing it', 'Queued',
        'Agent idle, nothing asked', 'No agent on it', 'Other work', 'On the clock', 'To come', 'Broken link', '3Done steps, folded', '+2Later steps, folded',
        'Cannot start before', 'Done, holds nothing', 'Shared wait']);
    });

    await check('a line\'s stack is a button: a click opens its done steps in place and keeps the focus on it, a repaint from the stream keeps them open, and a second click folds them again', async () => {
      const tab = await openFlowTab();
      const wire = openWireStream();
      const fold = () => flowLine(tab.document, 'TRACK_CARD').querySelector('button.track-done');
      const read = () => [fold().getAttribute('aria-expanded'), fold().getAttribute('aria-label'), colsOf(tab.document, 'TRACK_CARD').join(' ')];
      const folded = ['false', 'Show the 3 done steps', 'stack 3 merge apply deploy evening switch sweep ledger tidy close archive'];
      const opened = ['true', 'Fold the 3 done steps', 'stack 3 build review merge apply deploy evening switch sweep late +4 ledger tidy close archive'];
      try {
        await wire.connected();
        assert.deepEqual(read(), folded);
        fold().dispatchEvent(new StandInEvent('click'));
        await settler.settle();
        assert.deepEqual([...read(), tab.document.activeElement === fold()], [...opened, true]);
        assert.equal((await post('/api/mission/FLOW_C/step/c2', { state: 'done' })).status, 200);
        await tab.push('missions', (await wire.next('missions')).data);
        assert.equal(flowLine(tab.document, 'FLOW_C').querySelector('a.flow-sub').textContent, '3 of 4 · direct', 'setup: the map repainted');
        assert.deepEqual([...read(), tab.document.activeElement === fold()], [...opened, true]);
        fold().dispatchEvent(new StandInEvent('click'));
        await settler.settle();
        assert.deepEqual(read(), folded);
      } finally {
        wire.close();
        tab.restoreFetch();
        assert.equal((await post('/api/mission/FLOW_C/step/c2', { state: 'now' })).status, 200);
      }
    });

    await check('under the lines, one line counts the works with no track and opens the Missions tab; it is absent when every work has a track', async () => {
      const trackless = (await flowViews()).filter(m => !m.track && m.view !== 'released').length;
      assert.ok(trackless > 1, 'setup: several trackless works');
      await bothFlowPaints(doc => {
        const link = doc.querySelector('p.flow-trackless a');
        assert.deepEqual([link.getAttribute('href'), link.textContent], ['/', `${trackless} works have no track`]);
      });
      const draw = keys => parseHTML(renderFlowPage({ overview: missionsOverview({ home, steps: true, records: keys.map(k => readMission(k, home)) }) }));
      assert.equal(draw(['FLOW_A', 'FLOW_C']).querySelector('p.flow-trackless'), null);
      const one = draw(['FLOW_A', 'FLOW_ASK']);
      assert.equal(one.querySelector('p.flow-trackless a').textContent, '1 work has no track');
      const none = draw(['FLOW_ASK']);
      assert.deepEqual([none.querySelector('div.flow-map'), none.querySelector('p.empty-state').textContent, none.querySelector('p.flow-trackless a').textContent],
        [null, 'No work has a track yet. A session sets one when its grill closes.', '1 work has no track']);
    });

    await check('a step that moves redraws Flow from the page script on the stream\'s missions event', async () => {
      const tab = await openFlowTab();
      const wire = openWireStream();
      try {
        await wire.connected();
        assert.equal((await post('/api/mission/FLOW_C/step/c2', { state: 'done' })).status, 200);
        await tab.push('missions', (await wire.next('missions')).data);
        const line = flowLine(tab.document, 'FLOW_C');
        assert.deepEqual([line.querySelector('a.flow-sub').textContent, line.querySelector('span.flow-label-text').textContent],
          ['3 of 4 · direct', 'Other work: Deploy the schema']);
      } finally {
        wire.close();
        tab.restoreFetch();
        assert.equal((await post('/api/mission/FLOW_C/step/c2', { state: 'now' })).status, 200);
      }
    });

    await check('one fetch feeds the Missions, Flow and track page mounts: each of the stream\'s missions, waiting and open events and the tick reads the missions once and repaints the view the page holds', async () => {
      assert.equal((await post('/api/mission/WAKE_WORK', { title: 'Wake work', state: 'working', phase: 'direct' })).status, 200);
      await setTrack('WAKE_WORK', [step('first', 'script', 'agent', { state: 'now' }), step('second', 'check', 'agent')]);
      const views = {
        '/': doc => cardFor(doc, 'WAKE_WORK').querySelector('.mission-line').textContent.split(' · ')[0],
        '/flow': doc => flowLine(doc, 'WAKE_WORK').querySelector('a.flow-sub').textContent.split(' · ')[0],
        '/track/WAKE_WORK': doc => doc.querySelector('p.track-counts').textContent,
      };
      const reads = { '/': ['1 of 2', '2 of 2'], '/flow': ['1 of 2', '2 of 2'], '/track/WAKE_WORK': ['0 of 2 done', '1 of 2 done'] };
      for (const [route, read] of Object.entries(views)) {
        const page = await rawRequest(port, 'GET', route, { headers: { [SECRET_HEADER]: SECRET } });
        const tab = loadIndexAgainstDaemon(port, { secret: SECRET, html: page.body, stream: true, settler });
        await settler.settle();
        const harnessFetch = globalThis.fetch;
        let missionReads = 0;
        globalThis.fetch = (url, opts) => {
          if (String(url).startsWith('/api/missions')) missionReads += 1;
          return harnessFetch(url, opts);
        };
        const ticks = tab.intervals.filter(i => i.ms === 15000);
        try {
          let done = false;
          for (const [wake, fire] of [['missions', () => tab.stream.dispatch('missions', '{}')], ['waiting', () => tab.stream.dispatch('waiting', '{"total":0}')],
            ['open', () => tab.stream.dispatch('open', '')], ['tick', () => ticks.forEach(t => t.fn())]]) {
            done = !done;
            assert.equal((await post('/api/mission/WAKE_WORK/step/first', { state: done ? 'done' : 'now' })).status, 200);
            missionReads = 0;
            fire();
            await settler.settle();
            assert.deepEqual([read(tab.document), missionReads], [reads[route][done ? 1 : 0], 1], `${route}, on ${wake}`);
          }
        } finally {
          globalThis.fetch = harnessFetch;
          tab.restoreFetch();
        }
      }
    });

    // One reading across the four views (ADR 168): a step reads the same on its Missions card,
    // its round's page, its track page and Flow, each drawn off the session watcher's snapshot;
    // and a round's page repaints its bar on the stream's missions event, with no reload.
    {
      const C5 = {
        C5_ROUND: { title: 'One reading, round', session: 'idle', board: 'question',
          steps: [step('r1', 'click', 'you', { label: 'Pick the review depth' }), step('r2', 'script', 'agent')],
          reads: { 1: 'you', 2: 'to-come' } },
        C5_LINK: { title: 'One reading, link', session: null,
          steps: [step('l1', 'merge', 'you', { state: 'waiting', reason: 'merge it', open: 'https://github.com/o/service/pull/77' }), step('l2', 'check', 'you')],
          reads: { 1: 'you', 2: 'to-come' } },
        C5_BUSY: { title: 'One reading, busy', session: 'busy',
          steps: [step('p1', 'click', 'you'), step('p2', 'check', 'agent')],
          reads: { 1: 'preparing', 2: 'to-come' } },
        C5_IDLE: { title: 'One reading, idle', session: 'idle',
          steps: [step('i1', 'click', 'you'), step('i2', 'apply', 'agent')],
          reads: { 1: 'idle', 2: 'to-come' } },
        C5_NOBODY: { title: 'One reading, nobody', session: null,
          steps: [step('n1', 'click', 'you'), step('n2', 'check', 'agent')],
          reads: { 1: 'nobody', 2: 'to-come' } },
      };
      const QUESTION = { kind: 'question', prompt: 'Which depth?', widget: 'single', options: [{ label: 'Full' }, { label: 'Light' }] };
      const NOTE = { kind: 'markdown', text: 'Where the work stands.' };
      const boards = {};
      const listedEntry = (key, status) => ({ id: `sess-${key}`, pid: process.pid, procStart: '2026-12-15T08:00:00Z', kind: 'interactive', jobId: null,
        cwd: '/Users/pm/work', login: null, name: null, status, reason: null });
      for (const [key, work] of Object.entries(C5)) {
        if (work.session) await liveMission(key, { title: work.title });
        else assert.equal((await post(`/api/mission/${key}`, { title: work.title, state: 'working', phase: 'direct' })).status, 200);
        await setTrack(key, work.steps);
        boards[key] = (await postBoard(port, SECRET, { title: `${work.title} board`, mission: key, blocks: [work.board === 'question' ? QUESTION : NOTE] })).boardId;
      }
      const snapshot = Object.entries(C5).filter(([, w]) => w.session).map(([key, w]) => listedEntry(key, w.session));
      assert.equal((await post('/api/sessions', { intervalMs: 600_000, sessions: snapshot })).status, 200);

      const served = async route => {
        const r = await rawRequest(port, 'GET', route, { headers: { [SECRET_HEADER]: SECRET } });
        assert.equal(r.status, 200, `setup: GET ${route} answered ${r.status}`);
        return parseHTML(r.body);
      };
      /** Step number to reading, off each stop a bar draws, done steps left out (two views fold them). */
      const readingsOf = bar => {
        assert.ok(bar, 'the view draws the work\'s bar');
        const out = {};
        for (const stop of bar.querySelectorAll('.track-stop')) {
          const reads = stop.getAttribute('class').split(' ').find(c => c.startsWith('reads-')).slice('reads-'.length);
          if (reads !== 'done') out[/^Step (\d+) of /.exec(stop.getAttribute('title'))[1]] = reads;
        }
        return out;
      };
      const roundBar = doc => doc.querySelector('div.round-track');

      try {
        await check('one step, one reading: the Missions card, the round\'s page, the track page and Flow draw each step of a work with the same reading, yellow for a round or a link, preparing, idle, nobody and to-come alike (ablation: draw the round\'s page with no watcher snapshot and an idle session reads preparing there)', async () => {
          const missions = await served('/');
          const flow = await served('/flow');
          for (const [key, work] of Object.entries(C5)) {
            const views = {
              card: readingsOf(cardFor(missions, key).querySelector('.track-bar')),
              round: readingsOf(roundBar(await served(`/b/${boards[key]}`))),
              track: readingsOf((await served(`/track/${key}`)).querySelector('section#track-page .track-bar')),
              flow: readingsOf(flowLine(flow, key)),
            };
            assert.deepEqual(views, { card: work.reads, round: work.reads, track: work.reads, flow: work.reads }, key);
          }
        });

        await check('a round\'s page repaints its track bar on the missions event its board\'s own stream carries, with no reload: after its round is sent, after a step moves, and not for another work\'s event (ablation: drop the page\'s missions listener and the bar stays as loaded)', async () => {
          const key = 'C5_ROUND';
          const boardId = boards[key];
          const html = (await rawRequest(port, 'GET', `/b/${boardId}`, { headers: { [SECRET_HEADER]: SECRET } })).body;
          const wire = await openSseClient(port, boardId, { secret: SECRET, comments: false, query: '?stages=held' });
          const realFetch = globalThis.fetch;
          const cookie = sessionCookieHeader(SECRET);
          const reads = [];
          globalThis.fetch = (url, opts) => {
            reads.push(url);
            return settler.track(realFetch(`http://127.0.0.1:${port}${url}`, { ...opts, headers: { ...(opts && opts.headers), cookie } }));
          };
          const { document, es } = loadBoardWithEventSource(html);
          const bar = () => readingsOf(roundBar(document));
          const relay = async () => {
            const at = await waitFor(() => {
              const i = wire.events.findIndex(e => e.event === 'missions' && e.data.key === key);
              return i === -1 ? null : i + 1;
            }, { what: `a missions event for ${key} on the board's stream` });
            const [frame] = wire.events.splice(at - 1, 1);
            es.dispatch('missions', JSON.stringify(frame.data));
            await settler.settle();
          };
          try {
            assert.deepEqual(bar(), { 1: 'you', 2: 'to-come' }, 'setup: the round asks');
            reads.length = 0;
            es.dispatch('missions', JSON.stringify({ key: 'C5_IDLE', now: Date.now() }));
            await settler.settle();
            assert.deepEqual(reads, [], 'another work\'s event reads nothing');

            const question = readBoard(boardId, home).blocks.find(b => b.kind === 'question');
            assert.equal((await post(`/api/board/${boardId}/submit`, { round: question.round,
              answers: [{ id: question.id, status: 'answered', choice: 'Light', note: '' }] })).status, 200);
            await relay();
            assert.deepEqual(bar(), { 1: 'idle', 2: 'to-come' }, 'sent: the step is no longer on the PM');

            assert.equal((await post(`/api/mission/${key}/step/r1`, { state: 'done' })).status, 200);
            await relay();
            assert.deepEqual([bar(), roundBar(document).querySelector('.round-track-line').textContent], [{ 2: 'to-come' }, '2 of 2 · Step r2'], 'the step moved');
            assert.deepEqual(reads.filter(u => u.includes('?track')).length, 2, 'one read of the bar each event');
          } finally {
            globalThis.fetch = realFetch;
            wire.req.destroy();
          }
        });

        const getPage = async route => (await rawRequest(port, 'GET', route, { headers: { [SECRET_HEADER]: SECRET } })).body;
        /** A board's page with the page script running, its fetches reaching the daemon under the cookie. */
        const openRoundPage = async boardId => {
          const html = await getPage(`/b/${boardId}`);
          const realFetch = globalThis.fetch;
          const cookie = sessionCookieHeader(SECRET);
          const reads = [];
          globalThis.fetch = (url, opts) => {
            reads.push(url);
            return settler.track(realFetch(`http://127.0.0.1:${port}${url}`, { ...opts, headers: { ...(opts && opts.headers), cookie } }));
          };
          const { document, es } = loadBoardWithEventSource(html);
          return { document, es, reads, boardReads: () => reads.filter(u => u.startsWith('/b/')), restore: () => { globalThis.fetch = realFetch; } };
        };

        await check('a round\'s page linked to a work reads its track bar alone on a connect that skips the catch-up, so a step moved while its stream was down shows (ablation: drop that read and the bar stays as loaded)', async () => {
          const key = 'C5_NOBODY';
          const page = await openRoundPage(boards[key]);
          try {
            assert.deepEqual(readingsOf(roundBar(page.document)), { 1: 'nobody', 2: 'to-come' }, 'setup: the bar as loaded');
            assert.equal((await post(`/api/mission/${key}/step/n1`, { state: 'done' })).status, 200);
            page.reads.length = 0;
            connectStream(page.es, boardVersionOf(readBoard(boards[key], home)));
            await settler.settle();
            assert.deepEqual([page.boardReads(), readingsOf(roundBar(page.document)), roundBar(page.document).querySelector('.round-track-line').textContent],
              [[`/b/${boards[key]}?track`], { 2: 'to-come' }, '2 of 2 · Step n2']);
          } finally {
            page.restore();
          }
        });

        await check('a board linked to no work reads its bar on a missions event naming a work, which may link it, and never on one naming none; a linked board reads it on one naming none or its own work, never another\'s', async () => {
          const unlinked = (await postBoard(port, SECRET, { title: 'Linked to no work', blocks: [NOTE] })).boardId;
          const counts = {};
          for (const [name, boardId, keys] of [['unlinked', unlinked, [null, 'C5_IDLE']], ['linked', boards.C5_LINK, [null, 'C5_LINK', 'C5_IDLE']]]) {
            const page = await openRoundPage(boardId);
            try {
              counts[name] = [];
              for (const key of keys) {
                page.reads.length = 0;
                page.es.dispatch('missions', JSON.stringify({ key, now: Date.now() }));
                await settler.settle();
                counts[name].push(page.boardReads().length);
              }
            } finally {
              page.restore();
            }
          }
          assert.deepEqual(counts, { unlinked: [0, 1], linked: [1, 1, 0] });
        });

        await check('a round\'s page reads its bar one read at a time, the events while one is out reading once more after it, and a bar read before the one shown never replaces it (ablation: drop the in-flight guard, or the stamp check in applyRoundTrack)', async () => {
          const key = 'C5_BUSY';
          const boardId = boards[key];
          const html = await getPage(`/b/${boardId}`);
          const before = await getPage(`/b/${boardId}?track`);
          assert.equal((await post(`/api/mission/${key}/step/p1`, { state: 'done' })).status, 200);
          const afterPage = await getPage(`/b/${boardId}?stages=held`);
          const realFetch = globalThis.fetch;
          const realParser = globalThis.DOMParser;
          const out = [];
          globalThis.fetch = url => new Promise(resolve => out.push({ url, answer: text => resolve({ ok: true, status: 200, text: async () => text }) }));
          globalThis.DOMParser = class { parseFromString(text) { return parseHTML(text); } };
          try {
            const { document, es } = loadBoardWithEventSource(html);
            const reads = () => out.filter(r => r.url.startsWith('/b/'));
            const event = () => es.dispatch('missions', JSON.stringify({ key, now: Date.now() }));
            event();
            event();
            event();
            await flush();
            assert.deepEqual(reads().map(r => r.url), [`/b/${boardId}?track`], 'one read while one is out');
            reads()[0].answer(before);
            await flush();
            assert.deepEqual(reads().map(r => r.url), [`/b/${boardId}?track`, `/b/${boardId}?track`], 'the events while it was out read once more, after it');
            connectStream(es);
            await flush();
            const [, older, catchUp] = reads();
            assert.equal(catchUp && catchUp.url, `/b/${boardId}?stages=held`, 'setup: a connect naming no version catches up');
            catchUp.answer(afterPage);
            await flush();
            assert.deepEqual(readingsOf(roundBar(document)), { 2: 'to-come' }, 'the catch-up, read later, draws the moved step');
            older.answer(before);
            await flush();
            assert.deepEqual(readingsOf(roundBar(document)), { 2: 'to-come' }, 'the read issued before it, answering after, leaves its bar');
          } finally {
            globalThis.fetch = realFetch;
            globalThis.DOMParser = realParser;
          }
        });
      } finally {
        assert.equal((await post('/api/sessions', { intervalMs: 600_000, sessions: [] })).status, 200);
      }
    }

    await check('a retired work asks nothing (ADR 147): its current step reads nobody whether the agent holds it stored now, the clock or another work, its later steps to-come even a link the PM holds, with a round owed; Flow files it under "Nobody on it", never "Moving without you", and draws nothing of it yellow', async () => {
      const retired = {
        RETIRED_AGENT: ['Retired, the agent\'s step', [step('ra1', 'script', 'agent', { state: 'now' }),
          step('ra2', 'click', 'you', { state: 'waiting', reason: 'approve it', open: 'https://github.com/o/service/pull/88' }), step('ra3', 'check', 'agent')], 'agent'],
        RETIRED_CLOCK: ['Retired, the clock\'s step', [step('rc1', 'check', 'clock', { waitsOn: 'date:2099-01-01' }), step('rc2', 'click', 'you')], 'clock'],
        RETIRED_HELD: ['Retired, another work\'s step', [step('rh1', 'deploy', 'other', { waitsOn: 'step:OTHER_WORK/ship' }), step('rh2', 'click', 'you')], 'held'],
      };
      const readings = async () => Object.fromEntries((await flowViews()).filter(m => m.key in retired).map(m => [m.key, m.steps.map(s => [s.reads, 'opens' in s])]));
      for (const [key, [title, steps]] of Object.entries(retired)) {
        assert.equal((await post(`/api/mission/${key}`, { title, state: 'working', phase: 'landing' })).status, 200);
        await setTrack(key, steps);
        await postBoard(port, SECRET, { title: `${title} board`, mission: key, blocks: [{ kind: 'question', prompt: 'Go?', widget: 'single', options: [{ label: 'Yes' }] }] });
      }
      const live = await readings();
      assert.deepEqual(Object.keys(retired).map(key => live[key][0][0]), Object.values(retired).map(([, , reads]) => reads), 'setup: each current step\'s holder reads first');
      for (const key of Object.keys(retired)) assert.equal((await post(`/api/mission/${key}`, { retiredAt: new Date().toISOString() })).status, 200);
      assert.deepEqual(await readings(), {
        RETIRED_AGENT: [['nobody', false], ['to-come', false], ['to-come', false]],
        RETIRED_CLOCK: [['nobody', false], ['to-come', false]],
        RETIRED_HELD: [['nobody', false], ['to-come', false]],
      });
      await bothFlowPaints(doc => {
        const titles = Object.values(retired).map(([title]) => title);
        const rows = list => flowItems(doc, list).filter(([title]) => titles.includes(title)).sort(([a], [b]) => titles.indexOf(a) - titles.indexOf(b));
        assert.deepEqual([rows('you'), rows('moving')], [[], []]);
        assert.deepEqual(rows('nobody'), [
          [titles[0], '1 of 3 · Step ra1', '/track/RETIRED_AGENT', 'No agent on it'],
          [titles[1], '1 of 2 · Step rc1, after 1 Jan 2099', '/track/RETIRED_CLOCK', 'No agent on it'],
          [titles[2], '1 of 2 · Step rh1, after Other work, step 1', '/track/RETIRED_HELD', 'No agent on it'],
        ]);
        assert.deepEqual(Object.keys(retired).map(key => [flowLine(doc, key).getAttribute('class'), flowLine(doc, key).querySelectorAll('.reads-you, a.flow-open').length]),
          Object.keys(retired).map(() => ['flow-line', 0]));
      });
    });

    await check('Done beside a link ticks that step in the browser; on the stream\'s event the Flow tab and a Missions tab beside it follow, the line leaving yellow and the card Needs you; a refusal shows under its row', async () => {
      const cards = await openMissionsTab();
      const tab = await openFlowTab();
      const wire = openWireStream();
      const row = (doc, title) => doc.querySelector('section.flow-list[data-list="you"]').querySelectorAll('li.flow-item')
        .find(li => li.querySelector('b.flow-item-work').textContent === title) || null;
      const card = () => [columns(cards.document)['needs-you'].includes('FLOW_A'), cardFor(cards.document, 'FLOW_A').querySelectorAll('.track-stop.reads-you').length];
      try {
        await wire.connected();
        assert.deepEqual(card(), [true, 1], 'setup: the card asks');
        await tab.click(row(tab.document, 'Flow region move').querySelector('button.flow-done'));
        const stored = (await flowViews()).find(m => m.key === 'FLOW_A').steps.find(s => s.id === 'a5');
        assert.deepEqual([stored.state, stored.reads, typeof stored.open], ['done', 'done', 'undefined']);
        const event = (await wire.next('missions')).data;
        await tab.push('missions', event);
        await cards.push('missions', event);
        assert.deepEqual([row(tab.document, 'Flow region move'), flowLine(tab.document, 'FLOW_A').getAttribute('class'), card()], [null, 'flow-line', [false, 0]]);

        assert.equal((await post('/api/mission/FLOW_PAIR/step/p1', { state: 'waiting', reason: 'your merge yes' })).status, 200);
        await tab.click(row(tab.document, 'Flow pair').querySelector('button.flow-done'));
        const refused = row(tab.document, 'Flow pair');
        assert.deepEqual([refused.querySelector('p.flow-refusal').getAttribute('role'), refused.querySelector('p.flow-refusal').textContent,
          refused.querySelectorAll('a.flow-open').map(b => b.textContent), refused.querySelector('button.flow-done')],
        ['alert', 'step p1 waits on no link of yours: only such a step is done from the board', ['Board'], null], 'the row stays while its round is owed');
      } finally {
        wire.close();
        tab.restoreFetch();
        cards.restoreFetch();
      }
    });

    {
      // A Done in flight on a Flow tab whose reads of the missions this check answers by hand.
      const TICKS = { FLOW_TICK_STALE: 'Flow tick, stale read', FLOW_TICK_FAILED: 'Flow tick, failed read' };
      for (const [key, title] of Object.entries(TICKS)) {
        assert.equal((await post(`/api/mission/${key}`, { title, state: 'working', phase: 'landing' })).status, 200);
        await setTrack(key, [step('t1', 'click', 'you', { state: 'waiting', reason: 'open the console', open: 'https://console.example.com/tick' }), step('t2', 'check', 'agent')]);
      }
      const doneOf = (doc, title) => {
        const li = doc.querySelector('section.flow-list[data-list="you"]').querySelectorAll('li.flow-item').find(i => i.querySelector('b.flow-item-work').textContent === title);
        const b = li && li.querySelector('button.flow-done');
        return b ? [b.hasAttribute('disabled'), b.getAttribute('aria-busy')] : null;
      };
      const handReads = async () => {
        const tab = await openFlowTab();
        const viaDaemon = globalThis.fetch;
        const held = [];
        globalThis.fetch = (url, opts) => (url.startsWith('/api/missions') ? new Promise(resolve => held.push(resolve)) : viaDaemon(url, opts));
        return { tab, held, restore: () => { globalThis.fetch = viaDaemon; tab.restoreFetch(); } };
      };
      const answer = body => ({ ok: true, status: 200, json: async () => body });

      await check('a missions read already out when Done is ticked, answering after it, leaves Done disabled; the read asked after the tick ends it', async () => {
        const title = TICKS.FLOW_TICK_STALE;
        const stale = await flowOverview();
        const { tab, held, restore } = await handReads();
        try {
          await tab.push('missions', { key: null, now: Date.now() });
          assert.equal(held.length, 1, 'setup: a read out before the click');
          await tab.click(tab.document.querySelector(`button.flow-done[data-done="FLOW_TICK_STALE"]`));
          held[0](answer(stale));
          await flush();
          assert.deepEqual(doneOf(tab.document, title), [true, null], 'the stale read still asks, and Done stays disabled');
          assert.equal(held.length, 2, 'the tick owed one more read');
          held[1](answer(await flowOverview()));
          await flush();
          assert.equal(doneOf(tab.document, title), null, 'the read after the tick has no row');
        } finally {
          restore();
        }
      });

      await check('Done ticked is busy only while it posts: after a 200 it stays disabled, not busy, even when the read after it fails, until a read answers', async () => {
        const title = TICKS.FLOW_TICK_FAILED;
        const { tab, held, restore } = await handReads();
        try {
          await tab.click(tab.document.querySelector(`button.flow-done[data-done="FLOW_TICK_FAILED"]`));
          assert.equal(held.length, 1, 'setup: the tick asked a read');
          held[0]({ ok: false, status: 500, json: async () => ({}) });
          await flush();
          assert.deepEqual(doneOf(tab.document, title), [true, null]);
          await tab.push('missions', { key: null, now: Date.now() });
          held[1](answer(await flowOverview()));
          await flush();
          assert.equal(doneOf(tab.document, title), null, 'the next read has no row');
        } finally {
          restore();
        }
      });
    }
  } finally {
    server.close();
    server.closeIdleConnections?.();
    server.closeAllConnections?.();
  }
}

runMain('missions-view', main, { cleanup: () => rmSync(workDir, { recursive: true, force: true }) });
