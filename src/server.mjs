// The node:http daemon: routes, the Host check, a polling wait on
// /api/board/:id/wait, and the SSE push on /api/board/:id/events. See
// PROTOCOL.md "HTTP surface" and "SSE events".
//
// Four gates, in this order:
//
//   1. Host is loopback, with no forwarder's header on it, or the one configured away
//      name, on every route                      -> 403, no body
//   2. non-GET is same-origin                    -> 403, no body
//   3. a write holds a credential                -> 401, no body
//   4. a read holds a credential                 -> 401, a page naming the fix
//
// Both credential gates are written as "everything, minus an explicit exception list",
// never as an enumeration of the routes that need them: a route added later is gated by
// default rather than by whoever adds it remembering. The one exception to (3) is the
// away sign-in button, `POST /auth/<token>` from the away origin itself (`isAwaySignIn`),
// whose token is what it spends. The exception list for (4) is
// `GET /api/health` (install.sh polls it with plain curl to decide whether the service
// came up, and it reveals only a version string, an opaque daemon identity (DAEMON_ID)
// and the process pid), `GET /auth/<token>`, which is the route that HANDS OUT the
// credential and so cannot require it (away it answers only the page whose button does),
// `GET /signin/<token>`, which grants nothing
// (src/signin-link.mjs), and the vendored mermaid file. `isOpenRoute` is the list.
//
// Gate 1 also decides the request's origin kind (`requestOrigin`), from the Host: a
// forwarder's header grants nothing, and refuses a loopback name. A request on the away
// origin (src/away.mjs) has a signed-in browser's powers and no more: its secret header is
// ignored, so only the cookie counts, and the open list is `/auth/<token>` and the mermaid
// file.
//
// A credential is one of exactly two things (src/secret.mjs):
//
//   * the local secret, in the `x-claude-board-secret` header. The shim holds it,
//     because it can read a 0600 file. Only this one may create a board or mint a
//     sign-in link, the only routes that resolve a file.
//   * the session cookie, derived from the secret, which a browser gets by following a
//     single-use handoff (src/handoff.mjs). It reads boards and answers them, and is
//     refused in the secret header, so it can never resolve a file. The tap cookie set beside
//     it opens a board page from a link on another site, and nothing else (ADR 159).
//
// This overturned "read routes stay open", and deleted the
// board-scoped submit token that decision forced. What that decision cost, plainly:
// any local process that could reach the port read every board — source excerpts,
// questions, answers — and could forge an answer on any board whose page it could
// fetch. Defensible for one author on one machine, not for a posture a stranger
// inherits by running one command.
//
// Waiting survives a daemon restart in principle: /wait polls the store (the
// source of truth) on disk rather than holding process-local state, so a waiter
// that reattaches after a restart sees exactly what a waiter that never
// disconnected would see. SSE survives it too, but differently: nothing can mutate
// the board while the daemon is down, so a client whose connection drops on
// restart just reconnects (EventSource does this natively) and picks up live
// pushes again with nothing missed in between (KeepAlive restarts the daemon on a
// crash; ./install.sh restarts it to take an update).

import http from 'node:http';
import { readFileSync } from 'node:fs';
import { homedir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { execFile } from 'node:child_process';
import { randomBytes, createHash } from 'node:crypto';
import { readBoard, readBoardBlocks, readMission, writeBoard, writePage, readAsset, boardHome, boardSummaries, boardSummary, warnUnreadable, searchBoards, pruneStore, migrateMissions, warmSummaries, writeBoardImages, readBoardImage, boardImagePath, SAFE_BOARD_ID } from './store.mjs';
import { decodeSubmitImages, boardImageNames, imageContentType, IMAGE_NAME } from './images.mjs';
import { ASSET_NAME, MERMAID_ASSET_NAME, SHARED_ASSETS, assetContentType } from './assets.mjs';
import { createBrowserStreams, boardVersionOf } from './browser-stream.mjs';
import { STREAM_WORKER_FILE, STREAM_WORKER_SOURCE, BOARD_TAB_DAEMON_EVENTS } from './stream-worker.mjs';
import { readSecret, secretPath, secretMatches, sessionToken, sessionCookieMatches, tapCookieMatches, signInCookies, SECRET_HEADER } from './secret.mjs';
import { readAway, isAwayHost } from './away.mjs';
import { createHandoffStore, handoffTarget, recoveryCommand, awayCommand, HANDOFF_TOKEN_RE, HANDOFF_ORIGIN, AWAY_LINK_TTL_MS, DEFAULT_PORT, DEFAULT_WAIT_TIMEOUT_MS, waitCeilingMs } from './handoff.mjs';
import { createSigninStore, signinRefusal, startSignin, SIGNIN_STARTED_PAGE, SIGNIN_SPENT_PAGE } from './signin-link.mjs';
import { createBoard, addRound, amendRound, abandonOpenRounds, roundOwnedBy, roundPostedBy, roundFolder, folderOfRound, handOverRounds, applySubmit, buildPacket, roundAnswers, dropResolved, resolveComments, questionBlocks, SUPPRESSED, ANSWERS_DELIVERED, roundContentDrifted } from './board.mjs';
import { renderBoardPage, roundInView, renderRoundSection, renderBlock, groupCommentsByBlock, renderRefusalPage, renderFromElsewherePage, renderSignInPage, boardForClient, holdStages, holdAllStages, holdRoundsOffScreen, renderStageFrames, stageShas, CSP, INDEX_CSP, SIGN_IN_CSP, REFUSAL_CSP } from './render.mjs';
import { renderFlowPage, renderIndexPage, renderFrontPage } from './indexpage.mjs';
import { frontParts, roundGraph, sessionOf } from './front-page.mjs';
import { frontHref } from './track-bar.mjs';
import { missionPages, openingRound } from './mission-pages.mjs';
import { folderName } from './boards-list.mjs';
import { activeCount, onPm } from './topbar.mjs';
// The one shape rule for "is this round a full-viewport page" (ADR.md entry 33),
// imported rather than restated so the push path and the page path can never
// disagree about what a page round is -- see buildRoundPushPayload below.
import { isPageRound, roundIsAwaited, roundIsAwaitedOpen, roundWaitLapsed, roundDeadlineMoves, closeLapsedAwaitedRounds, waitingRounds } from './badge.mjs';
import { createPomodoro, readDoc as readPomodoroDoc } from './pomodoro.mjs';
import { notifyBoundary, notifyTest } from './notify.mjs';
import { isCue, cuePath } from './cues.mjs';
import { resolveRefRoots, probeFolderRead, resolveBoardCwd } from './resolve.mjs';
import { createStrandedWatch } from './stranded.mjs';
import { createMissionWatch } from './mission-watch.mjs';
import { createMissionsCache } from './missions-cache.mjs';
import { createIndexRows } from './index-rows.mjs';
import { MAX_POST_BYTES, MAX_DRAINED_BYTES, MAX_SUBMIT_BYTES, postTooLargeMessage } from './post-limit.mjs';
import { activityMinMs } from './activity.mjs';
import { getMissionView, missionView, upsertMission, setTrack, moveStep, tickStep, launchMission, bindSession, joinMission, leaveMission, leaverHandedOver, recordReopened, sessionMatches, sameStart, addOrder, ackOrder, seenOrder, resentOrder, linkBoard, missionBoardId, recordFire, recordPrFacts, assertMissionKey, SAFE_MISSION_KEY } from './missions.mjs';
import { outlineMarkup, outlineModel } from './outline.mjs';
import { createBindingIndex } from './bindings.mjs';
import { readSpinDown, setSpinDown, spinDownBrief } from './spin-down.mjs';
import { createSessionList, validateSessionRef, bindBoardSession } from './sessions.mjs';

// Declared in src/handoff.mjs (which this module imports, so it cannot import back) and
// re-exported here, where every caller has always looked for it.
export { DEFAULT_PORT } from './handoff.mjs';

// Heartbeat comment lines (`: heartbeat\n\n`) keep an idle SSE connection alive
// through proxies and idle timers that would otherwise drop it; SSE comment lines
// are invisible to EventSource's message events, so they never surface as a stray
// event to client code. Overridable so the check can prove the stream survives a
// heartbeat interval without a multi-second sleep. See PROTOCOL.md "SSE events".
export const DEFAULT_SSE_HEARTBEAT_MS = 15_000;

function sseHeartbeatMs() {
  const v = Number(process.env.CLAUDE_BOARD_SSE_HEARTBEAT_MS);
  return Number.isFinite(v) && v > 0 ? v : DEFAULT_SSE_HEARTBEAT_MS;
}

/** How long a board stays Attended after its tab last had FOCUS (CONTEXT.md "Attended";
 * ADR.md entry 73). Two minutes, because the posture this product is built for is a board
 * tab sitting behind the terminal: read as a live boolean, that tab counts as nobody
 * watching and its board strands within seconds of every glance away, roughly once a
 * minute all day. The window is what makes an open tab mean "the reviewer is around".
 *
 * A tab that is focused RIGHT NOW is Attended for as long as it stays focused, with no
 * clock on it at all -- idle detection was considered and refused, so nothing here reads
 * the reviewer's keyboard to decide whether they are present. The window only ever bounds
 * how long a tab that has LOST focus keeps counting.
 *
 * An environment variable rather than a settings row, exactly like the stranded grace
 * below and for the same two reasons: it is a characteristic of the machine, not a
 * preference, and a check has to be able to drive the rule without sleeping two real
 * minutes. Zero, negative, empty and unparseable all fall back to the default, so that
 * blanking it (the ordinary way an operator turns a knob off) cannot silently reinstate
 * the bug this exists to fix. */
export const DEFAULT_ATTENDED_WINDOW_MS = 120_000;

function attendedWindowMs() {
  const v = Number(process.env.CLAUDE_BOARD_ATTENDED_WINDOW_MS);
  return Number.isFinite(v) && v > 0 ? v : DEFAULT_ATTENDED_WINDOW_MS;
}

/** SSE subscriber registry, keyed by board id, one entry per Watcher (CONTEXT.md).
 *
 * Keyed by a server-minted `watcherId` rather than by `res` alone, so an `attended`
 * report can name which Watcher it is updating without the daemon ever trusting an
 * identifier the tab chose for itself; `handleEvents` below sends that id as the
 * stream's first event. Entries live exactly as long as the subscription does, which
 * is what makes "a tab that goes away stops counting" true with no timeout of its own.
 *
 * Exported for the checks: `res` is never inspected here, only held and later
 * `.write()`n, so a stand-in carrying a `write` method (or none) is enough. */
export function createSseHub() {
  const subs = new Map(); // boardId -> Map<watcherId, { res, attended, seq, focusedAt, fillsHeld }>

  /** How much longer this board counts as Attended. See the `attendedRemainingMs` entry
   * on the returned object for what the three answers mean. A plain function rather than
   * a `this.` call between two methods, so a caller that pulls one method off the hub does
   * not get a broken one. */
  function remainingMs(boardId) {
    const board = subs.get(boardId);
    if (!board) return 0;
    let best = 0;
    for (const watcher of board.values()) {
      if (watcher.attended === true) return Infinity;
      if (watcher.focusedAt > 0) best = Math.max(best, attendedWindowMs() - (Date.now() - watcher.focusedAt));
    }
    return Math.max(0, best);
  }

  return {
    /** `fillsHeld`: the tab's page script declared it can fill a held stage frame
     * (`handleEvents`), so `broadcast` may send it one. `relay`: the tab rides its
     * browser's shared stream (src/browser-stream.mjs), so `broadcast` hands it the
     * event's name and JSON instead of writing `res` a frame of its own. */
    subscribe(boardId, res, { fillsHeld = false, relay = null } = {}) {
      let board = subs.get(boardId);
      if (!board) { board = new Map(); subs.set(boardId, board); }
      const watcherId = randomBytes(16).toString('hex');
      // A freshly opened stream is Attended-UNKNOWN (`null`), not Attended-true. The
      // page corrects it within one round trip -- src/ui.mjs's `watcher` event handler
      // reports the tab's real state the moment it learns this id -- so the unknown
      // state lasts milliseconds, but it is a distinct state and the difference is
      // load-bearing twice over. It is not evidence the reviewer is there, so it can
      // neither end an absence nor hold a banner back (`attendedRemainingMs` below, which
      // the stranded rule asks, answers 0 for it); and it is not evidence they are gone
      // either, so `anyWatcher` and `clientCount` still count it as an open tab.
      board.set(watcherId, { res, attended: null, seq: -1, focusedAt: 0, fillsHeld, relay });
      return watcherId;
    },
    unsubscribe(boardId, watcherId) {
      const board = subs.get(boardId);
      if (!board) return;
      board.delete(watcherId);
      if (board.size === 0) subs.delete(boardId);
    },
    /** `data` is the payload, or a function of whether the subscriber fills held stage
     * frames that answers it: a push renders a stage the tab holds held, and a tab whose
     * script cannot fill one gets every stage whole (ADR 122). Each answer is built once,
     * and only when a subscriber needs it, before any write: an answer that throws is
     * logged and its subscribers miss this push, while a write that throws is a dead
     * connection. The post or Send that pushes has already been stored by then, so it
     * still answers its caller. */
    broadcast(boardId, eventName, data) {
      const board = subs.get(boardId);
      if (!board || board.size === 0) return;
      const payloads = new Map();
      for (const { fillsHeld } of board.values()) {
        if (payloads.has(fillsHeld)) continue;
        try {
          const body = typeof data === 'function' ? data(fillsHeld) : data;
          payloads.set(fillsHeld, JSON.stringify(body));
        } catch (err) {
          payloads.set(fillsHeld, null);
          console.error(`claude-board: could not build the ${eventName} push for board ${boardId}: ${(err && err.message) || err}`);
        }
      }
      for (const { res, fillsHeld, relay } of board.values()) {
        const json = payloads.get(fillsHeld);
        if (json === null) continue;
        try {
          if (relay) relay(eventName, json);
          else res.write(`event: ${eventName}\ndata: ${json}\n\n`);
        } catch { /* dead connection; the 'close' handler cleans it up */ }
      }
    },
    /** How many browsers currently have this board open, reported on the POST response.
     * Nothing in bin/ reads it: the shim opens a tab for a thread's FIRST board only,
     * and the daemon announces a stranded round itself (ADR.md entry 55). */
    clientCount(boardId) {
      const board = subs.get(boardId);
      return board ? board.size : 0;
    },
    /** Does ANY board on this daemon have a Watcher -- any board, any project, focused
     * or not? What a fresh board's auto-open is Suppressed on (ADR.md entry 91), and the
     * one question no other process can answer: the shim sees one thread in one project
     * directory, and the daemon is where every board on this machine is visible.
     *
     * Deliberately NOT `attendedRemainingMs`: a tab left open behind the
     * terminal is still a reviewer's place in a browser window, and yanking a new tab in
     * front of it is the focus theft entry 91 is about, whether or not that tab happens
     * to be looked at right now.
     *
     * WHY THIS IS NOT `subs.size > 0`, which is what it looks like it should be. A
     * subscription is removed by `handleEvents`'s cleanup, which runs from the response's
     * own `close` LISTENER -- and a socket is torn down before its listeners are called,
     * so between a tab going away and this map hearing about it there is a window holding
     * an entry no browser is on the other end of. It is microseconds on an idle machine
     * and long enough to lose a race on a busy one (measured: `test/check-stranded.mjs`
     * fails reliably under CPU contention and never fails without it).
     *
     * That window is not a flake to be slept through. The answer is written onto the board
     * PERMANENTLY, so a board minted inside it is stamped Suppressed forever: no tab is
     * opened for it, and a Banner is raised about a board that should simply have opened
     * -- exactly inverted, and unrecoverable, from one lost race.
     *
     * So the test is what a Watcher IS (CONTEXT.md: an open board tab holding a live
     * stream): a subscription this daemon can still WRITE an event to. `socket.writable`
     * goes false when the peer hangs up, in the same turn the socket is torn down and
     * strictly before any close listener runs, so it closes the listener-scheduling half
     * of the window; what is left is only the genuine one, between a tab vanishing and
     * this machine's TCP stack learning of it, which no local check can close and which
     * every other reader of this hub already lives with. Backpressure does not enter into
     * it -- a full write buffer leaves `writable` true and returns false from `write`. */
    anyWatcher() {
      for (const board of subs.values()) {
        for (const { res } of board.values()) {
          if (!res.writableEnded && !res.destroyed && res.socket && res.socket.writable) return true;
        }
      }
      return false;
    },
    /** Record whether one Watcher's tab is Attended; returns whether the report was
     * APPLIED, which is what `handleAttended` gates the stranded rule on. A report
     * naming a `watcherId` this board has no live subscription for -- a reconnect race,
     * or a report whose tab had already closed -- is dropped silently: the tab has no
     * way to know that timing from its own side, so refusing it would only teach the
     * page to retry forever.
     *
     * `seq` is the page's own monotonic counter for the edge it is reporting, and it is
     * what keeps two reports in flight at once from landing in the wrong order: a focus
     * and a blur ~100ms apart are two POSTs on two connections, so the network decides
     * which arrives first. Applied in arrival order they can leave a Watcher marked
     * attended with the reviewer gone -- `attendedRemainingMs` then Infinity forever, every
     * evaluate resolving to `returned`, no grace ever armed and no banner for the rest
     * of that wait, with no further DOM edge coming to correct it -- or, reversed, fire
     * a banner at a reviewer who is looking at the board. A report carrying no `seq` is
     * applied and leaves the counter alone: degrade, do not refuse. */
    setAttended(boardId, watcherId, attended, seq = null, sinceFocusMs = null) {
      const board = subs.get(boardId);
      const watcher = board && board.get(watcherId);
      if (!watcher) return false;
      if (Number.isInteger(seq)) {
        if (seq <= watcher.seq) return false; // an older edge, overtaken in flight
        watcher.seq = seq;
      }
      // The last instant this tab is known to have had focus, which is what the two-minute
      // look-away window counts from (ADR.md entry 73). Stamped when a report SAYS the tab
      // is focused, and equally when a report says it has just STOPPED being focused --
      // the tab had focus right up to this instant, so a blur starts the window here, not
      // back when focus was gained. Without the second half, a tab focused for ten minutes
      // and then buried would be treated as last-focused ten minutes ago and strand at once.
      if (watcher.attended === true || attended) watcher.focusedAt = Date.now();
      // A RECONNECT is the case this Watcher cannot observe for itself: it was minted
      // seconds ago by a fresh `/events` stream, so a buried tab's first report through it
      // is `false` against a `focusedAt` of zero and the window reads as spent. The page
      // carries how long ago IT last had focus (`sinceFocusMs`, src/ui.mjs) and that seeds
      // the stamp -- but only when this Watcher has no observation of its own, so a report
      // can never EXTEND a window the daemon is already tracking, and never invent one for
      // a tab that has not said it had focus at all.
      //
      // It is the page's own claim, like `attended` beside it, and the same write
      // credential reaches both. Not merely a weaker `attended: true`, though, and the
      // difference is worth naming: a seeded window holds a banner back WITHOUT opening the
      // return gate, where `attended: true` opens it -- a quieter state rather than a lesser
      // one. Both buy silence; neither buys a second banner for a round already announced,
      // which is the mark's business. A value old enough to be already spent lands as an
      // expired window, not an error.
      else if (!watcher.focusedAt && Number.isInteger(sinceFocusMs) && sinceFocusMs >= 0) {
        watcher.focusedAt = Date.now() - sinceFocusMs;
      }
      watcher.attended = !!attended;
      return true;
    },
    /** CONTEXT.md "Attended", OR-across-Watchers, with its answer in milliseconds: how
     * much longer this board counts as Attended, which is what the stranded rule needs to
     * know WHEN to ask again (ADR.md entry 73). A board with no Watchers at all answers 0,
     * and so does one whose Watchers have not reported yet -- what keeps a hidden tab's
     * reconnect (a dropped socket, a laptop wake, a daemon restart) from reading as the
     * reviewer returning (PROTOCOL.md, `POST /api/board/:id/attended`: "unknown, not
     * attended").
     *
     * `Infinity` means a tab is focused right now -- the reviewer is here, and no clock is
     * running on them. A finite number is how much of the look-away window is left on the
     * tab that last had focus; `0` is a board nobody is watching.
     *
     * Without this the window would be a mute button rather than a delay: the rule fires
     * on events, and no event fires when a window expires, so a board whose only tab was
     * buried and then left alone would go from "attended for two minutes" to "attended
     * forever". `createStrandedWatch.evaluate` arms its countdown past the remaining
     * window for exactly that reason. */
    attendedRemainingMs: remainingMs,
    /** The same question asked of the WHOLE machine: how much longer is ANY board on this
     * daemon Attended -- this project's, another project's, any of them (ADR.md entry 58,
     * the Banner level's "On when no board is open"). Exactly `attendedRemainingMs`'s
     * three answers and the same units, because the caller branches on them identically:
     * `Infinity` is a tab focused right now somewhere, a finite number is the LONGEST
     * look-away window still running anywhere, `0` is a machine with nobody looking at
     * anything.
     *
     * The maximum of the per-board answer rather than a second walk of the same map, so
     * the two cannot drift: "no board is Attended" has to mean exactly "every board
     * answers 0 to the question the per-board reader already asks", or the middle Banner
     * level would be quiet in cases the level below it is loud in and the ladder would
     * stop being monotone.
     *
     * NOT `anyWatcher` above, which is a different question with a different answer: that
     * one counts a tab merely being OPEN (what a fresh board's auto-open defers to, ADR
     * 91), while this one counts a reviewer actually being at one. A board tab left open
     * behind the terminal for a week is a Watcher and is not Attended. */
    attendedAnywhereRemainingMs() {
      let best = 0;
      for (const boardId of subs.keys()) {
        const left = remainingMs(boardId);
        if (left === Infinity) return Infinity;
        best = Math.max(best, left);
      }
      return best;
    },
  };
}

/** SSE subscriber registry for the daemon-wide stream (`GET /api/events`) -- a channel a
 * process with no board can subscribe on. `createSseHub` above cannot serve this: it is
 * keyed by board id, and a process with no board (bin/menubar.m, which has no board to
 * open) has no key to subscribe under. This hub is the opposite shape on purpose -- one
 * flat set of subscribers, because there is nothing to key them BY: every subscriber wants
 * every event (a timer tick matters to a menu bar regardless of which board is on screen),
 * unlike a board stream where a Watcher only ever wants its own board's events. No
 * per-Watcher Attended bookkeeping either, for the same reason: Attended is a fact about a
 * board tab, and nothing here is about a board. */
export function createStreamHub() {
  const subs = new Map(); // subscriberId -> { res, relay }

  return {
    /** `relay`, as on `createSseHub.subscribe`: a shared stream's writer. */
    subscribe(res, relay = null) {
      const id = randomBytes(16).toString('hex');
      subs.set(id, { res, relay });
      return id;
    },
    unsubscribe(id) {
      subs.delete(id);
    },
    /** Same wire shape as `createSseHub.broadcast` (`event: <name>\ndata: <json>\n\n`),
     * deliberately: a client that already knows how to parse one SSE stream needs no
     * second parser for the other. Every live subscriber gets every event -- see this
     * function's own header for why there is no narrower audience to pick from. */
    broadcast(eventName, data) {
      if (subs.size === 0) return;
      const json = JSON.stringify(data);
      const payload = `event: ${eventName}\ndata: ${json}\n\n`;
      for (const { res, relay } of subs.values()) {
        try {
          if (relay) relay(eventName, json);
          else res.write(payload);
        } catch { /* dead connection; the 'close' handler cleans it up */ }
      }
    },
  };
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

/** Which daemon this is, for install.sh's health gate and nothing else.
 *
 * "Something answered on the port" is not "the service I just installed came up": a
 * hand-run `node bin/daemon.mjs`, or a previous install's daemon still holding the port,
 * answers exactly the same — while the job launchd was just handed cannot bind, fails,
 * and gets throttled into a restart loop. install.sh knows the one program path it
 * pointed launchd at (the copy inside the bundle, or the clone's bin/daemon.mjs on the
 * degraded path) and compares this against a digest of it.
 *
 * The DIGEST, never the path: `/api/health` is the one route with no credential on it
 * (isOpenRoute), so anything added here is readable by any local process. A digest keeps
 * that route's disclosure exactly where it was — a version string and, now, an opaque
 * 64-hex identity — while still being reproducible by the one caller that already knows
 * the path. `process.argv[1]` rather than this module's own URL, because the identity
 * that matters is what the launcher/launchd exec'd, and it cannot change under a running
 * process, so this is computed once. */
const DAEMON_ID = createHash('sha256').update(String(process.argv[1] || ''), 'utf8').digest('hex');

/** Wall-clock ceiling on a single /wait call, the server-side twin of the shim's
 * CLAUDE_BOARD_TIMEOUT_MS (PROTOCOL.md "MCP shim environment"): a waiter nobody ever
 * answers gets an explicit `timeout` packet instead of polling the store forever.
 * One clock and one env var for every round, awaited page board and question round
 * alike (ADR.md entry 47), `DEFAULT_WAIT_TIMEOUT_MS` (src/handoff.mjs) without it:
 * `handlePostBoard` below stamps a round's `awaitDeadline` with it, and an activity
 * report moves a moving round's deadline to it from now (ADR 145). A wait on such a
 * round follows its stored deadline instead, under `waitCeilingMs()` (src/handoff.mjs). */
function waitTimeoutMs() {
  const v = Number(process.env.CLAUDE_BOARD_TIMEOUT_MS);
  return Number.isFinite(v) && v > 0 ? v : DEFAULT_WAIT_TIMEOUT_MS;
}

/** Number of /wait polls currently running in this process. Exported for the checks:
 * a waiter whose client disconnected must drop this back to zero (see waitForRound). */
let activeWaits = 0;
export function activeWaitCount() {
  return activeWaits;
}

/** A subdomain of the reserved `.localhost` TLD, e.g. `board.localhost`. Kept strict
 * (letters, digits, dots, dashes only) because the Host header is reflected verbatim
 * into boardUrl() and thence into `open`. */
const LOCALHOST_SUBDOMAIN = /^[a-z0-9][a-z0-9.-]*\.localhost$/;

/** True iff the Host header names loopback: 127.0.0.1, ::1, localhost, or a subdomain
 * of localhost. Anything else (including a missing header) is refused — this is what
 * closes DNS rebinding.
 *
 * `.localhost` is safe to admit alongside the bare name: RFC 6761 reserves the TLD and
 * it is never delegated in the public root, so an attacker cannot own a name under it
 * and cannot point one at this daemon. Chrome and Firefox resolve `*.localhost` to
 * loopback in the browser; Safari defers to the system resolver, which needs an
 * /etc/hosts line. Either way the mapping is the user's, not a remote DNS server's,
 * which is exactly what rebinding needs and cannot get here. */
export function isLoopbackHost(hostHeader) {
  if (!hostHeader) return false;
  const h = hostHeader.trim().toLowerCase(); // Host is case-insensitive: LOCALHOST is localhost
  let name;
  if (h.startsWith('[')) {
    // A bracketed literal must be the WHOLE authority: everything after `]` has to be
    // nothing or `:<digits>`. Dropping the remainder unchecked accepted `[::1]@evil.com`
    // and `[::1].evil.com`, and this header is reflected verbatim into boardUrl() —
    // which becomes the URL in the agent's packet and the URL the shim hands to `open`.
    const end = h.indexOf(']');
    if (end === -1) return false;
    const rest = h.slice(end + 1);
    if (rest !== '' && !/^:\d+$/.test(rest)) return false;
    name = h.slice(1, end);
  } else if (h.split(':').length > 2) {
    name = h; // bare IPv6 literal: without brackets it cannot carry a port
  } else {
    const idx = h.lastIndexOf(':');
    if (idx !== -1 && !/^\d+$/.test(h.slice(idx + 1))) return false;
    name = idx === -1 ? h : h.slice(0, idx);
  }
  return name === '127.0.0.1' || name === '::1' || name === 'localhost' || LOCALHOST_SUBDOMAIN.test(name);
}

const FORWARDER_HEADERS = ['x-forwarded-for', 'x-forwarded-host', 'x-forwarded-proto'];

/** The origin this request was made on, or `refused` with why it is on neither. The Host
 * decides it: the forwarder brings every away request in over loopback, and any
 * `X-Forwarded-*` or `Tailscale-*` header is the caller's to write, so none grants anything.
 * One is still enough to refuse a loopback name: `tailscale serve` picks its handler by the
 * TLS server name and passes on the Host the client sent (its target's own, where an HTTP/1.0
 * client sent none), so a device can name loopback, but it adds these headers itself.
 * Older releases of Node 22, 24 and 26 silently drop every header past a count limit, about
 * 1000 by default (newer ones answer 431), and a device can send that many ahead of them, so
 * `startServer` lifts the limit; the byte limit remains. */
function requestOrigin(headers) {
  const hostHeader = headers.host;
  if (isLoopbackHost(hostHeader)) {
    if (FORWARDER_HEADERS.some(name => headers[name] !== undefined)) {
      return { away: false, url: null, refused: 'a loopback name through a forwarder' };
    }
    return { away: false, url: `http://${hostHeader}`, refused: null };
  }
  const { host, reason } = readAway();
  if (isAwayHost(hostHeader, host)) return { away: true, url: `https://${host}`, refused: null };
  return { away: false, url: null, refused: reason ?? 'not a loopback name and not the configured away name' };
}

/** Each refused Host once an hour, at most `REFUSED_HOSTS_PER_HOUR` of them, so a caller
 * cannot grow the log at will. */
const REFUSED_HOSTS_PER_HOUR = 20;
const REFUSED_HOST_LOG_CHARS = 120;

// JSON.stringify escapes no control character past U+001F, and a terminal reads U+009B as ESC [.
function quoted(text) {
  return JSON.stringify(text).replace(/[\u007f-\u009f]/g, c => '\\u' + c.charCodeAt(0).toString(16).padStart(4, '0'));
}

function createRefusedHostLog() {
  let windowStart = 0;
  const logged = new Set();
  return (hostHeader, reason) => {
    if (Date.now() - windowStart >= 3_600_000) {
      windowStart = Date.now();
      logged.clear();
    }
    const line = `${quoted(String(hostHeader ?? '').slice(0, REFUSED_HOST_LOG_CHARS))}: ${reason}`;
    if (logged.has(line) || logged.size > REFUSED_HOSTS_PER_HOUR) return;
    logged.add(line);
    console.error(logged.size > REFUSED_HOSTS_PER_HOUR
      ? 'claude-board: more hosts were refused; the rest of this hour\'s are not logged'
      : `claude-board: refused host ${line}`);
  };
}

/** True iff this non-GET request is same-origin. The loopback Host check alone does
 * NOT cover a page on any origin doing `fetch('http://127.0.0.1:7391/...')` — the
 * browser sets `Host: 127.0.0.1:7391` itself, so the Host check passes. What a browser
 * will not let that page forge is `Origin`/`Sec-Fetch-Site`, so those are what gate a
 * write. Both are absent on a non-browser client (the shim, curl, the checks), which is
 * deliberate: this closes the browser-driven CSRF hole the Host check cannot see, not
 * local processes, which "Localhost, one human" boundary already trusts. */
function isSameOriginWrite(req) {
  const origin = req.headers.origin;
  if (origin && origin !== req.boardOrigin.url) return false;
  const site = req.headers['sec-fetch-site'];
  if (site && site !== 'same-origin') return false;
  return true;
}

/** True iff this READ may proceed: either credential, and nothing weaker. A daemon with
 * no secret on disk refuses everything gated rather than falling open — it cannot derive
 * the session cookie either, so there is no credential it could honestly accept.
 *
 * The SECRET is accepted from anywhere. The COOKIE additionally has to look like it came
 * from this origin, for the same reason writes have always been checked that way: the
 * cookie is the credential a browser holds, so a browser is the only thing that should be
 * spending it, and `Origin`/`Sec-Fetch-Site` are the two headers a page cannot forge.
 *
 * Be honest about the reach of this. It stops a PAGE on another origin reading boards
 * through the reviewer's browser. It does NOT stop the attack that motivated it: a local
 * process that harvested the cookie — cookies are not port-scoped,
 * so any other http server on this host receives it — sets whatever headers it likes and
 * is indistinguishable from the browser here. That exposure is named in SECURITY.md; it
 * is not closed by this function, and this comment exists so nobody later reads the check
 * and concludes that it is.
 *
 * `onTap` is the one relaxation, for the pages `opensOnTap` names: the tap cookie opens them.
 * Every other read takes the session cookie, which the browser holds back from another site. */
function isAuthorizedRead(req, secret, onTap = false) {
  if (!secret) return false;
  if (holdsSecret(req, secret)) return true;
  if (sessionCookieMatches(req.headers.cookie, secret) && isSameOriginRead(req)) return true;
  return onTap && tapCookieMatches(req.headers.cookie, secret) && isLinkTap(req);
}

function holdsSecret(req, secret) {
  return !req.boardOrigin.away && secretMatches(req.headers[SECRET_HEADER], secret);
}

/** The one page a link on another site may open: its GET writes nothing and spends nothing,
 * and its id cannot be guessed. */
function isBoardPage(parts) {
  return parts[0] === 'b' && parts.length === 2 && SAFE_BOARD_ID.test(parts[1]);
}

/** The pages whose address another site can guess, where a click baited there could land on a
 * one-click answer: a link on another site never opens them. */
function isGuessablePage(parts, pathname) {
  return isListPage(pathname) || (parts[0] === 'track' && (parts.length === 2 || (parts.length === 3 && parts[2] === 'front')));
}

/** Whether the tap cookie opens this page. A guessable one opens when the browser says no page
 * started the request: Safari holds the session cookie back from an address typed over another
 * site's page, from a reload after its link and from a restored tab (ADR 187). */
function opensOnTap(req, parts, pathname) {
  return isBoardPage(parts) || (isGuessablePage(parts, pathname) && req.headers['sec-fetch-site'] === 'none');
}

/** True unless the browser says this is something other than a top-level tab opening the
 * page. One that sends no `Sec-Fetch-*` at all passes: `SameSite` is what keeps the tap
 * cookie off another site's frames and subresources there. */
function isLinkTap(req) {
  const h = req.headers;
  if (req.method !== 'GET' || h.origin !== undefined || isPrefetch(req)) return false;
  const told = ['sec-fetch-site', 'sec-fetch-mode', 'sec-fetch-dest', 'sec-fetch-user'].some(name => h[name] !== undefined);
  return !told || (h['sec-fetch-mode'] === 'navigate' && h['sec-fetch-dest'] === 'document');
}

/** Whether a read is drawn from every stored board, so it waits while a daemon just started
 * reads them (`warmSummaries`) rather than reading the rest itself with every other request
 * held up behind it. */
function readsEveryBoard(req, pathname) {
  return req.method === 'GET' && (isListPage(pathname) || /^\/(?:api\/(?:index\/rows|waiting|search|missions)$|track\/)/.test(pathname));
}

function isListPage(pathname) {
  return pathname === '/' || pathname === '/flow' || pathname === '/boards';
}

/** Where another site's link to a guessable page ends. Safari sends `Sec-Fetch-Site: none` when
 * a script on another site walks the tab's history, so a guessable page's own address must never
 * enter that history by such a link: the redirect leaves this one there, which opens nothing. */
const ELSEWHERE_PATH = '/elsewhere';

/** True iff a signed-in browser followed another page's link to a guessable page. The tap cookie
 * alone on the board's own link is a browser whose session cookie is gone, and typing the address
 * would not help it. */
function isTapFromElsewhere(req, pathname, secret) {
  if (!isGuessablePage(pathname.split('/').filter(Boolean), pathname) || !tapCookieMatches(req.headers.cookie, secret) || !isLinkTap(req)) return false;
  return !['same-origin', 'none'].includes(req.headers['sec-fetch-site']);
}

/** True iff the session cookie authorized this request and the answer should carry both
 * cookies again, which is what keeps a browser in use signed in. The tap cookie renews nothing. */
function renewsSession(req, parts, secret) {
  if (holdsSecret(req, secret) || !sessionCookieMatches(req.headers.cookie, secret)) return false;
  if (!isSameOriginRead(req) || isPrefetch(req)) return false;
  return !isEventStream(parts);
}

function isEventStream(parts) {
  if (parts[0] !== 'api') return false;
  if (parts.length === 2) return parts[1] === 'events' || parts[1] === 'stream';
  return parts[1] === 'board' && parts.length === 4 && parts[3] === 'events';
}

export const SLOW_REQUEST_MS = 1000;

/** Times a request from its start to its `res.end`, so a client slow to read the body adds
 * nothing; a request the client drops before its end is timed to the drop. */
function timeRequest(req, res, now) {
  const startedAt = now();
  let timed = false;
  const stop = () => {
    if (timed) return;
    timed = true;
    logSlowRequest(req, now() - startedAt);
  };
  const end = res.end;
  res.end = function endTimed(...args) {
    const ended = end.apply(this, args);
    stop();
    return ended;
  };
  res.once('close', stop);
}

/** One line in the daemon's log for a request slower than a second. A stream or a `/wait`
 * is held open by design, so its length is no slowness. */
function logSlowRequest(req, elapsedMs) {
  if (!(elapsedMs > SLOW_REQUEST_MS)) return;
  const pathname = (req.url || '').split(/[?#]/)[0];
  const parts = pathname.split('/').filter(Boolean);
  const held = isEventStream(parts) || (parts[0] === 'api' && parts[1] === 'board' && parts.length === 4 && parts[3] === 'wait');
  if (req.method === 'GET' && held) return;
  console.error(`claude-board: slow request: ${req.method} ${requestRoute(parts)} took ${Math.round(elapsedMs)} ms`);
}

/** The path as a template: a segment that is not a plain lowercase word (an id, a hash, a
 * name) reads `:param`, and a sign-in link's token always does, so no credential reaches
 * the log. */
function requestRoute(parts) {
  const tokenRoute = parts[0] === 'auth' || parts[0] === 'signin';
  return '/' + parts.map((part, i) => (/^[a-z]+(-[a-z]+)*$/.test(part) && !(tokenRoute && i > 0) ? part : ':param')).join('/');
}

/** Origin/Sec-Fetch-Site as they apply to a cookie-authenticated READ. Absence passes,
 * exactly as it does for writes: the shim, curl and the checks send neither, and a
 * top-level browser navigation — the bookmark case — sends
 * `Sec-Fetch-Site: none`. Requiring presence would refuse both and buy nothing, since
 * the caller this would be aimed at can set the header anyway. */
function isSameOriginRead(req) {
  const origin = req.headers.origin;
  if (origin && origin !== req.boardOrigin.url) return false;
  const site = req.headers['sec-fetch-site'];
  if (site && site !== 'same-origin' && site !== 'none') return false;
  return true;
}

/** True iff the browser sent this ahead of any click. `Sec-Purpose` is a list, so a
 * prerender reads `prefetch;prerender`; `Purpose` is its older name. Such a fetch can carry
 * `Sec-Fetch-Site: none` or `same-origin`, so the site check alone would pass it. */
function isPrefetch(req) {
  return [req.headers['sec-purpose'], req.headers.purpose].some(value => /\bprefetch\b/i.test(value));
}

/** The pomodoro writes a cookie-holding browser may perform, and NOT a moment more. A
 * NAMED closed set, never a `parts[1] === 'pomodoro'` prefix match, which would silently
 * hand the cookie every pomodoro write this file ever grows, including ones that should
 * stay secret-only; the next one is secret-only until someone deliberately types it
 * here. `BOARD_COOKIE_ACTIONS` below is the same rule for the board routes.
 *
 * Each member is on the list because a browser holding only the cookie is what performs
 * it, and none reaches further than something already on it:
 *
 *  - `ensure`: the index widget's switch starts a pomodoro by hand. `startWork` is a
 *    no-op against any timer that already exists (src/pomodoro.mjs), so the worst a
 *    cookie holder does with it is begin an advisory clock that `reset` would have let
 *    them end anyway.
 *  - `preview`: the settings popover's picker must audition a cue the instant the reader
 *    selects it, before anything is saved (ADR.md entry 20). It reads and writes NOTHING
 *    (not pomodoro.json, not settings.notify), so a cookie holder gains at most "spawn
 *    `afplay` against one of the 14 files src/cues.mjs's closed set admits" — less reach
 *    than `settings`, which lets the same caller rewrite every duration and toggle.
 *  - `notifyTest`: the visual half of `preview`, from the same popover's Notify tick
 *    (src/indexpage.mjs). Reads and writes nothing either; what it gains is one banner
 *    reading "Notifications are working", a literal out of src/notify.mjs's closed
 *    table, never anything the request supplies, and there is no body to supply it with.
 *  - `forward`/`restart`: a browser holding the cookie is exactly what clicks either
 *    control. `forward` ends the running interval early (`reset`
 *    already lets a cookie holder end it outright) and `restart` re-mints the current
 *    interval's deadline (`settings` already lets the same caller change what every
 *    FUTURE deadline computes from). Both are silent by construction (src/pomodoro.mjs's
 *    forwardTimer/restartTimer never surface a `boundary` their caller could feed a
 *    notification), so neither adds "can make the machine make a sound". */
const POMODORO_COOKIE_ACTIONS = new Set(['ensure', 'pause', 'resume', 'reset', 'settings', 'preview', 'notifyTest', 'forward', 'restart']);

/** The board writes a cookie-holding browser may perform: `submit`, and `attended`
 * (CONTEXT.md "Watcher", "Attended" — ADR.md entry 58). A named closed set for the
 * reason `POMODORO_COOKIE_ACTIONS` above states.
 *
 * `attended` belongs on this list because it is the only party that CAN send it —
 * a browser holding a live stream on this board, reporting whether its own tab is
 * visible and focused. It reaches less than `submit` already does: it names no
 * round, carries no answer, and touches nothing durable, only the in-memory SSE
 * hub's per-Watcher flag (`createSseHub`'s `setAttended`, above) that a restart
 * clears for free. Leaving it off this list, requiring the local secret instead,
 * would make it unreachable from the one place it has to be reachable from -- a
 * browser holding only the cookie (SECURITY.md "What the cookie may write"):
 * gating it behind the secret would 403 every genuine report, and no gate at all
 * would let any local process forge one and silence a board's Stranded banner
 * until the next restart.
 *
 * `activity` (ADR 145) is on it for the same reason: the page is the only party that
 * sees the reviewer pick, type or comment, and it holds only the cookie. It reaches less
 * than `submit`: it moves an open round's deadline and answers nothing. */
const BOARD_COOKIE_ACTIONS = new Set(['submit', 'attended', 'activity']);

/** The store writes a cookie-holding browser may perform: `prune`, and nothing else. A
 * named closed set for the reason `POMODORO_COOKIE_ACTIONS` above states.
 *
 * `prune` is admitted with its eyes open, because it is the one member of any of these
 * three lists that DESTROYS something rather than reading or nudging it. The reasoning is
 * not "it reaches less than submit" — it reaches further — but placement: ADR 71 puts the
 * control in the index's settings panel, and the index page is exactly a browser holding
 * only the session cookie. Requiring the secret instead would make the one surface the
 * decision names unable to fire it. What still stands in front of it is the whole of the
 * rest of the gate: the loopback `Host` check, `isSameOriginWrite`, and a cookie that is
 * derived from the local secret and revoked by rotating it. The store is also already
 * fully readable to the same holder — a credential that can read every question, answer
 * and snapshotted source file in the archive is not one you are protecting the archive
 * from — and the window that decides what dies is named in the request, never here. */
const STORE_COOKIE_ACTIONS = new Set(['prune']);

/** The mission writes a cookie-holding browser may perform: `order` and `recheck`, and
 * nothing else. A named closed set for the reason `POMODORO_COOKIE_ACTIONS` above states.
 *
 * `order` is a mission's Stop and its comment to the session: it appends a request for the
 * Master Chief to relay and changes nothing the mission's session reads as its own. A `pm`
 * order, the PM's words the Master Chief carries, wants the secret even on this route
 * (`handleMission`). `recheck` is Check again on a gone session: it writes nothing, only re-derives
 * the view now. Every other mission write, the record itself, a launch, a join or leave, a
 * session bind, an order's ack, seen or resend, and the PR facts, is a session's, its
 * watcher's or the Master Chief's, and wants the secret. */
const MISSION_COOKIE_ACTIONS = new Set(['order', 'recheck']);

/** The track writes a cookie-holding browser may perform, under `/api/mission/:key/step/:id/`:
 * `done`, the Done beside a step's link in Flow's "On you now", and nothing else. It ticks
 * only a step of the PM's that waits on a link its session gave for the PM to click
 * (`tickStep`), the step the PM has just done in that page; every other track write is a
 * session's and wants the secret. */
const STEP_COOKIE_ACTIONS = new Set(['done']);

/** The shared-stream writes a cookie-holding browser may perform (ADR 144): `watch`, `unwatch`
 * and `beat`, the browser's worker registering its tabs as Watchers on the stream it holds.
 * They reach what holding `GET /api/board/:id/events` and posting `attended` already
 * reach: a Watcher on a board the cookie can read, kept or dropped. */
const STREAM_COOKIE_ACTIONS = new Set(['watch', 'unwatch', 'beat']);

/** Every write a cookie-holding browser may perform, one row per route shape: the route's
 * second segment, its length, the segment holding the action, which must be on that row's
 * named set above, and any segment the row fixes (`fixed`, index to word). A write matching
 * no row wants the secret. */
const COOKIE_WRITES = [
  ['board', { length: 4, at: 3, actions: BOARD_COOKIE_ACTIONS }],
  ['pomodoro', { length: 3, at: 2, actions: POMODORO_COOKIE_ACTIONS }],
  ['store', { length: 3, at: 2, actions: STORE_COOKIE_ACTIONS }],
  ['mission', { length: 4, at: 3, actions: MISSION_COOKIE_ACTIONS }],
  ['mission', { length: 6, at: 5, actions: STEP_COOKIE_ACTIONS, fixed: { 3: 'step' } }],
  ['stream', { length: 4, at: 3, actions: STREAM_COOKIE_ACTIONS }],
];

function isCookieWrite(parts) {
  return parts[0] === 'api' && COOKIE_WRITES.some(([family, row]) => parts[1] === family
    && parts.length === row.length
    && row.actions.has(parts[row.at])
    && Object.entries(row.fixed ?? {}).every(([at, word]) => parts[at] === word));
}

/** True iff this write may proceed. Two ways to hold a credential, and they are not
 * interchangeable:
 *
 *  - the secret itself, in the `x-claude-board-secret` header. That is the shim, and it
 *    is what EVERY write except `submit`/`attended` and the pomodoro actions below
 *    demands, including `POST /api/board` and `POST /api/signin-link`, the only routes
 *    that resolve a file, and `POST /api/handoff`, which mints browser credentials and
 *    so must never be reachable with one.
 *  - the session cookie an authorized browser holds, accepted on submit, and — as of
 *    the pomodoro slice — on `ensure`/`pause`/`resume`/`reset`/`settings` too. The index
 *    page's switch is a browser holding only the cookie: under the old rule it could
 *    render the board but could not press pause. The justification is the same one that
 *    already let submit in: the cookie is worth "may read every board in the store and
 *    may answer any open round" (src/secret.mjs `sessionToken`'s own comment), and
 *    pausing an advisory clock that never gates an `ask` and never reaches a tool is
 *    strictly less than that — `isSameOriginWrite` still stands in front of it, exactly
 *    as it does for submit. `settings` is the one that reaches furthest and the one to
 *    measure a NEW action against, because it is not board-neutral: `mergeSettings`
 *    (src/pomodoro.mjs) persists `bannerLevel` into `pomodoro.json`, and
 *    src/stranded.mjs's `announce` raises no banner at all when `bannerLevel` reads
 *    `'off'` (not even the one a Suppressed board is owed, ADR 106), so a cookie-only
 *    caller can durably silence every Stranded banner for every board on this machine.
 *    That is the ceiling this list currently grants; anything reaching past it wants the
 *    secret, not the cookie. The board-scoped fallback token that
 *    used to sit here is deleted rather than kept beside it. `attended` joins the cookie
 *    set on the same footing again, reaching less than either: see
 *    `BOARD_COOKIE_ACTIONS` above.
 *
 * Every non-GET but `isAwaySignIn`'s goes through here, rather than an enumerated list of
 * write routes: a route added later is then gated by default instead of by remembering to
 * add it. The exceptions are `COOKIE_WRITES` above: `BOARD_COOKIE_ACTIONS`, `POMODORO_COOKIE_ACTIONS`,
 * `STORE_COOKIE_ACTIONS`, `MISSION_COOKIE_ACTIONS` and `STEP_COOKIE_ACTIONS`. */
function isAuthorizedWrite(req, parts, secret) {
  if (!secret) return false; // no secret on disk: refuse writes rather than fall open
  if (holdsSecret(req, secret)) return true;
  if (!isCookieWrite(parts)) return false;
  return sessionCookieMatches(req.headers.cookie, secret);
}

/** The one write that needs no credential: the button on an away sign-in page, whose token it
 * spends. `Origin` has to be there, not merely not wrong: a browser always sends it on a
 * POST, so its absence is never the page's own button. */
function isAwaySignIn(req, parts) {
  return req.method === 'POST'
    && req.boardOrigin.away
    && parts[0] === 'auth' && parts.length === 2
    && req.headers.origin === req.boardOrigin.url;
}

/** The four GET routes that are reachable with no credential on a loopback host, and the
 * reason each is. On the away origin only `/auth/<token>` and the mermaid engine are.
 *
 *  - `/api/health`: install.sh polls it with plain `curl` to decide whether the service
 *    actually came up, and gating it would make a fresh install report failure on a
 *    daemon that is working perfectly. It answers `{ ok, version, daemon, pid }` and
 *    nothing else — no board, no path, no store contents. `daemon` is DAEMON_ID above: a
 *    digest of this process's own program path, so the gate can tell the daemon it just
 *    installed from any other listener on the port, and a path is still never disclosed.
 *    `pid` closes that gate's one gap: two daemons at the SAME path (a hand-run
 *    `node bin/daemon.mjs` beside the degraded no-launcher install) share a digest, but
 *    only one is the process launchd supervises, and install.sh asks launchd which. A
 *    pid is nothing a local process couldn't read off `lsof -i` already.
 *  - `/auth/<token>`: the route that hands a browser its credential. Requiring one here
 *    would be a bootstrap loop. It is protected by the token being single-use, unguessable
 *    and short-lived instead (src/handoff.mjs). Away it answers a page and spends nothing;
 *    the page's button is `isAwaySignIn`'s POST.
 *  - `/signin/<token>`: the link a person clicks in a browser that may hold nothing. It
 *    grants nothing either: its token starts one sign-in browser, once, and sets no
 *    cookie (src/signin-link.mjs).
 *  - `GET /b/mermaid-<hash>.js`, and NOTHING else under `/b/`: the vendored mermaid
 *    engine, for the one caller that structurally cannot hold the credential. A board
 *    page's html stage is sandboxed with no `allow-same-origin`, so it runs at an opaque
 *    origin and its subresource fetch arrives with no cookie at all — gated, the engine
 *    401s and every diagram inside every posted artifact stays raw source. What the
 *    exception discloses is weaker than what `/api/health` already does: the bytes are a third-party library published under its
 *    own licence, byte-identical for every install of this version, and the name is a
 *    digest OF those public bytes, so a caller who can ask for it by name already had it.
 *    No board, no path, no store contents, and no user data is reachable through it. The
 *    pattern is `MERMAID_ASSET_NAME` (src/assets.mjs) and not `ASSET_NAME`, deliberately:
 *    `ui-<hash>.js` and `styles-<hash>.css` are this board's OWN client behaviour and
 *    stay gated with everything else.
 *
 * Deliberately a closed list, not a prefix or a pattern: a route added later is gated
 * unless someone comes here and argues for it. */
function isOpenRoute(pathname, parts, away) {
  if (parts[0] === 'b' && parts.length === 2 && MERMAID_ASSET_NAME.test(parts[1])) return true;
  if (parts[0] === 'auth' && parts.length === 2) return true;
  if (away) return false;
  return pathname === '/api/health' || (parts[0] === 'signin' && parts.length === 2);
}

/** True iff the refusal should be an HTML page rather than a status and a JSON line.
 * A browser NAVIGATION is the case that needs prose — the reader is looking at a tab and
 * needs to be told what to type. Everything else gets the status and no markup: `/api/*`
 * covers the page's own fetches and the SSE stream (EventSource sends
 * `Accept: text/event-stream` and could not display a page anyway), and a caller that
 * does not ask for `text/html` — curl, the shim, the checks — is not a tab either. */
function wantsHtmlRefusal(req, pathname) {
  if (pathname === '/api' || pathname.startsWith('/api/')) return false;
  return /\btext\/html\b/i.test(String(req.headers.accept || ''));
}

/** One status code for "no credential", everywhere: 401, matching what writes have
 * always answered, and documented as such in PROTOCOL.md.
 *
 * No `WWW-Authenticate` header, deliberately. 401 is the honest status, but that header
 * is what makes a browser throw up a username/password prompt — and there is no password
 * here, so a prompt would be an unanswerable dialog in front of the one page that
 * explains the actual fix. Basic auth was rejected for the same reason. */
function sendCredentialRefusal(req, res, pathname, secret) {
  const { away } = req.boardOrigin;
  const relative = away ? awayCommand('link') : recoveryCommand(undefined, { absolute: false });
  const command = away ? relative : recoveryCommand();
  if (wantsHtmlRefusal(req, pathname)) {
    if (isTapFromElsewhere(req, pathname, secret)) {
      res.writeHead(302, { location: ELSEWHERE_PATH, 'cache-control': 'no-store', 'content-length': '0' });
      return res.end();
    }
    if (pathname === ELSEWHERE_PATH && tapCookieMatches(req.headers.cookie, secret) && isLinkTap(req)) {
      return sendHtml(res, 401, renderFromElsewherePage(`${req.boardOrigin.url}/`), { 'cache-control': 'no-store' });
    }
    // Always `relative`, as an away refusal's JSON is too: this page renders to
    // any TAB that lands on the read gate -- a cross-origin-shaped navigation is
    // exactly the caller this gate cannot tell apart from a legitimate one -- so unlike
    // `command` above (read by something that already holds a terminal here: the JSON
    // `recover` field below, bin/mcp.mjs's own error text) it must not name the
    // reader's home directory or the account it belongs to. See recoveryCommand's own
    // comment for why the relative form is still actionable.
    return sendHtml(res, 401, renderRefusalPage(relative, { away }), { 'content-security-policy': REFUSAL_CSP, 'cache-control': 'no-store' });
  }
  return sendJson(res, 401, { error: 'no claude-board credential', recover: command });
}

/** A body over MAX_POST_BYTES, on any route. The board post's own advice is
 * handlePostBoard's to give: no other route's body can be split into rounds. */
function bodyTooLarge(bytes, limit = MAX_POST_BYTES) {
  return Object.assign(new Error(
    `body is ${bytes.toLocaleString('en-US')} bytes, over the ${limit.toLocaleString('en-US')}-byte limit of one request body`
  ), { status: 413, bytes });
}

/** `limit` is MAX_POST_BYTES on every route but the submit, whose pasted images ride
 * as base64 (MAX_SUBMIT_BYTES). */
function readJsonBody(req, limit = MAX_POST_BYTES) {
  return new Promise((resolve, reject) => {
    // A JSON content-type is the other half of the same guard: `text/plain` and the
    // form encodings are CORS *simple* requests, so a cross-origin page can send them
    // with no preflight; `application/json` always costs a preflight, which the daemon
    // answers for nobody.
    const ctype = String(req.headers['content-type'] || '').split(';')[0].trim().toLowerCase();
    if (ctype !== 'application/json') {
      return reject(Object.assign(new Error('content-type must be application/json'), { status: 415 }));
    }
    // A body over MAX_POST_BYTES is read to its end and dropped as it arrives, from the
    // first byte when its Content-Length already says so, and only then refused. A 413
    // sent while the caller is still uploading can reach it as a reset before the status
    // does, and bin/mcp.mjs reports a reset as a daemon to revive. Past MAX_DRAINED_BYTES
    // the connection is cut with no answer, which is why bin/mcp.mjs never sends a body
    // that large.
    const declared = Number(req.headers['content-length']);
    if (declared > MAX_DRAINED_BYTES) {
      req.destroy();
      return reject(bodyTooLarge(declared, limit));
    }
    let over = declared > limit;
    // Buffers, decoded once at the end — never `data += chunk`. A socket chunk boundary
    // falls wherever the kernel put it, so stringifying each chunk on its own turns any
    // multi-byte character that straddles one into U+FFFD: an `é` in a 70KB html stage
    // silently became two replacement characters, stored with no error anywhere, which
    // is exactly the "a rendered board is always a faithful view of its source"
    // guarantee failing. bin/mcp.mjs's own reader already does it this way.
    const chunks = [];
    let length = 0;
    req.on('data', chunk => {
      length += chunk.length;
      if (length > MAX_DRAINED_BYTES) {
        req.destroy();
        return reject(bodyTooLarge(length, limit));
      }
      if (!over && length > limit) {
        over = true;
        chunks.length = 0;
      }
      if (!over) chunks.push(chunk);
    });
    req.on('end', () => {
      if (over) return reject(bodyTooLarge(length, limit));
      if (!length) return resolve({});
      try { resolve(JSON.parse(Buffer.concat(chunks).toString('utf8'))); } catch (err) { reject(err); }
    });
    req.on('error', reject);
  });
}

function sendJson(res, status, obj) {
  const body = JSON.stringify(obj);
  res.writeHead(status, { 'content-type': 'application/json; charset=utf-8', 'content-length': Buffer.byteLength(body) });
  res.end(body);
}

// Content-Security-Policy for every HTML response, plus the X-Frame-Options that
// says the same thing to anything that predates `frame-ancestors` -- `CSP`
// itself now lives in src/render.mjs,
// single-sourced with the `<meta http-equiv>` renderBoardPage now also emits, so
// an archived board opened from disk with no daemon (and so no HTTP response to
// carry this header) still carries the policy. See render.mjs's own comment on
// `CSP` for what it allows and why. The framing half (`frame-ancestors`, only
// honoured here, on the header — see render.mjs's comment on what a `<meta>`
// policy silently drops) is the point on the LIVE path specifically: the index
// sorts live-first then newest, so a board planted by a cross-origin post would
// be the top row with an attacker-chosen `cwd` as its label, one invisible click
// from loading a board whose `html` stage then runs at the daemon's own origin.

function sendHtml(res, status, html, extraHeaders = null) {
  res.writeHead(status, {
    'content-type': 'text/html; charset=utf-8',
    'content-security-policy': CSP,
    'x-frame-options': 'DENY',
    'cross-origin-opener-policy': 'same-origin',
    'referrer-policy': 'no-referrer',
    ...(extraHeaders || {}),
  });
  res.end(html);
}

function sendText(res, status, text) {
  res.writeHead(status, { 'content-type': 'text/plain; charset=utf-8' });
  res.end(text);
}

function boardUrl(req, id) {
  return `${req.boardOrigin.url}/b/${id}`;
}

/** A mission as this request's reader sees it: each linked board's stored `url`, which is the
 * origin it was posted on, given on the reader's own. */
function missionFor(req, view) {
  return view.boards ? { ...view, boards: view.boards.map(b => ({ ...b, url: boardUrl(req, b.id) })) } : view;
}

/** A 401 with no body: a refused caller learns nothing, and a refused request renews no sign-in. */
function refuseCredential(res) {
  res.removeHeader('set-cookie');
  res.writeHead(401);
  res.end();
}

/** The board's URL and this daemon's own port, for a banner's click target -- built from
 * the SOCKET the request arrived on and never from `boardUrl` above.
 *
 * `boardUrl` reflects the `Host` header, which is right for a URL handed back to the
 * caller that sent that header: it keeps a reviewer on the origin they are already using
 * and holding a session cookie for. It is exactly wrong here. `isLoopbackHost` admits any
 * `<anything>.localhost` and pins no port, so a `Host: localhost:31337` on a plain read --
 * `GET /api/board/<id>/events` needs only a read credential -- would put an attacker's
 * loopback origin into argv of the signed, Documents-granted launcher, and the reviewer
 * would get a genuine claude-board banner whose click opened someone else's server.
 *
 * `req.socket.localPort` is the port THIS process is listening on, learned from the
 * kernel rather than from anything a caller can write, and the host is the literal
 * 127.0.0.1 that `startServer` binds. The port is returned alongside the URL and not
 * merely embedded in it, because `notifyRound` passes it to the launcher as its own
 * argument: bin/launcher.c's `cb_is_board_url` compares the two and refuses a URL whose port
 * disagrees, so the number has to come from one read of one authoritative source rather
 * than being derived twice and hoped to agree. */
export function strandedTarget(req, id) {
  const port = req.socket && req.socket.localPort;
  if (!Number.isInteger(port) || port <= 0) return { url: null, port: null };
  return { url: `http://127.0.0.1:${port}/b/${id}`, port };
}

function sleep(ms) {
  return new Promise(resolve => setTimeout(resolve, ms));
}

/** Poll the store until `round` is sent, reading from disk each iteration, so this is
 * agnostic to whether the caller was here before a daemon restart. Returns a tagged
 * result rather than a board, so the caller can tell "gone" from "nobody answered"
 * from "the client left".
 *
 * Two ways out besides the round being sent, because this is a `for(;;)` in a daemon
 * launchd keeps alive forever: `isAborted()` (the client hung up — the same liveness
 * rule handleEvents applies to an SSE subscription) and `deadlineAt` (the wall-clock
 * cap). Without them every timed-out or abandoned `ask` would leave a loop re-parsing a
 * board JSON — which embeds full file snapshots — every 120ms for the life of the
 * machine.
 *
 * `abandoned` is the fourth way out, and it is not a nicety: `abandonOpenRounds`
 * (src/board.mjs) invented a THIRD round state, and a loop that only recognises
 * `sent` cannot see it. A backgrounded first `ask` -- the ordinary `fresh: true` path
 * after a context compaction -- therefore polled a round the daemon had already closed
 * for the full wall-clock cap and then reported a `timeout` whose text says the board
 * is "still open ... reopen it", which is false in both halves. For this wait an abandoned
 * round is as final as a sent one: it still takes a Send (ADR 114) and a hand-over can
 * reopen it (ADR 151), but neither reaches this caller, whose session closed the round.
 * The only difference is what the caller is told, which is the caller's branch to make,
 * not this loop's. */
async function waitForRound(boardId, round, home, { intervalMs = 120, isAborted = () => false, deadlineAt = Infinity, followDeadline = false } = {}) {
  activeWaits++;
  try {
    for (;;) {
      if (isAborted()) return { aborted: true };
      const board = readBoard(boardId, home);
      if (!board) return { gone: true };
      const r = board.rounds.find(r => r.n === round);
      if (r && r.status === 'sent') return { board };
      if (r && r.status === 'abandoned') return { abandoned: true, board };
      if (Date.now() >= deadlineAt) return { timedOut: true, board };
      // ADR 145: the round's own deadline, read off this poll's copy of the board, so a
      // move the reviewer's activity made since the last poll is what this one obeys.
      if (followDeadline && roundWaitLapsed(r)) return { timedOut: true, board };
      await sleep(intervalMs);
    }
  } finally {
    activeWaits--;
  }
}

/** Every comment resolved once, for the markup (`commentsByBlock`) and the page's own
 * copy of the board (src/render.mjs's boardForClient says what it carries and why). */
function resolveBoardComments(board, { stageHtml = false } = {}) {
  const resolvedComments = resolveComments(board, board.comments);
  return {
    commentsByBlock: groupCommentsByBlock(resolvedComments, board.id),
    boardForClient: boardForClient(board, resolvedComments, { stageHtml }),
  };
}

/** Render the SSE payload for a live push: the page's copy of the board (so a
 * subscriber's local `computeBoardPatch(prevBoard, nextBoard)` can diff against it)
 * plus a pre-rendered HTML fragment covering exactly the blocks this push touched --
 * never the whole page -- so the client only ever inserts/replaces that much DOM.
 * `mode` is 'new-round' (a fresh round section, rendered via renderRoundSection so a
 * later full reload is byte-identical to what the push already inserted) or 'amend'
 * (the round is unchanged, only specific blocks inside it were added or replaced, so
 * the fragment is just those blocks via renderBlock, with no round wrapper).
 *
 * `before` is the board's top-level blocks as they stood before the amend (read before
 * amendRound replaced anything). A touched block that already sat in the round holds
 * each stage it held then (src/render.mjs's holdStages): the same sha renders held, its
 * frame sent empty because every tab showing the round holds it in that block, and
 * src/ui.mjs keeps that tab's live frame in its place. A block the amend adds holds
 * none, since a tab keeps a frame only inside the block it was in. So the one
 * difference a push may have from a later full reload is a held frame, empty in the
 * push and full in the reload; the `board` is the same bytes. With no `before`, every
 * stage in the fragment renders whole.
 *
 * `wholeStages` builds the push for a tab whose page script cannot fill a held frame (one
 * opened before ADR 122, which declares nothing on its event stream, see handleEvents):
 * every stage whole, and the board with each stage's html, the copy that script holds.
 *
 * Both modes derive `fullpage` from the round's own shape rather than being told
 * it, and the amend branch has to do so explicitly because it renders blocks
 * without a round wrapper (renderRoundSection derives it for the 'new-round'
 * branch, src/render.mjs). This function's contract is that the push and a later
 * full reload are byte-identical for the same board, and here the difference would
 * be visible damage rather than cosmetic drift: an amended page-board block
 * rendered as an ORDINARY stage resurrects a kicker and an expand control over a
 * 100vh frame (criteria 1 and 25) and drops `.page-comments`, putting the comment
 * form below the fold of a page that cannot scroll (criterion 5) -- and
 * applyRoundPush replaces the block outright, so nothing repairs it short of a
 * reload.
 *
 * Exported for test/check-page-board.mjs; the daemon's own call site is in
 * handlePostBoard. */
export function buildRoundPushPayload(board, round, mode, blockIds, before = null, { wholeStages = false } = {}) {
  const { commentsByBlock, boardForClient } = resolveBoardComments(board, { stageHtml: wholeStages });
  const fullpage = isPageRound(board.blocks.filter(b => b.round === round), board.rounds.find(r => r.n === round));
  const heldBy = id => {
    const was = !wholeStages && before && before.find(b => b.id === id && b.round === round);
    return was ? stageShas([was]) : null;
  };
  const html = mode === 'new-round'
    ? renderRoundSection(board, round, commentsByBlock)
    : blockIds
      .map(id => {
        const block = board.blocks.find(b => b.id === id);
        return block ? renderBlock(holdStages([block], heldBy(id))[0], board, commentsByBlock, false, fullpage) : '';
      })
      .join('\n');
  return { round, mode, blockIds, html, board: boardForClient };
}

/** Render the SSE payload for a Send: the page's copy of the board and `round`
 * re-rendered from it, which every connected tab swaps in for the round it shows
 * (src/ui.mjs's applySubmittedPush). A Send changes answers, comments and the round's
 * status, never a block, so every stage in the round renders held (holdAllStages): the
 * push carries no stage, and each tab keeps its live frames, a paused video at its
 * second. `wholeStages` as for buildRoundPushPayload. Exported for the checks that
 * drive a Send's push through the page. */
export function buildSubmittedPushPayload(board, round, { wholeStages = false } = {}) {
  const { commentsByBlock, boardForClient } = resolveBoardComments(board, { stageHtml: wholeStages });
  const html = renderRoundSection(wholeStages ? board : holdAllStages(board), round, commentsByBlock);
  return { round, board: boardForClient, html };
}

/** The project directory already bound to `thread`, or null when this is a thread
 * nobody has posted to yet. The thread's OLDEST board is the one that bound it, so
 * that is the one asked — reading "whatever the newest board says" would let a board
 * that somehow slipped through re-decide the answer for everything after it.
 *
 * Takes the board summaries (src/store.mjs `boardSummaries`) rather than reading them:
 * its only caller already reads them for the thread-uniqueness set beside it (see
 * `handlePostBoard`). */
function boundCwdForThread(thread, boards) {
  const inThread = boards
    .filter(b => b && b.thread === thread && b.cwd)
    .sort((a, b) => String(a.createdAt || '').localeCompare(String(b.createdAt || '')));
  return inThread.length ? inThread[0].cwd : null;
}

/** The round of `board` a post carrying `requestId` repeats, or null when the post is not
 * a repeat or the round may no longer answer one: it is not open, its wait lapsed, its
 * resolved content drifted (src/board.mjs `roundContentDrifted`), or another session posted
 * it. `drifted` as read for a candidate repeat, for the amend gate in `handlePostBoard`. */
function repeatOf(board, requestId, roundSession) {
  const round = board.rounds[board.rounds.length - 1];
  if (!requestId || !round || board.lastRequestId !== requestId) return { round: null, drifted: false };
  const drifted = roundContentDrifted(board, round.n);
  const answers = round.status === 'open' && !roundWaitLapsed(round) && !drifted
    && roundOwnedBy(board, round, roundSession);
  return { round: answers ? round : null, drifted };
}

/** The board a first post (one naming no board) repeats: a stored board in the post's
 * folder (the thread's, for a post naming a thread and no folder), thread and mission whose
 * open round the posting session posted under the same request id, as `repeatOf` reads it.
 * A hung daemon runs a first post and its repeat both once it recovers, so the create path
 * needs the repeat the per-board path has. None for a post naming no session or declaring a
 * new conversation (`fresh`): either could be handed another conversation's board. */
function firstPostRepeat(body, boards, roundSession, mission, home) {
  if (!body.requestId || !roundSession || body.fresh === true) return null;
  const folder = body.thread && body.cwd == null
    ? { path: boundCwdForThread(body.thread, boards) }
    : resolveBoardCwd(body.cwd ?? null);
  if (folder.error) return null;
  for (const summary of boards) {
    const last = summary.rounds[summary.rounds.length - 1];
    if (!last || last.status !== 'open' || summary.cwd !== folder.path) continue;
    if ((summary.mission ?? null) !== (mission ?? null)) continue;
    if (body.thread && summary.thread !== body.thread) continue;
    if (!roundPostedBy(summary, last, roundSession)) continue;
    const board = readBoard(summary.id, home);
    const { round } = board ? repeatOf(board, body.requestId, roundSession) : { round: null };
    if (round) return { board, round };
  }
  return null;
}

/** Answers a repeated post with the round it repeats. The repeat is the session waiting on
 * that round again, whether its response was lost or the session gave up and asked the
 * same thing: on a round whose deadline moves, the wait restarts as an amend's does (ADR
 * 145), or the re-ask follows the first ask's deadline and can end minutes later. */
function answerRepeat(req, res, board, round, home, sse, stranded, stream) {
  if (restartMovingWait(round, Date.now())) publishDeadlineMove(req, board, round, home, sse, stranded, stream);
  return sendJson(res, 200, {
    boardId: board.id,
    thread: board.thread,
    round: round.n,
    url: boardUrl(req, board.id),
    clients: sse.clientCount(board.id),
    deduped: true,
    // What the post that applied this id answered, read off the round after the restart
    // above, so a repeated post waits to the stored deadline rather than to a clock of the
    // shim's own.
    suppressed: board[SUPPRESSED] === true,
    awaited: roundIsAwaited(board, round),
    awaitDeadline: round.awaitDeadline ?? null,
  });
}

async function handlePostBoard(req, res, home, sse, stranded, stream, waiting, sessions, bindings) {
  let body;
  try {
    body = await readJsonBody(req);
  } catch (err) {
    if (err.status === 413) return sendJson(res, 413, { error: postTooLargeMessage(err.bytes) });
    return sendJson(res, err.status || 400, { error: err.status ? err.message : 'invalid JSON body' });
  }
  if (!body || typeof body !== 'object' || Array.isArray(body)) {
    return sendJson(res, 400, { error: 'the body must be a JSON object' });
  }
  // `mission` names a stored mission this board belongs to (ADR 169), refused before
  // anything is written when it is no key or no mission is stored under it: a mistyped key
  // would otherwise make a mission of its own and hide the board from the one it meant. A
  // record that does not read is still stored, and its link below is warned.
  if (body.mission !== undefined && body.mission !== null) {
    try {
      assertMissionKey(body.mission);
    } catch (err) {
      return sendJson(res, err.status || 400, { error: err.message });
    }
    const named = JSON.stringify(body.mission);
    let stored = true;
    try {
      stored = readMission(body.mission, home) !== null;
    } catch (err) {
      console.error(`claude-board: mission ${body.mission} could not be read: ${(err && err.message) || err}`);
    }
    if (!stored) {
      return sendJson(res, 400, { error: `mission ${named} is not stored: name a mission the mission tool lists, or none` });
    }
  }
  const namedMission = body.mission ?? null;
  // `session` names the agent session posting (its pid and process start), so a round can
  // put that hand-started session in On you (ADR 131). Refused before anything is written
  // when it is not that shape; absent, the board records no session.
  let sessionRef = null;
  if (body.session !== undefined && body.session !== null) {
    try {
      sessionRef = validateSessionRef(body.session);
    } catch (err) {
      return sendJson(res, 400, { error: err.message });
    }
  }
  // A post naming no mission goes to the one its session is bound to (ADR 141): matched by
  // the process it names, or by the id the watcher's list holds for that process. A post
  // naming its session's own mission is that session's post too, and one naming another is
  // refused (ADR 169). A lookup that fails links nothing, and the post goes on, unless it
  // names a mission: that one cannot be checked against the binding, so it is refused.
  let mission = namedMission;
  // The id the watcher's list holds for the posting process, read once for every use below.
  const sessionId = sessionRef && sessions ? sessions.matchId(sessionRef.pid, sessionRef.procStart) : null;
  // The posting session as the bindings match it, kept only when its binding was read and
  // the post names no mission other than that binding's.
  let postingSession = null;
  if (sessionRef && bindings) {
    let bound;
    const ref = { ...sessionRef, ...(sessionId ? { id: sessionId } : {}) };
    try {
      bound = bindings.binding(ref).key;
    } catch (err) {
      console.error(`claude-board: the posting session's mission could not be read: ${(err && err.message) || err}`);
      if (namedMission) {
        return sendJson(res, 503, { error: `mission ${JSON.stringify(namedMission)} could not be checked against the posting session's: its binding did not read. Try again, or name none` });
      }
    }
    if (namedMission && bound && bound !== namedMission) {
      return sendJson(res, 400, { error: `mission ${JSON.stringify(namedMission)} is not the posting session's: it is bound to mission ${JSON.stringify(bound)}. Name that one, or none` });
    }
    if (bound !== undefined && (!namedMission || bound)) {
      mission = bound || null;
      postingSession = ref;
    }
  }
  // The posting session as a round records it (ADR 150): its process, and the id the
  // watcher's list holds for that process. Every check of which rounds are this session's
  // names it so, so a session resumed in a new process (the same id) still owns its rounds.
  const roundSession = sessionRef ? { ...sessionRef, id: sessionId } : null;
  // One board per mission (ADR 150): a session bound to a mission posts on the mission's
  // board, whatever board it names, and a mission with none yet gets one at this round. A
  // session that posted elsewhere before it joined moves here, and the rounds it left open
  // there close (`leftBoardId`). A post naming its mission from a session bound to none
  // keeps the board it names: only a bound session's posts are moved.
  let targetId = body.boardId || null;
  let leftBoardId = null;
  const missionPost = Boolean(mission && postingSession);
  if (missionPost) {
    let chosen = targetId;
    try {
      chosen = missionBoardId(mission, { home });
    } catch (err) {
      console.error(`claude-board: mission ${mission}'s board could not be read: ${(err && err.message) || err}`);
    }
    if (chosen !== targetId) {
      leftBoardId = targetId;
      targetId = chosen;
    }
  }
  let board;
  let round;
  let pushMode = null; // null: a brand-new board, nothing live to push to yet
  let touchedBlockIds = [];
  let blocksBefore = null; // an amend's: the board's top-level blocks before it
  const thumbs = new Map();
  try {
    if (targetId) {
      board = readBoard(targetId, home);
      if (!board) return sendJson(res, 404, { error: 'board not found' });
      // A round on a mission's board reads from its own session's folder (ADR 150).
      const ownFolder = missionPost && board.mission === mission;
      // A session posting on a mission's board it is not bound to is refused or let through
      // by the mission check below, which names why; its folder is not what decides that.
      const cwd = board.mission && !ownFolder && postingSession ? undefined : body.cwd;
      // Idempotency. Everything after readJsonBody is synchronous, so a socket that dies
      // before the response lands — a reload-on-change exit, a kickstart, the shim's own
      // inactivity timeout — leaves the round fully applied and the caller told it
      // failed; the agent retries, and amendRound APPENDS a second copy of every block.
      // A retry carrying the same `requestId` is answered from what that id already did.
      //
      // Scoped to a round that is still `open` AND has not lapsed, never to the board.
      // `requestId` is derived from the round's CONTENT, so the ordinary
      // fix-and-reconfirm loop ("show file, ask, fix, show the same file, ask again")
      // posts a byte-identical body: a board-lifetime `lastRequestId` answered that as a
      // retry and handed the agent the PREVIOUS round's answer, a decision the reviewer
      // never made. And once a page board can be awaited (ADR.md entry 45), "still open"
      // alone let a re-posted artifact resume a round whose deadline had already lapsed --
      // a read-only panel for the reviewer, nothing for the agent, and the timeout text
      // telling the agent to post a fresh round landing straight back in this dedupe. A
      // lapsed round can never hand an agent anything again, so it is never the answer to
      // a retry; the post falls through and mints round N+1 with a live deadline. The
      // lost-response retry this defends against always targets a live open round, so
      // neither gate costs anything.
      //
      // The third gate is `roundContentDrifted` (src/board.mjs), and it is what makes
      // this an identity over the round's RESOLVED CONTENT rather than over the request
      // body. `requestId` hashes the raw blocks, and a raw block names a file by path, so
      // the loop the manual prescribes -- post an artifact, regenerate the file it
      // references, re-issue the identical `ask` -- arrives here as a byte-identical
      // body and used to be answered `deduped: 200`. The reviewer kept seeing v1, the
      // agent believed v2 had landed, and (a content-only round is never `sent`) nothing
      // ever moved that round out of `open` to break the cycle. Same bytes on disk is
      // still a retry; different bytes is a different round, and falls through.
      //
      // Hoisted out of the condition rather than inlined, because BOTH gates below need
      // the same answer and it must be the same one. Failing the dedupe is only half the
      // fix: a retry that falls out of it lands on the amend gate one branch down, and
      // for the shape `ask` actually posts -- an artifact block beside the question about
      // it -- that gate says yes. The round then holds the old artifact AND the new one,
      // the old question AND its duplicate, and the packet reports two answers for one
      // question. "Drifted" has to mean "not this round's business" at every gate that
      // could still put these blocks into round N, not just at the first.
      //
      // Computed only for a candidate RETRY (`repeatOf`), never on the ordinary post
      // path: it re-reads every referenced file, and a post that is not answering to an
      // already-applied `requestId` has nothing to compare against anyway.
      const { round: repeated, drifted } = repeatOf(board, body.requestId, roundSession);
      if (repeated) return answerRepeat(req, res, board, repeated, home, sse, stranded, stream);
      const latestRound = board.rounds[board.rounds.length - 1];
      // A round that ASKS SOMETHING is the only kind of open round a later post
      // may amend. The amend rule exists for one situation -- "the agent is
      // still assembling the round the reviewer has not answered yet" -- and a
      // round carrying no question block is not in that situation: nothing can
      // ever answer it, so it is complete the moment it lands, and it stays
      // `open` for good (ADR.md entry 35 makes a page board unsendable, and
      // `applySubmit` is the only writer of `sent`).
      //
      // Nested questions count too (questionBlocks walks context, compare sides
      // and variant options, and normalizeBlock stamps the same `round` on every
      // one), so a round whose only question sits inside a compare is still
      // amendable.
      //
      // The consequence, and it is a real one: two rounds can now be open at the
      // same time -- an artifact round that will never be sent, and the question
      // round after it. Everything that asks "which round is open" therefore
      // has to mean the LATEST open one, which is what `amendRound`
      // (src/board.mjs) and `handleSubmit` below were changed to say.
      //
      // A round whose WAIT HAS LAPSED is not amendable either, for the same reason the
      // dedupe one branch up refuses to resume one: nothing will ever hand an agent
      // anything off it again. `status` alone cannot see that -- only submit and abandon
      // move `status`, and `closeLapsedAwaitedRounds` moves only `awaited` -- so a
      // question round that timed out sits at `status: 'open'` forever, and without this
      // gate the daemon's OWN timeout advice ("post a fresh round to continue") landed
      // the agent's next question appended to the dead round. `ask` then answered
      // `awaited: false`, the shim reported "no response needed", nothing waited, and
      // the reviewer's still-live Send bar answered into a void -- for every further
      // question in that conversation. A lapsed round is never the answer to a retry
      // (PROTOCOL.md), and it is not the home of a follow-up either: this falls through
      // to `addRound` and mints round N+1 with a live deadline.
      //
      // `!drifted` (computed above) is the same rule arriving from the other direction,
      // and this gate is where it actually bites for the shape `ask` posts. A retry
      // naming a file whose bytes changed is refused by the dedupe above -- and then
      // lands HERE, on a round that is open and does ask something, because the manual's
      // own flow puts the artifact and the question about it in ONE round. Amending
      // appends: the reviewer gets round 1 holding the stale artifact, the new artifact,
      // the question and its duplicate, and `buildPacket` reports two answers for one
      // question. The dedupe gate refusing a retry only means "this is not the request I
      // already applied"; it never meant "so append it to that request's round".
      const latestAsksSomething = !!latestRound
        && questionBlocks(board).some(q => q.round === latestRound.n);
      // On a shared board (ADR 150) only the session that posted the round amends it: another
      // session's first question opens a round of its own. And a `fresh` post is a new
      // conversation, which never joins the round its last one left open. Nor does a post from
      // another folder than the round reads from (a round a takeover handed over, asked in the
      // giver's worktree): a round's folder never moves, so it opens a round of its own. A
      // round a hand-over reopened (ADR 151) is another session's question, and stays as asked.
      if (latestRound && latestRound.status === 'open' && latestAsksSomething
        && !roundWaitLapsed(latestRound) && !drifted
        && body.fresh !== true && !latestRound.reopenedAt && roundOwnedBy(board, latestRound, roundSession)
        && (!ownFolder || roundFolder(board, cwd, true) === folderOfRound(board, latestRound))) {
        // The open round hasn't been sent yet: amend it in place rather than
        // minting round N+1.
        //
        // The round as every tab showing it holds it, read before the amend replaces
        // anything: a stage a block keeps as it was goes out held, not again
        // (buildRoundPushPayload).
        blocksBefore = board.blocks.slice();
        // `title` is passed through on both paths: `ask` requires a non-empty title on
        // every call and commands/grill.md tells the agent to make it the branch name,
        // so dropping it on every round after the first leaves the reviewer looking at
        // an unlabelled "Round 2". Storing it on the round object is src/board.mjs's
        // half and rendering it is src/render.mjs's — both owned elsewhere; this side
        // stops throwing the value away.
        // `cwd` is forwarded so assertCwdNotRetargeted can actually refuse it.
        // It was dropped here, so the guard only ever saw `undefined` and returned at
        // once: a post naming a different `cwd` alongside `boardId` got a 200 and the
        // caller believed it had retargeted the board. PROTOCOL.md and the guard's own
        // comment both specify a loud 400 instead of a silent no-op.
        const result = amendRound(board, { blocks: body.blocks, title: body.title, cwd, ownFolder, images: thumbs });
        round = result.round;
        touchedBlockIds = result.blockIds;
        pushMode = 'amend';
        // An amend is the session asking again, and its shim waits to the deadline this
        // response answers: on a round whose deadline moves, the wait restarts from now
        // (ADR 145), or a re-ask late in the wait would end minutes after it. The move
        // rides this post's own write, and the round push carries the board copy the
        // page's countdown reads. A round on a fixed deadline keeps the one it was minted.
        restartMovingWait(board.rounds.find(r => r.n === round), Date.now());
      } else {
        // `wait` (ADR.md entry 45): declared, never inferred from these blocks' shape
        // alone -- `addRound` (src/board.mjs) is what turns it into `awaited` +
        // `awaitDeadline` on the round it mints, the same two ways in CONTEXT.md's
        // Awaited entry names (a question anywhere in the round, or `wait: true` on
        // a page board). `awaitTimeoutMs` is this process's own env-resolved cap, so
        // the deadline stamped on the round and the wall clock `/wait` enforces below
        // are the same 50 minutes, not two constants that can drift.
        // `movingDeadline` (ADR 145): the shim declares it follows the stored deadline, so
        // the reviewer's activity may move this round's. Strictly `=== true`, and never
        // inferred: a shim from before it sends nothing and keeps its own fixed cap.
        round = addRound(board, { blocks: body.blocks, title: body.title, cwd, wait: Boolean(body.wait), awaitTimeoutMs: waitTimeoutMs(), movingDeadline: body.movingDeadline === true, session: roundSession, ownFolder, images: thumbs });
        touchedBlockIds = board.blocks.filter(b => b.round === round).map(b => b.id);
        pushMode = 'new-round';
      }
    } else {
      // The board summaries, read once, feed both things a brand-new board needs to know
      // about the threads that already exist. A round pushed into an existing board takes
      // the branch above and reads one document.
      const boards = boardSummaries(home);
      const repeat = firstPostRepeat(body, boards, roundSession, mission, home);
      if (repeat) return answerRepeat(req, res, repeat.board, repeat.round, home, sse, stranded, stream);
      // A SECOND board in an EXISTING thread inherits that thread's already-bound
      // project directory and may not move it (src/board.mjs `bindBoardCwd`). Without
      // passing it, the additive `threadCwd` guard is dead code and the thread's
      // directory is re-decided by whoever posts next: the reviewer follows a link
      // from a thread they trust into a board reading somewhere else entirely.
      board = createBoard({
        title: body.title,
        blocks: body.blocks,
        cwd: body.cwd ?? null,
        // A session moving to its mission's first board leaves its old board's thread.
        thread: leftBoardId ? null : (body.thread ?? null),
        threadCwd: body.thread && !leftBoardId ? boundCwdForThread(body.thread, boards) : null,
        // The thread ids already in use, so a minted one cannot land on another
        // session's (src/board.mjs `mintThreadId`). Thread ids route undelivered
        // comments across the whole store, so a collision is a comment delivered to a
        // project the agent has never seen and lost to the agent it was written for --
        // not the cosmetic index clash the short width was chosen against.
        takenThreads: new Set(boards.map(b => b.thread).filter(Boolean)),
        wait: Boolean(body.wait),
        awaitTimeoutMs: waitTimeoutMs(),
        movingDeadline: body.movingDeadline === true,
        mission,
        session: roundSession,
        images: thumbs,
      });
      round = 1;
      // A fresh board defers to an open tab (ADR.md entry 91). The decision is made HERE
      // and not in the shim because "any board, any project" is a fact only this process
      // can see, and because it has to outlive the response: the stranded rule reads it
      // back off the document to decide that a Suppressed board's first round is Stranded
      // even with nothing Awaited (ADR.md entry 92).
      //
      // The create branch only, so nothing about a later round can revise it, and before
      // the render below so `stripDaemonOnly` is what keeps it off the page rather than
      // the ordering of two writes.
      // The Watcher alone decides (ADR.md entry 91). The reviewer's Banner level does not
      // enter into it: src/stranded.mjs exempts the one Banner a Suppressed board is owed
      // from every level's attendance condition, so suppressing here leaves the board
      // unannounced only at the level whose whole meaning is silence (ADR 106), where the
      // Popover's Waiting list is what remains.
      board[SUPPRESSED] = sse.anyWatcher();
    }
  } catch (err) {
    // Everything that decides whether this post is legal happens inside the try above --
    // an unknown widget, a duplicate id, an over-cap payload, and (ADR.md entries 112
    // and 117) any reference that does not resolve or diagram that does not parse. Those
    // arrive here as one message per failure joined by newlines. Nothing below this line
    // has run: no board written, no page rendered, no round pushed over SSE, no stranded
    // rule evaluated, and an
    // addRound/amendRound that threw mutated nothing (src/board.mjs). So a refused post
    // leaves the store exactly as it was, and the whole message goes back to the caller,
    // which is the only place a shim can read it (bin/mcp.mjs `daemonRejectedMessage`).
    return sendJson(res, 400, { error: String(err.message || err) });
  }
  // Rendered BEFORE either persist call: renderBoardPage
  // walks every comment's anchor through resolveComment, which used to be able to
  // throw (decodeEntities' RangeError on an out-of-range numeric entity -- fixed
  // in src/anchor.mjs, but the ordering here is a second, independent guard
  // against the SAME failure shape from any future bug on that path). Rendering
  // first means a board that cannot render never becomes the persisted state in
  // the first place: if it throws, neither writeBoard nor writePage below runs,
  // this request 500s, and the store is exactly as it was before this call --
  // retryable, not wedged. The alternative (persist first, as this used to)
  // durably records the change while the archive silently stays a round behind,
  // and since GET /b/:id and /wait both re-render the SAME persisted board on
  // every future request, a render bug there turns into a permanent 500 for the
  // life of the board, not just this one request.
  // Recorded on the board rather than in memory: the failure this defends against is a
  // daemon that went away mid-request, so a dedupe table the restart empties would be
  // empty in exactly the case it is needed.
  if (body.requestId) board.lastRequestId = body.requestId;
  // A later round naming a mission binds a board that had none; a board never moves
  // from one mission to another. Refused here, before the persist, so nothing is written.
  // A board bound by its session's mission and not by name stays with the mission it has,
  // unless its session has moved on: bound to another mission now, or the session the
  // board's mission records as ended (it left, was taken over, or a launch replaced it).
  // Its round would put that mission's card in Needs you, so it is refused and the agent
  // asks with `fresh` for a board of its own (ADR 141).
  if (!namedMission && board.mission && postingSession) {
    let moved = null;
    if (mission && mission !== board.mission) moved = `is bound to mission ${mission}`;
    else if (!mission) {
      try {
        if (bindings.ended(board.mission, postingSession)) moved = 'has left it';
      } catch (err) {
        console.error(`claude-board: mission ${board.mission} could not be read: ${(err && err.message) || err}`);
      }
    }
    if (moved) {
      return sendJson(res, 400, { error: `board ${board.id} belongs to mission ${board.mission}, and the posting session ${moved}: ask with fresh for a board of its own` });
    }
  }
  const inherited = !namedMission && !!board.mission;
  if (inherited) mission = board.mission;
  if (mission && board.mission && board.mission !== mission) {
    return sendJson(res, 400, { error: `board ${board.id} belongs to mission ${board.mission}, not ${mission}: ask with fresh for a board of its own` });
  }
  if (mission && !board.mission) board.mission = mission;
  // The session's id comes from the watcher's list, never from the post: a caller names
  // only a process, and the list says which session that process is (src/sessions.mjs
  // `bindBoardSession` for what a later post may change).
  if (sessionRef) bindBoardSession(board, sessionRef, sessionId);
  // A `fresh` post that lands on a board already holding rounds (a mission's, ADR 150) is
  // the boundary itself: the rounds this session's last conversation left open there close
  // in this same write, and only those: a round a hand-over reopened under this session
  // (ADR 151) is not its last conversation's. The shim closes nothing on this board after it.
  const freshClosed = body.fresh === true && pushMode === 'new-round' && roundSession
    ? abandonOpenRounds(board, { session: roundSession, except: round, keepReopened: true })
    : [];
  const html = renderBoardPage(board);
  const kept = boardImageNames(board);
  writeBoardImages(board.id, [...thumbs].filter(([name]) => kept.has(name)), home);
  writeBoard(board, home);
  writePage(board.id, html, home);
  for (const n of freshClosed) sse.broadcast(board.id, 'awaitExpired', { round: n });
  // The board this session moved away from keeps every other session's rounds open, and a
  // round a hand-over reopened under this one (ADR 151), which is the mission's question. A
  // failure is warned and the post goes on, as the link below: this board is written.
  if (leftBoardId && roundSession) {
    try {
      closeRounds(leftBoardId, { session: roundSession, keepReopened: true }, home, sse, stranded, stream, waiting);
    } catch (err) {
      console.error(`claude-board: the rounds left open on board ${leftBoardId} were not closed: ${(err && err.message) || err}`);
    }
  }
  // The link the mission records is the one this post's reply carries. A link that fails
  // (an unreadable or unwritable mission record) is warned and the post goes on: the
  // board is already written with this requestId, so a 500 here would send the shim's
  // retry into the dedupe, and the push, the stranded rule and the reply below would
  // never run for this round.
  if (mission) {
    try {
      // A mission the board only carries from an earlier round may since have been pruned:
      // that link remakes nothing.
      linkBoard(mission, { id: board.id, url: boardUrl(req, board.id) }, { home });
    } catch (err) {
      console.error(`claude-board: board ${board.id} was not linked to mission ${mission}: ${(err && err.message) || err}`);
    }
  }
  if (pushMode) {
    sse.broadcast(board.id, 'round', fillsHeld => buildRoundPushPayload(board, round, pushMode, touchedBlockIds, blocksBefore, { wholeStages: !fillsHeld }));
  }
  // Unconditionally, unlike the board-scoped push above: `pushMode` is only set when
  // appending to a board that already exists (a second round in a thread), but a BRAND
  // NEW board's first round is the commonest way the waiting count moves at all -- every
  // plain `ask()` mints one. A new or amended round can be the one that makes this board
  // newly awaited (ADR 45) either way, so the daemon-wide count may have just changed
  // regardless of which branch above ran; see `broadcastWaiting`'s own comment for why
  // this fires on every post rather than only the ones that provably changed it.
  broadcastWaiting(stream, waiting, board);
  // An amend replaces the content a standing mark may have already promised the reviewer
  // they had been told about (ticket: a round nobody can see always rings). Told BEFORE
  // `evaluate` below, and for the same reason that call reads the board back off disk
  // rather than trusting anything captured earlier: the mark this clears, if it clears
  // one, has to be gone by the time `evaluate` decides whether there is anything left to
  // announce.
  if (pushMode === 'amend') stranded.amended(board.id, round);
  // A round has just landed: if nobody is looking at this board, it is Stranded and the
  // daemon says so after the grace (criteria 1 and 3). After the persist and the push,
  // deliberately -- the rule reads the board back off disk, and the banner it may raise
  // is about the state this request has already committed, not the one it is midway
  // through writing.
  stranded.evaluate(board.id, strandedTarget(req, board.id));
  // AC 8: this response is the thread's next packet when the caller has told us there
  // will not be a `/wait` after it -- a content-only "collecting" round, which used to
  // return an empty `posted` packet while the answers a reviewer sent late sat on disk
  // waiting for a round that happened to carry a question.
  //
  // `noWait` and nothing else decides. Not this daemon's own `awaited` verdict two lines
  // below: the two sides can disagree about whether a post is awaited (see that field's
  // comment), and the side that knows whether anyone is about to block on it is the one
  // that is about to do the blocking. Strictly `=== true`, so a shim from before this
  // rule -- which sends the field never -- can never mark answers delivered on a
  // response that did not carry them, and a shim that WILL wait omits it, leaving the
  // drain to that wait's own packet exactly as today. One post is drained once either
  // way.
  //
  // Committed on the response's own `finish`, for the reason every other drain is: see
  // drainUndeliveredComments.
  //
  // `finish` is as close to "the caller has it" as this side can get, and the gap is
  // real: it fires when the last byte was handed to the OS, which a caller that has
  // stopped listening still causes. `handleWait`'s `if (result.aborted) return;` is not
  // available here -- that guard bites because a wait YIELDS for minutes, while
  // everything from the body read to this line is synchronous, so a socket that dies
  // mid-request is never noticed until after the response is written. Measured on node
  // 22: a response small enough to reach the kernel emits `finish` before `close` even
  // when the client destroyed the socket the moment it flushed its request, and one too
  // large to reach the kernel emits `close` and never `finish` at all. There is no
  // ordering in which an abort check here would change what is committed.
  //
  // What is left uncovered is a caller that RECEIVED this response and dropped it: the
  // shim's create path rejects its own caller at POST_TIMEOUT_MS while leaving the post
  // running to CREATE_TIMEOUT_MS (bin/mcp.mjs `postThisRound`), so a drained response can
  // land in a shim whose agent has already given up. The retry recovers it only when it
  // is byte-identical (the shim hands back the joined post); a retry that differs finds
  // the marks spent. Closing that needs the shim to hold what a post its caller abandoned
  // brought back, which is a delivery rule, not a guard on this line.
  const owed = body.noWait === true ? drainOwedForPost(board, round, home) : null;
  if (owed) spendWhenSent(res, owed);
  // `clients` is the count at the instant this round landed. Nothing in bin/ reads it --
  // see createSseHub.clientCount.
  // The post landed on a board its caller did not name: its mission's (ADR 150). The shim
  // takes this board as its own from here, and opens a tab on it unless one is watching.
  const moved = Boolean(missionPost && targetId !== (body.boardId || null));
  return sendJson(res, 200, {
    boardId: board.id,
    thread: board.thread,
    round,
    url: boardUrl(req, board.id),
    clients: sse.clientCount(board.id),
    ...(moved ? { moved: true } : {}),
    // Whether this BOARD's auto-open was Suppressed (ADR.md entry 91) -- a property of the
    // board, decided when it was created, so a push into an existing one reports what that
    // creation decided rather than re-asking a question that is settled. The shim reads it
    // on a thread's first board and skips the tab; it opens exactly as it always has when
    // this is false, and when a daemon predating the field returns nothing at all.
    suppressed: moved && pushMode ? sse.anyWatcher() : board[SUPPRESSED] === true,
    // The minted round's own awaited-ness, straight from `mintAwait` (src/board.mjs),
    // so the caller does not have to re-derive it from the blocks it sent. It cannot:
    // the shim checks the RAW blocks and has no way to know that an `html` block's
    // `source` failed to resolve, which is the one case where the two answers differ
    // -- and where the shim used to block out the whole cap on a round this daemon
    // had already decided nobody would ever answer (bin/mcp.mjs `isPageRoundShape`).
    awaited: roundIsAwaited(board, board.rounds.find(r => r.n === round)),
    // The round's stored deadline, which a shim that follows it (ADR 145) waits to rather
    // than to a clock of its own; null on a round nothing waits on. An amend reports the
    // deadline it restarted, or on a round whose deadline never moves, the minted one.
    awaitDeadline: board.rounds.find(r => r.n === round)?.awaitDeadline ?? null,
    // Present only on the `noWait` path above, and empty arrays there when the thread is
    // owed nothing: a caller that never sent the field sees a response byte-identical to
    // the one it has always had.
    ...(owed ? { answers: owed.answers, comments: owed.comments } : {}),
  });
}

/** The outline board `board` (or its summary) is served with: every round of every board its
 * mission links (src/outline.mjs), off those boards' summaries, each parsed only when its file
 * changed, and the mission's view off the session watcher's snapshot `listed`. A board of no
 * mission, or of one that is not stored or will not read, gets the outline of its own rounds. */
function outlineOf(board, home, listed) {
  let view = null;
  try {
    if (board.mission) view = getMissionView(board.mission, { home, listed });
  } catch (err) {
    if (err.status !== 404) console.error(`claude-board: mission ${board.mission} could not be read for board ${board.id}'s outline: ${(err && err.message) || err}`);
  }
  const links = [...(view?.boards || []).map(b => b.id), board.id];
  const summaries = links.map(id => {
    try {
      return boardSummary(id, home);
    } catch {
      return null;
    }
  }).filter(Boolean);
  const pages = missionPages({ boards: links.map(id => ({ id })) }, summaries);
  return outlineMarkup(outlineModel(view, pages, { title: board.title, now: Date.now() }), { board: board.id, round: roundInView(board) });
}

/** Serve the board page. Reached only by a caller that already presented a credential
 * (gate 4), so it hands out none of its own: nothing about the credential is in the
 * markup, and the `Set-Cookie` a renewing request gets is the gate's. That keeps the
 * served page's bytes a pure function of the board JSON and its outline
 * (`outlineOf`), and the page openable from disk with no daemon and no credential at all.
 *
 * Every page answered here carries its outline. `?outline` answers that markup alone, empty
 * for a board that draws none: a tab reads it on each push to its board and each `missions`
 * event that may be its mission's (src/ui.mjs), which any board the mission links publishes.
 * It reads board summaries (src/store.mjs's boardSummary), never a whole board. `?track`, the
 * bar an older page script reads, answers nothing.
 *
 * The page as navigated holds every stage outside the round it opens on
 * (src/render.mjs's holdRoundsOffScreen, ADR 164): each such frame empty and marked
 * held, `#board-data` the same bytes, so a board of many rounds loads the stages on
 * screen alone, and the tab fills a round's stages when it shows that round
 * (src/ui.mjs's fillHeldStages). The standalone `pages/*.html` archive is not this
 * page: it is a full render, every stage whole, since opened from disk nothing can
 * fill a frame.
 *
 * `?stages=held` serves the same page with every stage held (src/render.mjs's
 * holdAllStages): each frame empty, the `#board-data` the same bytes. It is a tab's
 * catch-up (src/ui.mjs's resync, on a connect of its event stream whose board version
 * differs from the tab's own, the first included), which wants the board and the markup
 * around the stages it already holds.
 *
 * `?stages=<shas>`, comma-separated, is a fill (fillHeldStages): the frames of the
 * stages it names alone, no page around them (src/render.mjs's renderStageFrames), read
 * from the board's blocks as parsed once per file stamp (src/store.mjs's
 * readBoardBlocks), so a flip costs neither a parse of an unchanged board nor a
 * render of the page. Every page script that fills (ADR 122 on) takes from this answer
 * only each `iframe.html-stage`'s `srcdoc` by its `data-sha`.
 *
 * A fetch of the plain route from a page script, not a navigation
 * (`Sec-Fetch-Dest: empty`), is the catch-up of a script from before ADR 122, which
 * asks for nothing (today's script never reads the plain route). That script sees a
 * stage change through its html and fills no held frame, so it gets the full render with
 * the board carrying each stage's html, the copy it holds, and its catch-up replaces no
 * stage that did not change. A browser that sends no `Sec-Fetch-Dest` gets the page as
 * navigated, and such a tab reloads each stage on screen once and shows the rounds off
 * screen empty until it is reloaded. */
function handleGetPage(req, res, id, home, url, sessions) {
  const stages = url.searchParams.get('stages');
  if (stages !== null && stages !== 'held') {
    const blocks = readBoardBlocks(id, home);
    if (!blocks) return sendText(res, 404, 'board not found');
    return sendHtml(res, 200, renderStageFrames(blocks, new Set(stages.split(','))));
  }
  if (url.searchParams.has('track')) return sendHtml(res, 200, '');
  if (url.searchParams.has('outline')) {
    const summary = boardSummary(id, home);
    return summary ? sendHtml(res, 200, outlineOf(summary, home, sessions.listed())) : sendText(res, 404, 'board not found');
  }
  const board = readBoard(id, home);
  if (!board) return sendText(res, 404, 'board not found');
  const outline = outlineOf(board, home, sessions.listed());
  if (stages === 'held') return sendHtml(res, 200, renderBoardPage(holdAllStages(board), { outline }));
  const oldScript = req.headers['sec-fetch-dest'] === 'empty';
  const page = oldScript ? renderBoardPage(board, { stageHtml: true, outline }) : renderBoardPage(holdRoundsOffScreen(board), { outline });
  return sendHtml(res, 200, page, { vary: 'Sec-Fetch-Dest' });
}

/** The daemon's shared-asset route: `GET /b/<ui|styles>-<hash>.<js|css>`, the shared script
 * and stylesheet every page now names instead of carrying (ADR 70).
 *
 * It sits under `/b/` and not under some `/assets/` prefix of its own because the page's
 * reference is a BARE FILENAME — the only spelling that resolves both served and from
 * Finder — and a bare filename on a page served at `/b/<id>` resolves to `/b/<name>`. The
 * two namespaces cannot collide: an asset name contains a dot, which `SAFE_BOARD_ID`
 * (src/store.mjs) forbids, so the router's `ASSET_NAME` test below is a partition, not a
 * priority.
 *
 * Served from DISK, never from the in-memory `SHARED_ASSETS`: a page written six months ago
 * names the payload it was rendered against, and this daemon is running a newer one. Reading
 * `pages/<name>` is what makes the served surface and the Finder surface literally the same
 * bytes, which is the promise the hash in the name makes.
 *
 * Behind the read gate like every other route, with ONE name-shaped exception: the caller is
 * a page this daemon just served, so it is already holding the session cookie — except for
 * `mermaid-<hash>.js`, whose caller is that page's sandboxed html stage and structurally
 * holds nothing (see `isOpenRoute` for the argument). `immutable` caching is safe for
 * exactly the same reason the name is a hash — the bytes under a given name never change. */
function handleGetAsset(res, name, home) {
  // The fallback covers the one case where a live page names an asset the store has never
  // written: a board whose JSON exists but whose page file does not (readable through
  // `GET /b/:id`, which re-renders from JSON and never touches pages/). Serving it from
  // memory cannot serve the WRONG bytes — the name is their hash — and the alternative is a
  // board page whose whole script 404s. It stays a read: nothing is written on a GET.
  const bytes = readAsset(name, home)
    ?? (SHARED_ASSETS.find(a => a.name === name)?.contents ?? null);
  if (bytes === null) return sendText(res, 404, 'asset not found');
  res.writeHead(200, {
    'content-type': assetContentType(name),
    // byteLength, not `.length`: the fallback above hands back a JS string, whose length is
    // UTF-16 units, and the stylesheet carries non-ASCII (`·`, `—`) in its own comments.
    'content-length': Buffer.byteLength(bytes),
    'cache-control': 'private, max-age=31536000, immutable',
    'x-content-type-options': 'nosniff',
    'referrer-policy': 'no-referrer',
  });
  res.end(bytes);
}

/** `GET /b/<boardId>/<name>`: one of a board's pasted images. Its name is the hash of its
 * bytes, so it caches as the shared assets do; its type was checked against its bytes on
 * arrival, and `nosniff` holds a browser to it. */
function handleGetImage(res, id, name, home) {
  const bytes = readBoardImage(id, name, home);
  if (!bytes) return sendText(res, 404, 'image not found');
  res.writeHead(200, {
    'content-type': imageContentType(name),
    'content-length': bytes.length,
    'cache-control': 'private, max-age=31536000, immutable',
    'x-content-type-options': 'nosniff',
    'referrer-policy': 'no-referrer',
  });
  res.end(bytes);
}

/** POST /api/handoff -> { token, expiresAt, ttlMs, origin }. Reached only with the SECRET (gate 3 does
 * not accept the session cookie for anything but submit), so a browser cannot mint
 * itself a second credential and neither can anything holding only a stolen cookie.
 *
 * The caller names a board, never a URL or a path: `handoffTarget` turns anything that
 * is not a board id into the index, so the redirect target is one of two shapes this
 * daemon chose and an open redirect is impossible by construction rather than by
 * validation. The response carries the token only — the caller builds the URL from its
 * own base URL, because "whatever answered on the port" is not necessarily this daemon
 * (see bin/mcp.mjs `safeBoardUrl` for the same reasoning).
 *
 * `away: true` asks for a link to the away origin instead. The answer says which origin the
 * token is for, so a caller asking a daemon from before away existed can tell. */
async function handleMintHandoff(req, res, handoffs, secret) {
  let body;
  try {
    body = await readJsonBody(req);
  } catch (err) {
    return sendJson(res, err.status || 400, { error: err.status ? err.message : 'invalid JSON body' });
  }
  const away = body?.away === true;
  if (away) {
    const { host, reason } = readAway();
    if (!host) return sendJson(res, 409, { error: reason });
  }
  const origin = away ? HANDOFF_ORIGIN.away : HANDOFF_ORIGIN.loopback;
  const { token, expiresAt } = handoffs.mint(
    handoffTarget(body && body.boardId),
    away ? { origin, ttlMs: AWAY_LINK_TTL_MS, session: sessionToken(secret) } : { origin },
  );
  return sendJson(res, 200, { token, expiresAt, ttlMs: expiresAt - Date.now(), origin });
}

/** GET /auth/:token, and POST away — the whole point of the handoff: consume it, set the
 * cookie, and
 * redirect to a CLEAN url. What is left in the address bar after this carries no
 * credential, so reloading it, bookmarking it and opening the bookmark days later all
 * work (the cookie is long-lived and derived from the secret, so a daemon restart does
 * not invalidate it) while the bookmark itself is worth nothing to anyone who copies it.
 *
 * A token that is expired, already used, or never existed gets the same refusal as a
 * browser with no credential at all: identical status, identical page, no hint about
 * which of the three it was. That is what makes a replay — including one by a process
 * that read the URL out of `ps` while the browser was fetching it — gain nothing.
 *
 * `Cache-Control: no-store` because a cached 302 would let a back-button navigation
 * "re-consume" a handoff from disk and land on a board it no longer authorizes;
 * `Referrer-Policy: no-referrer` so the token cannot ride out on a Referer from the
 * board page's own subresource loads.
 *
 * Away, a GET answers the sign-in page and spends nothing: a chat's link preview or a
 * prerender fetches a link nobody has tapped. The page's button POSTs back here. The page's
 * policy is `strict-origin`: a Referer from it names the origin alone, and `no-referrer`
 * would make the browser send the form's `Origin` as `null`, which gate 2 refuses. */
function handleAuthHandoff(req, res, token, handoffs, secret, pathname) {
  const { away } = req.boardOrigin;
  const origin = away ? HANDOFF_ORIGIN.away : HANDOFF_ORIGIN.loopback;
  const preview = away && req.method === 'GET';
  const found = HANDOFF_TOKEN_RE.test(token)
    ? (preview ? handoffs.peek(token, origin) : handoffs.consume(token, origin))
    : null;
  const cookie = found ? sessionToken(secret) : null;
  const entry = found && (found.session === null || found.session === cookie) ? found : null;
  const redirectStatus = req.method === 'POST' ? 303 : 302;
  if (!entry || !cookie) {
    // A spent token in the hands of a browser that ALREADY holds the cookie is not an
    // attack, it is the Back button — and three other routine things: a daemon reload
    // between mint and fetch (the handoff store is process-local), the 30s TTL expiring
    // on a cold browser start, and Chrome's prerender spending the token before the
    // visible navigation. Refusing the replay is still right; telling a fully authorized
    // browser it holds no credential, and naming a command that changes nothing for it,
    // is not. Send it where the token would have sent it.
    if (isAuthorizedRead(req, secret)) {
      res.writeHead(redirectStatus, { location: handoffTarget(null), 'cache-control': 'no-store', 'content-length': '0' });
      return res.end();
    }
    return sendCredentialRefusal(req, res, pathname, secret);
  }
  if (preview) {
    return sendHtml(res, 200, renderSignInPage(), {
      'content-security-policy': SIGN_IN_CSP,
      'referrer-policy': 'strict-origin',
      'cache-control': 'no-store',
    });
  }
  res.writeHead(redirectStatus, {
    location: entry.target,
    'set-cookie': signInCookies(secret, { secure: away }),
    'cache-control': 'no-store',
    'referrer-policy': 'no-referrer',
    'content-length': '0',
  });
  res.end();
}

/** POST /api/signin-link and GET /signin/:token, the two halves of src/signin-link.mjs.
 * The mint is gate 3's like the handoff's, the secret alone. The URL is built from the
 * socket rather than the `Host` header, as `strandedTarget` above is: it travels through
 * a chat to a browser, so it names this daemon and nothing a caller wrote.
 *
 * The GET is the only reader of `signins`, and `/auth` never reads it, so a sign-in token
 * can never set the cookie. `no-store`, so a reload asks again and reads as spent rather
 * than repeating a page that says a browser is opening. Another site's request reads as
 * spent and leaves the token good, so a page holding a leaked link cannot use it up. A
 * prefetch reads the same way, so only a click starts the sign-in. */
async function handleSigninLink(req, res, parts, signins) {
  if (req.method === 'GET') {
    const entry = isSameOriginRead(req) && !isPrefetch(req) && HANDOFF_TOKEN_RE.test(parts[1]) ? signins.consume(parts[1]) : null;
    const started = entry && !signinRefusal(entry.target) && await startSignin(entry.target);
    return sendHtml(res, started ? 200 : 410, started ? SIGNIN_STARTED_PAGE : SIGNIN_SPENT_PAGE, { 'cache-control': 'no-store' });
  }
  let body;
  try {
    body = await readJsonBody(req);
  } catch (err) {
    return sendJson(res, err.status || 400, { error: err.status ? err.message : 'invalid JSON body' });
  }
  const { app, recipe } = body || {};
  const refusal = signinRefusal({ app, recipe });
  if (refusal) return sendJson(res, 400, { error: refusal });
  const { token } = signins.mint({ app, recipe });
  return sendJson(res, 200, { url: `http://127.0.0.1:${req.socket.localPort}/signin/${token}` });
}

/** `threadBoards` is every board of `thread` in the store, oldest first, `board` itself
 * in its own place -- the caller's object, not a copy re-read off disk, so the caller's
 * `pending` entries keep pointing at the very objects the packet was built from.
 *
 * A thread's rounds can span more than one board (`boundCwdForThread` above reads the
 * same summaries for the same reason), so both drains below are thread-wide and neither
 * can be written against `board` alone. The board summaries (src/store.mjs) name the
 * thread's other boards, and only those are read in full; one that will not read is
 * skipped with a warning. */
function threadBoards(thread, board, home) {
  const others = [];
  for (const s of boardSummaries(home)) {
    if (s.thread !== thread || s.id === board.id) continue;
    try {
      const other = readBoard(s.id, home);
      if (other) others.push(other);
    } catch (err) {
      warnUnreadable(`boards/${s.id}.json`, err);
    }
  }
  return [...others, board].sort((a, b) => String(a.createdAt || '').localeCompare(String(b.createdAt || '')));
}

// The rounds a response still on the wire is carrying, per board: `<home>\0<board id>` ->
// round n -> the hold that took it. A round's marks are written on its response's
// `finish` (ADR 107), so between one response reading a round as owed and that write, a
// second reader would find it owed too: the answer watch's collect (ADR 146) and the
// thread's next packet both handed out one late round. The first to read a round holds
// it until its response finishes (marked) or closes (not marked, so still owed), and
// every other reader leaves it alone.
const carrying = new Map();

/** One response's hold on the rounds it carries. `claim(boardId, n)` takes round n for
 * this response and answers false only when another response holds it, so the check and
 * the take are one step and nothing can read the round between them. A comment from
 * before rounds were numbered has no round to hold and is claimed freely. `release`
 * gives back everything this hold took, and is safe to call twice. */
function createHold(home) {
  const taken = [];
  const hold = {
    claim(boardId, n) {
      if (!Number.isInteger(n)) return true;
      const key = `${home ?? ''}\0${boardId}`;
      let rounds = carrying.get(key);
      if (!rounds) carrying.set(key, rounds = new Map());
      const holder = rounds.get(n);
      if (holder) return holder === hold;
      rounds.set(n, hold);
      taken.push([key, n]);
      return true;
    },
    release() {
      for (const [key, n] of taken.splice(0)) {
        const rounds = carrying.get(key);
        if (rounds?.get(n) === hold) rounds.delete(n);
        if (rounds && !rounds.size) carrying.delete(key);
      }
    },
  };
  return hold;
}

/** Wires a response's `{ commit, release }` to its socket: `commit` (which marks, then
 * releases) once the response has left, `release` alone when it closes without leaving. */
function spendWhenSent(res, { commit, release }) {
  res.once('finish', commit);
  res.once('close', release);
}

/** The one write that spends what a response carried, for every way out: the packet
 * drains below and `handleCollect`. `rounds` go onto the `answersDelivered` ledger
 * (`null` leaves it alone; an array, even an empty one, writes it, which is how a board
 * from before ADR 107 joins the ledger), and the comments numbered `commentNs` are
 * marked delivered. By number, never by a filter over the fresh read: a comment that
 * landed after the response was built was not in it.
 *
 * `board` is the caller's captured copy, kept in step for free so nothing depends on an
 * argument about who else holds it. The write itself goes to a FRESH read, merging only
 * these marks: it runs on the response's `finish`, a later macrotask than the capture,
 * and in that window another writer (the stranded rule's timer callback,
 * src/stranded.mjs, whose `persist` defends its own field against this writer by name)
 * can have landed a record on the same document. Writing the captured board back would
 * erase that record, or resurrect one the reviewer had dismissed.
 *
 * A throw is swallowed per board. By the time a `finish` handler runs the request's own
 * try/catch is gone, and bin/daemon.mjs answers an uncaught exception by exiting, taking
 * every blocked `/wait` with it; the marks staying unwritten only means the next packet
 * carries them again, which is noise (ADR 35 tolerates a redelivery) rather than loss. */
function markDelivered(board, home, { rounds = null, commentNs = [] }) {
  const ns = new Set(commentNs);
  const merge = ledger => [...new Set([...(ledger || []), ...rounds])].sort((x, y) => x - y);
  if (rounds) board[ANSWERS_DELIVERED] = merge(board[ANSWERS_DELIVERED]);
  for (const c of board.comments || []) if (ns.has(c.n)) c.delivered = true;
  try {
    const fresh = readBoard(board.id, home);
    if (!fresh) return; // the board is gone; nothing to mark
    if (rounds) fresh[ANSWERS_DELIVERED] = merge(fresh[ANSWERS_DELIVERED]);
    for (const c of fresh.comments || []) if (ns.has(c.n)) c.delivered = true;
    writeBoard(fresh, home);
  } catch (err) {
    console.error(`claude-board: could not mark board ${board.id} delivered: ${(err && err.message) || err}`);
  }
}

/** A packet's answer or comment entries from board `boardId` with each stored image name
 * turned into the absolute path of its file, which the agent opens (PROTOCOL.md
 * "Packet"). An entry with no images is passed through as it is. */
function withImagePaths(entries, boardId, home) {
  return entries.map(e => (e.images ? { ...e, images: e.images.map(n => boardImagePath(boardId, n, home)) } : e));
}

/** ADR 107's candidates on one board: every round that is sent, asked something and is
 * not on the ledger, with its answer entries. `adopting` is a board with no ledger at
 * all, one written before the rule: what it has sent is recorded as delivered rather
 * than paid out (see ANSWERS_DELIVERED, src/board.mjs).
 *
 * `sent` is what makes a round a candidate: an `open` round has no submitted answers for
 * a packet to have carried, nor has an `abandoned` one (a late Send turns it `sent`,
 * ADR 114). That is also why a timeout packet does not spend its own round: at the
 * instant it leaves, that round is still `open`. A round that asked nothing owes nothing
 * and never will, so it is no candidate either, and recording one would put a write on
 * the wire for every page board a thread ever posted. */
function unspentRounds(board) {
  const adopting = !Array.isArray(board[ANSWERS_DELIVERED]);
  const delivered = new Set(adopting ? [] : board[ANSWERS_DELIVERED]);
  const rounds = [];
  for (const r of board.rounds || []) {
    if (r.status !== 'sent' || delivered.has(r.n)) continue;
    const entries = roundAnswers(board, r.n);
    if (entries.length) rounds.push({ n: r.n, entries });
  }
  return { adopting, rounds };
}

/** Whether round `n` of board `b` is another session's than the one round `round` of
 * `board` records (ADR 150): what a mission's board owes one session never rides another's
 * packet. A packet round recording no session owes nothing to anyone else, as before. */
function othersRounds(board, round) {
  const owner = ((board.rounds || []).find(r => r.n === round) || {}).session || null;
  if (!owner) return () => false;
  return (b, n) => !roundOwnedBy(b, (b.rounds || []).find(r => r.n === n), owner);
}

/** ADR 35: a comment left on a round that returned no packet is held as undelivered
 * and rides the next packet the same thread returns, once.
 *
 * "Nobody is listening" is decided by ONE fact: whether a packet actually left this
 * round, recorded as `delivered` on the comment itself. Not by the round's shape (keying
 * on that handed an awaited page round's comments back twice -- once in its own packet,
 * through `buildPacket`'s ordinary round-scoped filter, and again here), and no longer by
 * `roundIsAwaited` either.
 *
 * `awaited` is a MINT-TIME flag, and using it as a stand-in for "its own packet carried
 * these" lost a reviewer's comment permanently: `applySubmit` moves a round to `sent`
 * without clearing `awaited` (`closeLapsedAwaitedRounds` only clears while `open`), so a
 * round born awaited and then submitted is `sent + awaited: true` for good. Any comment
 * left on it was filtered out of every future packet on the thread -- the exact loss
 * ADR 35 exists to prevent, in the commonest shape there is: a reviewer answering an
 * awaited round at a moment when no `/wait` happened to be connected.
 *
 * So the mark is what the flag was standing in for, and `commit` below now sets it for
 * the waited round's OWN comments as well as for the drained ones -- a packet leaving
 * this round is exactly the event that makes its comments delivered. The two directions
 * meet: a comment whose packet left is never drained again, and a comment whose packet
 * never left is always drained next.
 *
 * Takes `boards` -- the whole thread, from `threadBoards` above -- rather than just
 * `board`, because a carried-forward comment can live on any of them. Each pending
 * comment is resolved against its OWN board -- `blockId` and `n` numbering are per-board
 * (PROTOCOL.md "Identifiers") -- never smuggled into `board`'s. `round`'s own comments
 * are excluded here regardless (even on the rare shape where the round being waited on
 * is itself not awaited): `buildPacket`'s normal round-scoped filter already hands
 * those back in the same packet, and including them here too would duplicate them in
 * one response.
 *
 * Marking a comment delivered is split from computing which ones are: this function
 * only reads and resolves, and returns a `commit` closure that does the actual
 * `delivered = true` flip and `writeBoard` -- untouched until the CALLER decides the
 * packet is safely gone (see `buildPacketWithUndelivered` and `handleWait`, which
 * commit only on the response's own `finish` event). Marking eagerly, before the packet
 * is known to have left the daemon, loses the comment outright to a request that aborts
 * or a daemon that restarts in that window -- and noise beats data loss, since ADR 35
 * exists precisely so a comment produces something somebody reads.
 *
 * `hold` is the response's hold (`createHold` above), taken here at read time on every
 * round whose comments this marks, and released by the caller once the response
 * finishes or closes. */
function drainUndeliveredComments(boards, board, round, home, hold, { carriesOwnRound = true } = {}) {
  const comments = [];
  const pendingByBoard = [];
  const theirs = othersRounds(board, round);
  for (const b of boards) {
    // The waited round's own comments are DRAINED by nobody -- `buildPacket`'s
    // round-scoped filter already put them in this very packet, and repeating them here
    // would duplicate them in one response -- but they are MARKED by this commit all the
    // same, because that packet leaving is precisely what makes them delivered. Split
    // lists, one write: `drained` is what the caller adds to the packet, `mark` is
    // everything this packet accounts for.
    //
    // `carriesOwnRound: false` says the caller is assembling a response that has NO
    // round-scoped body of its own -- the `posted` packet a content-only post returns
    // (AC 8), which is not a `buildPacket` at all. There is then nothing to duplicate,
    // and excluding this round's own comments would DROP them instead: the round the
    // post amended is exactly where the reviewer's unanswered comments sit, and marking
    // them delivered off a response that never carried them is the loss ADR 35 exists
    // to prevent.
    const ownBody = c => carriesOwnRound && b.id === board.id && c.round === round;
    // A comment on a round another response still on the wire is carrying is that
    // response's, so this one neither carries nor marks it (see `carrying` above). The
    // packet's own round is carried by its body whoever holds it, so it is marked anyway.
    const mark = (b.comments || []).filter(c => c.delivered !== true && !theirs(b, c.round) && (hold.claim(b.id, c.round) || ownBody(c)));
    const drained = mark.filter(c => !ownBody(c));
    if (!mark.length) continue;
    // `dropResolved` for the same reason `buildPacket` applies it to its own
    // comments (src/board.mjs, ADR 99): this function's `comments` lands in the
    // same packet (buildPacketWithUndelivered concatenates them), so a comment
    // carried forward from an earlier board must not be the one entry in the
    // packet still carrying the field the round's own comments dropped.
    if (drained.length) comments.push(...withImagePaths(dropResolved(resolveComments(b, drained)), b.id, home));
    pendingByBoard.push({ board: b, commentNs: mark.map(c => c.n) });
  }
  // Matched by each comment's stable, append-only per-board `n` (src/board.mjs), never by
  // identity or array position: `markDelivered` writes to a fresh read of each board.
  const commit = () => {
    for (const { board: b, commentNs } of pendingByBoard) markDelivered(b, home, { commentNs });
  };
  return { comments, commit };
}

/** ADR 107, the same rule generalised to answers: a SUBMITTED round whose answers no
 * packet ever carried has them owed to the next packet the same thread returns, once.
 *
 * Two shapes lose an answer set without this, and one mechanism covers both because the
 * fact it keys on is the same in each. A round whose wait died and which the reviewer
 * then submitted anyway (ADR 50 leaves a lapsed round `open`, so the submit lands and is
 * persisted) can never hand a caller a packet again -- the wait it belonged to is gone,
 * and "one packet is one round" stops any later one carrying it. And a round whose own
 * response died on the wire loses its answers identically, since a retry cannot get a
 * packet for that round either. In the observed case (2026-08-17) the agent was left
 * holding a `timeout` packet claiming an explicit no-response the store had already
 * falsified, re-asked all six questions two rounds later, and the two records disagreed
 * on two of the six.
 *
 * The mark is `ANSWERS_DELIVERED` (src/board.mjs) -- see that constant for why the
 * ledger sits on the board rather than on each round, and why an ABSENT ledger means "a
 * board from before this rule" rather than "nothing delivered yet". A board with no
 * ledger has its already-sent rounds ADOPTED here rather than drained: they are recorded
 * as delivered and the ledger is written even when there is nothing else to write, so the
 * board joins the rule from that moment on instead of paying out its whole history once.
 *
 * A round is owed exactly when it is one of `unspentRounds` above: sent, asked something,
 * and not on the ledger.
 *
 * The waited round itself is MARKED but not drained, exactly as its comments are:
 * `buildPacket` (src/board.mjs) already put its answers in this very packet through its
 * ordinary round-scoped filter, and adding them here as well would hand one response the
 * same answer entry twice.
 *
 * Split into read-and-resolve plus a `commit` closure for the same reason
 * `drainUndeliveredComments` above is, and with the same failure mode in mind: marking
 * eagerly loses the answers to a request that aborts in the window before the response
 * leaves, and a redelivery is noise where a loss is the thing this exists to prevent.
 *
 * `hold` as on `drainUndeliveredComments`: a round another response still on the wire
 * is carrying (a packet, or the answer watch's collect) is that response's, so this one
 * neither carries nor marks it, and it stays owed if that response closes unsent. */
function drainUndeliveredAnswers(boards, board, round, home, hold, { carriesOwnRound = true } = {}) {
  const answers = [];
  const pendingByBoard = [];
  const theirs = othersRounds(board, round);
  for (const b of boards) {
    const { adopting, rounds } = unspentRounds(b);
    const mark = [];
    for (const { n, entries } of rounds) {
      // Its own round is the one exception, and it is the packet's own: buildPacket
      // already carried it, so it is marked whoever else holds it, and never drained.
      // ...unless the caller has no packet of its own (`carriesOwnRound: false`, the
      // posted-packet path -- see the same option on drainUndeliveredComments above).
      const ownBody = carriesOwnRound && b.id === board.id && n === round;
      if (theirs(b, n)) continue;
      if (!hold.claim(b.id, n) && !ownBody) continue;
      mark.push(n);
      if (!adopting && !ownBody) answers.push(...withImagePaths(entries, b.id, home));
    }
    // `adopting` on its own is enough to write: a legacy board with nothing sent yet has
    // an empty adoption, and skipping it would leave it legacy until the round it is
    // about to owe has already been swallowed by the NEXT commit's adoption.
    if (adopting || mark.length) pendingByBoard.push({ board: b, rounds: mark });
  }
  const commit = () => {
    for (const { board: b, rounds } of pendingByBoard) markDelivered(b, home, { rounds });
  };
  return { answers, commit };
}

/** `buildPacket`'s own round's entries with their image paths (`withImagePaths`). */
function packetWithImagePaths(packet, home) {
  return { ...packet, answers: withImagePaths(packet.answers, packet.board, home), comments: withImagePaths(packet.comments, packet.board, home) };
}

/** `buildPacket` plus whatever the thread is owed and no packet has carried -- comments
 * (ADR 35) and, since ADR 107, a submitted round's answers. Every place a packet leaves
 * the server through `/wait` goes through this instead of `buildPacket` directly, timeout
 * included: a timed-out round still returns a packet, and what an earlier round is owed is
 * just as owed to that one as to a normal one.
 *
 * Both exceptions APPEND to the arrays `buildPacket` already built rather than changing
 * the packet's shape, and each entry is told apart by the `round` it already carries. A
 * consumer that never heard of either rule keeps working unread.
 *
 * One thread walk (`threadBoards` above), two independent rules: each owns one field and
 * commits it separately, so a failure to persist one cannot silently spend the other.
 *
 * Returns `{ packet, commit, release }`, not a bare packet: see `drainUndeliveredComments`
 * for why persisting the delivered marks is deliberately not this function's job. The
 * packet holds the rounds it carries from this call on (`carrying` above); `commit`
 * marks them and lets go, `release` lets go without marking, for a response that closed
 * unsent. `spendWhenSent` wires the two to a response. Exported so a check can hold a
 * packet between the two moments without having to win a real socket race. */
export function buildPacketWithUndelivered(board, round, url, home) {
  const packet = packetWithImagePaths(buildPacket(board, round, url), home);
  const boards = threadBoards(board.thread, board, home);
  const hold = createHold(home);
  const { comments: drained, commit: commitComments } = drainUndeliveredComments(boards, board, round, home, hold);
  const { answers: owed, commit: commitAnswers } = drainUndeliveredAnswers(boards, board, round, home, hold);
  if (drained.length) packet.comments = packet.comments.concat(drained);
  if (owed.length) packet.answers = packet.answers.concat(owed);
  return {
    packet,
    commit: () => {
      try { commitComments(); commitAnswers(); } finally { hold.release(); }
    },
    release: hold.release,
  };
}

/** What the thread is owed, for a response that is NOT a `/wait` packet: the answers and
 * comments a content-only post hands back when the caller has told us it will not wait
 * (AC 8, ADR 115). Same two rules, same deferred `commit`, same "once" -- the only
 * difference is `carriesOwnRound: false`, because this response carries no round-scoped
 * body of its own for the drain to avoid duplicating (see the option's own comment on
 * `drainUndeliveredComments`).
 *
 * The decision to CALL this is the caller's opt-in field and nothing else (see
 * `handlePostBoard`): a shim that does not send it never spends the mark, so a shim from
 * before this rule cannot mark answers delivered on a response that does not carry them. */
function drainOwedForPost(board, round, home) {
  const own = threadBoards(board.thread, board, home);
  const opts = { carriesOwnRound: false };
  const hold = createHold(home);
  const { comments, commit: commitComments } = drainUndeliveredComments(own, board, round, home, hold, opts);
  const { answers, commit: commitAnswers } = drainUndeliveredAnswers(own, board, round, home, hold, opts);
  return {
    answers,
    comments,
    commit: () => {
      try { commitComments(); commitAnswers(); } finally { hold.release(); }
    },
    release: hold.release,
  };
}

/** `GET /api/board/:id/read` (ADR 115): one board's rounds with every answer and comment
 * it holds, in packet shape, to a caller that may never have waited on it and may be a
 * different conversation entirely.
 *
 * A PURE read, and that is the whole decision. Nothing here marks anything delivered,
 * writes a ledger or touches the document: the same call twice answers the same twice,
 * no credential can burn an answer by reading it, and a board written before ADR 107
 * (which has no ledger) reads exactly like any other rather than being adopted into a
 * rule it was never part of. The cost is named in the ADR and accepted: an answer this
 * returned may ALSO ride a later `ask` packet on the same thread, which is a redelivery
 * the entries' own `round` field tells apart.
 *
 * One board, by id: a read of a board somebody linked costs that one file, never the
 * thread's other boards `threadBoards` above reads.
 *
 * The id is validated by the store's own canonical rule rather than by a copy of it
 * here: `readBoard` -> `boardPath` -> `assertSafeId` (src/store.mjs), which throws a
 * `status: 400` the top-level handler answers with. An id that IS a legal id and names
 * nothing is a plain 404. */
function handleReadBoard(req, res, id, home) {
  const board = readBoard(id, home);
  if (!board) return sendJson(res, 404, { error: 'board not found' });
  return sendJson(res, 200, {
    board: board.id,
    thread: board.thread,
    title: board.title,
    url: boardUrl(req, board.id),
    // `awaited` is `roundIsAwaitedOpen`, the product's one spelling of "this round has an
    // OPEN WAIT" -- not the raw mint-time flag, which `applySubmit` never clears and
    // which therefore reads `true` forever on a round that was answered an hour ago
    // (see drainUndeliveredComments' own note on that trap). `deadline` is the mint-time
    // `awaitDeadline`, left exactly where it was so a reader can see WHEN the wait died.
    rounds: (board.rounds || []).map(r => ({
      n: r.n,
      title: r.title ?? null,
      status: r.status,
      // The reviewer's own choice when they closed the round (`applySubmit`, src/board.mjs
      // -- `submitted` or `discuss`; null on a round nobody has sent). Without it a round
      // closed with Discuss reads back as a plain `sent`, and Discuss is not a variety of
      // sent: it is an instruction to stop posting boards, which a packet carries as its
      // `status` and which no reader arriving through this route could otherwise see.
      action: r.action ?? null,
      // Present only on a round the Master Chief answered on the PM's words (`handleRelay`).
      ...(r.relayed ? { relayed: r.relayed } : {}),
      awaited: roundIsAwaitedOpen(r),
      deadline: r.awaitDeadline ?? null,
    })),
    // Every round's entries, in round order, each naming its own round exactly as a
    // packet's do -- built through the SAME two helpers a packet uses, so a read and a
    // packet can never disagree about what an answer or a comment looks like.
    answers: withImagePaths((board.rounds || []).flatMap(r => roundAnswers(board, r.n)), board.id, home),
    comments: withImagePaths(dropResolved(resolveComments(board, board.comments || [])), board.id, home),
  });
}

/** `POST /api/board/:id/collect { round }` (ADR 146): the answer watch's call
 * (bin/watch.mjs), one per poll, on a round whose wait ended unanswered. An open round
 * answers `status: 'open'` and an abandoned one `status: 'abandoned'`, both writing
 * nothing. A sent round answers its packet plus `delivered`, and spends the round as a
 * packet leaving would: its answers go on the `answersDelivered` ledger and its comments
 * are marked delivered, so no later packet on the thread carries them again.
 *
 * `delivered: true` says a packet had already carried the round (the thread's next one,
 * through `drainUndeliveredAnswers`), or is carrying it as this lands, so the session
 * acts on it there. A round that asked nothing has no ledger entry to read, and its
 * comments decide instead.
 *
 * Spent through `markDelivered` on the response's `finish`, as `handleWait` does, so a
 * watch that dies before the response lands leaves the round owed to the next packet
 * rather than lost; the round is held from the read until then, so no packet carries it
 * meanwhile. Secret-only:
 * `collect` is on no cookie list, so gate 3 refuses a browser.
 *
 * `session` names the caller: `{ pid, procStart }`, or a list of them, the processes a watch
 * runs under, its session among them. A round a hand-over gave another session (ADR 150,
 * 151) is that session's alone: a caller that is not it, or that names none (a watch from
 * before it named one), is answered `status: 'abandoned'` as on a round abandoned, and
 * nothing is spent. On any other round `session` decides nothing.
 *
 * `startedAt` is when the caller's watch started, an ISO time. A /clear keeps the process, so
 * after one the giver and the taker of a round are one `session`, and only time tells the
 * cleared conversation's watch from the new one's: a round reopened after `startedAt` is
 * answered `status: 'abandoned'` the same way, nothing spent. A caller that sends none (a
 * watch from before it sent one) is answered by `session` alone. */
async function handleCollect(req, res, id, home, sessions) {
  let body;
  try {
    body = await readJsonBody(req);
  } catch (err) {
    return sendJson(res, err.status || 400, { error: err.status ? err.message : 'invalid JSON body' });
  }
  const round = body && typeof body === 'object' ? body.round : undefined;
  if (!Number.isInteger(round) || round < 1) {
    return sendJson(res, 400, { error: 'collect requires an integer "round" naming the round to collect' });
  }
  let callers = [];
  if (body.session != null) {
    try {
      // Each with the id the watcher's list holds for it, so a session resumed in a new
      // process still collects the rounds it holds.
      callers = [].concat(body.session).map(validateSessionRef)
        .map(s => ({ ...s, id: sessions ? sessions.matchId(s.pid, s.procStart) : null }));
    } catch (err) {
      return sendJson(res, 400, { error: err.message });
    }
  }
  let startedAt = null;
  if (body.startedAt != null) {
    startedAt = typeof body.startedAt === 'string' ? Date.parse(body.startedAt) : NaN;
    if (!Number.isFinite(startedAt)) {
      return sendJson(res, 400, { error: 'collect "startedAt" must be the time the caller\'s watch started, as an ISO string' });
    }
  }
  const board = readBoard(id, home);
  if (!board) return sendJson(res, 404, { error: 'board not found' });
  const r = board.rounds.find(x => x.n === round);
  if (!r) return sendJson(res, 404, { error: 'round not found' });
  const url = boardUrl(req, id);
  const handed = r.handedFrom != null || r.reopenedAt != null;
  const outlived = startedAt !== null && r.reopenedAt != null && Date.parse(r.reopenedAt) > startedAt;
  const departed = outlived || (handed && !callers.some(s => sessionMatches(r.session, s)));
  if (r.status !== 'sent' || departed) {
    const status = departed || r.status === 'abandoned' ? 'abandoned' : 'open';
    return sendJson(res, 200, { board: board.id, thread: board.thread, title: board.title, round, status, answers: [], comments: [], delivered: false, url });
  }
  const packet = packetWithImagePaths(buildPacket(board, round, url), home);
  // A packet still on the wire with this round in it holds the round (`carrying` above):
  // it is that packet's, as it would be had the packet finished first, so this answers
  // `delivered: true` and spends nothing. Should that packet close unsent, the round is
  // owed again, to this watch's next poll or the thread's next packet.
  const hold = createHold(home);
  if (!hold.claim(id, round)) return sendJson(res, 200, { ...packet, delivered: true });
  const asked = roundAnswers(board, round).length > 0;
  const own = (board.comments || []).filter(c => (c.round ?? round) === round);
  const delivered = asked
    ? Array.isArray(board[ANSWERS_DELIVERED]) && board[ANSWERS_DELIVERED].includes(round)
    : own.length > 0 && own.every(c => c.delivered === true);
  // A board with no ledger yet adopts what it has already sent, as the next packet would;
  // a round another response is carrying is left to it.
  let rounds = null;
  if (asked) {
    const { adopting, rounds: unspent } = unspentRounds(board);
    rounds = adopting ? unspent.map(u => u.n).filter(n => hold.claim(id, n)) : [round];
  }
  spendWhenSent(res, {
    commit: () => {
      try { markDelivered(board, home, { rounds, commentNs: own.map(c => c.n) }); } finally { hold.release(); }
    },
    release: hold.release,
  });
  return sendJson(res, 200, { ...packet, delivered });
}

async function handleWait(req, res, id, url, home, sse, stream, waiting) {
  const roundParam = url.searchParams.get('round');
  const round = roundParam ? parseInt(roundParam, 10) : 1;
  const initial = readBoard(id, home);
  if (!initial) return sendJson(res, 404, { error: 'board not found' });
  if (!initial.rounds.some(r => r.n === round)) return sendJson(res, 404, { error: 'round not found' });

  let aborted = false;
  const onClose = () => { aborted = true; };
  req.on('close', onClose);
  res.on('close', onClose);

  // A round whose deadline moves (ADR 145) is waited on to its stored deadline, re-read
  // on every poll, under the wait ceiling from this call's entry (src/handoff.mjs), which
  // the shim outlives by its grace so that this side's timeout packet is the one it gets;
  // every other round keeps the fixed cap from this call's entry, which is what a shim from
  // before the moving deadline was built against.
  const moving = initial.rounds.find(r => r.n === round).movingDeadline === true;
  const result = await waitForRound(id, round, home, {
    isAborted: () => aborted,
    deadlineAt: Date.now() + (moving ? waitCeilingMs() : waitTimeoutMs()),
    followDeadline: moving,
  });
  if (result.aborted) return; // the client is gone: nothing to write, nothing to keep polling for
  if (result.gone) return sendJson(res, 404, { error: 'board not found' });
  if (result.abandoned) {
    // The conversation that owned this board declared itself over (`POST /abandon`,
    // ADR 69) while this call was still blocked on it. Answered AT ONCE and named for
    // what it is: this used to be invisible to `waitForRound`, so the caller sat on a
    // round the daemon had already closed until the wall-clock cap and was then handed
    // a `timeout` telling it the board was "still open ... reopen it" -- a full wait of
    // nothing, ending in advice that could not work.
    //
    // Nothing is written and nothing is broadcast here, unlike the timeout branch
    // below: `handleAbandon` already persisted the close, already nudged the board's
    // open tabs, and already republished the waiting count. This branch is only the
    // reply owed to a caller that happened to be blocked when it did.
    //
    // The packet still carries whatever the store holds (partial answers included),
    // exactly as the timeout branch does, and rides the same undelivered-comment path:
    // a comment left before the session walked away is owed to this packet as much as
    // to any other. `status: 'abandoned'` is additive -- PROTOCOL.md's packet statuses
    // gain one beside `submitted`/`discuss`/`timeout`, matching the third ROUND state
    // `abandonOpenRounds` (src/board.mjs) already invented. It ends this wait, not the
    // round: an abandoned round still takes a Send (ADR 114), and a hand-over can reopen
    // it (ADR 151).
    const built = buildPacketWithUndelivered(result.board, round, boardUrl(req, id), home);
    spendWhenSent(res, built);
    return sendJson(res, 200, { ...built.packet, status: 'abandoned' });
  }
  if (result.timedOut) {
    // The wall-clock cap is an explicit no-response, not an error: same `timeout`
    // status PROTOCOL.md "Packet" already defines, carrying whatever partial answers
    // the store holds.
    //
    // When a wait dies while the page is open, the page is told over SSE. This
    // IS the moment a wait dies -- the wall clock this same call has been
    // enforcing the whole time just fired -- so the board's own open tab(s)
    // are nudged to repaint right now rather than only ever noticing on their
    // own next periodic check (src/ui.mjs's refreshAwaitDisplay). No payload
    // beyond the round number: everything a
    // tab needs to decide "read-only now" is already in `board.rounds` and its
    // own clock (badge.mjs's roundIsCurrentlyAwaited, the same predicate this
    // very call enforced server-side), so the event is a wake-up nudge, not a
    // second copy of the packet. Broadcast unconditionally rather than only for
    // a round this daemon confirms was genuinely awaited: a `/wait` on a round
    // nobody is counting down is a no-op nudge on the client (nothing there
    // reads a countdown for a round that was never showing one), and gating it
    // here would mean re-deriving the same predicate a second time for no
    // observable gain.
    // Record that the wait died, durably. Correctness does not depend on this write:
    // `readBoard` (src/store.mjs) sweeps the same flag on every read, so every reader
    // is already right, and a lapsed round stays honest even when no daemon was
    // connected to notice. What this adds is disk agreeing with them -- the board
    // JSON is the archive, and it is read by things that never go through this
    // process. The sweep has therefore ALREADY run on `result.board` (that is where
    // it came from), so this persists rather than re-deriving; gating the write on
    // "did anything change" would mean it never ran at all. Ordered ahead of the
    // broadcast so a tab that refetches on the nudge cannot read a board still
    // claiming to be awaited. See closeLapsedAwaitedRounds (src/badge.mjs).
    //
    // The ceiling can end a moving round's wait with its stored deadline, moved by the
    // reviewer's activity, still ahead, and the sweep clears only a deadline that passed.
    // Nobody waits on the round past this answer, so its deadline becomes now: the sweep
    // then clears `awaited`, the page stops counting down, the waiting count drops the
    // round and a later activity report moves nothing.
    const ended = moving ? result.board.rounds.find(r => r.n === round) : null;
    if (ended && ended.awaited === true && ended.status === 'open' && ended.awaitDeadline && !roundWaitLapsed(ended)) {
      ended.awaitDeadline = new Date().toISOString();
    }
    closeLapsedAwaitedRounds(result.board);
    writeBoard(result.board, home);
    sse.broadcast(id, 'awaitExpired', { round });
    // A wait dying is a round leaving the waiting count exactly as surely as an answer is.
    broadcastWaiting(stream, waiting, result.board);
    const built = buildPacketWithUndelivered(result.board, round, boardUrl(req, id), home);
    // Committed only once the response has actually left this process (see
    // drainUndeliveredComments): if the socket died in the window between
    // waitForRound resolving and here -- the exact race `isAborted()` above cannot
    // always catch, since a close event and a timer callback land in different libuv
    // phases -- `res.end()` below either never reaches 'finish' or errors out, and
    // only the close's release runs, leaving the comment undelivered for the next
    // wait to pick up rather than losing it.
    spendWhenSent(res, built);
    return sendJson(res, 200, { ...built.packet, status: 'timeout' });
  }
  const built = buildPacketWithUndelivered(result.board, round, boardUrl(req, id), home);
  spendWhenSent(res, built);
  return sendJson(res, 200, built.packet);
}

/** POST /api/board/:id/abandon -> `{ ok, board, closed: [n…] }`: the shim declaring that
 * the conversation which owned this board is over (ADR 69, `fresh` on `ask`), so every
 * round still open on it is closed on the way out.
 *
 * SECRET-ONLY, deliberately: it is off `BOARD_COOKIE_ACTIONS` above, so the session
 * cookie does not reach it and a browser cannot close a round it is looking at. The only
 * caller is the shim that posted the board, naming the board id it holds in its own
 * memory — which is what scopes this to the declaring session and keeps two shims in one
 * project directory out of each other's way: nothing here reads `cwd`, `thread`, or any
 * other board.
 *
 * Its body is optional: `{ session?, round? }`, read below, which scope the close to one
 * session's rounds or to one reopened round. The round-closing rule is `abandonOpenRounds`
 * (src/board.mjs); a request with no body closes by it unscoped, and `req.resume()` then
 * drains the socket rather than leaving it half-read.
 *
 * Rendered before either persist, and the page written as well as the document — the same
 * ordering and the same pair `handleSubmit` below uses, for the same reason. What that
 * re-render has to carry is the opposite of what it once did: since ADR 114 an abandoned
 * round still accepts a Send, so `pages/<id>.html` keeps its live widgets (the
 * `historical` gate in `renderRoundSection`, src/render.mjs) and a reviewer abandoned
 * mid-answer reloads onto the surface they were typing into. Nor is this the board's last
 * write any more: the late Send re-renders it once more on its way through `handleSubmit`.
 *
 * `stranded.abandoned` last, after the write has landed. That single call is the whole of
 * criterion "its Banner does not fire afterwards", and it has two halves: it cancels a
 * grace still counting down, and it withdraws the banner already on screen by SIGTERMing
 * the process serving its click. Nothing re-arms it until a round waits on this board
 * again: a later post, or a hand-over reopening one closed here (ADR 151), each of which
 * asks the stranded rule itself.
 *
 * `abandoned`, not `evaluate`, and the difference is load-bearing since ADR 74 made the
 * announcement mark permanent. `evaluate` alone now cancels the pending grace and stops:
 * with nothing awaited there is nothing to announce, so it takes the early exit and never
 * reaches the banner already delivered, which would sit on screen for up to
 * `min(the round's deadline, CLICK_LIFETIME_MAX_MS)` pointing at a board where nothing is
 * awaited. It used to fall out of `mayAnnounce` retiring a record whose round had stopped
 * being awaited — which also handed the next round a fresh banner, the behaviour entry 74
 * removes. `abandoned` keeps the withdrawal and drops the re-announcement.
 *
 * Deliberately NOT `stranded.answered`: nobody answered anything, and that path is scoped
 * to one round number where this is about every open round at once. */
async function handleAbandon(req, res, id, home, sse, stranded, stream, waiting, sessions) {
  // A body naming `session` closes only that session's rounds (ADR 150): a mission's board
  // is shared. No body closes every open round, as a shim from before it asks, but on a
  // mission's board only the rounds no session posted (`abandonOpenRounds`). A session
  // naming no `round` closes the rounds it asked, and spares one a hand-over reopened under
  // it (ADR 151). Naming `round` closes that one round, for good, when a hand-over reopened
  // it under this session: the way a session closes such a round it does not want. A `round`
  // with no session is a 400.
  let session = null;
  let only = null;
  if (Number(req.headers['content-length']) > 0 || req.headers['transfer-encoding']) {
    let body;
    try {
      body = await readJsonBody(req);
    } catch (err) {
      return sendJson(res, err.status || 400, { error: err.status ? err.message : 'invalid JSON body' });
    }
    if (body && typeof body === 'object' && body.session != null) {
      try {
        session = validateSessionRef(body.session);
      } catch (err) {
        return sendJson(res, 400, { error: err.message });
      }
      // The id the watcher's list holds for that process, so a resumed session closes the
      // rounds it posted before its resume.
      session = { ...session, id: sessions ? sessions.matchId(session.pid, session.procStart) : null };
    }
    if (body && typeof body === 'object' && body.round != null) {
      if (!Number.isInteger(body.round) || body.round < 1) return sendJson(res, 400, { error: 'round must be a positive integer' });
      only = body.round;
    }
  } else {
    req.resume();
  }
  if (only !== null && !session) return sendJson(res, 400, { error: 'round needs the session that closes it' });
  const closed = closeRounds(id, { session, only, keepReopened: session !== null && only === null }, home, sse, stranded, stream, waiting);
  if (closed === null) return sendJson(res, 404, { error: 'board not found' });
  return sendJson(res, 200, { ok: true, board: id, closed });
}

/** Close the open rounds of board `id` (`abandonOpenRounds`, scoped by `opts`), persist,
 * and tell its tabs and the waiting count. Null when the board is gone. */
function closeRounds(id, opts, home, sse, stranded, stream, waiting) {
  const board = readBoard(id, home);
  if (!board) return null;
  const closed = abandonOpenRounds(board, opts);
  if (closed.length) {
    const html = renderBoardPage(board);
    writeBoard(board, home);
    writePage(board.id, html, home);
    // The same nudge `handleWait`'s timeout branch sends, and the same event: from a
    // still-open tab's point of view this IS its round's wait ending. No payload beyond
    // the round number, for the reason given there.
    for (const n of closed) sse.broadcast(id, 'awaitExpired', { round: n });
    // Every closed round here was open, and an open round can be an awaited one -- the
    // same reasoning `broadcastWaiting`'s other call sites carry.
    broadcastWaiting(stream, waiting, board);
  }
  // A scoped close that leaves another session's round open leaves its announcement too.
  if (!(board.rounds || []).some(r => r.status === 'open')) stranded.abandoned(id);
  return closed;
}

/** The one way a board runs out of rounds to answer, and the sentence the 409 says so
 * with. There used to be a second (`abandonOpenRounds`, src/board.mjs) and a `closedVerb`
 * helper to tell the two apart, because a reviewer whose board was abandoned out from
 * under them was told it "has already been submitted", a claim that someone answered it.
 * ADR 114 removed the case rather than the confusion: an abandoned round is still
 * submittable, so `applySubmit` marking a round `sent` is now the only thing that can put
 * a board past answering, and every 409 below really is about a round somebody sent. */
const ALREADY_SUBMITTED = 'already been submitted';

async function handleSubmit(req, res, id, home, sse, stranded, stream, waiting, { body: relayBody, relayed } = {}) {
  let body = relayBody;
  if (!body) {
    try {
      body = await readJsonBody(req, MAX_SUBMIT_BYTES);
    } catch (err) {
      return sendJson(res, err.status || 400, { error: err.status ? err.message : 'invalid JSON body' });
    }
  }
  const board = readBoard(id, home);
  if (!board) return sendJson(res, 404, { error: 'board not found' });
  // A round is answered exactly once, and the submitter must name which round it is
  // answering. The board is the durable record of what was decided, so a submit naming a
  // round that has already been sent is refused with 409 and changes nothing — which
  // is also what makes a client retry safe, rather than duplicating every comment (and
  // its pin number, PROTOCOL.md "Identifiers") and re-applying every answer. A stale
  // client is the normal case, not an attack: a laptop waking from sleep with no SSE
  // replay, a second tab, or a plain double-click on Send.
  //
  // "Not sent", not "still open", and ADR 114 is the whole of the difference: a round
  // nobody has answered takes a Send however its wait ended. A Lapsed round (still
  // `open`, ADR 50) always did; an ABANDONED one -- the conversation that owned the board
  // declared a boundary and walked away, `abandonOpenRounds` in src/board.mjs -- was
  // refused here, so a reviewer already mid-answer met a 409 with nowhere to put what
  // they had typed and no draft saving to fall back on (nine answers lost, 2026-09-09).
  // Nothing else about the transition changes: `applySubmit` marks the round `sent` from
  // whichever state it was in, and its answers are owed to the thread's next packet
  // (`drainUndeliveredAnswers` above) or collected by `read` (ADR 115) -- which is how an
  // abandoned board's answers reach anyone while no thread waits on it. A round a
  // hand-over reopens (ADR 151) is waited on again, by the session it was handed to.
  //
  // The check is PER-ROUND -- does `claimed` name a round that has not been sent -- and
  // not "is it the single most-recent unsent round", because a board can hold more
  // than one unsent round at once and more than one of them can be genuinely awaited: an
  // artifact round (never sendable, ADR.md entry 35, unless itself awaited per ADR.md
  // entry 45) and the question round posted after it (see handlePostBoard's amend rule
  // above). Gating on the latest instead stops an awaited page round being submittable
  // the moment a second round opens beside it, and the shim's wait then hangs to the
  // wall clock. `unsentN` (the latest unsent round, or null) is kept only for the two
  // places that still need a single number to report: the already-submitted
  // short-circuit below, and the 409 body's resync hint when `claimed` names something
  // else.
  const unsentRounds = board.rounds.filter(r => r.status !== 'sent');
  const unsentRound = unsentRounds.length ? unsentRounds[unsentRounds.length - 1] : null;
  const unsentN = unsentRound ? unsentRound.n : null;
  const claimed = body.round;
  if (!Number.isInteger(claimed)) {
    // "No round named" on a board with no open round is not a malformed request, it is
    // the already-submitted case — and it is the exact body the page sends when its Send
    // button is pressed on a finished board, because openRoundNumber() returns null
    // there. Answering 400 sent the client down its generic error path (it special-cases
    // only 409), which showed `submit failed: 400` and re-enabled the buttons for an
    // identical retry, forever. 409 is both truer and handled.
    if (unsentN === null) {
      return sendJson(res, 409, { error: `this board has ${ALREADY_SUBMITTED}`, board: board.id, round: null });
    }
    return sendJson(res, 400, { error: 'submit requires an integer "round" naming the round being answered', board: board.id, round: unsentN });
  }
  const claimedRound = unsentRounds.find(r => r.n === claimed);
  if (!claimedRound) {
    return sendJson(res, 409, {
      error: unsentN === null
        ? `round ${claimed} cannot be answered: this board has ${ALREADY_SUBMITTED}`
        : `round ${claimed} cannot be answered — reload the board to see what has changed`,
      board: board.id,
      round: unsentN,
    });
  }
  const round = claimed;
  let files;
  try {
    // Pasted images are checked and named before anything is applied, so a refused one
    // changes nothing; their bytes are written below, before the board that names them.
    const decoded = decodeSubmitImages(body);
    files = decoded.files;
    applySubmit(board, { action: body.action, answers: decoded.answers, comments: decoded.comments, relayed }, round);
  } catch (err) {
    // Same shape as handlePostBoard's guard above, and for the same reason: applySubmit
    // now runs answers through byValueText, which throws a plain Error carrying no
    // `.status`. Without this the router's top-level catch would default it to 500, so an
    // over-cap note -- a reviewer typing too much, not an attack -- would read as a daemon
    // fault instead of a rejected request.
    return sendJson(res, 400, { error: String(err.message || err) });
  }
  // Rendered BEFORE either persist call below -- see handlePostBoard's identical
  // ordering, and its comment, for the reasoning.
  const pageHtml = renderBoardPage(board);
  // Only the images an answer or comment the board kept names: one on an answer the
  // submit could not merge (a question of another round) is dropped with it.
  const kept = boardImageNames(board);
  writeBoardImages(board.id, [...files].filter(([name]) => kept.has(name)), home);
  writeBoard(board, home);
  writePage(board.id, pageHtml, home);
  // A round answered Fire records it on the board's mission here (ADR 125), by a Send or a
  // relay alike. Guarded like the post's
  // `linkBoard`: the round is already sent and written, so a failed mission write is
  // warned and the submit goes on. `broadcastWaiting` below publishes `missions` for it.
  try {
    recordFire(board, round, { home });
  } catch (err) {
    console.error(`claude-board: the Fire on board ${board.id} round ${round} was not recorded on mission ${board.mission}: ${(err && err.message) || err}`);
  }
  // Every connected client -- including the one that just submitted, which is
  // subscribed to its own board like any other -- turns this round sent (and
  // read-only, if it is the page that client is showing -- ADR.md entry 42) on
  // the same signal, so a second tab never has to reload to see
  // it. `html` is the round re-rendered from the now-authoritative board (the
  // actual answers/notes/choices that were sent), not a hint to disable whatever
  // happened to already be on screen in some OTHER tab -- a second tab's own
  // unsent, unrelated selections were never what got sent, and freezing them into
  // the sent round as if they were would show every reviewer a different,
  // wrong "what was answered". A round that just became sent carries no more
  // in-progress state worth preserving, so replacing its markup outright here is
  // correct, not merely convenient. Its stages are the exception, and carry no state
  // of the reviewer's answer: a Send changes no block, so each goes out held and every
  // tab keeps the frame it has (buildSubmittedPushPayload).
  //
  // The held payload is built once and shared with the answer below, which a page that
  // sends `stages: 'held'` closes its round from, whatever its stream's state.
  let heldPush = null;
  const pushFor = fillsHeld => (fillsHeld
    ? (heldPush ??= buildSubmittedPushPayload(board, round))
    : buildSubmittedPushPayload(board, round, { wholeStages: true }));
  sse.broadcast(id, 'submitted', pushFor);
  // Answered is the other way off the waiting list -- an open round this same call just
  // closed, mirroring `handleWait`'s timeout branch and `handleAbandon` above.
  broadcastWaiting(stream, waiting, board);
  // Criterion 15: the daemon owns the click-serving process and terminates it "once the
  // reviewer returns to the board OR the round is answered". This is the second half --
  // a banner still on screen pointing at a round that has just been answered has nothing
  // left to open, and killing it withdraws it. `round` is passed because the banner is
  // about ONE round and this board may have another awaited beside it; answering that
  // other one must leave the banner alone. The `evaluate` after decides the rest:
  // whoever answered is normally looking at the board, so this usually resolves to a
  // return. A submit carrying the local secret rather than a browser session does not --
  // there is no Watcher to be attended -- and there the record is retired instead, by
  // `mayAnnounce`, once the round it named stops being awaited.
  stranded.answered(id, round);
  stranded.evaluate(id, strandedTarget(req, id));
  // The tab that sent learns of its own Send here as well as from its stream's push, which
  // a browser whose stream worker ended never delivers (ADR 144). Only the page asks for
  // it: a relay's answer reaches an agent whole, and a copy of the board would only bloat
  // it. The round is sent and stored by now, so a payload that fails to build is left
  // out and the Send still answers 200.
  let submitted = null;
  if (!relayed && body.stages === 'held') {
    try {
      submitted = pushFor(true);
    } catch (err) {
      console.error(`claude-board: could not build the submitted answer for board ${id} round ${round}: ${(err && err.message) || err}`);
    }
  }
  return sendJson(res, 200, submitted ? { ok: true, board: board.id, round, submitted } : { ok: true, board: board.id, round });
}

/** The relayed words' cap, in UTF-8 bytes: a PM's yes and the sentence around it, never a
 * document. */
const MAX_RELAY_WORDS_BYTES = 1024;

/** POST /api/board/:id/relay { round, answers, words }: the Master Chief answering a round
 * on the PM's typed words. SECRET-ONLY: `relay` is on no cookie list, so a browser cannot
 * forge one; a browser answers through `submit`.
 *
 * It is a submit, through `handleSubmit` itself, so the round is sent, written, pushed to
 * its tabs and wakes a waiting `ask` exactly as a Send does, and the round carries
 * `relayed: { words, at }` into every packet and read of it. Stricter than a Send in one
 * way: an abandoned round is refused too. Its conversation walked away, so nobody is
 * waiting on the yes, and a successor reading the board later must not find an approval
 * meant for a session that is gone. */
async function handleRelay(req, res, id, home, sse, stranded, stream, waiting) {
  let body;
  try {
    body = await readJsonBody(req);
  } catch (err) {
    return sendJson(res, err.status || 400, { error: err.status ? err.message : 'invalid JSON body' });
  }
  if (!body || typeof body !== 'object' || Array.isArray(body)) return sendJson(res, 400, { error: 'relay requires a JSON object body' });
  const words = typeof body.words === 'string' ? body.words.trim() : '';
  if (!words) return sendJson(res, 400, { error: 'relay requires "words": the PM\'s own words, as typed' });
  if (Buffer.byteLength(words) > MAX_RELAY_WORDS_BYTES) {
    return sendJson(res, 400, { error: `relay "words" is ${Buffer.byteLength(words)} bytes, over the ${MAX_RELAY_WORDS_BYTES}-byte cap` });
  }
  if (!Number.isInteger(body.round)) return sendJson(res, 400, { error: 'relay requires an integer "round" naming the round being answered' });
  if (body.answers !== undefined && !Array.isArray(body.answers)) return sendJson(res, 400, { error: 'relay "answers" must be an array' });
  const board = readBoard(id, home);
  if (!board) return sendJson(res, 404, { error: 'board not found' });
  const target = board.rounds.find(r => r.n === body.round);
  if (target && target.status === 'abandoned') {
    return sendJson(res, 409, { error: `round ${body.round} cannot be relayed: it was abandoned, so no session is waiting on it`, board: board.id, round: body.round });
  }
  return handleSubmit(req, res, id, home, sse, stranded, stream, waiting, {
    body: { answers: body.answers ?? [], round: body.round },
    relayed: { words },
  });
}

/** POST /api/board/:id/attended: the open board tab reporting whether it is Attended
 * (CONTEXT.md "Watcher", "Attended") -- visible and focused, right now. Body:
 * `{ watcher, attended }`, where `watcher` is the id the SSE stream handed this same
 * tab in its own `watcher` event (see `handleEvents`, below) and `attended` is a
 * plain boolean. Cookie-authenticated exactly like `submit` -- `attended` joins
 * `BOARD_COOKIE_ACTIONS` above -- because a browser holding that cookie is the only
 * party that can honestly answer this question, and it is the security-relevant part of
 * this route: off every list it would 403 every report a real tab sends, and ungated it
 * would accept a forged report from any local process and silence a board's Stranded
 * banner until the next restart (SECURITY.md "What the cookie may write").
 *
 * What it STORES is a fact about a live SSE connection (`sse.setAttended`, in
 * `createSseHub` above) and nothing about the board -- but it is not free of durable
 * consequence: the stranded rule reads that fact on the line below, and a report that
 * ends an absence retires the record standing on the board, one `readBoard` and one
 * `writeBoard` over a document that can be large for a page board. That cost is paid
 * only when the reviewer actually comes back to a board that had been announced; the
 * ordinary report writes nothing.
 *
 * An unknown board id and an unknown `watcher` id are both a silent no-op rather than a
 * 404 -- see `setAttended` for why a report cannot always know it lost that race -- and
 * an unknown `watcher` stops there, before the rule is consulted at all. */
async function handleAttended(req, res, id, sse, stranded) {
  let body;
  try {
    body = await readJsonBody(req);
  } catch (err) {
    return sendJson(res, err.status || 400, { error: err.status ? err.message : 'invalid JSON body' });
  }
  if (typeof body.watcher !== 'string' || !body.watcher) {
    return sendJson(res, 400, { error: 'attended requires a string "watcher" naming the SSE connection it updates' });
  }
  if (typeof body.attended !== 'boolean') {
    return sendJson(res, 400, { error: 'attended requires a boolean "attended"' });
  }
  // Optional, and a 400 only when present and malformed: a page that predates the
  // ordering sends none and is applied as it always was (see `setAttended`).
  if (body.seq !== undefined && !(Number.isInteger(body.seq) && body.seq >= 0)) {
    return sendJson(res, 400, { error: 'attended\'s optional "seq" must be a non-negative integer' });
  }
  // How long ago this TAB last had focus, so the look-away window survives a reconnect
  // (ADR.md entry 73; see `setAttended`). Optional and validated the same way `seq` is: a
  // page that predates it sends none and the Watcher keeps only what the daemon observed
  // itself.
  if (body.sinceFocusMs !== undefined && !(Number.isInteger(body.sinceFocusMs) && body.sinceFocusMs >= 0)) {
    return sendJson(res, 400, { error: 'attended\'s optional "sinceFocusMs" must be a non-negative integer' });
  }
  // The return value is the point: `setAttended` is what knows whether this report names
  // a Watcher this board actually has AND whether it is newer than the one already
  // applied. A report that names none, or that lost a race to a later edge, changed
  // nothing -- so there is nothing to re-decide. Acting on it anyway would let any caller
  // holding a credential drive the stranded rule with a made-up id -- reaching a durable
  // write, and steering the click target with this request's socket -- on a route whose
  // whole answer is otherwise a silent no-op. Still a 200: see `setAttended` for why a tab
  // cannot know it lost that race.
  if (!sse.setAttended(id, body.watcher, body.attended, body.seq ?? null, body.sinceFocusMs ?? null)) return sendJson(res, 200, { ok: true });
  // The one report that changes whether this board is Attended is also the one event
  // that can strand a round without a round having landed or a tab having closed:
  // switching away from a board with something awaited on it (criterion 3), and coming
  // back to one already announced (criterion 6). Both are this line.
  stranded.evaluate(id, strandedTarget(req, id));
  return sendJson(res, 200, { ok: true });
}

/** The least a restart moves a moving round's deadline by (ADR 145): a minute, or a
 * fortieth of the wait when the wait is under 40 minutes, as the checks' short waits are.
 * The page's countdown reads in whole minutes, so a smaller move is one nobody sees, and
 * every move rewrites the board and its page: while the reviewer types, the page reports
 * every few seconds, and this is what keeps those reports from each costing a render. */
const DEADLINE_MOVE_MIN_MS = 60_000;

function deadlineMoveMinMs() {
  return Math.min(DEADLINE_MOVE_MIN_MS, waitTimeoutMs() / 40);
}

/** Restarts `round`'s wait from `now` (ADR 145): its `awaitDeadline` becomes `now` plus
 * the wait, the wait a fresh post would get, when the round's deadline may move at all
 * (`roundDeadlineMoves`, src/badge.mjs) and this moves it by `deadlineMoveMinMs()` or
 * more. Three things restart it: an activity report, an amend of the round, and a retry
 * answered from what its `requestId` already did, the last two being the session asking
 * again. Answers whether it moved; mutates `round`, and the caller persists. */
function restartMovingWait(round, now) {
  if (!roundDeadlineMoves(round, now)) return false;
  const next = now + waitTimeoutMs();
  if (next - Date.parse(round.awaitDeadline) < deadlineMoveMinMs()) return false;
  round.awaitDeadline = new Date(next).toISOString();
  return true;
}

/** Persists and publishes a deadline `restartMovingWait` moved, for a request that writes
 * nothing else: the board and its page together (`pages/<id>.html` stays a full render of
 * the stored board, ADR 164), the `deadline` event to every tab of the board and
 * every index stream, and the stranded rule re-asked, whose banner reads the stored
 * deadline when it is raised (src/stranded.mjs). An amend's move rides the amend's own
 * write and round push instead. */
function publishDeadlineMove(req, board, round, home, sse, stranded, stream) {
  // Rendered before either persist, as every other write here is.
  const html = renderBoardPage(board);
  writeBoard(board, home);
  writePage(board.id, html, home);
  broadcastDeadline(board, round, sse, stream);
  stranded.evaluate(board.id, strandedTarget(req, board.id));
}

/** The `deadline` event for `round`'s stored deadline: to every tab of `board`, and to
 * every index stream, which list every board, so theirs names which one moved. `reopened`
 * marks, for the board's tabs, a round a hand-over reopened (ADR 151): a tab re-reads the
 * board on it, since the round's status moved too. */
function broadcastDeadline(board, round, sse, stream, { reopened = false } = {}) {
  const moveEvent = { round: round.n, awaitDeadline: round.awaitDeadline };
  sse.broadcast(board.id, 'deadline', reopened ? { ...moveEvent, reopened: true } : moveEvent);
  stream.broadcast('deadline', { board: board.id, ...moveEvent });
}

/** POST /api/board/:id/activity { round } -> `{ round, awaitDeadline, moved }` (ADR 145): the
 * page reporting that the reviewer did something on `round` -- picked an answer, typed a
 * note, saved a comment -- so the wait on it restarts. Cookie-authenticated like `submit`
 * (`activity` is on `BOARD_COOKIE_ACTIONS`), because the page is the one caller, and it
 * reaches less than `submit` does: it moves a clock, and a forged report keeps a session
 * waiting longer, never answers it.
 *
 * `moved` when `restartMovingWait` moved the deadline: the round is open, still awaited,
 * minted for a poster that follows its stored deadline and not yet lapsed, and the report
 * moves it by `deadlineMoveMinMs()` or more. A round from a shim that waits on a clock of
 * its own cannot be moved, since that shim would give up at its own cap whatever the board
 * said; a report never brings a lapsed round back (a hand-over alone does, ADR 151). A
 * report that gains less, the commonest one while
 * the reviewer types, answers `moved: false` and writes nothing.
 *
 * One accepted report per round every `activityMinMs()` (src/activity.mjs, the value the
 * page's script carries): a 429 with `retryAfterMs` in between, decided before the board
 * is read, so a page that reports on every keystroke costs a map lookup rather than a
 * parse. A report that moves nothing still counts.
 *
 * A move is published by `publishDeadlineMove`. `updatedAt` is left alone: a moved clock
 * is not new content. */
async function handleActivity(req, res, id, home, sse, stranded, stream, waiting, reports) {
  let body;
  try {
    body = await readJsonBody(req);
  } catch (err) {
    return sendJson(res, err.status || 400, { error: err.status ? err.message : 'invalid JSON body' });
  }
  const round = body && typeof body === 'object' ? body.round : undefined;
  if (!Number.isInteger(round) || round < 1) {
    return sendJson(res, 400, { error: 'activity requires an integer "round" naming the round the reviewer acted on' });
  }
  const key = `${id}\n${round}`;
  const now = Date.now();
  const minMs = activityMinMs();
  const last = reports.get(key);
  if (last !== undefined && now - last < minMs) {
    return sendJson(res, 429, { error: `one activity report per round every ${minMs}ms`, retryAfterMs: minMs - (now - last) });
  }
  const board = readBoard(id, home);
  if (!board) return sendJson(res, 404, { error: 'board not found' });
  const r = board.rounds.find(x => x.n === round);
  if (!r) return sendJson(res, 400, { error: `round ${round} is not on this board`, board: board.id });
  // Kept small: an entry past the interval decides nothing, so it goes once the map grows.
  if (reports.size >= 256) {
    for (const [k, at] of reports) if (now - at >= minMs) reports.delete(k);
  }
  reports.set(key, now);
  const moved = restartMovingWait(r, now);
  if (moved) publishDeadlineMove(req, board, r, home, sse, stranded, stream);
  return sendJson(res, 200, { round, awaitDeadline: r.awaitDeadline ?? null, moved });
}

/** Keeps a stream alive, and ends one the gates would no longer open, since they run once,
 * when it opens: its away name is gone, or the credential it came with does not hold under
 * the secret as it stands now. A secret that cannot be read, or is empty, ends a stream at
 * its second beat and not its first: a file replaced in place is empty for a moment. */
function startHeartbeat(req, res, currentSecret) {
  let secretMissing = false;
  const heartbeat = setInterval(() => {
    const secret = currentSecret();
    const firstMiss = !secret && !secretMissing;
    secretMissing = !secret;
    const awayGone = req.boardOrigin.away && !isAwayHost(req.headers.host, readAway().host);
    if (awayGone || (!firstMiss && !isAuthorizedRead(req, secret))) {
      res.end();
      return;
    }
    try { res.write(': heartbeat\n\n'); } catch { /* connection is gone; the stream's cleanup handles it */ }
  }, sseHeartbeatMs());
  heartbeat.unref?.();
  return heartbeat;
}

/** GET /api/board/:id/events: subscribe this connection to round pushes and submit
 * notifications for `id`. Never resolves on its own -- the response stays open
 * until the client disconnects, or a heartbeat ends it (`startHeartbeat`) -- so unlike the
 * other handlers this is not awaited by the caller. Heartbeat comment lines keep it alive
 * through idle timers and proxies (see DEFAULT_SSE_HEARTBEAT_MS); `req`/`res` close/error
 * tear the subscription and the interval down so a disconnected client is never broadcast
 * to. See PROTOCOL.md "SSE events".
 *
 * `?stages=held` is the page script declaring it fills a held stage frame (src/ui.mjs,
 * ADR 122), so its pushes hold each stage the tab already holds. A stream that declares
 * nothing is a tab opened before that script, still running it, and its pushes carry
 * every stage whole (buildRoundPushPayload's `wholeStages`): a held frame would leave
 * its stage blank until a reload.
 *
 * The daemon-wide `stream`'s `BOARD_TAB_DAEMON_EVENTS` ride along, as the browser's shared
 * worker hands them to a board tab, so a tab on a stream of its own hears them too. */
function handleEvents(req, res, id, home, sse, stranded, url, currentSecret, stream) {
  const board = readBoard(id, home);
  if (!board) return sendJson(res, 404, { error: 'board not found' });
  // Captured while the socket is unambiguously alive, because the cleanup below runs
  // after it has gone: a banner raised fifteen seconds after the last tab closed still
  // has to be able to name the board it is about, and `req.socket.localPort` is not
  // something to be reading off a destroyed socket.
  const target = strandedTarget(req, id);

  res.writeHead(200, {
    'content-type': 'text/event-stream; charset=utf-8',
    'cache-control': 'no-cache, no-transform',
    'connection': 'keep-alive',
  });
  res.write(': connected\n\n');
  const watcherId = sse.subscribe(id, res, { fillsHeld: url.searchParams.get('stages') === 'held' });
  // Handed to the client as a real event, not a comment, because the page has to
  // read it as data: it is what an `attended` report (below) names to say which
  // Watcher it is updating. Sent before anything else so a report the page fires
  // off its very first visibilitychange/focus handler still has an id to carry.
  // `version` is the board's as this Watcher joins, read in the same turn it
  // subscribed: the page reads the board only when its own copy hashes otherwise.
  res.write(`event: watcher\ndata: ${JSON.stringify({ id: watcherId, version: boardVersionOf(board) })}\n\n`);
  const daemonSub = stream.subscribe(res, (eventName, json) => {
    if (BOARD_TAB_DAEMON_EVENTS.includes(eventName)) res.write(`event: ${eventName}\ndata: ${json}\n\n`);
  });
  // A tab arriving holds any banner back at once, which is what makes "a tab that drops
  // and reconnects inside the grace window raises no banner" and "restarting the daemon
  // under an open board is silent" (criterion 4) true without a reconnect ever being a
  // case anything has to recognise. It does NOT end an absence: this Watcher is
  // Attended-unknown until it reports (see `subscribe`), and it is the report a moment
  // later -- `handleAttended`, below -- that decides whether the reviewer is actually
  // here or whether this is a buried tab that merely found its socket again.
  stranded.evaluate(id, target);

  const heartbeat = startHeartbeat(req, res, currentSecret);

  const cleanup = () => {
    clearInterval(heartbeat);
    sse.unsubscribe(id, watcherId);
    stream.unsubscribe(daemonSub);
    // The disconnect hook: this Watcher is gone, so ask again whether anything is still
    // looking at this board. The last tab on a board with a round still awaited is
    // criterion 2, and the grace is what keeps a mere reconnect from being one. Fires on
    // req close, res close and res error alike, which is fine: a grace already counting
    // down is left alone rather than re-armed, so calling this three times costs nothing.
    stranded.evaluate(id, target);
  };
  req.on('close', cleanup);
  res.on('close', cleanup);
  res.on('error', cleanup);
}

/** `GET /api/events`: the daemon-wide stream (`createStreamHub` above), for a subscriber
 * with no single board to open one under: bin/menubar.m, which has no board id at all, and
 * the index page (ADR.md entry 87), which lists every board rather than holding one.
 * Shaped exactly like `handleEvents` above (the same `: connected` line, the same
 * heartbeat, the same close/error cleanup) because a caller that already knows how to hold
 * a `text/event-stream` connection open needs no second set of rules to learn. No
 * `watcher` event, unlike the board stream: nothing here is per-Watcher, so there is no id
 * for a later request to name. Never resolves on its own -- the response stays open until
 * the client disconnects, or a heartbeat ends it. */
function handleStream(req, res, stream, currentSecret) {
  res.writeHead(200, {
    'content-type': 'text/event-stream; charset=utf-8',
    'cache-control': 'no-cache, no-transform',
    'connection': 'keep-alive',
  });
  res.write(': connected\n\n');
  const subId = stream.subscribe(res);

  const heartbeat = startHeartbeat(req, res, currentSecret);

  const cleanup = () => {
    clearInterval(heartbeat);
    stream.unsubscribe(subId);
  };
  req.on('close', cleanup);
  res.on('close', cleanup);
  res.on('error', cleanup);
}

/** `GET /api/stream`: a browser's shared stream (ADR 144, src/browser-stream.mjs), held by
 * its worker (src/stream-worker.mjs) for every tab of that browser. Its first frame names
 * it; the worker then registers each board tab (`handleStreamWrite`). Kept alive and torn
 * down exactly as `handleEvents` is, and its close drops every Watcher it carried. */
function handleBrowserStream(req, res, browserStreams, currentSecret) {
  res.writeHead(200, {
    'content-type': 'text/event-stream; charset=utf-8',
    'cache-control': 'no-cache, no-transform',
    'connection': 'keep-alive',
  });
  res.write(': connected\n\n');
  const id = browserStreams.open(res);
  const heartbeat = startHeartbeat(req, res, currentSecret);
  const cleanup = () => {
    clearInterval(heartbeat);
    browserStreams.close(id);
  };
  req.on('close', cleanup);
  res.on('close', cleanup);
  res.on('error', cleanup);
}

/** The worker's script, under a policy of its own: a worker takes its CSP from its own
 * response, and it needs nothing past same-origin connections. */
function handleStreamWorker(res) {
  res.writeHead(200, {
    'content-type': 'text/javascript; charset=utf-8',
    'cache-control': 'no-cache',
    'content-security-policy': "default-src 'none'; connect-src 'self'",
  });
  res.end(STREAM_WORKER_SOURCE);
}

const STREAM_TAB_RE = /^[A-Za-z0-9_-]{1,64}$/;

/** `POST /api/stream/:id/watch` `{ tab, board, held }` answers `{ watcher, version }`,
 * `version` the board's (boardVersionOf), which the tab's catch-up compares; `unwatch`
 * `{ watcher }` answers `{ ok }`; `beat` `{ watchers }` answers `{ unknown }`, the named
 * Watchers this stream no longer holds. A stream this daemon does not hold is a 404, which
 * the worker meets only across a reconnect, whose new stream registers its tabs again. */
async function handleStreamWrite(req, res, streamId, action, home, browserStreams) {
  if (!STREAM_COOKIE_ACTIONS.has(action)) return sendJson(res, 404, { error: 'not found' });
  let body;
  try {
    body = await readJsonBody(req);
  } catch (err) {
    return sendJson(res, err.status || 400, { error: err.status ? err.message : 'invalid JSON body' });
  }
  if (action === 'watch') {
    if (typeof body.tab !== 'string' || !STREAM_TAB_RE.test(body.tab)) return sendJson(res, 400, { error: 'watch requires a "tab" of 1 to 64 letters, digits, - or _' });
    if (typeof body.board !== 'string' || !body.board) return sendJson(res, 400, { error: 'watch requires a string "board"' });
    const board = readBoard(body.board, home);
    if (!board) return sendJson(res, 404, { error: 'board not found' });
    // Read in the same turn as the Watcher subscribes, so a write after it is pushed to
    // the tab and one before it is in this version.
    const version = boardVersionOf(board);
    const watcher = browserStreams.watch(streamId, {
      boardId: body.board, tab: body.tab, fillsHeld: body.held === true, target: strandedTarget(req, body.board), version,
    });
    if (!watcher) return sendJson(res, 404, { error: 'stream not found' });
    return sendJson(res, 200, { watcher, version });
  }
  if (action === 'unwatch') {
    if (typeof body.watcher !== 'string' || !body.watcher) return sendJson(res, 400, { error: 'unwatch requires a string "watcher"' });
    return sendJson(res, 200, { ok: browserStreams.unwatch(streamId, body.watcher) });
  }
  if (!Array.isArray(body.watchers) || !body.watchers.every(w => typeof w === 'string')) {
    return sendJson(res, 400, { error: 'beat requires "watchers", an array of strings' });
  }
  const unknown = browserStreams.beat(streamId, body.watchers);
  if (!unknown) return sendJson(res, 404, { error: 'stream not found' });
  return sendJson(res, 200, { unknown });
}

// The one in-flight preview child, module scope rather than per-request: there is one
// daemon and one reader, and "a rapid series of changes never overlaps
// into a chorus" means the SECOND picker change must kill the FIRST preview, which is
// only possible if both requests can see the same handle. No per-session or per-socket
// keying -- a preview belongs to the one settings popover open at a time, the same way
// the pomodoro clock itself is one global timer and not one per request (ADR.md entry 8).
let previewChild = null;

/** Play one cue file directly with `afplay`, outside Notification Center entirely — the
 * one path ADR.md entry 20 calls out as deliberately unfiltered, because auditioning a
 * cue from a picker must not raise a banner. Kills whatever is still playing FIRST,
 * so a rapid series of picker changes each cut the previous one off rather than layering
 * into a chorus -- the kill happens even when `cue` turns out to be `None`
 * or invalid, so selecting None while something is still playing silences it too.
 *
 * Async only and every failure swallowed, never thrown -- the same discipline
 * src/notify.mjs's own header lays out, and for the identical reason: a reader's PATH,
 * a missing afplay, or a already-exited child must never be a way to fail the HTTP
 * response this rides in on or to take anything else down. */
function playPreview(cue) {
  if (previewChild) {
    try { previewChild.kill(); } catch { /* already exited: nothing to kill */ }
    previewChild = null;
  }
  const filePath = cuePath(cue); // null for NO_CUE and for anything isCue() refuses
  if (!filePath) return;
  try {
    const child = execFile('afplay', [filePath], () => {
      // Only clear the slot if it is still THIS child -- a later preview may already
      // have replaced it (killed it, even), and that call's own callback is what owns
      // clearing the slot for what it started.
      if (previewChild === child) previewChild = null;
    });
    previewChild = child;
  } catch {
    // afplay missing from PATH, or some other spawn-time failure: never audible,
    // never thrown. See this function's own header.
  }
}

/** `GET /api/waiting` -- every round in the store still waiting for an answer, as JSON.
 *
 * It exists because the thread index is HTML and nothing else answers this question: the
 * status item (ADR.md entry 72) is a native client with no DOM to scrape, and the only
 * other surface that knows which boards owe the reviewer a trip is a rendered page.
 *
 * Gated like every other read -- deliberately NOT on `isOpenRoute`'s list. What it hands
 * back is a board's title and its project folder for every live thread in the store,
 * which is precisely the "questions and answers of every board" the read gate was added
 * to stop a local process from harvesting; there is no bootstrap reason for an exception
 * here the way there is for `/api/health` and `/auth/:token`.
 *
 * The whole list, with a `total`, never a truncated one. The popover's "at most five,
 * then an overflow row" is a rule about a popover's maximum height, so it belongs to
 * whoever is drawing the popover -- a cap applied here would silently be the cap for
 * every future client, and a client that wanted to say "and 7 more" would then have no
 * number to say it with.
 *
 * `now` is the server's own clock, for the same reason `sendPomodoro` below sends it: a
 * client's wall clock is not the daemon's, and one that computes an offset once from a
 * response it already had to make can then reason about every deadline the daemon mints
 * without ever trusting its own `Date.now()`. */
function handleWaiting(req, res, waiting, look) {
  const rows = waiting.rows(look.boards);
  return sendJson(res, 200, {
    // The status item's mission counts (ADR 72's client draws them) and the home bar's two. A
    // missions read that fails drops them and keeps the waiting list.
    ...missionCounts(look),
    ...barCounts(look, rows),
    // The `url` is the one field built per request rather than cached with the row:
    // it comes off the `Host` this request arrived with (see `boardUrl`), which is
    // right for a URL handed straight back to the caller that sent it -- and wrong to
    // freeze into a cache two different callers share.
    waiting: rows.map(r => ({ boardId: r.boardId, thread: r.thread, title: r.title, round: r.round, url: boardUrl(req, r.boardId) })),
    total: rows.length,
    now: Date.now(),
  });
}

/** The home views' bar counts (src/topbar.mjs): `{ onYou, active }`, what is on the PM and the
 * missions an agent works on now, or null when the missions cannot be read. */
function barCounts(missions, rows) {
  try {
    const overview = missions.overview();
    return { onYou: onPm(overview, rows).length, active: activeCount(overview) };
  } catch {
    return null;
  }
}

/** What `GET /` draws when the missions cannot be read: no missions, every count zero. */
function emptyMissionsOverview() {
  return {
    missions: [],
    tabs: [],
    counts: { needsYou: 0, working: 0, waiting: 0, stalled: 0, released: 0, queued: 0, parked: 0 },
    live: { working: 0, alive: 0 },
    now: new Date().toISOString(),
  };
}

function missionCounts(missions) {
  try {
    const { counts } = missions.overview();
    return { missions: { needsYou: counts.needsYou, working: counts.working } };
  } catch {
    return {};
  }
}

/** Every round in the store still waiting for an answer, newest board first, off the board
 * summaries (src/store.mjs `boardSummaries`): `GET /api/waiting` (the status item's fixed
 * 15 s poll), the home bar's counts and the count every post, submit, abandon and expiry
 * publishes. A read, of the `boards` handed in when the request has read them (src/missions-cache.mjs `look`), parses only the board files that changed since the last one, and a
 * round whose wait lapsed since reads unawaited at this read, with no write behind it.
 *
 * `stamp` is `updatedAt` or the empty string, never `String(...)`: a missing `updatedAt`
 * stringifies to "undefined", which collates ABOVE every ISO timestamp and would pin a
 * hand-edited board to the head of the list forever. Newest first, as the
 * Boards view orders its lines. */
function createWaitingRows(home) {
  const rowsFor = board => waitingRounds(board).map(r => ({
    boardId: board.id,
    // The thread, so a client can group two board docs of one session the way the
    // index does rather than presenting them as two unrelated rows.
    thread: board.thread,
    // The same headline the index row uses, resolved HERE rather than left to the
    // client: title, else the project's folder name, else a plain label. A client
    // that had to fall back for itself would need `cwd` -- an absolute path from the
    // reader's machine -- to do it, and this route has no reason to hand that out.
    title: board.title || folderName(board.cwd) || '(untitled)',
    round: r.n,
    mission: board.mission ?? null,
    stamp: typeof board.updatedAt === 'string' ? board.updatedAt : '',
  }));
  return {
    rows: (boards = boardSummaries(home)) => boards.flatMap(rowsFor).sort((a, b) => b.stamp.localeCompare(a.stamp)),
  };
}

/** Publish the current waiting count on the daemon-wide stream. Called from every route
 * that could plausibly have moved it -- a round newly awaited, a round answered, a wait
 * expiring, a board abandoned -- rather than only where it provably did: a push that
 * happens to repeat the same number is indistinguishable from silence to anything
 * downstream. `board` is the document that route just wrote, when one did. Safe to call
 * with no subscribers; `createStreamHub.broadcast` is a no-op then. */
function broadcastWaiting(stream, waiting, board = null) {
  stream.broadcast('waiting', { total: waiting.rows().length, now: Date.now() });
  // A board's rounds decide whether its mission reads needs-you, so a write that moves
  // the waiting count may have moved that mission's view too; and a hand-started session's, for a
  // board a session posted.
  if (board && board.mission) broadcastMissions(stream, board.mission);
  else if (board && board.session) broadcastMissions(stream, null);
}

/** `{ ...doc, now: Date.now() }` for every pomodoro response, write or read alike. The
 * page renders a countdown by subtracting a deadline from a clock, and the client's
 * clock is not the daemon's (a laptop's wall clock can be minutes off, and even a
 * correct one is a separate process): handing back the SERVER's own `now` alongside the
 * document lets the page compute `serverNow - Date.now()` once on load and keep
 * subtracting that same offset from its own clock forever after, rather than trusting
 * whatever the browser's `Date.now()` says the deadline is `deadline - now` away. */
function sendPomodoro(res, doc) {
  return sendJson(res, 200, { ...doc, now: Date.now() });
}

/** The other half of every pomodoro write: `sendPomodoro` answers the caller that made it,
 * this publishes the same document -- same shape, same `now` discipline -- to whoever else
 * is subscribed to the daemon-wide stream (ticket 01's whole reason to exist). Called from
 * two places: every mutating branch below, and `startServer`'s `onBoundary` hook, for the
 * boundary crossings that happen with no request behind them at all -- a work interval
 * ending while nobody is looking is exactly the case a poll-only client shows late, and
 * the case this stream exists to fix. */
function broadcastPomodoro(stream, doc) {
  stream.broadcast('pomodoro', { ...doc, now: Date.now() });
}

/** Every `/api/pomodoro*` route. `pomo` is the ONE createPomodoro instance for this
 * daemon (see createRequestHandler) — every write below goes through it rather than a
 * bare readDoc/writeDoc pair, specifically so the live setTimeout it owns gets
 * re-armed (or cleared) as part of the same call, never as an afterthought a route
 * handler could forget. See PROTOCOL.md "HTTP surface" for the route table this
 * implements. `stream` is the daemon-wide hub (`createStreamHub`) every write below
 * publishes its resulting document to, alongside answering the caller that made it. */
async function handlePomodoro(req, res, parts, pomo, home, stream) {
  // GET /api/pomodoro: read straight off disk, not through `pomo`. This is safe — not
  // merely convenient — because reconciliation happens SYNCHRONOUSLY in this same
  // single-threaded event loop the instant a deadline is crossed (the armed
  // setTimeout's own callback), so by the time any request handler runs, a deadline
  // that has already passed has already been settled and written back.
  //
  // The one boundary no armed setTimeout is watching for is the pomodoro day's own
  // (ADR 67): nothing is scheduled for 05:00, so the rollover is applied by whatever
  // reads next — and `readPomodoroDoc` is that, for this route. A page opened after
  // 05:00 therefore never renders an interval the daemon already considers dead, and
  // opening it starts nothing, since rolling a read writes nothing.
  if (req.method === 'GET' && parts.length === 2) {
    return sendPomodoro(res, readPomodoroDoc(home));
  }
  if (req.method === 'POST' && parts.length === 3) {
    const action = parts[2];
    // Every mutation answers its own caller AND publishes the result on the daemon-wide
    // stream in the same breath -- `sendPomodoro` and `broadcastPomodoro` share the exact
    // shape (`{ ...doc, now: Date.now() }`), computed at two slightly different instants
    // rather than once, which is fine: both are "now" to within a function call, and
    // nothing downstream compares them against each other.
    const respond = doc => { broadcastPomodoro(stream, doc); return sendPomodoro(res, doc); };
    // Bodyless by design: `readJsonBody` is never called on this branch, which is what
    // makes a curl-shaped `POST /api/pomodoro/ensure` with no body and no
    // `content-type` succeed rather than 415 — the session-start hook is a
    // one-line shell `curl`, and it must not have to construct or parse anything.
    if (action === 'ensure') return respond(pomo.ensureTimer());
    if (action === 'pause') return respond(pomo.pause());
    if (action === 'resume') return respond(pomo.resume());
    if (action === 'reset') return respond(pomo.reset());
    // Bodyless like ensure/pause/resume/reset above -- neither control's caller (the
    // pomodoro widget's own two buttons) has anything to say beyond "now", and
    // src/pomodoro.mjs's forwardTimer/restartTimer take only `(doc, now)`.
    if (action === 'forward') return respond(pomo.forward());
    if (action === 'restart') return respond(pomo.restart());
    if (action === 'settings') {
      let body;
      try {
        body = await readJsonBody(req);
      } catch (err) {
        return sendJson(res, err.status || 400, { error: err.status ? err.message : 'invalid JSON body' });
      }
      try {
        return respond(pomo.settings(body));
      } catch (err) {
        // mergeSettings (src/pomodoro.mjs) throws naming the offending field; a rejected
        // body is a 400 with that message, never a silent partial write — nothing in
        // `pomo.settings` persists anything before every field in the patch validates.
        return sendJson(res, 400, { error: String(err.message || err) });
      }
    }
    // `{ cue: "<name>" }` -- what a picker sends the instant the reader selects it
    // (ADR.md entry 20). Deliberately NOT routed through `pomo`: this is
    // an audition, not a setting, so it never reads or writes pomodoro.json and never
    // looks at settings.notify -- the notify toggle silences the boundary cue, not the
    // picker's own preview ("even while the notify toggle is off").
    if (action === 'preview') {
      let body;
      try {
        body = await readJsonBody(req);
      } catch (err) {
        return sendJson(res, err.status || 400, { error: err.status ? err.message : 'invalid JSON body' });
      }
      // isCue (src/cues.mjs) is the whole validator, same closed set the settings route
      // holds cueWork/cueBreak/cueLongBreak to -- and it accepts NO_CUE ('None') as
      // valid, which previews as silence (playPreview's own cuePath(cue) === null
      // branch) rather than a 400: choosing None is a choice the reader must be able to
      // audition too.
      if (!isCue(body && body.cue)) {
        return sendJson(res, 400, { error: 'cue must be one of the sounds macOS ships, or "None"' });
      }
      playPreview(body.cue);
      return sendJson(res, 200, { ok: true });
    }
    // The banner half of `preview` above: what the Notify tick sends, so that turning
    // notifications on is confirmed by one arriving rather than by waiting out an
    // interval. No body is read at all -- there is nothing for the caller to say, since
    // the sentence is a literal out of src/notify.mjs's closed MESSAGES table -- and
    // like `preview` it never touches pomodoro.json or settings.notify: the tick that
    // triggers it has not been saved yet, and a test gated on the saved value would
    // answer the question backwards.
    if (action === 'notifyTest') {
      notifyTest();
      return sendJson(res, 200, { ok: true });
    }
  }
  return sendText(res, 404, 'not found');
}

/** `POST /api/store/prune` — the ONLY thing in this daemon that ever deletes a board, and
 * the only caller `pruneStore` has (ADR 71). Fired by hand, from the index's settings
 * panel, and by nothing else: there is no prune on read, none at daemon start, and no
 * timer anywhere that reaches it.
 *
 * `{ days }` is required and is not defaulted here — `pruneStore` refuses a call that
 * does not name a window, and this route deliberately passes `body.days` straight
 * through rather than coercing a string or supplying a number of its own. The one number
 * that decides what dies is the caller's to name.
 *
 * No preview and no arming, matching the control that calls it: one click deletes. The
 * deliberate step is naming the window, not clicking after having named it. */
async function handlePrune(req, res, home) {
  let body;
  try {
    body = await readJsonBody(req);
  } catch (err) {
    return sendJson(res, err.status || 400, { error: err.status ? err.message : 'invalid JSON body' });
  }
  try {
    const { boards, assets, missions } = pruneStore(body && body.days, home);
    // Counts, not ids: nothing needs to know WHICH boards went (they are gone; there is
    // nothing left to address), and a list of every id in a large prune is a response
    // body that grows with the store for no reader.
    return sendJson(res, 200, { ok: true, boards: boards.length, assets: assets.length, missions: missions.length });
  } catch (err) {
    // `status: 400` is what pruneStore tags a refused window with; anything else really
    // is this daemon failing, and says so.
    return sendJson(res, err.status || 500, { error: String((err && err.message) || err) });
  }
}

/** Every mission route under `/api/mission/:key` (src/missions.mjs holds the rules):
 *
 *   GET  /api/mission/:key                  the view, or 404
 *   POST /api/mission/:key                  upsert the whitelisted fields, answers the view
 *   POST /api/mission/:key/launch           { launch: true } | { queued: true } | 409 live
 *   POST /api/mission/:key/join             { bound: true, session, reopened? } | 202 { takeover: 'pending', session } | 409 live
 *   POST /api/mission/:key/leave            { left: true, session } | 409 not bound
 *   POST /api/mission/:key/session          bind or heartbeat, answers { session } | 409 live
 *   POST /api/mission/:key/order            { order }; a `pm` order wants the secret
 *   POST /api/mission/:key/order/:id/ack    { order }
 *   POST /api/mission/:key/order/:id/seen   { order } | 409 not bound
 *   POST /api/mission/:key/order/:id/resent { order }
 *   POST /api/mission/:key/facts            the watcher's PR facts, answers the view
 *   POST /api/mission/:key/recheck          drops the missions cache, answers the fresh view
 *   POST /api/mission/:key/track            { steps, session? } sets the track whole, answers { key, track } | 400 | 404 | 409 closed or bound elsewhere;
 *                                           on a key with no record, from a listed session, starts a hand-started work
 *   POST /api/mission/:key/step/:id         { state, reason?, open? } moves one step, answers { key, track } | 400 | 404 | 409
 *   POST /api/mission/:key/step/:id/done    {} the browser's Done: ticks a step of yours waiting by its link, answers { key, track } | 404 | 409
 *
 * `?steps=1` on the GET answers the view with its full track, `steps`.
 * A refusal is `{ error }` with its status, and a 409 also carries the bound `session`, plus
 * `silent: true` on a launch refused by a session that reads stalled by silence while its
 * process lives. `heldSecret` is whether the request carried the secret, not the cookie.
 * `listed` is the session watcher's latest snapshot (src/sessions.mjs `listed()`), which a
 * bound session's liveness reads beside its heartbeats (ADR 36). `live` is what a hand-over
 * publishes a reopened round through (`handOverMissionRounds`). Every write publishes
 * `missions` on the daemon-wide stream. */
async function handleMission(req, res, parts, home, stream, cache, heldSecret, listed, live) {
  const key = parts[2];
  const tail = parts.slice(3);
  try {
    assertMissionKey(key);
    if (req.method === 'GET' && tail.length === 0) {
      const steps = new URL(req.url, 'http://127.0.0.1').searchParams.get('steps') === '1';
      return sendJson(res, 200, missionFor(req, getMissionView(key, { home, listed, steps })));
    }
    if (req.method !== 'POST') return sendText(res, 404, 'not found');
    if (tail.length === 1 && (tail[0] === 'facts' || tail[0] === 'recheck')) {
      return await handleMissionFacts(req, res, key, tail[0], home, stream, cache, listed);
    }
    const route = tail.length === 0 ? 'upsert'
      : tail.length === 1 && ['launch', 'join', 'leave', 'session', 'order', 'track'].includes(tail[0]) ? tail[0]
        : tail.length === 2 && tail[0] === 'step' ? 'step'
          : tail.length === 3 && tail[0] === 'step' && tail[2] === 'done' ? 'done'
          : tail.length === 3 && tail[0] === 'order' && ['ack', 'seen', 'resent'].includes(tail[2]) ? tail[2]
            : null;
    if (!route) return sendText(res, 404, 'not found');
    let body;
    try {
      body = await readJsonBody(req);
    } catch (err) {
      return sendJson(res, err.status || 400, { error: err.status ? err.message : 'invalid JSON body' });
    }
    if (route === 'order' && body && body.kind === 'pm' && !heldSecret) {
      refuseCredential(res);
      return;
    }
    let answer;
    let status = 200;
    if (route === 'upsert') answer = missionFor(req, missionView(upsertMission(key, body, { home }), { home, listed }));
    else if (route === 'launch') answer = launchMission(key, body, { home, listed });
    else if (route === 'join') {
      const before = boundBefore(key, home);
      let leavers;
      ({ status, leavers = [], ...answer } = joinMission(key, body, { home, listed }));
      if (status === 200 && answer.session) {
        // A session bound in place of one that went or that a launch replaced: the rounds
        // that session left unanswered are reopened under this one, as a takeover's are
        // (ADR 150, 151). So are the rounds the bound process asked under an id it had before
        // a /clear, told from the ones it asked since by that id alone. The ids are read off
        // the rounds: the mission may hold the new one already, from a heartbeat before
        // this join. And so are the rounds of each session that left the mission and that no
        // join was handed yet (`leavers`, ADR 153): the PM still owes their answers.
        const cleared = before && sessionMatches(before, answer.session) ? clearedIds(key, answer.session, home) : [];
        const givers = [answer.session.ended, ...cleared.map(id => ({ id }))].filter(Boolean);
        for (const giver of givers) handOverMissionRounds(key, giver, answer.session, home, live);
        handOverLeavers(key, leavers, answer.session, home, live);
        // Named on every join while they wait, so a session that joins again (after a
        // /clear, or after a takeover bound it, which answered it nothing) is told what
        // its earlier join was.
        const reopened = reopenedUnder(key, answer.session, home, req);
        if (reopened.length) answer.reopened = reopened;
      }
    }
    else if (route === 'leave') {
      let leavers;
      ({ leavers = [], ...answer } = leaveMission(key, body, { home }));
      // A takeover: the rounds the giver left unanswered on the mission's boards are reopened
      // under the session that now holds the mission (ADR 150, 151), so the PM's answer
      // reaches it, and with them the rounds of each session that left before the giver and
      // that no join was handed (ADR 153). Its binding names them: the taker made no call
      // that this one answers.
      if (answer.session) {
        handOverMissionRounds(key, body, answer.session, home, live);
        handOverLeavers(key, leavers, answer.session, home, live);
        reopenedUnder(key, answer.session, home, req);
      }
    }
    else if (route === 'session') answer = { session: bindSession(key, body, { home, listed }).session };
    else if (route === 'order') answer = { order: addOrder(key, body, { home }) };
    else if (route === 'track') {
      answer = setTrack(key, body, { home, listed, boardUrl: id => boardUrl(req, id) });
      holdLinkedBoards(key, home);
    }
    else if (route === 'step') answer = moveStep(key, tail[1], body, { home, listed });
    else if (route === 'done') answer = tickStep(key, tail[1], body, { home, listed });
    else if (route === 'seen') answer = { order: seenOrder(key, tail[1], body, { home }) };
    else if (route === 'resent') answer = { order: resentOrder(key, tail[1], { home }) };
    else answer = { order: ackOrder(key, tail[1], { home }) };
    broadcastMissions(stream, key);
    return sendJson(res, status, answer);
  } catch (err) {
    const status = err && Number.isInteger(err.status) ? err.status : 500;
    if (status === 409 && err.answer) return sendJson(res, 409, err.answer);
    if (status === 409) return sendJson(res, 409, { error: 'live', session: err.session, ...(err.silent ? { silent: true } : {}) });
    return sendJson(res, status, { error: String((err && err.message) || err) });
  }
}

/** The session bound to mission `key` as stored, before a join rewrites it; null when none
 * is, or the record does not read (the join then says why). */
function boundBefore(key, home) {
  try {
    const s = (readMission(key, home) || {}).session;
    return s && (s.pid != null || s.id != null) ? s : null;
  } catch {
    return null;
  }
}

/** The ids `session`'s process asked rounds under on mission `key`'s boards before the id it
 * has now: the same pid and start, another id. A /clear changes the id and keeps the process. */
function clearedIds(key, session, home) {
  const ids = new Set();
  for (const board of linkedMissionBoards(key, home)) {
    for (const { session: s } of board.rounds || []) {
      if (!s || s.id == null || s.id === session.id) continue;
      if (s.pid != null && s.pid === session.pid && sameStart(s.procStart, session.procStart)) ids.add(s.id);
    }
  }
  return [...ids];
}

/** The boards mission `key` links, each read once; one that fails is warned and skipped. */
function linkedMissionBoards(key, home) {
  return readLinkedBoards(key, home).boards;
}

/** `linkedMissionBoards` with `clean`, false when the mission's links or one of its boards
 * failed to read. A linked board no longer stored is no failure. */
function readLinkedBoards(key, home) {
  const boards = [];
  let links = [];
  let clean = true;
  try {
    links = (readMission(key, home) || {}).boards || [];
  } catch (err) {
    clean = false;
    console.error(`claude-board: mission ${key}'s boards were not read: ${(err && err.message) || err}`);
  }
  for (const { id } of links) {
    try {
      const board = readBoard(id, home);
      if (board) boards.push(board);
    } catch (err) {
      clean = false;
      console.error(`claude-board: mission ${key}'s board ${id} was not read: ${(err && err.message) || err}`);
    }
  }
  return { boards, clean };
}

/** Each board hand-started work `key` links (src/missions.mjs's `handStartedRecord`, at its
 * first track write) and that holds no work comes to hold it, as a board a mission's session
 * posts on does: its page then draws the work's outline (`outlineOf`). A board already
 * holding one is read off its summary alone. A board that fails is warned and the rest go on:
 * the track is written. */
function holdLinkedBoards(key, home) {
  let m;
  try {
    m = readMission(key, home);
  } catch (err) {
    console.error(`claude-board: mission ${key}'s boards were not read: ${(err && err.message) || err}`);
    return;
  }
  if (!m || m.handStarted !== true) return;
  for (const { id } of m.boards || []) {
    try {
      const summary = boardSummary(id, home);
      if (!summary || summary.mission) continue;
      const board = readBoard(id, home);
      if (!board || board.mission) continue;
      board.mission = key;
      const html = renderBoardPage(board);
      writeBoard(board, home);
      writePage(board.id, html, home);
    } catch (err) {
      console.error(`claude-board: board ${id} was not made mission ${key}'s: ${(err && err.message) || err}`);
    }
  }
}

/** Hands `taker`, the session a join or a takeover bound to mission `key`, the rounds of
 * each of `leavers`, the sessions that left it and that no join was handed yet (ADR 153),
 * and drops them from the record (`leaverHandedOver`, src/missions.mjs) once every linked
 * board was read and handed over. A board that failed keeps them all there, and so does a
 * record that fails, which is warned: the next join hands over again, finding the rounds
 * already handed the taker's. */
function handOverLeavers(key, leavers, taker, home, live) {
  if (leavers.length === 0) return;
  const clean = leavers.map(giver => handOverMissionRounds(key, giver, taker, home, live));
  if (!clean.every(Boolean)) return;
  try {
    leaverHandedOver(key, { home });
  } catch (err) {
    console.error(`claude-board: mission ${key}'s record still names the sessions that left: ${(err && err.message) || err}`);
  }
}

/** Hand the rounds session `giver` left unanswered on every board mission `key` links to
 * `taker`, the session a takeover, or a join after `giver` went or left, bound in its place, each
 * that asks for an answer reopened in place (`handOverRounds`, ADR 151): needs you reads
 * every linked board, so an older one's round is handed too. A reopened round's new
 * deadline goes to the board's tabs, marked `reopened`, and the index streams as a moved
 * one does, the waiting count is published and the stranded rule asked again. A board
 * that fails is warned and the rest go on: the leave or join has happened. Answers whether
 * every linked board was read and handed over, none failing. */
function handOverMissionRounds(key, giver, taker, home, { req, sse, stranded, stream, waiting }) {
  const { boards, clean: allRead } = readLinkedBoards(key, home);
  let clean = allRead;
  for (const board of boards) {
    try {
      const { handed, reopened } = handOverRounds(board, giver, taker, { awaitTimeoutMs: waitTimeoutMs() });
      if (handed.length === 0) continue;
      const html = renderBoardPage(board);
      writeBoard(board, home);
      writePage(board.id, html, home);
      if (reopened.length === 0) continue;
      for (const r of board.rounds.filter(x => reopened.includes(x.n))) broadcastDeadline(board, r, sse, stream, { reopened: true });
      broadcastWaiting(stream, waiting, board);
      stranded.evaluate(board.id, strandedTarget(req, board.id));
    } catch (err) {
      clean = false;
      console.error(`claude-board: mission ${key}'s open rounds on board ${board.id} were not handed over: ${(err && err.message) || err}`);
    }
  }
  return clean;
}

/** The rounds reopened under `session` on mission `key`'s boards that still wait (ADR 151),
 * as a join names them: `[{ board, round, title, url, awaitDeadline }]`, in board then round
 * order, `url` on the origin `req` came in on. One sent, closed or lapsed since is not among
 * them. Recorded on the mission for the session's binding by board, round and deadline alone
 * (`recordReopened`, src/missions.mjs); a record that fails is warned: the leave or join has
 * happened. */
function reopenedUnder(key, session, home, req) {
  const reopened = linkedMissionBoards(key, home).flatMap(board => waitingRounds(board)
    .filter(r => r.reopenedAt && sessionMatches(r.session, session))
    .map(r => ({ board: board.id, round: r.n, title: r.title ?? null, url: boardUrl(req, board.id), awaitDeadline: r.awaitDeadline })));
  try {
    recordReopened(key, reopened, { home });
  } catch (err) {
    console.error(`claude-board: mission ${key}'s reopened rounds were not recorded: ${(err && err.message) || err}`);
  }
  return reopened;
}

/** `GET /api/binding?id=<session id>[&pid=&procStart=]`: the mission that session is bound
 * to (src/missions.mjs `bindingFor`), as
 * `{ key, takeover, takeoverDropped, orders, handoff, rejoin, reopened, spinDown }`, `rejoin` read off `listed`,
 * the session watcher's latest snapshot, `reopened` the rounds a hand-over reopened under it
 * as the mission records them, and `spinDown` the flag as `spinDownBrief` reads it, carried
 * whether the session is bound or not. A session names itself by `id`, its process by `pid`
 * and `procStart`, or both; neither is a 400. */
function handleBinding(res, url, bindings, listed, home) {
  const q = url.searchParams;
  const ref = {};
  if (q.get('id')) ref.id = q.get('id');
  if (q.get('pid')) {
    const pid = Number(q.get('pid'));
    if (!Number.isInteger(pid) || pid <= 0) return sendJson(res, 400, { error: 'pid must be a positive integer' });
    ref.pid = pid;
  }
  if (q.get('procStart')) {
    if (!Number.isFinite(Date.parse(q.get('procStart')))) return sendJson(res, 400, { error: 'procStart must be an ISO-8601 timestamp' });
    ref.procStart = q.get('procStart');
  }
  if (ref.id === undefined && ref.pid === undefined) return sendJson(res, 400, { error: 'binding needs id, or pid and procStart' });
  return sendJson(res, 200, { ...bindings.binding(ref, listed), spinDown: spinDownBrief(home) });
}

/** `POST /api/mission/:key/facts` stores the session watcher's PR facts and
 * `POST /api/mission/:key/recheck` drops the missions cache (src/missions-cache.mjs), so
 * a gone session or a fresh fact shows now rather than up to a bound later. Each answers
 * the view, read afresh, and publishes `missions`. */
async function handleMissionFacts(req, res, key, route, home, stream, cache, listed) {
  let body;
  try {
    body = await readJsonBody(req);
  } catch (err) {
    return sendJson(res, err.status || 400, { error: err.status ? err.message : 'invalid JSON body' });
  }
  if (route === 'facts') recordPrFacts(key, body, { home });
  cache.drop();
  const answer = missionFor(req, getMissionView(key, { home, listed }));
  broadcastMissions(stream, key);
  return sendJson(res, 200, answer);
}

/** `missions` on the daemon-wide stream: which mission changed and when, `key` null for a
 * change to the hand-started sessions or the watcher (src/sessions.mjs). A subscriber re-reads
 * `GET /api/missions` for the rest. */
function broadcastMissions(stream, key) {
  stream.broadcast('missions', { key, now: Date.now() });
}

/** The overview a request answers: the cached one, each tab round and each mission's linked
 * board given its `url` off this request's origin (as `boardUrl` gives every board link it
 * hands back, so it is built per request and never cached), what is on the PM off the waiting
 * `rows` (`onYouFor`), and the watcher's state and the spin-down flag read now. */
function overviewFor(req, overview, { sessions, home, rows }) {
  const tabs = (overview.tabs || []).map(t => ({ ...t, rounds: t.rounds.map(r => ({ ...r, url: boardUrl(req, r.board) })) }));
  const { stillAsks: _daemons, ...shown } = overview;
  return { ...shown, missions: overview.missions.map(m => missionFor(req, m)), tabs, onYou: onYouFor(overview, rows, home), watcher: sessions.watcher(), spinDown: spinDownBrief(home) };
}

/** The entries the bar counts (src/topbar.mjs `onPm`) as Flow draws them: a mission or a
 * session by its key or id, a question by its round, with its board's title and how many
 * questions it asks. */
function onYouFor(overview, rows, home) {
  return onPm(overview, rows).map(({ kind, mission, session, hang, board, round }) => {
    if (kind !== 'question') return { kind, ...(mission ? { key: mission.key } : { id: session.id }), ...(hang ? { hang } : {}) };
    const summary = boardSummary(board, home);
    return {
      kind,
      board,
      round,
      title: summary?.title || folderName(summary?.cwd) || '(untitled)',
      asks: (summary?.blocks || []).filter(q => q.round === round).length,
      ...(session ? { id: session.id } : {}),
    };
  });
}

/** `GET /track/<key>` opens a mission: the round that has waited longest on the PM
 * (`openingRound`), else its front page, a redirect either way. `GET /track/<key>/front` is the
 * front page itself, and with `?parts` what an open one redraws from, `{ parts, session, outline }`
 * (src/front-page.mjs). A key with no record is a 404. A mission the overview has let go is
 * read from its record, and a linked board that will not read leaves the page without it. */
function handleFrontPage(res, key, { front, parts, home, missionsCache, sessions, waitingCache }) {
  if (!SAFE_MISSION_KEY.test(key)) return sendText(res, 404, 'mission not found');
  const look = missionsCache.look();
  let view;
  try {
    view = look.overview({ steps: true }).missions.find(m => m.key === key);
  } catch (err) {
    console.error(`claude-board: the missions could not be read for a front page: ${(err && err.message) || err}`);
  }
  try {
    view ??= getMissionView(key, { home, steps: true, listed: sessions.listed() });
  } catch (err) {
    if (err.status === 404) return sendText(res, 404, 'mission not found');
    throw err;
  }
  const readable = read => ({ id }) => {
    try {
      return read(id);
    } catch (err) {
      console.error(`claude-board: mission ${key}'s board ${id} was not read: ${(err && err.message) || err}`);
      return null;
    }
  };
  const pages = missionPages(view, (view.boards || []).map(readable(id => boardSummary(id, home))).filter(Boolean));
  if (!front) {
    res.writeHead(302, { location: openingRound(view, pages)?.href ?? frontHref(key), 'cache-control': 'no-store', 'content-length': '0' });
    return res.end();
  }
  const outline = outlineMarkup(outlineModel(view, pages, { now: Date.now() }), { front: true });
  const graph = pages.go && readable(id => roundGraph(readBoardBlocks(id, home), pages.go.n))({ id: pages.go.board });
  if (parts) return sendJson(res, 200, { parts: frontParts({ view, pages, graph }), session: sessionOf(view), outline });
  const pomodoroEnabled = readPomodoroDoc(home).settings.enabled !== false;
  const counts = barCounts(look, waitingCache.rows(look.boards));
  return sendHtml(res, 200, renderFrontPage({ view, pages, graph, outline, counts, pomodoroEnabled }), { 'content-security-policy': INDEX_CSP });
}

/** `GET /api/spin-down` answers the flag (src/spin-down.mjs); `POST /api/spin-down`
 * `{ on, by? }` sets or clears it, answers the flag, and publishes `missions` so an open
 * Flow shows it now. */
async function handleSpinDown(req, res, home, stream) {
  if (req.method === 'GET') return sendJson(res, 200, readSpinDown(home));
  if (req.method !== 'POST') return sendText(res, 404, 'not found');
  let body;
  try {
    body = await readJsonBody(req);
  } catch (err) {
    return sendJson(res, err.status || 400, { error: err.status ? err.message : 'invalid JSON body' });
  }
  const flag = setSpinDown(body, { home });
  broadcastMissions(stream, null);
  return sendJson(res, 200, flag);
}

/** `POST /api/sessions`: the watcher's snapshot (src/sessions.mjs holds the rules) ->
 * `{ sessions, watcher }`.
 *
 * Nothing a snapshot carries is logged or echoed: a refusal names the field, never its
 * value. A change publishes `missions` (key null) on the daemon-wide stream through the
 * list's own `onChange`. */
async function handleSessions(req, res, sessions) {
  if (req.method !== 'POST') return sendText(res, 404, 'not found');
  let body;
  try {
    body = await readJsonBody(req);
  } catch (err) {
    return sendJson(res, err.status || 400, { error: err.status ? err.message : 'invalid JSON body' });
  }
  try {
    return sendJson(res, 200, sessions.replace(body));
  } catch (err) {
    const status = err && Number.isInteger(err.status) ? err.status : 500;
    return sendJson(res, status, { error: status === 500 ? 'the sessions could not be updated' : err.message });
  }
}

/** Build the daemon's request handler as a plain `node:http` listener, without
 * binding a port — used directly by the check and by `startServer` below.
 *
 * PER-INSTANCE, and this is where that rule is stated for the handler as a whole
 * (src/stranded.mjs's header states it again for its own factory, which is the one piece
 * a caller can reach without coming through here): everything the handler
 * owns — the SSE subscriber registry, the stranded watch, the handoff store — is built
 * here rather than at module scope, so two independent daemons in one process (as the
 * checks spin up) never share subscribers, announce for each other's boards, or redeem
 * each other's handoffs. */
export function createRequestHandler({ home = boardHome(), secret: pinnedSecret, pomodoro, stream, now = () => performance.now() } = {}) {
  const sse = createSseHub();
  // Built here rather than passed in because it reads THIS handler's hub.
  // `requestHandler.close` below is how startServer hands it its own shutdown --
  // criterion 15's "stopping the daemon leaves none of them running".
  const stranded = createStrandedWatch({ home, sse });
  // The daemon-wide stream (`createStreamHub`, ticket 01). Defaulted exactly like `pomo`
  // below and for the identical reason: `startServer` has to hand the SAME instance to
  // both this handler (whose `/api/events` route is what a client subscribes to) and the
  // pomodoro clock's `onBoundary` hook (which publishes a boundary crossing nobody
  // requested), so it is built there and passed in -- but a caller that never wires a
  // boundary notifier (every check that calls `createRequestHandler` directly) still gets
  // a working, if unshared, hub for free.
  const streamHub = stream || createStreamHub();
  const browserStreams = createBrowserStreams({
    sse,
    stream: streamHub,
    onWatchersChanged: (boardId, target) => stranded.evaluate(boardId, target),
  });
  const streamSweep = setInterval(() => browserStreams.sweep(), browserStreams.sweepEveryMs());
  streamSweep.unref?.();
  // `GET /api/waiting` and the waiting count every write publishes (see
  // `createWaitingRows`), over this handler's store.
  const waitingCache = createWaitingRows(home);
  // When each round last had an activity report accepted (`handleActivity`), keyed by board
  // and round. Per handler like the caches above; in memory only, so a restart forgets it
  // and lets one report through early, which moves a deadline once more and nothing else.
  const activityReports = new Map();
  // The missions watch (src/mission-watch.mjs): a periodic read that publishes the derived
  // changes no write makes (a stall) and speaks a batch of missions needing the PM,
  // stalled or released. Per handler, for the reason everything else here is.
  // One cache of the missions overview (src/missions-cache.mjs) for every reader this
  // handler has, the watch's read included.
  // The sessions a watcher reports (src/sessions.mjs), in memory only, per handler for the
  // reason everything else here is. A change re-reads the open home views.
  const sessions = createSessionList({ onChange: () => broadcastMissions(streamHub, null) });
  const missionsCache = createMissionsCache({ home, sessions });
  // The Boards list's rows, per search, for `GET /api/index/rows` and `GET /boards`, over the
  // overview Flow draws.
  const indexRows = createIndexRows({ home });
  // Which mission each session is bound to, off the records alone (src/bindings.mjs): the
  // binding route and a board post's link read it.
  const bindings = createBindingIndex({ home });
  const missionWatch = createMissionWatch({
    home,
    read: () => missionsCache.overview({ all: true }).missions,
    broadcast: key => broadcastMissions(streamHub, key),
  });
  let readAhead = null;
  // A caller-supplied instance (startServer's, below) is what makes pause/resume/reset/
  // settings and the boot-time clock share the ONE live setTimeout for this daemon —
  // two independent createPomodoro() instances against the same home would each arm
  // their own timeout off the same file, and whichever fired second would stomp the
  // first's write. Defaulted rather than required only so createRequestHandler stays
  // usable on its own (as it always has been) without every caller learning about
  // pomodoro; nothing today calls it that way, and this instance is never booted here —
  // boot-time reconciliation is startServer's job, exactly as it already was.
  const pomo = pomodoro || createPomodoro({ home });
  const handoffs = createHandoffStore();
  const logRefusedHost = createRefusedHostLog();
  const signins = createSigninStore();
  // Re-read PER REQUEST, not once at startup. SECURITY.md,
  // PROTOCOL.md, CHANGELOG.md and src/secret.mjs all name rotating the secret as THE way
  // to revoke every browser at once. With the value captured in a closure that was false
  // in the worst direction: the running daemon kept honouring the OLD secret — so a
  // stolen cookie stayed live until the next reboot — while every freshly started shim
  // read the NEW one and got 401s. The owner broke their own agent and revoked nothing.
  // A caller that passes `secret` explicitly still pins it, which is what the checks do;
  // absent, it comes off disk on every request. That is a 64-byte readFileSync next to a
  // board parse, and it is what makes the documented revocation actually revoke.
  const currentSecret = () => (pinnedSecret !== undefined ? pinnedSecret : readSecret());
  // Say so plainly if it is missing — a daemon that silently accepted every write
  // because the file was gone would be worse than one that refuses, since nothing in
  // the UI would ever hint that the gate was open. Startup-time only: this is a message
  // for the operator's log, not a gate, and every gate below re-reads.
  if (!currentSecret()) {
    console.error(
      `claude-board: no local secret at ${secretPath()}. Every request except /api/health, a ` +
      `/signin/<token> link and the vendored mermaid file will be refused with 401, reads ` +
      `included: the session cookie a browser holds is derived from the ` +
      `secret, so with no secret there is no credential to accept. Run ./install.sh from the ` +
      `claude-board repository to generate one; an existing secret is never rotated.`
    );
  }
  const requestHandler = async function requestHandler(req, res) {
    timeRequest(req, res, now);
    try {
      const secret = currentSecret();
      req.boardOrigin = requestOrigin(req.headers);
      if (req.boardOrigin.refused) {
        logRefusedHost(req.headers.host, req.boardOrigin.refused);
        res.writeHead(403);
        res.end();
        return;
      }
      if (req.method !== 'GET' && !isSameOriginWrite(req)) {
        res.writeHead(403);
        res.end();
        return;
      }

      let url;
      try {
        url = new URL(req.url, 'http://internal');
      } catch {
        res.writeHead(400);
        res.end();
        return;
      }
      const parts = url.pathname.split('/').filter(Boolean);

      // Gate 3, after the two 403s so a cross-origin page still gets the same refusal
      // it always did. 401 with no body: a caller that does not hold the credential
      // learns nothing about what is behind it — not whether the board exists, not
      // whether the body would have parsed.
      const awaySignIn = isAwaySignIn(req, parts);
      if (req.method !== 'GET' && !awaySignIn && !isAuthorizedWrite(req, parts, secret)) {
        refuseCredential(res);
        return;
      }

      // Gate 4: the read gate. Everything but `isOpenRoute`'s list needs a
      // credential — index, board page, search, /wait and the SSE stream alike. Unlike
      // the write refusal this one carries a body, because the caller it most often
      // refuses is a human looking at a tab, not a program: see sendCredentialRefusal.
      // Without it any local process reads every board, source excerpts included.
      const open = req.method === 'GET' && isOpenRoute(url.pathname, parts, req.boardOrigin.away);
      const elsewhere = req.method === 'GET' && url.pathname === ELSEWHERE_PATH;
      if (elsewhere || (req.method === 'GET' && !open && !isAuthorizedRead(req, secret, opensOnTap(req, parts, url.pathname)))) {
        return sendCredentialRefusal(req, res, url.pathname, secret);
      }

      if (!open && !awaySignIn && renewsSession(req, parts, secret)) {
        res.setHeader('set-cookie', signInCookies(secret, { secure: req.boardOrigin.away }));
      }

      if (req.method === 'GET' && url.pathname === '/api/health') {
        return sendJson(res, 200, { ok: true, version: PKG_VERSION, daemon: DAEMON_ID, pid: process.pid });
      }

      if (readAhead && readsEveryBoard(req, url.pathname)) await readAhead;

      if (awaySignIn || (req.method === 'GET' && parts[0] === 'auth' && parts.length === 2)) {
        return handleAuthHandoff(req, res, parts[1], handoffs, secret, url.pathname);
      }

      if (req.method === 'POST' && url.pathname === '/api/handoff') {
        return await handleMintHandoff(req, res, handoffs, secret);
      }

      if ((req.method === 'POST' && url.pathname === '/api/signin-link') || (req.method === 'GET' && parts[0] === 'signin' && parts.length === 2)) {
        return await handleSigninLink(req, res, parts, signins);
      }

      // The two home views under one top bar: Flow, the board's home page, at `/` and at
      // `/flow`, and the boards list at `/boards`. A `/?q=` link from when that list was at
      // `/` lands there with its query.
      if (req.method === 'GET' && isListPage(url.pathname)) {
        if (url.pathname === '/' && url.searchParams.has('q')) {
          const target = `/boards?q=${encodeURIComponent(url.searchParams.get('q'))}`;
          res.writeHead(302, { location: target, 'cache-control': 'no-store', 'content-length': '0' });
          return res.end();
        }
        // ADR 103's server-side gate -- the one pomodoro.json read these routes ever
        // do, and only for this one boolean: `readPomodoroDoc` never throws (see its
        // own comment) and `settings.enabled !== false` is the documented derivation
        // ("missing, or anything but literally false, reads as on"). Everything else
        // pomodoro-shaped reaches the reader one round trip later
        // (src/pomodoro-widget.mjs's own header comment).
        const pomodoroEnabled = readPomodoroDoc(home).settings.enabled !== false;
        const look = missionsCache.look();
        const rows = waitingCache.rows(look.boards);
        const counts = barCounts(look, rows);
        if (url.pathname === '/' || url.pathname === '/flow') {
          // A missions store that cannot be read draws an empty Flow rather than failing the
          // landing page; the page's live re-read then gets `/api/missions`'s error.
          let overview;
          try {
            overview = look.overview({ steps: true });
          } catch (err) {
            console.error(`claude-board: the missions could not be read for the home page: ${(err && err.message) || err}`);
            overview = emptyMissionsOverview();
          }
          overview = overviewFor(req, overview, { sessions, home, rows });
          return sendHtml(res, 200, renderFlowPage({ counts, pomodoroEnabled, overview }), {
            'content-security-policy': INDEX_CSP,
          });
        }
        const query = url.searchParams.get('q') || '';
        const rowsHtml = indexRows.rows(query, look);
        // INDEX_CSP, not the board CSP: the search box is a plain GET form back to
        // this same route, and `form-action 'none'` makes the browser refuse to
        // submit it. See render.mjs's comment on INDEX_CSP.
        return sendHtml(res, 200, renderIndexPage({ rowsHtml, query, pomodoroEnabled, counts }), {
          'content-security-policy': INDEX_CSP,
        });
      }

      // A mission's two addresses, behind the same gate as `/`.
      if (req.method === 'GET' && parts[0] === 'track' && (parts.length === 2 || (parts.length === 3 && parts[2] === 'front'))) {
        return handleFrontPage(res, parts[1], { front: parts.length === 3, parts: url.searchParams.has('parts'), home, missionsCache, sessions, waitingCache });
      }

      // The rows feed the open index pages poll on their own fifteen-second tick (ADR.md
      // entry 77, amended by 87): the index already holds `GET /api/events`; giving these rows their own
      // live connection per open tab costs more than being at most one tick behind.
      //
      // The same rows `GET /boards` serves (src/index-rows.mjs), so what a poll patches in
      // can never disagree with what the page was served with -- and none of the page
      // around it: no styles, no script, no board bodies. A poll against an unchanged store
      // parses no board file and builds no rows, and a wait that lapsed since the last poll
      // reads lapsed on this one.
      if (req.method === 'GET' && url.pathname === '/api/index/rows') {
        const query = url.searchParams.get('q') || '';
        return sendJson(res, 200, { html: indexRows.rows(query, missionsCache.look()) });
      }

      // Beside `/api/search` because it is the same kind of thing: a read across the store,
      // answered as JSON to a client with no page. See handleWaiting for why it is not on
      // `isOpenRoute` and why it returns everything rather than a client's first few.
      if (req.method === 'GET' && url.pathname === '/api/waiting') {
        return handleWaiting(req, res, waitingCache, missionsCache.look());
      }

      // The daemon-wide stream (ticket 01): timer, settings and waiting-count changes, for
      // a process with no board id to subscribe under `/api/board/:id/events` with. Gated
      // like every other read here -- there is nothing board-scoped about it to exempt.
      if (req.method === 'GET' && url.pathname === '/api/events') {
        return handleStream(req, res, streamHub, currentSecret);
      }

      if (parts[0] === 'api' && parts[1] === 'stream') {
        if (req.method === 'GET' && parts.length === 2) return handleBrowserStream(req, res, browserStreams, currentSecret);
        if (req.method === 'GET' && parts.length === 3 && parts[2] === STREAM_WORKER_FILE) return handleStreamWorker(res);
        if (req.method === 'POST' && parts.length === 4) return await handleStreamWrite(req, res, parts[2], parts[3], home, browserStreams);
      }

      if (req.method === 'GET' && url.pathname === '/api/search') {
        const query = url.searchParams.get('q') || '';
        const results = searchBoards(query, home).map(r => ({ ...r, url: boardUrl(req, r.boardId) }));
        return sendJson(res, 200, { results });
      }

      if (req.method === 'POST' && url.pathname === '/api/board') {
        return await handlePostBoard(req, res, home, sse, stranded, streamHub, waitingCache, sessions, bindings);
      }

      // A board's pasted image (src/images.mjs), named relative to its page as
      // `<boardId>/<name>` so the same reference resolves served and opened from Finder.
      // Gated like the page it sits on: the page's own request carries the cookie.
      if (req.method === 'GET' && parts[0] === 'b' && parts.length === 3 && SAFE_BOARD_ID.test(parts[1]) && IMAGE_NAME.test(parts[2])) {
        return handleGetImage(res, parts[1], parts[2], home);
      }

      if (req.method === 'GET' && parts[0] === 'b' && parts.length === 2) {
        // Ahead of the board route, and disjoint from it by construction — see
        // handleGetAsset on why the two share a prefix at all.
        if (ASSET_NAME.test(parts[1])) return handleGetAsset(res, parts[1], home);
        return handleGetPage(req, res, parts[1], home, url, sessions);
      }

      if (parts[0] === 'api' && parts[1] === 'board' && parts.length === 4) {
        const boardId = parts[2];
        const action = parts[3];
        if (req.method === 'GET' && action === 'wait') {
          // S1: this GET is not a read. `handleWait` writes the board on its timeout
          // branch and, on every branch, spends what the thread is owed once the response
          // lands -- undelivered comments (marks them `delivered: true`) and, since ADR
          // 107, a submitted round's undelivered answers -- see the comments on
          // `handleWait`, `drainUndeliveredComments` and `drainUndeliveredAnswers` above
          // for why all of those are deliberate and must stay exactly as they are.
          // Gate 4 above already let this
          // request through on the weaker READ credential (secret, or a same-origin
          // cookie), which is the gap: a cookie is precisely what a CSRF-shaped
          // cross-origin GET can ride in on, and no browser page ever legitimately
          // calls this route (only bin/mcp.mjs does, and it sends the secret header on
          // every request, reads included, for exactly this reason -- see its own
          // comment). So the mutation is gated exactly as a write is --
          // `isAuthorizedWrite`, the same function every POST answers to -- rather than
          // made idempotent: `wait` is deliberately off every one of the three
          // cookie-write allowlists above, so this reduces to "the secret only," with
          // no new list to maintain and no risk of a future action silently widening it.
          if (!isAuthorizedWrite(req, parts, secret)) {
            refuseCredential(res);
            return;
          }
          return await handleWait(req, res, boardId, url, home, sse, streamHub, waitingCache);
        }
        if (req.method === 'GET' && action === 'read') {
          // ADR 115. Gated exactly as `wait` is, and by the same call: `read` is on none
          // of the three cookie-write allowlists, so `isAuthorizedWrite` reduces here to
          // "the local secret alone". This one IS a pure read, so the reason is not the
          // mutation `wait` has -- it is that the caller is a tool, never a page: no
          // browser fetches this route, and the session cookie is precisely the
          // credential a cross-origin GET could ride in on (see isAuthorizedRead's own
          // comment on what it does and does not stop). Gate 4 above has already
          // required a read credential; this narrows it to the shim's.
          if (!isAuthorizedWrite(req, parts, secret)) {
            refuseCredential(res);
            return;
          }
          return handleReadBoard(req, res, boardId, home);
        }
        if (req.method === 'POST' && action === 'collect') {
          return await handleCollect(req, res, boardId, home, sessions);
        }
        if (req.method === 'GET' && action === 'events') {
          return handleEvents(req, res, boardId, home, sse, stranded, url, currentSecret, streamHub);
        }
        if (req.method === 'POST' && action === 'submit') {
          return await handleSubmit(req, res, boardId, home, sse, stranded, streamHub, waitingCache);
        }
        if (req.method === 'POST' && action === 'relay') {
          return await handleRelay(req, res, boardId, home, sse, stranded, streamHub, waitingCache);
        }
        if (req.method === 'POST' && action === 'abandon') {
          return await handleAbandon(req, res, boardId, home, sse, stranded, streamHub, waitingCache, sessions);
        }
        if (req.method === 'POST' && action === 'attended') {
          return await handleAttended(req, res, boardId, sse, stranded);
        }
        if (req.method === 'POST' && action === 'activity') {
          return await handleActivity(req, res, boardId, home, sse, stranded, streamHub, waitingCache, activityReports);
        }
      }

      if (parts[0] === 'api' && parts[1] === 'pomodoro') {
        return await handlePomodoro(req, res, parts, pomo, home, streamHub);
      }

      if (req.method === 'POST' && url.pathname === '/api/store/prune') {
        return await handlePrune(req, res, home);
      }

      // install.sh's check that macOS lets this daemon read under ~/Documents, after its
      // health gate (src/resolve.mjs probeFolderRead says why health alone is not enough).
      if (req.method === 'GET' && url.pathname === '/api/probe/documents') {
        return sendJson(res, 200, await probeFolderRead(path.join(homedir(), 'Documents')));
      }

      // The missions ledger (src/missions.mjs). The list is a plain read, so a browser
      // holding the cookie reads it through gate 4 above.
      if (req.method === 'GET' && url.pathname === '/api/missions') {
        try {
          const look = missionsCache.look();
          const asked = { all: url.searchParams.get('all') === '1', steps: url.searchParams.get('steps') === '1' };
          return sendJson(res, 200, overviewFor(req, look.overview(asked), { sessions, home, rows: waitingCache.rows(look.boards) }));
        } catch (err) {
          // Not an empty list: a reader told "no missions" would act on it. The page keeps
          // the columns it has on a failed read.
          return sendJson(res, 500, { error: `the missions could not be read: ${(err && err.message) || err}` });
        }
      }

      // The mission a session is bound to (ADR 141), asked by its hook every minute: off the
      // records alone, never the derived overview. It carries the PM's orders, so it is read
      // with the secret only, as one mission is below.
      if (req.method === 'GET' && url.pathname === '/api/binding') {
        if (!isAuthorizedWrite(req, parts, secret)) {
          refuseCredential(res);
          return;
        }
        return handleBinding(res, url, bindings, sessions.listed(), home);
      }

      // The spin-down flag: read with the secret or the cookie through gate 4, written with
      // the secret alone through gate 3, as every write off the cookie list is.
      if (url.pathname === '/api/spin-down') {
        return await handleSpinDown(req, res, home, streamHub);
      }

      // The watcher's snapshot (src/sessions.mjs), a write the secret alone may make.
      if (url.pathname === '/api/sessions') return await handleSessions(req, res, sessions);

      if (parts[0] === 'api' && parts[1] === 'mission' && parts.length >= 3) {
        // One mission is read by a session or the Master Chief, never a page, so the GET is
        // narrowed to the secret as `read` is above: `isAuthorizedWrite` with no mission
        // action on a cookie list.
        if (req.method === 'GET' && !isAuthorizedWrite(req, parts, secret)) {
          refuseCredential(res);
          return;
        }
        return await handleMission(req, res, parts, home, streamHub, missionsCache, holdsSecret(req, secret), sessions.listed(), { req, sse, stranded, stream: streamHub, waiting: waitingCache });
      }

      return sendText(res, 404, 'not found');
    } catch (err) {
      // A tagged status means the request was refusable, not that the daemon broke:
      // src/store.mjs throws `status: 400` for an id that cannot be a path, and that
      // reaches here from every route that takes an id out of the URL rather than the
      // body. Answering 500 would file an attack as a server fault in the log a reader
      // uses to find real ones.
      const status = err && Number.isInteger(err.status) ? err.status : 500;
      return sendJson(res, status, { error: String((err && err.message) || err) });
    }
  };
  // A property on the handler rather than a second return value: every caller this
  // module has ever had takes a bare listener function, and the one thing that needs
  // releasing is owned by a closure nothing else can reach. Idempotent, so a caller that
  // never calls it (a check building a handler and dropping it) loses only the pending
  // graces, which are unref'd timers, and the process-wide 'exit' hook still catches any
  // click-serving child.
  requestHandler.close = () => {
    clearInterval(streamSweep);
    stranded.close();
    missionWatch.close();
    sessions.close();
  };
  /** Reads the stored boards ahead, until `stopped()`, then starts the missions watch, whose
   * first read is of every board. Called once the port is bound: on a large store the read
   * takes seconds, and a daemon that listened after it would answer nothing meanwhile. */
  requestHandler.start = stopped => {
    readAhead = warmSummaries(home, stopped)
      .catch(err => console.warn(`claude-board: the stored boards were not read ahead: ${(err && err.message) || err}`))
      .then(() => {
        readAhead = null;
        if (!stopped()) missionWatch.start();
      });
  };
  return requestHandler;
}

/** Start listening on 127.0.0.1. Resolves once bound, with the actual port (useful
 * for `port: 0` ephemeral binding in checks). */
export function startServer({ home = boardHome(), port = Number(process.env.CLAUDE_BOARD_PORT) || DEFAULT_PORT, secret } = {}) {
  // The daemon-wide stream (ticket 01). Created here, once, for the same reason the
  // pomodoro clock below is: `onBoundary` fires with no HTTP request behind it at all
  // (a work interval reaching its own deadline while nobody is polling), and only an
  // instance shared with `createRequestHandler`'s `/api/events` route can publish that
  // crossing to whoever is already subscribed there.
  const stream = createStreamHub();

  // ADR.md entry 8: the daemon owns the pomodoro clock. Created here, once, and
  // threaded into createRequestHandler below rather than each side minting its own:
  // this is the ONE instance that owns the live setTimeout for this daemon, and the
  // pause/resume/reset/settings/ensure routes (src/server.mjs handlePomodoro) need to
  // re-arm the SAME timer boot() arms, not a second one racing it over the same file.
  // Boot-time reconciliation only (apply the expiry rule to whatever is on disk, arm
  // the next real boundary if a timer survives it) -- it never starts a fresh timer on
  // its own. Closed on 'close' rather than left to its own unref so a deliberate
  // restart against the same home (as the checks do) never runs two live clocks
  // against one file at once.
  //
  // `onBoundary` fires the native notification (src/notify.mjs, ADR.md entry 19) AND
  // publishes the crossing on the stream above -- the two are independent readers of the
  // same event, and neither's failure can touch the other: notifyBoundary swallows its
  // own errors (see its own module header) and `broadcastPomodoro` only ever writes to
  // already-open sockets. Dropping either call is the one edit that would leave the
  // daemon crossing every boundary in silence -- to Notification Center for one, to every
  // stream subscriber for the other -- with the rest of the suite still green, which is
  // why test/check-notify.mjs pins the first through startServer specifically.
  const pomodoro = createPomodoro({
    home,
    onBoundary: ({ phase, settings }) => {
      notifyBoundary(phase, settings);
      broadcastPomodoro(stream, readPomodoroDoc(home));
    },
  });

  // `secret` is passed through UNRESOLVED on purpose: defaulting it to readSecret() here
  // would pin the value for the life of the process and undo S4's fix one layer down,
  // where it would be much harder to notice. Absent means "read it per request".
  const handler = createRequestHandler({ home, secret, pomodoro, stream });
  const server = http.createServer(handler);
  server.maxHeadersCount = 0;

  pomodoro.boot();
  // Both closed on 'close' rather than left to their own unrefs: the pomodoro clock so a
  // restart against the same home never runs two live timers over one file, and the
  // stranded watch so that stopping this daemon takes every click-serving process it
  // spawned with it (criterion 15). See src/stranded.mjs's createStrandedWatch for the
  // abrupt-exit half.
  server.on('close', () => {
    pomodoro.close();
    handler.close();
  });

  return new Promise((resolve, reject) => {
    // A failed bind closes the server, so the clocks above stop with it.
    let bound = false;
    server.once('error', err => {
      if (!bound) server.close();
      reject(err);
    });
    server.listen(port, '127.0.0.1', () => {
      bound = true;
      // Mission records from before ADR 130 move from landed to released on disk here, once
      // the port is ours: a start that cannot bind, beside an older daemon still serving
      // this store, leaves its records as that daemon reads them. A failure leaves the
      // daemon up, and every read still sees such a record as released.
      try {
        migrateMissions(home);
      } catch (err) {
        console.warn(`claude-board: mission records not migrated: ${(err && err.message) || err}`);
      }
      resolve({ server, port: server.address().port, home });
      handler.start(() => !server.listening);
    });
  });
}
