// The missions ledger (src/missions.mjs) and its routes under /api/mission and
// /api/missions: a daemon on a temp store, real child processes for a live and a dead
// session, and the store functions with an injected clock where a route cannot wait the
// fifteen minutes or the day a rule is about.

import assert from 'node:assert/strict';
import http from 'node:http';
import { spawn } from 'node:child_process';
import { readdirSync, mkdirSync, writeFileSync, readFileSync, rmSync, chmodSync, statSync } from 'node:fs';
import path from 'node:path';
import { startServer } from '../src/server.mjs';
import { SECRET_HEADER } from '../src/secret.mjs';
import { readBoard, readMission, writeBoard, writeMission, pruneStore, listMissions, MISSION_RETENTION_MS } from '../src/store.mjs';
import { createBoard } from '../src/board.mjs';
import { createSessionList, ENDED_TAB_MS } from '../src/sessions.mjs';
import {
  missionsOverview, missionView, getMissionView, launchMission, bindSession, joinMission, leaveMission, leaverHandedOver, upsertMission, bindingFor, deriveState, pidAlive, MAX_WORKING, MAX_ALIVE, STALL_SILENCE_MS, UNBOUND_GRACE_MS, RELEASED_VISIBLE_MS,
} from '../src/missions.mjs';
import { createMissionsCache, MISSIONS_CACHE_MS } from '../src/missions-cache.mjs';
import { createBindingIndex } from '../src/bindings.mjs';
import { processStartUtc } from '../src/proc-start.mjs';
import { check, deadPid, openSseClient, pageHarness, rawRequest, runMain, secretFetch, secretHome, sessionCookieHeader, waitFor, writeHeaders } from './support.mjs';
import { StandInEvent } from './dom-stand-in.mjs';

const { home, secret: SECRET } = secretHome('claude-board-missions-');
const fetch = secretFetch(SECRET);
process.env.CLAUDE_BOARD_STRANDED_GRACE_MS ??= String(24 * 60 * 60 * 1000);
const { loadIndexAgainstDaemon } = await pageHarness();

let server, port, base;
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

  await check('a released mission leaves the list 24 hours after it was released, and ?all=1 keeps it', async () => {
    const dir = scratchHome('released');
    const now = Date.parse('2026-10-28T12:00:00Z');
    upsertMission('RELEASED_OLD', { state: 'released' }, { home: dir, now: now - RELEASED_VISIBLE_MS - 1000 });
    upsertMission('RELEASED_NEW', { state: 'released' }, { home: dir, now: now - RELEASED_VISIBLE_MS + 60_000 });
    const keys = o => o.missions.map(m => m.key).sort();
    assert.deepEqual(keys(missionsOverview({ home: dir, now })), ['RELEASED_NEW']);
    assert.deepEqual(keys(missionsOverview({ home: dir, now, all: true })), ['RELEASED_NEW', 'RELEASED_OLD']);
    assert.equal(readMission('RELEASED_OLD', dir).releasedAt, iso(now - RELEASED_VISIBLE_MS - 1000));

    // The same over the route, on the daemon's store.
    seed(home, 'ROUTE_RELEASED', { state: 'released', releasedAt: iso(Date.now() - RELEASED_VISIBLE_MS - 60_000) });
    const listed = (await getJson('/api/missions')).body.missions.map(m => m.key);
    const all = (await getJson('/api/missions?all=1')).body.missions.map(m => m.key);
    assert.ok(!listed.includes('ROUTE_RELEASED'));
    assert.ok(all.includes('ROUTE_RELEASED'));
  });

  await check('a retired mission with no open work leaves the list and ?all=1, a read by key still answering it; one with a PR read neither merged nor closed or a release step waiting stays, waiting, marked retired (ADR 147)', async () => {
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
    // Open work.
    seed(dir, 'RETIRED_OPEN_PR', { retiredAt, prs: [pr(3), pr(4)], prFacts: [fact(3, 'merged'), fact(4, 'green')] });
    seed(dir, 'RETIRED_UNREAD_PR', { retiredAt, state: 'needs-you', prs: [pr(5)] });
    seed(dir, 'RETIRED_RELEASE_STEP', { retiredAt, next: 'release: reinstall the board on both Macs' });
    seed(dir, 'NOT_RETIRED', {});
    const viewsOf = o => o.missions.map(m => [m.key, m.view, m.retired]).sort(([a], [b]) => a.localeCompare(b));
    const keptViews = [
      ['NOT_RETIRED', 'working', false],
      ['RETIRED_OPEN_PR', 'waiting', true],
      ['RETIRED_RELEASE_STEP', 'waiting', true],
      ['RETIRED_UNREAD_PR', 'waiting', true],
    ];
    const listed = missionsOverview({ home: dir, now });
    assert.deepEqual(viewsOf(listed), keptViews);
    assert.deepEqual(viewsOf(missionsOverview({ home: dir, now, all: true })), keptViews, 'the full list the mission watch reads drops it too');
    assert.deepEqual(listed.counts, { needsYou: 0, working: 1, waiting: 3, stalled: 0, released: 0, queued: 0, parked: 0 });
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

  await check('a prune deletes a mission record 30 days after its retiredAt, open work or not, and keeps a younger or unretired one', () => {
    const dir = scratchHome('prune');
    const now = Date.parse('2026-10-28T12:00:00Z');
    seed(dir, 'RETIRED_OLD', { retiredAt: iso(now - MISSION_RETENTION_MS - 1000) });
    seed(dir, 'RETIRED_NEW', { retiredAt: iso(now - MISSION_RETENTION_MS + 60_000) });
    // Open work keeps a retired mission's card, never its record past 30 days (ADR 147).
    seed(dir, 'RETIRED_OLD_OPEN', { retiredAt: iso(now - MISSION_RETENTION_MS - 1000), prs: [{ repo: 'service', number: 9, url: 'https://github.com/o/service/pull/9' }], next: 'release: deploy' });
    seed(dir, 'OPEN', {});
    const result = pruneStore(365, dir, now);
    assert.deepEqual(result.missions.sort(), ['RETIRED_OLD', 'RETIRED_OLD_OPEN']);
    assert.deepEqual(readdirSync(path.join(dir, 'missions')).sort(), ['OPEN.json', 'RETIRED_NEW.json']);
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

  // --- boards -----------------------------------------------------------------------

  await check('a board posted with mission: <key> is linked to that mission, which reads needs-you until the round is answered', async () => {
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

  await check('a later round on a board whose mission was pruned links nothing and remakes no mission; naming the mission again makes it', async () => {
    const blocks = [{ kind: 'question', prompt: 'Next?', widget: 'single', options: [{ label: 'Yes' }] }];
    const first = await post('/api/board', { title: 'Before the prune', mission: 'PRUNED_LINK', blocks });
    assert.equal(first.status, 200, JSON.stringify(first.body));
    rmSync(path.join(home, 'missions', 'PRUNED_LINK.json'));
    const later = await post('/api/board', { boardId: first.body.boardId, blocks });
    assert.equal(later.status, 200, JSON.stringify(later.body));
    assert.equal(readMission('PRUNED_LINK', home), null, 'the board\'s own mission field remakes no record');
    const named = await post('/api/board', { boardId: first.body.boardId, mission: 'PRUNED_LINK', blocks });
    assert.equal(named.status, 200, JSON.stringify(named.body));
    assert.deepEqual(readMission('PRUNED_LINK', home).boards.map(b => b.id), [first.body.boardId]);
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
      await post('/api/board', { title: 'streamed board', mission: 'STREAMED_BOARD', blocks: [{ kind: 'markdown', text: 'x' }] });
      await waitFor(() => stream.saw('STREAMED_BOARD'), { what: 'a missions event for the board post' });
    } finally {
      stream.close();
    }
  });

  // --- the gates --------------------------------------------------------------------

  await check('the cookie may read the list and post a card\'s order, and may not write, launch, join, leave, bind, post a pm order, ack, mark seen or resent, post PR facts, or read one mission or a binding', async () => {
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
      ['GET', '/api/mission/COOKIE', null],
      ['GET', '/api/binding?id=forged', null],
    ]) {
      const r = await rawRequest(port, method, route, { headers: asCookie, body: body && JSON.stringify(body) });
      assert.equal(r.status, 401, `${method} ${route} with the cookie alone is refused`);
    }
    const cookieRecord = readMission('COOKIE', home);
    assert.equal(cookieRecord.summary, undefined);
    assert.equal(cookieRecord.session, null);
    assert.deepEqual(cookieRecord.orders.map(o => o.kind), ['comment'], 'no pm order was stored');
    for (const route of ['/api/missions', '/api/mission/COOKIE']) {
      assert.equal((await rawRequest(port, 'GET', route)).status, 401, `${route} with no credential is refused`);
    }
    assert.equal((await rawRequest(port, 'POST', '/api/mission/COOKIE/order', { headers: { 'content-type': 'application/json' }, body: '{"kind":"stop"}' })).status, 401);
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
