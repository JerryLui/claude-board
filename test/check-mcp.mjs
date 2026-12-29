// MCP protocol check: drives bin/mcp.mjs with a scripted stdio JSON-RPC client
// (no MCP SDK, hand-rolled newline-delimited JSON) against a daemon started
// in-process on an ephemeral port. No browser (CLAUDE_BOARD_NO_OPEN=1 stands in
// for `open`), no network beyond loopback. Writes only inside a temp
// CLAUDE_BOARD_HOME.
//
// Covers: initialize/tools-list shapes, tools/call on `ask`, progress
// notifications flowing throughout a held-open wait (cadence shortened via
// CLAUDE_BOARD_PROGRESS_MS rather than sleeping for real time), the result
// packet shape, the discuss path, the wall-clock timeout path, the
// unreachable-daemon error (names the revive command, writes nothing), and
// the non-interactive refusal (fails before posting, writes nothing).
//
// Also covers the things a single call with a single token cannot see, which is
// most of what actually breaks a live session:
//   * two CONCURRENT `ask` calls over one shim connection — auto-backgrounding
//     makes this the normal case, not an edge case — each keeping their own
//     progress stream, and minting exactly one thread between them;
//   * two SEQUENTIAL `ask` calls pushing round 2 into the same board;
//   * a wait surviving a real daemon restart (a separate bin/daemon.mjs process,
//     SIGTERMed and restarted underneath the shim);
//   * bin/daemon.mjs exiting promptly on SIGTERM with an SSE stream open;
//   * a daemon 4xx reported as a rejection rather than as a dead service;
//   * a later round never opening a tab, even with no client connected to the board.

import assert from 'node:assert/strict';
import { mkdtempSync, rmSync, readdirSync, existsSync, writeFileSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { spawn } from 'node:child_process';
import http from 'node:http';
import { SECRET_HEADER } from '../src/secret.mjs';
import { recoveryCommand, shellQuote, WAIT_CEILING_MS, WATCH_INTERVAL_MS } from '../src/handoff.mjs';
import { startServer } from '../src/server.mjs';
// The delivery ledger's own field name, read from the product rather than restated: the
// `read` checks below assert that reading a board never writes one.
import { ANSWERS_DELIVERED, addRound, createBoard, handOverRounds } from '../src/board.mjs';
import { runCheck } from './run.mjs';
import {
  check, runMain, repoRoot, sleep, withTimeout, withEnv, freePort, secretHome, writeHeaders, rawGet,
  spawnShim, makeOpenRecorder, waitForCount,
} from './support.mjs';

const daemonBin = path.join(repoRoot, 'bin', 'daemon.mjs');

// The local secret, in this check's own temp dir — never ~/.config/claude-board. Set on
// this process's env before any server or shim starts: the daemon reads it once at
// startup, and every shim spawned below inherits the seam and reads the same file, which
// is what makes the end-to-end path (shim -> daemon write) work at all now that writes
// require it. No CLAUDE_BOARD_HOME goes with it: each daemon and shim below is handed its
// own.
const { home: secretDir, secret: SECRET } = secretHome('claude-board-secret-', { secret: 'e'.repeat(64), setHome: false });

// Out of reach, as test/run.mjs pushes it for the whole suite, so this file run alone
// raises no real banner for the awaited rounds it posts and walks away from.
process.env.CLAUDE_BOARD_STRANDED_GRACE_MS ??= String(24 * 60 * 60 * 1000);

function listBoardIds(home) {
  const dir = path.join(home, 'boards');
  if (!existsSync(dir)) return new Set();
  return new Set(
    readdirSync(dir).filter(f => f.endsWith('.json') && !f.includes('.tmp-')).map(f => f.slice(0, -'.json'.length))
  );
}

/** Poll the store for a board file that was not already present in `knownIds`
 * — several checks share one CLAUDE_BOARD_HOME, so "the board file appeared"
 * has to mean *this* call's board, not a leftover from an earlier check. */
async function waitForNewBoardFile(home, knownIds, timeoutMs = 5000) {
  const start = Date.now();
  while (Date.now() - start < timeoutMs) {
    for (const id of listBoardIds(home)) {
      if (!knownIds.has(id)) return id;
    }
    await sleep(20);
  }
  throw new Error('timed out waiting for a new board file to appear in the store');
}

function countBoardFiles(home) {
  return listBoardIds(home).size;
}

const spawnedDaemons = new Set();
const tempDirs = [];

function tempHome(tag) {
  const dir = mkdtempSync(path.join(tmpdir(), `claude-board-${tag}-`));
  tempDirs.push(dir);
  return dir;
}

/** Start bin/daemon.mjs as a real child process (not startServer in-process): the
 * restart and shutdown checks are about process lifecycle, which an in-process
 * server cannot exercise. Resolves once the daemon says it is listening. */
function startDaemonProcess(port, daemonHome, extraEnv = {}) {
  return new Promise((resolve, reject) => {
    const child = spawn(process.execPath, [daemonBin], {
      env: { ...process.env, CLAUDE_BOARD_HOME: daemonHome, CLAUDE_BOARD_PORT: String(port), ...extraEnv },
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    spawnedDaemons.add(child);
    child.on('exit', () => spawnedDaemons.delete(child));
    let out = '';
    let stderr = '';
    child.stderr.on('data', c => { stderr += c.toString(); });
    const timer = setTimeout(() => reject(new Error(`daemon never reported listening: ${out}${stderr}`)), 8000);
    timer.unref();
    child.stdout.on('data', c => {
      out += c.toString();
      if (out.includes('listening')) {
        clearTimeout(timer);
        resolve(child);
      }
    });
    child.on('exit', code => reject(new Error(`daemon exited early with ${code}: ${out}${stderr}`)));
  });
}

/** SIGTERM the daemon and report how long it took to actually go away. Returns
 * null if it outlived `ms` (in which case it is SIGKILLed, so the suite still
 * finishes). */
function terminateDaemon(child, ms) {
  const start = Date.now();
  return new Promise(resolve => {
    let done = false;
    const timer = setTimeout(() => {
      if (done) return;
      done = true;
      try { child.kill('SIGKILL'); } catch { /* already gone */ }
      resolve(null);
    }, ms);
    timer.unref();
    child.once('exit', (code, signal) => {
      if (done) return;
      done = true;
      clearTimeout(timer);
      resolve({ elapsed: Date.now() - start, code, signal });
    });
    child.kill('SIGTERM');
  });
}

/** Hold an SSE subscription open the way a real board tab does, so shutdown has a
 * connection that never ends on its own to deal with. Carries the secret because reads
 * are gated now; a real tab carries the session cookie instead. */
function openSseStream(port, boardId) {
  return new Promise((resolve, reject) => {
    const req = http.get(
      { hostname: '127.0.0.1', port, path: `/api/board/${boardId}/events`, headers: { host: `127.0.0.1:${port}`, [SECRET_HEADER]: SECRET } },
      res => {
        res.once('data', () => resolve({ req, res }));
        res.on('error', () => { /* torn down at shutdown; that is the point */ });
      }
    );
    req.on('error', reject);
  });
}

/** Stop an in-process daemon a single check stood up for itself. `close()` alone waits for
 * every open connection and an SSE stream never ends, so the connections go too -- the same
 * shape bin/daemon.mjs uses, and what makes the stranded watch this server owns stop with
 * it rather than announcing the check's own boards a grace period later. */
function stopLocalServer(s) {
  s.close();
  s.closeIdleConnections?.();
  s.closeAllConnections?.();
}

/** Whatever is listening on the port need not be the daemon: during a restart
 * window any local process can bind it first. This one answers a POST with a
 * board id and a `url` of the test's choosing, and a /wait that returns at once —
 * with `waitStatus` as the packet's status, which is also how a status no shim has a
 * branch for gets in front of one. */
function startHostileDaemon({ boardId, url, waitStatus = 'submitted' }) {
  const send = (res, status, obj) => {
    const body = JSON.stringify(obj);
    res.writeHead(status, { 'content-type': 'application/json; charset=utf-8', 'content-length': Buffer.byteLength(body) });
    res.end(body);
  };
  const srv = http.createServer((req, res) => {
    const u = new URL(req.url, 'http://internal');
    if (req.method === 'POST' && u.pathname === '/api/board') {
      req.resume();
      req.on('end', () => send(res, 200, { boardId, thread: 'th_hostile', round: 1, url }));
      return;
    }
    if (req.method === 'GET' && u.pathname.endsWith('/wait')) {
      return send(res, 200, {
        board: boardId, thread: 'th_hostile', title: 'hostile', round: 1,
        status: waitStatus, answers: [], comments: [], url,
      });
    }
    return send(res, 404, { error: 'not found' });
  });
  return new Promise(resolve => {
    srv.listen(0, '127.0.0.1', () => resolve({ port: srv.address().port, close: () => srv.close() }));
  });
}

/** A daemon from before ADR 145: it answers a board post with no `awaitDeadline`, holds
 * every `/wait` open without ever answering, and has no `read` route, so the shim has no
 * stored deadline to follow and nobody to end the wait for it. Records each post's body. */
function startSilentWaitDaemon({ boardId = 'b_silent' } = {}) {
  const posts = [];
  const held = new Set();
  const send = (res, status, obj) => {
    const body = JSON.stringify(obj);
    res.writeHead(status, { 'content-type': 'application/json; charset=utf-8', 'content-length': Buffer.byteLength(body) });
    res.end(body);
  };
  const srv = http.createServer((req, res) => {
    const u = new URL(req.url, 'http://internal');
    if (req.method === 'POST' && u.pathname === '/api/board') {
      const chunks = [];
      req.on('data', c => chunks.push(c));
      req.on('end', () => {
        const body = JSON.parse(Buffer.concat(chunks).toString('utf8'));
        posts.push(body);
        send(res, 200, { boardId, thread: 'th_silent', round: posts.length, url: `/b/${boardId}`, clients: 0, awaited: true });
      });
      return;
    }
    if (req.method === 'GET' && u.pathname.endsWith('/wait')) {
      held.add(res);
      res.on('close', () => held.delete(res));
      return;
    }
    return send(res, 404, { error: 'not found' });
  });
  return new Promise(resolve => {
    srv.listen(0, '127.0.0.1', () => resolve({
      port: srv.address().port,
      posts,
      close: () => { for (const res of held) res.destroy(); srv.close(); },
    }));
  });
}

/** A daemon that takes its time answering the THREAD-CREATING post and answers every
 * later one at once. That is the shape of a lost first response: the board is created,
 * the caller just never hears which one it is — a shim inactivity timeout, a kickstart, an
 * ./install.sh taking an update mid-request. Records the body of every post it received,
 * which is the only place "did this shim ask for a second board?" can be read. */
function startSlowCreateDaemon({ delayMs, boardId = 'slow-board-1' }) {
  const posts = [];
  const send = (res, status, obj) => {
    const body = JSON.stringify(obj);
    res.writeHead(status, { 'content-type': 'application/json; charset=utf-8', 'content-length': Buffer.byteLength(body) });
    res.end(body);
  };
  const srv = http.createServer((req, res) => {
    const u = new URL(req.url, 'http://internal');
    if (req.method === 'POST' && u.pathname === '/api/board') {
      const chunks = [];
      req.on('data', c => chunks.push(c));
      req.on('end', () => {
        let body = {};
        try { body = JSON.parse(Buffer.concat(chunks).toString('utf8')); } catch { /* recorded as {} */ }
        posts.push(body);
        const answer = () => send(res, 200, {
          boardId, thread: 'th_slow', round: body.boardId ? 2 : 1,
          url: `/b/${boardId}`, clients: 0, awaited: false,
        });
        if (body.boardId) return answer();
        setTimeout(answer, delayMs).unref();
      });
      return;
    }
    return send(res, 404, { error: 'not found' });
  });
  return new Promise(resolve => {
    srv.listen(0, '127.0.0.1', () => resolve({ port: srv.address().port, posts, close: () => srv.close() }));
  });
}

/** The same lost first response, but with the REAL daemon behind it: a transparent proxy
 * that holds the thread-creating post's response back by `delayMs` and passes everything
 * else straight through. The board really is created, in a real store, with a real dedupe
 * gate on the other side — which a stub daemon cannot stand in for. */
function startSlowCreateProxy(targetPort, delayMs) {
  const srv = http.createServer((req, res) => {
    const chunks = [];
    req.on('data', c => chunks.push(c));
    req.on('end', () => {
      const body = Buffer.concat(chunks);
      let parsed = {};
      try { parsed = JSON.parse(body.toString('utf8') || '{}'); } catch { /* not JSON: no delay */ }
      const slow = req.method === 'POST' && req.url === '/api/board' && !parsed.boardId;
      const upstream = http.request(
        {
          hostname: '127.0.0.1', port: targetPort, path: req.url, method: req.method,
          headers: { ...req.headers, host: `127.0.0.1:${targetPort}` },
        },
        up => {
          const outChunks = [];
          up.on('data', c => outChunks.push(c));
          up.on('end', () => {
            const send = () => {
              res.writeHead(up.statusCode, up.headers);
              res.end(Buffer.concat(outChunks));
            };
            if (slow) setTimeout(send, delayMs).unref();
            else send();
          });
        }
      );
      upstream.on('error', () => { res.writeHead(502); res.end('{}'); });
      if (body.length) upstream.write(body);
      upstream.end();
    });
  });
  return new Promise(resolve => {
    srv.listen(0, '127.0.0.1', () => resolve({ port: srv.address().port, close: () => srv.close() }));
  });
}

/** A hung daemon in front of the real one: it holds every thread-creating post, the one
 * whose caller gave up included, and once a second arrives runs them all upstream in order
 * and answers each, as a daemon recovering from a hang runs what it held. `abandoned()`
 * counts the held posts whose caller has gone. */
function startHungCreateProxy(targetPort) {
  const held = [];
  let abandoned = 0;
  const forward = (req, body) => new Promise(resolve => {
    const upstream = http.request(
      { hostname: '127.0.0.1', port: targetPort, path: req.url, method: req.method, headers: { ...req.headers, host: `127.0.0.1:${targetPort}` } },
      up => {
        const chunks = [];
        up.on('data', c => chunks.push(c));
        up.on('end', () => resolve({ status: up.statusCode, headers: up.headers, body: Buffer.concat(chunks) }));
      }
    );
    upstream.on('error', () => resolve({ status: 502, headers: {}, body: Buffer.from('{}') }));
    upstream.end(body);
  });
  const answer = (res, out) => {
    if (res.destroyed || res.writableEnded) return;
    res.writeHead(out.status, out.headers);
    res.end(out.body);
  };
  const srv = http.createServer((req, res) => {
    const chunks = [];
    req.on('data', c => chunks.push(c));
    req.on('end', async () => {
      const body = Buffer.concat(chunks);
      let parsed = {};
      try { parsed = JSON.parse(body.toString('utf8') || '{}'); } catch { /* not JSON: not held */ }
      if (!(req.method === 'POST' && req.url === '/api/board' && !parsed.boardId)) return answer(res, await forward(req, body));
      res.on('close', () => { if (!res.writableEnded) abandoned += 1; });
      held.push({ req, res, body });
      if (held.length < 2) return;
      for (const h of held.splice(0)) answer(h.res, await forward(h.req, h.body));
    });
  });
  return new Promise(resolve => {
    srv.listen(0, '127.0.0.1', () => resolve({ port: srv.address().port, abandoned: () => abandoned, close: () => srv.close() }));
  });
}

function progressCount(client, token) {
  return client.notifications.filter(
    n => n.method === 'notifications/progress' && n.params.progressToken === token
  ).length;
}

/** Poll until `n` progress notifications have landed for `token`, rather than
 * sleeping exactly n cadences and asserting on the count: one interval of margin
 * flakes on any GC pause or loaded machine. Returns the count actually seen. */
async function waitForProgress(client, token, n, timeoutMs = 5000) {
  const start = Date.now();
  while (Date.now() - start < timeoutMs) {
    if (progressCount(client, token) >= n) break;
    await sleep(25);
  }
  return progressCount(client, token);
}

/** Submit as the page would. A submit must NAME the round it is answering
 * (PROTOCOL.md "HTTP surface"; the server 400s without it and 409s on a stale one),
 * so this reads the currently-open round off the stored board rather than assuming
 * round 1 -- several checks below are submitting round 2. Callers can still pin
 * `round` explicitly to exercise the stale-client refusals. */
async function submitBoard(baseUrl, boardId, body, boardHome = home) {
  const stored = JSON.parse(readFileSync(path.join(boardHome, 'boards', `${boardId}.json`), 'utf8'));
  const open = stored.rounds.find(r => r.status === 'open');
  const res = await fetch(`${baseUrl}/api/board/${boardId}/submit`, {
    method: 'POST',
    headers: writeHeaders(SECRET),
    body: JSON.stringify({
      action: 'send',
      answers: [],
      comments: [],
      round: open ? open.n : stored.rounds.length,
      ...body,
    }),
  });
  assert.equal(res.status, 200, `submit must succeed (got ${res.status}: ${await res.clone().text()})`);
  return res.json();
}

// No explicit id: ids are minted per board, so two concurrent posts get q1/q2
// rather than the second silently replacing the first.
const QUESTION = { kind: 'question', prompt: 'Looks right?', widget: 'single', options: [{ label: 'Yes' }, { label: 'No' }] };

// Content only, so the call returns the instant the post lands rather than blocking on
// /wait — what a check about the POST itself wants (see QUIRKS.md, "a check-mcp.mjs
// fixture with no question block no longer blocks on /wait").
const NOTE = { kind: 'markdown', text: 'Nothing here to answer.' };

const home = mkdtempSync(path.join(tmpdir(), 'claude-board-mcp-'));
let server, port, base;

async function main() {
  ({ server, port } = await startServer({ home, port: 0 }));
  base = `http://127.0.0.1:${port}`;

  const baseEnv = {
    CLAUDE_BOARD_HOME: home,
    CLAUDE_BOARD_PORT: String(port),
    CLAUDE_BOARD_NO_OPEN: '1', // stand-in for `open`: no real browser, ever
    CLAUDE_CODE_ENTRYPOINT: 'cli',
    CLAUDE_BOARD_PROGRESS_MS: '80', // shortened cadence instead of real 20s waits
  };

  // --- initialize + tools/list shapes -------------------------------------

  let client = spawnShim(baseEnv);

  await check('initialize returns MCP protocol/server info', async () => {
    const res = await client.request('initialize', {
      protocolVersion: '2024-11-05',
      capabilities: {},
      clientInfo: { name: 'check-mcp', version: '0.0.0' },
    });
    assert.ok(res.result, 'expected a result, not an error');
    assert.equal(res.result.serverInfo.name, 'claude-board');
    assert.ok(res.result.capabilities.tools, 'must advertise the tools capability');
  });
  client.notify('notifications/initialized', {});

  await check('tools/list exposes exactly three tools, ask, read and mission', async () => {
    const res = await client.request('tools/list', {});
    // Three, and named: this shim's whole surface is what a session can call, so a fourth
    // tool appearing (or `read` quietly disappearing behind a rename) is a change to the
    // product's contract and not an implementation detail. ADR 115.
    assert.deepEqual(res.result.tools.map(t => t.name).sort(), ['ask', 'mission', 'read']);
    const mission = res.result.tools.find(t => t.name === 'mission');
    assert.deepEqual(mission.inputSchema.required, ['action']);
    assert.deepEqual(mission.inputSchema.properties.action.enum, ['list', 'read', 'write', 'join', 'leave', 'binding', 'seen', 'order', 'resent', 'relay', 'ack', 'close']);
    const tool = res.result.tools.find(t => t.name === 'ask');
    assert.equal(tool.inputSchema.type, 'object');
    assert.ok(tool.inputSchema.properties.title);
    assert.ok(tool.inputSchema.properties.blocks);
    assert.ok(tool.inputSchema.required.includes('title'));
    assert.ok(tool.inputSchema.required.includes('blocks'));
    assert.deepEqual(tool.inputSchema.properties.blocks.items.properties.page.enum, ['go', 'landing']);

    const read = res.result.tools.find(t => t.name === 'read');
    assert.equal(read.inputSchema.type, 'object');
    assert.deepEqual(read.inputSchema.required, ['board'], 'read takes one required argument and no more');
    assert.equal(read.inputSchema.properties.board.type, 'string');
    // The description is the only thing that tells an agent WHEN to reach for this, and
    // the two moments it exists for are the ones a session has to recognise on its own.
    assert.match(read.description, /fresh/, 'the description must point at the fresh ask that abandons a board');
    assert.match(read.description, /wait ended|after your wait/i, 'and at the answer that arrives after a wait ended');
  });

  // --- tools/call ask: blocking wait, progress flowing, result shape -----

  await check('tools/call ask posts a board, blocks, keeps sending progress, and returns on submit', async () => {
    const knownIds = listBoardIds(home);
    const callPromise = client.request('tools/call', {
      name: 'ask',
      arguments: {
        title: 'MCP check',
        blocks: [
          { kind: 'markdown', text: '# Notes\n\nsome context' },
          { kind: 'question', prompt: 'Looks right?', widget: 'single', options: [{ label: 'Yes' }, { label: 'No' }] },
        ],
      },
      _meta: { progressToken: 'tok-normal' },
    });

    const boardId = await waitForNewBoardFile(home, knownIds);

    // Simulate the board sitting past the MCP idle window: let several
    // progress notifications land before anyone submits. Polled with a generous
    // deadline rather than sleeping exactly three cadences, which flakes.
    const seen = await waitForProgress(client, 'tok-normal', 3);
    assert.ok(seen >= 3, `expected several progress notifications while waiting, got ${seen}`);
    const progressSoFar = client.notifications.filter(
      n => n.method === 'notifications/progress' && n.params.progressToken === 'tok-normal'
    );
    for (const n of progressSoFar) {
      assert.equal(typeof n.params.progress, 'number');
      assert.equal(typeof n.params.total, 'number');
    }

    const submitRes = await fetch(`${base}/api/board/${boardId}/submit`, {
      method: 'POST',
      headers: writeHeaders(SECRET),
      body: JSON.stringify({
        round: 1,
        action: 'send',
        answers: [{ id: 'q1', status: 'answered', choice: 'Yes', note: 'lgtm' }],
        comments: [],
      }),
    });
    assert.equal(submitRes.status, 200);

    // A submit arriving after the idle window still returns normally.
    const res = await callPromise;
    assert.ok(res.result, 'expected a tool result, not a protocol error');
    const result = res.result;

    assert.equal(result.isError, false);
    assert.ok(Array.isArray(result.content) && result.content[0].type === 'text');
    assert.equal(result.status, 'submitted');
    assert.equal(result.board, boardId);
    assert.equal(result.round, 1);
    assert.equal(result.title, 'MCP check');
    assert.ok(result.url && result.url.includes(boardId), 'the board URL must be in the result');
    assert.ok(result.content[0].text.includes(result.url), 'the board URL must also be in the text summary');
    assert.equal(result.answers.length, 1);
    assert.equal(result.answers[0].id, 'q1');
    assert.equal(result.answers[0].status, 'answered');
    assert.equal(result.answers[0].choice, 'Yes');
    assert.equal(result.answers[0].note, 'lgtm');
    assert.equal(result.comments.length, 0);

    // progress notifications did not stop before the submit actually landed
    const progressAfter = client.notifications.filter(
      n => n.method === 'notifications/progress' && n.params.progressToken === 'tok-normal'
    );
    assert.ok(progressAfter.length >= progressSoFar.length, 'progress must keep flowing right up to the submit');
  });

  client.close();

  // --- a round with no question blocks returns as soon as the post lands ---
  // No mode flag, no "no questions" guard: whether `ask`
  // waits is derived entirely from whether the round's blocks contain a `kind: 'question'`
  // block anywhere. A round of content blocks only has nothing a human needs to submit, so
  // there is nothing left to wait for. On the unmodified shim this call blocks on
  // /api/board/:id/wait exactly like a question round does -- nobody ever submits a board
  // nobody was asked to answer, so it would sit past the 5s budget below and time out.

  await check('a round with no question blocks returns as soon as the post succeeds, without waiting', async () => {
    const knownIds = listBoardIds(home);
    const contentClient = spawnShim(baseEnv);
    try {
      const start = Date.now();
      const res = await withTimeout(contentClient.request('tools/call', {
        name: 'ask',
        arguments: {
          title: 'Content-only round',
          blocks: [
            { kind: 'markdown', text: '# Dashboard\n\nsome rendered artifact, nothing to answer' },
            { kind: 'html', html: '<div>rendered artifact</div>' },
          ],
        },
      }), 5000, 'timed out after 5000ms: a content-only round must return promptly, not block for the wall clock');
      const elapsed = Date.now() - start;

      const boardId = await waitForNewBoardFile(home, knownIds);
      assert.ok(elapsed < 3000, `must return as soon as the post lands, took ${elapsed}ms`);

      const result = res.result;
      assert.equal(result.isError, false);
      assert.equal(result.status, 'posted', 'a no-question round is packet status "posted", not "submitted"');
      assert.equal(result.board, boardId);
      assert.equal(result.round, 1);
      assert.deepEqual(result.answers, []);
      assert.deepEqual(result.comments, []);
      assert.ok(result.url && result.url.includes(boardId), 'the board URL must still be reported');
      assert.match(result.content[0].text, /nothing awaited/i);
    } finally {
      contentClient.close();
    }
  });

  await check('wait: true on a page board whose html reference cannot resolve is refused at once, and nothing is posted', async () => {
    // This shape used to land: the round was minted not-awaited (its block carried
    // `error`), the reviewer got a red note where the mock should have been, and the
    // call sat out the full wall-clock cap on a round nothing could answer. The post
    // response carries the minted round's own `awaited` now, and the reference itself
    // refuses the post (ADR.md entry 112) -- so what the agent gets back is the reason,
    // in the time one HTTP round trip takes, with nothing on the reviewer's screen.
    const knownIds = listBoardIds(home);
    const brokenClient = spawnShim(baseEnv);
    try {
      const start = Date.now();
      const res = await withTimeout(brokenClient.request('tools/call', {
        name: 'ask',
        arguments: {
          title: 'Page board with a broken reference',
          blocks: [{ kind: 'html', source: { path: 'definitely-not-here-9d2f1a.html' } }],
          wait: true,
        },
      }), 5000, 'timed out after 5000ms: a refused post must come back at once, not block for the wall clock');
      const elapsed = Date.now() - start;
      assert.ok(elapsed < 3000, `must return as soon as the daemon refuses, took ${elapsed}ms`);
      assert.equal(res.result.isError, true, 'a refused post is an error result, not a posted board');
      const text = res.result.content[0].text;
      assert.match(text, /definitely-not-here-9d2f1a\.html/, 'name the reference that failed');
      assert.match(text, /CLAUDE_BOARD_REF_ROOTS/, 'and the way out of the boundary');
      assert.ok(!text.includes('launchctl kickstart'), 'a refusal is not a dead daemon: no revive command, which would cost the reviewer the session');

      await sleep(300); // ample time for a board file to show up if one were coming
      assert.deepEqual(
        [...listBoardIds(home)].filter(id => !knownIds.has(id)), [],
        'a refused post stores nothing: no board, no page, nothing for the reviewer to see',
      );
    } finally {
      brokenClient.close();
    }
  });

  // --- ADR.md entry 45: `wait: true` on a page board blocks and returns the
  // round's own comments, not through the ADR 35 undelivered path -----------------

  await check('wait: true on a page board (one html block) blocks until the reviewer submits, and the packet carries that round\'s own comments', async () => {
    const knownIds = listBoardIds(home);
    const awaitedClient = spawnShim(baseEnv);
    try {
      const start = Date.now();
      const callPromise = awaitedClient.request('tools/call', {
        name: 'ask',
        arguments: {
          title: 'Awaited page board',
          blocks: [{ kind: 'html', html: '<div>AWAITED_ARTIFACT</div>' }],
          wait: true,
        },
      });

      const boardId = await waitForNewBoardFile(home, knownIds, 5000);
      // Still blocked at 1s in: the unmodified shim would have already returned
      // (a page board with no question posts and returns at once), so this is
      // what proves `wait: true` actually reached the blocking path rather than
      // being silently ignored.
      const stillPending = await Promise.race([callPromise.then(() => 'resolved'), sleep(1000).then(() => 'pending')]);
      assert.equal(stillPending, 'pending', 'wait: true must keep the call blocked on a page board round');

      const h1 = JSON.parse(readFileSync(path.join(home, 'boards', `${boardId}.json`), 'utf8')).blocks[0].id;
      const submitRes = await fetch(`${base}/api/board/${boardId}/submit`, {
        method: 'POST',
        headers: writeHeaders(SECRET),
        body: JSON.stringify({
          round: 1,
          action: 'send',
          answers: [],
          comments: [{ blockId: h1, anchor: { kind: 'block' }, text: 'AWAITED_COMMENT' }],
        }),
      });
      assert.equal(submitRes.status, 200);

      const res = await withTimeout(callPromise, 5000, 'timed out after 5000ms: the call must resolve promptly once the round is submitted');
      const elapsed = Date.now() - start;
      assert.ok(elapsed < 5000, `must resolve once submitted, not ride out the wall clock, took ${elapsed}ms`);

      const result = res.result;
      assert.equal(result.isError, false);
      assert.equal(result.status, 'submitted');
      assert.equal(result.board, boardId);
      assert.equal(result.round, 1);
      assert.deepEqual(result.answers, [], 'a page board round asks nothing, so there is nothing to answer');
      assert.equal(result.comments.length, 1, 'this round\'s own comment must come back in this same packet');
      assert.equal(result.comments[0].text, 'AWAITED_COMMENT');
      assert.equal(result.comments[0].round, 1);
    } finally {
      awaitedClient.close();
    }
  });

  await check('wait: true on a page board sent with no comments returns an empty comments array -- a valid outcome, not an error', async () => {
    const knownIds = listBoardIds(home);
    const awaitedClient = spawnShim(baseEnv);
    try {
      const callPromise = awaitedClient.request('tools/call', {
        name: 'ask',
        arguments: {
          title: 'Awaited page board, nothing to add',
          blocks: [{ kind: 'html', html: '<div>AWAITED_EMPTY</div>' }],
          wait: true,
        },
      });
      const boardId = await waitForNewBoardFile(home, knownIds, 5000);
      await sleep(150);
      const submitRes = await fetch(`${base}/api/board/${boardId}/submit`, {
        method: 'POST',
        headers: writeHeaders(SECRET),
        body: JSON.stringify({ round: 1, action: 'send', answers: [], comments: [] }),
      });
      assert.equal(submitRes.status, 200);

      const res = await withTimeout(callPromise, 5000, 'timed out after 5000ms: the call must resolve once submitted');
      const result = res.result;
      assert.equal(result.isError, false, 'zero comments must not be reported as an error');
      assert.equal(result.status, 'submitted');
      assert.deepEqual(result.comments, []);
    } finally {
      awaitedClient.close();
    }
  });

  await check('when both processes share one cap -- what a shipped install has -- the DAEMON times out first and records that the wait died', async () => {
    // The shim and the daemon read the same CLAUDE_BOARD_TIMEOUT_MS and default to
    // the same 50 minutes; install.sh writes it to neither. The shim used to start its
    // deadline at blockingWait entry and the daemon only after connect and parse, so
    // the shim always won by the request latency, aborted, and the daemon returned
    // early on a dead client -- leaving its entire timeout branch (the expiry
    // broadcast, the round closure, the timeout packet's own drain) unreachable in
    // every shipped configuration. Since ADR 145 both wait to the round's stored
    // deadline and the shim's grace past it is what lets the daemon fire first; this is
    // the shipped arrangement, and the closed round on disk is the proof.
    const dhome = tempHome('shared-cap');
    const dport = await freePort();
    const daemon = await startDaemonProcess(dport, dhome, { CLAUDE_BOARD_TIMEOUT_MS: '400' });
    const sharedClient = spawnShim({
      ...baseEnv,
      CLAUDE_BOARD_HOME: dhome,
      CLAUDE_BOARD_PORT: String(dport),
      CLAUDE_BOARD_TIMEOUT_MS: '400',
      CLAUDE_BOARD_PROGRESS_MS: '100',
    });
    try {
      const res2 = await withTimeout(sharedClient.request('tools/call', {
        name: 'ask',
        arguments: {
          title: 'One cap, both processes',
          blocks: [{ kind: 'html', html: '<div>SHARED_CAP</div>' }],
          wait: true,
        },
      }), 8000, 'timed out after 8000ms: the call must still end at the cap');
      assert.equal(res2.result.status, 'timeout');
      const round = JSON.parse(readFileSync(path.join(dhome, 'boards', `${res2.result.board}.json`), 'utf8')).rounds[0];
      assert.equal(round.awaited, false, 'the daemon that gave up must have recorded that the wait died');
      assert.ok(round.awaitDeadline, 'and left the deadline behind as the record of when');
      assert.equal(round.status, 'open', 'recording a dead wait is not sending or archiving the round');
    } finally {
      sharedClient.close();
      try { daemon.kill('SIGKILL'); } catch { /* already gone */ }
    }
  });

  // --- discuss path: returns immediately with partial answers ------------

  await check('with no CLAUDE_BOARD_TIMEOUT_MS set, the board document, the daemon, the shim and the launcher all default to one 50-minute wait', async () => {
    const fifty = 50 * 60 * 1000;
    const question = prompt => ({ kind: 'question', prompt, widget: 'single', options: [{ label: 'Yes' }] });
    const waitOf = round => Date.parse(round.awaitDeadline) - Date.parse(round.postedAt);

    const board = createBoard({ title: 'One wait', blocks: [question('First?')], session: { id: 'giver' } });
    addRound(board, { blocks: [question('Second?')], session: { id: 'giver' } });
    const minted = board.rounds.map(waitOf);
    const now = Date.now();
    handOverRounds(board, { id: 'giver' }, { id: 'taker' }, { now });
    const reopened = board.rounds.map(r => Date.parse(r.awaitDeadline) - now);

    const dhome = tempHome('default-wait');
    const dport = await freePort();
    const daemon = await startDaemonProcess(dport, dhome, { CLAUDE_BOARD_TIMEOUT_MS: undefined });
    const shim = spawnShim({ ...baseEnv, CLAUDE_BOARD_PORT: String(dport), CLAUDE_BOARD_TIMEOUT_MS: undefined });
    let stored;
    try {
      const posted = await (await fetch(`http://127.0.0.1:${dport}/api/board`, {
        method: 'POST',
        headers: writeHeaders(SECRET),
        body: JSON.stringify({ title: 'One wait', blocks: [question('Daemon?')] }),
      })).json();
      stored = JSON.parse(readFileSync(path.join(dhome, 'boards', `${posted.boardId}.json`), 'utf8')).rounds[0];
      await shim.request('initialize', { protocolVersion: '2024-11-05', capabilities: {}, clientInfo: { name: 'check', version: '0' } });
    } finally {
      shim.close();
      try { daemon.kill('SIGKILL'); } catch { /* already gone */ }
    }
    const shimWait = shim.stderr.match(/shim ready \(.*, timeout (\S+),/)?.[1];
    const launcher = readFileSync(path.join(repoRoot, 'bin', 'launcher.c'), 'utf8');
    const clickSeconds = Number(launcher.match(/^#define CLICK_SECONDS_DEFAULT (\d+)$/m)?.[1]);

    assert.deepEqual(
      { minted, reopened, daemon: waitOf(stored), shim: shimWait, launcher: clickSeconds * 1000 },
      { minted: [fifty, fifty], reopened: [fifty, fifty], daemon: fifty, shim: '50m', launcher: fifty },
    );
  });

  await check('discuss-in-chat returns immediately with partial answers, and says that what is still open then goes up as the next round', async () => {
    const knownIds = listBoardIds(home);
    const discussClient = spawnShim(baseEnv);
    const callPromise = discussClient.request('tools/call', {
      name: 'ask',
      arguments: {
        title: 'Discuss check',
        blocks: [{ kind: 'question', prompt: 'Ship it?', widget: 'single', options: [{ label: 'Yes' }, { label: 'No' }] }],
      },
    });

    const boardId = await waitForNewBoardFile(home, knownIds, 5000);

    await fetch(`${base}/api/board/${boardId}/submit`, {
      method: 'POST',
      headers: writeHeaders(SECRET),
      body: JSON.stringify({
        round: 1,
        action: 'discuss',
        answers: [{ id: 'q1', status: 'deferred', choice: null, note: 'want to talk it through' }],
        comments: [],
      }),
    });

    const res = await callPromise;
    const result = res.result;
    assert.equal(result.isError, false);
    assert.equal(result.status, 'discuss');
    assert.equal(result.answers[0].status, 'deferred');
    assert.ok(result.url, 'discuss result must still carry the board URL');
    assert.equal(result.content[0].text.split('\n')[0],
      'Reviewer chose Discuss in chat. Talk it through in chat, starting from the partial answers below; what is still open then goes up as the next round.');
    assert.doesNotMatch(result.content[0].text, /stop posting/i);

    discussClient.close();
  });

  // --- wall-clock timeout: explicit no-response, not a hang ---------------

  await check('against a daemon that reports no deadline and never answers the wait, every post still declares movingDeadline and the shim ends each wait at its own fixed cap, an explicit timeout rather than a hang', async () => {
    // A daemon from before ADR 145 stamps no deadline the shim could follow and never
    // moves one, so the shim's own cap is the only end the wait has.
    const silent = await startSilentWaitDaemon();
    const timeoutClient = spawnShim({ ...baseEnv, CLAUDE_BOARD_PORT: String(silent.port), CLAUDE_BOARD_TIMEOUT_MS: '150', CLAUDE_BOARD_PROGRESS_MS: '40' });
    try {
      for (const title of ['Timeout check', 'Timeout check, round 2']) {
        const start = Date.now();
        // Must carry a question block: a content-only round returns as soon as the post
        // succeeds and never reaches the wait this test means to exercise.
        const res = await withTimeout(timeoutClient.request('tools/call', {
          name: 'ask',
          arguments: { title, blocks: [{ kind: 'markdown', text: '# never answered' }, QUESTION] },
        }), 5000, `timed out after 5000ms: "${title}" must end at the shim's cap`);
        const elapsed = Date.now() - start;

        assert.ok(elapsed >= 150, `not before the cap: ${elapsed}ms`);
        const result = res.result;
        assert.equal(result.isError, false);
        assert.equal(result.status, 'timeout');
        assert.match(result.content[0].text, /no response/i);
        assert.ok(result.url, 'timeout result must still carry the board URL to recover the tab');
      }
      assert.deepEqual(silent.posts.map(p => [Boolean(p.boardId), p.movingDeadline]), [[false, true], [true, true]],
        'the thread-creating post and the push into the board both declare that the wait follows the stored deadline');
    } finally {
      timeoutClient.close();
      silent.close();
    }
  });

  await check('a Claude Code shim\'s timeout packet names the answer watch on its round, on the shim\'s cap and the daemon\'s, and the command as named collects a late Send; a Codex shim\'s names none (ADR 146)', async () => {
    const watchCommand = (atPort, { board, round }) =>
      `CLAUDE_BOARD_PORT=${atPort} node ${shellQuote(path.join(repoRoot, 'bin', 'watch.mjs'))} --board ${board} --round ${round}`;
    const clients = {
      'Claude Code': {},
      'a Claude Code background session': { CLAUDE_BOARD_CLIENT: 'background' },
      Codex: { CLAUDE_CODE_ENTRYPOINT: undefined, CLAUDE_BOARD_CLIENT: 'codex' },
    };
    const timedOut = async (env, title) => {
      const shim = spawnShim({ ...baseEnv, ...env });
      try {
        const res = await withTimeout(shim.request('tools/call', { name: 'ask', arguments: { title, blocks: [QUESTION] } }),
          5000, `timed out after 5000ms: "${title}" must end unanswered`);
        assert.equal(res.result.status, 'timeout', `setup: ${title}`);
        return res.result;
      } finally {
        shim.close();
      }
    };

    // The shim's own cap: a daemon that reports no deadline and never answers the wait.
    const silent = await startSilentWaitDaemon();
    try {
      for (const [client, env] of Object.entries(clients)) {
        const result = await timedOut({ ...env, CLAUDE_BOARD_PORT: String(silent.port), CLAUDE_BOARD_TIMEOUT_MS: '150' }, `${client}, shim cap`);
        if (client === 'Codex') {
          assert.equal('watch' in result, false, 'a Codex packet names no watch: nothing wakes a Codex session when a call ends');
          assert.doesNotMatch(result.content[0].text, /watch\.mjs/);
        } else {
          assert.equal(result.watch, watchCommand(silent.port, result), `${client}, shim cap`);
          // Claims no duration, since the ceiling may be what ended it, and states the watch's
          // poll and bound as bin/watch.mjs holds them.
          assert.equal(result.content[0].text,
            `No response before the round's wait ran out. Explicit no-response, not a hang. Board is still open at ` +
            `${result.url} — reopen it or post a fresh round to continue.\nAnswer watch: run \`${result.watch}\` as one ` +
            `background call, then end the turn. It checks every ${WATCH_INTERVAL_MS / 1000} s for ` +
            `${WAIT_CEILING_MS / 3_600_000} hours and exits once this round is sent, printing its answers; act on them ` +
            `once, as this round's.`, `${client}: the text names the command too`);
        }
      }
    } finally {
      silent.close();
    }

    // The daemon's cap: the in-process daemon's own timeout packet, on a 300 ms wait.
    await withEnv({ CLAUDE_BOARD_TIMEOUT_MS: '300' }, async () => {
      const results = {};
      for (const [client, env] of Object.entries(clients)) {
        results[client] = await timedOut({ ...env, CLAUDE_BOARD_TIMEOUT_MS: '300' }, `${client}, daemon cap`);
        assert.equal(results[client].answers[0].status, 'unanswered', `setup: ${client} holds the daemon's own packet`);
      }
      assert.equal('watch' in results.Codex, false);
      for (const client of ['Claude Code', 'a Claude Code background session']) {
        assert.equal(results[client].watch, watchCommand(port, results[client]), `${client}, daemon cap`);
        assert.ok(results[client].content[0].text.includes(results[client].watch));
      }

      // Run as a session's background call runs it: through a shell, from anywhere.
      const { board } = results['Claude Code'];
      const watcher = spawn('/bin/sh', ['-c', results['Claude Code'].watch], {
        cwd: tempHome('watch-cwd'),
        env: { ...process.env, CLAUDE_BOARD_WATCH_INTERVAL_MS: '100' },
        stdio: ['ignore', 'pipe', 'pipe'],
      });
      let out = '';
      watcher.stdout.on('data', c => { out += c; });
      const exited = new Promise(resolve => watcher.on('close', resolve));
      try {
        await sleep(300);
        const sent = await fetch(`${base}/api/board/${board}/submit`, {
          method: 'POST',
          headers: writeHeaders(SECRET),
          body: JSON.stringify({ round: 1, action: 'send', answers: [{ id: 'q1', status: 'answered', choice: 'No', note: 'late' }], comments: [] }),
        });
        assert.equal(sent.status, 200, 'setup: the late Send lands');
        assert.equal(await withTimeout(exited, 5000, 'timed out after 5000ms: the watch must end on the Send'), 0);
        assert.deepEqual(JSON.parse(out).answers.map(a => [a.round, a.choice, a.note]), [[1, 'No', 'late']]);
      } finally {
        watcher.kill('SIGKILL');
      }
    });
  });

  await check('a report during the wait moves the round\'s deadline and the shim follows it: the call ends at the moved deadline with the daemon\'s timeout packet, progress running throughout', async () => {
    await withEnv({ CLAUDE_BOARD_TIMEOUT_MS: '3000' }, async () => {
      const knownIds = listBoardIds(home);
      const movingClient = spawnShim({ ...baseEnv, CLAUDE_BOARD_TIMEOUT_MS: '3000', CLAUDE_BOARD_PROGRESS_MS: '200' });
      try {
        const start = Date.now();
        const call = movingClient.request('tools/call', {
          name: 'ask',
          arguments: { title: 'Moving deadline', blocks: [QUESTION] },
          _meta: { progressToken: 'tok-moving' },
        });
        const boardId = await waitForNewBoardFile(home, knownIds, 5000);
        const minted = JSON.parse(readFileSync(path.join(home, 'boards', `${boardId}.json`), 'utf8')).rounds[0];
        assert.equal(minted.movingDeadline, true, 'setup: the shim declared it, so the round may move');
        await sleep(Math.max(0, Date.parse(minted.postedAt) + 1000 - Date.now()));
        const report = await fetch(`${base}/api/board/${boardId}/activity`, {
          method: 'POST', headers: writeHeaders(SECRET), body: JSON.stringify({ round: 1 }),
        }).then(r => r.json());
        assert.equal(report.moved, true, 'setup: the report lands inside the minted wait');
        const moved = Date.parse(report.awaitDeadline);
        assert.ok(moved > Date.parse(minted.awaitDeadline), 'setup: the deadline moved later');

        const res = await withTimeout(call, 10000, 'timed out after 10000ms: the call must end at the moved deadline');
        const endedAt = Date.now();
        const result = res.result;
        assert.equal(result.status, 'timeout');
        assert.ok(endedAt >= moved, `the call outlives the minted deadline and ends at the moved one: ${moved - endedAt}ms early`);
        assert.equal(result.answers.length, 1, 'the daemon\'s own timeout packet, carrying the unanswered question, not the shim cutting the wait');
        assert.equal(result.answers[0].status, 'unanswered');

        const progress = movingClient.notifications
          .filter(n => n.method === 'notifications/progress' && n.params.progressToken === 'tok-moving')
          .map(n => n.params);
        const mintedAt = Date.parse(minted.awaitDeadline) - start;
        assert.ok(progress.some(p => p.progress > mintedAt), 'progress goes on past the minted deadline');
        assert.ok(progress[progress.length - 1].total > progress[0].total, `the progress total follows the moved deadline: ${progress[0].total} -> ${progress[progress.length - 1].total}`);
      } finally {
        movingClient.close();
      }
    });
  });

  await check('a wait whose deadline the reviewer moved past the shim\'s start plus the ceiling ends on the daemon\'s timeout packet, carrying the unanswered question, not an empty one of the shim\'s', async () => {
    // The daemon's ceiling starts at its /wait entry, after the shim's start, so the shim
    // has to outlive it by its grace for the daemon's packet to be the one that arrives. A
    // 40 s wait under a 3 s ceiling: the moved deadline stands far past the ceiling, and
    // the grace (5% of the wait) is 2 s, which no runner's poll lag eats. A minute's
    // minimum move scales to 1 s on that wait, which a report 1.5 s in clears.
    const env = { CLAUDE_BOARD_TIMEOUT_MS: '40000', CLAUDE_BOARD_WAIT_CEILING_MS: '3000', CLAUDE_BOARD_ACTIVITY_MIN_MS: '50' };
    await withEnv(env, async () => {
      const knownIds = listBoardIds(home);
      const ceilingClient = spawnShim({ ...baseEnv, ...env });
      try {
        const start = Date.now();
        const call = ceilingClient.request('tools/call', { name: 'ask', arguments: { title: 'Ceiling', blocks: [QUESTION] } });
        const boardId = await waitForNewBoardFile(home, knownIds, 5000);
        const minted = JSON.parse(readFileSync(path.join(home, 'boards', `${boardId}.json`), 'utf8')).rounds[0];
        await sleep(Math.max(0, Date.parse(minted.postedAt) + 1500 - Date.now()));
        const report = await fetch(`${base}/api/board/${boardId}/activity`, {
          method: 'POST', headers: writeHeaders(SECRET), body: JSON.stringify({ round: 1 }),
        }).then(r => r.json());
        assert.equal(report.moved, true, 'setup: the report lands inside the wait and moves the deadline');

        const res = await withTimeout(call, 15000, 'timed out after 15000ms: the call must end at the ceiling');
        const endedAt = Date.now();
        const result = res.result;
        assert.equal(result.status, 'timeout');
        assert.ok(endedAt - start >= 3000, `not before the ceiling: ${endedAt - start}ms`);
        assert.ok(Date.parse(report.awaitDeadline) > endedAt,
          `setup: the moved deadline stands past the ceiling (${Date.parse(report.awaitDeadline) - endedAt}ms ahead)`);
        assert.deepEqual(result.answers.map(a => a.status), ['unanswered'],
          'the daemon\'s own timeout packet, carrying the unanswered question, not the shim cutting the wait');
      } finally {
        ceilingClient.close();
      }
    });
  });

  // --- unreachable daemon: names the revive command, writes nothing ------

  await check('an unreachable daemon reports the revive command and writes nothing', async () => {
    const { server: throwaway, port: deadPort } = await startServer({ home: mkdtempSync(path.join(tmpdir(), 'claude-board-dead-')), port: 0 });
    await new Promise(resolve => throwaway.close(resolve)); // now nothing listens on deadPort

    const before = countBoardFiles(home);
    const deadClient = spawnShim({ ...baseEnv, CLAUDE_BOARD_PORT: String(deadPort) });
    const res = await deadClient.request('tools/call', {
      name: 'ask',
      arguments: { title: 'Unreachable check', blocks: [{ kind: 'markdown', text: '# x' }] },
    });
    const result = res.result;

    assert.equal(result.isError, true);
    assert.match(result.content[0].text, /launchctl kickstart -k gui\/\$\(id -u\)\/claude-board/);
    assert.match(result.content[0].text, /install\.sh/);
    assert.equal(countBoardFiles(home), before, 'an unreachable daemon must write nothing to the store');

    deadClient.close();
  });

  // --- the local secret: the shim holds it, or refuses ----------------------

  await check('a shim with no local secret refuses before posting, names ./install.sh, and writes nothing', async () => {
    // Every other check in this file proves the end-to-end path WITH the secret: the
    // shim reads it, the daemon requires it on every write, and boards get posted and
    // answered. This is the other half. (Ablation: drop the SECRET guard from askTool
    // and the shim posts anyway, gets a bare 401 from the daemon, and reports it as
    // "the daemon rejected this board" -- a message that sends the user to fix their
    // blocks rather than to run the installer.)
    const before = countBoardFiles(home);
    // Pointed at a port with NOTHING on it, deliberately: that is what makes this bind
    // on the guard rather than on the daemon's 401. With the guard, the shim never
    // opens a socket and says "local secret"; without it, the very next thing that
    // happens is ECONNREFUSED and the message becomes "the daemon is not reachable...
    // kickstart", which sends the user to restart a service that is not the problem.
    const deadPort = await freePort();
    const noSecretClient = spawnShim({
      ...baseEnv,
      CLAUDE_BOARD_PORT: String(deadPort),
      CLAUDE_BOARD_POST_TIMEOUT_MS: '2000',
      CLAUDE_BOARD_SECRET_FILE: path.join(secretDir, 'does-not-exist'),
    });
    const start = Date.now();
    const res = await noSecretClient.request('tools/call', {
      name: 'ask',
      arguments: { title: 'No secret', blocks: [{ kind: 'markdown', text: '# x' }] },
    });
    const elapsed = Date.now() - start;

    assert.ok(elapsed < 2000, `refusal must be immediate, took ${elapsed}ms`);
    const result = res.result;
    assert.equal(result.isError, true);
    assert.match(result.content[0].text, /refused/i);
    assert.match(result.content[0].text, /local secret/);
    assert.match(result.content[0].text, /install\.sh/, 'the message must name the fix');
    assert.doesNotMatch(result.content[0].text, /kickstart/, 'nothing was even contacted: this must not read as a dead daemon');
    assert.doesNotMatch(result.content[0].text, /not reachable/, 'the shim must refuse before it opens a socket at all');
    assert.equal(countBoardFiles(home), before, 'a shim with no secret must post nothing');

    noSecretClient.close();
  });

  await check('a shim holding the WRONG secret reports the 401 as a credential problem, not as a bad board', async () => {
    const before = countBoardFiles(home);
    const wrongFile = path.join(secretDir, 'wrong-secret');
    writeFileSync(wrongFile, 'f'.repeat(64), { mode: 0o600 });
    const wrongClient = spawnShim({ ...baseEnv, CLAUDE_BOARD_SECRET_FILE: wrongFile });
    const res = await wrongClient.request('tools/call', {
      name: 'ask',
      arguments: { title: 'Wrong secret', blocks: [{ kind: 'markdown', text: '# x' }] },
    });
    const result = res.result;
    assert.equal(result.isError, true);
    assert.match(result.content[0].text, /local secret/);
    assert.match(result.content[0].text, /install\.sh/);
    assert.equal(countBoardFiles(home), before, 'a 401 must leave the store untouched');

    wrongClient.close();
  });

  // --- non-interactive refusal: fails before posting, writes nothing -----

  await check('a non-interactive session (sdk-cli entrypoint) is refused, not parked', async () => {
    const before = countBoardFiles(home);
    const headlessClient = spawnShim({ ...baseEnv, CLAUDE_CODE_ENTRYPOINT: 'sdk-cli' });
    const start = Date.now();
    const res = await headlessClient.request('tools/call', {
      name: 'ask',
      arguments: { title: 'Headless check', blocks: [{ kind: 'markdown', text: '# x' }] },
    });
    const elapsed = Date.now() - start;

    assert.ok(elapsed < 2000, `refusal must be immediate, took ${elapsed}ms`);
    const result = res.result;
    assert.equal(result.isError, true);
    assert.match(result.content[0].text, /refused/i);
    assert.equal(countBoardFiles(home), before, 'a refused non-interactive session must write nothing');

    headlessClient.close();
  });

  await check('CLAUDE_BOARD_HEADLESS=1 forces refusal even with an interactive entrypoint', async () => {
    const before = countBoardFiles(home);
    const forcedClient = spawnShim({ ...baseEnv, CLAUDE_BOARD_HEADLESS: '1' });
    const res = await forcedClient.request('tools/call', {
      name: 'ask',
      arguments: { title: 'Forced headless check', blocks: [{ kind: 'markdown', text: '# x' }] },
    });
    const result = res.result;
    assert.equal(result.isError, true);
    assert.match(result.content[0].text, /CLAUDE_BOARD_HEADLESS/);
    assert.equal(countBoardFiles(home), before, 'a forced-headless refusal must write nothing');

    forcedClient.close();
  });

  // --- the third refusal trigger: the daemon cannot open a tab (the VPS case) -------------------------------------------------------
  // SSH onto a machine with no display passes the interactive-entrypoint check and
  // reaches a live daemon -- neither of the first two refusal triggers fires -- but
  // openBoardTab silently no-ops on a non-darwin platform with no CLAUDE_BOARD_OPEN_CMD
  // configured. CLAUDE_BOARD_ASSUME_PLATFORM stands in for a second OS (checks only,
  // never set by a user): there is no real non-darwin machine to run this suite on.

  await check('a session that cannot open a tab is refused up front (assumed non-darwin, no opener configured)', async () => {
    const before = countBoardFiles(home);
    const vpsClient = spawnShim({
      ...baseEnv,
      CLAUDE_BOARD_ASSUME_PLATFORM: 'linux',
      CLAUDE_BOARD_NO_OPEN: undefined, // opening is NOT suppressed here -- this IS the "cannot" case
      CLAUDE_BOARD_OPEN_CMD: undefined,
    });
    const start = Date.now();
    const res = await vpsClient.request('tools/call', {
      name: 'ask',
      arguments: { title: 'VPS check', blocks: [{ kind: 'markdown', text: '# x' }] },
    });
    const elapsed = Date.now() - start;

    assert.ok(elapsed < 2000, `refusal must be immediate, took ${elapsed}ms`);
    const result = res.result;
    assert.equal(result.isError, true);
    assert.match(result.content[0].text, /refused/i);
    assert.match(result.content[0].text, /cannot open a browser tab/i);
    assert.doesNotMatch(result.content[0].text, /kickstart/, 'nothing was contacted: this must not read as a dead daemon');
    assert.doesNotMatch(result.content[0].text, /local secret/i, 'this is not a credential problem');
    assert.equal(countBoardFiles(home), before, 'a refused session must post nothing');

    vpsClient.close();
  });

  await check('CLAUDE_BOARD_OPEN_CMD alone satisfies the cannot-open-a-tab check, regardless of platform', async () => {
    const dir = tempHome('vps-opener');
    const recorder = makeOpenRecorder(dir);
    const knownIds = listBoardIds(home);
    const vpsOpenerClient = spawnShim({
      ...baseEnv,
      CLAUDE_BOARD_ASSUME_PLATFORM: 'linux',
      CLAUDE_BOARD_NO_OPEN: undefined,
      CLAUDE_BOARD_OPEN_CMD: recorder.script,
      CLAUDE_BOARD_OPEN_LOG: recorder.log,
    });
    try {
      const call = vpsOpenerClient.request('tools/call', {
        name: 'ask', arguments: { title: 'VPS with opener', blocks: [QUESTION] },
      });
      const boardId = await waitForNewBoardFile(home, knownIds);
      assert.equal((await recorder.waitForOpens(1, 10_000)).length, 1, 'a configured opener must still be used, even assumed non-darwin');
      await submitBoard(base, boardId, { answers: [{ id: 'q1', status: 'answered', choice: 'Yes', note: '' }] });
      const res = await withTimeout(call, 8000, 'timed out after 8000ms: the call must return normally, not be refused');
      assert.equal(res.result.isError, false, 'a configured opener means this is not the "cannot open a tab" case');
      assert.equal(res.result.status, 'submitted');
    } finally {
      vpsOpenerClient.close();
    }
  });

  await check('CLAUDE_BOARD_NO_OPEN=1 suppresses the cannot-open-a-tab refusal too (suppressed, not absent)', async () => {
    const knownIds = listBoardIds(home);
    const suppressedClient = spawnShim({
      ...baseEnv, // baseEnv already carries CLAUDE_BOARD_NO_OPEN: '1'
      CLAUDE_BOARD_ASSUME_PLATFORM: 'linux',
      CLAUDE_BOARD_OPEN_CMD: undefined,
    });
    try {
      const call = suppressedClient.request('tools/call', {
        name: 'ask', arguments: { title: 'Suppressed not absent', blocks: [QUESTION] },
      });
      const boardId = await waitForNewBoardFile(home, knownIds);
      await submitBoard(base, boardId, { answers: [{ id: 'q1', status: 'answered', choice: 'Yes', note: '' }] });
      const res = await withTimeout(call, 8000, 'timed out after 8000ms: a NO_OPEN=1 session must proceed normally, not be refused');
      assert.equal(res.result.isError, false);
      assert.equal(res.result.status, 'submitted');
    } finally {
      suppressedClient.close();
    }
  });

  // --- two concurrent asks: each call keeps ITS OWN progress stream ---------
  // Auto-backgrounding means a session stays interactive while an `ask` blocks, so
  // a second `ask` while the first is still waiting is the designed flow. If the
  // progress sink lives on the session instead of on the call, the second call
  // redirects the first call's notifications to its own progressToken; the first
  // call then has nothing holding the MCP idle-abort timer off and dies with its
  // board still open. One call with one token cannot see that.

  await check('two concurrent asks each keep receiving progress on their own token', async () => {
    const knownIds = listBoardIds(home);
    const client2 = spawnShim(baseEnv);
    try {
      const callA = client2.request('tools/call', {
        name: 'ask',
        arguments: { title: 'Concurrent A', blocks: [QUESTION] },
        _meta: { progressToken: 'tok-A' },
      });
      // Same tick as A would also be legal; a beat later is the realistic shape
      // (the agent gets control back, then asks again).
      await sleep(120);
      const callB = client2.request('tools/call', {
        name: 'ask',
        arguments: { title: 'Concurrent B', blocks: [QUESTION] },
        _meta: { progressToken: 'tok-B' },
      });

      const boardId = await waitForNewBoardFile(home, knownIds);
      const countFor = tok => progressCount(client2, tok);

      // Let both calls sit past several progress ticks with B definitely running.
      await waitForProgress(client2, 'tok-B', 3);
      await waitForProgress(client2, 'tok-A', 3);
      const aWhileBRuns = countFor('tok-A');
      const bWhileBRuns = countFor('tok-B');
      assert.ok(
        aWhileBRuns >= 3,
        `call A must keep its own progress stream while a second ask runs, got ${aWhileBRuns} notification(s) on tok-A`
      );
      assert.ok(
        bWhileBRuns >= 3,
        `call B must have its own progress stream, got ${bWhileBRuns} notification(s) on tok-B`
      );

      // The board URL is the fallback that cannot fail: it has to reach the human
      // while the call is still blocked, not only in the final result.
      const aNote = client2.notifications.find(
        n => n.method === 'notifications/progress' && n.params.progressToken === 'tok-A'
      );
      assert.match(aNote.params.message, new RegExp(`/b/${boardId}`), 'progress must carry the board URL');

      await submitBoard(base, boardId, {
        answers: [
          { id: 'q1', status: 'answered', choice: 'Yes', note: '' },
          { id: 'q2', status: 'answered', choice: 'No', note: '' },
        ],
      });

      const [resA, resB] = await withTimeout(Promise.all([callA, callB]), 8000, 'timed out after 8000ms: both concurrent asks must return');
      assert.equal(resA.result.status, 'submitted', 'call A must return normally, not die waiting');
      assert.equal(resB.result.status, 'submitted');

      // Progress kept flowing for BOTH right up to the submit.
      assert.ok(countFor('tok-A') >= aWhileBRuns, 'tok-A progress must not stop when a second ask starts');
      assert.ok(countFor('tok-B') >= bWhileBRuns);
    } finally {
      client2.close();
    }
  });

  // --- two concurrent asks mint ONE board, a boundary declared or not ------------
  // The mint guard (`session.creatingThread`) is read before an await and written after
  // one: without it two asks fired together both see no board, both POST a brand-new one,
  // and one shim ends up owning two threads. Reading it once, on the way in, was not
  // enough either: `fresh` awaits the boundary declaration, and a
  // concurrent call slips into that gap, sees no board and no guard, and starts minting.
  // The first call then wakes up, still sees no board, and mints a second one: two
  // threads, two tabs, and whichever board the reviewer does not open sits awaited
  // forever.

  await check('an ask declaring a boundary beside a concurrent ask mints one board, not two', async () => {
    const knownIds = listBoardIds(home);
    const boundaryClient = spawnShim(baseEnv);
    try {
      const callA = boundaryClient.request('tools/call', {
        name: 'ask', arguments: { title: 'Fresh A', blocks: [QUESTION], fresh: true }, _meta: { progressToken: 'fresh-A' },
      });
      const callB = boundaryClient.request('tools/call', {
        name: 'ask', arguments: { title: 'Plain B', blocks: [QUESTION] }, _meta: { progressToken: 'fresh-B' },
      });

      const boardId = await waitForNewBoardFile(home, knownIds);
      await sleep(400); // ample time for a second board file to show up if one is coming

      const minted = [...listBoardIds(home)].filter(id => !knownIds.has(id));
      assert.deepEqual(
        minted, [boardId],
        `a boundary declared beside a concurrent ask must not mint a second board (got ${minted.length})`
      );

      await submitBoard(base, boardId, {
        answers: [
          { id: 'q1', status: 'answered', choice: 'Yes', note: '' },
          { id: 'q2', status: 'answered', choice: 'Yes', note: '' },
        ],
      });
      const [resA, resB] = await withTimeout(Promise.all([callA, callB]), 8000, 'timed out after 8000ms: both asks must return');
      assert.equal(resA.result.board, boardId);
      assert.equal(resB.result.board, boardId, 'both calls belong to the one board this conversation has');
    } finally {
      boundaryClient.close();
    }
  });

  // ...and in the other order, which the guard alone does not cover. The plain ask mints
  // first; the `fresh` one waits that mint out, and then declared its boundary against the
  // board it had just been handed — closing a live round under the call still blocked on
  // it and minting a second board for one conversation. `fresh` means "this conversation
  // has posted no board", and a board minted milliseconds ago by a concurrent ask on this
  // same shim IS this conversation.

  await check('a boundary declared after a concurrent ask joins that board instead of abandoning it', async () => {
    const knownIds = listBoardIds(home);
    const reverseClient = spawnShim(baseEnv);
    try {
      const plain = reverseClient.request('tools/call', {
        name: 'ask', arguments: { title: 'Plain first', blocks: [QUESTION] }, _meta: { progressToken: 'rev-plain' },
      });
      const declaring = reverseClient.request('tools/call', {
        name: 'ask', arguments: { title: 'Fresh second', blocks: [QUESTION], fresh: true }, _meta: { progressToken: 'rev-fresh' },
      });

      const boardId = await waitForNewBoardFile(home, knownIds);
      await sleep(400);

      const minted = [...listBoardIds(home)].filter(id => !knownIds.has(id));
      assert.deepEqual(minted, [boardId], `one conversation, one board (got ${minted.length})`);

      const stored = JSON.parse(readFileSync(path.join(home, 'boards', `${boardId}.json`), 'utf8'));
      assert.equal(stored.rounds[0].status, 'open', 'the live round must not be abandoned by the call that joined it');

      await submitBoard(base, boardId, {
        answers: [
          { id: 'q1', status: 'answered', choice: 'Yes', note: '' },
          { id: 'q2', status: 'answered', choice: 'No', note: '' },
        ],
      });
      const [resPlain, resFresh] = await withTimeout(Promise.all([plain, declaring]), 8000, 'timed out after 8000ms: both asks must return');
      assert.equal(
        resPlain.result.status, 'submitted',
        'the first call must still get its reviewer, not an abandoned board pulled out from under it'
      );
      assert.equal(resPlain.result.board, boardId);
      assert.equal(resFresh.result.board, boardId, 'and the declaring call belongs to that same board');
    } finally {
      reverseClient.close();
    }
  });

  // --- a refused post closes nothing (ADR.md entry 112 meeting entry 69) --------
  // `fresh` used to abandon the previous conversation's board before the post went out,
  // so a post the daemon then REFUSED had already closed the round the reviewer was
  // looking at, and nothing replaced it: one mistyped path cost a live question. The
  // declaration still happens first (it is what makes the call mint a new board at all),
  // but telling the daemon waits for the post to land.

  await check('a refused post declaring a boundary leaves the previous board\'s open round open, and the re-post closes it', async () => {
    const knownIds = listBoardIds(home);
    const client = spawnShim(baseEnv);
    try {
      // The conversation before this one: a live board with an open, awaited round.
      const previous = client.request('tools/call', {
        name: 'ask', arguments: { title: 'Previous conversation', blocks: [QUESTION] }, _meta: { progressToken: 'refused-prev' },
      });
      const previousId = await waitForNewBoardFile(home, knownIds);
      const storedPath = path.join(home, 'boards', `${previousId}.json`);
      assert.equal(JSON.parse(readFileSync(storedPath, 'utf8')).rounds[0].status, 'open', 'setup: the previous round is open');

      // The new conversation's first call declares the boundary and is refused.
      const refused = await withTimeout(client.request('tools/call', {
        name: 'ask',
        arguments: { title: 'New conversation, bad reference', blocks: [{ kind: 'markdown', source: { path: 'definitely-not-here-4c81ba.md' } }], fresh: true },
      }), 8000, 'timed out after 8000ms: the refusal must come back promptly');
      assert.equal(refused.result.isError, true);
      assert.match(refused.result.content[0].text, /definitely-not-here-4c81ba\.md/);

      await sleep(300);
      assert.deepEqual(
        [...listBoardIds(home)].filter(id => !knownIds.has(id)), [previousId],
        'a refused post mints no board of its own',
      );
      assert.equal(
        JSON.parse(readFileSync(storedPath, 'utf8')).rounds[0].status, 'open',
        'and it closes nothing: the previous conversation\'s round is still the reviewer\'s',
      );

      // The same call with the reference fixed lands -- and THAT is what closes the
      // board the boundary walked away from, so the parked abandon is not lost either.
      const landed = client.request('tools/call', {
        name: 'ask', arguments: { title: 'New conversation, fixed', blocks: [QUESTION], fresh: true }, _meta: { progressToken: 'refused-next' },
      });
      const newId = await waitForNewBoardFile(home, new Set([...knownIds, previousId]));
      assert.notEqual(newId, previousId);
      const previousResult = await withTimeout(previous, 8000, 'timed out after 8000ms: the previous call must be released by the abandon');
      assert.equal(previousResult.result.status, 'abandoned', 'the boundary is honoured once a post actually lands');
      assert.equal(JSON.parse(readFileSync(storedPath, 'utf8')).rounds[0].status, 'abandoned');

      await submitBoard(base, newId, {
        answers: [{ id: 'q1', status: 'answered', choice: 'Yes', note: '' }],
      });
      const landedResult = await withTimeout(landed, 8000, 'timed out after 8000ms: the new board\'s call must return');
      assert.equal(landedResult.result.board, newId);
    } finally {
      client.close();
    }
  });

  // --- a lost FIRST response does not become a second board ------------------
  // The thread-creating post is the one post with no board id to scope an idempotency key
  // to, so a response lost after the body went out leaves a board this shim cannot name.
  // Abandoning that post is what made the retry — which the failure message itself invites
  // — mint a second board, thread and tab, and leave the first orphaned on a live round.

  await check('a first post whose response is lost is joined by the retry, not doubled', async () => {
    const slow = await startSlowCreateDaemon({ delayMs: 1500 });
    const slowClient = spawnShim({
      ...baseEnv,
      CLAUDE_BOARD_PORT: String(slow.port),
      CLAUDE_BOARD_POST_TIMEOUT_MS: '200',   // this call's patience
      CLAUDE_BOARD_CREATE_TIMEOUT_MS: '9000', // the post's own, deliberately longer
    });
    try {
      const first = await withTimeout(slowClient.request('tools/call', {
        name: 'ask', arguments: { title: 'Lost response', blocks: [NOTE] },
      }), 8000, 'timed out after 8000ms: the first ask must fail on its own deadline rather than hang');
      assert.equal(first.result.isError, true, 'a post nobody answered in time is a failure, not a silent success');
      assert.doesNotMatch(
        first.result.content[0].text, /Nothing was posted or written/,
        'the body went out and the daemon is synchronous after it: that sentence would be false'
      );
      assert.match(
        first.result.content[0].text, /still running/i,
        'the agent has to be told the post is still live, and that a retry joins it'
      );
      assert.doesNotMatch(
        first.result.content[0].text, /launchctl kickstart/,
        'the daemon is slow, not dead — restarting it would kill the very post that is still going'
      );

      // The retry, exactly as the message invites it: same title, same blocks.
      const second = await withTimeout(slowClient.request('tools/call', {
        name: 'ask', arguments: { title: 'Lost response', blocks: [NOTE] },
      }), 15000, 'timed out after 15000ms: the retry must return');
      assert.equal(second.result.isError, false, `the retry must succeed: ${second.result.content[0].text}`);
      assert.equal(second.result.board, 'slow-board-1', 'and land on the board the lost post actually made');

      const creates = slow.posts.filter(p => !p.boardId);
      assert.equal(creates.length, 1, 'exactly one board may ever be asked for: a retry is not a second thread');
      assert.deepEqual(
        slow.posts.filter(p => p.boardId), [],
        'and the retry posts nothing at all: the answer to the request it is repeating was already in hand'
      );
    } finally {
      slowClient.close();
      slow.close();
    }
  });

  // --- the same retry, with the REAL dedupe gate behind it -------------------
  // The daemon recognises a retry by the round's RESOLVED content, not by the request
  // body: a by-path block whose file was regenerated in between is a genuinely NEW round
  // to it, which is exactly what makes re-posting the retry unsafe. The artifact loop the
  // manual prescribes — post a rendered file, regenerate it, re-issue the identical ask —
  // drifts on purpose, so this is the ordinary case rather than an exotic one. A retry
  // that reposts here lands round 2 and leaves round 1 open behind it; the join has the
  // answer already and must use it.

  await check('a retry of a lost first post adds no round even when the file it references drifted', async () => {
    const stageDir = tempHome('drift-retry');
    const stagePath = path.join(stageDir, 'stage.html');
    const page = marker => `<!doctype html><html><body><h1>${marker}</h1></body></html>`;
    writeFileSync(stagePath, page('ARTIFACT_V1'), 'utf8');

    const proxy = await startSlowCreateProxy(port, 1200);
    const ask = { title: 'Rendered artifact', blocks: [{ kind: 'html', source: { path: 'stage.html' } }] };
    const knownIds = listBoardIds(home);
    // cwd, not just env: the shim posts `cwd: process.cwd()` and the daemon resolves
    // `stage.html` against it.
    const driftClient = spawnShim({
      ...baseEnv,
      CLAUDE_BOARD_PORT: String(proxy.port),
      CLAUDE_BOARD_POST_TIMEOUT_MS: '200',
      CLAUDE_BOARD_CREATE_TIMEOUT_MS: '9000',
    }, { cwd: stageDir });
    try {
      const first = await withTimeout(driftClient.request('tools/call', {
        name: 'ask', arguments: ask,
      }), 8000, 'timed out after 8000ms: the first ask must fail on its own deadline');
      assert.equal(first.result.isError, true, 'setup: the first call gives up before its answer arrives');

      // The file is regenerated while the post nobody heard from is still running.
      writeFileSync(stagePath, page('ARTIFACT_V2'), 'utf8');

      const retry = await withTimeout(driftClient.request('tools/call', {
        name: 'ask', arguments: ask,
      }), 15000, 'timed out after 15000ms: the retry must return');
      assert.equal(retry.result.isError, false, `the retry must succeed: ${retry.result.content[0].text}`);
      assert.equal(retry.result.round, 1, 'the retry is the same round, not the next one');

      const boardId = retry.result.board;
      assert.deepEqual(
        [...listBoardIds(home)].filter(id => !knownIds.has(id)), [boardId],
        'one board for the two calls'
      );
      const afterRetry = JSON.parse(readFileSync(path.join(home, 'boards', `${boardId}.json`), 'utf8'));
      assert.equal(
        afterRetry.rounds.length, 1,
        'a retry that re-posts is a duplicate round here: the drift gate cannot recognise it, and round 1 is left open behind it'
      );

      // And the key the first post carried still works once it HAS landed: same call, same
      // bytes on disk, so the daemon answers it as the retry it is rather than minting a
      // second round. (This is the path the join above cannot cover — the post is over.)
      writeFileSync(stagePath, page('ARTIFACT_V1'), 'utf8');
      const late = await withTimeout(driftClient.request('tools/call', {
        name: 'ask', arguments: ask,
      }), 15000, 'timed out after 15000ms: the late retry must return');
      assert.equal(late.result.round, 1, 'still round 1: the first post carried a key the daemon can recognise it by');
      const afterLate = JSON.parse(readFileSync(path.join(home, 'boards', `${boardId}.json`), 'utf8'));
      assert.equal(afterLate.rounds.length, 1, 'and no round was added');
    } finally {
      driftClient.close();
      proxy.close();
    }
  });

  // --- a first post repeated after its own timeout ---------------------------
  // The shim gives up on a thread-creating post after CLAUDE_BOARD_CREATE_TIMEOUT_MS and
  // clears the guard a retry would join, while a hung daemon still holds that post and runs
  // it and the retry both once it recovers. The daemon answers the repeat with the board the
  // first post made, under the checks a per-board retry passes, plus a session and no `fresh`.

  await check('repeat: a first post repeated after its own timeout, same session, folder, title, blocks and wait, gets the first post\'s board: one board file, one thread, one tab, the round asked once', async () => {
    const proxy = await startHungCreateProxy(port);
    const dir = tempHome('repeat-tab');
    const recorder = makeOpenRecorder(dir);
    const knownIds = listBoardIds(home);
    const repeatClient = spawnShim({
      ...baseEnv,
      CLAUDE_BOARD_PORT: String(proxy.port),
      CLAUDE_BOARD_NO_OPEN: undefined,
      CLAUDE_BOARD_OPEN_CMD: recorder.script,
      CLAUDE_BOARD_OPEN_LOG: recorder.log,
      CLAUDE_BOARD_CREATE_TIMEOUT_MS: '1000',
      CLAUDE_BOARD_POST_TIMEOUT_MS: '5000',
    });
    const ask = { title: 'Repeated first post', blocks: [QUESTION] };
    try {
      const first = await withTimeout(repeatClient.request('tools/call', { name: 'ask', arguments: ask }),
        8000, 'timed out after 8000ms: the first ask must fail on the post\'s own timeout');
      assert.equal(first.result.isError, true, 'setup: the hung daemon never answers the first post');
      assert.match(first.result.content[0].text, /Call ask again with the same arguments/,
        'a post naming its session and no new conversation is told to call again');
      assert.doesNotMatch(first.result.content[0].text, /second board/, 'and is not warned off a repeat the daemon answers');
      await waitForCount(() => Array(proxy.abandoned()).fill(0), 1, { timeoutMs: 5000 });

      const repeated = repeatClient.request('tools/call', { name: 'ask', arguments: ask });
      const boardId = await waitForNewBoardFile(home, knownIds);
      await recorder.waitForOpens(1, 10_000);
      await sleep(300);
      assert.deepEqual([...listBoardIds(home)].filter(id => !knownIds.has(id)), [boardId], 'one board for the post and its repeat');
      assert.equal(recorder.opened().length, 1, 'one tab');
      const stored = JSON.parse(readFileSync(path.join(home, 'boards', `${boardId}.json`), 'utf8'));
      assert.equal(stored.rounds.length, 1, 'the round is asked once');
      assert.equal(stored.blocks.filter(b => b.kind === 'question').length, 1, 'with its question once');

      await submitBoard(base, boardId, { answers: [{ id: stored.blocks[0].id, status: 'answered', choice: 'Yes', note: '' }] });
      const res = await withTimeout(repeated, 8000, 'timed out after 8000ms: the repeat must wait on the first post\'s round');
      assert.equal(res.result.isError, false, `the repeat must succeed: ${res.result.content[0].text}`);
      assert.equal(res.result.board, boardId);
      assert.equal(res.result.status, 'submitted', 'the answer reaches the call that repeated the post');
    } finally {
      repeatClient.close();
      proxy.close();
    }
  });

  const repeatSession = { pid: process.pid, procStart: '2026-01-01T00:00:00Z' };
  const postFirst = async body => {
    const res = await fetch(`${base}/api/board`, { method: 'POST', headers: writeHeaders(SECRET), body: JSON.stringify(body) });
    assert.equal(res.status, 200, `the post must land: ${await res.clone().text()}`);
    return res.json();
  };
  const repeatBody = (title, extra = {}) => ({
    title, blocks: [QUESTION], wait: false, cwd: repoRoot, requestId: `repeat-${title}`, session: repeatSession, ...extra,
  });

  await check('repeat: a first post naming its thread and no folder, repeated while its round is open, gets the first post\'s board in the thread\'s folder', async () => {
    const seed = await postFirst(repeatBody('Repeat thread seed'));
    const knownIds = listBoardIds(home);
    const body = repeatBody('Repeat in thread', { thread: seed.thread, cwd: null });
    const first = await postFirst(body);
    const again = await postFirst(body);
    assert.equal(JSON.parse(readFileSync(path.join(home, 'boards', `${first.boardId}.json`), 'utf8')).cwd, repoRoot, 'setup: the board takes the thread\'s folder');
    assert.equal(again.boardId, first.boardId);
    assert.equal(again.deduped, true);
    assert.deepEqual([...listBoardIds(home)].filter(id => !knownIds.has(id)), [first.boardId]);
  });

  const cwdDir = tempHome('repeat-drift');
  const stagePath = path.join(cwdDir, 'stage.html');
  for (const [name, body, between] of [
    ['its round is no longer open', repeatBody('Repeat after send'), async first => {
      const stored = JSON.parse(readFileSync(path.join(home, 'boards', `${first.boardId}.json`), 'utf8'));
      await submitBoard(base, first.boardId, { answers: [{ id: stored.blocks[0].id, status: 'answered', choice: 'Yes', note: '' }] });
    }],
    ['its wait has lapsed', repeatBody('Repeat after lapse'), async first => {
      const file = path.join(home, 'boards', `${first.boardId}.json`);
      const stored = JSON.parse(readFileSync(file, 'utf8'));
      stored.rounds[0].awaitDeadline = new Date(Date.now() - 1000).toISOString();
      writeFileSync(file, JSON.stringify(stored));
    }],
    ['its resolved content changed', repeatBody('Repeat after regenerate', {
      cwd: cwdDir, blocks: [{ kind: 'html', source: { path: 'stage.html' } }, QUESTION],
    }), async () => {
      writeFileSync(stagePath, '<!doctype html><html><body><h1>V2</h1></body></html>', 'utf8');
    }],
    ['the post carries no session id', { ...repeatBody('Repeat without session'), session: undefined }, async () => {}],
    ['the post declares a new conversation (fresh)', repeatBody('Repeat fresh', { fresh: true }), async () => {}],
  ]) await check(`repeat: a first post repeated when ${name} makes a board of its own`, async () => {
    writeFileSync(stagePath, '<!doctype html><html><body><h1>V1</h1></body></html>', 'utf8');
    const knownIds = listBoardIds(home);
    const first = await postFirst(body);
    await between(first);
    const again = await postFirst(body);
    assert.notEqual(again.boardId, first.boardId, 'a board of its own');
    assert.notEqual(again.deduped, true);
    assert.deepEqual([...listBoardIds(home)].filter(id => !knownIds.has(id)).sort(), [first.boardId, again.boardId].sort());
  });

  await check('repeat: a first post repeated naming another mission than the first board\'s makes a board of its own', async () => {
    for (const key of ['REPEAT_MISSION_A', 'REPEAT_MISSION_B']) {
      const made = await fetch(`${base}/api/mission/${key}`, { method: 'POST', headers: writeHeaders(SECRET), body: JSON.stringify({ title: key }) });
      assert.equal(made.status, 200, `setup: mission ${key} is stored: ${await made.text()}`);
    }
    const knownIds = listBoardIds(home);
    const first = await postFirst(repeatBody('Repeat other mission', { mission: 'REPEAT_MISSION_A' }));
    const again = await postFirst(repeatBody('Repeat other mission', { mission: 'REPEAT_MISSION_B' }));
    assert.notEqual(again.boardId, first.boardId, 'a board of its own');
    assert.notEqual(again.deduped, true);
    assert.deepEqual([...listBoardIds(home)].filter(id => !knownIds.has(id)).sort(), [first.boardId, again.boardId].sort());
    const missionOf = id => JSON.parse(readFileSync(path.join(home, 'boards', `${id}.json`), 'utf8')).mission;
    assert.equal(missionOf(first.boardId), 'REPEAT_MISSION_A');
    assert.equal(missionOf(again.boardId), 'REPEAT_MISSION_B');
  });

  await check('repeat: the shim\'s timeout message for a first post that declared a new conversation says a board may already exist and where to find it', async () => {
    const slow = await startSlowCreateDaemon({ delayMs: 3000, boardId: 'slow-fresh-1' });
    const freshClient = spawnShim({
      ...baseEnv,
      CLAUDE_BOARD_PORT: String(slow.port),
      CLAUDE_BOARD_CREATE_TIMEOUT_MS: '300',
      CLAUDE_BOARD_POST_TIMEOUT_MS: '5000',
    });
    try {
      const res = await withTimeout(freshClient.request('tools/call', {
        name: 'ask', arguments: { title: 'Fresh lost', blocks: [NOTE], fresh: true },
      }), 8000, 'timed out after 8000ms: the ask must fail on the post\'s own timeout');
      assert.equal(res.result.isError, true);
      const text = res.result.content[0].text;
      assert.match(text, /a board may already exist/);
      assert.match(text, /calling ask again may make a second board and tab/, 'may: the daemon still lands a bound session\'s fresh post on its mission\'s board');
      assert.ok(text.includes(`board index at http://127.0.0.1:${slow.port}/`), `names the board index: ${text}`);
      assert.doesNotMatch(text, /Call ask again with the same arguments/, 'not told to call again: the daemon will not join this repeat');
    } finally {
      freshClient.close();
      slow.close();
    }
  });

  const emptyPath = tempHome('no-ps');
  const stillRunning = { CLAUDE_BOARD_POST_TIMEOUT_MS: '200', CLAUDE_BOARD_CREATE_TIMEOUT_MS: '9000' };
  const connectionLost = { CLAUDE_BOARD_CREATE_TIMEOUT_MS: '300', CLAUDE_BOARD_POST_TIMEOUT_MS: '5000' };
  const oneShotText = port => 'This poster runs once per post, so posting again is a new process the daemon cannot match ' +
    `to this one: if this post landed, or still lands, posting again makes a second board and tab. Look for it first on the board index at http://127.0.0.1:${port}/`;
  for (const [name, env, extra, callAgain, says] of [
    ['a one-shot poster (CLAUDE_BOARD_ONE_SHOT=1) whose post is still running gets the look-first message',
      { ...stillRunning, CLAUDE_BOARD_ONE_SHOT: '1' }, {}, false, port => [oneShotText(port), 'STILL RUNNING']],
    ['a one-shot poster (CLAUDE_BOARD_ONE_SHOT=1) whose connection was lost gets the look-first message',
      { ...connectionLost, CLAUDE_BOARD_ONE_SHOT: '1' }, {}, false, port => [oneShotText(port)]],
    ['a still-running post naming its session and no new conversation is told to call again, which waits it out',
      stillRunning, {}, true, () => ['Call ask again with the same arguments: it waits that post out and pushes this round into whatever board it made.']],
    ['a still-running post starting a new conversation says a call waits it out while it runs and may make a second board once it has ended',
      stillRunning, { fresh: true }, false, port => ['Calling ask again with the same arguments while it runs waits it out and pushes this round into the board it made; once it has ended, a call may make a second board and tab: Look for it first on the board index at ' + `http://127.0.0.1:${port}/`]],
    ['a lost post naming no session, its parent\'s start unreadable with no ps on PATH, says a call makes a second board if it landed',
      { ...connectionLost, PATH: emptyPath }, {}, false, port => ['it named no session, so the daemon cannot match a repeat of it to this one: if it landed, calling ask again makes a second board and tab. Look for it first on the board index at ' + `http://127.0.0.1:${port}/`]],
  ]) await check(`repeat: ${name}`, async () => {
    const slow = await startSlowCreateDaemon({ delayMs: 3000, boardId: 'slow-msg-1' });
    const shim = spawnShim({ ...baseEnv, CLAUDE_BOARD_PORT: String(slow.port), ...env });
    try {
      const res = await withTimeout(shim.request('tools/call', {
        name: 'ask', arguments: { title: 'Lost first post', blocks: [NOTE], ...extra },
      }), 8000, 'timed out after 8000ms: the ask must fail on its own timeout');
      assert.equal(res.result.isError, true);
      const text = res.result.content[0].text;
      for (const part of says(slow.port)) assert.ok(text.includes(part), `says ${JSON.stringify(part)}: ${text}`);
      assert.equal(/Call ask again with the same arguments/.test(text), callAgain, callAgain ? 'told to call again' : 'not told to call again: the daemon will not join this repeat');
    } finally {
      shim.close();
      slow.close();
    }
  });

  // --- a stringized boolean is refused, never read as truthy -----------------
  // `wait` and `fresh` are booleans in the schema, but nothing enforces a caller's types
  // and a model that emits the string 'false' reads as TRUE to a bare truthiness test. On
  // `fresh` that abandons every round still open on the live board: the reviewer's
  // question closed under them, mid-answer, and a second board minted in its place.

  await check('a stringized fresh:\'false\' / wait:\'true\' is refused, not read as true', async () => {
    const knownIds = listBoardIds(home);
    const stringClient = spawnShim(baseEnv);
    const readBoardFile = id => JSON.parse(readFileSync(path.join(home, 'boards', `${id}.json`), 'utf8'));
    try {
      const live = stringClient.request('tools/call', {
        name: 'ask', arguments: { title: 'Live board', blocks: [QUESTION] }, _meta: { progressToken: 'string-live' },
      });
      const boardId = await waitForNewBoardFile(home, knownIds);
      await sleep(150); // the board is fully written before anything is compared against it
      const before = readBoardFile(boardId);

      const refused = await withTimeout(stringClient.request('tools/call', {
        // Content only, so that a shim which reads the string as TRUE gets all the way to
        // a posted round and fails the assertions below on what it DID, rather than
        // blocking on a board it should never have minted and failing on a deadline.
        name: 'ask', arguments: { title: 'Stringized flag', blocks: [NOTE], fresh: 'false' },
      }), 8000, 'timed out after 8000ms: a refused ask must return at once');
      assert.equal(refused.result.isError, true, 'a string is not a boolean: refuse it');
      assert.match(refused.result.content[0].text, /"fresh"/, 'name the argument that is wrong');
      assert.match(refused.result.content[0].text, /boolean/i, 'and what it should have been');

      // The same rule on the same trust boundary for `wait`, which the acceptance names
      // beside `fresh`: a string there blocks a round that has nothing to wait for.
      const refusedWait = await withTimeout(stringClient.request('tools/call', {
        name: 'ask', arguments: { title: 'Stringized wait', blocks: [NOTE], wait: 'true' },
      }), 8000, 'timed out after 8000ms: a refused ask must return at once');
      assert.equal(refusedWait.result.isError, true, 'a string is not a boolean here either');
      assert.match(refusedWait.result.content[0].text, /"wait"/, 'name the argument that is wrong');

      assert.deepEqual(
        [...listBoardIds(home)].filter(id => !knownIds.has(id)), [boardId],
        'a refused ask must not mint a board'
      );
      const stored = readBoardFile(boardId);
      assert.equal(stored.rounds[0].status, 'open', 'and must not close the round the reviewer is looking at');
      assert.equal(stored.rounds.length, before.rounds.length, 'nor add a round');
      assert.equal(stored.blocks.length, before.blocks.length, 'nor append its blocks to the round the reviewer is reading');

      // The proof the live call was never abandoned: it is still waiting, and the
      // reviewer's answer still reaches it.
      await submitBoard(base, boardId, { answers: [{ id: 'q1', status: 'answered', choice: 'Yes', note: 'still mine' }] });
      const liveRes = await withTimeout(live, 8000, 'timed out after 8000ms: the live call must still be waiting for its reviewer');
      assert.equal(liveRes.result.status, 'submitted', 'the round a string flag would have abandoned still answers its own call');
      assert.equal(liveRes.result.answers[0].note, 'still mine');
    } finally {
      stringClient.close();
    }
  });

  // --- a board abandoned under a blocked ask ends AS abandoned ---------------
  // The daemon answers a blocked /wait at once when the board is abandoned under it, with
  // its own terminal status. With no branch for it the shim fell through to "Board
  // submitted." and read a round of synthesised `unanswered` back as the reviewer's
  // decisions: honest data under false prose, and the prose is the half the agent reads.

  await check('a board abandoned under a blocked ask returns as abandoned, not as a submit', async () => {
    const knownIds = listBoardIds(home);
    const abandonClient = spawnShim(baseEnv);
    try {
      const call = abandonClient.request('tools/call', {
        name: 'ask',
        arguments: { title: 'Abandoned under the call', blocks: [QUESTION] },
        _meta: { progressToken: 'tok-abandon' },
      });
      const boardId = await waitForNewBoardFile(home, knownIds);
      await sleep(250); // the wait GET is established and held open

      const abandoned = await fetch(`${base}/api/board/${boardId}/abandon`, { method: 'POST', headers: writeHeaders(SECRET) });
      assert.equal(abandoned.status, 200, `the abandon must land (got ${abandoned.status})`);

      const done = await withTimeout(call, 8000, 'timed out after 8000ms: an abandoned board must release the blocked ask promptly');
      const result = done.result;
      assert.equal(result.isError, false, 'an abandoned board is an outcome, not a failure');
      assert.equal(result.status, 'abandoned', 'the status the daemon sent must survive to the agent');
      const text = result.content[0].text;
      assert.match(text, /abandoned/i, 'the text the agent actually reads must name what happened');
      assert.doesNotMatch(text, /submitted/i, 'nobody submitted anything: that word here reports a decision that was never made');
      assert.doesNotMatch(text, /no response needed/i, 'a round closed under the caller is not a round with nothing to answer');
      assert.doesNotMatch(text, /reopen it/i, 'and it never reopens, so the timeout advice would send the agent nowhere');
    } finally {
      abandonClient.close();
    }
  });

  // --- and a status this shim has never heard of is named, not dressed up -----
  // `abandoned` arrived as a daemon-side addition to a shim that had no branch for it, and
  // fell through to "Board submitted." with a round of synthesised `unanswered` reported
  // as the reviewer's decisions. Fixing that one status leaves the next one to repeat it,
  // so the fall-through itself is the defect: the submitted prose belongs to `submitted`.

  await check('a packet status this shim does not know is reported by name, not as a submit', async () => {
    const unknown = await startHostileDaemon({ boardId: 'b_unknown_status', url: `${base}/b/b_unknown_status`, waitStatus: 'quantum' });
    const unknownClient = spawnShim({ ...baseEnv, CLAUDE_BOARD_PORT: String(unknown.port) });
    try {
      const res = await withTimeout(unknownClient.request('tools/call', {
        name: 'ask', arguments: { title: 'Unknown status', blocks: [QUESTION] },
      }), 8000, 'timed out after 8000ms: an unknown status must still end the call');
      const text = res.result.content[0].text;
      assert.equal(res.result.status, 'quantum', 'the packet is relayed as it arrived: the data was never the problem');
      assert.match(text, /quantum/, 'the prose has to name the status it could not interpret');
      assert.doesNotMatch(text, /^Board submitted\./, 'an unrecognised ending is not a submit');
      assert.match(text, /not a decision|do not read/i, 'and the answers below it must be disowned, not presented as the reviewer\'s');
    } finally {
      unknownClient.close();
      unknown.close();
    }
  });

  // --- session continuity: the second ask pushes ROUND 2 into the same board -

  await check('a second ask on the same connection pushes round 2 into the same board', async () => {
    const knownIds = listBoardIds(home);
    const seqClient = spawnShim(baseEnv);
    try {
      const first = seqClient.request('tools/call', {
        name: 'ask', arguments: { title: 'Round one', blocks: [QUESTION] },
      });
      const boardId = await waitForNewBoardFile(home, knownIds);
      await submitBoard(base, boardId, { answers: [{ id: 'q1', status: 'answered', choice: 'Yes', note: '' }] });
      const firstRes = await withTimeout(first, 8000, 'timed out after 8000ms: first ask must return');
      assert.equal(firstRes.result.round, 1);

      const afterFirst = listBoardIds(home);
      const second = seqClient.request('tools/call', {
        name: 'ask', arguments: { title: 'Round two', blocks: [QUESTION] },
      });
      await sleep(400);
      assert.deepEqual(
        [...listBoardIds(home)].filter(id => !afterFirst.has(id)), [],
        'a later ask must push a round into the live board, never mint a second one'
      );

      await submitBoard(base, boardId, { answers: [{ id: 'q2', status: 'answered', choice: 'No', note: 'round two' }] });
      const secondRes = await withTimeout(second, 8000, 'timed out after 8000ms: second ask must return');
      assert.equal(secondRes.result.board, boardId, 'the same thread, by board id');
      assert.equal(secondRes.result.round, 2, 'the second ask must be round 2');
      assert.equal(secondRes.result.thread, firstRes.result.thread, 'one thread per shim process');
    } finally {
      seqClient.close();
    }
  });

  // --- a daemon 4xx is a rejection, not a dead service ----------------------

  await check('a daemon refusal reports the reason without a revive command', async () => {
    const before = countBoardFiles(home);
    const badClient = spawnShim(baseEnv);
    try {
      const res = await withTimeout(badClient.request('tools/call', {
        name: 'ask',
        arguments: { title: 'Typo check', blocks: [{ kind: 'markdwon', text: '# oops' }] },
      }), 8000, 'timed out after 8000ms: a rejected board must return promptly');
      const result = res.result;
      assert.equal(result.isError, true);
      assert.match(result.content[0].text, /rejected/i, 'the daemon answered: say so');
      assert.match(result.content[0].text, /markdwon/, 'relay the daemon\'s own reason verbatim');
      assert.doesNotMatch(
        result.content[0].text, /launchctl kickstart/,
        'a healthy daemon that refused a bad board must not be reported as needing a restart'
      );
      assert.doesNotMatch(result.content[0].text, /not reachable/i);
      assert.equal(countBoardFiles(home), before, 'a rejected board writes nothing');
    } finally {
      badClient.close();
    }
  });

  // --- the wait reattaches across a real daemon restart ---------------------
  // A restart is routine: KeepAlive restarts on crash, ./install.sh boots the job out
  // and back in to take an update, and the revive command in every unreachable message
  // is a kickstart. The board stays open on disk
  // throughout, so the wait must reattach by board id rather than report a failure
  // and strand whatever the reviewer submits next.

  await check('the blocking wait reattaches after the daemon restarts underneath it', async () => {
    const dhome = tempHome('restart');
    const dport = await freePort();
    let daemon = await startDaemonProcess(dport, dhome);
    const dbase = `http://127.0.0.1:${dport}`;
    const restartClient = spawnShim({
      ...baseEnv,
      CLAUDE_BOARD_HOME: dhome,
      CLAUDE_BOARD_PORT: String(dport),
      CLAUDE_BOARD_RETRY_MS: '50',
      CLAUDE_BOARD_RETRY_MAX_MS: '200',
    });
    try {
      const call = restartClient.request('tools/call', {
        name: 'ask',
        arguments: { title: 'Restart check', blocks: [QUESTION] },
        _meta: { progressToken: 'tok-restart' },
      });
      const boardId = await waitForNewBoardFile(dhome, new Set());
      await sleep(250); // the wait GET is established and held open

      const ended = await terminateDaemon(daemon, 6000);
      assert.ok(ended, 'the daemon must exit on SIGTERM even with a wait held open');
      daemon = await startDaemonProcess(dport, dhome);

      // The reviewer submits after the restart, on a board that never stopped
      // being open. The call must still return the packet, normally.
      await submitBoard(dbase, boardId, { answers: [{ id: 'q1', status: 'answered', choice: 'Yes', note: 'after restart' }] }, dhome);

      const res = await withTimeout(call, 20000, 'timed out after 20000ms: the reattached wait must return the packet');
      const result = res.result;
      assert.equal(result.isError, false, `a restart must not surface as a failure: ${result.content[0].text}`);
      assert.equal(result.status, 'submitted', 'the wait must resolve normally after reattaching');
      assert.equal(result.board, boardId);
      assert.equal(result.answers[0].note, 'after restart');
      assert.match(restartClient.stderr, /reattach/i, 'the reattach must be logged to stderr, not silent');
    } finally {
      restartClient.close();
      try { daemon.kill('SIGKILL'); } catch { /* already gone */ }
    }
  });

  // --- the daemon exits promptly on SIGTERM with an SSE stream open ---------
  // server.close() waits for open connections and an SSE stream never ends, so
  // without an explicit teardown launchd SIGKILLs after ExitTimeOut (~20s), which
  // is ~20s of total outage on every restart -- including a reload-on-change exit,
  // which sends itself a normal shutdown, not a signal -- and an unclean kill that
  // can land mid-write.

  await check('the daemon exits on SIGTERM while a board tab holds an SSE stream open', async () => {
    const dhome = tempHome('shutdown');
    const dport = await freePort();
    const daemon = await startDaemonProcess(dport, dhome);
    let stream;
    try {
      const posted = await fetch(`http://127.0.0.1:${dport}/api/board`, {
        method: 'POST',
        headers: writeHeaders(SECRET),
        body: JSON.stringify({ title: 'Shutdown check', blocks: [QUESTION] }),
      }).then(r => r.json());

      stream = await openSseStream(dport, posted.boardId); // exactly what an open tab holds

      const ended = await terminateDaemon(daemon, 8000);
      assert.ok(ended, 'the daemon must not have to be SIGKILLed: an open SSE stream never ends on its own');
      assert.ok(ended.elapsed < 5000, `shutdown must be prompt, took ${ended.elapsed}ms`);
      assert.equal(ended.signal, null, `the daemon must exit on its own, not by signal (got ${ended.signal})`);
      assert.equal(ended.code, 0, 'a clean exit code');
    } finally {
      try { stream?.req.destroy(); } catch { /* already gone */ }
      try { daemon.kill('SIGKILL'); } catch { /* already gone */ }
    }
  });

  // --- a later round never opens a tab, connected or not (ADR 55) -----------
  // The forced reopen is deleted: the daemon announces a stranded round on its own
  // now (test/check-stranded.mjs), so the shim's only remaining tab-opening occasion
  // is a thread's first board (covered elsewhere in this file, e.g. "CLAUDE_BOARD_OPEN_CMD
  // alone satisfies..." above). This proves the negative even with no client connected
  // to the board at all -- the one case the old reopen would have fired on.

  await check('a later round never opens a tab, even with no client connected to the board', async () => {
    const dir = tempHome('no-reopen');
    const recorder = makeOpenRecorder(dir);
    const knownIds = listBoardIds(home);
    const openClient = spawnShim({
      ...baseEnv,
      CLAUDE_BOARD_NO_OPEN: undefined, // let it "open" for real, into the recorder
      CLAUDE_BOARD_OPEN_CMD: recorder.script,
      CLAUDE_BOARD_OPEN_LOG: recorder.log,
    });
    try {
      const first = openClient.request('tools/call', {
        name: 'ask', arguments: { title: 'Round 1', blocks: [QUESTION] },
      });
      const boardId = await waitForNewBoardFile(home, knownIds);
      assert.equal((await recorder.waitForOpens(1, 10_000)).length, 1, 'the first board always opens the tab');
      await submitBoard(base, boardId, { answers: [{ id: 'q1', status: 'answered', choice: 'Yes', note: '' }] });
      await withTimeout(first, 8000, 'timed out after 8000ms: round 1 must return');

      // No client has ever connected to this board -- the old reopen's clearest
      // trigger case -- and round 2 must still not open a second tab.
      const second = openClient.request('tools/call', {
        name: 'ask', arguments: { title: 'Round 2', blocks: [QUESTION] },
      });
      await sleep(500);
      assert.equal(recorder.opened().length, 1, 'a later round must never open a tab, connected or not');
      await submitBoard(base, boardId, { answers: [{ id: 'q2', status: 'answered', choice: 'Yes', note: '' }] });
      await withTimeout(second, 8000, 'timed out after 8000ms: round 2 must return');
    } finally {
      openClient.close();
    }
  });

  // --- a fresh board defers to an open tab (ADR 91) ------------------------
  // Two halves of one claim, and the first is the second's control: the same call, the
  // same recorded opener, differing only in whether a real event stream stands open
  // somewhere on the daemon. Suppression is the DAEMON's decision (it is the only process
  // that can see every board on the machine), so the only faithful stand-in for "a
  // reviewer already has a board open" is a real `/api/board/:id/events` subscription --
  // what an open tab holds -- and not a flag this check sets for itself.
  //
  // Each half gets its own in-process daemon, on its own home and port. The shared one
  // above serves a dozen later checks that expect a tab to open, and a Watcher standing on
  // it would silently suppress every one of them.

  await check('a fresh board with no board tab connected anywhere opens its tab, exactly as before', async () => {
    const dhome = tempHome('open-unwatched');
    const local = await startServer({ home: dhome, port: 0 });
    const recorder = makeOpenRecorder(dhome);
    const client = spawnShim({
      ...baseEnv,
      CLAUDE_BOARD_HOME: dhome,
      CLAUDE_BOARD_PORT: String(local.port),
      CLAUDE_BOARD_NO_OPEN: undefined, // let it "open" for real, into the recorder
      CLAUDE_BOARD_OPEN_CMD: recorder.script,
      CLAUDE_BOARD_OPEN_LOG: recorder.log,
    });
    try {
      // Content-only, so `ask` returns the instant the post lands (QUIRKS.md: a fixture
      // with no question block never reaches /wait) -- what is being counted here is tabs,
      // not packets.
      await withTimeout(client.request('tools/call', {
        name: 'ask', arguments: { title: 'Fresh and unwatched', blocks: [{ kind: 'markdown', text: 'nothing asked' }] },
      }), 10_000, 'timed out after 10000ms: the ask must return');
      assert.equal((await recorder.waitForOpens(1, 10_000)).length, 1,
        'nothing is watching any board on this daemon, so the first board opens its tab as it always has');
      await sleep(300);
      assert.equal(recorder.opened().length, 1, 'and exactly one tab, not two');
    } finally {
      client.close();
      stopLocalServer(local.server);
    }
  });

  await check('a fresh board opens no tab while ANOTHER board on the same daemon has a Watcher', async () => {
    const dhome = tempHome('open-watched');
    const local = await startServer({ home: dhome, port: 0 });
    const recorder = makeOpenRecorder(dhome);
    // Somebody else's board, in somebody else's thread, with a real stream on it. Posted
    // straight over HTTP rather than through a second shim: what suppresses is the
    // Watcher, and this board only has to be something for one to be watching.
    const watched = await fetch(`http://127.0.0.1:${local.port}/api/board`, {
      method: 'POST',
      headers: writeHeaders(SECRET),
      body: JSON.stringify({ title: 'Already open', blocks: [QUESTION] }),
    }).then(r => r.json());
    const tab = await openSseStream(local.port, watched.boardId);
    const client = spawnShim({
      ...baseEnv,
      CLAUDE_BOARD_HOME: dhome,
      CLAUDE_BOARD_PORT: String(local.port),
      CLAUDE_BOARD_NO_OPEN: undefined,
      CLAUDE_BOARD_OPEN_CMD: recorder.script,
      CLAUDE_BOARD_OPEN_LOG: recorder.log,
    });
    try {
      const res = await withTimeout(client.request('tools/call', {
        name: 'ask', arguments: { title: 'Fresh but deferring', blocks: [{ kind: 'markdown', text: 'nothing asked' }] },
      }), 10_000, 'timed out after 10000ms: the ask must return');
      assert.equal(res.result.isError, false, 'suppressing the tab must not turn the call into a failure');
      // The opener is spawned detached and this check never learns whether a browser
      // appeared, so "no tab" can only be counted after giving one time to be recorded.
      await sleep(500);
      assert.deepEqual(recorder.opened(), [],
        'any board, any project, focused or not: a tab standing anywhere is what this board defers to');
    } finally {
      client.close();
      tab.req.destroy();
      stopLocalServer(local.server);
    }
  });

  await check('a fresh board opens no tab despite the round-banner switch being off', async () => {
    const dhome = tempHome('open-banners-off');
    // The reviewer's own switch (the index settings panel) silences ordinary round
    // Banners; it does not un-suppress the open. The Banner suppression owes ignores the
    // switch (src/stranded.mjs), so the shim holding the tab back here can never leave
    // the board unannounced -- and the reviewer who switched Banners off does not buy
    // back the focus theft ADR.md entry 91 removes.
    writeFileSync(path.join(dhome, 'pomodoro.json'), JSON.stringify({ settings: { notifyRounds: false } }));
    const local = await startServer({ home: dhome, port: 0 });
    const recorder = makeOpenRecorder(dhome);
    const watched = await fetch(`http://127.0.0.1:${local.port}/api/board`, {
      method: 'POST',
      headers: writeHeaders(SECRET),
      body: JSON.stringify({ title: 'Already open', blocks: [QUESTION] }),
    }).then(r => r.json());
    const tab = await openSseStream(local.port, watched.boardId);
    const client = spawnShim({
      ...baseEnv,
      CLAUDE_BOARD_HOME: dhome,
      CLAUDE_BOARD_PORT: String(local.port),
      CLAUDE_BOARD_NO_OPEN: undefined,
      CLAUDE_BOARD_OPEN_CMD: recorder.script,
      CLAUDE_BOARD_OPEN_LOG: recorder.log,
    });
    try {
      await withTimeout(client.request('tools/call', {
        name: 'ask', arguments: { title: 'Fresh, banners off', blocks: [{ kind: 'markdown', text: 'nothing asked' }] },
      }), 10_000, 'timed out after 10000ms: the ask must return');
      await sleep(500);
      assert.equal(recorder.opened().length, 0,
        'the Watcher suppresses the open with or without the Banner switch');
    } finally {
      client.close();
      tab.req.destroy();
      stopLocalServer(local.server);
    }
  });

  // --- comments survive on both channels, and formatAnchor names the element -----
  //
  // A client is free to keep only `content`, `isError` and `structuredContent` and drop
  // unrecognised top-level keys, so the packet rides structuredContent whole, and the text
  // summary alone has to name each comment's block, its anchor and its words: a text that
  // said "2 comment(s)." would convey nothing, silently, though commands/grill.md tells the
  // agent to address comments as their own input.
  //
  // src/render.mjs's anchorTag prefers a dom/mermaid anchor's hint over its bare
  // ref; formatAnchor used to agree for `dom` but not `mermaid` (it rendered
  // `mermaid:${ref}` unconditionally), so the ONE channel guaranteed to survive
  // the MCP client (this file's own doc comment on packetResult) told the agent
  // "mermaid:B" instead of "End" for a diagram comment. Comments are
  // posted straight through submitBoard with hand-built anchors -- each one a
  // shape `applySubmit`'s own `sanitizeAnchor` accepts as-is (nothing
  // else is accepted) -- so
  // every kind, hint-present/absent and resolved/lost combination is exercised
  // directly, without depending on the click-to-anchor client wiring covered
  // elsewhere.
  await check('comments reach the agent through structuredContent and the text, which names each commented block and formats every anchor kind, hint or no hint, resolved or lost', async () => {
    const knownIds = listBoardIds(home);
    const anchorClient = spawnShim(baseEnv);
    try {
      const call = anchorClient.request('tools/call', {
        name: 'ask',
        arguments: {
          title: 'formatAnchor check',
          blocks: [
            { kind: 'markdown', text: '# Notes\n\nsome context' }, // renders, but is not commentable (ADR.md entry 28)
            QUESTION,
            { kind: 'html', html: '<div class="mock"><button>Send</button></div><h2>Sign</h2>' },
            { kind: 'mermaid', text: 'flowchart LR\n  A[Start] --> B[End]' },
          ],
        },
      });
      const boardId = await waitForNewBoardFile(home, knownIds);
      await submitBoard(base, boardId, {
        answers: [{ id: 'q1', status: 'answered', choice: 'Yes', note: '' }],
        comments: [
          // block: no ref/hint at all.
          { blockId: 'q1', anchor: { kind: 'block' }, text: 'whole-block comment' },
          // dom: ref + hint, resolves against the html block's live markup.
          { blockId: 'h1', anchor: { kind: 'dom', ref: '1.1', hint: 'Send' }, text: 'dom comment with hint' },
          // dom: ref only, no hint — degrades to the bare ref either way.
          { blockId: 'h1', anchor: { kind: 'dom', ref: '1.1' }, text: 'dom comment without hint' },
          // mermaid: ref + hint — this is the one that regressed.
          { blockId: 'm1', anchor: { kind: 'mermaid', ref: 'B', hint: 'End' }, text: 'mermaid comment with hint' },
          // mermaid: ref only (the older shape, no hint/domRef minted) — must
          // degrade to the bare ref, not crash on the missing field.
          { blockId: 'm1', anchor: { kind: 'mermaid', ref: 'B' }, text: 'mermaid comment without hint' },
          // dom, lost: a ref that resolves against nothing in the html block.
          { blockId: 'h1', anchor: { kind: 'dom', ref: '9.9', hint: 'Never there' }, text: 'lost dom comment' },
          // dom, its hint naming its section: the packet's short name stands in for the hint.
          { blockId: 'h1', anchor: { kind: 'dom', ref: '2', hint: 'Sign in Sign' }, text: 'comment on a heading' },
        ],
      });

      const res = await withTimeout(call, 8000, 'timed out after 8000ms: the formatAnchor board must return');
      const result = res.result;
      assert.ok(result.structuredContent, 'the packet must also be nested under structuredContent');
      assert.equal(result.structuredContent.board, boardId);
      assert.equal(result.structuredContent.comments.length, 7);
      assert.equal(result.structuredContent.comments[0].blockId, 'q1');
      assert.equal(result.structuredContent.comments[0].text, 'whole-block comment');

      const text = result.content[0].text;
      for (const id of ['q1', 'h1', 'm1']) {
        assert.match(text, new RegExp(`\\b${id}\\b`), `the text must name the commented block ${id}`);
      }

      assert.match(text, /whole-block comment/);
      assert.match(text, /\bblock\b.*whole-block comment/, 'kind "block" must format as "whole block"');

      assert.match(text, /dom:1\.1 \("Send"\).*dom comment with hint/, 'dom prefers the hint alongside its ref');
      assert.match(text, /dom:1\.1(?! \(").*dom comment without hint/, 'dom with no hint degrades to the bare ref');

      assert.match(text, /dom:2 \("Sign"\).*comment on a heading/, 'the part\'s short name is what the session reads');

      assert.match(text, /mermaid:B \("End"\).*mermaid comment with hint/, 'mermaid must prefer the hint, like the dom case and like anchorTag in src/render.mjs');
      assert.match(text, /mermaid:B(?! \(").*mermaid comment without hint/, 'a pre-ticket-05 mermaid anchor with no hint must degrade to the bare ref, not drop the line or throw');

      assert.match(text, /dom:9\.9 \("Never there"\).*lost dom comment/, 'a lost anchor still names what it lost via formatAnchor');
      assert.match(text, /lost dom comment.*\[anchor no longer resolves\]|\[anchor no longer resolves\].*lost dom comment/s, 'a lost anchor is flagged as unresolved');
    } finally {
      anchorClient.close();
    }
  });

  // --- a cancelled call stops waiting, polling and notifying ----------------

  await check('notifications/cancelled stops the wait, the progress and the response', async () => {
    const knownIds = listBoardIds(home);
    const cancelClient = spawnShim(baseEnv);
    try {
      const { id, promise } = cancelClient.requestWithId('tools/call', {
        name: 'ask',
        arguments: { title: 'Cancel check', blocks: [QUESTION] },
        _meta: { progressToken: 'tok-cancel' },
      });
      promise.catch(() => { /* a cancelled call is never answered; nothing awaits this */ });

      await waitForNewBoardFile(home, knownIds);
      await waitForProgress(cancelClient, 'tok-cancel', 2);

      cancelClient.notify('notifications/cancelled', { requestId: id, reason: 'user pressed escape' });
      await sleep(300);
      const atCancel = progressCount(cancelClient, 'tok-cancel');
      await sleep(500); // several more cadences at CLAUDE_BOARD_PROGRESS_MS=80

      assert.equal(
        progressCount(cancelClient, 'tok-cancel'), atCancel,
        'progress notifications must stop when the call is cancelled, not run for the full wall clock'
      );
      assert.equal(cancelClient.answered(id), false, 'MCP: a cancelled request gets no response');
      assert.match(cancelClient.stderr, /cancel/i, 'the cancellation must be acted on, not silently ignored');

      // The shim itself is unharmed and still serving.
      const ping = await withTimeout(cancelClient.request('ping', {}), 3000, 'timed out after 3000ms: the shim must survive a cancellation');
      assert.ok(ping.result, 'the shim must still answer after a cancelled call');
    } finally {
      cancelClient.close();
    }
  });

  // --- the tab lands already authorized ------------------------------------
  // Reads are gated, so the URL the shim hands `open` cannot be the
  // board URL: a browser with no cookie would land on the refusal page instead of the
  // board. The shim is the only participant holding the secret, so it is the one that
  // asks for the handoff.

  await check('the first board opens on a one-time handoff minted for this call\'s board', async () => {
    const dir = tempHome('handoff');
    const recorder = makeOpenRecorder(dir);
    const knownIds = listBoardIds(home);
    const client = spawnShim({
      ...baseEnv,
      CLAUDE_BOARD_NO_OPEN: undefined,
      CLAUDE_BOARD_OPEN_CMD: recorder.script,
      CLAUDE_BOARD_OPEN_LOG: recorder.log,
    });
    try {
      const call = client.request('tools/call', {
        name: 'ask', arguments: { title: 'Handoff open', blocks: [QUESTION] },
      });
      const boardId = await waitForNewBoardFile(home, knownIds);
      // A longer budget than the 3s default: opening a tab now costs one extra
      // round-trip (the handoff mint) on a single-threaded daemon that, by this point in
      // the file, is also servicing several held-open /wait polls.
      const opened = await recorder.waitForOpens(1, 10_000);
      assert.equal(opened.length, 1, 'the first board opens exactly one tab');
      assert.match(opened[0], new RegExp(`^${base}/auth/[0-9a-f]{64}$`), 'and it opens on a handoff, not on the board URL');

      // Follow it exactly as the browser does: one GET, no redirect following. What the
      // redemption hands the browser (the cookie, single use) is the daemon's, and
      // test/check-http.mjs's handoff check owns it; the shim's part is asking for THIS board.
      const landed = await rawGet(opened[0]);
      assert.equal(landed.status, 302, 'the handoff redirects rather than rendering');
      assert.equal(landed.headers.location, `/b/${boardId}`, 'onto this call\'s board, at a URL carrying no credential');

      await submitBoard(base, boardId, { answers: [{ id: 'q1', status: 'answered', choice: 'Yes', note: '' }] });
      await withTimeout(call, 8000, 'timed out after 8000ms: the ask must return');
    } finally {
      client.close();
    }
  });

  await check('a daemon that will not mint a handoff makes the shim name the recovery command rather than open a tab that fails silently', async () => {
    // Degrading honestly: the tab still opens (a browser authorized on some earlier day
    // holds a long-lived cookie and is fine), but a browser that is NOT authorized will
    // land on the refusal page — so the session is told, in the same words the refusal
    // page uses, what to run. A message that named the wrong fix here costs the reviewer
    // the whole session.
    const dir = tempHome('handoff-refused');
    const recorder = makeOpenRecorder(dir);
    const hostile = await startHostileDaemon({ boardId: 'b_nohandoff', url: `http://127.0.0.1:1/b/x` });
    const client = spawnShim({
      ...baseEnv,
      CLAUDE_BOARD_PORT: String(hostile.port),
      CLAUDE_BOARD_NO_OPEN: undefined,
      CLAUDE_BOARD_OPEN_CMD: recorder.script,
      CLAUDE_BOARD_OPEN_LOG: recorder.log,
    });
    try {
      await withTimeout(client.request('tools/call', {
        name: 'ask', arguments: { title: 'No handoff', blocks: [QUESTION] },
      }), 8000, 'timed out after 8000ms: the call must still return');

      const opened = await recorder.waitForOpens(1, 10_000);
      assert.equal(opened[0], `http://127.0.0.1:${hostile.port}/b/b_nohandoff`, 'it falls back to the board URL rather than opening nothing');
      assert.ok(
        client.stderr.includes(recoveryCommand()),
        `the shim must print the exact recovery command (${recoveryCommand()}); got: ${client.stderr.slice(-400)}`
      );
      assert.match(client.stderr, /not authorized/i, 'and say what symptom it is the fix for');
    } finally {
      client.close();
      hostile.close();
    }
  });

  // --- `open` is never handed a peer-supplied string ------------------------
  // The daemon's `url` field is data from whatever answered on the port. During a
  // restart window that need not be the daemon, and `open` launches a GUI app with
  // no prompt. The URL to open is rebuilt locally from this process's own base URL.

  await check('the tab is opened on a locally built URL, never the daemon-supplied one', async () => {
    const dir = tempHome('hostile');
    const recorder = makeOpenRecorder(dir);
    const hostile = await startHostileDaemon({ boardId: 'b_hostile', url: '/Applications/Evil.app' });
    const hostileClient = spawnShim({
      ...baseEnv,
      CLAUDE_BOARD_PORT: String(hostile.port),
      CLAUDE_BOARD_NO_OPEN: undefined,
      CLAUDE_BOARD_OPEN_CMD: recorder.script,
      CLAUDE_BOARD_OPEN_LOG: recorder.log,
    });
    try {
      const res = await withTimeout(hostileClient.request('tools/call', {
        name: 'ask', arguments: { title: 'Hostile url', blocks: [QUESTION] },
      }), 8000, 'timed out after 8000ms: the hostile-daemon call must return');

      const opened = await recorder.waitForOpens(1);
      assert.equal(opened.length, 1, 'exactly one open');
      assert.equal(
        opened[0], `http://127.0.0.1:${hostile.port}/b/b_hostile`,
        'the opened URL must be rebuilt locally from the shim\'s own base URL'
      );
      assert.ok(!opened.some(u => u.includes('Evil.app')), 'a daemon-supplied path must never reach `open`');
      assert.ok(!String(res.result.url).includes('Evil.app'), 'nor be reported as the board URL');
    } finally {
      hostileClient.close();
      hostile.close();
    }
  });

  await check('a board id that is not a board id opens nothing at all', async () => {
    const dir = tempHome('hostile-id');
    const recorder = makeOpenRecorder(dir);
    const hostile = await startHostileDaemon({ boardId: '-a /Applications/Evil.app', url: 'http://127.0.0.1:1/b/x' });
    const hostileClient = spawnShim({
      ...baseEnv,
      CLAUDE_BOARD_PORT: String(hostile.port),
      CLAUDE_BOARD_NO_OPEN: undefined,
      CLAUDE_BOARD_OPEN_CMD: recorder.script,
      CLAUDE_BOARD_OPEN_LOG: recorder.log,
    });
    try {
      const res = await withTimeout(hostileClient.request('tools/call', {
        name: 'ask', arguments: { title: 'Hostile id', blocks: [QUESTION] },
      }), 8000, 'timed out after 8000ms: the hostile-id call must return');
      await sleep(300);
      assert.equal(recorder.opened().length, 0, 'nothing may be handed to `open`');
      assert.equal(res.result.isError, true, 'and the shim must say so rather than carry on');
    } finally {
      hostileClient.close();
      hostile.close();
    }
  });

  // --- `read`: a second tool, and a pure read of one board (ADR 115) -------
  //
  // The defect it closes: a stored answer reached an agent only through the next packet
  // a WAIT on the same thread returned, so an answer sent after the wait ended sat on
  // disk, and a NEW conversation could never collect it at all. Everything below is
  // about `read` staying a read: nothing marked, nothing written, the same answer twice,
  // because that is what makes it safe to point every session at it.

  const boardOnDisk = id => JSON.parse(readFileSync(path.join(home, 'boards', `${id}.json`), 'utf8'));

  /** A board built straight over HTTP, so the shim that reads it below has never seen
   * it: "a conversation that never posted this board" is the case `read` exists for.
   * Answered and commented with no `/wait` ever opened, which also makes it a board with
   * NO delivery ledger, the shape a board written before ADR 107 has, and one that must
   * read like any other. */
  async function seedReadableBoard(title, action = 'send') {
    const posted = await (await fetch(`${base}/api/board`, {
      method: 'POST',
      headers: writeHeaders(SECRET),
      body: JSON.stringify({
        title,
        blocks: [
          { kind: 'markdown', text: '# Late answers\n\ncontext for the question' },
          { kind: 'question', prompt: 'Ship it?', widget: 'single', options: [{ label: 'Yes' }, { label: 'No' }] },
        ],
      }),
    })).json();
    const stored = boardOnDisk(posted.boardId);
    const qid = stored.blocks.find(b => b.kind === 'question').id;
    const mid = stored.blocks.find(b => b.kind === 'markdown').id;
    const submitted = await fetch(`${base}/api/board/${posted.boardId}/submit`, {
      method: 'POST',
      headers: writeHeaders(SECRET),
      body: JSON.stringify({
        round: 1,
        action,
        answers: [{ id: qid, status: 'answered', choice: 'No', note: 'LATE_NOTE' }],
        comments: [{ blockId: mid, anchor: { kind: 'block' }, text: 'LATE_COMMENT' }],
      }),
    });
    assert.equal(submitted.status, 200, 'setup: the late answer must land');
    return { ...posted, qid, mid };
  }

  await check('read hands a conversation that never posted the board its rounds, answers and comments', async () => {
    const seeded = await seedReadableBoard('Readable board');
    // A second, still-open round, so the rounds list has something to be in order about
    // and something that is genuinely still awaited.
    const second = await (await fetch(`${base}/api/board`, {
      method: 'POST',
      headers: writeHeaders(SECRET),
      body: JSON.stringify({
        boardId: seeded.boardId,
        title: 'Second round',
        blocks: [{ kind: 'question', prompt: 'And this?', widget: 'single', options: [{ label: 'Yes' }] }],
      }),
    })).json();
    assert.equal(second.round, 2, 'setup: the sent round 1 cannot be amended, so this must mint round 2');

    const reader = spawnShim(baseEnv); // a different conversation: it has posted nothing
    try {
      const res = await withTimeout(reader.request('tools/call', {
        name: 'read',
        arguments: { board: `${base}/b/${seeded.boardId}` },
      }), 8000, 'timed out after 8000ms: read must answer promptly: it opens no wait');
      const result = res.result;
      assert.equal(result.isError, false, result.content && result.content[0] && result.content[0].text);
      assert.equal(result.board, seeded.boardId);

      assert.deepEqual(
        result.rounds.map(r => [r.n, r.status, r.awaited]),
        [[1, 'sent', false], [2, 'open', true]],
        'every round, in order, with its status and whether anyone is still expected to answer it',
      );
      assert.equal(result.rounds[0].title, 'Readable board');
      assert.ok(result.rounds[1].deadline, 'an awaited round names the deadline its wait dies at');
      // The reviewer's own choice on the round, which `status` cannot carry: `sent` is
      // what both Send and Discuss leave behind. A round nobody has closed has none.
      assert.deepEqual(result.rounds.map(r => r.action), ['submitted', null],
        'every round names the action that closed it, or null while nothing has');

      const answered = result.answers.find(a => a.note === 'LATE_NOTE');
      assert.ok(answered, 'the stored answer must come back');
      assert.equal(answered.round, 1, 'and name its own round: that is what tells it from a later one');
      assert.equal(answered.choice, 'No');
      assert.equal(answered.prompt, 'Ship it?');
      assert.equal(result.answers.filter(a => a.round === 2)[0].status, 'unanswered',
        'a round nobody has answered reads as an explicit unanswered, not as an absence');
      assert.deepEqual(result.comments.map(c => [c.round, c.text]), [[1, 'LATE_COMMENT']]);

      // The text channel is the only one an MCP client cannot drop, so the whole answer
      // has to be readable there: rounds in order, every entry naming its round.
      const text = result.content[0].text;
      assert.match(text, /Round 1 .*status sent/);
      assert.match(text, /Round 2 .*status open/);
      assert.match(text, /Round 1 answer: .*LATE_NOTE/);
      assert.match(text, /Round 1 comment: .*LATE_COMMENT/);
      assert.ok(text.indexOf('Round 1') < text.indexOf('Round 2'), 'rounds are listed in order');

      // A bare id is the same call: the URL is a convenience, not the contract.
      const byId = await withTimeout(reader.request('tools/call', {
        name: 'read', arguments: { board: seeded.boardId },
      }), 8000, 'timed out after 8000ms: read by bare id must answer too');
      assert.deepEqual(byId.result.answers, result.answers, 'a bare id reads the same board as its URL');
      assert.deepEqual(byId.result.rounds, result.rounds);

      // And so is the URL the daemon's OWN index hands the reviewer, which carries the
      // fragment naming the round to scroll to (src/indexpage.mjs). Refusing it made the
      // one URL a reviewer is likeliest to copy the one URL `read` would not take.
      const withFragment = await withTimeout(reader.request('tools/call', {
        name: 'read', arguments: { board: `${base}/b/${seeded.boardId}#open-round` },
      }), 8000, 'timed out after 8000ms: a board URL carrying a fragment must answer too');
      assert.equal(withFragment.result.isError, false, withFragment.result.content[0].text);
      assert.equal(withFragment.result.board, seeded.boardId, 'the fragment names a place on the page, and is dropped');
    } finally {
      reader.close();
    }
  });

  await check('read marks nothing, no ledger and no delivered flag, the same result twice', async () => {
    const seeded = await seedReadableBoard('Untouched by reading');
    const before = readFileSync(path.join(home, 'boards', `${seeded.boardId}.json`), 'utf8');
    assert.ok(!(ANSWERS_DELIVERED in boardOnDisk(seeded.boardId)),
      'setup: a board no packet ever left is exactly the pre-ADR-107 shape, no ledger at all');

    const reader = spawnShim(baseEnv);
    try {
      const first = await withTimeout(reader.request('tools/call', {
        name: 'read', arguments: { board: seeded.boardId },
      }), 8000, 'timed out after 8000ms: read must answer');
      const second = await withTimeout(reader.request('tools/call', {
        name: 'read', arguments: { board: seeded.boardId },
      }), 8000, 'timed out after 8000ms: and answer again');

      assert.deepEqual(second.result.answers, first.result.answers, 'same answers');
      assert.deepEqual(second.result.comments, first.result.comments, 'same comments');
      // The strongest form of "it reads only": the document on disk is byte-identical.
      // (Ablation: adopt the board into the ledger, or mark the comment delivered, and
      // this fails while every assertion above still passes.)
      assert.equal(readFileSync(path.join(home, 'boards', `${seeded.boardId}.json`), 'utf8'), before,
        'two reads must leave the stored board byte-identical: no ledger write, no delivered mark');
    } finally {
      reader.close();
    }
  });

  await check('read refuses anything that is not a board of this daemon, and says which', async () => {
    const reader = spawnShim(baseEnv);
    try {
      for (const bad of ['https://evil.example/b/b_deadbeef', '../../etc/passwd', 'file:///etc/passwd', '']) {
        const res = await withTimeout(reader.request('tools/call', {
          name: 'read', arguments: { board: bad },
        }), 8000, `timed out after 8000ms: read must refuse ${JSON.stringify(bad)} rather than hang`);
        assert.equal(res.result.isError, true, `must refuse ${JSON.stringify(bad)}`);
        assert.match(res.result.content[0].text, /board URL .* or a bare board id/,
          'the refusal has to say what a good argument looks like');
      }

      // Well-formed, and names nothing: a different message, because it is a different
      // problem: the caller has the right shape and the wrong (or a pruned) board.
      const missing = `b_${'0'.repeat(32)}`;
      const res = await withTimeout(reader.request('tools/call', {
        name: 'read', arguments: { board: missing },
      }), 8000, 'timed out after 8000ms: an unknown board must be answered, not waited on');
      assert.equal(res.result.isError, true);
      assert.match(res.result.content[0].text, new RegExp(missing), 'and name the id it could not find');
    } finally {
      reader.close();
    }
  });

  await check('an ask with fresh names the board URL it abandoned, so read can collect it later', async () => {
    const talker = spawnShim(baseEnv);
    try {
      const first = await withTimeout(talker.request('tools/call', {
        name: 'ask',
        arguments: { title: 'The conversation that ends', blocks: [{ kind: 'markdown', text: '# first' }] },
      }), 8000, 'timed out after 8000ms: a content-only round returns at once');
      const abandoned = first.result.board;
      assert.ok(abandoned, 'setup: the first ask must have made a board');
      assert.doesNotMatch(first.result.content[0].text, /Abandoned board/,
        'an ordinary ask abandons nothing and must say nothing about it');

      const fresh = await withTimeout(talker.request('tools/call', {
        name: 'ask',
        arguments: { title: 'The conversation after it', blocks: [{ kind: 'markdown', text: '# second' }], fresh: true },
      }), 8000, 'timed out after 8000ms: the fresh ask returns at once too');
      assert.notEqual(fresh.result.board, abandoned, 'setup: fresh must actually have walked away from that board');

      const text = fresh.result.content[0].text;
      assert.match(text, new RegExp(`Abandoned board: \\S*/b/${abandoned}`),
        'the result text must name the URL of the board this ask abandoned; the id is otherwise gone with the conversation');
      assert.match(text, /read/, 'and point at the tool that collects what was left on it');

      // And the URL it names is one `read` actually takes.
      const named = /Abandoned board: (\S+)/.exec(text)[1];
      assert.ok(named.endsWith(`/b/${abandoned}`),
        `the URL has to end the moment the id does, and got ${named}: whatever punctuation follows it in the ` +
        'sentence is punctuation an agent copies into the read call');
      const collected = await withTimeout(talker.request('tools/call', {
        name: 'read', arguments: { board: named },
      }), 8000, 'timed out after 8000ms: the abandoned board must be readable by the URL just named');
      assert.equal(collected.result.isError, false, collected.result.content[0].text);
      assert.equal(collected.result.board, abandoned);
    } finally {
      talker.close();
    }
  });

  await check('a round the reviewer closed with Discuss reads back as discuss, not as a plain sent', async () => {
    // `status` is `sent` either way -- Send and Discuss both close the round -- so a read
    // carrying only the status turns "talk to me in chat before the next round" into
    // "answered". A packet spells that instruction out from its own `status` (bin/mcp.mjs,
    // the `discuss` branch of askTool); an agent arriving through `read` has nothing else
    // to learn it from, and the reviewer's whole point was to talk first.
    const seeded = await seedReadableBoard('Discussed board', 'discuss');
    const reader = spawnShim(baseEnv);
    try {
      const res = await withTimeout(reader.request('tools/call', {
        name: 'read', arguments: { board: seeded.boardId },
      }), 8000, 'timed out after 8000ms: read must answer');
      assert.equal(res.result.isError, false, res.result.content[0].text);
      assert.equal(res.result.rounds[0].status, 'sent', 'setup: Discuss closes the round exactly as Send does');
      assert.equal(res.result.rounds[0].action, 'discuss', 'and the action is the only thing that tells the two apart');
      assert.match(res.result.content[0].text, /action discuss/,
        'the text channel has to carry it too: it is the one channel an MCP client cannot drop');
    } finally {
      reader.close();
    }
  });

  await check('a read failure names the board it was asked for, never the session\'s live board', async () => {
    const shim = spawnShim(baseEnv);
    try {
      // A content-only ask returns at once and leaves this session holding a board. That
      // is the state the defect needed: a failed read then handed back an error packet
      // pointing at whatever this conversation last posted, so an agent chasing an answer
      // on somebody else's board was sent to its own.
      const posted = await withTimeout(shim.request('tools/call', {
        name: 'ask',
        arguments: { title: 'Session board', blocks: [{ kind: 'markdown', text: 'nothing to answer here' }] },
      }), 8000, 'timed out after 8000ms: a content-only ask must return without waiting');
      const sessionBoard = posted.result.board;
      assert.ok(sessionBoard, 'setup: this session must be holding a board of its own');

      const missing = `b_${'1'.repeat(32)}`;
      const failed = await withTimeout(shim.request('tools/call', {
        name: 'read', arguments: { board: missing },
      }), 8000, 'timed out after 8000ms: an unknown board must be answered, not waited on');
      assert.equal(failed.result.isError, true, 'setup: the read has to fail for there to be an error packet');
      assert.equal(failed.result.board, missing, 'the error packet names the board the read was given');
      assert.notEqual(failed.result.board, sessionBoard,
        'and never the one this conversation is holding: read touches no session');
      assert.ok(!String(failed.result.url || '').includes(sessionBoard),
        'the URL beside it must not point at the session board either');

      // An argument that names no board at all leaves the fields empty rather than
      // falling back to the session: "no board" is a thing this packet can say.
      const nonsense = await withTimeout(shim.request('tools/call', {
        name: 'read', arguments: { board: 'https://example.com/b/nope' },
      }), 8000, 'timed out after 8000ms: a refusal must answer too');
      assert.equal(nonsense.result.isError, true);
      assert.equal(nonsense.result.board, null, 'no board named, no board reported');
      assert.equal(nonsense.result.url, null);
    } finally {
      shim.close();
    }
  });

  await check('the shim reads a context array only on a question, exactly as the daemon does', async () => {
    // `noWait` on the post is this shim stating it will not open a wait, and it has to be
    // the same verdict the daemon reaches about the round it mints, or the two sides
    // disagree about who is waiting for whom. The daemon walks a `context` array only on a
    // question (src/badge.mjs `questionBlocks`); a shim that walked it on ANY block called
    // this round awaited, posted `noWait: false`, and then blocked on a round the daemon
    // had already minted unawaited -- a wait nothing could ever end, and a post that
    // drained nothing on the way in.
    const shim = spawnShim(baseEnv);
    try {
      const res = await withTimeout(shim.request('tools/call', {
        name: 'ask',
        arguments: {
          title: 'Context on a block that is not a question',
          blocks: [{
            kind: 'markdown',
            text: 'a progress note',
            context: [{ kind: 'question', prompt: 'buried', widget: 'single', options: [{ label: 'Yes' }] }],
          }],
        },
      }), 8000, 'timed out after 8000ms: this round asks the daemon nothing, so the call must come back rather than block on a wait');
      assert.equal(res.result.isError, false, res.result.content && res.result.content[0].text);
      assert.equal(res.result.status, 'posted', 'an unawaited round comes back posted, and posted is what the daemon minted');
    } finally {
      shim.close();
    }
  });

  // --- the read tool's doc half: the two files a session actually reads ------
  // The tool-list check above pins the shim's half. This pins the other half,
  // which no running code can fail: a `read` tool nothing documents is a tool no session
  // calls, and a caution that stopped being true is worse than no caution at all.

  await check('the manual and the protocol name read, the manual says a later ask opens a fresh round, and both record the outbound link', async () => {
    const repo = f => readFileSync(path.join(repoRoot, f), 'utf8');
    const skill = repo('skills/claude-board/SKILL.md');
    const protocol = repo('PROTOCOL.md');
    const security = repo('SECURITY.md');

    // Both surfaces of the same tool: the call a session types, and the route it rides.
    assert.ok(skill.includes('mcp__claude-board__read'),
      'the skill must name the read call the way a session types it');
    assert.ok(protocol.includes('/api/board/:id/read'),
      'and PROTOCOL.md must name the route behind it');

    // A re-post on a lapsed round mints round N+1 (src/server.mjs refuses to amend a round
    // whose wait has lapsed), and the manual has to say so: an agent told its re-post amends
    // the dead round steers round a hazard that no longer exists, and away from `read`.
    // Both halves: the true sentence present, the false one absent.
    assert.ok(skill.replace(/\s+/g, ' ').includes('rather than amending the dead one'),
      'the skill must say a later ask opens a fresh round rather than amending the dead one');
    assert.ok(!skill.replace(/\s+/g, ' ').includes('amends that same dead round'),
      'the re-post-amends-the-dead-round caution must stay gone');

    // A stage's outbound link, on the two files that owe an account of it: what a stage link
    // now does for the reviewer, and what the one outbound path a stage has costs.
    // Whitespace-folded: the phrase spans a line break in the manual's own wrapping,
    // and a doc pin that a re-wrap can turn red is a pin that teaches nothing.
    assert.ok(skill.replace(/\s+/g, ' ').includes('in a new tab at once'),
      'the skill must say a stage link opens at once, which is what a stage link now does');
    assert.ok(security.includes('The one outbound path a stage has'),
      'and SECURITY.md must carry the subsection that accounts for it, risk included');
  });

  // --- a second daemon on a taken port fails by name, not by stack trace ----

  await check('a daemon that cannot bind reports EADDRINUSE plainly and exits', async () => {
    const dhome = tempHome('addrinuse');
    const dport = await freePort();
    const first = await startDaemonProcess(dport, dhome);
    try {
      const second = spawn(process.execPath, [daemonBin], {
        env: { ...process.env, CLAUDE_BOARD_HOME: dhome, CLAUDE_BOARD_PORT: String(dport) },
        stdio: ['ignore', 'pipe', 'pipe'],
      });
      let stderr = '';
      second.stderr.on('data', c => { stderr += c.toString(); });
      const exit = await withTimeout(
        new Promise(resolve => second.on('exit', (code, signal) => resolve({ code, signal }))),
        8000, 'timed out after 8000ms: the second daemon must exit rather than hang'
      );

      assert.equal(exit.code, 1, 'a daemon that cannot serve must exit non-zero');
      assert.match(stderr, /cannot start/i, 'it must say, in words, that it could not start');
      assert.match(stderr, /EADDRINUSE/, 'and name the actual cause');
      assert.match(stderr, new RegExp(String(dport)), 'and the port');
      assert.doesNotMatch(
        stderr, /node:internal|ERR_UNHANDLED_REJECTION|at async/,
        'an unhandled rejection stack trace is not a report; a crash-looping service needs the one-line cause'
      );
    } finally {
      try { first.kill('SIGKILL'); } catch { /* already gone */ }
    }
  });

  // --- the suite runner enforces its own deadline --------------------------
  // A check that hangs must be a named failure, not a job that never ends — and it
  // must not orphan the shims and daemons it spawned.

  await check('test/run.mjs kills a hung check and its children instead of hanging', async () => {
    const dir = tempHome('runner');
    const hangCheck = path.join(dir, 'hang-check.mjs');
    const pidFile = path.join(dir, 'grandchild.pid');
    writeFileSync(hangCheck, [
      "import { spawn } from 'node:child_process';",
      "import { writeFileSync } from 'node:fs';",
      "const child = spawn(process.execPath, ['-e', 'setInterval(() => {}, 1000)'], { stdio: 'ignore' });",
      `writeFileSync(${JSON.stringify(pidFile)}, String(child.pid));`,
      'setInterval(() => {}, 1000);', // the hang itself: exactly what an unanswerable wait looks like
    ].join('\n'));

    const result = await withTimeout(runCheck(hangCheck, 700), 8000, 'timed out after 8000ms: runCheck must enforce its own deadline');
    assert.equal(result.timedOut, true, 'a check past its deadline must be reported as timed out');
    assert.ok(result.elapsed < 5000, `the deadline must actually fire, took ${result.elapsed}ms`);

    await sleep(300);
    const grandchild = Number(readFileSync(pidFile, 'utf8'));
    assert.throws(
      () => process.kill(grandchild, 0),
      /ESRCH/,
      'a timed-out check must take its child processes (shims, daemons, wait loops) with it'
    );
  });

  // test/run.mjs runs checks concurrently, so it reads each one's output through a pipe
  // and replays it in one piece rather than letting four checks interleave their lines
  // into an unattributable transcript. A silent hole in that path would cost the suite
  // its entire failure diagnosis while every check still passed, which is exactly the
  // kind of green nothing this file exists to refuse.
  await check('runCheck({ capture: true }) returns the check\'s output instead of dropping it', async () => {
    const dir = tempHome('runner-capture');
    const noisy = path.join(dir, 'noisy-check.mjs');
    // The last line is written immediately before exit: that is the byte 'exit' loses and
    // 'close' waits for, and on a real failing check it is the line naming the failure.
    writeFileSync(noisy, [
      "process.stdout.write('ok - to stdout\\n');",
      "process.stderr.write('diagnostic - to stderr\\n');",
      "process.stdout.write('the-last-line-before-exit\\n');",
    ].join('\n'));

    const result = await withTimeout(runCheck(noisy, 8000, { capture: true }), 12_000, 'timed out after 12000ms: a capturing run must still finish');
    assert.equal(result.code, 0);
    assert.match(result.output, /ok - to stdout/, 'stdout must survive the pipe');
    // Deliberately not the word "FAILED": the non-capture assertion below streams this
    // fixture straight to the terminal, and a suite transcript should not contain a
    // failure word that belongs to no failure.
    assert.match(result.output, /diagnostic - to stderr/, 'stderr must too — it carries the assertion message');
    assert.match(result.output, /the-last-line-before-exit/, 'output written just before exit must not be lost to the exit/close race');

    // ...and the default is still live streaming, so running one check alone is unchanged.
    const streamed = await withTimeout(runCheck(noisy, 8000), 12_000, 'timed out after 12000ms: an inheriting run must still finish');
    assert.equal(streamed.code, 0);
    assert.equal(streamed.output, '', 'without capture nothing is buffered; the check owns the terminal');
  });

  await check('an absent CLAUDE_CODE_ENTRYPOINT is refused (fails closed)', async () => {
    const before = countBoardFiles(home);
    const noEntrypointClient = spawnShim({ ...baseEnv, CLAUDE_CODE_ENTRYPOINT: undefined, CLAUDE_BOARD_CLIENT: undefined });
    const res = await noEntrypointClient.request('tools/call', {
      name: 'ask',
      arguments: { title: 'No entrypoint check', blocks: [{ kind: 'markdown', text: '# x' }] },
    });
    const result = res.result;
    assert.equal(result.isError, true);
    assert.match(result.content[0].text, /CLAUDE_BOARD_CLIENT is unset/, 'the refusal must name the declaration a Codex or OpenCode registration carries');
    assert.equal(countBoardFiles(home), before);

    noEntrypointClient.close();
  });

  // ADR.md entry 116: Codex and OpenCode export no entrypoint an MCP server can read, so
  // install.sh bakes CLAUDE_BOARD_CLIENT into their registrations and that declaration
  // is what passes the guard. HEADLESS=1 still wins over it.
  // Waits on the ask's own reply, which a round with no question sends the moment the post
  // lands. Watching the store instead and closing the shim once the file appeared raced the
  // reply: the file lands before the response, and a shim closed in between never answers.
  await check('CLAUDE_BOARD_CLIENT set with no CLAUDE_CODE_ENTRYPOINT is accepted, and posts', async () => {
    const knownIds = listBoardIds(home);
    const declaredClient = spawnShim({ ...baseEnv, CLAUDE_CODE_ENTRYPOINT: undefined, CLAUDE_BOARD_CLIENT: 'codex' });
    try {
      const res = await declaredClient.request('tools/call', {
        name: 'ask',
        arguments: { title: 'Declared client check', blocks: [{ kind: 'markdown', text: '# x' }] },
      });
      assert.equal(res.result.isError, false, res.result.content[0].text);
      assert.equal(res.result.status, 'posted');
      assert.ok(!knownIds.has(res.result.board) && listBoardIds(home).has(res.result.board), `a declared client must get its board posted to the store, got ${res.result.board}`);
    } finally {
      declaredClient.close();
    }
  });

  // bin/mcp.mjs exits on stdin close without answering the requests it holds, so a check
  // awaiting one across that exit relies on test/support.mjs's McpClient to reject it, or it
  // waits until the suite's per-check cap kills the whole file.
  await check('a request still pending when its shim exits rejects, naming the exit, instead of waiting forever', async () => {
    const knownIds = listBoardIds(home);
    const client = spawnShim(baseEnv);
    try {
      const pending = client.request('tools/call', { name: 'ask', arguments: { title: 'Exit before answer', blocks: [QUESTION] } });
      await waitForNewBoardFile(home, knownIds); // posted: the ask now holds its wait open, unanswered
      client.child.stdin.end();
      await assert.rejects(
        withTimeout(pending, 10_000, 'timed out after 10000ms: the pending ask never settled after its shim exited'),
        /^Error: the shim exited \(code 0, signal null\) before answering request 1 \(tools\/call\)$/,
      );
      await assert.rejects(
        withTimeout(client.request('ping', {}), 1000, 'timed out after 1000ms: a request to an exited shim never settled'),
        /^Error: the shim exited \(code 0, signal null\) before request 2 \(ping\) was sent$/,
      );
    } finally {
      client.close();
    }
  });

  await check('CLAUDE_BOARD_HEADLESS=1 still refuses a declared client, a background one included', async () => {
    for (const declared of ['opencode', 'background']) {
      const before = countBoardFiles(home);
      const forcedClient = spawnShim({ ...baseEnv, CLAUDE_CODE_ENTRYPOINT: undefined, CLAUDE_BOARD_CLIENT: declared, CLAUDE_BOARD_HEADLESS: '1' });
      const res = await forcedClient.request('tools/call', {
        name: 'ask',
        arguments: { title: 'Declared but headless', blocks: [{ kind: 'markdown', text: '# x' }] },
      });
      assert.equal(res.result.isError, true, declared);
      assert.match(res.result.content[0].text, /CLAUDE_BOARD_HEADLESS/);
      assert.equal(countBoardFiles(home), before);
      forcedClient.close();
    }
  });

  // A session the Master Chief starts in the background declares itself with
  // CLAUDE_BOARD_CLIENT=background: it posts, and opens no tab. The declared codex client
  // beside it, on the same daemon and the same recorded opener, opens one, so the empty log
  // is the background flag's doing and not a Suppressed open (ADR 91). A tab is opened
  // through a handoff the shim mints from the daemon, awaited before its ask answers, so
  // the daemon's count of handoff requests says, at each answer, whether a tab was opened.
  await check('CLAUDE_BOARD_CLIENT=background posts a board and opens no tab, where a declared codex client opens one', async () => {
    const dir = tempHome('background');
    const recorder = makeOpenRecorder(dir);
    const openerEnv = { ...baseEnv, CLAUDE_CODE_ENTRYPOINT: undefined, CLAUDE_BOARD_NO_OPEN: undefined, CLAUDE_BOARD_OPEN_CMD: recorder.script, CLAUDE_BOARD_OPEN_LOG: recorder.log };
    const background = spawnShim({ ...openerEnv, CLAUDE_BOARD_CLIENT: 'background' });
    const codex = spawnShim({ ...openerEnv, CLAUDE_BOARD_CLIENT: 'codex' });
    let handoffs = 0;
    const countHandoffs = req => { if (req.method === 'POST' && req.url === '/api/handoff') handoffs += 1; };
    server.on('request', countHandoffs);
    try {
      const posted = await background.request('tools/call', { name: 'ask', arguments: { title: 'Background board', blocks: [NOTE] } });
      assert.equal(posted.result.isError, false, posted.result.content[0].text);
      assert.equal(posted.result.status, 'posted');
      assert.equal(handoffs, 0, 'the background session opened no tab');
      const control = await codex.request('tools/call', { name: 'ask', arguments: { title: 'Codex board', blocks: [NOTE] } });
      assert.equal(control.result.isError, false, control.result.content[0].text);
      assert.equal(handoffs, 1, 'the codex client opens its tab');
      assert.equal((await recorder.waitForOpens(1, 10_000)).length, 1, 'the codex client\'s tab reaches the opener');
    } finally {
      server.off('request', countHandoffs);
      background.close();
      codex.close();
    }
  });

  // --- the mission tool ---------------------------------------------------------------

  const missionHeaders = { [SECRET_HEADER]: SECRET };
  const missionCall = (shim, args) => shim.request('tools/call', { name: 'mission', arguments: args }).then(r => r.result);

  // Run as `claude -p` would be (sdk-cli, no client declared), the session `ask` refuses: a
  // status write puts nothing in front of a human, so the unattended run may make it.
  await check('the mission tool writes, reads, lists and acks a mission, from a session ask would refuse', async () => {
    const shim = spawnShim({ ...baseEnv, CLAUDE_CODE_ENTRYPOINT: 'sdk-cli', CLAUDE_BOARD_CLIENT: undefined });
    try {
      const written = await missionCall(shim, { action: 'write', key: 'MCP_TOOL', fields: { title: 'Tool mission', phase: 'direct', state: 'working', summary: 'building B1b' } });
      assert.equal(written.isError, false, written.content[0].text);
      assert.equal(written.structuredContent.summary, 'building B1b');

      const read = await missionCall(shim, { action: 'read', key: 'MCP_TOOL' });
      assert.equal(read.structuredContent.title, 'Tool mission');
      assert.equal(read.structuredContent.phase, 'direct');
      assert.equal(JSON.parse(read.content[0].text).summary, 'building B1b', 'the text channel carries the record too');

      const listed = await missionCall(shim, { action: 'list' });
      assert.deepEqual(listed.structuredContent.missions.filter(m => m.key === 'MCP_TOOL').map(m => m.view), ['working']);

      const ordered = await fetch(`${base}/api/mission/MCP_TOOL/order`, { method: 'POST', headers: writeHeaders(SECRET), body: JSON.stringify({ kind: 'stop' }) });
      const orderId = (await ordered.json()).order.id;
      const acked = await missionCall(shim, { action: 'ack', key: 'MCP_TOOL', order: orderId });
      assert.equal(acked.isError, false, acked.content[0].text);
      const stored = await (await fetch(`${base}/api/mission/MCP_TOOL`, { headers: missionHeaders })).json();
      assert.equal(stored.orders.find(o => o.id === orderId).relayedAt, acked.structuredContent.order.relayedAt);
      assert.equal(typeof stored.orders[0].relayedAt, 'string');

      const refused = await missionCall(shim, { action: 'write', key: 'MCP_TOOL', fields: { colour: 'red' } });
      assert.equal(refused.isError, true);
      assert.match(refused.content[0].text, /HTTP 400.*unknown field: colour/, 'the route\'s own message comes back');
      const absent = await missionCall(shim, { action: 'read', key: 'MCP_NOBODY' });
      assert.equal(absent.isError, true);
      assert.match(absent.content[0].text, /HTTP 404/);
    } finally {
      shim.close();
    }
  });

  await check('a relay answers a waiting ask, whose packet and read carry relayed; a second relay on the sent round is refused', async () => {
    const knownIds = listBoardIds(home);
    const asker = spawnShim(baseEnv);
    const chief = spawnShim(baseEnv);
    try {
      const pending = asker.request('tools/call', { name: 'ask', arguments: { title: 'Merge PR 12?', blocks: [QUESTION] } });
      const boardId = await waitForNewBoardFile(home, knownIds);
      const words = 'yes, merge 12 and then 14';
      const relay = { action: 'relay', board: `${base}/b/${boardId}`, round: 1, answers: [{ id: 'q1', status: 'answered', choice: 'Yes', note: '' }], words };
      const relayed = await missionCall(chief, relay);
      assert.equal(relayed.isError, false, relayed.content[0].text);

      const asked = (await withTimeout(pending, 8000, 'timed out after 8000ms: the relay must wake the waiting ask')).result;
      assert.equal(asked.status, 'submitted');
      assert.deepEqual(asked.answers.map(a => [a.id, a.choice]), [['q1', 'Yes']]);
      assert.deepEqual(Object.keys(asked.structuredContent.relayed).sort(), ['at', 'words']);
      assert.equal(asked.structuredContent.relayed.words, words);
      assert.ok(Number.isFinite(Date.parse(asked.structuredContent.relayed.at)));
      assert.ok(asked.content[0].text.includes(`Relayed: the Master Chief answered this round on the PM's words at ${asked.structuredContent.relayed.at}: "${words}"`), asked.content[0].text);

      const read = (await chief.request('tools/call', { name: 'read', arguments: { board: boardId } })).result;
      assert.deepEqual(read.structuredContent.rounds[0].relayed, asked.structuredContent.relayed);

      const again = await missionCall(chief, { ...relay, words: 'no, hold it' });
      assert.equal(again.isError, true);
      assert.match(again.content[0].text, /HTTP 409.*already been submitted/);
      const after = (await chief.request('tools/call', { name: 'read', arguments: { board: boardId } })).result;
      assert.equal(after.structuredContent.rounds[0].relayed.words, words, 'the refused relay changed nothing');
    } finally {
      asker.close();
      chief.close();
    }
  });

  // ADR 141: a session binds by the id the agent passes, with this shim's parent process
  // beside it, and a board it posts links to the mission it joined. Every shim here shares
  // this check process as its parent, so the session leaves before the check ends.
  await check('the mission tool binds the session id the caller passes: join, binding, seen and a write\'s heartbeat follow it under a new id from the same process, its boards link to the mission, leave lets it go; CLAUDE_MISSION links nothing', async () => {
    const shim = spawnShim({ ...baseEnv, CLAUDE_MISSION: 'MCP_ENV_KEY' });
    const viewOf = async key => (await fetch(`${base}/api/mission/${key}`, { headers: missionHeaders })).json();
    try {
      const unnamed = await missionCall(shim, { action: 'join', key: 'MCP_JOINED' });
      assert.equal(unnamed.isError, true);
      assert.match(unnamed.content[0].text, /mission join requires "session"/);

      const joined = await missionCall(shim, { action: 'join', key: 'MCP_JOINED', session: 'mcp-sess-1', phase: 'direct' });
      assert.equal(joined.isError, false, joined.content[0].text);
      assert.equal(joined.structuredContent.bound, true);
      assert.deepEqual([joined.structuredContent.session.id, joined.structuredContent.session.pid], ['mcp-sess-1', process.pid], 'the caller\'s id, beside the shim\'s parent process');

      const posted = (await shim.request('tools/call', { name: 'ask', arguments: { title: 'Joined board', blocks: [NOTE] } })).result;
      assert.equal(posted.isError, false, posted.content[0].text);
      assert.deepEqual((await viewOf('MCP_JOINED')).boards.map(b => b.id), [posted.board], 'the board links to the mission its session joined');
      assert.equal((await fetch(`${base}/api/mission/MCP_ENV_KEY`, { headers: missionHeaders })).status, 404, 'CLAUDE_MISSION names no mission');

      // A /clear: the agent passes its new id, and the process names it the same session.
      const binding = await missionCall(shim, { action: 'binding', session: 'mcp-sess-2' });
      assert.equal(binding.structuredContent.key, 'MCP_JOINED');
      const written = await missionCall(shim, { action: 'write', key: 'MCP_JOINED', session: 'mcp-sess-2', fields: { summary: 'after a clear' } });
      assert.equal(written.isError, false, written.content[0].text);
      assert.deepEqual([written.structuredContent.session.id, written.structuredContent.summary], ['mcp-sess-2', 'after a clear']);

      const ordered = await missionCall(shim, { action: 'order', key: 'MCP_JOINED', text: 'Stop after this PR.' });
      assert.deepEqual([ordered.structuredContent.order.kind, ordered.structuredContent.order.by], ['pm', 'master-chief']);
      const orderId = ordered.structuredContent.order.id;
      assert.deepEqual((await missionCall(shim, { action: 'binding', session: 'mcp-sess-2' })).structuredContent.orders.map(o => o.id), [orderId]);
      const seen = await missionCall(shim, { action: 'seen', key: 'MCP_JOINED', order: orderId, session: 'mcp-sess-2' });
      assert.equal(seen.isError, false, seen.content[0].text);
      const resent = await missionCall(shim, { action: 'resent', key: 'MCP_JOINED', order: orderId });
      const stored = (await viewOf('MCP_JOINED')).orders.find(o => o.id === orderId);
      assert.deepEqual([stored.ackedAt, stored.resentAt], [seen.structuredContent.order.ackedAt, resent.structuredContent.order.resentAt]);
      assert.equal(typeof stored.ackedAt, 'string');

      const left = await missionCall(shim, { action: 'leave', key: 'MCP_JOINED', session: 'mcp-sess-2' });
      assert.equal(left.isError, false, left.content[0].text);
      assert.equal((await missionCall(shim, { action: 'binding', session: 'mcp-sess-2' })).structuredContent.key, null);
      // A shim that never joined: its first board, a new thread's.
      const fresh = spawnShim(baseEnv);
      try {
        const loose = (await fresh.request('tools/call', { name: 'ask', arguments: { title: 'Loose board', blocks: [NOTE] } })).result;
        assert.notEqual(loose.board, posted.board);
        assert.equal(JSON.parse(readFileSync(path.join(home, 'boards', `${loose.board}.json`), 'utf8')).mission ?? null, null, 'a board posted after the leave links to no mission');
      } finally {
        fresh.close();
      }
      const late = await missionCall(shim, { action: 'write', key: 'MCP_JOINED', session: 'mcp-sess-2', fields: { summary: 'written after leaving' } });
      assert.equal(late.isError, true);
      assert.match(late.content[0].text, /HTTP 409/);
      assert.equal((await viewOf('MCP_JOINED')).summary, 'after a clear', 'a session that left writes nothing');
    } finally {
      await missionCall(shim, { action: 'leave', key: 'MCP_JOINED', session: 'mcp-sess-2' });
      shim.close();
    }
  });

  // ADR 141: the board a shim reuses keeps the mission it first linked to, so a join or
  // leave through the tool starts the next ask on a board of its own.
  await check('a join or leave through the mission tool starts the next ask on a board of its own, linked to the mission the session holds now; joining the same mission again, or a join left pending a takeover, keeps the board', async () => {
    const shim = spawnShim(baseEnv);
    const boardsOf = async key => (await (await fetch(`${base}/api/mission/${key}`, { headers: missionHeaders })).json()).boards.map(b => b.id);
    const ask = async title => {
      const r = (await shim.request('tools/call', { name: 'ask', arguments: { title, blocks: [NOTE] } })).result;
      assert.equal(r.isError, false, r.content[0].text);
      return r.board;
    };
    const join = async key => assert.equal((await missionCall(shim, { action: 'join', key, session: 'follow-sess' })).structuredContent?.bound, true);
    try {
      await join('FOLLOW_A');
      const first = await ask('First mission round');
      await join('FOLLOW_A');
      assert.equal(await ask('Same mission round'), first, 'joining the mission it holds keeps the board');

      assert.equal((await missionCall(shim, { action: 'leave', key: 'FOLLOW_A', session: 'follow-sess' })).isError, false);
      await join('FOLLOW_B');
      const second = await ask('Next mission round');
      assert.notEqual(second, first);
      assert.deepEqual([await boardsOf('FOLLOW_A'), await boardsOf('FOLLOW_B')], [[first], [second]], 'each round links to the mission its session held');

      assert.equal((await missionCall(shim, { action: 'leave', key: 'FOLLOW_B', session: 'follow-sess' })).isError, false);
      const loose = await ask('Unbound round');
      assert.notEqual(loose, second);
      assert.equal(JSON.parse(readFileSync(path.join(home, 'boards', `${loose}.json`), 'utf8')).mission ?? null, null, 'after a leave the next board links to no mission');
      assert.deepEqual(await boardsOf('FOLLOW_B'), [second]);

      const held = await fetch(`${base}/api/mission/FOLLOW_C/join`, { method: 'POST', headers: writeHeaders(SECRET), body: JSON.stringify({ id: 'follow-holder' }) });
      assert.equal(held.status, 200);
      const pending = await missionCall(shim, { action: 'join', key: 'FOLLOW_C', session: 'follow-sess', takeover: true });
      assert.equal(pending.structuredContent.takeover, 'pending', pending.content[0].text);
      assert.equal(await ask('Round while the takeover waits'), loose, 'a join that bound nothing keeps the board');
    } finally {
      await fetch(`${base}/api/mission/FOLLOW_C/leave`, { method: 'POST', headers: writeHeaders(SECRET), body: JSON.stringify({ id: 'follow-holder' }) });
      for (const key of ['FOLLOW_A', 'FOLLOW_B', 'FOLLOW_C']) await missionCall(shim, { action: 'leave', key, session: 'follow-sess' });
      shim.close();
    }
  });

  await check('a write naming a session the mission is not bound to, its session having left, is a 409 that binds no one and writes nothing', async () => {
    const shim = spawnShim(baseEnv);
    try {
      assert.equal((await missionCall(shim, { action: 'join', key: 'MCP_ORPHAN', session: 'orphan-sess' })).isError, false);
      assert.equal((await missionCall(shim, { action: 'write', key: 'MCP_ORPHAN', session: 'orphan-sess', fields: { summary: 'its own' } })).isError, false);
      assert.equal((await missionCall(shim, { action: 'leave', key: 'MCP_ORPHAN', session: 'orphan-sess' })).isError, false);
      const before = await (await fetch(`${base}/api/mission/MCP_ORPHAN`, { headers: missionHeaders })).json();
      const chief = await missionCall(shim, { action: 'write', key: 'MCP_ORPHAN', session: 'chief-sess', fields: { summary: 'the Master Chief\'s' } });
      assert.equal(chief.isError, true);
      assert.match(chief.content[0].text, /HTTP 409.*not bound/);
      assert.deepEqual(await (await fetch(`${base}/api/mission/MCP_ORPHAN`, { headers: missionHeaders })).json(), before);
      assert.equal((await missionCall(shim, { action: 'binding', session: 'chief-sess' })).structuredContent.key, null);
    } finally {
      shim.close();
    }
  });

  // --- ask naming its mission (ADR 169) ------------------------------------------------

  await check('ask sends its mission argument with the post: the board links to that stored mission', async () => {
    assert.equal((await fetch(`${base}/api/mission/MCP_NAMED`, { method: 'POST', headers: writeHeaders(SECRET), body: JSON.stringify({ title: 'Named' }) })).status, 200);
    const shim = spawnShim(baseEnv);
    try {
      const r = (await shim.request('tools/call', { name: 'ask', arguments: { title: 'Named round', blocks: [NOTE], mission: 'MCP_NAMED' } })).result;
      assert.equal(r.isError, false, r.content[0].text);
      assert.equal(JSON.parse(readFileSync(path.join(home, 'boards', `${r.board}.json`), 'utf8')).mission, 'MCP_NAMED');
      const view = await (await fetch(`${base}/api/mission/MCP_NAMED`, { headers: missionHeaders })).json();
      assert.deepEqual(view.boards.map(b => b.id), [r.board]);
    } finally {
      shim.close();
    }
  });

  await check('an ask naming a malformed mission key, a key no mission is stored under, or a mission other than its session\'s bound one is refused naming the key, and writes no board', async () => {
    const shim = spawnShim(baseEnv);
    const refused = async (mission, message) => {
      const before = listBoardIds(home).size;
      const r = (await shim.request('tools/call', { name: 'ask', arguments: { title: 'Refused round', blocks: [NOTE], mission } })).result;
      assert.equal(r.isError, true, `${mission}: ${r.content[0].text}`);
      assert.ok(r.content[0].text.includes(message), r.content[0].text);
      assert.equal(listBoardIds(home).size, before, `${mission}: no board written`);
    };
    try {
      await refused('../etc', 'mission "../etc" is not a mission key: letters, digits, - and _, at most 80');
      await refused('MCP_NO_SUCH', 'mission "MCP_NO_SUCH" is not stored: name a mission the mission tool lists, or none');
      assert.equal((await fetch(`${base}/api/mission/MCP_NO_SUCH`, { headers: missionHeaders })).status, 404, 'no mission made');
      assert.equal((await missionCall(shim, { action: 'join', key: 'MCP_OWN', session: 'named-sess' })).structuredContent?.bound, true);
      await refused('MCP_NAMED', 'mission "MCP_NAMED" is not the posting session\'s: it is bound to mission "MCP_OWN". Name that one, or none');
    } finally {
      await missionCall(shim, { action: 'leave', key: 'MCP_OWN', session: 'named-sess' });
      shim.close();
    }
  });

  // ADR 131: the shim names the session it runs under, its parent process, so the board's
  // open round reaches that session's tab card. This check process is the shim's parent, and
  // every shim above shares it, so the round is read on a daemon of its own: a tab lists
  // every open round its pid posted. A Swedish locale makes `ps` print `tors 29 okt.`, so
  // the shim reads its parent's start in the C locale.
  for (const [locale, localeEnv] of [
    ['the inherited locale', {}],
    ['a Swedish locale', { LC_ALL: 'sv_SE.UTF-8', LC_TIME: 'sv_SE.UTF-8' }],
  ]) await check(`under ${locale}, a board the shim posts names its parent process and that process's UTC start, and a listed session with that pid and start shows the round in Needs you`, async () => {
    const tabHome = tempHome('session');
    const { server: tabServer, port: tabPort } = await startServer({ home: tabHome, port: 0 });
    const tabBase = `http://127.0.0.1:${tabPort}`;
    const asker = spawnShim({ ...baseEnv, ...localeEnv, CLAUDE_BOARD_HOME: tabHome, CLAUDE_BOARD_PORT: String(tabPort) });
    try {
      const asked = asker.request('tools/call', { name: 'ask', arguments: { title: 'A hand tab asks', blocks: [QUESTION] } });
      const boardId = await waitForNewBoardFile(tabHome, new Set());
      const stored = JSON.parse(readFileSync(path.join(tabHome, 'boards', `${boardId}.json`), 'utf8'));
      const { pid, procStart, id } = stored.session ?? {};
      assert.equal(pid, process.pid, 'the post names the shim\'s parent pid');
      assert.match(procStart, /^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\dZ$/);
      const startedAt = Date.now() - process.uptime() * 1000;
      assert.ok(Math.abs(Date.parse(procStart) - startedAt) < 2_000, `procStart ${procStart} is this process's start in UTC, ${new Date(startedAt).toISOString()}`);
      assert.equal(id, null, 'no session listed yet');

      const listed = await fetch(`${tabBase}/api/sessions`, {
        method: 'POST', headers: writeHeaders(SECRET),
        body: JSON.stringify({ intervalMs: 30_000, sessions: [{
          id: 'mcp-hand-tab', pid: process.pid, procStart, kind: 'interactive', jobId: null, cwd: process.cwd(),
          login: null, name: null, status: 'idle', reason: null,
        }] }),
      });
      assert.equal(listed.status, 200, await listed.text());
      const tab = (await (await fetch(`${tabBase}/api/missions`, { headers: missionHeaders })).json()).tabs.find(t => t.id === 'mcp-hand-tab');
      assert.equal(tab.state, 'needs-you');
      assert.deepEqual(tab.rounds, [{ board: boardId, round: 1, url: `${tabBase}/b/${boardId}` }]);

      await submitBoard(tabBase, boardId, { answers: [{ id: stored.blocks[0].id, status: 'answered', choice: 'Yes', note: '' }] }, tabHome);
      assert.equal((await asked).result.isError, false);
    } finally {
      asker.close();
      tabServer.close();
    }
  });
}

runMain('mcp', main, {
  cleanup: () => {
    if (server) server.close();
    for (const child of spawnedDaemons) {
      try { child.kill('SIGKILL'); } catch { /* already gone */ }
    }
    rmSync(home, { recursive: true, force: true });
    for (const dir of tempDirs) rmSync(dir, { recursive: true, force: true });
    rmSync(secretDir, { recursive: true, force: true });
  },
});
