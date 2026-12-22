// Where a tab was before the page it is on, so a Send can go back there. Each page of the
// board writes its own address as the tab leaves it, in the tab's own storage; the daemon's
// pages send no referrer. A link opened in a new tab starts with none.

/** The key it is kept under: `{ at, from }`, the page left and where that one was opened from. */
export const CAME_FROM_KEY = 'cb-came-from';

/** Keeps this page's address, `at()`, for the page after it, and answers a function giving
 * the address this one was opened from, null where the tab came from no page of the board. A
 * reload finds the page's own address there, and reads what that one was opened from.
 * Spliced into each page by `.toString()`. */
export function keepCameFrom(key, at) {
  function pathOf(address) { return String(address).split(/[?#]/)[0]; }
  function cameFrom() {
    var kept = null;
    try { kept = JSON.parse(window.sessionStorage.getItem(key)); } catch (e) { /* storage off */ }
    if (!kept) return null;
    var from = pathOf(kept.at) === pathOf(at()) ? kept.from : kept.at;
    return typeof from === 'string' && /^\/(?!\/)/.test(from) ? from : null;
  }
  window.addEventListener('pagehide', function () {
    try { window.sessionStorage.setItem(key, JSON.stringify({ at: at(), from: cameFrom() })); } catch (e) { /* storage off */ }
  });
  return cameFrom;
}

/** The whole script of a page whose address says all of it: Flow, Boards, a front page. */
export const cameFromScript = `(${keepCameFrom.toString()})(${JSON.stringify(CAME_FROM_KEY)}, function () { return location.pathname + location.search; });`;
