// The views drawn from the missions: Flow, the board's home page (`GET /`), a work's track page
// and the track bar on a round's page, each read again when the daemon-wide stream says a
// mission changed. Plus what a page says and does about a mission's session (its orders, a stop,
// a comment, a check again) with no page round it, and the question `action` field, accepted and
// refused at post time.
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
import { makeTrackStops } from '../src/track-bar.mjs';
import { makeMissionActs } from '../src/mission-acts.mjs';
import { makeMissionFacts } from '../src/mission-facts.mjs';
import { HANG_OUTCOMES } from '../src/missions.mjs';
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

    // The fixtures the rest of the file shares: one mission per state, and queued.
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
    await postBoard(port, SECRET, { title: 'Parked board', mission: 'PARKED_ONE', blocks: [{ kind: 'markdown', text: 'Shown.' }] });
    assert.equal((await post('/api/mission/PARKED_ONE', { title: 'Parked one', state: 'working', phase: 'direct' })).status, 200);
    assert.equal((await post('/api/mission/PARKED_ONE/session', { pid: await deadPid() })).status, 200);
    assert.equal((await post('/api/mission/PARKED_ONE', { state: 'parked', waitingOn: 'the database move lands', next: 'start PARKED_ONE' })).status, 200);
    await postBoard(port, SECRET, { title: 'Needs board', mission: 'NEEDS_ONE',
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
    await actionRound('TRACK_CARD', 'merge', ['Merge', 'Hold']);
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

    // What a page says and does about a mission's session, on views the daemon answers.
    {
      const facts = makeMissionFacts(HANG_OUTCOMES, makeTrackStops().esc);
      const cookie = sessionCookieHeader(SECRET);
      /** makeMissionActs posting as a signed-in browser does, `reads` counting its re-reads. */
      const actsHere = () => {
        const log = { reads: 0 };
        const acts = makeMissionActs(async (url, body) => {
          const r = await rawRequest(port, 'POST', url, { headers: { 'content-type': 'application/json', cookie }, body: JSON.stringify(body) });
          return { ok: r.status === 200, status: r.status };
        }, () => { log.reads += 1; }, () => {});
        return { acts, log };
      };

      await check('Stop posts one stop order however often it is pressed, and its line reads asked, then relayed once the order is acked', async () => {
        await liveMission('STOP_ME');
        const { acts, log } = actsHere();
        assert.deepEqual(await Promise.all([acts.stop('STOP_ME'), acts.stop('STOP_ME')]), [true, false]);
        assert.equal(await acts.stop('STOP_ME'), false, 'nor again before the missions are read');
        const sent = await mission('STOP_ME');
        assert.deepEqual([sent.orders.map(o => [o.kind, o.by]), log.reads], [[['stop', 'card']], 1]);
        assert.deepEqual(facts.orderLines([], true, acts.stopSent.STOP_ME), { lines: ['Stop asked: waiting for the Master Chief to relay it'], stopPending: true }, 'said from the press, ahead of the read');
        acts.settle([sent]);
        assert.deepEqual([acts.stopSent, facts.orderLines(sent.orders, sent.live).stopPending], [{}, true], 'once read, the daemon\'s order tells it');
        assert.equal((await post(`/api/mission/STOP_ME/order/${sent.orders[0].id}/ack`, {})).status, 200);
        assert.deepEqual(facts.orderLines((await mission('STOP_ME')).orders, true).lines, ['Stop relayed: the session finishes its step, writes its Handoff and ends']);
      });

      await check('a comment goes to its mission\'s session, an empty one nowhere; one the daemon refuses keeps its error until the next act', async () => {
        await liveMission('COMMENT_ME');
        const { acts, log } = actsHere();
        assert.deepEqual([await acts.comment('COMMENT_ME', '  '), log.reads], [false, 0]);
        assert.equal(await acts.comment('COMMENT_ME', 'Hold the merge until Monday'), true);
        const { orders, live } = await mission('COMMENT_ME');
        assert.deepEqual(orders.map(o => [o.kind, o.text]), [['comment', 'Hold the merge until Monday']]);
        assert.deepEqual(facts.orderLines(orders, live), { lines: ['Comment waiting for the Master Chief'], stopPending: false });
        assert.equal(await acts.comment('NO_SUCH_MISSION', 'Anyone?'), false);
        assert.deepEqual(acts.errors, { NO_SUCH_MISSION: 'Could not send the comment (404)' });
        const again = acts.recheck('NO_SUCH_MISSION');
        assert.deepEqual([acts.errors, acts.sending], [{}, { NO_SUCH_MISSION: true }]);
        await again;
        assert.deepEqual([acts.errors, acts.sending], [{ NO_SUCH_MISSION: 'Could not check again (404)' }, {}]);
      });

      await check('the PM\'s newest order reads sent, then seen once the bound session marks it; a mission with no live session keeps its comments\' line alone', async () => {
        await liveMission('PM_SEEN');
        const { id } = (await post('/api/mission/PM_SEEN/order', { kind: 'pm', text: 'Wait for the review.' })).body.order;
        const lines = async () => { const m = await mission('PM_SEEN'); return facts.orderLines(m.orders, m.live).lines; };
        assert.deepEqual(await lines(), ['PM\u2019s order sent, not seen yet']);
        assert.equal((await post(`/api/mission/PM_SEEN/order/${id}/seen`, { id: 'sess-PM_SEEN' })).status, 200);
        assert.deepEqual(await lines(), ['PM\u2019s order seen']);
        assert.deepEqual(facts.orderLines([{ kind: 'stop' }, { kind: 'comment' }, { kind: 'comment' }, { kind: 'pm' }], false).lines, ['2 comments waiting for the Master Chief']);
      });

      await check('a gone session says when it was last seen, and Check again posts its recheck', async () => {
        const { acts, log } = actsHere();
        const { gone } = await mission('STALLED_ONE');
        assert.equal(facts.goneLine(gone, Date.now()), 'Session gone, last seen just now');
        assert.equal(facts.goneLine({ lastSeenAt: null }, Date.now()), 'Session gone, last seen never');
        assert.deepEqual([await acts.recheck('STALLED_ONE'), log.reads, acts.errors], [true, 1, {}]);
      });

      await check('a session the watcher lists under a new id in its process needs /mission again until it joins under that id', async () => {
        const start = '2026-10-30T08:00:00Z';
        const snapshot = sessions => post('/api/sessions', { intervalMs: 30000, sessions });
        const listed = { id: 'rejoin-after-clear', pid: process.pid, procStart: start, kind: 'interactive', jobId: null, cwd: '/Users/pm/work/repo-a', login: null, name: null, status: 'idle', reason: null };
        assert.equal((await post('/api/mission/REJOIN_ONE/join', { id: 'rejoin-before-clear', pid: process.pid, procStart: start, phase: 'direct' })).status, 200);
        assert.equal((await snapshot([listed])).status, 200);
        try {
          const { rejoin } = await mission('REJOIN_ONE');
          assert.equal(facts.rejoinLine(rejoin, Date.now()), 'Session needs /mission again, just now');
          assert.equal(facts.rejoinLine(rejoin, Date.parse(rejoin.since) + 3 * 3600_000), 'Session needs /mission again, for 3 h');
          assert.equal((await post('/api/mission/REJOIN_ONE/join', { id: listed.id, pid: process.pid, procStart: start })).status, 200);
          assert.equal((await mission('REJOIN_ONE')).rejoin, null);
        } finally {
          await snapshot([]);
        }
      });

      await check('a mission\'s ask opens its Fire or Merge question, else the round it waits on, and nothing once that round is sent', async () => {
        await liveMission('MERGE_ASK');
        const { boardId, round, questionId } = await actionRound('MERGE_ASK', 'merge', ['Merge both', 'Hold']);
        const plain = await mission('NEEDS_ONE');
        assert.deepEqual([facts.askHref(await mission('MERGE_ASK')), facts.askHref(plain)],
          [`/b/${boardId}#question:${round}:${questionId}`, `/b/${plain.waiting.board}#round:1`]);
        assert.equal((await post(`/api/board/${boardId}/submit`, { round, answers: [{ id: questionId, status: 'answered', choice: 'Hold', note: '' }] })).status, 200);
        assert.equal(facts.askHref(await mission('MERGE_ASK')), '');
      });
    }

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

    await check('the track page: 200 under the browser\'s cookie on Flow\'s side of the switch, the credential refusal without it, a 404 for a key no work holds, and a page for a work the missions list has let go', async () => {
      const cookie = { accept: 'text/html', cookie: sessionCookieHeader(SECRET) };
      const page = await trackGet('TRACK_PAGE', cookie);
      assert.deepEqual([page.status, page.headers['x-frame-options']], [200, 'DENY']);
      const doc = parseHTML(page.body);
      assert.deepEqual([textOf(doc.querySelector('a.view-tab[aria-current="page"]')), doc.querySelector('a.track-back').getAttribute('href'),
        doc.querySelector('section#track-page').getAttribute('data-key')], ['Flow', '/', 'TRACK_PAGE']);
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
        assert.deepEqual([bar.getAttribute('role'), bar.getAttribute('aria-label')], ['group', '2 of 10 steps done']);
        const stops = bar.querySelectorAll('a.track-stop');
        assert.deepEqual(stops.map(s => s.getAttribute('href')), ['decide', 'moved', 'merge', 'slowlog', 'ledger', 'cleanup', 'windows', 'broken', 'rerun', 'close'].map(id => `#step-${id}`));
        assert.deepEqual([stops[0].getAttribute('aria-label'), stops[2].getAttribute('aria-label'), stops[2].getAttribute('class')],
          ['Step 1 of 10: Workspace decision merged, held by an agent, done', 'Step 3 of 10: Merge the sweep fix, held by you, waits on you', 'track-stop reads-you holder-you track-current']);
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
          Array(2).fill('Step 5 of 10: Usage ledger rerun, held by other work, after Other work, step 1'), 'a held stop is named with what holds it');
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

    await check('a session whose blocked job ended reads ended with when it leaves, never needs you; one quiet 24 hours is gone; one blocked on a usage limit, a browser sign-in or a question needs you and says on what', async () => {
      const missionsRead = async () => JSON.parse((await rawRequest(port, 'GET', '/api/missions', { headers: { [SECRET_HEADER]: SECRET } })).body);
      const before = (await missionsRead()).counts;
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
      try {
        const { counts: after, tabs, now } = await missionsRead();
        assert.deepEqual(Object.fromEntries(Object.keys(after).filter(k => after[k] !== (before[k] || 0)).map(k => [k, after[k] - (before[k] || 0)])),
          { released: 1, needsYou: 3 });
        const facts = makeMissionFacts(HANG_OUTCOMES, makeTrackStops().esc);
        assert.deepEqual(tabs.map(t => { const f = facts.sessionFacts(t, Date.parse(now)); return [t.state, f.title, f.folder, f.stopped, f.ended]; }), [
          ['ended', 'e0000001-ended', 'repo-a', 'Last blocked: awaiting your yes', 'Ended 3 h ago · leaves in 21 h'],
          ['needs-you', 'e0000003-usage-limit', 'repo-a', 'Blocked: weekly limit', ''],
          ['needs-you', 'e0000004-sign-in', 'repo-a', 'Blocked: sign in in Chrome', ''],
          ['needs-you', 'e0000005-question', 'repo-a', 'Blocked: reply yes to merge', ''],
        ]);
      } finally {
        await post('/api/sessions', { intervalMs: 600_000, sessions: [] });
      }
    });

    // Flow (src/flow.mjs) as the page keeps it: its repaints, its presses and Done. What is on
    // it and how it is drawn is test/check-flow.mjs's.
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
    await postBoard(port, SECRET, { title: 'Flow roles board', mission: 'FLOW_ASK',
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

    /** Mission `key`'s place on Flow: its card of On you, else its line. */
    const flowLine = (doc, key) => doc.querySelectorAll('li.flow-ask, div.flow-line').find(l => l.getAttribute('data-key') === key) || null;
    const flowSub = (doc, key) => flowLine(doc, key).querySelector('span.flow-sub').textContent;
    /** A Flow line's columns in order: each stop, its done steps' stack and its "+N", the gaps left out. */
    const flowCols = line => line.querySelector('span.track-row').children.filter(c => !c.getAttribute('class').startsWith('track-gap'));
    const flowOverview = async () => JSON.parse((await rawRequest(port, 'GET', '/api/missions?steps=1', { headers: { [SECRET_HEADER]: SECRET } })).body);
    await check('Flow is served at /flow to a signed-in browser and to the secret, and refused with no credential', async () => {
      const bare = await rawRequest(port, 'GET', '/flow', { headers: {} });
      assert.equal(bare.status, 401);
      assert.equal(parseHTML(bare.body).querySelector('section#flow'), null, 'nothing of the view leaks into the refusal');
      for (const headers of [{ cookie: sessionCookieHeader(SECRET) }, { [SECRET_HEADER]: SECRET }]) {
        const page = await rawRequest(port, 'GET', '/flow', { headers });
        assert.equal(page.status, 200);
        assert.ok(parseHTML(page.body).querySelector('main#flow-view section#flow div.flow-map'), 'the lines in the Flow view');
      }
    });

    await check('the one line on a Flow row: n of N, the current step\'s label and its reason, else what that step waits on (another work\'s step by title and number, its own by number, a date, with the year when it is not this one, free text as written), and broken link on a broken wait', async () => {
      await bothFlowPaints(doc => {
        const lines = doc.querySelectorAll('span.flow-sub, p.flow-ask-line').map(l => l.textContent.replace(/^(Started by hand|Silent for [^·]+|Session gone[^·]+) · /, ''));
        for (const line of ['3 of 13 · Merge the sweep fix, pick the review depth', '2 of 2 · Ship the service', '1 of 1 · Rerun the ledger, broken link',
          '1 of 1 · Copy the ledger, after Other work, step 1', '1 of 2 · Check the copy, after step 2', '1 of 1 · Drop the instance, after 31 Dec',
          '1 of 1 · Drop the old instance, after 5 Jan 2099', '2 of 2 · Prune the branches, the release window']) assert.ok(lines.includes(line), `${line}: ${lines.join(' | ')}`);
      });
    });

    await check('one pitch: the full bar on a round\'s page, on the track page and on a Flow line lays its stops in one cell and gap, the pitch Flow\'s arrows are drawn on, packed in a grid whose connectors never stretch', async () => {
      const pitchBoard = await postBoard(port, SECRET, { title: 'Flow pitch board', mission: 'FLOW_B', blocks: [{ kind: 'markdown', text: 'Shown.' }] });
      const served = async route => parseHTML((await rawRequest(port, 'GET', route, { headers: { [SECRET_HEADER]: SECRET } })).body);
      const bars = {
        round: (await served(`/b/${pitchBoard.boardId}`)).querySelector('div.round-track .track-bar'),
        track: (await served('/track/FLOW_B')).querySelector('section#track-page .track-bar'),
        flow: flowLine(await served('/flow'), 'FLOW_C').querySelector('.track-bar'),
      };
      const read = (el, prop) => resolveComputedProperty(styles, el, false, prop);
      for (const [view, bar] of Object.entries(bars)) {
        const row = bar.querySelector('span.track-row');
        assert.deepEqual([read(bar, '--track-cell'), read(bar, '--track-gap'), read(row, 'display'), read(row, 'grid-auto-rows'), read(row, 'row-gap')],
          ['34px', '22px', 'grid', 'var(--track-cell)', 'var(--track-gap)'], view);
      }
      assert.deepEqual(['round', 'track'].map(view => read(bars[view].querySelector('span.track-row'), 'grid-template-columns')),
        ['repeat(auto-fill, var(--track-cell) var(--track-gap))', 'repeat(auto-fill, var(--track-cell) var(--track-gap))'], 'left-packed, wrapping on the pitch');
      assert.deepEqual(['grid-template-columns', 'grid-auto-flow', 'grid-auto-columns'].map(p => read(bars.flow.querySelector('span.track-row'), p)),
        ['none', 'column', 'var(--track-cell) var(--track-gap)'], 'a Flow line keeps one row on the same pitch');
    });

    await check('a press on a line anywhere but its links opens the mission; on a card or a row of it, what its button opens, a link in a new tab', async () => {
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
        const line = flowLine(tab.document, 'FLOW_C');
        assert.equal(await landed(line.querySelector('i.track-gap')), '/track/FLOW_C', 'a gap between two stops');
        assert.equal(await landed(line.querySelector('span.flow-sub')), '/track/FLOW_C', 'the words under the name');
        assert.equal(await landed(line.querySelector('a.track-stop')), '', 'a stop is a link of its own');
        assert.equal(await landed(flowLine(tab.document, 'FLOW_ROUND').querySelector('h3')), `/b/${flowBoards.FLOW_ROUND}#round:1`);
        assert.equal(await landed(flowLine(tab.document, 'FLOW_PAIR').querySelector('p.flow-ask-line')), '');
        assert.deepEqual(opened, [['https://github.com/o/service/pull/77', '_blank', 'noopener,noreferrer']]);
        assert.equal(await landed(flowLine(tab.document, 'FLOW_PAIR').querySelector('a.flow-open')), '', 'a button is a link of its own');
        assert.equal(opened.length, 1);
      } finally {
        win.open = before;
        tab.restoreFetch();
      }
    });

    await check('a line\'s stack is a button: a click opens its done steps in place and keeps the focus on it, a step moved elsewhere repaints Flow on the stream\'s event and keeps them open, and a second click folds them again', async () => {
      const tab = await openFlowTab();
      const wire = openWireStream();
      const fold = () => flowLine(tab.document, 'TRACK_CARD').querySelector('button.track-done');
      const read = () => [fold().getAttribute('aria-expanded'), fold().getAttribute('aria-label'), flowCols(flowLine(tab.document, 'TRACK_CARD')).map(c => c.getAttribute('data-stop') || `(${c.getAttribute('data-holds')})`).join(' ')];
      const folded = ['false', 'Show the 3 done steps', '(build review late) merge apply deploy evening switch (sweep ledger tidy close archive)'];
      const opened = ['true', 'Fold the 3 done steps', '() build review merge apply late (deploy evening switch sweep ledger tidy close archive)'];
      try {
        await wire.connected();
        assert.deepEqual(read(), folded);
        fold().dispatchEvent(new StandInEvent('click'));
        await settler.settle();
        assert.deepEqual([...read(), tab.document.activeElement === fold()], [...opened, true]);
        assert.equal((await post('/api/mission/FLOW_C/step/c2', { state: 'done' })).status, 200);
        await tab.push('missions', (await wire.next('missions')).data);
        assert.match(flowSub(tab.document, 'FLOW_C'), /^3 of 4 · Deploy the schema/, 'the line moved with its step');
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

    await check('one fetch feeds the Flow and track page mounts: each of the stream\'s missions, waiting and open events and the tick reads the missions once and repaints the view the page holds', async () => {
      assert.equal((await post('/api/mission/WAKE_WORK', { title: 'Wake work', state: 'working', phase: 'direct' })).status, 200);
      await setTrack('WAKE_WORK', [step('first', 'script', 'agent', { state: 'now' }), step('second', 'check', 'agent')]);
      const views = {
        '/': doc => flowSub(doc, 'WAKE_WORK').split(' · ')[0],
        '/track/WAKE_WORK': doc => doc.querySelector('p.track-counts').textContent,
      };
      const reads = { '/': ['1 of 2', '2 of 2'], '/track/WAKE_WORK': ['0 of 2 done', '1 of 2 done'] };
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

    // One reading across the three views (ADR 168): a step reads the same on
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
          if (reads !== 'done') out[/^Step (\d+) of /.exec(stop.getAttribute('title') || stop.getAttribute('data-tip'))[1]] = reads;
        }
        return out;
      };
      const roundBar = doc => doc.querySelector('div.round-track');

      try {
        await check('one step, one reading: the round\'s page, the track page and Flow draw each step of a work with the same reading, yellow for a round or a link, preparing, idle, nobody and to-come alike (ablation: draw the round\'s page with no watcher snapshot and an idle session reads preparing there)', async () => {
          const flow = await served('/flow');
          for (const [key, work] of Object.entries(C5)) {
            const views = {
              round: readingsOf(roundBar(await served(`/b/${boards[key]}`))),
              track: readingsOf((await served(`/track/${key}`)).querySelector('section#track-page .track-bar')),
              flow: readingsOf(flowLine(flow, key)),
            };
            assert.deepEqual(views, { round: work.reads, track: work.reads, flow: work.reads }, key);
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

    await check('a retired work asks nothing (ADR 147): its current step reads nobody whether the agent holds it stored now, the clock or another work, its later steps to-come even a link the PM holds, with a round owed; Flow folds it under the waiting ones, says it is retired, and draws nothing of it yellow', async () => {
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
        assert.deepEqual(Object.keys(retired).map(key => {
          const line = flowLine(doc, key);
          return [line.closest('details')?.getAttribute('data-fold-name'), line.querySelector('span.flow-sub').textContent, line.querySelectorAll('.reads-you, a.flow-open').length];
        }), [
          ['~waiting', 'Retired · 1 of 3 · Step ra1', 0],
          ['~waiting', 'Retired · 1 of 2 · Step rc1, after 1 Jan 2099', 0],
          ['~waiting', 'Retired · 1 of 2 · Step rh1, after Other work, step 1', 0],
        ]);
      });
    });

    await check('Done beside a link ticks that step in the browser; on the stream\'s event Flow follows, the card giving way to the mission\'s line; a refusal shows under its row', async () => {
      const tab = await openFlowTab();
      const wire = openWireStream();
      try {
        await wire.connected();
        await tab.click(flowLine(tab.document, 'FLOW_A').querySelector('button.flow-done'));
        const stored = (await flowViews()).find(m => m.key === 'FLOW_A').steps.find(s => s.id === 'a5');
        assert.deepEqual([stored.state, stored.reads, typeof stored.open], ['done', 'done', 'undefined']);
        const event = (await wire.next('missions')).data;
        await tab.push('missions', event);
        assert.equal(flowLine(tab.document, 'FLOW_A').getAttribute('class'), 'flow-line');

        assert.equal((await post('/api/mission/FLOW_PAIR/step/p1', { state: 'waiting', reason: 'your merge yes' })).status, 200);
        await tab.click(flowLine(tab.document, 'FLOW_PAIR').querySelector('button.flow-done'));
        const refused = flowLine(tab.document, 'FLOW_PAIR');
        assert.deepEqual([refused.querySelector('p.flow-refusal').getAttribute('role'), refused.querySelector('p.flow-refusal').textContent,
          refused.querySelectorAll('a.flow-open').map(b => b.textContent), refused.querySelector('button.flow-done')],
        ['alert', 'step p1 waits on no link of yours: only such a step is done from the board', ['Answer'], null], 'the card stays while its round is owed');
      } finally {
        wire.close();
        tab.restoreFetch();
      }
    });

    {
      // A Done in flight on a Flow tab whose reads of the missions this check answers by hand.
      const TICKS = { FLOW_TICK_STALE: 'Flow tick, stale read', FLOW_TICK_FAILED: 'Flow tick, failed read' };
      for (const [key, title] of Object.entries(TICKS)) {
        assert.equal((await post(`/api/mission/${key}`, { title, state: 'working', phase: 'landing' })).status, 200);
        await setTrack(key, [step('t1', 'click', 'you', { state: 'waiting', reason: 'open the console', open: 'https://console.example.com/tick' }), step('t2', 'check', 'agent')]);
      }
      const doneOf = (doc, key) => {
        const b = flowLine(doc, key).querySelector('button.flow-done');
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
        const stale = await flowOverview();
        const { tab, held, restore } = await handReads();
        try {
          await tab.push('missions', { key: null, now: Date.now() });
          assert.equal(held.length, 1, 'setup: a read out before the click');
          await tab.click(tab.document.querySelector(`button.flow-done[data-done="FLOW_TICK_STALE"]`));
          held[0](answer(stale));
          await flush();
          assert.deepEqual(doneOf(tab.document, 'FLOW_TICK_STALE'), [true, null], 'the stale read still asks, and Done stays disabled');
          assert.equal(held.length, 2, 'the tick owed one more read');
          held[1](answer(await flowOverview()));
          await flush();
          assert.equal(doneOf(tab.document, 'FLOW_TICK_STALE'), null, 'the read after the tick has no Done');
        } finally {
          restore();
        }
      });

      await check('Done ticked is busy only while it posts: after a 200 it stays disabled, not busy, even when the read after it fails, until a read answers', async () => {
        const { tab, held, restore } = await handReads();
        try {
          await tab.click(tab.document.querySelector(`button.flow-done[data-done="FLOW_TICK_FAILED"]`));
          assert.equal(held.length, 1, 'setup: the tick asked a read');
          held[0]({ ok: false, status: 500, json: async () => ({}) });
          await flush();
          assert.deepEqual(doneOf(tab.document, 'FLOW_TICK_FAILED'), [true, null]);
          await tab.push('missions', { key: null, now: Date.now() });
          held[1](answer(await flowOverview()));
          await flush();
          assert.equal(doneOf(tab.document, 'FLOW_TICK_FAILED'), null, 'the next read has no Done');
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
