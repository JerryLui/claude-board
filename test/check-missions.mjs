// The missions ledger (src/missions.mjs) and its routes under /api/mission and
// /api/missions: a daemon on a temp store, real child processes for a live and a dead
// session, and the store functions with an injected clock where a route cannot wait the
// fifteen minutes or the day a rule is about.

import assert from 'node:assert/strict';
import http from 'node:http';
import { execFile, spawn } from 'node:child_process';
import { readdirSync, mkdirSync, writeFileSync, readFileSync, rmSync, chmodSync, statSync, renameSync } from 'node:fs';
import path from 'node:path';
import { startServer } from '../src/server.mjs';
import { SECRET_HEADER } from '../src/secret.mjs';
import { readBoard, readMission, writeBoard, writeMission, pruneStore, listMissions, MISSION_RETENTION_MS } from '../src/store.mjs';
import { createBoard } from '../src/board.mjs';
import { createSessionList, ENDED_TAB_MS } from '../src/sessions.mjs';
import {
  missionsOverview, missionView, getMissionView, setTrack, moveStep, addOrder, recordPrFacts, launchMission, bindSession, joinMission, leaveMission, leaverHandedOver, upsertMission, bindingFor, deriveState, pidAlive, MAX_WORKING, MAX_ALIVE, STALL_SILENCE_MS, UNBOUND_GRACE_MS, RELEASED_VISIBLE_MS,
} from '../src/missions.mjs';
import { createMissionsCache, MISSIONS_CACHE_MS } from '../src/missions-cache.mjs';
import { createBindingIndex } from '../src/bindings.mjs';
import { processStartUtc } from '../src/proc-start.mjs';
import { check, deadPid, freePort, McpClient, mcpBin, openSseClient, pageHarness, rawRequest, repoRoot, runMain, secretFetch, secretHome, sessionCookieHeader, waitFor, writeHeaders } from './support.mjs';
import { StandInEvent } from './dom-stand-in.mjs';

const { home, secret: SECRET } = secretHome('claude-board-missions-');
const fetch = secretFetch(SECRET);
process.env.CLAUDE_BOARD_STRANDED_GRACE_MS ??= String(24 * 60 * 60 * 1000);
const { loadIndexAgainstDaemon } = await pageHarness();

let server, port, base;
const trackBin = path.join(repoRoot, 'bin', 'track.mjs');
const children = new Set();

/** A process that stays up until the check kills it: a session's live pid. */
function liveProcess() {
  const child = spawn(process.execPath, ['-e', 'setInterval(() => {}, 1000)'], { stdio: 'ignore' });
  children.add(child);
  return child;
}

/** Kills `child` and resolves once it has exited, so its pid is gone. */
function endProcess(child) {
  return new Promise(resolve => {
    if (child.exitCode !== null || child.signalCode !== null) return resolve();
    child.once('exit', () => resolve());
    child.kill('SIGKILL');
  }).then(() => children.delete(child));
}

async function post(route, body, headers = writeHeaders(SECRET)) {
  const r = await rawRequest(port, 'POST', route, { headers, body: JSON.stringify(body) });
  return { status: r.status, body: r.body ? JSON.parse(r.body) : null };
}

async function getJson(route) {
  const r = await fetch(`${base}${route}`);
  return { status: r.status, body: await r.json() };
}

/** `GET /api/events` held open, once it has connected: `saw(key)` is whether a `missions`
 * event for `key` has arrived since. */
async function missionsStream() {
  const events = [];
  let pending = '';
  let raw = '';
  const req = http.request({ host: '127.0.0.1', port, method: 'GET', path: '/api/events', headers: { host: `127.0.0.1:${port}`, [SECRET_HEADER]: SECRET } }, res => {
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
    });
  });
  req.on('error', () => {});
  req.end();
  await waitFor(() => raw.includes(': connected'), { what: 'the stream opened' });
  return {
    saw: key => events.some(e => e.name === 'missions' && e.data.key === key),
    close: () => req.destroy(),
  };
}

/** A separate store for the rules checked through the module, so their fixtures never
 * show up in the daemon's lists. */
function scratchHome(name) {
  const dir = path.join(home, 'scratch', name);
  mkdirSync(dir, { recursive: true });
  return dir;
}

/** Writes a mission record straight to `dir`'s store, for a state no route can reach fast. */
function seed(dir, key, fields) {
  const at = new Date(fields.now ?? Date.now()).toISOString();
  const { now: _now, ...rest } = fields;
  return writeMission({
    key, title: key, phase: 'direct', state: 'working', prs: [], boards: [], session: null, orders: [],
    history: [], createdAt: at, updatedAt: at, ...rest,
  }, dir);
}

/** Writes a board of `rounds` to `dir`'s store, round 1 asking one Fire question, and answers
 * the link a mission's `boards` holds for it. */
function seedBoard(dir, boardId, now, rounds) {
  const at = new Date(now).toISOString();
  mkdirSync(path.join(dir, 'boards'), { recursive: true });
  writeFileSync(path.join(dir, 'boards', `${boardId}.json`), JSON.stringify({
    id: boardId, thread: 't', title: 'q', cwd: null, createdAt: at, updatedAt: at, state: 'open',
    rounds: rounds.map((r, i) => ({ n: i + 1, postedAt: at, status: 'open', sentAt: null, title: 'q', ...r })),
    blocks: [{ id: 'q1', kind: 'question', round: 1, prompt: 'Fire?', widget: 'single', action: 'fire', options: [{ label: 'Yes' }] }],
    answers: {}, comments: [],
  }));
  return { id: boardId, url: 'http://x/b/' + boardId, at };
}

const minutes = n => n * 60 * 1000;
const iso = ms => new Date(ms).toISOString();

async function liveMission(key, fields = {}) {
  assert.equal((await post(`/api/mission/${key}`, { title: key, phase: 'direct', state: 'working', ...fields })).status, 200);
  assert.equal((await post(`/api/mission/${key}/session`, { pid: process.pid, id: `sess-${key}` })).status, 200);
}

async function openMissionsTab() {
  const page = await rawRequest(port, 'GET', '/', { headers: { [SECRET_HEADER]: SECRET } });
  assert.equal(page.status, 200);
  const tab = loadIndexAgainstDaemon(port, { secret: SECRET, html: page.body });
  await tab.settle();
  return tab;
}

async function tabClick(tab, el) {
  el.dispatchEvent(new StandInEvent('click'));
  await tab.settle();
}

const cardFor = (doc, key) => doc.querySelectorAll('article.mission-card').find(c => c.getAttribute('data-mission-key') === key) || null;

async function openNote(key, text) {
  const tab = await openMissionsTab();
  await tabClick(tab, tab.document.querySelector('button#comment-mode-toggle'));
  await tabClick(tab, cardFor(tab.document, key).querySelector('b.mission-title'));
  const box = cardFor(tab.document, key).querySelector('textarea.mission-comment-text');
  box.value = text;
  box.dispatchEvent(new StandInEvent('input'));
  return { tab, box };
}

async function main() {
  ({ server, port } = await startServer({ home, port: 0 }));
  base = `http://127.0.0.1:${port}`;

  // --- the launch check ---------------------------------------------------------

  await check('a second launch is refused 409 while the first session\'s pid is alive, and allowed once that pid is gone', async () => {
    const first = await post('/api/mission/LAUNCH_TWICE/launch', { phase: 'direct', prompt: '/direct' });
    assert.equal(first.status, 200);
    assert.deepEqual(first.body, { launch: true });

    const reserved = await post('/api/mission/LAUNCH_TWICE/launch', { phase: 'direct' });
    assert.equal(reserved.status, 409, 'a reserved session no process has bound yet is already live');
    assert.equal(reserved.body.error, 'live');

    const session = liveProcess();
    const bound = await post('/api/mission/LAUNCH_TWICE/session', { pid: session.pid, id: 'sess-1' });
    assert.equal(bound.status, 200);
    assert.equal(bound.body.session.pid, session.pid);

    const second = await post('/api/mission/LAUNCH_TWICE/launch', { phase: 'direct' });
    assert.equal(second.status, 409);
    assert.equal(second.body.error, 'live');
    assert.equal(second.body.session.pid, session.pid, 'the refusal names the session that is live');

    await endProcess(session);
    const again = await post('/api/mission/LAUNCH_TWICE/launch', { phase: 'direct' });
    assert.deepEqual(again.body, { launch: true }, `a mission whose session's process is gone launches again: ${JSON.stringify(again.body)}`);
    const record = readMission('LAUNCH_TWICE', home);
    assert.equal(record.session.pid, undefined, 'the new launch reserves a fresh session');
    assert.equal(record.state, 'working');
  });

  await check('a session bind naming a second pid while the bound one is alive is refused 409', async () => {
    await post('/api/mission/BIND_TWICE/launch', { phase: 'grill' });
    const a = liveProcess();
    const b = liveProcess();
    try {
      assert.equal((await post('/api/mission/BIND_TWICE/session', { pid: a.pid })).status, 200);
      const heartbeat = await post('/api/mission/BIND_TWICE/session', { pid: a.pid });
      assert.equal(heartbeat.status, 200, 'the bound pid heartbeats');
      const other = await post('/api/mission/BIND_TWICE/session', { pid: b.pid });
      assert.equal(other.status, 409);
      assert.equal(other.body.session.pid, a.pid);
    } finally {
      await endProcess(a);
      await endProcess(b);
    }
  });

  await check('a launch refused by a silent live session answers 409 with silent: true, and a heartbeat drops the flag', async () => {
    const session = liveProcess();
    try {
      const now = Date.now();
      seed(home, 'SILENT_HTTP', {
        now: now - minutes(30),
        session: { pid: session.pid, startedAt: iso(now - minutes(30)), seenAt: iso(now - minutes(16)) },
      });
      const silent = await post('/api/mission/SILENT_HTTP/launch', { phase: 'direct' });
      assert.equal(silent.status, 409);
      assert.equal(silent.body.error, 'live');
      assert.equal(silent.body.session.pid, session.pid);
      assert.equal(silent.body.silent, true, `the body says the live session is silent: ${JSON.stringify(silent.body)}`);

      assert.equal((await post('/api/mission/SILENT_HTTP/session', { pid: session.pid })).status, 200);
      const heard = await post('/api/mission/SILENT_HTTP/launch', { phase: 'direct' });
      assert.equal(heard.status, 409);
      assert.equal('silent' in heard.body, false, `a session just heard from is not silent: ${JSON.stringify(heard.body)}`);
    } finally {
      await endProcess(session);
    }
  });

  await check(`a reserved session no process binds is live for ${UNBOUND_GRACE_MS / 60000} minutes, then stalls and frees its mission and its slot`, () => {
    const dir = scratchHome('unbound');
    const t0 = Date.parse('2026-10-28T12:00:00Z');
    const alive = () => true;
    const live = { status: 409, message: 'live' };
    assert.deepEqual(launchMission('FAILED_START', { phase: 'direct' }, { home: dir, now: t0 }), { launch: true });
    // A stub's stored state never stalls by silence: the reservation alone must lapse.
    upsertMission('FAILED_START', { state: 'waiting' }, { home: dir, now: t0 });

    const inside = t0 + UNBOUND_GRACE_MS - 1000;
    assert.throws(() => launchMission('FAILED_START', { phase: 'direct' }, { home: dir, now: inside, isAlive: alive }), live);
    assert.deepEqual(missionsOverview({ home: dir, now: inside, isAlive: alive }).live, { working: 0, alive: 1 });

    const past = t0 + UNBOUND_GRACE_MS + 1000;
    const lapsed = missionsOverview({ home: dir, now: past, isAlive: alive });
    assert.deepEqual(launchMission('FAILED_START', { phase: 'direct' }, { home: dir, now: past, isAlive: alive }), { launch: true });
    assert.deepEqual(lapsed.live, { working: 0, alive: 0 }, 'a lapsed reservation holds no slot');
    assert.equal(lapsed.missions[0].view, 'stalled', 'the failed start shows, so the Master Chief sees it');
    assert.deepEqual(readMission('FAILED_START', dir).session, { startedAt: iso(past), seenAt: iso(past) }, 'the new launch re-reserves');
    assert.deepEqual(missionsOverview({ home: dir, now: past, isAlive: alive }).live, { working: 1, alive: 1 });
  });

  for (const [i, how] of ['a second launch replaces it, and the join binds that one', 'a join binds in its place'].entries()) {
    await check(`a launch's reservation no process bound hands on the session that left before it once it lapses: ${how}, answered the leaver`, () => {
      const key = `LEFT_FAILED_START_${i}`;
      const dir = scratchHome(`left-unbound-${i}`);
      const t0 = Date.parse('2026-10-28T12:00:00Z');
      const isAlive = () => true;
      const leaver = { pid: 4343, id: 'sess-left' };
      joinMission(key, leaver, { home: dir, now: t0, isAlive });
      leaveMission(key, { id: 'sess-left' }, { home: dir, now: t0 + 1000 });
      assert.deepEqual(launchMission(key, { phase: 'direct' }, { home: dir, now: t0 + 2000, isAlive }), { launch: true });

      const past = t0 + 2000 + UNBOUND_GRACE_MS + 1000;
      if (i === 0) {
        assert.deepEqual(launchMission(key, { phase: 'direct' }, { home: dir, now: past, isAlive }), { launch: true });
        assert.deepEqual(readMission(key, dir).session, { startedAt: iso(past), seenAt: iso(past), left: [leaver] });
      }
      const joined = joinMission(key, { id: 'sess-next', pid: 4444 }, { home: dir, now: past + 1000, isAlive });
      assert.deepEqual([joined.status, joined.session.id, joined.leavers], [200, 'sess-next', [leaver]]);
    });
  }

  await check('a session bound by id alone stays live past the unbound grace', () => {
    const t0 = Date.parse('2026-10-28T12:00:00Z');
    const dir = scratchHome('bound-by-id');
    launchMission('BOUND_BY_ID', { phase: 'direct' }, { home: dir, now: t0 });
    bindSession('BOUND_BY_ID', { id: 'sess-1' }, { home: dir, now: t0 + 1000 });
    const past = t0 + UNBOUND_GRACE_MS + 60_000;
    assert.throws(() => launchMission('BOUND_BY_ID', { phase: 'direct' }, { home: dir, now: past }), { status: 409, message: 'live' });
    const overview = missionsOverview({ home: dir, now: past });
    assert.deepEqual(overview.live, { working: 1, alive: 1 });
    assert.equal(overview.missions[0].view, 'working');
  });

  await check('a working session silent fifteen minutes reads stalled, yet keeps its mission and its slot while its pid lives, and its heartbeat clears the silence', () => {
    const dir = scratchHome('silent');
    const t0 = Date.parse('2026-10-28T12:00:00Z');
    const alive = () => true;
    launchMission('SILENT', { phase: 'direct' }, { home: dir, now: t0 });
    bindSession('SILENT', { pid: 4242 }, { home: dir, now: t0 + 1000, isAlive: alive });
    const silent = t0 + minutes(16);

    const overview = missionsOverview({ home: dir, now: silent, isAlive: alive });
    assert.equal(overview.missions[0].view, 'stalled');
    assert.deepEqual(overview.live, { working: 1, alive: 1 }, 'a silent session whose process lives still holds its slots');
    assert.throws(() => launchMission('SILENT', { phase: 'direct' }, { home: dir, now: silent, isAlive: alive }),
      err => err.status === 409 && err.message === 'live' && err.silent === true && err.session.pid === 4242);

    bindSession('SILENT', { pid: 4242 }, { home: dir, now: silent, isAlive: alive });
    assert.equal(missionsOverview({ home: dir, now: silent, isAlive: alive }).missions[0].view, 'working');

    launchMission('SILENT_GONE', { phase: 'direct' }, { home: dir, now: t0 });
    bindSession('SILENT_GONE', { pid: 4343 }, { home: dir, now: t0 + 1000, isAlive: alive });
    const gone = pid => pid !== 4343;
    assert.deepEqual(launchMission('SILENT_GONE', { phase: 'direct' }, { home: dir, now: silent, isAlive: gone }), { launch: true },
      'a silent session whose process is gone frees its mission');
  });

  await check('a working session silent past fifteen minutes that the latest snapshot lists, by its id or its process, never reads stalled, nor silent to a launch; unlisted, or with no snapshot, it does (ADR 36)', () => {
    const dir = scratchHome('listed-silent');
    const t0 = Date.parse('2026-10-30T12:00:00Z');
    const alive = () => true;
    const start = '2026-10-30T11:00:00Z';
    joinMission('LISTED_SILENT', { id: 'director', pid: 5151, procStart: start }, { home: dir, now: t0, isAlive: alive });
    const late = t0 + minutes(40);
    const snapshot = entries => ({ at: late - 20_000, sessions: entries.map(e => ({ since: t0, ...e })) });
    const viewWith = listed => missionsOverview({ home: dir, now: late, isAlive: alive, listed }).missions[0];
    for (const [label, listed, view] of [
      ['listed by its id', snapshot([{ id: 'director', pid: 9999, procStart: '2026-10-30T11:30:00Z' }]), 'working'],
      ['listed by its process', snapshot([{ id: 'director', pid: 5151, procStart: '2026-10-30T11:00:00.400Z' }]), 'working'],
      ['listed by its process under a new id', snapshot([{ id: 'after-clear', pid: 5151, procStart: start }]), 'working'],
      ['its pid listed under another start', snapshot([{ id: 'stranger', pid: 5151, procStart: '2026-10-30T11:59:00Z' }]), 'stalled'],
      ['not listed', snapshot([{ id: 'stranger', pid: 6262, procStart: start }]), 'stalled'],
      ['no snapshot (the watcher reads down)', null, 'stalled'],
    ]) {
      const v = viewWith(listed);
      assert.equal(v.view, view, label);
      assert.equal(v.listedAt, view === 'working' ? iso(late - 20_000) : null, `${label}: listedAt`);
    }
    // A snapshot older than the stall leaves the session silent again.
    assert.equal(missionsOverview({ home: dir, now: late, isAlive: alive, listed: { at: late - STALL_SILENCE_MS - 1000, sessions: [{ id: 'director', pid: 5151, procStart: start, since: t0 }] } }).missions[0].view, 'stalled');
    assert.throws(() => launchMission('LISTED_SILENT', { phase: 'direct' }, { home: dir, now: late, isAlive: alive, listed: snapshot([{ id: 'director', pid: 5151, procStart: start }]) }),
      err => err.status === 409 && err.message === 'live' && err.silent === undefined, 'a listed session is no silent one to a launch');
  });

  await check('a session the snapshot lists under a new id in its process (a /clear), or under its id in another live process (a resume no launch made), carries rejoin with its reason and since, on its view and its binding, until it beats or joins (ADR 36)', () => {
    const dir = scratchHome('rejoin');
    const t0 = Date.parse('2026-10-30T12:00:00Z');
    const start = '2026-10-30T11:00:00Z';
    const resumedStart = '2026-10-30T12:10:00Z';
    const clearedAt = t0 + minutes(5);
    const late = t0 + minutes(30);
    const listed = entries => ({ at: late, sessions: entries });
    const alive = () => true;
    const oldGone = pid => pid !== 5252;

    joinMission('CLEARED', { id: 'sess-a', pid: 5151, procStart: start }, { home: dir, now: t0, isAlive: alive });
    joinMission('RESUMED', { id: 'sess-r', pid: 5252, procStart: start }, { home: dir, now: t0, isAlive: alive });
    const cleared = listed([{ id: 'sess-a2', pid: 5151, procStart: start, since: clearedAt }]);
    const resumed = listed([{ id: 'sess-r', pid: 5353, procStart: resumedStart, since: clearedAt }]);

    const clearView = missionView(readMission('CLEARED', dir), { home: dir, now: late, isAlive: alive, listed: cleared });
    assert.deepEqual([clearView.rejoin, clearView.view, clearView.gone], [{ reason: 'clear', since: iso(clearedAt), id: 'sess-a2' }, 'working', null]);
    const resumeView = missionView(readMission('RESUMED', dir), { home: dir, now: late, isAlive: oldGone, listed: resumed });
    assert.deepEqual([resumeView.rejoin, resumeView.view, resumeView.gone, resumeView.live], [{ reason: 'resume', since: iso(clearedAt), id: 'sess-r' }, 'working', null, true],
      'a session resumed in a live process is not gone, though its bound process is');
    assert.throws(() => launchMission('RESUMED', { phase: 'direct' }, { home: dir, now: late, isAlive: oldGone, listed: resumed }), { status: 409, message: 'live' },
      'its mission still has a live session, so no second one launches beside it');
    assert.equal(missionView(readMission('RESUMED', dir), { home: dir, now: late, isAlive: oldGone, listed: null }).gone.lastSeenAt, iso(t0),
      'with no snapshot, the gone process is all there is to read');
    assert.deepEqual(bindingFor([readMission('CLEARED', dir)], { id: 'sess-a2', pid: 5151, procStart: start }, { listed: cleared }).rejoin,
      { reason: 'clear', since: iso(clearedAt), id: 'sess-a2' }, 'the bound process reads it on its binding');
    assert.equal(bindingFor([readMission('CLEARED', dir)], { id: 'sess-a2', pid: 5151, procStart: start }).rejoin, null, 'no snapshot, no rejoin');

    // A beat from the cleared process takes the new id; a join from the resumed session takes
    // the new process. Either clears the flag.
    bindSession('CLEARED', { id: 'sess-a2', pid: 5151, procStart: start, beat: true }, { home: dir, now: late, isAlive: alive });
    assert.equal(missionView(readMission('CLEARED', dir), { home: dir, now: late, isAlive: alive, listed: cleared }).rejoin, null);
    joinMission('RESUMED', { id: 'sess-r', pid: 5353, procStart: resumedStart }, { home: dir, now: late, isAlive: oldGone });
    assert.equal(missionView(readMission('RESUMED', dir), { home: dir, now: late, isAlive: oldGone, listed: resumed }).rejoin, null);
  });

  await check('a session whose mission recorded its end (a grill answered Fire, or released) holds neither the mission nor a slot, and its pid cannot take the next session', () => {
    const dir = scratchHome('finished');
    const t0 = Date.parse('2026-10-28T12:00:00Z');
    const alive = () => true;
    launchMission('FIRED', { phase: 'grill' }, { home: dir, now: t0 });
    bindSession('FIRED', { pid: 5151 }, { home: dir, now: t0 + 1000, isAlive: alive });
    upsertMission('FIRED', { state: 'waiting', fire: { by: 'round' } }, { home: dir, now: t0 + 2000 });
    launchMission('RELEASED', { phase: 'landing' }, { home: dir, now: t0 });
    bindSession('RELEASED', { pid: 5252 }, { home: dir, now: t0 + 1000, isAlive: alive });
    upsertMission('RELEASED', { state: 'released' }, { home: dir, now: t0 + 2000 });

    const now = t0 + minutes(1);
    const overview = missionsOverview({ home: dir, now, isAlive: alive });
    assert.deepEqual(overview.missions.map(m => [m.key, m.live]).sort(), [['FIRED', false], ['RELEASED', false]]);
    assert.deepEqual(overview.live, { working: 0, alive: 0 });

    assert.deepEqual(launchMission('FIRED', { phase: 'direct' }, { home: dir, now, isAlive: alive }), { launch: true });
    const record = readMission('FIRED', dir);
    assert.equal(record.phase, 'direct');
    assert.equal(record.state, 'working');
    assert.equal(record.session.pid, undefined, 'the direct launch reserves a fresh session');
    assert.throws(() => bindSession('FIRED', { pid: 5151 }, { home: dir, now, isAlive: alive }), { status: 409, message: 'live' },
      'the ended grill, still running, cannot bind to the direct session');
    assert.equal(bindSession('FIRED', { pid: 6161 }, { home: dir, now, isAlive: alive }).session.pid, 6161);
  });

  await check(`a launch queues at ${MAX_WORKING} working sessions, and launches at one fewer`, () => {
    const dir = scratchHome('working-cap');
    const now = Date.now();
    const alive = () => true;
    for (let i = 0; i < MAX_WORKING - 1; i++) {
      seed(dir, `W${i}`, { session: { pid: 1000 + i, startedAt: iso(now), seenAt: iso(now) } });
    }
    assert.deepEqual(launchMission('UNDER_CAP', { phase: 'direct' }, { home: dir, now, isAlive: alive }), { launch: true });
    // UNDER_CAP's reserved session is the last working slot.
    const answer = launchMission('OVER_CAP', { phase: 'direct', prompt: '/direct X', login: 'work' }, { home: dir, now, isAlive: alive });
    assert.deepEqual(answer, { queued: true });
    const queued = readMission('OVER_CAP', dir);
    assert.equal(queued.state, 'queued');
    assert.equal(queued.session, null, 'a queued mission has no session');
    assert.deepEqual(queued.queue, { phase: 'direct', prompt: '/direct X', login: 'work', at: iso(now) });
    const overview = missionsOverview({ home: dir, now, isAlive: alive });
    assert.deepEqual(overview.live, { working: MAX_WORKING, alive: MAX_WORKING });
    assert.equal(overview.counts.queued, 1);
  });

  await check('a mission held by a tab the snapshot lists interactive in its own process holds no slot; a bg session, or a tab matched by id in another process, still does; every live session counts while the watcher reads down (ADR 149)', () => {
    const dir = scratchHome('tab-no-slot');
    const now = Date.now();
    const alive = () => true;
    const start = '2026-11-09T08:00:00Z';
    for (let i = 0; i < MAX_WORKING - 3; i++) {
      seed(dir, `W${i}`, { session: { pid: 1000 + i, startedAt: iso(now), seenAt: iso(now) } });
    }
    seed(dir, 'BG', { session: { pid: 3000, id: 'bg-job', startedAt: iso(now), seenAt: iso(now) } });
    // A tab after a /clear: the same process, listed under a new id.
    seed(dir, 'TAB', { session: { pid: 3001, procStart: start, id: 'pm-tab', startedAt: iso(now), seenAt: iso(now) } });
    // A bg session the watcher dropped for a tab running its id in another process.
    seed(dir, 'HIDDEN_BG', { session: { pid: 3002, id: 'shared', startedAt: iso(now), seenAt: iso(now) } });
    const listed = {
      at: now,
      sessions: [
        { id: 'bg-job', pid: 3000, procStart: null, kind: 'bg', since: now },
        { id: 'pm-tab-cleared', pid: 3001, procStart: start, kind: 'interactive', since: now },
        { id: 'shared', pid: 3999, procStart: start, kind: 'interactive', since: now },
      ],
    };
    const down = missionsOverview({ home: dir, now, isAlive: alive });
    assert.deepEqual([down.live, down.slotFree], [{ working: MAX_WORKING, alive: MAX_WORKING }, false], 'the watcher down: the tab counts');
    const up = missionsOverview({ home: dir, now, isAlive: alive, listed });
    assert.deepEqual([up.live, up.slotFree], [{ working: MAX_WORKING - 1, alive: MAX_WORKING - 1 }, true]);
    assert.deepEqual(launchMission('UNDER_CAP', { phase: 'direct' }, { home: dir, now, isAlive: alive, listed }), { launch: true });
    assert.equal(missionsOverview({ home: dir, now, isAlive: alive, listed }).slotFree, false);
    assert.deepEqual(launchMission('OVER_CAP', { phase: 'direct' }, { home: dir, now, isAlive: alive, listed }), { queued: true });
  });

  await check('a retired mission whose session is still stored working holds a working slot, its newest round still asking or not, though its card counts under Waiting (ADR 147)', () => {
    const dir = scratchHome('retired-working');
    const now = Date.now();
    const alive = () => true;
    for (let i = 0; i < MAX_WORKING - 1; i++) {
      seed(dir, `W${i}`, { session: { pid: 1000 + i, startedAt: iso(now), seenAt: iso(now) } });
    }
    seed(dir, 'RETIRED_WORKING', {
      retiredAt: iso(now - minutes(5)), prs: [{ repo: 'service', number: 12, url: 'https://github.com/o/service/pull/12' }],
      boards: [seedBoard(dir, 'b_retiredworking', now, [{ awaited: true, awaitDeadline: iso(now + minutes(40)) }])],
      session: { pid: 4000, startedAt: iso(now - minutes(30)), seenAt: iso(now) },
    });
    const overview = missionsOverview({ home: dir, now, isAlive: alive });
    assert.equal(overview.missions.find(m => m.key === 'RETIRED_WORKING').view, 'waiting');
    assert.deepEqual([overview.counts.working, overview.counts.waiting], [MAX_WORKING - 1, 1]);
    assert.deepEqual(overview.live, { working: MAX_WORKING, alive: MAX_WORKING });
    assert.deepEqual(launchMission('OVER_CAP', { phase: 'direct' }, { home: dir, now, isAlive: alive }), { queued: true });
  });

  await check(`a launch queues at ${MAX_ALIVE} alive sessions with fewer than ${MAX_WORKING} working`, () => {
    const dir = scratchHome('alive-cap');
    const now = Date.now();
    const alive = () => true;
    for (let i = 0; i < MAX_WORKING - 2; i++) {
      seed(dir, `W${i}`, { session: { pid: 1000 + i, startedAt: iso(now), seenAt: iso(now) } });
    }
    for (let i = 0; i < MAX_ALIVE - MAX_WORKING + 1; i++) {
      seed(dir, `P${i}`, { state: 'waiting', session: { pid: 2000 + i, startedAt: iso(now), seenAt: iso(now - minutes(600)) } });
    }
    const underAlive = missionsOverview({ home: dir, now, isAlive: alive });
    assert.deepEqual([underAlive.live, underAlive.slotFree], [{ working: MAX_WORKING - 2, alive: MAX_ALIVE - 1 }, true]);
    assert.deepEqual(launchMission('LAST_ALIVE', { phase: 'grill' }, { home: dir, now, isAlive: alive }), { launch: true });
    assert.deepEqual(launchMission('OVER_ALIVE', { phase: 'grill' }, { home: dir, now, isAlive: alive }), { queued: true });
    assert.equal(missionsOverview({ home: dir, now, isAlive: alive }).slotFree, false);
  });

  await check('a launch queued behind the cap ends the session it replaces: the mission holds no slot, dequeues on the next launch, and that pid cannot bind', () => {
    const dir = scratchHome('queued-after-fire');
    const t0 = Date.parse('2026-10-28T12:00:00Z');
    const alive = () => true;
    launchMission('GRILLED', { phase: 'grill' }, { home: dir, now: t0 });
    bindSession('GRILLED', { pid: 7171 }, { home: dir, now: t0 + 1000, isAlive: alive });
    upsertMission('GRILLED', { state: 'waiting', fire: { by: 'round' } }, { home: dir, now: t0 + 2000 });
    for (let i = 0; i < MAX_WORKING; i++) {
      seed(dir, `W${i}`, { now: t0, session: { pid: 1000 + i, startedAt: iso(t0), seenAt: iso(t0) } });
    }
    const now = t0 + minutes(1);
    assert.deepEqual(launchMission('GRILLED', { phase: 'direct' }, { home: dir, now, isAlive: alive }), { queued: true });
    const overview = missionsOverview({ home: dir, now, isAlive: alive });
    const queued = overview.missions.find(m => m.key === 'GRILLED');
    assert.equal(queued.view, 'queued');
    assert.equal(queued.live, false, 'the fired grill, still running, no longer holds the mission');
    assert.deepEqual(overview.live, { working: MAX_WORKING, alive: MAX_WORKING });

    writeMission({ ...readMission('W0', dir), session: null, state: 'waiting' }, dir);
    assert.deepEqual(launchMission('GRILLED', { phase: 'direct' }, { home: dir, now, isAlive: alive }), { launch: true });
    assert.throws(() => bindSession('GRILLED', { pid: 7171 }, { home: dir, now, isAlive: alive }), { status: 409, message: 'live' },
      'the ended grill cannot take the dequeued session');
    assert.equal(bindSession('GRILLED', { pid: 8181 }, { home: dir, now, isAlive: alive }).session.pid, 8181);
  });

  await check('a session its mission expects to have stopped never reads stalled: a fired grill whose pid is gone, and a dead mission relaunched into a full queue', () => {
    const dir = scratchHome('expected-stop');
    const t0 = Date.parse('2026-10-28T12:00:00Z');
    const alive = () => true;
    launchMission('FIRED_GONE', { phase: 'grill' }, { home: dir, now: t0 });
    bindSession('FIRED_GONE', { pid: 9191 }, { home: dir, now: t0 + 1000, isAlive: alive });
    upsertMission('FIRED_GONE', { state: 'waiting', fire: { by: 'round' } }, { home: dir, now: t0 + 2000 });
    launchMission('DIED', { phase: 'direct' }, { home: dir, now: t0 });
    bindSession('DIED', { pid: 9292 }, { home: dir, now: t0 + 1000, isAlive: alive });
    for (let i = 0; i < MAX_WORKING; i++) {
      seed(dir, `W${i}`, { now: t0, session: { pid: 10000 + i, startedAt: iso(t0), seenAt: iso(t0) } });
    }
    const now = t0 + minutes(1);
    const deadGrillAndDied = pid => pid !== 9191 && pid !== 9292;
    assert.deepEqual(launchMission('DIED', { phase: 'direct' }, { home: dir, now, isAlive: deadGrillAndDied }), { queued: true });

    const overview = missionsOverview({ home: dir, now, isAlive: deadGrillAndDied });
    assert.equal(overview.missions.find(m => m.key === 'FIRED_GONE').view, 'waiting');
    assert.equal(overview.missions.find(m => m.key === 'DIED').view, 'queued');
    assert.equal(overview.counts.stalled, 0);
    assert.equal(overview.counts.queued, 1);
  });

  await check('a silent session bound by id alone, replaced by a relaunch, cannot bind again, and its successor binds and holds against any other id', () => {
    const dir = scratchHome('silent-id');
    const t0 = Date.parse('2026-10-28T12:00:00Z');
    launchMission('CODEX', { phase: 'direct' }, { home: dir, now: t0 });
    bindSession('CODEX', { id: 'sess-a' }, { home: dir, now: t0 + 1000 });
    const silent = t0 + minutes(16);
    assert.deepEqual(launchMission('CODEX', { phase: 'direct' }, { home: dir, now: silent }), { launch: true });

    const live = { status: 409, message: 'live' };
    assert.throws(() => bindSession('CODEX', { id: 'sess-a' }, { home: dir, now: silent + 1000 }), live,
      'the replaced session cannot take its successor\'s reservation');
    assert.equal(bindSession('CODEX', { id: 'sess-b' }, { home: dir, now: silent + 2000 }).session.id, 'sess-b');
    assert.throws(() => bindSession('CODEX', { id: 'sess-a' }, { home: dir, now: silent + 3000 }), live,
      'nor displace the successor once it is bound');
    assert.throws(() => bindSession('CODEX', { id: 'sess-c' }, { home: dir, now: silent + 4000 }), live,
      'a second id while the bound one is heard from is a second live session');
    assert.equal(readMission('CODEX', dir).session.id, 'sess-b');
  });

  await check('a bind from the bound pid under a new session id (a /clear) is its heartbeat and takes the id, while another pid is still a 409', () => {
    const dir = scratchHome('same-pid-new-id');
    const t0 = Date.parse('2026-10-28T12:00:00Z');
    const alive = () => true;
    launchMission('CLEARED', { phase: 'direct' }, { home: dir, now: t0 });
    bindSession('CLEARED', { pid: 7272, id: 'sess-a' }, { home: dir, now: t0 + 1000, isAlive: alive });

    const later = t0 + minutes(2);
    const rebound = bindSession('CLEARED', { pid: 7272, id: 'sess-b' }, { home: dir, now: later, isAlive: alive });
    assert.equal(rebound.session.id, 'sess-b');
    assert.equal(rebound.session.pid, 7272);
    assert.equal(rebound.session.seenAt, iso(later));
    assert.equal(rebound.session.startedAt, iso(t0), 'the same session, not a fresh one');
    assert.equal(bindSession('CLEARED', { pid: 7272 }, { home: dir, now: later + 60_000, isAlive: alive }).session.seenAt, iso(later + 60_000),
      'its pid-only heartbeats keep landing');

    assert.throws(() => bindSession('CLEARED', { pid: 7373, id: 'sess-b' }, { home: dir, now: later + 61_000, isAlive: alive }),
      { status: 409, message: 'live' }, 'another pid while the bound one lives is a second live session');
    assert.equal(readMission('CLEARED', dir).session.pid, 7272);
  });

  // --- binding by session id (ADR 141) ---------------------------------------------

  await check('a snapshot listing a bound process under a new id puts rejoin on GET /api/missions and on that process\'s GET /api/binding, and its join under the new id clears both', async () => {
    const proc = liveProcess();
    const start = '2026-10-30T09:00:00Z';
    const listedAs = id => post('/api/sessions', { intervalMs: 30_000, sessions: [{ id, pid: proc.pid, procStart: start, kind: 'interactive', jobId: null, cwd: '/Users/pm/work', login: null, name: null, status: 'idle', reason: null }] });
    const viewOf = async () => (await getJson('/api/missions')).body.missions.find(m => m.key === 'CLEARED_HTTP');
    const bindingOf = async () => (await getJson(`/api/binding?pid=${proc.pid}&procStart=${start}`)).body;
    try {
      assert.equal((await post('/api/mission/CLEARED_HTTP/join', { id: 'before-clear', pid: proc.pid, procStart: start, phase: 'direct' })).status, 200);
      assert.equal((await listedAs('after-clear')).status, 200);
      const view = await viewOf();
      assert.deepEqual([view.rejoin.reason, view.rejoin.id], ['clear', 'after-clear'], JSON.stringify(view.rejoin));
      assert.ok(Number.isFinite(Date.parse(view.rejoin.since)));
      assert.notEqual(view.listedAt, null, 'the snapshot that lists it is its heard-from time');
      assert.deepEqual([(await bindingOf()).key, (await bindingOf()).rejoin], ['CLEARED_HTTP', view.rejoin]);

      assert.equal((await post('/api/mission/CLEARED_HTTP/join', { id: 'after-clear', pid: proc.pid, procStart: start })).status, 200);
      assert.equal((await viewOf()).rejoin, null);
      assert.equal((await bindingOf()).rejoin, null);
    } finally {
      await post('/api/sessions', { intervalMs: 30_000, sessions: [] });
      await endProcess(proc);
    }
  });

  await check('a join by a second live session is refused 409; with takeover it is pending, told to the bound session, until that one leaves, and then it is bound', async () => {
    const a = liveProcess();
    const b = liveProcess();
    const start = '2026-10-30T08:00:00Z';
    try {
      const first = await post('/api/mission/JOIN_TWO/join', { id: 'sess-a', pid: a.pid, procStart: start, phase: 'direct' });
      assert.equal(first.status, 200, JSON.stringify(first.body));
      assert.equal(first.body.bound, true);
      assert.deepEqual([first.body.session.id, first.body.session.pid], ['sess-a', a.pid]);
      const created = readMission('JOIN_TWO', home);
      assert.deepEqual([created.phase, created.state], ['direct', 'working'], 'a join creates the mission it names, working');

      const second = await post('/api/mission/JOIN_TWO/join', { id: 'sess-b', pid: b.pid, procStart: start });
      assert.equal(second.status, 409);
      assert.equal(second.body.error, 'live');
      assert.equal(second.body.session.id, 'sess-a', 'the refusal names the bound session');
      assert.equal(readMission('JOIN_TWO', home).takeover, undefined, 'a plain join records no takeover');

      const asked = await post('/api/mission/JOIN_TWO/join', { id: 'sess-b', pid: b.pid, procStart: start, takeover: true });
      assert.equal(asked.status, 202);
      assert.equal(asked.body.takeover, 'pending');
      assert.equal(asked.body.session.id, 'sess-a');
      const pending = readMission('JOIN_TWO', home);
      assert.equal(pending.session.id, 'sess-a', 'the bound session keeps the mission while the takeover is pending');
      assert.equal(pending.takeover.by, 'sess-b');
      const told = (await getJson('/api/binding?id=sess-a')).body;
      assert.deepEqual([told.key, told.takeover], ['JOIN_TWO', { by: 'sess-b', at: pending.takeover.at }]);
      assert.equal((await getJson('/api/binding?id=sess-b')).body.key, null, 'the asking session is bound to nothing yet');

      assert.equal((await post('/api/mission/JOIN_TWO/leave', { id: 'sess-b' })).status, 409, 'only the bound session leaves');
      const left = await post('/api/mission/JOIN_TWO/leave', { id: 'sess-a' });
      assert.equal(left.status, 200, JSON.stringify(left.body));
      const after = readMission('JOIN_TWO', home);
      assert.deepEqual([after.session.id, after.session.pid], ['sess-b', b.pid], 'the leave binds the session that asked');
      assert.deepEqual(after.session.ended, { pid: a.pid, procStart: start, id: 'sess-a' });
      assert.equal(after.takeover, undefined);
      assert.equal((await getJson('/api/binding?id=sess-b')).body.key, 'JOIN_TWO');
      assert.equal((await getJson('/api/binding?id=sess-a')).body.key, null);
      assert.equal((await post('/api/mission/JOIN_TWO/join', { id: 'sess-b', pid: b.pid, procStart: start })).status, 200, 'its next join is its own');
    } finally {
      await endProcess(a);
      await endProcess(b);
    }
  });

  await check('a join with takeover and now over a live session binds at once, 200, and the bound one reads replaced: its join a 409 ended, its binding no mission, its handoff the taker\'s; now without takeover is a 400', async () => {
    const a = liveProcess();
    const b = liveProcess();
    const c = liveProcess();
    const start = '2026-10-30T08:00:00Z';
    try {
      assert.equal((await post('/api/mission/JOIN_NOW/join', { id: 'now-a', pid: a.pid, procStart: start, phase: 'direct' })).status, 200);
      assert.equal((await post('/api/mission/JOIN_NOW', { handoff: 'step 3 of 5 landed; next: the leave route' })).status, 200);
      assert.equal((await post('/api/mission/JOIN_NOW/join', { id: 'now-c', pid: c.pid, procStart: start, takeover: true })).status, 202);

      const alone = await post('/api/mission/JOIN_NOW/join', { id: 'now-b', pid: b.pid, procStart: start, now: true });
      assert.deepEqual([alone.status, alone.body.error], [400, 'now needs takeover: true']);

      const taken = await post('/api/mission/JOIN_NOW/join', { id: 'now-b', pid: b.pid, procStart: start, takeover: true, now: true });
      assert.equal(taken.status, 200, JSON.stringify(taken.body));
      assert.deepEqual([taken.body.bound, taken.body.session.id, taken.body.session.pid], [true, 'now-b', b.pid]);
      assert.deepEqual(taken.body.session.ended, { pid: a.pid, procStart: start, id: 'now-a' });
      const after = readMission('JOIN_NOW', home);
      assert.deepEqual([after.state, after.phase, after.takeover], ['working', 'direct', undefined], 'the pending takeover is over');

      const again = await post('/api/mission/JOIN_NOW/join', { id: 'now-a', pid: a.pid, procStart: start });
      assert.deepEqual([again.status, again.body.error], [409, 'ended']);
      assert.equal((await getJson('/api/binding?id=now-a')).body.key, null);
      assert.equal((await post('/api/mission/JOIN_NOW/session', { id: 'now-a', pid: a.pid, procStart: start })).status, 409, 'its heartbeat binds nothing back');
      const taker = (await getJson('/api/binding?id=now-b')).body;
      assert.deepEqual([taker.key, taker.handoff], ['JOIN_NOW', 'step 3 of 5 landed; next: the leave route']);
    } finally {
      await endProcess(a);
      await endProcess(b);
      await endProcess(c);
    }
  });

  await check('a session waiting on its takeover reads on its binding that the wait is over once another session takes the mission at once, and its join names the session that holds it; asking again waits again', async () => {
    const a = liveProcess();
    const b = liveProcess();
    const c = liveProcess();
    const start = '2026-10-30T08:00:00Z';
    try {
      assert.equal((await post('/api/mission/JOIN_NOW_WAITER/join', { id: 'waiter-a', pid: a.pid, procStart: start })).status, 200);
      assert.equal((await post('/api/mission/JOIN_NOW_WAITER/join', { id: 'waiter-c', pid: c.pid, procStart: start, takeover: true })).status, 202);
      const waiting = (await getJson('/api/binding?id=waiter-c')).body;
      assert.deepEqual([waiting.key, waiting.takeoverDropped], [null, null], 'a pending takeover is still waited on');

      const taken = await post('/api/mission/JOIN_NOW_WAITER/join', { id: 'waiter-b', pid: b.pid, procStart: start, takeover: true, now: true });
      assert.equal(taken.status, 200, JSON.stringify(taken.body));

      const over = (await getJson(`/api/binding?id=waiter-c&pid=${c.pid}&procStart=${start}`)).body;
      assert.deepEqual([over.key, over.takeoverDropped], [null, { key: 'JOIN_NOW_WAITER', at: taken.body.session.startedAt }], 'the waiting taker learns its wait is over');
      assert.equal((await getJson('/api/binding?id=waiter-b')).body.takeoverDropped, null, 'the session bound reads no dropped takeover');
      const refused = await post('/api/mission/JOIN_NOW_WAITER/join', { id: 'waiter-c', pid: c.pid, procStart: start });
      assert.deepEqual([refused.status, refused.body.error, refused.body.session.id], [409, 'live', 'waiter-b']);

      assert.equal((await post('/api/mission/JOIN_NOW_WAITER/join', { id: 'waiter-c', pid: c.pid, procStart: start, takeover: true })).status, 202);
      assert.equal((await getJson('/api/binding?id=waiter-c')).body.takeoverDropped, null, 'asking again waits again');
      assert.equal(readMission('JOIN_NOW_WAITER', home).droppedTakeovers, undefined);
    } finally {
      await endProcess(a);
      await endProcess(b);
      await endProcess(c);
    }
  });

  await check('a takeover dropped unbound, by a later asker\'s or by the next join once the bound process is gone, is read on its asker\'s binding, and the asker binding drops it', () => {
    const dir = scratchHome('takeover-dropped');
    const t0 = Date.parse('2026-10-30T09:30:00Z');
    const alive = new Set([8181, 8282, 8383, 8484]);
    const isAlive = pid => alive.has(pid);
    const start = '2026-10-30T09:00:00Z';
    const [a, b, c, d] = ['a', 'b', 'c', 'd'].map((n, i) => ({ id: `drop-${n}`, pid: 8181 + 101 * i, procStart: start }));
    const dropped = ref => bindingFor(listMissions(dir), ref, { home: dir }).takeoverDropped;
    joinMission('DROPPED', a, { home: dir, now: t0, isAlive });
    joinMission('DROPPED', { ...b, takeover: true }, { home: dir, now: t0 + 1000, isAlive });
    joinMission('DROPPED', { ...c, takeover: true }, { home: dir, now: t0 + 2000, isAlive });
    assert.deepEqual([dropped(b), dropped(c)], [{ key: 'DROPPED', at: iso(t0 + 2000) }, null], 'a later asker ends the first one\'s wait');

    alive.delete(a.pid);
    assert.equal(joinMission('DROPPED', d, { home: dir, now: t0 + 3000, isAlive }).status, 200);
    assert.deepEqual([dropped(b), dropped(c), dropped(d)], [{ key: 'DROPPED', at: iso(t0 + 2000) }, { key: 'DROPPED', at: iso(t0 + 3000) }, null],
      'the join that binds over a gone process ends the pending wait');

    alive.delete(d.pid);
    assert.equal(joinMission('DROPPED', c, { home: dir, now: t0 + 4000, isAlive }).status, 200);
    assert.deepEqual([dropped(b), dropped(c)], [{ key: 'DROPPED', at: iso(t0 + 2000) }, null], 'an asker bound reads none');
    assert.deepEqual(readMission('DROPPED', dir).droppedTakeovers.map(e => e.by), ['drop-b']);
  });

  await check('a join with takeover and now over a session whose process is gone but which runs on, resumed in another live process, binds at once while a plain takeover waits, and the resumed process reads replaced: its join a 409 ended and its bind a 409', () => {
    const dir = scratchHome('join-now-resumed');
    const t0 = Date.parse('2026-11-27T10:00:00Z');
    const start = '2026-11-27T09:00:00Z';
    const resumedStart = '2026-11-27T09:58:00Z';
    const takerStart = '2026-11-27T09:59:00Z';
    const listed = { at: t0, sessions: [{ id: 'cold-a', pid: 9402, procStart: resumedStart, since: t0 }] };
    joinMission('JOIN_NOW_RESUMED', { id: 'cold-a', pid: 9401, procStart: start }, { home: dir, now: t0 - 60_000, isAlive: () => true });
    const isAlive = pid => pid !== 9401;
    const taker = { id: 'typed-b', pid: 9403, procStart: takerStart };

    assert.equal(joinMission('JOIN_NOW_RESUMED', { ...taker, takeover: true }, { home: dir, now: t0, isAlive, listed }).status, 202, 'the resumed session holds the mission');
    const taken = joinMission('JOIN_NOW_RESUMED', { ...taker, takeover: true, now: true }, { home: dir, now: t0 + 1000, isAlive, listed });
    assert.deepEqual([taken.status, taken.session.id, taken.session.ended], [200, 'typed-b', { pid: 9402, procStart: resumedStart, id: 'cold-a' }],
      'the session ends as it runs now, in its resumed process');

    const resumed = { id: 'cold-a', pid: 9402, procStart: resumedStart };
    assert.throws(() => joinMission('JOIN_NOW_RESUMED', resumed, { home: dir, now: t0 + 2000, isAlive, listed }), e => e.status === 409 && e.answer.error === 'ended');
    assert.throws(() => bindSession('JOIN_NOW_RESUMED', resumed, { home: dir, now: t0 + 2000, isAlive, listed }), { status: 409 });
    assert.equal(readMission('JOIN_NOW_RESUMED', dir).session.id, 'typed-b');
  });

  await check('a join from the bound process under a new id (a /clear) rebinds the id; a launch\'s reservation is bound by the first join; a session gone with a takeover pending is replaced by the next join', () => {
    const dir = scratchHome('join-rules');
    const t0 = Date.parse('2026-10-30T09:00:00Z');
    const alive = new Set([5151, 5252]);
    const isAlive = pid => alive.has(pid);
    const start = '2026-10-30T08:59:00Z';

    launchMission('JOINED', { phase: 'direct', login: '/Users/pm/.claude-a' }, { home: dir, now: t0 });
    const reserved = joinMission('JOINED', { id: 'sess-a', pid: 5151, procStart: start }, { home: dir, now: t0 + 1000, isAlive });
    assert.equal(reserved.status, 200);
    assert.deepEqual([reserved.session.id, reserved.session.login, reserved.session.startedAt], ['sess-a', '/Users/pm/.claude-a', iso(t0)],
      'the reservation is bound in place, its launch\'s login and start kept');

    const cleared = joinMission('JOINED', { id: 'sess-a2', pid: 5151, procStart: start }, { home: dir, now: t0 + 2000, isAlive });
    assert.equal(cleared.status, 200);
    assert.deepEqual([cleared.session.id, cleared.session.startedAt], ['sess-a2', iso(t0)], 'the same process under a new id is the same session');
    assert.throws(() => joinMission('JOINED', { id: 'sess-x', pid: 5151, procStart: '2026-10-30T08:00:00Z' }, { home: dir, now: t0 + 3000, isAlive }),
      { status: 409 }, 'the same pid with another process start is another process');

    assert.equal(joinMission('JOINED', { id: 'sess-b', pid: 5252, procStart: start, takeover: true }, { home: dir, now: t0 + 4000, isAlive }).status, 202);
    alive.delete(5151);
    const c = joinMission('JOINED', { id: 'sess-c', pid: 5252, procStart: start }, { home: dir, now: t0 + 5000, isAlive });
    assert.deepEqual([c.status, c.session.id], [200, 'sess-c'], 'with the bound process gone, the next join binds');
    assert.equal(readMission('JOINED', dir).takeover, undefined, 'and the takeover is over');
  });

  await check('a leave with no takeover pending lets the mission go: session { ended, leftAt }, working moves to waiting, and the left session\'s heartbeat is refused while its join binds again', () => {
    const dir = scratchHome('leave');
    const t0 = Date.parse('2026-10-30T10:00:00Z');
    const isAlive = () => true;
    joinMission('LEFT', { id: 'sess-a', pid: 6161 }, { home: dir, now: t0, isAlive });
    assert.throws(() => leaveMission('LEFT', { id: 'sess-z', pid: 6262 }, { home: dir, now: t0 + 1000 }), { status: 409, message: 'not bound' });
    assert.deepEqual(leaveMission('LEFT', { id: 'sess-a' }, { home: dir, now: t0 + 2000 }), { left: true, session: null });
    const m = readMission('LEFT', dir);
    assert.deepEqual(m.session, { ended: { pid: 6161, id: 'sess-a' }, leftAt: iso(t0 + 2000) });
    assert.equal(m.state, 'waiting');
    assert.throws(() => bindSession('LEFT', { id: 'sess-a', pid: 6161 }, { home: dir, now: t0 + 3000, isAlive }), { status: 409 },
      'a hook of the session that left cannot bind it back');
    assert.equal(joinMission('LEFT', { id: 'sess-a', pid: 6161 }, { home: dir, now: t0 + 4000, isAlive }).status, 200, '/mission run again joins');
    assert.equal(readMission('LEFT', dir).state, 'working');
  });

  await check('a heartbeat with typed: true records when the PM typed in the session', () => {
    const dir = scratchHome('typed');
    const t0 = Date.parse('2026-10-30T11:00:00Z');
    joinMission('TYPED', { id: 'sess-a', pid: 7171 }, { home: dir, now: t0, isAlive: () => true });
    const beat = bindSession('TYPED', { id: 'sess-a', pid: 7171 }, { home: dir, now: t0 + 1000, isAlive: () => true });
    assert.equal(beat.session.typedAt, undefined);
    const typed = bindSession('TYPED', { id: 'sess-a', pid: 7171, typed: true }, { home: dir, now: t0 + 2000, isAlive: () => true });
    assert.deepEqual([typed.session.typedAt, typed.session.seenAt], [iso(t0 + 2000), iso(t0 + 2000)]);
  });

  await check('a heartbeat-only beat (beat: true) is the bound session\'s alone: one that left, a bare reservation and another session are a 409 not bound that writes nothing', () => {
    const dir = scratchHome('beat-only');
    const t0 = Date.parse('2026-10-30T11:30:00Z');
    const isAlive = () => true;
    const start = '2026-10-30T11:00:00Z';
    joinMission('BEATEN', { id: 'sess-a', pid: 7272, procStart: start }, { home: dir, now: t0, isAlive });
    const beat = bindSession('BEATEN', { id: 'sess-a', pid: 7272, procStart: start, beat: true }, { home: dir, now: t0 + 1000, isAlive });
    assert.equal(beat.session.seenAt, iso(t0 + 1000), 'the bound session beats');
    assert.throws(() => bindSession('BEATEN', { id: 'sess-b', pid: 7373, procStart: start, beat: true }, { home: dir, now: t0 + 2000, isAlive }),
      { status: 409, message: 'not bound' }, 'another session beats nothing');
    leaveMission('BEATEN', { id: 'sess-a' }, { home: dir, now: t0 + 3000 });
    const left = readMission('BEATEN', dir);
    assert.throws(() => bindSession('BEATEN', { id: 'sess-c', pid: 7474, procStart: start, beat: true }, { home: dir, now: t0 + 4000, isAlive }),
      { status: 409, message: 'not bound' }, 'a session that never joined is not bound by its beat');
    assert.deepEqual(readMission('BEATEN', dir), left, 'a refused beat writes nothing');

    launchMission('RESERVED_BEAT', { phase: 'direct' }, { home: dir, now: t0 });
    assert.throws(() => bindSession('RESERVED_BEAT', { id: 'sess-d', pid: 7575, procStart: start, beat: true }, { home: dir, now: t0 + 1000, isAlive }),
      { status: 409, message: 'not bound' }, 'a launch\'s bare reservation binds no beat');
    assert.equal(readMission('RESERVED_BEAT', dir).session.id, undefined);
  });

  await check('a bind or beat from the bound id carrying a process start fills the start of a record bound without one, so its process names it after', () => {
    const dir = scratchHome('fill-start');
    const t0 = Date.parse('2026-10-30T11:35:00Z');
    const start = '2026-10-30T11:00:00Z';
    const isAlive = () => true;
    for (const [key, beat] of [['FILLED_BY_BIND', false], ['FILLED_BY_BEAT', true]]) {
      joinMission(key, { id: `sess-${key}`, pid: 7313 }, { home: dir, now: t0, isAlive });
      assert.equal(bindingFor([readMission(key, dir)], { pid: 7313, procStart: start }).key, null, `${key}: a pid alone names no one`);
      const filled = bindSession(key, { id: `sess-${key}`, pid: 7313, procStart: start, ...(beat ? { beat } : {}) }, { home: dir, now: t0 + 1000, isAlive });
      assert.equal(filled.session.procStart, start, key);
      assert.equal(bindingFor([readMission(key, dir)], { pid: 7313, procStart: start }).key, key, `${key}: its process names it`);
    }
  });

  await check('the bound id resumed in a new process once the bound one is gone binds and beats as the bound session, taking the new process; while the bound one lives it is a 409 live', () => {
    const dir = scratchHome('resume-bind');
    const t0 = Date.parse('2026-10-30T11:45:00Z');
    const start = '2026-10-30T11:00:00Z';
    const resumedStart = '2026-10-30T11:44:00Z';
    const listed = { at: t0 + 1000, sessions: [{ id: 'sess-a', pid: 7402, procStart: resumedStart, since: t0 + 1000 }] };
    joinMission('RESUMED_BIND', { id: 'sess-a', pid: 7401, procStart: start }, { home: dir, now: t0, isAlive: () => true });
    assert.throws(() => bindSession('RESUMED_BIND', { id: 'sess-a', pid: 7402, procStart: resumedStart }, { home: dir, now: t0 + 1000, isAlive: () => true, listed }),
      { status: 409, message: 'live' }, 'a second process under the id while the bound one runs');
    const oldGone = pid => pid !== 7401;
    for (const [label, beat] of [['its bind', false], ['its beat', true]]) {
      const bound = bindSession('RESUMED_BIND', { id: 'sess-a', pid: 7402, procStart: resumedStart, ...(beat ? { beat } : {}) }, { home: dir, now: t0 + 2000, isAlive: oldGone, listed });
      assert.deepEqual([bound.session.pid, bound.session.procStart, bound.session.startedAt, bound.session.seenAt], [7402, resumedStart, iso(t0), iso(t0 + 2000)], label);
    }
    assert.equal(missionView(readMission('RESUMED_BIND', dir), { home: dir, now: t0 + 3000, isAlive: oldGone, listed }).rejoin, null, 'bound to its new process, it needs no rejoin');
  });

  await check('pidAlive reads a pid running under another process start as gone', async () => {
    const gone = await deadPid();
    assert.deepEqual([pidAlive(process.pid), pidAlive(process.pid, processStartUtc(process.pid)), pidAlive(process.pid, '2001-01-01T00:00:00Z'), pidAlive(gone)],
      [true, true, false, false]);
  });

  await check('a session that left is not carried as ended by the session bound after it, so it stays a tab', () => {
    const dir = scratchHome('left-not-ended');
    const t0 = Date.parse('2026-10-30T11:40:00Z');
    const isAlive = () => true;
    joinMission('LEFT_THEN_BOUND', { id: 'sess-a', pid: 7676 }, { home: dir, now: t0, isAlive });
    leaveMission('LEFT_THEN_BOUND', { id: 'sess-a' }, { home: dir, now: t0 + 1000 });
    const bound = bindSession('LEFT_THEN_BOUND', { id: 'sess-b', pid: 7777 }, { home: dir, now: t0 + 2000, isAlive });
    assert.deepEqual([bound.session.id, bound.session.ended], ['sess-b', undefined]);
  });

  for (const [i, went] of ['left it too', 'went, its process gone'].entries()) {
    const answered = i === 0 ? 'both as leavers, the earlier first' : 'the leaver, and the session that went as ended';
    await check(`the record names each session that left until a join was handed its rounds: a session bound by its heartbeat that never joined carries the leaver before it, and once it ${went}, the join after is answered ${answered}; that join's hand-over made, the record names none, and the session that joined gives alone once it has left`, () => {
      const key = `LEFT_CARRIED_${i}`;
      const dir = scratchHome(`left-carried-${i}`);
      const t0 = Date.parse('2026-11-16T09:00:00Z');
      const alive = new Set([8181, 8282, 8383, 8484]);
      const isAlive = pid => alive.has(pid);
      const [a, b, c] = [{ pid: 8181, id: 'sess-a' }, { pid: 8282, id: 'sess-b' }, { pid: 8383, id: 'sess-c' }];
      joinMission(key, a, { home: dir, now: t0, isAlive });
      leaveMission(key, { id: 'sess-a' }, { home: dir, now: t0 + 1000 });
      assert.deepEqual(bindSession(key, b, { home: dir, now: t0 + 2000, isAlive }).session.left, [a]);
      if (i === 0) {
        leaveMission(key, { id: 'sess-b' }, { home: dir, now: t0 + 3000 });
        assert.deepEqual(readMission(key, dir).session, { ended: b, leftAt: iso(t0 + 3000), left: [a] });
      } else alive.delete(8282);

      const joined = joinMission(key, c, { home: dir, now: t0 + 4000, isAlive });
      const leavers = i === 0 ? [a, b] : [a];
      assert.deepEqual([joined.status, joined.leavers, joined.session.ended, joined.session.left], [200, leavers, i === 0 ? undefined : b, undefined]);
      assert.deepEqual(readMission(key, dir).session.left, leavers, 'named until the hand-over was made');
      leaverHandedOver(key, { home: dir });
      assert.equal(readMission(key, dir).session.left, undefined);
      leaveMission(key, { id: 'sess-c' }, { home: dir, now: t0 + 5000 });
      const last = joinMission(key, { pid: 8484, id: 'sess-d' }, { home: dir, now: t0 + 6000, isAlive });
      assert.deepEqual([last.status, last.leavers], [200, [c]]);
    });
  }

  await check('a join by the session a launch replaced is a 409 ended, under its id or its process after a /clear, and the successor binds', () => {
    const dir = scratchHome('ended-join');
    const t0 = Date.parse('2026-10-30T11:50:00Z');
    const isAlive = () => true;
    const start = '2026-10-30T11:00:00Z';
    joinMission('REPLACED', { id: 'grill-a', pid: 7878, procStart: start }, { home: dir, now: t0, isAlive });
    upsertMission('REPLACED', { fire: { by: 'round' } }, { home: dir, now: t0 + 1000 });
    assert.deepEqual(launchMission('REPLACED', { phase: 'direct' }, { home: dir, now: t0 + 2000, isAlive }), { launch: true });
    for (const ref of [{ id: 'grill-a', pid: 7878, procStart: start }, { id: 'grill-a2', pid: 7878, procStart: start }]) {
      assert.throws(() => joinMission('REPLACED', ref, { home: dir, now: t0 + 3000, isAlive }),
        e => e.status === 409 && e.answer.error === 'ended', `${ref.id} is the session the launch replaced`);
    }
    // Past the reservation's grace, the join would bind fresh: still refused.
    assert.throws(() => joinMission('REPLACED', { id: 'grill-a' }, { home: dir, now: t0 + 2000 + UNBOUND_GRACE_MS + 1000, isAlive }),
      e => e.status === 409 && e.answer.error === 'ended');
    const next = joinMission('REPLACED', { id: 'direct-b', pid: 7979, procStart: start }, { home: dir, now: t0 + 4000, isAlive });
    assert.deepEqual([next.status, next.session.id], [200, 'direct-b'], 'the successor binds the reservation');
  });

  await check('the session a launch replaced, resumed under its id in a new process once its old one is gone, joins the launch and beats; its old process, or a new one while the old lives, stays a 409 ended', () => {
    const dir = scratchHome('resume-join');
    const t0 = Date.parse('2026-10-30T12:00:00Z');
    const start = '2026-10-30T11:00:00Z';
    const newStart = '2026-10-30T12:00:01Z';
    const ended = e => e.status === 409 && e.answer.error === 'ended';
    // The old pid alive again under another start: the OS reused it, so the old process is gone.
    const oldPidReused = (pid, procStart) => pid !== 7101 || procStart !== start;
    for (const [label, key, resumedPid, resumedStart, aliveAfter] of [
      ['another pid', 'RESUME_NEW_PID', 7102, newStart, pid => pid !== 7101],
      ['the same pid, reused under another start', 'RESUME_REUSED_PID', 7101, newStart, () => true],
      ['another pid, the old pid reused by a process started later', 'RESUME_OLD_PID_REUSED', 7103, newStart, oldPidReused],
    ]) {
      const id = `sess-${key}`;
      joinMission(key, { id, pid: 7101, procStart: start }, { home: dir, now: t0, isAlive: () => true });
      assert.deepEqual(launchMission(key, { phase: 'direct' }, { home: dir, now: t0 + 1000, isAlive: pid => pid !== 7101 }), { launch: true });
      assert.throws(() => joinMission(key, { id, pid: 7101, procStart: start }, { home: dir, now: t0 + 2000, isAlive: () => true }), ended,
        `${label}: the old process itself`);
      if (resumedPid !== 7101) {
        assert.throws(() => joinMission(key, { id, pid: resumedPid, procStart: resumedStart }, { home: dir, now: t0 + 2000, isAlive: () => true }), ended,
          `${label}: a new process while the old one still runs`);
      }
      const isAlive = aliveAfter;
      const joined = joinMission(key, { id, pid: resumedPid, procStart: resumedStart }, { home: dir, now: t0 + 3000, isAlive });
      assert.deepEqual([joined.status, joined.session.pid, joined.session.ended], [200, resumedPid, undefined], `${label}: the resume binds and drops ended`);
      const beat = bindSession(key, { id, pid: resumedPid, procStart: resumedStart, beat: true }, { home: dir, now: t0 + 4000, isAlive });
      assert.equal(beat.session.seenAt, iso(t0 + 4000), `${label}: its beat lands`);
    }
  });

  await check('a join by a session bound to another mission is a 409 bound elsewhere naming it; once it leaves that one, it binds', () => {
    const dir = scratchHome('bound-elsewhere');
    const t0 = Date.parse('2026-10-30T12:00:00Z');
    const isAlive = () => true;
    joinMission('FIRST_HELD', { id: 'sess-a', pid: 8080 }, { home: dir, now: t0, isAlive });
    assert.throws(() => joinMission('SECOND_WANTED', { id: 'sess-a', pid: 8080 }, { home: dir, now: t0 + 1000, isAlive }),
      e => e.status === 409 && e.answer.error === 'bound elsewhere' && e.answer.mission === 'FIRST_HELD');
    assert.throws(() => joinMission('SECOND_WANTED', { id: 'sess-a', takeover: true }, { home: dir, now: t0 + 1000, isAlive }),
      e => e.status === 409 && e.answer.mission === 'FIRST_HELD', 'a takeover asked from another mission too');
    assert.equal(readMission('SECOND_WANTED', dir), null, 'the refused join writes nothing');
    leaveMission('FIRST_HELD', { id: 'sess-a' }, { home: dir, now: t0 + 2000 });
    assert.equal(joinMission('SECOND_WANTED', { id: 'sess-a', pid: 8080 }, { home: dir, now: t0 + 3000, isAlive }).status, 200);
    assert.equal(bindingFor([readMission('FIRST_HELD', dir), readMission('SECOND_WANTED', dir)], { id: 'sess-a' }).key, 'SECOND_WANTED');

    // Still bound to its released mission, the session joins another, then rejoins the released one.
    joinMission('RELEASED_FIRST', { id: 'sess-r', pid: 8282 }, { home: dir, now: t0, isAlive });
    upsertMission('RELEASED_FIRST', { state: 'released' }, { home: dir, now: t0 + 1000 });
    assert.equal(joinMission('JOINED_AFTER', { id: 'sess-r', pid: 8282 }, { home: dir, now: t0 + 2000, isAlive }).status, 200);
    assert.throws(() => joinMission('RELEASED_FIRST', { id: 'sess-r', pid: 8282 }, { home: dir, now: t0 + 3000, isAlive }),
      e => e.status === 409 && e.answer.error === 'bound elsewhere' && e.answer.mission === 'JOINED_AFTER', 'its released mission\'s rejoin too');
    assert.equal(readMission('RELEASED_FIRST', dir).state, 'released', 'and the released mission stays released');
  });

  await check('the bound session joining its released or parked mission again moves it to working, and its binding names the mission', () => {
    const dir = scratchHome('rejoin-released');
    const t0 = Date.parse('2026-10-30T12:10:00Z');
    const isAlive = () => true;
    for (const [key, stored, boundWhile] of [['RELEASED_AGAIN', 'released', null], ['PARKED_AGAIN', 'parked', 'PARKED_AGAIN']]) {
      joinMission(key, { id: 'sess-a', pid: 8181 }, { home: dir, now: t0, isAlive });
      upsertMission(key, { state: stored }, { home: dir, now: t0 + 1000 });
      assert.equal(bindingFor([readMission(key, dir)], { id: 'sess-a' }).key, boundWhile, stored);
      const again = joinMission(key, { id: 'sess-a', pid: 8181, phase: 'landing' }, { home: dir, now: t0 + 2000, isAlive });
      assert.equal(again.bound, true);
      const m = readMission(key, dir);
      assert.deepEqual([m.phase, m.state, m.releasedAt], ['landing', 'working', undefined], stored);
      assert.equal(bindingFor([m], { id: 'sess-a' }).key, key);
      upsertMission(key, { state: 'released' }, { home: dir, now: t0 + 3000 });
    }
  });

  await check('a binding names a reopened round it recorded while the round waits, and no longer once it is sent or closed by number', () => {
    const dir = scratchHome('binding-reopened');
    const now = Date.now();
    for (const [status, extra] of [['sent', { sentAt: iso(now) }], ['abandoned', { declined: true }]]) {
      const link = seedBoard(dir, `b_bound${status}`, now, [{ reopenedAt: iso(now), awaited: true, awaitDeadline: iso(now + minutes(40)) }]);
      const reopened = [{ board: link.id, round: 1, awaitDeadline: iso(now + minutes(40)) }];
      seed(dir, `BOUND_${status.toUpperCase()}`, { boards: [link], session: { id: `sess-${status}`, pid: 6100, startedAt: iso(now), seenAt: iso(now), reopened } });
      const bound = () => createBindingIndex({ home: dir }).binding({ id: `sess-${status}` }).reopened;
      assert.deepEqual(bound(), reopened, `${status}: while it waits`);
      const board = readBoard(link.id, dir);
      Object.assign(board.rounds[0], { status, awaited: false, ...extra });
      writeBoard(board, dir);
      assert.deepEqual(bound(), [], status);
    }
  });

  await check('a mission whose session\'s newest round waits on the PM is alive but not working, so it holds no working slot', () => {
    const dir = scratchHome('waiting-on-pm');
    const now = Date.now();
    const alive = () => true;
    for (let i = 0; i < MAX_WORKING - 1; i++) {
      seed(dir, `W${i}`, { session: { pid: 1000 + i, startedAt: iso(now), seenAt: iso(now) } });
    }
    // Stored working, but its board holds an unanswered question: it reads needs-you.
    const link = seedBoard(dir, 'b_waitingonpm', now, [{ awaited: true, awaitDeadline: iso(now + minutes(40)) }]);
    seed(dir, 'ASKING', { boards: [link], session: { pid: 3000, startedAt: iso(now), seenAt: iso(now) } });
    seed(dir, 'PARKED', { state: 'waiting', session: { pid: 3001, startedAt: iso(now), seenAt: iso(now) } });
    const overview = missionsOverview({ home: dir, now, isAlive: alive });
    assert.equal(overview.missions.find(m => m.key === 'ASKING').view, 'needs-you');
    assert.equal(overview.missions.find(m => m.key === 'ASKING').asking, true);
    assert.deepEqual(overview.live, { working: MAX_WORKING - 1, alive: MAX_WORKING + 1 });
    assert.deepEqual(launchMission('NEXT', { phase: 'direct' }, { home: dir, now, isAlive: alive }), { launch: true },
      'seven working and two waiting on the PM leave a working slot');
  });

  await check('a session working on while a round a hand-over reopened is owed holds its working slot, though its mission reads needs you, the round behind a later one of its own or still its newest, the card opening it, and drawing the card\'s Fire only as its session\'s newest: a launch queues at the cap (ADR 155)', () => {
    const now = Date.now();
    const alive = () => true;
    const reopened = { reopenedAt: iso(now), awaited: true, awaitDeadline: iso(now + minutes(40)) };
    for (const [label, rounds, fires] of [
      ['behind-a-later-round', [reopened, {}], []],
      ['no-later-round', [reopened], [1]],
    ]) {
      const dir = scratchHome(`reopened-${label}`);
      for (let i = 0; i < MAX_WORKING - 1; i++) {
        seed(dir, `W${i}`, { session: { pid: 1000 + i, startedAt: iso(now), seenAt: iso(now) } });
      }
      const link = seedBoard(dir, `b_reopened${rounds.length}`, now, rounds);
      seed(dir, 'WORKS_ON', { boards: [link], session: { pid: 3000, startedAt: iso(now), seenAt: iso(now) } });
      const overview = missionsOverview({ home: dir, now, isAlive: alive });
      const worksOn = overview.missions.find(m => m.key === 'WORKS_ON');
      assert.deepEqual([worksOn.view, worksOn.waiting, worksOn.actions.map(a => [a.kind, a.round])], ['needs-you', { board: link.id, round: 1, postedAt: link.at }, fires.map(n => ['fire', n])], label);
      assert.equal(worksOn.asking, false, label);
      assert.deepEqual([overview.live, overview.slotFree], [{ working: MAX_WORKING, alive: MAX_WORKING }, false], label);
      assert.deepEqual(launchMission('NEXT', { phase: 'direct' }, { home: dir, now, isAlive: alive }), { queued: true }, label);
    }
  });

  await check('a session\'s own newest round asking frees its working slot though another session\'s reopened round is newer on the board: each session\'s newest round is read, and the card opens the newer, reopened round', () => {
    const dir = scratchHome('reopened-and-fresh');
    const now = Date.now();
    const alive = () => true;
    const own = { pid: 3000, startedAt: iso(now), seenAt: iso(now) };
    const link = seedBoard(dir, 'b_reopenedfresh', now, [
      { session: { pid: 3000, procStart: null, id: 'own' }, awaited: true, awaitDeadline: iso(now + minutes(40)) },
      { session: { pid: 4000, procStart: null, id: 'other' }, reopenedAt: iso(now), awaited: true, awaitDeadline: iso(now + minutes(40)) },
    ]);
    seed(dir, 'ASKS_TOO', { boards: [link], session: own });
    const overview = missionsOverview({ home: dir, now, isAlive: alive });
    const v = overview.missions.find(m => m.key === 'ASKS_TOO');
    assert.deepEqual([v.view, v.asking, v.waiting], ['needs-you', true, { board: link.id, round: 2, postedAt: link.at }]);
    assert.deepEqual(overview.live, { working: 0, alive: 1 });
  });

  await check('a mission linking two boards that both wait on the PM opens the round posted later, whichever board it is on', () => {
    const dir = scratchHome('waiting-across-boards');
    const now = Date.now();
    const early = seedBoard(dir, 'b_postedearly', now - minutes(10), [{}]);
    const late = seedBoard(dir, 'b_postedlate', now, [{}]);
    seed(dir, 'TWO_BOARDS', { boards: [early, late], session: { pid: 3000, startedAt: iso(now), seenAt: iso(now) } });
    const v = missionsOverview({ home: dir, now, isAlive: () => true }).missions.find(m => m.key === 'TWO_BOARDS');
    assert.deepEqual([v.view, v.waiting], ['needs-you', { board: late.id, round: 1, postedAt: late.at }]);
  });

  await check('every Merge or Fire button on a mission\'s view carries its own round\'s posting time, on a board whose round is not the one the card opens too', () => {
    const dir = scratchHome('actions-posted-at');
    const now = Date.now();
    const actionBoard = (boardId, at, action) => {
      const link = seedBoard(dir, boardId, at, [{}]);
      const file = path.join(dir, 'boards', `${boardId}.json`);
      const board = JSON.parse(readFileSync(file, 'utf8'));
      board.blocks[0].action = action;
      writeFileSync(file, JSON.stringify(board));
      return link;
    };
    const merge = actionBoard('b_mergeearly', now - minutes(20), 'merge');
    const fire = actionBoard('b_fireearly', now - minutes(10), 'fire');
    const waiting = actionBoard('b_waitinglate', now, 'merge');
    seed(dir, 'POSTED_AT', { boards: [merge, fire, waiting], session: { pid: 3000, startedAt: iso(now), seenAt: iso(now) } });
    const v = missionsOverview({ home: dir, now, isAlive: () => true }).missions.find(m => m.key === 'POSTED_AT');
    assert.deepEqual(v.waiting, { board: waiting.id, round: 1, postedAt: waiting.at });
    assert.deepEqual(v.actions.map(a => [a.kind, a.board, a.postedAt]), [
      ['merge', merge.id, merge.at],
      ['fire', fire.id, fire.at],
      ['merge', waiting.id, waiting.at],
    ]);
  });

  await check('the card\'s Fire comes only from the newest round of each session on a board, and needs you from that round or a reopened one (held in check-mission-board.mjs): an older page left asking, never reopened, holds neither, and one session is one poster by its id or its process start to the second', () => {
    const dir = scratchHome('newest-page');
    const now = Date.now();
    const fireQ = (id, round) => ({ id, kind: 'question', round, prompt: 'Fire?', widget: 'single', action: 'fire', options: [{ label: 'Fire /direct' }, { label: 'Not yet' }] });
    const roundOf = (n, status, session) => ({ n, postedAt: iso(now), status, sentAt: status === 'sent' ? iso(now) : null, title: `p${n}`, ...(session ? { session } : {}) });
    const at = (pid, procStart, id = null) => ({ pid, procStart, id });
    for (const [key, statuses, view, actionRounds, sessions = []] of [
      ['OLDER_ASKS', ['open', 'sent'], 'working', []],
      ['NEWEST_ASKS', ['sent', 'open'], 'needs-you', [2]],
      ['BOTH_ASK', ['open', 'open'], 'needs-you', [2]],
      ['START_IN_MS', ['open', 'sent'], 'working', [], [at(100, '2026-11-11T08:00:15Z'), at(100, '2026-11-11T08:00:15.400Z')]],
      ['RESUMED_ID', ['open', 'sent'], 'working', [], [at(100, '2026-11-11T08:00:15Z', 'same'), at(200, '2026-11-11T09:30:00Z', 'same')]],
      ['TWO_SESSIONS', ['open', 'sent'], 'needs-you', [1], [at(100, '2026-11-11T08:00:15Z', 'one'), at(200, '2026-11-11T08:00:15Z', 'two')]],
      ['LISTED_THEN_RESUMED', ['sent', 'open', 'sent'], 'working', [], [at(100, '2026-11-11T08:00:15Z'), at(100, '2026-11-11T08:00:15Z', 'same'), at(200, '2026-11-11T09:30:00Z', 'same')]],
    ]) {
      const boardId = `b_${key.toLowerCase()}`;
      mkdirSync(path.join(dir, 'boards'), { recursive: true });
      writeFileSync(path.join(dir, 'boards', `${boardId}.json`), JSON.stringify({
        id: boardId, thread: 't', title: 'q', cwd: null, createdAt: iso(now), updatedAt: iso(now), state: 'open',
        rounds: statuses.map((status, i) => roundOf(i + 1, status, sessions[i])),
        blocks: statuses.map((_, i) => fireQ(`q${i + 1}`, i + 1)),
        answers: {}, comments: [],
      }));
      seed(dir, key, { boards: [{ id: boardId, url: 'http://x/b/' + boardId, at: iso(now) }] });
      const v = missionsOverview({ home: dir, now }).missions.find(m => m.key === key);
      assert.equal(v.view, view, `${key}: rounds ${statuses.join(', ')}`);
      assert.deepEqual(v.actions.map(a => [a.round, a.question]), actionRounds.map(n => [n, `q${n}`]), `${key}: the card's buttons`);
    }
  });

  // --- the view -------------------------------------------------------------------

  await check(`the overview cache answers from one read for ${MISSIONS_CACHE_MS / 1000} s, and a write to the missions store is read at once`, () => {
    const dir = scratchHome('cache');
    const t0 = Date.parse('2026-10-28T12:00:00Z');
    seed(dir, 'SILENT', { now: t0, session: { pid: process.pid, id: 's', startedAt: iso(t0 - minutes(60)), seenAt: iso(t0 - STALL_SILENCE_MS + 1000) } });
    const clock = { t: t0 };
    const cache = createMissionsCache({ home: dir, now: () => clock.t });
    const viewOf = (key, overview = cache.overview()) => overview.missions.find(m => m.key === key)?.view;
    assert.equal(viewOf('SILENT'), 'working');
    clock.t = t0 + 2000;
    assert.equal(viewOf('SILENT', missionsOverview({ home: dir, now: clock.t })), 'stalled', 'a fresh read at this instant says stalled');
    assert.equal(viewOf('SILENT'), 'working', 'inside the bound, the first read answers');
    clock.t = t0 + MISSIONS_CACHE_MS;
    assert.equal(viewOf('SILENT'), 'stalled', 'past the bound, a fresh read');
    upsertMission('WRITTEN', { title: 'Written' }, { home: dir, now: clock.t });
    clock.t += 1;
    assert.equal(viewOf('WRITTEN'), 'waiting', 'a record written inside the bound is read');
  });

  await check('the plain answer and the one with steps on one print are worked out by one overview: each view the same, the plain one without steps', () => {
    const dir = scratchHome('cache-steps');
    const t0 = Date.parse('2026-10-28T12:00:00Z');
    seed(dir, 'STEPPED', { now: t0, steps: [{ id: 'a', label: 'A', kind: 'check', holder: 'agent', state: 'done', doneAt: iso(t0) }, { id: 'b', label: 'B', kind: 'check', holder: 'agent', state: 'to-come' }] });
    seed(dir, 'PLAIN', { now: t0 });
    const sessions = createSessionList();
    let overviews = 0;
    const counted = { entries: () => sessions.entries(), listed: () => { overviews += 1; return sessions.listed(); }, get version() { return sessions.version; } };
    try {
      const cache = createMissionsCache({ home: dir, now: () => t0, sessions: counted });
      const full = cache.overview({ steps: true });
      const plain = cache.overview();
      assert.equal(overviews, 1);
      assert.deepEqual(plain, { ...full, missions: full.missions.map(({ steps: _steps, ...v }) => v) });
      assert.deepEqual(full.missions.map(v => [v.key, v.steps.length]).sort(), [['PLAIN', 0], ['STEPPED', 2]], 'setup: the full answer carries the steps');
      assert.equal(plain.missions.some(v => 'steps' in v), false);
    } finally {
      sessions.close();
    }
  });

  await check(`past the ${MISSIONS_CACHE_MS / 1000} s bound, the overview re-reads only the board file and the mission record that changed`, () => {
    const dir = scratchHome('cache-changed');
    const t0 = Date.parse('2026-10-28T12:00:00Z');
    const clock = { t: t0 };
    const keys = ['ONE', 'TWO', 'THREE'];
    for (const key of keys) seed(dir, key, { now: t0, boards: [seedBoard(dir, `b_${key.toLowerCase()}`, t0, [{}])] });
    const cache = createMissionsCache({ home: dir, now: () => clock.t });
    const viewOf = key => cache.overview().missions.find(m => m.key === key);
    assert.deepEqual(keys.map(k => viewOf(k).view), ['needs-you', 'needs-you', 'needs-you'], 'setup: each mission waits on its board');

    // One board answered and one record renamed, every other file made unreadable: a read
    // of any of them warns, so the warnings count the files parsed beside the changed two.
    seedBoard(dir, 'b_one', t0, [{ status: 'sent', sentAt: iso(t0 + 1000) }]);
    seed(dir, 'TWO', { now: t0, title: 'Renamed', boards: [{ id: 'b_two', url: 'http://x/b/b_two', at: iso(t0) }] });
    const others = [['boards', 'b_two.json'], ['boards', 'b_three.json'], ['missions', 'ONE.json'], ['missions', 'THREE.json']]
      .map(([sub, f]) => path.join(dir, sub, f));
    const unreadable = typeof process.getuid !== 'function' || process.getuid() !== 0;
    const warnings = [];
    const warn = console.warn;
    console.warn = (...args) => warnings.push(args.join(' '));
    try {
      if (unreadable) for (const f of others) chmodSync(f, 0o000);
      clock.t = t0 + MISSIONS_CACHE_MS;
      assert.equal(viewOf('ONE').view, 'working', 'the changed board is read: its round no longer waits');
      assert.equal(viewOf('TWO').title, 'Renamed', 'the changed record is read');
      assert.equal(viewOf('THREE').view, 'needs-you', 'an unchanged mission reads as before');
    } finally {
      console.warn = warn;
      if (unreadable) for (const f of others) chmodSync(f, 0o644);
    }
    assert.deepEqual(warnings.filter(w => w.includes('skipping unreadable')), [], 'no other board file or mission record is read');
  });

  await check('a mission record the store cannot open is listed again once it opens, its stamp unchanged', () => {
    if (typeof process.getuid === 'function' && process.getuid() === 0) return;
    const dir = scratchHome('record-shut');
    seed(dir, 'SHUT', {});
    const file = path.join(dir, 'missions', 'SHUT.json');
    const stampOf = () => { const st = statSync(file); return `${st.size}:${st.mtimeMs}:${st.ino}`; };
    const stamp = stampOf();
    const warnings = [];
    const warn = console.warn;
    console.warn = (...args) => warnings.push(args.join(' '));
    try {
      chmodSync(file, 0o000);
      assert.deepEqual(listMissions(dir).map(m => m.key), [], 'setup: a record the store cannot open is not listed');
    } finally {
      console.warn = warn;
      chmodSync(file, 0o644);
    }
    assert.equal(warnings.filter(w => w.includes('missions/SHUT.json')).length, 1, `setup: the read failed on it: ${JSON.stringify(warnings)}`);
    assert.equal(stampOf(), stamp, 'setup: the stamp did not move');
    assert.deepEqual(listMissions(dir).map(m => m.key), ['SHUT'], 'listed again once it opens');
  });

  await check('with sessions listed, the overview counts each tab in its column and never in the caps; a tab\'s rounds follow board writes and removals, a board file is read again only once it moved, and an unreadable one warns once', () => {
    const dir = scratchHome('cache-tabs');
    const start = '2026-10-29T11:00:00Z';
    const tab = (id, pid, status) => ({ id, pid, procStart: start, kind: 'interactive', jobId: null, cwd: '/Users/pm/work/repo', login: null, name: null, status, reason: null });
    const sessions = createSessionList();
    const warnings = [];
    const warn = console.warn;
    console.warn = (...args) => warnings.push(args.join(' '));
    try {
      sessions.replace({
        intervalMs: 60_000,
        sessions: [tab('asks', 7001, 'idle'), tab('busy-1', 7002, 'busy'), tab('busy-2', 7003, 'busy'), tab('busy-3', 7004, 'busy'), tab('idle', 7005, 'idle')],
      });
      const asking = createBoard({ title: 'a tab asks', blocks: [{ kind: 'question', prompt: 'Go?', widget: 'single', options: [{ label: 'Yes' }] }] });
      asking.session = { pid: 7001, procStart: start, id: 'asks' };
      writeBoard(asking, dir);
      writeFileSync(path.join(dir, 'boards', 'broken.json'), '{');
      const clock = { t: Date.parse('2026-10-29T12:00:00Z') };
      const cache = createMissionsCache({ home: dir, now: () => clock.t, sessions });
      const stateOf = (overview, id) => overview.tabs.find(t => t.id === id).state;

      const first = cache.overview();
      assert.deepEqual(first.counts, { needsYou: 1, working: 3, waiting: 1, stalled: 0, released: 0, queued: 0, parked: 0 });
      assert.deepEqual(first.live, { working: 0, alive: 0 }, 'the launch caps count no tab');
      assert.deepEqual(first.tabs.find(t => t.id === 'asks').rounds, [{ board: asking.id, round: 1 }]);

      // A board that has not moved is not read again: one this process can no longer open
      // keeps its round when another board's write sends the next call to the store.
      const boardFile = path.join(dir, 'boards', `${asking.id}.json`);
      const unreadable = typeof process.getuid !== 'function' || process.getuid() !== 0;
      if (unreadable) chmodSync(boardFile, 0o000);
      writeBoard(createBoard({ title: 'another', blocks: [{ kind: 'markdown', text: 'x' }] }), dir);
      clock.t += 1;
      try {
        assert.equal(stateOf(cache.overview({ all: true }), 'asks'), 'needs-you');
      } finally {
        if (unreadable) chmodSync(boardFile, 0o644);
      }
      sessions.replace({ intervalMs: 60_000, sessions: [tab('asks', 7001, 'idle')] });
      clock.t += 1;
      assert.equal(stateOf(cache.overview(), 'asks'), 'needs-you');

      rmSync(boardFile);
      clock.t += 1;
      const after = cache.overview();
      assert.equal(stateOf(after, 'asks'), 'waiting', 'a removed board takes its round with it');
      assert.equal(after.counts.needsYou, 0);
      assert.equal(warnings.filter(w => w.includes('broken.json')).length, 1, `warned once: ${JSON.stringify(warnings)}`);
    } finally {
      console.warn = warn;
      sessions.close();
    }
  });

  await check('the overview reads an ended tab on its own clock: ended while its last activity is under 24 hours old, gone once the clock passes it', () => {
    const dir = scratchHome('cache-ended');
    const clock = { t: Date.parse('2026-10-29T12:00:00Z') };
    const sessions = createSessionList();
    try {
      sessions.replace({ intervalMs: 60_000, sessions: [{ id: 'f0000001-ended', pid: null, procStart: null, kind: 'bg', jobId: 'f0000001', cwd: '/Users/pm/work/repo',
        login: null, name: null, status: 'blocked', reason: 'done', lastActiveAt: new Date(clock.t - 3600_000).toISOString() }] });
      const cache = createMissionsCache({ home: dir, now: () => clock.t, sessions });
      assert.deepEqual(cache.overview().tabs.map(t => [t.id, t.state]), [['f0000001-ended', 'ended']]);
      clock.t += ENDED_TAB_MS;
      assert.deepEqual(cache.overview().tabs, []);
    } finally {
      sessions.close();
    }
  });

  await check('a mission shows stalled when its session\'s process is gone', async () => {
    const gonePid = await deadPid();
    await post('/api/mission/DEAD_PID/launch', { phase: 'direct' });
    // Bound while the stand-in is alive, then gone.
    const session = liveProcess();
    await post('/api/mission/DEAD_PID/session', { pid: session.pid });
    const alive = (await getJson('/api/mission/DEAD_PID')).body;
    assert.deepEqual([alive.view, alive.gone], ['working', null]);
    await endProcess(session);
    const view = (await getJson('/api/mission/DEAD_PID')).body;
    assert.equal(view.view, 'stalled');
    assert.deepEqual(view.gone, { lastSeenAt: readMission('DEAD_PID', home).session.seenAt }, 'gone, with its last heartbeat');
    assert.equal(view.live, false);
    assert.equal(view.state, 'working', 'stalled is derived, never stored');
    // And the same through the module, for a waiting mission: a gone process stalls any state.
    const m = { key: 'K', state: 'waiting', boards: [], session: { pid: gonePid, startedAt: iso(0), seenAt: iso(Date.now()) } };
    assert.equal(deriveState(m, { home }), 'stalled');
  });

  await check('a working mission silent past fifteen minutes shows stalled; a waiting one does not', () => {
    const now = Date.parse('2026-10-28T12:00:00Z');
    const alive = () => true;
    const at = silentFor => ({ key: 'K', state: 'working', boards: [], session: { pid: 1, startedAt: iso(now - minutes(60)), seenAt: iso(now - silentFor) } });
    assert.equal(deriveState(at(STALL_SILENCE_MS + 1000), { home, now, isAlive: alive }), 'stalled');
    assert.equal(deriveState(at(STALL_SILENCE_MS - 1000), { home, now, isAlive: alive }), 'working');
    assert.equal(deriveState({ ...at(minutes(600)), state: 'waiting' }, { home, now, isAlive: alive }), 'waiting');
    assert.equal(deriveState({ ...at(minutes(600)), state: 'released' }, { home, now, isAlive: () => false }), 'released', 'a released mission stays released after its session ends');
  });

  await check('a parked mission reads parked, never stalled or gone, whether its process is gone, it went silent or no process bound its launch, and counts under parked', () => {
    const now = Date.parse('2026-10-28T12:00:00Z');
    const quiet = iso(now - STALL_SILENCE_MS - minutes(1));
    for (const [what, session, isAlive] of [
      ['its process gone', { pid: 4545, startedAt: iso(now - minutes(60)), seenAt: iso(now - minutes(1)) }, () => false],
      ['silent past the stall', { pid: 4545, startedAt: iso(now - minutes(60)), seenAt: quiet }, () => true],
      ['no process bound its launch', { startedAt: quiet, seenAt: quiet }, () => true],
    ]) {
      const m = { key: 'K', state: 'parked', phase: 'direct', boards: [], waitingOn: 'PostgreSQL lands', next: 'start K', session };
      const view = missionView(m, { home, now, isAlive });
      assert.deepEqual([view.view, view.gone], ['parked', null], what);
      assert.equal(missionView({ ...m, state: 'working' }, { home, now, isAlive }).view, 'stalled', `${what}, while working`);
      assert.equal(missionsOverview({ home, now, isAlive, records: [m] }).counts.parked, 1, what);
    }
  });

  await check('a round asking for the PM reads needs-you ahead of stalled, whether the session is gone, silent or still there', () => {
    const dir = scratchHome('ahead-of-stalled');
    const now = Date.parse('2026-10-28T12:00:00Z');
    const boardId = 'b_aheadofstalled';
    mkdirSync(path.join(dir, 'boards'), { recursive: true });
    writeFileSync(path.join(dir, 'boards', `${boardId}.json`), JSON.stringify({
      id: boardId, thread: 't', title: 'q', cwd: null, createdAt: iso(now), updatedAt: iso(now), state: 'open',
      // No wait on it: the session that asked has stopped waiting, and the round still asks.
      rounds: [{ n: 1, postedAt: iso(now - minutes(90)), status: 'open', sentAt: null, title: 'q' }],
      blocks: [{ id: 'q1', kind: 'question', round: 1, prompt: 'Merge?', widget: 'single', options: [{ label: 'Merge' }] }],
      answers: {}, comments: [],
    }));
    const linked = [{ id: boardId, url: 'http://x/b/' + boardId, at: iso(now) }];
    for (const [what, seenAgo, isAlive, unlinked] of [
      ['its process gone', minutes(1), () => false, 'stalled'],
      ['silent past the stall', STALL_SILENCE_MS + minutes(1), () => true, 'stalled'],
      ['still heard from', minutes(1), () => true, 'working'],
    ]) {
      const m = { key: 'K', state: 'working', boards: linked, session: { pid: 4242, startedAt: iso(now - minutes(120)), seenAt: iso(now - seenAgo) } };
      assert.equal(deriveState(m, { home: dir, now, isAlive }), 'needs-you', `${what}, with the round open`);
      assert.equal(deriveState({ ...m, boards: [] }, { home: dir, now, isAlive }), unlinked, `${what}, with no round`);
    }
  });

  await check('a view carries gone with its last heartbeat while its bound process is gone or its reservation lapsed, and none once the mission recorded its end', () => {
    const now = Date.parse('2026-10-28T12:00:00Z');
    const seenAt = iso(now - minutes(42));
    const bound = { pid: 4343, id: 's', startedAt: iso(now - minutes(60)), seenAt };
    const viewOf = (fields, isAlive) => missionView({ key: 'K', state: 'working', phase: 'direct', boards: [], ...fields }, { home, now, isAlive });
    assert.deepEqual(viewOf({ session: bound }, () => false).gone, { lastSeenAt: seenAt });
    assert.equal(viewOf({ session: bound }, () => true).gone, null);
    const reserved = { startedAt: iso(now - UNBOUND_GRACE_MS - 1000), seenAt: iso(now - UNBOUND_GRACE_MS - 1000) };
    assert.deepEqual(viewOf({ session: reserved }, () => true).gone, { lastSeenAt: reserved.seenAt }, 'a start no process bound');
    assert.equal(viewOf({ session: bound, state: 'released' }, () => false).gone, null, 'a released mission\'s session is expected to end');
    assert.equal(viewOf({ session: bound, phase: 'grill', fire: { at: seenAt, by: 'round' } }, () => false).gone, null, 'a fired grill too');
    assert.equal(viewOf({ session: null }, () => false).gone, null);
  });

  await check('a view reads its session\'s process once, so its view, gone and live agree when the process dies while it is read', () => {
    const now = Date.parse('2026-10-28T12:00:00Z');
    const session = { pid: 4444, id: 's', startedAt: iso(now - minutes(60)), seenAt: iso(now - minutes(1)) };
    for (const diesAfter of [0, 1, 2]) {
      let asked = 0;
      const dying = () => asked++ < diesAfter;
      const v = missionView({ key: 'K', state: 'working', phase: 'direct', boards: [], session }, { home, now, isAlive: dying });
      const alive = diesAfter > 0;
      assert.deepEqual([v.view, v.gone, v.live], alive ? ['working', null, true] : ['stalled', { lastSeenAt: session.seenAt }, false],
        `the process answering alive ${diesAfter} time(s), then dead`);
    }
  });

  await check('POST /api/mission/:key/facts sets each listed PR\'s state and head in the view, replacing by repo and number, and drops a fact for a PR not listed', async () => {
    const pr = (repo, number) => ({ repo, number, url: `https://github.com/o/${repo}/pull/${number}` });
    await post('/api/mission/FACTS', { title: 'Facts', prs: [{ ...pr('service', 12), state: 'merged' }, pr('admin', 7)] });
    const first = await post('/api/mission/FACTS/facts', { prs: [
      { repo: 'service', number: 12, state: 'red', head: 'abc123', checkedAt: '2026-10-30T10:00:00.000Z' },
      { repo: 'client', number: 3, state: 'green', head: 'fff000', checkedAt: '2026-10-30T10:00:00.000Z' },
    ] });
    assert.equal(first.status, 200, JSON.stringify(first.body));
    assert.deepEqual(first.body.prs.map(p => [p.repo, p.number, p.state, p.head, p.checkedAt]), [
      ['service', 12, 'red', 'abc123', '2026-10-30T10:00:00.000Z'],
      ['admin', 7, 'checking', null, null],
    ], 'the session\'s merged is not the view\'s; a PR with no fact yet is checking; client #3 is not listed');
    const updatedAt = readMission('FACTS', home).updatedAt;

    await post('/api/mission/FACTS/facts', { prs: [{ repo: 'service', number: 12, state: 'green', head: 'def456', checkedAt: '2026-10-30T10:02:00.000Z' }] });
    const view = (await getJson('/api/mission/FACTS')).body;
    assert.deepEqual(view.prs.map(p => [p.repo, p.state, p.head]), [['service', 'green', 'def456'], ['admin', 'checking', null]]);
    const record = readMission('FACTS', home);
    assert.deepEqual(record.prFacts, [{ repo: 'service', number: 12, state: 'green', head: 'def456', checkedAt: '2026-10-30T10:02:00.000Z' }]);
    assert.equal(record.updatedAt, updatedAt, 'a reading is not a change the mission made');

    for (const body of [
      { prs: [{ repo: 'service', number: 12, state: 'passing', head: 'x' }] },
      { prs: [{ repo: 'service', number: 12, state: 'green' }] },
      { prs: [{ repo: 'service', number: 12, state: 'green', head: 'x', checkedAt: 'soon' }] },
      { prs: [{ repo: 'service', number: 12, state: 'green', head: 'x', url: 'u' }] },
      { prs: {} }, { facts: [] },
    ]) {
      assert.equal((await post('/api/mission/FACTS/facts', body)).status, 400, `${JSON.stringify(body)} is refused`);
    }
    assert.deepEqual(readMission('FACTS', home).prFacts, record.prFacts, 'a refused post writes nothing');
    const closed = await post('/api/mission/FACTS/facts', { prs: [{ repo: 'admin', number: 7, state: 'closed', head: '0c1d2e', checkedAt: '2026-10-30T10:04:00.000Z' }] });
    assert.equal(closed.status, 200, JSON.stringify(closed.body));
    assert.deepEqual(closed.body.prs.map(p => [p.repo, p.state, p.head]), [['service', 'green', 'def456'], ['admin', 'closed', '0c1d2e']], 'a PR closed without merging reads closed');
    assert.equal((await post('/api/mission/NO_SUCH_MISSION/facts', { prs: [] })).status, 404);
  });

  await check('a PR list read from a view, a PR appended, writes back: the view\'s state, head and checkedAt are dropped, checking included, and so is the write\'s own answer', async () => {
    const pr = (repo, number) => ({ repo, number, url: `https://github.com/o/${repo}/pull/${number}` });
    await post('/api/mission/ROUND_TRIP', { title: 'Round trip', prs: [pr('service', 4), pr('admin', 9)] });
    await post('/api/mission/ROUND_TRIP/facts', { prs: [{ repo: 'service', number: 4, state: 'green', head: 'abc123', checkedAt: '2026-10-30T11:00:00.000Z' }] });
    const read = (await getJson('/api/mission/ROUND_TRIP')).body;
    assert.deepEqual(read.prs.map(p => [p.state, p.head]), [['green', 'abc123'], ['checking', null]], 'setup: one PR with a fact, one checking');

    const written = await post('/api/mission/ROUND_TRIP', { prs: [...read.prs, pr('client', 2)] });
    assert.equal(written.status, 200, JSON.stringify(written.body));
    assert.deepEqual(readMission('ROUND_TRIP', home).prs, [pr('service', 4), pr('admin', 9), pr('client', 2)], 'stored by name alone');
    assert.deepEqual(written.body.prs, [...read.prs, { ...pr('client', 2), state: 'checking', head: null, checkedAt: null }], 'the view reads as before, the new PR checking');
    const again = await post('/api/mission/ROUND_TRIP', { prs: written.body.prs });
    assert.equal(again.status, 200, JSON.stringify(again.body));
    assert.deepEqual(again.body.prs, written.body.prs);
  });

  await check('a PR stored with a state before PR facts existed reads that state until its first fact, and keeps it when the list is read and written back', () => {
    const dir = scratchHome('stored-states');
    const now = Date.parse('2026-10-30T12:00:00Z');
    const pr = (repo, number) => ({ repo, number, url: `https://github.com/o/${repo}/pull/${number}` });
    seed(dir, 'OLD_RECORD', { state: 'released', now, prs: [{ ...pr('service', 5), state: 'merged' }, { ...pr('admin', 8), state: 'green' }, pr('client', 1)] });
    writeMission({ ...readMission('OLD_RECORD', dir), prFacts: [{ repo: 'admin', number: 8, state: 'red', head: 'aaa111', checkedAt: iso(now) }] }, dir);
    const viewed = missionView(readMission('OLD_RECORD', dir), { home: dir, now });
    assert.deepEqual(viewed.prs.map(p => [p.repo, p.state, p.head]), [['service', 'merged', null], ['admin', 'red', 'aaa111'], ['client', 'checking', null]],
      'the stored state with no fact, a fact over a stored state, checking with neither');
    const rewritten = upsertMission('OLD_RECORD', { prs: viewed.prs }, { home: dir, now: now + 1000 });
    assert.deepEqual(missionView(rewritten, { home: dir, now }).prs, viewed.prs, 'read and written back, it reads the same');
  });

  await check('a card\'s recheck, by the cookie, drops the cached overview and answers the fresh view, so a gone session shows at once', async () => {
    await post('/api/mission/RECHECK/launch', { phase: 'direct' });
    const session = liveProcess();
    await post('/api/mission/RECHECK/session', { pid: session.pid });
    const viewIn = async () => (await getJson('/api/missions')).body.missions.find(m => m.key === 'RECHECK');
    assert.deepEqual([(await viewIn()).view, (await viewIn()).gone], ['working', null], 'setup: the cached overview holds it working');
    await endProcess(session);
    const cookie = sessionCookieHeader(SECRET);
    const r = await rawRequest(port, 'POST', '/api/mission/RECHECK/recheck', { headers: { 'content-type': 'application/json', cookie }, body: '{}' });
    assert.equal(r.status, 200, r.body);
    const answer = JSON.parse(r.body);
    assert.deepEqual([answer.view, answer.gone], ['stalled', { lastSeenAt: readMission('RECHECK', home).session.seenAt }]);
    const listed = await viewIn();
    assert.deepEqual([listed.view, listed.gone], [answer.view, answer.gone], 'the list reads it fresh, not from the cache');
    assert.equal((await post('/api/mission/NO_SUCH_MISSION/recheck', {})).status, 404);
  });

  await check('a mission leaving needs-you drops its waitingOn, unless the same write sets one; staying in needs-you keeps it', () => {
    const dir = scratchHome('waiting-on');
    const t0 = Date.parse('2026-10-28T12:00:00Z');
    const waitingOn = key => readMission(key, dir).waitingOn;
    for (const key of ['MERGED', 'NEXT_WAIT', 'STILL_ASKING']) {
      upsertMission(key, { phase: 'landing', state: 'needs-you', waitingOn: 'the merge yes' }, { home: dir, now: t0 });
    }

    upsertMission('MERGED', { state: 'working' }, { home: dir, now: t0 + 1000 });
    assert.equal(waitingOn('MERGED'), undefined, 'working after the merge yes waits on nothing');
    upsertMission('MERGED', { state: 'released' }, { home: dir, now: t0 + 2000 });
    assert.equal(waitingOn('MERGED'), undefined);

    upsertMission('NEXT_WAIT', { state: 'working', waitingOn: 'the deploy' }, { home: dir, now: t0 + 1000 });
    assert.equal(waitingOn('NEXT_WAIT'), 'the deploy');

    upsertMission('STILL_ASKING', { summary: 'Merge is green' }, { home: dir, now: t0 + 1000 });
    upsertMission('STILL_ASKING', { state: 'needs-you' }, { home: dir, now: t0 + 2000 });
    assert.equal(waitingOn('STILL_ASKING'), 'the merge yes');
  });

  await check('a released mission leaves the list 24 hours after it was released, unless a step of its track is not done, and ?all=1 keeps it', async () => {
    const dir = scratchHome('released');
    const now = Date.parse('2026-10-28T12:00:00Z');
    upsertMission('RELEASED_OLD', { state: 'released' }, { home: dir, now: now - RELEASED_VISIBLE_MS - 1000 });
    upsertMission('RELEASED_NEW', { state: 'released' }, { home: dir, now: now - RELEASED_VISIBLE_MS + 60_000 });
    seed(dir, 'RELEASED_OLD_STEP', {
      state: 'released', releasedAt: iso(now - RELEASED_VISIBLE_MS - 1000),
      steps: [{ id: 'deploy', label: 'Deploy', kind: 'deploy', holder: 'you', state: 'to-come' }],
    });
    const keys = o => o.missions.map(m => m.key).sort();
    assert.deepEqual(keys(missionsOverview({ home: dir, now })), ['RELEASED_NEW', 'RELEASED_OLD_STEP']);
    assert.deepEqual(keys(missionsOverview({ home: dir, now, all: true })), ['RELEASED_NEW', 'RELEASED_OLD', 'RELEASED_OLD_STEP']);
    assert.equal(readMission('RELEASED_OLD', dir).releasedAt, iso(now - RELEASED_VISIBLE_MS - 1000));

    // The same over the route, on the daemon's store.
    seed(home, 'ROUTE_RELEASED', { state: 'released', releasedAt: iso(Date.now() - RELEASED_VISIBLE_MS - 60_000) });
    const listed = (await getJson('/api/missions')).body.missions.map(m => m.key);
    const all = (await getJson('/api/missions?all=1')).body.missions.map(m => m.key);
    assert.ok(!listed.includes('ROUTE_RELEASED'));
    assert.ok(all.includes('ROUTE_RELEASED'));
  });

  await check('a retired mission with no open work leaves the list and ?all=1, a read by key still answering it; one with a PR read neither merged nor closed, a release step waiting or a step of its track not done stays, waiting, marked retired (ADR 147)', async () => {
    const dir = scratchHome('retired');
    const now = Date.parse('2026-10-28T12:00:00Z');
    const retiredAt = iso(now - minutes(90));
    const pr = number => ({ repo: 'service', number, url: `https://github.com/o/service/pull/${number}` });
    const fact = (number, state) => ({ repo: 'service', number, state, head: 'a1b2c3', checkedAt: iso(now) });
    // No open work: every PR read merged or closed without merging, no release step, whatever it last waited on.
    seed(dir, 'RETIRED_MERGED', { retiredAt, prs: [pr(1), pr(2)], prFacts: [fact(1, 'merged'), fact(2, 'merged')], next: 'nothing', waitingOn: 'the merge yes' });
    seed(dir, 'RETIRED_CLOSED', { retiredAt, prs: [pr(7)], prFacts: [fact(7, 'closed')], waitingOn: 'checks on #7' });
    seed(dir, 'RETIRED_BARE', { retiredAt, state: 'needs-you', waitingOn: 'round 3' });
    seed(dir, 'RETIRED_RELEASED', { retiredAt, state: 'released', releasedAt: iso(now - minutes(5)) });
    const trackStep = (id, fields = {}) => ({ id, label: `Step ${id}`, kind: 'deploy', holder: 'agent', state: 'to-come', ...fields });
    // Every step done, its merge step by its PR's fact alone.
    seed(dir, 'RETIRED_STEPS_DONE', { retiredAt, prs: [pr(8)], prFacts: [fact(8, 'merged')], steps: [trackStep('merge', { kind: 'merge', pr: 'service#8' }), trackStep('deploy', { state: 'done' })] });
    // Open work.
    seed(dir, 'RETIRED_OPEN_PR', { retiredAt, prs: [pr(3), pr(4)], prFacts: [fact(3, 'merged'), fact(4, 'green')] });
    seed(dir, 'RETIRED_UNREAD_PR', { retiredAt, state: 'needs-you', prs: [pr(5)] });
    seed(dir, 'RETIRED_RELEASE_STEP', { retiredAt, next: 'release: reinstall the board on both Macs' });
    seed(dir, 'RETIRED_OPEN_STEP', { retiredAt, steps: [trackStep('apply', { state: 'done' }), trackStep('deploy')] });
    seed(dir, 'NOT_RETIRED', {});
    const viewsOf = o => o.missions.map(m => [m.key, m.view, m.retired]).sort(([a], [b]) => a.localeCompare(b));
    const keptViews = [
      ['NOT_RETIRED', 'working', false],
      ['RETIRED_OPEN_PR', 'waiting', true],
      ['RETIRED_OPEN_STEP', 'waiting', true],
      ['RETIRED_RELEASE_STEP', 'waiting', true],
      ['RETIRED_UNREAD_PR', 'waiting', true],
    ];
    const listed = missionsOverview({ home: dir, now });
    assert.deepEqual(viewsOf(listed), keptViews);
    assert.deepEqual(viewsOf(missionsOverview({ home: dir, now, all: true })), keptViews, 'the full list the mission watch reads drops it too');
    assert.deepEqual(listed.counts, { needsYou: 0, working: 1, waiting: 4, stalled: 0, released: 0, queued: 0, parked: 0 });
    assert.deepEqual(['RETIRED_BARE', 'RETIRED_MERGED', 'RETIRED_RELEASED'].map(k => readMission(k, dir)?.key), ['RETIRED_BARE', 'RETIRED_MERGED', 'RETIRED_RELEASED'],
      'leaving the list deletes nothing: the purge alone does, 30 days on');
    assert.deepEqual([getMissionView('RETIRED_BARE', { home: dir, now }).view, getMissionView('RETIRED_BARE', { home: dir, now }).retired], ['waiting', true],
      'a read by key still answers a retired mission no list shows');

    // The same over the routes, on the daemon's store.
    seed(home, 'ROUTE_RETIRED_DONE', { retiredAt: iso(Date.now() - minutes(5)), waitingOn: 'round 2' });
    seed(home, 'ROUTE_RETIRED_OPEN', { retiredAt: iso(Date.now() - minutes(5)), prs: [pr(6)] });
    for (const route of ['/api/missions', '/api/missions?all=1']) {
      const keys = (await getJson(route)).body.missions.map(m => m.key);
      assert.deepEqual([keys.includes('ROUTE_RETIRED_DONE'), keys.includes('ROUTE_RETIRED_OPEN')], [false, true], route);
    }
    const byKey = await getJson('/api/mission/ROUTE_RETIRED_DONE');
    assert.deepEqual([byKey.status, byKey.body.view, byKey.body.retired], [200, 'waiting', true]);
  });

  await check('a retired mission never reads needs-you or stalled, whatever its rounds, its session or its waitingOn, and never says its session went (ADR 147)', () => {
    const dir = scratchHome('retired-asks-nothing');
    const now = Date.parse('2026-10-28T12:00:00Z');
    const boardId = 'b_retiredasking';
    mkdirSync(path.join(dir, 'boards'), { recursive: true });
    writeFileSync(path.join(dir, 'boards', `${boardId}.json`), JSON.stringify({
      id: boardId, thread: 't', title: 'q', cwd: null, createdAt: iso(now), updatedAt: iso(now), state: 'open',
      rounds: [{ n: 1, postedAt: iso(now - minutes(90)), status: 'open', sentAt: null, title: 'q' }],
      blocks: [{ id: 'q1', kind: 'question', round: 1, prompt: 'Import?', widget: 'single', options: [{ label: 'Yes' }] }],
      answers: {}, comments: [],
    }));
    const linked = [{ id: boardId, url: 'http://x/b/' + boardId, at: iso(now) }];
    const session = seenAgo => ({ pid: 4545, id: 's', startedAt: iso(now - minutes(120)), seenAt: iso(now - seenAgo) });
    for (const [what, state, boards, seenAgo, isAlive, unretired] of [
      ['its round still asking', 'needs-you', linked, minutes(1), () => true, 'needs-you'],
      ['its process gone', 'working', [], minutes(1), () => false, 'stalled'],
      ['silent past the stall', 'working', [], STALL_SILENCE_MS + minutes(1), () => true, 'stalled'],
      ['its round asking and its process gone', 'working', linked, minutes(1), () => false, 'needs-you'],
    ]) {
      const m = { key: 'K', phase: 'landing', state, boards, waitingOn: 'round 3', prs: [], next: 'release: reinstall', session: session(seenAgo) };
      assert.equal(missionView(m, { home: dir, now, isAlive }).view, unretired, `setup, unretired: ${what}`);
      const v = missionView({ ...m, retiredAt: iso(now - minutes(60)) }, { home: dir, now, isAlive });
      assert.deepEqual([v.view, v.gone], ['waiting', null], what);
    }
  });

  await check('a record stored landed, from before ADR 130, reads as released through readMission and missionsOverview, and the read leaves the file as stored', () => {
    const dir = scratchHome('read-shim');
    const landedAt = '2026-10-28T11:00:00.000Z';
    const now = Date.parse('2026-10-28T12:00:00Z');
    seed(dir, 'RAW_LANDED', {
      phase: 'landing', state: 'landed', landedAt, now: Date.parse(landedAt),
      history: [{ at: '2026-10-28T10:00:00.000Z', phase: 'landing', state: 'working' }, { at: landedAt, phase: 'landing', state: 'landed' }],
    });
    const file = path.join(dir, 'missions', 'RAW_LANDED.json');
    const stored = readFileSync(file, 'utf8');

    const record = readMission('RAW_LANDED', dir);
    assert.deepEqual([record.state, record.releasedAt, 'landedAt' in record], ['released', landedAt, false]);
    assert.deepEqual(record.history.map(h => h.state), ['working', 'released']);

    const overview = missionsOverview({ home: dir, now, isAlive: () => false });
    assert.deepEqual(overview.missions.map(m => [m.key, m.state, m.view, m.releasedAt]), [['RAW_LANDED', 'released', 'released', landedAt]]);
    assert.equal(overview.counts.released, 1);
    assert.equal(readFileSync(file, 'utf8'), stored, 'a read never writes');
  });

  await check('a record stored landed, from before ADR 130, is rewritten released once the daemon holds its port, its landedAt as releasedAt; a start that cannot bind and a second start rewrite nothing', async () => {
    const dir = scratchHome('migrate');
    const landedAt = '2026-10-27T09:30:00.000Z';
    seed(dir, 'OLD_LANDED', {
      phase: 'landing', state: 'landed', landedAt, now: Date.parse('2026-10-27T09:30:00Z'),
      history: [{ at: '2026-10-27T08:00:00.000Z', phase: 'landing', state: 'working' }, { at: landedAt, phase: 'landing', state: 'landed' }],
    });
    seed(dir, 'STILL_WORKING', { state: 'working' });
    const file = key => path.join(dir, 'missions', `${key}.json`);
    // A rewrite is a temp-and-rename, so it always lands a new inode.
    const inode = key => statSync(file(key)).ino;
    const untouched = inode('STILL_WORKING');

    // A start that cannot bind, as beside an older daemon still holding the port, migrates nothing.
    const holder = http.createServer();
    await new Promise(resolve => holder.listen(0, '127.0.0.1', resolve));
    const stored = readFileSync(file('OLD_LANDED'), 'utf8');
    try {
      await assert.rejects(startServer({ home: dir, port: holder.address().port }), { code: 'EADDRINUSE' });
    } finally {
      await new Promise(resolve => holder.close(resolve));
    }
    assert.equal(readFileSync(file('OLD_LANDED'), 'utf8'), stored, 'a failed bind leaves the record stored landed');

    const first = await startServer({ home: dir, port: 0 });
    try {
      const onDisk = JSON.parse(readFileSync(file('OLD_LANDED'), 'utf8'));
      assert.equal(onDisk.state, 'released');
      assert.equal(onDisk.releasedAt, landedAt, 'the moment it landed is kept as the moment it was released');
      assert.equal('landedAt' in onDisk, false);
      assert.deepEqual(onDisk.history.map(h => h.state), ['working', 'released']);
      assert.equal(inode('STILL_WORKING'), untouched, 'a record with nothing to move is not rewritten');
      const r = await rawRequest(first.port, 'GET', '/api/mission/OLD_LANDED', { headers: { [SECRET_HEADER]: SECRET } });
      const view = JSON.parse(r.body);
      assert.deepEqual([view.state, view.view, view.releasedAt], ['released', 'released', landedAt]);
    } finally {
      await new Promise(resolve => first.server.close(resolve));
    }
    const migrated = inode('OLD_LANDED');
    const second = await startServer({ home: dir, port: 0 });
    await new Promise(resolve => second.server.close(resolve));
    assert.equal(inode('OLD_LANDED'), migrated, 'a second start finds nothing to move');
  });

  await check('a POST carrying state landed, from a session open before ADR 130, stores released and stamps releasedAt', async () => {
    const r = await post('/api/mission/POST_LANDED', { title: 'Shipped before the rename', phase: 'landing', state: 'landed' });
    assert.equal(r.status, 200, JSON.stringify(r.body));
    const record = readMission('POST_LANDED', home);
    assert.equal(record.state, 'released');
    assert.ok(Number.isFinite(Date.parse(record.releasedAt)), `releasedAt is stamped: ${record.releasedAt}`);
    assert.equal(JSON.parse(readFileSync(path.join(home, 'missions', 'POST_LANDED.json'), 'utf8')).state, 'released', 'stored as released on disk');
  });

  await check('a prune deletes a mission record 30 days after its retiredAt, an open PR or release step or not, and a hand-started one 30 days after its last step was done, a merge step at the time the board saw it merged; it keeps a younger or unretired one, a hand-started one with a step not done or done more recently, and one holding a step not done whatever its retiredAt', () => {
    const dir = scratchHome('prune');
    const now = Date.parse('2026-10-28T12:00:00Z');
    const longAgo = iso(now - MISSION_RETENTION_MS - 1000);
    seed(dir, 'RETIRED_OLD', { retiredAt: longAgo });
    seed(dir, 'RETIRED_NEW', { retiredAt: iso(now - MISSION_RETENTION_MS + 60_000) });
    // Open work keeps a retired mission's card, never its record past 30 days (ADR 147).
    seed(dir, 'RETIRED_OLD_OPEN', { retiredAt: longAgo, prs: [{ repo: 'service', number: 9, url: 'https://github.com/o/service/pull/9' }], next: 'release: deploy' });
    // A step not done keeps the record: a deploy still to come.
    seed(dir, 'RETIRED_OLD_STEP', { retiredAt: longAgo, steps: [{ id: 'deploy', label: 'Deploy', kind: 'deploy', holder: 'you', state: 'to-come' }] });
    // A merge step stored to-come is done once its PR's fact reads merged.
    seed(dir, 'RETIRED_OLD_MERGED', {
      retiredAt: longAgo, prs: [{ repo: 'service', number: 10, url: 'https://github.com/o/service/pull/10' }],
      prFacts: [{ repo: 'service', number: 10, state: 'merged', head: 'abc', checkedAt: longAgo }],
      steps: [{ id: 'merge', label: 'Merge', kind: 'merge', holder: 'you', state: 'to-come', pr: 'service#10' }],
    });
    seed(dir, 'OPEN', {});
    // Nothing retires a hand-started work: its record goes 30 days after its last step was done.
    const doneStep = (id, doneAt) => ({ id, label: id, kind: 'deploy', holder: 'you', state: 'done', doneAt });
    const handMerge = (mergedSeenAt) => ({
      handStarted: true, prs: [{ repo: 'service', number: 11, url: 'https://github.com/o/service/pull/11' }],
      prFacts: [{ repo: 'service', number: 11, state: 'merged', head: 'abc', checkedAt: iso(now), mergedSeenAt }],
      steps: [{ id: 'merge', label: 'Merge', kind: 'merge', holder: 'you', state: 'to-come', pr: 'service#11' }, doneStep('deploy', iso(now - MISSION_RETENTION_MS - 5000))],
    });
    seed(dir, 'HAND_OLD', handMerge(longAgo));
    seed(dir, 'HAND_MERGED_NEW', handMerge(iso(now - MISSION_RETENTION_MS + 60_000)));
    seed(dir, 'HAND_DONE_NEW', { handStarted: true, steps: [doneStep('a', longAgo), doneStep('b', iso(now - MISSION_RETENTION_MS + 60_000))] });
    seed(dir, 'HAND_OPEN', { handStarted: true, steps: [doneStep('a', longAgo), { id: 'b', label: 'b', kind: 'deploy', holder: 'you', state: 'to-come' }] });
    seed(dir, 'LAUNCHED_DONE_OLD', { steps: [doneStep('a', longAgo)] });
    const result = pruneStore(365, dir, now);
    assert.deepEqual(result.missions.sort(), ['HAND_OLD', 'RETIRED_OLD', 'RETIRED_OLD_MERGED', 'RETIRED_OLD_OPEN']);
    assert.deepEqual(readdirSync(path.join(dir, 'missions')).sort(), [
      'HAND_DONE_NEW.json', 'HAND_MERGED_NEW.json', 'HAND_OPEN.json', 'LAUNCHED_DONE_OLD.json', 'OPEN.json', 'RETIRED_NEW.json', 'RETIRED_OLD_STEP.json',
    ]);
  });

  // --- the record -----------------------------------------------------------------

  await check('POST /api/mission/:key writes the whitelisted fields and answers the view, with history on a phase or state change only; a PR\'s state the session sends is dropped', async () => {
    const fields = {
      title: 'Front agent', cwd: '/tmp/x', phase: 'grill', state: 'working', summary: 'The Master Chief fronts sessions.',
      waitingOn: 'nothing', next: 'direct', prs: [{ repo: 'claude-board', number: 7, url: 'https://github.com/x/y/pull/7', state: 'open' }],
      handoff: 'Handoff\n- step', fire: { by: 'card' }, retiredAt: '2026-10-01T00:00:00Z',
    };
    const r = await post('/api/mission/WHITELIST', fields);
    assert.equal(r.status, 200, JSON.stringify(r.body));
    for (const [k, v] of Object.entries(fields)) {
      if (k === 'fire' || k === 'prs') continue;
      assert.deepEqual(r.body[k], v, `${k} is stored as written`);
    }
    assert.equal(r.body.fire.by, 'card');
    assert.deepEqual(readMission('WHITELIST', home).prs, [{ repo: 'claude-board', number: 7, url: 'https://github.com/x/y/pull/7' }],
      'a PR is stored by its name alone');
    assert.deepEqual(r.body.prs, [{ repo: 'claude-board', number: 7, url: 'https://github.com/x/y/pull/7', state: 'checking', head: null, checkedAt: null }],
      'the view says checking until a fact arrives, whatever the session said');
    assert.deepEqual([r.body.view, r.body.retired], ['waiting', true], 'retired, its PR still open: it waits on it (ADR 147)');
    assert.equal((await post('/api/mission/WHITELIST', { summary: 'reworded' })).status, 200);
    assert.equal(readMission('WHITELIST', home).history.length, 1, 'a summary change appends no history');
    await post('/api/mission/WHITELIST', { phase: 'direct' });
    await post('/api/mission/WHITELIST', { cwd: null });
    const record = readMission('WHITELIST', home);
    assert.deepEqual(record.history.map(h => [h.phase, h.state]), [['grill', 'working'], ['direct', 'working']]);
    assert.equal(record.cwd, undefined, 'null clears an optional field');
  });

  await check('an unknown field, or a field over its cap, is a 400 that writes nothing', async () => {
    for (const body of [
      { title: 'x', boards: [] }, { session: { pid: 1 } }, { orders: [] }, { caseText: 'x' },
      { summary: 'x'.repeat(281) }, { handoff: 'é'.repeat(2049) }, { phase: 'deploy' }, { state: 'stalled' },
      { prs: [{ repo: 'r', number: 1, url: 'u', state: 'open', body: 'x' }] }, { prs: [{ repo: 'r', number: 1, url: 'u', state: 'passing' }] }, { title: null },
    ]) {
      const r = await post('/api/mission/REFUSED', body);
      assert.equal(r.status, 400, `${JSON.stringify(body).slice(0, 60)} is refused`);
      assert.equal(typeof r.body.error, 'string');
    }
    assert.equal(readMission('REFUSED', home), null);
    assert.equal((await post('/api/mission/OK_SIZES', { summary: 'x'.repeat(280), handoff: 'x'.repeat(4096) })).status, 200);
  });

  await check('hangs, the hung calls a session\'s agent watch recovered, reads [] until written, and a write replaces the whole list', async () => {
    assert.equal((await post('/api/mission/HANGS', { title: 'Hangs' })).status, 200);
    assert.deepEqual((await getJson('/api/mission/HANGS')).body.hangs, [], 'a mission never written one reads none');
    const first = [{ agent: 'Build the card', at: '2026-11-24T17:53:00Z', outcome: 'resumed' }];
    const r = await post('/api/mission/HANGS', { hangs: first });
    assert.equal(r.status, 200, JSON.stringify(r.body));
    assert.deepEqual(r.body.hangs, first);
    const twenty = Array.from({ length: 20 }, (_, i) => ({
      agent: i ? 'a'.repeat(80) : 'Build the card', at: `2026-11-24T18:${String(i).padStart(2, '0')}:00.123Z`, outcome: ['resumed', 'replaced', 'reported'][i % 3],
    }));
    assert.equal((await post('/api/mission/HANGS', { hangs: twenty })).status, 200, 'twenty entries, an 80-character agent, each outcome');
    assert.deepEqual(readMission('HANGS', home).hangs, twenty, 'the write replaced the list it held');
  });

  await check('hangs is refused with a 400 that writes nothing: not an array, over 20 entries, a bad outcome, an at not a UTC time to the millisecond or naming no real date, an agent empty or over 80 characters, an unknown key in an entry', async () => {
    const hang = { agent: 'Build the card', at: '2026-11-24T17:53:00Z', outcome: 'resumed' };
    assert.equal((await post('/api/mission/HANGS_REFUSED', { title: 'Hangs refused', hangs: [hang] })).status, 200);
    for (const hangs of [
      hang, 'resumed',
      Array.from({ length: 21 }, () => hang),
      [{ ...hang, outcome: 'retried' }],
      [{ ...hang, at: 'yesterday' }], [{ ...hang, at: '2026-11-24T17:53:00+01:00' }], [{ ...hang, at: '2026-11-24' }],
      [{ ...hang, at: '2026-11-24T17:53:00.1234567890Z' }], [{ ...hang, at: '2026-13-01T00:00:00Z' }], [{ ...hang, at: '2026-02-30T10:00:00Z' }],
      [{ ...hang, agent: 'a'.repeat(81) }], [{ ...hang, agent: ' ' }], [{ ...hang, agent: 7 }],
      [{ ...hang, call: 'sleep 900' }],
      ['Build the card'],
    ]) {
      const r = await post('/api/mission/HANGS_REFUSED', { hangs });
      assert.equal(r.status, 400, `${JSON.stringify(hangs).slice(0, 80)} is refused`);
      assert.equal(typeof r.body.error, 'string');
    }
    assert.deepEqual(readMission('HANGS_REFUSED', home).hangs, [hang], 'no refused write landed');
  });

  await check('a key off the pattern is a 400, and an absent mission is a 404', async () => {
    assert.equal((await post('/api/mission/bad.key', { title: 'x' })).status, 400);
    assert.equal((await post(`/api/mission/${'K'.repeat(81)}`, { title: 'x' })).status, 400);
    const absent = await getJson('/api/mission/NO_SUCH_MISSION');
    assert.equal(absent.status, 404);
    assert.match(absent.body.error, /mission not found/);
    assert.equal((await post('/api/mission/NO_SUCH_MISSION/session', { pid: 1 })).status, 404);
    assert.equal((await post('/api/mission/NO_SUCH_MISSION/order', { kind: 'stop' })).status, 404);
  });

  await check('an order is appended, and its ack sets relayedAt once', async () => {
    await post('/api/mission/ORDERS', { title: 'Orders' });
    const stop = await post('/api/mission/ORDERS/order', { kind: 'stop' });
    assert.equal(stop.status, 200);
    assert.equal(stop.body.order.kind, 'stop');
    assert.equal(stop.body.order.by, 'card');
    assert.equal((await post('/api/mission/ORDERS/order', { kind: 'comment' })).status, 400, 'a comment needs its text');
    const ack = await post(`/api/mission/ORDERS/order/${stop.body.order.id}/ack`, {});
    assert.equal(ack.status, 200);
    assert.ok(ack.body.order.relayedAt);
    const again = await post(`/api/mission/ORDERS/order/${stop.body.order.id}/ack`, {});
    assert.equal(again.body.order.relayedAt, ack.body.order.relayedAt);
    assert.equal((await post('/api/mission/ORDERS/order/o_nope/ack', {})).status, 404);
  });

  await check('a pm order is the Master Chief\'s, listed on the bound session\'s binding until that session marks it seen; seen by another session is a 409, and seen and resent each set once', async () => {
    assert.equal((await post('/api/mission/PM_ORDERS/join', { id: 'pm-sess', pid: 9191, procStart: '2026-10-30T07:30:00Z' })).status, 200);
    assert.equal((await post('/api/mission/PM_ORDERS/order', { kind: 'pm' })).status, 400, 'a pm order needs its text');
    const words = 'Hold the merge until the dashboard is green.';
    const order = (await post('/api/mission/PM_ORDERS/order', { kind: 'pm', text: words })).body.order;
    assert.deepEqual([order.kind, order.text, order.by], ['pm', words, 'master-chief']);
    assert.match(order.id, /^o_[0-9a-f]{16}$/);
    const stop = (await post('/api/mission/PM_ORDERS/order', { kind: 'stop' })).body.order;
    const binding = (await getJson('/api/binding?id=pm-sess')).body;
    assert.deepEqual(binding.orders.map(o => [o.id, o.text]), [[order.id, words]], 'the binding lists the pm orders, not a card\'s');
    assert.equal(binding.handoff, null);

    const other = await post(`/api/mission/PM_ORDERS/order/${order.id}/seen`, { id: 'not-bound', pid: 9292 });
    assert.equal(other.status, 409);
    assert.equal(other.body.error, 'not bound');
    const seen = await post(`/api/mission/PM_ORDERS/order/${order.id}/seen`, { id: 'pm-sess' });
    assert.equal(seen.status, 200, JSON.stringify(seen.body));
    assert.ok(seen.body.order.ackedAt);
    assert.equal((await post(`/api/mission/PM_ORDERS/order/${order.id}/seen`, { id: 'pm-sess' })).body.order.ackedAt, seen.body.order.ackedAt);
    assert.deepEqual((await getJson('/api/binding?id=pm-sess')).body.orders, [], 'a seen order leaves the binding');
    assert.equal((await getJson('/api/binding?pid=9191&procStart=2026-10-30T07:30:00Z')).body.key, 'PM_ORDERS', 'the process alone names the session too');
    assert.equal((await getJson('/api/binding?pid=9191')).body.key, null, 'a pid without its start names no one: the OS reuses a dead session\'s pid');

    const resent = await post(`/api/mission/PM_ORDERS/order/${stop.id}/resent`, {});
    assert.ok(resent.body.order.resentAt);
    assert.equal((await post(`/api/mission/PM_ORDERS/order/${stop.id}/resent`, {})).body.order.resentAt, resent.body.order.resentAt);
    assert.equal((await post('/api/mission/PM_ORDERS/order/o_nope/seen', { id: 'pm-sess' })).status, 404);
    assert.equal((await getJson('/api/binding')).status, 400, 'a binding names its session');
  });

  // --- the track --------------------------------------------------------------------

  const step = (id, fields = {}) => ({ id, label: `Step ${id}`, kind: 'check', holder: 'agent', ...fields });
  const setSteps = (key, steps) => post(`/api/mission/${key}/track`, { steps });
  const moveTo = (key, id, body) => post(`/api/mission/${key}/step/${id}`, body);
  const readsOf = async key => Object.fromEntries((await getJson(`/api/mission/${key}?steps=1`)).body.steps.map(s => [s.id, s.reads]));
  const listedReadsOf = async key => Object.fromEntries((await getJson('/api/missions?steps=1')).body.missions.find(m => m.key === key).steps.map(s => [s.id, s.reads]));
  const long = n => 'x'.repeat(n);

  await check('a track write stores its steps in order and answers { key, track }: the step count, the done count and the current step, the first not done, never the list; now only marks an agent on it', async () => {
    await post('/api/mission/TRACK_SET', { title: 'Track set' });
    const before = Date.now();
    const r = await setSteps('TRACK_SET', [
      step('build', { state: 'done' }),
      step('apply', { kind: 'apply', holder: 'you', reason: 'plan reviewed', pr: 'infra#12' }),
      step('deploy', { kind: 'deploy', state: 'now' }),
    ]);
    assert.equal(r.status, 200, JSON.stringify(r.body));
    assert.deepEqual(r.body, { key: 'TRACK_SET', track: { count: 3, done: 1, current: { n: 2, id: 'apply', label: 'Step apply', kind: 'apply', holder: 'you', reads: 'nobody', reason: 'plan reviewed', pr: 'infra#12', waitsOn: null } } });
    const m = readMission('TRACK_SET', home);
    assert.deepEqual(m.steps.map(s => [s.id, s.state]), [['build', 'done'], ['apply', 'to-come'], ['deploy', 'now']]);
    const doneAt = Date.parse(m.steps[0].doneAt);
    assert.ok(before <= doneAt && doneAt <= Date.now(), 'a step set done is stamped with the time of the write');
    assert.deepEqual(m.prs, [], 'only a merge step\'s PR joins the work\'s PR list');
  });

  await check('a malformed track is refused whole with a 400 naming the step and the field, and stores nothing; a track at every cap is taken', async () => {
    await post('/api/mission/TRACK_REFUSED', { title: 'Refused' });
    const atCaps = Array.from({ length: 20 }, (_, i) => step(`s${i}`, { label: long(60), reason: long(120), waitsOn: long(120), pr: `${long(114)}#12345` }));
    const taken = await setSteps('TRACK_REFUSED', atCaps);
    assert.deepEqual([taken.status, taken.body.track?.count], [200, 20], JSON.stringify(taken.body));
    const stored = JSON.stringify(readMission('TRACK_REFUSED', home));
    const pattern = 'must name a step as step:<id> or step:<key>/<id>, and a date as date:YYYY-MM-DD';
    for (const [what, steps, error] of [
      ['twenty-one steps', Array.from({ length: 21 }, (_, i) => step(`s${i}`)), 'steps holds over 20 entries'],
      ['no list', { id: 'a' }, 'steps must be an array'],
      ['a label over 60 characters after a good step', [step('a'), step('b', { label: long(61) })], 'steps[1] (b).label is over 60 characters'],
      ['a blank label', [step('a', { label: '  ' })], 'steps[0] (a).label must not be empty'],
      ['a PR over 120 characters', [step('a', { pr: `${long(115)}#12345` })], 'steps[0] (a).pr is over 120 characters'],
      ['a reason over 120 characters', [step('a', { reason: long(121) })], 'steps[0] (a).reason is over 120 characters'],
      ['a wait over 120 characters', [step('a', { waitsOn: long(121) })], 'steps[0] (a).waitsOn is over 120 characters'],
      ['an unknown kind', [step('a', { kind: 'ship' })], 'steps[0] (a).kind must be one of merge, apply, deploy, script, click, check'],
      ['an unknown holder', [step('a', { holder: 'pm' })], 'steps[0] (a).holder must be one of you, agent, clock, other'],
      ['an unknown state', [step('a', { state: 'started' })], 'steps[0] (a).state must be one of done, now, waiting, to-come'],
      ['an id off the pattern', [step('a b')], 'steps[0].id must be 1 to 40 of A-Z, a-z, 0-9, _ and -'],
      ['an id over 40 characters', [step(long(41))], 'steps[0].id must be 1 to 40 of A-Z, a-z, 0-9, _ and -'],
      ['a repeated id', [step('a'), step('a')], 'steps[1] (a).id repeats an earlier step\'s'],
      ['an unknown field', [step('a', { owner: 'x' })], 'steps[0] (a) has an unknown field: owner'],
      ['a done time that is no time', [step('a', { state: 'done', doneAt: 'yesterday' })], 'steps[0] (a).doneAt must be an ISO-8601 timestamp'],
      ['a date that does not exist', [step('a', { waitsOn: 'date:2026-02-30' })], `steps[0] (a).waitsOn ${pattern}`],
      ['a step link off its form', [step('a', { waitsOn: 'step:a b' })], `steps[0] (a).waitsOn ${pattern}`],
      ['a PR off both forms', [step('a', { pr: 'the infra PR' })], 'steps[0] (a).pr must be <repo>#<number> or a GitHub pull request URL'],
      ['a merge step naming by repo and number a PR the work does not list', [step('m', { kind: 'merge', pr: 'service#77' })], 'steps[0] (m).pr service#77 is not on the work\'s PR list: name it by its URL'],
      ['a link that is not https', [step('a', { holder: 'you', state: 'waiting', open: 'http://github.com/a/b/pull/1' })], 'steps[0] (a).open must be an https link'],
      ['a link that is no URL', [step('a', { holder: 'you', state: 'waiting', open: 'github.com/a/b/pull/1' })], 'steps[0] (a).open must be an https link'],
      ['a link over 500 characters', [step('a', { holder: 'you', state: 'waiting', open: `https://x.se/${long(488)}` })], 'steps[0] (a).open is over 500 characters'],
      ['a link on a step the person does not hold', [step('a', { holder: 'agent', state: 'waiting', open: 'https://github.com/a/b/pull/1' })], 'steps[0] (a).open goes only on a step held by you'],
    ]) {
      const r = await setSteps('TRACK_REFUSED', steps);
      assert.deepEqual([r.status, r.body.error], [400, error], what);
      assert.equal(JSON.stringify(readMission('TRACK_REFUSED', home)), stored, `${what}: nothing is stored`);
    }
  });

  await check('a track write or a step move on a released or a retired work is a 409 that writes nothing, and on a work not stored a 404', async () => {
    for (const [key, closing, word] of [['TRACK_RELEASED', { state: 'released' }, 'released'], ['TRACK_RETIRED', { retiredAt: '2026-12-01T00:00:00Z' }, 'retired']]) {
      await post(`/api/mission/${key}`, { title: key });
      assert.equal((await setSteps(key, [step('a')])).status, 200);
      await post(`/api/mission/${key}`, closing);
      const stored = JSON.stringify(readMission(key, home));
      const set = await setSteps(key, [step('b')]);
      const moved = await moveTo(key, 'a', { state: 'done' });
      assert.deepEqual([set.status, set.body.error], [409, `${key} is ${word}: its track is closed`]);
      assert.deepEqual([moved.status, moved.body.error], [409, `${key} is ${word}: its track is closed`]);
      assert.equal(JSON.stringify(readMission(key, home)), stored, `a ${word} work's record is left as it was`);
    }
    assert.equal((await setSteps('TRACK_NOT_STORED', [step('a')])).status, 404);
    assert.equal((await moveTo('TRACK_NOT_STORED', 'a', { state: 'done' })).status, 404);
    assert.equal(readMission('TRACK_NOT_STORED', home), null, 'a track write makes no record');
  });

  await check('setting a track again keeps the stored state and done time of each step id it repeats, a waiting step\'s reason too, in the new order; a plain mission write naming steps is a 400', async () => {
    await post('/api/mission/TRACK_RESET', { title: 'Reset' });
    await setSteps('TRACK_RESET', [step('a'), step('b'), step('gone')]);
    await moveTo('TRACK_RESET', 'a', { state: 'done' });
    await moveTo('TRACK_RESET', 'b', { state: 'waiting', reason: 'the infra lock' });
    const { doneAt } = readMission('TRACK_RESET', home).steps[0];
    assert.equal((await setSteps('TRACK_RESET', [step('c', { state: 'now' }), step('b', { label: 'Renamed b' }), step('a', { state: 'now' })])).status, 200);
    assert.deepEqual(readMission('TRACK_RESET', home).steps, [
      { id: 'c', label: 'Step c', kind: 'check', holder: 'agent', state: 'now' },
      { id: 'b', label: 'Renamed b', kind: 'check', holder: 'agent', state: 'waiting', reason: 'the infra lock' },
      { id: 'a', label: 'Step a', kind: 'check', holder: 'agent', state: 'done', doneAt },
    ]);
    const plain = await post('/api/mission/TRACK_RESET', { steps: [] });
    assert.deepEqual([plain.status, plain.body.error], [400, 'the body has an unknown field: steps']);
    assert.equal(readMission('TRACK_RESET', home).steps.length, 3);
  });

  await check('a step of yours set waiting with an https link stores it as open, which a full read returns as stored and, its opens included, writes back unchanged; setting the track again keeps it while the step stays waiting and held by you when the write gives none, takes a new one, and drops it once the person holds it no more', async () => {
    await post('/api/mission/TRACK_OPEN', { title: 'Open' });
    const pr = 'https://github.com/a/b/pull/1';
    const atCap = `https://x.se/${long(487)}`;
    assert.equal((await setSteps('TRACK_OPEN', [
      step('click', { kind: 'click', holder: 'you', state: 'waiting', reason: 'approve it', open: pr }),
      step('cap', { kind: 'click', holder: 'you', state: 'waiting', reason: 'r', open: atCap }),
      step('later', { kind: 'click', holder: 'you' }),
      step('handed', { kind: 'click', holder: 'you', state: 'waiting', reason: 'r', open: pr }),
    ])).status, 200);
    const openOf = async () => Object.fromEntries(readMission('TRACK_OPEN', home).steps.map(s => [s.id, s.open]));
    assert.deepEqual(await openOf(), { click: pr, cap: atCap, later: undefined, handed: pr });
    const read = (await getJson('/api/mission/TRACK_OPEN?steps=1')).body.steps;
    assert.deepEqual(read.map(s => [s.id, s.open]), [['click', pr], ['cap', atCap], ['later', undefined], ['handed', pr]], 'a full read returns open as stored');
    assert.deepEqual(read[0].opens, [{ kind: 'link', href: pr, label: 'GitHub', host: 'github.com' }], 'setup: the read carries what the step opens');
    const stored = readMission('TRACK_OPEN', home).steps;
    assert.equal((await setSteps('TRACK_OPEN', read)).status, 200, 'a full read writes back as read');
    assert.deepEqual(readMission('TRACK_OPEN', home).steps, stored, 'its opens taken and dropped, the steps stored unchanged');
    const other = 'https://deploy.example.se/run/7';
    assert.equal((await setSteps('TRACK_OPEN', [
      step('click', { kind: 'click', holder: 'you', label: 'Renamed' }),
      step('cap', { kind: 'click', holder: 'you', open: other }),
      step('later', { kind: 'click', holder: 'you' }),
      step('handed', { kind: 'click', holder: 'agent' }),
    ])).status, 200);
    assert.deepEqual(await openOf(), { click: pr, cap: other, later: undefined, handed: undefined }, 'kept, replaced, and dropped once the person holds it no more');
  });

  await check('a link given on a step that is not waiting once its state is settled is a 400 naming the step and the field, writing nothing: a new step not waiting, a stored done step and a stored now step, whatever state the write gives', async () => {
    await post('/api/mission/TRACK_OPEN_KEPT', { title: 'Open kept' });
    const pr = 'https://github.com/a/b/pull/1';
    assert.equal((await setSteps('TRACK_OPEN_KEPT', [step('shipped', { holder: 'you' }), step('going', { holder: 'you' })])).status, 200);
    await moveTo('TRACK_OPEN_KEPT', 'shipped', { state: 'done' });
    await moveTo('TRACK_OPEN_KEPT', 'going', { state: 'now' });
    const stored = JSON.stringify(readMission('TRACK_OPEN_KEPT', home));
    for (const [what, steps, error] of [
      ['a new step to come', [step('shipped', { holder: 'you' }), step('going', { holder: 'you' }), step('new', { holder: 'you', open: pr })], 'steps[2] (new).open goes only on a waiting step, and it stays to-come'],
      ['a step stored done', [step('shipped', { holder: 'you', open: pr }), step('going', { holder: 'you' })], 'steps[0] (shipped).open goes only on a waiting step, and it stays done'],
      ['a step stored now, the write saying waiting', [step('shipped', { holder: 'you' }), step('going', { holder: 'you', state: 'waiting', reason: 'r', open: pr })], 'steps[1] (going).open goes only on a waiting step, and it stays now'],
    ]) {
      const r = await setSteps('TRACK_OPEN_KEPT', steps);
      assert.deepEqual([r.status, r.body.error], [400, error], what);
      assert.equal(JSON.stringify(readMission('TRACK_OPEN_KEPT', home)), stored, `${what}: nothing is stored`);
    }
  });

  await check('a link given in capitals or with spaces around it is stored as the https URL it names, by a track write and by a step move; a link a record stored raw, before links were stored as URLs, is stored as the URL it names when a track write keeps it, and dropped when it names no https URL', async () => {
    await post('/api/mission/TRACK_OPEN_CASE', { title: 'Open case' });
    assert.equal((await setSteps('TRACK_OPEN_CASE', [
      step('set', { kind: 'click', holder: 'you', state: 'waiting', reason: 'r', open: ' HTTPS://GitHub.com/a/b/pull/1 ' }),
      step('moved', { kind: 'click', holder: 'you' }),
    ])).status, 200);
    assert.equal((await moveTo('TRACK_OPEN_CASE', 'moved', { state: 'waiting', reason: 'r', open: 'Https://Deploy.example.se/run/7' })).status, 200);
    assert.deepEqual(readMission('TRACK_OPEN_CASE', home).steps.map(s => s.open), ['https://github.com/a/b/pull/1', 'https://deploy.example.se/run/7']);
    const record = readMission('TRACK_OPEN_CASE', home);
    const raw = { set: ' HTTPS://GitHub.com/o/r/pull/1', moved: 'http://deploy.example.se/run/7' };
    writeMission({ ...record, steps: record.steps.map(s => ({ ...s, open: raw[s.id] })) }, home);
    assert.equal((await setSteps('TRACK_OPEN_CASE', [
      step('set', { kind: 'click', holder: 'you' }),
      step('moved', { kind: 'click', holder: 'you' }),
    ])).status, 200);
    assert.deepEqual(readMission('TRACK_OPEN_CASE', home).steps.map(s => [s.state, s.open]), [['waiting', 'https://github.com/o/r/pull/1'], ['waiting', undefined]]);
  });

  await check('a step moves to now, to waiting with its reason, or to done with one call naming the work and the step, answering { key, track }; done is stamped once, and leaving done drops its time', async () => {
    await post('/api/mission/TRACK_MOVE', { title: 'Move' });
    await setSteps('TRACK_MOVE', [step('a', { holder: 'you' }), step('b')]);
    const now = await moveTo('TRACK_MOVE', 'a', { state: 'now' });
    assert.deepEqual(now.body, { key: 'TRACK_MOVE', track: { count: 2, done: 0, current: { n: 1, id: 'a', label: 'Step a', kind: 'check', holder: 'you', reads: 'agent', reason: null, pr: null, waitsOn: null } } });
    assert.deepEqual(await moveTo('TRACK_MOVE', 'a', { state: 'waiting' }), { status: 400, body: { error: 'a waiting step needs its reason' } });
    const waiting = await moveTo('TRACK_MOVE', 'a', { state: 'waiting', reason: 'the PM\'s yes on the plan' });
    assert.deepEqual([waiting.body.track.current.reads, waiting.body.track.current.reason], ['nobody', 'the PM\'s yes on the plan']);
    const before = Date.now();
    const done = await moveTo('TRACK_MOVE', 'a', { state: 'done' });
    assert.deepEqual([done.body.track.done, done.body.track.current.id], [1, 'b']);
    const first = readMission('TRACK_MOVE', home).steps[0];
    assert.deepEqual([first.state, first.reason], ['done', undefined], 'a move to done without a reason drops the old one');
    assert.ok(before <= Date.parse(first.doneAt) && Date.parse(first.doneAt) <= Date.now());
    moveStep('TRACK_MOVE', 'a', { state: 'done' }, { home, now: Date.now() + minutes(10) });
    assert.equal(readMission('TRACK_MOVE', home).steps[0].doneAt, first.doneAt, 'a repeated done keeps the first time');
    await moveTo('TRACK_MOVE', 'a', { state: 'now' });
    assert.equal(readMission('TRACK_MOVE', home).steps[0].doneAt, undefined, 'leaving done drops its time');
    assert.deepEqual(await moveTo('TRACK_MOVE', 'nope', { state: 'done' }), { status: 404, body: { error: 'step not found: nope' } });
    assert.deepEqual(await moveTo('TRACK_MOVE', 'b', { state: 'to-come' }), { status: 400, body: { error: 'state must be one of done, now, waiting' } });
  });

  await check('a merge step naming a PR joins the work\'s PR list and reads done once the watcher\'s fact reads that PR merged, at the time the board first recorded it, set once; a stored state never decides it, and a session\'s move is a 409', async () => {
    await post('/api/mission/TRACK_MERGE', { title: 'Merge' });
    const url = 'https://github.com/o/service/pull/31';
    const r = await setSteps('TRACK_MERGE', [step('merge', { kind: 'merge', holder: 'you', pr: url }), step('deploy', { kind: 'deploy' })]);
    assert.deepEqual([r.status, r.body.track.current.reads, r.body.track.current.pr], [200, 'nobody', 'service#31']);
    assert.deepEqual(readMission('TRACK_MERGE', home).prs, [{ repo: 'service', number: 31, url }]);
    const refused = await moveTo('TRACK_MERGE', 'merge', { state: 'done' });
    assert.deepEqual([refused.status, refused.body.error], [409, 'step merge is the merge of service#31: it is done when GitHub reads that PR merged']);
    await post('/api/mission/TRACK_MERGE', { prs: [] });
    assert.deepEqual(readMission('TRACK_MERGE', home).prs, [{ repo: 'service', number: 31, url }], 'a PR list written without it keeps the PR a merge step names');
    await post('/api/mission/TRACK_MERGE/facts', { prs: [{ repo: 'service', number: 31, state: 'green', head: 'abc123' }] });
    assert.deepEqual(await readsOf('TRACK_MERGE'), { merge: 'nobody', deploy: 'to-come' });
    const before = Date.now();
    await post('/api/mission/TRACK_MERGE/facts', { prs: [{ repo: 'service', number: 31, state: 'merged', head: 'abc123', checkedAt: '2026-01-01T00:00:00.000Z' }] });
    const after = Date.now();
    const full = (await getJson('/api/mission/TRACK_MERGE?steps=1')).body;
    const merged = full.steps[0];
    assert.deepEqual([merged.reads, merged.state, full.track.done, full.track.current.id], ['done', 'to-come', 1, 'deploy']);
    assert.ok(before <= Date.parse(merged.doneAt) && Date.parse(merged.doneAt) <= after, 'done at the time the board recorded the fact, not the fact\'s own checkedAt');
    recordPrFacts('TRACK_MERGE', { prs: [{ repo: 'service', number: 31, state: 'merged', head: 'abc123' }] }, { home, now: Date.now() + minutes(10) });
    assert.equal(getMissionView('TRACK_MERGE', { home, steps: true }).steps[0].doneAt, merged.doneAt, 'a later merged fact keeps the first time');
    assert.equal((await setSteps('TRACK_MERGE', [step('merge', { kind: 'merge', holder: 'you', pr: 'service#31' }), step('again', { kind: 'merge', pr: url })])).status, 200);
    assert.deepEqual(readMission('TRACK_MERGE', home).steps.map(s => s.pr), ['service#31', 'service#31'], 'a listed PR named either way is held by its list key, never listed twice');
    assert.equal(readMission('TRACK_MERGE', home).prs.length, 1);
    const dir = scratchHome('track-merge-stored');
    const stale = seed(dir, 'STORED_DONE', {
      prs: [{ repo: 'service', number: 5, url: 'https://github.com/o/service/pull/5' }],
      prFacts: [{ repo: 'service', number: 5, state: 'green', head: 'abc', checkedAt: iso(Date.now()) }],
      steps: [{ id: 'merge', label: 'Merge', kind: 'merge', holder: 'you', state: 'done', doneAt: iso(Date.now()), pr: 'service#5' }],
    });
    const view = missionView(stale, { home: dir, steps: true });
    assert.deepEqual([view.steps[0].reads, view.steps[0].doneAt, view.track.done], ['nobody', null, 0], 'a merge step stored done reads its PR\'s fact, still open');
  });

  await check('a merge step whose PR fact was stored merged before any first-seen time keeps one done time across facts rounds: the time it was stored at', () => {
    const dir = scratchHome('track-merge-seen-before');
    const storedAt = '2026-12-01T09:30:00.000Z';
    seed(dir, 'MERGED_BEFORE', {
      prs: [{ repo: 'sample-app', number: 7, url: 'https://github.com/o/sample-app/pull/7' }],
      prFacts: [{ repo: 'sample-app', number: 7, state: 'merged', head: 'abc', checkedAt: storedAt }],
      steps: [{ id: 'merge', label: 'Merge', kind: 'merge', holder: 'you', state: 'to-come', pr: 'sample-app#7' }],
    });
    const doneAt = () => getMissionView('MERGED_BEFORE', { home: dir, steps: true }).steps[0].doneAt;
    const round = at => recordPrFacts('MERGED_BEFORE', { prs: [{ repo: 'sample-app', number: 7, state: 'merged', head: 'abc', checkedAt: at }] }, { home: dir, now: Date.parse(at) });
    const read = [doneAt()];
    round('2026-12-14T10:00:00.000Z');
    read.push(doneAt());
    round('2026-12-14T10:02:00.000Z');
    read.push(doneAt());
    assert.deepEqual(read, [storedAt, storedAt, storedAt]);
  });

  await check('a step waiting on another work\'s step reads held until that step is done, then as it would without the wait; one waiting on a date reads clock until that date begins, then to come', async () => {
    await post('/api/mission/TRACK_UP', { title: 'Up' });
    await post('/api/mission/TRACK_DOWN', { title: 'Down' });
    await setSteps('TRACK_UP', [step('apply', { kind: 'apply' })]);
    const down = [step('deploy', { kind: 'deploy', holder: 'other', waitsOn: 'step:TRACK_UP/apply' }), step('later', { holder: 'clock', waitsOn: 'date:2999-12-31' }), step('past', { holder: 'clock', waitsOn: 'date:2000-01-01' })];
    assert.equal((await setSteps('TRACK_DOWN', down)).status, 200);
    const held = { deploy: 'held', later: 'clock', past: 'to-come' };
    assert.deepEqual(await readsOf('TRACK_DOWN'), held, 'read by key');
    assert.deepEqual(await listedReadsOf('TRACK_DOWN'), held, 'read in the list');
    await moveTo('TRACK_UP', 'apply', { state: 'done' });
    const freed = { deploy: 'to-come', later: 'clock', past: 'to-come' };
    assert.deepEqual(await readsOf('TRACK_DOWN'), freed, 'read by key');
    assert.deepEqual(await listedReadsOf('TRACK_DOWN'), freed, 'read in the list');
    const m = readMission('TRACK_DOWN', home);
    const midnight = new Date(2999, 11, 31).getTime();
    assert.equal(missionView(m, { home, now: midnight - 1, steps: true }).steps[1].reads, 'clock');
    assert.equal(missionView(m, { home, now: midnight, steps: true }).steps[1].reads, 'to-come');
  });

  await check('a wait naming a work or a step not stored, or a chain of waits back to itself, is taken at write and reads broken, read by key or in the list, until the chain reaches a done step', async () => {
    await post('/api/mission/TRACK_BROKEN_UP', { title: 'Broken up' });
    assert.equal((await setSteps('TRACK_BROKEN_UP', [step('apply')])).status, 200, 'setup: the work a step is missing from');
    await post('/api/mission/TRACK_BROKEN', { title: 'Broken' });
    const broken = [
      step('no-work', { waitsOn: 'step:TRACK_NO_SUCH_WORK/x' }),
      step('no-step', { waitsOn: 'step:TRACK_BROKEN_UP/nope' }),
      step('self', { waitsOn: 'step:self' }),
      step('free', { waitsOn: 'the vendor\'s reply' }),
    ];
    assert.equal((await setSteps('TRACK_BROKEN', broken)).status, 200);
    const reads = { 'no-work': 'broken', 'no-step': 'broken', self: 'broken', free: 'to-come' };
    assert.deepEqual(await readsOf('TRACK_BROKEN'), reads);
    assert.deepEqual(await listedReadsOf('TRACK_BROKEN'), reads);
    await post('/api/mission/TRACK_LOOP_A', { title: 'Loop A' });
    await post('/api/mission/TRACK_LOOP_B', { title: 'Loop B' });
    assert.equal((await setSteps('TRACK_LOOP_A', [step('p', { waitsOn: 'step:TRACK_LOOP_B/q' })])).status, 200);
    assert.equal((await setSteps('TRACK_LOOP_B', [step('q', { waitsOn: 'step:TRACK_LOOP_A/p' }), step('r')])).status, 200);
    assert.deepEqual([await readsOf('TRACK_LOOP_A'), await readsOf('TRACK_LOOP_B')], [{ p: 'broken' }, { q: 'broken', r: 'to-come' }]);
    assert.deepEqual([await listedReadsOf('TRACK_LOOP_A'), await listedReadsOf('TRACK_LOOP_B')], [{ p: 'broken' }, { q: 'broken', r: 'to-come' }]);
    await moveTo('TRACK_LOOP_B', 'q', { state: 'done' });
    assert.deepEqual(await readsOf('TRACK_LOOP_A'), { p: 'to-come' });
  });

  await check('a step that waits on a step carries link { key, id, n, label, title } to it, in the full list and on the current step of every read, and link null when that work or step is not stored; one waiting on a date, on text or on nothing carries none; a step waiting on an earlier open step of its own work reads to come, and holder clock with no wait reads clock for good', () => {
    const dir = scratchHome('track-links');
    const now = Date.parse('2026-12-14T12:00:00Z');
    seed(dir, 'LINK_UP', { title: 'Upstream', steps: [step('apply', { kind: 'apply' }), step('verify')] });
    seed(dir, 'LINK_RELEASED', { title: 'Released', state: 'released', steps: [step('x')] });
    seed(dir, 'LINK_DOWN', { title: 'Downstream', steps: [
      step('first', { holder: 'other', waitsOn: 'step:LINK_UP/verify' }),
      step('own', { holder: 'you', waitsOn: 'step:first' }),
      step('released', { waitsOn: 'step:LINK_RELEASED/x' }),
      step('no-step', { waitsOn: 'step:LINK_UP/nope' }),
      step('no-work', { waitsOn: 'step:LINK_NO_SUCH_WORK/x' }),
      step('date', { holder: 'clock', waitsOn: 'date:2999-12-31' }),
      step('text', { waitsOn: 'the vendor\'s reply' }),
      step('clock', { holder: 'clock' }),
    ] });
    const up = { key: 'LINK_UP', id: 'verify', n: 2, label: 'Step verify', title: 'Upstream' };
    const full = missionsOverview({ home: dir, now, steps: true }).missions.find(v => v.key === 'LINK_DOWN');
    assert.deepEqual(full.steps.map(s => [s.id, s.reads, 'link' in s ? s.link : 'no link']), [
      ['first', 'held', up],
      ['own', 'to-come', { key: 'LINK_DOWN', id: 'first', n: 1, label: 'Step first', title: 'Downstream' }],
      ['released', 'held', { key: 'LINK_RELEASED', id: 'x', n: 1, label: 'Step x', title: 'Released' }],
      ['no-step', 'broken', null],
      ['no-work', 'broken', null],
      ['date', 'clock', 'no link'],
      ['text', 'to-come', 'no link'],
      ['clock', 'clock', 'no link'],
    ]);
    assert.deepEqual(full.track.current.link, up, 'the current step, in the list');
    const m = readMission('LINK_DOWN', dir);
    assert.deepEqual(missionView(m, { home: dir, now }).track.current.link, up, 'the current step, read by key without the list');
    assert.equal(missionView(m, { home: dir, now: Date.parse('2999-12-31T23:00:00Z'), steps: true }).steps.find(s => s.id === 'clock').reads, 'clock', 'no date ever frees it');
  });

  {
    const dir = scratchHome('track-readings');
    const now = Date.parse('2026-12-15T12:00:00Z');
    const pid = 7001;
    const owed = seedBoard(dir, 'b_readings_owed', now, [{}]);
    const sent = seedBoard(dir, 'b_readings_sent', now, [{ status: 'sent', sentAt: iso(now) }]);
    const abandoned = seedBoard(dir, 'b_readings_left', now, [{ status: 'abandoned' }]);
    const github = 'https://github.com/o/service/pull/7';
    const elsewhere = 'https://console.example.com/approve?id=7';
    const linked = (open = github) => step('go', { holder: 'you', state: 'waiting', reason: 'approve it', open });
    const plain = step('go', { holder: 'you' });
    const bound = (seenAgo = minutes(1)) => ({ pid, id: 's-read', startedAt: iso(now - minutes(60)), seenAt: iso(now - seenAgo) });
    const listedAs = status => ({ at: now, sessions: [{ id: 's-read', pid, procStart: null, kind: 'bg', status, since: now }] });
    const later = [step('after'), step('you-later', { holder: 'you' }), step('waits-later', { holder: 'you', state: 'waiting', reason: 'a yes' }), step('other-later', { holder: 'other' })];
    seed(dir, 'READ_UP', { steps: [step('up')] });
    const viewOf = (fields, { current = plain, steps = null, isAlive = () => true, listed = null } = {}) => missionView(
      { key: 'READ', title: 'Read', phase: 'direct', state: 'working', prs: [], boards: [], session: null, ...fields, steps: steps ?? [step('built', { state: 'done' }), current, ...later] },
      { home: dir, now, isAlive, listed, steps: true });

    await check('the PM\'s current step reads you while a round of its work is owed or by its own https link, else what its session does: preparing while busy, or heard from inside the stall limit with the watcher down; queued; idle while open; nobody once ended, parked, silent, with no session or retired; every later step reads to come', () => {
      const rows = [
        ['a round owed, no session', { boards: [owed] }, {}, 'you'],
        ['its round sent', { boards: [sent] }, {}, 'nobody'],
        ['its round abandoned', { boards: [abandoned] }, {}, 'nobody'],
        ['stored waiting with its link, no round', {}, { current: linked() }, 'you'],
        ['stored waiting with an http link', {}, { current: linked('http://console.example.com/approve') }, 'nobody'],
        ['a round owed, the step on a date not reached', { boards: [owed] }, { current: step('go', { holder: 'you', waitsOn: 'date:2099-01-01' }) }, 'you'],
        ['a round owed, the step on another work\'s step not done', { boards: [owed] }, { current: step('go', { holder: 'you', waitsOn: 'step:READ_UP/up' }) }, 'you'],
        ['stored waiting with its link and a date not reached', {}, { current: step('go', { holder: 'you', state: 'waiting', reason: 'approve it', open: github, waitsOn: 'date:2099-01-01' }) }, 'you'],
        ['stored waiting with its link in capitals and a space before it, as a record written before links were stored as URLs', {}, { current: linked(' HTTPS://GitHub.com/o/service/pull/7') }, 'you'],
        ['its session listed busy', { session: bound() }, { listed: listedAs('busy') }, 'preparing'],
        ['its session listed idle', { session: bound() }, { listed: listedAs('idle') }, 'idle'],
        ['stored waiting with no link and no round, its session open', { session: bound() }, { current: step('go',{ holder: 'you', state: 'waiting', reason: 'a yes' }), listed: listedAs('idle') }, 'idle'],
        ['the watcher down, heard from inside the stall limit', { session: bound(STALL_SILENCE_MS - minutes(1)) }, {}, 'preparing'],
        ['the watcher down, silent past the stall limit', { session: bound(STALL_SILENCE_MS + minutes(1)) }, {}, 'nobody'],
        ['queued for launch', { state: 'queued' }, {}, 'queued'],
        ['its session ended', { session: bound() }, { isAlive: () => false }, 'nobody'],
        ['parked, its process still listed busy', { state: 'parked', session: bound() }, { listed: listedAs('busy') }, 'nobody'],
        ['no session', {}, {}, 'nobody'],
        ['retired, its session busy', { retiredAt: iso(now - minutes(5)), session: bound() }, { listed: listedAs('busy') }, 'nobody'],
        ['retired, a round owed', { retiredAt: iso(now - minutes(5)), boards: [owed] }, {}, 'nobody'],
        ['retired, its link', { retiredAt: iso(now - minutes(5)) }, { current: linked() }, 'nobody'],
      ];
      for (const [what, fields, opts, reads] of rows) {
        assert.deepEqual(viewOf(fields, opts).steps.map(s => s.reads), ['done', reads, 'to-come', 'to-come', 'to-come', 'to-come'], what);
      }
      assert.deepEqual(viewOf({}, { current: linked(' HTTPS://GitHub.com/o/service/pull/7') }).track.current.opens, [{ kind: 'link', href: github, label: 'GitHub', host: 'github.com' }], 'a link in capitals opens the URL it names');
      const unlinked = viewOf({}, { current: linked('http://console.example.com/approve') });
      assert.deepEqual(['open' in unlinked.steps[1], 'open' in unlinked.track.current], [false, false], 'an http link comes back on no step');
      const reasoned = viewOf({}, { current: step('go', { holder: 'you', state: 'waiting', reason: 'a yes' }) }).track.current;
      assert.deepEqual([reasoned.reads, reasoned.reason], ['nobody', 'a yes'], 'a step waiting with no link and no round keeps its reason');
    });

    await check('a step the PM holds stored waiting with its https link reads you wherever it sits, an agent\'s earlier step keeping its own reading, and a round owed yellows only the current step; on a retired work nothing reads you and the agent\'s current step reads nobody', () => {
      const steps = [step('ship', { state: 'now' }), step('later-link', { holder: 'you', state: 'waiting', reason: 'approve it', open: github }),
        step('later-plain', { holder: 'you', state: 'waiting', reason: 'a yes' }), step('later-you', { holder: 'you' }), step('later-agent')];
      for (const boards of [[], [owed]]) {
        assert.deepEqual(viewOf({ boards }, { steps }).steps.map(s => s.reads), ['agent', 'you', 'to-come', 'to-come', 'to-come'], `${boards.length} rounds owed`);
      }
      assert.deepEqual(viewOf({ retiredAt: iso(now - minutes(5)) }, { steps }).steps.map(s => s.reads), ['nobody', 'to-come', 'to-come', 'to-come', 'to-come'], 'retired: its agent\'s current step reads nobody, the link to-come');
    });

    await check('a step reading you carries opens, its link first, labelled GitHub only on the host github.com, then the owed round as its board\'s page; the current step carries them and its link too; no other step carries opens', () => {
      const ghLink = { kind: 'link', href: github, label: 'GitHub', host: 'github.com' };
      const board = { kind: 'board', href: `/b/${owed.id}#round:1`, label: 'Board' };
      const both = viewOf({ boards: [owed] }, { current: linked() });
      assert.deepEqual([both.steps[1].opens, both.steps[1].open, both.track.current.opens, both.track.current.open], [[ghLink, board], github, [ghLink, board], github]);
      assert.deepEqual(viewOf({}, { current: linked() }).track.current.opens, [ghLink]);
      assert.deepEqual(viewOf({ boards: [owed] }).track.current.opens, [board]);
      assert.deepEqual(viewOf({}, { current: linked(elsewhere) }).track.current.opens, [{ kind: 'link', href: elsewhere, label: 'Link', host: 'console.example.com' }]);
      assert.deepEqual(viewOf({}, { current: linked('https://gist.github.com/o/1') }).track.current.opens.map(o => [o.label, o.host]), [['Link', 'gist.github.com']]);
      const rest = viewOf({ boards: [owed] }, { current: linked() }).steps.filter(s => s.reads !== 'you');
      assert.deepEqual(rest.map(s => 'opens' in s), [false, false, false, false, false]);
      assert.equal('opens' in viewOf({ session: bound() }, { listed: listedAs('busy') }).track.current, false, 'a preparing step opens nothing');
    });

    await check('a work whose step waits by its link alone reads needs-you and asking, and holds no working slot; a released or retired one with the same step does not', () => {
      const ac = scratchHome('track-link-asks');
      const linkStep = [linked()];
      seed(ac, 'LINK_ONLY', { session: { pid: 7101, startedAt: iso(now), seenAt: iso(now) }, steps: linkStep });
      seed(ac, 'PLAIN', { session: { pid: 7102, startedAt: iso(now), seenAt: iso(now) }, steps: [plain] });
      seed(ac, 'LINK_RELEASED', { state: 'released', releasedAt: iso(now), steps: linkStep });
      seed(ac, 'LINK_RETIRED', { retiredAt: iso(now - minutes(5)), steps: linkStep });
      const overview = missionsOverview({ home: ac, now, all: true, isAlive: () => true });
      const byKey = Object.fromEntries(overview.missions.map(v => [v.key, [v.view, v.asking]]));
      assert.deepEqual(byKey, { LINK_ONLY: ['needs-you', true], PLAIN: ['working', false], LINK_RELEASED: ['released', false], LINK_RETIRED: ['waiting', false] });
      assert.deepEqual(overview.live, { working: 1, alive: 2 }, 'the link-only work holds an alive slot and no working one');
      assert.equal(deriveState(readMission('LINK_ONLY', ac), { home: ac, now, isAlive: () => true }), 'needs-you');
    });
  }

  await check('a doneAt given beside a state other than done is taken and dropped, as a full read writes back', async () => {
    await post('/api/mission/TRACK_DONE_AT', { title: 'Done at' });
    const at = '2026-12-01T10:00:00.000Z';
    assert.equal((await setSteps('TRACK_DONE_AT', [step('a', { state: 'now', doneAt: at }), step('b', { doneAt: at }), step('c', { state: 'done', doneAt: at })])).status, 200);
    assert.deepEqual(readMission('TRACK_DONE_AT', home).steps.map(s => [s.id, s.state, s.doneAt]), [['a', 'now', undefined], ['b', 'to-come', undefined], ['c', 'done', at]]);
  });

  await check('one PR a merge step names by its URL and the session\'s PR list as <owner>/<repo>#<number> is stored once, the step pointed at the list\'s entry and still done at the time the board first saw it merged, a fact under the list\'s name keeping it so; a step naming it <owner>/<repo>#<number> or <repo>#<number> holds that entry', async () => {
    await post('/api/mission/TRACK_TWO_NAMES', { title: 'Two names' });
    const url = 'https://github.com/acme/api/pull/26';
    assert.equal((await setSteps('TRACK_TWO_NAMES', [step('merge', { kind: 'merge', holder: 'you', pr: url }), step('deploy', { kind: 'deploy' })])).status, 200);
    await post('/api/mission/TRACK_TWO_NAMES/facts', { prs: [{ repo: 'api', number: 26, state: 'merged', head: 'abc123' }] });
    const mergeRead = async () => {
      const s = (await getJson('/api/mission/TRACK_TWO_NAMES?steps=1')).body.steps[0];
      return [s.reads, s.doneAt];
    };
    const [, doneAt] = await mergeRead();
    assert.ok(doneAt, 'setup: the merge step reads done');
    assert.equal((await post('/api/mission/TRACK_TWO_NAMES', { prs: [{ repo: 'acme/api', number: 26, url }] })).status, 200);
    const m = readMission('TRACK_TWO_NAMES', home);
    assert.deepEqual([m.prs, m.steps[0].pr], [[{ repo: 'acme/api', number: 26, url }], 'acme/api#26']);
    assert.deepEqual(await mergeRead(), ['done', doneAt]);
    recordPrFacts('TRACK_TWO_NAMES', { prs: [{ repo: 'acme/api', number: 26, state: 'merged', head: 'abc123' }] }, { home, now: Date.now() + minutes(10) });
    assert.deepEqual(await mergeRead(), ['done', doneAt], 'the watcher\'s next fact, under the list\'s name');
    const again = [step('merge', { kind: 'merge', holder: 'you', pr: 'acme/api#26' }), step('bare', { kind: 'merge', pr: 'api#26' }), step('deploy', { kind: 'deploy', pr: 'acme/api#26' })];
    assert.equal((await setSteps('TRACK_TWO_NAMES', again)).status, 200);
    const after = readMission('TRACK_TWO_NAMES', home);
    assert.deepEqual([after.steps.map(s => s.pr), after.prs.length], [['acme/api#26', 'acme/api#26', 'acme/api#26'], 1]);
  });

  await check('a merge step naming acme/api#26 by its URL and a listed other/api#26 stay two PRs, on a track write and on an upsert, the step tied to its own and reading its own fact', async () => {
    const acme = 'https://github.com/acme/api/pull/26';
    const other = { repo: 'other/api', number: 26, url: 'https://github.com/other/api/pull/26' };
    await post('/api/mission/TRACK_TWO_OWNERS', { title: 'Two owners', prs: [other] });
    assert.equal((await setSteps('TRACK_TWO_OWNERS', [step('merge', { kind: 'merge', holder: 'you', pr: acme })])).status, 200);
    const own = { repo: 'api', number: 26, url: acme };
    const stored = () => {
      const m = readMission('TRACK_TWO_OWNERS', home);
      return [m.prs, m.steps[0].pr];
    };
    assert.deepEqual(stored(), [[other, own], 'api#26']);
    await post('/api/mission/TRACK_TWO_OWNERS/facts', { prs: [{ repo: 'other/api', number: 26, state: 'merged', head: 'abc123' }] });
    assert.equal((await getJson('/api/mission/TRACK_TWO_OWNERS?steps=1')).body.steps[0].reads, 'nobody', 'the other owner\'s merge ticks nothing');
    assert.equal((await post('/api/mission/TRACK_TWO_OWNERS', { prs: [other] })).status, 200);
    assert.deepEqual(stored(), [[other, own], 'api#26']);
  });

  await check('a work\'s read and the list carry track { count, done, current } and no steps, a work with no track track null; ?steps=1 adds every step, its stored fields with n, doneAt and reads', async () => {
    await post('/api/mission/TRACK_NONE', { title: 'None' });
    await post('/api/mission/TRACK_READ', { title: 'Track read' });
    assert.equal((await setSteps('TRACK_READ', [
      step('build', { state: 'done' }),
      step('apply', { kind: 'apply', holder: 'you', reason: 'plan reviewed', pr: 'infra#12' }),
      step('deploy', { kind: 'deploy', state: 'now' }),
    ])).status, 200);
    const { doneAt } = readMission('TRACK_READ', home).steps[0];
    const track = { count: 3, done: 1, current: { n: 2, id: 'apply', label: 'Step apply', kind: 'apply', holder: 'you', reads: 'nobody', reason: 'plan reviewed', pr: 'infra#12', waitsOn: null } };
    const steps = [
      { n: 1, id: 'build', label: 'Step build', kind: 'check', holder: 'agent', state: 'done', doneAt, reads: 'done' },
      { n: 2, id: 'apply', label: 'Step apply', kind: 'apply', holder: 'you', state: 'to-come', reason: 'plan reviewed', pr: 'infra#12', doneAt: null, reads: 'nobody' },
      { n: 3, id: 'deploy', label: 'Step deploy', kind: 'deploy', holder: 'agent', state: 'now', doneAt: null, reads: 'agent' },
    ];
    const one = (await getJson('/api/mission/TRACK_READ')).body;
    assert.deepEqual([one.track, 'steps' in one], [track, false]);
    assert.deepEqual((await getJson('/api/mission/TRACK_READ?steps=1')).body.steps, steps);
    const listed = (await getJson('/api/missions')).body.missions;
    const inList = listed.find(m => m.key === 'TRACK_READ');
    assert.deepEqual([inList.track, 'steps' in inList], [track, false]);
    assert.deepEqual([listed.find(m => m.key === 'TRACK_NONE').track, listed.some(m => 'steps' in m)], [null, false]);
    const full = (await getJson('/api/missions?steps=1')).body.missions;
    assert.deepEqual(full.find(m => m.key === 'TRACK_READ').steps, steps);
    assert.deepEqual(full.find(m => m.key === 'TRACK_NONE').steps, []);
    assert.deepEqual((await getJson('/api/mission/TRACK_NONE')).body.track, null);
  });

  await check('bin/track.mjs sets a track from stdin or a file, moves a step and shows the list through the daemon, each on one JSON line; a refusal prints the fault and exits 2, bad usage 64, no daemon 3 board down', async () => {
    const run = (args, { input = '', atPort = port } = {}) => new Promise(resolve => {
      const child = execFile(process.execPath, [trackBin, ...args], { env: { ...process.env, CLAUDE_BOARD_PORT: String(atPort), CLAUDE_CODE_SESSION_ID: 'cli-session' } },
        (err, stdout, stderr) => resolve({ code: err ? err.code : 0, stdout, stderr }));
      child.stdin.end(input);
    });
    await post('/api/mission/TRACK_CLI', { title: 'CLI' });
    const set = await run(['set', 'TRACK_CLI', '-'], { input: JSON.stringify([step('a', { holder: 'you' }), step('b')]) });
    assert.equal(set.code, 0, set.stderr);
    assert.deepEqual(set.stdout.split('\n'), [JSON.stringify({ key: 'TRACK_CLI', track: { count: 2, done: 0, current: { n: 1, id: 'a', label: 'Step a', kind: 'check', holder: 'you', reads: 'nobody', reason: null, pr: null, waitsOn: null } } }), '']);
    const file = path.join(scratchHome('track-cli'), 'steps.json');
    writeFileSync(file, JSON.stringify({ steps: [step('a', { holder: 'you' }), step('b'), step('c')] }));
    const fromFile = await run(['set', 'TRACK_CLI', file]);
    assert.deepEqual([fromFile.code, JSON.parse(fromFile.stdout).track.count], [0, 3]);
    const moved = await run(['step', 'TRACK_CLI', 'a', 'waiting', 'the', 'PM\'s', 'yes']);
    assert.deepEqual([moved.code, JSON.parse(moved.stdout).track.current.reason], [0, 'the PM\'s yes']);
    const shown = await run(['show', 'TRACK_CLI']);
    const shownBody = JSON.parse(shown.stdout);
    assert.deepEqual([shown.code, Object.keys(shownBody), shownBody.steps.map(s => [s.id, s.reads])], [0, ['key', 'track', 'steps'], [['a', 'nobody'], ['b', 'to-come'], ['c', 'to-come']]]);
    const stored = JSON.stringify(readMission('TRACK_CLI', home));
    const refused = await run(['set', 'TRACK_CLI', '-'], { input: JSON.stringify([step('a', { kind: 'ship' })]) });
    assert.deepEqual([refused.code, refused.stdout, refused.stderr], [2, '', 'track: refused (400): steps[0] (a).kind must be one of merge, apply, deploy, script, click, check\n']);
    assert.equal(JSON.stringify(readMission('TRACK_CLI', home)), stored, 'a refused set stores nothing');
    for (const args of [[], ['step', 'TRACK_CLI', 'a', 'sideways'], ['show'], ['set', 'TRACK_CLI']]) {
      assert.equal((await run(args)).code, 64, `usage: ${args.join(' ')}`);
    }
    assert.equal((await run(['set', 'TRACK_CLI', '-'], { input: 'not json' })).code, 64, 'a steps file that does not read as JSON');
    const pr = 'https://github.com/a/b/pull/1';
    const linked = await run(['step', 'TRACK_CLI', 'a', 'waiting', '--open', pr, 'approve', 'it']);
    assert.equal(linked.code, 0, linked.stderr);
    assert.deepEqual([readMission('TRACK_CLI', home).steps[0].open, readMission('TRACK_CLI', home).steps[0].reason], [pr, 'approve it']);
    const linkedRecord = JSON.stringify(readMission('TRACK_CLI', home));
    for (const [args, error] of [
      [['step', 'TRACK_CLI', 'a', 'waiting', '--open', 'http://github.com/a/b/pull/1', 'r'], 'open must be an https link'],
      [['step', 'TRACK_CLI', 'a', 'waiting', '--open', `https://x.se/${long(488)}`, 'r'], 'open is over 500 characters'],
      [['step', 'TRACK_CLI', 'b', 'waiting', '--open', pr, 'r'], 'open goes only on a step held by you'],
      [['step', 'TRACK_CLI', 'a', 'done', '--open', pr], 'open goes only with a waiting move'],
    ]) {
      const r = await run(args);
      assert.deepEqual([r.code, r.stdout, r.stderr], [2, '', `track: refused (400): ${error}\n`], args.join(' '));
      assert.equal(JSON.stringify(readMission('TRACK_CLI', home)), linkedRecord, `${args.join(' ')}: nothing is stored`);
    }
    for (const move of [['waiting', 'still', 'waiting'], ['now'], ['done']]) {
      assert.equal((await run(['step', 'TRACK_CLI', 'a', 'waiting', '--open', pr, 'r'])).code, 0);
      assert.equal((await run(['step', 'TRACK_CLI', 'a', ...move])).code, 0);
      assert.equal(readMission('TRACK_CLI', home).steps[0].open, undefined, `a move to ${move[0]} without --open drops the link`);
    }
    assert.equal((await run(['step', 'TRACK_CLI', 'a', 'waiting', '--open'])).code, 64, 'usage: --open with no url');
    const worded = await run(['step', 'TRACK_CLI', 'a', 'waiting', '--open', pr, 'drop', 'the', '--open', 'flag']);
    assert.equal(worded.code, 0, worded.stderr);
    assert.deepEqual([readMission('TRACK_CLI', home).steps[0].open, readMission('TRACK_CLI', home).steps[0].reason], [pr, 'drop the --open flag'], '--open is read only right after the state');
    const down = await run(['show', 'TRACK_CLI'], { atPort: await freePort() });
    assert.deepEqual([down.code, down.stdout], [3, 'board down\n']);
  });

  // --- hand-started work ---------------------------------------------------------------

  const listedEntry = (id, pid, procStart) => ({ id, pid, procStart, kind: 'interactive', jobId: null, cwd: '/Users/pm/work', login: null, name: null, status: 'idle', reason: null });
  const listSessions = entries => post('/api/sessions', { intervalMs: 30_000, sessions: entries });

  await check('a track write on a key with no record, from a session the watcher lists by a process it runs under or by its id, starts a hand-started work: titled by its key, marked, bound to that session, the boards it posted and no mission holds linked, so its open round is the work\'s and its next round lands there; with no session, the watcher down or no listed match a 404 naming which, writing nothing', async () => {
    const tab = liveProcess();
    const other = liveProcess();
    const start = '2026-12-14T08:00:00Z';
    const ask = { blocks: [{ kind: 'question', prompt: 'Which way?', widget: 'single', options: [{ label: 'Left' }] }], session: { pid: tab.pid, procStart: start } };
    try {
      assert.equal((await listSessions([listedEntry('hand-tab', tab.pid, start), listedEntry('hand-by-id', other.pid, start)])).status, 200);
      const posted = await post('/api/board', { title: 'A hand tab round', ...ask });
      assert.equal(posted.status, 200, JSON.stringify(posted.body));

      for (const [session, missing] of [
        [undefined, 'the write names no session to start it for'],
        [{ id: 'nobody', under: [{ pid: tab.pid, procStart: '2026-12-14T07:00:00Z' }] }, 'no session the session watcher lists is the writer, by its id or a process it runs under'],
      ]) {
        const r = await post('/api/mission/HAND_START/track', { steps: [step('a')], ...(session ? { session } : {}) });
        assert.deepEqual([r.status, r.body.error], [404, `mission not found: HAND_START, and ${missing}`]);
      }
      assert.throws(() => setTrack('HAND_START', { steps: [step('a')], session: { id: 'hand-tab' } }, { home, listed: null }),
        { status: 404, message: 'mission not found: HAND_START, and the session watcher reads down, so no session it lists can start it' });
      assert.equal(readMission('HAND_START', home), null, 'a refused write makes no record');

      // Nearest first, its shell and then the session's process; the id bound is the one the watcher lists.
      const under = [{ pid: 1, procStart: '2026-12-14T07:59:00Z' }, { pid: tab.pid, procStart: start }];
      const r = await post('/api/mission/HAND_START/track', { steps: [step('a', { holder: 'you' }), step('b')], session: { id: 'stale-id', under } });
      assert.equal(r.status, 200, JSON.stringify(r.body));
      const m = readMission('HAND_START', home);
      assert.deepEqual([m.title, m.phase, m.state, m.handStarted], ['HAND_START', 'grill', 'waiting', true]);
      assert.deepEqual([m.session.id, m.session.pid, m.session.procStart], ['hand-tab', tab.pid, start]);
      assert.deepEqual(m.boards.map(b => b.id), [posted.body.boardId]);
      const view = (await getJson('/api/mission/HAND_START')).body;
      assert.deepEqual([view.handStarted, view.view, view.waiting.board, view.track.count], [true, 'needs-you', posted.body.boardId, 2]);
      const next = await post('/api/board', { title: 'Its next round', ...ask });
      assert.deepEqual([next.status, next.body.boardId], [200, posted.body.boardId], 'its next round lands on the board it was on');

      assert.equal((await post('/api/mission/HAND_START/track', { steps: [step('a', { holder: 'you' })], session: { id: 'hand-tab', under } })).status, 200, 'its own work it sets again');
      assert.equal(readMission('HAND_START', home).handStarted, true, 'a track write keeps the mark');
      assert.deepEqual(await post('/api/mission/HAND_START', { handStarted: false }), { status: 400, body: { error: 'the body has an unknown field: handStarted' } });

      const byId = await post('/api/mission/HAND_BY_ID/track', { steps: [step('a')], session: { id: 'hand-by-id', under: [] } });
      assert.equal(byId.status, 200, JSON.stringify(byId.body));
      assert.deepEqual([readMission('HAND_BY_ID', home).session.pid, readMission('HAND_BY_ID', home).boards], [other.pid, []]);
      assert.equal('handStarted' in (await getJson('/api/mission/TRACK_SET')).body, false, 'a mission\'s view carries no mark');
    } finally {
      await listSessions([]);
      await endProcess(tab);
      await endProcess(other);
    }
  });

  await check('a session bound to a mission that sets a track on another key, stored or not, is a 409 naming that mission and writes nothing, named by its id or by a process it runs under; on its own mission it writes', async () => {
    const tab = liveProcess();
    const start = '2026-12-14T09:00:00Z';
    try {
      assert.equal((await listSessions([listedEntry('bound-tab', tab.pid, start)])).status, 200);
      assert.equal((await post('/api/mission/BOUND_TRACK/join', { id: 'bound-tab', pid: tab.pid, procStart: start })).status, 200);
      const stored = JSON.stringify(readMission('TRACK_SET', home));
      for (const key of ['TRACK_SET', 'BOUND_TRACK_OTHER']) {
        for (const session of [{ id: 'bound-tab' }, { under: [{ pid: tab.pid, procStart: start }] }]) {
          const r = await post(`/api/mission/${key}/track`, { steps: [step('a')], session });
          assert.deepEqual(r, { status: 409, body: { error: 'this session is bound to mission BOUND_TRACK: it sets no other work\'s track', mission: 'BOUND_TRACK' } }, `${key} ${JSON.stringify(session)}`);
        }
      }
      assert.deepEqual([JSON.stringify(readMission('TRACK_SET', home)), readMission('BOUND_TRACK_OTHER', home)], [stored, null]);
      assert.equal((await post('/api/mission/BOUND_TRACK/track', { steps: [step('a')], session: { id: 'bound-tab' } })).status, 200);
      assert.equal(readMission('BOUND_TRACK', home).handStarted, undefined, 'a mission\'s own track write marks nothing');
    } finally {
      await listSessions([]);
      await endProcess(tab);
    }
  });

  await check('a hand-started work\'s tab sets a second work\'s track once the first\'s steps are done, and joins a mission once the second\'s are, its binding moving each time and each finished work giving the session up as a leave records it; while a step is open each is a 409 naming the work that holds it', async () => {
    const tab = liveProcess();
    const start = '2026-12-14T10:00:00Z';
    const session = { id: 'two-works', under: [{ pid: tab.pid, procStart: start }] };
    const join = { id: 'two-works', pid: tab.pid, procStart: start };
    const bindingKey = async () => (await getJson('/api/binding?id=two-works')).body.key;
    try {
      assert.equal((await listSessions([listedEntry('two-works', tab.pid, start)])).status, 200);
      assert.equal((await post('/api/mission/HAND_FIRST/track', { steps: [step('a', { holder: 'you' })], session })).status, 200);
      assert.deepEqual(await post('/api/mission/HAND_SECOND/track', { steps: [step('b')], session }),
        { status: 409, body: { error: 'this session is bound to mission HAND_FIRST: it sets no other work\'s track', mission: 'HAND_FIRST' } });
      assert.deepEqual([(await post('/api/mission/HAND_JOINED/join', join)).body.mission, await bindingKey()], ['HAND_FIRST', 'HAND_FIRST']);

      await moveTo('HAND_FIRST', 'a', { state: 'done' });
      assert.equal(await bindingKey(), null, 'a hand-started work with no step left binds no one');
      const second = await post('/api/mission/HAND_SECOND/track', { steps: [step('b')], session });
      assert.equal(second.status, 200, JSON.stringify(second.body));
      assert.deepEqual([readMission('HAND_SECOND', home).handStarted, readMission('HAND_SECOND', home).session.id, await bindingKey()], [true, 'two-works', 'HAND_SECOND']);
      const leftShape = key => {
        const s = readMission(key, home).session;
        return [Object.keys(s).sort(), s.ended];
      };
      const gaveUp = [['ended', 'leftAt'], { pid: tab.pid, procStart: start, id: 'two-works' }];
      assert.deepEqual(leftShape('HAND_FIRST'), gaveUp, 'the first work gives the session up');
      assert.deepEqual((await post('/api/mission/HAND_JOINED/join', join)).body.mission, 'HAND_SECOND');

      await moveTo('HAND_SECOND', 'b', { state: 'done' });
      assert.equal((await post('/api/mission/HAND_JOINED/join', join)).status, 200);
      assert.equal(await bindingKey(), 'HAND_JOINED');
      assert.deepEqual(leftShape('HAND_SECOND'), gaveUp, 'a join has the second give it up');
    } finally {
      await listSessions([]);
      await endProcess(tab);
    }
  });

  await check('a tab that takes a mission over once its hand-started work is finished is given up by that work when the mission\'s session leaves and binds it; a step of the work reopened later parks it and leaves the tab\'s writes on the mission taken', async () => {
    const tab = liveProcess();
    const owner = liveProcess();
    const start = '2026-12-14T10:45:00Z';
    const session = { id: 'take-tab', under: [{ pid: tab.pid, procStart: start }] };
    const ownerRef = { id: 'take-owner', pid: owner.pid, procStart: start };
    try {
      assert.equal((await listSessions([listedEntry('take-tab', tab.pid, start), listedEntry('take-owner', owner.pid, start)])).status, 200);
      assert.equal((await post('/api/mission/HAND_TAKE/track', { steps: [step('a')], session })).status, 200);
      await moveTo('HAND_TAKE', 'a', { state: 'done' });
      assert.equal((await post('/api/mission/TAKE_OVER/join', ownerRef)).status, 200);
      assert.equal((await post('/api/mission/TAKE_OVER/join', { id: 'take-tab', pid: tab.pid, procStart: start, takeover: true })).status, 202);
      assert.equal((await post('/api/mission/TAKE_OVER/leave', ownerRef)).status, 200);
      const given = readMission('HAND_TAKE', home).session;
      assert.deepEqual([Object.keys(given).sort(), given.ended], [['ended', 'leftAt'], { pid: tab.pid, procStart: start, id: 'take-tab' }]);
      assert.equal((await moveTo('HAND_TAKE', 'a', { state: 'now' })).status, 200);
      assert.deepEqual([(await getJson('/api/mission/HAND_TAKE')).body.view, (await getJson('/api/binding?id=take-tab')).body.key], ['parked', 'TAKE_OVER']);
      assert.equal((await post('/api/mission/TAKE_OVER/track', { steps: [step('b')], session })).status, 200);
    } finally {
      await listSessions([]);
      await endProcess(tab);
      await endProcess(owner);
    }
  });

  await check('a hand-started work whose last step is done reads released and leaves the list while its session still runs, that session a tab\'s card again; a step reopened by a move or added by a track write before the tab moves on lists the work at its stored state and binds the tab again, its card again; reopened after the tab set another work\'s track it reads parked, listed, binding no one, the tab the other work\'s and its writes there taken', async () => {
    const tab = liveProcess();
    const start = '2026-12-14T10:30:00Z';
    const session = { id: 'reopen-tab', under: [{ pid: tab.pid, procStart: start }] };
    const bindingKey = async () => (await getJson('/api/binding?id=reopen-tab')).body.key;
    const page = async () => {
      const { missions, tabs } = (await getJson('/api/missions')).body;
      const card = missions.find(v => v.key === 'HAND_REOPEN');
      return [card ? card.view : null, tabs.some(t => t.id === 'reopen-tab')];
    };
    try {
      assert.equal((await listSessions([listedEntry('reopen-tab', tab.pid, start)])).status, 200);
      assert.equal((await post('/api/mission/HAND_REOPEN/track', { steps: [step('a')], session })).status, 200);
      assert.deepEqual([await page(), await bindingKey()], [['waiting', false], 'HAND_REOPEN']);

      await moveTo('HAND_REOPEN', 'a', { state: 'done' });
      assert.deepEqual([await page(), await bindingKey(), (await getJson('/api/mission/HAND_REOPEN')).body.view], [[null, true], null, 'released']);
      assert.equal((await moveTo('HAND_REOPEN', 'a', { state: 'now' })).status, 200, 'a move reopens it');
      assert.deepEqual([await page(), await bindingKey()], [['waiting', false], 'HAND_REOPEN']);

      await moveTo('HAND_REOPEN', 'a', { state: 'done' });
      const added = await post('/api/mission/HAND_REOPEN/track', { steps: [step('a'), step('land')], session });
      assert.equal(added.status, 200, 'a track write adds the step it missed');
      assert.deepEqual([await page(), await bindingKey()], [['waiting', false], 'HAND_REOPEN']);

      await moveTo('HAND_REOPEN', 'land', { state: 'done' });
      assert.equal((await post('/api/mission/HAND_REOPEN_NEXT/track', { steps: [step('b')], session })).status, 200);
      assert.equal((await moveTo('HAND_REOPEN', 'land', { state: 'now' })).status, 200);
      assert.deepEqual([await page(), await bindingKey()], [['parked', false], 'HAND_REOPEN_NEXT']);
      assert.equal((await post('/api/mission/HAND_REOPEN_NEXT/track', { steps: [step('b'), step('c')], session })).status, 200);
      assert.deepEqual(await post('/api/mission/HAND_REOPEN/track', { steps: [step('a'), step('land')], session }),
        { status: 409, body: { error: 'this session is bound to mission HAND_REOPEN_NEXT: it sets no other work\'s track', mission: 'HAND_REOPEN_NEXT' } });
    } finally {
      await listSessions([]);
      await endProcess(tab);
    }
  });

  await check('a hand-started work still listed (a round owed after its last step) has no tab card beside it: its session is that one card until the round closes, then the work leaves the list and the session is a tab card again', async () => {
    const tab = liveProcess();
    const start = '2026-12-14T10:45:00Z';
    const session = { id: 'owed-tab', under: [{ pid: tab.pid, procStart: start }] };
    const ask = { blocks: [{ kind: 'question', prompt: 'Ship it?', widget: 'single', options: [{ label: 'Yes' }] }], session: { pid: tab.pid, procStart: start } };
    const page = async () => {
      const { missions, tabs } = (await getJson('/api/missions')).body;
      const card = missions.find(v => v.key === 'HAND_OWED');
      return [card ? card.view : null, tabs.filter(t => t.id === 'owed-tab').length];
    };
    try {
      assert.equal((await listSessions([listedEntry('owed-tab', tab.pid, start)])).status, 200);
      const posted = await post('/api/board', { title: 'A round the work owes', ...ask });
      assert.equal(posted.status, 200, JSON.stringify(posted.body));
      assert.equal((await post('/api/mission/HAND_OWED/track', { steps: [step('a')], session })).status, 200);
      await moveTo('HAND_OWED', 'a', { state: 'done' });
      assert.deepEqual(await page(), ['needs-you', 0]);
      const qid = readBoard(posted.body.boardId, home).blocks[0].id;
      const sent = await post(`/api/board/${posted.body.boardId}/submit`, {
        round: 1, action: 'send', answers: [{ id: qid, status: 'answered', choice: 'Yes', note: '' }], comments: [],
      });
      assert.equal(sent.status, 200, JSON.stringify(sent.body));
      assert.deepEqual(await page(), [null, 1]);
    } finally {
      await listSessions([]);
      await endProcess(tab);
    }
  });

  await check('an empty track on a hand-started work, the write that would start it or a later one, is a 400 that writes nothing; a mission\'s empty track is taken', async () => {
    const tab = liveProcess();
    const start = '2026-12-14T11:00:00Z';
    const session = { id: 'empty-tab', under: [{ pid: tab.pid, procStart: start }] };
    const refused = { status: 400, body: { error: 'a hand-started work\'s track holds at least one step' } };
    try {
      assert.equal((await listSessions([listedEntry('empty-tab', tab.pid, start)])).status, 200);
      assert.deepEqual(await post('/api/mission/HAND_EMPTY/track', { steps: [], session }), refused);
      assert.equal(readMission('HAND_EMPTY', home), null, 'no record is started');
      assert.equal((await post('/api/mission/HAND_EMPTY/track', { steps: [step('a')], session })).status, 200);
      const stored = JSON.stringify(readMission('HAND_EMPTY', home));
      assert.deepEqual(await post('/api/mission/HAND_EMPTY/track', { steps: [], session }), refused);
      assert.equal(JSON.stringify(readMission('HAND_EMPTY', home)), stored);
      assert.equal((await setSteps('TRACK_SET_EMPTY', [])).status, 404, 'naming no session, the 404 still comes first');
      await post('/api/mission/TRACK_SET_EMPTY', { title: 'Empty' });
      assert.equal((await setSteps('TRACK_SET_EMPTY', [])).status, 200);
    } finally {
      await listSessions([]);
      await endProcess(tab);
    }
  });

  const handSession = (pid, at) => ({ id: `s-${pid}`, pid, procStart: '2026-12-14T08:00:00Z', startedAt: at, seenAt: at });

  await check('a hand-started work never reads stalled: a step not done and its session gone, left or silent, it reads parked with its track and no gone line, where a mission reads stalled; a round of its own waiting on the PM still needs you, and its session alive it reads its stored state', () => {
    const dir = scratchHome('hand-parked');
    const now = Date.parse('2026-12-14T12:00:00Z');
    const at = iso(now - minutes(20));
    const open = [step('build', { state: 'done' }), step('deploy', { kind: 'deploy', holder: 'you', waitsOn: 'the release window' })];
    const hand = { handStarted: true, state: 'waiting', steps: open };
    seed(dir, 'HAND_GONE', { ...hand, session: handSession(5001, at) });
    seed(dir, 'MISSION_GONE', { state: 'waiting', steps: open, session: handSession(5002, at) });
    seed(dir, 'HAND_LEFT', { ...hand, session: { ended: { id: 's-5003', pid: 5003 }, leftAt: at } });
    seed(dir, 'HAND_SILENT', { ...hand, state: 'working', session: handSession(5004, at) });
    seed(dir, 'MISSION_SILENT', { state: 'working', steps: open, session: handSession(5005, at) });
    seed(dir, 'HAND_ALIVE', { ...hand, session: handSession(5006, at) });
    seed(dir, 'HAND_ASKS', { ...hand, session: handSession(5007, at), boards: [seedBoard(dir, 'b_hand_asks', now, [{}])] });
    const alive = new Set([5004, 5005, 5006]);
    const overview = missionsOverview({ home: dir, now, isAlive: pid => alive.has(pid) });
    assert.deepEqual(Object.fromEntries(overview.missions.map(v => [v.key, [v.view, v.gone]])), {
      HAND_GONE: ['parked', null],
      MISSION_GONE: ['stalled', { lastSeenAt: at }],
      HAND_LEFT: ['parked', null],
      HAND_SILENT: ['parked', null],
      MISSION_SILENT: ['stalled', null],
      HAND_ALIVE: ['waiting', null],
      HAND_ASKS: ['needs-you', null],
    });
    const parked = overview.missions.find(v => v.key === 'HAND_GONE');
    assert.deepEqual([parked.track.count, parked.track.done, parked.track.current.id, parked.track.current.waitsOn], [2, 1, 'deploy', 'the release window']);
  });

  await check('a hand-started work whose last step is done, a merge step by its PR\'s fact alone, or one stored with no track, reads released and leaves the list whether its session has ended or still runs, ?all=1 keeping it, and a round of its own waiting on the PM still needs you and keeps it listed; its live session holds no launch slot, a card\'s order on it is a 409, and a launch clears its mark', () => {
    const dir = scratchHome('hand-done');
    const now = Date.parse('2026-12-14T12:00:00Z');
    const at = iso(now);
    const hand = { handStarted: true, state: 'waiting' };
    seed(dir, 'HAND_DONE_GONE', { ...hand, steps: [step('build', { state: 'done' })], session: handSession(5101, at) });
    seed(dir, 'HAND_MERGED_GONE', {
      ...hand, session: handSession(5102, at),
      prs: [{ repo: 'service', number: 12, url: 'https://github.com/o/service/pull/12' }],
      prFacts: [{ repo: 'service', number: 12, state: 'merged', head: 'abc', checkedAt: at }],
      steps: [step('merge', { kind: 'merge', holder: 'you', pr: 'service#12' })],
    });
    seed(dir, 'HAND_DONE_ALIVE', { ...hand, steps: [step('build', { state: 'done' })], session: handSession(5103, at) });
    seed(dir, 'HAND_WORKING', { ...hand, state: 'working', steps: [step('deploy')], session: handSession(5104, at) });
    seed(dir, 'MISSION_WORKING', { state: 'working', session: handSession(5105, at) });
    seed(dir, 'HAND_NO_TRACK', { ...hand, session: handSession(5106, at) });
    seed(dir, 'HAND_DONE_ASKS', { ...hand, steps: [step('build', { state: 'done' })], session: handSession(5107, at), boards: [seedBoard(dir, 'b_hand_done_asks', now, [{}])] });
    const alive = new Set([5103, 5104, 5105, 5106, 5107]);
    const isAlive = pid => alive.has(pid);
    const viewsOf = o => o.missions.map(v => [v.key, v.view]).sort(([a], [b]) => a.localeCompare(b));
    const overview = missionsOverview({ home: dir, now, isAlive });
    assert.deepEqual(viewsOf(overview), [['HAND_DONE_ASKS', 'needs-you'], ['HAND_WORKING', 'working'], ['MISSION_WORKING', 'working']]);
    assert.deepEqual(viewsOf(missionsOverview({ home: dir, now, isAlive, all: true })), [
      ['HAND_DONE_ALIVE', 'released'], ['HAND_DONE_ASKS', 'needs-you'], ['HAND_DONE_GONE', 'released'], ['HAND_MERGED_GONE', 'released'], ['HAND_NO_TRACK', 'released'], ['HAND_WORKING', 'working'], ['MISSION_WORKING', 'working'],
    ]);
    assert.deepEqual(overview.live, { working: 1, alive: 1 }, 'the mission\'s session alone holds a slot');
    for (const body of [{ kind: 'stop' }, { kind: 'comment', text: 'Hold the deploy' }]) {
      assert.throws(() => addOrder('HAND_WORKING', body, { home: dir, now }),
        { status: 409, message: 'HAND_WORKING is hand-started: its session is your own tab, and nothing carries a card\'s order to it' });
    }
    assert.equal(readMission('HAND_WORKING', dir).orders.length, 0);
    assert.deepEqual(launchMission('HAND_DONE_GONE', { phase: 'direct' }, { home: dir, now, isAlive }), { launch: true });
    assert.equal(readMission('HAND_DONE_GONE', dir).handStarted, undefined);
  });

  await check('the default list leaves a hand-started work out only when its view reads released: one with every step done stored parked reads parked and is listed, one retired with every step done and a PR still open is listed, and one stored released with a step open is off it, ?all=1 keeping it', () => {
    const dir = scratchHome('hand-listed');
    const now = Date.parse('2026-12-14T12:00:00Z');
    const at = iso(now);
    const hand = { handStarted: true, state: 'waiting', session: handSession(5201, at) };
    const done = [step('build', { state: 'done' })];
    seed(dir, 'HAND_PARKED_DONE', { ...hand, state: 'parked', steps: done });
    seed(dir, 'HAND_RETIRED_OPEN_PR', { ...hand, retiredAt: at, steps: done, prs: [{ repo: 'service', number: 31, url: 'https://github.com/o/service/pull/31' }] });
    seed(dir, 'HAND_RELEASED_OPEN', { ...hand, state: 'released', steps: [step('deploy')] });
    const viewsOf = o => o.missions.map(v => [v.key, v.view]).sort(([a], [b]) => a.localeCompare(b));
    const isAlive = pid => pid === 5201;
    assert.deepEqual(viewsOf(missionsOverview({ home: dir, now, isAlive })), [['HAND_PARKED_DONE', 'parked'], ['HAND_RETIRED_OPEN_PR', 'waiting']]);
    assert.deepEqual(viewsOf(missionsOverview({ home: dir, now, isAlive, all: true })), [['HAND_PARKED_DONE', 'parked'], ['HAND_RELEASED_OPEN', 'released'], ['HAND_RETIRED_OPEN_PR', 'waiting']]);
  });

  // --- boards -----------------------------------------------------------------------

  await check('a board posted with mission: <key> is linked to that mission, which reads needs-you until the round is answered', async () => {
    assert.equal((await post('/api/mission/LINKED', { title: 'Linked' })).status, 200);
    const posted = await post('/api/board', {
      title: 'A grill round', mission: 'LINKED',
      blocks: [{ kind: 'question', prompt: 'Fire?', widget: 'single', options: [{ label: 'Yes' }] }],
    });
    assert.equal(posted.status, 200, JSON.stringify(posted.body));
    assert.equal(readBoard(posted.body.boardId, home).mission, 'LINKED', 'the board records its mission');
    const view = (await getJson('/api/mission/LINKED')).body;
    assert.deepEqual(view.boards.map(b => [b.id, b.url]), [[posted.body.boardId, posted.body.url]], 'the link is the post\'s own reply');
    assert.equal(view.view, 'needs-you');
    const qid = readBoard(posted.body.boardId, home).blocks[0].id;
    const sent = await post(`/api/board/${posted.body.boardId}/submit`, {
      round: 1, action: 'send', answers: [{ id: qid, status: 'answered', choice: 'Yes', note: '' }], comments: [],
    });
    assert.equal(sent.status, 200, JSON.stringify(sent.body));
    assert.equal((await getJson('/api/mission/LINKED')).body.view, 'waiting', 'answered, it reads its stored state again');
  });

  await check('a later round on a board whose mission was pruned links nothing and remakes no mission; naming the mission again is refused as not stored', async () => {
    const blocks = [{ kind: 'question', prompt: 'Next?', widget: 'single', options: [{ label: 'Yes' }] }];
    assert.equal((await post('/api/mission/PRUNED_LINK', { title: 'Pruned' })).status, 200);
    const first = await post('/api/board', { title: 'Before the prune', mission: 'PRUNED_LINK', blocks });
    assert.equal(first.status, 200, JSON.stringify(first.body));
    rmSync(path.join(home, 'missions', 'PRUNED_LINK.json'));
    const later = await post('/api/board', { boardId: first.body.boardId, blocks });
    assert.equal(later.status, 200, JSON.stringify(later.body));
    assert.equal(readMission('PRUNED_LINK', home), null, 'the board\'s own mission field remakes no record');
    const landed = readBoard(first.body.boardId, home);
    const named = await post('/api/board', { boardId: first.body.boardId, mission: 'PRUNED_LINK', blocks, requestId: 'pruned-named' });
    assert.deepEqual([named.status, named.body.error], [400, 'mission "PRUNED_LINK" is not stored: name a mission the mission tool lists, or none']);
    assert.equal(readMission('PRUNED_LINK', home), null);
    assert.deepEqual(readBoard(first.body.boardId, home), landed, 'the refused round writes nothing');
  });

  await check('a board posted by a session bound to a mission, naming none, links to that mission; once the session leaves, its next board links to none and a later round on the first board is a 400 that writes nothing; once it joins another, that round moves to the other mission\'s board and closes its rounds on the first', async () => {
    const tab = liveProcess();
    const start = '2026-10-30T07:00:00Z';
    try {
      assert.equal((await post('/api/mission/BOUND_POSTS/join', { id: 'poster', pid: tab.pid, procStart: start })).status, 200);
      const ask = { blocks: [{ kind: 'question', prompt: 'Ship it?', widget: 'single', options: [{ label: 'Yes' }] }], session: { pid: tab.pid, procStart: start } };
      const linked = await post('/api/board', { title: 'Bound round', ...ask });
      assert.equal(linked.status, 200, JSON.stringify(linked.body));
      assert.equal(readBoard(linked.body.boardId, home).mission, 'BOUND_POSTS');
      assert.deepEqual(readMission('BOUND_POSTS', home).boards.map(b => b.id), [linked.body.boardId]);
      const followUp = { boardId: linked.body.boardId, ...ask };
      assert.equal((await post('/api/board', { ...followUp, requestId: 'bound-2' })).status, 200, 'its own session\'s later round lands');
      const landed = readBoard(linked.body.boardId, home);

      assert.equal((await post('/api/mission/BOUND_POSTS/leave', { id: 'poster' })).status, 200);
      const loose = await post('/api/board', { title: 'Hand tab round', ...ask });
      assert.equal(readBoard(loose.body.boardId, home).mission ?? null, null);
      assert.deepEqual(readMission('BOUND_POSTS', home).boards.map(b => b.id), [linked.body.boardId]);
      const afterLeave = await post('/api/board', { ...followUp, requestId: 'bound-3' });
      assert.deepEqual([afterLeave.status, afterLeave.body.error], [400,
        `board ${linked.body.boardId} belongs to mission BOUND_POSTS, and the posting session has left it: ask with fresh for a board of its own`]);

      assert.equal((await post('/api/mission/BOUND_POSTS_NEXT/join', { id: 'poster', pid: tab.pid, procStart: start })).status, 200);
      assert.deepEqual(readBoard(linked.body.boardId, home), landed, 'a refused round writes nothing');
      // ADR 150: a session bound to a mission posts on that mission's board, whatever board it names.
      const elsewhere = await post('/api/board', { ...followUp, requestId: 'bound-4' });
      assert.equal(elsewhere.status, 200, JSON.stringify(elsewhere.body));
      assert.notEqual(elsewhere.body.boardId, linked.body.boardId);
      assert.equal(elsewhere.body.moved, true);
      assert.equal(readBoard(elsewhere.body.boardId, home).mission, 'BOUND_POSTS_NEXT');
      assert.deepEqual(readBoard(linked.body.boardId, home).rounds.map(r => r.status), ['abandoned'], 'the rounds it left open on the first board close');
      const next = await post('/api/board', { title: 'Next mission round', ...ask });
      assert.equal(next.body.boardId, elsewhere.body.boardId, 'the mission\'s next round lands on its one board');
      assert.equal((await post('/api/mission/BOUND_POSTS_NEXT/leave', { id: 'poster' })).status, 200);
    } finally {
      await endProcess(tab);
    }
  });

  await check('a board post with a bad mission key is a 400 that writes no board', async () => {
    const before = readdirSync(path.join(home, 'boards')).length;
    const r = await post('/api/board', { title: 'x', mission: '../etc', blocks: [{ kind: 'markdown', text: 'x' }] });
    assert.equal(r.status, 400);
    assert.equal(readdirSync(path.join(home, 'boards')).length, before);
  });

  await check('a board post whose body is not a JSON object is a 400 that writes no board', async () => {
    const before = readdirSync(path.join(home, 'boards')).length;
    for (const body of ['null', '5', '[]']) {
      const r = await rawRequest(port, 'POST', '/api/board', { headers: writeHeaders(SECRET), body });
      assert.equal(r.status, 400, `${body}: ${r.body}`);
      assert.deepEqual(JSON.parse(r.body), { error: 'the body must be a JSON object' });
    }
    assert.equal(readdirSync(path.join(home, 'boards')).length, before);
  });

  await check('a board post whose mission record cannot be read or written still answers 200 and pushes its round; the record is left as it was', async () => {
    const record = path.join(home, 'missions', 'UNREADABLE.json');
    writeFileSync(record, '{"key":"UNREA');
    let sse;
    try {
      const blocks = [{ kind: 'markdown', text: 'x' }];
      const first = await post('/api/board', { title: 'unlinked', mission: 'UNREADABLE', blocks });
      assert.equal(first.status, 200, JSON.stringify(first.body));
      assert.equal(readBoard(first.body.boardId, home).mission, 'UNREADABLE');
      sse = await openSseClient(port, first.body.boardId, { secret: SECRET });
      const second = await post('/api/board', { boardId: first.body.boardId, mission: 'UNREADABLE', requestId: 'unreadable-2', blocks });
      assert.equal(second.status, 200, JSON.stringify(second.body));
      assert.equal(second.body.round, 2);
      await waitFor(() => sse.events.some(e => e.event === 'round'), { what: 'the second round pushed to the open board' });
      assert.equal(readFileSync(record, 'utf8'), '{"key":"UNREA');
    } finally {
      sse?.res.destroy();
      rmSync(record, { force: true });
    }
  });

  // --- a post naming its mission (ADR 169) ---------------------------------------------

  await check('a post naming the mission its own session is bound to counts as that session\'s post: it lands on the mission\'s one board', async () => {
    const tab = liveProcess();
    const start = '2026-12-14T09:00:00Z';
    try {
      assert.equal((await post('/api/mission/OWN_NAMED/join', { id: 'own-named', pid: tab.pid, procStart: start })).status, 200);
      const ask = { blocks: [{ kind: 'question', prompt: 'Ship it?', widget: 'single', options: [{ label: 'Yes' }] }], session: { pid: tab.pid, procStart: start } };
      const unnamed = await post('/api/board', { title: 'Bound round', ...ask });
      assert.equal(unnamed.status, 200, JSON.stringify(unnamed.body));
      const named = await post('/api/board', { title: 'Named round', mission: 'OWN_NAMED', ...ask });
      assert.equal(named.status, 200, JSON.stringify(named.body));
      assert.equal(named.body.boardId, unnamed.body.boardId);
      assert.deepEqual(readMission('OWN_NAMED', home).boards.map(b => b.id), [unnamed.body.boardId], 'the mission keeps one board');
    } finally {
      await post('/api/mission/OWN_NAMED/leave', { id: 'own-named' });
      await endProcess(tab);
    }
  });

  await check('a session bound to a mission naming that mission through ask lands on the mission\'s one board', async () => {
    const wrapper = `const { spawn } = require('node:child_process'); const c = spawn(process.execPath, [${JSON.stringify(mcpBin)}], { stdio: 'inherit' }); c.on('exit', code => process.exit(code ?? 0));`;
    const env = { ...process.env, CLAUDE_BOARD_HOME: home, CLAUDE_BOARD_PORT: String(port), CLAUDE_BOARD_NO_OPEN: '1', CLAUDE_CODE_ENTRYPOINT: 'cli' };
    const tab = spawn(process.execPath, ['-e', wrapper], { env, stdio: ['pipe', 'pipe', 'pipe'] });
    const shim = new McpClient(tab);
    try {
      const procStart = processStartUtc(tab.pid);
      assert.equal((await post('/api/mission/SHIM_OWN_NAMED/join', { id: 'shim-own-named', pid: tab.pid, procStart })).status, 200);
      const seeded = await post('/api/board', { title: 'Bound round', blocks: [{ kind: 'markdown', text: 'First.' }], session: { pid: tab.pid, procStart } });
      assert.equal(seeded.status, 200, JSON.stringify(seeded.body));
      const asked = await shim.request('tools/call', { name: 'ask', arguments: { title: 'Named through ask', blocks: [{ kind: 'markdown', text: 'Second.' }], mission: 'SHIM_OWN_NAMED' } });
      assert.equal(asked.result.isError, false, JSON.stringify(asked.result));
      assert.equal(asked.result.board, seeded.body.boardId, 'the mission\'s board, not one of its own');
      assert.deepEqual(readMission('SHIM_OWN_NAMED', home).boards.map(b => b.id), [seeded.body.boardId], 'the mission keeps one board');
    } finally {
      await post('/api/mission/SHIM_OWN_NAMED/leave', { id: 'shim-own-named' });
      shim.close();
    }
  });

  await check('a post naming a mission whose posting session\'s binding cannot be read is refused, naming the key, and writes no board', async () => {
    assert.equal((await post('/api/mission/BINDING_UNREAD', { title: 'Binding unread' })).status, 200);
    const tab = liveProcess();
    const missions = path.join(home, 'missions');
    const aside = path.join(home, 'missions-aside');
    const before = readdirSync(path.join(home, 'boards')).length;
    try {
      renameSync(missions, aside);
      writeFileSync(missions, 'not a folder');
      const r = await post('/api/board', { title: 'x', mission: 'BINDING_UNREAD', blocks: [{ kind: 'markdown', text: 'x' }], session: { pid: tab.pid, procStart: '2026-12-14T09:00:00Z' } });
      assert.deepEqual([r.status, r.body.error], [503, 'mission "BINDING_UNREAD" could not be checked against the posting session\'s: its binding did not read. Try again, or name none']);
      assert.equal(readdirSync(path.join(home, 'boards')).length, before);
    } finally {
      rmSync(missions, { force: true });
      renameSync(aside, missions);
      await endProcess(tab);
    }
  });

  await check('a later round naming another mission than its board\'s is refused, naming the way out: an ask with fresh, which makes a board of its own for that mission', async () => {
    for (const key of ['FOREIGN_FIRST', 'FOREIGN_SECOND']) assert.equal((await post(`/api/mission/${key}`, { title: key })).status, 200);
    const blocks = [{ kind: 'markdown', text: 'x' }];
    const first = await post('/api/board', { title: 'First mission', mission: 'FOREIGN_FIRST', blocks });
    assert.equal(first.status, 200, JSON.stringify(first.body));
    const landed = readBoard(first.body.boardId, home);
    const refused = await post('/api/board', { boardId: first.body.boardId, mission: 'FOREIGN_SECOND', blocks, requestId: 'foreign-2' });
    assert.deepEqual([refused.status, refused.body.error], [400, `board ${first.body.boardId} belongs to mission FOREIGN_FIRST, not FOREIGN_SECOND: ask with fresh for a board of its own`]);
    assert.deepEqual(readBoard(first.body.boardId, home), landed, 'the refused round writes nothing');
    const own = await post('/api/board', { title: 'Second mission', mission: 'FOREIGN_SECOND', blocks, fresh: true });
    assert.equal(own.status, 200, JSON.stringify(own.body));
    assert.equal(readBoard(own.body.boardId, home).mission, 'FOREIGN_SECOND');
  });

  await check('a round asked through a shim whose process is bound to no mission, naming a stored mission, shows its merge question in that mission\'s actions and on the missions list', async () => {
    assert.equal((await post('/api/mission/STAND_IN_BRIEF', { title: 'Stand-in brief', phase: 'landing', state: 'working' })).status, 200);
    const wrapper = `const { spawn } = require('node:child_process'); const c = spawn(process.execPath, [${JSON.stringify(mcpBin)}], { stdio: 'inherit' }); c.on('exit', code => process.exit(code ?? 0));`;
    const env = { ...process.env, CLAUDE_BOARD_HOME: home, CLAUDE_BOARD_PORT: String(port), CLAUDE_BOARD_NO_OPEN: '1', CLAUDE_CODE_ENTRYPOINT: 'cli' };
    const standIn = new McpClient(spawn(process.execPath, ['-e', wrapper], { env, stdio: ['pipe', 'pipe', 'pipe'] }));
    try {
      const merge = { kind: 'question', prompt: 'Merge PR 7?', widget: 'single', action: 'merge', options: [{ label: 'Merge' }, { label: 'Hold' }] };
      standIn.request('tools/call', { name: 'ask', arguments: { title: 'Merge brief', blocks: [merge], mission: 'STAND_IN_BRIEF' } }).catch(() => {});
      const view = await waitFor(async () => {
        const v = (await getJson('/api/mission/STAND_IN_BRIEF')).body;
        return v.actions?.length ? v : null;
      }, { timeoutMs: 15000, what: 'the stand-in\'s merge question on the mission\'s view' });
      const boardId = view.boards.at(-1).id;
      assert.notEqual(readBoard(boardId, home).session?.pid, process.pid, 'posted from a process of its own, bound to no mission');
      assert.deepEqual(view.actions.map(a => [a.kind, a.board, a.round, a.choice]), [['merge', boardId, 1, 'Merge']]);
      assert.deepEqual([view.view, view.waiting?.board, view.waiting?.round], ['needs-you', boardId, 1]);
      const listed = (await getJson('/api/missions')).body.missions.find(m => m.key === 'STAND_IN_BRIEF');
      assert.deepEqual(listed.actions, view.actions, 'the missions list the waiting list reads carries it');
    } finally {
      standIn.close();
    }
  });

  // --- Fire ---------------------------------------------------------------------------

  /** A grill mission whose session's process is gone, and its board holding one round: a
   * `single` question carrying `action`, with its two labels. */
  async function grillRound(key, action, labels) {
    assert.equal((await post(`/api/mission/${key}`, { title: key, phase: 'grill', state: 'waiting' })).status, 200);
    assert.equal((await post(`/api/mission/${key}/session`, { pid: await deadPid(), id: `grill-${key}` })).status, 200);
    const posted = await post('/api/board', {
      title: `${key} grill`, mission: key,
      blocks: [{ kind: 'question', prompt: 'Go?', widget: 'single', action, options: labels.map(label => ({ label })) }],
    });
    assert.equal(posted.status, 200, JSON.stringify(posted.body));
    return { boardId: posted.body.boardId, qid: readBoard(posted.body.boardId, home).blocks[0].id };
  }

  for (const [key, action, pick, route, fired, held] of [
    ['FIRE_SENT', 'fire', 0, 'submit', 'round'],
    ['FIRE_RELAYED', 'fire', 0, 'relay', 'round'],
    ['FIRE_CARD', 'fire', 0, 'card', 'card'],
    ['FIRE_NOT_YET', 'fire', 1, 'submit', null],
    ['MERGE_SENT', 'merge', 0, 'submit', null],
    ['FIRE_NOTED', 'fire', 0, 'submit', null, { note: 'only after the freeze lifts' }],
    ['FIRE_CARD_NOTED', 'fire', 0, 'card', null, { note: 'does this touch billing?' }],
    ['FIRE_RELAYED_NOTED', 'fire', 0, 'relay', null, { note: 'keep it behind the flag' }],
    ['FIRE_COMMENTED', 'fire', 0, 'submit', null, { comment: 'what about the old rows?' }],
    ['FIRE_CARD_COMMENTED', 'fire', 0, 'card', null, { comment: 'what about the old rows?' }],
    ['FIRE_BLANK_NOTE', 'fire', 0, 'submit', 'round', { note: '  ' }],
  ]) {
    const how = held ? ` with ${held.note !== undefined ? `the note ${JSON.stringify(held.note)}` : 'a comment in its round'}` : '';
    const label = fired ? `records fire by '${fired}' on its mission` : 'records no fire';
    await check(`a ${action} round answered with option ${pick} through ${route}${how}, its grill session gone, ${label} and publishes missions`, async () => {
      const labels = action === 'fire' ? ['Fire /direct', 'Not yet'] : ['Merge', 'Hold'];
      const { boardId, qid } = await grillRound(key, action, labels);
      const stream = await missionsStream();
      try {
        const before = Date.now();
        const answers = [{ id: qid, status: 'answered', choice: labels[pick], note: held?.note ?? '' }];
        const comments = held?.comment ? [{ blockId: qid, text: held.comment }] : [];
        const body = route === 'relay'
          ? { round: 1, answers, words: 'fire it' }
          : { round: 1, action: 'send', answers, comments, ...(route === 'card' ? { via: 'card' } : {}) };
        const sent = await post(`/api/board/${boardId}/${route === 'relay' ? 'relay' : 'submit'}`, body);
        assert.equal(sent.status, 200, JSON.stringify(sent.body));
        await waitFor(() => stream.saw(key), { what: `a missions event for ${key}` });
        const { fire } = readMission(key, home);
        if (!fired) return assert.equal(fire, undefined);
        assert.equal(fire.by, fired);
        assert.ok(Date.parse(fire.at) >= before - 1000, `fire.at is the submit's moment: ${fire.at}`);
        const view = (await getJson(`/api/mission/${key}`)).body;
        assert.deepEqual([view.live, view.view, view.actions], [false, 'waiting', []], 'the fired grill holds the mission no more and offers no Fire');
      } finally {
        stream.close();
      }
    });
  }

  await check('a second Fire on the sent round is a 409 that leaves the first fire as it was', async () => {
    const { boardId, qid } = await grillRound('FIRE_TWICE', 'fire', ['Fire /direct', 'Not yet']);
    const body = { round: 1, action: 'send', answers: [{ id: qid, status: 'answered', choice: 'Fire /direct', note: '' }], comments: [] };
    assert.equal((await post(`/api/board/${boardId}/submit`, body)).status, 200);
    const first = readMission('FIRE_TWICE', home).fire;
    assert.equal((await post(`/api/board/${boardId}/submit`, { ...body, via: 'card' })).status, 409);
    assert.deepEqual(readMission('FIRE_TWICE', home).fire, first);
  });

  await check('a Fire whose mission record cannot be read or written still answers 200 and sends the round; the record is left as it was', async () => {
    const { boardId, qid } = await grillRound('FIRE_UNREADABLE', 'fire', ['Fire /direct', 'Not yet']);
    const record = path.join(home, 'missions', 'FIRE_UNREADABLE.json');
    writeFileSync(record, '{"key":"FIRE_UN');
    try {
      const sent = await post(`/api/board/${boardId}/submit`, {
        round: 1, action: 'send', answers: [{ id: qid, status: 'answered', choice: 'Fire /direct', note: '' }], comments: [],
      });
      assert.equal(sent.status, 200, JSON.stringify(sent.body));
      assert.equal(readBoard(boardId, home).rounds[0].status, 'sent');
      assert.equal(readFileSync(record, 'utf8'), '{"key":"FIRE_UN');
    } finally {
      rmSync(record, { force: true });
    }
  });

  await check('an unreadable missions store draws the home page with empty columns, and GET /api/missions answers an error', async () => {
    const dir = path.join(home, 'missions');
    chmodSync(dir, 0o000);
    try {
      const page = await fetch(`${base}/`);
      assert.equal(page.status, 200);
      assert.match(page.headers.get('content-type'), /^text\/html/);
      const list = await getJson('/api/missions');
      assert.equal(list.status, 500);
      assert.match(list.body.error, /^the missions could not be read: EACCES/);
    } finally {
      chmodSync(dir, 0o755);
    }
  });

  // --- the relay --------------------------------------------------------------------

  /** A one-question board, answered by nobody yet: its id and the question's id. */
  async function openQuestionBoard(title) {
    const posted = await post('/api/board', {
      title, blocks: [{ kind: 'question', prompt: 'Merge?', widget: 'single', options: [{ label: 'Yes' }, { label: 'No' }] }],
    });
    assert.equal(posted.status, 200, JSON.stringify(posted.body));
    return { boardId: posted.body.boardId, qid: readBoard(posted.body.boardId, home).blocks[0].id };
  }

  await check('a relay with the cookie alone, or no credential, is a 401 that leaves the round open', async () => {
    const { boardId, qid } = await openQuestionBoard('cookie relay');
    const body = JSON.stringify({ round: 1, answers: [{ id: qid, status: 'answered', choice: 'Yes', note: '' }], words: 'yes, merge it' });
    const cookie = sessionCookieHeader(SECRET);
    for (const headers of [{ 'content-type': 'application/json', cookie }, { 'content-type': 'application/json' }]) {
      const r = await rawRequest(port, 'POST', `/api/board/${boardId}/relay`, { headers, body });
      assert.equal(r.status, 401);
    }
    assert.equal(readBoard(boardId, home).rounds[0].status, 'open');
  });

  await check('a relay with no words, or words over 1 KB, is a 400 that leaves the round open', async () => {
    const { boardId, qid } = await openQuestionBoard('wordless relay');
    const answers = [{ id: qid, status: 'answered', choice: 'Yes', note: '' }];
    for (const words of [undefined, '   ', 'é'.repeat(513)]) {
      const r = await post(`/api/board/${boardId}/relay`, { round: 1, answers, words });
      assert.equal(r.status, 400, `words ${JSON.stringify(words)?.slice(0, 20)}: ${JSON.stringify(r.body)}`);
    }
    assert.equal(readBoard(boardId, home).rounds[0].status, 'open');
    const fits = await post(`/api/board/${boardId}/relay`, { round: 1, answers, words: 'a'.repeat(1024) });
    assert.equal(fits.status, 200, '1024 bytes is inside the cap');
  });

  await check('a relay on an abandoned round is a 409 that records nothing', async () => {
    const { boardId, qid } = await openQuestionBoard('abandoned relay');
    assert.equal((await post(`/api/board/${boardId}/abandon`, {})).status, 200);
    const answers = [{ id: qid, status: 'answered', choice: 'Yes', note: '' }];
    const r = await post(`/api/board/${boardId}/relay`, { round: 1, answers, words: 'yes' });
    assert.equal(r.status, 409, JSON.stringify(r.body));
    const stored = readBoard(boardId, home).rounds[0];
    assert.equal(stored.status, 'abandoned');
    assert.equal(stored.relayed, undefined);
  });

  // --- the stream -------------------------------------------------------------------

  await check('the daemon-wide stream emits missions on a mission write and on a linked board\'s post', async () => {
    const stream = await missionsStream();
    try {
      await post('/api/mission/STREAMED', { summary: 'changed' });
      await waitFor(() => stream.saw('STREAMED'), { what: 'a missions event for the write' });
      upsertMission('STREAMED_BOARD', {}, { home });
      await post('/api/board', { title: 'streamed board', mission: 'STREAMED_BOARD', blocks: [{ kind: 'markdown', text: 'x' }] });
      await waitFor(() => stream.saw('STREAMED_BOARD'), { what: 'a missions event for the board post' });
    } finally {
      stream.close();
    }
  });

  // --- the gates --------------------------------------------------------------------

  await check('the cookie may read the list and post a card\'s order, and may not write, set a track or move a step, launch, join, leave, bind, post a pm order, ack, mark seen or resent, post PR facts, or read one mission or a binding', async () => {
    await post('/api/mission/COOKIE', { title: 'Cookie' });
    const cookie = sessionCookieHeader(SECRET);
    const asCookie = { 'content-type': 'application/json', cookie };
    const list = await rawRequest(port, 'GET', '/api/missions', { headers: { cookie } });
    assert.equal(list.status, 200);
    assert.ok(JSON.parse(list.body).missions.some(m => m.key === 'COOKIE'));
    const order = await rawRequest(port, 'POST', '/api/mission/COOKIE/order', { headers: asCookie, body: JSON.stringify({ kind: 'comment', text: 'look at the PR' }) });
    assert.equal(order.status, 200, order.body);
    const orderId = JSON.parse(order.body).order.id;
    for (const [method, route, body] of [
      ['POST', '/api/mission/COOKIE', { summary: 'forged' }],
      ['POST', '/api/mission/COOKIE/launch', { phase: 'direct' }],
      ['POST', '/api/mission/COOKIE/session', { pid: 1 }],
      ['POST', '/api/mission/COOKIE/join', { id: 'forged' }],
      ['POST', '/api/mission/COOKIE/leave', { id: 'forged' }],
      ['POST', '/api/mission/COOKIE/order', { kind: 'pm', text: 'forged words' }],
      ['POST', `/api/mission/COOKIE/order/${orderId}/ack`, {}],
      ['POST', `/api/mission/COOKIE/order/${orderId}/seen`, { id: 'forged' }],
      ['POST', `/api/mission/COOKIE/order/${orderId}/resent`, {}],
      ['POST', '/api/mission/COOKIE/facts', { prs: [] }],
      ['POST', '/api/mission/COOKIE/track', { steps: [{ id: 'a', label: 'Forged', kind: 'check', holder: 'you' }] }],
      ['POST', '/api/mission/COOKIE/step/a', { state: 'done' }],
      ['POST', `/api/mission/COOKIE/order/${orderId}/done`, {}],
      ['GET', '/api/mission/COOKIE', null],
      ['GET', '/api/binding?id=forged', null],
    ]) {
      const r = await rawRequest(port, method, route, { headers: asCookie, body: body && JSON.stringify(body) });
      assert.equal(r.status, 401, `${method} ${route} with the cookie alone is refused`);
    }
    const cookieRecord = readMission('COOKIE', home);
    assert.equal(cookieRecord.summary, undefined);
    assert.equal(cookieRecord.steps, undefined, 'no track was stored');
    assert.equal(cookieRecord.session, null);
    assert.deepEqual(cookieRecord.orders.map(o => o.kind), ['comment'], 'no pm order was stored');
    for (const route of ['/api/missions', '/api/mission/COOKIE']) {
      assert.equal((await rawRequest(port, 'GET', route)).status, 401, `${route} with no credential is refused`);
    }
    assert.equal((await rawRequest(port, 'POST', '/api/mission/COOKIE/order', { headers: { 'content-type': 'application/json' }, body: '{"kind":"stop"}' })).status, 401);
  });

  await check('the browser\'s Done, by the cookie, ticks a step of yours waiting by its link done now, dropping link and reason, and publishes missions; a step without a link, an agent\'s, one whose wait names a step not stored, a done one and a retired work are a 409, an unknown step a 404, and no credential or another site\'s page a 401 or 403, each writing nothing', async () => {
    const pr = 'https://github.com/a/b/pull/1';
    for (const key of ['DONE_LINK', 'DONE_RETIRED']) {
      await post(`/api/mission/${key}`, { title: key });
      assert.equal((await setSteps(key, [
        step('click', { kind: 'click', holder: 'you', state: 'waiting', reason: 'approve it', open: pr }),
        step('plain', { kind: 'click', holder: 'you', state: 'waiting', reason: 'the PM\'s word' }),
        step('agents', { state: 'waiting', reason: 'CI' }),
        step('broken', { kind: 'click', holder: 'you', state: 'waiting', reason: 'approve it', open: pr, waitsOn: 'step:nope' }),
      ])).status, 200);
    }
    await post('/api/mission/DONE_RETIRED', { retiredAt: '2026-12-01T00:00:00Z' });
    const cookie = sessionCookieHeader(SECRET);
    const done = (key, id, headers = { 'content-type': 'application/json', cookie }) => post(`/api/mission/${key}/step/${id}/done`, {}, headers);
    const stored = JSON.stringify(readMission('DONE_LINK', home));
    const retired = JSON.stringify(readMission('DONE_RETIRED', home));
    for (const [what, r, status, error] of [
      ['no credential', await done('DONE_LINK', 'click', { 'content-type': 'application/json' }), 401],
      ['another site\'s page', await done('DONE_LINK', 'click', { 'content-type': 'application/json', cookie, origin: 'https://evil.example' }), 403],
      ['a step waiting with no link', await done('DONE_LINK', 'plain'), 409, 'step plain waits on no link of yours: only such a step is done from the board'],
      ['an agent\'s step', await done('DONE_LINK', 'agents'), 409, 'step agents waits on no link of yours: only such a step is done from the board'],
      ['a step of yours waiting by its link on a step not stored', await done('DONE_LINK', 'broken'), 409, 'step broken waits on no link of yours: only such a step is done from the board'],
      ['an unknown step', await done('DONE_LINK', 'nope'), 404, 'step not found: nope'],
      ['a retired work', await done('DONE_RETIRED', 'click'), 409, 'DONE_RETIRED is retired: its track is closed'],
    ]) {
      assert.equal(r.status, status, `${what}: ${JSON.stringify(r.body)}`);
      if (error) assert.deepEqual(r.body, { error }, what);
    }
    assert.deepEqual([JSON.stringify(readMission('DONE_LINK', home)), JSON.stringify(readMission('DONE_RETIRED', home))], [stored, retired], 'a refused Done writes nothing');
    const stream = await missionsStream();
    try {
      const before = Date.now();
      const ticked = await done('DONE_LINK', 'click');
      assert.equal(ticked.status, 200, JSON.stringify(ticked.body));
      assert.deepEqual([ticked.body.key, ticked.body.track.done, ticked.body.track.current.id], ['DONE_LINK', 1, 'plain']);
      const { state, doneAt, reason, open } = readMission('DONE_LINK', home).steps[0];
      assert.deepEqual([state, reason, open], ['done', undefined, undefined]);
      assert.ok(before <= Date.parse(doneAt) && Date.parse(doneAt) <= Date.now(), 'stamped with the time of the click');
      await waitFor(() => stream.saw('DONE_LINK'), { what: 'a missions event for the ticked work' });
      assert.deepEqual([(await done('DONE_LINK', 'click')).status], [409], 'a step already done has no link left to tick');
      const record = readMission('DONE_LINK', home);
      writeMission({ ...record, steps: record.steps.map(s => (s.id === 'plain' ? { ...s, open: 'HTTPS://GitHub.com/a/b/pull/1' } : s)) }, home);
      assert.equal((await done('DONE_LINK', 'plain')).status, 200, 'a link stored in capitals, before links were stored as URLs, is ticked');
    } finally {
      stream.close();
    }
  });

  await check('GET /api/missions answers missions, tab cards, counts, live, slotFree, now, the session watcher and the spin-down flag', async () => {
    const r = await getJson('/api/missions');
    assert.equal(r.status, 200);
    assert.deepEqual(Object.keys(r.body).sort(), ['counts', 'live', 'missions', 'now', 'slotFree', 'spinDown', 'tabs', 'watcher']);
    assert.deepEqual(Object.keys(r.body.watcher).sort(), ['lastAt', 'up']);
    assert.deepEqual(Object.keys(r.body.counts).sort(), ['needsYou', 'parked', 'queued', 'released', 'stalled', 'waiting', 'working']);
    assert.deepEqual(Object.keys(r.body.live).sort(), ['alive', 'working']);
    const total = Object.values(r.body.counts).reduce((a, b) => a + b, 0);
    const tabsNeedingYou = r.body.tabs.filter(t => t.state === 'needs-you').length;
    assert.equal(total, r.body.missions.length + tabsNeedingYou, 'every listed mission is counted in one column, and a tab only in Needs you');
  });

  for (const [chord, mod, key] of [['Cmd+Enter', 'metaKey', 'KEY_CMD_ENTER'], ['Ctrl+Enter', 'ctrlKey', 'KEY_CTRL_ENTER']]) {
    await check(`${chord} in a mission card's comment box sends the comment, as Send to session does, and adds no newline`, async () => {
      await liveMission(key);
      const { tab, box } = await openNote(key, 'Ship it');
      try {
        const ev = new StandInEvent('keydown', { key: 'Enter', [mod]: true });
        box.dispatchEvent(ev);
        await tab.settle();
        assert.equal(ev.defaultPrevented, true, 'the chord adds no newline');
        assert.deepEqual(readMission(key, home).orders.map(o => [o.kind, o.text]), [['comment', 'Ship it']]);
        assert.equal(cardFor(tab.document, key).querySelector('textarea'), null, 'the note closes once sent');
      } finally {
        tab.restoreFetch();
      }
    });
  }

  await check('plain Enter in the comment box sends nothing and is left to the browser\'s own newline', async () => {
    await liveMission('KEY_PLAIN_ENTER');
    const { tab, box } = await openNote('KEY_PLAIN_ENTER', 'Half a thought');
    try {
      const ev = new StandInEvent('keydown', { key: 'Enter' });
      box.dispatchEvent(ev);
      await tab.settle();
      assert.equal(ev.defaultPrevented, false);
      assert.deepEqual(readMission('KEY_PLAIN_ENTER', home).orders, []);
      assert.equal(cardFor(tab.document, 'KEY_PLAIN_ENTER').querySelector('textarea.mission-comment-text').value, 'Half a thought');
    } finally {
      tab.restoreFetch();
    }
  });

  await check('Cmd+Enter in an empty comment box sends nothing', async () => {
    await liveMission('KEY_EMPTY_ENTER');
    const { tab, box } = await openNote('KEY_EMPTY_ENTER', '');
    try {
      box.dispatchEvent(new StandInEvent('keydown', { key: 'Enter', metaKey: true }));
      await tab.settle();
      assert.deepEqual(readMission('KEY_EMPTY_ENTER', home).orders, []);
      assert.ok(cardFor(tab.document, 'KEY_EMPTY_ENTER').querySelector('textarea.mission-comment-text'), 'the note stays open');
    } finally {
      tab.restoreFetch();
    }
  });

  await check('Cmd+Enter on a busy comment box (its own send in flight) sends nothing more', async () => {
    await liveMission('KEY_BUSY_ENTER');
    const { tab, box } = await openNote('KEY_BUSY_ENTER', 'Once only');
    try {
      cardFor(tab.document, 'KEY_BUSY_ENTER').querySelector('button.mission-comment-send').dispatchEvent(new StandInEvent('click'));
      assert.equal(cardFor(tab.document, 'KEY_BUSY_ENTER').querySelector('button.mission-comment-send').getAttribute('disabled'), '', 'Send is disabled while its request is out');
      box.dispatchEvent(new StandInEvent('keydown', { key: 'Enter', metaKey: true }));
      await tab.settle();
      assert.deepEqual(readMission('KEY_BUSY_ENTER', home).orders.map(o => [o.kind, o.text]), [['comment', 'Once only']]);
      assert.equal(cardFor(tab.document, 'KEY_BUSY_ENTER').querySelector('textarea'), null, 'the note closes once the one send lands');
    } finally {
      tab.restoreFetch();
    }
  });
}

await runMain('missions', main, {
  cleanup: async () => {
    for (const child of children) await endProcess(child);
    if (server) await new Promise(resolve => server.close(resolve));
  },
});
