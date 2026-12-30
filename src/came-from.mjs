// The way back after a Send: the views that led a tab to the one on screen, oldest first, in
// the tab's own storage. A view is an address, a round of a board being one. Each page adds its
// own as the tab leaves it, since the daemon's pages send no referrer, and a board adds each
// round it opens from another. A link opened in a new tab starts with none, save where the board
// opens it as an opener: the browser then copies the tab's storage into the new one.

/** The key they are kept under: `{ at, from }`, the page left and the views that led to it. */
export const CAME_FROM_KEY = 'cb-came-from';

/** Keeps the tab's views, the page on screen standing at `at()`, for the page after it. A view
 * is `{ at }`, a page left, or `{ at, to }`, where the reader opened round `to` of the same
 * board. A reload finds the page's own address there, and is led to by what led to it before.
 * Answers `opened(to)`, the reader opens round `to` from the one on screen; `back()`, the
 * address that one was opened from, `/` where the tab came from no view; `goBack()`, the
 * same as the round on screen was sent and the page goes there: no later way back leads to
 * that round; `returned(to)`, the reader goes back to the round at the address `to`: what led to
 * it is what had led there before they went on from it, and to one they never came from, the last
 * view that was no round; `keep()`, writes what the next page is to find, for one opened beside
 * this; and `reloaded`, the page the tab showed before is this one. The newest 200 views are
 * written, some 25 KB: every flip is one, and a way back needs those from before a long detour.
 * Spliced into each page by `.toString()`. */
export function keepCameFrom(key, at) {
  var MOST = 200;
  var trail = [];
  var going = null;
  var reloaded = false;
  function pathOf(address) { return String(address).split(/[?#]/)[0]; }
  function last() {
    var here = at();
    for (var i = trail.length - 1; i >= 0; i--) {
      if (trail[i].at !== here && (!trail[i].to || trail[i].to === here)) return i;
    }
    return -1;
  }
  function back() {
    var i = last();
    return i < 0 ? '/' : trail[i].at;
  }
  try {
    var kept = JSON.parse(window.sessionStorage.getItem(key)) || {};
    reloaded = pathOf(kept.at) === pathOf(at());
    trail = (kept.from || []).concat(reloaded ? [] : [{ at: kept.at }]).filter(function (view) {
      return typeof view.at === 'string' && /^\/(?!\/)/.test(view.at);
    });
  } catch (e) { /* storage off or unreadable: the tab came from no view */ }
  function keep() {
    var left = going || { at: at(), from: trail };
    going = null;
    try { window.sessionStorage.setItem(key, JSON.stringify({ at: left.at, from: left.from.slice(-MOST) })); } catch (e) { /* storage off */ }
  }
  window.addEventListener('pagehide', keep);
  return {
    opened: function (to) { trail = trail.concat([{ at: at(), to: to }]); },
    back: back,
    goBack: function () {
      var here = at();
      var to = back();
      trail = trail.slice(0, Math.max(last(), 0)).filter(function (view) { return view.at !== here && view.to !== here; });
      if (pathOf(to) !== pathOf(here)) going = { at: to, from: trail };
      return to;
    },
    returned: function (to) {
      var i = trail.map(function (view) { return view.at; }).lastIndexOf(to);
      if (i < 0) for (i = trail.length; i > 0 && /#round:[0-9]+$/.test(trail[i - 1].at); i--);
      // This page keeps its own trail where the round is on another: the browser's Back finds it so.
      if (pathOf(to) !== pathOf(at())) going = { at: to, from: trail.slice(0, i) };
      else trail = trail.slice(0, i);
    },
    keep: keep,
    reloaded: reloaded,
  };
}

/** The whole script of a page whose address says all of it: Flow, Boards, a front page. */
export const cameFromScript = `(${keepCameFrom.toString()})(${JSON.stringify(CAME_FROM_KEY)}, function () { return location.pathname + location.search; });`;
