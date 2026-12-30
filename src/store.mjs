// Board JSON persistence under CLAUDE_BOARD_HOME. See PROTOCOL.md "Paths".
//
// $CLAUDE_BOARD_HOME/boards/<boardId>.json    the board document, the only mutable truth
// $CLAUDE_BOARD_HOME/pages/<boardId>.html     emitted projection, standalone-openable
// $CLAUDE_BOARD_HOME/pages/ui-<hash>.js       the shared client script a page names
// $CLAUDE_BOARD_HOME/pages/styles-<hash>.css  the shared stylesheet a page names
// $CLAUDE_BOARD_HOME/pages/mermaid-<hash>.js  the shared diagram engine, named by ui.js
//                                             rather than by any page (see sweep below)
// $CLAUDE_BOARD_HOME/pages/<boardId>/<name>    the images pasted into the board's answers
//                                             and comments (src/images.mjs), a page-relative
//                                             path served as `/b/<boardId>/<name>`
//
// The three shared assets are siblings of the page ON PURPOSE (ADR 70): a bare filename is
// the one reference that resolves the same served (`/b/<name>`) and opened from Finder
// (`./<name>`). They are content-addressed and append-only — see src/assets.mjs.
//
// Writes are atomic (temp file + rename) so a mid-write daemon restart cannot
// corrupt a board: a reader always sees either the old or the new content, never a
// partial one.

import { readFileSync, openSync, writeSync, fsyncSync, fstatSync, closeSync, renameSync, mkdirSync, readdirSync, unlinkSync, existsSync, statSync, rmSync } from 'node:fs';
import { randomBytes } from 'node:crypto';
import { closeLapsedAwaitedRounds, questionBlocks } from './badge.mjs';
import { SHARED_ASSETS, ASSET_NAME, assetsNamedBy } from './assets.mjs';
import { IMAGE_NAME } from './images.mjs';
import { hasOpenStep, stepDoneAt } from './step-done.mjs';
import { roundFacts } from './mission-pages.mjs';
import path from 'node:path';
import os from 'node:os';

// The default moved out of ~/Documents/renders/board on 2026-07-30: the renders
// directory is one author's /visualize convention and means nothing to anyone else,
// while Application Support is where a macOS daemon's own state belongs. No migration
// is built, deliberately — there is no installed base, and a board is addressed by id
// from the index rather than by path.
export function boardHome() {
  return process.env.CLAUDE_BOARD_HOME || path.join(os.homedir(), 'Library', 'Application Support', 'claude-board');
}

function boardsDir(home = boardHome()) {
  return path.join(home, 'boards');
}

function pagesDir(home = boardHome()) {
  return path.join(home, 'pages');
}

// $CLAUDE_BOARD_HOME/missions/<key>.json, one record per mission (src/missions.mjs).
function missionsDir(home = boardHome()) {
  return path.join(home, 'missions');
}

/** What a board id is allowed to be. Canonical here rather than in a caller because
 * THIS module is what turns an id into a filesystem path, and a pattern enforced at the
 * route is a pattern the next route forgets: `POST /api/board` used to hand
 * `body.boardId` straight to readBoard, so an id of `../../../../tmp/victim/settings`
 * read and then OVERWROTE a file outside the store. Minted ids are
 * `b_<32 hex>` (src/board.mjs); the class is wider than that so an id minted by an older
 * version still resolves, and narrow enough that no member of it contains a separator,
 * a dot, or a NUL. */
export const SAFE_BOARD_ID = /^[A-Za-z0-9_-]{1,64}$/;

/** Every path built from an id goes through here. Throws rather than returning null:
 * an id that cannot be a path is a caller bug or an attack, and both deserve to be loud
 * — readBoard turns it back into a 400 for the one caller that takes ids from the wire. */
function assertSafeId(id) {
  if (typeof id !== 'string' || !SAFE_BOARD_ID.test(id)) {
    throw Object.assign(new Error(`unsafe board id: ${JSON.stringify(String(id))}`), { status: 400 });
  }
  return id;
}

// The store holds every question, answer, note and snapshotted source file from every
// session and every project, and forgets none of it on its own — nothing here expires,
// sweeps or reaps. `pruneStore` below is the only thing that ever removes a board, and
// only a person firing it by hand from the index's settings panel runs it (ADR 71).
// Confidentiality is not something to leave to
// whatever the parent directory happens to be: dirs are owner-only, files are owner-only.
// (A creation mode is masked by umask, so these are a ceiling, never a floor.)
const DIR_MODE = 0o700;
const FILE_MODE = 0o600;

function ensureDirs(home = boardHome()) {
  mkdirSync(boardsDir(home), { recursive: true, mode: DIR_MODE });
  mkdirSync(pagesDir(home), { recursive: true, mode: DIR_MODE });
}

/** What a mission key is allowed to be: a spec's descriptor, such as `FRONT_AGENT`. Held
 * here for the reason `SAFE_BOARD_ID` above is: this module turns the key into a path. */
export const SAFE_MISSION_KEY = /^[A-Za-z0-9_-]{1,80}$/;

/** Throws a 400 for a key that cannot be a mission's filename, as `assertSafeId` does for a
 * board id. */
export function assertMissionKey(key) {
  if (typeof key !== 'string' || !SAFE_MISSION_KEY.test(key)) {
    throw Object.assign(new Error(`mission ${JSON.stringify(key) ?? String(key)} is not a mission key: letters, digits, - and _, at most 80`), { status: 400 });
  }
  return key;
}

function missionPath(key, home = boardHome()) {
  return path.join(missionsDir(home), `${assertMissionKey(key)}.json`);
}

/** `m` as the state list stands since ADR 130, which renamed a mission's last state from
 * `landed` to `released`: `state`, `landedAt` and every `history` entry moved over. Answers
 * `m` itself when it holds nothing to move, so a caller tells a migration by identity. */
export function releasedRecord(m) {
  if (!m || typeof m !== 'object') return m;
  const history = Array.isArray(m.history) ? m.history : null;
  const stale = m.state === 'landed' || 'landedAt' in m || !!history?.some(h => h && h.state === 'landed');
  if (!stale) return m;
  const { landedAt, ...rest } = m;
  const out = { ...rest };
  if (out.state === 'landed') out.state = 'released';
  if (out.state === 'released' && !out.releasedAt && landedAt) out.releasedAt = landedAt;
  if (history) out.history = history.map(h => (h && h.state === 'landed' ? { ...h, state: 'released' } : h));
  return out;
}

function readMissionFile(key, home) {
  try {
    return JSON.parse(readFileSync(missionPath(key, home), 'utf8'));
  } catch (err) {
    if (err.code === 'ENOENT') return null;
    throw err;
  }
}

/** The stored mission record for `key`, or null when there is none. A record from before
 * ADR 130 reads as `releasedRecord` makes it; the file itself is rewritten only by
 * `migrateMissions`, so a read never writes. */
export function readMission(key, home = boardHome()) {
  return releasedRecord(readMissionFile(key, home));
}

/** Atomically writes `mission` to its record, by the same temp-and-rename a board takes. */
export function writeMission(mission, home = boardHome()) {
  atomicWrite(missionPath(mission.key, home), JSON.stringify(mission, null, 2));
  return mission;
}

// $CLAUDE_BOARD_HOME/spin-down.json, the one spin-down flag (src/spin-down.mjs): present
// while spin-down is on, absent while it is off.
function spinDownPath(home) {
  return path.join(home, 'spin-down.json');
}

/** The stored spin-down flag, or null while none is stored (off). A file that does not
 * parse reads as on, so a torn write never lets a merge through. */
export function readSpinDownFile(home = boardHome()) {
  let text;
  try {
    text = readFileSync(spinDownPath(home), 'utf8');
  } catch (err) {
    if (err.code === 'ENOENT') return null;
    throw err;
  }
  try {
    return JSON.parse(text);
  } catch {
    return { on: true };
  }
}

/** Writes the spin-down flag, or removes it when `flag` is null. */
export function writeSpinDownFile(flag, home = boardHome()) {
  if (flag === null) {
    try {
      unlinkSync(spinDownPath(home));
    } catch (err) {
      if (err.code !== 'ENOENT') throw err;
    }
    return null;
  }
  atomicWrite(spinDownPath(home), JSON.stringify(flag, null, 2));
  return flag;
}

/** Calls `visit(key)` for every mission record file in the store, temp files left out. A
 * throw from `visit` skips that file with a warning, as the board summaries skip an unreadable board file. */
function eachMissionKey(home, visit) {
  for (const f of storeFiles(missionsDir(home)) ?? []) {
    try {
      visit(f.slice(0, -'.json'.length));
    } catch (err) {
      warnUnreadable(`missions/${f}`, err);
    }
  }
}

/** Every readable mission record, a copy per call. Reads only the record files that
 * changed since the last call (`memoizedDir` below); one that does not parse is skipped,
 * warned once per change, and one that will not open is skipped and tried again at the
 * next call (`readStoreFile`). */
export function listMissions(home = boardHome()) {
  return memoizedDir(missionsDir(home), f => {
    const key = f.slice(0, -'.json'.length);
    const m = readStoreFile(`missions/${f}`, () => readMission(key, home));
    return m && m.key !== key ? null : m;
  }).map(m => structuredClone(m));
}

/** Rewrites every mission record from before ADR 130 as `releasedRecord` reads it, once the
 * daemon holds its port, so a start that cannot bind leaves the store as an older daemon
 * still serving it reads it. A record already migrated is left untouched, so a second start
 * rewrites nothing. Answers the keys rewritten. */
export function migrateMissions(home = boardHome()) {
  const migrated = [];
  eachMissionKey(home, key => {
    const stored = readMissionFile(key, home);
    const m = releasedRecord(stored);
    if (m === stored || !m || m.key !== key) return;
    writeMission(m, home);
    migrated.push(key);
  });
  return migrated;
}

/** How long a mission's record outlives its work's retirement before a prune removes it. */
export const MISSION_RETENTION_MS = 30 * 24 * 60 * 60 * 1000;

/** When `m`'s work ended, as epoch ms, or NaN: its `retiredAt`, else, for a hand-started
 * work, which nothing retires, the latest done time of a track whose every step is done.
 * Read off the record alone: its session may still live. */
export function missionEndedAt(m) {
  const retired = Date.parse(m.retiredAt);
  if (Number.isFinite(retired) || m.handStarted !== true) return retired;
  if (!Array.isArray(m.steps) || !m.steps.length || hasOpenStep(m)) return NaN;
  return Math.max(...m.steps.map(s => Date.parse(stepDoneAt(m, s))));
}

/** Delete every mission record whose work ended (`missionEndedAt`) at least
 * `MISSION_RETENTION_MS` ago, and return their keys. A record that never ended, whose time
 * does not parse, or that holds a step not done (`hasOpenStep`) is kept: a step still to do
 * is open work, a deploy still to come among them. Called from `pruneStore` alone. */
function pruneRetiredMissions(home, now) {
  const removed = [];
  for (const m of listMissions(home)) {
    const ended = missionEndedAt(m);
    if (!Number.isFinite(ended) || now - ended < MISSION_RETENTION_MS || hasOpenStep(m)) continue;
    try { unlinkSync(missionPath(m.key, home)); } catch (err) { if (err.code !== 'ENOENT') throw err; }
    removed.push(m.key);
  }
  return removed;
}

function boardPath(id, home = boardHome()) {
  return path.join(boardsDir(home), `${assertSafeId(id)}.json`);
}

function pagePath(id, home = boardHome()) {
  return path.join(pagesDir(home), `${assertSafeId(id)}.html`);
}

/** The folder beside a board's page that holds its pasted images. A board id has no dot
 * and an asset name always does, so it is never mistaken for either (see
 * `sweepUnreferencedAssets`, which lists only files with an asset's name). */
function boardImagesDir(id, home = boardHome()) {
  return path.join(pagesDir(home), assertSafeId(id));
}

/** The absolute path of one of `id`'s images, as a packet names it. */
export function boardImagePath(id, name, home = boardHome()) {
  if (!IMAGE_NAME.test(name)) throw Object.assign(new Error(`not an image name: ${JSON.stringify(name)}`), { status: 400 });
  return path.join(boardImagesDir(id, home), name);
}

/** Write each of `files` (name -> bytes) into the board's image folder. A name is the
 * hash of its bytes, so one already there is already right and is left alone. */
export function writeBoardImages(id, files, home = boardHome()) {
  for (const [name, bytes] of files) {
    const target = boardImagePath(id, name, home);
    if (!existsSync(target)) atomicWrite(target, bytes);
  }
}

/** One stored image's bytes, or null when the board has none by that name. */
export function readBoardImage(id, name, home = boardHome()) {
  try {
    return readFileSync(boardImagePath(id, name, home));
  } catch (err) {
    if (err.code === 'ENOENT') return null;
    throw err;
  }
}

/** Atomic write: temp file in the same directory, fsync, then rename over the target.
 * The fsync is what makes the rename's atomicity mean anything after a hard stop: the
 * daemon runs under launchd `KeepAlive` and is SIGKILLed on reload, and a rename that
 * lands before the data it renames leaves a zero-length or truncated board file behind
 * — which is exactly the corrupt file the board summaries below have to survive. Answers the written
 * file's stat, taken before the rename, so it is the stat of what was written and nothing
 * else's. */
function atomicWrite(targetPath, contents) {
  mkdirSync(path.dirname(targetPath), { recursive: true, mode: DIR_MODE });
  const tmp = `${targetPath}.tmp-${process.pid}-${randomBytes(4).toString('hex')}`;
  const fd = openSync(tmp, 'wx', FILE_MODE);
  let stat;
  try {
    // Looped on the returned count. `fs.writeSync` issues exactly one
    // write(2) and returns the byte count -- it does not loop, and a short write
    // returns a partial count WITHOUT throwing. fsync+rename would then publish a
    // truncated file as the authoritative board: readBoard throws SyntaxError,
    // the board summaries drop the file, and the thread disappears from the index. Node's
    // own writeFileSync loops in C++ for the same reason.
    const buf = Buffer.isBuffer(contents) ? contents : Buffer.from(contents, 'utf8');
    let off = 0;
    while (off < buf.length) {
      const n = writeSync(fd, buf, off, buf.length - off);
      if (!(n > 0)) throw new Error(`short write to ${tmp}: wrote ${off} of ${buf.length} bytes`);
      off += n;
    }
    fsyncSync(fd);
    stat = fstatSync(fd);
  } finally {
    closeSync(fd);
  }
  renameSync(tmp, targetPath);
  return stat;
}

/** Whether board `id` is in the store, by its file alone: a mission's board is chosen on
 * every post its session makes, and parsing a board that size twice per post is the cost
 * this avoids. */
export function boardExists(id, home = boardHome()) {
  if (typeof id !== 'string' || !SAFE_BOARD_ID.test(id)) return false;
  return existsSync(boardPath(id, home));
}

export function readBoard(id, home = boardHome()) {
  try {
    // Every reader of a whole stored board comes through here (the board summaries
    // below apply the same sweep at each read), which is why the one fact a stored board cannot
    // know about itself is applied here rather than at each of the five surfaces
    // that would otherwise each need its own clock: a round whose
    // wait has already died stops being awaited. See closeLapsedAwaitedRounds
    // (src/badge.mjs) for why the flag moves and the deadline stays.
    return parseBoard(readFileSync(boardPath(id, home), 'utf8'), Date.now());
  } catch (err) {
    if (err.code === 'ENOENT') return null;
    throw err;
  }
}

/** Board JSON `text` as it reads at `nowMs`: a round whose wait lapsed by then reads
 * unawaited. Throws on text that is not JSON and on rounds the sweep cannot walk. */
function parseBoard(text, nowMs) {
  const board = JSON.parse(text);
  closeLapsedAwaitedRounds(board, nowMs);
  if (board && typeof board === 'object') dropNonObjectOptions(board.blocks);
  return board;
}

/** Drops each question option in `blocks` that is not an object. A post never stores one,
 * and every reader takes an option for an object, so a hand-edited file's null option is
 * dropped here, where a stored file is read. */
function dropNonObjectOptions(blocks) {
  for (const q of questionsOf(blocks)) {
    if (Array.isArray(q.options)) q.options = q.options.filter(o => o !== null && typeof o === 'object');
  }
}

/** The question blocks in `blocks`, walked as `questionBlocks` walks a board's, one
 * top-level block at a time: a block it cannot walk, one whose context is not a list say,
 * adds none. */
function questionsOf(blocks) {
  return (Array.isArray(blocks) ? blocks : []).flatMap(b => {
    try {
      return questionBlocks({ blocks: [b] });
    } catch {
      return [];
    }
  });
}

/** The board files whose blocks readBoardBlocks holds, by path, least recently read
 * first, each `{ stamp, size, blocks }`. Bounded by the files' sizes: past
 * BLOCKS_HELD_BYTES the least recently read go, the one just read always kept, so a
 * 26 MB board leaves room for little beside it, and two such boards read in turn are each
 * parsed again. */
const heldBlocks = new Map();
const BLOCKS_HELD_BYTES = 32 * 1024 * 1024;

/** Board `id`'s blocks as stored, deep-frozen, or null when there is no such board: parsed
 * once per stamp (size, mtime, inode, as the summaries below), so a tab flipping
 * through a board's rounds, each flip a fill read of its stages (src/server.mjs's
 * handleGetPage), parses an unchanged file once. Blocks only, which no clock changes, so
 * nothing here is swept as readBoard's rounds are. */
export function readBoardBlocks(id, home = boardHome()) {
  const file = boardPath(id, home);
  let fd;
  try {
    fd = openSync(file, 'r');
  } catch (err) {
    if (err.code !== 'ENOENT') throw err;
    heldBlocks.delete(file);
    return null;
  }
  let entry;
  try {
    const stat = fstatSync(fd);
    const stamp = stampOf(stat);
    entry = heldBlocks.get(file);
    if (!entry || entry.stamp !== stamp) {
      const { blocks } = JSON.parse(readFileSync(fd, 'utf8'));
      dropNonObjectOptions(blocks);
      entry = { stamp, size: stat.size, blocks: deepFreeze(blocks) };
    }
  } finally {
    closeSync(fd);
  }
  heldBlocks.delete(file);
  heldBlocks.set(file, entry);
  let bytes = 0;
  for (const e of heldBlocks.values()) bytes += e.size;
  for (const [f, e] of heldBlocks) {
    if (bytes <= BLOCKS_HELD_BYTES || f === file) break;
    heldBlocks.delete(f);
    bytes -= e.size;
  }
  return entry.blocks;
}

function deepFreeze(value) {
  if (value && typeof value === 'object' && !Object.isFrozen(value)) {
    Object.freeze(value);
    for (const v of Object.values(value)) deepFreeze(v);
  }
  return value;
}

export function writeBoard(board, home = boardHome()) {
  ensureDirs(home);
  const stat = atomicWrite(boardPath(board.id, home), JSON.stringify(board, null, 2));
  const stamp = stampOf(stat);
  memoFor(boardsDir(home)).set(`${board.id}.json`, { stamp, value: summarize(board, stamp) });
  return board;
}

/** The path of a shared asset, from a name that may have come off the wire. Same
 * discipline as `boardPath` above: the pattern is enforced HERE, where a name becomes a
 * filesystem path, and not at the one route that reads one. */
function assetPath(name, home = boardHome()) {
  if (typeof name !== 'string' || !ASSET_NAME.test(name)) {
    throw Object.assign(new Error(`unsafe asset name: ${JSON.stringify(String(name))}`), { status: 400 });
  }
  return path.join(pagesDir(home), name);
}

/** Put the shared assets on disk, skipping any that is already there.
 *
 * Never overwrites, and that is the rule the whole scheme rests on (ADR 70): the name IS
 * the hash of the contents, so a file that exists under a given name already holds exactly
 * the bytes we would write, and every page ever written that names it is entitled to keep
 * getting them. An overwrite could only ever be a no-op or a corruption, so it is simply
 * not attempted.
 *
 * `atomicWrite` rather than a bare `openSync(..., 'wx')`: a create-in-place interrupted
 * mid-write would leave a TRUNCATED file that now exists, so this function would skip it
 * forever and every page naming it would load half a script. Temp-then-rename means a
 * crash leaves the target absent and the next write retries.
 *
 * `assets` is parameterised for the same reason `sharedAssets()` is — so a check can write
 * a stand-in "next version" of the payload through this exact code path. */
export function writeSharedAssets(home = boardHome(), assets = SHARED_ASSETS) {
  ensureDirs(home);
  for (const asset of assets) {
    const target = assetPath(asset.name, home);
    if (existsSync(target)) continue;
    atomicWrite(target, asset.contents);
  }
}

/** Writes the page, and the assets it names FIRST — never the other way round. A page is
 * reachable the instant it lands (the daemon serves it, Finder opens it), so publishing
 * one that names a file not yet on disk is a window in which the archive is broken. */
export function writePage(id, html, home = boardHome()) {
  ensureDirs(home);
  writeSharedAssets(home);
  atomicWrite(pagePath(id, home), html);
}

/** A shared asset's bytes, or null if this store has never written one under that name.
 * Bytes, not a string: this is served verbatim over HTTP, and re-encoding it through
 * UTF-16 and back to satisfy a `content-length` is work with nothing to show for it. */
export function readAsset(name, home = boardHome()) {
  try {
    return readFileSync(assetPath(name, home));
  } catch (err) {
    if (err.code === 'ENOENT') return null;
    throw err;
  }
}

export function readPage(id, home = boardHome()) {
  try {
    return readFileSync(pagePath(id, home), 'utf8');
  } catch (err) {
    if (err.code === 'ENOENT') return null;
    throw err;
  }
}

// --- what a file holds, read once per change ---
//
// Each stored file's reading is kept in daemon memory under its stamp, its size, mtime and
// inode, and read again only once the stamp moves: a write lands a new inode (atomicWrite
// renames a temp file over the old one), so a write by any process moves it. A walk of the
// store then costs a readdir and a stat per file, and parses only the files that changed.
// Nothing here outlives the process: a restart reads each file once more (`warmSummaries`).
const fileMemos = new Map(); // directory -> Map(file name -> { stamp, value })

const stampOf = stat => `${stat.size}:${stat.mtimeMs}:${stat.ino}`;

function memoFor(dir) {
  let memo = fileMemos.get(dir);
  if (!memo) fileMemos.set(dir, (memo = new Map()));
  return memo;
}

/** What `read(stamp)` made of file `f` of `dir` at its current `stat`, read only when the
 * stamp moved since the last read. A read that answers `undefined` (the file went, or would
 * not open) is not kept. */
function memoized(dir, f, stat, read) {
  const memo = memoFor(dir);
  const stamp = stampOf(stat);
  const held = memo.get(f);
  if (held && held.stamp === stamp) return held.value;
  const value = read(stamp);
  if (value === undefined) memo.delete(f);
  else memo.set(f, { stamp, value });
  return value;
}

/** The stored `.json` files of `dir`, temp files left out, in directory order; null when
 * `dir` does not exist. */
function storeFiles(dir) {
  let names;
  try {
    names = readdirSync(dir);
  } catch (err) {
    if (err.code === 'ENOENT') return null;
    throw err;
  }
  return names.filter(f => f.endsWith('.json') && !f.includes('.tmp-'));
}

/** Says that store file `where` (`boards/<id>.json`) is skipped, and why. */
export function warnUnreadable(where, err) {
  console.warn(`claude-board: skipping unreadable store file ${where}: ${(err && err.message) || err}`);
}

/** What `read()` answers for store file `where`, or, when it throws, what a failed read
 * leaves in the memo: null, kept under the file's stamp, for a file that does not parse or
 * has the wrong shape; undefined, kept for nothing, for one the system would not open or
 * read (`EACCES`, `EMFILE`, `EIO`), which may open at the next read with its stamp
 * unchanged. Warned unless the file went. */
function readStoreFile(where, read) {
  try {
    return read();
  } catch (err) {
    if (err?.code !== 'ENOENT') warnUnreadable(where, err);
    return err?.syscall ? undefined : null;
  }
}

/** The stat of file `f` of `dir`, or null when it went or will not be looked at. */
function statOf(dir, f) {
  try {
    return statSync(path.join(dir, f));
  } catch {
    return null;
  }
}

/** `memoized` over every stored `.json` file of `dir`, temp files left out, in directory
 * order; files no longer there are forgotten. A value of null is left out of the answer. */
function memoizedDir(dir, read) {
  const names = storeFiles(dir);
  if (!names) {
    fileMemos.delete(dir);
    return [];
  }
  const memo = memoFor(dir);
  const seen = new Set();
  const values = [];
  for (const f of names) {
    const stat = statOf(dir, f);
    if (!stat) continue;
    seen.add(f);
    const value = memoized(dir, f, stat, stamp => read(f, stamp));
    if (value) values.push(value);
  }
  for (const f of memo.keys()) if (!seen.has(f)) memo.delete(f);
  return values;
}

/** A board's summary: the fields the Boards list, the waiting rows and the mission views
 * read, never its stage html. Its rounds as stored, each with its page, pictures, parts and
 * standing (`roundFacts`); `blocks` its question blocks alone,
 * flattened (`questionsOf`, so a block it cannot walk still leaves the board listed as
 * `readBoard` reads it), each with what an asker reads and what search reads; `answers` each
 * question's status, chosen values and note, and `images: true` where pictures came with it;
 * `comments` each comment's text, round and time; `stamp`
 * the file's. Round state that hangs on the
 * clock is not settled here: `atRead` settles it at each read. */
function summarize(board, stamp) {
  if (!board || typeof board !== 'object') return null;
  const questions = questionsOf(board.blocks);
  const stored = board.answers && typeof board.answers === 'object' ? board.answers : {};
  const answers = {};
  for (const q of questions) {
    const a = Object.hasOwn(stored, q.id) ? stored[q.id] : null;
    if (a && typeof a === 'object') answers[q.id] = { status: a.status, choice: a.choice, note: a.note, ...(a.images?.length ? { images: true } : {}) };
  }
  return JSON.parse(JSON.stringify({
    id: board.id,
    thread: board.thread,
    cwd: board.cwd,
    title: board.title,
    createdAt: board.createdAt,
    updatedAt: board.updatedAt,
    session: board.session,
    mission: board.mission,
    rounds: roundFacts(Array.isArray(board.rounds) ? board.rounds : [], board.blocks, questions, board.session),
    blocks: questions.map(q => ({
      kind: 'question',
      id: q.id,
      round: q.round,
      prompt: q.prompt,
      widget: q.widget,
      action: q.action,
      options: (Array.isArray(q.options) ? q.options : []).map(o => ({ label: o && o.label })),
    })),
    answers,
    comments: (Array.isArray(board.comments) ? board.comments : []).filter(c => c && typeof c.text === 'string')
      .map(c => ({ round: c.round, text: c.text, createdAt: c.createdAt })),
    stamp,
  }));
}

/** `summary` as it reads at `nowMs`: a round whose wait has lapsed reads unawaited, as
 * `readBoard` reads it. A fresh object per read, so the clock never lands in the memo. */
function atRead(summary, nowMs) {
  const view = { ...summary, rounds: summary.rounds.map(r => ({ ...r })) };
  closeLapsedAwaitedRounds(view, nowMs);
  return view;
}

/** The summary of board file `f`, parsed as `readBoard` parses it at a time before every
 * deadline, so it skips the files `readBoard` throws on and closes no round; what a failed
 * read leaves as `readStoreFile` says. */
function readSummary(f, stamp, home) {
  return readStoreFile(`boards/${f}`, () =>
    summarize(parseBoard(readFileSync(boardPath(f.slice(0, -'.json'.length), home), 'utf8'), -Infinity), stamp));
}

/** Every stored board's summary (`summarize`) as it reads at `nowMs`, in directory order, a
 * file that will not read left out. Parses only the board files that changed since the last
 * call. */
export function boardSummaries(home = boardHome(), nowMs = Date.now()) {
  return memoizedDir(boardsDir(home), (f, stamp) => readSummary(f, stamp, home)).map(s => atRead(s, nowMs));
}

/** Board `id`'s summary as it reads now, or null when it is not stored or will not read.
 * Parses the file only when it changed since it was last read. */
export function boardSummary(id, home = boardHome()) {
  const file = boardPath(id, home);
  const f = path.basename(file);
  let stat;
  try {
    stat = statSync(file);
  } catch (err) {
    if (err.code !== 'ENOENT') throw err;
    memoFor(boardsDir(home)).delete(f);
    return null;
  }
  const summary = memoized(boardsDir(home), f, stat, stamp => readSummary(f, stamp, home));
  return summary ? atRead(summary, Date.now()) : null;
}

/** Reads every board summary not read yet, so the first page opened after a start finds them
 * read: one file a turn of the event loop, the newest first, so a request waits for one file
 * at most, until `stopped()`. A file written, removed or unreadable meanwhile is as in any
 * other read of the summaries. */
export async function warmSummaries(home, stopped) {
  const turn = () => new Promise(resolve => setImmediate(resolve));
  await turn();
  const dir = boardsDir(home);
  const writtenAt = new Map((storeFiles(dir) ?? []).map(f => [f, statOf(dir, f)?.mtimeMs ?? 0]));
  for (const f of [...writtenAt.keys()].sort((a, b) => writtenAt.get(b) - writtenAt.get(a))) {
    await turn();
    if (stopped()) return;
    const stat = statOf(dir, f);
    if (stat) memoized(dir, f, stat, stamp => readSummary(f, stamp, home));
  }
}

/** Archive search: the name of each board and of each round on it, a go page or a landing
 * told apart, what was asked (question prompts, option labels), what was answered (chosen
 * values, notes and comments) and when, across every board in the store — see PROTOCOL.md
 * "HTTP surface". Read off the board summaries `boards`
 * (`boardSummaries`), which parse only the board files that changed since the last read,
 * so a search repeated over an unchanged store reads no board file.
 *
 * Returns one result per match (a board can contribute several), newest first:
 * `{ boardId, thread, cwd, title, kind, text, at, round? }`, `round` the round's number and
 * `kind` one of `'title' | 'go' | 'landing' | 'round' | 'question' | 'option' | 'answer' |
 * 'note' | 'comment'`. A round titled as its board is not found a second time, save a go page
 * or a landing. */
export function searchBoards(query, home = boardHome(), boards = null) {
  const q = (query || '').toLowerCase().trim();
  if (!q) return [];
  boards ??= boardSummaries(home);
  const results = [];

  const roundStamp = (board, roundN, fallback) => {
    const r = (board.rounds || []).find(rr => rr.n === roundN);
    return (r && (r.sentAt || r.postedAt)) || fallback;
  };

  // Every field below is coerced with String() rather than assumed. src/board.mjs now
  // types them at the trust boundary, but this scan walks EVERY board in the store, so
  // one malformed field in one old file would otherwise throw out of the loop and take
  // archive search down for the whole store rather than for that board.
  const low = v => String(v ?? '').toLowerCase();

  for (const board of boards) {
    const base = { boardId: board.id, thread: board.thread, cwd: board.cwd, title: board.title };

    if (low(board.title).includes(q)) {
      results.push({ ...base, kind: 'title', text: board.title, at: board.createdAt });
    }

    for (const r of board.rounds) {
      if (!low(r.title).includes(q) || (!r.page && r.title === board.title)) continue;
      results.push({ ...base, kind: r.page || 'round', text: r.title, at: r.sentAt || r.postedAt || board.createdAt, round: r.n });
    }

    for (const c of board.comments) {
      if (low(c.text).includes(q)) results.push({ ...base, kind: 'comment', text: c.text, at: c.createdAt, round: c.round });
    }

    for (const blk of board.blocks) {
      const askedAt = roundStamp(board, blk.round, board.createdAt);
      const round = blk.round;

      if (low(blk.prompt).includes(q)) {
        results.push({ ...base, kind: 'question', text: blk.prompt, at: askedAt, round });
      }

      for (const opt of blk.options || []) {
        if (low(opt.label).includes(q)) {
          results.push({ ...base, kind: 'option', text: `${opt.label} — option for "${blk.prompt}"`, at: askedAt, round });
        }
      }

      const answer = Object.hasOwn(board.answers, blk.id) ? board.answers[blk.id] : null;
      if (!answer) continue;
      const answeredAt = roundStamp(board, blk.round, board.updatedAt);
      const choices = Array.isArray(answer.choice)
        ? answer.choice
        : (answer.choice != null ? [answer.choice] : []);
      for (const c of choices) {
        if (low(c).includes(q)) {
          results.push({ ...base, kind: 'answer', text: `${c} — answer to "${blk.prompt}"`, at: answeredAt, round });
        }
      }
      if (answer.note && low(answer.note).includes(q)) {
        results.push({ ...base, kind: 'note', text: answer.note, at: answeredAt, round });
      }
    }
  }

  results.sort((a, b) => String(b.at || '').localeCompare(String(a.at || '')));
  return results;
}

export function deleteBoard(id, home = boardHome()) {
  try { unlinkSync(boardPath(id, home)); } catch (err) { if (err.code !== 'ENOENT') throw err; }
  try { unlinkSync(pagePath(id, home)); } catch (err) { if (err.code !== 'ENOENT') throw err; }
  rmSync(boardImagesDir(id, home), { recursive: true, force: true });
}

/** When a board last changed, as epoch ms — or `null` when it will not say.
 *
 * `updatedAt`, falling back to `createdAt`, both ISO-8601 strings `createBoard` always
 * sets; absent or unparseable only on a hand-edited or foreign-version file. A board that
 * states NEITHER answers `null`, and `pruneStore` below KEEPS it.
 *
 * That is the opposite of how src/boards-list.mjs's `stamp` treats an absent stamp (there,
 * absent collates as oldest so it sorts last), and the difference is deliberate: sorting
 * has to put such a board somewhere, while deleting does not. "Older than the window" is
 * a claim, and a board that cannot state its age has not been shown to meet it. A
 * destructive operation removes only what it can prove. The same rule covers a file that
 * will not parse at all — `pruneStore` skips a file `readBoard` throws on, so it can never
 * delete it. */
function boardTimeMs(board) {
  for (const v of [board && board.updatedAt, board && board.createdAt]) {
    if (typeof v !== 'string') continue;
    const t = Date.parse(v);
    if (Number.isFinite(t)) return t;
  }
  return null;
}

/** Delete every shared asset in `pages/` that no page left in `pages/` still names.
 * Returns the filenames removed.
 *
 * The two namespaces in that directory are disjoint by construction (src/assets.mjs
 * `ASSET_NAME`): an asset name carries a dot before its extension and can never be a
 * board id, and a page is `<id>.html`. Both filters skip `.tmp-` files for the reason
 * `storeFiles` does — one of those is an `atomicWrite` mid-flight, and deleting it races
 * the rename.
 *
 * `assetsNamedBy` scans a page's bytes rather than parsing it, so it over-reports rather
 * than under-reports (a name that appears anywhere, `#board-data` included, counts as a
 * reference). For a garbage collector that is the safe direction: the failure it makes
 * impossible is deleting an asset a page still loads.
 *
 * Scanned for references: every `.html` page, AND every asset itself. Not every asset
 * is named directly by a page any more (ADR 70's mermaid extension) — the vendored
 * engine is loaded only from inside the SCRIPT asset, on demand, never from a page's own
 * markup (src/ui.mjs's own comment on why) — so a page's bytes alone no longer answer
 * "what does this archive depend on". Scanning every surviving asset's bytes too, not
 * just every page's, is what lets that indirect reference (ui.js naming mermaid.js the
 * same way a page names ui.js) keep the engine alive across a sweep; see
 * src/assets.mjs's `assetsNamedBy` for the fuller version of this comment.
 *
 * ponytail: reads every surviving page and asset in full, so a prune is O(bytes in
 * `pages/`) — tens of MB on a long-lived store, seconds at worst, and it only ever runs
 * when a person clicks. If that ever stops being true, the upgrade is a reference index
 * written beside the page; nothing here depends on the scan being a scan.
 *
 * ponytail: a prune that runs while a DIFFERENT process is midway through `writePage`
 * can delete an asset that write has already put down and is about to name (assets land
 * first, deliberately). Not reachable from one daemon — it is single-threaded and this
 * runs synchronously inside a request — and a second daemon over one store is not a
 * supported shape. The upgrade, if it ever is: take a lock over `pages/` for the sweep. */
function sweepUnreferencedAssets(home) {
  const dir = pagesDir(home);
  let files;
  try {
    files = readdirSync(dir);
  } catch (err) {
    if (err.code === 'ENOENT') return [];
    throw err;
  }
  const assets = files.filter(f => ASSET_NAME.test(f));
  if (!assets.length) return [];

  const referenced = new Set();
  for (const f of files) {
    const isPage = f.endsWith('.html');
    const isAsset = ASSET_NAME.test(f);
    if ((!isPage && !isAsset) || f.includes('.tmp-')) continue;
    let text;
    try {
      text = readFileSync(path.join(dir, f), 'utf8');
    } catch (err) {
      if (err.code === 'ENOENT') continue; // vanished under us: not a survivor
      throw err;
    }
    for (const name of assetsNamedBy(text)) referenced.add(name);
  }

  const removed = [];
  for (const name of assets) {
    if (referenced.has(name)) continue;
    try { unlinkSync(path.join(dir, name)); } catch (err) { if (err.code !== 'ENOENT') throw err; }
    removed.push(name);
  }
  return removed;
}

/** Remove every board older than `days`, document and emitted page alike, then every
 * shared asset no surviving page still names, and every mission record retired at least
 * `MISSION_RETENTION_MS` ago. Returns `{ boards, assets, missions }` — the ids, the
 * filenames and the mission keys actually removed.
 *
 * THE WINDOW HAS NO DEFAULT, and that is the decision this signature exists to enforce
 * (ADR 71): the one number that decides what dies is named at the call, never implied.
 * A call that does not name one is refused rather than filled in with something
 * plausible. `status: 400` for the same reason `assertSafeId` throws one — this is
 * reachable from the wire, so a missing window is a refusal, not a 500.
 *
 * A flat age rule with no exemption, not even for a board holding a question nobody ever
 * answered. Blunt on purpose, and safe to be blunt only because nothing but a person ever
 * fires it: there is no sweep, no expiry, no daemon-start reap and no timer anywhere that
 * reaches this function.
 *
 * Ordered boards-then-assets, never the reverse: the asset sweep decides what to keep by
 * reading the pages that are STILL THERE, so it has to run after the pages that are going
 * have gone, or it would preserve assets for boards this same call just deleted. */
export function pruneStore(days, home = boardHome(), now = Date.now()) {
  if (typeof days !== 'number' || !Number.isFinite(days) || days <= 0) {
    throw Object.assign(
      new Error(`prune needs a window, in days, greater than zero: got ${JSON.stringify(days)}`),
      { status: 400 }
    );
  }
  const cutoff = now - days * 24 * 60 * 60 * 1000;
  // Missions keep their own fixed window, 30 days after `retiredAt`, whatever `days` says:
  // a record holds no case content, and its window is a default the ledger decided.
  const missions = pruneRetiredMissions(home, now);
  const boards = [];
  let files;
  try {
    files = readdirSync(boardsDir(home));
  } catch (err) {
    if (err.code === 'ENOENT') return { boards, assets: [], missions }; // no board has ever been written here
    throw err;
  }
  for (const f of files) {
    // `.tmp-` skipped for the reason `storeFiles` skips it, and here it matters more: one
    // of those is an `atomicWrite` mid-flight, and unlinking it races the rename that is
    // about to publish a board.
    if (!f.endsWith('.json') || f.includes('.tmp-')) continue;
    const id = f.slice(0, -'.json'.length);
    let board;
    try {
      board = readBoard(id, home);
    } catch {
      continue; // unparseable, or a filename that cannot be an id: never delete what you cannot read
    }
    if (!board) continue;
    // The FILENAME is what `deleteBoard` builds both paths from, so a file whose stored
    // `id` disagrees with its name is left alone rather than guessed at: deleting on the
    // stored id would unlink a DIFFERENT board's document and page, and deleting on the
    // filename would leave this one's page (written as `<board.id>.html`) behind. Such a
    // file is already unreachable through every other surface — the index links
    // `/b/<board.id>`, which 404s — so a prune is not the place to start acting on it.
    if (board.id !== id) continue;
    const at = boardTimeMs(board);
    if (at === null || at >= cutoff) continue;
    deleteBoard(id, home);
    boards.push(id);
  }
  // The boards above are already gone -- unlinked one at a time, irreversibly -- by the
  // time this runs (see the ordering comment above). A sweep failure must not swallow
  // that: name how many boards this call already removed before naming what the sweep
  // itself hit, so a 500 here is still actionable rather than an opaque fs error with no
  // sense of how much of the prune actually happened.
  let assets;
  try {
    assets = sweepUnreferencedAssets(home);
  } catch (err) {
    throw Object.assign(
      new Error(`prune deleted ${boards.length} board(s), then failed sweeping assets: ${err.message}`),
      { status: err.status || 500 }
    );
  }
  return { boards, assets, missions };
}
