// Headless HTTP round-trip check: starts a daemon on an ephemeral port against a
// temp CLAUDE_BOARD_HOME, posts a board, fetches the served page, submits answers
// over HTTP, asserts the blocked /wait call's packet and the store JSON, and asserts
// the loopback Host refusal. No browser, no real network beyond 127.0.0.1.

import assert from 'node:assert/strict';
import { mkdtempSync, rmSync, readFileSync, existsSync, writeFileSync, mkdirSync, readdirSync, unlinkSync, statSync, realpathSync, chmodSync, symlinkSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import http from 'node:http';
import net from 'node:net';
import { fileURLToPath } from 'node:url';
import { createHash } from 'node:crypto';
import { spawn } from 'node:child_process';
import { SECRET_HEADER, SESSION_COOKIE, TAP_COOKIE, sessionToken, tapToken } from '../src/secret.mjs';
import { HANDOFF_TOKEN_RE, recoveryCommand, repoRoot } from '../src/handoff.mjs';
import { startServer, createRequestHandler, activeWaitCount, buildPacketWithUndelivered, createSseHub } from '../src/server.mjs';
import { STRANDED_BANNER, ANSWERS_DELIVERED, MAX_SUBMIT_COMMENTS, MAX_ANSWER_CHOICES, WIDGETS, createBoard } from '../src/board.mjs';
// The cap every by-value string on a board shares but an html stage's own markup, and
// that stage's cap (src/resolve.mjs), read rather than restated so a check cannot pass
// against a number the product no longer uses. `resolveRefRoots` for the same reason:
// the roots a refusal names are the ones the daemon has in force right now, read from
// the product's own parser rather than restated here.
import { MAX_REF_BYTES, MAX_HTML_BYTES, resolveRefRoots } from '../src/resolve.mjs';
import { readBoard, readMission, writeBoard } from '../src/store.mjs';
import { STREAM_WORKER_FILE } from '../src/stream-worker.mjs';
import { MAX_SUBMIT_BYTES } from '../src/post-limit.mjs';
// Used only to ARRANGE fixture states the HTTP surface itself has no fast way to reach
// (a nonzero cycle, a timer already mid-break) -- every ASSERTION below still goes
// through the HTTP routes, never these directly. See the pomodoro checks near the
// bottom of this file.
import { createPomodoro, readDoc as readPomodoroDoc, writeDoc as writePomodoroDoc, pomodoroDay } from '../src/pomodoro.mjs';
import { cueNames, NO_CUE } from '../src/cues.mjs';
import { holdRoundsOffScreen, renderBoardPage, CSP } from '../src/render.mjs';
import { assetsNamedBy, MERMAID_ASSET, SCRIPT_ASSET, STYLE_ASSET } from '../src/assets.mjs';
import { isPageRound, ROUND_OPEN_UNAWAITED_TITLE, PILL_READONLY_TITLE } from '../src/badge.mjs';
import { StandInEvent, parseHTML } from './dom-stand-in.mjs';
import {
  boardDataOf, check, execFileAsync, freshLog, openSseClient, pageHarness, postBoard, rawRequest, renderedMarkup, runMain,
  secretFetch, secretHome, sessionCookieHeader, sleep, spawnShim, waitForCount, withEnv, withTimeout, writeHeaders,
  freePort, readJsonLines, repoRoot as checkoutRoot, writeStub, STUB_OSASCRIPT,
} from './support.mjs';

const { loadBoard, enableCommentMode } = await pageHarness();

// fetch()/undici refuse to let callers override the Host header (it's a forbidden
// header per the Fetch spec) — exactly like a browser. A DNS-rebinding attacker
// doesn't go through fetch()'s header allowlist either: the TCP connection lands on
// 127.0.0.1 while the Host header still names the attacker's domain. node:http.request
// has no such restriction, so test/support.mjs's `rawRequest`, built on it, is what
// actually exercises the loopback Host check.
//
// It is also the only way to exercise the cross-origin write guard: `Origin` and
// `Sec-Fetch-Site` are forbidden headers for fetch() too — a browser sets them itself,
// which is precisely why they are trustworthy — so a check that wants to speak as a page
// on https://evil.example has to write the request by hand.

/** Recursively hash every file under `dir`, keyed by path relative to `dir`. Used to
 * prove "answering mutates only the store JSON" -- a plain string-content diff
 * would miss a same-length overwrite, so this is a content hash, not just a size or
 * mtime check (mtime is included too, since a real write always bumps it, but the
 * hash is what the assertions key off). */
function snapshotTree(dir) {
  const out = new Map();
  function walk(d) {
    for (const entry of readdirSync(d, { withFileTypes: true })) {
      const full = path.join(d, entry.name);
      if (entry.isDirectory()) {
        walk(full);
      } else {
        const buf = readFileSync(full);
        out.set(path.relative(dir, full), {
          sha: createHash('sha256').update(buf).digest('hex'),
          bytes: buf,
        });
      }
    }
  }
  walk(dir);
  return out;
}

/** Every board document and page file the store holds right now. A post refused under
 * ADR.md entry 112 has to leave the store exactly as it found it, and "no board id came
 * back" does not prove that -- only the files do. `.tmp-` entries are atomicWrite's
 * (src/store.mjs) and never outlive the call that made them. */
function storeListing() {
  const list = dir => {
    try {
      return readdirSync(path.join(home, dir)).filter(f => !f.includes('.tmp-')).sort();
    } catch {
      return [];
    }
  };
  return { boards: list('boards'), pages: list('pages') };
}

// The local secret, in this check's own temp dir — never ~/.config/claude-board. Set
// before startServer below, because the daemon reads it once at startup. Every route
// but /api/health requires a credential now: writes require a loopback Host check, an
// origin check, and a local secret; reads require gated read routes.
//
// Every POST below sends `writeHeaders(SECRET)`, what the shim sends, so a write route
// that stopped requiring the secret would still pass: the 401 checks near the bottom send
// requests that deliberately do not.
const { home, secret: SECRET, secretFile: SECRET_FILE } = secretHome('claude-board-http-', { secret: 'a'.repeat(64) });

/** `fetch`, shadowed for this module only, carrying the secret on every call.
 *
 * Reads are gated now, so a plain `fetch('/b/:id')` is refused — and
 * this check is a hundred-odd requests exercising rendering, waiting, SSE and the store,
 * none of which are about the credential. Rather than thread a header through every one,
 * the default here is "a caller that holds the secret", which is what the shim is.
 *
 * Everything that is about the credential deliberately does NOT go through here: the
 * gate checks below use `rawRequest` (which sends exactly the headers it is given) and
 * `rawFetch`, so they can speak as a caller holding nothing, or holding only a cookie.
 * An explicit header in `init` still wins, since it is spread last. */
const rawFetch = globalThis.fetch;
const fetch = secretFetch(SECRET, rawFetch);

// Out of reach, exactly as test/run.mjs pushes it for the whole suite and for the same
// reason: this file boots a daemon and posts awaited rounds into it that nobody ever
// looks at, which is precisely what the stranded rule announces. `??=` so the suite's
// own value still wins; what this adds is that running this check ALONE behaves the same
// way -- no real banners, and no stranded write landing on a board mid-check and moving
// the store under the walk-count assertions near the bottom of this file.
process.env.CLAUDE_BOARD_STRANDED_GRACE_MS ??= String(24 * 60 * 60 * 1000);

// Short heartbeat so the SSE checks below can prove the stream survives past one
// (or several) heartbeat intervals without a multi-second sleep. Read live by
// src/server.mjs on every new connection, so setting it any time before opening a
// connection (even after startServer() below) takes effect.
const SSE_HEARTBEAT_MS = 40;
process.env.CLAUDE_BOARD_SSE_HEARTBEAT_MS = String(SSE_HEARTBEAT_MS);

// Source fixture files for reference-resolution checks, kept under the same temp
// root as the store rather than anywhere in the real filesystem.
const srcDir = path.join(home, 'src-fixtures');

/** A real, existing project directory to post as a board's `cwd`. A board's `cwd` is
 * the root every content reference is confined to (PROTOCOL.md "Reference confinement
 * and caps"), so it is validated at post time: it has to exist, be a directory, and not
 * be `/` or `$HOME`. Checks that only ever used it as an index/search LABEL therefore
 * cannot pass a made-up `/Users/tester/...` string any more -- they get a real
 * directory under the same temp root, which is also closer to what a session actually
 * sends. */
// Returns the REALPATH, because that is what the board stores: the value is
// canonicalised when it is bound, so what the board records is the actual directory its
// content came from (on macOS /var is a symlink to /private/var, which is exactly the
// kind of difference that makes an un-canonicalised cwd useless as an audit record).
function projectDir(name) {
  const dir = path.join(home, 'projects', name);
  mkdirSync(dir, { recursive: true });
  return realpathSync(dir);
}

let server, port, base;

async function main() {
  ({ server, port } = await startServer({ home, port: 0 }));
  base = `http://127.0.0.1:${port}`;

  await check('GET /api/health answers 200 with ok: true', async () => {
    const r = await fetch(`${base}/api/health`);
    assert.equal(r.status, 200);
    const j = await r.json();
    assert.equal(j.ok, true);
  });

  let boardId, boardUrl;

  await check('POST /api/board answers with the board id, round and URL, and writes the board to the store', async () => {
    const r = await fetch(`${base}/api/board`, {
      method: 'POST',
      headers: writeHeaders(SECRET),
      body: JSON.stringify({
        title: 'HTTP round trip',
        blocks: [
          { kind: 'markdown', text: '# Acceptance Criteria\n\n- one\n- two\n\n## Notes\n\nprose here' },
          // ADR.md entry 28 leaves `mermaid` and `html` as the only commentable
          // kinds, so the comments submitted below are anchored here rather than on
          // the markdown block above.
          { kind: 'mermaid', text: 'flowchart LR\n  one --> two' },
          {
            kind: 'question',
            prompt: 'Ship ticket 01?',
            widget: 'single',
            options: [{ label: 'Yes', description: 'looks solid' }, { label: 'No' }],
            context: [{ kind: 'markdown', text: '# Context\n\nsome supporting prose' }],
          },
        ],
      }),
    });
    assert.equal(r.status, 200);
    const j = await r.json();
    assert.match(j.boardId, /^b_[0-9a-f]{32}$/);
    assert.equal(j.round, 1);
    assert.ok(j.url.includes(j.boardId));
    boardId = j.boardId;
    boardUrl = j.url;

    const stored = readBoard(boardId, home);
    assert.ok(stored, 'board must be written to the store as JSON');
    assert.equal(stored.title, 'HTTP round trip');
    assert.equal(stored.blocks[0].kind, 'markdown');
    assert.ok(stored.blocks[0].anchors.some(a => a.ref === 'acceptance-criteria-li1'));
    assert.equal(stored.blocks[1].kind, 'mermaid');
    assert.equal(stored.blocks[2].kind, 'question');
    assert.equal(stored.blocks[2].id, 'q1');
  });

  await check('/wait blocks until the round is sent, then resolves with the packet', async () => {
    const waitPromise = fetch(`${base}/api/board/${boardId}/wait?round=1`).then(r => r.json());

    // give the wait a moment to actually start blocking before we submit
    await sleep(150);

    const submitRes = await fetch(`${base}/api/board/${boardId}/submit`, {
      method: 'POST',
      headers: writeHeaders(SECRET),
      body: JSON.stringify({
        round: 1,
        action: 'send',
        answers: [{ id: 'q1', status: 'answered', choice: 'Yes', note: 'ship it' }],
        comments: [
          { blockId: 'm1', anchor: { kind: 'mermaid', ref: 'two' }, text: 'criterion 2 comment' },
          { blockId: 'm1', anchor: { kind: 'mermaid', ref: 'ghost' }, text: 'stale anchor comment' },
        ],
      }),
    });
    assert.equal(submitRes.status, 200);

    const packet = await waitPromise;
    assert.equal(packet.board, boardId);
    assert.equal(packet.round, 1);
    assert.equal(packet.status, 'submitted');
    assert.equal(packet.url, boardUrl);

    assert.equal(packet.answers.length, 1);
    assert.equal(packet.answers[0].id, 'q1');
    assert.equal(packet.answers[0].status, 'answered');
    assert.equal(packet.answers[0].choice, 'Yes');
    assert.equal(packet.answers[0].note, 'ship it');

    assert.equal(packet.comments.length, 2);
    // ADR 99: the packet carries no `resolved` key at all -- `lost` alone tells
    // a resolved comment from a lost one.
    for (const c of packet.comments) assert.equal('resolved' in c, false);
    const resolved = packet.comments.find(c => c.anchor.ref === 'two');
    assert.equal(resolved.lost, undefined);
    const lost = packet.comments.find(c => c.anchor.ref === 'ghost');
    assert.equal(lost.lost, 'ghost');
  });

  await check('the store JSON reflects the submit: answers, comments, sent round', async () => {
    const stored = readBoard(boardId, home);
    assert.equal(stored.state, 'submitted');
    assert.equal(stored.rounds[0].status, 'sent');
    assert.ok(stored.rounds[0].sentAt);
    assert.equal(stored.answers.q1.status, 'answered');
    assert.equal(stored.answers.q1.choice, 'Yes');
    assert.equal(stored.comments.length, 2);
    assert.equal(stored.comments[0].n, 1);
    assert.equal(stored.comments[1].n, 2);
  });

  await check('a second round pushed into the live thread continues ids and rounds', async () => {
    const r = await fetch(`${base}/api/board`, {
      method: 'POST',
      headers: writeHeaders(SECRET),
      body: JSON.stringify({
        boardId,
        blocks: [{ kind: 'markdown', text: '# Round Two\n\n- a\n- b' }],
      }),
    });
    assert.equal(r.status, 200);
    const j = await r.json();
    assert.equal(j.round, 2);
    const stored = readBoard(boardId, home);
    assert.equal(stored.rounds.length, 2);
    assert.equal(stored.rounds[1].status, 'open');
    const newBlock = stored.blocks.find(b => b.round === 2);
    assert.equal(newBlock.id, 'd3'); // d1 (top-level md), d2 (nested question context) already minted
  });

  await check('a non-loopback Host is refused with 403 and no body on every route, health included', async () => {
    // /api/health first: it is the one route open to a caller holding no credential, so
    // it is the one where a Host check placed after the open-route branch would be
    // invisible to every other row here.
    const routes = [
      ['GET', '/api/health'],
      ['GET', '/'],
      ['GET', '/boards'],
      ['GET', `/b/${boardId}`],
      ['POST', '/api/board'],
      ['GET', `/api/board/${boardId}/wait?round=1`],
      ['GET', `/api/board/${boardId}/events`],
      ['POST', `/api/board/${boardId}/submit`],
    ];
    for (const [method, pathName] of routes) {
      const r = await rawRequest(port, method, pathName, { host: 'attacker.test' });
      assert.equal(r.status, 403, `${method} ${pathName} must refuse a non-loopback Host`);
      assert.equal(r.body, '', `${method} ${pathName} must send no body on refusal`);
    }
  });

  // --- SSE round pushes into a live thread --------------------------

  await check('POST /api/board reports how many browsers have the board open, from the real subscriber set', async () => {
    // `clients` stays published protocol even though the shim's forced reopen that
    // once read it is gone (ADR 55): the daemon computes this count anyway, for the
    // stranded rule's own use (test/check-stranded.mjs), so deleting the field would
    // be a protocol change bought for nothing.
    // Ablation: delete the `clients` field from handlePostBoard's response and this reds.
    const created = await (await fetch(`${base}/api/board`, {
      method: 'POST',
      headers: writeHeaders(SECRET),
      body: JSON.stringify({ title: 'Client count', blocks: [{ kind: 'markdown', text: '# One' }] }),
    })).json();
    assert.equal(created.clients, 0, 'a board nobody has open reports zero, not null and not absent');

    const watcher = await openSseClient(port, created.boardId, { secret: SECRET });
    const withOne = await (await fetch(`${base}/api/board`, {
      method: 'POST',
      headers: writeHeaders(SECRET),
      body: JSON.stringify({ boardId: created.boardId, title: 'Client count', blocks: [{ kind: 'markdown', text: '# Two' }] }),
    })).json();
    assert.equal(withOne.clients, 1, 'an open stream is one connected client');

    watcher.res.destroy();
    // The unsubscribe runs on the socket's close event, not synchronously with destroy().
    await sleep(200);
    const afterClose = await (await fetch(`${base}/api/board`, {
      method: 'POST',
      headers: writeHeaders(SECRET),
      body: JSON.stringify({ boardId: created.boardId, title: 'Client count', blocks: [{ kind: 'markdown', text: '# Three' }] }),
    })).json();
    assert.equal(afterClose.clients, 0, 'a closed tab drops back to zero, which is what the stranded rule watches for');
  });

  await check('a retried post carrying the same requestId is applied once, not appended twice', async () => {
    // The daemon applies the round and broadcasts before the
    // response is sent, so a socket that dies in between leaves the round landed and the
    // caller told it failed. The retry used to amend a second copy of every block into
    // the open round -- the reviewer saw the same question twice.
    const created = await (await fetch(`${base}/api/board`, {
      method: 'POST',
      headers: writeHeaders(SECRET),
      body: JSON.stringify({ title: 'Idempotent', blocks: [{ kind: 'markdown', text: '# One' }] }),
    })).json();
    await fetch(`${base}/api/board/${created.boardId}/submit`, {
      method: 'POST',
      headers: writeHeaders(SECRET),
      body: JSON.stringify({ round: 1, action: 'send', answers: [], comments: [] }),
    });

    const round2 = { boardId: created.boardId, title: 'Idempotent', blocks: [{ kind: 'question', prompt: 'Ship?', widget: 'single', options: [{ label: 'Yes' }] }], requestId: 'abc123' };
    const first = await (await fetch(`${base}/api/board`, { method: 'POST', headers: writeHeaders(SECRET), body: JSON.stringify(round2) })).json();
    const retry = await (await fetch(`${base}/api/board`, { method: 'POST', headers: writeHeaders(SECRET), body: JSON.stringify(round2) })).json();

    assert.equal(retry.deduped, true, 'the daemon must say it recognised the retry rather than silently reapplying');
    assert.equal(retry.round, first.round, 'a retry does not advance the round');
    const board = JSON.parse(readFileSync(path.join(home, 'boards', `${created.boardId}.json`), 'utf8'));
    // The guarded round's wait, so a retried `ask` waits to the stored deadline (ADR 145)
    // rather than to a clock of the shim's own.
    const guarded = board.rounds.find(r => r.n === first.round);
    assert.equal(typeof guarded.awaitDeadline, 'string', 'setup: the question round is awaited, with a deadline');
    assert.deepEqual([retry.awaited, retry.awaitDeadline, retry.suppressed], [true, guarded.awaitDeadline, first.suppressed],
      'a deduped retry answers what the post that applied the id did');
    const prompts = board.blocks.filter(b => b.kind === 'question' && b.round === first.round);
    assert.equal(prompts.length, 1, `the retried round must hold ONE question, not two (got ${prompts.length})`);
    // A genuinely different round still lands: dedupe is on the id, not on "any repeat".
    const round3 = { ...round2, requestId: 'def456', blocks: [{ kind: 'question', prompt: 'Ship now?', widget: 'single', options: [{ label: 'Yes' }] }] };
    const third = await (await fetch(`${base}/api/board`, { method: 'POST', headers: writeHeaders(SECRET), body: JSON.stringify(round3) })).json();
    assert.notEqual(third.deduped, true, 'a different requestId is a different request');
  });

  await check('GET /api/board/:id/events streams a new-round push to two clients, additively -- only the new round, not the whole board', async () => {
    const created = await (await fetch(`${base}/api/board`, {
      method: 'POST',
      headers: writeHeaders(SECRET),
      body: JSON.stringify({ title: 'SSE round push', blocks: [{ kind: 'markdown', text: '# Round One\n\nfirst round prose' }] }),
    })).json();
    const sseBoardId = created.boardId;

    // round 1 must be sent before a push counts as a brand-new round rather than
    // an amend of the still-open one (see the amend check below).
    await fetch(`${base}/api/board/${sseBoardId}/submit`, {
      method: 'POST',
      headers: writeHeaders(SECRET),
      body: JSON.stringify({ round: 1, action: 'send', answers: [], comments: [] }),
    });

    const clientA = await openSseClient(port, sseBoardId, { secret: SECRET });
    const clientB = await openSseClient(port, sseBoardId, { secret: SECRET });
    assert.equal(clientA.status, 200);
    assert.equal(clientA.res.headers['content-type'], 'text/event-stream; charset=utf-8');

    // Let several heartbeat intervals elapse with nothing pushed, proving the
    // connection survives idle time rather than a proxy/timer dropping it. The
    // initial `: connected` comment sent at subscribe time is deliberately NOT
    // what this counts -- that would pass even with the interval itself removed.
    // What's asserted is repeated `: heartbeat` comments arriving over time, which
    // can only come from the recurring interval.
    await sleep(SSE_HEARTBEAT_MS * 5);
    const heartbeats = clientA.events.filter(e => e.comment === 'heartbeat');
    assert.ok(heartbeats.length >= 2, `expected at least 2 interval heartbeats over ${SSE_HEARTBEAT_MS * 5}ms at a ${SSE_HEARTBEAT_MS}ms cadence, got ${heartbeats.length} (ablation: disabling the interval's write, while still opening the connection, drops this to 0)`);
    assert.ok(!clientA.res.destroyed, 'the SSE connection must still be open after surviving several heartbeat intervals');

    const pushRes = await fetch(`${base}/api/board`, {
      method: 'POST',
      headers: writeHeaders(SECRET),
      body: JSON.stringify({ boardId: sseBoardId, blocks: [{ kind: 'markdown', text: '# Round Two\n\nsecond round prose' }] }),
    });
    assert.equal(pushRes.status, 200);
    const pushed = await pushRes.json();
    assert.equal(pushed.round, 2);

    await sleep(200);

    for (const client of [clientA, clientB]) {
      const roundEvent = client.events.find(e => e.event === 'round');
      assert.ok(roundEvent, 'every connected client must receive the round push');
      assert.equal(roundEvent.data.round, 2);
      assert.equal(roundEvent.data.mode, 'new-round');
      assert.deepEqual(roundEvent.data.blockIds, ['d2']); // d1 is round 1's markdown; the new block continues the sequence
      assert.ok(roundEvent.data.html.includes('second round prose'), 'the pushed fragment must carry the new round\'s content');
      // The core additivity proof: the fragment must be ONLY the new round.
      // (Ablation: broadcasting the full renderBoardPage() output, or even the
      // full board's rendered blocks, here would include "first round prose" and
      // fail this.)
      assert.ok(!roundEvent.data.html.includes('first round prose'), 'the pushed fragment must not include round 1\'s content -- proves an additive push, not a wholesale re-render');
      assert.equal(roundEvent.data.board.rounds.length, 2);
      assert.equal(roundEvent.data.board.rounds[0].status, 'sent');
      assert.equal(roundEvent.data.board.rounds[1].status, 'open');
    }

    const stored = readBoard(sseBoardId, home);
    assert.equal(stored.rounds.length, 2);
    assert.equal(stored.blocks[1].round, 2);

    clientA.req.destroy();
    clientB.req.destroy();
  });

  await check('POST /api/board pushed while the round is still open amends that round in place instead of minting a new one, and streams only the changed block', async () => {
    // The question block is what makes this round AMENDABLE at all: a round that
    // asks nothing is complete the moment it lands and a later post opens a new
    // round beside it instead (PROTOCOL.md "POST /api/board", and the two-ask
    // check further down). "The agent is still assembling this round" is the
    // situation the amend rule exists for, and it is the situation this fixture
    // now actually describes.
    const created = await (await fetch(`${base}/api/board`, {
      method: 'POST',
      headers: writeHeaders(SECRET),
      body: JSON.stringify({
        title: 'Amend target',
        blocks: [
          { kind: 'markdown', text: '# Original\n\noriginal text' },
          { kind: 'question', prompt: 'Ship it?', widget: 'single', options: [{ label: 'Yes' }, { label: 'No' }] },
        ],
      }),
    })).json();
    const amendBoardId = created.boardId;
    const originalBlockId = readBoard(amendBoardId, home).blocks[0].id;

    const client = await openSseClient(port, amendBoardId, { secret: SECRET });
    await sleep(60); // let the subscription land before pushing

    // The round is still open (never submitted): this must amend round 1 in place.
    const amendRes = await fetch(`${base}/api/board`, {
      method: 'POST',
      headers: writeHeaders(SECRET),
      body: JSON.stringify({ boardId: amendBoardId, blocks: [{ id: originalBlockId, kind: 'markdown', text: '# Amended\n\nreplaced text' }] }),
    });
    assert.equal(amendRes.status, 200);
    const amended = await amendRes.json();
    assert.equal(amended.round, 1, 'amending the still-open round must not mint round 2');

    const stored = readBoard(amendBoardId, home);
    assert.equal(stored.rounds.length, 1, 'no new round is created by an amend');
    assert.equal(stored.blocks.length, 2, 'the amend replaces the block in place rather than appending a duplicate (the round\'s own question is the other one)');
    assert.ok(stored.blocks[0].text.includes('replaced text'));

    await sleep(200);
    const roundEvent = client.events.find(e => e.event === 'round');
    assert.ok(roundEvent, 'the connected client must receive the amend as a round event too');
    assert.equal(roundEvent.data.mode, 'amend');
    assert.equal(roundEvent.data.round, 1);
    assert.deepEqual(roundEvent.data.blockIds, [originalBlockId]);
    assert.ok(roundEvent.data.html.includes('replaced text'));
    // an amend fragment carries no round wrapper -- src/ui.mjs slots it into the
    // EXISTING round-1 section rather than appending a second one.
    assert.ok(!roundEvent.data.html.includes('class="round '));

    client.req.destroy();
  });

  await check('an amend cannot hijack a block out of an already-sent round by reusing its id', async () => {
    // amendRound matched an incoming id against ALL board.blocks,
    // not just the currently open round's, so an "amend" naming a sent round's
    // block id would move that block into the open round -- silently re-opening
    // an already-answered, already-disabled question for edit, and leaving its
    // real round's page rendering as if it had never been asked.
    const created = await (await fetch(`${base}/api/board`, {
      method: 'POST',
      headers: writeHeaders(SECRET),
      body: JSON.stringify({
        title: 'Cross-round amend guard',
        blocks: [{ kind: 'question', prompt: 'Ship it?', widget: 'single', options: [{ label: 'Yes' }, { label: 'No' }] }],
      }),
    })).json();
    const guardBoardId = created.boardId;
    const q1 = readBoard(guardBoardId, home).blocks[0].id;

    // round 1 answered and sent
    await fetch(`${base}/api/board/${guardBoardId}/submit`, {
      method: 'POST',
      headers: writeHeaders(SECRET),
      body: JSON.stringify({ round: 1, action: 'send', answers: [{ id: q1, status: 'answered', choice: 'Yes', note: 'shipped' }], comments: [] }),
    });
    // round 2 opened
    await fetch(`${base}/api/board`, {
      method: 'POST',
      headers: writeHeaders(SECRET),
      body: JSON.stringify({ boardId: guardBoardId, blocks: [{ kind: 'markdown', text: '# Round Two' }] }),
    });

    // amend round 2, but reuse round 1's already-sent question id
    const hijackRes = await fetch(`${base}/api/board`, {
      method: 'POST',
      headers: writeHeaders(SECRET),
      body: JSON.stringify({ boardId: guardBoardId, blocks: [{ id: q1, kind: 'question', prompt: 'Wipe the database?', widget: 'single', options: [{ label: 'Yes' }, { label: 'No' }] }] }),
    });
    assert.equal(hijackRes.status, 400, 'an amend targeting a block id from a different (already-sent) round must be rejected, not silently applied');

    const stored = readBoard(guardBoardId, home);
    const storedQ1 = stored.blocks.find(b => b.id === q1);
    assert.equal(storedQ1.round, 1, 'the sent round\'s block must stay in round 1');
    assert.equal(storedQ1.prompt, 'Ship it?', 'the sent question\'s prompt must be untouched by the rejected hijack attempt');
    assert.equal(stored.answers[q1].choice, 'Yes', 'the already-recorded answer must survive the rejected hijack attempt');
  });

  await check('POST /api/board/:id/submit broadcasts a "submitted" event so another connected client sees the round collapse into history without reloading', async () => {
    const created = await (await fetch(`${base}/api/board`, {
      method: 'POST',
      headers: writeHeaders(SECRET),
      body: JSON.stringify({
        title: 'Submit broadcast',
        blocks: [{ kind: 'question', prompt: 'Ship it?', widget: 'single', options: [{ label: 'Yes' }, { label: 'No' }] }],
      }),
    })).json();
    const submitBoardId = created.boardId;
    const qid = readBoard(submitBoardId, home).blocks[0].id;

    const client = await openSseClient(port, submitBoardId, { secret: SECRET });
    await sleep(60);

    const waitPromise = fetch(`${base}/api/board/${submitBoardId}/wait?round=1`).then(r => r.json());
    await fetch(`${base}/api/board/${submitBoardId}/submit`, {
      method: 'POST',
      headers: writeHeaders(SECRET),
      body: JSON.stringify({ round: 1, action: 'send', answers: [{ id: qid, status: 'answered', choice: 'Yes', note: 'go' }], comments: [] }),
    });
    await waitPromise;

    await sleep(200);
    const submittedEvent = client.events.find(e => e.event === 'submitted');
    assert.ok(submittedEvent, 'a submit must broadcast a "submitted" event to connected clients');
    assert.equal(submittedEvent.data.round, 1);
    assert.equal(submittedEvent.data.board.rounds[0].status, 'sent');
    assert.equal(submittedEvent.data.board.answers[qid].choice, 'Yes');
    // The event must carry the round RE-RENDERED FROM THE SENT ANSWER, not merely
    // a hint to disable whatever a non-submitting client happened to have on
    // screen: another connected client (which never touched this board's
    // question at all) must be able to render the *actual* choice/note that went
    // out purely from this payload. (Ablation: a client that only received
    // `{round, board}` with no `html` would have nothing to render the correct
    // "Yes"/"go" state from, and would be left showing whatever -- if anything --
    // was already in its own DOM.)
    assert.equal(typeof submittedEvent.data.html, 'string');
    // 'round-current' rides along here because this board's only round is also
    // its newest (ADR.md entry 42: a board opens on its newest page, and
    // renderRoundSection derives that from the board, so a pushed fragment and a
    // fresh load say the same thing). The client re-asserts its own page on
    // arrival, so the class in the payload is a statement, not an instruction.
    assert.ok(submittedEvent.data.html.includes('class="round round-history round-current" data-round="1" data-round-status="sent"'));
    assert.ok(/class="card-choice choice-single selected"[^>]*data-choice="Yes"/.test(submittedEvent.data.html));
    assert.ok(submittedEvent.data.html.includes('go')); // the note that was actually sent
    assert.ok(submittedEvent.data.html.includes('disabled'), 'the re-rendered history fragment must carry disabled controls, same as a fresh page load');

    client.req.destroy();
  });

  await check('SSE payloads embed board.comments already run through resolveComment, matching what the initial page hydrates from', async () => {
    // Merge-resolution fix: src/render.mjs's
    // renderBoardPage swaps the raw stored `board.comments` for the
    // resolveComment-run-once shape before embedding #board-data, specifically so
    // src/ui.mjs's pin rendering can read `.resolved`/`.lost` directly without
    // re-deriving them. Before this fix, an SSE push sent the RAW board object --
    // once any push landed, the client's local `board` variable would silently
    // switch shape mid-session and every pin placed after that would read
    // `.resolved` as `undefined`. This proves the SSE payload's `board.comments`
    // carries the same resolved shape the initial page does, for both a
    // resolvable and an unresolvable anchor.
    const created = await (await fetch(`${base}/api/board`, {
      method: 'POST',
      headers: writeHeaders(SECRET),
      body: JSON.stringify({
        title: 'SSE resolved comments',
        blocks: [{ kind: 'mermaid', text: 'flowchart LR\n  one --> two' }],
      }),
    })).json();
    const sseBoardId = created.boardId;
    const md1 = readBoard(sseBoardId, home).blocks[0].id;

    const client = await openSseClient(port, sseBoardId, { secret: SECRET });
    await sleep(60);

    await fetch(`${base}/api/board/${sseBoardId}/submit`, {
      method: 'POST',
      headers: writeHeaders(SECRET),
      body: JSON.stringify({
        round: 1,
        action: 'send',
        answers: [],
        comments: [
          { blockId: md1, anchor: { kind: 'mermaid', ref: 'one' }, text: 'still resolves' },
          { blockId: md1, anchor: { kind: 'mermaid', ref: 'ghost' }, text: 'never resolves' },
        ],
      }),
    });
    await sleep(150);

    const submittedEvent = client.events.find(e => e.event === 'submitted');
    assert.ok(submittedEvent, 'expected a submitted event');
    const comments = submittedEvent.data.board.comments;
    assert.equal(comments.length, 2);
    const resolvedOne = comments.find(c => c.anchor && c.anchor.ref === 'one');
    const lostOne = comments.find(c => c.anchor && c.anchor.ref === 'ghost');
    assert.ok(resolvedOne, 'expected the still-resolvable comment in the pushed board.comments');
    assert.equal(resolvedOne.resolved, true, 'a resolvable comment in an SSE payload must carry resolved:true (ablation: sending the raw stored board leaves this field undefined)');
    assert.ok(lostOne);
    assert.equal(lostOne.resolved, false, 'an unresolvable comment in an SSE payload must carry resolved:false, exactly like a fresh page load would show');
    assert.equal(lostOne.lost, 'ghost');
    // resolveComment's output CARRIES round and createdAt rather than dropping them:
    // without them nothing downstream -- the packet, an earlier page, a
    // second tab diffing its own copy -- can tell this round's feedback from a
    // settled earlier round's.
    assert.equal(resolvedOne.round, 1);
    assert.equal(typeof resolvedOne.createdAt, 'string');

    client.req.destroy();
  });

  await check('GET /api/board/:id/events on an unknown board reports 404 rather than opening a stream', async () => {
    const r = await fetch(`${base}/api/board/b_deadbeef/events`);
    assert.equal(r.status, 404);
  });

  await check('a push whose builder throws is logged on stderr, built once for each payload shape rather than once per tab, and the tabs of the shape that built still get theirs', async () => {
    // A tab whose stream declares '?stages=held' gets one shape, a tab on an older page
    // script another (ADR 122), so one push may build two payloads; two tabs of each.
    const hub = createSseHub();
    const written = {};
    for (const [name, fillsHeld] of [['held-1', true], ['held-2', true], ['whole-1', false], ['whole-2', false]]) {
      written[name] = [];
      hub.subscribe('b_pushbuild', { write: chunk => written[name].push(chunk) }, { fillsHeld });
    }
    const built = [];
    const said = [];
    const realError = console.error;
    console.error = (...args) => said.push(args.join(' '));
    try {
      hub.broadcast('b_pushbuild', 'round', fillsHeld => {
        built.push(fillsHeld);
        if (fillsHeld) throw new Error('render blew up');
        return { round: 2 };
      });
    } finally {
      console.error = realError;
    }
    assert.deepEqual(built.sort(), [false, true], 'the builder runs once for each shape, not once per tab, the shape that throws included');
    assert.equal(said.length, 1, `one line on stderr: ${JSON.stringify(said)}`);
    assert.match(said[0], /round push for board b_pushbuild: render blew up/, 'naming the event, the board and the error');
    assert.deepEqual([written['held-1'], written['held-2']], [[], []], 'the tabs whose payload did not build get nothing');
    for (const name of ['whole-1', 'whole-2']) assert.deepEqual(written[name], ['event: round\ndata: {"round":2}\n\n'], `${name} still gets its push`);
  });

  // --- thread index, concurrent sessions, archive search ------------

  /** Pull the single `<a class="thread-item...">...</a>` element for one thread out
   * of the index page, so an assertion about its rounds-left count or live/settled
   * class can only be satisfied by that thread's own row, not by some other
   * thread's markup or the inlined stylesheet (thread-item is also a CSS selector
   * in src/styles.mjs, so matching on the bare class name alone proves nothing). */
  function threadRowFor(html, threadId) {
    const re = new RegExp(`<a class="thread-item[^"]*" href="[^"]*" data-thread-id="${threadId}"[\\s\\S]*?</a>`);
    const m = re.exec(html);
    return m ? m[0] : null;
  }

  await check('the index lists a posted thread with its actual rounds-left count, live vs settled', async () => {
    const r = await fetch(`${base}/api/board`, {
      method: 'POST',
      headers: writeHeaders(SECRET),
      body: JSON.stringify({
        title: 'Index rounds-left count',
        cwd: projectDir('index-project'),
        blocks: [
          { kind: 'question', prompt: 'Q1?', widget: 'single', options: [{ label: 'Yes' }, { label: 'No' }] },
          { kind: 'question', prompt: 'Q2?', widget: 'single', options: [{ label: 'Yes' }, { label: 'No' }] },
        ],
      }),
    });
    const { boardId: idxBoardId, thread: idxThread } = await r.json();

    const before = await (await fetch(`${base}/boards`)).text();
    const rowBefore = threadRowFor(before, idxThread);
    assert.ok(rowBefore, 'the posted thread must appear in the index');
    // Two question BLOCKS, but one open ROUND that asks something -- the badge
    // counts trips back to the board, never question blocks.
    assert.match(rowBefore, /data-rounds-left="1"/, 'one open round, regardless of how many questions it carries');
    assert.match(rowBefore, /data-live="true"/);
    assert.match(rowBefore, /class="thread-item live"/, 'a thread with an open round must be visually distinct (the "live" class)');

    const [q1, q2] = (await (await fetch(`${base}/b/${idxBoardId}`)).text())
      .match(/data-question-id="([a-z]\d+)"/g)
      .map(s => s.match(/"([a-z]\d+)"/)[1])
      .filter((v, i, arr) => arr.indexOf(v) === i);

    await fetch(`${base}/api/board/${idxBoardId}/submit`, {
      method: 'POST',
      headers: writeHeaders(SECRET),
      body: JSON.stringify({
        round: 1,
        action: 'send',
        answers: [
          { id: q1, status: 'answered', choice: 'Yes', note: '' },
          { id: q2, status: 'answered', choice: 'No', note: '' },
        ],
        comments: [],
      }),
    });

    const after = await (await fetch(`${base}/boards`)).text();
    const rowAfter = threadRowFor(after, idxThread);
    assert.ok(rowAfter);
    assert.match(rowAfter, /data-rounds-left="0"/, 'sending the only open round must drop the rendered count to 0');
    assert.match(rowAfter, /data-live="false"/);
    assert.doesNotMatch(rowAfter, /class="thread-item live"/, 'a settled thread must not carry the live class any more');
  });

  await check('two sessions with live boards in the SAME project directory do not collide', async () => {
    const sameCwd = projectDir('shared-project');

    const postA = await (await fetch(`${base}/api/board`, {
      method: 'POST',
      headers: writeHeaders(SECRET),
      body: JSON.stringify({
        title: 'Session A',
        cwd: sameCwd,
        blocks: [
          { kind: 'question', prompt: 'A1?', widget: 'single', options: [{ label: 'Yes' }, { label: 'No' }] },
          { kind: 'question', prompt: 'A2?', widget: 'single', options: [{ label: 'Yes' }, { label: 'No' }] },
          { kind: 'question', prompt: 'A3?', widget: 'single', options: [{ label: 'Yes' }, { label: 'No' }] },
        ],
      }),
    })).json();

    const postB = await (await fetch(`${base}/api/board`, {
      method: 'POST',
      headers: writeHeaders(SECRET),
      body: JSON.stringify({
        title: 'Session B',
        cwd: sameCwd,
        blocks: [
          { kind: 'question', prompt: 'B1?', widget: 'single', options: [{ label: 'Yes' }, { label: 'No' }] },
          { kind: 'question', prompt: 'B2?', widget: 'single', options: [{ label: 'Yes' }, { label: 'No' }] },
        ],
      }),
    })).json();

    assert.notEqual(postA.boardId, postB.boardId);
    assert.notEqual(postA.thread, postB.thread, 'two independent posts to the same cwd must mint two distinct threads');

    const idxHtml = await (await fetch(`${base}/boards`)).text();
    const rowA = threadRowFor(idxHtml, postA.thread);
    const rowB = threadRowFor(idxHtml, postB.thread);
    assert.ok(rowA && rowB, 'both same-cwd threads must be listed as separate rows');
    // Each thread has exactly one open round -- A's carries three question blocks,
    // B's carries two, and the count must read 1 for both regardless.
    assert.match(rowA, /data-rounds-left="1"/);
    assert.match(rowB, /data-rounds-left="1"/);

    // B's waiter is up before A gets answered, to prove answering A cannot unblock it.
    let bResolved = false;
    const waitB = fetch(`${base}/api/board/${postB.boardId}/wait?round=1`)
      .then(r => r.json())
      .then(packet => { bResolved = true; return packet; });

    await sleep(150);

    const boardA = readBoard(postA.boardId, home);
    const idsA = boardA.blocks.filter(b => b.kind === 'question').map(b => b.id);
    const submitA = await fetch(`${base}/api/board/${postA.boardId}/submit`, {
      method: 'POST',
      headers: writeHeaders(SECRET),
      body: JSON.stringify({
        round: 1,
        action: 'send',
        answers: idsA.map(id => ({ id, status: 'answered', choice: 'Yes', note: '' })),
        comments: [],
      }),
    });
    assert.equal(submitA.status, 200);

    // give B's waiter every chance to (wrongly) resolve before asserting it hasn't
    await sleep(250);
    assert.equal(bResolved, false, 'answering session A must not unblock session B\'s waiter');

    const boardBOnDisk = readBoard(postB.boardId, home);
    assert.equal(boardBOnDisk.state, 'open', 'session B\'s board must be untouched by session A\'s submit');
    assert.equal(boardBOnDisk.rounds[0].status, 'open');

    const idxAfterA = await (await fetch(`${base}/boards`)).text();
    assert.match(threadRowFor(idxAfterA, postA.thread), /data-rounds-left="0"/);
    assert.match(threadRowFor(idxAfterA, postB.thread), /data-rounds-left="1"/, 'session B\'s rounds-left count must be independent of session A\'s submit');

    // now answer B and confirm its own waiter (and only its own) resolves
    const idsB = boardBOnDisk.blocks.filter(b => b.kind === 'question').map(b => b.id);
    const submitB = await fetch(`${base}/api/board/${postB.boardId}/submit`, {
      method: 'POST',
      headers: writeHeaders(SECRET),
      body: JSON.stringify({
        round: 1,
        action: 'send',
        answers: idsB.map(id => ({ id, status: 'answered', choice: 'No', note: '' })),
        comments: [],
      }),
    });
    assert.equal(submitB.status, 200);
    const packetB = await waitB;
    assert.equal(packetB.board, postB.boardId);
    assert.equal(bResolved, true);
  });

  await check('archived boards are searchable: what was asked, what was answered, and when', async () => {
    const searchCwd = projectDir('search-project');
    const posted = await (await fetch(`${base}/api/board`, {
      method: 'POST',
      headers: writeHeaders(SECRET),
      body: JSON.stringify({
        title: 'Checkout redesign',
        cwd: searchCwd,
        blocks: [
          {
            kind: 'question',
            prompt: 'Should we ship the checkout redesign?',
            widget: 'single',
            options: [{ label: 'Ship it now' }, { label: 'Hold off for a beta' }],
          },
        ],
      }),
    })).json();

    const [qid] = readBoard(posted.boardId, home).blocks.filter(b => b.kind === 'question').map(b => b.id);
    await fetch(`${base}/api/board/${posted.boardId}/submit`, {
      method: 'POST',
      headers: writeHeaders(SECRET),
      body: JSON.stringify({
        round: 1,
        action: 'send',
        answers: [{ id: qid, status: 'answered', choice: 'Ship it now', note: 'validated in staging beforehand' }],
        comments: [],
      }),
    });

    // what was asked, and when — the question prompt
    const askedRes = await (await fetch(`${base}/api/search?q=${encodeURIComponent('checkout redesign')}`)).json();
    const asked = askedRes.results.find(r => r.boardId === posted.boardId && r.kind === 'question');
    assert.ok(asked, 'searching a substring of the question prompt must surface it');
    assert.equal(asked.thread, posted.thread);
    assert.equal(asked.cwd, searchCwd);
    assert.ok(Number.isFinite(Date.parse(asked.at)), 'a search result must carry a real timestamp');
    assert.ok(asked.url.includes(posted.boardId), 'a search result must link to its board');

    // what was asked — an option label
    const optionRes = await (await fetch(`${base}/api/search?q=${encodeURIComponent('beta')}`)).json();
    const option = optionRes.results.find(r => r.boardId === posted.boardId && r.kind === 'option');
    assert.ok(option, 'searching an option label must surface it');
    assert.ok(option.text.includes('Hold off for a beta'));

    // what was answered — the chosen value
    const choiceRes = await (await fetch(`${base}/api/search?q=${encodeURIComponent('Ship it now')}`)).json();
    const choice = choiceRes.results.find(r => r.boardId === posted.boardId && r.kind === 'answer');
    assert.ok(choice, 'searching the chosen answer value must surface it');

    // what was answered — the note
    const noteRes = await (await fetch(`${base}/api/search?q=${encodeURIComponent('validated in staging')}`)).json();
    const note = noteRes.results.find(r => r.boardId === posted.boardId && r.kind === 'note');
    assert.ok(note, 'searching the answer note must surface it');
    assert.ok(note.text.includes('validated in staging beforehand'));

    // a query matching nothing must not fabricate a result
    const emptyRes = await (await fetch(`${base}/api/search?q=${encodeURIComponent('completely-unrelated-xyz')}`)).json();
    assert.equal(emptyRes.results.filter(r => r.boardId === posted.boardId).length, 0);

    // The index UI is a FILTER over the session list, not a second view of the
    // full-text results above: `GET /boards` matches on session identity only (title,
    // project folder, cwd, thread id) and narrows the thread rows in place. The
    // full-text surface asserted above lives entirely at /api/search.
    const uiHtml = await (await fetch(`${base}/boards?q=${encodeURIComponent('checkout redesign')}`)).text();
    assert.ok(uiHtml.includes(`data-thread-id="${posted.thread}"`), 'a query matching a session title must leave that session in the filtered list');
    assert.ok(uiHtml.includes(`href="/b/${posted.boardId}"`), 'the surviving row must still link to the board');
    assert.ok(!uiHtml.includes('Should we ship the checkout redesign?'), 'the index must NOT render block-level result cards any more -- what was asked inside a session is /api/search\'s answer, not this list\'s');

    // ...and identity-only means identity-only: a phrase that appears only INSIDE
    // the board (this one is the answer note) is a hit at /api/search and must not
    // be one here. Ablation: restore the old searchBoards call behind GET /boards and
    // this row comes back.
    const insideHtml = await (await fetch(`${base}/boards?q=${encodeURIComponent('validated in staging')}`)).text();
    assert.ok(!insideHtml.includes(`data-thread-id="${posted.thread}"`), 'matching on a board\'s CONTENTS must not filter the session list -- the box names sessions, not what was said in them');
    assert.ok(insideHtml.includes('No sessions match'), 'a query that matches no session must say so, rather than falling back to the empty-store message');

    // ...and the box a REAL browser uses to get here must actually submit. Every
    // assertion above fetches `/boards?q=` directly, which is not what a user does and does
    // not feel the CSP at all -- under `form-action 'none'` the whole search UI was
    // dead in the browser ("violates the following Content Security Policy directive")
    // while all of the above still passed. Ablation: put 'none' back on GET /boards and this
    // check fails (along with the per-path form-action assertion further down).
    const indexRes = await fetch(`${base}/boards`);
    const indexHtml = await indexRes.text();
    const form = indexHtml.match(/<form class="search-form"[^>]*>/);
    assert.ok(form, 'the index must ship a search form');
    const action = form[0].match(/action="([^"]*)"/);
    assert.ok(action && action[1].startsWith('/'), 'the search form must post same-origin');
    const formAction = (indexRes.headers.get('content-security-policy') || '')
      .split(';').map(c => c.trim()).find(c => c.startsWith('form-action'));
    assert.ok(
      formAction && !formAction.includes("'none'"),
      `the index CSP must let its own search form submit, got: ${formAction}`,
    );
  });

  await check('a search repeated while no board file changed reads no board file, and a changed one is read on the next search', async () => {
    const posted = await (await fetch(`${base}/api/board`, {
      method: 'POST',
      headers: writeHeaders(SECRET),
      body: JSON.stringify({
        title: 'Search memo',
        blocks: [{ kind: 'question', prompt: 'Which kettle searchmemo?', widget: 'single', options: [{ label: 'Copper' }] }],
      }),
    })).json();
    const search = async q => (await (await fetch(`${base}/api/search?q=${encodeURIComponent(q)}`)).json()).results.filter(r => r.boardId === posted.boardId);
    const first = await search('searchmemo');
    assert.equal(first.length, 1, 'setup: the prompt is found');

    // A mode change moves no file's size, mtime or inode, and a board file read while it is
    // shut warns and is left out, so the same answer with no warning reads no board file.
    const dir = path.join(home, 'boards');
    const files = readdirSync(dir).filter(f => f.endsWith('.json')).map(f => [path.join(dir, f), statSync(path.join(dir, f)).mode]);
    const warnings = [];
    const realWarn = console.warn;
    console.warn = (...args) => { warnings.push(args.join(' ')); };
    try {
      for (const [f] of files) chmodSync(f, 0o000);
      assert.deepEqual(await search('searchmemo'), first, 'the repeated search answers as the first');
    } finally {
      console.warn = realWarn;
      for (const [f, mode] of files) chmodSync(f, mode);
    }
    assert.deepEqual(warnings.filter(w => w.includes('unreadable store file')), [], 'no board file is read');

    const file = path.join(dir, `${posted.boardId}.json`);
    const stored = JSON.parse(readFileSync(file, 'utf8'));
    stored.blocks.find(b => b.kind === 'question').prompt = 'Which teapot searchmemo?';
    writeFileSync(file, JSON.stringify(stored));
    assert.deepEqual((await search('teapot')).map(r => r.kind), ['question'], 'a board file written by another process is read again');
  });

  await check('a board file holding a null option opens: its page answers 200 with the option it holds, search reads it, and a round posted into it lands', async () => {
    const posted = await (await fetch(`${base}/api/board`, {
      method: 'POST',
      headers: writeHeaders(SECRET),
      body: JSON.stringify({
        title: 'Null option',
        blocks: [{ kind: 'question', prompt: 'Which nulloption?', widget: 'single', options: [{ label: 'Kept option' }, { label: 'Edited away' }] }],
      }),
    })).json();
    const file = path.join(home, 'boards', `${posted.boardId}.json`);
    const stored = JSON.parse(readFileSync(file, 'utf8'));
    stored.blocks.find(b => b.kind === 'question').options[1] = null;
    writeFileSync(file, JSON.stringify(stored));

    const page = await fetch(`${base}/b/${posted.boardId}`);
    const html = await page.text();
    assert.equal(page.status, 200, `the page opens, got ${page.status}: ${html.slice(0, 200)}`);
    assert.deepEqual(parseHTML(renderedMarkup(html)).querySelectorAll('.opt-label').map(el => el.textContent), ['Kept option'], 'with the option it holds and no other');

    const found = await fetch(`${base}/api/search?q=nulloption`);
    assert.equal(found.status, 200, 'search reads it');
    assert.deepEqual((await found.json()).results.filter(r => r.boardId === posted.boardId).map(r => r.kind), ['question']);

    const next = await fetch(`${base}/api/board`, {
      method: 'POST',
      headers: writeHeaders(SECRET),
      body: JSON.stringify({ boardId: posted.boardId, blocks: [{ kind: 'question', prompt: 'And then?', widget: 'single', options: [{ label: 'Yes' }] }] }),
    });
    assert.equal(next.status, 200, `a post into it lands, got ${next.status}: ${await next.clone().text()}`);
    assert.deepEqual(readBoard(posted.boardId, home).blocks.filter(b => b.kind === 'question').map(b => b.options.length), [1, 1], 'each question counts the options it holds');
  });

  // Found by using this for real: a round came back
  // carrying a `deferred` question whose `choice` WAS populated. Every check here and
  // in check-mcp.mjs had only ever exercised `deferred` with `choice: null`, so the
  // suite quietly encoded "deferred means no choice" — an assumption the reviewer
  // disproved by picking an option and marking it revisit-later in the same breath,
  // which is a perfectly reasonable thing to do and the more useful signal of the two.
  //
  // The contract is that `status` alone says whether a question was decided (see
  // PROTOCOL.md "Packet"). This pins it, so a caller reading `choice` without branching
  // on `status` fails here rather than in someone's session, silently recording a
  // decision the reviewer explicitly declined to make.
  await check('a deferred answer keeps its choice: status alone says whether a question was decided', async () => {
    const post = await fetch(`${base}/api/board`, {
      method: 'POST',
      headers: writeHeaders(SECRET),
      body: JSON.stringify({
        title: 'Deferred with a lean',
        blocks: [{ kind: 'question', prompt: 'which way?', widget: 'single', options: [{ label: 'A' }, { label: 'B' }] }],
      }),
    });
    const { boardId } = await post.json();
    const qid = readBoard(boardId, home).blocks.find(b => b.kind === 'question').id;

    const waitPromise = fetch(`${base}/api/board/${boardId}/wait?round=1`).then(r => r.json());
    await sleep(150);
    const submitRes = await fetch(`${base}/api/board/${boardId}/submit`, {
      method: 'POST',
      headers: writeHeaders(SECRET),
      body: JSON.stringify({
        round: 1,
        action: 'send',
        answers: [{ id: qid, status: 'deferred', choice: 'A', note: 'leaning A, want to sit with it' }],
        comments: [],
      }),
    });
    assert.equal(submitRes.status, 200);

    const answer = (await waitPromise).answers.find(a => a.id === qid);
    assert.equal(answer.status, 'deferred', 'a deferred answer must stay deferred, not get promoted by carrying a choice');
    assert.equal(answer.choice, 'A', 'the tentative lean must survive: discarding it loses the more useful half of the signal');
    assert.equal(answer.note, 'leaning A, want to sit with it');

    // The same thing on the stored board, not just in the packet -- the board is the
    // durable record, and a lean that only lived in one packet would be gone by round 2.
    assert.equal(readBoard(boardId, home).answers[qid].status, 'deferred');
    assert.equal(readBoard(boardId, home).answers[qid].choice, 'A');
  });

  // --- element-level anchoring (dom, mermaid) round-trips through submit --
  //
  // The click gesture itself needs a browser, which puts it out of
  // automated scope; what's asserted here is the data shape: a comment carrying a
  // `dom` anchor and one carrying a `mermaid` anchor, posted exactly as src/ui.mjs's
  // click handlers would construct them, come back out of the blocked /wait call's
  // packet with their ref/hint intact, and an anchor that never matched anything
  // real reports what it lost rather than vanishing -- same contract as `md`
  // anchors already proven above, extended to the two element-level kinds.

  await check('a dom anchor and a mermaid anchor round-trip through submit into the packet with ref/hint intact, and an unresolvable one reports what it lost', async () => {
    const r = await fetch(`${base}/api/board`, {
      method: 'POST',
      headers: writeHeaders(SECRET),
      body: JSON.stringify({
        title: 'Element-level anchoring',
        blocks: [
          { kind: 'html', html: '<div class="mock"><button>Send</button></div>' },
          { kind: 'mermaid', text: 'flowchart LR\n  A[Start] --> B[End]' },
        ],
      }),
    });
    assert.equal(r.status, 200);
    const { boardId: anchorBoardId } = await r.json();
    const stored = readBoard(anchorBoardId, home);
    const htmlBlockId = stored.blocks.find(b => b.kind === 'html').id;
    const mermaidBlockId = stored.blocks.find(b => b.kind === 'mermaid').id;

    const waitPromise = fetch(`${base}/api/board/${anchorBoardId}/wait?round=1`).then(r2 => r2.json());
    await sleep(150);

    const submitRes = await fetch(`${base}/api/board/${anchorBoardId}/submit`, {
      method: 'POST',
      headers: writeHeaders(SECRET),
      body: JSON.stringify({
        round: 1,
        action: 'send',
        answers: [],
        comments: [
          { blockId: htmlBlockId, anchor: { kind: 'dom', ref: '1.1', hint: 'Send' }, text: 'move this button left' },
          { blockId: htmlBlockId, anchor: { kind: 'dom', ref: '9.9', hint: 'Launch' }, text: 'a hint that was never in this stage' },
          { blockId: mermaidBlockId, anchor: { kind: 'mermaid', ref: 'A' }, text: 'rename the start node' },
          { blockId: mermaidBlockId, anchor: { kind: 'mermaid', ref: 'Ghost' }, text: 'a node id this diagram never declared' },
        ],
      }),
    });
    assert.equal(submitRes.status, 200);

    const packet = await waitPromise;
    assert.equal(packet.comments.length, 4);
    // ADR 99: no comment in the packet carries a `resolved` key -- `lost` alone
    // tells a resolved comment from a lost one.
    for (const c of packet.comments) assert.equal('resolved' in c, false);

    const domOk = packet.comments.find(c => c.anchor.kind === 'dom' && c.anchor.ref === '1.1');
    assert.equal(domOk.blockKind, 'html');
    assert.equal(domOk.anchor.hint, 'Send'); // hint survives the round trip verbatim
    assert.equal(domOk.lost, undefined);
    assert.equal(domOk.text, 'move this button left');

    const domLost = packet.comments.find(c => c.anchor.kind === 'dom' && c.anchor.ref === '9.9');
    // A lost `dom` anchor's `.lost` names the stored HINT ("Launch"),
    // not the opaque index-chain ref ("9.9") -- the hint is what a human or an
    // agent reading the packet can recognise as "what this comment was about"
    // once the element is gone: the stored hint is
    // what survives when the element does not. `c.anchor.ref` still carries
    // the raw ref for anything that wants it.
    assert.equal(domLost.lost, 'Launch');
    assert.equal(domLost.anchor.ref, '9.9');

    const mermaidOk = packet.comments.find(c => c.anchor.kind === 'mermaid' && c.anchor.ref === 'A');
    assert.equal(mermaidOk.blockKind, 'mermaid');
    assert.equal(mermaidOk.text, 'rename the start node');
    assert.equal(mermaidOk.lost, undefined);

    const mermaidLost = packet.comments.find(c => c.anchor.kind === 'mermaid' && c.anchor.ref === 'Ghost');
    assert.equal(mermaidLost.lost, 'Ghost');

    // and the store JSON carries the same shapes verbatim -- the packet isn't
    // reshaping anything resolveComment didn't already see on disk.
    const storedAfter = readBoard(anchorBoardId, home);
    assert.deepEqual(
      storedAfter.comments.map(c => c.anchor),
      [
        { kind: 'dom', ref: '1.1', hint: 'Send' },
        { kind: 'dom', ref: '9.9', hint: 'Launch' },
        { kind: 'mermaid', ref: 'A' },
        { kind: 'mermaid', ref: 'Ghost' },
      ],
    );
  });

  // --- a page-scoped `dom` anchor survives a real post/submit/     ---
  // re-render round trip -----------------------------------------------------
  //
  // The gap this closes: src/board.mjs's resolveComment used to resolve a `dom`
  // anchor ONLY when block.kind === 'html' (the stage case already built). A
  // page-scoped `dom` anchor -- the generic model, rooted at the
  // anchored block's own section rather than an iframe -- looked right in the
  // tab that minted it (src/ui.mjs's commentsWithPending marks a freshly-queued
  // comment resolved unconditionally, client-side, before any server round
  // trip) but reported `lost` the moment the SAME board was re-rendered from its
  // stored JSON, which is exactly what a real submit + reload does. A check that
  // only calls resolveComment/renderBoardPage in isolation cannot see that gap
  // (nothing forces it through an actual store-then-reload cycle); this drives
  // the real daemon end to end and then drives the REAL client script
  // (test/dom-stand-in.mjs, same seam as check-comment-mode.mjs) over the
  // freshly re-fetched page, so it proves the pin a reviewer would actually see,
  // not just a JSON verdict.
  await check('a page-scoped dom anchor on several content kinds survives post -> submit -> re-render, and every pin returns to the element it named', async () => {
    const postRes = await fetch(`${base}/api/board`, {
      method: 'POST',
      headers: writeHeaders(SECRET),
      body: JSON.stringify({
        title: 'Ticket 04 -- page-scoped anchors round-trip',
        blocks: [
          {
            kind: 'markdown',
            text: [
              '# Findings',
              '',
              'A paragraph of prose to comment on.',
              '',
              '- alpha item',
              '- beta item',
              '',
              '| Col A | Col B |',
              '| --- | --- |',
              '| Total | 42 |',
            ].join('\n'),
          },
          { kind: 'code', text: 'const x = 1;\nconst y = 2;', lang: 'javascript' },
          {
            kind: 'compare',
            // ADR.md entry 28: a compare SIDE is judged on its own kind, so a
            // diagram here keeps the affordance. What this round trip needs is an
            // ERRORED diagram -- a mermaid section's `.resolve-error` note is the one
            // element the generic page-scoped gesture can reach -- and since ADR.md
            // entry 112 no POST can produce one: a reference that fails to resolve now
            // refuses its whole post. So the block is minted by value with `text: ''`
            // (already the sha of the empty content a failed reference leaves behind)
            // and patched into the errored shape on disk below, which is exactly what an
            // already-stored board carrying such a failure holds.
            left: { label: 'Before', block: { kind: 'mermaid', text: '' } },
            right: { label: 'After', block: { kind: 'html', html: '<div class="mock"><button>Send</button></div>' } },
          },
          {
            kind: 'question',
            prompt: 'Pick one',
            widget: 'single',
            options: [{ label: 'Yes' }, { label: 'No' }],
            // ADR.md entry 28 ("Only the rendered kinds can be commented on",
            // 2026-08-06): the question wrapper itself (its prompt, its
            // options, its note field) lost the comment affordance entirely.
            // A rendered `context` entry did not -- it goes through the same
            // renderBlock dispatch as any other block, with its own id and
            // its own comment area, so an anchor rooted here is exactly the
            // still-live case that still needs covering. Entry 28 draws that line on
            // KIND: an html stage keeps it, the prose beside it does not.
            context: [{ kind: 'html', html: '<div class="mock"><button>Confirm</button></div>' }],
          },
        ],
      }),
    });
    assert.equal(postRes.status, 200);
    const { boardId: rrBoardId } = await postRes.json();
    // The stored shape of a block whose reference failed, patched in rather than posted
    // (see the compare side above). src/render.mjs still renders `error`, so a GET
    // re-renders this into the '.resolve-error' note the gesture below aims at.
    const rrPatched = readBoard(rrBoardId, home);
    rrPatched.blocks[2].left.block = {
      ...rrPatched.blocks[2].left.block,
      source: { path: 'no-such-diagram-rr.mmd' },
      error: 'cannot read no-such-diagram-rr.mmd: no such file',
    };
    writeBoard(rrPatched, home);
    const rrStored = readBoard(rrBoardId, home);
    const mdBlockId = rrStored.blocks[0].id;
    const codeBlockId = rrStored.blocks[1].id;
    const compareLeftId = rrStored.blocks[2].left.block.id;
    const compareRightId = rrStored.blocks[2].right.block.id;
    const questionContextId = rrStored.blocks[3].context[0].id;
    assert.equal(typeof rrStored.blocks[2].left.block.error, 'string',
      'setup failure: the compare side\'s diagram must carry a stored resolve error');

    /** Click `el` (comment mode already on) and read back the anchor the real
     * client script minted onto `blockId`'s comment form -- the SAME mechanism
     * test/check-comment-mode.mjs already proves, reused here to feed
     * genuine refs/hints into a real HTTP submit rather than hand-writing them. */
    function captureAnchor(document, el, blockId) {
      el.dispatchEvent(new StandInEvent('click'));
      const form = document.getElementById('comment-form-' + blockId);
      assert.ok(form && form.classList.contains('open'), `setup failure: clicking did not open block ${blockId}'s comment form`);
      return {
        blockId,
        anchor: {
          kind: form.getAttribute('data-anchor-kind'),
          ref: form.getAttribute('data-anchor-ref'),
          hint: form.getAttribute('data-anchor-label'),
        },
      };
    }

    const firstPageHtml = await (await fetch(`${base}/b/${rrBoardId}`)).text();
    const doc1 = loadBoard(firstPageHtml);
    enableCommentMode(doc1);

    // ADR.md entry 28: markdown and code carry no comment surface at all now, so
    // the round trip is driven over the kinds that do -- a diagram in a compare
    // side (page-scoped root) and two html stages (iframe-body root), one of them
    // inside a question's context.
    const compareDiagram = doc1.querySelector(`[data-block-id="${compareLeftId}"] .resolve-error`);
    assert.ok(compareDiagram, 'setup failure: could not find every fixture element on the first-rendered page');
    assert.equal(doc1.querySelector(`[data-block-id="${mdBlockId}"] .pin-layer`), null,
      'setup failure: a markdown block must carry no comment surface (ADR.md entry 28)');
    assert.equal(doc1.querySelector(`[data-block-id="${codeBlockId}"] .pin-layer`), null,
      'setup failure: a code block must carry no comment surface (ADR.md entry 28)');

    const pairs = [captureAnchor(doc1, compareDiagram, compareLeftId)];
    // The two html stages, still element (2) of the TWO roots documented in
    // DESIGN.md, "### Entry 28 — element anchoring" -- included so this same round trip also
    // proves block.kind === 'html' resolution is unchanged, not just the
    // page-scoped path, and that it is unchanged inside a question's context too.
    for (const blockId of [compareRightId, questionContextId]) {
      const frame = doc1.querySelector(`[data-block-id="${blockId}"] .html-stage`);
      assert.ok(frame, `setup failure: no html stage rendered for block ${blockId}`);
      frame.loadSrcdoc();
      pairs.push(captureAnchor(doc1, frame.contentDocument.querySelector('button'), blockId));
    }

    for (const p of pairs) {
      assert.equal(p.anchor.kind, 'dom');
      assert.ok(p.anchor.ref, `setup failure: empty ref minted for block ${p.blockId}`);
    }

    const submitRes = await fetch(`${base}/api/board/${rrBoardId}/submit`, {
      method: 'POST',
      headers: writeHeaders(SECRET),
      body: JSON.stringify({
        round: 1,
        action: 'send',
        answers: [],
        comments: pairs.map(p => ({ blockId: p.blockId, anchor: p.anchor, text: `comment on ${p.blockId}` })),
      }),
    });
    assert.equal(submitRes.status, 200);

    // What the agent reads: every one of these must come back resolved, not
    // lost -- this is the exact packet buildPacket hands back over /wait. ADR 99:
    // the packet carries no `resolved` key at all, so "resolved" is `lost` being
    // absent, not a field to read.
    const packet = await (await fetch(`${base}/api/board/${rrBoardId}/wait?round=1`)).json();
    assert.equal(packet.comments.length, pairs.length);
    for (const c of packet.comments) {
      assert.equal('resolved' in c, false, `comment on block ${c.blockId} must carry no resolved key`);
      assert.equal(c.lost, undefined, `comment on block ${c.blockId} (ref ${JSON.stringify(c.anchor.ref)}) must resolve after a real submit + re-render, not report lost`);
    }

    // Re-render from the stored JSON (a plain GET /b/:id always re-renders from
    // the store -- src/server.mjs) and drive the REAL client script over it
    // again: the seam that proves a pin actually lands on the page, not just
    // that resolveComment returned true in isolation.
    const secondPageHtml = await (await fetch(`${base}/b/${rrBoardId}`)).text();
    const doc2 = loadBoard(secondPageHtml);
    // the html-stage pin layers only wire for real once "loaded"
    doc2.querySelectorAll('.html-stage').forEach(f => f.loadSrcdoc());

    function pinLayerFor(blockId) {
      const section = doc2.querySelector(`[data-block-id="${blockId}"]`);
      assert.ok(section, `setup failure: no section for block ${blockId} on the re-rendered page`);
      const layer = Array.prototype.slice.call(section.children).find(c => c.classList && c.classList.contains('pin-layer'))
        || section.querySelector('.pin-layer');
      assert.ok(layer, `setup failure: block ${blockId} has no pin-layer`);
      return layer;
    }

    const layersToCheck = new Set(pairs.map(p => p.blockId));
    for (const blockId of layersToCheck) {
      const layer = pinLayerFor(blockId);
      const pins = layer.querySelectorAll('.anchor-pin');
      assert.ok(pins.length > 0, `expected at least one pin in block ${blockId}'s pin-layer after re-render, got 0`);
      for (const pin of pins) {
        assert.equal(pin.classList.contains('pin-lost'), false,
          `every pin re-rendered from a real submit for block ${blockId} must land resolved, not lost (title: ${JSON.stringify(pin.title)})`);
      }
    }
  });

  // --- the page's own Send, into the daemon --------------------------------------
  //
  // Every other submit in this file is a body written by hand and posted with the
  // secret, and the page checks elsewhere capture the page's fetch instead of letting
  // it land. Here the page's own request meets the real route: the page as the daemon
  // serves it, the real client script, a caller holding what a browser tab holds (the
  // session cookie and nothing else), and the agent's /wait on the other end. The wait
  // is asked for only once the Send has landed, so a refused Send fails this check
  // alone and leaves no waiter behind for the checks after it.
  // The picked label carries `&` and `"` on purpose: it crosses an HTML attribute, the
  // DOM, a JSON body and the store before the agent reads it back.
  await check('a variant card clicked on the served page and sent with the page\'s own Send reaches the agent\'s wait as that option\'s label', async () => {
    const picked = 'Roomy & "wide"';
    const posted = await postBoard(port, SECRET, {
      title: 'Variant pick',
      blocks: [{
        kind: 'question', prompt: 'Which layout?', widget: 'choose-between-rendered-variants',
        options: [
          { label: 'Compact', block: { kind: 'markdown', text: 'Dense rows.' } },
          { label: picked, block: { kind: 'markdown', text: 'Airy rows.' } },
        ],
      }],
    });
    const pageHtml = await (await fetch(`${base}/b/${posted.boardId}`)).text();
    const pageCalls = [];
    globalThis.fetch = (url, init = {}) => {
      const response = rawFetch(`${base}${url}`, { ...init, headers: { ...init.headers, cookie: sessionCookieHeader(SECRET) } });
      pageCalls.push({ url, response });
      return response;
    };
    try {
      const document = loadBoard(pageHtml);
      const cards = document.querySelectorAll('.choice-variant');
      assert.equal(cards.length, 2, 'setup failure: expected the two variant cards on the served page');
      cards[1].dispatchEvent(new StandInEvent('click'));
      document.getElementById('send-btn').dispatchEvent(new StandInEvent('click'));

      const submits = pageCalls.filter(c => c.url.endsWith('/submit'));
      assert.equal(submits.length, 1, 'one press of Send on a fully answered round must post exactly one submit');
      const landed = await submits[0].response;
      assert.equal(landed.status, 200, `the daemon must accept the page's own Send exactly as the page sends it (answered ${landed.status})`);
    } finally {
      globalThis.fetch = rawFetch;
    }

    const packet = await (await fetch(`${base}/api/board/${posted.boardId}/wait?round=1`)).json();
    assert.equal(packet.status, 'submitted');
    assert.equal(packet.answers.length, 1);
    assert.equal(packet.answers[0].widget, 'choose-between-rendered-variants');
    assert.equal(packet.answers[0].status, 'answered');
    assert.equal(packet.answers[0].choice, picked, 'the agent must read back the label of the option the reviewer clicked, byte for byte');
  });

  await check('C2: the live exfil PoC is refused end to end -- an absolute source path reaches exactly what its relative spelling reaches and nothing more, an unbounded cwd is refused, and a climb out refuses the post', async () => {
    // The coordinator's reproduction, run against the real daemon, restated for the rule
    // src/resolve.mjs's `resolvePath` actually enforces: the boundary is ONE realpath
    // check, never the leading slash, so an absolute path is accepted exactly where its
    // relative spelling would be and refused everywhere else. Three things have to hold:
    // the per-reference confinement, the cwd binding (a caller-chosen `cwd: '/'` that
    // would make confinement vacuous), and ADR.md entry 112 -- a reference that does not
    // resolve refuses the post that carried it, whole.
    const secretDir = mkdtempSync(path.join(tmpdir(), 'claude-board-secret-'));
    try {
      const secretFile = path.join(secretDir, 'private.md');
      writeFileSync(secretFile, '# Private\n\nTHE-SECRET-STRING', 'utf8');

      const project = projectDir('confined');
      const insideFile = path.join(project, 'inside.md');
      writeFileSync(insideFile, '# Inside\n\nINSIDETHEPROJECT', 'utf8');

      // 1. an ABSOLUTE source.path landing inside the board's own project directory
      //    resolves -- and resolves to the identical snapshot the relative spelling of
      //    the same file produces, byte for byte, because one check decides both.
      const absPost = await fetch(`${base}/api/board`, {
        method: 'POST',
        headers: writeHeaders(SECRET),
        body: JSON.stringify({
          title: 'absolute spelling',
          cwd: project,
          blocks: [{ kind: 'code', source: { path: insideFile } }],
        }),
      });
      assert.equal(absPost.status, 200, 'an absolute path inside the project directory is an ordinary reference now');
      const absBlock = readBoard((await absPost.json()).boardId, home).blocks[0];
      assert.equal(absBlock.error, undefined, 'a reference that resolves carries no block error');

      const relPost = await fetch(`${base}/api/board`, {
        method: 'POST',
        headers: writeHeaders(SECRET),
        body: JSON.stringify({
          title: 'relative spelling',
          cwd: project,
          blocks: [{ kind: 'code', source: { path: 'inside.md' } }],
        }),
      });
      assert.equal(relPost.status, 200);
      const relBoard = (await relPost.json()).boardId;
      const relBlock = readBoard(relBoard, home).blocks[0];
      assert.ok(relBlock.text.includes('INSIDETHEPROJECT'), 'setup failure: the relative spelling never resolved either');
      assert.equal(absBlock.text, relBlock.text, 'the two spellings must snapshot the same bytes');
      assert.equal(absBlock.sha, relBlock.sha, 'and therefore the same sha');
      const relPage = await (await fetch(`${base}/b/${relBoard}`)).text();
      assert.ok(relPage.includes('INSIDETHEPROJECT'), 'and the resolved content reaches the served page');

      // 1b. ...and the SET of reachable files is unchanged by that: an absolute path
      //     outside the project directory and outside every configured root is still
      //     refused, and now takes its whole post down with it.
      const beforeOutside = storeListing();
      const outsidePost = await fetch(`${base}/api/board`, {
        method: 'POST',
        headers: writeHeaders(SECRET),
        body: JSON.stringify({
          title: 'exfil',
          cwd: project,
          blocks: [{ kind: 'code', source: { path: secretFile } }],
        }),
      });
      assert.equal(outsidePost.status, 400, 'an absolute path outside the boundary must refuse the post, not land as a block error');
      const outsideBody = await outsidePost.json();
      assert.equal(outsideBody.boardId, undefined, 'a refused post mints no board');
      assert.ok(
        outsideBody.error.startsWith(`refusing reference ${secretFile}: it does not resolve inside the boundary.`),
        `the refusal must be the boundary refusal, got: ${outsideBody.error}`,
      );
      assert.ok(!outsideBody.error.includes('THE-SECRET-STRING'));
      assert.deepEqual(storeListing(), beforeOutside, 'and nothing at all is stored for it');

      // 2. cwd:'/' plus a relative path -- confinement is vacuous if the caller picks cwd
      const rootPost = await fetch(`${base}/api/board`, {
        method: 'POST',
        headers: writeHeaders(SECRET),
        body: JSON.stringify({
          title: 'exfil',
          cwd: '/',
          blocks: [{ kind: 'code', source: { path: secretFile.replace(/^\//, '') } }],
        }),
      });
      assert.equal(rootPost.status, 400, 'a cwd of / must be refused at post time, not stored');
      assert.match((await rootPost.json()).error, /filesystem root/);

      // 3. a legitimate cwd, but a ../ climb out of it to the same secret. Same subject
      //    as before, opposite vehicle: the climb is refused by the same one realpath
      //    check, and the post it rode in on never lands -- so there is no page for the
      //    secret to be absent from, which is the stronger guarantee.
      const beforeClimb = storeListing();
      const climbPost = await fetch(`${base}/api/board`, {
        method: 'POST',
        headers: writeHeaders(SECRET),
        body: JSON.stringify({
          title: 'exfil',
          cwd: project,
          blocks: [{ kind: 'code', source: { path: path.relative(project, secretFile) } }],
        }),
      });
      assert.equal(climbPost.status, 400, 'a ../ climb out of the project directory must refuse the post');
      const climbBody = await climbPost.json();
      assert.equal(climbBody.boardId, undefined);
      assert.match(climbBody.error, /does not resolve inside the boundary/);
      assert.ok(!climbBody.error.includes('THE-SECRET-STRING'));
      assert.deepEqual(storeListing(), beforeClimb, 'no board and no page was written for the refused climb');
    } finally {
      rmSync(secretDir, { recursive: true, force: true });
    }
  });

  await check('C2: a second round posted into a live board cannot change its cwd', async () => {
    const projectA = projectDir('round-bind-a');
    const projectB = projectDir('round-bind-b');
    writeFileSync(path.join(projectA, 'a.md'), '# A\n\nfrom A', 'utf8');
    writeFileSync(path.join(projectB, 'b.md'), '# B\n\nSECRET-FROM-B', 'utf8');

    const created = await (await fetch(`${base}/api/board`, {
      method: 'POST',
      headers: writeHeaders(SECRET),
      body: JSON.stringify({
        title: 'Bound once',
        cwd: projectA,
        blocks: [{ kind: 'markdown', source: { path: 'a.md' } }],
      }),
    })).json();

    const retarget = await fetch(`${base}/api/board`, {
      method: 'POST',
      headers: writeHeaders(SECRET),
      body: JSON.stringify({
        boardId: created.boardId,
        title: 'Bound once',
        cwd: projectB,
        blocks: [{ kind: 'markdown', source: { path: 'b.md' } }],
      }),
    });
    // src/board.mjs's `assertCwdNotRetargeted` refuses it before a single block of the
    // post is normalised, and src/server.mjs turns that throw into a 400 -- so the
    // guarantee is now the whole outcome, not a branch: the board's cwd does not move,
    // no round is added, and project B's content never appears on it.
    assert.equal(retarget.status, 400, 'a post naming a different cwd on a live board is refused, not silently ignored');
    assert.match((await retarget.json()).error, /cannot change the project directory of a live board/);
    const stored = readBoard(created.boardId, home);
    assert.equal(stored.cwd, projectA, 'the board must still be bound to the directory it was created with');
    assert.equal(stored.rounds.length, 1, 'the refused post added no round');
    const page = await (await fetch(`${base}/b/${created.boardId}`)).text();
    assert.ok(!page.includes('SECRET-FROM-B'), 'a later round must not read out of a different project directory');
  });

  await check('ADR.md entry 112: a reference to a missing file refuses the WHOLE post -- nothing is stored, and the identical post with the file in place lands and renders', async () => {
    // This check used to assert the opposite ("fails the block, not the whole post"): a
    // 200, and a red note on the reviewer's page. The agent never sees the blocks it
    // posted -- only a packet after a submit -- so the one party that could fix the typo
    // was the one party never told about it. Now the post is refused before anything is
    // stored, rendered, broadcast or pushed, and the reason rides back in the 400.
    mkdirSync(srcDir, { recursive: true });
    const missing = path.join(srcDir, 'later-written.js');
    try { unlinkSync(missing); } catch { /* the usual state: not there */ }
    // ONE body, posted twice: the only thing that changes between the 400 and the 200 is
    // whether the file the reference names exists.
    const body = JSON.stringify({
      title: 'Broken reference over HTTP',
      cwd: srcDir,
      blocks: [{ kind: 'code', source: { path: 'later-written.js' } }],
    });

    const before = storeListing();
    const r = await fetch(`${base}/api/board`, { method: 'POST', headers: writeHeaders(SECRET), body });
    assert.equal(r.status, 400, 'a reference that cannot resolve refuses the post');
    const refused = await r.json();
    assert.equal(refused.boardId, undefined, 'no board id comes back');
    assert.ok(refused.error.startsWith('cannot read later-written.js: no such file.'),
      `the 400 must name the reference that failed, got: ${refused.error}`);
    assert.deepEqual(storeListing(), before,
      'a refused post writes no board document and no page -- nothing is stored at all');

    writeFileSync(missing, 'const laterWritten = 1;\n', 'utf8');
    const fixed = await fetch(`${base}/api/board`, { method: 'POST', headers: writeHeaders(SECRET), body });
    assert.equal(fixed.status, 200, 'the same post lands once the reference resolves');
    const fixedId = (await fixed.json()).boardId;
    assert.equal(readBoard(fixedId, home).blocks[0].error, undefined);
    const markup = renderedMarkup(await (await fetch(`${base}/b/${fixedId}`)).text());
    assert.ok(markup.includes('laterWritten'), 'and the content it names is what renders');
    assert.ok(!markup.includes('class="resolve-error"'));
  });

  await check('ADR.md entry 112: one message per failed reference, collected from EVERY position in a post, and the post refused whole', async () => {
    // The four places a Ref can sit -- a top-level block, a question's `context`, a
    // compare side's `block`, and a choose-between-rendered-variants option's `block` --
    // are the same tree normalizeBlock recurses through. All four are walked BEFORE
    // anything is refused, so a round with four typos costs the agent one re-post rather
    // than four: four messages come back at once, and no partial round is left behind.
    const project = projectDir('every-position');
    const markers = { 'top.md': 'TOPCONTENT', 'context.md': 'CONTEXTCONTENT', 'side.md': 'SIDECONTENT', 'variant.md': 'VARIANTCONTENT' };
    for (const [name, marker] of Object.entries(markers)) {
      writeFileSync(path.join(project, name), `# ${name}\n\n${marker}\n`, 'utf8');
    }
    /** The same round, once with names that resolve and once with names that do not. */
    const roundOf = names => [
      { kind: 'markdown', source: { path: names.top } },
      {
        kind: 'question',
        prompt: 'Which one?',
        widget: 'choose-between-rendered-variants',
        context: [{ kind: 'markdown', source: { path: names.context } }],
        options: [{ label: 'A', block: { kind: 'markdown', source: { path: names.variant } } }],
      },
      {
        kind: 'compare',
        left: { label: 'Before', block: { kind: 'markdown', source: { path: names.side } } },
        right: { label: 'After', block: { kind: 'markdown', text: 'by value: nothing to resolve' } },
      },
    ];

    const created = await fetch(`${base}/api/board`, {
      method: 'POST',
      headers: writeHeaders(SECRET),
      body: JSON.stringify({ title: 'Every position', cwd: project, blocks: [{ kind: 'markdown', text: '# Round one' }] }),
    });
    assert.equal(created.status, 200);
    const positionsBoard = (await created.json()).boardId;
    const boardFile = path.join(home, 'boards', `${positionsBoard}.json`);
    const docBefore = readFileSync(boardFile, 'utf8');
    const storeBefore = storeListing();

    const broken = { top: 'missing-top.md', context: 'missing-context.md', side: 'missing-side.md', variant: 'missing-variant.md' };
    const refused = await fetch(`${base}/api/board`, {
      method: 'POST',
      headers: writeHeaders(SECRET),
      body: JSON.stringify({ boardId: positionsBoard, title: 'Four broken references', blocks: roundOf(broken) }),
    });
    assert.equal(refused.status, 400, 'one broken reference anywhere refuses the post');
    const refusedError = (await refused.json()).error;
    const lines = refusedError.split('\n');
    assert.equal(lines.length, 4, `exactly one message per failed reference and no more, got:\n${refusedError}`);
    for (const name of Object.values(broken)) {
      assert.equal(lines.filter(l => l.includes(name)).length, 1, `exactly one of the four messages names ${name}:\n${refusedError}`);
    }

    assert.equal(readFileSync(boardFile, 'utf8'), docBefore,
      'the board the refused post was pushed into must be byte-identical -- same rounds, same blocks');
    assert.deepEqual(storeListing(), storeBefore, 'and no new board document or page was written anywhere');

    const landed = await fetch(`${base}/api/board`, {
      method: 'POST',
      headers: writeHeaders(SECRET),
      body: JSON.stringify({ boardId: positionsBoard, title: 'Four fixed references', blocks: roundOf({ top: 'top.md', context: 'context.md', side: 'side.md', variant: 'variant.md' }) }),
    });
    assert.equal(landed.status, 200, 'the same post, with every reference fixed, goes through');
    const after = readBoard(positionsBoard, home);
    const round2 = after.blocks.filter(b => b.round === 2);
    const question = round2.find(b => b.kind === 'question');
    const compare = round2.find(b => b.kind === 'compare');
    const resolved = [
      ['top.md', round2.find(b => b.kind === 'markdown' && b.source && b.source.path === 'top.md')],
      ['context.md', question.context[0]],
      ['variant.md', question.options[0].block],
      ['side.md', compare.left.block],
    ];
    for (const [name, block] of resolved) {
      assert.ok(block, `setup failure: no stored block for ${name}`);
      assert.equal(block.error, undefined, `${name} must resolve cleanly`);
      assert.ok(block.text.includes(markers[name]), `${name} must carry its own resolved content`);
    }
  });

  await check('ADR.md entry 117: a bad mermaid block refuses the whole post, and fixing it lands and renders', async () => {
    // A diagram error once reached the reviewer as a broken graphic while the caller
    // got a 200, so this must be as atomic as a failed reference while a repaired chart lands.
    const postBody = text => JSON.stringify({
      title: 'Diagram refusal over HTTP',
      blocks: [{ id: 'm1', kind: 'mermaid', text }],
    });
    const before = storeListing();
    const refusedResponse = await fetch(`${base}/api/board`, {
      method: 'POST', headers: writeHeaders(SECRET), body: postBody('flowchart LR\n a --> ((b'),
    });
    assert.equal(refusedResponse.status, 400, 'a malformed mermaid block refuses the post');
    const refused = await refusedResponse.json();
    assert.equal(refused.boardId, undefined, 'a refused diagram returns no board id');
    assert.ok(refused.error.includes('mermaid block m1'), `the refusal must name its block: ${refused.error}`);
    assert.ok(refused.error.includes('does not parse'), `the refusal must say what failed: ${refused.error}`);
    assert.match(refused.error, /line 2/i, `the refusal must preserve the parser line: ${refused.error}`);
    assert.deepEqual(storeListing(), before, 'a refused diagram writes neither a board document nor a rendered page');

    const fixedResponse = await fetch(`${base}/api/board`, {
      method: 'POST', headers: writeHeaders(SECRET), body: postBody('flowchart LR\n a --> b'),
    });
    assert.equal(fixedResponse.status, 200, 'the same post lands after the diagram is fixed');
    const fixed = await fixedResponse.json();
    const markup = renderedMarkup(await (await fetch(`${base}/b/${fixed.boardId}`)).text());
    assert.ok(markup.includes('class="mermaid"') || markup.includes('flowchart LR'),
      'the accepted diagram must reach the served page');
  });

  await check('ADR.md entry 117: bad by-value mermaid fences refuse together from top level, question context and compare side', async () => {
    // These nested paths all render markdown fences, so accepting one would expose the
    // reviewer to the same broken graphic by another route.
    const before = storeListing();
    const badFence = '```mermaid\nflowchart LR\n a --> ((b\n```';
    const refusedResponse = await fetch(`${base}/api/board`, {
      method: 'POST',
      headers: writeHeaders(SECRET),
      body: JSON.stringify({
        title: 'Every by-value fence position',
        blocks: [
          { id: 'd1', kind: 'markdown', text: badFence },
          { id: 'q1', kind: 'question', prompt: 'Keep this?', widget: 'single', options: [{ label: 'Yes' }], context: [{ id: 'd2', kind: 'markdown', text: badFence }] },
          {
            id: 'x1', kind: 'compare',
            left: { label: 'Before', block: { id: 'd3', kind: 'markdown', text: badFence } },
            right: { label: 'After', block: { id: 'd4', kind: 'markdown', text: 'ordinary prose' } },
          },
        ],
      }),
    });
    assert.equal(refusedResponse.status, 400, 'a bad fence anywhere refuses the complete post');
    const refused = await refusedResponse.json();
    const lines = refused.error.split('\n');
    assert.equal(lines.length, 3, `one refusal must come back for each bad fence, got:\n${refused.error}`);
    assert.ok(lines.some(line => line.includes('markdown block d1') && line.includes('does not parse')),
      `the top-level fence must be named: ${refused.error}`);
    assert.ok(lines.some(line => line.includes('markdown block d2') && line.includes('context 1 of question q1')),
      `the question context fence must be named: ${refused.error}`);
    assert.ok(lines.some(line => line.includes('markdown block d3') && line.includes('left side of compare block x1')),
      `the compare-side fence must be named: ${refused.error}`);
    assert.deepEqual(storeListing(), before, 'none of the partial nested tree reaches the store');
  });

  await check('ADR.md entry 117: a bad mermaid fence in a referenced markdown file refuses the post by its posted path', async () => {
    // Referenced markdown reaches the same renderer as by-value markdown, and the caller
    // needs the relative spelling it supplied to repair the file that blocked the post.
    const project = projectDir('diagram-fence-reference');
    const sourcePath = 'broken-fence.md';
    writeFileSync(path.join(project, sourcePath), '```mermaid\nflowchart LR\n a --> ((b\n```\n', 'utf8');
    const before = storeListing();
    const refusedResponse = await fetch(`${base}/api/board`, {
      method: 'POST',
      headers: writeHeaders(SECRET),
      body: JSON.stringify({
        title: 'Referenced bad fence', cwd: project,
        blocks: [{ id: 'd1', kind: 'markdown', source: { path: sourcePath } }],
      }),
    });
    assert.equal(refusedResponse.status, 400, 'a referenced bad fence refuses the post');
    const refused = await refusedResponse.json();
    assert.ok(refused.error.includes(sourcePath), `the refusal must name the path as posted: ${refused.error}`);
    assert.ok(refused.error.includes('does not parse'), `the refusal must distinguish a diagram failure: ${refused.error}`);
    assert.deepEqual(storeListing(), before, 'a refused referenced fence stores no board or page');
  });

  await check('ADR.md entry 117: a bad diagram amend is refused and leaves the open question round byte-identical', async () => {
    // An open question is amendable, exactly where a late malformed chart could alter an
    // already-visible review. Refusing it must preserve the prior document.
    const createdResponse = await fetch(`${base}/api/board`, {
      method: 'POST',
      headers: writeHeaders(SECRET),
      body: JSON.stringify({
        title: 'Diagram amend target',
        blocks: [{ id: 'q1', kind: 'question', prompt: 'Ship it?', widget: 'single', options: [{ label: 'Yes' }] }],
      }),
    });
    assert.equal(createdResponse.status, 200, 'the open question round must exist before it is amended');
    const created = await createdResponse.json();
    const boardFile = path.join(home, 'boards', `${created.boardId}.json`);
    const docBefore = readFileSync(boardFile, 'utf8');
    const storeBefore = storeListing();
    const refusedResponse = await fetch(`${base}/api/board`, {
      method: 'POST',
      headers: writeHeaders(SECRET),
      body: JSON.stringify({ boardId: created.boardId, blocks: [{ id: 'm1', kind: 'mermaid', text: 'flowchart LR\n a --> ((b' }] }),
    });
    assert.equal(refusedResponse.status, 400, 'a malformed amend is refused before changing the round');
    const refused = await refusedResponse.json();
    assert.match(refused.error, /mermaid block m1 does not parse\. Parse error on line 2\. Way out:/,
      `the amend refusal must name the chart, the parser line and the way out: ${refused.error}`);
    assert.equal(readFileSync(boardFile, 'utf8'), docBefore,
      'the existing board document remains byte-identical after the refused amend');
    assert.deepEqual(storeListing(), storeBefore, 'the refused amend writes no replacement page or document');
  });

  await check('ADR.md entry 117: several bad diagrams and a missing reference return every refusal in one 400', async () => {
    // One failed post should tell the caller every repair it needs rather than making one
    // diagram typo hide a missing source or requiring a retry for each chart.
    const project = projectDir('diagram-and-reference-refusals');
    const before = storeListing();
    const refusedResponse = await fetch(`${base}/api/board`, {
      method: 'POST',
      headers: writeHeaders(SECRET),
      body: JSON.stringify({
        title: 'All diagram repairs at once', cwd: project,
        blocks: [
          { id: 'm1', kind: 'mermaid', text: 'flowchart LR\n a --> ((b' },
          { id: 'd1', kind: 'markdown', source: { path: 'missing-diagram-source.md' } },
          { id: 'm3', kind: 'mermaid', text: 'flowchart LR\n a --> ((b' },
        ],
      }),
    });
    assert.equal(refusedResponse.status, 400, 'all failing content is reported on one refused post');
    const refused = await refusedResponse.json();
    const lines = refused.error.split('\n');
    assert.equal(lines.length, 3, `two diagrams and one reference need three messages, got:\n${refused.error}`);
    assert.equal(lines.filter(line => line.includes('does not parse')).length, 2,
      `both diagram failures must survive the shared refusal ledger: ${refused.error}`);
    assert.ok(lines.some(line => line.startsWith('cannot read missing-diagram-source.md:')),
      `the missing-reference refusal must share the 400: ${refused.error}`);
    assert.deepEqual(storeListing(), before, 'a combined refusal stores no partial board or page');
  });

  await check('ADR.md entry 117: good diagrams at every position, a frontmatter-titled one included, land through the daemon in a first round and in a later one', async () => {
    // The parser guards diagrams, not their locations: accepting these real block-tree
    // shapes proves the new door has not turned a valid review into a blanket refusal.
    const acceptedResponse = await fetch(`${base}/api/board`, {
      method: 'POST',
      headers: writeHeaders(SECRET),
      body: JSON.stringify({
        title: 'Every good diagram position',
        blocks: [
          { id: 'm1', kind: 'mermaid', text: 'flowchart LR\n a --> b' },
          { id: 'q1', kind: 'question', prompt: 'Which chart?', widget: 'single', options: [{ label: 'First' }], context: [{ id: 'm2', kind: 'mermaid', text: 'flowchart LR\n a --> b' }] },
          {
            id: 'x1', kind: 'compare',
            left: { label: 'Before', block: { id: 'm3', kind: 'mermaid', text: 'flowchart LR\n a --> b' } },
            right: { label: 'After', block: { id: 'd4', kind: 'markdown', text: 'ordinary prose' } },
          },
          {
            id: 'q2', kind: 'question', prompt: 'Choose a rendered variant', widget: 'choose-between-rendered-variants',
            options: [{ label: 'Diagram option', block: { id: 'm5', kind: 'mermaid', text: 'flowchart LR\n a --> b' } }],
          },
          { id: 'd6', kind: 'markdown', text: '```mermaid\nflowchart LR\n a --> b\n```' },
          // Frontmatter is part of mermaid's grammar, so a titled diagram parses too.
          { id: 'm7', kind: 'mermaid', text: '---\ntitle: Good diagram\n---\nflowchart LR\n a --> b' },
        ],
      }),
    });
    assert.equal(acceptedResponse.status, 200, 'valid diagrams in every supported position must land');
    const accepted = await acceptedResponse.json();
    const stored = readBoard(accepted.boardId, home);
    assert.equal(stored.blocks.length, 6, 'the accepted post retains each top-level tree');
    const markup = renderedMarkup(await (await fetch(`${base}/b/${accepted.boardId}`)).text());
    assert.ok(markup.includes('class="mermaid"') || markup.includes('flowchart LR'),
      'the accepted page renders its valid diagrams');

    // The post above asks, so it went through createBoard; a good diagram in a NEW round
    // (round 1 sent first) goes through addRound, the other door that parses diagrams.
    const sent = await fetch(`${base}/api/board/${accepted.boardId}/submit`, {
      method: 'POST', headers: writeHeaders(SECRET), body: JSON.stringify({ round: 1, action: 'send', answers: [], comments: [] }),
    });
    assert.equal(sent.status, 200, 'setup failure: round 1 must be sent before a post opens round 2');
    const nextRound = await fetch(`${base}/api/board`, {
      method: 'POST', headers: writeHeaders(SECRET),
      body: JSON.stringify({ boardId: accepted.boardId, blocks: [{ kind: 'mermaid', text: 'flowchart LR\n a --> b' }] }),
    });
    assert.equal(nextRound.status, 200, 'a good diagram in a new round must land too');
    assert.equal((await nextRound.json()).round, 2, 'and it lands as round 2, not an amend');
  });

  await check('ADR.md entry 117: a bad fence in a question explainer refuses the post through the daemon', async () => {
    // A question's explainer is markdown through the same renderer as a markdown block,
    // so a broken fence there used to land 200 and reach the reviewer's open round as
    // mermaid's error graphic -- the one outcome this door exists to stop.
    const before = storeListing();
    const postBody = fence => JSON.stringify({
      title: 'Explainer diagram refusal',
      blocks: [{
        id: 'q1', kind: 'question', prompt: 'Pick', widget: 'single',
        explainer: fence,
        options: [{ label: 'Yes' }],
      }],
    });
    const refusedResponse = await fetch(`${base}/api/board`, {
      method: 'POST', headers: writeHeaders(SECRET), body: postBody('```mermaid\nflowchart LR\n a --> ((b\n```'),
    });
    assert.equal(refusedResponse.status, 400, 'a broken explainer fence refuses the post');
    const refused = await refusedResponse.json();
    assert.equal(refused.boardId, undefined, 'a refused explainer returns no board id');
    assert.match(refused.error,
      /^mermaid fence 1 in explainer of question q1 does not parse\. Parse error on line 2\. Way out: fix the source and post again/,
      `the refusal must name the fence, the explainer, its question, the parser line and the way out: ${refused.error}`);
    assert.deepEqual(storeListing(), before, 'a refused explainer writes neither a board document nor a rendered page');

    const fixedResponse = await fetch(`${base}/api/board`, {
      method: 'POST', headers: writeHeaders(SECRET), body: postBody('```mermaid\nflowchart LR\n a --> b\n```'),
    });
    assert.equal(fixedResponse.status, 200, 'the same question lands once its explainer parses');
    const fixed = await fixedResponse.json();
    assert.ok(readBoard(fixed.boardId, home).blocks[0].explainerHtml.includes('<pre class="mermaid">'),
      'the stored explainer carries the diagram host the page draws into');
    const markup = renderedMarkup(await (await fetch(`${base}/b/${fixed.boardId}`)).text());
    assert.ok(markup.includes('class="mermaid"'), 'the accepted explainer diagram reaches the served page');
  });

  // The card fields of the shared look: any block carries a title, a status chip, a
  // one-line summary and folded details, stored with their rendered markup, and absent,
  // never empty, when not sent.
  const CARD_SENT = {
    title: '  Criterion 2: the pager keeps its place  ',
    status: { label: ' Pass ', tone: 'good' },
    summary: 'The pager **stays** on round 3.',
    details: 'Shot at `1440px`.\n\nFrom *main*.',
    detailsLabel: 'Where the shots came from',
  };
  const CARD_STORED = {
    title: 'Criterion 2: the pager keeps its place',
    status: { label: 'Pass', tone: 'good' },
    summary: 'The pager **stays** on round 3.',
    summaryHtml: '<p>The pager <strong>stays</strong> on round 3.</p>',
    details: 'Shot at `1440px`.\n\nFrom *main*.',
    detailsHtml: '<p>Shot at <code>1440px</code>.</p><p>From <em>main</em>.</p>',
    detailsLabel: 'Where the shots came from',
  };
  const CARD_KEYS = Object.keys(CARD_STORED);
  const cardOf = block => Object.fromEntries(CARD_KEYS.filter(k => k in block).map(k => [k, block[k]]));
  const everyBlock = blocks => blocks.flatMap(b => [
    b,
    ...everyBlock([...(b.context || []), ...(b.options || []).map(o => o.block), b.left?.block, b.right?.block].filter(Boolean)),
  ]);
  const cardBlocks = card => [
    { kind: 'markdown', text: 'Body', ...card },
    { kind: 'html', html: '<p>stage</p>', ...card },
    { kind: 'compare', ...card, left: { label: 'Before', block: { kind: 'html', html: '<p>a</p>', ...card } }, right: { label: 'After', block: { kind: 'html', html: '<p>b</p>' } } },
    {
      kind: 'question', prompt: 'Ship it?', widget: 'single', options: [{ label: 'Yes' }],
      ...(card.details ? { details: card.details, detailsLabel: card.detailsLabel } : {}),
      context: [{ kind: 'mermaid', text: 'flowchart LR\n a --> b', ...card }],
    },
  ];

  await check('card fields on every block kind and position are stored with their rendered summary and details, and a board posted without them stores none', async () => {
    const posted = await postBoard(port, SECRET, { title: 'Card fields', blocks: cardBlocks(CARD_SENT) });
    const [markdown, html, compare, question] = readBoard(posted.boardId, home).blocks;
    for (const [where, block] of [
      ['a markdown block', markdown], ['an html block', html], ['a compare block', compare],
      ['a compare side', compare.left.block], ['a question context block', question.context[0]],
    ]) {
      assert.deepEqual(cardOf(block), CARD_STORED, `${where} stores every card field`);
    }
    assert.deepEqual(cardOf(compare.right.block), {}, 'a block sent without card fields beside one sent with them stores none');
    assert.deepEqual(cardOf(question), {
      details: CARD_STORED.details, detailsHtml: CARD_STORED.detailsHtml, detailsLabel: CARD_STORED.detailsLabel,
    }, 'a question stores its details and their label');

    const bare = await postBoard(port, SECRET, { title: 'No card fields', blocks: cardBlocks({}) });
    const stored = everyBlock(readBoard(bare.boardId, home).blocks);
    assert.equal(stored.length, 7, 'the walk reaches every block of the bare board');
    for (const block of stored) assert.deepEqual(cardOf(block), {}, `${block.id} stores no card field`);

    const amend = await postBoard(port, SECRET, {
      boardId: bare.boardId,
      blocks: [{ kind: 'markdown', text: 'Added', title: 'Amended card', status: { label: 'Open', tone: 'warn' } }],
    });
    assert.equal(amend.round, 1, 'the post amends the open question round');
    const amended = readBoard(bare.boardId, home).blocks.at(-1);
    assert.deepEqual(cardOf(amended), { title: 'Amended card', status: { label: 'Open', tone: 'warn' } },
      'an amend into the open round stores the card fields it carries');
  });

  await check('a card field of the wrong shape, a refused one on a question, or a details label without details is a 400 naming the field, and nothing is stored', async () => {
    const cases = [
      ['a tone outside the four', { kind: 'markdown', text: 'x', status: { label: 'Loud', tone: 'loud' } }, /`status\.tone` must be one of 'good', 'warn', 'bad', 'neutral', not "loud"/],
      ['a status label past 40 characters', { kind: 'markdown', text: 'x', status: { label: 'x'.repeat(41), tone: 'bad' } }, /`status\.label` is 41 characters, over its 40-character cap/],
      ['a title on a question', { kind: 'question', prompt: 'Ship?', widget: 'text', title: 'Ship' }, /question block q\d+: a question takes no `title`/],
      ['a summary on a question', { kind: 'question', prompt: 'Ship?', widget: 'text', summary: 'Why' }, /a question takes no `summary`/],
      ['a details label without details', { kind: 'html', html: '<p>x</p>', detailsLabel: 'Sources' }, /`detailsLabel` names the details fold, so it needs `details` beside it/],
      ['a title that is not a string', { kind: 'markdown', text: 'x', title: 7 }, /`title` must be a string, not a number/],
      ['a title of only whitespace', { kind: 'markdown', text: 'x', title: '   ' }, /`title` is empty; leave it out instead/],
      ['a title past 200 characters', { kind: 'markdown', text: 'x', title: 'é'.repeat(201) }, /`title` is 201 characters, over its 200-character cap/],
      ['a summary past 600 characters', { kind: 'markdown', text: 'x', summary: 's'.repeat(601) }, /`summary` is 601 characters, over its 600-character cap/],
      ['a status that is a string', { kind: 'markdown', text: 'x', status: 'good' }, /`status` must be an object \{ label, tone \}, not a string/],
      ['a card field on a nested block', { kind: 'compare', left: { label: 'L', block: { kind: 'html', html: '<p>x</p>', status: { label: 'Hm', tone: 'loud' } } } }, /html block h\d+ on left side of compare block x\d+: `status\.tone`/],
    ];
    for (const [what, block, message] of cases) {
      const before = storeListing();
      const r = await rawRequest(port, 'POST', '/api/board', {
        headers: writeHeaders(SECRET), body: JSON.stringify({ title: 'Card field refusal', blocks: [block] }),
      });
      assert.equal(r.status, 400, `${what} is a 400`);
      assert.match(JSON.parse(r.body).error, message, `${what}: the refusal names the field`);
      assert.deepEqual(storeListing(), before, `${what} stores nothing`);
    }
  });

  const BLANK_LABEL_OPTIONS = [
    ['a missing label', { description: 'No label here' }],
    ['an empty label', { label: '' }],
    ['a label of only spaces', { label: ' \u00a0\t' }],
    ['a null label', { label: null }],
    ['a number as the label', { label: 7 }],
    ['an object as the label', { label: { text: 'Yes' } }],
    ['a bare string', 'Yes'],
    ['null as the option', null],
  ];
  const NO_LABEL = /^option 2 of question 2 has no label; every option is an object whose `label` is text that is not blank$/;
  const noLabelBlocks = (widget, option) => [
    { kind: 'question', prompt: 'Why?', widget: 'text' },
    { kind: 'markdown', text: 'Between' },
    { kind: 'question', prompt: 'Pick', widget, options: [{ label: 'Yes' }, option] },
  ];

  for (const widget of WIDGETS.filter(w => w !== 'text')) {
    await check(`an option of a ${widget} question with no label text is a 400 naming the option and its question, on a post and on an amend, and nothing is stored`, async () => {
      const open = await postBoard(port, SECRET, {
        title: 'Open round', blocks: [{ kind: 'question', prompt: 'Ship it?', widget: 'single', options: [{ label: 'Yes' }] }],
      });
      const boardFile = path.join(home, 'boards', `${open.boardId}.json`);
      for (const [what, option] of BLANK_LABEL_OPTIONS) {
        for (const [how, target] of [['post', { title: 'No label' }], ['amend', { boardId: open.boardId }]]) {
          const listing = storeListing();
          const document = readFileSync(boardFile, 'utf8');
          const r = await rawRequest(port, 'POST', '/api/board', {
            headers: writeHeaders(SECRET), body: JSON.stringify({ ...target, blocks: noLabelBlocks(widget, option) }),
          });
          assert.equal(r.status, 400, `${what} on a ${how} is a 400`);
          assert.match(JSON.parse(r.body).error, NO_LABEL, `${what} on a ${how}: the refusal names the option and its question`);
          assert.deepEqual(storeListing(), listing, `${what} on a ${how} stores no board`);
          assert.equal(readFileSync(boardFile, 'utf8'), document, `${what} on a ${how} leaves the open round as it was`);
        }
      }
    });
  }

  await check('a blank compare side label and a text question\'s unlabelled options are accepted', async () => {
    const posted = await postBoard(port, SECRET, {
      title: 'Blank where allowed',
      blocks: [
        { kind: 'compare', left: { label: ' ', block: { kind: 'html', html: '<p>a</p>' } }, right: { block: { kind: 'html', html: '<p>b</p>' } } },
        { kind: 'question', prompt: 'Why?', widget: 'text', options: BLANK_LABEL_OPTIONS.map(([, option]) => option) },
      ],
    });
    const [compare, question] = readBoard(posted.boardId, home).blocks;
    assert.deepEqual([compare.left.label, compare.right.label], [' ', ''], 'the sides keep the labels they were sent');
    assert.equal(question.widget, 'text');
  });

  await check('a refused reference names the boundary and the ways across it, and says nothing whatever about what is out there', async () => {
    // A refusal is the agent's only feedback -- the post is gone and nothing reached the
    // reviewer's page -- so "no" without the way out costs a round of guessing at a rule
    // the agent cannot see. Everything the message names is something the CALLER already
    // supplied or configured; what it must never leak is whether the file it refused is
    // actually there.
    const project = projectDir('refusal-text');
    const outsideDir = mkdtempSync(path.join(tmpdir(), 'claude-board-outside-'));
    try {
      const real = path.join(outsideDir, 'exists.md');
      writeFileSync(real, '# Out\n\nOUTSIDEBOUNDARY', 'utf8');
      const ghost = path.join(outsideDir, 'never-existed.md');

      const refusalFor = async target => {
        const r = await fetch(`${base}/api/board`, {
          method: 'POST',
          headers: writeHeaders(SECRET),
          body: JSON.stringify({ title: 'outside', cwd: project, blocks: [{ kind: 'markdown', source: { path: target } }] }),
        });
        assert.equal(r.status, 400, `an absolute path outside the boundary must be refused: ${target}`);
        return (await r.json()).error;
      };

      const existing = await refusalFor(real);
      const missing = await refusalFor(ghost);

      // The boundary, as it stands right now: this board's project directory and the
      // roots the daemon has in force (read from the product's own parser, so an
      // ambient CLAUDE_BOARD_REF_ROOTS cannot make this check assert a fiction).
      const roots = resolveRefRoots(process.env.CLAUDE_BOARD_REF_ROOTS);
      assert.ok(existing.includes(`This board's project directory is ${project};`), `the refusal must name the project directory: ${existing}`);
      assert.ok(existing.includes(`the reference roots in force are ${roots.length ? roots.join(', ') : '(none)'}.`),
        `the refusal must name the roots in force: ${existing}`);
      // ...and the three ways across it: relative to the project, a root added to the
      // env var and the installer rerun, by value until then.
      assert.match(existing, /path relative to it/);
      assert.ok(existing.includes('CLAUDE_BOARD_REF_ROOTS'));
      assert.match(existing, /running the installer again/);
      assert.match(existing, /send the content by value/);
      assert.ok(!existing.includes('OUTSIDEBOUNDARY'), 'and never the content it refused to read');

      // Not an existence probe: the file that IS there and the file that never was get
      // the same sentence, differing only in the path each repeats back. (Each message
      // does repeat its own path -- asserted first, so the comparison below cannot pass
      // by both messages simply saying nothing.)
      assert.ok(existing.includes(real) && missing.includes(ghost), 'a refusal names the reference it refused');
      assert.equal(
        existing.split(real).join('<PATH>'),
        missing.split(ghost).join('<PATH>'),
        'a refusal for a path that exists and one for a path that does not must be identical apart from the path',
      );
    } finally {
      rmSync(outsideDir, { recursive: true, force: true });
    }
  });

  // --- snapshot and standalone archive -----------------------------------

  await check('a board page, served with its rounds off screen held or archived whole, carries no credential', async () => {
    const post = async body => (await (await fetch(`${base}/api/board`, { method: 'POST', headers: writeHeaders(SECRET), body: JSON.stringify(body) })).json()).boardId;
    const rounds = await post({ title: 'Two rounds', blocks: [{ kind: 'markdown', text: 'One' }, { kind: 'html', html: '<p>EARLIER-STAGE</p>' }] });
    await post({ boardId: rounds, title: 'Two rounds', blocks: [{ kind: 'markdown', text: 'Two' }, { kind: 'html', html: '<p>NEWER-STAGE</p>' }] });
    const served = await (await fetch(`${base}/b/${rounds}`)).text();
    const onDisk = readFileSync(path.join(home, 'pages', `${rounds}.html`), 'utf8');
    assert.match(served, /<iframe [^>]*data-held/, 'the served page holds the earlier round\'s frame');
    // The read gate lives entirely in headers and cookies, never in markup, which is
    // what keeps both pages functions of the board JSON -- and what makes an archived
    // board still open from disk with the daemon stopped and no credential anywhere.
    for (const leak of [SESSION_COOKIE, sessionToken(SECRET), TAP_COOKIE, tapToken(SECRET), SECRET, SECRET_HEADER, '/auth/']) {
      assert.ok(!served.includes(leak), `the served page must not carry ${leak}`);
      assert.ok(!onDisk.includes(leak), `the archived file must not carry ${leak}`);
    }
  });

  await check('answering mutates only the store JSON on disk; any regenerated page is a full re-render of that JSON, never an in-place edit', async () => {
    const postRes = await fetch(`${base}/api/board`, {
      method: 'POST',
      headers: writeHeaders(SECRET),
      body: JSON.stringify({
        title: 'Mutation isolation',
        blocks: [
          { kind: 'markdown', text: '# Notes\n\n- alpha\n- beta' },
          { kind: 'question', prompt: 'Proceed?', widget: 'single', options: [{ label: 'Yes' }, { label: 'No' }] },
        ],
      }),
    });
    const { boardId: id } = await postRes.json();

    const before = snapshotTree(home);
    const boardPathRel = path.join('boards', `${id}.json`);
    const pagePathRel = path.join('pages', `${id}.html`);
    assert.ok(before.has(boardPathRel));
    assert.ok(before.has(pagePathRel));

    const waitPromise = fetch(`${base}/api/board/${id}/wait?round=1`).then(r => r.json());
    await sleep(150);
    const submitRes = await fetch(`${base}/api/board/${id}/submit`, {
      method: 'POST',
      headers: writeHeaders(SECRET),
      body: JSON.stringify({ round: 1, action: 'send', answers: [{ id: 'q1', status: 'answered', choice: 'Yes', note: 'go' }], comments: [] }),
    });
    assert.equal(submitRes.status, 200);
    await waitPromise;

    const after = snapshotTree(home);

    // Nothing is ever removed by answering, and the only thing that may APPEAR is a
    // shared asset the regenerated page actually names -- src/store.mjs's writePage puts
    // the two content-addressed siblings down before the page that references them (ADR
    // 70), so a submit landing the first time this daemon has ever written a given
    // payload legitimately adds a file. Anything else appearing is still a failure: this
    // check is what says a submit writes no scratch file, no lock, no backup, no
    // second board.
    const added = [...after.keys()].filter(rel => !before.has(rel));
    const removed = [...before.keys()].filter(rel => !after.has(rel));
    assert.deepEqual(removed, [], 'answering must never remove a file from the store');
    const namedByPage = assetsNamedBy(after.get(pagePathRel).bytes.toString('utf8'));
    for (const rel of added) {
      assert.ok(path.dirname(rel) === 'pages' && namedByPage.includes(path.basename(rel)),
        `answering added ${rel}, which is not a shared asset the regenerated page names`);
    }

    // every file except the board's own JSON, its emitted page projection and any asset
    // just added is byte-identical -- answering touches nothing else on disk, and in
    // particular never REWRITES a shared asset (the name is the hash: a file that exists
    // already holds exactly those bytes). (Ablation: writing any stray file during
    // submit, or touching an unrelated board, fails this.)
    for (const rel of before.keys()) {
      if (rel === boardPathRel || rel === pagePathRel) continue;
      assert.equal(after.get(rel).sha, before.get(rel).sha, `${rel} must be untouched by a submit`);
    }

    // the store JSON did change -- that's the one thing answering is allowed to mutate.
    assert.notEqual(after.get(boardPathRel).sha, before.get(boardPathRel).sha);

    // the emitted page changed too (expected: the daemon regenerates it on submit),
    // but it must be a REGENERATION from the new JSON, not a hand-patch of the old
    // HTML: its bytes must equal a fresh renderBoardPage() of the board as it now
    // reads from the store, byte for byte -- not "looks similar". (Ablation: patching
    // just the answer's data-choice attribute in place instead of a full re-render
    // would leave the inlined #board-data payload stale and fail this equality.)
    assert.notEqual(after.get(pagePathRel).sha, before.get(pagePathRel).sha);
    const storedAfter = readBoard(id, home);
    const freshRender = renderBoardPage(storedAfter);
    assert.equal(after.get(pagePathRel).bytes.toString('utf8'), freshRender);

    // and the *old* page, from before the submit, must equal a render of the *old*
    // JSON too -- pinning down that every snapshot here was a pure render of its own
    // JSON state, not an accumulation of incremental in-place edits.
    const storedBefore = JSON.parse(before.get(boardPathRel).bytes.toString('utf8'));
    assert.equal(before.get(pagePathRel).bytes.toString('utf8'), renderBoardPage(storedBefore));
  });

  await check('a board whose referenced source was rewritten, then deleted, still re-renders through the server with the original snapshot', async () => {
    mkdirSync(srcDir, { recursive: true });
    const srcFile = path.join(srcDir, 'archived-doc.md');
    writeFileSync(srcFile, '# Archived\n\nthis was on screen when it was answered', 'utf8');

    const postRes = await fetch(`${base}/api/board`, {
      method: 'POST',
      headers: writeHeaders(SECRET),
      body: JSON.stringify({
        title: 'Archive survives source churn',
        blocks: [{ kind: 'markdown', source: { path: 'archived-doc.md' } }],
        cwd: srcDir,
      }),
    });
    const { boardId: id } = await postRes.json();

    const original = readBoard(id, home);
    const originalText = original.blocks[0].text;
    const originalSha = original.blocks[0].sha;
    assert.ok(originalText.includes('this was on screen when it was answered'));

    // submit an (empty) answer -- exercises "answering only touches the JSON" on
    // this board too, and leaves us a submitted board to re-render below.
    const waitPromise = fetch(`${base}/api/board/${id}/wait?round=1`).then(r => r.json());
    await sleep(150);
    await fetch(`${base}/api/board/${id}/submit`, {
      method: 'POST',
      headers: writeHeaders(SECRET),
      body: JSON.stringify({ round: 1, action: 'send', answers: [], comments: [] }),
    });
    await waitPromise;

    // rewrite the source entirely -- the spec's own words: "post a board, rewrite
    // the source file, re-render, assert the page is unchanged".
    writeFileSync(srcFile, '# Archived\n\nCOMPLETELY DIFFERENT, written after the fact', 'utf8');
    const pageAfterRewrite = await (await fetch(`${base}/b/${id}`)).text();
    const markupAfterRewrite = renderedMarkup(pageAfterRewrite);
    assert.ok(markupAfterRewrite.includes('this was on screen when it was answered'));
    assert.ok(!markupAfterRewrite.includes('COMPLETELY DIFFERENT'));
    assert.ok(pageAfterRewrite.includes(JSON.stringify(originalSha)));

    // delete the source outright -- re-render must still succeed (200, not a
    // resolve-error) and still carry the original snapshot: resolution never re-runs
    // at render time, only once at post time (src/resolve.mjs is not imported by
    // src/render.mjs at all).
    unlinkSync(srcFile);
    const pageAfterDeleteRes = await fetch(`${base}/b/${id}`);
    assert.equal(pageAfterDeleteRes.status, 200);
    const pageAfterDelete = await pageAfterDeleteRes.text();
    const markupAfterDelete = renderedMarkup(pageAfterDelete);
    assert.ok(markupAfterDelete.includes('this was on screen when it was answered'));
    assert.ok(!markupAfterDelete.includes('class="resolve-error"'));
    assert.ok(pageAfterDelete.includes(JSON.stringify(originalSha)));

    // and re-rendering directly from the store JSON -- the actual mechanism this
    // ticket delivers -- is byte-identical to what the server just served, with the
    // source both rewritten and gone.
    const storedNow = readBoard(id, home);
    assert.equal(storedNow.blocks[0].text, originalText);
    assert.equal(storedNow.blocks[0].sha, originalSha);
    assert.equal(pageAfterDelete, renderBoardPage(storedNow));
  });

  // --- cross-origin writes, round finality, wait liveness ---------

  const boardsDirPath = path.join(home, 'boards');
  const storeFileCount = () => readdirSync(boardsDirPath).filter(f => f.endsWith('.json')).length;
  const newBoardBody = JSON.stringify({ title: 'Cross-origin probe', blocks: [{ kind: 'markdown', text: '# planted' }] });

  await check('C1: a cross-origin POST is refused even though its Host header is loopback', async () => {
    // The browser sets Host itself on `fetch('http://127.0.0.1:<port>/api/board')` from
    // ANY page, so the loopback Host check passes and cannot see this. What a page
    // cannot forge is Origin/Sec-Fetch-Site. (Ablation: without the isSameOriginWrite
    // gate every case below returns 200 and plants a board in the store.)
    const before = storeFileCount();

    const withOrigin = await rawRequest(port, 'POST', '/api/board', {
      headers: { origin: 'https://evil.example', 'content-type': 'application/json' },
      body: newBoardBody,
    });
    assert.equal(withOrigin.status, 403, 'a POST carrying a foreign Origin must be refused');
    assert.equal(withOrigin.body, '');

    const withFetchSite = await rawRequest(port, 'POST', '/api/board', {
      headers: { 'sec-fetch-site': 'cross-site', 'content-type': 'application/json' },
      body: newBoardBody,
    });
    assert.equal(withFetchSite.status, 403, 'a POST whose Sec-Fetch-Site is not same-origin must be refused');

    // ...and the same guard covers submit, not just board creation.
    const submitCrossOrigin = await rawRequest(port, 'POST', `/api/board/${boardId}/submit`, {
      headers: { origin: 'https://evil.example', 'content-type': 'application/json' },
      body: JSON.stringify({ round: 1, action: 'send', answers: [{ id: 'q1', choice: 'forged' }], comments: [] }),
    });
    assert.equal(submitCrossOrigin.status, 403);

    assert.equal(storeFileCount(), before, 'a refused cross-origin write must not have created a board');
    assert.equal(readBoard(boardId, home).answers.q1.choice, 'Yes', 'the refused cross-origin submit must not have touched the recorded answer');
  });

  await check('C1: a POST whose content-type is not application/json is refused (CORS simple requests need no preflight)', async () => {
    const before = storeFileCount();
    const r = await rawRequest(port, 'POST', '/api/board', {
      headers: { 'content-type': 'text/plain', [SECRET_HEADER]: SECRET },
      body: newBoardBody,
    });
    assert.equal(r.status, 415, 'text/plain is a CORS simple request: it must not be accepted as a board post');
    assert.equal(storeFileCount(), before, 'the text/plain post must not have created a board');

    const formEncoded = await rawRequest(port, 'POST', `/api/board/${boardId}/submit`, {
      headers: { 'content-type': 'application/x-www-form-urlencoded', [SECRET_HEADER]: SECRET },
      body: newBoardBody,
    });
    assert.equal(formEncoded.status, 415);
  });

  await check('C1: a same-origin write still succeeds -- the guard is not a blanket refusal of headered requests', async () => {
    // The served page's own fetch() carries exactly these headers; if the guard rejected
    // them the whole UI would be dead, so this is the other half of the ablation.
    const r = await rawRequest(port, 'POST', '/api/board', {
      headers: {
        origin: `http://127.0.0.1:${port}`,
        'sec-fetch-site': 'same-origin',
        'content-type': 'application/json',
        [SECRET_HEADER]: SECRET,
      },
      body: JSON.stringify({ title: 'Same-origin write', blocks: [{ kind: 'markdown', text: '# fine' }] }),
    });
    assert.equal(r.status, 200);
    assert.match(JSON.parse(r.body).boardId, /^b_[0-9a-f]{32}$/);
  });

  await check('C3/M1: a submit against a board with no open round is refused with 409, leaving the sent round untouched', async () => {
    const created = await (await fetch(`${base}/api/board`, {
      method: 'POST',
      headers: writeHeaders(SECRET),
      body: JSON.stringify({
        title: 'Round finality',
        blocks: [{ kind: 'question', prompt: 'Force push?', widget: 'single', options: [{ label: 'Yes' }, { label: 'No' }] }],
      }),
    })).json();
    const finalId = created.boardId;
    const qid = readBoard(finalId, home).blocks[0].id;

    const firstSubmit = await fetch(`${base}/api/board/${finalId}/submit`, {
      method: 'POST',
      headers: writeHeaders(SECRET),
      body: JSON.stringify({
        round: 1,
        action: 'send',
        answers: [{ id: qid, status: 'answered', choice: 'No', note: 'absolutely not' }],
        comments: [{ blockId: qid, anchor: { kind: 'block' }, text: 'no force pushing' }],
      }),
    });
    assert.equal(firstSubmit.status, 200);
    const afterFirst = readBoard(finalId, home);
    const sentAt = afterFirst.rounds[0].sentAt;

    // The forgery: re-submitting after the round was sent
    // rewrote the human's answer, its note, and sentAt itself, with no trace.
    const rewrite = await fetch(`${base}/api/board/${finalId}/submit`, {
      method: 'POST',
      headers: writeHeaders(SECRET),
      body: JSON.stringify({
        round: 1,
        action: 'send',
        answers: [{ id: qid, status: 'answered', choice: 'Yes', note: 'go ahead, force push' }],
        comments: [{ blockId: qid, anchor: { kind: 'block' }, text: 'no force pushing' }],
      }),
    });
    assert.equal(rewrite.status, 409, 'a submit with no open round must be refused, not applied to the last sent round');

    const afterRewrite = readBoard(finalId, home);
    assert.equal(afterRewrite.answers[qid].choice, 'No', 'the answer the human actually sent must survive a re-submit');
    assert.equal(afterRewrite.answers[qid].note, 'absolutely not');
    assert.equal(afterRewrite.rounds[0].sentAt, sentAt, 'sentAt must not be rewritten by a later submit');
    // M1: the same 409 is what makes a client retry safe -- a duplicated submit must not
    // duplicate the comment (and with it the pin number PROTOCOL.md renders).
    assert.equal(afterRewrite.comments.length, 1, 'a repeated submit must not duplicate comments');
    assert.equal(afterRewrite.comments[0].n, 1);
  });

  await check('H1: a /wait whose client disconnects stops polling instead of leaking a permanent loop', async () => {
    const created = await (await fetch(`${base}/api/board`, {
      method: 'POST',
      headers: writeHeaders(SECRET),
      body: JSON.stringify({ title: 'Abandoned wait', blocks: [{ kind: 'markdown', text: '# nobody answers this' }] }),
    })).json();

    const before = activeWaitCount();
    // node:http rather than fetch: the point is to hang up mid-request, which needs a
    // handle on the socket. The round is never submitted, so the loop's only way out is
    // noticing the client left.
    const req = http.request({ host: '127.0.0.1', port, method: 'GET', path: `/api/board/${created.boardId}/wait?round=1`, headers: { host: `127.0.0.1:${port}`, [SECRET_HEADER]: SECRET } }, res => res.resume());
    req.on('error', () => { /* the hang-up below is the point */ });
    req.end();

    await sleep(200);
    assert.equal(activeWaitCount(), before + 1, 'the wait must actually be polling before we hang up on it');

    req.destroy();
    await sleep(400);
    // (Ablation: with the abort flag removed, waitForRound's `for(;;)` never returns,
    // its finally never runs, and this stays at before+1 forever.)
    assert.equal(activeWaitCount(), before, 'a disconnected client must leave no polling loop behind');
  });

  await check('H1: /wait has a server-side wall-clock ceiling and returns an explicit timeout packet', async () => {
    const created = await (await fetch(`${base}/api/board`, {
      method: 'POST',
      headers: writeHeaders(SECRET),
      body: JSON.stringify({
        title: 'Wait ceiling',
        blocks: [{ kind: 'question', prompt: 'Answer me?', widget: 'single', options: [{ label: 'Yes' }] }],
      }),
    })).json();

    const previous = process.env.CLAUDE_BOARD_TIMEOUT_MS;
    process.env.CLAUDE_BOARD_TIMEOUT_MS = '250'; // read per call, so this applies to the wait below only
    try {
      // The check gives up after 5s of its own, so that a daemon with no ceiling fails
      // this assertion loudly instead of hanging the suite. (Ablation: with the
      // deadline check removed, nothing ever submits this round, the request never
      // resolves, and `status` comes back 'client-gave-up'.)
      const abort = new AbortController();
      const started = Date.now();
      const packet = await Promise.race([
        fetch(`${base}/api/board/${created.boardId}/wait?round=1`, { signal: abort.signal })
          .then(r => r.json())
          .catch(err => ({ status: `request failed: ${err.message}` })),
        new Promise(resolve => setTimeout(() => resolve({ status: 'client-gave-up' }), 5000)),
      ]);
      abort.abort();
      const elapsed = Date.now() - started;
      assert.equal(packet.status, 'timeout', `the wait must give up at its own ceiling and report an explicit no-response, per PROTOCOL.md "Packet" (got "${packet.status}" after ${elapsed}ms)`);
      assert.ok(elapsed < 5000, `the wait must return at its ceiling, took ${elapsed}ms`);
      assert.equal(packet.board, created.boardId);
      assert.equal(packet.answers[0].status, 'unanswered');
      assert.equal(activeWaitCount(), 0, 'a capped wait must not leave its loop running either');
    } finally {
      if (previous === undefined) delete process.env.CLAUDE_BOARD_TIMEOUT_MS;
      else process.env.CLAUDE_BOARD_TIMEOUT_MS = previous;
    }
  });

  await check('M2/L4: one corrupt store file is skipped rather than 500ing the index and search, and the index reads the store exactly once', async () => {
    const corruptPath = path.join(boardsDirPath, 'b_deadbe11.json');
    writeFileSync(corruptPath, '{"id":"b_deadbe11","blocks":[{"kind":"mark', 'utf8'); // truncated, as an unclean kill mid-write leaves it
    const warnings = [];
    const realWarn = console.warn;
    console.warn = (...args) => { warnings.push(args.join(' ')); };
    try {
      const indexRes = await fetch(`${base}/boards?q=${encodeURIComponent('checkout redesign')}`);
      assert.equal(indexRes.status, 200, 'a corrupt board file must not 500 the index');
      const indexHtml = await indexRes.text();
      assert.ok(indexHtml.includes('Checkout redesign'), 'every readable board must still be listed and filterable');

      const searchRes = await fetch(`${base}/api/search?q=${encodeURIComponent('checkout redesign')}`);
      assert.equal(searchRes.status, 200, 'a corrupt board file must not 500 archive search');
      assert.ok((await searchRes.json()).results.length > 0);

      // L4: the corrupt file is logged once each time it is parsed, so the warning count
      // is a direct count of its parses. One here: the page's list and Boards-tab count and
      // the separate /api/search request all read the board summaries (src/store.mjs),
      // which parse a file once per change of it. A query changes nothing: the filter reads
      // what buildThreadIndex already extracted.
      const indexWarnings = warnings.filter(w => w.includes('b_deadbe11.json'));
      assert.equal(indexWarnings.length, 1, `GET /boards?q= and /api/search must parse the changed file once between them, got ${indexWarnings.length} parses`);
    } finally {
      console.warn = realWarn;
      unlinkSync(corruptPath);
    }
  });

  await check('a body split mid-character across socket chunks is decoded intact, not turned into replacement characters', async () => {
    // A 70KB html stage arrives as several socket chunks, and a chunk boundary falls
    // wherever the kernel put it -- routinely inside a multi-byte character. This
    // splits the body at exactly such a boundary rather than hoping for one.
    const stage = `<div class="mock"><p>${'é'.repeat(40)} café ☃ naïve ${'ü'.repeat(40)}</p></div>`;
    const payload = Buffer.from(JSON.stringify({ title: 'Chunked UTF-8', blocks: [{ kind: 'html', html: stage }] }), 'utf8');
    const eAcute = payload.indexOf(Buffer.from('é', 'utf8'));
    assert.ok(eAcute > 0);
    const splitAt = eAcute + 1; // between the two bytes of a single 'é'

    const responseBody = await new Promise((resolve, reject) => {
      const req = http.request({
        host: '127.0.0.1', port, method: 'POST', path: '/api/board',
        headers: { host: `127.0.0.1:${port}`, 'content-type': 'application/json', [SECRET_HEADER]: SECRET, 'content-length': payload.length },
      }, res => {
        const chunks = [];
        res.on('data', c => chunks.push(c));
        res.on('end', () => resolve(Buffer.concat(chunks).toString('utf8')));
      });
      req.on('error', reject);
      req.write(payload.subarray(0, splitAt));
      setTimeout(() => req.end(payload.subarray(splitAt)), 30); // two distinct 'data' events
    });

    const j = JSON.parse(responseBody);
    assert.match(j.boardId || '', /^b_[0-9a-f]{32}$/, `the split body must still parse as JSON: ${responseBody}`);
    const stored = readBoard(j.boardId, home);
    // (Ablation: with `data += chunk`, each Buffer is stringified on its own and the
    // straddling character becomes U+FFFD -- stored corrupt, 200 returned, no error
    // anywhere. That is "a rendered board is always a faithful view of its source"
    // failing silently.)
    assert.ok(!stored.blocks[0].html.includes('�'), 'no character may be replaced by U+FFFD');
    assert.equal(stored.blocks[0].html, stage, 'the stored block must be byte-for-byte what was posted');
  });

  await check('a submit naming a round that is not the open one is refused with 409, and a submit naming no round at all is a 400', async () => {
    const created = await (await fetch(`${base}/api/board`, {
      method: 'POST',
      headers: writeHeaders(SECRET),
      body: JSON.stringify({
        title: 'Stale client',
        blocks: [{ kind: 'question', prompt: 'Round one question', widget: 'single', options: [{ label: 'A' }, { label: 'B' }] }],
      }),
    })).json();
    const staleId = created.boardId;
    const q = readBoard(staleId, home).blocks[0].id;

    await fetch(`${base}/api/board/${staleId}/submit`, {
      method: 'POST',
      headers: writeHeaders(SECRET),
      body: JSON.stringify({ round: 1, action: 'send', answers: [{ id: q, status: 'answered', choice: 'A', note: 'first answer' }], comments: [] }),
    });
    await fetch(`${base}/api/board`, {
      method: 'POST',
      headers: writeHeaders(SECRET),
      body: JSON.stringify({ boardId: staleId, blocks: [{ kind: 'markdown', text: '# Round Two' }] }),
    });

    // A tab that slept through round 2 (EventSource has no replay), a second tab, or a
    // plain double-click on Send: all of them re-post round 1's answers.
    const stale = await fetch(`${base}/api/board/${staleId}/submit`, {
      method: 'POST',
      headers: writeHeaders(SECRET),
      body: JSON.stringify({ round: 1, action: 'send', answers: [{ id: q, status: 'answered', choice: 'B', note: 'stale answer' }], comments: [] }),
    });
    assert.equal(stale.status, 409, 'a submit naming a round that is not open must be refused');
    assert.equal((await stale.json()).round, 2, 'the refusal must name the round that IS open, so a client can resync');

    const after = readBoard(staleId, home);
    // (Ablation: without the round check the server applies this to whatever it thinks
    // is open -- q1 flips to "B" and round 2 is marked sent with everything unanswered.)
    assert.equal(after.answers[q].choice, 'A', "round 1's recorded answer must survive a stale client");
    assert.equal(after.answers[q].note, 'first answer');
    assert.equal(after.rounds[1].status, 'open', 'round 2 must not be marked sent by a submit meant for round 1');
    assert.equal(after.rounds[0].status, 'sent');

    const noRound = await fetch(`${base}/api/board/${staleId}/submit`, {
      method: 'POST',
      headers: writeHeaders(SECRET),
      body: JSON.stringify({ action: 'send', answers: [], comments: [] }),
    });
    assert.equal(noRound.status, 400, 'a submit that names no round at all cannot be applied to a guessed one');
    assert.equal(readBoard(staleId, home).rounds[1].status, 'open');
  });

  await check('a Host header with anything trailing a bracketed IPv6 literal is refused; a loopback name is matched case-insensitively', async () => {
    // isLoopbackHost dropped everything after `]` unchecked. Not browser-reachable, but
    // the header is reflected verbatim into boardUrl() -- which becomes the URL in the
    // agent's packet and the URL the shim hands to `open`.
    for (const host of ['[::1]@evil.example', '[::1].evil.example', '[::1]junk', '[::1', '[::1]:80x']) {
      const r = await rawRequest(port, 'GET', '/api/health', { host });
      assert.equal(r.status, 403, `Host "${host}" must not pass as loopback`);
    }
    for (const host of [`[::1]:${port}`, '[::1]', `LOCALHOST:${port}`, `127.0.0.1:${port}`]) {
      const r = await rawRequest(port, 'GET', '/api/health', { host });
      assert.equal(r.status, 200, `Host "${host}" is loopback and must be accepted`);
    }
  });

  await check('a subdomain of the reserved .localhost TLD is loopback; a name that merely ends in the letters is not', async () => {
    // `.localhost` is never delegated in the public root, so the mapping behind one of
    // these is always the user's own (browser short-circuit or /etc/hosts) and never an
    // attacker's DNS -- which is what makes it admissible where evil.example is not.
    for (const host of [`board.localhost:${port}`, 'board.localhost', `BOARD.LOCALHOST:${port}`, `a.b.localhost:${port}`]) {
      const r = await rawRequest(port, 'GET', '/api/health', { host });
      assert.equal(r.status, 200, `Host "${host}" is under .localhost and must be accepted`);
    }
    // (Ablation: a bare endsWith('localhost') accepts the first three of these, and
    // `notlocalhost` IS an ownable public name.)
    for (const host of ['notlocalhost', 'evil-localhost', 'localhost.evil.example', '.localhost', `board.localhost@evil.example:${port}`]) {
      const r = await rawRequest(port, 'GET', '/api/health', { host });
      assert.equal(r.status, 403, `Host "${host}" must not pass as loopback`);
    }
  });

  await check('every HTML response (Missions, Boards, Flow, a track page, a board) refuses to be framed and carries a deny-by-default CSP that names no external host', async () => {
    // The index sorts live-first then newest, so a board posted through a CSRF hole is
    // deterministically the top row, with an attacker-chosen cwd as its label -- one
    // clickjacked click from loading a board whose html stage runs at this origin.
    assert.equal((await rawRequest(port, 'POST', '/api/mission/FRAMED', { headers: writeHeaders(SECRET), body: JSON.stringify({ title: 'Framed' }) })).status, 200);
    for (const pathName of ['/', '/boards', '/flow', '/track/FRAMED', `/b/${boardId}`]) {
      const r = await fetch(`${base}${pathName}`);
      assert.equal(r.headers.get('x-frame-options'), 'DENY', `${pathName} must not be framable`);
      assert.equal(r.headers.get('cross-origin-opener-policy'), 'same-origin', `a page that opens ${pathName} must not keep a handle on it`);
      const csp = r.headers.get('content-security-policy');
      assert.ok(csp, `${pathName} must carry a CSP`);
      assert.ok(csp.includes("frame-ancestors 'none'"), 'the CSP must forbid framing too');
      assert.ok(csp.includes("default-src 'none'"), 'the CSP must be deny-by-default');
      // A board page's html stage is untrusted content and may not post a form anywhere.
      // The index is the daemon's own chrome and its search box IS a same-origin GET
      // form, so it gets 'self' -- 'none' there is not "stricter", it is a dead search
      // box (the browser refuses the submit outright). See render.mjs INDEX_CSP.
      assert.ok(
        csp.includes(pathName.startsWith('/b/') ? "form-action 'none'" : "form-action 'self'"),
        `${pathName} carries the wrong form-action: ${csp}`,
      );
      // ...and still allow what the page genuinely needs, or the whole UI is dead:
      assert.ok(/script-src[^;]*'unsafe-inline'/.test(csp), 'the page inlines its own module script');
      // Mermaid is vendored (a digest-pinned file under src/vendor/mermaid/, loaded the
      // same content-addressed, same-origin way as the page's other two siblings -- see
      // src/ui.mjs), so no clause may name an external host for it or anything else.
      // A closed set of allowed source expressions rather than a test for the one host
      // that used to be here: a CSP host source needs no scheme, so a literal
      // `cdn.jsdelivr.net` test (or an `https?:` one) would pass `unpkg.com/npm/...`
      // straight through. This is the served header, so it is the last place a host
      // could reach a real browser; the two policies it checks (render.mjs CSP and
      // INDEX_CSP) are the only ones the daemon serves or a page's meta tag carries.
      const allowedCspSources = new Set(["'none'", "'self'", "'unsafe-inline'", 'data:', 'blob:']);
      for (const clause of csp.split(';')) {
        const [directive, ...sources] = clause.trim().split(/\s+/).filter(Boolean);
        if (!directive) continue;
        for (const src of sources) {
          assert.ok(allowedCspSources.has(src),
            `the served ${directive} names ${src}, which is not an allowed source expression -- no external host may reach the header, however it is spelled. Got: ${csp}`);
        }
      }
      assert.ok(/connect-src[^;]*'self'/.test(csp), 'submit and the SSE stream are same-origin fetches');
      // A stage's inlined <video> plays from a data: URI or a blob: URL its own script
      // builds, and from nothing else: no 'self' (the daemon serves no media) and no host.
      const media = csp.split(';').map(c => c.trim()).filter(c => c.split(/\s+/)[0] === 'media-src');
      assert.deepEqual(media, ['media-src data: blob:'], `${pathName} must admit media from data: and blob: only, got: ${csp}`);
    }
  });

  // --- the local secret ---------------------------------------------------------
  //
  // "A loopback Host check, an origin check, and a local
  // secret". The Host check closes the network and the origin check closes the browser;
  // neither can see a local process, which is what these cover. Every write above sends
  // the secret (writeHeaders), so the ones here that deliberately do not are what make
  // the gate provable.

  await check('SEC: a write with no secret, and a write with the wrong secret, are both 401 with no body and change nothing', async () => {
    const before = readdirSync(path.join(home, 'boards')).filter(f => f.endsWith('.json')).length;
    const body = JSON.stringify({ title: 'Unauthenticated probe', blocks: [{ kind: 'markdown', text: '# planted' }] });

    // (Ablation: drop isAuthorizedWrite from createRequestHandler and every case below
    // returns 200 -- which is the gadget: a local process posts its own board
    // naming any `cwd` it likes and reads that directory off the served page.)
    const none = await rawRequest(port, 'POST', '/api/board', {
      headers: { 'content-type': 'application/json' },
      body,
    });
    assert.equal(none.status, 401, 'a write with no secret must be refused');
    assert.equal(none.body, '', '401 carries no body: an unauthorised caller learns nothing');

    const wrong = await rawRequest(port, 'POST', '/api/board', {
      headers: { 'content-type': 'application/json', [SECRET_HEADER]: 'b'.repeat(64) },
      body,
    });
    assert.equal(wrong.status, 401, 'a wrong secret of the RIGHT LENGTH must still be refused');

    const short = await rawRequest(port, 'POST', '/api/board', {
      headers: { 'content-type': 'application/json', [SECRET_HEADER]: 'a' },
      body,
    });
    assert.equal(short.status, 401, 'a wrong secret of a different length must be refused, not throw');

    // ...and the same gate covers submit, not just board creation.
    const submit = await rawRequest(port, 'POST', `/api/board/${boardId}/submit`, {
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ round: 1, action: 'send', answers: [{ id: 'q1', choice: 'forged' }], comments: [] }),
    });
    assert.equal(submit.status, 401);

    assert.equal(
      readdirSync(path.join(home, 'boards')).filter(f => f.endsWith('.json')).length, before,
      'no unauthenticated write may have created a board',
    );
    assert.equal(readBoard(boardId, home).answers.q1.choice, 'Yes', 'the recorded answer must be untouched');
  });

  // --- the read gate --------------------------------
  //
  // THIS is the ablation site for the read gate. Delete the `isAuthorizedRead` block
  // from createRequestHandler and every assertion in this section fails while the rest
  // of the suite — and the rest of this file — stays green.

  const BROWSER_NAV = { accept: 'text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8' };

  await check('SEC: index, board page, search and the event stream are all refused with no credential', async () => {
    // The overturned decision: these four used to answer 200 to anything
    // that could open a socket, which handed every local process the source excerpts,
    // questions and answers of every board in the store.
    const index = await rawRequest(port, 'GET', '/', { headers: BROWSER_NAV });
    assert.equal(index.status, 401, 'the home page must not render without a credential');
    const boards = await rawRequest(port, 'GET', '/boards', { headers: BROWSER_NAV });
    assert.equal(boards.status, 401, 'the boards list must not render without a credential');

    const page = await rawRequest(port, 'GET', `/b/${boardId}`, { headers: BROWSER_NAV });
    assert.equal(page.status, 401, 'the served board page must not render without a credential');
    assert.ok(!page.body.includes('id="board-data"'), 'and must not leak the board JSON in the refusal');

    const search = await rawRequest(port, 'GET', '/api/search?q=trip');
    assert.equal(search.status, 401, 'archive search must not answer without a credential');

    const waiting = await rawRequest(port, 'GET', `/api/board/${boardId}/wait?round=1`);
    assert.equal(waiting.status, 401, '/wait must not answer without a credential');

    const sse = await openSseClient(port, boardId, { headers: {} });
    try {
      assert.equal(sse.status, 401, 'the SSE stream must not open without a credential');
    } finally {
      sse.req.destroy();
    }

    // The one deliberate exception, and the reason it is one: install.sh polls it with
    // plain curl to decide whether the service came up.
    const health = await rawRequest(port, 'GET', '/api/health');
    assert.equal(health.status, 200, '/api/health stays open — install.sh has no credential to offer');
  });

  await check('SEC: the vendored mermaid engine is the ONE asset a credential-less GET may have, and ui/styles still are not', async () => {
    // The stage that fetches it is sandboxed with no `allow-same-origin`, so it runs at
    // an opaque origin and its subresource request carries no cookie at all — gated, the
    // engine 401s and every diagram inside every posted artifact stays raw source. What
    // the exception discloses is a third-party library's own bytes under a name that is a
    // digest of them; see src/server.mjs's `isOpenRoute` for the full argument.
    const engine = await rawRequest(port, 'GET', `/b/${MERMAID_ASSET}`);
    assert.equal(engine.status, 200, 'a stage holds no credential, so the engine must answer without one');
    assert.match(engine.headers['content-type'] || '', /javascript/, 'and answer as script');

    // The exception is name-shaped and nothing else rides on it. (Ablation: widen
    // `isOpenRoute`'s test to `ASSET_NAME` and both of these turn 200.)
    const script = await rawRequest(port, 'GET', `/b/${SCRIPT_ASSET}`);
    assert.equal(script.status, 401, 'the client script is this board\'s own behaviour and stays gated');
    const style = await rawRequest(port, 'GET', `/b/${STYLE_ASSET}`);
    assert.equal(style.status, 401, 'the stylesheet stays gated');

    // A name that merely starts the right way is not the right shape.
    for (const name of ['mermaid-0123456789abcde.js', 'mermaid-0123456789abcdefg.js', 'mermaid-0123456789ABCDEF.js', 'mermaid-0123456789abcdef.css']) {
      const bad = await rawRequest(port, 'GET', `/b/${name}`);
      assert.equal(bad.status, 401, `"${name}" is not the engine's name shape and must stay behind the gate`);
    }
    // A hash-shaped name that is simply not on disk is still open, and says nothing:
    // 404, the same answer a credential-holding caller gets.
    const absent = await rawRequest(port, 'GET', '/b/mermaid-0123456789abcdef.js');
    assert.equal(absent.status, 404, 'an engine version this store never wrote is a plain 404');
  });

  await check('SEC: the refusal a browser navigation gets is a page naming the recovery command, not a bare status', async () => {
    const refused = await rawRequest(port, 'GET', `/b/${boardId}`, { headers: BROWSER_NAV });
    assert.equal(refused.status, 401);
    assert.match(refused.headers['content-type'] || '', /text\/html/, 'a navigation gets a page');
    // The page renders to any TAB that lands here -- a cross-origin-shaped navigation
    // among them -- so unlike the JSON `recover` field below (read by something that
    // already holds a terminal on this machine) it must not name this reader's home
    // directory or the account it belongs to. It gets the RELATIVE recovery command,
    // never the absolute one `recoveryCommand()` defaults to (Low: refusal-page
    // path/username disclosure).
    const pageCommand = recoveryCommand(undefined, { absolute: false });
    assert.ok(refused.body.includes(pageCommand), `the refusal must name the exact command: ${pageCommand}`);
    assert.match(refused.body, /node bin\/authorize\.mjs/, 'a bare relative command, actionable from inside the reader\'s own clone');
    assert.ok(!refused.body.includes(repoRoot()), 'the refusal page must not disclose the absolute clone path');
    assert.doesNotMatch(refused.body, /\/Users\//, 'nor, inside it, the username');
    assert.doesNotMatch(
      String(refused.headers['www-authenticate'] || ''), /./,
      'no WWW-Authenticate: a browser password prompt in front of the page explaining the fix is worse than no page at all'
    );

    // An API/XHR caller gets the status and no markup. Same code, so "no credential" is
    // one number everywhere and PROTOCOL.md can document one number. This caller
    // already holds a terminal on the machine (curl, the shim), so its JSON body keeps
    // the fully pasteable absolute command -- this low is scoped to the rendered page.
    const api = await rawRequest(port, 'GET', '/api/search?q=trip', { headers: BROWSER_NAV });
    assert.equal(api.status, 401, 'the same status for an API caller');
    assert.doesNotMatch(api.headers['content-type'] || '', /text\/html/, 'but not a page of markup');
    assert.equal(JSON.parse(api.body).recover, recoveryCommand(), 'it still names the fix, as one JSON field, in its pasteable absolute form');
  });

  await check('SEC: a handoff authorizes a browser exactly once, and lands it on a clean URL', async () => {
    const minted = JSON.parse((await rawRequest(port, 'POST', '/api/handoff', {
      headers: writeHeaders(SECRET),
      body: JSON.stringify({ boardId }),
    })).body);
    assert.match(minted.token, HANDOFF_TOKEN_RE, 'the handoff token is 32 random bytes as hex');

    const redeemed = await rawRequest(port, 'GET', `/auth/${minted.token}`, { headers: BROWSER_NAV });
    assert.equal(redeemed.status, 302, 'redeeming a handoff redirects rather than rendering');
    assert.equal(redeemed.headers.location, `/b/${boardId}`, 'to the board it was minted for');
    assert.doesNotMatch(redeemed.headers.location, /auth|token|secret|cb_session/, 'and the URL left in the address bar carries no credential');

    const setCookies = redeemed.headers['set-cookie'];
    const [cookie, tap] = setCookies.map(c => c.split(';')[0]);
    assert.match(cookie, /^cb_session=[0-9a-f]{64}$/);
    assert.match(tap, /^cb_tap=[0-9a-f]{64}$/);
    assert.notEqual(cookie.split('=')[1], tap.split('=')[1], 'neither value stands in for the other');
    assert.deepEqual(setCookies, [
      `${cookie}; Path=/; Max-Age=34560000; HttpOnly; SameSite=Strict`,
      `${tap}; Path=/; Max-Age=34560000; HttpOnly; SameSite=Lax`,
    ], 'host-only, unreadable to page script, 400 days, not Secure on the plain-http loopback origin, and only the tap one sent on a link tapped elsewhere');

    // The cookie alone, with no handoff and no secret, is
    // what makes reloading and bookmarking work.
    const reload = await rawRequest(port, 'GET', `/b/${boardId}`, { headers: { ...BROWSER_NAV, cookie } });
    assert.equal(reload.status, 200, 'the authorized browser renders the board');
    assert.ok(reload.body.includes('id="board-data"'));
    assert.deepEqual(reload.headers['set-cookie'], setCookies, 'and a visit renews the sign-in, the tap cookie a browser may not hold yet included');
    assert.ok(!reload.body.includes(cookie.split('=')[1]), 'the markup holds no credential: its bytes stay a pure function of the board JSON');

    // Single-use. The replay is what a process that read the URL out of
    // `ps` would attempt, and it gains nothing.
    const replay = await rawRequest(port, 'GET', `/auth/${minted.token}`, { headers: BROWSER_NAV });
    assert.equal(replay.status, 401, 'a handoff is single-use: replaying it is refused');
    assert.equal([].concat(replay.headers['set-cookie'] || []).length, 0, 'and hands out no cookie');
    assert.ok(replay.body.includes(recoveryCommand(undefined, { absolute: false })), 'the replay refusal is the same page as any other refusal');

    // Never-existed is the same answer as already-used: a poller must not learn that it
    // found a real token and merely arrived late.
    const forged = await rawRequest(port, 'GET', `/auth/${'f'.repeat(64)}`, { headers: BROWSER_NAV });
    assert.equal(forged.status, replay.status, 'a forged token and a spent one are refused identically');
    assert.equal(forged.body, replay.body, 'byte-identical: the refusal must not distinguish them');
  });

  await check('SEC: a handoff expires, and an expired one is refused exactly like a spent one', async () => {
    // Its own daemon, with a TTL short enough to watch elapse. The TTL seam exists for
    // this: asserting expiry against the 30s default would mean a 30s check.
    const ttlHome = mkdtempSync(path.join(tmpdir(), 'claude-board-ttl-'));
    const prev = process.env.CLAUDE_BOARD_HANDOFF_TTL_MS;
    process.env.CLAUDE_BOARD_HANDOFF_TTL_MS = '60';
    let ttlServer, ttlPort;
    try {
      ({ server: ttlServer, port: ttlPort } = await startServer({ home: ttlHome, port: 0, secret: SECRET }));
      const minted = JSON.parse((await rawRequest(ttlPort, 'POST', '/api/handoff', {
        headers: writeHeaders(SECRET), body: JSON.stringify({}),
      })).body);
      await sleep(200);
      const late = await rawRequest(ttlPort, 'GET', `/auth/${minted.token}`, { headers: BROWSER_NAV });
      assert.equal(late.status, 401, 'an expired handoff is refused');
      assert.equal([].concat(late.headers['set-cookie'] || []).length, 0, 'and sets no cookie');
    } finally {
      if (ttlServer) ttlServer.close();
      if (prev === undefined) delete process.env.CLAUDE_BOARD_HANDOFF_TTL_MS;
      else process.env.CLAUDE_BOARD_HANDOFF_TTL_MS = prev;
      rmSync(ttlHome, { recursive: true, force: true });
    }
  });

  await check('SEC: minting a handoff needs the secret — a browser cannot mint itself a second credential', async () => {
    const none = await rawRequest(port, 'POST', '/api/handoff', {
      headers: { 'content-type': 'application/json' }, body: '{}',
    });
    assert.equal(none.status, 401, 'no credential mints nothing');

    const asBrowser = await rawRequest(port, 'POST', '/api/handoff', {
      headers: { 'content-type': 'application/json', origin: `http://127.0.0.1:${port}`, 'sec-fetch-site': 'same-origin', cookie: sessionCookieHeader(SECRET) },
      body: '{}',
    });
    assert.equal(asBrowser.status, 401, 'the session cookie is accepted on submit and nowhere else — least of all on the route that mints credentials');
  });

  // --- the away origin (src/away.mjs) -------------------------------------------

  const AWAY = 'board.example.ts.net';
  const AWAY_ORIGIN = `https://${AWAY}`;
  const AWAY_FILE = path.join(path.dirname(SECRET_FILE), 'away');
  const COOKIE = sessionCookieHeader(SECRET);
  const awayOff = () => rmSync(AWAY_FILE, { recursive: true, force: true });
  const awayOn = (text = `${AWAY}\n`, mode = 0o600) => {
    awayOff();
    writeFileSync(AWAY_FILE, text);
    chmodSync(AWAY_FILE, mode);
  };
  const ORIGINS = [
    { name: 'loopback', host: `127.0.0.1:${port}`, url: `http://127.0.0.1:${port}`, attributes: '' },
    { name: 'away', host: AWAY, url: AWAY_ORIGIN, attributes: '; Secure' },
  ];
  const renewed = r => [].concat(r.headers['set-cookie'] || []);
  const TAP_ONLY = `${TAP_COOKIE}=${tapToken(SECRET)}`;
  const fullCookies = origin => [
    `${COOKIE}; Path=/; Max-Age=34560000; HttpOnly; SameSite=Strict${origin.attributes}`,
    `${TAP_ONLY}; Path=/; Max-Age=34560000; HttpOnly; SameSite=Lax${origin.attributes}`,
  ];

  await check('AWAY: the one configured name is answered, and every other host is refused as before it', async () => {
    const get = host => rawRequest(port, 'GET', '/boards', { host, headers: { cookie: COOKIE } });
    try {
      awayOff();
      assert.equal((await get(AWAY)).status, 403, 'no setting, no away host');

      awayOn();
      for (const host of [AWAY, `${AWAY}:443`, AWAY.toUpperCase(), `127.0.0.1:${port}`, `board.localhost:${port}`]) {
        assert.equal((await get(host)).status, 200, `Host "${host}" is this Mac's own or the configured name`);
      }
      for (const host of [
        'other.example.ts.net', 'attacker.test', `evil.${AWAY}`, `x${AWAY}`, `${AWAY}.evil.example`, `${AWAY}.`, 'example.ts.net',
        `${AWAY}:80`, `${AWAY}:8443`, `${AWAY}:0443`, `${AWAY}:`, `${AWAY}:443@evil.example`, `${AWAY}@127.0.0.1`, `${AWAY}:443:443`, '100.64.0.1',
      ]) {
        const r = await get(host);
        assert.equal(r.status, 403, `Host "${host}" is not the configured name`);
        assert.equal(r.body, '');
      }
    } finally {
      awayOff();
    }
  });

  await check('AWAY: a loopback name that came through a forwarder is refused on every route, away on or off, and the header changes nothing on the away name', async () => {
    const FORWARDED = { 'x-forwarded-for': '100.64.0.1', 'x-forwarded-host': `127.0.0.1:${port}`, 'x-forwarded-proto': 'https' };
    const rows = Object.entries(FORWARDED).flatMap(([name, value]) => [{ [name]: value }, { [name]: '' }]);
    const ownHome = mkdtempSync(path.join(tmpdir(), 'claude-board-forwarded-'));
    const { server: own, port: ownPort } = await startServer({ home: ownHome, port: 0, secret: SECRET });
    const said = [];
    const realError = console.error;
    console.error = (...args) => said.push(args.join(' '));
    try {
      for (const set of [awayOff, awayOn]) {
        set();
        for (const host of [`127.0.0.1:${ownPort}`, `localhost:${ownPort}`, '127.0.0.1', `[::1]:${ownPort}`, 'board.localhost']) {
          const { token } = JSON.parse((await rawRequest(ownPort, 'POST', '/api/handoff', { headers: writeHeaders(SECRET), body: '{}' })).body);
          for (const headers of rows) {
            for (const [method, pathName, given] of [
              ['GET', '/api/health', {}], ['GET', `/signin/${'f'.repeat(64)}`, {}], ['GET', `/auth/${token}`, BROWSER_NAV],
              ['GET', '/boards', { cookie: COOKIE }], ['GET', '/boards', { [SECRET_HEADER]: SECRET }], ['POST', '/api/handoff', writeHeaders(SECRET)],
            ]) {
              const r = await rawRequest(ownPort, method, pathName, { host, headers: { ...given, ...headers }, body: method === 'POST' ? '{}' : null });
              assert.deepEqual([r.status, r.body, renewed(r)], [403, '', []], `${method} ${pathName} on "${host}" with ${JSON.stringify(headers)}`);
            }
          }
          const spend = await rawRequest(ownPort, 'GET', `/auth/${token}`, { host, headers: BROWSER_NAV });
          assert.equal(spend.status, 302, 'no refused request spent the handoff');
        }
      }
      assert.ok(said.includes(`claude-board: refused host "127.0.0.1:${ownPort}": a loopback name through a forwarder`), said.join('\n'));

      // Past about 1000 headers older node releases drop the rest by default, so the forwarder's go
      // last here, as a sorting forwarder writes them after a device's own.
      const padded = (method, pathName, headers) => new Promise((resolve, reject) => {
        const lines = [
          `${method} ${pathName} HTTP/1.1`, `Host: 127.0.0.1:${ownPort}`, 'Connection: close', ...(method === 'POST' ? ['Content-Length: 2'] : []),
          ...Object.entries(writeHeaders(SECRET)).map(([name, value]) => `${name}: ${value}`),
          ...Array.from({ length: 1100 }, (_, i) => `a${i}:`), ...headers,
        ];
        const socket = net.connect(ownPort, '127.0.0.1', () => socket.write(`${lines.join('\r\n')}\r\n\r\n${method === 'POST' ? '{}' : ''}`));
        let answer = '';
        socket.setEncoding('latin1');
        socket.on('data', chunk => { answer += chunk; });
        socket.on('end', () => resolve(Number(/^HTTP\/1\.1 (\d{3}) /.exec(answer)?.[1])));
        socket.on('error', reject);
      });
      const { token } = JSON.parse((await rawRequest(ownPort, 'POST', '/api/handoff', { headers: writeHeaders(SECRET), body: '{}' })).body);
      for (const [method, pathName] of [['GET', `/auth/${token}`], ['GET', '/api/health'], ['POST', '/api/handoff']]) {
        for (const [name, value] of Object.entries(FORWARDED)) {
          assert.equal(await padded(method, pathName, [`${name}: ${value}`]), 403, `${method} ${pathName} with ${name} after 1100 headers`);
        }
      }
      assert.equal(await padded('GET', '/api/health', []), 200, 'the padding alone is no refusal');
      assert.equal(await padded('GET', `/auth/${token}`, []), 302, 'nor did a padded request spend the handoff');

      const signedIn = await rawRequest(ownPort, 'GET', '/boards', { host: AWAY, headers: { ...FORWARDED, 'x-forwarded-host': AWAY, cookie: COOKIE } });
      assert.equal(signedIn.status, 200, 'the away name carries them on every request');
      const none = await rawRequest(ownPort, 'GET', '/boards', { host: AWAY, headers: { ...FORWARDED, 'x-forwarded-host': AWAY } });
      assert.equal(none.status, 401, 'and they sign nobody in');
    } finally {
      console.error = realError;
      awayOff();
      own.close();
      rmSync(ownHome, { recursive: true, force: true });
    }
  });

  await check('AWAY: a setting that is not one well-formed name in an owner-only plain file leaves away off, loopback as it was, and is logged', async () => {
    const ownHome = mkdtempSync(path.join(tmpdir(), 'claude-board-awayfile-'));
    const { server: own, port: ownPort } = await startServer({ home: ownHome, port: 0, secret: SECRET });
    const get = host => rawRequest(ownPort, 'GET', '/boards', { host, headers: { cookie: COOKIE } });
    const refused = async what => {
      assert.equal((await get(AWAY)).status, 403, `${what}: away must be off`);
      assert.equal((await get(`127.0.0.1:${ownPort}`)).status, 200, `${what}: the Mac's own address must not notice`);
    };
    const said = [];
    const realError = console.error;
    console.error = (...args) => said.push(args.join(' '));
    try {
      for (const mode of [0o640, 0o604, 0o620, 0o602, 0o644, 0o000]) {
        awayOn(`${AWAY}\n`, mode);
        await refused(`mode ${mode.toString(8)}`);
      }
      assert.ok(said.some(line => line.includes(AWAY) && line.includes('mode 640')), `the log says which mode refused it: ${said.join('\n')}`);
      // Each holds or names the host asked for, so a reader any looser than "exactly this
      // name" turns one of them on.
      for (const text of ['', '\n', `${AWAY.toUpperCase()}\n`, ` ${AWAY}\n`, `${AWAY} \n`, `${AWAY}\n\n`, `${AWAY}\nother.example.ts.net\n`,
        `${AWAY}:443\n`, `https://${AWAY}\n`, `${AWAY}.\n`, `*.example.ts.net\n`]) {
        awayOn(text);
        await refused(JSON.stringify(text));
      }
      assert.ok(said.some(line => line.includes('does not hold one lowercase Tailscale name')), 'the log says a malformed setting is malformed');
      awayOn('a'.repeat(257));
      await refused('a file over the size of one name');
      assert.ok(said.some(line => line.endsWith('is too long to be one host name')), `the log says an oversized setting is too long: ${said.join('\n')}`);
      for (const name of ['attacker.test', 'ts.net', 'example.ts.net', '-a.example.ts.net', 'a..example.ts.net', 'board.example.ts.net.attacker.test']) {
        awayOn(`${name}\n`);
        assert.equal((await get(name)).status, 403, `"${name}" is not a name this Mac can be forwarded under`);
      }
      awayOff();
      await execFileAsync('mkfifo', ['-m', '600', AWAY_FILE]);
      // A daemon that blocks opening the fifo blocks this process with it, so a writer in
      // another process is what lets go of it, and its mark is what says that was needed.
      const waited = path.join(ownHome, 'waited');
      const writer = spawn(process.execPath, ['-e', `setTimeout(() => {
        fs.writeFileSync(${JSON.stringify(waited)}, '');
        fs.openSync(${JSON.stringify(AWAY_FILE)}, 'w');
      }, 10_000)`], { stdio: 'ignore' });
      try {
        await refused('a fifo');
      } finally {
        writer.kill('SIGKILL');
      }
      assert.ok(!existsSync(waited), 'the daemon never waits for a writer');
      assert.ok(said.some(line => line.endsWith('is not a plain file')), 'the log says a fifo is no plain file');
      awayOff();
      mkdirSync(AWAY_FILE);
      await refused('a directory');
      awayOff();
      const real = path.join(home, 'away-elsewhere');
      writeFileSync(real, `${AWAY}\n`, { mode: 0o600 });
      symlinkSync(real, AWAY_FILE);
      await refused('a symlink');
    } finally {
      console.error = realError;
      awayOff();
      own.close();
      rmSync(ownHome, { recursive: true, force: true });
    }
  });

  await check('AWAY: a refused host is logged once with its reason, quoted and cut short, and no caller can grow the log at will', async () => {
    const logHome = mkdtempSync(path.join(tmpdir(), 'claude-board-hostlog-'));
    const said = [];
    const realError = console.error;
    let own, ownPort;
    try {
      ({ server: own, port: ownPort } = await startServer({ home: logHome, port: 0, secret: SECRET }));
      console.error = (...args) => said.push(args.join(' '));
      const get = host => rawRequest(ownPort, 'GET', '/', { host });
      await get('attacker.test');
      await get('attacker.test');
      awayOn();
      await get(`evil"${'x'.repeat(400)}`);
      await get('evil\u009b31m\u0080\u009f\u00a1');
      assert.deepEqual(said, [
        'claude-board: refused host "attacker.test": away is off',
        `claude-board: refused host "evil\\"${'x'.repeat(115)}": not a loopback name and not the configured away name`,
        'claude-board: refused host "evil\\u009b31m\\u0080\\u009f\u00a1": not a loopback name and not the configured away name',
      ]);
      for (let i = 0; i < 60; i++) await get(`h${i}.test`);
      assert.equal(said.length, 21, 'twenty hosts an hour, and one line saying the rest are not logged');
      assert.match(said.at(-1), /not logged/);
    } finally {
      console.error = realError;
      awayOff();
      if (own) own.close();
      rmSync(logHome, { recursive: true, force: true });
    }
  });

  const AWAY_BUTTON = /^POST \/auth\/(:token|<token>)$/;
  // Every route PROTOCOL.md documents, with each placeholder filled. A route nobody wrote
  // down yet is stood for by the last two: both gates refuse what they do not list. The away
  // sign-in button takes its own page's press with no credential (the AWAY LINK rows).
  const ROUTES = [...new Set(
    [...readFileSync(path.join(checkoutRoot, 'PROTOCOL.md'), 'utf8').matchAll(/^(GET|POST) +(\/\S*)/gm)]
      .map(([, method, route]) => `${method} ${route}`),
  ), 'POST /auth/:token', 'GET /api/not-a-route', 'POST /api/not-a-route/x/y'].map(line => {
    const [method, route] = line.split(' ');
    const filled = route.replace(/\[.*$/, '').replace(/\?.*$/, '')
      .replace('/api/board/:id', `/api/board/${boardId}`)
      .replace('worker-<hash>.js', STREAM_WORKER_FILE)
      .replace('<asset>', SCRIPT_ASSET).replace(':boardId', boardId).replace('<name>', `${'0'.repeat(64)}.png`)
      .replace(/:token|<token>/, 'f'.repeat(64)).replace(':key', 'WALK').replace(/:o?id/g, 'x');
    return { method, pathName: filled, line };
  });
  const COOKIE_WRITE_ROUTES = new Set([
    ...['submit', 'attended', 'activity'].map(a => `POST /api/board/:id/${a}`),
    ...['ensure', 'pause', 'resume', 'reset', 'settings', 'preview', 'notifyTest', 'forward', 'restart'].map(a => `POST /api/pomodoro/${a}`),
    ...['watch', 'unwatch', 'beat'].map(a => `POST /api/stream/:id/${a}`),
    ...['order', 'recheck'].map(a => `POST /api/mission/:key/${a}`),
    'POST /api/mission/:key/step/:id/done', 'POST /api/session/:id/order', 'POST /api/store/prune',
  ]);
  const SECRET_READ_ROUTES = /^GET \/api\/(board\/:id\/(wait|read)|binding|mission\/:key)\b/;
  const OPEN_ON_LOOPBACK = /^GET \/(api\/health|signin\/)/;

  await check('AWAY: a caller holding nothing is refused on every route, by the local address and the away name alike', async () => {
    assert.ok(ROUTES.length > 50, `the walk must read the documented routes, got ${ROUTES.length}`);
    try {
      awayOn();
      for (const { method, pathName, line } of ROUTES) {
        for (const origin of ORIGINS) {
          const open = origin.name === 'loopback' && OPEN_ON_LOOPBACK.test(line);
          const r = await rawRequest(port, method, pathName, { host: origin.host, headers: { 'content-type': 'application/json' } });
          if (open) assert.notEqual(r.status, 401, `${line} stays open on loopback`);
          else assert.equal(r.status, 401, `${line} on ${origin.name} with no credential answered ${r.status}`);
          assert.deepEqual(renewed(r), [], `${line} on ${origin.name} signs nobody in`);
        }
      }
      const api = await rawRequest(port, 'GET', '/api/search?q=x', { host: AWAY });
      assert.ok(!api.body.includes(repoRoot()), 'the refusal names no path on this Mac to a device that holds nothing');
    } finally {
      awayOff();
    }
  });

  await check('AWAY: a request target that is no URL is a 400 with no body on both origins, to a caller holding nothing', async () => {
    try {
      awayOn();
      for (const origin of ORIGINS) {
        for (const method of ['GET', 'POST']) {
          const r = await rawRequest(port, method, '//[', { host: origin.host });
          assert.deepEqual([r.status, r.body], [400, ''], `${method} on ${origin.name}`);
        }
      }
    } finally {
      awayOff();
    }
  });

  await check('AWAY: only the mermaid engine is served with no cookie; its neighbours under /b/ are not', async () => {
    try {
      awayOn();
      const engine = await rawRequest(port, 'GET', `/b/${MERMAID_ASSET}`, { host: AWAY });
      assert.equal(engine.status, 200, 'a sandboxed stage holds no cookie on any origin');
      assert.match(engine.headers['content-type'] || '', /javascript/);
      for (const name of [SCRIPT_ASSET, STYLE_ASSET, boardId, `${boardId}/${MERMAID_ASSET}`, `${MERMAID_ASSET}/x`, 'mermaid-0123456789ABCDEF.js', 'mermaid-0123456789abcdef.css']) {
        assert.equal((await rawRequest(port, 'GET', `/b/${name}`, { host: AWAY })).status, 401, `/b/${name} needs the cookie`);
      }
    } finally {
      awayOff();
    }
  });

  await check('AWAY: the secret header is ignored, so every route that takes the secret alone refuses an away caller, with a cookie or without', async () => {
    try {
      awayOn();
      for (const { method, pathName, line } of ROUTES) {
        const headers = { 'content-type': 'application/json', [SECRET_HEADER]: SECRET };
        const bare = await rawRequest(port, method, pathName, { host: AWAY, headers, body: method === 'POST' ? '{}' : null });
        assert.equal(bare.status, 401, `${line}: the secret must be worth nothing away`);
        const secretOnly = method === 'POST' ? !AWAY_BUTTON.test(line) && !COOKIE_WRITE_ROUTES.has(line) : SECRET_READ_ROUTES.test(line);
        if (!secretOnly) continue;
        const signedIn = await rawRequest(port, method, pathName, {
          host: AWAY,
          headers: { ...headers, cookie: COOKIE, origin: AWAY_ORIGIN, 'sec-fetch-site': 'same-origin' },
          body: method === 'POST' ? '{}' : null,
        });
        assert.equal(signedIn.status, 401, `${line}: a signed-in browser has no such power, and neither has an away device`);
        assert.deepEqual(renewed(signedIn), [], `${line}: a refused request renews nothing`);
      }
      const pm = await rawRequest(port, 'POST', '/api/mission/WALK/order', {
        host: AWAY, headers: { 'content-type': 'application/json', [SECRET_HEADER]: SECRET, cookie: COOKIE }, body: JSON.stringify({ kind: 'pm', text: 'x' }),
      });
      assert.equal(pm.status, 401, 'a pm order wants the secret, which is worth nothing away');
    } finally {
      awayOff();
    }
  });

  await check('AWAY: a signed-in device reads the pages and answers a round, and its answer is the one the waiting agent gets', async () => {
    try {
      awayOn();
      for (const pathName of ['/', '/boards', `/b/${boardId}`]) {
        const page = await rawRequest(port, 'GET', pathName, { host: AWAY, headers: { ...BROWSER_NAV, cookie: COOKIE, 'sec-fetch-site': 'none' } });
        assert.equal(page.status, 200, pathName);
        assert.ok(!page.body.includes(`127.0.0.1:${port}`), `${pathName} prints no address the device cannot reach`);
      }
      const asked = await postBoard(port, SECRET, { title: 'Away', blocks: [{ kind: 'question', prompt: 'Merge?', widget: 'single', options: [{ label: 'Yes' }] }] });
      const qid = readBoard(asked.boardId, home).blocks[0].id;
      const send = headers => rawRequest(port, 'POST', `/api/board/${asked.boardId}/submit`, {
        host: AWAY, headers: { 'content-type': 'application/json', cookie: COOKIE, ...headers },
        body: JSON.stringify({ round: 1, action: 'send', answers: [{ id: qid, status: 'answered', choice: 'Yes', note: '' }], comments: [] }),
      });
      for (const headers of [
        { origin: `http://${AWAY}` }, { origin: 'null' }, { origin: `http://127.0.0.1:${port}` }, { origin: 'https://other.example.ts.net' }, { origin: `${AWAY_ORIGIN}:8443` },
        { 'sec-fetch-site': 'cross-site' }, { 'sec-fetch-site': 'same-site' },
      ]) {
        assert.equal((await send(headers)).status, 403, `a write from another origin: ${JSON.stringify(headers)}`);
      }
      assert.equal(readBoard(asked.boardId, home).rounds[0].status, 'open', 'no refused write touched the round');
      assert.equal((await send({ origin: AWAY_ORIGIN, 'sec-fetch-site': 'same-origin' })).status, 200);
      const packet = await (await fetch(`${base}/api/board/${asked.boardId}/wait?round=1`)).json();
      assert.deepEqual([packet.status, packet.answers[0].choice, packet.url], ['submitted', 'Yes', `${base}/b/${asked.boardId}`],
        'the agent, on the Mac, gets the answer and a link that works there');
    } finally {
      awayOff();
    }
  });

  const NAVIGATION = { 'sec-fetch-mode': 'navigate', 'sec-fetch-dest': 'document', 'sec-fetch-user': '?1' };
  const TAPS = {
    'a browser that sends no Sec-Fetch header': {},
    'a tap on another site': { ...NAVIGATION, 'sec-fetch-site': 'cross-site' },
    'a tap on a same-site page': { ...NAVIGATION, 'sec-fetch-site': 'same-site' },
    'a typed address': { ...NAVIGATION, 'sec-fetch-site': 'none' },
    'the board\'s own link': { ...NAVIGATION, 'sec-fetch-site': 'same-origin' },
  };

  await check('the tap cookie alone opens a board page and nothing else, renewing nothing, on the Mac and away', async () => {
    const before = snapshotTree(home);
    try {
      awayOn();
      for (const origin of ORIGINS) {
        for (const [how, headers] of Object.entries(TAPS)) {
          for (const { method, pathName, line } of ROUTES) {
            const r = await rawRequest(port, method, pathName, {
              host: origin.host,
              headers: {
                ...BROWSER_NAV, ...headers, cookie: TAP_ONLY,
                ...(method === 'POST' ? { 'content-type': 'application/json', origin: origin.url, 'sec-fetch-site': 'same-origin' } : {}),
              },
              body: method === 'POST' ? '{}' : null,
            });
            const what = `${origin.name}, ${how}: ${line}`;
            if (pathName === `/b/${boardId}`) {
              assert.equal(r.status, 200, what);
              assert.ok(r.body.includes('id="board-data"'), what);
            } else if (origin.name === 'loopback' && OPEN_ON_LOOPBACK.test(line)) {
              assert.notEqual(r.status, 401, what);
            } else {
              assert.equal(r.status, 401, `${what} answered ${r.status}`);
            }
            assert.deepEqual(renewed(r), [], `${what} signs nobody in`);
          }
          for (const pathName of ['/?q=x', `/b/${STYLE_ASSET}`]) {
            assert.equal((await rawRequest(port, 'GET', pathName, { host: origin.host, headers: { ...headers, cookie: TAP_ONLY } })).status, 401, `${origin.name}, ${how}: ${pathName}`);
          }
          const head = await rawRequest(port, 'HEAD', `/b/${boardId}`, { host: origin.host, headers: { cookie: TAP_ONLY, origin: origin.url } });
          assert.equal(head.status, 401, `${origin.name}: the tap cookie is for a GET`);
        }
      }
      awayOff();
      const after = snapshotTree(home);
      for (const [rel, file] of before) assert.equal(after.get(rel)?.sha, file.sha, `a tap writes nothing: ${rel}`);
      assert.equal(after.size, before.size);
    } finally {
      awayOff();
    }
  });

  await check('the tap cookie opens a board only as a top-level page, and only with its own value', async () => {
    try {
      awayOn();
      for (const origin of ORIGINS) {
        const open = async (what, headers) => {
          const r = await rawRequest(port, 'GET', `/b/${boardId}`, { host: origin.host, headers: { ...BROWSER_NAV, cookie: TAP_ONLY, ...headers } });
          assert.equal(r.status, 401, `${origin.name}: ${what}`);
          assert.ok(!r.body.includes('id="board-data"'));
        };
        for (const site of ['cross-site', 'same-site', 'same-origin', 'none']) {
          for (const [what, headers] of Object.entries({
            'an iframe': { 'sec-fetch-dest': 'iframe' }, 'an embed': { 'sec-fetch-dest': 'embed' }, 'an image': { 'sec-fetch-dest': 'image', 'sec-fetch-mode': 'no-cors' },
            'a fetch': { 'sec-fetch-dest': 'empty', 'sec-fetch-mode': 'cors' }, 'a document nobody navigated to': { 'sec-fetch-mode': 'cors' },
            'a prefetch': { 'sec-purpose': 'prefetch' }, 'a prerender': { 'sec-purpose': 'prefetch;prerender' }, 'an old prefetch': { purpose: 'prefetch' },
            'a foreign origin': { origin: 'https://evil.example' }, 'a null origin': { origin: 'null' }, 'its own origin': { origin: origin.url },
          })) await open(`${what} (${site})`, { ...NAVIGATION, 'sec-fetch-site': site, ...headers });
          await open(`no mode (${site})`, { 'sec-fetch-site': site, 'sec-fetch-dest': 'document' });
          await open(`no destination (${site})`, { 'sec-fetch-site': site, 'sec-fetch-mode': 'navigate' });
          await open(`a site alone (${site})`, { 'sec-fetch-site': site });
        }
        await open('a prefetch with no Sec-Fetch header', { purpose: 'prefetch' });
        await open('a null origin with no Sec-Fetch header', { origin: 'null' });
        const flipped = tapToken(SECRET).replace(/.$/, c => (c === '0' ? '1' : '0'));
        for (const cookie of ['', `${TAP_COOKIE}=`, `${TAP_COOKIE}=${flipped}`, `${TAP_COOKIE}=${sessionToken(SECRET)}`, `${SESSION_COOKIE}=${tapToken(SECRET)}`, `${TAP_COOKIE}=${SECRET}`]) {
          await open(`the cookie ${JSON.stringify(cookie)}`, { cookie });
        }
        const asSession = await rawRequest(port, 'GET', '/', { host: origin.host, headers: { cookie: `${SESSION_COOKIE}=${tapToken(SECRET)}` } });
        assert.equal(asSession.status, 401, `${origin.name}: the tap value is no session`);
      }
      const asSecret = await rawRequest(port, 'GET', '/', { headers: { [SECRET_HEADER]: tapToken(SECRET) } });
      assert.equal(asSecret.status, 401, 'nor the secret');
    } finally {
      awayOff();
    }
  });

  await check('a signed-in browser another page sent to a list is told to type the address, on a page with nothing to press', async () => {
    const sentFromElsewhere = [TAPS['a browser that sends no Sec-Fetch header'], TAPS['a tap on another site'], TAPS['a tap on a same-site page']];
    const lists = { '/': '/', '/flow': '/flow', '/boards': '/boards', '/?q=%3Cb%3Ex': '/', '/boards?q=x': '/boards' };
    const NEW_TITLE = 'You are signed in here';
    try {
      awayOn();
      for (const origin of ORIGINS) {
        const get = (pathName, headers) => rawRequest(port, 'GET', pathName, { host: origin.host, headers: { ...BROWSER_NAV, cookie: TAP_ONLY, ...headers } });
        const presentPage = (await get('/', { cookie: '' })).body;
        assert.match(presentPage, origin.name === 'away' ? /<h1>This device is not signed in<\/h1>/ : /<h1>This browser is not authorized<\/h1>/);
        const staysPresent = async (what, pathName, headers) => {
          const r = await get(pathName, headers);
          assert.deepEqual([r.status, r.body, renewed(r)], [401, presentPage, []], `${origin.name}: ${what}`);
        };
        for (const [pathName, shown] of Object.entries(lists)) {
          for (const headers of sentFromElsewhere) {
            for (const cookie of [TAP_ONLY, ...(headers['sec-fetch-site'] ? [`${COOKIE}; ${TAP_ONLY}`] : [])]) {
              const what = `${origin.name} ${pathName} ${JSON.stringify(headers)}`;
              const r = await get(pathName, { ...headers, cookie });
              assert.equal(r.status, 401, what);
              const body = r.body.slice(r.body.indexOf('<body>'));
              assert.equal(body.replace(/<[^>]*>/g, ' ').replace(/\s+/g, ' ').trim(),
                `${NEW_TITLE} Another page sent you here, so the list stays closed. Type this address in the address bar, or use your bookmark. ${origin.url}${shown}`, what);
              assert.doesNotMatch(body, /href|<(?:a|script|form|button|input|iframe)\b/i, what);
              assert.match(r.body, /<title>claude-board — you are signed in here<\/title>/);
              assert.deepEqual([r.headers['cache-control'], r.headers['x-frame-options'], r.headers['content-security-policy']], ['no-store', 'DENY', CSP], what);
              assert.deepEqual(renewed(r), [], `${what} signs nobody in`);
            }
          }
          const flipped = tapToken(SECRET).replace(/.$/, c => (c === '0' ? '1' : '0'));
          for (const cookie of ['', `${TAP_COOKIE}=${flipped}`, `${TAP_COOKIE}=${tapToken('b'.repeat(64))}`, `${TAP_COOKIE}=${sessionToken(SECRET)}`, `${SESSION_COOKIE}=${tapToken(SECRET)}`]) {
            for (const headers of sentFromElsewhere) await staysPresent(`the cookie ${JSON.stringify(cookie)} on ${pathName}`, pathName, { ...headers, cookie });
          }
          for (const how of ['a typed address', 'the board\'s own link']) await staysPresent(`${how} with the session cookie gone`, pathName, TAPS[how]);
          for (const headers of [{ 'sec-fetch-dest': 'iframe' }, { 'sec-fetch-mode': 'cors' }, { 'sec-purpose': 'prefetch' }, { origin: 'https://evil.example' }]) {
            await staysPresent(`${JSON.stringify(headers)} on ${pathName}`, pathName, { ...TAPS['a tap on another site'], ...headers });
          }
        }
        for (const pathName of [`/b/${STYLE_ASSET}`, '/boards/', '/nothing']) await staysPresent(pathName, pathName, TAPS['a tap on another site']);
        await staysPresent('a framed board', `/b/${boardId}`, { ...TAPS['a tap on another site'], 'sec-fetch-dest': 'iframe' });
        for (const [pathName, headers] of [['/api/missions', {}], ['/', { accept: '*/*' }]]) {
          const json = await get(pathName, { ...TAPS['a tap on another site'], ...headers });
          const refused = await get(pathName, { ...headers, cookie: '' });
          assert.equal(json.status, 401);
          assert.deepEqual([JSON.parse(json.body).error, json.body], ['no claude-board credential', refused.body], `${origin.name}: ${pathName}`);
        }
      }
    } finally {
      awayOff();
    }
  });

  await check('the session cookie opens every page (Missions, Boards, Flow, a track page, a board) from here and none from another site, whatever the tap cookie beside it opens', async () => {
    assert.equal((await rawRequest(port, 'POST', '/api/mission/TRACKED', { headers: writeHeaders(SECRET), body: JSON.stringify({ title: 'Tracked' }) })).status, 200);
    try {
      awayOn();
      for (const origin of ORIGINS) {
        const get = (pathName, headers) => rawRequest(port, 'GET', pathName, { host: origin.host, headers: { ...BROWSER_NAV, ...headers } });
        const pages = ['/', '/boards', '/flow', '/track/TRACKED', `/b/${boardId}`];
        for (const [how, headers] of Object.entries(TAPS)) {
          const elsewhere = /cross-site|same-site/.test(headers['sec-fetch-site']);
          for (const pathName of pages) {
            const alone = await get(pathName, { ...headers, cookie: COOKIE });
            assert.equal(alone.status, elsewhere ? 401 : 200, `${origin.name}, ${how}: ${pathName}`);
            assert.deepEqual(renewed(alone), elsewhere ? [] : fullCookies(origin));
            const both = await get(pathName, { ...headers, cookie: `${COOKIE}; ${TAP_ONLY}` });
            assert.equal(both.status, elsewhere && pathName !== `/b/${boardId}` ? 401 : 200, `${origin.name}, ${how}, with both: ${pathName}`);
            assert.deepEqual(renewed(both), elsewhere ? [] : fullCookies(origin));
          }
        }
        for (const headers of [{ origin: 'null' }, { 'sec-fetch-site': 'cross-site', 'sec-fetch-mode': 'cors', 'sec-fetch-dest': 'empty' }]) {
          assert.equal((await get('/api/missions', { ...headers, cookie: COOKIE })).status, 401, `${origin.name}: ${JSON.stringify(headers)} reads nothing`);
        }
      }
    } finally {
      awayOff();
    }
  });

  await check('a request the cookie authorized renews the sign-in for 400 days, with the origin\'s own attributes, and nothing else does', async () => {
    try {
      awayOn();
      for (const origin of ORIGINS) {
        const ask = (method, pathName, headers, body = null) => rawRequest(port, method, pathName, { host: origin.host, headers, body });
        for (const pathName of ['/', `/b/${boardId}`, '/api/waiting']) {
          assert.deepEqual(renewed(await ask('GET', pathName, { cookie: COOKIE })), fullCookies(origin), `${origin.name} ${pathName}`);
        }
        const write = await ask('POST', '/api/mission/NONE/recheck', { 'content-type': 'application/json', cookie: COOKIE, origin: origin.url, 'sec-fetch-site': 'same-origin' }, '{}');
        assert.deepEqual(renewed(write), fullCookies(origin), `${origin.name}: a write in use renews it too`);

        for (const pathName of ['/', `/b/${boardId}`]) {
          for (const purpose of [{ 'sec-purpose': 'prefetch' }, { purpose: 'prefetch' }]) {
            const prefetched = await ask('GET', pathName, { cookie: COOKIE, 'sec-fetch-site': 'same-origin', ...purpose });
            assert.equal(prefetched.status, 200, `${origin.name} ${pathName} ${JSON.stringify(purpose)}: the prefetch gets the page`);
            assert.deepEqual(renewed(prefetched), [], `${origin.name} ${pathName} ${JSON.stringify(purpose)}: a prefetch is not use`);
          }
        }
        assert.deepEqual(renewed(await ask('GET', `/b/${MERMAID_ASSET}`, { cookie: COOKIE })), [], 'an open route asks for no sign-in and renews none');
        for (const pathName of [`/api/board/${boardId}/events`, '/api/events', '/api/stream']) {
          const headers = await new Promise((resolve, reject) => {
            const req = http.request({ host: '127.0.0.1', port, path: pathName, headers: { host: origin.host, cookie: COOKIE } }, res => {
              resolve(res.headers);
              req.destroy();
            });
            req.on('error', reject);
            req.end();
          });
          assert.match(headers['content-type'], /event-stream/, `${origin.name} ${pathName} opens`);
          assert.equal(headers['set-cookie'], undefined, `${origin.name} ${pathName}: a stream renews nothing`);
        }
      }
      const bySecret = await rawRequest(port, 'GET', '/', { headers: { [SECRET_HEADER]: SECRET, cookie: COOKIE } });
      assert.deepEqual(renewed(bySecret), [], 'the secret\'s holder is not a browser');
    } finally {
      awayOff();
    }
  });

  await check('GET / and the Boards list ask the browser to prefetch board links on a hover, and never to prerender', async () => {
    for (const pathName of ['/', '/boards']) {
      const r = await rawRequest(port, 'GET', pathName, { headers: { cookie: COOKIE } });
      assert.equal(r.status, 200, pathName);
      const rules = [...r.body.matchAll(/<script type="speculationrules">([\s\S]*?)<\/script>/g)].map(m => JSON.parse(m[1]));
      assert.deepEqual(rules, [{ prefetch: [{ where: { href_matches: '/b/:id' }, eagerness: 'moderate' }] }], pathName);
      assert.match(r.headers['content-security-policy'], /script-src [^;]*'unsafe-inline'/, `${pathName}: the inline rules run under the page's policy`);
    }
    const list = await rawRequest(port, 'GET', '/boards', { headers: { cookie: COOKIE } });
    const links = [...list.body.matchAll(/<a class="thread-item[^"]*" href="([^"]+)"/g)].map(m => new URL(m[1], `http://127.0.0.1:${port}/boards`).pathname);
    assert.ok(links.length > 0, 'the Boards list shows board links');
    const prefetched = /^\/b\/[^/]+$/;
    for (const pathName of links) assert.match(pathName, prefetched, `${pathName} is prefetched`);
    assert.doesNotMatch(`/b/${boardId}/${'a'.repeat(64)}.png`, prefetched, 'a board image is no board link');
  });

  await check('a request over one second, timed from its start to the daemon\'s end of the response, writes one log line with its method and route, a token never named, and a faster one, a /wait or a stream writes none', async () => {
    const slowHome = mkdtempSync(path.join(tmpdir(), 'claude-board-http-slow-'));
    let elapsed = 0;
    let reads = 0;
    let clock = 0;
    const now = () => {
      reads++;
      const at = clock;
      clock += elapsed;
      return at;
    };
    const handler = createRequestHandler({ home: slowHome, secret: SECRET, now });
    const slowServer = http.createServer(handler);
    await new Promise(resolve => slowServer.listen(0, '127.0.0.1', resolve));
    const slowPort = slowServer.address().port;
    const said = [];
    const realError = console.error;
    console.error = (...args) => said.push(args.join(' '));
    const timed = async (ms, method, pathName, headers = { [SECRET_HEADER]: SECRET }) => {
      elapsed = ms;
      said.length = 0;
      const before = reads;
      const r = await rawRequest(slowPort, method, pathName, { headers });
      await waitForCount(() => Array.from({ length: reads - before }), 2);
      assert.equal(reads - before, 2, `${pathName}: the clock is read at the request's start and its end`);
      return r;
    };
    try {
      const { boardId: id } = await postBoard(slowPort, SECRET, { title: 'slow', blocks: [{ kind: 'markdown', text: 'hello' }] });
      await timed(1500, 'GET', `/b/${id}?stages=held`);
      assert.deepEqual(said, ['claude-board: slow request: GET /b/:param took 1500 ms']);
      await timed(1001, 'GET', `/api/board/${id}/read`);
      assert.deepEqual(said, ['claude-board: slow request: GET /api/board/:param/read took 1001 ms']);
      await timed(2000, 'GET', `/signin/${'f'.repeat(64)}`, {});
      assert.deepEqual(said, ['claude-board: slow request: GET /signin/:param took 2000 ms'], 'a sign-in link\'s token never reaches the log');
      await timed(2000, 'GET', `/auth/${'f'.repeat(64)}`, {});
      assert.deepEqual(said, ['claude-board: slow request: GET /auth/:param took 2000 ms'], 'nor does a handed-off link\'s');
      for (const [ms, pathName] of [[1000, `/b/${id}`], [0, '/boards'], [999, '/api/health']]) {
        await timed(ms, 'GET', pathName);
        assert.deepEqual(said, [], `${pathName} in ${ms} ms writes nothing`);
      }
      elapsed = 500;
      said.length = 0;
      const responses = [];
      slowServer.on('request', (req, res) => responses.push({ url: req.url, res }));
      const { boardId: big } = await postBoard(slowPort, SECRET, { title: 'big', blocks: Array.from({ length: 16 }, () => ({ kind: 'markdown', text: 'x'.repeat(500_000) })) });
      let before = reads;
      const slowReader = net.connect(slowPort, '127.0.0.1');
      slowReader.on('error', () => {});
      slowReader.pause();
      slowReader.write(`GET /b/${big} HTTP/1.1\r\nhost: 127.0.0.1:${slowPort}\r\n${SECRET_HEADER}: ${SECRET}\r\nconnection: close\r\n\r\n`);
      const [bigPage] = (await waitForCount(() => responses.filter(({ url, res }) => url === `/b/${big}` && res.writableEnded), 1, { timeoutMs: 30_000 })).map(({ res }) => res);
      assert.ok(bigPage && !bigPage.writableFinished, 'the daemon ended the response while the client had yet to read it');
      clock += 5000;
      const closed = new Promise(resolve => bigPage.once('close', resolve));
      slowReader.on('data', () => {});
      slowReader.resume();
      await closed;
      slowReader.destroy();
      assert.equal(reads - before, 2, 'the clock is read at the request\'s start and its end');
      assert.deepEqual(said, [], 'a response the daemon ended in 500 ms writes nothing, however slowly its client reads');

      elapsed = 0;
      said.length = 0;
      before = reads;
      const waited = rawRequest(slowPort, 'GET', `/api/board/${id}/wait?round=1`, { headers: { [SECRET_HEADER]: SECRET } });
      await waitForCount(() => Array.from({ length: reads - before }), 1);
      clock += 1500;
      const sent = await rawRequest(slowPort, 'POST', `/api/board/${id}/submit`, { headers: writeHeaders(SECRET), body: JSON.stringify({ round: 1, action: 'send', answers: [] }) });
      assert.equal(sent.status, 200, 'the round is sent');
      assert.equal((await waited).status, 200, 'and the /wait held on it answers');
      await waitForCount(() => Array.from({ length: reads - before }), 4);
      assert.equal(reads - before, 4, 'the clock is read at each request\'s start and its end');
      assert.deepEqual(said, [], 'a /wait held open past a second is no slow request');

      elapsed = 5000;
      said.length = 0;
      before = reads;
      const stream = await openSseClient(slowPort, id, { secret: SECRET });
      stream.req.destroy();
      await waitForCount(() => Array.from({ length: reads - before }), 2);
      assert.deepEqual(said, [], 'a stream held open is no slow request');
    } finally {
      console.error = realError;
      slowServer.close();
      handler.close();
      rmSync(slowHome, { recursive: true, force: true });
    }
  });

  const STREAM_PATHS = id => [`/api/board/${id}/events`, '/api/events', '/api/stream'];
  const openStream = (origin, pathName, credential = { cookie: COOKIE }) => new Promise((resolve, reject) => {
    const req = http.request({ host: '127.0.0.1', port, path: pathName, headers: { host: origin.host, ...credential } }, res => {
      const stream = { name: `${origin.name} ${pathName} ${Object.keys(credential)}`, away: origin.name === 'away', status: res.statusCode, text: '', heartbeats: 0, ended: false, req };
      res.setEncoding('utf8');
      res.on('data', chunk => {
        stream.text += chunk;
        stream.heartbeats = stream.text.split(': heartbeat').length - 1;
      });
      res.on('end', () => { stream.ended = true; });
      resolve(stream);
    });
    req.on('error', reject);
    req.end();
  });
  const until = async (what, met) => {
    const deadline = Date.now() + 10_000;
    while (!met()) {
      assert.ok(Date.now() < deadline, what);
      await sleep(5);
    }
  };
  const livesOn = async stream => {
    const seen = stream.heartbeats;
    await until(`${stream.name} lives on`, () => stream.ended || stream.heartbeats >= seen + 3);
    assert.equal(stream.ended, false, stream.name);
  };

  await check('turning away off ends each stream a device holds open within one heartbeat, and none the Mac holds', async () => {
    const streams = [];
    try {
      awayOn();
      for (const origin of ORIGINS) {
        for (const pathName of STREAM_PATHS(boardId)) streams.push(await openStream(origin, pathName));
      }
      for (const stream of streams) await until(`${stream.name} lives while away is on`, () => stream.heartbeats >= 2);
      assert.deepEqual(streams.filter(s => s.ended), []);
      awayOff();
      for (const stream of streams.filter(s => s.away)) await until(`${stream.name} ends once away is off`, () => stream.ended);
      await Promise.all(streams.filter(s => !s.away).map(livesOn));
    } finally {
      for (const stream of streams) stream.req.destroy();
      awayOff();
    }
  });

  await check('changing the secret signs every browser out, on the Mac and away, at the next request', async () => {
    try {
      awayOn();
      writeFileSync(SECRET_FILE, `${'b'.repeat(64)}\n`);
      for (const origin of ORIGINS) {
        const r = await rawRequest(port, 'GET', '/', { host: origin.host, headers: { cookie: COOKIE } });
        assert.equal(r.status, 401, `${origin.name}: the old cookie matches nothing`);
        assert.deepEqual(renewed(r), [], `${origin.name}: and is not renewed`);
        const tap = await rawRequest(port, 'GET', `/b/${boardId}`, { host: origin.host, headers: { ...BROWSER_NAV, cookie: TAP_ONLY } });
        assert.deepEqual([tap.status, renewed(tap)], [401, []], `${origin.name}: the old tap cookie opens nothing`);
      }
    } finally {
      writeFileSync(SECRET_FILE, `${SECRET}\n`);
      awayOff();
    }
  });

  await check('changing the secret ends every stream opened under the old one within two heartbeats, on the Mac and away, and none opened under the new one', async () => {
    const CHANGED = 'b'.repeat(64);
    const { boardId: id } = await postBoard(port, SECRET, { title: 'Streamed past a change', blocks: [{ kind: 'markdown', text: 'before' }] });
    const credentials = secret => [
      ...ORIGINS.map(origin => [origin, { cookie: sessionCookieHeader(secret) }]),
      [ORIGINS[0], { [SECRET_HEADER]: secret }],
    ];
    const opened = [];
    const openAll = async secret => {
      const streams = [];
      for (const [origin, credential] of credentials(secret)) {
        for (const pathName of STREAM_PATHS(id)) streams.push(await openStream(origin, pathName, credential));
      }
      opened.push(...streams);
      assert.deepEqual(streams.filter(s => s.status !== 200), []);
      return streams;
    };
    try {
      awayOn();
      const old = await openAll(SECRET);
      await Promise.all(old.map(livesOn));
      const before = old.map(s => s.heartbeats);
      writeFileSync(SECRET_FILE, `${CHANGED}\n`);
      for (const stream of old) await until(`${stream.name} ends once the secret changed`, () => stream.ended);
      old.forEach((s, i) => assert.ok(s.heartbeats - before[i] <= 2, `${s.name} outlived the change by ${s.heartbeats - before[i]} heartbeats`));

      const fresh = await openAll(CHANGED);
      const posted = await postBoard(port, CHANGED, { boardId: id, blocks: [{ kind: 'markdown', text: 'Posted after the change' }] });
      assert.equal(posted.boardId, id);
      for (const stream of fresh.filter(s => s.name.includes(`/api/board/${id}/`))) {
        await until(`${stream.name} hears the round`, () => stream.text.includes('Posted after the change'));
      }
      assert.deepEqual(old.filter(s => s.text.includes('Posted after the change')), []);
      await Promise.all(fresh.map(livesOn));
    } finally {
      for (const stream of opened) stream.req.destroy();
      writeFileSync(SECRET_FILE, `${SECRET}\n`);
      awayOff();
    }
  });

  await check('a secret that reads empty for one heartbeat ends no stream, and one that stays gone ends them', async () => {
    const streams = [];
    try {
      await withEnv({ CLAUDE_BOARD_SSE_HEARTBEAT_MS: '500' }, async () => {
        for (const pathName of STREAM_PATHS(boardId)) streams.push(await openStream(ORIGINS[0], pathName));
      });
      const seen = streams.map(s => s.heartbeats);
      writeFileSync(SECRET_FILE, '');
      await until('each stream has met the empty secret', () => streams.every((s, i) => s.heartbeats > seen[i] || s.ended));
      writeFileSync(SECRET_FILE, `${SECRET}\n`);
      await Promise.all(streams.map(livesOn));
      rmSync(SECRET_FILE);
      for (const stream of streams) await until(`${stream.name} ends with no secret`, () => stream.ended);
    } finally {
      for (const stream of streams) stream.req.destroy();
      writeFileSync(SECRET_FILE, `${SECRET}\n`, { mode: 0o600 });
    }
  });

  await check('a handoff minted on the Mac signs in no away device, and asking spends it', async () => {
    try {
      awayOn();
      const { token } = JSON.parse((await rawRequest(port, 'POST', '/api/handoff', { headers: writeHeaders(SECRET), body: '{}' })).body);
      const away = await rawRequest(port, 'GET', `/auth/${token}`, { host: AWAY, headers: BROWSER_NAV });
      assert.deepEqual([away.status, renewed(away)], [401, []]);
      assert.equal((await rawRequest(port, 'GET', `/auth/${token}`, { headers: BROWSER_NAV })).status, 401, 'a token shown to the wrong origin is gone');
    } finally {
      awayOff();
    }
  });

  const BUTTON = { ...BROWSER_NAV, origin: AWAY_ORIGIN, 'sec-fetch-site': 'same-origin', 'sec-fetch-mode': 'navigate', 'sec-fetch-dest': 'document', 'content-type': 'application/x-www-form-urlencoded' };
  const mintAway = async (to = port, body = {}) => JSON.parse((await rawRequest(to, 'POST', '/api/handoff', {
    headers: writeHeaders(SECRET), body: JSON.stringify({ away: true, ...body }),
  })).body);
  const openLink = (token, headers = BROWSER_NAV, to = port) => rawRequest(to, 'GET', `/auth/${token}`, { host: AWAY, headers });
  const pressButton = (token, headers = BUTTON, to = port) => rawRequest(to, 'POST', `/auth/${token}`, { host: AWAY, headers });
  const AWAY_REFUSAL_COMMAND = 'node bin/away.mjs link';

  await check('AWAY LINK: a link preview spends nothing, the button signs one browser in once and lands it on the board', async () => {
    try {
      awayOn();
      const { token, origin } = await mintAway(port, { boardId });
      assert.match(token, HANDOFF_TOKEN_RE);
      assert.equal(origin, 'away');
      for (const headers of [BROWSER_NAV, { 'user-agent': 'chat-preview' }, { ...BROWSER_NAV, 'sec-purpose': 'prefetch;prerender' }, { ...BROWSER_NAV, 'sec-fetch-site': 'cross-site', 'sec-fetch-mode': 'navigate', 'sec-fetch-dest': 'document' }]) {
        const page = await openLink(token, headers);
        assert.deepEqual([page.status, renewed(page)], [200, []]);
        assert.ok(!page.body.includes(token) && !page.body.includes(boardId), 'the page names neither the token nor where it leads');
        assert.deepEqual([page.headers['cache-control'], page.headers['referrer-policy'], page.headers['x-frame-options'], page.headers['content-security-policy']],
          ['no-store', 'strict-origin', 'DENY', "default-src 'none'; style-src 'unsafe-inline'; img-src data:; form-action 'self'; frame-ancestors 'none'; base-uri 'none'"]);
      }
      const signedIn = await pressButton(token);
      assert.deepEqual([signedIn.status, signedIn.headers.location, renewed(signedIn)], [303, `/b/${boardId}`, fullCookies(ORIGINS[1])]);
      assert.equal((await rawRequest(port, 'GET', `/b/${boardId}`, { host: AWAY, headers: { ...BROWSER_NAV, cookie: COOKIE, 'sec-fetch-site': 'same-origin' } })).status, 200);

      const unknown = await openLink('f'.repeat(64));
      assert.ok(unknown.body.includes(AWAY_REFUSAL_COMMAND) && !unknown.body.includes('authorize'), 'an away refusal names the link command');
      for (const spent of [await openLink(token), await pressButton(token), await pressButton('f'.repeat(64)), await pressButton('not-a-token')]) {
        assert.deepEqual([spent.status, renewed(spent), spent.body], [401, [], unknown.body], 'spent, unknown and malformed are one answer');
      }
      const again = await pressButton(token, { ...BUTTON, cookie: COOKIE });
      assert.deepEqual([again.status, again.headers.location, renewed(again)], [303, '/', []], 'a second tap in the browser the first one signed in is not told it holds nothing');
    } finally {
      awayOff();
    }
  });

  await check('AWAY LINK: of two presses at once one browser is signed in', async () => {
    try {
      awayOn();
      const { token } = await mintAway();
      const statuses = (await Promise.all([pressButton(token), pressButton(token)])).map(r => [r.status, renewed(r).length]);
      assert.deepEqual(statuses.sort(), [[303, 2], [401, 0]]);
    } finally {
      awayOff();
    }
  });

  await check('AWAY LINK: it lasts ten minutes of the daemon\'s clock, whatever the handoff lifetime is', async () => {
    const ttlHome = mkdtempSync(path.join(tmpdir(), 'claude-board-awayttl-'));
    const realNow = Date.now;
    let ahead = 0;
    let ttlServer;
    try {
      awayOn();
      Date.now = () => realNow() + ahead;
      let ttlPort;
      ({ server: ttlServer, port: ttlPort } = await startServer({ home: ttlHome, port: 0, secret: SECRET }));
      const early = await mintAway(ttlPort);
      const late = await mintAway(ttlPort);
      ahead = 595_000;
      assert.equal((await pressButton(early.token, BUTTON, ttlPort)).status, 303, 'five seconds before the end it still signs in');
      ahead = 600_001;
      assert.equal((await openLink(late.token, BROWSER_NAV, ttlPort)).status, 401);
      assert.equal((await pressButton(late.token, BUTTON, ttlPort)).status, 401);
    } finally {
      Date.now = realNow;
      if (ttlServer) ttlServer.close();
      rmSync(ttlHome, { recursive: true, force: true });
      awayOff();
    }
  });

  await check('AWAY LINK: only the sign-in page\'s own button presses it: no other site, no request without an Origin, no other method', async () => {
    try {
      awayOn();
      const { token } = await mintAway();
      for (const [headers, status] of [
        [{ ...BUTTON, origin: 'https://evil.example', 'sec-fetch-site': 'cross-site' }, 403],
        [{ ...BUTTON, origin: 'https://other.example.ts.net', 'sec-fetch-site': 'same-site' }, 403],
        [{ ...BUTTON, 'sec-fetch-site': 'cross-site' }, 403],
        [{ ...BUTTON, 'sec-fetch-site': 'same-site' }, 403],
        [{ ...BUTTON, 'sec-fetch-site': 'none' }, 403],
        [{ ...BUTTON, origin: 'null' }, 403],
        [{ ...BUTTON, origin: `http://${AWAY}` }, 403],
        [{ ...BUTTON, origin: undefined }, 401],
      ]) {
        const given = Object.fromEntries(Object.entries(headers).filter(([, value]) => value !== undefined));
        const r = await pressButton(token, given);
        assert.deepEqual([r.status, renewed(r)], [status, []], JSON.stringify(given));
      }
      for (const method of ['HEAD', 'PUT', 'DELETE', 'PATCH', 'OPTIONS']) {
        assert.equal((await rawRequest(port, method, `/auth/${token}`, { host: AWAY, headers: BUTTON })).status, 401, method);
      }
      for (const pathName of [`/auth/${token}/x`, '/auth', `/api/auth/${token}`, '/api/handoff', '/api/board']) {
        assert.equal((await rawRequest(port, 'POST', pathName, { host: AWAY, headers: BUTTON })).status, 401, pathName);
      }
      assert.equal((await rawRequest(port, 'POST', `/auth/${token}`, { headers: { ...BUTTON, origin: base } })).status, 401, 'the Mac\'s own address has no button');
      assert.equal((await pressButton(token)).status, 303, 'and none of it spent the link');
    } finally {
      awayOff();
    }
  });

  await check('AWAY LINK: it signs nobody in on the Mac\'s own address, and asking there spends it', async () => {
    try {
      awayOn();
      const { token } = await mintAway();
      const here = await rawRequest(port, 'GET', `/auth/${token}`, { headers: BROWSER_NAV });
      assert.deepEqual([here.status, renewed(here)], [401, []]);
      assert.equal((await pressButton(token)).status, 401);
    } finally {
      awayOff();
    }
  });

  await check('AWAY LINK: changing the secret ends a link nobody has opened yet, and a fresh one carries the new sign-in', async () => {
    const CHANGED = 'b'.repeat(64);
    try {
      awayOn();
      const { token } = await mintAway();
      writeFileSync(SECRET_FILE, `${CHANGED}\n`);
      const old = await pressButton(token);
      assert.deepEqual([old.status, renewed(old)], [401, []]);
      const fresh = JSON.parse((await rawRequest(port, 'POST', '/api/handoff', { headers: writeHeaders(CHANGED), body: '{"away":true}' })).body);
      assert.equal(renewed(await pressButton(fresh.token))[0].split(';')[0], sessionCookieHeader(CHANGED));
    } finally {
      writeFileSync(SECRET_FILE, `${SECRET}\n`);
      awayOff();
    }
  });

  await check('AWAY LINK: with away off none is made and a made one signs in nowhere; only the secret on the Mac makes one', async () => {
    try {
      const refused = await rawRequest(port, 'POST', '/api/handoff', { headers: writeHeaders(SECRET), body: '{"away":true}' });
      assert.deepEqual([refused.status, JSON.parse(refused.body)], [409, { error: 'away is off' }]);
      awayOn();
      const { token } = await mintAway();
      awayOff();
      assert.equal((await pressButton(token)).status, 403);
      awayOn();
      const asBrowser = await rawRequest(port, 'POST', '/api/handoff', { headers: { 'content-type': 'application/json', origin: base, cookie: COOKIE }, body: '{"away":true}' });
      assert.equal(asBrowser.status, 401);
      const plain = JSON.parse((await rawRequest(port, 'POST', '/api/handoff', { headers: writeHeaders(SECRET), body: '{}' })).body);
      assert.equal(plain.origin, 'loopback');
    } finally {
      awayOff();
    }
  });

  await check('every board link an answer prints is on the origin it was asked on, whatever origin the board was posted on', async () => {
    assert.equal((await rawRequest(port, 'POST', '/api/mission/PRINTED', { headers: writeHeaders(SECRET), body: '{}' })).status, 200);
    const linked = await postBoard(port, SECRET, {
      title: 'Printed links', mission: 'PRINTED', blocks: [{ kind: 'question', prompt: 'Printedlinks?', widget: 'single', options: [{ label: 'Yes' }] }],
    });
    const asker = { pid: process.pid, procStart: '2026-01-01T00:00:00Z' };
    const tabbed = await postBoard(port, SECRET, {
      title: 'Printed tab links', session: asker, blocks: [{ kind: 'question', prompt: 'Printed in a tab?', widget: 'single', options: [{ label: 'Yes' }] }],
    });
    const listSessions = async sessions => {
      const r = await rawRequest(port, 'POST', '/api/sessions', { headers: writeHeaders(SECRET), body: JSON.stringify({ intervalMs: 30_000, sessions }) });
      assert.equal(r.status, 200, r.body);
    };
    await listSessions([{ id: 'printed-tab', ...asker, kind: 'interactive', jobId: null, cwd: home, login: null, name: null, status: 'idle', reason: null }]);
    const stored = readMission('PRINTED', home).boards;
    assert.equal(stored[0].url, `${base}/b/${linked.boardId}`);
    try {
      awayOn();
      for (const origin of [...ORIGINS, { host: `localhost:${port}`, url: `http://localhost:${port}` }]) {
        const get = async pathName => JSON.parse((await rawRequest(port, 'GET', pathName, { host: origin.host, headers: { cookie: COOKIE } })).body);
        const want = `${origin.url}/b/${linked.boardId}`;
        assert.equal((await get('/api/search?q=Printedlinks')).results.find(r => r.boardId === linked.boardId).url, want);
        assert.equal((await get('/api/waiting')).waiting.find(r => r.boardId === linked.boardId).url, want);
        const overview = await get('/api/missions');
        assert.deepEqual(overview.missions.find(m => m.key === 'PRINTED').boards.map(b => b.url), [want]);
        assert.deepEqual(overview.tabs.find(t => t.id === 'printed-tab').rounds, [{ board: tabbed.boardId, round: 1, url: `${origin.url}/b/${tabbed.boardId}` }]);
        const recheck = await rawRequest(port, 'POST', '/api/mission/PRINTED/recheck', {
          host: origin.host, headers: { 'content-type': 'application/json', cookie: COOKIE, origin: origin.url }, body: '{}',
        });
        assert.deepEqual(JSON.parse(recheck.body).boards.map(b => b.url), [want]);
        if (origin.host === AWAY) continue;
        for (const [method, body] of [['GET', null], ['POST', '{"title":"Printed"}']]) {
          const bySecret = await rawRequest(port, method, '/api/mission/PRINTED', { host: origin.host, headers: writeHeaders(SECRET), body });
          assert.deepEqual(JSON.parse(bySecret.body).boards.map(b => b.url), [want], `${method} /api/mission/PRINTED`);
        }
      }
      assert.deepEqual(readMission('PRINTED', home).boards, stored, 'the stored link is untouched');
    } finally {
      await listSessions([]);
      awayOff();
    }
  });

  await check('SEC: the secret alone writes, and a process holding neither credential can neither read a board nor forge an answer on it', async () => {
    // Written to match the requirement's exact wording: attempt both, from a caller that cannot read
    // the secret file and was never handed the browser cookie. This is the whole shape
    // of the hole that was closed, in one check.
    // The secret alone, with no Origin and no Sec-Fetch-Site -- exactly what the shim
    // sends -- is a write: the gate below is not a blanket refusal.
    const targetRes = await rawRequest(port, 'POST', '/api/board', {
      headers: writeHeaders(SECRET),
      body: JSON.stringify({ title: 'Criterion 5', blocks: [{ kind: 'question', prompt: 'Ship?', widget: 'single', options: [{ label: 'Yes' }, { label: 'No' }] }] }),
    });
    assert.equal(targetRes.status, 200, 'the shim holds the secret and must still be able to post');
    const tid = JSON.parse(targetRes.body).boardId;
    assert.match(tid, /^b_[0-9a-f]{32}$/);
    const qid = readBoard(tid, home).blocks[0].id;

    // Attempt one: read it.
    const read = await rawRequest(port, 'GET', `/b/${tid}`, { headers: BROWSER_NAV });
    assert.equal(read.status, 401, 'reading the board is refused');
    assert.ok(!read.body.includes('Ship?'), 'and the question text does not appear in the refusal');

    // Attempt two: forge an answer on it, speaking exactly as the page's own fetch does
    // (same-origin headers, JSON content type) but with no cookie and no secret.
    const forge = await rawRequest(port, 'POST', `/api/board/${tid}/submit`, {
      headers: { 'content-type': 'application/json', origin: `http://127.0.0.1:${port}`, 'sec-fetch-site': 'same-origin' },
      body: JSON.stringify({ round: 1, action: 'send', answers: [{ id: qid, status: 'answered', choice: 'Yes', note: 'forged' }], comments: [] }),
    });
    assert.equal(forge.status, 401, 'forging an answer is refused');
    assert.equal(forge.body, '', 'a write refusal still carries no body');
    assert.equal(readBoard(tid, home).rounds[0].status, 'open', 'and the round is untouched');
    assert.equal(readBoard(tid, home).answers[qid], undefined, 'no answer was recorded');

    // The board-scoped fallback the old design accepted here is gone: there is no
    // weaker credential left to try. Anything derived per board is now just wrong.
    const oldStyle = await rawRequest(port, 'POST', `/api/board/${tid}/submit`, {
      headers: { 'content-type': 'application/json', cookie: `cb_submit=${'0'.repeat(64)}` },
      body: JSON.stringify({ round: 1, action: 'send', answers: [], comments: [] }),
    });
    assert.equal(oldStyle.status, 401, 'the deleted board-scoped submit cookie must not have been left accepted anywhere');
  });

  await check('SEC: the authorized browser can press Send, and its cookie is not a substitute for the secret', async () => {
    const created = JSON.parse((await rawRequest(port, 'POST', '/api/board', {
      headers: writeHeaders(SECRET),
      body: JSON.stringify({ title: 'Cookie submit', blocks: [{ kind: 'question', prompt: 'Ok?', widget: 'single', options: [{ label: 'Yes' }] }] }),
    })).body);
    const cid = created.boardId;
    const qid = readBoard(cid, home).blocks[0].id;
    const cookie = sessionCookieHeader(SECRET);

    // Exactly what the page's own fetch() sends: same-origin headers, the cookie, no secret.
    // (Ablation: drop the cookie arm of isAuthorizedWrite and this is 401 -- i.e. no
    // reviewer can ever press Send, which is the entire product.)
    const sent = await rawRequest(port, 'POST', `/api/board/${cid}/submit`, {
      headers: { 'content-type': 'application/json', origin: `http://127.0.0.1:${port}`, 'sec-fetch-site': 'same-origin', cookie },
      body: JSON.stringify({ round: 1, action: 'send', answers: [{ id: qid, status: 'answered', choice: 'Yes', note: 'from the page' }], comments: [] }),
    });
    assert.equal(sent.status, 200, 'the reviewer must be able to answer the board from the browser');
    assert.equal(readBoard(cid, home).answers[qid].note, 'from the page');

    // The session cookie reads and answers. It is refused in the secret header, so it
    // can never reach the routes that resolve a file.
    const token = cookie.split('=')[1];
    const asSecret = await rawRequest(port, 'POST', '/api/board', {
      headers: { 'content-type': 'application/json', [SECRET_HEADER]: token },
      body: JSON.stringify({ title: 'Escalation attempt', cwd: home, blocks: [{ kind: 'markdown', text: '# no' }] }),
    });
    assert.equal(asSecret.status, 401, 'the session cookie must not be usable as the secret');

    const asBoardPost = await rawRequest(port, 'POST', '/api/board', {
      headers: { 'content-type': 'application/json', origin: `http://127.0.0.1:${port}`, 'sec-fetch-site': 'same-origin', cookie },
      body: JSON.stringify({ title: 'Escalation attempt 2', cwd: home, blocks: [{ kind: 'markdown', text: '# no' }] }),
    });
    assert.equal(asBoardPost.status, 401, 'nor to create a board: the routes that resolve a file stay behind the secret alone');
  });

  await check('S1: a cross-origin-shaped GET /wait carrying only the cookie is refused, and drains nothing', async () => {
    // AC 3's exact wording: a cross-origin-shaped GET /wait with a cookie must leave
    // `delivered` flags and the board document unchanged. `handleWait` writes on its
    // timeout branch and always spends undelivered comments (marks them `delivered:
    // true`) once the response lands (see its own comments and drainUndeliveredComments'
    // above) -- exactly the two things this proves untouched.
    //
    // "Cross-origin-shaped" means the one case isSameOriginRead cannot see through: NO
    // Origin and NO Sec-Fetch-Site at all -- what an old browser sends on a genuinely
    // cross-origin request (a modern one sets Sec-Fetch-Site: cross-site, which
    // isSameOriginRead already refuses; see its own comment on why absence has to pass
    // for the ordinary bookmark case). A daemon that cannot tell that shape apart from a
    // legitimate same-origin GET is exactly why the MUTATION needs its own gate rather
    // than a stronger read check -- this is the residual the audit named MEDIUM.
    //
    // Setup follows the ADR 35 pattern above: an artifact round submitted with a comment
    // of its own (not awaited, so it is a drain candidate) and a question round in the
    // SAME thread to wait on.
    const html = '<!doctype html><html><body><h1>S1 page</h1></body></html>';
    const artifact = await (await fetch(`${base}/api/board`, {
      method: 'POST',
      headers: writeHeaders(SECRET),
      body: JSON.stringify({ title: 'S1 artifact', blocks: [{ kind: 'html', html }] }),
    })).json();
    const artifactBlock = readBoard(artifact.boardId, home).blocks[0].id;
    await fetch(`${base}/api/board/${artifact.boardId}/submit`, {
      method: 'POST',
      headers: writeHeaders(SECRET),
      body: JSON.stringify({
        round: 1, action: 'send', answers: [],
        comments: [{ blockId: artifactBlock, anchor: { kind: 'block' }, text: 'S1_UNDELIVERED' }],
      }),
    });

    const asking = await (await fetch(`${base}/api/board`, {
      method: 'POST',
      headers: writeHeaders(SECRET),
      body: JSON.stringify({
        title: 'S1 question',
        thread: artifact.thread,
        blocks: [{ kind: 'question', prompt: 'Ship it?', widget: 'single', options: [{ label: 'Yes' }] }],
      }),
    })).json();
    const askQid = readBoard(asking.boardId, home).blocks[0].id;

    const cookie = sessionCookieHeader(SECRET);
    const before = snapshotTree(home);

    // The exploitable shape: only the cookie, no Origin, no Sec-Fetch-Site. `fetch()`
    // cannot forge these anyway (see rawRequest's own comment), so a bare cookie is
    // already indistinguishable from cross-origin without them.
    const bareCookie = await rawRequest(port, 'GET', `/api/board/${asking.boardId}/wait?round=1`, {
      headers: { cookie },
    });
    assert.equal(bareCookie.status, 401, 'a GET /wait carrying only the cookie, with nothing to prove same-origin, must be refused');
    assert.equal(bareCookie.body, '', 'a write-gated refusal carries no body, same as any other write refusal');

    // Even a well-formed SAME-origin cookie request must be refused: no browser page
    // ever legitimately calls this route (bin/mcp.mjs holds the secret and sends it on
    // every request, reads included -- see its own comment), so `wait` stays
    // deliberately off every cookie-write allowlist rather than being added to one.
    const sameOriginCookie = await rawRequest(port, 'GET', `/api/board/${asking.boardId}/wait?round=1`, {
      headers: { origin: `http://127.0.0.1:${port}`, 'sec-fetch-site': 'same-origin', cookie },
    });
    assert.equal(sameOriginCookie.status, 401, 'a same-origin GET /wait carrying only the cookie must also be refused -- this route is secret-only');

    assert.notEqual(readBoard(artifact.boardId, home).comments[0].delivered, true,
      'the pending comment must still be undelivered -- neither forged /wait may spend it');
    const after = snapshotTree(home);
    assert.deepEqual([...after.keys()].sort(), [...before.keys()].sort(), 'no file may be added or removed by either forged /wait');
    for (const rel of before.keys()) {
      assert.equal(after.get(rel).sha, before.get(rel).sha, `${rel} must be byte-identical -- a forged /wait must write nothing`);
    }

    // The budget: the secret-holding caller this route exists for still works exactly
    // as before, and still delivers the comment neither forged attempt above could
    // spend -- this is a gate on the credential, not a blanket refusal of /wait.
    await fetch(`${base}/api/board/${asking.boardId}/submit`, {
      method: 'POST',
      headers: writeHeaders(SECRET),
      body: JSON.stringify({ round: 1, action: 'send', answers: [{ id: askQid, status: 'answered', choice: 'Yes', note: '' }], comments: [] }),
    });
    const packet = await (await fetch(`${base}/api/board/${asking.boardId}/wait?round=1`)).json();
    assert.equal(packet.status, 'submitted', 'the legitimate secret-holding wait still resolves normally');
    assert.deepEqual(packet.comments.map(c => c.text), ['S1_UNDELIVERED'], 'and still drains the pending comment -- the fix gates the credential, not the feature');
    assert.equal(readBoard(artifact.boardId, home).comments[0].delivered, true, 'now delivered, by the authorized caller');
  });

  await check('SEC: the documented recovery command re-authorizes a browser that holds nothing', async () => {
    // Run as the user runs it: the actual command the refusal page prints,
    // spawned as a real process against this check's daemon. --print rather than the
    // default so no browser is ever launched by the suite.
    const authorizeBin = fileURLToPath(new URL('../bin/authorize.mjs', import.meta.url));
    assert.ok(recoveryCommand().includes(authorizeBin), 'the refusal page must name this exact file');

    // execFile, never execFileSync: the daemon it talks to is in THIS process, so a
    // synchronous spawn would block the event loop that has to answer it.
    const out = (await execFileAsync(process.execPath, [authorizeBin, '--print', boardId], {
      env: { ...process.env, CLAUDE_BOARD_PORT: String(port), CLAUDE_BOARD_SECRET_FILE: SECRET_FILE },
      encoding: 'utf8',
    })).stdout.trim();
    assert.match(out, new RegExp(`^http://127\\.0\\.0\\.1:${port}/auth/[0-9a-f]{64}$`), 'it prints one pasteable handoff URL and nothing else');

    // A fresh cookie jar — a second profile, a different browser — follows it and is
    // authorized. Nothing was reinstalled, nothing restarted, the store untouched.
    const beforeBoards = readdirSync(path.join(home, 'boards')).length;
    const token = out.slice(out.lastIndexOf('/') + 1);
    const redeemed = await rawRequest(port, 'GET', `/auth/${token}`, { headers: BROWSER_NAV });
    assert.equal(redeemed.status, 302);
    assert.equal(redeemed.headers.location, `/b/${boardId}`, 'and lands on the board that was asked for');
    const cookie = [].concat(redeemed.headers['set-cookie'] || []).join('; ').split(';')[0];
    const page = await rawRequest(port, 'GET', `/b/${boardId}`, { headers: { ...BROWSER_NAV, cookie } });
    assert.equal(page.status, 200, 'the newly-authorized browser reads the board');
    assert.equal(readdirSync(path.join(home, 'boards')).length, beforeBoards, 'authorizing touches no board in the store');
  });

  await check('SEC: a daemon with no secret on disk refuses everything gated rather than falling open', async () => {
    // The fail-closed half. (Ablation: `if (!secret) return true` in isAuthorizedWrite
    // or isAuthorizedRead -- a plausible-looking "don't break machines that never
    // installed" concession -- and a machine with no secret file is wide open.)
    const bareHome = mkdtempSync(path.join(tmpdir(), 'claude-board-nosecret-'));
    // ...and says so, once, on stderr where launchd keeps it: a daemon silently
    // refusing everything with no explanation is the same support call either way.
    const said = [];
    const realError = console.error;
    console.error = (...args) => said.push(args.join(' '));
    let bare, barePort;
    try {
      ({ server: bare, port: barePort } = await startServer({ home: bareHome, port: 0, secret: null }));
    } finally {
      console.error = realError;
    }
    assert.ok(said.some(l => /no local secret at/.test(l) && /install\.sh/.test(l)), 'a daemon with no secret must say so plainly on stderr');
    try {
      const r = await rawRequest(barePort, 'POST', '/api/board', {
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ title: 'No secret anywhere', blocks: [] }),
      });
      assert.equal(r.status, 401);
      const readable = await rawRequest(barePort, 'GET', '/', { headers: BROWSER_NAV });
      assert.equal(readable.status, 401, 'reads fail closed too: with no secret there is no cookie the daemon could honestly accept');
      const health = await rawRequest(barePort, 'GET', '/api/health');
      assert.equal(health.status, 200, 'but the daemon has not shut down — install.sh can still see it came up');
    } finally {
      bare.close();
      rmSync(bareHome, { recursive: true, force: true });
    }
  });

  // --- thread-level cwd binding, the call site -------------------------

  await check('C2: a NEW board in an EXISTING thread cannot name a different cwd', async () => {
    const projectA = projectDir('thread-bound-a');
    const projectB = projectDir('thread-bound-b');
    writeFileSync(path.join(projectB, 'private.md'), '# the other project\n');

    const first = await (await fetch(`${base}/api/board`, {
      method: 'POST',
      headers: writeHeaders(SECRET),
      body: JSON.stringify({ title: 'Thread board 1', cwd: projectA, blocks: [{ kind: 'markdown', text: '# one' }] }),
    })).json();
    assert.equal(readBoard(first.boardId, home).cwd, projectA);

    const before = readdirSync(path.join(home, 'boards')).filter(f => f.endsWith('.json')).length;
    // A second board in the SAME thread, naming somewhere else entirely. src/board.mjs
    // has refused this since the C2 fix -- but only when the server tells it what the
    // thread is bound to. (Ablation: drop `threadCwd` from the createBoard call in
    // handlePostBoard and this returns 200, storing cwd=projectB, so a reviewer
    // following the thread lands on a board reading a directory the thread never chose.)
    const retarget = await fetch(`${base}/api/board`, {
      method: 'POST',
      headers: writeHeaders(SECRET),
      body: JSON.stringify({
        title: 'Thread board 2',
        thread: first.thread,
        cwd: projectB,
        blocks: [{ kind: 'markdown', source: { path: 'private.md' } }],
      }),
    });
    assert.equal(retarget.status, 400, 'a second board in the thread must not be able to move its project directory');
    assert.match((await retarget.json()).error, /cannot retarget thread/);
    assert.equal(
      readdirSync(path.join(home, 'boards')).filter(f => f.endsWith('.json')).length, before,
      'the refused post must not have created a board',
    );

    // Agreeing with the bound directory is not a retarget, and omitting it inherits.
    const agreeing = await (await fetch(`${base}/api/board`, {
      method: 'POST',
      headers: writeHeaders(SECRET),
      body: JSON.stringify({ title: 'Thread board 3', thread: first.thread, cwd: projectA, blocks: [{ kind: 'markdown', text: '# three' }] }),
    })).json();
    assert.equal(readBoard(agreeing.boardId, home).cwd, projectA);

    const inherited = await (await fetch(`${base}/api/board`, {
      method: 'POST',
      headers: writeHeaders(SECRET),
      body: JSON.stringify({ title: 'Thread board 4', thread: first.thread, blocks: [{ kind: 'markdown', text: '# four' }] }),
    })).json();
    assert.equal(readBoard(inherited.boardId, home).cwd, projectA, 'a board that names no cwd inherits the thread\'s');
  });

  // --- per-round title -----------------------------------------------------------

  await check('a later round\'s title reaches the rendered round label instead of being dropped', async () => {
    const created = await (await fetch(`${base}/api/board`, {
      method: 'POST',
      headers: writeHeaders(SECRET),
      body: JSON.stringify({
        title: 'feat/round-one-branch',
        blocks: [{ kind: 'question', prompt: 'First?', widget: 'single', options: [{ label: 'Yes' }] }],
      }),
    })).json();
    const tid = created.boardId;
    const q = readBoard(tid, home).blocks[0].id;

    await fetch(`${base}/api/board/${tid}/submit`, {
      method: 'POST',
      headers: writeHeaders(SECRET),
      body: JSON.stringify({ round: 1, action: 'send', answers: [{ id: q, status: 'answered', choice: 'Yes', note: '' }], comments: [] }),
    });

    const second = await fetch(`${base}/api/board`, {
      method: 'POST',
      headers: writeHeaders(SECRET),
      body: JSON.stringify({ boardId: tid, title: 'fix/round-two-branch', blocks: [{ kind: 'markdown', text: '# second round' }] }),
    });
    assert.equal(second.status, 200);
    assert.equal((await second.json()).round, 2);

    const stored = readBoard(tid, home);
    assert.equal(stored.rounds[1].title, 'fix/round-two-branch', 'the round must carry its own title');
    assert.equal(stored.title, 'feat/round-one-branch', 'the board title is round 1\'s and is not rewritten');

    // Asserted against the RENDERED markup with the <style> block, the #board-data
    // payload and the client script stripped: the title is also a value in the inlined
    // board JSON, so a bare .includes() on the raw page would pass even with the label
    // still reading a bare "Round 2".
    const markup = renderedMarkup(await (await fetch(`${base}/b/${tid}`)).text());
    // (Ablation: drop `title` from addRound's round object, or from the label in
    // renderRoundSection, and this fails while everything else stays green -- which is
    // exactly the state this feature was in.)
    assert.match(markup, /<div class="round-label">Round 2 · fix\/round-two-branch<\/div>/);
    assert.match(markup, /<div class="round-label">Round 1 · feat\/round-one-branch · sent<\/div>/, 'a sent round keeps its title alongside the sent marker');
  });

  await check('the flow the manual prescribes: post an artifact, then ask about it, and the question is a SECOND round beside it -- the artifact keeps its own page, and that page is still a page board', async () => {
    // The exact two calls bin/mcp.mjs makes: the first has no boardId, the
    // second carries the session's boardId and nothing else new. Nothing here
    // submits anything in between, because nothing can -- an artifact round asks
    // nothing, so `ask` returns the instant it lands (test/check-mcp.mjs's
    // no-question round check) and the
    // board's own send bar refuses to send it (ADR.md entry 35).
    //
    // What this pins is the amend rule: "the latest round is open, so amend it"
    // was written for an agent still assembling a round the reviewer has not
    // answered. An artifact round is open forever, so that rule swallowed every
    // later ask -- the question landed INSIDE the artifact's round, the artifact
    // stopped being a page round, and the two rounds a reviewer flips between
    // (ADR.md entry 42) were unreachable through the shipped tool. There is no
    // client involved in this at all: it is the daemon's own routing.
    const artifact = '<!doctype html><html><body><h1>TWO_ASK_ARTIFACT</h1></body></html>';
    const first = await (await fetch(`${base}/api/board`, {
      method: 'POST',
      headers: writeHeaders(SECRET),
      body: JSON.stringify({ title: 'Rendered dashboard', blocks: [{ kind: 'html', html: artifact }] }),
    })).json();
    assert.equal(first.round, 1);

    const second = await (await fetch(`${base}/api/board`, {
      method: 'POST',
      headers: writeHeaders(SECRET),
      body: JSON.stringify({
        boardId: first.boardId,
        title: 'Anything to change?',
        blocks: [{ kind: 'question', prompt: 'Ship it?', widget: 'single', options: [{ label: 'Yes' }, { label: 'No' }] }],
      }),
    })).json();
    assert.equal(second.round, 2, 'the question must open a round of its own -- a round nobody can answer is not a round to amend');

    const stored = readBoard(first.boardId, home);
    assert.equal(stored.rounds.length, 2, 'two rounds, so two pages');
    assert.deepEqual(stored.blocks.filter(b => b.round === 1).map(b => b.kind), ['html'],
      'round 1 must still hold the artifact and nothing else -- that is what keeps it a page');
    assert.deepEqual(stored.blocks.filter(b => b.round === 2).map(b => b.kind), ['question']);
    assert.equal(isPageRound(stored.blocks.filter(b => b.round === 1)), true,
      'the artifact round is still a page round after the question lands beside it');
    assert.equal(isPageRound(stored.blocks.filter(b => b.round === 2)), false);

    // A third post now amends -- round 2 asks something, so it IS the round the
    // agent is still assembling. It must land on round 2 and leave the artifact's
    // round alone: with two rounds open at once, "the open round" taken as the
    // FIRST one would normalise these blocks into round 1, appending a question
    // to the page the reviewer is reading and never touching the round the
    // caller meant.
    const third = await (await fetch(`${base}/api/board`, {
      method: 'POST',
      headers: writeHeaders(SECRET),
      body: JSON.stringify({
        boardId: first.boardId,
        title: 'Anything to change?',
        blocks: [{ kind: 'markdown', text: 'one more thing to weigh' }],
      }),
    })).json();
    assert.equal(third.round, 2, 'an amend must land on the LATEST open round, not the artifact round still open behind it');
    const afterThird = readBoard(first.boardId, home);
    assert.equal(afterThird.rounds.length, 2, 'and must not mint a third round');
    assert.deepEqual(afterThird.blocks.filter(b => b.round === 1).map(b => b.kind), ['html'],
      'the artifact\'s own round is untouched by an amend of the round after it');
    assert.equal(isPageRound(afterThird.blocks.filter(b => b.round === 1)), true,
      'so it is still a page -- an amend that landed here would have knocked it out of its own layout');
    assert.deepEqual(afterThird.blocks.filter(b => b.round === 2).map(b => b.kind), ['question', 'markdown']);

    // And the page agrees: round 1 renders as a page (no kicker, no Pull-out,
    // its comment surface floating over the frame), round 2 as an
    // ordinary round in the column.
    const markup = renderedMarkup(await (await fetch(`${base}/b/${first.boardId}`)).text());
    const r1 = markup.indexOf('data-round="1" data-round-status');
    const r2 = markup.indexOf('data-round="2" data-round-status');
    assert.ok(r1 !== -1 && r2 > r1, 'setup failure: the page must render both round sections, in order');
    const page1 = markup.slice(r1, r2);
    const page2 = markup.slice(r2);
    // Round 1 is off screen, so its frame comes held (ADR 164): its page is checked by its frame.
    assert.ok(page1.includes('class="html-stage"'), 'setup failure: the artifact\'s frame is not in round 1\'s markup');
    assert.ok(!page1.includes('card-head'), 'the artifact\'s page carries no card head');
    assert.ok(!page1.includes('pull-out'), 'and no Pull-out');
    assert.ok(page1.includes('page-comments'), 'and its comment surface floats over the frame');
    assert.ok(page2.includes('question-block'), 'round 2 renders as an ordinary question round on its own page');

    // The reviewer can actually answer that second round. Two rounds are open at
    // once here -- the artifact's, which nothing will ever send, and the
    // question's -- so "the open round" has to mean the LATEST one on every
    // route: the page's Send names round 2 (src/ui.mjs's openRoundNumber), and a
    // server that answered "the open round is 1" would 409 it forever.
    const q = stored.blocks.find(b => b.kind === 'question').id;
    // Abortable: a server that answered "the open round is 1" refuses this
    // submit with a 409, and the wait below would then hang for its full two
    // hours -- a check that fails by never finishing names nothing. The abort
    // turns that into the assertion immediately under it.
    const ac = new AbortController();
    const waitPromise = fetch(`${base}/api/board/${first.boardId}/wait?round=2`, { signal: ac.signal })
      .then(r => r.json())
      .catch(() => null);
    await sleep(150);
    const submitRes = await fetch(`${base}/api/board/${first.boardId}/submit`, {
      method: 'POST',
      headers: writeHeaders(SECRET),
      body: JSON.stringify({ round: 2, action: 'send', answers: [{ id: q, status: 'answered', choice: 'Yes', note: '' }], comments: [] }),
    });
    if (submitRes.status !== 200) ac.abort();
    assert.equal(submitRes.status, 200, 'the question round must be submittable while the artifact round is still open');
    const packet = await waitPromise;
    assert.ok(packet, 'setup failure: the wait never returned a packet');
    assert.equal(packet.status, 'submitted');
    assert.equal(packet.round, 2);
    assert.equal(packet.answers[0].choice, 'Yes');
    assert.equal(readBoard(first.boardId, home).rounds[0].status, 'open',
      'and the artifact\'s own round stays open -- it is read, not answered, and comment mode has to keep working on it (ADR.md entry 35)');
  });

  await check('ADR 35: a comment left on a round that is NOT AWAITED rides the next packet the same thread returns, resolved against its OWN board, and comes back only once', async () => {
    // Round 1: a page board posted WITHOUT `wait: true`, so `round.awaited` is
    // `false`. A real caller's ask() would never call /wait at all
    // (bin/mcp.mjs). This check submits it anyway, to model the comment landing in
    // the store with nobody ever polling for its packet -- exactly the case ADR 35
    // exists for.
    //
    // That the submit SUCCEEDS is deliberate: ADR.md entry 44 keeps "a page board is
    // never sent" in the browser and leaves the daemon accepting any open round. This
    // check is the one entry 44 names as having to change with it, if that is ever
    // revisited.
    const html = '<!doctype html><html><body><h1>UNDELIVERED_MARKER page</h1></body></html>';
    const posted1 = await (await fetch(`${base}/api/board`, {
      method: 'POST',
      headers: writeHeaders(SECRET),
      body: JSON.stringify({ title: 'Page board', blocks: [{ kind: 'html', html }] }),
    })).json();
    const board1 = posted1.boardId;
    const thread = posted1.thread;
    const h1 = readBoard(board1, home).blocks[0].id;
    assert.equal(readBoard(board1, home).rounds[0].awaited, false, 'posted without wait: true, so this round is not awaited');
    assert.equal(readBoard(board1, home).rounds[0].awaitDeadline, null);

    const submit1 = await fetch(`${base}/api/board/${board1}/submit`, {
      method: 'POST',
      headers: writeHeaders(SECRET),
      body: JSON.stringify({
        round: 1,
        action: 'send',
        answers: [],
        comments: [{ blockId: h1, anchor: { kind: 'block' }, text: 'UNDELIVERED_COMMENT' }],
      }),
    });
    assert.equal(submit1.status, 200);
    assert.equal(readBoard(board1, home).comments[0].delivered, undefined, 'not delivered yet -- nothing has asked for a packet');

    // Round 2: a SECOND board in the SAME thread (the traps this ticket calls out --
    // a carried-forward comment belongs to a different board than the one answering),
    // carrying a real question so /wait actually resolves.
    const posted2 = await (await fetch(`${base}/api/board`, {
      method: 'POST',
      headers: writeHeaders(SECRET),
      body: JSON.stringify({
        title: 'Follow-up question',
        thread,
        blocks: [{ kind: 'question', prompt: 'Ship it?', widget: 'single', options: [{ label: 'Yes' }] }],
      }),
    })).json();
    const board2 = posted2.boardId;
    assert.notEqual(board2, board1, 'this check is only proving something if the comment and the collecting round are on different boards');
    const q = readBoard(board2, home).blocks[0].id;

    const waitPromise = fetch(`${base}/api/board/${board2}/wait?round=1`).then(r => r.json());
    await sleep(150);
    const submit2 = await fetch(`${base}/api/board/${board2}/submit`, {
      method: 'POST',
      headers: writeHeaders(SECRET),
      body: JSON.stringify({ round: 1, action: 'send', answers: [{ id: q, status: 'answered', choice: 'Yes', note: '' }], comments: [] }),
    });
    assert.equal(submit2.status, 200);

    const packet = await waitPromise;
    assert.equal(packet.comments.length, 1, 'the undelivered comment must ride this packet -- it carries none of its own');
    const carried = packet.comments[0];
    assert.equal(carried.text, 'UNDELIVERED_COMMENT');
    assert.equal(carried.blockId, h1, 'resolved against the block on ITS OWN board, not board2');
    assert.equal(carried.blockKind, 'html');
    assert.equal(carried.round, 1, 'the comment still carries the round it was actually left in, not the collecting round');
    // ADR 99: no `resolved` key, on a carried-forward comment either -- this is
    // the path that concatenates onto buildPacket's own comments AFTER it runs
    // (drainUndeliveredComments), so it is its own proof the drop covers both.
    assert.equal('resolved' in carried, false);
    assert.equal(carried.lost, undefined);

    assert.equal(readBoard(board1, home).comments[0].delivered, true, 'the mark persists on the board the comment actually lives on');

    // A second round on the SAME thread must not see it again.
    const posted3 = await fetch(`${base}/api/board`, {
      method: 'POST',
      headers: writeHeaders(SECRET),
      body: JSON.stringify({ boardId: board2, blocks: [{ kind: 'question', prompt: 'Also this?', widget: 'single', options: [{ label: 'Yes' }] }] }),
    });
    assert.equal(posted3.status, 200);
    assert.equal((await posted3.json()).round, 2);
    const q2 = readBoard(board2, home).blocks.find(b => b.round === 2).id;

    const waitPromise2 = fetch(`${base}/api/board/${board2}/wait?round=2`).then(r => r.json());
    await sleep(150);
    await fetch(`${base}/api/board/${board2}/submit`, {
      method: 'POST',
      headers: writeHeaders(SECRET),
      body: JSON.stringify({ round: 2, action: 'send', answers: [{ id: q2, status: 'answered', choice: 'Yes', note: '' }], comments: [] }),
    });
    const packet2 = await waitPromise2;
    assert.equal(packet2.comments.length, 0, 'a comment already collected must not come back a second time');
  });

  // --- `wait: true` on a page board round (ADR.md entry 45) --------------------
  // the round is minted `awaited`, its own submit carries its own comments back
  // in ITS OWN packet (never through the ADR 35 undelivered path), and the
  // default clock is 50 minutes. Driven at the HTTP layer (no shim) the way the
  // rest of this file proves the daemon's own contract.

  await check('AC 1/2/11: a page board posted with wait: true is minted awaited, with a 50-minute deadline off its own postedAt', async () => {
    const html = '<!doctype html><html><body><h1>AWAITED_HTTP_MARKER</h1></body></html>';
    const posted = await (await fetch(`${base}/api/board`, {
      method: 'POST',
      headers: writeHeaders(SECRET),
      body: JSON.stringify({ title: 'Awaited page board', blocks: [{ kind: 'html', html }], wait: true }),
    })).json();
    const round = readBoard(posted.boardId, home).rounds[0];
    assert.equal(round.awaited, true, 'wait: true on a page board round must mint it awaited');
    assert.ok(round.awaitDeadline, 'an awaited round must carry a deadline');
    const deadlineMs = Date.parse(round.awaitDeadline) - Date.parse(round.postedAt);
    assert.equal(deadlineMs, 50 * 60 * 1000);
  });

  await check('wait: true is refused on every shape that is not a page board -- the flag is declared, but it is not a way to make any round awaited', async () => {
    // ADR.md entry 45 gives ONE shape a second way in. Every fixture in this file
    // posts the clean single-html-block case, so the negative side -- the shapes
    // where `wait` must have no effect at all -- was never pinned, and a mintAwait
    // that quietly honoured it anywhere would have gone unnoticed.
    const html = '<!doctype html><html><body><h1>NOT_A_PAGE_BOARD</h1></body></html>';
    const shapes = [
      ['two blocks, so not a page board', [{ kind: 'html', html }, { kind: 'markdown', text: 'beside it' }]],
      ['content only, no html block at all', [{ kind: 'markdown', text: 'just prose' }]],
      // Rendered html, but nested rather than filling the viewport, so `isPageRound`
      // (src/badge.mjs) is false. This slot used to hold a single html block whose
      // reference could not resolve -- the other way that predicate reads false -- and
      // ADR.md entry 112 made that shape unpostable: the reference refuses the post now,
      // so there is no round left to ask about `awaited` at all.
      ['html only inside a compare, so no single artifact fills the viewport', [{
        kind: 'compare',
        left: { label: 'Before', block: { kind: 'html', html } },
        right: { label: 'After', block: { kind: 'html', html } },
      }]],
    ];
    for (const [what, blocks] of shapes) {
      const posted = await (await fetch(`${base}/api/board`, {
        method: 'POST',
        headers: writeHeaders(SECRET),
        body: JSON.stringify({ title: `wait on ${what}`, blocks, wait: true }),
      })).json();
      const round = readBoard(posted.boardId, home).rounds[0];
      assert.equal(round.awaited, false, `wait: true must not make a round awaited -- ${what}`);
      assert.equal(round.awaitDeadline, null, `and no deadline is stamped -- ${what}`);
    }
  });

  await check('AC 1/2: wait: true makes /wait actually block on a page board round, and its own submit resolves it with status submitted and its own comments -- an empty comments array included', async () => {
    const html = '<!doctype html><html><body><h1>AWAITED_BLOCKS</h1></body></html>';
    const posted = await (await fetch(`${base}/api/board`, {
      method: 'POST',
      headers: writeHeaders(SECRET),
      body: JSON.stringify({ title: 'Awaited page board', blocks: [{ kind: 'html', html }], wait: true }),
    })).json();
    const h1 = readBoard(posted.boardId, home).blocks[0].id;

    // Proves the wait is really blocking, not resolving instantly the way a
    // non-awaited page board's /wait would if a caller mistakenly polled it:
    // race the wait against a short timer BEFORE submitting anything.
    const ac = new AbortController();
    const early = await Promise.race([
      fetch(`${base}/api/board/${posted.boardId}/wait?round=1`, { signal: ac.signal }).then(() => 'resolved'),
      new Promise(resolve => setTimeout(() => resolve('pending'), 300)),
    ]);
    assert.equal(early, 'pending', 'the wait must still be open with nothing submitted yet');

    const waitPromise = fetch(`${base}/api/board/${posted.boardId}/wait?round=1`).then(r => r.json());
    await sleep(150);
    const submitRes = await fetch(`${base}/api/board/${posted.boardId}/submit`, {
      method: 'POST',
      headers: writeHeaders(SECRET),
      body: JSON.stringify({
        round: 1,
        action: 'send',
        answers: [],
        comments: [{ blockId: h1, anchor: { kind: 'block' }, text: 'AWAITED_OWN_COMMENT' }],
      }),
    });
    assert.equal(submitRes.status, 200);
    ac.abort();

    const packet = await waitPromise;
    assert.equal(packet.status, 'submitted');
    assert.equal(packet.round, 1);
    assert.deepEqual(packet.answers, [], 'a page board round asks nothing');
    assert.equal(packet.comments.length, 1, 'this round\'s own comment comes back in its own packet, not through the undelivered path');
    assert.equal(packet.comments[0].text, 'AWAITED_OWN_COMMENT');
    assert.equal(packet.comments[0].round, 1);

    // A second such round, sent with NOTHING left on it: an empty array is the
    // normal outcome, not an error (AC 2's own wording).
    const posted2 = await (await fetch(`${base}/api/board`, {
      method: 'POST',
      headers: writeHeaders(SECRET),
      body: JSON.stringify({ boardId: posted.boardId, title: 'Nothing to add', blocks: [{ kind: 'html', html }], wait: true }),
    })).json();
    assert.equal(posted2.round, 2, 'a page board round is never amended (ADR.md entry 35), so this must mint round 2');
    const waitPromise2 = fetch(`${base}/api/board/${posted.boardId}/wait?round=2`).then(r => r.json());
    await sleep(150);
    const submitRes2 = await fetch(`${base}/api/board/${posted.boardId}/submit`, {
      method: 'POST',
      headers: writeHeaders(SECRET),
      body: JSON.stringify({ round: 2, action: 'send', answers: [], comments: [] }),
    });
    assert.equal(submitRes2.status, 200);
    const packet2 = await waitPromise2;
    assert.equal(packet2.status, 'submitted');
    assert.deepEqual(packet2.comments, [], 'zero comments is a valid, ordinary outcome');
  });

  await check('an awaited page round still receives its own submit even after a second round opens beside it (concurrent asks can post one before the first is answered)', async () => {
    // handleSubmit used to target only the LATEST open round, which is exactly
    // right while a board holds one round anyone can submit -- but an awaited
    // page round (round 1) can now be posted, still open and unsubmitted, while a
    // SECOND ask() call (the shim explicitly supports concurrent calls) posts a
    // question round beside it.
    // Round 1 must still be submittable; the old "must be the single latest open
    // round" gate 409'd it forever, leaving the first call's /wait to time out
    // with the reviewer's answer sitting right there in the request it refused.
    const html = '<!doctype html><html><body><h1>TWO_OPEN_AWAITED</h1></body></html>';
    const posted1 = await (await fetch(`${base}/api/board`, {
      method: 'POST',
      headers: writeHeaders(SECRET),
      body: JSON.stringify({ title: 'Awaited page board', blocks: [{ kind: 'html', html }], wait: true }),
    })).json();
    const h1 = readBoard(posted1.boardId, home).blocks[0].id;

    const posted2 = await (await fetch(`${base}/api/board`, {
      method: 'POST',
      headers: writeHeaders(SECRET),
      body: JSON.stringify({
        boardId: posted1.boardId,
        title: 'A second, concurrent round',
        blocks: [{ kind: 'question', prompt: 'Also this?', widget: 'single', options: [{ label: 'Yes' }] }],
      }),
    })).json();
    assert.equal(posted2.round, 2, 'setup: round 1 (a page board) is never amendable, so this must mint round 2');
    assert.deepEqual(
      readBoard(posted1.boardId, home).rounds.filter(r => r.status === 'open').map(r => r.n),
      [1, 2],
      'setup: both rounds must be open at once'
    );

    const submitRound1 = await fetch(`${base}/api/board/${posted1.boardId}/submit`, {
      method: 'POST',
      headers: writeHeaders(SECRET),
      body: JSON.stringify({
        round: 1,
        action: 'send',
        answers: [],
        comments: [{ blockId: h1, anchor: { kind: 'block' }, text: 'STILL_SUBMITTABLE' }],
      }),
    });
    assert.equal(submitRound1.status, 200, 'round 1 must still be submittable while round 2 is open beside it');
    assert.equal(readBoard(posted1.boardId, home).rounds[0].status, 'sent');
    assert.equal(readBoard(posted1.boardId, home).rounds[1].status, 'open', 'round 2 must be untouched by round 1\'s submit');

    // Round 2 is still independently submittable afterward -- the fix must not
    // have traded "round 1 unreachable" for "round 2 unreachable".
    const q2 = readBoard(posted1.boardId, home).blocks.find(b => b.round === 2).id;
    const submitRound2 = await fetch(`${base}/api/board/${posted1.boardId}/submit`, {
      method: 'POST',
      headers: writeHeaders(SECRET),
      body: JSON.stringify({ round: 2, action: 'send', answers: [{ id: q2, status: 'answered', choice: 'Yes', note: '' }], comments: [] }),
    });
    assert.equal(submitRound2.status, 200);
  });

  // --- a wait that DIED, rather than one that was answered ---------------------
  //
  // `mintAwait` stamps `awaited: true` when a round is born, and the flag comes back
  // off the moment the round's own deadline passes (check-pure's
  // closeLapsedAwaitedRounds check; readBoard runs that sweep). The checks below prove
  // the surfaces keyed on it follow. Set up by writing a lapsed deadline straight to
  // the store (writeBoard does not sweep; readBoard does), because the alternative is a
  // check that waits out a real 50 minutes.

  await check('the requestId dedupe refuses a round whose wait has already died, and mints a fresh one with a live deadline instead', async () => {
    // The livelock this closes: the same artifact re-posted after a timeout was
    // answered as a retry ON THE DEAD ROUND, so the caller's fresh /wait ran
    // against a deadline already in the past while the reviewer faced a read-only
    // panel -- and the timeout text telling the agent to post a fresh round landed
    // straight back here.
    const html = '<!doctype html><html><body><h1>DEDUPE_LAPSED</h1></body></html>';
    const body = JSON.stringify({ title: 'Same artifact, twice', blocks: [{ kind: 'html', html }], wait: true, requestId: 'lapsed-dedupe-1' });
    const first = await (await fetch(`${base}/api/board`, { method: 'POST', headers: writeHeaders(SECRET), body })).json();

    // Identical re-post while the wait is still alive: still a retry, unchanged.
    const retry = await (await fetch(`${base}/api/board`, {
      method: 'POST', headers: writeHeaders(SECRET), body: JSON.stringify({ ...JSON.parse(body), boardId: first.boardId }),
    })).json();
    assert.equal(retry.deduped, true, 'a live round still answers its own retry -- that guard is what stops a double-posted round');

    const boardFile = path.join(home, 'boards', `${first.boardId}.json`);
    const raw = JSON.parse(readFileSync(boardFile, 'utf8'));
    raw.rounds[0].awaitDeadline = new Date(Date.now() - 1000).toISOString();
    writeFileSync(boardFile, JSON.stringify(raw, null, 2));

    const afterDeath = await (await fetch(`${base}/api/board`, {
      method: 'POST', headers: writeHeaders(SECRET), body: JSON.stringify({ ...JSON.parse(body), boardId: first.boardId }),
    })).json();
    assert.ok(!afterDeath.deduped, 'a lapsed round can never hand an agent anything again, so it is never the answer to a retry');
    assert.equal(afterDeath.round, 2, 'the post falls through and mints the next round');
    const round2 = readBoard(first.boardId, home).rounds[1];
    assert.equal(round2.awaited, true, 'and the fresh round is awaited');
    assert.ok(Date.parse(round2.awaitDeadline) > Date.now(), 'against a deadline that is actually in the future -- the whole point');
  });

  await check('the requestId dedupe keys on RESOLVED CONTENT: re-posting the same artifact after its referenced file was regenerated surfaces the new file, not a deduped 200 pointing at the old one', async () => {
    // The loop the board manual actually prescribes: post an artifact that REFERENCES a
    // rendered file, regenerate that file, re-issue the identical `ask`. `requestId` is a
    // hash of the raw blocks (bin/mcp.mjs) and a raw block names the file by PATH, so the
    // second call arrives byte-identical -- and a body-keyed dedupe answered it
    // `deduped: 200`. The reviewer went on reading v1 while the agent believed v2 had
    // landed, and a content-only round is never `sent`, so nothing ever broke the cycle.
    const stageDir = projectDir('regenerated-artifact');
    const stagePath = path.join(stageDir, 'stage.html');
    // Past 512 KiB, the cap every block but a stage keeps (ADR 121): the retry re-reads
    // the file, and a re-read under the smaller cap reads as drifted on every retry.
    const page = marker => `<!doctype html><html><body><h1>${marker}</h1><!--${'A'.repeat(MAX_REF_BYTES)}--></body></html>`;
    writeFileSync(stagePath, page('ARTIFACT_V1'), 'utf8');

    const ask = { title: 'Rendered artifact', blocks: [{ kind: 'html', source: { path: 'stage.html' } }], requestId: 'regen-artifact-1' };
    const first = await (await fetch(`${base}/api/board`, {
      method: 'POST', headers: writeHeaders(SECRET), body: JSON.stringify({ ...ask, cwd: stageDir }),
    })).json();
    assert.equal(first.round, 1);
    assert.ok(readBoard(first.boardId, home).blocks[0].html.includes('ARTIFACT_V1'), 'setup: round 1 snapshotted v1');

    // Same body, same bytes on disk: still a retry, and it has to stay one -- this is the
    // lost-response case the dedupe exists for, and a content check that reported drift
    // here would mint a duplicate artifact round on every dropped response.
    const retry = await (await fetch(`${base}/api/board`, {
      method: 'POST', headers: writeHeaders(SECRET), body: JSON.stringify({ ...ask, boardId: first.boardId }),
    })).json();
    assert.equal(retry.deduped, true, 'an identical re-post against unchanged content is the retry the dedupe is for');
    assert.equal(retry.round, 1);

    writeFileSync(stagePath, page('ARTIFACT_V2'), 'utf8');
    const regenerated = await (await fetch(`${base}/api/board`, {
      method: 'POST', headers: writeHeaders(SECRET), body: JSON.stringify({ ...ask, boardId: first.boardId }),
    })).json();
    // (Ablation: with the resolved-content gate removed this comes back `deduped: true`,
    // round 1, and every assertion below fails on a board still holding only v1.)
    assert.ok(!regenerated.deduped, 'the same request naming a file whose bytes changed is not the request that was already applied');
    assert.equal(regenerated.round, 2, 'it mints the next round instead');

    const stored = readBoard(first.boardId, home);
    assert.ok(stored.blocks.find(b => b.round === 2).html.includes('ARTIFACT_V2'), 'and that round carries what the file says NOW');
    assert.ok(stored.blocks.find(b => b.round === 1).html.includes('ARTIFACT_V1'), 'while round 1 keeps the snapshot it was posted with');
    assert.notEqual(stored.blocks.find(b => b.round === 1).sha, stored.blocks.find(b => b.round === 2).sha);
  });

  await check('the resolved-content gate holds at the AMEND gate too: a retry naming a regenerated file mints round 2 instead of appending a second artifact and a duplicate question into the live round', async () => {
    // The shape `ask` actually posts, and the one the check above does not reach: the
    // artifact and the question ABOUT it in one round. Refusing the retry at the dedupe
    // gate is only half the fix -- what it refuses lands on the amend gate one branch
    // down, which says yes to any open round that asks something, and `amendRound`
    // APPENDS. The reviewer was left reading round 1 holding [stale artifact, question,
    // fresh artifact, duplicate question], and `buildPacket` reported two answers for the
    // one question that was actually asked.
    const stageDir = projectDir('regenerated-artifact-question');
    const stagePath = path.join(stageDir, 'stage.html');
    const page = marker => `<!doctype html><html><body><h1>${marker}</h1></body></html>`;
    writeFileSync(stagePath, page('AMEND_V1'), 'utf8');

    const ask = {
      title: 'Artifact and the question about it',
      blocks: [
        { kind: 'html', source: { path: 'stage.html' } },
        { kind: 'question', prompt: 'Ship this render?', widget: 'single', options: [{ label: 'Yes' }, { label: 'No' }] },
      ],
      requestId: 'regen-amend-1',
    };
    const first = await (await fetch(`${base}/api/board`, {
      method: 'POST', headers: writeHeaders(SECRET), body: JSON.stringify({ ...ask, cwd: stageDir }),
    })).json();
    assert.equal(first.round, 1);
    assert.equal(first.awaited, true, 'setup: the round asks something, so it is genuinely amendable -- that is what makes this the dangerous shape');

    writeFileSync(stagePath, page('AMEND_V2'), 'utf8');
    const regenerated = await (await fetch(`${base}/api/board`, {
      method: 'POST', headers: writeHeaders(SECRET), body: JSON.stringify({ ...ask, boardId: first.boardId }),
    })).json();
    // (Ablation: with the drift gate on the dedupe branch alone, this comes back round 1
    // -- amended -- and every assertion below fails on a doubled round.)
    assert.ok(!regenerated.deduped, 'the bytes changed, so this is not the request already applied');
    assert.equal(regenerated.round, 2, 'and a retry the dedupe refused is not therefore an amendment of the round it refused');

    const stored = readBoard(first.boardId, home);
    const round1 = stored.blocks.filter(b => b.round === 1);
    const round2 = stored.blocks.filter(b => b.round === 2);
    assert.deepEqual(round1.map(b => b.kind), ['html', 'question'], 'round 1 is exactly what was posted into it, with nothing appended');
    assert.deepEqual(round2.map(b => b.kind), ['html', 'question'], 'and the whole new post is round 2');
    assert.ok(round1[0].html.includes('AMEND_V1'), 'round 1 keeps its own snapshot');
    assert.ok(round2[0].html.includes('AMEND_V2'), 'round 2 carries what the file says now');

    // What the reviewer and the agent actually experience: round 1 asked ONE question, so
    // answering it reports one answer -- not a second one against a duplicate prompt
    // nobody was ever shown a control for.
    const waitPromise = fetch(`${base}/api/board/${first.boardId}/wait?round=1`).then(r => r.json());
    await sleep(150);
    await fetch(`${base}/api/board/${first.boardId}/submit`, {
      method: 'POST',
      headers: writeHeaders(SECRET),
      body: JSON.stringify({ round: 1, action: 'send', answers: [{ id: round1[1].id, status: 'answered', choice: 'Yes', note: '' }], comments: [] }),
    });
    const packet = await waitPromise;
    assert.equal(packet.answers.length, 1, `one question was asked, so the packet reports one answer (got ${packet.answers.length})`);
    assert.equal(packet.answers[0].choice, 'Yes');
  });

  await check('a comment left on an awaited round that no /wait was listening to still reaches the next packet -- `awaited` is a mint-time flag, not a record that a packet left', async () => {
    // The permanent loss ADR 35 exists to prevent, in its commonest shape: a round born
    // awaited, answered by the reviewer at a moment when no /wait happened to be
    // connected. `applySubmit` marks it `sent` and leaves `awaited: true` (only
    // `closeLapsedAwaitedRounds` clears it, and only while `open`), so the round is
    // `sent + awaited` for the rest of its life -- and a drain keyed on that flag filtered
    // its comment out of every future packet on the thread, forever.
    const html = '<!doctype html><html><body><h1>AWAITED_THEN_SENT</h1></body></html>';
    const posted = await (await fetch(`${base}/api/board`, {
      method: 'POST',
      headers: writeHeaders(SECRET),
      body: JSON.stringify({ title: 'Awaited, answered unheard', blocks: [{ kind: 'html', html }], wait: true }),
    })).json();
    const h1 = readBoard(posted.boardId, home).blocks[0].id;
    assert.equal(readBoard(posted.boardId, home).rounds[0].awaited, true, 'setup: minted awaited');

    // No /wait anywhere: the reviewer answers a board nobody is currently polling.
    await fetch(`${base}/api/board/${posted.boardId}/submit`, {
      method: 'POST',
      headers: writeHeaders(SECRET),
      body: JSON.stringify({
        round: 1,
        action: 'send',
        answers: [],
        comments: [{ blockId: h1, anchor: { kind: 'block' }, text: 'ANSWERED_WITH_NOBODY_LISTENING' }],
      }),
    });
    const afterSubmit = readBoard(posted.boardId, home).rounds[0];
    assert.equal(afterSubmit.status, 'sent');
    assert.equal(afterSubmit.awaited, true, 'the state this is about: sent AND still flagged awaited');
    assert.equal(readBoard(posted.boardId, home).comments[0].delivered, undefined, 'nothing has asked for a packet, so nothing is delivered');

    // The next round on the thread must carry it. (Ablation: keying the drain on
    // `roundIsAwaited` instead of on `delivered` makes this packet empty -- and every
    // packet after it, for the life of the board.)
    const second = await (await fetch(`${base}/api/board`, {
      method: 'POST',
      headers: writeHeaders(SECRET),
      body: JSON.stringify({ boardId: posted.boardId, title: 'Follow-up', blocks: [{ kind: 'question', prompt: 'Ship it?', widget: 'single', options: [{ label: 'Yes' }] }] }),
    })).json();
    const q = readBoard(posted.boardId, home).blocks.find(b => b.round === second.round).id;
    const waitPromise = fetch(`${base}/api/board/${posted.boardId}/wait?round=${second.round}`).then(r => r.json());
    await sleep(150);
    await fetch(`${base}/api/board/${posted.boardId}/submit`, {
      method: 'POST',
      headers: writeHeaders(SECRET),
      body: JSON.stringify({ round: second.round, action: 'send', answers: [{ id: q, status: 'answered', choice: 'Yes', note: '' }], comments: [] }),
    });
    const packet = await waitPromise;
    assert.deepEqual(packet.comments.map(c => c.text), ['ANSWERED_WITH_NOBODY_LISTENING'], 'the comment nobody heard rides the thread\'s next packet');

    // Exactly once, still: a packet leaving round 2 marks round 2's own comments as well
    // as the ones it drained, so a third round sees neither.
    const third = await (await fetch(`${base}/api/board`, {
      method: 'POST',
      headers: writeHeaders(SECRET),
      body: JSON.stringify({ boardId: posted.boardId, blocks: [{ kind: 'question', prompt: 'Anything else?', widget: 'single', options: [{ label: 'No' }] }] }),
    })).json();
    const q3 = readBoard(posted.boardId, home).blocks.find(b => b.round === third.round).id;
    const waitPromise3 = fetch(`${base}/api/board/${posted.boardId}/wait?round=${third.round}`).then(r => r.json());
    await sleep(150);
    await fetch(`${base}/api/board/${posted.boardId}/submit`, {
      method: 'POST',
      headers: writeHeaders(SECRET),
      body: JSON.stringify({ round: third.round, action: 'send', answers: [{ id: q3, status: 'answered', choice: 'No', note: '' }], comments: [] }),
    });
    assert.equal((await waitPromise3).comments.length, 0, 'and never a second time');
  });

  await check('a follow-up question posted after the wait cap mints a NEW live round -- it is never appended to the lapsed one, and the caller is not told nothing is awaited', async () => {
    // The amend gate tested `status === 'open'` only. A wait-lapsed question round stays
    // `open` forever (only submit and abandon move `status`), so the daemon's own timeout
    // advice -- "post a fresh round to continue" -- landed the agent's next question
    // INSIDE the dead round. `ask` then answered `awaited: false`, the shim reported "no
    // response needed", nothing waited, and the reviewer's Send answered into a void.
    const posted = await (await fetch(`${base}/api/board`, {
      method: 'POST',
      headers: writeHeaders(SECRET),
      body: JSON.stringify({ title: 'Lapsed question round', blocks: [{ kind: 'question', prompt: 'First question?', widget: 'single', options: [{ label: 'Yes' }] }] }),
    })).json();
    assert.equal(posted.awaited, true, 'setup: a question round is awaited');

    const boardFile = path.join(home, 'boards', `${posted.boardId}.json`);
    const raw = JSON.parse(readFileSync(boardFile, 'utf8'));
    raw.rounds[0].awaitDeadline = new Date(Date.now() - 1000).toISOString();
    writeFileSync(boardFile, JSON.stringify(raw, null, 2));
    assert.equal(readBoard(posted.boardId, home).rounds[0].status, 'open', 'the round the agent is about to post into is still `open` -- that is the whole trap');

    // Exactly what the timeout text tells the agent to do next.
    const followUp = await (await fetch(`${base}/api/board`, {
      method: 'POST',
      headers: writeHeaders(SECRET),
      body: JSON.stringify({ boardId: posted.boardId, title: 'Lapsed question round', blocks: [{ kind: 'question', prompt: 'Second question?', widget: 'single', options: [{ label: 'Yes' }] }] }),
    })).json();
    // (Ablation: without the lapse gate on the amend branch this is round 1,
    // `awaited: false`, and the new question is glued into the dead round.)
    assert.equal(followUp.round, 2, 'a lapsed round is not the home of a follow-up question');
    assert.equal(followUp.awaited, true, 'and the caller is told to wait on it, not that no response is needed');

    const stored = readBoard(posted.boardId, home);
    assert.deepEqual(
      stored.blocks.filter(b => b.round === 1).map(b => b.prompt),
      ['First question?'],
      'nothing was appended to the lapsed round'
    );
    assert.deepEqual(stored.blocks.filter(b => b.round === 2).map(b => b.prompt), ['Second question?']);
    assert.ok(Date.parse(stored.rounds[1].awaitDeadline) > Date.now(), 'the new round waits against a deadline that has not already passed');
  });

  await check('an abandoned round releases a blocked /wait at once, named for what happened -- and the late Send that follows is stored rather than refused', async () => {
    // `POST /abandon` invents a third terminal round state (ADR 69, the ordinary
    // `fresh: true` path after a context compaction). `waitForRound` only recognised
    // `sent`, so a call already blocked on that round polled a corpse for the full
    // wall-clock cap and was then handed a `timeout` saying the board is "still open".
    const posted = await (await fetch(`${base}/api/board`, {
      method: 'POST',
      headers: writeHeaders(SECRET),
      body: JSON.stringify({ title: 'Abandoned mid-wait', blocks: [{ kind: 'question', prompt: 'Still there?', widget: 'single', options: [{ label: 'Yes' }] }] }),
    })).json();

    const started = Date.now();
    // A ceiling of the check's own, and an abort behind it: a daemon that cannot see the
    // abandon has to fail this assertion loudly rather than leave a /wait polling a dead
    // round for the whole wait and holding this whole check file open behind it (the same
    // discipline the wall-clock-ceiling check further up uses).
    const abort = new AbortController();
    const waitPromise = Promise.race([
      fetch(`${base}/api/board/${posted.boardId}/wait?round=1`, { signal: abort.signal })
        .then(r => r.json())
        .catch(err => ({ status: `request failed: ${err.message}` })),
      new Promise(resolve => setTimeout(() => resolve({ status: 'check-gave-up' }), 5000)),
    ]);
    await sleep(150);

    const abandoned = await (await fetch(`${base}/api/board/${posted.boardId}/abandon`, { method: 'POST', headers: writeHeaders(SECRET) })).json();
    assert.deepEqual(abandoned.closed, [1]);

    const packet = await waitPromise;
    const elapsed = Date.now() - started;
    abort.abort();
    assert.equal(packet.status, 'abandoned', `the blocked call is released and told what actually happened (got "${packet.status}" after ${elapsed}ms)`);
    assert.ok(elapsed < 5000, `promptly, not at the wall-clock cap -- took ${elapsed}ms`);
    assert.equal(packet.board, posted.boardId);
    assert.equal(packet.answers[0].status, 'unanswered', 'carrying whatever the store holds, like every other terminal packet');
    assert.equal(activeWaitCount(), 0, 'and leaving no polling loop behind');

    // A /wait that arrives AFTER the abandon is answered the same way rather than
    // starting a fresh wait on a round that is already over.
    const late = await fetch(`${base}/api/board/${posted.boardId}/wait?round=1`).then(r => r.json());
    assert.equal(late.status, 'abandoned');

    // The reviewer's tab is still open and its Send bar still live -- and ADR 114 is
    // that the Send lands. It used to be refused 409, which is how nine typed answers
    // were lost on 2026-09-09: the round was abandoned out from under a reviewer
    // mid-answer, and there is no draft saving to fall back on.
    const qid = readBoard(posted.boardId, home).blocks.find(b => b.kind === 'question').id;
    const send = await fetch(`${base}/api/board/${posted.boardId}/submit`, {
      method: 'POST',
      headers: writeHeaders(SECRET),
      body: JSON.stringify({ round: 1, action: 'send', answers: [{ id: qid, status: 'answered', choice: 'Yes', note: 'typed after the boundary' }], comments: [] }),
    });
    assert.equal(send.status, 200, 'a round nobody sent takes a Send however its wait ended');
    const after = readBoard(posted.boardId, home);
    assert.equal(after.rounds[0].status, 'sent', 'and the round becomes Submitted, like any other answered round');
    assert.equal(after.answers[qid].note, 'typed after the boundary');
    assert.match(after.rounds[0].sentAt, /^\d{4}-\d\d-\d\dT/);
    assert.match(after.rounds[0].abandonedAt, /^\d{4}-\d\d-\d\dT/, 'the abandon is still stamped -- how it was answered is not rewritten');

    // Sent is sent: the second press of the same button is the 409 this route still
    // owes a stale client, and it names a submit rather than an abandon now.
    const again = await fetch(`${base}/api/board/${posted.boardId}/submit`, {
      method: 'POST',
      headers: writeHeaders(SECRET),
      body: JSON.stringify({ round: 1, action: 'send', answers: [{ id: qid, status: 'answered', choice: 'Yes', note: 'a double click' }], comments: [] }),
    });
    assert.equal(again.status, 409, 'a round that HAS been sent is still refused');
    assert.match((await again.json()).error, /already been submitted/);
    assert.equal(readBoard(posted.boardId, home).answers[qid].note, 'typed after the boundary', 'and the stored answer survives the retry');
  });

  await check('a submit is bounded on every axis a reviewer can repeat: comment text, comment count, and choices per answer -- an over-cap send persists nothing', async () => {
    // `POST /submit` is reachable with the session COOKIE alone, comments are append-only
    // with no in-product removal, and prune is age-only -- so one over-cap send used to
    // leave a permanently degraded board document that every later read re-parsed on the
    // daemon's one thread. Measured by the audit: a 19.6 MB body -> a 156 MB board.
    const posted = await (await fetch(`${base}/api/board`, {
      method: 'POST',
      headers: writeHeaders(SECRET),
      body: JSON.stringify({
        title: 'Submit caps',
        blocks: [
          { kind: 'mermaid', text: 'flowchart LR\n  a --> b' },
          { kind: 'question', prompt: 'Rank these', widget: 'rank', options: [{ label: 'One' }, { label: 'Two' }] },
        ],
      }),
    })).json();
    const stored0 = readBoard(posted.boardId, home);
    const target = stored0.blocks[0].id;
    const q = stored0.blocks[1].id;
    const submit = body => fetch(`${base}/api/board/${posted.boardId}/submit`, { method: 'POST', headers: writeHeaders(SECRET), body: JSON.stringify(body) });
    const unchanged = () => {
      const now = readBoard(posted.boardId, home);
      assert.equal(now.comments.length, 0, 'a refused submit stores no comment');
      assert.equal(now.rounds[0].status, 'open', 'and does not close the round it was refusing');
    };

    const oversize = await submit({ round: 1, action: 'send', answers: [], comments: [{ blockId: target, text: 'x'.repeat(MAX_REF_BYTES + 1) }] });
    assert.equal(oversize.status, 400, 'comment text is bounded by the same cap every other by-value string on a board is');
    unchanged();

    const tooMany = await submit({
      round: 1, action: 'send', answers: [],
      comments: Array.from({ length: MAX_SUBMIT_COMMENTS + 1 }, () => ({ blockId: target, text: 'x' })),
    });
    assert.equal(tooMany.status, 400, 'the number of comments in one send is capped, not just each one\'s length');
    assert.match((await tooMany.json()).error, new RegExp(String(MAX_SUBMIT_COMMENTS)), 'and the refusal names the cap');
    unchanged();

    const tooManyChoices = await submit({
      round: 1, action: 'send', comments: [],
      answers: [{ id: q, status: 'answered', choice: Array.from({ length: MAX_ANSWER_CHOICES + 1 }, (_, i) => `opt${i}`), note: '' }],
    });
    assert.equal(tooManyChoices.status, 400, 'an answer\'s choice array is capped the same way');
    unchanged();

    // A non-string text is coerced at the door rather than persisted verbatim: the packet
    // contract says `text` is a string, and every reader downstream assumed it.
    const coerced = await submit({ round: 1, action: 'send', answers: [], comments: [{ blockId: target, text: { nope: 1 } }] });
    assert.equal(coerced.status, 200);
    const afterCoerce = readBoard(posted.boardId, home);
    assert.equal(afterCoerce.comments.length, 1);
    assert.equal(typeof afterCoerce.comments[0].text, 'string', 'stored as a string, whatever arrived');
  });

  await check('a compare side\'s label is bounded like every sibling label on a block', async () => {
    // `normalizeCompareSide` was the one by-value string on a posted block that skipped
    // `byValueText`, so a compare label's only ceiling was the 25 MB body limit -- and it
    // is persisted, re-rendered on every read, and shown as a heading.
    const oversize = await fetch(`${base}/api/board`, {
      method: 'POST',
      headers: writeHeaders(SECRET),
      body: JSON.stringify({
        title: 'Compare label cap',
        blocks: [{ kind: 'compare', left: { label: 'x'.repeat(MAX_REF_BYTES + 1), block: { kind: 'markdown', text: 'left' } }, right: { label: 'After', block: { kind: 'markdown', text: 'right' } } }],
      }),
    });
    assert.equal(oversize.status, 400);
    assert.match((await oversize.json()).error, /compare side label/, 'the 400 names the field, like every other capped one');

    const ordinary = await fetch(`${base}/api/board`, {
      method: 'POST',
      headers: writeHeaders(SECRET),
      body: JSON.stringify({
        title: 'Compare label cap',
        blocks: [{ kind: 'compare', left: { label: 'Before', block: { kind: 'markdown', text: 'left' } }, right: { label: 'After', block: { kind: 'markdown', text: 'right' } } }],
      }),
    });
    assert.equal(ordinary.status, 200, 'the cap is a ceiling, not a blanket refusal');
    assert.equal(readBoard((await ordinary.json()).boardId, home).blocks[0].left.label, 'Before');
  });

  // An html stage carrying a clip inlined as a data: URI: the committed test fixture,
  // padded with an html comment to `bytes` long.
  const clipUri = `data:video/mp4;base64,${readFileSync(new URL('./fixtures/video-clip.mp4', import.meta.url)).toString('base64')}`;
  const videoStage = bytes => {
    const head = `<video controls src="${clipUri}"></video><!--`;
    return head + 'A'.repeat(bytes - head.length - 3) + '-->';
  };

  // The stage the cap was raised for (ADR 121): ~20 MB, far past the 512 KiB every other
  // block keeps, and under the post limit with the JSON around it.
  const bigStage = videoStage(20_000_000);
  const asAttribute = stage => stage.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');

  let bigBoardId = null;

  await check('an html stage carrying ~20 MB of inlined video posts by value, and the served page carries it once, in its frame: the page is under 21 MB, and its #board-data carries no stage html', async () => {
    const posted = await postBoard(port, SECRET, {
      title: 'Video stage at 20 MB',
      blocks: [{ kind: 'markdown', text: 'An ordinary board.' }, { kind: 'html', html: bigStage }],
    });
    bigBoardId = posted.boardId;
    const stored = readBoard(posted.boardId, home).blocks[1];
    assert.equal(stored.html, bigStage, 'the stored stage is the posted one, whole');
    const served = await (await fetch(`${base}/b/${posted.boardId}`)).text();
    // Outside the board-data script, so the match is the stage's own srcdoc attribute.
    assert.ok(renderedMarkup(served).includes(asAttribute(bigStage)), 'the served stage must carry the whole posted stage, clip and padding, byte for byte');
    assert.ok(Buffer.byteLength(served) < 21_000_000,
      `the served page is ${Buffer.byteLength(served)} bytes: a page carries its 20,000,000-byte stage once (ADR 122)`);
    assert.equal(served.split(clipUri).length - 1, 1, 'the clip appears once in the page, in its frame');
    const data = boardDataOf(served);
    assert.ok(!data.includes(clipUri) && !data.includes('AAAAAAAA'), '#board-data carries none of the stage, clip or padding');
    const block = JSON.parse(data).blocks[1];
    assert.equal('html' in block, false, 'the stage block in #board-data has no html');
    assert.equal(block.sha, stored.sha, 'and keeps its sha, which is how the page sees a stage change');
  });

  await check('a tab\'s catch-up read of the page (?stages=held) carries none of a ~20 MB stage: its frame empty and held, and #board-data the same bytes the page inlines', async () => {
    assert.ok(bigBoardId, 'setup failure: the ~20 MB board above was never posted');
    const served = await (await fetch(`${base}/b/${bigBoardId}`)).text();
    const r = await fetch(`${base}/b/${bigBoardId}?stages=held`);
    assert.equal(r.status, 200);
    const held = await r.text();
    assert.ok(Buffer.byteLength(held) < 1_000_000, `the catch-up read is ${Buffer.byteLength(held)} bytes; a tab that holds its stages reads none of them again`);
    assert.ok(!held.includes(clipUri), 'it carries no clip');
    const sha = readBoard(bigBoardId, home).blocks[1].sha;
    assert.ok(held.includes(`<iframe class="html-stage" sandbox="allow-scripts" data-sha="${sha}" data-held></iframe>`),
      'the stage\'s frame is there, empty, held and named by its sha, for the tab to put its own frame in');
    assert.equal(boardDataOf(held), boardDataOf(served), '#board-data is the same bytes the page inlines');
  });

  await check('an html block naming a ~20 MB file resolves whole, and a file one byte over the html cap gets the 400 naming that cap', async () => {
    const project = projectDir('big-stage');
    writeFileSync(path.join(project, 'stage.html'), bigStage, 'utf8');
    writeFileSync(path.join(project, 'over.html'), 'x'.repeat(MAX_HTML_BYTES + 1), 'utf8');
    try {
      const posted = await postBoard(port, SECRET, { title: 'Video stage by reference', cwd: project, blocks: [{ kind: 'html', source: { path: 'stage.html' } }] });
      const block = readBoard(posted.boardId, home).blocks[0];
      assert.equal(block.error, undefined);
      assert.equal(block.html, bigStage, 'the referenced file is the stage, whole');

      const before = storeListing();
      const over = await rawRequest(port, 'POST', '/api/board', {
        headers: writeHeaders(SECRET),
        body: JSON.stringify({ title: 'Stage file over the cap', cwd: project, blocks: [{ kind: 'html', source: { path: 'over.html' } }] }),
      });
      assert.equal(over.status, 400);
      assert.match(JSON.parse(over.body).error, new RegExp(`exceeds the ${MAX_HTML_BYTES}-byte reference cap`));
      assert.deepEqual(storeListing(), before, 'and nothing is stored for it');
    } finally {
      unlinkSync(path.join(project, 'stage.html'));
      unlinkSync(path.join(project, 'over.html'));
    }
  });

  await check('a markdown, code or mermaid block over 512 KiB still gets its 400, by value and by reference', async () => {
    const project = projectDir('over-512k');
    const oversize = 'x'.repeat(MAX_REF_BYTES + 1);
    writeFileSync(path.join(project, 'big.txt'), oversize, 'utf8');
    try {
      for (const kind of ['markdown', 'code', 'mermaid']) {
        for (const [how, block, message] of [
          ['by value', { kind, text: oversize }, `block text is over the ${MAX_REF_BYTES}-byte cap`],
          ['by reference', { kind, source: { path: 'big.txt' } }, `exceeds the ${MAX_REF_BYTES}-byte reference cap`],
        ]) {
          const before = storeListing();
          const r = await rawRequest(port, 'POST', '/api/board', {
            headers: writeHeaders(SECRET),
            body: JSON.stringify({ title: `${kind} over 512 KiB`, cwd: project, blocks: [block] }),
          });
          assert.equal(r.status, 400, `a ${kind} block ${how} over 512 KiB`);
          assert.match(JSON.parse(r.body).error, new RegExp(message), `a ${kind} block ${how}`);
          assert.deepEqual(storeListing(), before, `nothing is stored for the ${kind} block ${how}`);
        }
      }
    } finally {
      unlinkSync(path.join(project, 'big.txt'));
    }
  });

  // One stage at the html cap fills the post limit, so the JSON around it carries the
  // body past it.
  const oversizedBlocks = () => [{ kind: 'html', html: videoStage(MAX_HTML_BYTES) }];

  /** `body` posted to POST /api/board holding the secret, in 1 MiB writes framed by a
   * Content-Length or, with `chunked`, by `Transfer-Encoding: chunked` and no length.
   * Resolves the status, the body, and `sentWhole`: whether the whole upload had gone out
   * when the answer arrived. Rejects with the socket's error when no answer arrives. */
  const postFramed = (body, { chunked }) => new Promise((resolve, reject) => {
    const payload = Buffer.from(body, 'utf8');
    const framing = chunked ? { 'transfer-encoding': 'chunked' } : { 'content-length': payload.length };
    const req = http.request({
      host: '127.0.0.1', port, method: 'POST', path: '/api/board',
      headers: { ...writeHeaders(SECRET), ...framing },
    }, res => {
      const sentWhole = req.writableFinished;
      const chunks = [];
      res.on('data', c => chunks.push(c));
      res.on('end', () => resolve({ status: res.statusCode, body: Buffer.concat(chunks).toString('utf8'), sentWhole }));
    });
    req.on('error', reject);
    for (let at = 0; at < payload.length; at += 1 << 20) req.write(payload.subarray(at, at + (1 << 20)));
    req.end();
  });

  await check('a post over the 25,000,000-byte limit, with a Content-Length or sent chunked, is read through and answered 413 naming its size and the limit, stores nothing, and the next small post lands', async () => {
    // The daemon reads such a body to its end before it answers: an answer sent while the
    // caller is still uploading can reach it as a reset before its status, and
    // bin/mcp.mjs reports a reset as a daemon to revive.
    const body = JSON.stringify({ title: 'Video post over the body limit', blocks: oversizedBlocks() });
    const bytes = Buffer.byteLength(body);
    assert.ok(bytes > 25_000_000, `setup: the fixture post is ${bytes} bytes`);
    for (const chunked of [false, true]) {
      const framing = chunked ? 'sent chunked' : 'with a Content-Length';
      const before = storeListing();
      const refused = await postFramed(body, { chunked });
      assert.equal(refused.status, 413, `a post over the limit ${framing} gets a 413, not a dropped connection`);
      assert.match(JSON.parse(refused.body).error,
        new RegExp(`^post is ${bytes.toLocaleString('en-US')} bytes, over the 25,000,000-byte limit of one post: `),
        `the 413 names the size it read and the limit, ${framing}`);
      assert.equal(refused.sentWhole, true, `the 413 comes once the whole body is read, ${framing}`);
      assert.deepEqual(storeListing(), before, `no board and no page is written for it, ${framing}`);

      const small = await rawRequest(port, 'POST', '/api/board', {
        headers: writeHeaders(SECRET),
        body: JSON.stringify({ title: 'Small post after an oversized one', blocks: [{ kind: 'markdown', text: 'small' }] }),
      });
      assert.equal(small.status, 200, `the daemon serves the next small post, after one ${framing}: ${small.body.slice(0, 200)}`);
      assert.equal(readBoard(JSON.parse(small.body).boardId, home).title, 'Small post after an oversized one');
    }
  });

  await check('through bin/mcp.mjs, a post over the limit reads as the daemon rejecting this board (HTTP 413) with the limit, and names no revive command', async () => {
    // The shim tells a refusal from a dead daemon by whether a status came back
    // (bin/mcp.mjs's toolErrorFor): a body cut off mid-upload left it none, and the agent
    // was told to kickstart a daemon that was running.
    const before = storeListing();
    const shim = spawnShim({ CLAUDE_BOARD_PORT: String(port), CLAUDE_BOARD_NO_OPEN: '1', CLAUDE_CODE_ENTRYPOINT: 'cli' });
    try {
      const res = await withTimeout(shim.request('tools/call', {
        name: 'ask',
        arguments: { title: 'Video post over the body limit, through the shim', blocks: oversizedBlocks() },
      }), 30_000, 'the shim never answered the oversized ask');
      assert.equal(res.result.isError, true, 'an oversized post is an error result');
      const text = res.result.content[0].text;
      assert.match(text, /rejected this board \(HTTP 413\): post is [\d,]+ bytes, over the 25,000,000-byte limit of one post: /,
        `the agent reads a refusal naming the limit; got: ${text}`);
      assert.doesNotMatch(text, /kickstart|not reachable/, 'a daemon that answered is not one to revive');
      assert.deepEqual(storeListing(), before, 'no board and no page is written for it');
    } finally {
      shim.close();
    }
  });

  /** `bytes` of spaces posted to POST /api/board holding the secret, in 1 MiB writes, framed
   * by a Content-Length of `declared` (`bytes` unless given; a larger one leaves the upload
   * unfinished) or, with `chunked`, chunked. Resolves `{ status }` once the daemon answers,
   * `{ cut }`, the socket's error, when it closes the connection with no answer, or
   * `{ hung: true }` when it does neither within 20 s. */
  const postSpaces = (bytes, { chunked = false, declared = bytes } = {}) => new Promise(resolve => {
    let timer;
    const done = outcome => { clearTimeout(timer); resolve(outcome); };
    const mib = Buffer.alloc(1 << 20, 0x20);
    const req = http.request({
      host: '127.0.0.1', port, method: 'POST', path: '/api/board',
      headers: { ...writeHeaders(SECRET), ...(chunked ? { 'transfer-encoding': 'chunked' } : { 'content-length': declared }) },
    }, res => {
      res.resume();
      res.on('end', () => done({ status: res.statusCode }));
    });
    timer = setTimeout(() => { done({ hung: true }); req.destroy(); }, 20_000);
    req.on('error', err => done({ cut: err.code || err.message }));
    for (let sent = 0; sent < bytes; sent += mib.length) req.write(mib.subarray(0, Math.min(mib.length, bytes - sent)));
    if (chunked || declared === bytes) req.end();
  });

  await check('a post past 100,000,000 bytes is cut off with no answer, as soon as its Content-Length says so or once a chunked body passes it; one of exactly 100,000,000 still gets its 413; nothing is stored and the next small post lands', async () => {
    for (const [what, send, expect] of [
      ['a Content-Length of 100,000,000', () => postSpaces(100_000_000), { status: 413 }],
      ['a Content-Length of 100,000,001, with 1 MiB of it sent', () => postSpaces(1 << 20, { declared: 100_000_001 }), 'cut'],
      ['a chunked body of 101 MiB', () => postSpaces(101 << 20, { chunked: true }), 'cut'],
    ]) {
      const before = storeListing();
      const outcome = await send();
      if (expect === 'cut') assert.ok(outcome.cut, `${what}: the connection is cut with no answer, got ${JSON.stringify(outcome)}`);
      else assert.deepEqual(outcome, expect, `${what}: the body is read through to its 413`);
      assert.deepEqual(storeListing(), before, `${what}: no board and no page is written for it`);
      const small = await rawRequest(port, 'POST', '/api/board', {
        headers: writeHeaders(SECRET),
        body: JSON.stringify({ title: 'Small post after a cut one', blocks: [{ kind: 'markdown', text: 'small' }] }),
      });
      assert.equal(small.status, 200, `${what}: the daemon serves the next small post: ${small.body.slice(0, 200)}`);
    }
  });

  await check('a post of exactly 25,000,000 bytes is within the limit and lands, with a Content-Length or sent chunked, and one byte more is a 413', async () => {
    const board = JSON.stringify({ title: 'A post at the body limit', blocks: [{ kind: 'markdown', text: 'at the limit' }] });
    const atLimit = board + ' '.repeat(25_000_000 - Buffer.byteLength(board));
    assert.equal(Buffer.byteLength(atLimit), 25_000_000, 'setup: the fixture post is exactly 25,000,000 bytes');
    for (const chunked of [false, true]) {
      const landed = await postFramed(atLimit, { chunked });
      assert.equal(landed.status, 200, `a post of exactly the limit lands, ${chunked ? 'sent chunked' : 'with a Content-Length'}: ${landed.body.slice(0, 200)}`);
      assert.equal(readBoard(JSON.parse(landed.body).boardId, home).title, 'A post at the body limit');
    }
    const over = await postFramed(`${atLimit} `, { chunked: false });
    assert.equal(over.status, 413, 'one byte more is over it');
    assert.match(JSON.parse(over.body).error, /^post is 25,000,001 bytes, over the 25,000,000-byte limit of one post: /);
  });

  await check('a body over the limit on a JSON route other than a board post is a 413 naming its size and the limit, with no advice about rounds or stages', async () => {
    const { boardId } = await postBoard(port, SECRET, { title: 'A board to post oversized bodies at', blocks: [{ kind: 'markdown', text: 'target' }] });
    // The submit's limit is its own: it carries a Send's pasted images as base64.
    for (const [route, limit] of [
      ['/api/handoff', 25_000_000], ['/api/signin-link', 25_000_000], [`/api/board/${boardId}/submit`, MAX_SUBMIT_BYTES],
      [`/api/board/${boardId}/attended`, 25_000_000], ['/api/pomodoro/settings', 25_000_000], ['/api/pomodoro/preview', 25_000_000],
      ['/api/store/prune', 25_000_000],
    ]) {
      const body = `{}${' '.repeat(limit)}`;
      const before = storeListing();
      const r = await rawRequest(port, 'POST', route, { headers: writeHeaders(SECRET), body });
      assert.equal(r.status, 413, `${route} answers an oversized body 413: ${r.body.slice(0, 200)}`);
      assert.equal(JSON.parse(r.body).error, `body is ${(limit + 2).toLocaleString('en-US')} bytes, over the ${limit.toLocaleString('en-US')}-byte limit of one request body`, `${route} names the size and the limit`);
      assert.deepEqual(storeListing(), before, `${route} writes nothing for it`);
    }
  });

  await check('through bin/mcp.mjs, an ask whose post would pass 100,000,000 bytes is refused before it is sent, as too large, naming the limit, and names no revive command', async () => {
    // The daemon cuts such a post off with no answer, which the shim would otherwise
    // report as a daemon to revive.
    const before = storeListing();
    const shim = spawnShim({ CLAUDE_BOARD_PORT: String(port), CLAUDE_BOARD_NO_OPEN: '1', CLAUDE_CODE_ENTRYPOINT: 'cli' });
    try {
      const res = await withTimeout(shim.request('tools/call', {
        name: 'ask',
        arguments: { title: 'A post past the cut, through the shim', blocks: [{ kind: 'html', html: 'x'.repeat(100_000_000) }] },
      }), 60_000, 'the shim never answered the ask past the cut');
      assert.equal(res.result.isError, true, 'the refusal is an error result');
      const text = res.result.content[0].text;
      assert.match(text, /^ask refused: post is [\d,]+ bytes, over the 25,000,000-byte limit of one post: split it into rounds/,
        `the agent reads the too-large refusal the daemon gives a post over the limit; got: ${text.slice(0, 400)}`);
      assert.match(text, /Nothing was posted or written/, 'and that nothing landed');
      assert.doesNotMatch(text, /kickstart|not reachable/, 'a post the shim never sent leaves no daemon to revive');
      assert.deepEqual(storeListing(), before, 'no board and no page is written for it');
    } finally {
      shim.close();
    }
  });

  await check('ADR 35: re-issuing the IDENTICAL /wait URL on an already-answered round returns the same packet, and drains nothing a second time', async () => {
    // Non-redelivery had only ever been proven by moving on -- a later round, or a
    // later board. This is the case that does not move on: the exact same URL,
    // asked again. It is not hypothetical. bin/mcp.mjs's reattach exists for a
    // daemon that restarted mid-wait ("a crash under KeepAlive, a kickstart from
    // the revive command, an install taking an update") and its recovery IS to
    // re-issue this request, so "comes back once" has to survive the retry that
    // the deferred-commit fix was itself built for.
    const html = '<!doctype html><html><body><h1>REISSUE_MARKER page</h1></body></html>';
    const artifact = await (await fetch(`${base}/api/board`, {
      method: 'POST',
      headers: writeHeaders(SECRET),
      body: JSON.stringify({ title: 'Re-issue page board', blocks: [{ kind: 'html', html }] }),
    })).json();
    const artifactBlock = readBoard(artifact.boardId, home).blocks[0].id;
    await fetch(`${base}/api/board/${artifact.boardId}/submit`, {
      method: 'POST',
      headers: writeHeaders(SECRET),
      body: JSON.stringify({
        round: 1,
        action: 'send',
        answers: [],
        comments: [{ blockId: artifactBlock, anchor: { kind: 'block' }, text: 'REISSUE_DRAINED' }],
      }),
    });

    // A question round in the same thread, with a comment of its OWN: the packet
    // therefore carries one comment that belongs to the round (a plain read, which
    // MUST repeat) and one that was drained into it (which must not).
    const asking = await (await fetch(`${base}/api/board`, {
      method: 'POST',
      headers: writeHeaders(SECRET),
      body: JSON.stringify({
        title: 'Re-issue question',
        thread: artifact.thread,
        blocks: [
          { kind: 'markdown', text: 'something to comment on' },
          { kind: 'question', prompt: 'Ship it?', widget: 'single', options: [{ label: 'Yes' }] },
        ],
      }),
    })).json();
    const asked = readBoard(asking.boardId, home);
    const md = asked.blocks.find(b => b.kind === 'markdown').id;
    const q = asked.blocks.find(b => b.kind === 'question').id;

    const waitUrl = `${base}/api/board/${asking.boardId}/wait?round=1`;
    const firstWait = fetch(waitUrl).then(r => r.json());
    await sleep(150);
    await fetch(`${base}/api/board/${asking.boardId}/submit`, {
      method: 'POST',
      headers: writeHeaders(SECRET),
      body: JSON.stringify({
        round: 1,
        action: 'send',
        answers: [{ id: q, status: 'answered', choice: 'Yes', note: '' }],
        comments: [{ blockId: md, anchor: { kind: 'block' }, text: 'REISSUE_OWN' }],
      }),
    });
    const first = await firstWait;
    assert.deepEqual(first.comments.map(c => c.text).sort(), ['REISSUE_DRAINED', 'REISSUE_OWN'],
      'setup: the first packet carries this round\'s own comment and the drained one');

    // The identical URL, asked again. The round is already sent, so this resolves
    // straight away rather than blocking.
    const second = await (await fetch(waitUrl)).json();
    assert.equal(second.status, 'submitted', 'a wait on an already-sent round answers immediately, it does not block or 409');
    assert.equal(second.round, 1);
    assert.deepEqual(second.answers.map(a => [a.status, a.choice]), first.answers.map(a => [a.status, a.choice]),
      'the answers are a read of the stored round, so they repeat verbatim');
    assert.deepEqual(second.comments.map(c => c.text), ['REISSUE_OWN'],
      'the round\'s own comment repeats -- it is a read -- but the drained one must NOT come back: "once" means once across retries of the same request, not once per distinct round');
    assert.equal(readBoard(artifact.boardId, home).comments[0].delivered, true,
      'and it stays marked delivered on the board it lives on');

    // A third time, to prove the second was not simply the last one the store had
    // not caught up with yet.
    const third = await (await fetch(waitUrl)).json();
    assert.deepEqual(third.comments.map(c => c.text), ['REISSUE_OWN'], 'and again on a third identical request');
  });

  await check('ADR 35 does not redeliver a comment that a normal, question-carrying round already handed back -- the ordinary "round 6 does not redeliver rounds 1-5" case', async () => {
    // No page board involved: an ordinary two-round board where round 1 both carries a
    // question AND gets waited on directly, the everyday shape. Its comment is
    // delivered by buildPacket's own round-scoped filter, not by the drain -- the
    // drain must therefore never see it as a candidate at all, on round 2 or any round
    // after.
    const posted1 = await (await fetch(`${base}/api/board`, {
      method: 'POST',
      headers: writeHeaders(SECRET),
      body: JSON.stringify({
        title: 'Ordinary two-round board',
        blocks: [
          { kind: 'mermaid', text: 'flowchart LR\n  one --> two' },
          { kind: 'question', prompt: 'Ship it?', widget: 'single', options: [{ label: 'Yes' }] },
        ],
      }),
    })).json();
    const boardId = posted1.boardId;
    const stored1 = readBoard(boardId, home);
    const m1 = stored1.blocks.find(b => b.kind === 'mermaid').id;
    const q1 = stored1.blocks.find(b => b.kind === 'question').id;

    const wait1 = fetch(`${base}/api/board/${boardId}/wait?round=1`).then(r => r.json());
    await sleep(150);
    await fetch(`${base}/api/board/${boardId}/submit`, {
      method: 'POST',
      headers: writeHeaders(SECRET),
      body: JSON.stringify({
        round: 1,
        action: 'send',
        answers: [{ id: q1, status: 'answered', choice: 'Yes', note: '' }],
        comments: [{ blockId: m1, anchor: { kind: 'block' }, text: 'hello' }],
      }),
    });
    const packet1 = await wait1;
    assert.equal(packet1.comments.length, 1, 'round 1\'s own comment must come back in round 1\'s own packet');
    assert.equal(packet1.comments[0].text, 'hello');

    // Round 2, same board, carries no new comment.
    const posted2 = await fetch(`${base}/api/board`, {
      method: 'POST',
      headers: writeHeaders(SECRET),
      body: JSON.stringify({ boardId, blocks: [{ kind: 'question', prompt: 'Also this?', widget: 'single', options: [{ label: 'Yes' }] }] }),
    });
    assert.equal((await posted2.json()).round, 2);
    const q2 = readBoard(boardId, home).blocks.find(b => b.round === 2).id;

    const wait2 = fetch(`${base}/api/board/${boardId}/wait?round=2`).then(r => r.json());
    await sleep(150);
    await fetch(`${base}/api/board/${boardId}/submit`, {
      method: 'POST',
      headers: writeHeaders(SECRET),
      body: JSON.stringify({ round: 2, action: 'send', answers: [{ id: q2, status: 'answered', choice: 'Yes', note: '' }], comments: [] }),
    });
    const packet2 = await wait2;
    // (Ablation: this is exactly what the first cut of drainUndeliveredComments got
    // wrong -- its predicate was "not yet marked delivered", and nothing on the normal
    // round-scoped delivery path ever marked one, so round 1's "hello" reappeared here.)
    assert.equal(packet2.comments.length, 0, 'a comment already delivered by its own round\'s ordinary packet must not be redelivered on a later round');
  });

  await check('a drained comment is not marked delivered until the packet is known to have left -- commit is deferred, not eager -- and no other packet carries it meanwhile', async () => {
    // The audit reproduced this over a real socket by destroying the client mid-wait at
    // swept millisecond offsets -- 5 permanent losses in 130 trials, because the old
    // code flipped `delivered` and wrote it as part of COMPUTING the packet, before the
    // response had gone anywhere. A loopback request in this process flushes far too
    // fast to reliably land a check inside that same few-millisecond window, so this
    // drives the seam directly: `buildPacketWithUndelivered` is exported for exactly
    // this (like `activeWaitCount`), returning `{ packet, commit }` rather than a bare
    // packet so the two moments -- "the packet is computed" and "the mark is persisted"
    // -- are independently observable without racing anything.
    const html = '<!doctype html><html><body><h1>DEFERRED_MARKER page</h1></body></html>';
    const posted1 = await (await fetch(`${base}/api/board`, {
      method: 'POST',
      headers: writeHeaders(SECRET),
      body: JSON.stringify({ title: 'Deferred-commit page board', blocks: [{ kind: 'html', html }] }),
    })).json();
    const board1 = posted1.boardId;
    const thread = posted1.thread;
    const h1 = readBoard(board1, home).blocks[0].id;
    await fetch(`${base}/api/board/${board1}/submit`, {
      method: 'POST',
      headers: writeHeaders(SECRET),
      body: JSON.stringify({
        round: 1,
        action: 'send',
        answers: [],
        comments: [{ blockId: h1, anchor: { kind: 'block' }, text: 'DEFERRED_COMMENT' }],
      }),
    });

    const posted2 = await (await fetch(`${base}/api/board`, {
      method: 'POST',
      headers: writeHeaders(SECRET),
      body: JSON.stringify({
        title: 'Collecting round',
        thread,
        blocks: [{ kind: 'question', prompt: 'Ship it?', widget: 'single', options: [{ label: 'Yes' }] }],
      }),
    })).json();
    const board2 = readBoard(posted2.boardId, home);

    // First build: the comment is in the packet, but the response has not "left" --
    // nothing has been written yet. This is the exact assertion finding 4 falsifies
    // against the eager version.
    const first = buildPacketWithUndelivered(board2, 1, 'http://test.invalid/', home);
    assert.equal(first.packet.comments.length, 1, 'the packet must carry the undelivered comment');
    assert.equal(first.packet.comments[0].text, 'DEFERRED_COMMENT');
    assert.equal(
      readBoard(board1, home).comments[0].delivered, undefined,
      'building the packet must not itself persist the mark -- the response has not gone anywhere yet',
    );

    // While that response is still on the wire, the comment is its: another packet built
    // on the thread meanwhile leaves it alone, and marks nothing for it.
    const during = buildPacketWithUndelivered(board2, 1, 'http://test.invalid/', home);
    assert.equal(during.packet.comments.length, 0, 'a second packet while the first is on the wire must leave the comment to it');
    during.commit();
    assert.equal(readBoard(board1, home).comments[0].delivered, undefined, 'and must not mark a comment it did not carry');

    // Simulate the response never reaching the client: its socket closes before
    // `finish`, so `release` runs and `commit` never does (an aborted connection; a
    // daemon restart forgets the hold with everything else). A second, independent
    // build -- standing in for a LATER wait -- must still find the comment: nothing was
    // lost by computing a packet that never shipped.
    first.release();
    const second = buildPacketWithUndelivered(board2, 1, 'http://test.invalid/', home);
    assert.equal(second.packet.comments.length, 1, 'an uncommitted drain must not have consumed the comment -- it is still there for the next attempt');
    assert.equal(
      readBoard(board1, home).comments[0].delivered, undefined,
      'still nothing on disk -- the packets that carried it made no commit',
    );

    // Now simulate the response that DOES make it out: commit runs, after the fact,
    // the way `handleWait` wires it to the response's `finish`.
    second.commit();
    assert.equal(readBoard(board1, home).comments[0].delivered, true, 'commit is what persists the mark, and only commit');

    // A later build (standing in for a later round's wait) must not redeliver it --
    // same "comes back once" guarantee as the check above, now proven at the seam that
    // actually decides it.
    const third = buildPacketWithUndelivered(board2, 1, 'http://test.invalid/', home);
    assert.equal(third.packet.comments.length, 0, 'once committed, the comment is truly gone from future packets');
  });

  await check('commit does not clobber a stranded banner written by a second writer in the window between capture and commit', async () => {
    // `commit` captures whole board objects when `buildPacketWithUndelivered` is called,
    // but only runs on the response's own `finish` event (`res.once('finish', commit)` in
    // handleWait) -- a strictly LATER macrotask. In that window the stranded rule's timer
    // callback (`persist`, src/stranded.mjs) can land a fresh STRANDED_BANNER record on the
    // very same board `commit` is holding a stale copy of. The old `commit` wrote that
    // stale copy back wholesale, silently erasing whatever the second writer had just
    // recorded -- `persist` already defends its own field against exactly this writer, by
    // name, in its own comment; this proves the reverse direction is closed too.
    const html = '<!doctype html><html><body><h1>RACE_MARKER page</h1></body></html>';
    const posted1 = await (await fetch(`${base}/api/board`, {
      method: 'POST',
      headers: writeHeaders(SECRET),
      body: JSON.stringify({ title: 'Raced page board', blocks: [{ kind: 'html', html }] }),
    })).json();
    const board1 = posted1.boardId;
    const thread = posted1.thread;
    const h1 = readBoard(board1, home).blocks[0].id;
    await fetch(`${base}/api/board/${board1}/submit`, {
      method: 'POST',
      headers: writeHeaders(SECRET),
      body: JSON.stringify({
        round: 1,
        action: 'send',
        answers: [],
        comments: [{ blockId: h1, anchor: { kind: 'block' }, text: 'RACED_COMMENT' }],
      }),
    });

    const posted2 = await (await fetch(`${base}/api/board`, {
      method: 'POST',
      headers: writeHeaders(SECRET),
      body: JSON.stringify({
        title: 'Collecting round',
        thread,
        blocks: [{ kind: 'question', prompt: 'Ship it?', widget: 'single', options: [{ label: 'Yes' }] }],
      }),
    })).json();
    const board2 = readBoard(posted2.boardId, home);

    // Capture, the way handleWait does before wiring `res.once('finish', commit)` -- at
    // this instant `commit`'s closure is holding board1 with no STRANDED_BANNER on it.
    const { packet, commit } = buildPacketWithUndelivered(board2, 1, 'http://test.invalid/', home);
    assert.equal(packet.comments.length, 1, 'the packet must carry the undelivered comment');

    // Simulate the stranded rule's timer firing in the window between capture and
    // `commit()` -- a genuine second writer, through readBoard/writeBoard exactly like
    // `persist` uses, not a hand-rolled JSON poke.
    const rec = { at: new Date().toISOString(), round: 1, pid: null, until: new Date(Date.now() + 60_000).toISOString() };
    const racedBoard = readBoard(board1, home);
    racedBoard[STRANDED_BANNER] = rec;
    writeBoard(racedBoard, home);

    // Now the response "finishes" and commit runs, against the now-stale captured board1.
    commit();

    assert.deepEqual(
      readBoard(board1, home)[STRANDED_BANNER], rec,
      'the stranded banner recorded between capture and commit must survive commit -- commit owns only the delivered marks, not the whole document',
    );
    assert.equal(
      readBoard(board1, home).comments[0].delivered, true,
      'commit must still do its own job: the comment it drained is marked delivered',
    );
  });

  // --- ADR 107: a submitted round's answers ride the next packet, once -------------
  //
  // The same rule as ADR 35 above, generalised from comments to answers, so these
  // checks are deliberately shaped like the ones they sit under: the same two-board
  // thread for the cross-board case, and the same exported `buildPacketWithUndelivered`
  // seam for the deferred-commit half, which no loopback request flushes slowly enough
  // to race honestly.
  //
  // What is NOT shared is the trigger. A comment goes undelivered when its round returned
  // no packet at all; a round's ANSWERS go undelivered when the packet that did leave
  // could not have carried them, because at the moment it left the round had not been
  // submitted. That is the timeout shape, and it is the one every fixture below builds:
  // let round 1's wall clock fire, then submit it anyway (ADR 50 leaves a lapsed round
  // `open`, so the submit lands and is persisted where nothing can ever hand it back).

  /** `lapse` lets one round's wait die on the wall clock and hands back its packet.
   * `CLAUDE_BOARD_TIMEOUT_MS` is read per call (`waitTimeoutMs`, src/server.mjs), so the
   * override applies to this one wait and is restored either way -- a leaked 250ms cap
   * would silently turn every later blocking check in this file into a timeout. */
  async function lapse(boardId, round = 1) {
    const previous = process.env.CLAUDE_BOARD_TIMEOUT_MS;
    process.env.CLAUDE_BOARD_TIMEOUT_MS = '250';
    try {
      return await (await fetch(`${base}/api/board/${boardId}/wait?round=${round}`)).json();
    } finally {
      if (previous === undefined) delete process.env.CLAUDE_BOARD_TIMEOUT_MS;
      else process.env.CLAUDE_BOARD_TIMEOUT_MS = previous;
    }
  }

  /** `askRound` posts a round carrying exactly one question and hands back the board id,
   * the thread and the question block's own id -- which is only knowable by reading the
   * board back, since the daemon mints it. `into` names an existing board (a further
   * round on it) or a thread (a second board in it); omitted, it opens a fresh thread. */
  async function askRound(prompt, into = {}) {
    const posted = await (await fetch(`${base}/api/board`, {
      method: 'POST',
      headers: writeHeaders(SECRET),
      body: JSON.stringify({
        title: prompt,
        ...into,
        blocks: [{ kind: 'question', prompt, widget: 'single', options: [{ label: 'Yes' }, { label: 'No' }] }],
      }),
    })).json();
    const stored = readBoard(posted.boardId, home);
    const qid = stored.blocks.filter(b => b.kind === 'question' && b.round === posted.round).map(b => b.id)[0];
    return { ...posted, qid };
  }

  /** `answer` submits one round, as the page's Send button does. */
  function answer(boardId, round, qid, choice, note = '') {
    return fetch(`${base}/api/board/${boardId}/submit`, {
      method: 'POST',
      headers: writeHeaders(SECRET),
      body: JSON.stringify({ round, action: 'send', answers: [{ id: qid, status: 'answered', choice, note }], comments: [] }),
    });
  }

  /** `askAndAnswer` waits on a round and answers it -- the ordinary shape every packet
   * below arrives through. The wait has to be in flight before the submit lands, or
   * `waitForRound` returns on its first poll and proves nothing about a blocked call. */
  async function askAndAnswer(boardId, round, qid, choice, note = '') {
    const waiting = fetch(`${base}/api/board/${boardId}/wait?round=${round}`).then(r => r.json());
    await sleep(150);
    const submitted = await answer(boardId, round, qid, choice, note);
    assert.equal(submitted.status, 200, `setup: round ${round} must be submittable`);
    return waiting;
  }

  // --- ADR 114: a round nobody sent takes a Send however its wait ended -------------
  //
  // Two ways a wait ends without an answer -- the clock (Lapsed, ADR 50: the round
  // stays `open`) and a boundary declaration (Abandoned, ADR 69) -- and only the first
  // used to store what the reviewer typed afterwards. The second refused it with a 409
  // and rendered its widgets disabled, which is how nine typed answers were lost on
  // 2026-09-09. Both store it now, and the round becomes Submitted either way.

  await check('ADR 114 AC 4: a Send on a LAPSED round is stored and the round becomes Submitted', async () => {
    const r = await askRound('LAPSED_LATE_SEND_Q');
    assert.equal((await lapse(r.boardId)).status, 'timeout', 'setup: the wait has to actually die');
    // `lapse` above shortens the WAIT's own cap, not the round's 50-minute deadline, and
    // Lapsed is the deadline having passed: `closeLapsedAwaitedRounds` (src/badge.mjs)
    // runs on every readBoard and is what clears `awaited`. Moved on disk rather than
    // waited out, the same way the follow-up-after-the-cap check above does it.
    const boardFile = path.join(home, 'boards', `${r.boardId}.json`);
    const raw = JSON.parse(readFileSync(boardFile, 'utf8'));
    raw.rounds[0].awaitDeadline = new Date(Date.now() - 1000).toISOString();
    writeFileSync(boardFile, JSON.stringify(raw, null, 2));
    const lapsed = readBoard(r.boardId, home).rounds[0];
    assert.equal(lapsed.status, 'open', 'setup: a lapsed round stays `open` (ADR 50) -- that is what Lapsed IS');
    assert.equal(lapsed.awaited, false, 'setup: ...with nobody waiting on it any more');

    assert.equal((await answer(r.boardId, 1, r.qid, 'Yes', 'typed 39 minutes late')).status, 200,
      'the Send lands: nothing about a dead wait stops the answer being recorded');
    const stored = readBoard(r.boardId, home);
    assert.equal(stored.rounds[0].status, 'sent', 'and the round becomes Submitted, like any other answered round');
    assert.equal(stored.answers[r.qid].choice, 'Yes');
    assert.equal(stored.answers[r.qid].note, 'typed 39 minutes late');
  });

  await check('ADR 114 AC 5: a Send on an ABANDONED round is stored, the page it reloads onto keeps its live widgets, and the late answer is owed to the thread\'s next packet', async () => {
    const r = await askRound('ABANDONED_LATE_SEND_Q');
    // The real shape, and the half of AC 5 that ADR 69 still owns: an agent is BLOCKED on
    // this round when the boundary is declared, and is released at once rather than left
    // polling to the wall clock. It matters to the drain too -- that released packet is
    // what mints this board's delivery ledger, so the late answer below is genuinely
    // undelivered rather than a legacy board's adoption.
    const abort = new AbortController();
    const waiting = fetch(`${base}/api/board/${r.boardId}/wait?round=1`, { signal: abort.signal }).then(res => res.json());
    await sleep(150);
    await fetch(`${base}/api/board/${r.boardId}/abandon`, { method: 'POST', headers: writeHeaders(SECRET) });
    const released = await waiting;
    abort.abort();
    assert.equal(released.status, 'abandoned', 'the blocked ask is released at once, told what happened (ADR 69)');
    assert.equal(readBoard(r.boardId, home).rounds[0].status, 'abandoned', 'setup: the conversation declared a boundary');

    // The server-side half of "the widgets render live". A reload is a fresh render
    // from the stored board (and `pages/<id>.html` is written from the same call), so a
    // `disabled` in these bytes is a reviewer who cannot answer the question their tab
    // is still showing. (Ablation: ask `status !== 'open'` in renderRoundSection's
    // `historical` and every assertion below flips.)
    const page = await (await fetch(`${base}/b/${r.boardId}`)).text();
    assert.match(page, /<section class="round round-open/, 'the round section stays live, not history');
    assert.ok(!/class="card-choice[^>]*disabled/.test(page), 'no widget of an unsent round may render disabled');
    assert.ok(page.includes('<button type="button" class="btn-send" id="send-btn">Send</button>'),
      'and the send bar is painted live -- a first paint that greys Send out is one the reviewer believes');

    // Read out of the ATTRIBUTE, never `page.includes(TITLE)`: every one of these
    // strings is also spliced into the client script this page carries, so an
    // includes() here is true whatever the pill actually says (QUIRKS.md, "a rendered
    // page contains every comment's text twice").
    const meta = page.match(/<span class="round-meta" id="round-meta" title="([^"]*)">([^<]*)</);
    assert.ok(meta, 'setup: the header pill is on every board');
    assert.equal(meta[2], 'open', 'the word beside the live Send says it works (ADR 156)');
    assert.equal(meta[1], ROUND_OPEN_UNAWAITED_TITLE,
      'the hover text is the one place the promise lives: answers sent here are saved and reach the next agent that reads the board');
    assert.notEqual(meta[1], PILL_READONLY_TITLE, 'never "commenting is off" above a live Send button');

    assert.equal((await answer(r.boardId, 1, r.qid, 'No', 'typed after the boundary')).status, 200,
      'the Send lands: abandoning ends the conversation, not the answer');
    const stored = readBoard(r.boardId, home);
    assert.equal(stored.rounds[0].status, 'sent', 'and the round becomes Submitted');
    assert.equal(stored.answers[r.qid].note, 'typed after the boundary');
    assert.match(stored.rounds[0].abandonedAt, /^\d{4}-\d\d-\d\dT/, 'without rewriting how the wait ended');
    assert.deepEqual(stored[ANSWERS_DELIVERED], [],
      'nothing has carried it: the abandoned packet left before the answer existed, and marked nothing on its way');

    // AC 9 for this shape, and the reason the mark matters: `sent` and unmarked is
    // exactly what `drainUndeliveredAnswers` owes, so the thread's next packet carries
    // it once -- an abandoned-then-sent round is not a special case to the drain.
    const carrier = await askRound('ABANDONED_CARRIER_Q', { thread: r.thread });
    assert.notEqual(carrier.boardId, r.boardId, 'setup: a boundary means the next round is a new board');
    assert.equal(carrier.thread, r.thread, 'setup: ...on the same thread, or the drain has no reason to look at it');
    const packet = await askAndAnswer(carrier.boardId, 1, carrier.qid, 'Yes');
    assert.equal(packet.answers.filter(a => a.note === 'typed after the boundary').length, 1,
      'the late answer rides the next packet the thread returns');
    assert.deepEqual(readBoard(r.boardId, home)[ANSWERS_DELIVERED], [1], 'and is marked delivered once it has');
  });

  await check('ADR 107 AC 1/2: a round whose wait died and which was then submitted late rides the next packet the thread returns, naming its own round -- and rides it exactly once', async () => {
    const r1 = await askRound('LATE_SUBMIT_Q1');
    const timedOut = await lapse(r1.boardId);
    assert.equal(timedOut.status, 'timeout', 'setup: round 1 must actually lapse');
    assert.equal(timedOut.answers[0].status, 'unanswered',
      'and its packet claims an explicit no-response -- the claim the late submit is about to falsify');
    assert.ok(!(readBoard(r1.boardId, home)[ANSWERS_DELIVERED] || []).includes(1),
      'nothing is marked delivered by that packet: at the instant it left, the round was still open and had no answers to carry');

    // ADR 50 leaves a lapsed round `open`, so this lands -- and lands nowhere any packet
    // could ever reach it from, which is the whole defect.
    assert.equal((await answer(r1.boardId, 1, r1.qid, 'No', 'answered 39 minutes late')).status, 200);
    assert.equal(readBoard(r1.boardId, home).answers[r1.qid].choice, 'No', 'setup: the late answer really is on the board');
    assert.deepEqual(readBoard(r1.boardId, home)[ANSWERS_DELIVERED], [], 'and still nothing has carried it');

    const r2 = await askRound('SECOND_ROUND_Q', { boardId: r1.boardId });
    assert.equal(r2.round, 2);
    const packet2 = await askAndAnswer(r1.boardId, 2, r2.qid, 'Yes');

    assert.equal(packet2.answers.length, 2, 'round 2\'s packet carries its own answer plus the one round 1 was owed');
    assert.equal(packet2.answers[0].round, 2, 'the packet\'s own round comes first -- owed entries are appended, never spliced in');
    const owed = packet2.answers[1];
    assert.equal(owed.round, 1, 'the owed entry names the round that owes it, not the round in hand');
    assert.equal(owed.id, r1.qid);
    assert.equal(owed.prompt, 'LATE_SUBMIT_Q1');
    assert.equal(owed.status, 'answered');
    assert.equal(owed.choice, 'No');
    assert.equal(owed.note, 'answered 39 minutes late');
    assert.deepEqual(readBoard(r1.boardId, home)[ANSWERS_DELIVERED], [1, 2], 'both rounds are marked once that packet has left');

    // Once, ever. A third round on the same thread must carry its own answer and nothing
    // else -- the ablation is `delivered.has(r.n)` removed from the drain, which turns
    // every later packet into a growing replay of the whole thread.
    const r3 = await askRound('THIRD_ROUND_Q', { boardId: r1.boardId });
    const packet3 = await askAndAnswer(r1.boardId, 3, r3.qid, 'Yes');
    assert.deepEqual(packet3.answers.map(a => a.round), [3], 'an already-delivered round must not come back a second time');
  });

  await check('ADR 107 AC 3: the delivered mark stays unpersisted until commit -- deferred, not eager, provable without winning a socket race -- and no other packet carries the round meanwhile', async () => {
    // Byte-for-byte the argument the ADR 35 deferred-commit check above makes, and driven
    // at the same exported seam for the same reason: a loopback response flushes far too
    // fast to land an assertion inside the window where the packet is computed and the
    // response has not gone anywhere. Marking eagerly here does not merely re-deliver, it
    // LOSES the answers -- the round can never hand out a packet again.
    const r1 = await askRound('DEFERRED_ANSWER_Q');
    assert.equal((await lapse(r1.boardId)).status, 'timeout');
    assert.equal((await answer(r1.boardId, 1, r1.qid, 'Yes', 'DEFERRED_ANSWER_NOTE')).status, 200);

    const r2 = await askRound('DEFERRED_COLLECTOR_Q', { thread: r1.thread });
    assert.notEqual(r2.boardId, r1.boardId, 'this check is only proving something if the collecting round is its own board');
    const collector = readBoard(r2.boardId, home);

    const first = buildPacketWithUndelivered(collector, 1, 'http://test.invalid/', home);
    assert.equal(first.packet.answers.filter(a => a.note === 'DEFERRED_ANSWER_NOTE').length, 1, 'the packet must carry the owed answer');
    assert.deepEqual(readBoard(r1.boardId, home)[ANSWERS_DELIVERED], [],
      'building the packet must not itself persist the mark -- the response has not gone anywhere yet');

    // While that response is still on the wire, round 1 is its: another packet built on
    // the thread meanwhile leaves it alone and marks nothing for it.
    const during = buildPacketWithUndelivered(collector, 1, 'http://test.invalid/', home);
    assert.equal(during.packet.answers.filter(a => a.note === 'DEFERRED_ANSWER_NOTE').length, 0,
      'a second packet while the first is on the wire must leave the round to it');
    during.commit();
    assert.deepEqual(readBoard(r1.boardId, home)[ANSWERS_DELIVERED], [], 'and must not mark a round it did not carry');

    // The response never reaches the client: its socket closes before `finish`, so
    // `release` runs and `commit` never does. A second, independent build -- a later
    // wait -- must still find the answers.
    first.release();
    const second = buildPacketWithUndelivered(collector, 1, 'http://test.invalid/', home);
    assert.equal(second.packet.answers.filter(a => a.note === 'DEFERRED_ANSWER_NOTE').length, 1,
      'an uncommitted drain must not have consumed the answers -- they are still there for the next attempt');
    assert.deepEqual(readBoard(r1.boardId, home)[ANSWERS_DELIVERED], [], 'still nothing on disk -- the packets that carried it made no commit');

    second.commit();
    assert.deepEqual(readBoard(r1.boardId, home)[ANSWERS_DELIVERED], [1], 'commit is what persists the mark, and only commit');

    const third = buildPacketWithUndelivered(collector, 1, 'http://test.invalid/', home);
    assert.equal(third.packet.answers.filter(a => a.note === 'DEFERRED_ANSWER_NOTE').length, 0, 'once committed, the answers are gone from future packets');
  });

  await check('ADR 107 AC 6: owed answers ride across boards of the same thread, resolved against their own board', async () => {
    // A thread's rounds span boards (`ask` opens a new one whenever the reviewer has
    // closed the last), so the owing round and the collecting round routinely live on
    // different documents -- and a question id is per-BOARD, so `q1` on one is a
    // different question from `q1` on the other. Resolving against the wrong board would
    // hand the agent the collecting board's own prompt with the other board's answer
    // attached, which reads as a plausible answer to a question nobody asked.
    const owing = await askRound('CROSS_BOARD_OWING_Q');
    assert.equal((await lapse(owing.boardId)).status, 'timeout');
    assert.equal((await answer(owing.boardId, 1, owing.qid, 'No', 'left on the first board')).status, 200);

    const collecting = await askRound('CROSS_BOARD_COLLECTING_Q', { thread: owing.thread });
    assert.notEqual(collecting.boardId, owing.boardId, 'setup: the two rounds must be on different boards');
    assert.equal(collecting.qid, owing.qid, 'setup: and their question ids must COLLIDE, or own-board resolution is not being tested');

    const packet = await askAndAnswer(collecting.boardId, 1, collecting.qid, 'Yes');
    assert.equal(packet.answers.length, 2);
    assert.equal(packet.answers[0].prompt, 'CROSS_BOARD_COLLECTING_Q', 'the packet\'s own round is this board\'s question');
    assert.equal(packet.answers[1].prompt, 'CROSS_BOARD_OWING_Q', 'and the owed entry is the OTHER board\'s question, resolved there');
    assert.equal(packet.answers[1].note, 'left on the first board');
    assert.deepEqual(readBoard(owing.boardId, home)[ANSWERS_DELIVERED], [1], 'the mark persists on the board the round actually lives on');

    // And it never crosses into a thread it does not belong to: a board in a DIFFERENT
    // thread must not see it, which is the same containment the undelivered-comment
    // checks below assert for comments.
    const stranger = await askRound('DIFFERENT_THREAD_Q');
    const strangerPacket = await askAndAnswer(stranger.boardId, 1, stranger.qid, 'Yes');
    assert.deepEqual(strangerPacket.answers.map(a => a.prompt), ['DIFFERENT_THREAD_Q'], 'another thread\'s packet must carry nothing of this one');
  });

  await check('ADR 107 AC 4: owed answers ride whatever packet comes next -- a timeout packet and an abandoned one included', async () => {
    // `buildPacketWithUndelivered` is the single seam every `/wait` leaves through, so
    // this is really a check that no branch of `handleWait` grew its own packet builder.
    // It matters most on exactly these two: a `timeout` packet is documented as carrying
    // "an explicit no-response", and an `abandoned` round never reopens -- so a packet
    // that dropped what it was owed on either branch would drop it permanently.
    const owing = await askRound('RIDES_A_TIMEOUT_Q');
    assert.equal((await lapse(owing.boardId)).status, 'timeout');
    assert.equal((await answer(owing.boardId, 1, owing.qid, 'Yes', 'owed to whatever comes next')).status, 200);

    const nextRound = await askRound('TIMEOUT_CARRIER_Q', { boardId: owing.boardId });
    const timeoutPacket = await lapse(owing.boardId, nextRound.round);
    assert.equal(timeoutPacket.status, 'timeout');
    assert.equal(timeoutPacket.answers.filter(a => a.round === 1).length, 1, 'a timeout packet carries what the thread is owed as readily as any other');
    assert.equal(timeoutPacket.answers.find(a => a.round === 1).note, 'owed to whatever comes next');

    // Now the abandoned branch, with a second owing round: the one above has been
    // delivered, so it is no longer a candidate for anything.
    assert.equal((await answer(owing.boardId, nextRound.round, nextRound.qid, 'No', 'owed on the abandon path')).status, 200);
    assert.ok(!(readBoard(owing.boardId, home)[ANSWERS_DELIVERED] || []).includes(nextRound.round),
      'setup: the second round lapsed and was submitted late too, so nothing has carried it');

    const carrier = await askRound('ABANDON_CARRIER_Q', { thread: owing.thread });
    const abandonedPacket = fetch(`${base}/api/board/${carrier.boardId}/wait?round=1`).then(r => r.json());
    await sleep(150);
    await fetch(`${base}/api/board/${carrier.boardId}/abandon`, { method: 'POST', headers: writeHeaders(SECRET) });
    const packet = await abandonedPacket;
    assert.equal(packet.status, 'abandoned');
    assert.equal(packet.answers.filter(a => a.note === 'owed on the abandon path').length, 1,
      'an abandoned round is the last packet this caller will ever get, so it carries what it is owed too');
  });

  await check('ADR 107: the delivery ledger is daemon-only -- it never reaches a client, and the archive on disk stays a full render of the stored JSON', async () => {
    // The reason the mark is a board-level ledger rather than a flag on each round.
    // `renderBoardPage` spreads `board.rounds` into `<script id="board-data">` verbatim,
    // and `commit` runs on a response's `finish` with no re-render beside it -- so a
    // per-round flag would leave `pages/<id>.html` short of what a fresh render of the
    // stored JSON gives, breaking the invariant that the archive equals a full render
    // (ADR 164), which is what makes an archived board open from Finder with no daemon. Same argument and same treatment as the check `STRANDED_BANNER` gets in
    // test/check-stranded.mjs, made here because this field is spent on every wait.
    const r1 = await askRound('LEDGER_IS_DAEMON_ONLY_Q');
    await askAndAnswer(r1.boardId, 1, r1.qid, 'Yes');
    assert.deepEqual(readBoard(r1.boardId, home)[ANSWERS_DELIVERED], [1], 'the ledger really is on the stored board');

    const served = await (await fetch(`${base}/b/${r1.boardId}`)).text();
    const onDisk = readFileSync(path.join(home, 'pages', `${r1.boardId}.html`), 'utf8');
    assert.equal(onDisk, renderBoardPage(readBoard(r1.boardId, home)),
      'the pages/ file must be a full render of the stored JSON, after a wait has spent its marks -- the ledger is stripped, not merely absent from one of them');
    assert.equal(served, renderBoardPage(holdRoundsOffScreen(readBoard(r1.boardId, home))), 'and the served page that render with the rounds off screen held');
    assert.ok(!served.includes(ANSWERS_DELIVERED), 'and the field name appears nowhere in the markup');
  });

  await check('ADR 107: a board written before the ledger existed adopts its already-sent rounds rather than paying its whole history out at once', async () => {
    // The migration, and the only reason "no ledger" and "an empty ledger" are different
    // facts. Stand in for a board archived by an earlier daemon by deleting the field
    // from one this daemon has already finished with -- which is exactly what such a
    // board looks like on disk, since nothing else writes it.
    const legacy = await askRound('LEGACY_ROUND_1_Q');
    await askAndAnswer(legacy.boardId, 1, legacy.qid, 'Yes', 'answered before the rule existed');
    const stripped = readBoard(legacy.boardId, home);
    delete stripped[ANSWERS_DELIVERED];
    writeBoard(stripped, home);
    assert.equal(readBoard(legacy.boardId, home)[ANSWERS_DELIVERED], undefined, 'setup: the board carries no ledger at all');

    const r2 = await askRound('LEGACY_ROUND_2_Q', { boardId: legacy.boardId });
    const packet = await askAndAnswer(legacy.boardId, 2, r2.qid, 'No');
    assert.deepEqual(packet.answers.map(a => a.round), [2],
      'a legacy board\'s settled history must not be handed back on the first wait after an upgrade -- that is the "round 6 redelivers rounds 1-5" damage this rule exists beside, not a case of it');
    assert.deepEqual(readBoard(legacy.boardId, home)[ANSWERS_DELIVERED], [1, 2],
      'it is adopted instead, and the ledger is written, so the board joins the rule from here on');

    // And the adoption is a one-time amnesty, not a permanent exemption: a round that
    // lapses and is submitted late AFTER the ledger exists rides normally.
    const r3 = await askRound('LEGACY_ROUND_3_Q', { boardId: legacy.boardId });
    assert.equal((await lapse(legacy.boardId, 3)).status, 'timeout');
    assert.equal((await answer(legacy.boardId, 3, r3.qid, 'Yes', 'late, after adoption')).status, 200);
    const r4 = await askRound('LEGACY_ROUND_4_Q', { boardId: legacy.boardId });
    const packet4 = await askAndAnswer(legacy.boardId, 4, r4.qid, 'Yes');
    assert.deepEqual(packet4.answers.map(a => a.round), [4, 3], 'the round that lapsed after adoption is owed exactly as any other is');
  });

  await check('L5: store directories are 0700 and store files 0600', async () => {
    // The store holds every question, answer, note and snapshotted source file from
    // every project, indefinitely; it must not rely on its parent directory's mode.
    // (Ablation: dropping the mode options gives 0755/0644 under the usual umask.)
    const mode = p => statSync(p).mode & 0o777;
    assert.equal(mode(path.join(home, 'boards')), 0o700);
    assert.equal(mode(path.join(home, 'pages')), 0o700);
    assert.equal(mode(path.join(home, 'boards', `${boardId}.json`)), 0o600);
    assert.equal(mode(path.join(home, 'pages', `${boardId}.html`)), 0o600);
  });

  // --- AC 8/9: a content-only post drains what the thread is owed, but only when
  //     the caller says it will not wait ------------------------------------------
  //
  // The habit agents actually developed after ADR 107 was a "collecting round": post
  // something with no question, hoping the answers sent after the last round's wait died
  // come back with it. They never did -- a content-only post returns a `posted` packet
  // and only a `/wait` ever drained anything -- so four empty collecting rounds in a row
  // delivered nothing while the answers sat on disk.
  //
  // The opt-in field is the whole safety argument, and these checks are shaped around
  // it. The daemon cannot tell from the blocks alone whether anyone is about to block on
  // the round (the two sides can disagree; see `awaited` on the post response), and
  // marking answers delivered on a response that did not carry them destroys them. So
  // the caller declares it, an old shim never does, and a shim that will wait leaves the
  // drain to that wait exactly as today.
  //
  // These reuse the `askRound`/`lapse`/`answer`/`askAndAnswer` helpers from the ADR 107
  // block above: the fixture is the same one -- a round whose wait died and which was
  // then submitted anyway -- because that is still the state that owes an answer.

  /** A content-only round posted into an existing board, exactly as the shim posts one.
   * `noWait` is omitted entirely unless given, which is what an old shim's post looks
   * like on the wire. */
  async function postCollecting(boardId, { noWait } = {}) {
    return (await fetch(`${base}/api/board`, {
      method: 'POST',
      headers: writeHeaders(SECRET),
      body: JSON.stringify({
        boardId,
        title: 'Collecting round',
        blocks: [{ kind: 'markdown', text: 'progress note, nothing to answer' }],
        ...(noWait === undefined ? {} : { noWait }),
      }),
    })).json();
  }

  await check('AC 8: a content-only post that says it will not wait carries the thread\'s owed answers, once', async () => {
    const r1 = await askRound('POSTED_DRAIN_Q');
    assert.equal((await lapse(r1.boardId)).status, 'timeout', 'setup: round 1\'s wait must die');
    assert.equal((await answer(r1.boardId, 1, r1.qid, 'No', 'POSTED_DRAIN_NOTE')).status, 200);
    assert.deepEqual(readBoard(r1.boardId, home)[ANSWERS_DELIVERED], [], 'setup: nothing has carried that answer');

    const posted = await postCollecting(r1.boardId, { noWait: true });
    assert.equal(posted.round, 2, 'setup: a sent round cannot be amended, so this is a new round');
    assert.equal(posted.answers.length, 1, 'the posted response is this thread\'s next packet, and it carries what it is owed');
    assert.equal(posted.answers[0].round, 1, 'the owed entry names the round that owes it, not the round just posted');
    assert.equal(posted.answers[0].note, 'POSTED_DRAIN_NOTE');
    assert.equal(posted.answers[0].choice, 'No');
    assert.deepEqual(readBoard(r1.boardId, home)[ANSWERS_DELIVERED], [1], 'and that response leaving is what marks it');

    // Once, ever -- the same guarantee a wait's packet has.
    const again = await postCollecting(r1.boardId, { noWait: true });
    assert.deepEqual(again.answers, [], 'a second collecting round carries nothing: an answer is delivered once');
  });

  await check('AC 8: a post that does not carry the field drains nothing and marks nothing -- an old shim cannot burn an answer', async () => {
    // The upgrade window this exists for: the daemon restarts on install, every Claude
    // Code session started before it keeps running the one-tool shim, and that shim goes
    // on posting collecting rounds. It must get exactly what it always got.
    const r1 = await askRound('OLD_SHIM_Q');
    assert.equal((await lapse(r1.boardId)).status, 'timeout');
    assert.equal((await answer(r1.boardId, 1, r1.qid, 'Yes', 'OLD_SHIM_NOTE')).status, 200);

    const old = await postCollecting(r1.boardId);
    assert.equal(old.answers, undefined, 'no opt-in, no packet fields: the response is byte-for-byte the one this caller has always had');
    assert.equal(old.comments, undefined);
    assert.deepEqual(readBoard(r1.boardId, home)[ANSWERS_DELIVERED], [], 'and nothing is marked delivered');

    // Nor does anything that merely looks like the field. `true` is the opt-in; the
    // string "true" is a caller that does not speak this protocol.
    const stringy = await postCollecting(r1.boardId, { noWait: 'true' });
    assert.equal(stringy.answers, undefined, 'a non-boolean is not an opt-in');
    assert.deepEqual(readBoard(r1.boardId, home)[ANSWERS_DELIVERED], []);

    // And the answer is still there, undiminished, for the first caller that does opt in.
    const upgraded = await postCollecting(r1.boardId, { noWait: true });
    assert.equal(upgraded.answers.filter(a => a.note === 'OLD_SHIM_NOTE').length, 1,
      'nothing was spent by the posts that carried nothing');
  });

  await check('AC 8: the posted packet carries every undelivered comment, the amended round\'s own included', async () => {
    // A round that is still open AND asks something is AMENDED by a later post rather
    // than followed by one. The drain's ordinary rule leaves the target round's own
    // comments out of what it hands back -- `buildPacket` has already put them in that
    // packet -- while still MARKING them. There is no `buildPacket` on this path, so
    // keeping that exclusion would mark them delivered off a response that never carried
    // them: a silent, permanent loss of the one thing ADR 35 exists to protect.
    //
    // The comment is spliced onto the open round by hand because the product cannot
    // currently reach that state (every submit closes its round, so a round with a
    // comment is a round that is no longer amendable). This is a check of the guard, and
    // the guard is what stops the loss arriving with the first path that CAN.
    const r1 = await askRound('AMENDED_OWN_Q');
    const seeded = readBoard(r1.boardId, home);
    seeded.comments.push({
      n: 1,
      blockId: seeded.blocks.find(b => b.round === 1).id,
      anchor: { kind: 'block' },
      text: 'AMENDED_ROUND_OWN',
      createdAt: new Date().toISOString(),
      round: 1,
    });
    writeBoard(seeded, home);

    const posted = await postCollecting(r1.boardId, { noWait: true });
    assert.equal(posted.round, 1, 'setup: an open round that asks something is amended, not followed');
    assert.deepEqual(posted.comments.map(c => c.text), ['AMENDED_ROUND_OWN'],
      'the amended round\'s own undelivered comment must be IN the response, not merely marked by it');
    assert.equal(posted.comments[0].round, 1, 'and it names its round like every other entry');
    assert.equal(readBoard(r1.boardId, home).comments[0].delivered, true,
      'marked delivered because it was actually delivered');

    const again = await postCollecting(r1.boardId, { noWait: true });
    assert.deepEqual(again.comments, [], 'and once only');
  });

  await check('AC 8: a content-only post that MINTS a board in the thread drains that thread too', async () => {
    // The create path is the one that walks the whole store before the drain does -- it
    // has to, to bind the thread's project directory and to mint a thread id nothing else
    // holds -- and the walk it takes describes the store BEFORE this board is in it. The
    // drain then works off that same walk rather than paying for a second one, so the
    // board it is draining for is a board the list has never heard of: it has to be put
    // back in, or a create in an existing thread reads as a thread one board short and
    // hands back nothing while the answer sits on disk.
    const r1 = await askRound('CREATED_DRAIN_Q');
    assert.equal((await lapse(r1.boardId)).status, 'timeout', 'setup: round 1\'s wait must die');
    assert.equal((await answer(r1.boardId, 1, r1.qid, 'Yes', 'CREATED_DRAIN_NOTE')).status, 200);
    assert.deepEqual(readBoard(r1.boardId, home)[ANSWERS_DELIVERED], [], 'setup: nothing has carried that answer');

    const created = await (await fetch(`${base}/api/board`, {
      method: 'POST',
      headers: writeHeaders(SECRET),
      body: JSON.stringify({
        title: 'Collecting board',
        thread: r1.thread,
        blocks: [{ kind: 'markdown', text: 'a second board in the same conversation' }],
        noWait: true,
      }),
    })).json();
    assert.notEqual(created.boardId, r1.boardId, 'setup: this must be a new board, not another round on the old one');
    assert.equal(created.thread, r1.thread, 'setup: and it must have joined the same thread');

    assert.equal(created.answers.filter(a => a.note === 'CREATED_DRAIN_NOTE').length, 1,
      'the owed answer rides the packet of the board that just joined the thread');
    assert.equal(created.answers[0].round, 1, 'and names the round that owes it, on the board that owes it');
    assert.deepEqual(readBoard(r1.boardId, home)[ANSWERS_DELIVERED], [1], 'and that response leaving is what marks it');
  });

  await check('AC 9: read is not a packet -- what it returned still rides the next ask packet, and ask packets keep today\'s rule', async () => {
    // The cost ADR 115 accepts, asserted rather than assumed: `read` marks nothing, so
    // the same answer can legitimately arrive twice -- once because someone read the
    // board, once on the next packet the thread returns. The entries' own `round` is
    // what tells them apart, and the alternative (a consuming read) is what would let a
    // stray read burn an answer nobody saw.
    const r1 = await askRound('READ_THEN_RIDE_Q');
    assert.equal((await lapse(r1.boardId)).status, 'timeout');
    assert.equal((await answer(r1.boardId, 1, r1.qid, 'No', 'READ_THEN_RIDE_NOTE')).status, 200);

    const readUrl = `${base}/api/board/${r1.boardId}/read`;
    const first = await (await fetch(readUrl)).json();
    assert.equal(first.answers.filter(a => a.note === 'READ_THEN_RIDE_NOTE').length, 1, 'the read returns the late answer');
    assert.deepEqual(readBoard(r1.boardId, home)[ANSWERS_DELIVERED], [], 'and marks nothing at all');
    const second = await (await fetch(readUrl)).json();
    assert.deepEqual(second.answers, first.answers, 'a second read returns the same thing: it is a read');

    // ...and the packet rule is untouched by either read.
    const r2 = await askRound('READ_THEN_RIDE_CARRIER_Q', { boardId: r1.boardId });
    const packet = await askAndAnswer(r1.boardId, r2.round, r2.qid, 'Yes');
    assert.equal(packet.answers.filter(a => a.note === 'READ_THEN_RIDE_NOTE').length, 1,
      'an answer a read returned rides the next ask packet all the same');
    assert.deepEqual(readBoard(r1.boardId, home)[ANSWERS_DELIVERED], [1, r2.round]);

    const r3 = await askRound('READ_THEN_RIDE_THIRD_Q', { boardId: r1.boardId });
    const third = await askAndAnswer(r1.boardId, r3.round, r3.qid, 'Yes');
    assert.deepEqual(third.answers.map(a => a.round), [r3.round],
      'and once a packet HAS carried it, no later packet does: that rule is unchanged');
  });

  // --- ADR 145: the reviewer's activity restarts a moving round's wait ---------------
  //
  // A shim that follows the round's stored deadline declares it on the post
  // (`movingDeadline: true`); the page then reports each pick, note or comment on
  // `POST /api/board/:id/activity`, and the deadline moves to now plus the wait. A round
  // posted without the field is an old shim's, which gives up at its own fixed cap, so
  // nothing moves it.

  /** The page's own write: same-origin, the session cookie, no secret. */
  const PAGE_WRITE = { 'content-type': 'application/json', origin: `http://127.0.0.1:${port}`, 'sec-fetch-site': 'same-origin', cookie: sessionCookieHeader(SECRET) };
  const reportActivity = (boardId, round, headers = PAGE_WRITE) =>
    rawRequest(port, 'POST', `/api/board/${boardId}/activity`, { headers, body: JSON.stringify({ round }) });

  const MINUTE_MS = 60 * 1000;
  const FULL_WAIT_MS = 50 * MINUTE_MS;

  /** Rewrites round 1's stored deadline to `leftMs` from now, as if that much of the wait
   * were left, and answers it: a restart moves only a deadline it gains a minute on. */
  function setDeadlineLeft(boardId, leftMs) {
    const file = path.join(home, 'boards', `${boardId}.json`);
    const raw = JSON.parse(readFileSync(file, 'utf8'));
    raw.rounds[0].awaitDeadline = new Date(Date.now() + leftMs).toISOString();
    writeFileSync(file, JSON.stringify(raw, null, 2));
    return raw.rounds[0].awaitDeadline;
  }

  /** The daemon-wide stream the index holds, collecting every `name` event's data. */
  function openIndexStream(name) {
    const events = [];
    let pending = '';
    const req = http.request({ host: '127.0.0.1', port, method: 'GET', path: '/api/events', headers: { host: `127.0.0.1:${port}`, [SECRET_HEADER]: SECRET } }, res => {
      res.setEncoding('utf8');
      res.on('data', chunk => {
        pending += chunk;
        const frames = pending.split('\n\n');
        pending = frames.pop();
        for (const frame of frames) {
          const event = /^event: (.+)$/m.exec(frame);
          const data = /^data: (.*)$/m.exec(frame);
          if (event && event[1] === name && data) events.push(JSON.parse(data[1]));
        }
      });
    });
    req.on('error', () => {});
    req.end();
    return { events, close: () => req.destroy() };
  }

  await check('ADR 145: a report on a moving round moves its stored deadline to now plus the wait, tells the board\'s tabs and the index streams, and /wait ends at the moved deadline, not the first', async () => {
    await withEnv({ CLAUDE_BOARD_TIMEOUT_MS: '1200' }, async () => {
      const r = await askRound('MOVING_DEADLINE_Q', { movingDeadline: true });
      const minted = readBoard(r.boardId, home).rounds[0];
      assert.equal(minted.movingDeadline, true, 'the post declared it, so the round stores it');
      assert.equal(r.awaitDeadline, minted.awaitDeadline, 'the post reports the stored deadline, which is what the shim waits to');
      const tab = await openSseClient(port, r.boardId, { secret: SECRET });
      const index = openIndexStream('deadline');
      const abort = new AbortController();
      const waiting = fetch(`${base}/api/board/${r.boardId}/wait?round=1`, { signal: abort.signal })
        .then(res => res.json()).then(packet => ({ packet, endedAt: Date.now() }));
      waiting.catch(() => {}); // aborted on a failing assertion below: that failure is the report
      try {
        await sleep(400);
        const sentAt = Date.now();
        const res = await reportActivity(r.boardId, 1);
        const answeredAt = Date.now();
        assert.equal(res.status, 200, res.body);
        const moved = JSON.parse(res.body);
        assert.equal(moved.round, 1);
        assert.equal(moved.moved, true);
        const at = Date.parse(moved.awaitDeadline);
        assert.ok(at >= sentAt + 1200 && at <= answeredAt + 1200, `the deadline is the moment of the report plus the wait: ${at - sentAt}ms past it`);
        assert.ok(at > Date.parse(minted.awaitDeadline), 'setup: moved past the minted deadline');
        assert.equal(readBoard(r.boardId, home).rounds[0].awaitDeadline, moved.awaitDeadline,
          'stored, not only answered: the stored deadline is the one /wait and the banner read');

        // The page is written with the board, so the archive and the served page agree.
        const served = await (await fetch(`${base}/b/${r.boardId}`)).text();
        assert.equal(served, readFileSync(path.join(home, 'pages', `${r.boardId}.html`), 'utf8'), 'the pages/ file carries the moved deadline');
        assert.equal(served, renderBoardPage(readBoard(r.boardId, home)), 'and a fresh render of the stored JSON reproduces it');

        const toTab = await waitForCount(() => tab.events.filter(e => e.event === 'deadline'), 1);
        assert.deepEqual(toTab[0].data, { round: 1, awaitDeadline: moved.awaitDeadline }, 'the board\'s stream names the round and its new deadline');
        const toIndex = await waitForCount(() => index.events, 1);
        assert.deepEqual(toIndex, [{ board: r.boardId, round: 1, awaitDeadline: moved.awaitDeadline }], 'the index stream names the board too');

        const { packet, endedAt } = await withTimeout(waiting, 5000, 'the wait on a moving round must still end');
        assert.equal(packet.status, 'timeout');
        assert.ok(endedAt >= at, `the wait ends at the moved deadline, not the minted one: ${at - endedAt}ms early`);
      } finally {
        abort.abort();
        tab.req.destroy();
        index.close();
      }
    });
  });

  await check('ADR 145: a report moves nothing on a round posted without movingDeadline, which keeps its stored shape, nor on a moving round whose wait has lapsed', async () => {
    const fixed = await askRound('FIXED_DEADLINE_Q');
    const fixedRound = readBoard(fixed.boardId, home).rounds[0];
    assert.equal('movingDeadline' in fixedRound, false, 'a round from a shim that waits on its own cap is stored exactly as before');
    // Far enough into the wait that a moving round's report would move it.
    fixedRound.awaitDeadline = setDeadlineLeft(fixed.boardId, 2 * MINUTE_MS);

    const lapsed = await askRound('LAPSED_MOVING_Q', { movingDeadline: true });
    const boardFile = path.join(home, 'boards', `${lapsed.boardId}.json`);
    const raw = JSON.parse(readFileSync(boardFile, 'utf8'));
    raw.rounds[0].awaitDeadline = new Date(Date.now() - 1000).toISOString();
    writeFileSync(boardFile, JSON.stringify(raw, null, 2));

    for (const { boardId, deadline } of [
      { boardId: fixed.boardId, deadline: fixedRound.awaitDeadline },
      { boardId: lapsed.boardId, deadline: raw.rounds[0].awaitDeadline },
    ]) {
      const res = await reportActivity(boardId, 1);
      assert.equal(res.status, 200, res.body);
      assert.deepEqual(JSON.parse(res.body), { round: 1, awaitDeadline: deadline, moved: false });
      assert.equal(readBoard(boardId, home).rounds[0].awaitDeadline, deadline, 'the stored deadline is untouched');
    }
  });

  await check('ADR 145: a wait the ceiling ends while the reviewer\'s activity holds the deadline past it answers timeout and leaves the round not awaited, so a later report moves nothing', async () => {
    // A wait far longer than the ceiling, so the moved deadline stands seconds past the
    // ceiling on any runner and the ceiling is what ends the wait. A minute's minimum move
    // scales to 500 ms on a 20 s wait, which a report a second in clears.
    await withEnv({ CLAUDE_BOARD_TIMEOUT_MS: '20000', CLAUDE_BOARD_WAIT_CEILING_MS: '3000', CLAUDE_BOARD_ACTIVITY_MIN_MS: '50' }, async () => {
      const r = await askRound('CEILING_Q', { movingDeadline: true });
      const enteredAt = Date.now();
      let endedAt = null;
      const abort = new AbortController();
      const waiting = fetch(`${base}/api/board/${r.boardId}/wait?round=1`, { signal: abort.signal })
        .then(res => res.json()).then(packet => { endedAt = Date.now(); return packet; });
      waiting.catch(() => {}); // aborted on a failing assertion below: that failure is the report
      try {
        await sleep(1000);
        const res = await reportActivity(r.boardId, 1);
        assert.equal(res.status, 200, res.body);
        const report = JSON.parse(res.body);
        assert.equal(report.moved, true, 'setup: the report lands inside the wait and moves the deadline');

        const packet = await withTimeout(waiting, 10000, 'the wait must end at the ceiling');
        assert.equal(packet.status, 'timeout');
        assert.ok(endedAt >= enteredAt + 3000, `not before the ceiling: ${endedAt - enteredAt}ms`);
        assert.ok(Date.parse(report.awaitDeadline) > endedAt,
          `setup: the ceiling, not the moved deadline, ended the wait (${Date.parse(report.awaitDeadline) - endedAt}ms ahead)`);

        const read = await (await fetch(`${base}/api/board/${r.boardId}/read`)).json();
        assert.equal(read.rounds[0].awaited, false, 'nobody waits on the round now: its page counts down nothing and the waiting count drops it');
        assert.ok(Date.parse(read.rounds[0].deadline) <= endedAt, 'its deadline is the moment the wait ended');
        const after = await reportActivity(r.boardId, 1);
        assert.equal(after.status, 200, after.body);
        assert.deepEqual(JSON.parse(after.body), { round: 1, awaitDeadline: read.rounds[0].deadline, moved: false });
      } finally {
        abort.abort();
      }
    });
  });

  await check('ADR 145: a second report on a round inside 5 s is a 429 naming how long until one is taken, and moves nothing; another board\'s report is its own', async () => {
    const r = await askRound('ACTIVITY_LIMIT_Q', { movingDeadline: true });
    setDeadlineLeft(r.boardId, 2 * MINUTE_MS);
    const first = JSON.parse((await reportActivity(r.boardId, 1)).body);
    assert.equal(first.moved, true, 'setup: the first report is taken');
    const second = await reportActivity(r.boardId, 1);
    assert.equal(second.status, 429, second.body);
    const { retryAfterMs } = JSON.parse(second.body);
    assert.ok(retryAfterMs > 4000 && retryAfterMs <= 5000, `retryAfterMs counts down the five seconds: ${retryAfterMs}`);
    assert.equal(readBoard(r.boardId, home).rounds[0].awaitDeadline, first.awaitDeadline, 'the refused report moved nothing');

    const other = await askRound('ACTIVITY_LIMIT_OTHER_Q', { movingDeadline: true });
    setDeadlineLeft(other.boardId, 2 * MINUTE_MS);
    const otherRes = await reportActivity(other.boardId, 1);
    assert.equal(otherRes.status, 200, otherRes.body);
    assert.equal(JSON.parse(otherRes.body).moved, true);
  });

  await check('ADR 145: a report that would move a moving round\'s deadline by under a minute answers moved: false and writes nothing; one that moves it by a minute or more moves it', async () => {
    for (const { leftMs, moves } of [
      { leftMs: FULL_WAIT_MS - 30 * 1000, moves: false },
      { leftMs: FULL_WAIT_MS - 90 * 1000, moves: true },
    ]) {
      const what = `${(FULL_WAIT_MS - leftMs) / 1000}s into the wait`;
      const r = await askRound(`ACTIVITY_MARGIN_${moves ? 'MOVES' : 'HOLDS'}_Q`, { movingDeadline: true });
      const deadline = setDeadlineLeft(r.boardId, leftMs);
      const boardFile = path.join(home, 'boards', `${r.boardId}.json`);
      const pageFile = path.join(home, 'pages', `${r.boardId}.html`);
      const before = { board: readFileSync(boardFile, 'utf8'), page: readFileSync(pageFile, 'utf8') };
      const sentAt = Date.now();
      const res = await reportActivity(r.boardId, 1);
      const answeredAt = Date.now();
      assert.equal(res.status, 200, res.body);
      const answer = JSON.parse(res.body);
      if (!moves) {
        assert.deepEqual(answer, { round: 1, awaitDeadline: deadline, moved: false }, what);
        assert.deepEqual({ board: readFileSync(boardFile, 'utf8'), page: readFileSync(pageFile, 'utf8') }, before,
          `${what}: neither the board nor its page is written`);
      } else {
        assert.equal(answer.moved, true, what);
        const at = Date.parse(answer.awaitDeadline);
        assert.ok(at >= sentAt + FULL_WAIT_MS && at <= answeredAt + FULL_WAIT_MS, `${what}: a full wait from the report`);
        assert.equal(readBoard(r.boardId, home).rounds[0].awaitDeadline, answer.awaitDeadline, `${what}: stored`);
      }
    }
  });

  await check('ADR 145: an amend of a moving round, or a retry of its post, restarts its wait from the re-ask; an amend of a fixed round keeps the deadline it was minted', async () => {
    const question = prompt => [{ kind: 'question', prompt, widget: 'single', options: [{ label: 'Yes' }, { label: 'No' }] }];
    for (const { what, prompt, first, reask, deduped, restarts } of [
      { what: 'an amend of a moving round', prompt: 'REASK_MOVING_Q', first: { movingDeadline: true },
        reask: { movingDeadline: true, title: 'Re-asked', blocks: question('REASK_MOVING_AMEND_Q') }, deduped: false, restarts: true },
      { what: 'a retry of a moving round\'s post', prompt: 'REASK_RETRY_Q', first: { movingDeadline: true, requestId: 'REASK_RETRY_REQ' },
        reask: { movingDeadline: true, requestId: 'REASK_RETRY_REQ', title: 'REASK_RETRY_Q', blocks: question('REASK_RETRY_Q') }, deduped: true, restarts: true },
      { what: 'an amend of a fixed round', prompt: 'REASK_FIXED_Q', first: {},
        reask: { title: 'Re-asked', blocks: question('REASK_FIXED_AMEND_Q') }, deduped: false, restarts: false },
    ]) {
      const asked = await askRound(prompt, first);
      // The session gave up two minutes before its deadline, and asks again.
      const deadline = setDeadlineLeft(asked.boardId, 2 * MINUTE_MS);
      const sentAt = Date.now();
      const res = await fetch(`${base}/api/board`, { method: 'POST', headers: writeHeaders(SECRET), body: JSON.stringify({ boardId: asked.boardId, ...reask }) });
      const answeredAt = Date.now();
      assert.equal(res.status, 200, what);
      const posted = await res.json();
      assert.equal(posted.round, 1, `${what}: the re-ask lands on round 1, not a new round`);
      assert.equal(posted.deduped === true, deduped, `${what}: setup, ${deduped ? 'answered from the first post' : 'amended'}`);
      const stored = readBoard(asked.boardId, home).rounds[0].awaitDeadline;
      if (!restarts) {
        assert.equal(stored, deadline, `${what}: the stored deadline is the one it had`);
        assert.equal(posted.awaitDeadline, deadline, `${what}: and the post answers it`);
        continue;
      }
      const at = Date.parse(stored);
      assert.ok(at >= sentAt + FULL_WAIT_MS && at <= answeredAt + FULL_WAIT_MS,
        `${what}: the stored deadline, the one the shim follows, is a full wait from the re-ask: ${at - sentAt - FULL_WAIT_MS}ms off`);
      assert.equal(posted.awaitDeadline, stored, `${what}: and the post answers it, which is what the shim waits to`);
      const served = await (await fetch(`${base}/b/${asked.boardId}`)).text();
      assert.equal(served, readFileSync(path.join(home, 'pages', `${asked.boardId}.html`), 'utf8'), `${what}: the pages/ file is written with it`);
    }
  });

  await check('ADR 145: the activity route refuses a caller with no credential and a cross-origin page, takes the secret, and answers 404 for an unknown board and 400 for a bad round', async () => {
    const r = await askRound('ACTIVITY_GATE_Q', { movingDeadline: true });
    const minted = setDeadlineLeft(r.boardId, 2 * MINUTE_MS);
    const { cookie, ...noCredential } = PAGE_WRITE;
    assert.equal((await reportActivity(r.boardId, 1, noCredential)).status, 401, 'no cookie, no secret');
    assert.equal((await reportActivity(r.boardId, 1, { ...PAGE_WRITE, origin: 'https://evil.example', 'sec-fetch-site': 'cross-site' })).status, 403,
      'the cookie from another origin');
    assert.equal(readBoard(r.boardId, home).rounds[0].awaitDeadline, minted, 'neither refused caller moved the deadline');

    assert.equal((await reportActivity(`b_${'0'.repeat(32)}`, 1)).status, 404);
    for (const round of ['1', 0, 7]) {
      assert.equal((await reportActivity(r.boardId, round)).status, 400, `round ${JSON.stringify(round)}`);
    }
    const bySecret = await reportActivity(r.boardId, 1, writeHeaders(SECRET));
    assert.equal(bySecret.status, 200, bySecret.body);
    assert.equal(JSON.parse(bySecret.body).moved, true);
  });

  await check('the read route answers the local secret alone, refuses the session cookie as /wait does, and refuses an unknown or unsafe id', async () => {
    const seeded = await askRound('READ_GATE_Q');
    const url = `${base}/api/board/${seeded.boardId}/read`;

    // rawFetch throughout: each request carries exactly the credential it names.
    assert.equal((await rawFetch(url)).status, 401, 'no credential reads nothing');
    // A browser holding the session cookie is refused too: no page ever calls this
    // route, and the cookie is the credential a cross-origin GET could ride in on.
    assert.equal(
      (await rawFetch(url, { headers: { cookie: sessionCookieHeader(SECRET) } })).status, 401,
      'the session cookie is not enough: this route is the shim\'s, like /wait',
    );
    const ok = await rawFetch(url, { headers: { [SECRET_HEADER]: SECRET } });
    assert.equal(ok.status, 200, 'the local secret is what opens it');
    assert.equal((await ok.json()).board, seeded.boardId);

    const unknown = await rawFetch(`${base}/api/board/b_${'1'.repeat(32)}/read`, { headers: { [SECRET_HEADER]: SECRET } });
    assert.equal(unknown.status, 404, 'a well-formed id naming no board is a plain 404');
    // The store's own id rule, not a copy of it at the route: an id that could never be
    // a path is refused before anything is read.
    const unsafe = await rawFetch(`${base}/api/board/..%2F..%2Fsecret/read`, { headers: { [SECRET_HEADER]: SECRET } });
    assert.ok(unsafe.status === 400 || unsafe.status === 404, `an unsafe id must be refused, got ${unsafe.status}`);
  });

  // --- GET /api/probe/documents: install.sh's read under ~/Documents ----------

  await check('GET /api/probe/documents answers whether the daemon can open a file under $HOME/Documents, by error code, to a credentialed caller only', async () => {
    // install.sh fails its health verdict on this answer, so the codes are its contract:
    // EPERM is what macOS TCC returns; EACCES, a folder this user cannot list, is the
    // refusal a check can stage. `os.homedir()` reads $HOME on every call, which is how
    // the daemon's home is moved here.
    const probeHome = mkdtempSync(path.join(tmpdir(), 'claude-board-probe-home-'));
    const documents = path.join(probeHome, 'Documents');
    const savedHome = process.env.HOME;
    process.env.HOME = probeHome;
    try {
      const none = await rawRequest(port, 'GET', '/api/probe/documents');
      assert.equal(none.status, 401, 'a caller holding nothing is refused');
      const ask = async () => (await fetch(`${base}/api/probe/documents`)).json();

      assert.deepEqual(await ask(), { ok: false, code: 'ENOENT' }, 'no Documents folder at all');
      mkdirSync(documents);
      writeFileSync(path.join(documents, 'notes.md'), '# private\n');
      assert.deepEqual(await ask(), { ok: true }, 'a file it may open');
      chmodSync(path.join(documents, 'notes.md'), 0o000);
      assert.deepEqual(await ask(), { ok: true }, 'a listed folder whose first file is mode 000: that file\'s own mode, not a refused folder');
      chmodSync(documents, 0o000);
      assert.deepEqual(await ask(), { ok: false, code: 'EACCES' }, 'a folder it may not read, and never a file name');
    } finally {
      process.env.HOME = savedHome;
      if (existsSync(documents)) chmodSync(documents, 0o700);
      rmSync(probeHome, { recursive: true, force: true });
    }
  });

  // --- GET /api/waiting: the boards waiting for an answer ---------------
  //
  // The one route a client with no DOM has for "which boards owe the reviewer a trip"
  // (ADR.md entry 72: the status item is a second process, a pure client reading the
  // daemon over loopback). "Waiting" is `roundIsAwaitedOpen` -- the round has an OPEN
  // WAIT -- and the three checks below are the three ways that differs from the readings
  // next to it: an answered round drops out, a round whose wait LAPSED drops out while
  // staying open, and neither depends on anyone being attached to the board.
  //
  // Every assertion is scoped to a board this section posted itself, never to `total` or
  // to the length of the list: this file runs one daemon over one store for its whole
  // length, and a good half of the checks above leave awaited rounds behind in it.

  await check('WAITING: GET /api/waiting is gated exactly like every other read, and answers the secret and the cookie alike', async () => {
    // It hands back a title and a project folder for every live thread in the store,
    // which is the same harvest the read gate exists to refuse -- so `isOpenRoute` must
    // not grow an entry for it. (Ablation: add `/api/waiting` to isOpenRoute and the
    // first assertion here fails while nothing else in the suite notices.)
    const none = await rawRequest(port, 'GET', '/api/waiting');
    assert.equal(none.status, 401, 'the waiting list must not answer a caller holding nothing');
    assert.ok(!none.body.includes('boardId'), 'and the refusal must not leak a single entry');

    const withSecret = await rawRequest(port, 'GET', '/api/waiting', { headers: { [SECRET_HEADER]: SECRET } });
    assert.equal(withSecret.status, 200, 'the secret header alone is enough -- what a native client sends');
    assert.match(withSecret.headers['content-type'] || '', /application\/json/);

    // The browser's own credential works too, so the index page could read this route
    // without a second kind of authorization being invented for it.
    const withCookie = await rawRequest(port, 'GET', '/api/waiting', { headers: { cookie: sessionCookieHeader(SECRET) } });
    assert.equal(withCookie.status, 200, 'the session cookie alone must read it, same as every other GET');
  });

  await check('WAITING: a round with an open wait is listed by board, thread, title and round number -- and answering it takes it off the list', async () => {
    const posted = await (await fetch(`${base}/api/board`, {
      method: 'POST',
      headers: writeHeaders(SECRET),
      body: JSON.stringify({
        title: 'WAITING_FIXTURE',
        cwd: projectDir('waiting-titled'),
        blocks: [{ kind: 'question', prompt: 'Ship it?', widget: 'single', options: [{ label: 'Yes' }] }],
      }),
    })).json();

    // A second board with NO title at all: what the entry falls back to is decided here
    // rather than by each client, because the only other candidate -- the folder name --
    // would mean handing out an absolute path from the reader's machine to derive it.
    const folder = 'waiting-untitled';
    const untitled = await (await fetch(`${base}/api/board`, {
      method: 'POST',
      headers: writeHeaders(SECRET),
      body: JSON.stringify({
        cwd: projectDir(folder),
        blocks: [{ kind: 'question', prompt: 'And this one?', widget: 'single', options: [{ label: 'Yes' }] }],
      }),
    })).json();

    const before = Date.now();
    const body = await (await fetch(`${base}/api/waiting`)).json();
    const after = Date.now();

    // Same clock-offset contract GET /api/pomodoro carries, for the same reason: a client
    // computing "how long is left" must not be doing it against its own wall clock.
    assert.ok(typeof body.now === 'number' && body.now >= before && body.now <= after, `now (${body.now}) must be the server's own clock, taken at response time (window ${before}-${after})`);
    assert.equal(body.total, body.waiting.length, 'total describes what was actually sent -- the route caps nothing, so the two can never differ');

    const entry = body.waiting.find(e => e.boardId === posted.boardId);
    assert.ok(entry, 'a question round posted seconds ago is waiting for an answer by construction');
    assert.equal(entry.thread, posted.thread, 'the thread, so a client can group a session\'s boards the way the index does');
    assert.equal(entry.title, 'WAITING_FIXTURE');
    assert.equal(entry.round, 1, 'the round NUMBER -- what "thread title, round N" is rendered from');
    assert.equal(entry.url, `http://127.0.0.1:${port}/b/${posted.boardId}`, 'and a URL that opens the board, so no client has to know how to build one');

    const untitledEntry = body.waiting.find(e => e.boardId === untitled.boardId);
    assert.ok(untitledEntry, 'a title-less board is still waiting for an answer');
    assert.equal(untitledEntry.title, folder, 'a board with no title falls back to its project folder, exactly as the index row does');

    // Answered: the round closes, and a closed round is not waiting for anything. No
    // /wait is connected here on purpose -- whether an agent is listening is not what
    // this list is about.
    const q = readBoard(posted.boardId, home).blocks.find(b => b.kind === 'question').id;
    await fetch(`${base}/api/board/${posted.boardId}/submit`, {
      method: 'POST',
      headers: writeHeaders(SECRET),
      body: JSON.stringify({ round: 1, action: 'send', answers: [{ id: q, status: 'answered', choice: 'Yes', note: '' }], comments: [] }),
    });

    const afterAnswer = await (await fetch(`${base}/api/waiting`)).json();
    assert.ok(!afterAnswer.waiting.some(e => e.boardId === posted.boardId), 'an answered round must leave the list');
    assert.ok(afterAnswer.waiting.some(e => e.boardId === untitled.boardId), 'and the board nobody answered must still be on it');
  });

  await check('WAITING: a round whose wait has LAPSED is off the list, even though the round is still open', async () => {
    // The distinction that makes this list worth having: "waiting" is an open WAIT, not
    // an unanswered round. A lapsed round is still `status: 'open'` on disk forever -- it
    // is `readBoard`'s sweep (closeLapsedAwaitedRounds) that clears `awaited`, which is
    // why the route needs no clock of its own. (Ablation: filter on `status === 'open'`
    // instead of roundIsAwaitedOpen and only this check fails.)
    const posted = await (await fetch(`${base}/api/board`, {
      method: 'POST',
      headers: writeHeaders(SECRET),
      body: JSON.stringify({
        title: 'WAITING_LAPSED',
        blocks: [{ kind: 'question', prompt: 'Too late?', widget: 'single', options: [{ label: 'Yes' }] }],
      }),
    })).json();

    const listedWhileAlive = await (await fetch(`${base}/api/waiting`)).json();
    assert.ok(listedWhileAlive.waiting.some(e => e.boardId === posted.boardId), 'setup: it has to be on the list before the deadline is moved, or this proves nothing');

    // Rewind the deadline past now, straight to disk -- the same way the lapsed-wait
    // checks above reach a state that would otherwise cost a real 50-minute wait.
    const boardFile = path.join(home, 'boards', `${posted.boardId}.json`);
    const raw = JSON.parse(readFileSync(boardFile, 'utf8'));
    raw.rounds[0].awaitDeadline = new Date(Date.now() - 1000).toISOString();
    writeFileSync(boardFile, JSON.stringify(raw, null, 2));

    const afterLapse = await (await fetch(`${base}/api/waiting`)).json();
    assert.ok(!afterLapse.waiting.some(e => e.boardId === posted.boardId), 'a wait that has died is not something the reviewer can still answer');
    assert.equal(readBoard(posted.boardId, home).rounds[0].status, 'open', 'and it left the list without the round being closed -- an open, unanswered round it is simply too late to answer');
  });

  /** Run `fn` with a live count of how many times the daemon parsed a board file that
   * changed: the board summaries (src/store.mjs) warn once per parse of an unreadable
   * file, so a deliberately corrupt board document turns "did this handler re-parse
   * every board" into a number the check can assert on -- the same instrument the
   * index's own parse-count check further up this file uses. `fn` is handed a `count()` it may call at
   * any point; the corrupt file is planted before it runs and removed after, so the store
   * is exactly as it was either side. */
  async function withStoreWalkCount(fn) {
    const corruptPath = path.join(boardsDirPath, 'b_walkcount.json');
    writeFileSync(corruptPath, '{"id":"b_walkcount","blocks":[{"kind":"mark', 'utf8');
    const realWarn = console.warn;
    let walks = 0;
    console.warn = (...args) => { if (args.join(' ').includes('b_walkcount.json')) walks++; };
    try {
      return await fn(() => walks);
    } finally {
      console.warn = realWarn;
      unlinkSync(corruptPath);
    }
  }

  await check('WAITING: a repeat poll, and a round posted into a live board, answer from the board summaries instead of re-parsing every board', async () => {
    // `GET /api/waiting` is the status item's fixed fifteen-second poll and the waiting
    // count rides every post -- both were a synchronous readFileSync + JSON.parse of
    // EVERY board in the store, on the daemon's one thread, ahead of every blocked /wait
    // and every SSE heartbeat, for a store nothing bounds the growth of (the audit
    // measured ~39 ms at 200 boards, ~200 ms at 1000). The board summaries parse a file
    // only once it changed, and a board this daemon writes is summarized from memory.
    const posted = await (await fetch(`${base}/api/board`, {
      method: 'POST',
      headers: writeHeaders(SECRET),
      body: JSON.stringify({
        title: 'WAITING_CACHE',
        blocks: [{ kind: 'html', html: '<!doctype html><html><body><h1>WAITING_CACHE</h1></body></html>' }],
        wait: true,
      }),
    })).json();

    await withStoreWalkCount(async count => {
      // Cold: planting the counter's own file changed the store, so this poll parses it.
      const first = await (await fetch(`${base}/api/waiting`)).json();
      const cold = count();
      assert.equal(cold, 1, `the first poll after a store change reads it once (got ${cold})`);
      assert.ok(first.waiting.some(w => w.boardId === posted.boardId && w.round === 1), 'setup: the awaited round is on the list');

      await fetch(`${base}/api/waiting`);
      await fetch(`${base}/api/waiting`);
      // (Ablation: drop the cache and each of these adds a full walk -- four by the end
      // of this check, on a poll that runs forever every fifteen seconds.)
      assert.equal(count(), cold, 'a poll against an unchanged store parses nothing at all');

      const second = await (await fetch(`${base}/api/board`, {
        method: 'POST',
        headers: writeHeaders(SECRET),
        body: JSON.stringify({ boardId: posted.boardId, blocks: [{ kind: 'question', prompt: 'Ship?', widget: 'single', options: [{ label: 'Yes' }] }] }),
      })).json();
      assert.equal(second.round, 2);
      assert.equal(count(), cold, 'a round posted into a live board publishes its waiting count off the document it just wrote, not off a fresh walk');

      const after = await (await fetch(`${base}/api/waiting`)).json();
      assert.equal(count(), cold, 'and the poll behind it still reads the cache');
      assert.ok(after.waiting.some(w => w.boardId === posted.boardId && w.round === 2), 'which has to be RIGHT, not merely cheap: the round that post opened is listed');
      assert.equal(after.total, after.waiting.length);
    });
  });

  await check('THREADS: a minted thread id is drawn against the ids the store already holds, so two unrelated sessions cannot share one', async () => {
    // Thread ids stopped being labels once `drainUndeliveredComments` began routing
    // undelivered comments by thread across every board in the store: on a collision,
    // session A's /wait drains a comment written about session B's project (a
    // cross-project content leak) and B's agent never receives it (a permanent loss).
    // The width is unchanged and short on purpose -- nothing is authorised by knowing a
    // thread id -- so the store itself is what makes a collision impossible.

    // A collision is not reproducible by drawing, so the taken set is what stands in for
    // one: it CLAIMS the first two ids it is shown and keeps them. The observable is the
    // board that comes back -- its thread is not an id this store holds. A mint that drew
    // once and shipped whatever it got hands back a claimed one.
    const claimed = new Set();
    let shown = 0;
    const takenThreads = { has: id => (shown++ < 2 ? (claimed.add(id), true) : claimed.has(id)) };
    const board = createBoard({ title: 'rigged mint', blocks: [], takenThreads });
    assert.equal(claimed.size, 2, 'a mint that never asks the store cannot avoid a collision: nothing consulted the taken set');
    assert.ok(!claimed.has(board.thread), 'a board never carries a thread id another session already holds');

    // At the seam: a create consults the store, and does it in ONE walk shared with the
    // thread's bound-directory lookup rather than two.
    const before = new Set(readdirSync(boardsDirPath)
      .filter(f => f.endsWith('.json'))
      .map(f => { try { return JSON.parse(readFileSync(path.join(boardsDirPath, f), 'utf8')).thread; } catch { return null; } })
      .filter(Boolean));
    assert.ok(before.size > 0, 'setup: the store has to hold threads for this to mean anything');
    const walks = await withStoreWalkCount(async count => {
      const created = await (await fetch(`${base}/api/board`, {
        method: 'POST',
        headers: writeHeaders(SECRET),
        body: JSON.stringify({ title: 'Fresh session', blocks: [{ kind: 'markdown', text: '# fresh' }] }),
      })).json();
      assert.ok(!before.has(created.thread), 'the minted thread is not one another session is already using');
      return count();
    });
    assert.equal(walks, 1, `a create reads the store once, for both the taken-thread set and the thread's bound cwd (got ${walks})`);
  });

  await check('THREADS: an undelivered comment never crosses into another thread\'s packet', async () => {
    // The damage a collision does, asserted directly rather than inferred from the id
    // width: the drain is thread-scoped, so a comment left in one session must be
    // invisible to a wait resolving in an unrelated one.
    const leaky = await (await fetch(`${base}/api/board`, {
      method: 'POST',
      headers: writeHeaders(SECRET),
      body: JSON.stringify({ title: 'Project A', blocks: [{ kind: 'html', html: '<!doctype html><html><body><h1>PROJECT_A</h1></body></html>' }] }),
    })).json();
    const aBlock = readBoard(leaky.boardId, home).blocks[0].id;
    await fetch(`${base}/api/board/${leaky.boardId}/submit`, {
      method: 'POST',
      headers: writeHeaders(SECRET),
      body: JSON.stringify({ round: 1, action: 'send', answers: [], comments: [{ blockId: aBlock, anchor: { kind: 'block' }, text: 'PROJECT_A_SECRET' }] }),
    });
    assert.equal(readBoard(leaky.boardId, home).comments[0].delivered, undefined, 'setup: the comment is undelivered, so it IS a drain candidate somewhere');

    const other = await (await fetch(`${base}/api/board`, {
      method: 'POST',
      headers: writeHeaders(SECRET),
      body: JSON.stringify({ title: 'Project B', blocks: [{ kind: 'question', prompt: 'Unrelated?', widget: 'single', options: [{ label: 'Yes' }] }] }),
    })).json();
    assert.notEqual(other.thread, leaky.thread, 'two independent posts are two independent threads');

    const q = readBoard(other.boardId, home).blocks[0].id;
    const waitPromise = fetch(`${base}/api/board/${other.boardId}/wait?round=1`).then(r => r.json());
    await sleep(150);
    await fetch(`${base}/api/board/${other.boardId}/submit`, {
      method: 'POST',
      headers: writeHeaders(SECRET),
      body: JSON.stringify({ round: 1, action: 'send', answers: [{ id: q, status: 'answered', choice: 'Yes', note: '' }], comments: [] }),
    });
    const packet = await waitPromise;
    assert.deepEqual(packet.comments, [], 'a wait in one thread carries nothing written in another');
    assert.equal(readBoard(leaky.boardId, home).comments[0].delivered, undefined, 'and leaves it undelivered for the thread it actually belongs to');
  });

  // --- the pomodoro HTTP surface ---------------------------------------
  //
  // GET /api/pomodoro, POST /api/pomodoro/{ensure,pause,resume,reset,settings}. See
  // src/server.mjs `handlePomodoro`, PROTOCOL.md "HTTP surface", and src/pomodoro.mjs's
  // pauseTimer/resumeTimer/resetTimer/mergeSettings for the pure logic these routes
  // wrap. test/check-pomodoro.mjs already covers that pure logic and createPomodoro's
  // impure methods in isolation; everything below is specifically about the ROUTES —
  // auth, request/response shape, and persistence across a real daemon restart.

  // The five pomodoro writes this section drives, not every one there is: the cookie
  // reaches four more (POMODORO_COOKIE_ACTIONS, src/server.mjs). preview and notifyTest
  // carry their own no-credential checks at the bottom of this file, forward and
  // restart theirs in test/check-pomodoro.mjs.
  const POMODORO_WRITES_DRIVEN_HERE = ['ensure', 'pause', 'resume', 'reset', 'settings'];

  await check('POMODORO: every route refuses a request carrying no credential at all, with the status the rest of the surface uses', async () => {
    const getR = await rawRequest(port, 'GET', '/api/pomodoro');
    assert.equal(getR.status, 401, 'GET /api/pomodoro must be gated exactly like every other read');

    for (const action of POMODORO_WRITES_DRIVEN_HERE) {
      const r = await rawRequest(port, 'POST', `/api/pomodoro/${action}`);
      assert.equal(r.status, 401, `POST /api/pomodoro/${action} must refuse a request with no credential`);
      assert.equal(r.body, '', `POST /api/pomodoro/${action} must send no body on refusal, same as every other write`);
    }
  });

  await check('POMODORO: GET returns the whole document plus the server\'s own clock', async () => {
    const before = Date.now();
    const doc = await (await fetch(`${base}/api/pomodoro`)).json();
    const after = Date.now();
    assert.ok(
      'settings' in doc && 'cycle' in doc && 'cycleDate' in doc && 'timer' in doc,
      'the whole document (settings, cycle, cycleDate, timer) must be present',
    );
    // `now` lets the page compute a client/server clock offset ONCE rather than trusting
    // the browser's own Date.now() against a server-minted deadline (see sendPomodoro's
    // comment in src/server.mjs). Bounded against a before/after window taken around the
    // call rather than pinned to one instant, since this is a real network round trip.
    assert.ok(typeof doc.now === 'number' && doc.now >= before && doc.now <= after, `now (${doc.now}) must be the server's own clock, taken at response time (window ${before}-${after})`);
  });

  await check('POMODORO: the cookie alone can ensure, pause, resume, reset and write settings, and a pomodoro action off POMODORO_COOKIE_ACTIONS stays secret-only', async () => {
    const cookie = sessionCookieHeader(SECRET);
    const cookieHeaders = { origin: `http://127.0.0.1:${port}`, 'sec-fetch-site': 'same-origin', cookie };

    const pauseC = await rawRequest(port, 'POST', '/api/pomodoro/pause', { headers: cookieHeaders });
    assert.equal(pauseC.status, 200, 'the cookie alone must be able to pause');
    const resumeC = await rawRequest(port, 'POST', '/api/pomodoro/resume', { headers: cookieHeaders });
    assert.equal(resumeC.status, 200, 'the cookie alone must be able to resume');
    const settingsC = await rawRequest(port, 'POST', '/api/pomodoro/settings', {
      headers: { ...cookieHeaders, 'content-type': 'application/json' },
      body: JSON.stringify({ workMin: 20 }),
    });
    assert.equal(settingsC.status, 200, 'the cookie alone must be able to write settings');
    const resetC = await rawRequest(port, 'POST', '/api/pomodoro/reset', { headers: cookieHeaders });
    assert.equal(resetC.status, 200, 'the cookie alone must be able to reset');

    // ensure IS in the cookie's list, as of the index widget's switch: starting a
    // pomodoro by hand is a browser doing it, and startWork is a no-op against a timer
    // that already exists, so the reach it adds is smaller than reset's -- which the
    // cookie already had. See POMODORO_COOKIE_ACTIONS in src/server.mjs.
    const ensureC = await rawRequest(port, 'POST', '/api/pomodoro/ensure', { headers: cookieHeaders });
    assert.equal(ensureC.status, 200, 'the cookie alone must be able to start a pomodoro');

    // ...and the list stays CLOSED. The cookie reaches more than these five (preview has
    // its own check below; forward and restart theirs in test/check-pomodoro.mjs), but a
    // pomodoro write that is not on the list must still be refused to a cookie, or
    // POMODORO_COOKIE_ACTIONS has silently become a `parts[1] === 'pomodoro'` prefix
    // match. (Ablation: swap the Set membership test for a prefix match and this becomes
    // a 404, not a 401.) The secret doing all of them is every other pomodoro check here.
    const unknownC = await rawRequest(port, 'POST', '/api/pomodoro/skip', { headers: cookieHeaders });
    assert.equal(unknownC.status, 401, 'a pomodoro action off the named list must stay secret-only, even one that does not exist yet');
  });

  await check('POMODORO: a bodyless POST /api/pomodoro/ensure with only the secret header succeeds -- the exact shape a session-start hook\'s curl sends', async () => {
    // No content-type, no body: readJsonBody is never called on the ensure branch of
    // handlePomodoro (src/server.mjs), which is what lets this succeed instead of the
    // 415 a real bodyless curl would get from any route that DOES read a JSON body.
    // Master switch defaults off (ADR 105); ensure needs it on to actually start anything.
    await fetch(`${base}/api/pomodoro/settings`, { method: 'POST', headers: writeHeaders(SECRET), body: JSON.stringify({ enabled: true }) });
    await fetch(`${base}/api/pomodoro/reset`, { method: 'POST', headers: writeHeaders(SECRET) });
    const r = await rawRequest(port, 'POST', '/api/pomodoro/ensure', { headers: { [SECRET_HEADER]: SECRET } });
    assert.equal(r.status, 200, 'ensure must not require a content-type or a body');
    const body = JSON.parse(r.body);
    assert.ok(body.timer, 'ensure must have started a timer from the reset, empty state');
    assert.equal(body.timer.phase, 'work');
  });

  await check('POMODORO: pause freezes the remaining time across a wait, and resume continues from where it froze rather than restarting the interval', async () => {
    // Its own handler and home, its pomodoro clock injected (createPomodoro's `now`), so the
    // elapsed time is exact rather than a real sleep whose length the machine's load decides.
    // Every route still runs through createRequestHandler, the handler startServer serves.
    // The clock starts at the real time and then only moves when told: GET reads the store
    // on the real clock, and a fixed date in the past would roll the pomodoro day under it.
    const clockHome = mkdtempSync(path.join(tmpdir(), 'claude-board-http-pomodoro-clock-'));
    let clockNow = Date.now();
    const pomodoro = createPomodoro({ home: clockHome, now: () => clockNow });
    const handler = createRequestHandler({ home: clockHome, secret: SECRET, pomodoro });
    const clockServer = http.createServer(handler);
    await new Promise(resolve => clockServer.listen(0, '127.0.0.1', resolve));
    const clockBase = `http://127.0.0.1:${clockServer.address().port}`;
    const post = async action => (await fetch(`${clockBase}/api/pomodoro/${action}`, { method: 'POST', headers: writeHeaders(SECRET) })).json();
    try {
      // The validator's floor is 1 minute. A resume that minted a FRESH deadline
      // (`now + workMin*60_000`) instead of continuing from the frozen remainder lands
      // exactly 700ms later than the one asserted below.
      await fetch(`${clockBase}/api/pomodoro/settings`, { method: 'POST', headers: writeHeaders(SECRET), body: JSON.stringify({ workMin: 1, enabled: true }) });
      const started = await post('ensure');
      assert.equal(started.timer.phase, 'work');
      assert.equal(started.timer.deadline, clockNow + 60_000);

      clockNow += 700;
      const paused = await post('pause');
      assert.equal(paused.timer.paused, true);
      assert.equal(paused.timer.deadline, undefined, 'a paused timer carries remainingMs, not a deadline');
      assert.equal(paused.timer.remainingMs, 59_300, 'remainingMs must be the interval less the 700ms that elapsed, not a fresh 60000ms interval');

      clockNow += 300;
      const stillPaused = await (await fetch(`${clockBase}/api/pomodoro`)).json();
      assert.equal(stillPaused.timer.paused, true);
      assert.equal(stillPaused.timer.remainingMs, 59_300, 'remaining time must not shrink while paused');

      const resumed = await post('resume');
      assert.equal(resumed.timer.paused, false);
      assert.equal(resumed.timer.remainingMs, undefined, 'a running timer carries a deadline, not remainingMs');
      assert.equal(resumed.timer.deadline, clockNow + 59_300, 'resume must continue from the frozen remainder');
    } finally {
      clockServer.close();
      pomodoro.close();
      handler.close();
      rmSync(clockHome, { recursive: true, force: true });
    }
  });

  // Poll GET /api/pomodoro (never reconciled server-side -- see handlePomodoro's own
  // comment) until `timer.phase` reaches `wantPhase` or `timeoutMs` elapses. Returns the
  // phase actually observed at the end, so a caller can assert it directly rather than
  // asserting a boolean and losing what the poll actually saw on a failure.
  async function pollPomodoroPhase(wantPhase, timeoutMs) {
    const deadlineAt = Date.now() + timeoutMs;
    let phase = null;
    do {
      const d = await (await fetch(`${base}/api/pomodoro`)).json();
      phase = d.timer && d.timer.phase;
      if (phase === wantPhase) return phase;
      await sleep(50);
    } while (Date.now() < deadlineAt);
    return phase;
  }

  await check('POMODORO: resume actually RE-ARMS the live timer -- a resumed interval reaches its next boundary on its own, not merely a document that looks correct', async () => {
    // The state-level check above (pause freezes / resume continues) asserts only on the
    // PERSISTED document -- deadline, paused, remainingMs. A resume that writes a
    // perfectly correct-looking deadline but forgets to re-arm the live setTimeout passes
    // every one of those assertions: the document is right, GET renders a countdown a
    // page would happily draw ticking toward zero, and nothing ever fires. That gap is
    // exactly why this check exists: it proves a real setTimeout, not just a value on
    // disk.
    //
    // Seeded directly with a short `remainingMs` -- reaching a near-zero remainder
    // through a real pause would mean waiting out nearly a full work interval first,
    // which is what the state-level check above already covers at a duration long enough
    // to prove the FREEZE half; this check is only about what resume does next.
    // `notify: false` is load-bearing, not tidiness. This check deliberately drives a REAL
    // boundary on a real daemon, and startServer wires onBoundary to src/notify.mjs -- so
    // with the default `notify: true` this would shell out to the actual osascript and pop
    // an actual banner on the machine running the suite. The rule
    // is explicit: "No notification ever actually fires during the suite." check-http.mjs
    // stubs no PATH (it has no other reason to), so the toggle is what keeps that true here;
    // test/check-notify.mjs owns notification coverage and stubs osascript properly.
    // Master switch defaults off (ADR 105); resume is a no-op while off, so the seeded
    // settings need enabled: true too.
    const doc = readPomodoroDoc(home);
    writePomodoroDoc({ ...doc, cycle: 0, settings: { ...doc.settings, longEvery: 4, notify: false, enabled: true }, timer: { phase: 'work', paused: true, remainingMs: 150 } }, home);

    const resumed = await (await fetch(`${base}/api/pomodoro/resume`, { method: 'POST', headers: writeHeaders(SECRET) })).json();
    assert.equal(resumed.timer.paused, false);
    assert.ok(resumed.timer.deadline - resumed.now < 1000, `the resumed deadline must be the ~150ms remainder, not a fresh interval (got ${resumed.timer.deadline - resumed.now}ms out)`);

    // (Ablation: delete `arm(next, now);` from createPomodoro's `resume` method in
    // src/pomodoro.mjs, leaving the `writeDoc` call intact -- every assertion above this
    // line still passes, and this poll times out with `phase` stuck at 'work'.)
    const phase = await pollPomodoroPhase('break', 5000);
    assert.equal(phase, 'break', 'a resumed interval must actually reach its next boundary within a few seconds -- resume must re-arm the live setTimeout, not just persist a correct-looking deadline');
  });

  await check('POMODORO: ensure actually RE-ARMS the live timer too -- a freshly started interval reaches its boundary on its own', async () => {
    // Same gap as the resume check above, for ensureTimer's `arm` call instead of
    // resume's. `workMin` is seeded far below the settings validator's 1-minute floor --
    // directly on disk, bypassing mergeSettings entirely (that validator is already
    // covered by its own checks above) -- purely so this interval reaches its boundary in
    // test time rather than a real 60+ seconds.
    // `notify: false` for the same reason as the resume check above -- this crosses a real
    // boundary on a real daemon, and no notification may fire during the suite.
    // Master switch defaults off (ADR 105); startWork (behind ensure) is a no-op while
    // off, so the seeded settings need enabled: true too.
    const doc = readPomodoroDoc(home);
    writePomodoroDoc({ ...doc, cycle: 0, settings: { ...doc.settings, workMin: 150 / 60_000, longEvery: 4, notify: false, enabled: true }, timer: null }, home);

    const started = await (await fetch(`${base}/api/pomodoro/ensure`, { method: 'POST', headers: writeHeaders(SECRET) })).json();
    assert.equal(started.timer.phase, 'work');
    assert.equal(started.timer.paused, false);

    // (Ablation: delete `arm(next, now);` from createPomodoro's `ensureTimer` method --
    // the started document above still looks right, and this poll times out.)
    const phase = await pollPomodoroPhase('break', 5000);
    assert.equal(phase, 'break', 'a freshly started interval must actually reach its boundary within a few seconds -- ensure must re-arm the live setTimeout, not just persist a correct-looking deadline');
  });

  await check('POMODORO: reset clears the timer to null and the cycle to 0', async () => {
    // Seeded directly with a NONZERO cycle -- reaching one through real boundary
    // crossings would mean waiting out several real work/break intervals, which is
    // exactly what test/check-pomodoro.mjs already proves at the pure-function level.
    // This is proving the ROUTE clears a genuinely nonzero value, not that 0 stays 0.
    const doc = readPomodoroDoc(home);
    writePomodoroDoc({ ...doc, cycle: 3, timer: { phase: 'work', paused: false, deadline: Date.now() + 5 * 60_000 } }, home);

    const reset = await (await fetch(`${base}/api/pomodoro/reset`, { method: 'POST', headers: writeHeaders(SECRET) })).json();
    assert.equal(reset.timer, null, 'reset must clear the timer');
    assert.equal(reset.cycle, 0, 'reset must zero the cycle too -- reset ends the loop the cycle was counting');

    const after = await (await fetch(`${base}/api/pomodoro`)).json();
    assert.equal(after.timer, null);
    assert.equal(after.cycle, 0);
  });

  await check('POMODORO: ensure starts a work interval when none exists, and is a no-op against a running, paused, or mid-break timer -- a mid-break ensure leaves the break deadline untouched', async () => {
    await fetch(`${base}/api/pomodoro/reset`, { method: 'POST', headers: writeHeaders(SECRET) });
    // Master switch defaults off (ADR 105); ensure needs it on to actually start anything.
    await fetch(`${base}/api/pomodoro/settings`, { method: 'POST', headers: writeHeaders(SECRET), body: JSON.stringify({ enabled: true }) });

    const started = await (await fetch(`${base}/api/pomodoro/ensure`, { method: 'POST', headers: writeHeaders(SECRET) })).json();
    assert.ok(started.timer, 'ensure must start a timer where there was none');
    assert.equal(started.timer.phase, 'work');
    assert.equal(started.timer.paused, false);

    const runningDeadline = started.timer.deadline;
    const stillRunning = await (await fetch(`${base}/api/pomodoro/ensure`, { method: 'POST', headers: writeHeaders(SECRET) })).json();
    assert.equal(stillRunning.timer.deadline, runningDeadline, 'ensure against a running timer must be a no-op (a second session, a /clear, a resume)');

    await fetch(`${base}/api/pomodoro/pause`, { method: 'POST', headers: writeHeaders(SECRET) });
    const pausedBefore = await (await fetch(`${base}/api/pomodoro`)).json();
    const stillPaused = await (await fetch(`${base}/api/pomodoro/ensure`, { method: 'POST', headers: writeHeaders(SECRET) })).json();
    assert.equal(stillPaused.timer.paused, true);
    assert.equal(stillPaused.timer.remainingMs, pausedBefore.timer.remainingMs, 'ensure against a paused timer must not resume or restart it');

    // Mid-break, seeded directly: a real work interval reaching a break naturally would
    // take up to workMin minutes. What's being proved is the exact wording --
    // "a session starting mid-break does not cut the break short" -- so the break's own
    // deadline must survive ensure UNCHANGED, to the millisecond.
    const seeded = readPomodoroDoc(home);
    const breakDeadline = Date.now() + 4 * 60_000;
    writePomodoroDoc({ ...seeded, timer: { phase: 'break', paused: false, deadline: breakDeadline } }, home);
    const midBreak = await (await fetch(`${base}/api/pomodoro/ensure`, { method: 'POST', headers: writeHeaders(SECRET) })).json();
    assert.equal(midBreak.timer.phase, 'break', 'starting mid-break must not switch the phase to work');
    assert.equal(midBreak.timer.deadline, breakDeadline, 'the break deadline must be untouched, to the millisecond');
  });

  await check('POMODORO: the settings validator rejects each bad shape with a 400 naming the offending field, and writes nothing', async () => {
    const before = (await (await fetch(`${base}/api/pomodoro`)).json()).settings;

    const cases = [
      [{ workMin: 0 }, /workMin/, 'zero is not a valid duration'],
      [{ workMin: -5 }, /workMin/, 'negative is not a valid duration'],
      [{ workMin: '25' }, /workMin/, 'a numeric-looking string is still not a number'],
      [{ breakMin: 1.5 }, /breakMin/, 'a non-integer minute count is rejected'],
      [{ longBreakMin: 100000 }, /longBreakMin/, 'an absurdly large duration is rejected'],
      [{ longEvery: 0 }, /longEvery/, 'zero would divide by zero in settleBoundary'],
      [{ longEvery: -1 }, /longEvery/, 'a negative longEvery is meaningless'],
      [{ notify: 'yes' }, /notify/, 'a truthy non-boolean is still rejected'],
      // The Master switch is validated exactly the same way, and must name ITS OWN
      // field too -- same reasoning as bannerLevel just below.
      [{ enabled: 'yes' }, /enabled/, 'a truthy non-boolean is rejected on the Master switch too'],
      // The round-banner level (ADR.md entry 58, ADR 106) is validated the same way,
      // and must name ITS OWN field, not "notify" -- a shared regex here would pass
      // even if the two settings were validated by the same code path with the wrong
      // key baked into the message. It is a closed set of four strings, not a boolean,
      // so the bad value is an unrecognized string rather than a non-boolean.
      [{ bannerLevel: 'sometimes' }, /bannerLevel/, 'an unknown Banner level is rejected, named in the message (criterion 7)'],
      [{ cueWork: 'Sosumi ' }, /cueWork/, 'a name outside the closed set (trailing space) is rejected'],
      [{ cueBreak: 'NotASound' }, /cueBreak/, 'a name macOS does not ship is rejected'],
      [{ cueLongBreak: 1 }, /cueLongBreak/, 'a non-string cue value is rejected'],
      [{ cueWork: '' }, /cueWork/, 'the empty string is not "None" and is rejected'],
      [{ cueBreak: null }, /cueBreak/, 'null is not a valid cue value'],
    ];
    for (const [patch, expectedField, why] of cases) {
      const r = await fetch(`${base}/api/pomodoro/settings`, { method: 'POST', headers: writeHeaders(SECRET), body: JSON.stringify(patch) });
      assert.equal(r.status, 400, `${why}: ${JSON.stringify(patch)} must be rejected with 400`);
      const body = await r.json();
      assert.match(body.error, expectedField, `the 400 must name the offending field for ${JSON.stringify(patch)}`);
    }

    // A body that is not even an object (a JSON array parses fine but is not the shape
    // mergeSettings expects) must also be refused rather than read as if its numeric
    // indices were setting keys.
    const arrayPatch = await fetch(`${base}/api/pomodoro/settings`, { method: 'POST', headers: writeHeaders(SECRET), body: JSON.stringify([1, 2, 3]) });
    assert.equal(arrayPatch.status, 400, 'a JSON array body must be rejected, not silently treated as an empty patch');

    // Nothing above was ever partially applied.
    const after = (await (await fetch(`${base}/api/pomodoro`)).json()).settings;
    assert.deepEqual(after, before, 'every rejected patch above must have left settings byte-for-byte unchanged');
  });

  await check('POMODORO: each cue picker accepts every sound the picker may offer, plus None, and nothing outside that set', async () => {
    for (const key of ['cueWork', 'cueBreak', 'cueLongBreak']) {
      for (const name of cueNames()) {
        const r = await fetch(`${base}/api/pomodoro/settings`, { method: 'POST', headers: writeHeaders(SECRET), body: JSON.stringify({ [key]: name }) });
        assert.equal(r.status, 200, `${key}: ${JSON.stringify(name)} is in the closed set and must be accepted`);
        const body = await r.json();
        assert.equal(body.settings[key], name);
      }
    }
  });

  await check('POMODORO: sound is retired -- a patch carrying it is silently dropped, not rejected, and stores nothing', async () => {
    // "sound leaves TOGGLE_KEYS": an unknown key is dropped, same as any other key
    // this module has never heard of -- it must NOT come back as a 400 (that would be
    // treating a key it used to recognise differently from one it never did), and it
    // must not resurrect a `sound` field in the stored document either.
    const before = (await (await fetch(`${base}/api/pomodoro`)).json()).settings;
    const r = await fetch(`${base}/api/pomodoro/settings`, { method: 'POST', headers: writeHeaders(SECRET), body: JSON.stringify({ sound: true }) });
    assert.equal(r.status, 200, 'a patch containing only a retired key must not be rejected');
    const body = await r.json();
    assert.equal('sound' in body.settings, false, 'the stored document must never regain a sound key');
    assert.deepEqual(body.settings, before, 'a sound-only patch must change nothing at all');
  });

  await check('POMODORO: settings persist across a daemon restart', async () => {
    const sounds = cueNames().filter(n => n !== NO_CUE);
    assert.ok(sounds.length >= 2, 'this machine must ship at least two real sounds for this check to mean anything');
    const [soundA, soundB] = sounds;
    // `enabled: true`, not false: the Master switch ships off (ADR 105), so `false` read
    // back after a restart is what an unpersisted key reads as too.
    const patch = { enabled: true, workMin: 33, breakMin: 6, longBreakMin: 21, longEvery: 5, notify: false, bannerLevel: 'off', cueWork: soundA, cueBreak: soundB, cueLongBreak: NO_CUE };
    const written = await (await fetch(`${base}/api/pomodoro/settings`, { method: 'POST', headers: writeHeaders(SECRET), body: JSON.stringify(patch) })).json();
    assert.equal(written.settings.workMin, 33, 'the write itself must reflect the patch');

    // Close THIS daemon and start a second one against the exact same CLAUDE_BOARD_HOME.
    // A second startServer() call is what actually re-reads pomodoro.json off disk --
    // proving persistence against the same in-process daemon would not rule out an
    // in-memory value nothing ever wrote back (QUIRKS.md "A harness that imports `src/`
    // serves the code as it was at startup" is the adjacent trap this avoids: a fresh
    // startServer call, not a fresh import, is what a real restart actually is).
    await new Promise(resolve => server.close(resolve));
    ({ server, port } = await startServer({ home, port: 0 }));
    base = `http://127.0.0.1:${port}`;

    const reread = await (await fetch(`${base}/api/pomodoro`)).json();
    assert.equal(reread.settings.enabled, true, 'the Master switch must survive a daemon restart');
    assert.equal(reread.settings.workMin, 33, 'workMin must survive a daemon restart');
    assert.equal(reread.settings.breakMin, 6, 'breakMin must survive a daemon restart');
    assert.equal(reread.settings.longBreakMin, 21, 'longBreakMin must survive a daemon restart');
    assert.equal(reread.settings.longEvery, 5, 'longEvery must survive a daemon restart');
    assert.equal(reread.settings.notify, false, 'the notify toggle must survive a daemon restart');
    assert.equal(reread.settings.bannerLevel, 'off', 'the round-banner level must survive a daemon restart, independently of notify');
    assert.equal(reread.settings.cueWork, soundA, 'cueWork must survive a daemon restart');
    assert.equal(reread.settings.cueBreak, soundB, 'cueBreak must survive a daemon restart');
    assert.equal(reread.settings.cueLongBreak, NO_CUE, 'cueLongBreak must survive a daemon restart');
    assert.equal('sound' in reread.settings, false, 'the retired sound key must never reappear');
  });

  // --- the Master switch (`enabled`) ------------------------------------
  //
  // Route-level coverage for "Pomodoro made optional": the settings write flipping it
  // (clearing a running Timer and the Cycle Rollover-style, refusing a later ensure) and
  // the wire shape GET reports while off. Persistence across a restart is the
  // settings-restart check above. The pure semantics (mergeSettings, normalizeDoc,
  // startWork, the armed setTimeout actually being cancelled) are covered in
  // test/check-pomodoro.mjs; this is specifically about the HTTP surface those pure
  // functions sit behind.

  await check('POMODORO: the settings write flips the Master switch, clearing a running Timer and a nonzero Cycle Rollover-style; GET keeps answering with no timer, and ensure is refused while off', async () => {
    await fetch(`${base}/api/pomodoro/reset`, { method: 'POST', headers: writeHeaders(SECRET) });
    const started = await (await fetch(`${base}/api/pomodoro/ensure`, { method: 'POST', headers: writeHeaders(SECRET) })).json();
    assert.equal(started.timer.phase, 'work', 'sanity: a real interval is running before the switch flips');

    // A nonzero Cycle under the running Timer, so the Rollover-style reset below is
    // observable at all: the reset above left it at 0. Dated with pomodoroDay, never
    // localDateStr: readDoc rolls a document from an ended pomodoro day to cycle 0 on its
    // own (QUIRKS.md), which would pass the reset assertion without the flip doing it.
    writePomodoroDoc({ ...readPomodoroDoc(home), cycle: 3, cycleDate: pomodoroDay(Date.now()) }, home);
    const seeded = await (await fetch(`${base}/api/pomodoro`)).json();
    assert.equal(seeded.cycle, 3, 'setup: the daemon reads the seeded Cycle back');
    assert.ok(seeded.timer, 'setup: with the interval still running');

    const off = await (await fetch(`${base}/api/pomodoro/settings`, {
      method: 'POST', headers: writeHeaders(SECRET), body: JSON.stringify({ enabled: false }),
    })).json();
    assert.equal(off.settings.enabled, false);
    assert.equal(off.timer, null, 'flipping off clears the running Timer');
    assert.equal(off.cycle, 0, 'and resets the Cycle, same as a Rollover');

    const doc = await (await fetch(`${base}/api/pomodoro`)).json();
    assert.equal(doc.settings.enabled, false, 'GET keeps answering, and reports the disabled state');
    assert.equal(doc.timer, null, 'no timer is present on the wire while off');
    assert.ok('settings' in doc && 'cycle' in doc && 'cycleDate' in doc, 'the rest of the document rides the wire exactly as it does while on');

    const ensureWhileOff = await (await fetch(`${base}/api/pomodoro/ensure`, { method: 'POST', headers: writeHeaders(SECRET) })).json();
    assert.equal(ensureWhileOff.timer, null, 'ensure is refused while off -- the exact seam the session-start hook\'s curl reaches, safe without the hook changing');

    const on = await (await fetch(`${base}/api/pomodoro/settings`, {
      method: 'POST', headers: writeHeaders(SECRET), body: JSON.stringify({ enabled: true }),
    })).json();
    assert.equal(on.settings.enabled, true);
    assert.equal(on.timer, null, 'flipping back on starts idle -- nothing is restored (ADR 90)');

    // And idle-while-on can start a real interval again, proving the disable/re-enable
    // round trip left no residue behind.
    const restarted = await (await fetch(`${base}/api/pomodoro/ensure`, { method: 'POST', headers: writeHeaders(SECRET) })).json();
    assert.equal(restarted.timer.phase, 'work');
  });

  await check('GET /file no longer exists: the daemon serves boards and nothing else', () => {
    // ADR.md entry 38: `/file/`, its allowlist and CLAUDE_BOARD_SERVE_ROOTS are deleted
    // outright, not merely defaulted to empty. A page board embeds a rendered document as
    // a snapshotted stage now, so the reason the route existed (markdown cannot link to
    // file://) is gone, and leaving it standing would be a second way to reach the same
    // artifact plus a second allowlist to keep straight. This has to 404 the same
    // way any unrecognized path does -- not a "route recognized, nothing configured"
    // response -- and it has to do that even when CLAUDE_BOARD_SERVE_ROOTS is still set,
    // proving the daemon does not read that variable at all any more (a leftover from an
    // install predating this change must not silently reopen the route).
    const serveDir = path.join(home, 'serve-fixtures-gone');
    mkdirSync(serveDir, { recursive: true });
    writeFileSync(path.join(serveDir, 'doc.html'), '<!doctype html><h1>render</h1>');

    return (async () => {
      process.env.CLAUDE_BOARD_SERVE_ROOTS = serveDir;
      try {
        const r = await fetch(`${base}/file/doc.html`);
        assert.equal(r.status, 404, '/file/ must 404 even with CLAUDE_BOARD_SERVE_ROOTS pointed at a real file');

        const bogus = await fetch(`${base}/some-other-unrecognized-path`);
        assert.equal(r.status, bogus.status, '/file/ gets no special-cased handling: it is just an unrecognized path');
      } finally {
        delete process.env.CLAUDE_BOARD_SERVE_ROOTS;
      }
    })();
  });

  // ===================================================================================
  // POST /api/pomodoro/preview -- the picker's "audition a sound before
  // saving" route (ADR.md entry 20). New section, appended at the very end
  // of the check sequence on purpose: the settings checks elsewhere in this file are
  // owned by a different slice of this work and are not touched here.
  //
  // The rule ("no check in it ever makes an audible sound") applies here exactly as
  // it does in test/check-notify.mjs: `afplay` is stubbed first on PATH, the exact
  // pattern that file already uses for `osascript`, so src/server.mjs's
  // `execFile('afplay', [filePath], ...)` resolves to the stub and nothing here ever
  // reaches the real player.
  // ===================================================================================

  // Two real names off THIS machine's /System/Library/Sounds (src/cues.mjs's own
  // "enumerated rather than hardcoded" rule, same reasoning test/check-notify.mjs
  // applies) -- two, not one, because the chorus check below needs to tell "the first
  // preview" and "the second preview" apart by which file each one named.
  const PREVIEW_CUES = cueNames().filter(n => n !== NO_CUE);
  assert.ok(PREVIEW_CUES.length >= 2, 'this machine needs at least 2 real sounds in /System/Library/Sounds for the preview checks');
  const [PREVIEW_CUE_A, PREVIEW_CUE_B] = PREVIEW_CUES;

  const STUB_AFPLAY = `#!/usr/bin/env node
import fs from 'node:fs';
const log = process.env.STUB_AFPLAY_LOG;
// The handler before the start line: a kill that lands once 'start:' is logged is logged too.
process.on('SIGTERM', () => {
  fs.appendFileSync(log, 'term:' + JSON.stringify(process.argv.slice(2)) + '\\n');
  process.exit(0);
});
fs.appendFileSync(log, 'start:' + JSON.stringify(process.argv.slice(2)) + '\\n');
if (process.env.STUB_AFPLAY_DURATION_MS === 'until-killed') {
  // Plays until a signal ends it, however long the kill takes to come; it leaves only once
  // orphaned, when the check process that spawned it is gone.
  const parent = process.ppid;
  setInterval(() => { if (process.ppid !== parent) process.exit(0); }, 1000);
} else {
  setTimeout(() => process.exit(0), Number(process.env.STUB_AFPLAY_DURATION_MS || '0'));
}
`;

  const previewStubDir = mkdtempSync(path.join(tmpdir(), 'claude-board-preview-stub-'));
  // { mode: 0o755 } at creation -- no separate chmod call needed, same effect.
  writeFileSync(path.join(previewStubDir, 'afplay'), STUB_AFPLAY, { mode: 0o755 });

  function readPreviewLines(logPath) {
    if (!existsSync(logPath)) return [];
    return readFileSync(logPath, 'utf8').trim().split('\n').filter(Boolean);
  }
  /** Put the `afplay` stub first on PATH for `fn`, through test/support.mjs's `withEnv`,
   * which restores whatever was there before (including "was absent") afterwards. */
  function withAfplayStub(logPath, durationMs, fn) {
    return withEnv({
      PATH: `${previewStubDir}:${process.env.PATH}`,
      STUB_AFPLAY_LOG: logPath,
      STUB_AFPLAY_DURATION_MS: durationMs,
    }, fn);
  }

  await check('PREVIEW: a valid cue answers 200 {ok:true} and plays that cue\'s file directly, bypassing Notification Center entirely', async () => {
    const log = freshLog(previewStubDir, 'afplay-invocations');
    await withAfplayStub(log, 200, async () => {
      const r = await fetch(`${base}/api/pomodoro/preview`, {
        method: 'POST',
        headers: writeHeaders(SECRET),
        body: JSON.stringify({ cue: PREVIEW_CUE_A }),
      });
      assert.equal(r.status, 200);
      assert.deepEqual(await r.json(), { ok: true });
      const lines = await waitForCount(() => readPreviewLines(log), 1);
      assert.equal(lines.length, 1, 'exactly one afplay invocation');
      const [argv] = JSON.parse(lines[0].slice('start:'.length));
      assert.equal(argv, `/System/Library/Sounds/${PREVIEW_CUE_A}.aiff`, 'the file played must be the named cue\'s own file');
    });
  });

  await check('PREVIEW: cue "None" answers 200 {ok:true} and plays nothing', async () => {
    const log = freshLog(previewStubDir, 'afplay-invocations');
    await withAfplayStub(log, 200, async () => {
      const r = await fetch(`${base}/api/pomodoro/preview`, {
        method: 'POST',
        headers: writeHeaders(SECRET),
        body: JSON.stringify({ cue: NO_CUE }),
      });
      assert.equal(r.status, 200);
      assert.deepEqual(await r.json(), { ok: true });
      await sleep(200);
      assert.deepEqual(readPreviewLines(log), [], 'afplay must never be invoked for None');
    });
  });

  await check('PREVIEW: a value isCue() refuses is a 400 naming the "cue" field, matching the shape a bad duration is refused in', async () => {
    const log = freshLog(previewStubDir, 'afplay-invocations');
    await withAfplayStub(log, 200, async () => {
      const cases = [
        [{ cue: 'definitely not a real sound' }, 'a name off the closed set'],
        [{ cue: 'none' }, 'wrong case is not the same string as None'],
        [{}, 'cue missing entirely'],
        [{ cue: 123 }, 'a non-string cue'],
        [{ cue: null }, 'a null cue'],
      ];
      for (const [body, why] of cases) {
        const r = await fetch(`${base}/api/pomodoro/preview`, { method: 'POST', headers: writeHeaders(SECRET), body: JSON.stringify(body) });
        assert.equal(r.status, 400, `${why}: ${JSON.stringify(body)} must be rejected with 400`);
        const j = await r.json();
        assert.match(j.error, /cue/, `the 400 must name the "cue" field for ${JSON.stringify(body)}`);
      }
      await sleep(200);
      assert.deepEqual(readPreviewLines(log), [], 'no rejected body may ever reach afplay');
    });
  });

  await check('PREVIEW: reads and writes nothing -- pomodoro.json is byte-for-byte unchanged across a preview', async () => {
    const before = readPomodoroDoc(home);
    const log = freshLog(previewStubDir, 'afplay-invocations');
    await withAfplayStub(log, 200, async () => {
      const r = await fetch(`${base}/api/pomodoro/preview`, {
        method: 'POST',
        headers: writeHeaders(SECRET),
        body: JSON.stringify({ cue: PREVIEW_CUE_B }),
      });
      assert.equal(r.status, 200);
      await waitForCount(() => readPreviewLines(log), 1);
    });
    const after = readPomodoroDoc(home);
    assert.deepEqual(after, before, 'a preview must never touch pomodoro.json -- it is an audition, not a setting');
  });

  await check('PREVIEW: plays even with settings.notify off -- the notify toggle gates the boundary cue, never the picker\'s own audition', async () => {
    const doc = readPomodoroDoc(home);
    writePomodoroDoc({ ...doc, settings: { ...doc.settings, notify: false } }, home);
    const log = freshLog(previewStubDir, 'afplay-invocations');
    try {
      await withAfplayStub(log, 200, async () => {
        const r = await fetch(`${base}/api/pomodoro/preview`, {
          method: 'POST',
          headers: writeHeaders(SECRET),
          body: JSON.stringify({ cue: PREVIEW_CUE_A }),
        });
        assert.equal(r.status, 200, 'notify: false must not refuse a preview');
        const lines = await waitForCount(() => readPreviewLines(log), 1);
        assert.equal(lines.length, 1, 'notify: false must not silence a preview -- only the boundary cue is gated by it');
      });
    } finally {
      // Restore, so a later check in this file that reads settings.notify is not left
      // looking at a value THIS check changed.
      writePomodoroDoc({ ...readPomodoroDoc(home), settings: { ...readPomodoroDoc(home).settings, notify: doc.settings.notify } }, home);
    }
  });

  await check('PREVIEW: the cookie alone may preview, joining POMODORO_COOKIE_ACTIONS (src/server.mjs)', async () => {
    const cookie = sessionCookieHeader(SECRET);
    const cookieHeaders = {
      origin: `http://127.0.0.1:${port}`,
      'sec-fetch-site': 'same-origin',
      cookie,
      'content-type': 'application/json',
    };
    const log = freshLog(previewStubDir, 'afplay-invocations');
    await withAfplayStub(log, 200, async () => {
      const r = await rawRequest(port, 'POST', '/api/pomodoro/preview', {
        headers: cookieHeaders,
        body: JSON.stringify({ cue: PREVIEW_CUE_A }),
      });
      assert.equal(r.status, 200, 'the cookie alone must be able to preview a cue');
      await waitForCount(() => readPreviewLines(log), 1);
    });
  });

  await check('PREVIEW: POST /api/pomodoro/preview refuses a request with no credential at all', async () => {
    const r = await rawRequest(port, 'POST', '/api/pomodoro/preview', {
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ cue: PREVIEW_CUE_A }),
    });
    assert.equal(r.status, 401, 'a preview request holding no credential must be refused, exactly like every other pomodoro write');
  });

  await check('NOTIFY TEST: POST /api/pomodoro/notifyTest refuses a request with no credential at all', async () => {
    // Only the refusal is checked here, deliberately. The 200 path raises a real banner
    // -- notifyTest ignores settings.notify by design, so this file's usual `notify:
    // false` guard cannot keep it silent, and this file stubs no PATH. That half lives
    // in test/check-notify.mjs, which stubs osascript properly. A 401 is decided before
    // the handler runs, so nothing fires from here.
    const r = await rawRequest(port, 'POST', '/api/pomodoro/notifyTest', {});
    assert.equal(r.status, 401, 'an uncredentialled request must never be able to raise a banner on the reader\'s machine');
  });

  await check('PREVIEW: a rapid second preview kills the first rather than overlapping into a chorus', async () => {
    const log = freshLog(previewStubDir, 'afplay-invocations');
    // Each stub plays until killed: if the kill below silently stopped happening, the
    // first stub stays alive and this check fails on the missing 'term:' line; and a kill
    // that is merely slow under load still finds the stub there to kill.
    await withAfplayStub(log, 'until-killed', async () => {
      const first = await fetch(`${base}/api/pomodoro/preview`, {
        method: 'POST',
        headers: writeHeaders(SECRET),
        body: JSON.stringify({ cue: PREVIEW_CUE_A }),
      });
      assert.equal(first.status, 200);
      await waitForCount(() => readPreviewLines(log), 1); // the first stub is confirmed running before the second fires

      const second = await fetch(`${base}/api/pomodoro/preview`, {
        method: 'POST',
        headers: writeHeaders(SECRET),
        body: JSON.stringify({ cue: PREVIEW_CUE_B }),
      });
      assert.equal(second.status, 200);

      const lines = await waitForCount(() => readPreviewLines(log), 3, { timeoutMs: 10_000 }); // start:A, term:A, start:B
      assert.ok(lines.some(l => l.startsWith('term:') && l.includes(PREVIEW_CUE_A)),
        `the FIRST preview (${PREVIEW_CUE_A}) must have been killed once the second one started -- got: ${JSON.stringify(lines)}`);
      assert.ok(lines.some(l => l.startsWith('start:') && l.includes(PREVIEW_CUE_B)),
        `the SECOND preview (${PREVIEW_CUE_B}) must have started -- got: ${JSON.stringify(lines)}`);
      assert.ok(!lines.some(l => l.startsWith('term:') && l.includes(PREVIEW_CUE_B)),
        'the second preview must still be the one considered "in flight" -- nothing has killed IT yet');

      // Cleanup: kill the still-running second stub too, via the same mechanism (any
      // preview call kills whatever is playing first) rather than leaving it playing past
      // this check.
      const cleanup = await fetch(`${base}/api/pomodoro/preview`, {
        method: 'POST',
        headers: writeHeaders(SECRET),
        body: JSON.stringify({ cue: NO_CUE }),
      });
      assert.equal(cleanup.status, 200);
      const finalLines = await waitForCount(() => readPreviewLines(log), 4, { timeoutMs: 10_000 }); // + term:B
      assert.ok(finalLines.some(l => l.startsWith('term:') && l.includes(PREVIEW_CUE_B)), 'cleanup must have killed the second stub in turn');
    });
  });

  // --- sessions: the watcher's snapshot, tab cards, a round naming its session (ADR 131)

  const TAB_START = '2026-10-29T11:10:15Z';
  const tabSession = fields => ({
    id: 'tab-0001', pid: 61001, procStart: TAB_START, kind: 'interactive', jobId: null, cwd: '/Users/pm/work/tab-repo',
    login: '/Users/pm/.claude-a', name: '/grill the tab', status: 'idle', reason: null, ...fields,
  });
  const postSnapshot = (sessions, { intervalMs = 30_000, headers = writeHeaders(SECRET) } = {}) =>
    rawRequest(port, 'POST', '/api/sessions', { headers, body: JSON.stringify({ intervalMs, sessions }) });
  const missionsRead = async () => (await fetch(`${base}/api/missions`)).json();
  const tabOf = (overview, id) => overview.tabs.find(t => t.id === id);
  const cookieWrite = { 'content-type': 'application/json', cookie: sessionCookieHeader(SECRET) };
  const questionRound = { title: 'a tab asks', blocks: [{ kind: 'question', prompt: 'Go?', widget: 'single', options: [{ label: 'Yes' }] }] };

  await check('POST /api/sessions takes the secret alone: the cookie or no credential is a 401 that lists nothing', async () => {
    const fresh = tabSession({ id: 'gate-tab' });
    for (const headers of [cookieWrite, { 'content-type': 'application/json' }]) {
      const r = await postSnapshot([fresh], { headers });
      assert.equal(r.status, 401);
    }
    assert.equal(tabOf(await missionsRead(), 'gate-tab'), undefined);
    const ok = await postSnapshot([fresh]);
    assert.equal(ok.status, 200, ok.body);
    assert.deepEqual(JSON.parse(ok.body).sessions, 1);
  });

  await check('a snapshot shows as tab cards on GET /api/missions at once; a round posted naming a tab\'s process puts it in Needs you with its round\'s link, counted in counts.needsYou; answered, it waits again', async () => {
    const baseline = (await missionsRead()).counts.needsYou;
    const posted = await postSnapshot([
      tabSession({ id: 'tab-busy', pid: 61002, status: 'busy', name: 'fix the flaky test' }),
      tabSession({ id: 'tab-asks', pid: 61003 }),
    ]);
    assert.equal(posted.status, 200, posted.body);
    const before = await missionsRead();
    assert.deepEqual(before.tabs.map(t => [t.id, t.state, t.yourTurn]), [['tab-busy', 'working', false], ['tab-asks', 'waiting', true]]);
    assert.deepEqual(tabOf(before, 'tab-asks'), {
      id: 'tab-asks', kind: 'interactive', jobId: null, cwd: '/Users/pm/work/tab-repo', folder: 'tab-repo', login: '/Users/pm/.claude-a',
      name: '/grill the tab', command: '/grill', state: 'waiting', yourTurn: true, reason: null,
      blockedOn: null, lastActiveAt: null, leavesAt: null, rounds: [], orders: [],
    });
    assert.equal(before.watcher.up, true);
    assert.ok(Date.parse(before.watcher.lastAt) > Date.now() - 60_000, `lastAt is the snapshot's time: ${before.watcher.lastAt}`);
    assert.equal(before.counts.needsYou, baseline, 'a working or waiting tab counts nowhere');

    const round = await postBoard(port, SECRET, { ...questionRound, session: { pid: 61003, procStart: TAB_START } });
    assert.deepEqual(readBoard(round.boardId, home).session, { pid: 61003, procStart: TAB_START, id: 'tab-asks' });
    const asking = await missionsRead();
    assert.equal(tabOf(asking, 'tab-asks').state, 'needs-you');
    assert.deepEqual(tabOf(asking, 'tab-asks').rounds, [{ board: round.boardId, round: 1, url: `http://127.0.0.1:${port}/b/${round.boardId}` }]);
    assert.equal(tabOf(asking, 'tab-busy').state, 'working');
    assert.equal(asking.counts.needsYou, baseline + 1);

    const qid = readBoard(round.boardId, home).blocks[0].id;
    const sent = await fetch(`${base}/api/board/${round.boardId}/submit`, {
      method: 'POST', headers: writeHeaders(SECRET),
      body: JSON.stringify({ round: 1, action: 'send', answers: [{ id: qid, status: 'answered', choice: 'Yes', note: '' }], comments: [] }),
    });
    assert.equal(sent.status, 200);
    const answered = await missionsRead();
    assert.equal(tabOf(answered, 'tab-asks').state, 'waiting');
    assert.equal(answered.counts.needsYou, baseline);
  });

  await check('a board post\'s session must be a positive pid and a UTC process start: anything else is a 400 that writes no board', async () => {
    const before = storeListing();
    for (const session of [{ pid: 0, procStart: TAB_START }, { pid: 61001, procStart: '2026-10-29 11:10:15' }, { pid: 61001, procStart: '2026-10-29T13:10:15+02:00' },
      { pid: 61001, procStart: TAB_START, id: 'tab-0001' }, 'tab-0001']) {
      const r = await rawRequest(port, 'POST', '/api/board', { headers: writeHeaders(SECRET), body: JSON.stringify({ ...questionRound, session }) });
      assert.equal(r.status, 400, `${JSON.stringify(session)}: ${r.body}`);
    }
    assert.deepEqual(storeListing(), before);
  });

  await check('a board keeps the session that first posted to it: a later round from that process fills the id once the watcher lists it, or takes its new id once it resumed in place, and a round from another process moves nothing', async () => {
    await postSnapshot([]);
    const first = await postBoard(port, SECRET, { ...questionRound, session: { pid: 61010, procStart: TAB_START } });
    assert.deepEqual(readBoard(first.boardId, home).session, { pid: 61010, procStart: TAB_START, id: null }, 'no listed session: no id');
    await postSnapshot([tabSession({ id: 'tab-late', pid: 61010 }), tabSession({ id: 'tab-other', pid: 61011 })]);
    const linked = await missionsRead();
    assert.equal(tabOf(linked, 'tab-late').state, 'needs-you', 'a board with no id links by pid and process start');
    await postBoard(port, SECRET, { boardId: first.boardId, ...questionRound, session: { pid: 61010, procStart: TAB_START } });
    assert.deepEqual(readBoard(first.boardId, home).session, { pid: 61010, procStart: TAB_START, id: 'tab-late' });
    // `/resume` inside the same process: the watcher lists that process under a new id.
    await postSnapshot([tabSession({ id: 'tab-late-resumed', pid: 61010 }), tabSession({ id: 'tab-other', pid: 61011 })]);
    await postBoard(port, SECRET, { boardId: first.boardId, ...questionRound, session: { pid: 61010, procStart: TAB_START } });
    assert.deepEqual(readBoard(first.boardId, home).session, { pid: 61010, procStart: TAB_START, id: 'tab-late-resumed' });
    await postBoard(port, SECRET, { boardId: first.boardId, ...questionRound, session: { pid: 61011, procStart: TAB_START } });
    assert.deepEqual(readBoard(first.boardId, home).session, { pid: 61010, procStart: TAB_START, id: 'tab-late-resumed' });
    const after = await missionsRead();
    assert.equal(tabOf(after, 'tab-other').state, 'waiting');
    // Settle the board so later checks start from no open round.
    await fetch(`${base}/api/board/${first.boardId}/abandon`, { method: 'POST', headers: writeHeaders(SECRET), body: '{}' });
  });

  await check('a session bound to a mission is no tab card', async () => {
    const bound = 'cafe0123-4567-4000-8000-000000000000';
    assert.equal((await rawRequest(port, 'POST', '/api/mission/TAB_BOUND/launch', { headers: writeHeaders(SECRET), body: JSON.stringify({ phase: 'direct' }) })).status, 200);
    assert.equal((await rawRequest(port, 'POST', '/api/mission/TAB_BOUND/session', { headers: writeHeaders(SECRET), body: JSON.stringify({ pid: process.pid, id: bound }) })).status, 200);
    await postSnapshot([tabSession({ id: bound, pid: process.pid }), tabSession({ id: 'tab-hand' })]);
    assert.deepEqual((await missionsRead()).tabs.map(t => t.id), ['tab-hand']);
  });

  await check('a tab card\'s stop and comment orders are taken with the cookie, acked once with the secret alone, and go with their session', async () => {
    await postSnapshot([tabSession({ id: 'tab-orders' })]);
    const order = (body, headers = cookieWrite, id = 'tab-orders') => rawRequest(port, 'POST', `/api/session/${id}/order`, { headers, body: JSON.stringify(body) });
    const stop = await order({ kind: 'stop' });
    assert.equal(stop.status, 200, stop.body);
    const stopOrder = JSON.parse(stop.body).order;
    assert.match(stopOrder.id, /^o_[0-9a-f]{16}$/);
    assert.deepEqual(Object.keys(stopOrder).sort(), ['at', 'id', 'kind']);
    assert.equal((await order({ kind: 'comment', text: 'wrap up' })).status, 200);
    assert.equal((await order({ kind: 'comment' })).status, 400, 'a comment needs its text');
    assert.equal((await order({ kind: 'stop' }, cookieWrite, 'tab-nobody')).status, 404);
    assert.deepEqual(tabOf(await missionsRead(), 'tab-orders').orders.map(o => [o.kind, o.text]), [['stop', undefined], ['comment', 'wrap up']]);

    const ackPath = `/api/session/tab-orders/order/${stopOrder.id}/ack`;
    assert.equal((await rawRequest(port, 'POST', ackPath, { headers: cookieWrite, body: '{}' })).status, 401, 'the ack is the Master Chief\'s');
    const acked = JSON.parse((await rawRequest(port, 'POST', ackPath, { headers: writeHeaders(SECRET), body: '{}' })).body).order;
    assert.ok(acked.relayedAt);
    const again = JSON.parse((await rawRequest(port, 'POST', ackPath, { headers: writeHeaders(SECRET), body: '{}' })).body).order;
    assert.equal(again.relayedAt, acked.relayedAt, 'a repeat keeps the first relayedAt');

    await postSnapshot([]);
    await postSnapshot([tabSession({ id: 'tab-orders' })]);
    assert.deepEqual(tabOf(await missionsRead(), 'tab-orders').orders, [], 'a session that left the list took its orders');
  });

  await check('a snapshot changing the tabs publishes missions on the daemon-wide stream and a repeat does not; two intervals with no snapshot read the watcher down, published, its cards gone', async () => {
    const events = [];
    let pending = '';
    const req = http.request({ host: '127.0.0.1', port, method: 'GET', path: '/api/events', headers: { host: `127.0.0.1:${port}`, [SECRET_HEADER]: SECRET } }, res => {
      res.setEncoding('utf8');
      res.on('data', chunk => {
        pending += chunk;
        const frames = pending.split('\n\n');
        pending = frames.pop();
        for (const frame of frames) {
          const name = /^event: (.+)$/m.exec(frame);
          const data = /^data: (.*)$/m.exec(frame);
          if (name && name[1] === 'missions' && data) events.push(JSON.parse(data[1]));
        }
      });
    });
    req.on('error', () => {});
    req.end();
    try {
      await sleep(200);
      await postSnapshot([tabSession({ id: 'tab-stream-a' })], { intervalMs: 1_000 });
      await waitForCount(() => events, 1);
      await postSnapshot([tabSession({ id: 'tab-stream-a' })], { intervalMs: 1_000 });
      await postSnapshot([tabSession({ id: 'tab-stream-b' })], { intervalMs: 1_000 });
      await waitForCount(() => events, 2);
      assert.equal(events.length, 2, 'the repeat published nothing');
      assert.deepEqual(events.map(e => e.key), [null, null]);
      const down = await waitForCount(async () => ((await missionsRead()).watcher.up ? [] : [1]), 1, { timeoutMs: 5_000, intervalMs: 100 });
      assert.equal(down.length, 1);
      const read = await missionsRead();
      assert.equal(read.watcher.up, false);
      assert.deepEqual(read.tabs, []);
      await waitForCount(() => events, 3);
    } finally {
      req.destroy();
    }
  });

  await check('a tab\'s name and a blocked job\'s reason reach no file under the store, no daemon log line and no notification, while GET /api/missions shows them', async () => {
    const work = mkdtempSync(path.join(tmpdir(), 'claude-board-canary-'));
    const canaryHome = path.join(work, 'home');
    mkdirSync(canaryHome);
    const canarySecret = 'c'.repeat(64);
    writeFileSync(path.join(canaryHome, 'secret'), `${canarySecret}\n`, { mode: 0o600 });
    const stubDir = path.join(work, 'stub-bin');
    writeStub(stubDir, 'osascript', STUB_OSASCRIPT);
    const notifyLog = path.join(work, 'osascript.log');
    const wantPort = await freePort();
    const child = spawn(process.execPath, [path.join(checkoutRoot, 'bin', 'daemon.mjs')], {
      env: {
        ...process.env, PATH: `${stubDir}:${process.env.PATH}`, STUB_OSASCRIPT_LOG: notifyLog,
        CLAUDE_BOARD_HOME: canaryHome, CLAUDE_BOARD_SECRET_FILE: path.join(canaryHome, 'secret'), CLAUDE_BOARD_PORT: String(wantPort),
        CLAUDE_BOARD_STRANDED_GRACE_MS: '200', CLAUDE_BOARD_MISSION_WATCH_MS: '200',
      },
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    let out = '';
    child.stdout.on('data', c => { out += c; });
    child.stderr.on('data', c => { out += c; });
    try {
      await waitForCount(() => (/daemon listening on 127\.0\.0\.1:\d+/.test(out) ? [1] : []), 1, { timeoutMs: 15_000 });
      const name = 'TABNAME-CANARY review the client file';
      const reason = 'REASON-CANARY need you at browser';
      const snapshot = {
        intervalMs: 30_000,
        sessions: [
          tabSession({ id: 'tab-canary', name }),
          tabSession({ id: 'job-canary', pid: null, procStart: null, kind: 'bg', jobId: 'deadbeef', name: null, status: 'blocked', reason }),
        ],
      };
      const refused = await rawRequest(wantPort, 'POST', '/api/sessions', {
        headers: writeHeaders(canarySecret), body: JSON.stringify({ ...snapshot, sessions: [...snapshot.sessions, tabSession({ id: 'tab-canary', name })] }),
      });
      assert.equal(refused.status, 400);
      assert.ok(!refused.body.includes('CANARY'), `a refusal echoes no name: ${refused.body}`);
      assert.equal((await rawRequest(wantPort, 'POST', '/api/sessions', { headers: writeHeaders(canarySecret), body: JSON.stringify(snapshot) })).status, 200);
      const round = await postBoard(wantPort, canarySecret, { ...questionRound, cwd: work, session: { pid: 61001, procStart: TAB_START } });
      assert.equal((await rawRequest(wantPort, 'POST', '/api/mission/NAMED_WORK', { headers: writeHeaders(canarySecret), body: '{}' })).status, 200);
      await postBoard(wantPort, canarySecret, { ...questionRound, mission: 'NAMED_WORK' });
      const shown = JSON.parse((await rawRequest(wantPort, 'GET', '/api/missions', { headers: { [SECRET_HEADER]: canarySecret } })).body);
      assert.deepEqual(shown.tabs.map(t => [t.id, t.state, t.name, t.reason]), [['tab-canary', 'needs-you', name, null], ['job-canary', 'needs-you', null, reason]]);
      const page = await rawRequest(wantPort, 'GET', '/', { headers: { [SECRET_HEADER]: canarySecret } });
      assert.equal(page.status, 200);
      // The round's banner (the stranded rule's, its grace cut to 200 ms) is a notification
      // the daemon did raise, so the grep below reads a log that holds one.
      await waitForCount(() => readJsonLines(notifyLog), 1, { timeoutMs: 10_000 });
      assert.equal(readBoard(round.boardId, canaryHome).session.id, 'tab-canary');
    } finally {
      child.kill('SIGTERM');
      await new Promise(resolve => (child.exitCode !== null ? resolve() : child.once('exit', resolve)));
    }
    const files = [...snapshotTree(canaryHome)];
    assert.ok(files.some(([file]) => file.startsWith('missions/')) && files.some(([file]) => file.startsWith('boards/')), 'the grep reads boards and missions');
    assert.deepEqual(files.filter(([, { bytes }]) => bytes.includes('CANARY')).map(([file]) => file), [], 'no store file holds a name or reason');
    assert.ok(!out.includes('CANARY'), `the daemon's log holds no name or reason:\n${out}`);
    assert.ok(!readFileSync(notifyLog, 'utf8').includes('CANARY'), 'no notification carries one');
    rmSync(work, { recursive: true, force: true });
  });

  rmSync(previewStubDir, { recursive: true, force: true });
}

runMain('http', main, {
  cleanup: () => {
    if (server) server.close();
    rmSync(home, { recursive: true, force: true });
  },
});
