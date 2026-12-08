// The missions ledger: one record per piece of work, across its grill, direct and landing
// sessions, kept under <home>/missions/<key>.json (src/store.mjs owns the paths and the
// atomic write). Any agent writes one, Claude, Codex or OpenCode alike, so nothing here
// knows which agent a session runs.
//
// A record holds work names, phases, links and closing summaries, never case content:
// every field a caller may write is on `MISSION_FIELDS`, typed and capped below, and
// anything else is refused rather than stored.
//
// What a reader sees is a view, derived on every read and never stored: a released mission
// reads released, and a retired one (its `retiredAt` set) waiting, no list showing it once
// its PRs are merged or closed and no release step waits (ADR 147); else a mission whose
// board's newest round, or a round a hand-over reopened, still waits on an answer reads
// needs-you; else a parked one reads parked;
// else a session whose process is
// gone, a reservation no process bound within `UNBOUND_GRACE_MS`, or a working one silent
// past `STALL_SILENCE_MS`, reads stalled, and a gone one also carries `gone: { lastSeenAt }`.
// A session the session watcher's latest snapshot lists counts as heard from at the
// snapshot's time (ADR 36), and one it lists after a `/clear` or a resume no launch made
// carries `rejoin: { reason, since, id }`. A PR's state
// and head commit are the facts the session watcher read from GitHub (`recordPrFacts`),
// never the session's own words. The derivation needs the board store, a process table and
// that snapshot, which is why it is computed here and not written by whoever last touched
// the record.

import { randomBytes } from 'node:crypto';
import { readBoard, boardSummary, boardExists, boardHome, readMission, writeMission, listMissions, assertMissionKey, SAFE_MISSION_KEY, MISSION_RETENTION_MS } from './store.mjs';
import { questionBlocks } from './badge.mjs';
import { processStartUtc } from './proc-start.mjs';

export { SAFE_MISSION_KEY, assertMissionKey, MISSION_RETENTION_MS };

export const PHASES = ['grill', 'direct', 'landing'];
/** `parked` is written as a mission's session's last act: it reads parked, or needs-you
 * while a round waits on the PM. */
export const STORED_STATES = ['needs-you', 'working', 'waiting', 'queued', 'released', 'parked'];
/** A PR's state as the session watcher reads it from GitHub at the PR's head commit,
 * `closed` being one closed without merging. */
export const PR_STATES = ['draft', 'open', 'green', 'red', 'merged', 'closed'];
/** The states that end a PR: neither is open work (ADR 147). */
const PR_ENDED = ['merged', 'closed'];
/** A listed PR's state in the view before the first fact for it arrives. */
export const PR_CHECKING = 'checking';
/** What an order asks: a card's Stop or comment (`CARD_ORDER_KINDS`, the only kinds a card or
 * a tab's card may post), or `pm`, the PM's own words the Master Chief carries to the bound
 * session word for word. */
export const ORDER_KINDS = ['stop', 'comment', 'pm'];
export const CARD_ORDER_KINDS = ['stop', 'comment'];

/** The fields `POST /api/mission/:key` may write; anything else in its body is a 400. */
export const MISSION_FIELDS = ['title', 'cwd', 'phase', 'state', 'summary', 'waitingOn', 'next', 'prs', 'handoff', 'fire', 'queue', 'retiredAt', 'hangs'];

/** At most this many sessions work at once, and at most `MAX_ALIVE` are alive; past either,
 * a launch queues. A session waiting on the PM is alive but not working, and the PM's own
 * tab holds no slot (`liveCounts`, ADR 149). */
export const MAX_WORKING = 10;
export const MAX_ALIVE = 14;

/** A working session silent this long reads stalled. */
export const STALL_SILENCE_MS = 15 * 60 * 1000;

/** A session reserved at launch that no process has bound (no `pid`, no `id`) this long
 * after its reservation reads stalled: its start failed, and the mission may launch again.
 * A good start binds within seconds. */
export const UNBOUND_GRACE_MS = 5 * 60 * 1000;

/** A released mission leaves the default list this long after `releasedAt`. */
export const RELEASED_VISIBLE_MS = 24 * 60 * 60 * 1000;

export const MAX_SUMMARY_CHARS = 280;
export const MAX_HANDOFF_BYTES = 4096;
const MAX_PHRASE_CHARS = 280;
const MAX_TITLE_CHARS = 200;
const MAX_NAME_CHARS = 200;
const MAX_PATH_CHARS = 4096;
const MAX_URL_CHARS = 2048;
const MAX_TEXT_BYTES = 4096;
const MAX_PRS = 50;
/** How the session's agent watch recovered a hang, each with the words its card line reads. */
export const HANG_OUTCOMES = { resumed: 'resumed', replaced: 'replaced by a fresh agent', reported: 'left for the PM' };
const MAX_HANGS = 20;
const MAX_HANG_AGENT_CHARS = 80;
const UTC_ISO = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{1,3})?Z$/;
const MAX_HISTORY = 200;
const MAX_ORDERS = 200;
const MAX_BOARDS = 200;

const iso = ms => new Date(ms).toISOString();

/** A UTC ISO-8601 time to the second, milliseconds allowed, naming a date that exists:
 * `toISOString` writes the same date and time back, to the millisecond. */
export function isUtcIso(value) {
  if (typeof value !== 'string' || !UTC_ISO.test(value)) return false;
  const ms = Date.parse(value);
  return Number.isFinite(ms) && iso(ms) === value.replace(/(?:\.(\d+))?Z$/, (_, fraction = '') => `.${(fraction + '000').slice(0, 3)}Z`);
}

function refuse(message, status = 400) {
  return Object.assign(new Error(message), { status });
}

function notFound(key) {
  return refuse(`mission not found: ${key}`, 404);
}

/** True while a process with this pid exists. `EPERM` is a process this user cannot signal,
 * which still exists. Given the process's start (`procStart`), a pid the OS reused for a
 * process started at another second is not it; a start that cannot be read counts as it. */
export function pidAlive(processId, procStart) {
  try {
    process.kill(processId, 0);
  } catch (err) {
    if (err.code !== 'EPERM') return false;
  }
  if (procStart == null) return true;
  const running = processStartUtc(processId);
  return running == null || sameStart(running, procStart);
}

// --- validation -----------------------------------------------------------------------

function assertObject(value, what) {
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw refuse(`${what} must be an object`);
}

function assertOnly(obj, allowed, what) {
  for (const k of Object.keys(obj)) {
    if (!allowed.includes(k)) throw refuse(`${what} has an unknown field: ${k}`);
  }
}

function str(value, what, maxChars) {
  if (typeof value !== 'string') throw refuse(`${what} must be a string`);
  if (value.length > maxChars) throw refuse(`${what} is over ${maxChars} characters`);
  return value;
}

function bytes(value, what, maxBytes) {
  if (typeof value !== 'string') throw refuse(`${what} must be a string`);
  if (Buffer.byteLength(value, 'utf8') > maxBytes) throw refuse(`${what} is over ${maxBytes} bytes`);
  return value;
}

function oneOf(value, allowed, what) {
  if (!allowed.includes(value)) throw refuse(`${what} must be one of ${allowed.join(', ')}`);
  return value;
}

function timestamp(value, what) {
  if (typeof value !== 'string' || !Number.isFinite(Date.parse(value))) throw refuse(`${what} must be an ISO-8601 timestamp`);
  return value;
}

function prNumber(value, what) {
  if (!Number.isInteger(value) || value <= 0) throw refuse(`${what}.number must be a positive integer`);
  return value;
}

/** A PR a session lists names it, `{ repo, number, url }`. A `state` from a writer older
 * than the PR facts is still taken, checked, and dropped: the view's state is a fact. So
 * are the `head` and `checkedAt` a view adds, and its `checking`, so a list read from a
 * view writes back as it was read. */
function validatePr(pr, i) {
  const what = `prs[${i}]`;
  assertObject(pr, what);
  assertOnly(pr, ['repo', 'number', 'url', 'state', 'order', 'head', 'checkedAt'], what);
  if (pr.order !== undefined && !Number.isFinite(pr.order)) throw refuse(`${what}.order must be a number`);
  if (pr.state !== undefined) oneOf(pr.state, [...PR_STATES, PR_CHECKING], `${what}.state`);
  return {
    repo: str(pr.repo, `${what}.repo`, MAX_NAME_CHARS),
    number: prNumber(pr.number, what),
    url: str(pr.url, `${what}.url`, MAX_URL_CHARS),
    ...(pr.order !== undefined ? { order: pr.order } : {}),
  };
}

function validatePrFact(fact, i, now) {
  const what = `prs[${i}]`;
  assertObject(fact, what);
  assertOnly(fact, ['repo', 'number', 'state', 'head', 'checkedAt'], what);
  return {
    repo: str(fact.repo, `${what}.repo`, MAX_NAME_CHARS),
    number: prNumber(fact.number, what),
    state: oneOf(fact.state, PR_STATES, `${what}.state`),
    head: str(fact.head, `${what}.head`, MAX_NAME_CHARS),
    checkedAt: fact.checkedAt === undefined ? iso(now) : timestamp(fact.checkedAt, `${what}.checkedAt`),
  };
}

const prKey = pr => `${pr.repo}#${pr.number}`;

function validateHang(hang, i) {
  const what = `hangs[${i}]`;
  assertObject(hang, what);
  assertOnly(hang, ['agent', 'at', 'outcome'], what);
  str(hang.agent, `${what}.agent`, MAX_HANG_AGENT_CHARS);
  if (!hang.agent.trim()) throw refuse(`${what}.agent must not be empty`);
  if (!isUtcIso(hang.at)) throw refuse(`${what}.at must be an ISO-8601 UTC timestamp`);
  return { agent: hang.agent, at: hang.at, outcome: oneOf(hang.outcome, Object.keys(HANG_OUTCOMES), `${what}.outcome`) };
}

function wellFormedHang(hang) {
  try {
    validateHang(hang, 0);
    return true;
  } catch {
    return false;
  }
}

/** One validator per writable field; each answers the value to store, or throws a 400.
 * `null` clears an optional field and is refused on a required one. */
const FIELD_RULES = {
  title: v => {
    str(v, 'title', MAX_TITLE_CHARS);
    if (!v.trim()) throw refuse('title must not be empty');
    return v;
  },
  cwd: v => str(v, 'cwd', MAX_PATH_CHARS),
  phase: v => oneOf(v, PHASES, 'phase'),
  // `landed`, the name before released (ADR 130), is still taken, as released: a session
  // open since before the rename writes it.
  state: v => oneOf(v === 'landed' ? 'released' : v, STORED_STATES, 'state'),
  summary: v => str(v, 'summary', MAX_SUMMARY_CHARS),
  waitingOn: v => str(v, 'waitingOn', MAX_PHRASE_CHARS),
  next: v => str(v, 'next', MAX_PHRASE_CHARS),
  prs: v => {
    if (!Array.isArray(v)) throw refuse('prs must be an array');
    if (v.length > MAX_PRS) throw refuse(`prs holds over ${MAX_PRS} entries`);
    return v.map(validatePr);
  },
  handoff: v => bytes(v, 'handoff', MAX_HANDOFF_BYTES),
  fire: (v, now) => {
    assertObject(v, 'fire');
    assertOnly(v, ['at', 'by'], 'fire');
    return { at: v.at === undefined ? iso(now) : timestamp(v.at, 'fire.at'), by: oneOf(v.by, ['round', 'card'], 'fire.by') };
  },
  queue: (v, now) => {
    assertObject(v, 'queue');
    assertOnly(v, ['phase', 'prompt', 'login', 'at'], 'queue');
    return {
      phase: oneOf(v.phase, PHASES, 'queue.phase'),
      prompt: bytes(v.prompt, 'queue.prompt', MAX_TEXT_BYTES),
      ...(v.login !== undefined ? { login: str(v.login, 'queue.login', MAX_NAME_CHARS) } : {}),
      at: v.at === undefined ? iso(now) : timestamp(v.at, 'queue.at'),
    };
  },
  retiredAt: v => timestamp(v, 'retiredAt'),
  hangs: v => {
    if (!Array.isArray(v)) throw refuse('hangs must be an array');
    if (v.length > MAX_HANGS) throw refuse(`hangs holds over ${MAX_HANGS} entries`);
    return v.map(validateHang);
  },
};

const REQUIRED_FIELDS = new Set(['title', 'phase', 'state', 'prs']);

function validatePatch(patch, now) {
  assertObject(patch, 'the body');
  assertOnly(patch, MISSION_FIELDS, 'the body');
  const out = {};
  for (const [field, value] of Object.entries(patch)) {
    if (value === null) {
      if (REQUIRED_FIELDS.has(field)) throw refuse(`${field} cannot be cleared`);
      out[field] = null;
    } else {
      out[field] = FIELD_RULES[field](value, now);
    }
  }
  return out;
}

// --- the record -----------------------------------------------------------------------

function newMission(key, now, { phase = 'grill', state = 'waiting' } = {}) {
  const at = iso(now);
  return {
    key,
    title: key,
    phase,
    state,
    prs: [],
    boards: [],
    session: null,
    orders: [],
    history: [{ at, phase, state }],
    createdAt: at,
    updatedAt: at,
  };
}

/** Moves `phase` and `state`, appending to `history` when either changed, keeping
 * `releasedAt` to the moment the mission last became released, and dropping `waitingOn`
 * when the mission leaves needs-you, since what it waited on is past (ADR 130). */
function moveTo(m, { phase = m.phase, state = m.state }, now) {
  const changed = phase !== m.phase || state !== m.state;
  if (m.state === 'needs-you' && state !== 'needs-you') delete m.waitingOn;
  if (state === 'released' && (m.state !== 'released' || !m.releasedAt)) m.releasedAt = iso(now);
  if (state !== 'released') delete m.releasedAt;
  m.phase = phase;
  m.state = state;
  if (changed) {
    m.history = [...(m.history || []), { at: iso(now), phase, state }].slice(-MAX_HISTORY);
  }
}

function touch(m, now) {
  m.updatedAt = iso(now);
}

// --- the view -------------------------------------------------------------------------

/** The session bound or reserved on `m`, or null. A launch that queued leaves a record
 * holding only `ended`, the session it replaced, or `left`, the sessions that left: that is
 * no session. */
function currentSession(m) {
  const s = m.session;
  return s && (s.pid != null || s.id != null || s.startedAt) ? s : null;
}

/** What the session watcher's latest snapshot (`listed`, src/sessions.mjs `listed()`) says of
 * the bound session `s`, or null when the snapshot does not list it, no snapshot is held
 * (the watcher reads down) or `s` is a bare reservation. It lists `s` under its process (the
 * same pid and start) or under its id; `at` is the snapshot's time, `entry` the listed
 * session, and `reason` why `s` needs `/mission` again: `clear` when its process runs under
 * another id (a `/clear`, which drops the skill's hooks), `resume` when its id runs in
 * another process (a resume or respawn no launch made), else null. */
function listingOf(s, listed) {
  if (!s || !listed || isReservation(s)) return null;
  const entries = listed.sessions || [];
  const byProcess = s.pid != null ? entries.find(e => e.pid === s.pid && sameStart(e.procStart, s.procStart)) : null;
  const byId = s.id != null ? entries.find(e => e.id === s.id) : null;
  const entry = byProcess || byId;
  if (!entry) return null;
  let reason = null;
  if (byProcess && s.id != null && byProcess.id !== s.id) reason = 'clear';
  else if (!byProcess && s.pid != null && byId.pid != null && (byId.pid !== s.pid || s.procStart != null)) reason = 'resume';
  return { at: listed.at, entry, reason };
}

/** The bound process is gone, or a reservation no process bound within `UNBOUND_GRACE_MS`:
 * nothing holds the mission any more. A bound process gone while its session runs on in
 * another live process the snapshot lists (`listing`'s `resume`) is not gone: the session
 * lives, and needs only `/mission` again. */
function sessionGone(s, now, isAlive, listing = null) {
  if (s.pid != null && !isAlive(s.pid)) {
    const resumed = listing?.reason === 'resume' && listing.entry.pid != null && isAlive(listing.entry.pid);
    return !resumed;
  }
  if (s.pid != null || s.id != null) return false;
  const reserved = Date.parse(s.startedAt);
  return !Number.isFinite(reserved) || now - reserved > UNBOUND_GRACE_MS;
}

/** A working session not heard from for `STALL_SILENCE_MS`: no heartbeat, and no snapshot
 * listing it (`listing`, ADR 36), in that time. A session the snapshot lists is heard from
 * at the snapshot's time, so a director idle while its owners work, or a session whose
 * hooks a `/clear` dropped, never stalls by silence while Claude Code lists it. */
function sessionSilent(m, now, listing = null) {
  if (m.state !== 'working') return false;
  const beat = Date.parse(m.session.seenAt);
  const seen = Math.max(Number.isFinite(beat) ? beat : -Infinity, listing ? listing.at : -Infinity);
  return !Number.isFinite(seen) || now - seen > STALL_SILENCE_MS;
}

/** The mission recorded the end of its session: a grill answered Fire records `fire` and
 * stops, and a released mission's session has closed. Its process may linger, idle, but it
 * holds neither the mission nor a slot. */
function sessionFinished(m) {
  return m.state === 'released' || (m.phase === 'grill' && !!m.fire);
}

/** A session that should be running and is not heard from: gone, or silent while working.
 * A session whose mission recorded its end is expected to stop, so it never stalls. */
function sessionStalled(m, now, isAlive, listed) {
  const s = currentSession(m);
  if (!s || sessionFinished(m)) return false;
  const listing = listingOf(s, listed);
  return sessionGone(s, now, isAlive, listing) || sessionSilent(m, now, listing);
}

/** `s` still holds its mission, whatever the mission recorded: not gone, and bound by a pid
 * or heard from inside `STALL_SILENCE_MS`. */
function sessionHolds(m, s, now, isAlive, listed) {
  const listing = listingOf(s, listed);
  if (sessionGone(s, now, isAlive, listing)) return false;
  return s.pid != null || !sessionSilent(m, now, listing);
}

/** True while a session holds `m`: bound or reserved, its mission has not recorded its end,
 * and it is not gone. A reservation counts before any process binds to it, for
 * `UNBOUND_GRACE_MS`. Silence alone frees the mission only when no pid is bound: a session
 * whose process lives still holds it while it reads stalled (a long turn, or a director idle
 * while its owners run), so a successor never runs beside it. */
function hasLiveSession(m, now, isAlive, listed) {
  const s = currentSession(m);
  return !!s && !sessionFinished(m) && sessionHolds(m, s, now, isAlive, listed);
}

/** Each linked board that reads, once, with its question blocks: its summary
 * (src/store.mjs `boardSummary`), parsed only when its file changed since it was last read. */
function linkedBoards(m, home) {
  const linked = [];
  for (const link of m.boards || []) {
    let board;
    try {
      board = boardSummary(link.id, home);
    } catch {
      continue;
    }
    if (board) linked.push({ board, questions: questionBlocks(board) });
  }
  return linked;
}

/** A round still waiting on the PM: open (neither sent nor abandoned) and one that asks for
 * an answer, by a question in it or by a wait it was minted with. A round that only shows
 * something stays open for good and asks nothing. A tab card reads needs-you by the same
 * rule (src/sessions.mjs). */
export function roundWantsAnswer(round, questions) {
  if (round.status !== 'open') return false;
  if (round.awaitDeadline) return true;
  return questions.some(q => q.round === round.n);
}

/** The newest round of each session that posted on `board`. A mission's board is shared
 * (ADR 150), so one session's newer round never hides another's. Rounds are one session's
 * by `sessionMatches`: its id, or its process to the second, so a resumed session or a
 * start read with milliseconds is still one poster. A round from before rounds recorded
 * their poster is the board's first poster's. */
function sessionsNewest(board) {
  const newest = [];
  for (const r of board.rounds || []) {
    const poster = (r && r.session) || board.session || null;
    // Matched against every poster a group holds, so a session read first by its process and
    // later by its id, then resumed under that id in another process, stays one group.
    const slot = newest.find(e => e.posters.some(p => p === poster || sessionMatches(p, poster)));
    if (slot) {
      slot.round = r;
      if (!slot.posters.includes(poster)) slot.posters.push(poster);
    } else newest.push({ posters: [poster], round: r });
  }
  return new Set(newest.map(e => e.round));
}

/** The rounds of `board` that hold its mission at needs you, newest first: a session's
 * newest round (`sessionsNewest`) when it still wants an answer, and every round a hand-over
 * reopened (`reopenedAt`, ADR 151) that still does, whatever rounds its session posted since
 * (ADR 155). An older page a session left open, never reopened, is answered from its own
 * page on the board. */
function owedRounds({ board, questions }) {
  const newest = sessionsNewest(board);
  return (board.rounds || [])
    .filter(r => (r.reopenedAt || newest.has(r)) && roundWantsAnswer(r, questions))
    .sort((a, b) => b.n - a.n);
}

/** The round `m`'s card opens, `{ entry, round }`, or null: the newest of its linked boards'
 * `owedRounds`, by when it was posted. */
function waitingOf(linked) {
  let hit = null;
  for (const entry of linked) {
    const [round] = owedRounds(entry);
    if (round && (!hit || Date.parse(round.postedAt) > Date.parse(hit.round.postedAt))) hit = { entry, round };
  }
  return hit;
}

function actionsOf(linked) {
  const actions = [];
  for (const entry of linked) {
    const newest = sessionsNewest(entry.board);
    const round = owedRounds(entry).find(r => newest.has(r));
    if (!round) continue;
    for (const q of entry.questions) {
      if (q.round !== round.n || !q.action || q.widget !== 'single' || !q.options?.length) continue;
      actions.push({ kind: q.action, board: entry.board.id, round: round.n, question: q.id, choice: q.options[0].label });
    }
  }
  return actions;
}

/** The buttons `m`'s card offers: one per question carrying an `action` (Fire or Merge)
 * in a linked board's newest round of a session while it waits on the PM, the latest such
 * (ADR 155). A click answers `question` in `round` of `board` with option 0, whose label is
 * `choice`. A sent or abandoned round, or an older one, reopened or not, offers none. */
export function missionActions(m, { home = boardHome() } = {}) {
  return actionsOf(linkedBoards(m, home));
}

/** `m` carries a retired time: its `retiredAt` parses (ADR 147). */
function isRetired(m) {
  return Number.isFinite(Date.parse(m.retiredAt));
}

/** Work still open on `m`: a PR it lists that GitHub has read neither merged nor closed, a
 * PR with no fact yet counting as open, or a release step waiting, its `next` naming one
 * (`release: ...`).
 * What it last waited on is not open work: a stale `waitingOn` is what made a retired
 * mission read as asking (ADR 147). */
function hasOpenWork(m) {
  const ended = new Set((m.prFacts || []).filter(f => PR_ENDED.includes(f.state)).map(prKey));
  return (m.prs || []).some(pr => !ended.has(prKey(pr))) || (typeof m.next === 'string' && m.next.startsWith('release:'));
}

function viewState(m, linked, now, isAlive, listed) {
  if (m.state === 'released') return 'released';
  // A retired mission asks nothing and is expected to stop, whatever its rounds or its
  // session do: it waits on its open work, if any (ADR 147).
  if (isRetired(m)) return 'waiting';
  if (linked().some(entry => owedRounds(entry).length)) return 'needs-you';
  // A parked mission's session is ended on purpose: it never reads stalled.
  if (m.state === 'parked') return 'parked';
  if (sessionStalled(m, now, isAlive, listed)) return 'stalled';
  return m.state;
}

/** `{ lastSeenAt }` while the session bound or reserved on `m` is gone (`sessionGone`) and
 * the mission has neither recorded its end, retired nor parked, `lastSeenAt` being its last
 * heartbeat; else null. A retired or parked mission's session is expected to stop, as a
 * finished one's is, so its card never says it went (ADR 147). */
function goneOf(m, now, isAlive, listed) {
  const s = currentSession(m);
  if (!s || sessionFinished(m) || isRetired(m) || m.state === 'parked' || !sessionGone(s, now, isAlive, listingOf(s, listed))) return null;
  return { lastSeenAt: s.seenAt ?? s.startedAt ?? null };
}

/** `{ reason, since, id }` while the snapshot lists `m`'s bound session needing `/mission`
 * again (`listingOf`'s `reason`, `clear` or `resume`) and no beat has come from it since
 * `since`, the time a snapshot first listed it so, `id` being the id it is listed under (the
 * one to message); else null, as for a mission that recorded its end. A beat or join from the session itself rebinds its id or process, which clears it. */
function rejoinOf(m, listed) {
  const s = currentSession(m);
  const listing = listingOf(s, listed);
  if (!listing?.reason || sessionFinished(m)) return null;
  const since = listing.entry.since ?? listing.at;
  if (Date.parse(s.seenAt) >= since) return null;
  return { reason: listing.reason, since: iso(since), id: listing.entry.id };
}

/** The PRs `m` lists, each with the `state`, `head` and `checkedAt` of its latest fact.
 * Before the first, `checking` and nulls, or the `state` a PR was stored with before facts
 * existed (ADR 140): a write since then stores none, so that state is never a live
 * session's word. */
function prsOf(m) {
  const facts = new Map((m.prFacts || []).map(f => [prKey(f), f]));
  return (m.prs || []).map(({ state: stored, ...pr }) => {
    const fact = facts.get(prKey(pr));
    if (fact) return { ...pr, state: fact.state, head: fact.head, checkedAt: fact.checkedAt };
    return { ...pr, state: stored ?? PR_CHECKING, head: null, checkedAt: null };
  });
}

/** `prs` as a write lists them, each keeping the `state` its namesake in `stored` was
 * stored with before facts existed, so a list read and written back reads the same. */
function keepStoredStates(prs, stored = []) {
  const states = new Map(stored.filter(p => p.state !== undefined).map(p => [prKey(p), p.state]));
  return prs.map(pr => (states.has(prKey(pr)) ? { ...pr, state: states.get(prKey(pr)) } : pr));
}

/** `isAlive` asked once per pid: one view reads its session's process once, so its
 * `view`, `gone` and `live` cannot disagree. */
function aliveOnce(isAlive) {
  const answers = new Map();
  return pid => {
    if (!answers.has(pid)) answers.set(pid, isAlive(pid));
    return answers.get(pid);
  };
}

/** The column `m` shows in: released stays released; a retired mission waits; then a
 * board's round waiting on the PM, whatever its session is doing; then a parked mission;
 * then a stalled session; else the stored state. */
export function deriveState(m, { home = boardHome(), now = Date.now(), isAlive = pidAlive, listed = null } = {}) {
  return viewState(m, () => linkedBoards(m, home), now, isAlive, listed);
}

/** The record as a reader gets it: every stored field, `prs` with each PR's facts
 * (`prsOf`), `hangs` holding only its well-formed entries, `[]` where none was written, plus `view` (the derived state), `asking` (it reads needs-you by a session's
 * newest round, one no hand-over reopened, `owedRounds`), `waiting` (the round its card
 * opens, `{ board, round, postedAt }` by id, number and posting time, `waitingOf`, else null), `retired` (its `retiredAt` parses), `gone`
 * (`goneOf`), `live` (a session holds the mission, `hasLiveSession`), `listedAt` (the time
 * of the snapshot that lists its bound session, the heard-from time beside its own
 * `session.seenAt`, else null), `rejoin`
 * (`rejoinOf`) and `actions` (`missionActions`). `listed` is the session watcher's latest
 * snapshot, null while it reads down: then only heartbeats count, as before it. */
export function missionView(m, { home = boardHome(), now = Date.now(), isAlive = pidAlive, listed = null } = {}) {
  const linked = linkedBoards(m, home);
  const alive = aliveOnce(isAlive);
  const listing = listingOf(currentSession(m), listed);
  const view = viewState(m, () => linked, now, alive, listed);
  const waiting = waitingOf(linked);
  return {
    ...m,
    prs: prsOf(m),
    hangs: Array.isArray(m.hangs) ? m.hangs.filter(wellFormedHang) : [],
    view,
    asking: view === 'needs-you' && linked.some(entry => owedRounds(entry).some(round => !round.reopenedAt)),
    waiting: waiting && { board: waiting.entry.board.id, round: waiting.round.n, postedAt: waiting.round.postedAt },
    retired: isRetired(m),
    gone: goneOf(m, now, alive, listed),
    live: hasLiveSession(m, now, alive, listed),
    listedAt: listing ? iso(listing.at) : null,
    rejoin: rejoinOf(m, listed),
    actions: actionsOf(linked),
  };
}

/** The launch caps' counts: the missions a live session holds, and those of them working.
 * A mission held by a tab the PM runs, its bound session listed `interactive` in `listed`,
 * holds no slot: the caps meter the background sessions the Master Chief launches (ADR 149).
 * A listing matched by id alone in another process (`resume`) counts: the watcher lists one
 * process per id, so a tab there can hide the bound session still working; the tab matches
 * by process once `/mission` binds it. While the watcher reads down every live session counts. */
function liveCounts(views, listed) {
  const live = { working: 0, alive: 0 };
  for (const v of views) {
    if (!v.live || isTab(listingOf(currentSession(v), listed))) continue;
    live.alive += 1;
    // The stored state, not the view: a live session stored working still works when it
    // reads stalled (silent) or waiting (retired, ADR 147), or needs-you by a reopened
    // round (ADR 155). One whose own newest round waits on the PM holds no working slot.
    if (v.state === 'working' && !v.asking) live.working += 1;
  }
  return live;
}

const isTab = listing => listing?.entry.kind === 'interactive' && listing.reason !== 'resume';

/** A launch fits under both caps. */
const slotFree = live => live.working < MAX_WORKING && live.alive < MAX_ALIVE;

function releasedLongAgo(m, now) {
  if (m.state !== 'released') return false;
  const at = Date.parse(m.releasedAt || m.updatedAt);
  return Number.isFinite(at) && now - at >= RELEASED_VISIBLE_MS;
}

/** `GET /api/missions`: the views, newest change first, with per-column counts over the
 * missions listed, `live` counts over every mission, and `slotFree`, a launch now would not
 * queue (the caps' one home, ADR 149). A released mission is listed until
 * `RELEASED_VISIBLE_MS` after it was released, or always with `all`. A retired mission with
 * no open work is never listed, `all` or not (ADR 147): only a read by key answers it.
 * `records` are the stored records when the caller has read them already
 * (src/missions-cache.mjs). */
export function missionsOverview({ home = boardHome(), now = Date.now(), all = false, isAlive = pidAlive, records = null, listed = null } = {}) {
  const views = (records ?? listMissions(home)).map(m => missionView(m, { home, now, isAlive, listed }));
  const missions = views.filter(v => !(v.retired && !hasOpenWork(v)) && (all || !releasedLongAgo(v, now)))
    .sort((a, b) => String(b.updatedAt).localeCompare(String(a.updatedAt)));
  const counts = { needsYou: 0, working: 0, waiting: 0, stalled: 0, released: 0, queued: 0, parked: 0 };
  for (const v of missions) counts[v.view === 'needs-you' ? 'needsYou' : v.view] += 1;
  const live = liveCounts(views, listed);
  return { missions, counts, live, slotFree: slotFree(live), now: iso(now) };
}

/** `GET /api/mission/:key`: the view, or a 404. */
export function getMissionView(key, { home = boardHome(), now = Date.now(), isAlive = pidAlive, listed = null } = {}) {
  const m = readMission(key, home);
  if (!m) throw notFound(key);
  return missionView(m, { home, now, isAlive, listed });
}

// --- writes ---------------------------------------------------------------------------

/** `POST /api/mission/:key`: writes the whitelisted fields, creating the mission when it is
 * new (phase `grill`, state `waiting`, titled by its key, until the patch says otherwise).
 * Answers the stored record. */
export function upsertMission(key, patch, { home = boardHome(), now = Date.now() } = {}) {
  assertMissionKey(key);
  const fields = validatePatch(patch, now);
  const m = readMission(key, home) || newMission(key, now, {
    phase: fields.phase || 'grill',
    state: fields.state || 'waiting',
  });
  const { phase, state, ...rest } = fields;
  if (rest.prs) rest.prs = keepStoredStates(rest.prs, m.prs);
  // The move first, so a `waitingOn` the same patch sets outlives the one the move drops.
  moveTo(m, { phase, state }, now);
  for (const [field, value] of Object.entries(rest)) {
    if (value === null) delete m[field];
    else m[field] = value;
  }
  touch(m, now);
  return writeMission(m, home);
}

/** `POST /api/mission/:key/facts`: the session watcher's reading of the mission's PRs on
 * GitHub, `{ prs: [{ repo, number, state, head, checkedAt }] }`. Each fact replaces the one
 * held for its repo and number; a fact for a PR the mission does not list is dropped, and
 * so is a held one for a PR it no longer lists. `updatedAt` stays: a reading is not a
 * change the mission made. Answers the stored record. */
export function recordPrFacts(key, body, { home = boardHome(), now = Date.now() } = {}) {
  assertMissionKey(key);
  assertObject(body, 'the body');
  assertOnly(body, ['prs'], 'the body');
  if (!Array.isArray(body.prs)) throw refuse('prs must be an array');
  if (body.prs.length > MAX_PRS) throw refuse(`prs holds over ${MAX_PRS} entries`);
  const given = body.prs.map((f, i) => validatePrFact(f, i, now));
  const m = readMission(key, home);
  if (!m) throw notFound(key);
  const listed = new Set((m.prs || []).map(prKey));
  const facts = new Map((m.prFacts || []).filter(f => listed.has(prKey(f))).map(f => [prKey(f), f]));
  for (const f of given) if (listed.has(prKey(f))) facts.set(prKey(f), f);
  m.prFacts = [...facts.values()];
  return writeMission(m, home);
}

/** `POST /api/mission/:key/launch`: the one check that keeps a mission to one live session.
 * A live session already bound throws a 409 carrying it, and `silent: true` when it reads
 * stalled by silence with its process alive. Past `MAX_WORKING` working or
 * `MAX_ALIVE` alive sessions across the other missions (`liveCounts`), the mission queues with its launch
 * recorded in `queue` and answers `{ queued: true }`; else a session is reserved, the
 * mission moves to working in `phase`, and it answers `{ launch: true }`. */
export function launchMission(key, body, { home = boardHome(), now = Date.now(), isAlive = pidAlive, listed = null } = {}) {
  assertMissionKey(key);
  assertObject(body, 'the body');
  assertOnly(body, ['phase', 'login', 'prompt'], 'the body');
  const phase = oneOf(body.phase, PHASES, 'phase');
  const login = body.login === undefined ? undefined : str(body.login, 'login', MAX_NAME_CHARS);
  const prompt = body.prompt === undefined ? undefined : bytes(body.prompt, 'prompt', MAX_TEXT_BYTES);

  const m = readMission(key, home) || newMission(key, now, { phase });
  if (hasLiveSession(m, now, isAlive, listed)) {
    const silent = sessionSilent(m, now, listingOf(currentSession(m), listed));
    throw Object.assign(refuse('live', 409), { session: m.session, ...(silent ? { silent } : {}) });
  }
  // The session this launch replaces is over, finished or gone or silent, yet its process
  // may still run: its pid and id never bind the next one (`carriedFrom`).
  const carried = carriedFrom(m.session);
  const others = listMissions(home).filter(o => o.key !== key).map(o => missionView(o, { home, now, isAlive, listed }));
  const live = liveCounts(others, listed);
  const at = iso(now);
  let answer;
  if (!slotFree(live)) {
    m.queue = { phase, prompt: prompt ?? '', ...(login !== undefined ? { login } : {}), at };
    // A queued mission has no session: one kept here would read live and never dequeue.
    m.session = Object.keys(carried).length ? carried : null;
    moveTo(m, { phase, state: 'queued' }, now);
    answer = { queued: true };
  } else {
    m.session = { startedAt: at, seenAt: at, ...(login !== undefined ? { login } : {}), ...carried };
    delete m.queue;
    moveTo(m, { phase, state: 'working' }, now);
    answer = { launch: true };
  }
  touch(m, now);
  writeMission(m, home);
  return answer;
}

/** The `pid`, `procStart` and `id` of a session that ended, kept on the session launched
 * after it. */
function endedSession(s) {
  const ended = {
    ...(s.pid != null ? { pid: s.pid } : {}),
    ...(s.procStart != null ? { procStart: s.procStart } : {}),
    ...(s.id != null ? { id: s.id } : {}),
  };
  return s.pid != null || s.id != null ? ended : null;
}

/** The `ended` a session taking `previous`'s place carries: `previous` itself when a process
 * or id was bound there, else the `ended` it carried. A session that left (`leaveMission`)
 * went back to being a tab: its `ended` is not carried, so it never reads as this
 * mission's again (`leftOf` carries it as `left`, for its rounds alone). */
function endedOf(previous) {
  if (!previous) return null;
  return endedSession(previous) ?? (previous.leftAt ? null : previous.ended) ?? null;
}

/** The session `previous` names as ended, while it has not left: a session a launch replaced,
 * whose process may linger and must not take its successor's place. */
const endedOn = previous => (previous && !previous.leftAt && previous.ended) || null;

/** The `left` a record taking `previous`'s place carries: each session that left the
 * mission (`leaveMission`) whose unanswered rounds no join was handed yet, oldest first,
 * givers of those rounds to the next join and nothing more (ADR 153). `previous` passes on
 * the ones it carries, whatever it is: a record names them until a join's hand-over ran
 * clean (`leaverHandedOver`), so a session that joined carries none, and one that was bound
 * and never joined, a launch's reservation or its queue was handed nothing. The session
 * that left `previous` itself goes last, named once. */
function leftOf(previous) {
  if (!previous) return [];
  const earlier = previous.left ?? [];
  if (!previous.leftAt || !previous.ended) return earlier;
  return [...earlier.filter(s => !sessionMatches(s, previous.ended)), previous.ended];
}

/** What a record taking `previous`'s place carries of it: `ended` (`endedOf`) and `left`
 * (`leftOf`), each when there is one. */
function carriedFrom(previous) {
  const ended = endedOf(previous);
  const left = leftOf(previous);
  return { ...(ended ? { ended } : {}), ...(left.length ? { left } : {}) };
}

/** The bound session of `m` parted from the `left` it carries, for the hand-over that binds
 * `ref` there: `session` without it, as an answer shows it, and `leavers`, the sessions
 * that give their rounds. `ref` back under the id it left with gives none, its rounds being
 * its own still, and the record names it no longer; it goes on naming the rest. */
function leaversFor(m, ref) {
  const { left = [], ...session } = m.session;
  const leavers = left.filter(s => s.id !== ref.id);
  m.session = leavers.length ? { ...session, left: leavers } : session;
  return { session, leavers };
}

/** `POST /api/mission/:key/session`: binds a session, or heartbeats the one bound
 * (`seenAt` now); the bound pid under a new id is a heartbeat that takes the id, and so is
 * the bound id in a new process once the bound process is gone (a resume), taking the pid. With
 * `beat: true` it is a heartbeat only: a caller that is not the bound session
 * (`sessionMatches`), a launch's bare reservation included, is a 409
 * `{ error: 'not bound', session }` and nothing is written. A
 * different pid, or a different id when the bound session has no pid, while the bound one
 * still holds the mission (`sessionHolds`) is a second live session and throws a 409
 * carrying the bound one; once the bound one is gone, or silent with no pid, it starts a
 * fresh session, carrying what `carriedFrom` gives of the record it replaces. The pid or id of the session
 * that ended before this launch, or that left, is a 409 too: that process lingers, and must
 * not take its successor's place; that session resumed in a new process (`resumedFrom`)
 * binds, and `ended` is dropped. Answers the stored record. */
export function bindSession(key, body, { home = boardHome(), now = Date.now(), isAlive = pidAlive, listed = null } = {}) {
  assertMissionKey(key);
  assertObject(body, 'the body');
  assertOnly(body, ['pid', 'procStart', 'id', 'name', 'login', 'typed', 'beat'], 'the body');
  for (const f of ['typed', 'beat']) {
    if (body[f] !== undefined && typeof body[f] !== 'boolean') throw refuse(`${f} must be a boolean`);
  }
  const given = sessionRef(body, { needId: false });
  for (const f of ['name', 'login']) {
    if (body[f] !== undefined) given[f] = str(body[f], f, MAX_NAME_CHARS);
  }
  if (body.typed) given.typedAt = iso(now);
  const m = readMission(key, home);
  if (!m) throw notFound(key);
  const at = iso(now);
  const bound = currentSession(m);
  if (body.beat && !(bound && !isReservation(bound) && sessionMatches(bound, given))) {
    throw conflict({ error: 'not bound', session: m.session ?? null });
  }
  // The session a launch replaced, or one that left: neither binds by a plain bind again.
  const ended = m.session?.ended;
  const newPid = bound && bound.pid != null && given.pid !== undefined && given.pid !== bound.pid;
  // The bound id in a new process once the bound one is gone is that session resumed: its
  // heartbeat, which takes the new process.
  const resumed = newPid && bound.id != null && given.id === bound.id && !isAlive(bound.pid, bound.procStart);
  const otherPid = newPid && !resumed;
  // A session bound by pid is that process: its own bind under a new id (after a /clear)
  // is its heartbeat. Only a session bound by id alone is told apart by its id.
  const otherId = bound && bound.pid == null && bound.id != null && given.id !== undefined && given.id !== bound.id;
  const endedOne = ended && !resumedFrom(ended, given, isAlive)
    && ((given.pid !== undefined && given.pid === ended.pid) || (given.id !== undefined && given.id === ended.id));
  if (endedOne || ((otherPid || otherId) && sessionHolds(m, bound, now, isAlive, listed))) {
    throw Object.assign(refuse('live', 409), { session: m.session });
  }
  m.session = !bound || otherPid || otherId
    ? boundFrom(given, at, m.session)
    : heardFrom(bound, given, at);
  dropResumed(m.session, given, isAlive);
  touch(m, now);
  return writeMission(m, home);
}

// --- binding by session id (ADR 141) ---------------------------------------------------

/** A session as a caller names itself: `id` (its agent session id, which a `/clear`
 * changes), and its process as `pid` and `procStart` (which a `/clear` keeps). */
function sessionRef(body, { needId }) {
  const ref = {};
  if (body.id !== undefined || needId) ref.id = str(body.id, 'id', MAX_NAME_CHARS);
  if (needId && !ref.id) throw refuse('id must not be empty');
  if (body.pid !== undefined) {
    if (!Number.isInteger(body.pid) || body.pid <= 0) throw refuse('pid must be a positive integer');
    ref.pid = body.pid;
  }
  if (body.procStart !== undefined) ref.procStart = timestamp(body.procStart, 'procStart');
  return ref;
}

/** Two process starts name one second (`...:15Z`, `...:15.000Z` and `...:15.400Z` alike):
 * a watcher's reading and a shim's may differ in their milliseconds. Anything but two
 * strings is no match. */
export function sameStart(a, b) {
  if (typeof a !== 'string' || typeof b !== 'string') return false;
  return Math.floor(Date.parse(a) / 1000) === Math.floor(Date.parse(b) / 1000);
}

/** `ref` names the session `s`: by its id, or by its process, the same pid with the same
 * process start. A pid alone names no one: the OS reuses a dead session's pid, and only the
 * start tells the two apart. */
export function sessionMatches(s, ref) {
  if (!s || !ref) return false;
  if (s.id != null && ref.id != null && s.id === ref.id) return true;
  return s.pid != null && s.pid === ref.pid && sameStart(s.procStart, ref.procStart);
}

/** `ref` is the session `m` records as ended: it left, was taken over, or a launch replaced
 * it, and no launch has run since it left. */
export function endedHere(m, ref) {
  return sessionMatches(m?.session?.ended, ref);
}

/** `ref` is the session bound to `m`: matched, and not a launch's bare reservation. A
 * released mission's session still is, until another binds. */
export function boundTo(m, ref) {
  const s = m && currentSession(m);
  return !!s && !isReservation(s) && sessionMatches(s, ref);
}

/** The session ids `m` records, its session's and the one it names as ended, left or not,
 * that it has moved on from: every one once it is released, else each but the id bound now
 * while another id holds it (ADR 147). A launch's bare reservation is no other session yet
 * (`mission-launch --resume <id>` reserves before that id binds again), so with it, with no
 * session now (one left, or a launch queued) or with one bound by its pid alone, none. */
export function sessionsMovedOn(m) {
  const s = m && m.session;
  if (!s || typeof s !== 'object') return [];
  const ids = [s.id, s.ended?.id].filter(id => typeof id === 'string' && id);
  if (m.state === 'released') return ids;
  const current = currentSession(m);
  return current?.id != null ? ids.filter(id => id !== current.id) : [];
}

/** `ref` is the session `ended` names resumed in a new process, not that process lingering:
 * the same id, a process told apart from `ended`'s, and `ended`'s gone. A pid the OS reused
 * (the same pid, another start) is a new process whose predecessor is gone; another pid
 * counts once `ended`'s process is gone, its pid running no longer or, with `ended`'s start
 * known, running a process started at another second. Without both pids, or with the same
 * pid and no start to tell them apart, it is the ended process. `mission-launch --resume`
 * resumes a session this way after stopping its old process. */
function resumedFrom(ended, ref, isAlive) {
  if (!ended || ended.id == null || ref.id !== ended.id || ended.pid == null || ref.pid == null) return false;
  if (ref.pid === ended.pid) return ended.procStart != null && ref.procStart != null && !sameStart(ended.procStart, ref.procStart);
  return !isAlive(ended.pid, ended.procStart);
}

/** The bound session `s` heard from again as `ref`: `ref`'s fields over its own, its process
 * start `ref`'s alone once `ref` names another pid, so a start never outlives its process. A
 * bind or beat from the bound id carrying a start fills one a record bound without it. */
function heardFrom(s, ref, at) {
  const { procStart, ...rest } = s;
  const keepStart = procStart != null && (ref.pid === undefined || ref.pid === s.pid);
  return { ...rest, ...(keepStart ? { procStart } : {}), ...ref, seenAt: at };
}

/** Drops `session.ended` once `ref`, now bound there, is that session resumed
 * (`resumedFrom`): it is the mission's session again, and an `ended` naming its id would
 * refuse its every beat. */
function dropResumed(session, ref, isAlive) {
  if (session.ended && resumedFrom(session.ended, ref, isAlive)) delete session.ended;
}

/** `s` in the process it runs in now: the one the snapshot lists its id under once its own
 * process is gone (`listingOf`'s `resume`), so a session ended there is refused in that
 * process too, never read as resumed (`resumedFrom`). */
function runningAs(s, listed, isAlive) {
  const listing = listingOf(s, listed);
  if (listing?.reason !== 'resume' || isAlive(s.pid)) return s;
  return { ...s, pid: listing.entry.pid, procStart: listing.entry.procStart };
}

const MAX_DROPPED_TAKEOVERS = 8;

const askerOf = t => ({ id: t.by, ...(t.pid !== undefined ? { pid: t.pid } : {}), ...(t.procStart !== undefined ? { procStart: t.procStart } : {}) });

/** Ends `m`'s pending takeover as `ref` binds there or asks for it: an asker other than
 * `ref` is kept in `droppedTakeovers`, dropped `at`, so its binding tells it its wait is
 * over (`bindingFor`); `ref`'s own entry there goes. */
function dropTakeover(m, ref, at) {
  const t = m.takeover;
  delete m.takeover;
  const dropped = (m.droppedTakeovers || []).filter(d => !sessionMatches(askerOf(d), ref));
  if (t && !sessionMatches(askerOf(t), ref)) dropped.push({ ...t, at });
  if (dropped.length) m.droppedTakeovers = dropped.slice(-MAX_DROPPED_TAKEOVERS);
  else delete m.droppedTakeovers;
}

/** A reservation `launchMission` made that no process has bound yet. */
const isReservation = s => s.pid == null && s.id == null;

function boundFrom(ref, at, previous) {
  return { ...ref, startedAt: at, seenAt: at, ...carriedFrom(previous) };
}

/** A join or leave refused: 409 with its own answer. */
function conflict(answer) {
  return Object.assign(refuse(answer.error, 409), { answer });
}

/** `POST /api/mission/:key/join`: a session names itself (`id`, its process as `pid` and
 * `procStart`) the one working the mission, creating the mission when it is new. It binds,
 * answering `{ status: 200, bound: true, session }`, when no session holds the mission
 * (`hasLiveSession`), when the bound one is this session (its id, or its process under a new
 * id after a `/clear`, which takes the id), or when the mission holds only a launch's
 * reservation. Another live session bound is a 409 `{ error: 'live', session }`; with
 * `takeover: true` it is recorded as `takeover: { by, at }` and answers
 * `{ status: 202, takeover: 'pending', session }`, the bound session told through
 * `bindingFor` to finish its step and leave; with `now: true` beside it, it binds at once, a
 * fresh bind whose `ended` is the bound session as it runs now (`runningAs`), replaced as a
 * launch replaces one. A fresh bind moves the mission to working, in
 * `phase` when given, and clears any takeover, an asker other than the session bound kept as
 * dropped (`dropTakeover`), as is one a later asker replaces; so does the bound session joining its
 * released or parked mission again. Two joins are refused whatever holds the mission: the session a
 * launch replaced (`ended`, not left), a 409 `{ error: 'ended', session }`, unless it is
 * that session resumed in a new process (`resumedFrom`), which binds and drops `ended`; and a session
 * bound to another mission (`bindingFor`'s rule), its own released mission's rejoin
 * included, a 409 `{ error: 'bound elsewhere', mission, session }` naming it, so one
 * session is never two missions'. A 200 also answers `leavers`, the sessions that left the
 * mission and whose rounds no join was handed yet (`leftOf`): the givers of the rounds they
 * left unanswered (ADR 153). The record goes on naming them as `left`, and each 200 join
 * answering them, until their rounds were handed over (`leaverHandedOver`); the answer's
 * `session` never carries them. One back under the id it left with is not among them, and
 * the record drops it here (`leaversFor`). */
export function joinMission(key, body, { home = boardHome(), now = Date.now(), isAlive = pidAlive, listed = null } = {}) {
  assertMissionKey(key);
  assertObject(body, 'the body');
  assertOnly(body, ['id', 'pid', 'procStart', 'phase', 'takeover', 'now'], 'the body');
  const ref = sessionRef(body, { needId: true });
  const phase = body.phase === undefined ? undefined : oneOf(body.phase, PHASES, 'phase');
  for (const f of ['takeover', 'now']) {
    if (body[f] !== undefined && typeof body[f] !== 'boolean') throw refuse(`${f} must be a boolean`);
  }
  if (body.now && !body.takeover) throw refuse('now needs takeover: true');
  const m = readMission(key, home) || newMission(key, now, { phase: phase || 'grill', state: 'working' });
  const at = iso(now);
  const bound = currentSession(m);
  const rejoin = bound && !isReservation(bound) && sessionMatches(bound, ref);
  if (!rejoin) {
    const ended = endedOn(m.session);
    if (sessionMatches(ended, ref) && !resumedFrom(ended, ref, isAlive)) throw conflict({ error: 'ended', session: m.session });
  }
  // A rejoin too: the session still bound to its released mission may since have joined
  // another, and reviving the released one would bind it twice.
  const held = listMissions(home).find(o => o.key !== key && o.state !== 'released' && boundTo(o, ref));
  if (held) throw conflict({ error: 'bound elsewhere', mission: held.key, session: held.session });
  let answer;
  if (rejoin) {
    m.session = heardFrom(bound, ref, at);
    if (m.state === 'released' || m.state === 'parked') moveTo(m, { phase: phase || m.phase, state: 'working' }, now);
    else if (phase && phase !== m.phase) moveTo(m, { phase }, now);
    answer = { status: 200, bound: true, session: m.session };
  } else if (bound && isReservation(bound) && hasLiveSession(m, now, isAlive, listed)) {
    m.session = { ...bound, ...ref, seenAt: at };
    dropResumed(m.session, ref, isAlive);
    dropTakeover(m, ref, at);
    moveTo(m, { phase: phase || m.phase, state: 'working' }, now);
    answer = { status: 200, bound: true, session: m.session };
  } else if (bound && body.now && hasLiveSession(m, now, isAlive, listed)) {
    m.session = boundFrom(ref, at, runningAs(m.session, listed, isAlive));
    dropTakeover(m, ref, at);
    delete m.queue;
    moveTo(m, { phase: phase || m.phase, state: 'working' }, now);
    answer = { status: 200, bound: true, session: m.session };
  } else if (bound && hasLiveSession(m, now, isAlive, listed)) {
    if (!body.takeover) throw conflict({ error: 'live', session: m.session });
    // The latest asker is the one bound at the leave; one asking again keeps its first `at`.
    const since = m.takeover?.by === ref.id ? m.takeover.at : at;
    dropTakeover(m, ref, at);
    m.takeover = { by: ref.id, ...(ref.pid !== undefined ? { pid: ref.pid } : {}), ...(ref.procStart !== undefined ? { procStart: ref.procStart } : {}), at: since };
    answer = { status: 202, takeover: 'pending', session: m.session };
  } else {
    m.session = boundFrom(ref, at, m.session);
    dropResumed(m.session, ref, isAlive);
    dropTakeover(m, ref, at);
    delete m.queue;
    moveTo(m, { phase: phase || m.phase, state: 'working' }, now);
    answer = { status: 200, bound: true, session: m.session };
  }
  // The sessions that left before this one bound give their rounds at this join, and stay
  // on the record until those were handed over, so a hand-over that failed is made again at
  // the next join.
  if (answer.status === 200) {
    const { session, leavers } = leaversFor(m, ref);
    answer.session = session;
    if (leavers.length) answer.leavers = leavers;
  }
  touch(m, now);
  writeMission(m, home);
  return answer;
}

/** Drops `session.left` from mission `key`'s record: the join and leave routes', once the
 * rounds of each session that left were handed over on every board the mission links (ADR 153). */
export function leaverHandedOver(key, { home = boardHome() } = {}) {
  const m = readMission(key, home);
  if (!m || !m.session || !m.session.left) return;
  delete m.session.left;
  writeMission(m, home);
}

/** `POST /api/mission/:key/leave`: the bound session lets the mission go. With a takeover
 * pending, the session that asked for it is bound in its place and `takeover` cleared,
 * answering `{ left: true, session }` with the new session, and `leavers` as a join does
 * when the record it leaves carried any (`leaversFor`); else the mission holds
 * `session: { ended, leftAt }`, with the `left` it carried, and, stored working, moves to
 * waiting, answering `{ left: true, session: null }`. A session that left is no longer the
 * mission's: it reads as a tab again (src/sessions.mjs `deriveTabs`), and the next join is
 * handed the rounds it left unanswered (`leftOf`, ADR 153). Any other session is a 409
 * `{ error: 'not bound', session }`. */
export function leaveMission(key, body, { home = boardHome(), now = Date.now() } = {}) {
  assertMissionKey(key);
  assertObject(body, 'the body');
  assertOnly(body, ['id', 'pid', 'procStart'], 'the body');
  const ref = sessionRef(body, { needId: true });
  const m = readMission(key, home);
  if (!m) throw notFound(key);
  const bound = currentSession(m);
  if (!boundTo(m, ref)) throw conflict({ error: 'not bound', session: m.session ?? null });
  const at = iso(now);
  const t = m.takeover;
  let answer = { left: true, session: null };
  if (t) {
    const next = askerOf(t);
    m.session = boundFrom(next, at, bound);
    dropTakeover(m, next, at);
    moveTo(m, { state: 'working' }, now);
    const { session, leavers } = leaversFor(m, next);
    answer = { left: true, session, ...(leavers.length ? { leavers } : {}) };
  } else {
    const left = leftOf(bound);
    m.session = { ended: endedSession(bound), leftAt: at, ...(left.length ? { left } : {}) };
    if (m.state === 'working') moveTo(m, { state: 'waiting' }, now);
  }
  touch(m, now);
  writeMission(m, home);
  return answer;
}

/** The pm orders on `m` its session has not marked seen, oldest first. */
const unseenOrders = m => (m.orders || []).filter(o => o.kind === 'pm' && !o.ackedAt);

/** `GET /api/binding`: the mission `ref` (`{ id, pid?, procStart? }`) is bound to among the
 * stored `records`, with its pending `takeover` (`{ by, at }`), its pm orders not yet seen,
 * its `handoff`, its `rejoin` (`rejoinOf`, read off `listed`, the watcher's latest
 * snapshot) and `reopened`, the rounds reopened under it as its latest join or takeover
 * recorded them (`recordReopened`), less any since sent or closed; all null and empty when it is bound to none,
 * save `takeoverDropped`, the takeover it asked for and no longer waits on (`droppedFor`). A released mission, a launch's
 * bare reservation and a session that left bind no one. A plain scan of the records and the
 * snapshot in memory, no process read, and a board read only for a reopened round: a hook
 * asks it every minute (src/bindings.mjs keeps the records). */
export function bindingFor(records, ref, { listed = null, home = boardHome() } = {}) {
  let hit = null;
  for (const m of records) {
    if (m.state === 'released' || !boundTo(m, ref)) continue;
    if (!hit || String(m.session.seenAt) > String(hit.session.seenAt)) hit = m;
  }
  if (!hit) return { key: null, takeover: null, takeoverDropped: droppedFor(records, ref), orders: [], handoff: null, rejoin: null, reopened: [] };
  return {
    key: hit.key,
    takeover: hit.takeover ? { by: hit.takeover.by, at: hit.takeover.at } : null,
    takeoverDropped: null,
    orders: unseenOrders(hit),
    handoff: hit.handoff ?? null,
    rejoin: rejoinOf(hit, listed),
    reopened: (hit.session.reopened ?? []).filter(entry => stillOwed(entry, home)),
  };
}

/** The latest takeover `ref` asked for among `records` that was dropped (`dropTakeover`), as
 * `{ key, at }`, or null. */
function droppedFor(records, ref) {
  let latest = null;
  for (const m of records) {
    for (const d of m.droppedTakeovers || []) {
      if (sessionMatches(askerOf(d), ref) && (!latest || String(d.at) > String(latest.at))) latest = { key: m.key, at: d.at };
    }
  }
  return latest;
}

/** Round `round` of board `board` still wants an answer (`roundWantsAnswer`). */
function stillOwed({ board: id, round: n }, home) {
  let board;
  try {
    board = readBoard(id, home);
  } catch {
    return false;
  }
  const round = board?.rounds?.find(r => r.n === n);
  return !!round && roundWantsAnswer(round, questionBlocks(board));
}

/** Records on mission `key`'s bound session the rounds reopened under it and still waiting
 * (ADR 151), as its join or the takeover that bound it found them: what `bindingFor` answers
 * as `reopened`, which reads no board. Each is stored as `{ board, round, awaitDeadline }`
 * and nothing else of what it is given: a mission record holds no round's text, and no url,
 * which is the origin of whoever asks. None drops the field. A mission with no session bound
 * records nothing. */
export function recordReopened(key, reopened, { home = boardHome() } = {}) {
  const m = readMission(key, home);
  const s = m && currentSession(m);
  if (!s || (!reopened.length && !s.reopened)) return;
  if (reopened.length) s.reopened = reopened.map(({ board, round, awaitDeadline }) => ({ board, round, awaitDeadline }));
  else delete s.reopened;
  writeMission(m, home);
}

/** `POST /api/mission/:key/order`: appends an order and answers it. A card posts a stop or
 * a comment (`by: 'card'`); the Master Chief posts `pm`, the PM's words for the session
 * (`by: 'master-chief'`). A comment and a pm order need their `text`. */
export function addOrder(key, body, { home = boardHome(), now = Date.now() } = {}) {
  assertMissionKey(key);
  assertObject(body, 'the body');
  assertOnly(body, ['kind', 'text'], 'the body');
  const kind = oneOf(body.kind, ORDER_KINDS, 'kind');
  const text = body.text === undefined ? undefined : bytes(body.text, 'text', MAX_TEXT_BYTES);
  if (kind !== 'stop' && !(text && text.trim())) throw refuse(`a ${kind} order needs its text`);
  const m = readMission(key, home);
  if (!m) throw notFound(key);
  const by = kind === 'pm' ? 'master-chief' : 'card';
  const order = { id: `o_${randomBytes(8).toString('hex')}`, kind, ...(text !== undefined ? { text } : {}), at: iso(now), by };
  m.orders = [...(m.orders || []), order].slice(-MAX_ORDERS);
  touch(m, now);
  writeMission(m, home);
  return order;
}

/** Sets `field` on order `id` of mission `key` to now, once; a repeat keeps the first. `check`
 * runs on the record before the write. Answers the order. */
function markOrder(key, id, field, { home, now, check = () => {} }) {
  assertMissionKey(key);
  const m = readMission(key, home);
  if (!m) throw notFound(key);
  const order = (m.orders || []).find(o => o.id === id);
  if (!order) throw refuse(`order not found: ${id}`, 404);
  check(m);
  if (!order[field]) {
    order[field] = iso(now);
    touch(m, now);
    writeMission(m, home);
  }
  return order;
}

/** `POST /api/mission/:key/order/:id/ack`: the Master Chief relayed the order; sets
 * `relayedAt` once. Answers the order. */
export function ackOrder(key, id, { home = boardHome(), now = Date.now() } = {}) {
  return markOrder(key, id, 'relayedAt', { home, now });
}

/** `POST /api/mission/:key/order/:id/seen`: the bound session acknowledges the order, by its
 * id or its process; sets `ackedAt` once, the mark the card shows. Another session is a 409
 * `{ error: 'not bound', session }`. Answers the order. */
export function seenOrder(key, id, body, { home = boardHome(), now = Date.now() } = {}) {
  assertObject(body, 'the body');
  assertOnly(body, ['id', 'pid', 'procStart'], 'the body');
  const ref = sessionRef(body, { needId: true });
  return markOrder(key, id, 'ackedAt', {
    home, now,
    check: m => {
      if (!boundTo(m, ref)) throw conflict({ error: 'not bound', session: m.session ?? null });
    },
  });
}

/** `POST /api/mission/:key/order/:id/resent`: the Master Chief sent an unseen order once
 * more; sets `resentAt` once, so it is never sent a third time. Answers the order. */
export function resentOrder(key, id, { home = boardHome(), now = Date.now() } = {}) {
  return markOrder(key, id, 'resentAt', { home, now });
}

/** True when `round` of `board`, as just submitted, answered a `single` question carrying
 * `action: 'fire'` with option 0. Any other pick, or a round with no such question, fires
 * nothing. */
export function roundFired(board, round) {
  const questions = questionBlocks(board).filter(q => q.round === round);
  if (questions.some(q => board.answers?.[q.id]?.note?.trim())) return false;
  if ((board.comments || []).some(c => c.round === round)) return false;
  return questions.some(q => {
    if (q.action !== 'fire' || q.widget !== 'single' || !q.options?.length) return false;
    const answer = board.answers?.[q.id];
    return !!answer && answer.status === 'answered' && answer.choice === q.options[0].label;
  });
}

/** A submit that fired its round (`roundFired`): records `fire: { at, by }` on the board's
 * mission, `by` being `'card'` for a click on the mission's card and `'round'` for a Send or
 * a relay. Answers the stored record, or null
 * when the round fired nothing or the board has no mission. */
export function recordFire(board, round, by, { home = boardHome(), now = Date.now() } = {}) {
  if (!board.mission || !roundFired(board, round)) return null;
  return upsertMission(board.mission, { fire: { by } }, { home, now });
}

/** The board mission `key`'s sessions post on (ADR 150): the latest board it links that is
 * still in the store, so a mission that already holds several continues on its newest.
 * Null for a mission with none, or none left, and for a mission not stored. */
export function missionBoardId(key, { home = boardHome() } = {}) {
  const m = readMission(key, home);
  const links = (m && m.boards) || [];
  for (let i = links.length - 1; i >= 0; i--) {
    if (boardExists(links[i].id, home)) return links[i].id;
  }
  return null;
}

/** A board posted with `mission: <key>`: appends `{ id, url, at }` to the mission's `boards`
 * (a board already listed moves to the end, so the last entry is the latest board), making
 * a stub mission when there is none. With `create: false`, the link of a board that only
 * carries its mission from an earlier round, a mission no longer stored (pruned) is left
 * gone and the answer is null. Answers the stored record. */
export function linkBoard(key, { id, url }, { home = boardHome(), now = Date.now(), create = true } = {}) {
  assertMissionKey(key);
  const m = readMission(key, home) || (create ? newMission(key, now) : null);
  if (!m) return null;
  m.boards = [...(m.boards || []).filter(b => b.id !== id), { id, url, at: iso(now) }].slice(-MAX_BOARDS);
  touch(m, now);
  return writeMission(m, home);
}
