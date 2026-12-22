// The Boards list's rows html, kept per search while nothing they are drawn from changed:
// `GET /api/index/rows`, the poll every open Boards view runs each fifteen seconds (ADR 77),
// and `GET /boards` read it. The rows hang on the board summaries (src/store.mjs
// `boardSummaries`), the missions overview Flow draws and the clock, which moves them only
// when an awaited round's wait lapses. So an answer is reused while every summary's stamp and
// the overview are the ones it was built from and the soonest such lapse is still ahead.

import { boardHome, boardSummaries, listMissions, searchBoards } from './store.mjs';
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

/** The rows over `home`: `rows(query)` answers what `build` (`renderBoardsList`) makes of
 * them. `overview()` answers the missions overview, the same object while no mission
 * changed, or null when it cannot be read: then every board is listed as one outside a
 * mission, so none goes missing. */
export function createIndexRows({ home = boardHome(), overview, now = Date.now, build = renderBoardsList } = {}) {
  let held = { print: null, until: -Infinity };
  return {
    rows(query = '') {
      const nowMs = now();
      const summaries = boardSummaries(home, nowMs);
      const missions = overview();
      const print = summaries.map(s => `${s.id}:${s.stamp}`).join('|');
      if (held.print !== print || held.missions !== missions || nowMs >= held.until) {
        const lines = boardsLines({ records: missions ? listMissions(home) : [], views: missions?.missions, summaries });
        held = { print, missions, lines, until: soonestLapse(summaries), byQuery: new Map() };
      }
      let html = held.byQuery.get(query);
      if (html === undefined) {
        if (held.byQuery.size >= HELD_SEARCHES) held.byQuery.clear();
        html = build({ lines: held.lines, query, hits: searchBoards(query, home, summaries), now: nowMs });
        held.byQuery.set(query, html);
      }
      return html;
    },
  };
}
