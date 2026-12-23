// The index stops lying (ADR 77): the daemon owes a
// rows endpoint, and the index's own fifteen-second tick fetches it and patches the list
// in place rather than reloading. And it stops WAITING: the page holds the daemon-wide
// stream open (`GET /api/events`) and every push on it wakes one of those same fetches,
// so a change the daemon already knows about lands in a round trip instead of up to
// fifteen seconds later. The tick is untouched and still checked here -- it is the
// fallback when the stream is down, and the only thing that re-labels a relative time on
// a row nothing has changed.
//
// One layer, deliberately: a real daemon on an ephemeral port, with the REAL
// renderIndexPage output parsed by test/dom-stand-in.mjs and the REAL indexScript run
// against it, its relative fetches rewritten onto that daemon and carrying the session
// cookie a browser tab already holds. That is test/support.mjs's `loadIndexAgainstDaemon`,
// the harness test/check-pomodoro-page.mjs uses for the widget, and it is the only seam that can
// prove the two halves meet: a rows endpoint nobody fetches, or a client patch fed a
// hand-written payload, would each pass a narrower check and still leave the index stale.
//
// The tick is FIRED BY HAND rather than waited for -- indexScript takes `setInterval` as
// an injected parameter for exactly this, so "within one poll interval" is checked in
// milliseconds instead of fifteen real seconds. The stream is driven the same way, and
// for the same reason: `EventSource` is injected too, so a push is delivered by hand
// rather than raced for. The events driven in are the REAL ones -- the push checks below
// hold a second, raw `GET /api/events` connection open beside the page (the shape
// test/check-menubar-client.mjs's stream probe already proves) and feed the page exactly
// what the daemon sent it, so a page listening for an event name the daemon never
// broadcasts cannot pass.
//
// NO REAL NOTIFICATION MAY EVER FIRE FROM THIS FILE. It posts awaited rounds into a real
// daemon and never opens a board, which is precisely the shape the stranded rule
// announces -- so `osascript` is a stub on PATH from the first lines below AND the
// stranded grace is pushed a day out of reach, the same belt-and-braces every other
// daemon-booting check in this suite uses.

import assert from 'node:assert/strict';
import { mkdirSync, rmSync, writeFileSync, readFileSync, chmodSync, readdirSync, unlinkSync, statSync, renameSync } from 'node:fs';
import path from 'node:path';
import http from 'node:http';
import { SECRET_HEADER } from '../src/secret.mjs';
import { startServer } from '../src/server.mjs';
import { renderFlowPage } from '../src/indexpage.mjs';
import { boardsLines, renderBoardsList } from '../src/boards-list.mjs';
import { HANG_OUTCOMES } from '../src/missions.mjs';
import { makeMissionFacts } from '../src/mission-facts.mjs';
import { makeTrackStops } from '../src/track-bar.mjs';
import { boardSummaries, boardSummary, searchBoards, writeMission } from '../src/store.mjs';
import { createIndexRows } from '../src/index-rows.mjs';
import { createSessionList } from '../src/sessions.mjs';
import { createMissionsCache, MISSIONS_CACHE_MS } from '../src/missions-cache.mjs';
import { StandInEvent, fetchSettler, parseHTML } from './dom-stand-in.mjs';
import { check, runMain, secretHome, writeStub, rawRequest, projectFor, pageHarness, postBoard, sleep, listBoards } from './support.mjs';

const { loadIndexAgainstDaemon } = await pageHarness();

// The secret sits in the work dir itself and the daemon's home is a `store` folder inside
// it, so CLAUDE_BOARD_HOME is set here rather than by `secretHome`.
const { home: workDir, secret: SECRET } = secretHome('claude-board-index-live-', { secret: 'd'.repeat(64), setHome: false });
const home = path.join(workDir, 'store');
mkdirSync(home, { recursive: true });
process.env.CLAUDE_BOARD_HOME = home;

// The banner rule must never reach the reviewer's screen from this file. Both guards, not
// either: the grace makes it never fire, the PATH stub makes it harmless if it somehow did.
process.env.CLAUDE_BOARD_STRANDED_GRACE_MS = String(24 * 60 * 60 * 1000);
const stubDir = path.join(workDir, 'bin');
writeStub(stubDir, 'osascript', '#!/bin/sh\nexit 0\n');
process.env.PATH = `${stubDir}:${process.env.PATH}`;

const QUESTION = prompt => ({ kind: 'question', prompt, widget: 'single', options: [{ label: 'Yes' }] });

const authed = { headers: { [SECRET_HEADER]: SECRET } };

/** Runs `fn` and answers the board files the daemon tried to parse and could not read, by
 * name: the store warns once per failed parse, so with every file but the ones a check
 * changed made unreadable (`othersUnreadable`), this is a count of the other files parsed. */
async function failedParses(fn) {
  const real = console.warn;
  const failed = [];
  console.warn = (...args) => {
    const m = /skipping unreadable store file boards\/(\S+):/.exec(args.join(' '));
    if (m) failed.push(m[1]);
    else real(...args);
  };
  try {
    await fn();
  } finally {
    console.warn = real;
  }
  return failed;
}

/** Runs `fn` with every board file but `keep` (file names) unreadable to this process, and
 * restores their modes after. A mode change moves neither a file's size, mtime nor inode. */
async function othersUnreadable(keep, fn) {
  const boardsDir = path.join(home, 'boards');
  const modes = readdirSync(boardsDir).filter(f => f.endsWith('.json') && !keep.includes(f))
    .map(f => [f, statSync(path.join(boardsDir, f)).mode]);
  assert.ok(modes.length > 0, 'setup failure: there must be other board files to leave unread');
  try {
    for (const [f] of modes) chmodSync(path.join(boardsDir, f), 0o000);
    return await fn();
  } finally {
    for (const [f, mode] of modes) chmodSync(path.join(boardsDir, f), mode);
  }
}

/** ADR 105: the Master switch ships off, so `ensure` (and the widget's own toggle,
 * which posts the same route) would no-op on a fresh document without this. */
async function enablePomodoro(port) {
  const r = await rawRequest(port, 'POST', '/api/pomodoro/settings', {
    headers: { 'content-type': 'application/json', [SECRET_HEADER]: SECRET },
    body: JSON.stringify({ enabled: true }),
  });
  assert.equal(r.status, 200, `enabling the pomodoro switch failed: ${r.body}`);
}

/** One open index tab: test/support.mjs's `loadIndexAgainstDaemon` (the REAL index page
 * with the REAL indexScript run against it, its fetches rewritten onto the daemon and
 * carrying the session cookie) plus the two things only this file drives by hand, the
 * fifteen-second tick, taken from the `intervals` the loader records, and a push
 * dispatched into the listeners the real script registered on its own stream.
 *
 * `eventSource: false` loads the page in a scope with no EventSource in it at all --
 * an older browser, and the same shape test/check-pure.mjs's narrow function-extraction
 * stand-ins run this script under. The page must still work; that is criterion 5. */
function openIndexTab(port, { query = '', html = null, eventSource = true } = {}) {
  const tab = loadIndexAgainstDaemon(port, { secret: SECRET, page: { query }, html, stream: eventSource, settler });
  const poll = tab.intervals.find(i => i.ms === 15000);
  assert.ok(poll, 'setup failure: the index must register a fifteen-second tick');
  return {
    document: tab.document,
    /** The subscription the page opened, or null if it opened none. */
    stream: tab.stream,
    /** One poll interval, as the page really runs it. */
    async tick() {
      poll.fn();
      await settle();
    },
    /** One push, delivered into the page's own listener exactly as the daemon wrote
     * it on the wire -- `data` is JSON.stringify'd here because a real EventSource
     * hands a listener the raw text of the `data:` line, never a parsed object.
     * Asserts the subscription exists first: with the push path gone there is no
     * stream and no listener, and this says so instead of silently doing nothing. */
    async push(name, data) {
      const stream = tab.stream;
      assert.ok(stream, `the index page must hold the daemon-wide stream open to hear '${name}': nothing constructed an EventSource`);
      const listeners = stream.listeners.get(name) || [];
      assert.ok(listeners.length, `the index page must listen for '${name}' on the daemon-wide stream`);
      stream.dispatch(name, JSON.stringify(data));
      await settle();
    },
    restoreFetch: tab.restoreFetch,
  };
}

// Settling, not sleeping: node 26 broke the fixed-sleep version of this
// (QUIRKS.md "A fixed flush sleep is a bet on node's loopback latency"). The loader
// tracks every page fetch on this one settler, so `settle` drains them all.
const settler = fetchSettler();
const settle = () => settler.settle();

/** A second subscriber on `GET /api/events`, held open beside the page the way
 * bin/menubar.m holds it -- raw HTTP, no page, no client script (the shape
 * test/check-menubar-client.mjs's stream probe already proves out). Two jobs here:
 * it is what proves the daemon really broadcasts the event the page is listening
 * for (its payload is fed straight into the page, never hand-written), and it is
 * the menu bar's stand-in for the other direction of criterion 3 -- an action taken
 * on the index page has to reach it.
 *
 * Frames are split on the blank line SSE separates them with, so the `: connected`
 * and `: heartbeat` comment frames the daemon also writes are simply not events. */
function openWireStream(port) {
  const events = [];
  let raw = '';
  let pending = '';
  const req = http.request({
    host: '127.0.0.1',
    port,
    method: 'GET',
    path: '/api/events',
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
    });
  });
  // A stream this check destroys on its way out reports the destruction as an error;
  // there is nothing to do about it and nothing to say.
  req.on('error', () => {});
  req.end();

  const until = async (what, ready, ms = 3000) => {
    const deadline = Date.now() + ms;
    for (;;) {
      const hit = ready();
      if (hit) return hit;
      if (Date.now() >= deadline) throw new Error(`${what} never arrived within ${ms}ms -- the stream carried: ${JSON.stringify(raw)}`);
      await sleep(20);
    }
  };

  return {
    /** Resolve once the daemon has actually accepted the subscription. Anything
     * triggered before this could be broadcast to nobody and lost -- the stream
     * holds no history, which is the whole reason the page re-fetches on connect. */
    connected: () => until("the stream's own ': connected' line", () => raw.includes(': connected') || null),
    /** The next event of that name, removed from the queue so a second call waits
     * for a genuinely new one rather than re-reading the last. */
    next: (name, ms) => until(`a '${name}' event`, () => {
      const i = events.findIndex(e => e.name === name);
      return i === -1 ? null : events.splice(i, 1)[0];
    }, ms),
    close() { req.destroy(); },
  };
}

const rows = doc => doc.querySelectorAll('a.thread-item');
const rowFor = (doc, threadId) => rows(doc).find(r => r.getAttribute('data-thread-id') === threadId) || null;

/** The group a row sits in, as a reader sees it: the header's label and count, and how
 * many board lines the group holds. */
function groupOf(row) {
  const group = row.parentElement;
  assert.equal(group.getAttribute('class'), 'thread-group', 'a board line sits inside a group');
  const head = group.querySelector('h2.thread-group-head');
  return {
    label: head.textContent.replace(head.querySelector('.thread-group-count').textContent, '').trim(),
    count: Number(head.querySelector('.thread-group-count').textContent),
    lines: group.querySelectorAll('a.thread-item').length,
  };
}

async function main() {
  // `let`, not `const`: one check below genuinely restarts this daemon -- same home,
  // same port, and a brand-new stream hub that has never heard of the page still
  // sitting open against it -- and rebinds `server` to the replacement so the finally
  // at the foot of this function closes the daemon that is actually running.
  let { server, port } = await startServer({ home, port: 0 });

  try {
    // ---------------------------------------------------------------------------------
    // The endpoint itself.
    // ---------------------------------------------------------------------------------

    await check('GET /api/index/rows answers the rows and nothing else -- no page, no styles, no board bodies', async () => {
      const posted = await postBoard(port, SECRET, { title: 'First session', blocks: [QUESTION('Ship?')], cwd: projectFor(workDir, 'alpha') });
      const r = await rawRequest(port, 'GET', '/api/index/rows', { headers: { [SECRET_HEADER]: SECRET } });
      assert.equal(r.status, 200);
      const { html } = JSON.parse(r.body);
      assert.match(html, /class="thread-item/, 'the rows themselves');
      assert.ok(html.includes(posted.boardId), 'naming the board each row opens');
      assert.ok(!html.includes('<!doctype'), 'and not the page around them');
      assert.ok(!html.includes('<style'), 'nor the stylesheet a reload would ship again');
      assert.ok(!html.includes('Ship?'), 'nor any board content: this is the index, not a search');
    });

    await check('the rows endpoint honours the same ?q= filter the page was rendered with', async () => {
      await postBoard(port, SECRET, { title: 'A different session', blocks: [QUESTION('And this?')], cwd: projectFor(workDir, 'beta') });
      const all = JSON.parse((await rawRequest(port, 'GET', '/api/index/rows', { headers: { [SECRET_HEADER]: SECRET } })).body);
      assert.equal((all.html.match(/class="thread-item/g) || []).length, 2, 'both sessions, unfiltered');

      const filtered = JSON.parse((await rawRequest(port, 'GET', '/api/index/rows?q=beta', { headers: { [SECRET_HEADER]: SECRET } })).body);
      assert.equal((filtered.html.match(/class="thread-item/g) || []).length, 1, 'the filter really filters');
      assert.ok(filtered.html.includes('A different session'));

      const none = JSON.parse((await rawRequest(port, 'GET', '/api/index/rows?q=nothing-matches-this', { headers: { [SECRET_HEADER]: SECRET } })).body);
      assert.match(none.html, /Nothing matches/, 'and an empty search says so, rather than reading as an empty store');
    });

    await check('the rows endpoint answers 401 to a caller with no credential, like the index it feeds', async () => {
      const r = await rawRequest(port, 'GET', '/api/index/rows');
      assert.equal(r.status, 401, 'a caller with no credential must be refused the session list, not merely fail to get it');
    });

    await check('an unchanged store answers the poll without parsing a single board document', async () => {
      // What makes this route cheap enough to answer every fifteen seconds for every open
      // index (ADR 77), and the Boards list and Home cheap to open: a parse of every board
      // document -- and a page board's document can be megabytes -- runs on the same event
      // loop as every blocked /wait and every SSE heartbeat.
      //
      // Proved by taking the documents away underneath the daemon rather than by timing
      // anything: with the files unreadable, a route that still parsed them could not
      // possibly return the same rows, and the store warns for each one it failed to read.
      // The board summaries' stamp (size, mtime, inode, read by a stat) is unaffected by
      // the mode change, so a route built on them answers exactly as before.
      const before = JSON.parse((await rawRequest(port, 'GET', '/api/index/rows', { headers: { [SECRET_HEADER]: SECRET } })).body);
      assert.match(before.html, /class="thread-item/, 'setup failure: there must be rows to serve');
      const listBefore = (await rawRequest(port, 'GET', '/boards', authed)).body;
      const waitingBefore = JSON.parse((await rawRequest(port, 'GET', '/api/waiting', authed)).body).waiting;

      const failed = await failedParses(() => othersUnreadable([], async () => {
        const after = JSON.parse((await rawRequest(port, 'GET', '/api/index/rows', { headers: { [SECRET_HEADER]: SECRET } })).body);
        assert.equal(after.html, before.html,
          'an unchanged store must be answered from the board summaries, without opening a board document');
        assert.equal((await rawRequest(port, 'GET', '/boards', authed)).body, listBefore, 'and so must the Boards list');
        assert.deepEqual(JSON.parse((await rawRequest(port, 'GET', '/api/waiting', authed)).body).waiting, waitingBefore, 'and the waiting rows');
        assert.equal((await rawRequest(port, 'GET', '/', authed)).status, 200, 'and Home');
      }));
      assert.deepEqual(failed, [], 'no board file is parsed when none changed');
    });

    await check('one board file changed on disk: the next read of the Boards list parses that file, and no read of the Boards list, its rows, the waiting rows or Home parses another', async () => {
      const posted = await postBoard(port, SECRET, { title: 'Changed on disk', blocks: [QUESTION('Still?')], cwd: projectFor(workDir, 'iota') });
      const READS = ['/boards', '/api/index/rows', '/api/waiting', '/'];
      for (const route of READS) assert.equal((await rawRequest(port, 'GET', route, authed)).status, 200);

      const name = `${posted.boardId}.json`;
      const file = path.join(home, 'boards', name);
      const stored = JSON.parse(readFileSync(file, 'utf8'));
      stored.title = 'Renamed on disk by another writer';
      const bodies = {};
      const failed = await failedParses(() => othersUnreadable([name], async () => {
        writeFileSync(file, JSON.stringify(stored, null, 2));
        for (const route of READS) {
          const r = await rawRequest(port, 'GET', route, authed);
          assert.equal(r.status, 200, `${route} answers`);
          bodies[route] = r.body;
        }
      }));
      assert.deepEqual(failed, [], 'no other board file is parsed');
      assert.ok(bodies['/boards'].includes('Renamed on disk by another writer'), 'the changed file is parsed: the Boards list shows its new title');
      assert.ok(JSON.parse(bodies['/api/index/rows']).html.includes('Renamed on disk by another writer'), 'and so do its rows');
      assert.ok(JSON.parse(bodies['/api/waiting']).waiting.some(w => w.boardId === posted.boardId && w.title === 'Renamed on disk by another writer'), 'and the waiting rows');
    });

    await check('the Boards list\'s rows equal an uncached build on the same store', async () => {
      await postBoard(port, SECRET, { title: 'Uncached build', blocks: [QUESTION('First?')], cwd: projectFor(workDir, 'kappa') });
      for (const query of ['', 'kappa']) {
        const summaries = boardSummaries(home);
        const expected = renderBoardsList({ lines: boardsLines({ summaries }), query, hits: searchBoards(query, home) });
        const q = query ? `?q=${query}` : '';
        assert.equal(JSON.parse((await rawRequest(port, 'GET', `/api/index/rows${q}`, authed)).body).html, expected, `the rows endpoint, query "${query}"`);
        const page = (await rawRequest(port, 'GET', `/boards${q}`, authed)).body;
        const open = `<div class="thread-list" data-query="${query}">\n    `;
        const at = page.indexOf(open) + open.length;
        assert.ok(at >= open.length, 'setup failure: the page holds its thread list');
        assert.equal(page.slice(at, at + expected.length + '\n  </div>'.length), `${expected}\n  </div>`, `the Boards list, query "${query}"`);
      }
    });

    await check('a store that HAS changed is re-read, however cheap the unchanged case is', async () => {
      // The other direction, and the one that matters more: a summary kept when its file
      // changed is an index that lies. Both edges a board can move on -- a new file, and
      // an existing file rewritten -- are checked, since they show differently (the
      // directory listing versus one entry's size, mtime and inode).
      const before = JSON.parse((await rawRequest(port, 'GET', '/api/index/rows', { headers: { [SECRET_HEADER]: SECRET } })).body);

      const posted = await postBoard(port, SECRET, { title: 'Freshly posted', blocks: [QUESTION('New?')], cwd: projectFor(workDir, 'eta') });
      const added = JSON.parse((await rawRequest(port, 'GET', '/api/index/rows', { headers: { [SECRET_HEADER]: SECRET } })).body);
      assert.notEqual(added.html, before.html, 'a new board must be picked up');
      assert.ok(added.html.includes('Freshly posted'));

      await sleep(1100); // mtime has second resolution on some stores
      await postBoard(port, SECRET, { boardId: posted.boardId, blocks: [QUESTION('Amended?')] });
      const amended = JSON.parse((await rawRequest(port, 'GET', '/api/index/rows', { headers: { [SECRET_HEADER]: SECRET } })).body);
      assert.notEqual(amended.html, added.html, 'a board rewritten in place must be picked up too');
    });

    await check('the index\'s rows stay as built while the session watcher lists a mission\'s session once more, and are built again when the mission\'s state moves with no file written', () => {
      let builds = 0;
      let clock = Date.now();
      const at = new Date(clock).toISOString();
      const session = { id: 'sess-listed', pid: process.pid, procStart: '2026-12-01T08:00:00Z' };
      writeMission({ key: 'LISTED', title: 'A listed mission', phase: 'direct', state: 'waiting', createdAt: at, updatedAt: at, boards: [], prs: [], orders: [], history: [], session: { ...session, startedAt: at, seenAt: at } }, home);
      const sessions = createSessionList({ now: () => clock });
      const cache = createMissionsCache({ home, now: () => clock, sessions });
      const index = createIndexRows({ home, now: () => clock, build: opts => { builds += 1; return renderBoardsList(opts); } });
      const poll = running => {
        sessions.replace({ intervalMs: 600_000, sessions: [{ ...session, kind: 'interactive', jobId: null, cwd: '/Users/pm/work/repo', login: null, name: null, status: 'idle', reason: null, ...(running ? { running } : {}) }] });
        index.rows('', cache.look(clock));
        const { view, listedAt } = cache.look(clock).overview().missions.find(m => m.key === 'LISTED');
        return [view, listedAt];
      };
      try {
        assert.deepEqual([poll(), builds], [['waiting', at], 1]);
        clock += MISSIONS_CACHE_MS;
        assert.deepEqual([poll(), builds], [['waiting', new Date(clock).toISOString()], 1], 'listed again, later');
        assert.deepEqual([poll({ agents: 1, commands: 0 })[0], builds], ['working', 2]);
      } finally {
        sessions.close();
        rmSync(path.join(home, 'missions', 'LISTED.json'));
      }
    });

    await check('the index\'s rows are built once while no board or mission changed, and again once one changes or a wait lapses', async () => {
      let builds = 0;
      const build = opts => {
        builds += 1;
        return renderBoardsList(opts);
      };
      let clock = Date.now();
      const cache = createMissionsCache({ home, now: () => clock });
      const index = createIndexRows({ home, build, now: () => clock });
      const rows = { rows: query => index.rows(query, cache.look(clock)) };
      const posted = await postBoard(port, SECRET, { title: 'Counted rows', blocks: [QUESTION('Counted?')], cwd: projectFor(workDir, 'omicron') });
      const file = path.join(home, 'boards', `${posted.boardId}.json`);
      const stored = JSON.parse(readFileSync(file, 'utf8'));
      const deadline = clock + 60_000;
      stored.rounds[0].awaitDeadline = new Date(deadline).toISOString();
      writeFileSync(file, JSON.stringify(stored));

      const first = rows.rows('');
      assert.equal(builds, 1, 'the first load builds');
      assert.equal(first, renderBoardsList({ lines: boardsLines({ summaries: boardSummaries(home, clock) }), now: clock }), 'the rows an uncached build makes');
      assert.equal(rows.rows(''), first);
      assert.equal(builds, 1, 'a load with no board changed builds nothing');
      rows.rows('omicron');
      rows.rows('omicron');
      assert.equal(builds, 2, 'each filter is built once');
      rows.rows('');
      assert.equal(builds, 2, 'and kept beside the others');

      await postBoard(port, SECRET, { title: 'Counted rows, another', blocks: [QUESTION('Another?')], cwd: projectFor(workDir, 'omicron') });
      assert.ok(rows.rows('').includes('Counted rows, another'), 'a board posted is listed on the next load');
      assert.equal(builds, 3, 'built again once a board changed');

      const live = rows.rows('');
      clock = deadline - 1;
      assert.equal(rows.rows(''), live);
      assert.equal(builds, 3, 'kept until the wait lapses');
      clock = deadline;
      const lapsed = rows.rows('');
      assert.equal(builds, 4, 'built again once a wait lapsed, with no file written');
      assert.notEqual(lapsed, live, 'the lapsed round reads settled');
      rows.rows('');
      assert.equal(builds, 4, 'and kept after it');

      clock += MISSIONS_CACHE_MS;
      rows.rows('');
      assert.equal(builds, 4, 'the missions read again, and none changed');
      writeMission({ key: 'COUNTED', title: 'A counted mission', phase: 'grill', state: 'working', createdAt: new Date(clock).toISOString(), updatedAt: new Date(clock).toISOString(), boards: [], prs: [], orders: [], history: [] }, home);
      assert.ok(rows.rows('').includes('A counted mission'));
      assert.equal(builds, 5, 'built again once a mission changed');
      const unread = { ...cache.look(clock), overview: () => { throw new Error('no missions today'); } };
      assert.ok(index.rows('', unread).includes('Counted rows, another'), 'missions that cannot be read leave the boards listed');
    });

    await check('two polls of the rows endpoint with no board changed answer the same html, a filtered poll between them included', async () => {
      const poll = async q => JSON.parse((await rawRequest(port, 'GET', `/api/index/rows${q ? `?q=${q}` : ''}`, authed)).body).html;
      const first = await poll('');
      assert.notEqual(await poll('omicron'), first, 'setup failure: the filter narrows the rows');
      assert.equal(await poll(''), first);
    });

    const stampOf = file => { const st = statSync(file); return `${st.size}:${st.mtimeMs}:${st.ino}`; };
    const rowsList = async id => JSON.parse((await rawRequest(port, 'GET', '/api/index/rows', authed)).body).html.includes(id);

    await check('a board file the store cannot open is listed again on the next read once it opens, its stamp unchanged', async () => {
      const posted = await postBoard(port, SECRET, { title: 'Briefly shut', blocks: [QUESTION('Open?')], cwd: projectFor(workDir, 'lambda') });
      const name = `${posted.boardId}.json`;
      const file = path.join(home, 'boards', name);
      writeFileSync(file, readFileSync(file, 'utf8').replace('Briefly shut', 'Briefly shut, then rewritten'));
      const mode = statSync(file).mode;
      const stamp = stampOf(file);
      let failed;
      try {
        chmodSync(file, 0o000);
        failed = await failedParses(async () => assert.equal(await rowsList(posted.boardId), false, 'setup: a file the store cannot open is not listed'));
      } finally {
        chmodSync(file, mode);
      }
      assert.deepEqual([...new Set(failed)], [name], 'setup: the read failed on that file');
      assert.equal(stampOf(file), stamp, 'setup: the stamp did not move');
      assert.equal(await rowsList(posted.boardId), true, 'listed again on the next read');
      assert.ok(JSON.parse((await rawRequest(port, 'GET', '/api/waiting', authed)).body).waiting.some(w => w.boardId === posted.boardId), 'and on the waiting rows');
    });

    await check('a board file that does not parse is skipped, and not parsed again while its stamp holds', async () => {
      const name = 'b_doesnotparse.json';
      const file = path.join(home, 'boards', name);
      writeFileSync(file, '{"id": "b_doesnotparse", ');
      try {
        const failed = await failedParses(async () => {
          for (const route of ['/api/index/rows', '/boards', '/api/waiting', '/api/index/rows']) {
            const r = await rawRequest(port, 'GET', route, authed);
            assert.equal(r.status, 200, `${route} answers`);
            assert.ok(!r.body.includes('b_doesnotparse'), `${route} leaves it out`);
          }
        });
        assert.deepEqual(failed, [name], 'parsed once, at the first read');
      } finally {
        unlinkSync(file);
      }
    });

    await check('the board summaries list exactly the board files readBoard reads: rounds the sweep cannot walk leave a board out, a null option does not', async () => {
      const at = new Date().toISOString();
      const board = id => ({
        id, thread: `t_${id}`, cwd: projectFor(workDir, 'mu'), title: id, createdAt: at, updatedAt: at,
        rounds: [{ n: 1, status: 'open', awaited: true, postedAt: at }],
        blocks: [{ kind: 'question', id: 'q1', round: 1, prompt: 'Which?', widget: 'single', options: [{ label: 'A' }] }],
      });
      const shapes = {
        b_shape_well_formed: b => b,
        b_shape_rounds_object: b => ({ ...b, rounds: { 1: b.rounds[0] } }),
        b_shape_null_round: b => ({ ...b, rounds: [...b.rounds, null] }),
        b_shape_null_option: b => ({ ...b, blocks: [{ ...b.blocks[0], options: [{ label: 'A' }, null] }] }),
      };
      const files = Object.entries(shapes).map(([id, shape]) => {
        const file = path.join(home, 'boards', `${id}.json`);
        writeFileSync(file, JSON.stringify(shape(board(id))));
        return file;
      });
      const ofShapes = list => list.map(b => b.id).filter(id => id in shapes).sort();
      try {
        let summarized;
        const failed = await failedParses(() => { summarized = ofShapes(boardSummaries(home)); });
        assert.deepEqual(summarized, ['b_shape_null_option', 'b_shape_well_formed']);
        assert.deepEqual(failed.sort(), ['b_shape_null_round.json', 'b_shape_rounds_object.json'], 'each one left out is warned');
        let read;
        await failedParses(async () => { read = ofShapes(await listBoards(home)); });
        assert.deepEqual(summarized, read, 'as readBoard reads the same files');
        assert.equal(await rowsList('b_shape_null_option'), true, 'the Boards list lists the board with a null option');
      } finally {
        for (const file of files) unlinkSync(file);
      }
    });

    await check('a board file that leaves the store is forgotten: back under its old stamp, it is read again, not served from memory', async () => {
      const posted = await postBoard(port, SECRET, { title: 'Out and back', blocks: [QUESTION('Back?')], cwd: projectFor(workDir, 'nu') });
      const name = `${posted.boardId}.json`;
      const file = path.join(home, 'boards', name);
      const aside = path.join(workDir, name);
      const mode = statSync(file).mode;
      const stamp = stampOf(file);
      assert.equal(await rowsList(posted.boardId), true, 'setup: listed');
      // Back shut, so a read of it fails and says so, while one served from memory lists it.
      const backShut = async () => {
        chmodSync(aside, 0o000);
        renameSync(aside, file);
        assert.equal(stampOf(file), stamp, 'setup: back under the stamp it left with');
      };
      const ways = [
        ['the Boards list', async () => rowsList(posted.boardId)],
        ['boardSummary', async () => boardSummary(posted.boardId, home) !== null],
      ];
      for (const [reader, listed] of ways) {
        renameSync(file, aside);
        try {
          assert.equal(await listed(), false, `${reader}: gone while it is out`);
          await backShut();
          const failed = await failedParses(async () => assert.equal(await listed(), false, `${reader}: back shut, it is read and not listed`));
          assert.deepEqual([...new Set(failed)], [name], `${reader}: the store tried to read it`);
        } finally {
          chmodSync(file, mode);
        }
        assert.equal(await rowsList(posted.boardId), true, `${reader}: listed once it opens`);
      }
    });

    await check('criterion 9: a round whose wait LAPSES settles its row, with nothing else writing to the store', async () => {
      // The one status change that happens with no write behind it, so no file stamp can
      // see it. A lapsed awaited round is swept in MEMORY at each read -- "a sweep on read
      // rather than a write on read" -- so when the wait dies the row's live dot and
      // rounds-left badge change while the file stays byte-identical: same size, same
      // mtime, same listing. The board summaries hold the round as stored and settle the
      // clock at each read.
      //
      // Reachable whenever a round lapses with no agent parked in /wait, which is the
      // ordinary abandoned session: the reviewer closed the terminal, or the MCP call was
      // interrupted. `handleWait`'s own timeout branch writes, so the still-waiting case
      // heals itself; this one does not, and an index left open overnight on a quiet store
      // would go on showing a live dot for a wait that died hours ago.
      //
      // The other status checks in this file move a row by SUBMITTING, which writes, so
      // none of them can see this.
      const posted = await postBoard(port, SECRET, { title: 'About to lapse', blocks: [QUESTION('Quickly?')], cwd: projectFor(workDir, 'theta') });
      const tab = openIndexTab(port);
      try {
        await tab.tick();
        const live = rowFor(tab.document, posted.thread);
        assert.ok(live, 'setup failure: no row for the board under test');
        assert.equal(live.getAttribute('data-live'), 'true');
        assert.equal(live.getAttribute('data-rounds-left'), '1');
        const waitingOf = async () => JSON.parse((await rawRequest(port, 'GET', '/api/waiting', authed)).body).waiting
          .some(w => w.boardId === posted.boardId);
        assert.equal(await waitingOf(), true, 'setup failure: the round is on the waiting rows while its wait lives');

        // Bring its deadline in close. This IS a write, so the file's stamp moves -- the
        // point is what happens AFTER it, with nothing touching the store at all.
        const file = readdirSync(path.join(home, 'boards')).find(f => f.startsWith(posted.boardId));
        const stored = JSON.parse(readFileSync(path.join(home, 'boards', file), 'utf8'));
        stored.rounds[0].awaitDeadline = new Date(Date.now() + 250).toISOString();
        writeFileSync(path.join(home, 'boards', file), JSON.stringify(stored));

        await tab.tick(); // still live, and this is the read that summarizes the file
        assert.equal(rowFor(tab.document, posted.thread).getAttribute('data-live'), 'true',
          'setup failure: the wait must still be alive at this point');
        const printBefore = statSync(path.join(home, 'boards', file)).mtimeMs;

        await sleep(400); // the wait dies, and NOTHING writes
        assert.equal(statSync(path.join(home, 'boards', file)).mtimeMs, printBefore,
          'setup sanity: the board file really is untouched, so only a lapse can have changed the row');

        await tab.tick();
        const settled = rowFor(tab.document, posted.thread);
        assert.equal(settled.getAttribute('data-live'), 'false', 'criterion 9: the row settles within one tick');
        assert.equal(settled.getAttribute('data-rounds-left'), '0', 'and the reviewer is no longer told they owe a trip');
        assert.equal(settled.querySelector('.rounds-left-badge'), null);
        assert.equal(await waitingOf(), false, 'and the waiting rows drop the round on the next read');
      } finally {
        tab.restoreFetch();
      }
    });

    // ---------------------------------------------------------------------------------
    // Criterion 9: the index reflects the store within one poll interval, with no reload.
    // ---------------------------------------------------------------------------------

    await check('criterion 9: a board posted after the page loaded appears within one tick, with no reload', async () => {
      const tab = openIndexTab(port);
      try {
        assert.equal(rows(tab.document).length, 0, 'the page was rendered against an empty list on purpose');
        await tab.tick();
        assert.ok(rows(tab.document).length >= 2, 'the sessions already in the store arrive on the first tick');

        const posted = await postBoard(port, SECRET, { title: 'Posted after load', blocks: [QUESTION('Now?')], cwd: projectFor(workDir, 'gamma') });
        await tab.tick();
        const row = rowFor(tab.document, posted.thread);
        assert.ok(row, 'the new session has a row of its own');
        assert.ok(row.getAttribute('href').includes(posted.boardId), 'linking the board it is about');
      } finally {
        tab.restoreFetch();
      }
    });

    await check('criterion 9: a board\'s status, round count and last-activity all move within one tick', async () => {
      // Round 1 is an awaited PAGE round (an html block plus `wait`, ADR.md entry 45)
      // rather than a question, because a post into a still-open question round AMENDS it
      // (src/server.mjs handlePostBoard) instead of minting round 2 -- and a round count
      // that cannot move proves nothing.
      const posted = await postBoard(port, SECRET, {
        title: 'Moving session',
        blocks: [{ kind: 'html', html: '<p>an artifact to comment on</p>' }],
        cwd: projectFor(workDir, 'delta'),
        wait: true,
      });
      const tab = openIndexTab(port);
      try {
        await tab.tick();
        const before = rowFor(tab.document, posted.thread);
        assert.ok(before, 'setup failure: no row for the session under test');
        assert.equal(before.getAttribute('data-live'), 'true', 'a board with an awaited round is live');
        assert.equal(before.getAttribute('data-rounds-left'), '1');
        const beforeStamp = before.querySelector('time.rel-time').getAttribute('datetime');
        assert.equal(before.querySelector('.thread-rounds').textContent, '1 round', 'one round so far');
        const waiting = groupOf(before);
        assert.equal(waiting.label, 'Waiting on you', 'a board with a round waiting sits under Waiting on you');
        assert.equal(waiting.count, waiting.lines, 'and the header counts the boards under it');
        assert.equal(rows(tab.document)[0].parentElement, before.parentElement, 'the Waiting on you group comes first');

        // A second round on the same board: the count moves, the activity stamp moves.
        await sleep(1100); // updatedAt has second resolution
        await postBoard(port, SECRET, { boardId: posted.boardId, blocks: [QUESTION('And now?')] });
        await tab.tick();
        const moved = rowFor(tab.document, posted.thread);
        assert.equal(moved.querySelector('.thread-rounds').textContent, '2 rounds', 'the round count moved');
        assert.equal(moved.getAttribute('data-rounds-left'), '2', 'and so did the trips the reviewer owes');
        assert.notEqual(moved.querySelector('time.rel-time').getAttribute('datetime'), beforeStamp,
          'and the last-activity stamp moved with it');

        // Answering everything settles the row: the status pill and the live dot go.
        for (const round of [1, 2]) {
          const r = await rawRequest(port, 'POST', `/api/board/${posted.boardId}/submit`, {
            headers: { 'content-type': 'application/json', [SECRET_HEADER]: SECRET },
            body: JSON.stringify({ round, action: 'send', answers: [], comments: [] }),
          });
          assert.equal(r.status, 200, `submit failed: ${r.body}`);
        }
        await tab.tick();
        const settled = rowFor(tab.document, posted.thread);
        assert.equal(settled.getAttribute('data-live'), 'false', 'the status changed without a reload');
        assert.equal(settled.getAttribute('data-rounds-left'), '0');
        assert.equal(settled.querySelector('.rounds-left-badge'), null, 'and the badge is gone, not reading zero');
        const earlier = groupOf(settled);
        assert.equal(earlier.label, 'Boards outside a mission', 'the answered board left Waiting on you on the repaint');
        assert.equal(earlier.count, earlier.lines, 'and that header counts the boards under it');
      } finally {
        tab.restoreFetch();
      }
    });

    await check('criterion 9: a board that disappears from the store loses its row within one tick', async () => {
      const posted = await postBoard(port, SECRET, { title: 'Doomed session', blocks: [QUESTION('Briefly?')], cwd: projectFor(workDir, 'epsilon') });
      const tab = openIndexTab(port);
      try {
        await tab.tick();
        assert.ok(rowFor(tab.document, posted.thread), 'setup failure: it has to be there before it can go');

        // Removed the way the archive would remove it: the document leaves the store.
        const file = readdirSync(path.join(home, 'boards')).find(f => f.startsWith(posted.boardId));
        assert.ok(file, 'setup failure: no stored board document to remove');
        unlinkSync(path.join(home, 'boards', file));

        await tab.tick();
        assert.equal(rowFor(tab.document, posted.thread), null, 'the row goes with the board');
      } finally {
        tab.restoreFetch();
      }
    });

    await check('a daemon slower than the tick gets ONE outstanding poll, not one per tick', async () => {
      // Without a guard, a daemon answering slower than fifteen seconds accumulates an
      // outstanding request per tick, and the answers can land out of order: a slow tick-1
      // response arriving after a fast tick-2 response differs from what was last patched
      // in, so it patches the OLDER rows in over the newer ones. It self-corrects on the
      // next tick, which is why this is a stale list rather than a leak -- but a stale
      // list shown for no reason is exactly what this ticket is about.
      const tab = openIndexTab(port);
      try {
        await tab.tick(); // one real poll first, so the list is populated and normal
        const outstanding = [];
        globalThis.fetch = url => {
          outstanding.push(url);
          return new Promise(() => {}); // a daemon that never answers
        };
        await tab.tick();
        await tab.tick();
        await tab.tick();
        assert.deepEqual(outstanding, ['/api/index/rows?q=', '/api/waiting'], 'three ticks against a hanging daemon must leave exactly one request in flight for the rows and one for the bar\'s counts');
      } finally {
        tab.restoreFetch();
      }
    });

    await check('a failed poll does not stop the list updating for the life of the tab', async () => {
      // The other half of the guard, and the way it could go badly wrong: a flag cleared
      // only on the success path would be left set by the first network hiccup, and the
      // index would never update again -- silently, and for as long as the tab stayed
      // open. Worse than the pile-up it guards against.
      const tab = openIndexTab(port);
      try {
        const realFetch = globalThis.fetch;
        globalThis.fetch = () => Promise.reject(new Error('daemon mid-restart'));
        await tab.tick();
        assert.equal(rows(tab.document).length, 0, 'a failed poll leaves the list exactly as it was');

        globalThis.fetch = realFetch;
        await tab.tick();
        assert.ok(rows(tab.document).length > 0, 'and the very next tick recovers');
      } finally {
        tab.restoreFetch();
      }
    });

    await check('an unchanged store leaves the list completely alone', async () => {
      // The other half of "patch in place": most ticks change nothing, and a tick that
      // changes nothing must not touch the DOM at all -- an unconditional repaint every
      // fifteen seconds would drop a text selection the reader was in the middle of.
      const tab = openIndexTab(port);
      try {
        await tab.tick();
        const first = rows(tab.document)[0];
        assert.ok(first, 'setup failure: the store is not empty by now');
        await tab.tick();
        assert.equal(rows(tab.document)[0], first, 'the very same element object, not an equal-looking replacement');
      } finally {
        tab.restoreFetch();
      }
    });

    // ---------------------------------------------------------------------------------
    // Criteria 10 and 6: an update, from the tick or a push, preserves scroll position
    // and the search box.
    // ---------------------------------------------------------------------------------

    await check('criteria 10 and 6: a live update, from the tick or from a push, preserves scroll position and whatever is typed in the search box', async () => {
      const tab = openIndexTab(port);
      try {
        await tab.tick();
        const input = tab.document.querySelector('input.search-input');
        const list = tab.document.querySelector('div.thread-list');
        const body = tab.document.querySelector('body');
        assert.ok(input && list && body, 'setup failure: the page shell is not what this asserts against');

        // The reader has scrolled down and started typing a filter without submitting it.
        tab.document.documentElement.scrollTop = 420;
        input.value = 'half-typed filt';

        // ... and while they are typing, a board lands.
        await postBoard(port, SECRET, { title: 'Landed mid-type', blocks: [QUESTION('Rudely?')], cwd: projectFor(workDir, 'zeta') });
        await tab.tick();
        assert.ok(rows(tab.document).some(r => r.textContent.includes('Landed mid-type')),
          'setup failure: this only proves anything if the update really happened');

        assert.equal(tab.document.documentElement.scrollTop, 420, 'the scroll position survives the update');
        assert.equal(tab.document.querySelector('input.search-input'), input,
          'the search box is the same element -- a reload or a shell re-render would replace it');
        assert.equal(input.value, 'half-typed filt', 'and what was typed into it is still there');
        assert.equal(tab.document.querySelector('div.thread-list'), list, 'the list itself is patched, not replaced');
        assert.equal(tab.document.querySelector('body'), body, 'and nothing above it is rebuilt');

        // Criterion 6: the same five invariants when the update arrives on the daemon's
        // push instead of the tick. The 'waiting' listener reaches the same patchRows, and
        // a push that reloaded or re-rendered the shell would throw a half-typed filter
        // away while the reader was still typing. A hand-shaped event is enough: the
        // payload is not read, and criterion 1 below proves the daemon sends this name.
        await postBoard(port, SECRET, { title: 'Pushed mid-type', blocks: [QUESTION('Rudely?')], cwd: projectFor(workDir, 'kappa') });
        await tab.push('waiting', { total: 1, now: Date.now() });
        assert.ok(rows(tab.document).some(r => r.textContent.includes('Pushed mid-type')),
          'setup failure: this only proves anything if the push really updated the list');
        assert.equal(tab.document.documentElement.scrollTop, 420, 'the scroll position survives a push');
        assert.equal(tab.document.querySelector('input.search-input'), input, 'the search box is the same element after a push');
        assert.equal(input.value, 'half-typed filt', 'and what was typed into it is still there');
        assert.equal(tab.document.querySelector('div.thread-list'), list, 'the list is patched by a push too, not replaced');
        assert.equal(tab.document.querySelector('body'), body, 'and nothing above it is rebuilt');
      } finally {
        tab.restoreFetch();
      }
    });

    await check('criterion 10: an update under an active filter keeps the filter, rather than showing everything', async () => {
      // The page was served with ?q=, so the poll has to ask for the same rows. Fetching
      // the unfiltered list would silently undo a filter the reader is looking at.
      const tab = openIndexTab(port, { query: 'delta' });
      try {
        await tab.tick();
        const shown = rows(tab.document);
        assert.ok(shown.length >= 1, 'the filtered rows arrive');
        assert.ok(shown.every(r => r.textContent.includes('Moving session')),
          `the poll must carry the page's own filter, got: ${shown.map(r => r.textContent.trim()).join(' | ')}`);
      } finally {
        tab.restoreFetch();
      }
    });

    await check('the Boards view the daemon serves at /boards is the live list, polling under its own filter', async () => {
      // The page itself, as GET /boards serves it, rather than renderIndexPage called
      // here: the boards list moved off '/', and a route serving a page whose list the
      // tick cannot find, or under a filter it did not render, leaves a stale list.
      const served = await rawRequest(port, 'GET', '/boards?q=delta', { headers: { [SECRET_HEADER]: SECRET } });
      assert.equal(served.status, 200, `GET /boards failed: ${served.status}`);
      const tab = openIndexTab(port, { html: served.body });
      try {
        assert.equal(rows(tab.document).length, rows(tab.document).filter(r => r.textContent.includes('Moving session')).length,
          'setup: the served list is already filtered');
        const posted = await postBoard(port, SECRET, { title: 'Moving session, later', blocks: [QUESTION('Later?')], cwd: projectFor(workDir, 'delta-later') });
        await postBoard(port, SECRET, { title: 'Outside the filter', blocks: [QUESTION('Out?')], cwd: projectFor(workDir, 'omega') });
        await tab.tick();
        assert.ok(rowFor(tab.document, posted.thread), 'a matching board posted after the page loaded arrives on the tick');
        const shown = rows(tab.document).map(r => r.textContent.trim());
        assert.ok(shown.every(t => t.includes('Moving session')), `the tick keeps the served filter, got: ${shown.join(' | ')}`);
      } finally {
        tab.restoreFetch();
      }
    });

    // ---------------------------------------------------------------------------------
    // The push path: the page hears about a change instead of waiting for one.
    //
    // No tick is ever what DELIVERS the change under test below. That is the whole
    // point -- a tick fired after the change would make every one of these pass against
    // the poll-only page this replaced, and prove nothing. Where a tick does appear it
    // is arranging the baseline, before the change happens, or (criterion 5) it is the
    // thing under test.
    //
    // Falsification, reproduced: reverting src/indexpage.mjs alone turns six checks in
    // this file red -- the first on the subscription itself ("the page must open a live
    // connection at all"), the rest on `tab.push`'s own missing-listener assertion.
    // ---------------------------------------------------------------------------------

    await check('the index holds the daemon-wide stream open, and listens for exactly the events the daemon broadcasts', async () => {
      const tab = openIndexTab(port);
      try {
        assert.ok(tab.stream, 'the page must open a live connection at all -- without one it is fifteen seconds behind the menu bar');
        assert.equal(tab.stream.url, '/api/events',
          'the DAEMON-WIDE stream (src/server.mjs handleStream), not a per-board one: the index has no board id to subscribe under');
        assert.deepEqual([...tab.stream.listeners.keys()].sort(), ['missions', 'open', 'pomodoro', 'waiting'],
          'open (first connect and every reconnect), plus the three events the daemon already broadcasts -- a listener for anything else would be waiting on a push nobody sends');
      } finally {
        tab.restoreFetch();
      }
    });

    await check('criterion 1: a board posted, and then answered, reaches the list on the daemon\'s own push -- no tick', async () => {
      const wire = openWireStream(port);
      const tab = openIndexTab(port);
      try {
        await wire.connected();
        await tab.tick(); // the list starts current, so what follows can only be the push
        const posted = await postBoard(port, SECRET, { title: 'Pushed in', blocks: [QUESTION('Heard?')], cwd: projectFor(workDir, 'iota'), wait: true });
        assert.equal(rowFor(tab.document, posted.thread), null, 'setup: the page cannot already know about it');

        // The daemon's own event, fed to the page verbatim. A page listening for a name
        // the daemon never sends fails here rather than in a hand-written payload.
        const first = await wire.next('waiting');
        assert.equal(typeof first.data.total, 'number', 'the waiting event is a COUNT, not rows -- which is why the page re-fetches instead of applying it');
        await tab.push('waiting', first.data);
        const row = rowFor(tab.document, posted.thread);
        assert.ok(row, 'the row arrives on the push alone');
        assert.equal(row.getAttribute('data-live'), 'true', 'and arrives live, exactly as a tick would have rendered it');

        // The other half of the same criterion: a round answered settles the row, again
        // with nothing but the push the daemon sends for it.
        const submitted = await rawRequest(port, 'POST', `/api/board/${posted.boardId}/submit`, {
          headers: { 'content-type': 'application/json', [SECRET_HEADER]: SECRET },
          body: JSON.stringify({ round: 1, action: 'send', answers: [], comments: [] }),
        });
        assert.equal(submitted.status, 200, `submit failed: ${submitted.body}`);
        await tab.push('waiting', (await wire.next('waiting')).data);
        assert.equal(rowFor(tab.document, posted.thread).getAttribute('data-live'), 'false',
          'the answered row settles on the push too');
      } finally {
        tab.restoreFetch();
        wire.close();
      }
    });

    await check('the bar\'s counts follow the daemon\'s own pushes, on Flow and on Boards alike, and stay as drawn while it does not answer', async () => {
      const wire = openWireStream(port);
      const served = await Promise.all(['/', '/boards'].map(async route => (await rawRequest(port, 'GET', route, { headers: { [SECRET_HEADER]: SECRET } })).body));
      const tabs = served.map(html => openIndexTab(port, { html }));
      const stats = tab => tab.document.querySelectorAll('span.bar-stat').map(el => el.textContent);
      const need = n => (n === 1 ? '1 needs you' : `${n} need you`);
      const write = async (route, body) => {
        const r = await rawRequest(port, 'POST', route, { headers: { 'content-type': 'application/json', [SECRET_HEADER]: SECRET }, body: JSON.stringify(body) });
        assert.equal(r.status, 200, `setup: ${route} answered ${r.status}: ${r.body}`);
      };
      try {
        await wire.connected();
        const { onYou, active } = JSON.parse((await rawRequest(port, 'GET', '/api/waiting', { headers: { [SECRET_HEADER]: SECRET } })).body);
        for (const tab of tabs) assert.deepEqual(stats(tab), [need(onYou), `${active} active`], 'setup: the served counts');

        const posted = await postBoard(port, SECRET, { title: 'Counted', blocks: [QUESTION('Counted?')], cwd: projectFor(workDir, 'kappa'), wait: true });
        const pushed = (await wire.next('waiting')).data;
        for (const tab of tabs) {
          await tab.push('waiting', pushed);
          assert.deepEqual(stats(tab), [need(onYou + 1), `${active} active`]);
        }
        await write(`/api/board/${posted.boardId}/submit`, { round: 1, action: 'send', answers: [], comments: [] });
        const settled = (await wire.next('waiting')).data;
        await write('/api/mission/COUNTED', { title: 'Counted', phase: 'direct', state: 'working' });
        await write('/api/mission/COUNTED/session', { pid: process.pid, id: 'sess-counted' });
        const moved = (await wire.next('missions')).data;
        for (const tab of tabs) {
          await tab.push('waiting', settled);
          await tab.push('missions', moved);
          assert.deepEqual(stats(tab), [need(onYou), `${active + 1} active`]);
        }

        const viaDaemon = globalThis.fetch;
        globalThis.fetch = async url => (String(url).startsWith('/api/waiting') ? { ok: true, json: async () => ({ waiting: [], total: 0 }) } : viaDaemon(url));
        await tabs[1].push('waiting', settled);
        globalThis.fetch = viaDaemon;
        assert.deepEqual(stats(tabs[1]), [need(onYou), `${active + 1} active`], 'an answer without the counts, the missions unread, changes nothing');
      } finally {
        for (const tab of tabs) tab.restoreFetch();
        wire.close();
      }
    });

    await check('Flow draws the bar\'s counts from the missions it reads: a push that moves them costs that one read', async () => {
      const tab = openIndexTab(port, { html: (await rawRequest(port, 'GET', '/', { headers: { [SECRET_HEADER]: SECRET } })).body });
      const viaDaemon = globalThis.fetch;
      const reads = [];
      const stats = () => tab.document.querySelectorAll('span.bar-stat').map(el => el.textContent);
      const write = async (route, body) => assert.equal((await rawRequest(port, 'POST', route, { headers: { 'content-type': 'application/json', [SECRET_HEADER]: SECRET }, body: JSON.stringify(body) })).status, 200, `setup: ${route}`);
      try {
        await settle();
        globalThis.fetch = (url, opts) => { reads.push(String(url)); return viaDaemon(url, opts); };
        await write('/api/mission/ONE_READ', { title: 'One read', phase: 'direct', state: 'working' });
        await write('/api/mission/ONE_READ/session', { pid: process.pid, id: 'sess-one-read' });
        await write('/api/mission/ONE_READ_ASKS', { title: 'One read asks', phase: 'direct', state: 'needs-you' });
        await tab.push('missions', {});
        assert.deepEqual(reads, ['/api/missions?steps=1']);
        const { onYou, active } = JSON.parse((await rawRequest(port, 'GET', '/api/waiting', { headers: { [SECRET_HEADER]: SECRET } })).body);
        assert.ok(onYou && active, 'setup: something on the PM and something active');
        assert.deepEqual(stats(), [onYou === 1 ? '1 needs you' : `${onYou} need you`, `${active} active`]);
      } finally {
        globalThis.fetch = viaDaemon;
        tab.restoreFetch();
      }
    });

    await check('criterion 1: a change landing while a fetch is outstanding is remembered, not dropped -- one more fetch, without waiting for a tick', async () => {
      // Two boards land two milliseconds apart. The first push sends a fetch, and the
      // answer to it is rendered by the daemon BEFORE the second board exists; the
      // second push arrives while that answer is still on the wire. The in-flight guard
      // (one fetch at a time, so responses cannot cross) is what makes the second push
      // meet a busy page -- and dropping it there means the list carries the first board
      // and not the second until the fifteen-second tick, which is not "within a second".
      //
      // The round trip is loopback and takes single-digit milliseconds, so the window is
      // held open by hand rather than raced for: the harness's own fetch is wrapped to
      // make the REAL request (real rows, rendered at the real instant) and then park
      // the response until this check releases it. Same discipline as firing the tick by
      // hand -- the timing under test is pinned, not hoped for.
      const tab = openIndexTab(port);
      try {
        await tab.tick(); // baseline: the list is current before either board exists
        const inflight = globalThis.fetch;
        let release;
        const held = new Promise(resolve => { release = resolve; });
        globalThis.fetch = (url, opts) => inflight(url, opts).then(async r => { await held; return r; });

        const first = await postBoard(port, SECRET, { title: 'First of two', blocks: [QUESTION('One?')], cwd: projectFor(workDir, 'xi') });
        await tab.push('waiting', { total: 1, now: Date.now() }); // the fetch goes out, and parks

        const second = await postBoard(port, SECRET, { title: 'Second of two', blocks: [QUESTION('Two?')], cwd: projectFor(workDir, 'omicron') });
        await tab.push('waiting', { total: 2, now: Date.now() }); // ... and this one meets a busy page

        release();
        await settle(); // the parked answer lands: the first board, and only the first
        await settle(); // and whatever the page owes itself for the push it could not serve

        globalThis.fetch = inflight;
        assert.ok(rowFor(tab.document, first.thread), 'the board the outstanding fetch already knew about');
        assert.ok(rowFor(tab.document, second.thread),
          'the board that landed mid-fetch must arrive on its own push too -- a dropped push leaves it invisible until the fifteen-second tick, and nothing was going to ask again');
      } finally {
        tab.restoreFetch();
      }
    });

    await check('criterion 2: a timer change reaches the widget on the daemon\'s own push -- no tick', async () => {
      // Reset first so this reads the same however the checks around it left the daemon.
      await rawRequest(port, 'POST', '/api/pomodoro/reset', { headers: { [SECRET_HEADER]: SECRET } });
      await enablePomodoro(port);
      const wire = openWireStream(port);
      const tab = openIndexTab(port);
      try {
        await wire.connected();
        await settle(); // the widget's own load-time fetch settles: an idle daemon
        const status = tab.document.querySelector('span#pomodoro-status');
        assert.match(status.textContent, /^Idle/, 'setup failure: the widget must start from an idle daemon');

        await rawRequest(port, 'POST', '/api/pomodoro/ensure', { headers: { [SECRET_HEADER]: SECRET } });
        await tab.push('pomodoro', (await wire.next('pomodoro')).data);
        assert.match(status.textContent, /^Work \d+\/\d+ · \d\d:\d\d$/,
          `a timer started elsewhere must show here within a push, got: "${status.textContent}"`);

        await rawRequest(port, 'POST', '/api/pomodoro/pause', { headers: { [SECRET_HEADER]: SECRET } });
        await tab.push('pomodoro', (await wire.next('pomodoro')).data);
        assert.match(status.textContent, /\(paused\)$/, `and so must pausing it, got: "${status.textContent}"`);

        // Start, pause, skip, restart, and a work interval ending with nobody at the
        // machine are five daemon-side triggers for ONE event the page cannot tell
        // apart -- every one of them is a `pomodoro` broadcast carrying the document
        // (src/server.mjs's respond, and its onBoundary hook for the unattended one).
        // Two of them here is what proves the page's single handler; that each trigger
        // broadcasts at all is the daemon's own, covered by test/check-boundary.mjs and
        // test/check-menubar-client.mjs.
      } finally {
        tab.restoreFetch();
        wire.close();
      }
    });

    await check('criterion 3, the other direction: an action taken on the index page reaches a menu-bar-shaped subscriber within a second', async () => {
      // CONFIRMED, NOT BUILT. Nothing in indexScript pushes anything: the widget's
      // buttons POST the same pomodoro routes they always did, and those routes already
      // broadcast the document they answer with (src/server.mjs's `respond`). This check
      // exists to prove that end of criterion 3 still holds now that the page is also a
      // subscriber -- not because anything was added for it.
      await rawRequest(port, 'POST', '/api/pomodoro/reset', { headers: { [SECRET_HEADER]: SECRET } });
      await enablePomodoro(port);
      const wire = openWireStream(port);
      const tab = openIndexTab(port);
      try {
        await wire.connected();
        await settle();
        const toggle = tab.document.querySelector('button#pomodoro-toggle');
        assert.equal(toggle.getAttribute('aria-checked'), 'false', 'setup failure: expected an idle daemon, so the press starts a timer');

        const pressedAt = Date.now();
        toggle.dispatchEvent(new StandInEvent('click'));
        const heard = await wire.next('pomodoro');
        assert.ok(Date.now() - pressedAt < 1000, `the press must reach the other surface within a second, took ${Date.now() - pressedAt}ms`);
        assert.ok(heard.data.timer && heard.data.timer.phase === 'work' && !heard.data.timer.paused,
          `the subscriber must be told what the press actually did, got: ${JSON.stringify(heard.data.timer)}`);
      } finally {
        tab.restoreFetch();
        wire.close();
      }
    });

    await check('criterion 5: with no stream at all, and with one that never says anything, the fifteen-second tick still does the whole job', async () => {
      // Nothing that works today gets slower. Two ways the stream can be unavailable: a
      // browser with no EventSource in it at all, and a connection that is made and then
      // never carries a thing (a daemon that went away, a proxy that swallows the
      // stream). Neither may cost the page anything it had before.
      const blind = openIndexTab(port, { eventSource: false });
      try {
        assert.equal(blind.stream, null, 'setup failure: nothing may have subscribed here');
        const posted = await postBoard(port, SECRET, { title: 'No stream here', blocks: [QUESTION('Still?')], cwd: projectFor(workDir, 'lambda') });
        await blind.tick();
        assert.ok(rowFor(blind.document, posted.thread), 'the tick alone still brings the row in, exactly as it always did');
      } finally {
        blind.restoreFetch();
      }

      const silent = openIndexTab(port);
      try {
        assert.ok(silent.stream, 'setup failure: this half is about a stream that connects and then says nothing');
        const posted = await postBoard(port, SECRET, { title: 'Silent stream', blocks: [QUESTION('Anyone?')], cwd: projectFor(workDir, 'mu') });
        await silent.tick(); // no push is ever delivered into this tab
        assert.ok(rowFor(silent.document, posted.thread), 'a silent stream must not cost the page its own tick');
      } finally {
        silent.restoreFetch();
      }
    });

    await check('a session the watcher reports is listed in its state and leaves with its process; a watcher gone quiet is a line on Flow, live, while one that never posted says nothing; no name reaches the store (ADR 131)', async () => {
      const START = '2026-10-29T08:00:00Z';
      const session = (id, fields) => ({ id, pid: null, procStart: null, kind: 'interactive', jobId: null, login: null, name: null, status: 'idle', reason: null, ...fields });
      const busy = session('tab-busy', { pid: 50001, procStart: START, cwd: '/Users/pm/work/repo-a', login: '/Users/pm/.claude-work', name: '/direct DEPLOY_ON_MERGE nametoken-busy', status: 'busy' });
      const idle = session('tab-idle', { pid: 50002, procStart: START, cwd: '/Users/pm/work/repo-b', login: '/Users/pm/.claude', name: 'catchup nametoken-idle' });
      const asking = session('tab-asking', { pid: 50003, procStart: START, cwd: '/Users/pm/Documents/claude-board', login: '/Users/pm/.claude-play', name: '/grill nametoken-asking' });
      const blocked = session('tab-blocked', { kind: 'bg', jobId: 'bc01dc2a', cwd: '/Users/pm/work/repo-c', status: 'blocked', reason: 'usage limit nametoken-reason' });
      const snapshot = (sessions, intervalMs = 30000) => rawRequest(port, 'POST', '/api/sessions', {
        headers: { 'content-type': 'application/json', [SECRET_HEADER]: SECRET },
        body: JSON.stringify({ intervalMs, sessions }),
      });
      const facts = makeMissionFacts(HANG_OUTCOMES, makeTrackStops().esc);
      const missionsRead = async () => JSON.parse((await rawRequest(port, 'GET', '/api/missions', { headers: { [SECRET_HEADER]: SECRET } })).body);
      const listed = async () => (await missionsRead()).tabs.map(t => { const f = facts.sessionFacts(t, Date.now()); return [t.state, f.title, f.folder, t.rounds.map(r => `${r.board}#${r.round}`).join(), t.reason]; });
      const unseen = doc => { const line = doc.querySelector('div#bar-notices p[data-notice="unseen"]'); return line && line.textContent; };

      assert.equal((await snapshot([busy, idle, asking, blocked])).status, 200);
      const round = await postBoard(port, SECRET, { title: 'Asked from a tab', blocks: [QUESTION('Which way?')], session: { pid: asking.pid, procStart: START } });

      const wire = openWireStream(port);
      let tab = null;
      try {
        await wire.connected();
        const served = await rawRequest(port, 'GET', '/', { headers: { [SECRET_HEADER]: SECRET } });
        assert.equal(served.status, 200);
        tab = openIndexTab(port, { html: served.body });
        assert.deepEqual([unseen(parseHTML(served.body)), unseen(tab.document)], [null, null], 'the watcher is up');
        assert.deepEqual(await listed(), [
          ['working', busy.name, 'repo-a', '', null],
          ['waiting', idle.name, 'repo-b', '', null],
          ['needs-you', asking.name, 'claude-board', `${round.boardId}#1`, null],
          ['needs-you', 'Background job bc01dc2a', 'repo-c', '', 'usage limit nametoken-reason'],
        ]);

        // The busy tab's process ended: the watcher's next snapshot leaves it out.
        assert.equal((await snapshot([idle, asking, blocked], 1000)).status, 200);
        await wire.next('missions');
        assert.deepEqual((await listed()).map(([state]) => state), ['waiting', 'needs-you', 'needs-you'], 'it goes with its process, the others stay');

        // No snapshot for two intervals: the watcher reads down and its sessions go.
        const watcherUp = async () => (await missionsRead()).watcher.up;
        for (let i = 0; i < 50 && await watcherUp(); i++) await sleep(100);
        assert.equal(await watcherUp(), false, 'setup: two missed one-second intervals read the watcher down');
        await tab.push('missions', (await wire.next('missions')).data);
        assert.equal(unseen(tab.document), 'The board cannot see which sessions run. Sessions you started by hand show again once the session watcher reports.');
        const boards = await rawRequest(port, 'GET', '/boards', { headers: { [SECRET_HEADER]: SECRET } });
        assert.equal(parseHTML(boards.body).querySelector('p.bar-notice'), null, 'Boards draws no line under its bar');
        assert.deepEqual(await listed(), []);

        assert.equal((await snapshot([idle])).status, 200);
        await tab.push('missions', (await wire.next('missions')).data);
        assert.equal(unseen(tab.document), null, 'a snapshot takes the line down');

        // A daemon no watcher ever posted to reads down two default intervals after its
        // start, with no lastAt (src/sessions.mjs); a board run with no watcher says nothing.
        const neverPosted = parseHTML(renderFlowPage({ overview: { missions: [], tabs: [], watcher: { up: false, lastAt: null }, now: new Date().toISOString() } }));
        assert.equal(unseen(neverPosted), null, 'no snapshot ever: no line');

        const onDisk = readdirSync(workDir, { recursive: true }).map(f => path.join(workDir, f)).filter(f => statSync(f).isFile());
        assert.ok(onDisk.length > 0, 'setup: the store holds files to search');
        const named = onDisk.filter(f => readFileSync(f, 'utf8').includes('nametoken'));
        assert.deepEqual(named, [], 'a session name or reason lives in memory only, never in the store');
      } finally {
        wire.close();
        if (tab) tab.restoreFetch();
        await snapshot([]);
      }
    });

    await check('criterion 4: an index left open through a real daemon restart goes live again on the reconnect alone', async () => {
      // The daemon really stops and really comes back on the same port, so the
      // replacement's stream hub has never heard of this page and holds no history for
      // it -- nothing backfills what was missed. Coming back live therefore has to mean
      // asking what the state is NOW, which is why the page re-fetches on 'open' rather
      // than waiting for the next event.
      //
      // The reconnect itself is fired by hand here for the same reason every tick in
      // this file is: EventSource reconnecting on its own is the BROWSER's behaviour,
      // deliberately not reimplemented (and so not this suite's to prove) -- what is
      // ours is what the page does when it comes back, and that is what this drives.
      await rawRequest(port, 'POST', '/api/pomodoro/reset', { headers: { [SECRET_HEADER]: SECRET } });
      await enablePomodoro(port);
      const tab = openIndexTab(port);
      try {
        await tab.tick();
        await settle();
        assert.match(tab.document.querySelector('span#pomodoro-status').textContent, /^Idle/, 'setup failure: expected an idle daemon before the restart');

        await new Promise(resolve => {
          server.close(resolve);
          server.closeIdleConnections?.();
          server.closeAllConnections?.();
        });
        await tab.tick(); // the daemon is gone: a failed fetch must leave the page alone
        const strandedRows = rows(tab.document).length;

        server = (await startServer({ home, port })).server;

        // Both changes happen while this page is disconnected, so neither can arrive as
        // an event -- they can only be found by asking.
        const posted = await postBoard(port, SECRET, { title: 'Landed while down', blocks: [QUESTION('Back?')], cwd: projectFor(workDir, 'nu') });
        await rawRequest(port, 'POST', '/api/pomodoro/ensure', { headers: { [SECRET_HEADER]: SECRET } });
        assert.equal(rowFor(tab.document, posted.thread), null, 'setup: the page cannot know about it yet');

        await tab.push('open');
        assert.ok(rowFor(tab.document, posted.thread), 'the reconnect alone brings the list up to date -- no reload, no tick');
        assert.ok(rows(tab.document).length > strandedRows, 'setup sanity: the list really did move');
        assert.match(tab.document.querySelector('span#pomodoro-status').textContent, /^Work \d+\/\d+ · \d\d:\d\d$/,
          'and the widget with it: a reconnect re-fetches both, since neither can be replayed');
      } finally {
        tab.restoreFetch();
      }
    });

  } finally {
    server.close();
    server.closeIdleConnections?.();
    server.closeAllConnections?.();
  }
}

runMain('index-live', main, { cleanup: () => rmSync(workDir, { recursive: true, force: true }) });
