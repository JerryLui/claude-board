// The Boards list's rows html, kept per search while nothing they are drawn from changed:
// `GET /api/index/rows`, the poll every open Boards view runs each fifteen seconds (ADR 77),
// and `GET /boards` read it. The rows hang on the board summaries (src/store.mjs
// `boardSummaries`), the missions overview Flow draws and the clock, which moves them only
// when an awaited round's wait lapses. So an answer is reused while every stored file and
// the column every mission shows in are as when it was built and the soonest such lapse is
// still ahead. The column is all a line reads of a mission's view: the view's own times
// (`listedAt`) move with each snapshot of the session watcher.

import { boardHome, searchBoards } from './store.mjs';
import { roundIsAwaitedOpen } from './badge.mjs';
import { boardsLines, renderBoardsList } from './boards-list.mjs';

const HELD_SEARCHES = 32;

/** When the soonest wait among `summaries`' awaited open rounds lapses, as epoch ms;
 * Infinity when none will. */
function soonestLapse(summaries) {
  let soonest = Infinity;
  for (const s of summaries) {
    for (const r of s.rounds) {
      if (!(roundIsAwaitedOpen(r) && r.awaitDeadline)) continue;
      const at = Date.parse(r.awaitDeadline);
      if (at < soonest) soonest = at;
    }
  }
  return soonest;
}

/** The missions overview of `look`, or null when it cannot be read. */
function overviewOf(look) {
  try {
    return look.overview({ steps: true });
  } catch (err) {
    console.error(`claude-board: the missions could not be read for the Boards view: ${(err && err.message) || err}`);
    return null;
  }
}

/** The rows over `home`: `rows(query, look)` answers what `build` (`renderBoardsList`) makes
 * of `look`, the request's own look at the stores (src/missions-cache.mjs `look`). With an
 * overview that cannot be read every board is listed as one outside a mission, so none goes
 * missing. */
export function createIndexRows({ home = boardHome(), now = Date.now, build = renderBoardsList } = {}) {
  let held = { files: null, until: -Infinity };
  return {
    rows(query, look) {
      const nowMs = now();
      const missions = overviewOf(look);
      const files = look.files();
      const views = missions && missions.missions.map(m => `${m.key}:${m.view}`).join('|');
      if (held.files !== files || held.views !== views || nowMs >= held.until) {
        const lines = boardsLines({ records: missions ? look.records() : [], views: missions?.missions, summaries: look.boards });
        held = { files, views, lines, until: soonestLapse(look.boards), byQuery: new Map() };
      }
      let html = held.byQuery.get(query);
      if (html === undefined) {
        if (held.byQuery.size >= HELD_SEARCHES) held.byQuery.clear();
        html = build({ lines: held.lines, query, hits: searchBoards(query, home, look.boards), now: nowMs });
        held.byQuery.set(query, html);
      }
      return html;
    },
  };
}
