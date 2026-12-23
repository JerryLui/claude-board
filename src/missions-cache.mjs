// One cache in front of `missionsOverview` (src/missions.mjs), shared by every reader in
// one daemon: `GET /`, `GET /api/missions`, the mission counts on `GET /api/waiting` (the
// status item's 15 s poll) and the missions watch. An overview reads every mission record
// and every board each one links, so each reader works it out once per answer.
//
// An answer is reused while both stores look the same and it is younger than its bound:
//
//  - a write, by this daemon or anyone else: the board summaries' stamps (src/store.mjs
//    `boardSummaries`, which parse only a board file that changed) plus a readdir-and-stat
//    over the missions directory;
//  - a change no write makes (a session's process dying, a silence passing
//    STALL_SILENCE_MS, a round's wait lapsing): the bound, MISSIONS_CACHE_MS, cut to the
//    watch's own interval when that is shorter, so the watch still notices a change
//    within one interval.
//
// Past the bound, a read parses only the board files and mission records that changed
// since the last one (src/store.mjs `boardSummaries`, `boardSummary` and `listMissions`).
//
// A read that throws is not cached: the next caller reads again. `drop()` forgets the
// answer outright, for a reader who asks to see a change no write makes now rather than
// up to a bound later (a card's Check again, `POST /api/mission/:key/recheck`).
//
// A bound session's liveness reads the session list's latest snapshot beside its heartbeats
// (src/missions.mjs `missionView`, ADR 36): the overview is given `listed()`, and the list's
// `version` in the print below re-reads it on a snapshot that changed what it lists.
//
// The overview also carries the hand-started sessions (src/sessions.mjs `deriveTabs`) when a session
// list is given: `tabs`, and each tab counted in its state's `counts` entry (`live`, which
// the launch caps read, never counts one).
// The list's `version` joins the print, so a snapshot or the watcher going down
// is read on the next call rather than up to a bound later. With no session listed nothing
// more is read. With some, the tabs take the mission records the overview already read
// (a retired mission's session is still not a tab) and each board summary's `boardLink`.
// Each view also carries `pages`: the addresses of its go page and its latest landing with
// how many landings it has, and `opens`, the round opening the mission goes to
// (`openingRound`). With no steps it has its `marks` too: `withPages`, off the same board
// summaries.
// Records and tabs are read once per print and bound, for the `all` and the plain answer
// alike. The answer without `steps` is the one with them, each view less its `steps`, so
// one print and bound work out one overview for each of `all` and the plain list.

import { readdirSync, statSync } from 'node:fs';
import path from 'node:path';
import { missionMarks } from './mission-marks.mjs';
import { missionPages, openingRound } from './mission-pages.mjs';
import { missionsOverview } from './missions.mjs';
import { boardLink, deriveTabs } from './sessions.mjs';
import { missionWatchMs } from './mission-watch.mjs';
import { boardHome, boardSummaries, listMissions } from './store.mjs';

export const MISSIONS_CACHE_MS = 5_000;

/** The missions directory's shape: every record's name, size, mtime and inode (a
 * temp-and-rename write always lands a new inode). An unreadable directory answers a print
 * that matches nothing, so nothing is reused. */
function missionsFingerprint(home) {
  try {
    const dir = path.join(home, 'missions');
    const parts = [];
    for (const f of readdirSync(dir).filter(n => n.endsWith('.json') && !n.includes('.tmp-')).sort()) {
      const s = statSync(path.join(dir, f));
      parts.push(`${f}:${s.size}:${s.mtimeMs}:${s.ino}`);
    }
    return parts.join('|');
  } catch (err) {
    if (err && err.code === 'ENOENT') return '';
    return `unreadable:${Date.now()}:${Math.random()}`;
  }
}

/** `overview` with its hand-started sessions: `tabs`, each counted in its column's `counts`
 * entry, and `stillAsks` (`deriveTabs`), for the daemon alone. */
function withTabs(overview, tabs, stillAsks) {
  const counts = { ...overview.counts };
  for (const t of tabs) {
    const col = t.state === 'needs-you' ? 'needsYou' : t.state === 'ended' ? 'released' : t.state;
    counts[col] = (counts[col] || 0) + 1;
  }
  return { ...overview, tabs, stillAsks, counts };
}

/** `view` with its `pages` and `marks`, `stored` being every board summary by id. */
function withPages(view, stored) {
  const pages = missionPages(view, (view.boards || []).map(b => stored.get(b.id)).filter(Boolean));
  const opens = openingRound(view, pages);
  return {
    ...view,
    pages: {
      go: pages.go?.href ?? null, landing: pages.landings.at(-1)?.href ?? null, landings: pages.landingCount,
      opens: opens && { board: opens.board, round: opens.n },
    },
    ...(view.track ? {} : { marks: missionMarks(view, pages) }),
  };
}

/** The cache over `home`. `overview({ all, steps })` answers what `missionsOverview` would,
 * with `tabs` when `sessions` (src/sessions.mjs `createSessionList`) is given; `drop()` makes
 * the next `overview` read afresh. `now` is the clock the bound and the overview read.
 *
 * Each `overview` looks at every file of both stores for a change. `look()` answers one such
 * look for a request that wants several things of it: `boards`, the board summaries as they
 * read at `nowMs`; `overview`, as above; `records()`, the mission records that overview is
 * drawn from, for reading alone; and `files()`, a print of every file of both stores. */
export function createMissionsCache({ home = boardHome(), now = Date.now, sessions = null } = {}) {
  const boundMs = Math.min(MISSIONS_CACHE_MS, missionWatchMs());
  let read = null; // { print, at, records, tabs, stillAsks, answers: Map(`${all}:${steps}` -> value) }
  const look = (nowMs = Date.now()) => {
    const boards = boardSummaries(home, nowMs);
    let stored = null;
    const files = () => (stored ??= `${boards.map(b => `${b.id}:${b.stamp}`).join('|')}#${missionsFingerprint(home)}`);
    const readAt = t => {
      const print = `${files()}#${sessions ? sessions.version : ''}`;
      if (!read || read.print !== print || t - read.at >= boundMs) {
        const records = listMissions(home);
        const entries = sessions ? sessions.entries() : [];
        const stillAsks = [];
        const tabs = entries.length === 0 ? [] : deriveTabs({ sessions: entries, missions: records, boards: boards.map(boardLink).filter(Boolean), now: t, home, stillAsks });
        read = { print, at: t, records, tabs, stillAsks, answers: new Map() };
      }
      return read;
    };
    return {
      boards,
      files,
      records: () => readAt(now()).records,
      overview({ all = false, steps = false } = {}) {
        const t = now();
        readAt(t);
        const asked = `${all}:${steps}`;
        if (read.answers.has(asked)) return read.answers.get(asked);
        const full = `${all}:true`;
        if (!read.answers.has(full)) {
          const drawn = missionsOverview({ home, now: t, all, steps: true, records: read.records, listed: sessions ? sessions.listed() : null });
          const stored = new Map(boards.map(b => [b.id, b]));
          const overview = { ...drawn, missions: drawn.missions.map(m => withPages(m, stored)) };
          read.answers.set(full, sessions ? withTabs(overview, read.tabs, read.stillAsks) : overview);
        }
        if (!steps) {
          const withSteps = read.answers.get(full);
          read.answers.set(asked, { ...withSteps, missions: withSteps.missions.map(({ steps: _steps, ...view }) => view) });
        }
        return read.answers.get(asked);
      },
    };
  };
  return {
    look,
    overview: asked => look().overview(asked),
    drop() {
      read = null;
    },
  };
}
