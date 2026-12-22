// The sessions a watcher reports, held in memory: every agent session running on this Mac
// that no mission launched (a tab the PM started by hand, a background job), so the
// home views can count and show it beside the missions (ADR 131).
//
// The board never finds a session itself. A watcher outside it (for Claude Code, one that
// reads Claude's own session list) posts a full snapshot to `POST /api/sessions` every
// `intervalMs`, and each snapshot replaces the last whole. That keeps the board
// agent-neutral, as the missions ledger is: nothing here reads an agent's folder or knows
// which agent a session runs, and any agent's watcher could post the same shape. The same
// snapshot tells the missions a bound session still runs (`listed()`, ADR 36), and whether it
// works: ids, pids, process starts, kind, status and what still runs, never a name.
//
// Nothing here reaches disk. A session's `name` is its first prompt and may carry case
// content, and a blocked job's `reason` may too, so both live only in this process: never
// in the store, a board record, a missions record, a log line or a notification, and gone
// when the session leaves a snapshot or the daemon restarts. A refusal names the field and
// the entry's index, never a value.
//
// A watcher that stops posting reads down once two intervals pass with no snapshot,
// counted from the last one or from this list's creation (the daemon's start) when none
// came; the list is dropped then, so a dead watcher never leaves stale cards up.
//
// A round links to its session through the board it sits on: the post that minted it
// names its session by pid and process start (`session: { pid, procStart }`), and the
// daemon keeps `session: { pid, procStart, id }` on the board, `id` resolved here when one
// listed session matches both. A pid alone never matches: a pid the OS reuses has another
// start time, so it never inherits a round or revives a card.

import { handStartedListed, isUtcIso, sameStart, sessionsMovedOn } from './missions.mjs';
import { owedRounds, questionBlocks } from './badge.mjs';
import { folderName } from './boards-list.mjs';

/** The interval assumed before any snapshot names one: a fresh daemon reads the watcher
 * down two of these after its start when nothing has posted. */
export const DEFAULT_INTERVAL_MS = 30_000;
const MIN_INTERVAL_MS = 1_000;
const MAX_INTERVAL_MS = 10 * 60 * 1000;

/** At most this many sessions in one snapshot; more is a 400. */
export const MAX_SESSIONS = 100;

/** A name or reason longer than this is cut to it rather than refused: both are the
 * agent's own text (a first prompt can run to pages), and refusing the snapshot for one
 * long prompt would blank every card. A card shows a line of either. */
export const MAX_NAME_CHARS = 200;
export const MAX_REASON_CHARS = 300;

const MAX_PATH_CHARS = 4096;

export const SESSION_KINDS = ['interactive', 'bg'];
export const SESSION_STATUSES = ['busy', 'idle', 'blocked'];
export const BLOCKED_ON = ['usage-limit', 'browser-sign-in', 'question'];
export const ENDED_TAB_MS = 24 * 60 * 60 * 1000;
const SESSION_FIELDS = ['id', 'pid', 'procStart', 'kind', 'jobId', 'cwd', 'login', 'name', 'status', 'reason', 'blockedOn', 'lastActiveAt', 'running'];
const RUNNING_FIELDS = ['agents', 'commands'];

/** A session id is held to a path-safe pattern, as a board id and a mission key are. Claude's are UUIDs. */
export const SAFE_SESSION_ID = /^[A-Za-z0-9][A-Za-z0-9_-]{0,127}$/;
const SAFE_JOB_ID = /^[A-Za-z0-9][A-Za-z0-9_-]{0,63}$/;

const iso = ms => new Date(ms).toISOString();

/** One listed session in one process: a `/clear` (a new id) or a resume (a new process) is
 * another, listed afresh. */
const listKey = s => `${s.id}|${s.pid}|${s.procStart}`;

function refuse(message, status = 400) {
  return Object.assign(new Error(message), { status });
}

function isObject(value) {
  return !!value && typeof value === 'object' && !Array.isArray(value);
}

function validPid(value) {
  return Number.isInteger(value) && value > 0;
}

// --- validation -----------------------------------------------------------------------

function optionalString(value, what, maxChars, { cut = false } = {}) {
  if (value === undefined || value === null) return null;
  if (typeof value !== 'string') throw refuse(`${what} must be a string or null`);
  if (value.length <= maxChars) return value;
  if (cut) return value.slice(0, maxChars);
  throw refuse(`${what} is over ${maxChars} characters`);
}

/** What a session started that still runs, `{ agents, commands }`, or null for a count of
 * nothing, as for a watcher that sends none. */
function validateRunning(value, what) {
  if (value === undefined || value === null) return null;
  if (!isObject(value)) throw refuse(`${what} must be an object or null`);
  for (const k of Object.keys(value)) {
    if (!RUNNING_FIELDS.includes(k)) throw refuse(`${what} has an unknown field`);
  }
  for (const k of RUNNING_FIELDS) {
    if (!Number.isSafeInteger(value[k]) || value[k] < 0) throw refuse(`${what}.${k} must be an integer of 0 or more`);
  }
  return value.agents || value.commands ? { agents: value.agents, commands: value.commands } : null;
}

function validateEntry(entry, i) {
  const what = `sessions[${i}]`;
  if (!isObject(entry)) throw refuse(`${what} must be an object`);
  for (const k of Object.keys(entry)) {
    if (!SESSION_FIELDS.includes(k)) throw refuse(`${what} has an unknown field`);
  }
  if (typeof entry.id !== 'string' || !SAFE_SESSION_ID.test(entry.id)) throw refuse(`${what}.id must match ${SAFE_SESSION_ID}`);
  const processId = entry.pid ?? null;
  const procStart = entry.procStart ?? null;
  if (processId !== null && !validPid(processId)) throw refuse(`${what}.pid must be a positive integer or null`);
  if (procStart !== null && !isUtcIso(procStart)) throw refuse(`${what}.procStart must be a UTC ISO-8601 timestamp or null`);
  if ((processId === null) !== (procStart === null)) throw refuse(`${what}.pid and procStart are both set or both null`);
  if (!SESSION_KINDS.includes(entry.kind)) throw refuse(`${what}.kind must be one of ${SESSION_KINDS.join(', ')}`);
  if (!SESSION_STATUSES.includes(entry.status)) throw refuse(`${what}.status must be one of ${SESSION_STATUSES.join(', ')}`);
  // A session with no process is a background job still blocked on its reason; anything
  // else without one has ended and is no card.
  if (processId === null && !(entry.kind === 'bg' && entry.status === 'blocked')) throw refuse(`${what}.pid may be null only for a blocked bg job`);
  const jobId = entry.jobId ?? null;
  if (jobId !== null && (typeof jobId !== 'string' || !SAFE_JOB_ID.test(jobId))) throw refuse(`${what}.jobId must match ${SAFE_JOB_ID} or be null`);
  if (typeof entry.cwd !== 'string' || !entry.cwd.startsWith('/') || entry.cwd.length > MAX_PATH_CHARS) {
    throw refuse(`${what}.cwd must be an absolute path of at most ${MAX_PATH_CHARS} characters`);
  }
  const blockedOn = entry.blockedOn ?? null;
  if (blockedOn !== null && !BLOCKED_ON.includes(blockedOn)) throw refuse(`${what}.blockedOn must be one of ${BLOCKED_ON.join(', ')} or null`);
  if (blockedOn !== null && entry.status !== 'blocked') throw refuse(`${what}.blockedOn may be set only on a blocked session`);
  const lastActiveAt = entry.lastActiveAt ?? null;
  if (lastActiveAt !== null && !isUtcIso(lastActiveAt)) throw refuse(`${what}.lastActiveAt must be a UTC ISO-8601 timestamp or null`);
  return {
    id: entry.id,
    pid: processId,
    procStart,
    kind: entry.kind,
    jobId,
    cwd: entry.cwd,
    login: optionalString(entry.login, `${what}.login`, MAX_PATH_CHARS),
    name: optionalString(entry.name, `${what}.name`, MAX_NAME_CHARS, { cut: true }),
    status: entry.status,
    reason: optionalString(entry.reason, `${what}.reason`, MAX_REASON_CHARS, { cut: true }),
    blockedOn,
    lastActiveAt,
    running: validateRunning(entry.running, `${what}.running`),
  };
}

/** `POST /api/sessions`'s body as the list holds it, or a 400 naming what is wrong and
 * never a value: `{ intervalMs, sessions }`, at most `MAX_SESSIONS`, ids unique. */
export function validateSnapshot(body) {
  if (!isObject(body)) throw refuse('the body must be an object');
  for (const k of Object.keys(body)) {
    if (k !== 'intervalMs' && k !== 'sessions') throw refuse('the body has an unknown field');
  }
  const { intervalMs, sessions } = body;
  if (!Number.isInteger(intervalMs) || intervalMs < MIN_INTERVAL_MS || intervalMs > MAX_INTERVAL_MS) {
    throw refuse(`intervalMs must be an integer from ${MIN_INTERVAL_MS} to ${MAX_INTERVAL_MS}`);
  }
  if (!Array.isArray(sessions)) throw refuse('sessions must be an array');
  if (sessions.length > MAX_SESSIONS) throw refuse(`sessions holds over ${MAX_SESSIONS} entries`);
  const entries = sessions.map(validateEntry);
  const ids = new Set();
  entries.forEach((e, i) => {
    if (ids.has(e.id)) throw refuse(`sessions[${i}].id repeats an earlier entry's`);
    ids.add(e.id);
  });
  return { intervalMs, sessions: entries };
}

/** A board post's `session`, `{ pid, procStart }` and nothing else, or a 400. */
export function validateSessionRef(value) {
  if (!isObject(value)) throw refuse('session must be an object');
  for (const k of Object.keys(value)) {
    if (k !== 'pid' && k !== 'procStart') throw refuse('session has an unknown field');
  }
  if (!validPid(value.pid)) throw refuse('session.pid must be a positive integer');
  if (!isUtcIso(value.procStart)) throw refuse('session.procStart must be a UTC ISO-8601 timestamp');
  return { pid: value.pid, procStart: value.procStart };
}

// --- the board's session --------------------------------------------------------------

/** Records the posting session on `board`, from a post's validated `ref` and the `id` the
 * list resolved for it (null when no listed session matched). A board keeps the session
 * that first posted to it:
 *
 *  - a board with none takes `{ pid, procStart, id }`;
 *  - a board whose session has no id yet takes one from a later post by the same process
 *    (same pid and start), once the watcher lists it;
 *  - a board whose session has an id takes a new pid and start from a post resolved to that
 *    same id (the session resumed in a new process), and a new id from a post by the same
 *    process (the session resumed in place, `/resume` inside one process);
 *  - any other post leaves it as it was. The post itself still lands: which session a board
 *    belongs to is the card's business, never a reason to refuse a round. */
export function bindBoardSession(board, ref, id) {
  const held = board.session;
  if (!isObject(held)) {
    board.session = { pid: ref.pid, procStart: ref.procStart, id: id ?? null };
    return;
  }
  if (held.id == null) {
    if (id && held.pid === ref.pid && sameStart(held.procStart, ref.procStart)) held.id = id;
    return;
  }
  if (!id) return;
  if (id === held.id) {
    held.pid = ref.pid;
    held.procStart = ref.procStart;
  } else if (held.pid === ref.pid && sameStart(held.procStart, ref.procStart)) {
    held.id = id;
  }
}

// --- the list -------------------------------------------------------------------------

/** The in-memory list, one per daemon (per request handler, as everything else there).
 * `now` is its clock. `onChange` runs when what a reader sees moved: the sessions a
 * snapshot lists, or the watcher going down; never for a snapshot that repeats
 * the last one.
 *
 * `version` moves with every such change, for the missions cache's fingerprint. */
export function createSessionList({ now = Date.now, onChange = () => {} } = {}) {
  const startedAt = now();
  let lastAt = null;
  let intervalMs = DEFAULT_INTERVAL_MS;
  let sessions = [];
  let firstListed = new Map(); // `listKey` -> when a snapshot first listed it (ms)
  let version = 0;
  let timer = null;
  let lastPrint = '[]';
  let downPublished = false;

  const downAt = () => (lastAt ?? startedAt) + 2 * intervalMs;
  const isUp = () => now() < downAt();

  const changed = () => {
    version += 1;
    onChange();
  };

  /** Drops the list once the watcher reads down, publishing that once. */
  function sweep() {
    if (isUp() || downPublished) return;
    downPublished = true;
    sessions = [];
    firstListed = new Map();
    lastPrint = '[]';
    changed();
  }

  function arm() {
    if (timer) clearTimeout(timer);
    timer = setTimeout(() => {
      timer = null;
      sweep();
    }, Math.max(0, downAt() - now()) + 5);
    timer.unref?.();
  }
  arm();

  function live() {
    if (!isUp()) return [];
    return sessions;
  }

  return {
    get version() { return version; },

    /** Replaces the list with a validated snapshot. Answers `{ sessions, watcher }`, `sessions` being the count. */
    replace(body) {
      const snapshot = validateSnapshot(body);
      const wasUp = isUp();
      downPublished = false;
      lastAt = now();
      intervalMs = snapshot.intervalMs;
      sessions = snapshot.sessions;
      firstListed = new Map(sessions.map(s => [listKey(s), firstListed.get(listKey(s)) ?? lastAt]));
      arm();
      const print = JSON.stringify(sessions);
      if (print !== lastPrint || !wasUp) {
        lastPrint = print;
        changed();
      }
      return { sessions: sessions.length, watcher: this.watcher() };
    },

    /** `{ up, lastAt }`: up until two intervals pass with no snapshot; `lastAt` is the
     * last snapshot's time, or null when none came since the daemon started. */
    watcher() {
      return { up: isUp(), lastAt: lastAt === null ? null : iso(lastAt) };
    },

    /** The listed sessions, each with `listedSince`, when a snapshot first listed it in its
     * process; none while the watcher reads down. */
    entries() {
      return live().map(s => ({ ...s, listedSince: iso(firstListed.get(listKey(s)) ?? lastAt) }));
    },

    /** The latest snapshot as the missions read a bound session's liveness from it
     * (src/missions.mjs `missionView`, ADR 36) and a PM's tab from a background session
     * (`liveCounts`, ADR 149) and whether it works (`sessionBusy`): `{ at, sessions: [{ id,
     * pid, procStart, kind, status, since, running? }] }`, `at` the snapshot's time and `since` when a snapshot first listed that
     * session in that process, both in ms, `running` only on a session with something running; null while the watcher reads down, or before its
     * first snapshot since the daemon started. */
    listed() {
      if (!isUp() || lastAt === null) return null;
      return {
        at: lastAt,
        sessions: sessions.map(s => ({ id: s.id, pid: s.pid, procStart: s.procStart, kind: s.kind, status: s.status, since: firstListed.get(listKey(s)) ?? lastAt, ...(s.running ? { running: s.running } : {}) })),
      };
    },

    /** The id of the one listed session with this pid and process start, else null. */
    matchId(pid, procStart) {
      const hits = live().filter(s => s.pid === pid && sameStart(s.procStart, procStart));
      return hits.length === 1 ? hits[0].id : null;
    },

    close() {
      if (timer) clearTimeout(timer);
      timer = null;
    },
  };
}

// --- the view -------------------------------------------------------------------------

/** The sessions a mission holds or held, by id and by pid: its bound session's and the one
 * its last launch ended. A session a mission launched is that mission's card, never a tab,
 * even once the mission has moved on while its process lingers; the pid covers it under a
 * new id before its next beat binds that (a `/clear`). A session that left its mission
 * (`session: { ended, leftAt }`, src/missions.mjs `leaveMission`) is a tab again (ADR 141),
 * and so is a hand-started work's once the work is off the list (`handStartedListed`). */
function missionSessions(missions, { home, now }) {
  const ids = new Set();
  const pids = new Set();
  const add = s => {
    if (typeof s.id === 'string' && s.id) ids.add(s.id);
    if (validPid(s.pid)) pids.add(s.pid);
  };
  for (const m of missions) {
    const s = m && m.session;
    if (!isObject(s) || (m.handStarted === true && !handStartedListed(m, { home, now, records: missions }))) continue;
    add(s);
    if (isObject(s.ended) && !s.leftAt) add(s.ended);
  }
  return { ids, pids };
}

/** What a hand-started session's entry needs of one board, or null for a board no session posted: its id, the
 * session it holds (`bindBoardSession`), the mission it belongs to, and the rounds owed an
 * answer, oldest first, by the rule a mission's own needs-you reads (src/badge.mjs
 * `owedRounds`, ADR 134, 155). It reads nothing off the clock, so it holds for as long as the
 * board's file does: src/missions-cache.mjs keeps one per file and re-reads only a file that
 * moved. */
export function boardLink(board) {
  const bs = board && board.session;
  if (!isObject(bs)) return null;
  const questions = questionBlocks(board);
  return {
    id: board.id,
    session: { pid: bs.pid ?? null, procStart: bs.procStart ?? null, id: bs.id ?? null },
    mission: board.mission ?? null,
    open: owedRounds({ board, questions }).map(r => r.n).reverse(),
  };
}

/** The ids mission record `m` ties session `s` by: its session's and the one it names as
 * ended, left or not, that are `s`'s id or the id its job id is the first 8 characters of. */
function tiesOf(s, m) {
  const ms = m.session;
  if (!isObject(ms)) return [];
  return [ms.id, isObject(ms.ended) ? ms.ended.id : null]
    .filter(id => typeof id === 'string' && id && (id === s.id || (!!s.jobId && id.slice(0, 8) === s.jobId)));
}

const sameProcess = (s, ref) => s.pid != null && s.pid === ref.pid && sameStart(s.procStart, ref.procStart);

/** `/word` at the head of a session's name (its first prompt), else null: the slash
 * command a tab runs, the one part of its name a reader can tell tabs apart by at a
 * glance. */
export function commandOf(name) {
  if (typeof name !== 'string') return null;
  const m = /^\s*(\/[A-Za-z0-9][\w:.-]*)/.exec(name);
  return m ? m[1] : null;
}

/** The hand-started sessions among `sessions` (the list's `entries()`): every listed session but a
 * mission's. A session is a mission's when a mission record holds or held it, by its id,
 * its pid, or its job id being a held id's first 8 characters (a background job's id is
 * its session's short form); or when it posted a board that belongs to a mission holding
 * only a launch's reservation (a launch reserves a session before it knows its pid or id).
 * A board of a mission bound by id holds no one: the session that posted it may have left.
 * Nor is a blocked background job with no process a tab once it is tied to a mission and
 * every mission it is tied to has moved on from it (src/missions.mjs `sessionsMovedOn`:
 * released, or another session holds it), tied by its id or its job id as above, its
 * session having left that mission or not: a job left behind asks for nothing (ADR 147). Nor
 * is one still for `ENDED_TAB_MS`, whatever it is blocked on or tied to (ADR 147), counted
 * from its `lastActiveAt`, or from its `listedSince` when its watcher sends none, so a job
 * that ended just now has its day either way. `missions` are the stored
 * records, every one, retired or not; `boards` are `boardLink`s of every board in the
 * store; `home` is the store a hand-started work's rounds are read from. A card reads:
 *
 *  - ended: a blocked job with no process, tied to no mission, with no `blockedOn` and a
 *    `lastActiveAt`;
 *  - needs-you: a round owed an answer (`owedRounds`) sits on a board this session posted that
 *    belongs to no mission (a mission's round is its own card's), or the session is a
 *    blocked job;
 *  - working: busy, or idle with agents or commands of its own still running;
 *  - waiting: idle, with `yourTurn`.
 *
 * `running` is what an idle session left running, null on one busy or blocked.
 *
 * A board links to the listed session with the id it recorded; with no id recorded, or an
 * id no listed session has (resumed in place under a new one), to the one with its pid and
 * process start together. `rounds` are `{ board, round }`; the caller adds each one's
 * `url`, which takes the request's host. `stillAsks`, an array, is given the same for each job
 * that needed the PM until it had been still a day and so is no card: a round needs the PM
 * until it is answered, so it stands alone on On you (src/topbar.mjs `onPm`). */
export function deriveTabs({ sessions, missions = [], boards = [], now = Date.now(), home, stillAsks = [] }) {
  const links = boards.filter(Boolean);
  const ownerOf = bs => (bs.id != null && sessions.find(s => s.id === bs.id)) || sessions.find(s => sameProcess(s, bs)) || null;
  const held = missionSessions(missions, { home, now });
  const reserved = new Set(missions
    .filter(m => m && isObject(m.session) && m.session.startedAt && m.session.pid == null && m.session.id == null)
    .map(m => m.key));
  for (const link of links) {
    if (link.mission == null || !reserved.has(link.mission)) continue;
    const owner = ownerOf(link.session);
    if (owner) held.ids.add(owner.id);
  }
  const heldJobs = new Set([...held.ids].map(id => id.slice(0, 8)));
  const isMissions = s => held.ids.has(s.id) || (s.pid != null && held.pids.has(s.pid)) || (s.jobId && heldJobs.has(s.jobId));
  const movedOn = new Map(missions.filter(Boolean).map(m => [m, sessionsMovedOn(m)]));
  const ties = new Map(sessions
    .filter(s => s.kind === 'bg' && s.status === 'blocked' && s.pid == null)
    .map(s => [s, [...movedOn.keys()].map(m => [m, tiesOf(s, m)]).filter(([, ids]) => ids.length > 0)]));
  const leftBehind = s => ties.get(s)?.length > 0 && ties.get(s).every(([m, ids]) => ids.every(id => movedOn.get(m).includes(id)));
  const endedAt = s => (ties.get(s)?.length === 0 && s.blockedOn == null && s.lastActiveAt != null ? Date.parse(s.lastActiveAt) : null);
  const still = s => ties.has(s) && now - Date.parse(s.lastActiveAt ?? s.listedSince) >= ENDED_TAB_MS;
  const own = sessions.filter(s => !isMissions(s) && !leftBehind(s));
  const tabs = own.filter(s => !still(s));
  const rounds = new Map(own.map(t => [t.id, []]));
  for (const link of links) {
    if (link.mission != null) continue;
    const owner = ownerOf(link.session);
    if (!owner || !rounds.has(owner.id)) continue;
    for (const n of link.open) rounds.get(owner.id).push({ board: link.id, round: n });
  }
  stillAsks.push(...own.filter(s => still(s) && endedAt(s) === null).flatMap(s => rounds.get(s.id)));
  return tabs.map(t => {
    const linked = rounds.get(t.id);
    const ended = endedAt(t);
    const running = t.status === 'idle' ? t.running ?? null : null;
    const state = ended !== null ? 'ended' : linked.length > 0 || t.status === 'blocked' ? 'needs-you' : t.status === 'busy' || running ? 'working' : 'waiting';
    return {
      id: t.id,
      kind: t.kind,
      jobId: t.jobId,
      cwd: t.cwd,
      folder: folderName(t.cwd),
      login: t.login,
      name: t.name,
      command: commandOf(t.name),
      state,
      yourTurn: state === 'waiting',
      reason: t.status === 'blocked' ? t.reason : null,
      blockedOn: t.blockedOn,
      lastActiveAt: t.lastActiveAt,
      running,
      leavesAt: ended !== null ? iso(ended + ENDED_TAB_MS) : null,
      rounds: linked,
    };
  });
}
