// The Boards list's rows html, kept per filter while no board changed and no wait lapsed:
// `GET /api/index/rows`, the poll every open Boards view runs each fifteen seconds (ADR 77),
// and `GET /boards` read it. The rows hang on the board summaries (src/store.mjs
// `boardSummaries`) and the clock alone, and the clock moves them only when an awaited
// round's wait lapses, so an answer is reused while every summary's stamp is the one it was
// built from and the soonest such lapse is still ahead.

import { boardHome, boardSummaries } from './store.mjs';
import { roundIsAwaitedOpen } from './badge.mjs';
import { buildThreadIndex, renderThreadRows } from './indexpage.mjs';

const HELD_FILTERS = 32;

const buildRows = (summaries, query) => renderThreadRows({ threads: buildThreadIndex(summaries), query });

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

/** The rows over `home`: `rows(query)` answers what `build(summaries, query)` makes of the
 * summaries now, built again only once a summary's stamp moved, a board came or went, or
 * the soonest lapse passed. */
export function createIndexRows({ home = boardHome(), now = Date.now, build = buildRows } = {}) {
  let held = { print: null, until: -Infinity, byQuery: new Map() };
  return {
    rows(query = '') {
      const nowMs = now();
      const summaries = boardSummaries(home, nowMs);
      const print = summaries.map(s => `${s.id}:${s.stamp}`).join('|');
      if (held.print !== print || nowMs >= held.until) {
        held = { print, until: soonestLapse(summaries), byQuery: new Map() };
      }
      let html = held.byQuery.get(query);
      if (html === undefined) {
        if (held.byQuery.size >= HELD_FILTERS) held.byQuery.clear();
        html = build(summaries, query);
        held.byQuery.set(query, html);
      }
      return html;
    },
  };
}
