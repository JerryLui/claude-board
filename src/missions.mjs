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
// needs-you; else a parked one reads parked; else a hand-started work (one a session no
// mission launched started by its first track write) parks while a step is left and its
// session has ended, and is released once none is, never stalled;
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
//
// A work's track, its landing's steps in order, is stored on the record as `steps` and
// written by its own two routes (`setTrack`, `moveStep`), never by the plain write. A track
// write on a key with no record, from a session the session watcher lists, stores the work
// as hand-started (`handStartedRecord`), bound to that session as any mission is. What each
// step reads (`readStep`) is derived the same way: a merge step naming a PR from that PR's
// fact, and a step that waits on another work's step from that work's record.

import { randomBytes } from 'node:crypto';
import { readBoard, boardSummary, boardSummaries, boardExists, boardHome, readMission, writeMission, listMissions, assertMissionKey, SAFE_MISSION_KEY, MISSION_RETENTION_MS } from './store.mjs';
import { questionBlocks, roundWantsAnswer } from './badge.mjs';
export { roundWantsAnswer };
import { processStartUtc } from './proc-start.mjs';
import { prKey, factBound, stepDone, stepDoneAt, mergedSeenAt, hasOpenStep } from './step-done.mjs';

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
/** What an order asks: a Stop or comment from a mission's front page (`CARD_ORDER_KINDS`, the
 * only kinds a page may post), or `pm`, the PM's own words the Master Chief carries to the bound
 * session word for word. */
export const ORDER_KINDS = ['stop', 'comment', 'pm'];
const CARD_ORDER_KINDS = ['stop', 'comment'];

/** The fields `POST /api/mission/:key` may write; anything else in its body is a 400. */
export const MISSION_FIELDS = ['title', 'cwd', 'phase', 'state', 'summary', 'waitingOn', 'next', 'prs', 'handoff', 'fire', 'queue', 'retiredAt', 'hangs'];

/** A track's steps: what each is (`kind`), who moves it (`holder`, `other` being another
 * work), what its session stored (`state`), and the moves `POST /api/mission/:key/step/:id`
 * makes. What a reader sees of a step is derived on every read (`readStep`). */
const STEP_KINDS = ['merge', 'apply', 'deploy', 'script', 'click', 'check'];
const STEP_HOLDERS = ['you', 'agent', 'clock', 'other'];
const STEP_STATES = ['done', 'now', 'waiting', 'to-come'];
export const STEP_MOVES = ['done', 'now', 'waiting'];
const MAX_STEPS = 20;
export const SAFE_STEP_ID = /^[A-Za-z0-9_-]{1,40}$/;
const MAX_STEP_LABEL_CHARS = 60;
const MAX_STEP_TEXT_CHARS = 120;
const MAX_STEP_OPEN_CHARS = 500;
/** A step's PR: `<repo>#<number>`, as the work's PR list keys it, or the PR's GitHub URL. */
const STEP_PR_REF = /^([A-Za-z0-9_.-]+(?:\/[A-Za-z0-9_.-]+)?)#([1-9]\d{0,9})$/;
const STEP_PR_URL = /^https:\/\/github\.com\/([A-Za-z0-9_.-]+)\/([A-Za-z0-9_.-]+)\/pull\/([1-9]\d{0,9})\/?$/;
/** What a step waits on: `step:<id>` (a step of its own work), `step:<key>/<id>` (another
 * work's), `date:YYYY-MM-DD`, or any other text. */
const STEP_WAIT = /^step:(?:([^/]*)\/)?(.*)$/;
const DATE_WAIT = /^date:(\d{4})-(\d{2})-(\d{2})$/;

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

// --- the track -------------------------------------------------------------------------

/** What `text`, a step's `waitsOn`, names: `{ kind: 'step', key, id }` (`key` null for the
 * step's own work), `{ kind: 'date', at }` (`at` the date's local midnight), `{ kind: 'text' }`,
 * or `{ kind: 'none' }` when it waits on nothing. A `step:` or `date:` off its form is
 * `{ kind: 'malformed' }`. */
function parseWait(text) {
  if (text === undefined) return { kind: 'none' };
  const step = STEP_WAIT.exec(text);
  if (step) {
    const [, key = null, id] = step;
    if ((key !== null && !SAFE_MISSION_KEY.test(key)) || !SAFE_STEP_ID.test(id)) return { kind: 'malformed' };
    return { kind: 'step', key, id };
  }
  const date = DATE_WAIT.exec(text);
  if (date) {
    const [y, mo, d] = date.slice(1).map(Number);
    const at = new Date(y, mo - 1, d);
    if (at.getFullYear() !== y || at.getMonth() !== mo - 1 || at.getDate() !== d) return { kind: 'malformed' };
    return { kind: 'date', at: at.getTime() };
  }
  if (text.startsWith('date:')) return { kind: 'malformed' };
  return { kind: 'text' };
}

/** A step's `pr` as `{ repo, number }`, or `{ repo, owner, number, url: true }` when given
 * as its URL; null off both forms. */
function parseStepPr(text) {
  const ref = STEP_PR_REF.exec(text);
  if (ref) return { repo: ref[1], number: Number(ref[2]) };
  const url = STEP_PR_URL.exec(text);
  if (url) return { repo: url[2], owner: url[1], number: Number(url[3]), url: true };
  return null;
}

/** A step's `open`, the link its session gives for the PM to click while the step waits, as
 * stored (`httpsUrl`), or a 400 naming `what`: an https URL of at most 500 characters, on a
 * step `holder` you. */
function stepOpen(value, holder, what) {
  str(value, what, MAX_STEP_OPEN_CHARS);
  const href = httpsUrl(value);
  if (!href) throw refuse(`${what} must be an https link`);
  if (holder !== 'you') throw refuse(`${what} goes only on a step held by you`);
  return str(href, what, MAX_STEP_OPEN_CHARS);
}

/** `value` as the href of the https URL it names, or null: a link in any case or with spaces
 * around it is the one URL it names, as a browser opens it. */
function httpsUrl(value) {
  if (typeof value !== 'string' || !URL.canParse(value)) return null;
  const url = new URL(value);
  return url.protocol === 'https:' ? url.href : null;
}

/** One step of a track write, checked and answered as it is stored, or a 400 naming the step
 * and the field. `reads`, `n`, `link`, `opens`, `running` and a `doneAt` beside a state other than done,
 * which a full read carries (`trackOf`), are taken and dropped, so a list read writes back as read. */
function validateStep(step, i) {
  assertObject(step, `steps[${i}]`);
  if (typeof step.id !== 'string' || !SAFE_STEP_ID.test(step.id)) throw refuse(`steps[${i}].id must be 1 to 40 of A-Z, a-z, 0-9, _ and -`);
  const what = `steps[${i}] (${step.id})`;
  assertOnly(step, ['id', 'label', 'kind', 'holder', 'state', 'pr', 'reason', 'waitsOn', 'open', 'doneAt', 'reads', 'n', 'link', 'opens', 'running'], what);
  str(step.label, `${what}.label`, MAX_STEP_LABEL_CHARS);
  if (!step.label.trim()) throw refuse(`${what}.label must not be empty`);
  const out = {
    id: step.id,
    label: step.label,
    kind: oneOf(step.kind, STEP_KINDS, `${what}.kind`),
    holder: oneOf(step.holder, STEP_HOLDERS, `${what}.holder`),
    state: step.state == null ? 'to-come' : oneOf(step.state, STEP_STATES, `${what}.state`),
  };
  for (const field of ['pr', 'reason', 'waitsOn']) {
    if (step[field] != null) out[field] = str(step[field], `${what}.${field}`, MAX_STEP_TEXT_CHARS);
  }
  if (out.pr !== undefined && !parseStepPr(out.pr)) throw refuse(`${what}.pr must be <repo>#<number> or a GitHub pull request URL`);
  if (parseWait(out.waitsOn).kind === 'malformed') throw refuse(`${what}.waitsOn must name a step as step:<id> or step:<key>/<id>, and a date as date:YYYY-MM-DD`);
  if (step.open != null) out.open = stepOpen(step.open, out.holder, `${what}.open`);
  if (step.doneAt != null) {
    const doneAt = timestamp(step.doneAt, `${what}.doneAt`);
    if (out.state === 'done') out.doneAt = doneAt;
  }
  return out;
}

/** A whole track as `POST /api/mission/:key/track` gives it: at most `MAX_STEPS` steps, each
 * well formed (`validateStep`) and its id unique, or a 400 naming the first fault. */
function validateTrack(steps) {
  if (!Array.isArray(steps)) throw refuse('steps must be an array');
  if (steps.length > MAX_STEPS) throw refuse(`steps holds over ${MAX_STEPS} entries`);
  const out = steps.map(validateStep);
  const seen = new Set();
  out.forEach((s, i) => {
    if (seen.has(s.id)) throw refuse(`steps[${i}] (${s.id}).id repeats an earlier step's`);
    seen.add(s.id);
  });
  return out;
}

/** The step `step` of work `m` waits on by a `step:` link, as `{ work, step }`, `step` null
 * when the work or the step is not stored; null when it waits on no step. `lookup` answers
 * another work's record by key, or null. */
function linkOf(m, step, lookup) {
  const wait = parseWait(step.waitsOn);
  if (wait.kind !== 'step') return null;
  const work = wait.key === null || wait.key === m.key ? m : lookup(wait.key);
  const target = work && Array.isArray(work.steps) ? work.steps.find(s => s && s.id === wait.id) : null;
  return { work, step: target ?? null };
}

/** `step` of `m` waits, through a chain of `step:` links on steps not yet done, on itself. */
function loopsBack(m, step, lookup) {
  const start = `${m.key}/${step.id}`;
  const seen = new Set([start]);
  let work = m;
  let at = step;
  for (;;) {
    const link = linkOf(work, at, lookup);
    if (!link || !link.step || stepDone(link.work, link.step)) return false;
    const name = `${link.work.key}/${link.step.id}`;
    if (name === start) return true;
    if (seen.has(name)) return false;
    seen.add(name);
    ({ work, step: at } = link);
  }
}

/** `step`'s link to open, its stored `open` read by `httpsUrl`: a record stored before links,
 * or written around their check, draws none. */
function openOf(step) {
  return httpsUrl(step.open);
}

/** `step` of `m` waits on a `step:` link to a work or step not stored, or on a chain of
 * links back to itself. */
function brokenStep(m, step, lookup) {
  const link = linkOf(m, step, lookup);
  return !!link && (!link.step || loopsBack(m, step, lookup));
}

/** `step` of `m` asks the PM by its link alone: the PM holds it, it is stored waiting with a
 * link to open (`openOf`), and it is neither done nor broken. */
function waitsByLink(m, step, lookup) {
  return step.holder === 'you' && step.state === 'waiting' && !!openOf(step) && !stepDone(m, step) && !brokenStep(m, step, lookup);
}

/** What a reader sees of `step`, the `current` one or not, at `now`, `ctx` being its work's
 * `readContext`; first rule that holds: `done` (`stepDone`); `broken` (`brokenStep`); on a
 * retired work, whoever holds it, `nobody` on the current step and `to-come` on any other
 * (ADR 147: it asks nothing and no agent is expected on it); `you` by its link
 * (`waitsByLink`), wherever it sits; `agent` (stored now); `you` on the current step the PM
 * holds while a round of the work is owed; `held` (a link to another work's step not done);
 * `clock` (a date not reached, or the clock holds it and it waits on no date); on the current
 * step the PM holds, what its session reads (`sessionReading`); else `to-come`. A link to a
 * done step, or a date reached, reads as the step would without it. A merge step naming a PR
 * reads as if stored to-come until its fact reads merged. */
function readStep(m, step, current, lookup, now, ctx) {
  if (stepDone(m, step)) return 'done';
  if (brokenStep(m, step, lookup)) return 'broken';
  if (ctx.retired) return current ? 'nobody' : 'to-come';
  if (waitsByLink(m, step, lookup)) return 'you';
  const wait = parseWait(step.waitsOn);
  const link = linkOf(m, step, lookup);
  const state = factBound(step) ? 'to-come' : step.state;
  if (state === 'now') return 'agent';
  const mine = current && step.holder === 'you';
  if (mine && ctx.round) return 'you';
  if (link && link.work !== m && !stepDone(link.work, link.step)) return 'held';
  if (wait.kind === 'date' ? now < wait.at : step.holder === 'clock') return 'clock';
  if (mine) return ctx.session;
  return 'to-come';
}

/** What a step reading `you` opens, link first: its own link (`openOf`), labelled GitHub
 * on the host github.com and Link on any other, then the round its work owes, as its board's
 * page at that round. */
function opensOf(step, ctx) {
  const opens = [];
  const href = openOf(step);
  if (href) {
    const { host } = new URL(href);
    opens.push({ kind: 'link', href, label: host === 'github.com' ? 'GitHub' : 'Link', host });
  }
  if (ctx.round) opens.push({ kind: 'board', href: `/b/${ctx.round.board}#round:${ctx.round.n}`, label: 'Board' });
  return opens;
}

/** The `link` of `step` of `m` when it waits on a step (`linkOf`): `{ key, id, n, label, title }`
 * of the step it names and that step's work, or null when that work or step is not stored. A
 * step that waits on no step carries none. */
function linkField(m, step, lookup) {
  const link = linkOf(m, step, lookup);
  if (!link) return {};
  if (!link.step) return { link: null };
  const { work, step: to } = link;
  return { link: { key: work.key, id: to.id, n: work.steps.indexOf(to) + 1, label: to.label, title: work.title } };
}

/** One stored step of `m` as a reader gets it: its stored fields, `open` only when it is an
 * https link (`openOf`), with `n`, its `doneAt` read as `stepDoneAt` gives it, `reads`
 * (`readStep`), `opens` (`opensOf`) when it reads `you`, `running` (`waitsOnRunning`) when it
 * reads `preparing` by what its session left running, and `link` (`linkField`). */
function stepView(m, s, i, current, lookup, now, ctx) {
  const { open: _stored, ...fields } = s;
  const open = openOf(s);
  const reads = readStep(m, s, current, lookup, now, ctx);
  return { n: i + 1, ...fields, ...(open ? { open } : {}), doneAt: stepDoneAt(m, s), reads, ...(reads === 'you' ? { opens: opensOf(s, ctx) } : {}), ...(reads === 'preparing' && ctx.running ? { running: ctx.running } : {}), ...linkField(m, s, lookup) };
}

/** The track of `m` as a reader gets it, `context` building its `readContext` only when it
 * has steps, or null when it has none: `count`, `done`, `current` (the first step not done, as `{ n, id, label, kind,
 * holder, reads, reason, pr, waitsOn }` with its `open`, `opens`, `link` and `running` when it carries
 * them, else null) and `steps`, each stored step as `stepView` reads it. */
function trackOf(m, lookup, now, context) {
  const stored = Array.isArray(m.steps) ? m.steps : [];
  if (!stored.length) return null;
  const ctx = context();
  const doneFlags = stored.map(s => stepDone(m, s));
  const currentAt = doneFlags.indexOf(false);
  const steps = stored.map((s, i) => stepView(m, s, i, i === currentAt, lookup, now, ctx));
  const c = currentAt === -1 ? null : steps[currentAt];
  const carried = c && Object.fromEntries(['open', 'opens', 'link', 'running'].filter(field => field in c).map(field => [field, c[field]]));
  return {
    count: steps.length,
    done: doneFlags.filter(Boolean).length,
    current: c && { n: c.n, id: c.id, label: c.label, kind: c.kind, holder: c.holder, reads: c.reads, reason: c.reason ?? null, pr: c.pr ?? null, waitsOn: c.waitsOn ?? null, ...carried },
    steps,
  };
}

/** What every read and track answer carries of `track` (`trackOf`): `{ count, done, current }`,
 * never the list; null with no steps. */
const trackSummary = track => track && { count: track.count, done: track.done, current: track.current };

/** A `lookup` for `trackOf` over the stored records: `records` when the caller holds them,
 * else each work read from the store once, when a link names it. A record that fails to read
 * is not stored, as far as a link goes. */
function recordLookup(home, records = null) {
  if (records) {
    const byKey = new Map(records.map(r => [r.key, r]));
    return key => byKey.get(key) ?? null;
  }
  const read = new Map();
  return key => {
    if (!read.has(key)) {
      try {
        read.set(key, readMission(key, home));
      } catch {
        read.set(key, null);
      }
    }
    return read.get(key);
  };
}

/** A track write's or a step move's refusal on `m`: a work stored released, or retired, has
 * its track closed (409). One that reads released by `handStartedDone` alone is open: its
 * session may add the step it missed. */
function assertTrackOpen(m) {
  if (m.state === 'released') throw conflict({ error: `${m.key} is released: its track is closed` });
  if (isRetired(m)) throw conflict({ error: `${m.key} is retired: its track is closed` });
}

/** The session a track write or a step move names itself as, `{ id?, under? }` as
 * bin/track.mjs sends it: checked here, and read by a track write (`listedCaller`). */
function validateCaller(session) {
  if (session === undefined) return;
  assertObject(session, 'session');
  assertOnly(session, ['id', 'under'], 'session');
  if (session.id !== undefined) str(session.id, 'session.id', MAX_NAME_CHARS);
  if (session.under === undefined) return;
  if (!Array.isArray(session.under) || session.under.length > 8) throw refuse('session.under must be an array of at most 8 processes');
  session.under.forEach((p, i) => {
    assertObject(p, `session.under[${i}]`);
    assertOnly(p, ['pid', 'procStart'], `session.under[${i}]`);
    sessionRef(p, { needId: false });
  });
}

/** The merge steps' PRs among `steps` put on `m.prs` when absent, each step's `pr` set to the
 * key the list holds it by. A PR named by its GitHub URL, or as `<owner>/<repo>#<number>`,
 * joins as `{ repo, number, url }`, its repo the repo name alone, as a session lists its PRs.
 * A bare `<repo>#<number>` the list does not hold is a 400: nothing names its URL. Every other
 * step's `pr` is set to the list's key when it holds the PR, else to `<repo>#<number>`. The list
 * holds a PR when an entry names the same one under any of its names (`samePr`). */
function joinStepPrs(m, steps) {
  const prs = [...(m.prs || [])];
  steps.forEach((step, i) => {
    if (step.pr === undefined) return;
    const given = parseStepPr(step.pr);
    const [owner, name] = given.url ? [given.owner, given.repo] : given.repo.includes('/') ? given.repo.split('/') : [null, given.repo];
    const url = owner ? `https://github.com/${owner}/${name}/pull/${given.number}` : null;
    const held = prs.find(p => samePr(p, { repo: name, number: given.number, url }));
    if (held) {
      step.pr = prKey(held);
      return;
    }
    if (step.kind === 'merge') {
      if (!url) throw refuse(`steps[${i}] (${step.id}).pr ${step.pr} is not on the work's PR list: name it by its URL`);
      prs.push({ repo: name, number: given.number, url });
      if (prs.length > MAX_PRS) throw refuse(`prs holds over ${MAX_PRS} entries`);
    }
    step.pr = `${name}#${given.number}`;
  });
  return prs;
}

/** The owner `pr`, `{ repo, url? }`, names: its GitHub URL's, else its `<owner>/` repo's, else
 * null. */
function prOwner(pr) {
  const url = typeof pr.url === 'string' ? STEP_PR_URL.exec(pr.url) : null;
  if (url) return url[1];
  return pr.repo.includes('/') ? pr.repo.slice(0, pr.repo.indexOf('/')) : null;
}

/** `a` and `b`, each `{ repo, number, url? }`, name one PR: the same URL, or the same number in
 * a repo of the same name, `api` and `acme/api` alike, unless both name an owner and the two
 * differ. */
function samePr(a, b) {
  if (a.url != null && a.url === b.url) return true;
  const name = repo => repo.slice(repo.lastIndexOf('/') + 1);
  const [ownerA, ownerB] = [prOwner(a), prOwner(b)];
  return a.number === b.number && name(a.repo) === name(b.repo) && (!ownerA || !ownerB || ownerA === ownerB);
}

/** `prs` as an upsert writes it, with each PR a merge step on `m`'s track names
 * (`factBound`) kept from the list held: its fact is what ticks the step. One `prs` lists
 * under another name (`samePr`) is not kept: the steps naming it, and its held facts, move to
 * the name `prs` gives it, so a step done stays done at the time it was first seen merged. */
function keepStepPrs(prs, m) {
  const bound = (m.steps || []).filter(factBound);
  const kept = [];
  for (const held of (m.prs || []).filter(p => bound.some(s => s.pr === prKey(p)))) {
    const listed = prs.find(p => samePr(p, held));
    if (!listed) {
      kept.push(held);
      continue;
    }
    if (prKey(listed) === prKey(held)) continue;
    for (const s of m.steps) if (s.pr === prKey(held)) s.pr = prKey(listed);
    const facts = m.prFacts || [];
    if (!facts.some(f => prKey(f) === prKey(listed))) m.prFacts = facts.map(f => (prKey(f) === prKey(held) ? { ...f, repo: listed.repo } : f));
  }
  return [...prs, ...kept];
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
      actions.push({ kind: q.action, board: entry.board.id, round: round.n, postedAt: round.postedAt, question: q.id, choice: q.options[0].label });
    }
  }
  return actions;
}

/** The buttons `m`'s card offers: one per question carrying an `action` (Fire or Merge)
 * in a linked board's newest round of a session while it waits on the PM, the latest such
 * (ADR 155). A click answers `question` in `round` of `board`, posted at `postedAt`, with
 * option 0, whose label is `choice`. A sent or abandoned round, or an older one, reopened or not, offers none. */
export function missionActions(m, { home = boardHome() } = {}) {
  return actionsOf(linkedBoards(m, home));
}

/** `m` carries a retired time: its `retiredAt` parses (ADR 147). */
function isRetired(m) {
  return Number.isFinite(Date.parse(m.retiredAt));
}

/** A step of `m` asks the PM by its link alone (`waitsByLink`), the work not retired. */
function asksByLink(m, lookup) {
  return !isRetired(m) && Array.isArray(m.steps) && m.steps.some(s => waitsByLink(m, s, lookup));
}

/** What the session listed as `entry` started that still runs, `{ agents, commands }`, else
 * null: a blocked session waits on the PM whatever it left running. */
const runningOf = entry => (entry && entry.status !== 'blocked' && entry.running) || null;

/** The bound session of `m` reads working: the snapshot (`listed`) lists it busy, or with
 * agents or commands of its own still running (`runningOf`), or, while the watcher reads
 * down, it was heard from inside `STALL_SILENCE_MS`. */
function sessionBusy(m, now, listed) {
  const s = currentSession(m);
  if (listed) {
    const entry = listingOf(s, listed)?.entry;
    return entry?.status === 'busy' || !!runningOf(entry);
  }
  const beat = Date.parse(s.seenAt);
  return Number.isFinite(beat) && now - beat <= STALL_SILENCE_MS;
}

/** A session holds `m` (`hasLiveSession`), neither parked nor stalled. */
function sessionOpen(m, now, isAlive, listed) {
  return m.state !== 'parked' && hasLiveSession(m, now, isAlive, listed) && !sessionStalled(m, now, isAlive, listed);
}

/** What `m`'s session waits on, its own turn over: the agents and commands it left running
 * (`runningOf`), else null, as in the middle of a turn and once `m` is retired. */
function waitsOnRunning(m, now, isAlive, listed) {
  if (isRetired(m) || !sessionOpen(m, now, isAlive, listed)) return null;
  const entry = listingOf(currentSession(m), listed)?.entry;
  return entry?.status === 'idle' ? runningOf(entry) : null;
}

/** What `m`'s session reads for the PM's current step when nothing asks: `preparing` while a
 * session holds it (`hasLiveSession`) and works (`sessionBusy`), `queued` while its launch
 * is queued, `idle` while a session holds it otherwise, else `nobody`: no session, ended,
 * parked or stalled. */
function sessionReading(m, now, isAlive, listed) {
  const open = sessionOpen(m, now, isAlive, listed);
  if (open && sessionBusy(m, now, listed)) return 'preparing';
  if (m.state === 'queued') return 'queued';
  return open ? 'idle' : 'nobody';
}

/** What `readStep` reads off `m` beyond the step: `retired` (`isRetired`), `round`, the
 * round its card opens while one is owed (`waiting`, `waitingOf`'s answer) as `{ board, n }`,
 * else null, `session` (`sessionReading`) and `running` (`waitsOnRunning`). */
function readContext(m, waiting, now, isAlive, listed) {
  return {
    retired: isRetired(m),
    round: waiting && { board: waiting.entry.board.id, n: waiting.round.n },
    session: sessionReading(m, now, isAlive, listed),
    running: waitsOnRunning(m, now, isAlive, listed),
  };
}

/** A view's track holds a step not done (`trackOf`'s count against its done steps). */
const openTrack = v => !!v.track && v.track.done < v.track.count;

/** Work still open on `v`, a view: a PR it lists that GitHub has read neither merged nor
 * closed, a PR with no fact yet counting as open, a release step waiting, its `next` naming
 * one (`release: ...`), or a step of its track not done (`openTrack`).
 * What it last waited on is not open work: a stale `waitingOn` is what made a retired
 * mission read as asking (ADR 147). */
function hasOpenWork(v) {
  const ended = new Set((v.prFacts || []).filter(f => PR_ENDED.includes(f.state)).map(prKey));
  return (v.prs || []).some(pr => !ended.has(prKey(pr))) || (typeof v.next === 'string' && v.next.startsWith('release:')) || openTrack(v);
}

/** A work stored waiting whose session has agents or commands of its own running is worked on,
 * in the session's turn or after it, so its column does not move as each turn ends. */
function worksOnWhileWaiting(m, now, isAlive, listed) {
  return m.state === 'waiting' && sessionOpen(m, now, isAlive, listed) && !!runningOf(listingOf(currentSession(m), listed)?.entry);
}

function viewState(m, linked, now, isAlive, listed, byLink) {
  if (m.state === 'released') return 'released';
  // A retired mission asks nothing and is expected to stop, whatever its rounds or its
  // session do: it waits on its open work, if any (ADR 147).
  if (isRetired(m)) return 'waiting';
  if (byLink() || linked().some(entry => owedRounds(entry).length)) return 'needs-you';
  // A parked mission's session is ended on purpose: it never reads stalled.
  if (m.state === 'parked') return 'parked';
  if (m.handStarted === true) return handStartedState(m, now, isAlive, listed);
  if (sessionStalled(m, now, isAlive, listed)) return 'stalled';
  return worksOnWhileWaiting(m, now, isAlive, listed) ? 'working' : m.state;
}

/** The column of a hand-started work (`handStarted`) that no round of its holds at needs-you.
 * With no step left (`handStartedDone`) it is released, whatever its session does. Its
 * session is a tab the PM runs, which nothing relaunches, so it never reads stalled: once
 * that session has ended (left, its process gone) or, working, gone silent, a step not done
 * parks the work; a session still running leaves the stored state, working in place of waiting
 * while agents or commands of its own run (`worksOnWhileWaiting`). */
function handStartedState(m, now, isAlive, listed) {
  if (handStartedDone(m)) return 'released';
  const s = currentSession(m);
  const listing = s && listingOf(s, listed);
  const ended = !s || sessionGone(s, now, isAlive, listing);
  if (ended || sessionSilent(m, now, listing)) return 'parked';
  return worksOnWhileWaiting(m, now, isAlive, listed) ? 'working' : m.state;
}

/** `{ lastSeenAt }` while the session bound or reserved on `m` is gone (`sessionGone`) and
 * the mission has neither recorded its end, retired nor parked, `lastSeenAt` being its last
 * heartbeat; else null. A retired or parked mission's session is expected to stop, as a
 * finished one's is, and so is a hand-started work's, so its card never says it went (ADR 147). */
function goneOf(m, now, isAlive, listed) {
  const s = currentSession(m);
  if (!s || sessionFinished(m) || isRetired(m) || m.state === 'parked' || m.handStarted === true || !sessionGone(s, now, isAlive, listingOf(s, listed))) return null;
  return { lastSeenAt: s.seenAt ?? s.startedAt ?? null };
}

/** `{ reason, since, id }` while the snapshot lists `m`'s bound session needing `/mission`
 * again (`listingOf`'s `reason`, `clear` or `resume`) and no beat has come from it since
 * `since`, the time a snapshot first listed it so, `id` being the id it is listed under (the
 * one to message); else null, as for a mission that recorded its end, and for a hand-started
 * work, whose session never ran `/mission`. A beat or join from the session itself rebinds its id or process, which clears it. */
function rejoinOf(m, listed) {
  const s = currentSession(m);
  const listing = listingOf(s, listed);
  if (!listing?.reason || sessionFinished(m) || m.handStarted === true) return null;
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
 * board's round waiting on the PM, or a step asking by its link alone (`asksByLink`),
 * whatever its session is doing; then a parked mission; then a hand-started work as
 * `handStartedState` reads it; then a stalled session; else the stored state, working in place
 * of waiting while its session's agents or commands run (`worksOnWhileWaiting`). */
export function deriveState(m, { home = boardHome(), now = Date.now(), isAlive = pidAlive, listed = null } = {}) {
  return viewState(m, () => linkedBoards(m, home), now, isAlive, listed, () => asksByLink(m, recordLookup(home)));
}

/** The record as a reader gets it: every stored field, `prs` with each PR's facts
 * (`prsOf`), `hangs` holding only its well-formed entries, `[]` where none was written, plus `view` (the derived state), `asking` (it reads needs-you by a session's
 * newest round, one no hand-over reopened, `owedRounds`, or by a step's link, `asksByLink`), `waiting` (the round its card
 * opens, `{ board, round, postedAt }` by id, number and posting time, `waitingOf`, else null), `retired` (its `retiredAt` parses), `gone`
 * (`goneOf`), `live` (a session holds the mission, `hasLiveSession`), `listedAt` (the time
 * of the snapshot that lists its bound session, the heard-from time beside its own
 * `session.seenAt`, else null), `running` (`waitsOnRunning`), `rejoin`
 * (`rejoinOf`) and `actions` (`missionActions`). `listed` is the session watcher's latest
 * snapshot, null while it reads down: then only heartbeats count, as before it. `track` is
 * `{ count, done, current }` (`trackOf`), null with no steps; the stored `steps` come back,
 * each read as `trackOf` reads it, only with `steps: true`. `lookup` answers another work's
 * record by key, for the steps that wait on one (`recordLookup`). A hand-started work's
 * stored `handStarted: true` comes back as stored; no other record carries it. */
export function missionView(m, { home = boardHome(), now = Date.now(), isAlive = pidAlive, listed = null, steps = false, lookup = recordLookup(home) } = {}) {
  const linked = linkedBoards(m, home);
  const alive = aliveOnce(isAlive);
  const listing = listingOf(currentSession(m), listed);
  const byLink = asksByLink(m, lookup);
  const view = viewState(m, () => linked, now, alive, listed, () => byLink);
  const waiting = waitingOf(linked);
  const { steps: _stored, ...record } = m;
  const track = trackOf(m, lookup, now, () => readContext(m, waiting, now, alive, listed));
  return {
    ...record,
    track: trackSummary(track),
    ...(steps ? { steps: track ? track.steps : [] } : {}),
    prs: prsOf(m),
    hangs: Array.isArray(m.hangs) ? m.hangs.filter(wellFormedHang) : [],
    view,
    asking: view === 'needs-you' && (byLink || linked.some(entry => owedRounds(entry).some(round => !round.reopenedAt))),
    waiting: waiting && { board: waiting.entry.board.id, round: waiting.round.n, postedAt: waiting.round.postedAt },
    retired: isRetired(m),
    gone: goneOf(m, now, alive, listed),
    live: hasLiveSession(m, now, alive, listed),
    listedAt: listing ? iso(listing.at) : null,
    running: waitsOnRunning(m, now, alive, listed),
    rejoin: rejoinOf(m, listed),
    actions: actionsOf(linked),
  };
}

/** The launch caps' counts: the missions a live session holds, and those of them working.
 * A mission held by a tab the PM runs, its bound session listed `interactive` in `listed`,
 * holds no slot: the caps meter the background sessions the Master Chief launches (ADR 149).
 * A listing matched by id alone in another process (`resume`) counts: the watcher lists one
 * process per id, so a tab there can hide the bound session still working; the tab matches
 * by process once `/mission` binds it. While the watcher reads down every live session counts,
 * save a hand-started work's: its session is a tab the PM started, whatever the watcher says. */
function liveCounts(views, listed) {
  const live = { working: 0, alive: 0 };
  for (const v of views) {
    if (!v.live || v.handStarted === true || isTab(listingOf(currentSession(v), listed))) continue;
    live.alive += 1;
    // The stored state, not the view: a live session stored working still works when it
    // reads stalled (silent) or waiting (retired, ADR 147), or needs-you by a reopened
    // round (ADR 155), and one stored waiting takes no working slot by what its session left
    // running. One whose own newest round waits on the PM holds no working slot.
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

/** View `v` is on the list, `all` or not: a retired mission with no open work never is; with
 * `all` every other is; else a released mission only until `RELEASED_VISIBLE_MS` after it
 * was released, unless a step of its track is not done, and a hand-started work that reads
 * released (`handStartedState`, its last step done and no round of its waiting on the PM)
 * not at all. */
function onList(v, now, all) {
  if (v.retired && !hasOpenWork(v)) return false;
  if (all) return true;
  if (v.handStarted === true && v.view === 'released') return false;
  return !releasedLongAgo(v, now) || openTrack(v);
}

/** Hand-started work `m` is on the missions list (`onList`): while it is, its session shows
 * as that one entry, never as a hand-started session beside it (src/sessions.mjs `deriveTabs`). `records`
 * are every stored record, the ones a step's link reads. */
export function handStartedListed(m, { home = boardHome(), now = Date.now(), records = null } = {}) {
  if (m.handStarted !== true) return false;
  return onList(missionView(m, { home, now, lookup: recordLookup(home, records) }), now, false);
}

/** `GET /api/missions`: the views on the list (`onList`), newest change first, with
 * per-column counts over them, `live` counts over every mission, and `slotFree`, a launch now
 * would not queue (the caps' one home, ADR 149). A retired mission with no open work is
 * listed by no read but one by key (ADR 147).
 * `records` are the stored records when the caller has read them already
 * (src/missions-cache.mjs); a step's link to another work reads from them. `steps` gives each
 * view its full track (`missionView`). `retired` holds the key of every retired mission, the
 * ones on no list included. */
export function missionsOverview({ home = boardHome(), now = Date.now(), all = false, isAlive = pidAlive, records = null, listed = null, steps = false } = {}) {
  const stored = records ?? listMissions(home);
  const lookup = recordLookup(home, stored);
  const views = stored.map(m => missionView(m, { home, now, isAlive, listed, steps, lookup }));
  const missions = views.filter(v => onList(v, now, all))
    .sort((a, b) => String(b.updatedAt).localeCompare(String(a.updatedAt)));
  const counts = { needsYou: 0, working: 0, waiting: 0, stalled: 0, released: 0, queued: 0, parked: 0 };
  for (const v of missions) counts[v.view === 'needs-you' ? 'needsYou' : v.view] += 1;
  const live = liveCounts(views, listed);
  return { missions, counts, live, slotFree: slotFree(live), retired: views.filter(v => v.retired).map(v => v.key), now: iso(now) };
}

/** `GET /api/mission/:key`: the view, its full track with `steps`, or a 404. */
export function getMissionView(key, { home = boardHome(), now = Date.now(), isAlive = pidAlive, listed = null, steps = false } = {}) {
  const m = readMission(key, home);
  if (!m) throw notFound(key);
  return missionView(m, { home, now, isAlive, listed, steps });
}

/** `m`'s track read as a view reads it (`trackOf`), its session read off `isAlive` and the
 * snapshot `listed`, null reading as the watcher down (`sessionBusy`). */
function trackRead(m, home, now, isAlive = pidAlive, listed = null) {
  const alive = aliveOnce(isAlive);
  return trackOf(m, recordLookup(home), now, () => readContext(m, waitingOf(linkedBoards(m, home)), now, alive, listed));
}

/** What a track write or a step move answers: `{ key, track }`, `track` as a view reads it
 * (`missionView`) off the same `isAlive` and snapshot `listed`, never the list. */
function trackAnswer(m, home, now, isAlive, listed) {
  return { key: m.key, track: trackSummary(trackRead(m, home, now, isAlive, listed)) };
}

// --- writes ---------------------------------------------------------------------------

/** `POST /api/mission/:key`: writes the whitelisted fields, creating the mission when it is
 * new (phase `grill`, state `waiting`, titled by its key, until the patch says otherwise).
 * A `prs` write keeps each PR a merge step names (`keepStepPrs`). Answers the stored record. */
export function upsertMission(key, patch, { home = boardHome(), now = Date.now() } = {}) {
  assertMissionKey(key);
  const fields = validatePatch(patch, now);
  const m = readMission(key, home) || newMission(key, now, {
    phase: fields.phase || 'grill',
    state: fields.state || 'waiting',
  });
  const { phase, state, ...rest } = fields;
  if (rest.prs) rest.prs = keepStoredStates(keepStepPrs(rest.prs, m), m.prs);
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
 * so is a held one for a PR it no longer lists. A merged fact carries `mergedSeenAt`, the
 * time the board first saw that PR merged, the held fact's (`mergedSeenAt`) once it reads
 * merged: a merge step's done time (`stepDoneAt`). `updatedAt` stays: a reading is not a change the mission
 * made. Answers the stored record. */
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
  for (const f of given) {
    if (!listed.has(prKey(f))) continue;
    const held = facts.get(prKey(f));
    if (f.state === 'merged') f.mergedSeenAt = mergedSeenAt(held) ?? iso(now);
    facts.set(prKey(f), f);
  }
  m.prFacts = [...facts.values()];
  return writeMission(m, home);
}

/** The record of work `key` a step move writes, or a 404. */
function trackRecord(key, home) {
  const m = readMission(key, home);
  if (!m) throw notFound(key);
  return m;
}

/** The session the watcher's snapshot `listed` lists as the writer `session` names itself
 * (`validateCaller`): the nearest process in its `under` it lists, by pid and start, else the
 * entry listed under its `id`; null when it lists neither, or reads down. */
function listedCaller(session, listed) {
  if (!session || !listed) return null;
  const entries = listed.sessions || [];
  for (const p of session.under || []) {
    const hit = entries.find(e => e.pid != null && e.pid === p.pid && sameStart(e.procStart, p.procStart));
    if (hit) return hit;
  }
  return (session.id !== undefined && entries.find(e => e.id === session.id)) || null;
}

/** `m` is a hand-started work with no step left (`hasOpenStep`), one stored with no track
 * included: it reads released (`handStartedState`) once no round of its waits on the PM, and
 * its session, the PM's own tab, binds to it no longer and may go on to start another work. */
export function handStartedDone(m) {
  return m.handStarted === true && !hasOpenStep(m);
}

/** `m` binds no session, whatever it records: it is released, or `handStartedDone`. */
function bindsNoOne(m) {
  return m.state === 'released' || handStartedDone(m);
}

/** Writes `m`, which a route may have bound one of `refs` to, the one write every route that
 * binds a session to a record ends in: each of `refs` `m` binds now (`boundTo`) is given up by
 * every other hand-started work with no step left that holds it (`giveUpFinished`). */
function writeBinding(m, refs, { home, now }) {
  writeMission(m, home);
  giveUpFinished(m.key, refs.filter(ref => boundTo(m, ref)), { home, now });
}

/** Each hand-started work other than `key` with no step left (`handStartedDone`) whose
 * session is one of `refs` gives it up as a leave records it (`recordLeft`), once that
 * session is `key`'s: one session is one work's, so a step of that work reopened later
 * parks it and never binds the session back. */
function giveUpFinished(key, refs, { home, now }) {
  if (!refs.length) return;
  for (const o of listMissions(home)) {
    if (o.key === key || !handStartedDone(o) || !refs.some(ref => boundTo(o, ref))) continue;
    recordLeft(o, currentSession(o), now);
    touch(o, now);
    writeMission(o, home);
  }
}

/** The record other than `key`'s that one of `refs` is bound to (`boundTo`), and that binds
 * (`bindsNoOne`), else null: one session is one record's (ADR 141). */
function boundElsewhere(key, refs, home) {
  if (!refs.length) return null;
  return listMissions(home).find(o => o.key !== key && !bindsNoOne(o) && refs.some(ref => boundTo(o, ref))) ?? null;
}

/** The record a hand-started session's first track write on `key` starts, unsaved: a new
 * mission's, titled by its key, marked `handStarted`, bound to `caller` (the session the
 * watcher lists as the writer, `listedCaller`) as a session's bind binds one (`bindTo`), and
 * linked to each board that session posted and no mission holds, oldest first, so a round of
 * its still waiting on the PM is the work's own and its next post lands on its newest. A write
 * naming no session, or one the watcher does not list or while it reads down, is a 404 saying
 * which. `boardUrl` gives a linked board's url. */
function handStartedRecord(key, session, caller, { home, now, isAlive, listed, boardUrl }) {
  const missing = !session ? 'the write names no session to start it for'
    : !listed ? 'the session watcher reads down, so no session it lists can start it'
      : !caller ? 'no session the session watcher lists is the writer, by its id or a process it runs under'
        : null;
  if (missing) throw refuse(`mission not found: ${key}, and ${missing}`, 404);
  const m = { ...newMission(key, now), handStarted: true };
  const ref = { id: caller.id, ...(caller.pid != null ? { pid: caller.pid, procStart: caller.procStart } : {}) };
  bindTo(m, ref, { beat: false, now, isAlive, listed });
  const at = iso(now);
  m.boards = boardSummaries(home)
    .filter(b => !b.mission && sessionMatches(b.session, ref))
    .sort((a, b) => String(a.updatedAt).localeCompare(String(b.updatedAt)))
    .slice(-MAX_BOARDS)
    .map(b => ({ id: b.id, url: boardUrl(b.id), at }));
  return m;
}

/** `POST /api/mission/:key/track`: sets the work's track, `{ steps: [...] }` in order
 * (`validateTrack`), whole or not at all: a malformed list is a 400 naming its first fault, a
 * released or retired work a 409 (`assertTrackOpen`), and neither writes anything. A writer
 * bound to another mission, by the session the watcher lists it as (`listedCaller`) or by
 * its `id`, is a 409 `{ error, mission }` naming that mission. On a key with no record, the
 * write starts a hand-started work (`handStartedRecord`), or is a 404. An empty list on a
 * hand-started work, starting or stored, is a 400: the prune deletes its record only once a
 * last step is done (src/store.mjs's `missionEndedAt`), so with none it would stay. A step id
 * the stored track holds keeps its stored `state` and `doneAt`, and its `reason` when the
 * write gives none and the state kept is waiting, its `open` too while it is held by you,
 * stored as the URL it names (`httpsUrl`) and dropped when it names none. An
 * `open` given on a step that is not waiting once its state is settled is a 400 naming the
 * step and the field. A merge step's PR joins the work's PR list
 * (`joinStepPrs`). No track write sets or clears `handStarted`. A writer the work binds is
 * given up by any other hand-started work with no step left (`giveUpFinished`). A work that
 * reads released by `handStartedDone` alone still takes the write. Answers `{ key, track }`
 * (`trackAnswer`). */
export function setTrack(key, body, { home = boardHome(), now = Date.now(), isAlive = pidAlive, listed = null, boardUrl = id => `/b/${id}` } = {}) {
  assertMissionKey(key);
  assertObject(body, 'the body');
  assertOnly(body, ['steps', 'session'], 'the body');
  validateCaller(body.session);
  const steps = validateTrack(body.steps);
  const caller = listedCaller(body.session, listed);
  const refs = [caller, body.session?.id !== undefined ? { id: body.session.id } : null].filter(Boolean);
  const elsewhere = boundElsewhere(key, refs, home);
  if (elsewhere) throw conflict({ error: `this session is bound to mission ${elsewhere.key}: it sets no other work's track`, mission: elsewhere.key });
  const m = readMission(key, home) ?? handStartedRecord(key, body.session, caller, { home, now, isAlive, listed, boardUrl });
  assertTrackOpen(m);
  if (m.handStarted === true && !steps.length) throw refuse('a hand-started work\'s track holds at least one step');
  const held = new Map((m.steps || []).map(s => [s.id, s]));
  steps.forEach((step, i) => {
    const before = held.get(step.id);
    if (!before) {
      if (step.state === 'done' && !step.doneAt) step.doneAt = iso(now);
    } else {
      step.state = before.state;
      if (before.doneAt) step.doneAt = before.doneAt;
      else delete step.doneAt;
      if (step.reason === undefined && before.state === 'waiting' && before.reason !== undefined) step.reason = before.reason;
      const kept = step.open === undefined && before.state === 'waiting' && step.holder === 'you' ? httpsUrl(before.open) : null;
      if (kept) step.open = kept;
    }
    if (step.open !== undefined && step.state !== 'waiting') throw refuse(`steps[${i}] (${step.id}).open goes only on a waiting step, and it stays ${step.state}`);
  });
  m.prs = joinStepPrs(m, steps);
  m.steps = steps;
  touch(m, now);
  writeBinding(m, refs, { home, now });
  return trackAnswer(m, home, now, isAlive, listed);
}

/** `POST /api/mission/:key/step/:id`: moves one step, `{ state: 'done' | 'now' | 'waiting',
 * reason?, open? }`, a waiting step needing its reason. Done stamps `doneAt` once, kept by a
 * repeat; leaving done drops it. A reason replaces the stored one, and a move to done or now
 * without one drops it. `open` (`stepOpen`) goes only with a waiting move, and a move without
 * it drops the stored one. An unknown step is a 404; a released or retired work
 * (`assertTrackOpen`) and a merge step naming a PR, whose state is that PR's fact
 * (`factBound`), are a 409. Answers `{ key, track }` (`trackAnswer`). */
export function moveStep(key, id, body, { home = boardHome(), now = Date.now(), isAlive = pidAlive, listed = null } = {}) {
  assertMissionKey(key);
  assertObject(body, 'the body');
  assertOnly(body, ['state', 'reason', 'open', 'session'], 'the body');
  validateCaller(body.session);
  const state = oneOf(body.state, STEP_MOVES, 'state');
  const reason = body.reason == null ? undefined : str(body.reason, 'reason', MAX_STEP_TEXT_CHARS);
  if (state === 'waiting' && !reason?.trim()) throw refuse('a waiting step needs its reason');
  if (body.open != null && state !== 'waiting') throw refuse('open goes only with a waiting move');
  const m = trackRecord(key, home);
  assertTrackOpen(m);
  const step = (m.steps || []).find(s => s.id === id);
  if (!step) throw refuse(`step not found: ${id}`, 404);
  const open = body.open == null ? undefined : stepOpen(body.open, step.holder, 'open');
  if (factBound(step)) throw conflict({ error: `step ${id} is the merge of ${step.pr}: it is done when GitHub reads that PR merged` });
  if (state === 'done') step.doneAt = step.state === 'done' && step.doneAt ? step.doneAt : iso(now);
  else delete step.doneAt;
  step.state = state;
  if (reason !== undefined) step.reason = reason;
  else delete step.reason;
  if (open !== undefined) step.open = open;
  else delete step.open;
  touch(m, now);
  writeMission(m, home);
  return trackAnswer(m, home, now, isAlive, listed);
}

/** `POST /api/mission/:key/step/:id/done`: the browser's Done beside a step's link, its one
 * write to a track, its body `{}`. It ticks only a step that asks by its link (`waitsByLink`),
 * as a move to done does (`moveStep`), dropping its reason and link; any other step, a broken
 * one included, and a released or retired work (`assertTrackOpen`), is a 409. An unknown step
 * is a 404. Answers `{ key, track }` (`trackAnswer`). */
export function tickStep(key, id, body, opts = {}) {
  const { home = boardHome() } = opts;
  assertMissionKey(key);
  assertObject(body, 'the body');
  assertOnly(body, [], 'the body');
  const m = trackRecord(key, home);
  assertTrackOpen(m);
  const step = (m.steps || []).find(s => s.id === id);
  if (!step) throw refuse(`step not found: ${id}`, 404);
  if (!waitsByLink(m, step, recordLookup(home))) throw conflict({ error: `step ${id} waits on no link of yours: only such a step is done from the board` });
  return moveStep(key, id, { state: 'done' }, opts);
}

/** `POST /api/mission/:key/launch`: the one check that keeps a mission to one live session.
 * A live session already bound throws a 409 carrying it, and `silent: true` when it reads
 * stalled by silence with its process alive. Past `MAX_WORKING` working or
 * `MAX_ALIVE` alive sessions across the other missions (`liveCounts`), the mission queues with its launch
 * recorded in `queue` and answers `{ queued: true }`; else a session is reserved, the
 * mission moves to working in `phase`, and it answers `{ launch: true }`. Either way a
 * hand-started work is hand-started no longer. */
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
  // A launch makes the work the Master Chief's, whose scripts pass a hand-started one by.
  delete m.handStarted;
  const records = listMissions(home);
  const lookup = recordLookup(home, records);
  const others = records.filter(o => o.key !== key).map(o => missionView(o, { home, now, isAlive, listed, lookup }));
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
  bindTo(m, given, { beat: body.beat === true, now, isAlive, listed });
  return writeMission(m, home);
}

/** `bindSession`'s rule on record `m`, in place and unwritten: binds the session `given`
 * names, or heartbeats the one bound, or throws the 409 that route answers. A hand-started
 * work's first track write binds its session through it too (`handStartedRecord`). */
function bindTo(m, given, { beat, now, isAlive, listed }) {
  const at = iso(now);
  const bound = currentSession(m);
  if (beat && !(bound && !isReservation(bound) && sessionMatches(bound, given))) {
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
}

// --- binding by session id (ADR 141)---------------------------------------------------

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
 * the record drops it here (`leaversFor`). A 200 has any hand-started work with no step left
 * that held the session give it up (`giveUpFinished`). */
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
  const held = boundElsewhere(key, [ref], home);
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
  writeBinding(m, [ref], { home, now });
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
 * `{ error: 'not bound', session }`. A takeover's asker bound here is given up by any
 * hand-started work with no step left that held it (`writeBinding`). */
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
  } else recordLeft(m, bound, now);
  touch(m, now);
  writeBinding(m, t ? [askerOf(t)] : [], { home, now });
  return answer;
}

/** `m`'s bound session `bound` left, in place and unwritten: `session: { ended, leftAt }`
 * with the `left` it carried, and, stored working, `m` moves to waiting. */
function recordLeft(m, bound, now) {
  const left = leftOf(bound);
  m.session = { ended: endedSession(bound), leftAt: iso(now), ...(left.length ? { left } : {}) };
  if (m.state === 'working') moveTo(m, { state: 'waiting' }, now);
}

/** The pm orders on `m` its session has not marked seen, oldest first. */
const unseenOrders = m => (m.orders || []).filter(o => o.kind === 'pm' && !o.ackedAt);

/** `GET /api/binding`: the mission `ref` (`{ id, pid?, procStart? }`) is bound to among the
 * stored `records`, with its pending `takeover` (`{ by, at }`), its pm orders not yet seen,
 * its `handoff`, its `rejoin` (`rejoinOf`, read off `listed`, the watcher's latest
 * snapshot) and `reopened`, the rounds reopened under it as its latest join or takeover
 * recorded them (`recordReopened`), less any since sent or closed; all null and empty when it is bound to none,
 * save `takeoverDropped`, the takeover it asked for and no longer waits on (`droppedFor`). A record
 * that binds no one (`bindsNoOne`), a launch's bare reservation and a session that left bind no
 * one. A plain scan of the records and the
 * snapshot in memory, no process read, and a board read only for a reopened round: a hook
 * asks it every minute (src/bindings.mjs keeps the records). */
export function bindingFor(records, ref, { listed = null, home = boardHome() } = {}) {
  let hit = null;
  for (const m of records) {
    if (bindsNoOne(m) || !boundTo(m, ref)) continue;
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
 * (`by: 'master-chief'`). A comment and a pm order need their `text`. A card's order on a
 * hand-started work is a 409: its session is a tab the PM runs, and the Master Chief, who
 * carries a card's orders, passes such a work by. */
export function addOrder(key, body, { home = boardHome(), now = Date.now() } = {}) {
  assertMissionKey(key);
  assertObject(body, 'the body');
  assertOnly(body, ['kind', 'text'], 'the body');
  const kind = oneOf(body.kind, ORDER_KINDS, 'kind');
  const text = body.text === undefined ? undefined : bytes(body.text, 'text', MAX_TEXT_BYTES);
  if (kind !== 'stop' && !(text && text.trim())) throw refuse(`a ${kind} order needs its text`);
  const m = readMission(key, home);
  if (!m) throw notFound(key);
  if (m.handStarted === true && CARD_ORDER_KINDS.includes(kind)) {
    throw conflict({ error: `${key} is hand-started: its session is your own tab, and nothing carries a card's order to it` });
  }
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
 * mission, `by` being `'round'`: `'card'` stands in records from when the Missions page's
 * cards could fire. Answers the stored record, or null
 * when the round fired nothing or the board has no mission. */
export function recordFire(board, round, { home = boardHome(), now = Date.now() } = {}) {
  if (!board.mission || !roundFired(board, round)) return null;
  return upsertMission(board.mission, { fire: { by: 'round' } }, { home, now });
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

/** A board posted for mission `key`: appends `{ id, url, at }` to the mission's `boards`
 * (a board already listed moves to the end, so the last entry is the latest board). A
 * mission not stored (never made, or pruned) is made by no post (ADR 169): the answer is
 * null. Answers the stored record. */
export function linkBoard(key, { id, url }, { home = boardHome(), now = Date.now() } = {}) {
  assertMissionKey(key);
  const m = readMission(key, home);
  if (!m) return null;
  m.boards = [...(m.boards || []).filter(b => b.id !== id), { id, url, at: iso(now) }].slice(-MAX_BOARDS);
  touch(m, now);
  return writeMission(m, home);
}
