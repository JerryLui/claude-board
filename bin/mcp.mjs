#!/usr/bin/env node
// stdio MCP shim, one per Claude Code session. Hand-rolled JSON-RPC 2.0 over
// newline-delimited JSON on stdin/stdout — zero dependencies, no MCP SDK.
// Exposes a single tool, `ask`: it posts a board to the shared daemon over HTTP,
// opens a tab on the thread's *first* board (and again on a later round only if
// no client is connected to it), and blocks on /api/board/:id/wait, emitting
// `notifications/progress` throughout so the MCP idle-abort timer never fires.
//
// The tab is opened on a one-time handoff, not on the board URL: reads are gated
// and this process is the only one holding the secret, so it is the
// only one that can hand the browser a credential. See `handoffUrl` below.
// See PROTOCOL.md "MCP surface" and "Detecting a session with no human in it".
//
// Two properties this file has to hold that are easy to lose:
//   * Every `ask` call is independent. Progress notifications, the wait and the
//     deadline are per call, never stored on the shared session — auto-backgrounding
//     means a second `ask` routinely runs while the first is still blocked, and a
//     call whose notifications get redirected dies to the MCP idle-abort timer.
//   * The daemon restarting is routine, not fatal. It restarts on a crash (KeepAlive),
//     on a kickstart, and on an ./install.sh run taking an update. The store is on disk
//     either way, so a wait that loses its socket
//     reattaches by board id instead of reporting a failure that strands answers.
//
// stdout carries protocol traffic ONLY. Every log line goes to stderr, or it
// corrupts the JSON-RPC stream.

import http from 'node:http';
import readline from 'node:readline';
import { spawn } from 'node:child_process';
import { existsSync, readFileSync } from 'node:fs';
import { createHash } from 'node:crypto';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { readSecret, secretPath, daemonPort, SECRET_HEADER } from '../src/secret.mjs';
import { HANDOFF_TOKEN_RE, recoveryCommand, shellQuote, DEFAULT_PORT, DEFAULT_WAIT_TIMEOUT_MS, WAIT_CEILING_MS, WATCH_INTERVAL_MS, waitCeilingMs } from '../src/handoff.mjs';
import { MAX_DRAINED_BYTES, postTooLargeMessage } from '../src/post-limit.mjs';
import { processStartUtc } from '../src/proc-start.mjs';
import { STATUS_TONES } from '../src/card-status.mjs';
import { PAGE_NAMES } from '../src/round-name.mjs';

// CLAUDE_BOARD_HOME/CLAUDE_BOARD_PORT are PROTOCOL.md's; the rest are additive env
// vars documented in PROTOCOL.md "MCP surface", never repurposing an existing name.

const PORT = daemonPort();
const BASE_URL = `http://127.0.0.1:${PORT}`;
// Since ADR 145 the wait follows the round's stored
// deadline, which the daemon stamps and the reviewer's activity moves; this is the cap
// only against a daemon from before that, which reports no deadline.
const TIMEOUT_MS = Number(process.env.CLAUDE_BOARD_TIMEOUT_MS) || DEFAULT_WAIT_TIMEOUT_MS;
// The shim outlives the round's deadline by this much, and only this much. Without a
// margin the shim fires at the same instant the daemon's poll does, aborts, and the
// daemon sees a dead client and returns early: its whole timeout branch unreachable, no
// `awaitExpired` broadcast, no timeout packet, and the round never closed. The deadline
// the reviewer and the agent are told about stays the daemon's.
//
// Proportional rather than a flat five seconds, because the checks drive the cap down
// to a few hundred milliseconds and a fixed margin would be the entire runtime there.
// 5% of the cap, ceilinged at the 5s a 50 minute wait wants (invisible against it, and
// far longer than loopback latency) and floored at 250ms -- the floor is about the
// daemon's resolution, not latency: `waitForRound` (src/server.mjs) polls the store
// every 120ms, so a margin under that lets the shim win again on a short cap.
const WAIT_GRACE_MS = Math.min(5_000, Math.max(250, Math.round(TIMEOUT_MS * 0.05)));
// The longest one `ask` blocks, however often the reviewer's activity moves the round's
// deadline (ADR 145): the daemon's own ceiling on such a wait (src/handoff.mjs) plus the
// grace above, for the reason the grace exists. The daemon's ceiling starts at its `/wait`
// entry, after this side's start, so a bare copy fired first, aborted the request and
// handed the agent an empty packet of this side's instead of the daemon's timeout packet.
const ASK_CEILING_MS = waitCeilingMs() + WAIT_GRACE_MS;
const PROGRESS_MS = Number(process.env.CLAUDE_BOARD_PROGRESS_MS) || 20_000; // ~20s cadence
const POST_TIMEOUT_MS = Number(process.env.CLAUDE_BOARD_POST_TIMEOUT_MS) || 10_000;
// How long the THREAD-CREATING post itself may run, as opposed to how long this call
// waits for it (POST_TIMEOUT_MS above). Longer on purpose: that one post carries no board
// id, so a response lost after the body went out leaves a board this process cannot name,
// and the retry the failure message invites mints a second board, thread and tab. Letting
// the post outlive the call that made it is what turns that retry back into one board --
// see postThisRound. Bounded, not absent: a post nobody is waiting for still has to end.
const CREATE_TIMEOUT_MS = Number(process.env.CLAUDE_BOARD_CREATE_TIMEOUT_MS) || POST_TIMEOUT_MS * 3;
const NO_OPEN = process.env.CLAUDE_BOARD_NO_OPEN === '1';
// A poster that runs this shim for one call and exits (PROTOCOL.md "MCP shim environment"):
// its next post is a new process the daemon cannot match to this one.
const ONE_SHOT = process.env.CLAUDE_BOARD_ONE_SHOT === '1';
const OPEN_CMD = process.env.CLAUDE_BOARD_OPEN_CMD || 'open';
// Overrides process.platform for canOpenTab() below ONLY -- there is no second OS on
// this machine to exercise the non-darwin branch on for real. Checks only, never set
// by a user, same footing as CLAUDE_BOARD_NO_OPEN just below it.
const ASSUME_PLATFORM = process.env.CLAUDE_BOARD_ASSUME_PLATFORM || process.platform;
// Reattach backoff after the daemon drops a held-open wait (crash restart / kickstart /
// install). Starts short because a launchd restart is back in well under
// a second, then doubles up to RETRY_MAX_MS so a longer outage is not a hot loop.
const RETRY_MS = Number(process.env.CLAUDE_BOARD_RETRY_MS) || 250;
const RETRY_MAX_MS = Number(process.env.CLAUDE_BOARD_RETRY_MAX_MS) || 2_000;

// The local secret, read ONCE at startup (see src/secret.mjs). This is what the daemon
// uses to tell this session's shim from any other local process: without it every
// write is refused with 401, so `ask` says so and posts nothing rather than failing
// somewhere deeper with a message about the daemon being broken.
const SECRET = readSecret();

// A session the Master Chief started in the background (PROTOCOL.md "MCP shim
// environment"): it passes `assertInteractive` as any declared client does, and opens no
// tab, since nobody is sitting at it; the board's own notification announces its rounds.
const BACKGROUND = process.env.CLAUDE_BOARD_CLIENT === 'background';

// The answer watch a `timeout` packet names (ADR 146), for Claude Code alone: it re-invokes a
// session when that session's background call ends, which is the whole wake. Codex and
// OpenCode declare themselves in CLAUDE_BOARD_CLIENT and have no such wake, so theirs name
// none. The port rides along off the default, as the recovery command's does.
const CLAUDE_CODE = !process.env.CLAUDE_BOARD_CLIENT || BACKGROUND;
const WATCH_BIN = path.join(path.dirname(fileURLToPath(import.meta.url)), 'watch.mjs');
function answerWatch(boardId, round) {
  if (!CLAUDE_CODE) return {};
  const cmd = `node ${shellQuote(WATCH_BIN)} --board ${boardId} --round ${round}`;
  return { watch: PORT === DEFAULT_PORT ? cmd : `CLAUDE_BOARD_PORT=${PORT} ${cmd}` };
}
function answerWatchText({ watch }) {
  return watch
    ? `\nAnswer watch: run \`${watch}\` as one background call, then end the turn. It checks every ` +
      `${WATCH_INTERVAL_MS / 1000} s for ${WAIT_CEILING_MS / 3_600_000} hours and exits once this round is sent, ` +
      `printing its answers; act on them once, as this round's.`
    : '';
}

// The mission tool's key rule: the store's `SAFE_MISSION_KEY` (src/store.mjs), spelled again
// here because importing the store pulls the page assets, the mermaid engine among them, into
// every shim. No environment names a mission: a board post names its session (below), and
// the daemon links the board to the mission that session joined (ADR 141), or to the one
// `ask` names (ADR 169).
const MISSION_KEY_RE = /^[A-Za-z0-9_-]{1,80}$/;

/** The `mission` an `ask` names, sent as given: the daemon refuses a key that is malformed,
 * stored under no mission, or not the posting session's own, naming it (ADR 169). */
function missionField(mission) {
  return mission === undefined || mission === null ? {} : { mission };
}

/** The folder a post names: this process's, or none once it is gone (a worktree removed after
 * its merge, which `process.cwd()` still answers with). A post naming none reads from its
 * board's folder, so the session keeps posting, and the daemon never answers by whether a
 * path exists. */
function postCwd() {
  const cwd = process.cwd();
  return existsSync(cwd) ? cwd : undefined;
}

// The agent session this shim runs under, carried on every board post so the daemon links
// the board's open round to that session's entry on Flow (ADR 131). Claude Code spawns the shim
// directly, so the parent process is the `claude` process itself. Its start is read once,
// on the first post, as `TZ=UTC ps -o lstart=` prints it in the C locale, the reading the
// session watcher matches on. A start that cannot be read sends no `session` at all, never
// a failed post.
let sessionFieldCache = null;
function sessionField() {
  if (!sessionFieldCache) {
    const procStart = processStartUtc(process.ppid);
    sessionFieldCache = procStart ? { session: { pid: process.ppid, procStart } } : {};
  }
  return sessionFieldCache;
}

function readPkgVersion() {
  try {
    const here = path.dirname(fileURLToPath(import.meta.url));
    const pkg = JSON.parse(readFileSync(path.join(here, '..', 'package.json'), 'utf8'));
    return pkg.version || '0.0.0';
  } catch {
    return '0.0.0';
  }
}
const PKG_VERSION = readPkgVersion();

function logErr(...args) {
  console.error('[claude-board mcp]', ...args);
}

// ---------------------------------------------------------------------------
// Detecting a session with no human in it. PROTOCOL.md "Detecting a session
// with no human in it": an allowlist on CLAUDE_CODE_ENTRYPOINT that fails
// closed, plus the CLAUDE_BOARD_HEADLESS=1 override. Measured on Claude Code
// 2.1.220: `claude -p` exports sdk-cli, an interactive terminal exports cli.
// Codex and OpenCode export nothing an MCP server can read, so their
// registrations (install.sh step 5) declare it: CLAUDE_BOARD_CLIENT names the
// client, and a non-empty value passes. ADR.md entry 116.
// ---------------------------------------------------------------------------

const INTERACTIVE_ENTRYPOINTS = new Set(['cli', 'vscode', 'jetbrains', 'ide', 'claude-desktop', 'claude-desktop-3p']);

class ToolError extends Error {}

function assertInteractive() {
  if (process.env.CLAUDE_BOARD_HEADLESS === '1') {
    throw new ToolError(headlessRefusalMessage('CLAUDE_BOARD_HEADLESS=1 is set'));
  }
  const entrypoint = process.env.CLAUDE_CODE_ENTRYPOINT;
  if (!(entrypoint && INTERACTIVE_ENTRYPOINTS.has(entrypoint)) && !process.env.CLAUDE_BOARD_CLIENT) {
    throw new ToolError(headlessRefusalMessage(
      `CLAUDE_CODE_ENTRYPOINT=${entrypoint ?? '(unset)'} is not one of ${[...INTERACTIVE_ENTRYPOINTS].join(', ')}, and CLAUDE_BOARD_CLIENT is unset`
    ));
  }
}

function headlessRefusalMessage(reason) {
  return (
    `ask refused: no human appears to be watching this session (${reason}). ` +
    `A board is never posted where no human is watching. Nothing was posted or written. ` +
    `If this is an unattended run (a scheduled routine, /nightly, /loop, codex exec, opencode run), it must not call ` +
    `ask — set CLAUDE_BOARD_HEADLESS=1, disable the server for that run, or avoid the board entirely.`
  );
}

/** Whether this environment could possibly open a tab at all -- independent of
 * whether opening is administratively suppressed (NO_OPEN, used by assertCanOpenTab
 * and openBoardTab below). True on macOS, where the `open` command always exists, or
 * anywhere CLAUDE_BOARD_OPEN_CMD names an explicit opener; false otherwise. */
function canOpenTab() {
  return ASSUME_PLATFORM === 'darwin' || Boolean(process.env.CLAUDE_BOARD_OPEN_CMD);
}

/** The third refusal trigger, the VPS case: CLAUDE_CODE_ENTRYPOINT=cli and a reachable
 * daemon both look fine over SSH, but `openBoardTab` below silently no-ops on non-darwin
 * with no CLAUDE_BOARD_OPEN_CMD, so nothing on that machine can put a tab in front of
 * anyone. Unrefused, that posts a board nobody can see and blocks the full wall-clock cap
 * with nothing to report; refused here it is loud, before anything is posted, the same
 * shape as the headless refusal above.
 *
 * Deliberately NOT triggered by CLAUDE_BOARD_NO_OPEN=1, and that relationship is the
 * design rather than an oversight. NO_OPEN is documented (PROTOCOL.md "MCP shim
 * environment") as "checks only; never set by a user": it means "opening is deliberately
 * suppressed for this run", never "no way to open exists". Getting it backwards breaks
 * something real either way -- refusing through NO_OPEN=1 fails every check in this suite
 * that never touches a browser, while ignoring NO_OPEN entirely would make an
 * opening-suppressed check indistinguishable from a genuinely tab-less VPS. */
function assertCanOpenTab() {
  if (NO_OPEN) return;
  if (canOpenTab()) return;
  throw new ToolError(
    `ask refused: this session cannot open a browser tab (platform is '${ASSUME_PLATFORM}' and ` +
    `CLAUDE_BOARD_OPEN_CMD is not set, so nothing on this machine can show a human the board). ` +
    `A board is never posted where no human can see it. Nothing was posted or written. ` +
    `If this is expected (an SSH session on a machine with no display), set ` +
    `CLAUDE_BOARD_HEADLESS=1 and use the terminal for this session instead of ask; ` +
    `otherwise set CLAUDE_BOARD_OPEN_CMD to a command that can put the URL in front of a human.`
  );
}

// ---------------------------------------------------------------------------
// HTTP client to the daemon. Plain node:http, not fetch/undici: undici's
// default headersTimeout/bodyTimeout (5 minutes) would kill the /wait call
// long before the wall-clock cap (TIMEOUT_MS above). http.request has no
// such default.
// ---------------------------------------------------------------------------

function httpJson(method, urlStr, body, { timeoutMs, signal } = {}) {
  return new Promise((resolve, reject) => {
    const u = new URL(urlStr);
    const data = body != null ? JSON.stringify(body) : null;
    // The daemon cuts a body past MAX_DRAINED_BYTES off with no answer, which would read
    // here as a daemon gone away; such a body is refused before any of it is sent.
    const bytes = data ? Buffer.byteLength(data) : 0;
    if (bytes > MAX_DRAINED_BYTES) return reject(Object.assign(new Error(postTooLargeMessage(bytes)), { tooLarge: true }));
    const req = http.request({
      hostname: u.hostname,
      port: u.port,
      path: u.pathname + u.search,
      method,
      headers: {
        host: u.host,
        'content-type': 'application/json',
        // On every call, not just the writes: a route that starts requiring it later
        // must not silently start failing, and a header on a GET costs nothing.
        ...(SECRET ? { [SECRET_HEADER]: SECRET } : {}),
        ...(data ? { 'content-length': bytes } : {}),
      },
      signal,
    }, res => {
      const chunks = [];
      res.on('data', c => chunks.push(c));
      res.on('end', () => {
        const text = Buffer.concat(chunks).toString('utf8');
        let json;
        try {
          json = text ? JSON.parse(text) : {};
        } catch (err) {
          return reject(new Error(`invalid JSON response from daemon: ${err.message}`));
        }
        if (res.statusCode >= 400) {
          return reject(Object.assign(new Error(json.error || `daemon responded ${res.statusCode}`), { statusCode: res.statusCode, body: json }));
        }
        resolve(json);
      });
    });
    if (timeoutMs) {
      req.setTimeout(timeoutMs, () => req.destroy(new Error('daemon request timed out')));
    }
    req.on('error', err => {
      if (err.name === 'AbortError') return; // caller-initiated abort, not a failure to report
      // Did the request actually go out? A socket that died before the body was flushed
      // wrote nothing; one that died after may have been fully applied by the daemon,
      // which is a difference the caller's error message has to respect rather than
      // guess at.
      reject(Object.assign(err, { requestSent: req.writableFinished === true }));
    });
    if (data) req.write(data);
    req.end();
  });
}

function findBoardHint() {
  return `Look for it first on the board index at ${BASE_URL}/ (or in a tab that may have opened).`;
}

function oneShotText() {
  return `This poster runs once per post, so posting again is a new process the daemon cannot match ` +
    `to this one: if this post landed, or still lands, posting again makes a second board and tab. ${findBoardHint()}`;
}

/** `sent`: a connection that died after the body went out may have applied the whole round
 * (the daemon is synchronous once the body is read), so "nothing was posted" would be false
 * there. A thread-creating post has no board to scope its requestId to, so the daemon
 * recognises a repeat of it only under src/server.mjs `firstPostRepeat`; `createRetry`
 * (postThisRound) says what the caller's next call does: `joins` the first post's board,
 * `may` make a second (the daemon still lands a bound session's fresh post on its mission's
 * board), or makes one if the first landed, from a `one-shot` poster or an `unmatched` post
 * naming no session. */
function daemonUnreachableMessage(err, { sent = false } = {}) {
  // A post this call gave up on but did not cancel: the connection is alive (a dead one
  // would have failed, not run late), so this is a slow daemon, not an absent one — and
  // the revive command every other branch ends with would kill the very post that is still
  // going. Nothing to revive, one thing to do.
  if (err && err.createStillInFlight) {
    const noRestart = `Do not restart the daemon: that kills the post still going.`;
    return [
      `claude-board did not answer this board post in time (${err.code || err.message}).`,
      err.createRetry === 'joins'
        ? `The post had already gone out and is STILL RUNNING here. Call ask again with the same ` +
          `arguments: it waits that post out and pushes this round into whatever board it made. Do ` +
          `not pass fresh, and do not restart the daemon — either one turns this into a second board.`
        : err.createRetry === 'one-shot'
          ? `The post had already gone out and is STILL RUNNING, so a board may already exist or still appear. ${oneShotText()} ${noRestart}`
          : `The post had already gone out and is STILL RUNNING here, so a board may already exist. ` +
            `Calling ask again with the same arguments while it runs waits it out and pushes this round ` +
            `into the board it made; once it has ended, a call may make a second board and tab: ${findBoardHint()} ${noRestart}`,
    ].join('\n');
  }
  const lostCreate = {
    joins: `The board post had already gone out, so a board may already exist. Call ask again with the same arguments: the daemon answers a repeat of this session's first post with the board it made while that board's round is open and its content unchanged, and makes a new board otherwise.`,
    may: `The board post had already gone out, so a board may already exist, and it started a new conversation, so the daemon does not answer a repeat of it with that board: calling ask again may make a second board and tab. ${findBoardHint()}`,
    'one-shot': `The board post had already gone out, so a board may already exist. ${oneShotText()}`,
    unmatched: `The board post had already gone out, so a board may already exist, and it named no session, so the daemon cannot match a repeat of it to this one: if it landed, calling ask again makes a second board and tab. ${findBoardHint()}`,
  };
  return [
    `claude-board daemon is not reachable at ${BASE_URL} (${err.code || err.message}).`,
    !sent
      ? `Nothing was posted or written.`
      : err && err.createPost
        ? lostCreate[err.createRetry]
        : `The request had already been sent, so the round may or may not have landed. Retrying this same call is safe: it carries an idempotency key and the daemon will not duplicate it. If the round asked nothing, any late answer the daemon handed the lost response is still on the board and a retry will not carry it again: read the board.`,
    `Revive it with: launchctl kickstart -k gui/$(id -u)/claude-board`,
    `If it was never installed on this machine, run ./install.sh from the claude-board repository first.`,
  ].join('\n');
}

/** The daemon answered, with a refusal. That is a caller-fixable problem (a bad
 * block kind, a board id that no longer exists, a malformed round) and NOT a dead
 * service, so this message deliberately carries no revive command: kickstarting a
 * healthy daemon fixes nothing and costs the reviewer the whole session. */
function daemonRejectedMessage(err, url) {
  return [
    `claude-board daemon rejected this board (HTTP ${err.statusCode}): ${err.message}`,
    `The daemon is running — this is a problem with what was posted. Fix the block(s) and call ask again; do not restart the daemon.`,
    ...(url ? [`Board: ${url}`] : []),
  ].join('\n');
}

/** A post this shim would not send (httpJson), since the daemon cuts one that large off
 * with no answer. Nothing reached the daemon, so it carries no revive command either. */
function tooLargeMessage(err, tool = 'ask') {
  return [
    `${tool} refused: ${err.message}.`,
    `Nothing was posted or written: this shim sends no post over ${MAX_DRAINED_BYTES.toLocaleString('en-US')} bytes, ` +
    `so the daemon never saw it and needs no restart.`,
  ].join('\n');
}

/** No secret on this machine, or one the daemon does not recognise. Both are the same
 * fix — run the installer, which generates one if there isn't one and never rotates
 * one that already exists — and both mean nothing was posted or written. Deliberately
 * carries no revive command: the daemon is fine, the credential is not. */
function missingSecretMessage(reason, tool = 'ask') {
  return [
    `${tool} refused: ${reason}`,
    `The claude-board daemon only serves a tool call from a caller holding the local secret at ${secretPath()} ` +
    `(it is what tells this session's shim from any other process on the machine). Nothing was posted or written.`,
    `Fix: run ./install.sh from the claude-board repository — it generates the secret if there isn't one, and ` +
    `never rotates an existing one — then restart this Claude Code session so the shim picks it up.`,
  ].join('\n');
}

/** Split the failure modes `httpJson` can produce. A connection-level failure
 * carries err.code and no status; a daemon refusal carries err.statusCode and the
 * daemon's own message; a body this shim would not send carries err.tooLarge.
 * Conflating them is what makes a typo in a block kind read as "the service is down".
 *
 * `tool` is the call this failure belongs to, and it is here for the messages that open
 * with it: `missingSecretMessage` above all, since a refusal that always said `ask`
 * sent an agent whose `read` was rejected to look at the wrong call. Defaults to `ask`,
 * which every other caller is. */
function toolErrorFor(err, url, tool = 'ask') {
  if (err?.tooLarge) return new ToolError(tooLargeMessage(err, tool));
  if (err?.statusCode === 401) {
    return new ToolError(missingSecretMessage(
      SECRET
        ? 'the daemon rejected this session\'s local secret (HTTP 401).'
        : 'this machine has no claude-board local secret.',
      tool
    ));
  }
  if (typeof err?.statusCode === 'number' && err.statusCode >= 400) {
    return new ToolError(daemonRejectedMessage(err, url));
  }
  const msg = daemonUnreachableMessage(err, { sent: err?.requestSent === true });
  return new ToolError(url ? `${msg}\nBoard: ${url}` : msg);
}

// Socket-level failures that mean "the daemon went away", as opposed to "the daemon
// said no". A wait that hits one of these reattaches; anything else is terminal.
const TRANSPORT_ERROR_CODES = new Set([
  'ECONNRESET', 'ECONNREFUSED', 'EPIPE', 'ETIMEDOUT', 'ECONNABORTED',
  'EHOSTUNREACH', 'ENETUNREACH', 'ENOTFOUND', 'EAI_AGAIN', 'ERR_STREAM_PREMATURE_CLOSE',
]);

function isTransportError(err) {
  if (!err) return false;
  if (typeof err.statusCode === 'number') return false; // the daemon answered; not a transport fault
  if (err.code && TRANSPORT_ERROR_CODES.has(err.code)) return true;
  return /socket hang up|ECONNRESET|ECONNREFUSED|aborted|timed out/i.test(String(err.message || ''));
}

function sleep(ms) {
  return new Promise(resolve => setTimeout(resolve, ms));
}

/** `promise`, with a deadline on THIS caller rather than on the work: when `ms` passes the
 * caller is rejected with `makeError()` and the promise is left running. That is the whole
 * difference from an aborting timeout, and the reason postThisRound uses it — a request
 * that may already have changed the daemon's state is worth more still running than
 * cancelled. Both settlement paths are handled, so a promise this call walked away from
 * never surfaces as an unhandled rejection. */
function withDeadline(promise, ms, makeError) {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(makeError()), ms);
    timer.unref();
    promise.then(
      value => { clearTimeout(timer); resolve(value); },
      err => { clearTimeout(timer); reject(err); }
    );
  });
}

// ---------------------------------------------------------------------------
// Opening the tab. macOS `open <url>` on the thread's FIRST board, and on a
// later round ONLY when nothing is connected to that board any more:
// later rounds push over SSE
// into the live tab and must not steal focus, but "if no client is connected at
// all the daemon opens the tab again", otherwise a round pushed into a tab the
// reviewer closed blocks the call in silence for the full wall clock.
// ---------------------------------------------------------------------------

// Board ids are minted by the daemon (src/board.mjs) and only ever appear in a
// URL path segment here, so anything outside this alphabet is not a board id we
// should be building a URL from — never mind handing to `open`.
const BOARD_ID_RE = /^[A-Za-z0-9_-]{1,64}$/;

/** The URL to open/report for `boardId`, rebuilt from THIS process's own base URL rather
 * than taken from the response body, which is peer-supplied data: during a restart
 * window any local process can bind the port first and answer
 * `{"url":"/Applications/Evil.app"}`, and `open` would launch it with no prompt (a
 * leading `-` reaches `open`'s own flag parser, too). There is no shell involved — spawn
 * is argv-form, never `shell:true` — but "no injection" is not "safe to launch". Returns
 * null when the board id is not a board id, and the caller then opens nothing. */
function safeBoardUrl(boardId) {
  if (typeof boardId !== 'string' || !BOARD_ID_RE.test(boardId)) return null;
  return `${BASE_URL}/b/${boardId}`;
}

/** The URL to open so the tab lands ALREADY AUTHORIZED: a single-use, seconds-lived
 * handoff the daemon mints on request and consumes on the first fetch, which then sets
 * the browser's session cookie and redirects to the clean board URL (src/handoff.mjs,
 * PROTOCOL.md "Authorizing a browser"). The shim is the right place to ask because it is
 * the only participant that holds the secret.
 *
 * Built from THIS process's base URL and a token that has to look like a token, never
 * from a URL in the response body — same reasoning as safeBoardUrl above, and it matters
 * more here, because this string is the one handed to `open`.
 *
 * Returns null rather than throwing when the mint fails, and says out loud what that
 * costs: opening the plain board URL still works for a browser that was authorized on
 * some earlier day (the cookie is long-lived and survives daemon restarts), and lands on
 * the refusal page for one that was not. Naming the recovery command here is the
 * difference between a reviewer who types one line and a reviewer who reads "this
 * browser is not authorized" in a tab and comes back to the session to ask why. */
async function handoffUrl(boardId) {
  let token;
  try {
    const minted = await httpJson('POST', `${BASE_URL}/api/handoff`, { boardId }, { timeoutMs: POST_TIMEOUT_MS });
    token = minted && minted.token;
  } catch (err) {
    logErr(
      `could not get a browser handoff from the daemon (${err.statusCode ? `HTTP ${err.statusCode}` : err.code || err.message}); ` +
      `opening the board URL directly. If the tab says this browser is not authorized, run: ${recoveryCommand()}`
    );
    return null;
  }
  if (typeof token !== 'string' || !HANDOFF_TOKEN_RE.test(token)) {
    logErr(
      `the daemon returned no usable handoff token; opening the board URL directly. ` +
      `If the tab says this browser is not authorized, run: ${recoveryCommand()}`
    );
    return null;
  }
  return `${BASE_URL}/auth/${token}`;
}

/** Open the tab on a fresh handoff, falling back to the board URL itself. Its one caller,
 * a thread's first board, awaits it only for the mint — `open` is spawned detached
 * either way, so nothing here blocks on a browser. */
async function openAuthorizedTab(boardId, url) {
  if (NO_OPEN) return; // no HTTP either: a headless run must not mint credentials it will not use
  openBoardTab((await handoffUrl(boardId)) ?? url);
}

function openBoardTab(url) {
  if (NO_OPEN) return;
  if (!canOpenTab()) return;
  // Second gate, deliberately redundant with safeBoardUrl: every caller has to be
  // handing us a loopback http URL for this daemon, and nothing else ever reaches
  // an argv slot that a GUI launcher will act on.
  if (typeof url !== 'string' || !url.startsWith(`${BASE_URL}/`)) {
    logErr(`refusing to open ${JSON.stringify(url)}: not a ${BASE_URL} board URL`);
    return;
  }
  try {
    const child = spawn(OPEN_CMD, [url], { stdio: 'ignore', detached: true });
    child.on('error', err => logErr('failed to open board tab (non-fatal):', err.message));
    child.unref();
  } catch (err) {
    logErr('failed to open board tab (non-fatal):', err.message);
  }
}

// ---------------------------------------------------------------------------
// The blocking wait: a long-held GET to /api/board/:id/wait, raced against a
// wall-clock deadline. A steady setInterval sends progress notifications the
// whole time so the MCP idle-abort timer never fires; a submit arriving after
// the interval still resolves the underlying request normally, because we never
// impose our own idle timeout on it.
//
// The GET is re-issued, not abandoned, when the socket dies. A daemon restart is
// routine (a crash under KeepAlive, a kickstart from the revive command, an install
// taking an update) and tears every open connection down; the board is untouched on
// disk and still open, so the only correct move is to reattach by board id and
// round: "the shim reattaches by board id and the page
// reconnects over SSE". Reporting "daemon not reachable" there strands whatever the
// reviewer submits next. Only a daemon refusal (a status code — 404 board gone,
// most of all) or the wall clock is terminal.
// ---------------------------------------------------------------------------

const TIMED_OUT = Symbol('claude-board-wait-deadline');
const CANCELLED = Symbol('claude-board-wait-cancelled');

/** The client cancelled this request. Distinct from every other failure: there is
 * nothing to report, because MCP says a cancelled request gets no response at all. */
class CancelledError extends Error {}

function formatDuration(ms) {
  const s = Math.round(ms / 1000);
  if (s < 60) return `${s}s`;
  const m = Math.round(s / 60);
  if (m < 60) return `${m}m`;
  const h = (m / 60).toFixed(1).replace(/\.0$/, '');
  return `${h}h`;
}

/** The round's stored deadline (epoch ms) as the daemon holds it now, or null when it cannot
 * say: the daemon unreachable, the board gone, a round with no deadline. Read through `read`
 * (ADR 115), which names each round's `deadline`, and only when the deadline this side
 * holds has passed with the wait still open, so a wait the reviewer never touches reads it
 * never. */
async function readRoundDeadline(boardId, round) {
  try {
    const doc = await httpJson('GET', `${BASE_URL}/api/board/${boardId}/read`, null, { timeoutMs: POST_TIMEOUT_MS });
    const r = Array.isArray(doc && doc.rounds) ? doc.rounds.find(x => x && x.n === round) : null;
    const at = r ? Date.parse(r.deadline) : NaN;
    return Number.isFinite(at) ? at : null;
  } catch {
    return null;
  }
}

/** `deadlineAt` is the round's deadline as the post reported it (ADR 145), and the wait
 * follows it: this side gives up WAIT_GRACE_MS past it, so the daemon's own timeout branch
 * is the one that fires. When that instant comes with the wait still open, the reviewer's
 * activity may have moved the deadline, so `readDeadline` asks the daemon for the stored
 * one: a later one is followed, the same one or no answer ends the wait. A daemon that
 * cannot be reached therefore ends it at the last deadline read plus the grace. Never past
 * ASK_CEILING_MS from entry. */
async function blockingWait({ boardId, round, deadlineAt, readDeadline, progressMs, onProgress, onReattach, cancelled }) {
  const start = Date.now();
  const ceiling = start + ASK_CEILING_MS;
  let followed = deadlineAt;
  let deadline = Math.min(followed + WAIT_GRACE_MS, ceiling);
  const url = `${BASE_URL}/api/board/${boardId}/wait?round=${round}`;
  let finished = false;
  let backoffMs = RETRY_MS;

  // One interval for the whole wait, spanning every reattach: the MCP idle-abort
  // timer does not care that our socket blipped, so neither may the cadence.
  const progressTimer = setInterval(() => {
    if (finished) return;
    onProgress(Date.now() - start, Math.max(0, followed - start));
  }, progressMs);

  // True when the daemon holds a later deadline than this side does, which is then the one
  // waited to. Cancellable like every other await in the wait.
  const extend = async () => {
    const at = await Promise.race([readDeadline(), ...(cancelled ? [cancelled] : [])]);
    if (at === CANCELLED) throw new CancelledError('the client cancelled this ask');
    if (at == null) return false;
    const next = Math.min(at + WAIT_GRACE_MS, ceiling);
    if (next <= Date.now()) return false;
    followed = at;
    deadline = next;
    return true;
  };

  try {
    for (;;) {
      if (deadline - Date.now() <= 0 && !(await extend())) return { timedOut: true };

      const controller = new AbortController();
      // Never rejects: the outcome is inspected, so a losing race leaves no
      // unhandled rejection behind.
      const attempt = httpJson('GET', url, null, { signal: controller.signal })
        .then(packet => ({ packet }), err => ({ err }));
      let settled = null;
      attempt.then(o => { settled = o; });

      let outcome;
      for (;;) {
        let deadlineTimer;
        const deadlinePromise = new Promise(resolve => {
          deadlineTimer = setTimeout(() => resolve(TIMED_OUT), Math.max(0, deadline - Date.now()));
        });
        try {
          // Cancellation is a third way out, beside the packet and the deadline:
          // the user pressed escape, so the GET, the interval and this loop all stop.
          outcome = await Promise.race([attempt, deadlinePromise, ...(cancelled ? [cancelled] : [])]);
        } finally {
          clearTimeout(deadlineTimer);
        }
        if (outcome !== TIMED_OUT) break;
        // The deadline this side held has passed and the same GET is still open: follow a
        // moved one, else end -- unless the daemon's own answer landed during the read.
        let extended;
        try {
          extended = await extend();
        } catch (err) {
          controller.abort();
          throw err;
        }
        if (extended) continue;
        if (settled) { outcome = settled; break; }
        controller.abort();
        return { timedOut: true };
      }

      if (outcome === CANCELLED) {
        controller.abort();
        throw new CancelledError('the client cancelled this ask');
      }
      if (!outcome.err) return { timedOut: false, packet: outcome.packet };

      const err = outcome.err;
      if (!isTransportError(err)) throw err; // a refusal from the daemon itself: terminal
      if (Date.now() >= deadline && !(await extend())) return { timedOut: true };

      logErr(
        `lost the daemon mid-wait (${err.code || err.message}); board ${boardId} round ${round} is still open on disk — ` +
        `reattaching in ${backoffMs}ms`
      );
      onReattach?.(err);
      const napped = await Promise.race([
        sleep(Math.max(0, Math.min(backoffMs, deadline - Date.now()))).then(() => null),
        ...(cancelled ? [cancelled] : []),
      ]);
      if (napped === CANCELLED) throw new CancelledError('the client cancelled this ask');
      backoffMs = Math.min(backoffMs * 2, RETRY_MAX_MS);
    }
  } finally {
    finished = true;
    clearInterval(progressTimer);
  }
}

const ASK_TOOL = {
  name: 'ask',
  description:
    'Post a board (questions plus artifact context) to the local claude-board daemon. ' +
    'Blocks until the reviewer submits when the round carries any question block, or when ' +
    'it is a page board (one html block) posted with wait: true; every other round returns ' +
    'as soon as the post succeeds, nothing to wait for. The default wait is 50 minutes, restarted by ' +
    'each answer pick, note or comment the reviewer makes on the round. Opens ' +
    'a browser tab on the first board of this conversation; later rounds push into the same tab. ' +
    'Returns a packet naming each question\'s status, choice and note, and every comment ' +
    'with its anchor.',
  inputSchema: {
    type: 'object',
    properties: {
      title: { type: 'string', description: 'Board / round title shown in the tab and the outline.' },
      blocks: {
        type: 'array',
        description:
          'Content and question blocks in display order. Questions carry their prompt by ' +
          'value; content blocks carry a source ref (or raw text/html for the html/mermaid kinds). ' +
          'Any block may also carry the card fields below, each left out when unused; a question ' +
          'takes only details and detailsLabel of them.',
        items: {
          type: 'object',
          properties: {
            page: {
              type: 'string',
              enum: [...PAGE_NAMES],
              description:
                'Names the whole round this post makes: "go" for a go page, the plan the reviewer signs off before a build, or ' +
                '"landing" for a landing, the finished work before its merge. On a top-level block, the first by custom; one ' +
                'name per post, and left out on any other round.',
            },
            title: { type: 'string', description: 'The card\'s title line, plain text, 1 to 200 characters.' },
            status: {
              type: 'object',
              description: 'A verdict chip at the card\'s right edge.',
              properties: {
                label: { type: 'string', description: '1 to 40 characters, e.g. "Pass".' },
                tone: { type: 'string', enum: [...STATUS_TONES] },
              },
              required: ['label', 'tone'],
            },
            summary: { type: 'string', description: 'A short summary under the title, markdown, 1 to 600 characters.' },
            today: {
              type: 'object',
              description:
                'On a question only: how the thing asked about looks now, an html block, { source: { path } } or { html }. The page ' +
                'shows it beside the options\' pictures under the name Today; it is never an option, and it takes comments.',
            },
            details: { type: 'string', description: 'Markdown folded closed under the card, opened on a click.' },
            detailsLabel: { type: 'string', description: 'The details fold\'s label, 1 to 60 characters, only with details; default "Details".' },
            shots: {
              type: 'array',
              description:
                'A strip block\'s screens (kind "strip", top level only, title required), drawn as a viewer: one after shot at a time ' +
                'at the card\'s full width and whole, never folded, previous and next buttons that wrap with an "n of N" count, ' +
                'the left and right arrow keys while focus is inside it, and a jump row under the shot, one entry per screen: ' +
                'its thumb, else a numbered chip, ticked once opened and counting its comments. Each before is one click away ' +
                'and each summary folded; on a phone the screens stack. A comment on a shot comes back naming it as `shot`.',
              items: {
                type: 'object',
                properties: {
                  title: { type: 'string', description: 'The screen\'s name, 1 to 200 characters.' },
                  summary: { type: 'string', description: 'A note on the screen, markdown, 1 to 600 characters, folded.' },
                  thumb: { type: 'string', description: 'Optional: the screen\'s jump-row thumbnail, a data:image/png;base64 or data:image/jpeg;base64 URL, at most 320px wide, 640px tall and 32768 bytes decoded; cut from the top of the shot. A post with one larger, wider, taller or of another type is refused.' },
                  after: { type: 'object', description: 'An html block, { kind: "html", source: { path } } or { kind: "html", html }.' },
                  before: { type: 'object', description: 'An html block, as after; left out on a new screen.' },
                },
                required: ['title', 'after'],
              },
            },
          },
        },
      },
      wait: {
        type: 'boolean',
        description:
          'Block on this round even though it carries no question, so the reviewer\'s comments ' +
          'on it come back in this same call\'s packet instead of riding a later round. Only has ' +
          'an effect when blocks is exactly one html block (a page board); default false. A ' +
          'question round blocks regardless of this flag. A real boolean, never a quoted string: ' +
          '"false" is refused, not obeyed.',
      },
      fresh: {
        type: 'boolean',
        description:
          'Declare that you have posted NO board in this conversation, so this call starts a ' +
          'new thread on a new board and opens its own tab, instead of pushing a round onto the ' +
          'board a previous conversation left behind. This process outlives /clear, so without ' +
          'it the first question after a /clear lands on the abandoned conversation\'s board, ' +
          'under that work\'s title, with no tab opening. After a /clear it is ALWAYS true: a ' +
          'cleared context holds no board. Pass it on the first ask of a conversation whenever ' +
          'you cannot see a board URL of your own in the conversation so far, and leave it off ' +
          'for every later round, or each round opens a board of its own. Harmless when there ' +
          'is no board yet — one board, one thread, one tab — and it closes any round still ' +
          'open on the board it walks away from. Default false. A real boolean, never a quoted ' +
          'string: "false" is refused, not obeyed.',
      },
      mission: {
        type: 'string',
        description:
          'The key of the mission this round belongs to (letters, digits, - and _), linking its board to that mission so ' +
          'the round shows on the mission\'s card. Pass it when you post for a mission\'s work from a process that is not ' +
          'the mission\'s own session, as a stand-in poster does. A session bound to a mission needs none: its rounds land ' +
          'on its mission\'s board, and naming that same mission changes nothing. Refused, posting nothing, when the key is ' +
          'malformed, names no stored mission, or names a mission other than the one this session is bound to.',
      },
    },
    required: ['title', 'blocks'],
  },
};

/** The second tool (ADR 115). Deliberately tiny: one string in, the whole board out.
 *
 * The description has to answer "when would I call this", because the two moments it
 * exists for are ones the agent has to recognise on its own -- a `fresh` ask naming the
 * board it walked away from, and a wait that ended before the reviewer sent. */
const READ_TOOL = {
  name: 'read',
  description:
    'Read a claude-board board back: every round with its title, status and deadline, and ' +
    'every answer and comment stored on it, each naming its round. Reads only: nothing is ' +
    'marked delivered, so the same call twice gives the same answer. Use it to collect an ' +
    'answer the reviewer sent after your wait ended, to read the board an ask with fresh ' +
    'named as abandoned, or to read a board from an earlier conversation by its URL.',
  inputSchema: {
    type: 'object',
    properties: {
      board: {
        type: 'string',
        description: 'The board URL an ask returned (http://127.0.0.1:<port>/b/<id>), or the bare board id.',
      },
    },
    required: ['board'],
  },
};

/** The third tool: the missions ledger (src/missions.mjs), one record per piece of work.
 * Any agent writes its own work's status here and Flow and the Master Chief
 * read the same records. `relay` sits here rather than on `ask` because it is the Master
 * Chief's write onto ANOTHER session's board, answering that session's round on the PM's
 * words.
 *
 * A session binds to a mission by its own session id (ADR 141), which the CALLER passes as
 * `session` on every call that binds or acks: a `/clear` gives the session a new id, which
 * the agent reads fresh (Claude Code's `CLAUDE_CODE_SESSION_ID`) while this process keeps
 * the one it was spawned under, so the shim never supplies an id of its own. It adds its
 * parent process (`sessionField`), which a `/clear` keeps, so the daemon rebinds the new id. */
const MISSION_ACTIONS = ['list', 'read', 'write', 'join', 'leave', 'binding', 'seen', 'order', 'resent', 'relay', 'ack', 'close'];
const MISSION_TOOL = {
  name: 'mission',
  description:
    'The claude-board missions ledger: one record per piece of work. Any agent (Claude, Codex, ' +
    'OpenCode) writes its work\'s status here: phase, state, summary, PRs, handoff. Never case ' +
    'content. Actions: list, read, write (fields; with session, also that session\'s heartbeat, refused unless it is the bound one), ' +
    'join (bind this session to the mission, leaving any other first; takeover to take it from a live one; the next ask starts a new board; ' +
    '"reopened" names each round the mission\'s last session left unanswered, waiting again for this one: its answer rides your next ask packet, read, or its "watch" command), leave, ' +
    'binding (the mission this session is bound to, its pending takeover, unseen PM orders, ' +
    'handoff and reopened rounds), seen (this session acknowledges an order), order (the Master Chief posts the ' +
    'PM\'s words as a pm order), resent (the Master Chief sent an order again), relay (answer a ' +
    'session\'s open board round on the PM\'s own words), ack (an order relayed), close (close one ' +
    'round of this session\'s for good, a reopened one it does not want). "session" is ' +
    'always the caller\'s own current session id (CLAUDE_CODE_SESSION_ID), read fresh.',
  inputSchema: {
    type: 'object',
    properties: {
      action: { type: 'string', enum: MISSION_ACTIONS },
      key: { type: 'string', description: 'The mission key (letters, digits, - and _), e.g. a spec\'s descriptor. read, write, join, leave, seen, order, resent, ack.' },
      session: { type: 'string', description: 'join, leave, binding, seen: required; write: optional. The caller\'s current session id (CLAUDE_CODE_SESSION_ID, read now: a /clear changes it).' },
      phase: { type: 'string', enum: ['grill', 'direct', 'landing'], description: 'join: the phase the session works in.' },
      takeover: { type: 'boolean', description: 'join: take the mission over from the live session bound to it, which finishes its step and leaves.' },
      text: { type: 'string', description: 'order: the PM\'s words, verbatim, at most 4 KB.' },
      all: { type: 'boolean', description: 'list: keep missions released more than 24 hours ago. A retired mission with no open PR and no release step is never listed.' },
      fields: {
        type: 'object',
        description: 'write: the fields to set, from title cwd phase state summary waitingOn next prs handoff fire queue retiredAt hangs.',
      },
      board: { type: 'string', description: 'relay, close: the board URL or bare board id.' },
      round: { type: 'integer', description: 'relay: the round being answered. close: the round to close.' },
      answers: { type: 'array', items: { type: 'object' }, description: 'relay: [{ id, status, choice, note }], as a submit carries them.' },
      words: { type: 'string', description: 'relay: the PM\'s words, verbatim, at most 1 KB.' },
      order: { type: 'string', description: 'seen, resent, ack: the order id.' },
    },
    required: ['action'],
  },
};

/** A board page URL of this daemon's own shape, for `read`'s one argument. The port is
 * not pinned: a board URL from an earlier session on another port still names a board id
 * this daemon can look up, and the id is the only part that reaches a request. The HOST
 * is pinned to loopback, because a claude-board URL is never anything else and refusing
 * the rest is what keeps "paste the URL" from meaning "fetch whatever you were given". */
const BOARD_PAGE_URL_RE = /^https?:\/\/(?:127\.0\.0\.1|localhost|\[::1\])(?::\d+)?\/b\/([^/?#]+)\/?(?:#[^?]*)?$/;

/** The board id `input` names, or null if it names none. Accepts a bare id (the same
 * class src/store.mjs will accept, checked here so a refusal is a readable sentence
 * rather than a 400) and a board page URL; refuses everything else rather than guessing,
 * since the value goes into a URL path segment.
 *
 * A trailing fragment is allowed and discarded: the daemon's own index links a board as
 * `/b/<id>#open-round` (src/indexpage.mjs), so refusing one meant refusing a URL the
 * product itself hands the reviewer to copy. The fragment names a place on the page and
 * never reaches a request.
 *
 * The captured segment is validated by `BOARD_ID_RE` and nothing else, so the URL form
 * and the bare form accept exactly the same ids: a second spelling of the class here is
 * a second thing to keep in step with src/store.mjs. */
function boardIdFrom(input) {
  if (typeof input !== 'string') return null;
  const value = input.trim();
  if (BOARD_ID_RE.test(value)) return value;
  const match = BOARD_PAGE_URL_RE.exec(value);
  return match && BOARD_ID_RE.test(match[1]) ? match[1] : null;
}

function errorResult(message, extra = {}) {
  const packet = {
    board: extra.board ?? null,
    thread: extra.thread ?? null,
    title: extra.title ?? null,
    round: extra.round ?? null,
    status: 'error',
    answers: [],
    comments: [],
    url: extra.url ?? null,
  };
  // Same two channels as a successful result, plus isError. The message itself
  // lives in `content`, which is the part no client drops.
  return { content: [{ type: 'text', text: message }], isError: true, structuredContent: packet, ...packet };
}

/** One comment's anchor as a line of text: which block, and where inside it. `part` is the
 * packet's short name for it, where it has one. */
function formatAnchor(anchor, part) {
  if (!anchor || !anchor.kind) return 'whole block';
  switch (anchor.kind) {
    case 'block': return 'whole block';
    // No `md` case: ADR.md entry 28 deleted that anchor kind along with the
    // affordance that minted it. `sanitizeAnchor` (src/board.mjs) only runs at submit
    // time, so an `md` anchor already stored on an archived board still reaches a
    // packet -- it falls through to the default below and prints as `md:<ref>`.
    case 'dom': return `dom:${anchor.ref}${part || anchor.hint ? ` ("${part || anchor.hint}")` : ''}`;
    // A diagram node's anchor carries a hint too (composeHint, the same
    // rule as every other element-level anchor) -- prefer it exactly like `dom`
    // above (src/render.mjs's anchorTag does the same), falling back to the bare
    // node id for an older anchor that has none.
    case 'mermaid': return `mermaid:${anchor.ref}${anchor.hint ? ` ("${anchor.hint}")` : ''}`;
    default: return `${anchor.kind}${anchor.ref ? `:${anchor.ref}` : ''}`;
  }
}

/** The text summary is the ONLY channel guaranteed to survive the MCP client: a
 * client is free to drop result keys it does not know, and everything this shim
 * returns beside `content`/`isError`/`structuredContent` is exactly that. So the
 * text has to be sufficient on its own — which means every comment's block, anchor
 * and words, not a count. `commands/grill.md` tells the agent to address comments as
 * their own input; "3 comment(s)." makes that impossible and does it silently. */
function summarizeAnswers(packet) {
  const lines = (packet.answers || []).map(a => `  - ${answerLine(a)}`);
  if (packet.relayed) lines.unshift(relayedLine(packet.relayed));
  const comments = packet.comments || [];
  const commentBlock = comments.length
    ? [
      `${comments.length} comment(s) — each is feedback on the block it is anchored to, to address as its own input:`,
      ...comments.map(c => `  - ${commentLine(c)}`),
    ].join('\n')
    : 'No comments.';
  return `${lines.join('\n')}\n${commentBlock}`;
}

/** A round the Master Chief answered on the PM's typed words rather than a Send on the
 * board: said in the text, the one channel no client drops, with the words themselves. */
function relayedLine(relayed) {
  return `Relayed: the Master Chief answered this round on the PM's words at ${relayed.at}: ${JSON.stringify(relayed.words)}`;
}

/** One answer entry as a line of text. Extracted from `summarizeAnswers` above only
 * because `read`'s summary needs the same line under a different prefix, and two
 * hand-copied formatters drift at the first field either one gains. */
function answerLine(a) {
  const choice = Array.isArray(a.choice) ? a.choice.join(', ') : (a.choice ?? '—');
  const note = a.note ? ` (note: ${a.note})` : '';
  return `${a.id} [${a.status}] "${a.prompt}" -> ${choice}${note}${imagesText(a)}`;
}

/** The files of the images pasted into an answer or comment, for the agent to open: on
 * the text channel too, since a client may drop `structuredContent`. */
function imagesText(entry) {
  return Array.isArray(entry.images) && entry.images.length ? ` [images: ${entry.images.join(', ')}]` : '';
}

/** One comment entry as a line of text; see `answerLine` for why it is its own function. */
function commentLine(c) {
  const shot = c.shot ? ` on shot ${c.shot.n} "${c.shot.title}" (${c.shot.side}) of strip ${c.shot.strip}` : '';
  const where = `${c.blockId}${c.blockKind ? ` (${c.blockKind})` : ''}${shot} @ ${formatAnchor(c.anchor, c.part)}`;
  // ADR 99: the packet drops `resolved` and keeps `lost` alone, so a
  // consumer that used to branch on `resolved === false` branches on
  // `lost`'s presence instead -- the two were never anything but the
  // same verdict under two names.
  const lost = c.lost ? ' [anchor no longer resolves]' : '';
  return `[${c.n}] ${where}${lost}: ${c.text}${imagesText(c)}`;
}

/** `read`'s text: the rounds in order, then every stored entry, each line naming the
 * round it belongs to. The text channel is the only one guaranteed to survive an MCP
 * client (see `packetResult`), so this has to be readable on its own -- which for a read
 * means an agent can tell round 4's late answer from round 1's settled one without
 * opening the board.
 *
 * An entry whose round matches no round on the board (a comment stored before comments
 * carried one) is listed last rather than dropped: a late answer nobody can see is the
 * whole defect this tool exists for. */
function summarizeBoardRead(doc) {
  const rounds = doc.rounds || [];
  const answers = doc.answers || [];
  const comments = doc.comments || [];
  const lines = [
    `Board ${doc.board}${doc.title ? ` "${doc.title}"` : ''}, ${rounds.length} round(s). ` +
    `A read marks nothing: reading it again returns exactly this.`,
  ];
  if (!rounds.length) lines.push('This board has no rounds.');
  for (const r of rounds) {
    lines.push(
      `Round ${r.n}${r.title ? ` "${r.title}"` : ''}, status ${r.status}` +
      // The reviewer's own choice on the round, when they made one. `discuss` is the
      // reason it is here: without it a round closed with Discuss reads back as a plain
      // `sent`, and the STOP the packet path spells out (the `discuss` branch in askTool)
      // reaches nobody who arrives through `read` instead. What the word means is the
      // skill's to say, in one place, rather than a second copy of that sentence here.
      `${r.action ? `, action ${r.action}` : ''}, ` +
      `${r.awaited ? 'still awaited' : 'not awaited'}${r.deadline ? `, deadline ${r.deadline}` : ''}` +
      `${r.relayed ? `. ${relayedLine(r.relayed)}` : ''}`
    );
  }
  const entries = [];
  const placed = new Set();
  for (const r of rounds) {
    for (const a of answers) {
      if (a.round !== r.n) continue;
      placed.add(a);
      entries.push(`Round ${r.n} answer: ${answerLine(a)}`);
    }
    for (const c of comments) {
      if (c.round !== r.n) continue;
      placed.add(c);
      entries.push(`Round ${r.n} comment: ${commentLine(c)}`);
    }
  }
  for (const a of answers) if (!placed.has(a)) entries.push(`Round unknown answer: ${answerLine(a)}`);
  for (const c of comments) if (!placed.has(c)) entries.push(`Round unknown comment: ${commentLine(c)}`);
  lines.push(entries.length ? entries.join('\n') : 'No answers and no comments are stored on this board.');
  return lines.join('\n');
}

/** Build a tool result carrying the packet on every channel that might survive.
 *
 * `structuredContent` is the MCP-defined home for machine-readable tool output, so
 * that is where the packet belongs; the flat copy is kept beside it because
 * PROTOCOL.md documents the packet's fields at the top level and something may
 * already read them there. Neither is load-bearing on its own: `text` above is
 * written to be sufficient by itself, because a client that keeps only `content` is
 * the case that silently loses the whole comment feature. */
function packetResult(text, packet) {
  return {
    content: [{ type: 'text', text }],
    isError: false,
    structuredContent: packet,
    ...packet,
  };
}

/** The conversation boundary (ADR 69). The agent has declared that it has posted no board
 * in this conversation, so whatever board this process is still holding belongs to a
 * conversation that no longer exists: forget it, and let the next post mint a new thread
 * and open its tab.
 *
 * The clear happens FIRST and unconditionally, before the daemon is told anything. The
 * boundary is the agent's declaration, not the daemon's to ratify — a daemon that is
 * down, or that 404s a board someone pruned, must not be able to wedge this conversation
 * onto the previous one's board.
 *
 * TELLING the daemon is `flushBoundary` below, and it happens only once this
 * conversation's post has actually landed. The two used to be one call, made before the
 * post: a post the daemon then REFUSED (ADR.md entry 112 refuses one carrying a
 * reference that does not resolve) had already closed the previous conversation's open
 * round, so a typo in a path cost a reviewer the question they were still looking at and
 * nothing replaced it. The declaration itself cannot wait for the post — it is what
 * decides the post mints a new board at all — but the abandon can, and the id it needs
 * is parked here until it does. Parked rather than dropped: a refused post is normally
 * re-posted a moment later with the reference fixed, and that post is what closes the
 * old rounds.
 *
 * A no-op when there is no board yet, which is the ordinary case for the first `ask` of a
 * conversation that never had one: nothing is abandoned, and the post below mints one
 * board, one thread and one tab exactly as it would have without the flag.
 *
 * Only ever names THIS process's own board id, held in memory here and reachable from
 * nowhere else. That is what keeps two sessions in one project directory out of each
 * other's way: a second shim's board is a different id this one has never seen, and the
 * daemon route is scoped to the id it is given. */
function declareBoundary(session) {
  const abandoned = session.boardId;
  session.boardId = null;
  session.thread = null;
  session.threadAdopted = false;
  session.url = null;
  // The abandoned board's first-post key with it: it names a round on a board this
  // conversation has walked away from, and the next post mints its own.
  session.createRequestId = null;
  // Same gate as safeBoardUrl, and for the same reason: this string goes into a URL path
  // segment. A daemon that once answered with something that is not a board id gets no
  // second chance to have it sent back. An unusable id (or none at all) leaves whatever
  // is already parked alone -- a second `fresh` call after a refused post must not
  // overwrite the id the first one parked with the null it now sees. Nor may a VALID
  // one: a create that settled after its caller's deadline set `boardId` without the
  // parked id ever being flushed, and the next `fresh` would park that board over the
  // first, leaving the first's round awaited forever. First parked, first closed.
  if (typeof abandoned !== 'string' || !BOARD_ID_RE.test(abandoned)) return;
  if (session.pendingAbandon == null) session.pendingAbandon = abandoned;
}

/** Close the round(s) the declared boundary walked away from, now that this conversation
 * has a board of its own. Best-effort and its failure is a stderr line: the worst it
 * costs is a round left awaited on a board nobody is reading, which is exactly the state
 * the `fresh` flag exists to avoid but strictly better than failing a post that has
 * already succeeded. Cleared before the call, so a daemon that is slow or down cannot
 * make the next post try again forever. */
async function flushBoundary(session, postedBoardId) {
  const abandoned = session.pendingAbandon;
  session.pendingAbandon = null;
  if (!abandoned) return;
  // The post landed on the very board it walked away from (its mission's, ADR 150): it
  // carried `fresh`, and the daemon closed this session's older rounds there in that write.
  if (abandoned === postedBoardId) return;
  try {
    // Naming this session closes only its own rounds: a mission's board is shared.
    const own = sessionField().session;
    await httpJson('POST', `${BASE_URL}/api/board/${abandoned}/abandon`, own ? { session: own } : null, { timeoutMs: POST_TIMEOUT_MS });
  } catch (err) {
    logErr(
      `could not close the round(s) still open on board ${abandoned} ` +
      `(${err.statusCode ? `HTTP ${err.statusCode}` : err.code || err.message}); ` +
      `this conversation starts a new board regardless`
    );
  }
}

/** A post's idempotency key: 128 bits of a sha256 over the parts that decide what the
 * round IS, so two calls the daemon should treat as one retry hash alike and two calls it
 * must keep apart do not. Never random — a random key would make every retry a new round,
 * which is the failure it exists to stop. */
function requestIdFor(parts) {
  return createHash('sha256').update(JSON.stringify(parts)).digest('hex').slice(0, 32);
}

/** This call gave up on the thread-creating post; the post itself is still running. */
function createDeadlineError() {
  return Object.assign(
    new Error(`the daemon did not answer the board post within ${formatDuration(POST_TIMEOUT_MS)}`),
    // The body went out and the daemon is synchronous once it has read it, so "nothing was
    // posted or written" is exactly what this must not say.
    { code: 'ETIMEDOUT', requestSent: true }
  );
}

/** Post this call's blocks, minting the thread's board on the first call and
 * pushing a round into it on every later one.
 *
 * Thread creation is guarded by an in-flight promise on `session`, because
 * `session.boardId == null` is read before an await and written after one: two `ask`
 * calls arriving in the same tick would otherwise both see null, both POST a brand-new
 * board and both open a tab, breaking "one thread per conversation". The promise lives
 * exactly as long as the post does — not as long as the call that made it — so a call
 * that gave up waiting still leaves the next one something to join, and a post that has
 * genuinely failed leaves the session clean for the next call to retry rather than
 * wedging the thread forever. */
async function postThisRound(session, title, blocks, wait, fresh, mission) {
  // What this call IS, as the daemon keys it: title, blocks, wait — no board id, because
  // the first post has none to be scoped by. Computed once, up front: both the join below
  // and the push at the end need it.
  const contentId = requestIdFor([title, blocks, Boolean(wait)]);

  // What this side is about to do after the post lands, told to the daemon in the post
  // itself (AC 8): `true` means "this call returns on the response and never opens a
  // /wait", which is what makes the response the thread's next packet and lets it drain
  // what the thread is owed. The daemon spends the delivered marks on nothing else, so
  // this must be the same decision `askTool` makes below when it chooses between
  // returning and blocking -- one predicate, `isAwaited`, read twice.
  //
  // Deliberately NOT part of `contentId`/`requestId` above: it is derived from `blocks`
  // and `wait`, which are already in the hash, so folding it in would change every
  // idempotency key this shim has ever sent for no new distinction.
  const noWait = !isAwaited(blocks, wait);

  // Re-read the guard after EVERY await, never once on the way in. `session.creatingThread`
  // is null-checked before an await and written after one, so a single read let a call
  // that yielded — waiting out someone else's mint, or declaring a boundary — fall through
  // into the create branch beside a concurrent call that had already started minting: two
  // boards, two threads, two tabs out of one conversation, the exact outcome the guard
  // exists to prevent.
  let boundaryDeclared = false;
  let joinedMint = false;
  for (;;) {
    if (session.creatingThread) {
      // Someone else is minting the thread. Wait it out — if it succeeded we push a
      // round into its board, if it failed we loop and (unless a third call has started
      // one meanwhile) create it.
      let joined = null;
      try { joined = await session.creatingThread; } catch { /* the creator reports its own failure */ }
      if (joined) {
        joinedMint = true;
        // ...unless that post IS this call: same title, same blocks, same wait means this
        // is the retry of it (the call that made it gave up before its answer arrived),
        // and the answer is already in hand. Return it rather than posting the round a
        // second time. Re-posting cannot be made safe from here: the daemon's dedupe is an
        // identity over the round's RESOLVED content (src/server.mjs, `roundContentDrifted`),
        // so a file this round references that was regenerated between the two — the
        // artifact loop the manual prescribes, and the whole reason that gate exists — is
        // a genuinely new round to the daemon, and the retry duplicates instead of joining.
        if (session.createRequestId === contentId) {
          // Never `isFirstBoard`: the tab belongs to the call that actually made this post.
          // ponytail: when that call gave up before its answer landed, nobody opens a tab
          // at all — the daemon's own stranded announcement (ADR 55) is what tells the
          // reviewer the board is there. The upgrade, if a silent board ever proves worse
          // than a duplicate one, is a session flag recording that a tab was opened.
          return { posted: joined, isFirstBoard: false };
        }
      }
      continue;
    }
    // After that wait and before the create-vs-push branch below: a boundary declared while
    // another call was mid-mint has to walk away from the board that call actually made,
    // not from the null it saw on the way in. Once per call, and the loop re-checks the
    // guard afterwards rather than falling straight through -- the declaration used to
    // await the daemon's abandon here (that await is `flushBoundary`'s now, after the
    // post), and re-reading a guard that only ever moves across a yield is right whether
    // or not this particular step still yields.
    //
    // Never for a board THIS CALL just waited out, though. `fresh` says "this conversation
    // has posted no board", so it walks away from what a PREVIOUS conversation left behind
    // — and a board minted milliseconds ago by a concurrent `ask` on this same shim is not
    // that, it is this conversation. Abandoning it closed a live round under the call still
    // blocked on it and minted a second board for one conversation: the ordering (plain
    // ask first, fresh second) that the guard alone does not cover.
    if (fresh && !boundaryDeclared && !joinedMint) {
      boundaryDeclared = true;
      declareBoundary(session);
      continue;
    }
    break;
  }

  // A post that starts a new conversation (a `fresh` ask, or a mission join or leave):
  // when the daemon lands it on a board this session already posted to, its mission's
  // (ADR 150), it opens a round of its own there and closes the ones this session left.
  const newConversation = boundaryDeclared || session.pendingAbandon != null;
  if (session.boardId == null) {
    // A first post has no board id to scope a key to, so its key is the content alone —
    // and the session remembers it, because the daemon has now seen this round under THAT
    // key and under no other. The push below sends it back on a retry of this same call
    // (see there), which is what makes the daemon answer "already applied" instead of
    // amending a second copy of every block into the round it just minted.
    const createRequestId = requestIdFor([title, blocks, Boolean(wait)]);
    session.createRequestId = createRequestId;
    const creating = (async () => {
      const posted = await httpJson(
        'POST', `${BASE_URL}/api/board`,
        { title, blocks, wait: Boolean(wait), noWait, movingDeadline: true, cwd: postCwd(), thread: session.thread ?? null, requestId: createRequestId, ...(newConversation ? { fresh: true } : {}), ...missionField(mission), ...sessionField() },
        { timeoutMs: CREATE_TIMEOUT_MS }
      );
      session.boardId = posted.boardId;
      session.thread = posted.thread;
      // Landed on its mission's board (ADR 150): the thread is that board's, not this session's.
      session.threadAdopted = posted.moved === true;
      return posted;
    })();
    // Assigned synchronously, before the first await below: a concurrent `ask`
    // entering here in the same tick sees it and waits instead of racing. Cleared when the
    // post SETTLES, not when this call returns: a call that gave up on a post still running
    // is precisely the case the next call has to be able to join.
    session.creatingThread = creating;
    const clearGuard = () => { if (session.creatingThread === creating) session.creatingThread = null; };
    creating.then(clearGuard, clearGuard);
    try {
      // The deadline is on THIS call, not on the post (see withDeadline). A thread's first
      // post carries no board id, so a response lost here leaves a board this process
      // cannot name, and the daemon recognises a repeat of it only under the checks of
      // src/server.mjs `firstPostRepeat`. Leaving the post running means the retry finds it
      // on the guard above, waits it out, and pushes its round into the board it made.
      return { posted: await withDeadline(creating, POST_TIMEOUT_MS, createDeadlineError), isFirstBoard: true };
    } catch (err) {
      // Which of the two unconfirmed cases this is, for the message to tell the truth.
      if (err && typeof err === 'object') {
        err.createPost = true;
        if (session.creatingThread === creating) err.createStillInFlight = true;
        err.createRetry = ONE_SHOT ? 'one-shot'
          : !sessionField().session ? 'unmatched'
            : newConversation ? 'may' : 'joins';
      }
      throw err;
    }
  }

  // `title` goes on every round, not just the thread's first: `ask` requires a
  // non-empty one on every call and commands/grill.md tells the agent to make it the
  // branch name, and src/board.mjs stores it per round for src/render.mjs to label the
  // round with. Dropped here, every later round reads "Round N".
  //
  // `requestId` is derived from what this round IS, not randomly: an agent retrying a
  // call whose response was lost re-sends the same blocks, so the same id, and the daemon
  // recognises it as the request it already applied instead of appending a second copy of
  // every question. A genuinely new round differs in its blocks and so gets a different
  // id. Scoped to the board so two boards cannot collide. `wait` is folded in too,
  // because it changes what round.awaited ends up as (src/board.mjs `mintAwait`): a call
  // that only flips `wait` between two otherwise-identical posts is a different request,
  // not a retry.
  //
  // Except when this call is the RETRY of the post that created this board — same title,
  // same blocks, same wait — which the daemon only ever saw under the content-only key
  // above. Board-scoping it there would hand the daemon a key it has never seen, and the
  // "safe to retry" the failure message promises would append the whole round again. (A
  // retry that arrives while that post is still running never reaches here at all: the
  // join above hands back its answer instead. This covers the one that arrives after.)
  const requestId = session.createRequestId === contentId
    ? contentId
    : requestIdFor([session.boardId, title, blocks, Boolean(wait)]);
  let posted;
  try {
    posted = await httpJson(
      'POST', `${BASE_URL}/api/board`,
      // `cwd` on every round: a mission's board reads each round from the folder of the
      // session that posted it (ADR 150), and on a board of this conversation's own it is
      // the folder the board was bound to, which the daemon accepts as agreement.
      { boardId: session.boardId, blocks, title, wait: Boolean(wait), noWait, movingDeadline: true, cwd: postCwd(), requestId, ...missionField(mission), ...sessionField() },
      { timeoutMs: POST_TIMEOUT_MS }
    );
  } catch (err) {
    // The board this session has been pushing rounds into is GONE: pruned from the
    // index's settings panel while the session kept running (ADR 71). 404 is the only
    // way the daemon says that, and a session is not punished for it -- forget the dead
    // id and let the same call mint a fresh board, tab and all, rather than failing a
    // question the agent genuinely asked. `session.thread` is kept, unless it was taken from
    // a mission's board (below): if the thread has surviving boards the fresh one rejoins
    // them in the index, and if it has none the id costs nothing.
    //
    // Re-entrant exactly once: `boardId` is null on the way back in, so the call takes
    // the create branch above, and nothing on that branch can 404.
    if (err && err.statusCode === 404) {
      session.boardId = null;
      // A thread taken from a mission's board is the folder of whichever session made that
      // board: a board of this session's own in it would be refused as a retarget.
      if (session.threadAdopted) {
        session.thread = null;
        session.threadAdopted = false;
      }
      return postThisRound(session, title, blocks, wait, false, mission);
    }
    throw err;
  }
  // The daemon moved this round to the board of the mission this session is bound to
  // (ADR 150): that board is this conversation's from here, and a first one for the tab.
  if (posted && typeof posted.boardId === 'string' && posted.boardId !== session.boardId) {
    session.boardId = posted.boardId;
    session.thread = posted.thread ?? null;
    session.threadAdopted = true;
    session.createRequestId = null;
    return { posted, isFirstBoard: true };
  }
  return { posted, isFirstBoard: false };
}

/** Whether `blocks` — this call's raw, not-yet-normalized input — carries a question
 * anywhere in it: top-level, or nested in a `compare` block's `left`/`right` side, the
 * same places src/board.mjs's own traversals (`countersFromBoard`, `idLedgerFromBoard`,
 * `findBlock`, `questionBlocks`) reach on the normalized board. A block is minted in
 * exactly the shape it arrives, so checking the raw input finds the same set an
 * already-posted board would. A round carrying a question always blocks (CONTEXT.md
 * "Awaited"); `wait` below is the second, declared route in.
 *
 * No descent into `context`: the daemon reads a `context` array only on a question
 * (src/badge.mjs `questionBlocks`), which the line above has already answered `true` for,
 * so descending it on any OTHER kind counted a question the daemon will never mint. That
 * is not a harmless extra: this predicate decides `noWait` on the post, so a question
 * nested in an `html` block's `context` had the shim declare it would wait on a round the
 * daemon minted unawaited, and the round then drained nothing and blocked on nothing. */
function hasQuestionBlock(blocks) {
  const found = b => {
    if (!b || typeof b !== 'object') return false;
    if (b.kind === 'question') return true;
    if (b.kind === 'compare' && (found(b.left && b.left.block) || found(b.right && b.right.block))) return true;
    return false;
  };
  return Array.isArray(blocks) && blocks.some(found);
}

/** Whether raw `blocks` is shaped like a page board — one `html` block and nothing
 * else (ADR.md entry 33, src/badge.mjs `isPageRound`) — checked here against the RAW,
 * pre-resolution input the same way `hasQuestionBlock` is: this call cannot yet know
 * whether an `html` block's `source` will fail to resolve (that only happens
 * server-side, in src/board.mjs `normalizeBlock`), so this is deliberately a looser
 * check than the authoritative one `mintAwait` runs against the normalized board. The
 * gap only matters when a `source` ref is broken AND `wait: true` was passed on it: the
 * shim still blocks (this returns true), the daemon still marks the round not-awaited
 * (its `html` block carries `error`), and the call rides out to the wall-clock timeout
 * rather than either side silently disagreeing about which comments are ever read. */
function isPageRoundShape(blocks) {
  return Array.isArray(blocks) && blocks.length === 1 && blocks[0] && typeof blocks[0] === 'object' && blocks[0].kind === 'html';
}

/** Whether THIS call has anything to wait for — the entire "does `ask` block" decision.
 * Two routes in, matching CONTEXT.md's "Awaited" glossary entry exactly: a round
 * carrying a question always does, and a page board (one `html` block, nothing else)
 * does when the caller declared `wait: true` (ADR.md entry 45). Every other shape —
 * content-only, more than one block, no question — returns as soon as the post lands,
 * `wait: true` or not: the glossary names only these two routes in, and this does not
 * invent a third. */
function isAwaited(blocks, wait) {
  return hasQuestionBlock(blocks) || (Boolean(wait) && isPageRoundShape(blocks));
}

/** A schema-declared boolean flag, read as the decision it is rather than for truthiness.
 * `wait` and `fresh` are `type: 'boolean'` in the tool schema, but nothing enforces a
 * caller's types, and a model that emits the STRING `'false'` reads as TRUE to a bare
 * `if (fresh)`: `ask` would then abandon every round still open on the live board — a
 * reviewer's question closed under them, on the one input where being wrong destroys work
 * someone is looking at — and, on `wait`, block a content-only round for the full cap.
 * Absent stays absent (both default false); anything that is not a boolean is refused by
 * name, the same way a missing title is, rather than guessed at. */
function boolArg(value, name) {
  if (value === undefined || value === null) return false;
  if (typeof value !== 'boolean') {
    throw new ToolError(
      `ask requires "${name}" to be a boolean (true or false), not ${JSON.stringify(value)}. ` +
      `A string is not a boolean — "false" would have read as true. Nothing was posted, written or abandoned; ` +
      `call ask again with a real boolean.`
    );
  }
  return value;
}

/** `session` carries the in-memory, per-shim-process state a live thread needs: the
 * board id to push follow-up rounds into, and the in-flight thread-creation guard. One
 * shim == one conversation == one thread, and `fresh` (ADR 69) is what moves it on to the
 * next conversation, since the process survives every one of them. Everything belonging to a single call — its
 * progress sink above all — is an argument, never session state: a second `ask` runs
 * concurrently with the first by design, and a session-stored progress sink redirects
 * call A's notifications to call B's token, leaving A with nothing holding the MCP
 * idle-abort timer off. */
async function askTool(args, session, { sendProgress, cancelled }) {
  assertInteractive(); // before anything is posted or written
  assertCanOpenTab(); // the third refusal trigger — see its own comment above
  // Refused here rather than discovered as a 401 three requests in: the daemon would
  // refuse the post anyway, and this way the message names the actual fix and no
  // request is made at all.
  if (!SECRET) throw new ToolError(missingSecretMessage('this machine has no claude-board local secret.'));

  const title = args && args.title;
  const blocks = args && args.blocks;
  if (typeof title !== 'string' || !title) throw new ToolError('ask requires a non-empty string "title"');
  if (!Array.isArray(blocks)) throw new ToolError('ask requires a "blocks" array');
  // Read as decisions, never as truthiness — see boolArg. Refused here, before anything is
  // posted, abandoned or written.
  const wait = boolArg(args && args.wait, 'wait');
  const fresh = boolArg(args && args.fresh, 'fresh');
  const mission = args ? args.mission : undefined;

  let posted;
  let isFirstBoard;
  try {
    ({ posted, isFirstBoard } = await postThisRound(session, title, blocks, wait, fresh, mission));
  } catch (err) {
    throw toolErrorFor(err, session.url);
  }

  // AC 7: the board this call walked away from, named in every result text below so the
  // id survives the boundary that closed it -- `read` is then how a late answer left on
  // it is collected, and the agent has the one string it needs to make that call. Read
  // BEFORE flushBoundary, which is what clears it.
  //
  // Set only by declareBoundary, which a `fresh` ask and a mission join or leave call, and
  // only when there genuinely was a board: an ordinary ask, and a boundary in a conversation
  // that had no board, add nothing to their result.
  // Not when the post landed back on that very board (its mission's, ADR 150): it is this
  // conversation's board still, and the daemon closed only this session's older rounds there.
  const abandonedUrl = session.pendingAbandon !== posted.boardId ? safeBoardUrl(session.pendingAbandon) : null;
  const abandonedNote = abandonedUrl
    ? `Abandoned board: ${abandonedUrl} (the board this conversation left by a fresh ask or a mission join or leave, closed by this ask). ` +
      `Call read with that URL to collect any answer left on it.`
    : '';
  // Every branch below returns through here, so the note cannot be forgotten by one of
  // them: appended to the text, which is the channel a client cannot drop.
  const askResult = (text, packet) => packetResult(abandonedNote ? `${text}\n${abandonedNote}` : text, packet);

  // This post landed, so the board the boundary walked away from can be closed (see
  // declareBoundary). Only here: a refused post -- the throw above -- leaves the previous
  // conversation's open round exactly as the reviewer left it, which is what makes a
  // refusal cost nothing but a re-post.
  await flushBoundary(session, posted.boardId);

  // Built here, never taken from the response body (see safeBoardUrl).
  const url = safeBoardUrl(posted.boardId);
  if (!url) throw new ToolError(`daemon returned an unusable board id: ${JSON.stringify(posted.boardId)}`);
  session.url = url;

  // The daemon announces a stranded round on its own now (ADR 55); this shim only
  // ever opens a tab for a thread's first board -- and not even then when the daemon
  // answered that the open was Suppressed, because some board on that daemon already has
  // a Watcher and a fresh tab would steal focus from the reviewer sitting on it (ADR 91).
  // The Banner announces the board instead.
  //
  // The daemon's answer and not this side's, for the same reason `awaited` below is: only
  // the daemon can see every board on this machine, while this process knows one thread in
  // one project directory. Absent on a daemon from before the field existed, which opens
  // exactly as it always has.
  //
  // A background session opens none at all: nobody is sitting at it, and the daemon's
  // notification and Flow are how its board reaches the PM.
  if (isFirstBoard && !posted.suppressed && !BACKGROUND) await openAuthorizedTab(posted.boardId, url);

  // A round with nothing awaited on it (see `isAwaited` above) has nothing a human
  // needs to submit, so there is nothing left to wait for — return the instant the
  // post lands. Opening the tab above stays best-effort either way: the shim spawns
  // the opener detached and never learns whether a tab actually appeared (see
  // openBoardTab), so "the tab opened" was never a state this could return on; "the
  // post succeeded" is.
  //
  // The daemon's own verdict wins when it gives one. `isAwaited` reads the RAW blocks and
  // cannot know what the daemon made of them: it was a page board whose `html` source
  // failed to resolve that first split the two answers (the daemon minted the round
  // not-awaited and never built a packet, while this side blocked out the full cap on a
  // round nothing would ever answer), and that particular case is now a refusal instead
  // (ADR.md entry 112) -- but the asymmetry it exposed is not, and the daemon is still the
  // only side that has seen the normalized round. `awaited` on the post response is that
  // same `mintAwait` result. Optional by design: a daemon from before the field existed
  // returns `undefined`, and the local shape check decides exactly as it did.
  if (posted.awaited === false || !isAwaited(blocks, wait)) {
    // AC 8: this call opens no `/wait`, so this response IS the thread's next packet, and
    // the daemon has drained into it whatever the thread was owed and no packet ever
    // carried -- an answer the reviewer sent after an earlier round's wait had ended,
    // and any comment left with nobody listening. Present only when the post carried
    // `noWait` (postThisRound) AND the daemon is new enough to have drained: both older
    // shapes arrive as `undefined` here and read as the empty packet this always was.
    const packet = {
      board: posted.boardId,
      thread: posted.thread,
      title,
      round: posted.round,
      status: 'posted',
      answers: Array.isArray(posted.answers) ? posted.answers : [],
      comments: Array.isArray(posted.comments) ? posted.comments : [],
      url,
    };
    const owed = packet.answers.length || packet.comments.length
      ? `\nThis round asked nothing, but the thread was owed what follows: answers sent after an ` +
        `earlier round ended, and comments nobody had collected. Each entry names the round it came ` +
        `from, and this is the one delivery: treat it as the reviewer's input.\n${summarizeAnswers(packet)}`
      : '';
    const text = `Board posted; no response needed (nothing awaited in this round).${owed}\nBoard: ${url}`;
    return askResult(text, packet);
  }

  // The round's stored deadline, which this wait follows (ADR 145). A daemon from before it
  // reports none and never moves one, so the wait falls back to this side's own cap.
  const reported = Date.parse(posted.awaitDeadline);
  let waited;
  try {
    waited = await blockingWait({
      boardId: posted.boardId,
      round: posted.round,
      deadlineAt: Number.isFinite(reported) ? reported : Date.now() + TIMEOUT_MS,
      readDeadline: () => readRoundDeadline(posted.boardId, posted.round),
      progressMs: PROGRESS_MS,
      onProgress: (elapsedMs, totalMs) => sendProgress(elapsedMs, totalMs, url),
      cancelled,
    });
  } catch (err) {
    if (err instanceof CancelledError) throw err;
    throw toolErrorFor(err, url);
  }

  const watch = answerWatch(posted.boardId, posted.round);
  if (waited.timedOut) {
    const text =
      `No response before the round's wait ran out. Explicit no-response, ` +
      `not a hang. Board is still open at ${url} — reopen it or post a fresh round to continue.${answerWatchText(watch)}`;
    return askResult(text, {
      board: posted.boardId,
      thread: posted.thread,
      title,
      round: posted.round,
      status: 'timeout',
      answers: [],
      comments: [],
      url,
      ...watch,
    });
  }

  const packet = { ...waited.packet, url };

  if (packet.status === 'discuss') {
    const text =
      `Reviewer chose Discuss in chat. STOP posting further boards for the rest of this session — ` +
      `continue the conversation in chat using the partial answers below instead.\n` +
      `${summarizeAnswers(packet)}\nBoard: ${packet.url}`;
    return askResult(text, packet);
  }

  // A `timeout` packet is the DAEMON's cap expiring, not the shim's, so `waited.timedOut`
  // above is false and this needs its own branch: falling through to "Board submitted."
  // tells the agent the reviewer answered when every answer is a synthesised
  // `unanswered` and the round is still open. Same wording as the shim-side cap, which
  // is the same event seen from the other side.
  if (packet.status === 'timeout') {
    Object.assign(packet, watch);
    const text =
      `No response before the round's wait ran out on the daemon. Explicit no-response, not a hang. ` +
      `The round is still open at ${packet.url} — reopen it or post a fresh round to continue.${answerWatchText(watch)}\n` +
      `${summarizeAnswers(packet)}`;
    return askResult(text, packet);
  }

  // The board was closed under this call: the conversation that owned it declared itself
  // over (ADR 69's boundary, or a direct abandon), and the daemon answers the blocked wait
  // at once instead of leaving it on a round nothing will ever answer. Its own branch,
  // because every other ending is a lie here — falling through to "Board submitted." below
  // reads a round of synthesised `unanswered` back as the reviewer's decisions, and the
  // timeout wording above would send the agent to reopen a board that is closed for good.
  // What survives is the comments: one left before the session walked away is owed to this
  // packet like any other, so they are summarised, not dropped.
  if (packet.status === 'abandoned') {
    const text =
      `Board abandoned: this round was closed before anyone answered it, because the conversation ` +
      `that owned the board declared itself over — a later ask started a new board, or the board ` +
      `was abandoned directly. No response is coming, and nothing below is a decision the reviewer ` +
      `made: this is neither an answer nor the wall-clock cap. Any comments below were left before ` +
      `it closed and still count. Post to the current board if the question still stands.\n` +
      `${summarizeAnswers(packet)}\nBoard: ${packet.url}`;
    return askResult(text, packet);
  }

  if (packet.status === 'submitted') {
    const text = `Board submitted.\n${summarizeAnswers(packet)}\nBoard: ${packet.url}`;
    return askResult(text, packet);
  }

  // Every ending this shim knows is branched above, so this is one it does not: a daemon
  // newer than the shim talking to it, most likely (`abandoned` arrived exactly that way).
  // It gets named, not dressed as a submit. "Board submitted." used to be the fall-through
  // for anything unrecognised, which is how a round of synthesised `unanswered` gets read
  // back as the reviewer's decisions — the one failure this whole surface exists to
  // prevent, and the fall-through would have made it again for the next status added.
  const text =
    `The wait ended with a status this shim has no branch for: ${JSON.stringify(packet.status)}. ` +
    `Nothing below is a decision anyone can vouch for — do not read the answers as the reviewer's, ` +
    `say plainly that the outcome is unrecognised, and open the board yourself. If the daemon is ` +
    `newer than this shim, ./install.sh from the claude-board repository updates both.\n` +
    `${summarizeAnswers(packet)}\nBoard: ${packet.url}`;
  return askResult(text, packet);
}

/** `read` (ADR 115): one board's rounds, answers and comments, by URL or id, from any
 * conversation. Session state is untouched -- this reads a board, it does not join it,
 * so reading the board a previous conversation left behind never makes it this
 * conversation's board.
 *
 * No `assertInteractive`/`assertCanOpenTab`, unlike `ask`: those two refuse to put a
 * board in front of a human who is not there. This one puts nothing in front of anybody
 * and writes nothing -- it hands back what a human already typed -- so an unattended run
 * collecting an answer left overnight is a legitimate caller, not the case those
 * refusals exist for. */
async function readTool(args) {
  if (!SECRET) throw new ToolError(missingSecretMessage('this machine has no claude-board local secret.', 'read'));
  const boardId = boardIdFrom(args && args.board);
  if (!boardId) {
    throw new ToolError(
      `read requires "board": a claude-board board URL (${BASE_URL}/b/<id>) or a bare board id, ` +
      `not ${JSON.stringify((args && args.board) ?? null)}. Nothing was read. The URL is the one every ` +
      `ask result ends with, and an ask with fresh names the board it abandoned in the same way.`
    );
  }
  const url = safeBoardUrl(boardId);
  let doc;
  try {
    doc = await httpJson('GET', `${BASE_URL}/api/board/${boardId}/read`, null, { timeoutMs: POST_TIMEOUT_MS });
  } catch (err) {
    // Its own message, because it is the one failure a caller can act on without
    // touching the daemon: an id that no longer names anything. Everything else --
    // unreachable, unauthorized, refused -- reads exactly as it does for `ask`.
    if (err && err.statusCode === 404) {
      throw new ToolError(
        `no board ${boardId} on this daemon: nothing was ever created under that id here, or the ` +
        `index's prune has since removed it. Nothing was read. Check the URL, or open the board ` +
        `index at ${BASE_URL}/ to find the board.`
      );
    }
    throw toolErrorFor(err, url, 'read');
  }
  // The URL is this process's own, never the response body's (see safeBoardUrl), and the
  // read document rides the same three channels a packet does -- text first, because it
  // is the only one a client cannot drop.
  const packet = { ...doc, url: url ?? doc.url ?? null };
  return packetResult(`${summarizeBoardRead(packet)}\nBoard: ${packet.url}`, packet);
}

/** `mission` (MISSION_TOOL above): one daemon call per action, the answer handed back as
 * JSON on the text channel and as `structuredContent`.
 *
 * No `assertInteractive`, like `read`: a status write puts nothing in front of a human,
 * and the sessions that write most are the unattended ones. */
async function missionTool(args) {
  if (!SECRET) throw new ToolError(missingSecretMessage('this machine has no claude-board local secret.', 'mission'));
  const action = args && args.action;
  const key = args && args.key;
  const needKey = () => {
    if (typeof key !== 'string' || !MISSION_KEY_RE.test(key)) {
      throw new ToolError(`mission ${action} requires "key": letters, digits, - and _, at most 80, not ${JSON.stringify(key ?? null)}`);
    }
    return key;
  };
  const needOrder = () => {
    const order = args.order;
    if (typeof order !== 'string' || !/^[A-Za-z0-9_-]{1,64}$/.test(order)) throw new ToolError(`mission ${action} requires "order": the order id, not ${JSON.stringify(order ?? null)}`);
    return order;
  };
  // The caller's session as the daemon matches it: the id the agent passed, and this shim's
  // parent process, which a /clear keeps under the new id.
  const sessionOf = ({ required }) => {
    const id = args.session;
    if (id === undefined && !required) return null;
    if (typeof id !== 'string' || !/^[A-Za-z0-9][A-Za-z0-9_-]{0,127}$/.test(id)) {
      throw new ToolError(`mission ${action} ${required ? 'requires' : 'takes'} "session": the caller's own session id (CLAUDE_CODE_SESSION_ID), not ${JSON.stringify(id ?? null)}`);
    }
    return { id, ...(sessionField().session || {}) };
  };
  let method;
  let route;
  let body = null;
  let heartbeat = null;
  if (action === 'list') {
    method = 'GET';
    if (args.all != null && typeof args.all !== 'boolean') throw new ToolError(`mission list takes "all" as a boolean, not ${JSON.stringify(args.all)}`);
    route = `/api/missions${args.all === true ? '?all=1' : ''}`;
  } else if (action === 'read') {
    method = 'GET';
    route = `/api/mission/${needKey()}`;
  } else if (action === 'write') {
    const fields = args.fields;
    if (!fields || typeof fields !== 'object' || Array.isArray(fields)) throw new ToolError('mission write requires "fields": an object of the fields to set');
    method = 'POST';
    route = `/api/mission/${needKey()}`;
    body = fields;
    const ref = sessionOf({ required: false });
    heartbeat = ref && { ...ref, beat: true };
  } else if (action === 'join') {
    if (args.phase !== undefined && !['grill', 'direct', 'landing'].includes(args.phase)) throw new ToolError(`mission join takes "phase" as grill, direct or landing, not ${JSON.stringify(args.phase)}`);
    if (args.takeover !== undefined && typeof args.takeover !== 'boolean') throw new ToolError(`mission join takes "takeover" as a boolean, not ${JSON.stringify(args.takeover)}`);
    method = 'POST';
    route = `/api/mission/${needKey()}/join`;
    body = { ...sessionOf({ required: true }), ...(args.phase !== undefined ? { phase: args.phase } : {}), ...(args.takeover !== undefined ? { takeover: args.takeover } : {}) };
  } else if (action === 'leave') {
    method = 'POST';
    route = `/api/mission/${needKey()}/leave`;
    body = sessionOf({ required: true });
  } else if (action === 'binding') {
    const ref = sessionOf({ required: true });
    method = 'GET';
    route = `/api/binding?${new URLSearchParams(Object.entries(ref).map(([k, v]) => [k, String(v)]))}`;
  } else if (action === 'seen') {
    method = 'POST';
    route = `/api/mission/${needKey()}/order/${needOrder()}/seen`;
    body = sessionOf({ required: true });
  } else if (action === 'order') {
    if (typeof args.text !== 'string' || !args.text.trim()) throw new ToolError(`mission order requires "text": the PM's words, verbatim, not ${JSON.stringify(args.text ?? null)}`);
    method = 'POST';
    route = `/api/mission/${needKey()}/order`;
    body = { kind: 'pm', text: args.text };
  } else if (action === 'resent') {
    method = 'POST';
    route = `/api/mission/${needKey()}/order/${needOrder()}/resent`;
    body = {};
  } else if (action === 'relay') {
    const boardId = boardIdFrom(args.board);
    if (!boardId) throw new ToolError(`mission relay requires "board": a board URL or bare board id, not ${JSON.stringify(args.board ?? null)}`);
    method = 'POST';
    route = `/api/board/${boardId}/relay`;
    body = { round: args.round, answers: args.answers ?? [], words: args.words };
  } else if (action === 'ack') {
    method = 'POST';
    route = `/api/mission/${needKey()}/order/${needOrder()}/ack`;
    body = {};
  } else if (action === 'close') {
    const boardId = boardIdFrom(args.board);
    if (!boardId) throw new ToolError(`mission close requires "board": a board URL or bare board id, not ${JSON.stringify(args.board ?? null)}`);
    if (!Number.isInteger(args.round) || args.round < 1) throw new ToolError(`mission close requires "round": the round to close, not ${JSON.stringify(args.round ?? null)}`);
    method = 'POST';
    route = `/api/board/${boardId}/abandon`;
    // This shim's own session, so the round closes only when it is this session's. With no
    // session to name there is no round of its own to close.
    const own = sessionField();
    if (!own.session) throw new ToolError('mission close cannot name this session: its process\'s start did not read. Nothing was closed.');
    body = { ...own, round: args.round };
  } else {
    throw new ToolError(`mission requires "action": one of ${MISSION_ACTIONS.join(', ')}, not ${JSON.stringify(action ?? null)}`);
  }
  const call = async (m, r, b, { absentOk = false } = {}) => {
    try {
      return await httpJson(m, `${BASE_URL}${r}`, b, { timeoutMs: POST_TIMEOUT_MS });
    } catch (err) {
      if (absentOk && err?.statusCode === 404) return null;
      if (typeof err?.statusCode === 'number' && err.statusCode !== 401) {
        const elsewhere = err.statusCode === 409 && typeof err.body?.mission === 'string' ? ` (this session holds mission ${err.body.mission}: leave it first)` : '';
        const held = err.statusCode === 409 && err.body?.session ? ` (bound: ${JSON.stringify(err.body.session)})` : '';
        throw new ToolError(`mission ${action} refused by the daemon (HTTP ${err.statusCode}): ${err.message}${elsewhere}${held}`);
      }
      throw toolErrorFor(err, null, 'mission');
    }
  };
  // A write naming its session is that session's heartbeat first, a heartbeat only
  // (`beat`): a session the mission is not bound to (another holds it, this one left, or
  // it holds only a launch's reservation) is a 409 and writes nothing. A mission not yet on
  // the board has no session to beat, and the write creates it.
  if (heartbeat) await call('POST', `/api/mission/${key}/session`, heartbeat, { absentOk: true });
  const answer = await call(method, route, body);
  // Each round reopened under this session (ADR 151), as its join names it or, after a
  // takeover, its binding: with the answer watch that wakes the session on its Send, as a
  // `timeout` packet names one (ADR 146), and the board's url built here, never the response
  // body's (see safeBoardUrl): on every entry, null where its board is no board id. The
  // watch is named only where the entry names a board and a round.
  if ((action === 'join' || action === 'binding') && Array.isArray(answer?.reopened)) {
    answer.reopened = answer.reopened.map(r => {
      const url = safeBoardUrl(r?.board);
      return { ...r, url, ...(url && Number.isInteger(r.round) ? answerWatch(r.board, r.round) : {}) };
    });
  }
  // A join or leave changes the mission this conversation's boards link to, and the board
  // this shim reuses keeps the mission it linked first (src/server.mjs): the next ask
  // starts a board of its own, as `fresh` does. Joining again the mission this shim joined
  // keeps the board, and so does a join that bound nothing (a takeover still pending).
  if (action === 'leave' || (action === 'join' && answer?.bound === true)) {
    const now = action === 'join' ? key : null;
    if (!(now && now === session.missionKey)) declareBoundary(session);
    session.missionKey = now;
  }
  return { content: [{ type: 'text', text: JSON.stringify(answer) }], isError: false, structuredContent: answer };
}

// ---------------------------------------------------------------------------
// JSON-RPC 2.0 over newline-delimited JSON on stdio.
// ---------------------------------------------------------------------------

function write(obj) {
  process.stdout.write(JSON.stringify(obj) + '\n');
}

function respond(id, result) {
  write({ jsonrpc: '2.0', id, result });
}

function respondError(id, code, message) {
  write({ jsonrpc: '2.0', id, error: { code, message } });
}

/** The board URL rides along in every progress message, not just the final result:
 * it is the fallback that cannot fail, and it has to reach the human *before* they
 * submit, not after. */
function sendProgressNotification(token, elapsedMs, totalMs, boardUrl) {
  write({
    jsonrpc: '2.0',
    method: 'notifications/progress',
    params: {
      progressToken: token,
      progress: elapsedMs,
      total: totalMs,
      message: `waiting for reviewer… ${formatDuration(elapsedMs)} elapsed` + (boardUrl ? ` — board: ${boardUrl}` : ''),
    },
  });
}

// One thread per CONVERSATION, not per shim process (ADR.md entry 69): board id /
// thread id remembered across calls, so the second `ask` in a conversation pushes a round
// into the same board instead of opening a new one — until `fresh` says the conversation
// that minted it is gone, which clears both and starts the next one over. This process
// outlives `/clear`, so the flag is the only thing that can tell those two apart.
// Nothing call-scoped lives here (see askTool's comment).
const session = { boardId: null, thread: null, threadAdopted: false, url: null, creatingThread: null, createRequestId: null, pendingAbandon: null, missionKey: null };

/** In-flight `tools/call` requests by JSON-RPC id, so `notifications/cancelled` has
 * something to cancel. Without it a cancelled call leaks three things: the progress
 * interval, the client-side wait, and the daemon-side /wait poll loop, which then runs
 * on a board nobody is coming back to. */
const inFlightCalls = new Map();

function cancelCall(requestId, reason) {
  const cancel = inFlightCalls.get(requestId);
  if (!cancel) return false;
  logErr(`cancelling in-flight ask (request ${requestId})${reason ? `: ${reason}` : ''}`);
  cancel();
  return true;
}

async function handleToolsCall(id, params) {
  const name = params && params.name;
  const args = (params && params.arguments) || {};
  const progressToken = params && params._meta && params._meta.progressToken;

  if (name !== 'ask' && name !== 'read' && name !== 'mission') {
    return respondError(id, -32602, `unknown tool: ${name}`);
  }

  // Built per call and passed down as an argument. Closing over THIS call's token
  // is the whole point: a later `ask` must not be able to steal this one's stream.
  const sendProgress = (elapsedMs, totalMs, boardUrl) =>
    sendProgressNotification(progressToken ?? id, elapsedMs, totalMs, boardUrl);

  let wasCancelled = false;
  const cancelled = new Promise(resolve => {
    inFlightCalls.set(id, () => { wasCancelled = true; resolve(CANCELLED); });
  });

  try {
    // `read` shares every one of these arms deliberately: the cancellation registration
    // (a read that somehow outlives its caller is cancellable like anything else), the
    // ToolError-to-result conversion, and the unexpected-failure log. What it does not
    // share is `session` -- see readTool.
    const result = name === 'read'
      ? await readTool(args)
      : name === 'mission'
        ? await missionTool(args)
        : await askTool(args, session, { sendProgress, cancelled });
    if (wasCancelled) return; // MCP: a cancelled request gets no response
    return respond(id, result);
  } catch (err) {
    if (err instanceof CancelledError || wasCancelled) {
      logErr(`${name} (request ${id}) stopped: ${err && err.message || 'cancelled'}`);
      return; // deliberately silent: the client already moved on
    }
    // `read` names the board in its ARGUMENT, never the live session's: this tool touches
    // no session, and an error packet pointing at whatever board this conversation last
    // posted sends the agent to a board that has nothing to do with the failure. An
    // argument naming no board leaves both fields null, which is what the packet's own
    // shape already means by "no board".
    // `mission` answers in its own shape, not a board packet: its record is no board.
    if (name === 'mission') {
      const message = err instanceof ToolError ? err.message : `mission failed unexpectedly: ${err && err.message || err}`;
      if (!(err instanceof ToolError)) logErr('mission failed unexpectedly:', err && err.stack || err);
      return respond(id, { content: [{ type: 'text', text: message }], isError: true });
    }
    const readBoardId = name === 'read' ? boardIdFrom(args && args.board) : null;
    const extra = name === 'read'
      ? { title: null, board: readBoardId, url: safeBoardUrl(readBoardId) }
      : { title: args && args.title, board: session.boardId, url: session.url };
    if (err instanceof ToolError) {
      return respond(id, errorResult(err.message, extra));
    }
    logErr(`${name} failed unexpectedly:`, err && err.stack || err);
    return respond(id, errorResult(`${name} failed unexpectedly: ${err && err.message || err}`, extra));
  } finally {
    inFlightCalls.delete(id);
  }
}

async function handleMessage(msg) {
  if (!msg || msg.jsonrpc !== '2.0') return;
  const { id, method, params } = msg;

  switch (method) {
    case 'initialize':
      return respond(id, {
        protocolVersion: '2024-11-05',
        capabilities: { tools: {} },
        serverInfo: { name: 'claude-board', version: PKG_VERSION },
      });
    case 'notifications/initialized':
      return; // notification: no response
    case 'notifications/cancelled': {
      // The user pressed escape (or the client gave up). Stop the wait, the
      // progress interval and the daemon-side polling this call is driving —
      // ignoring this leaves all three running for up to the full TIMEOUT_MS cap.
      const requestId = params && params.requestId;
      if (!cancelCall(requestId, params && params.reason)) {
        logErr(`cancellation for unknown or finished request ${requestId}; nothing to stop`);
      }
      return;
    }
    case 'ping':
      return respond(id, {});
    case 'tools/list':
      return respond(id, { tools: [ASK_TOOL, READ_TOOL, MISSION_TOOL] });
    case 'tools/call':
      return handleToolsCall(id, params);
    default:
      if (id !== undefined) return respondError(id, -32601, `method not found: ${method}`);
      return; // unknown notification: ignore
  }
}

const rl = readline.createInterface({ input: process.stdin, crlfDelay: Infinity });

rl.on('line', line => {
  const trimmed = line.trim();
  if (!trimmed) return;
  let msg;
  try {
    msg = JSON.parse(trimmed);
  } catch (err) {
    logErr('invalid JSON-RPC line, ignoring:', err.message);
    return;
  }
  handleMessage(msg).catch(err => logErr('unhandled error handling message:', err && err.stack || err));
});

rl.on('close', () => process.exit(0));

logErr(`claude-board mcp shim ready (daemon at ${BASE_URL}, timeout ${formatDuration(TIMEOUT_MS)}, progress every ${formatDuration(PROGRESS_MS)})`);
