// The way back to the round that waits: the rounds a tab left, over every board it showed, kept
// in its own storage as the views that led to it are (src/came-from.mjs), and which of a work's
// rounds they make the one to go back to. Each is self-contained and spliced into a board's page
// by `.toString()`.

/** The key they are kept under: `{ at, left }`, the round on screen as the page went and those
 * left before it. */
export const LEFT_KEY = 'cb-left';

/** The round a reader on `on` goes back to, one of `rounds`, or null where there is none or it
 * is the one on screen: the last one left that is still owed, else the owed one that has waited
 * longest. `rounds` are the work's, newest first, each `{ board, n, owed, sent }`. `left` are the
 * tab's, the last one first, each `{ board, n, unsent }`: one left with something unsent counts
 * until it is sent, closed by its session or not. */
export function roundToReturnTo(rounds, left, on) {
  function is(a) { return function (b) { return b.board === a.board && b.n === a.n; }; }
  var last = left.map(function (view) {
    var round = rounds.filter(is(view))[0];
    return round && (round.owed || (view.unsent && !round.sent)) ? round : null;
  }).filter(Boolean)[0];
  var to = last || rounds.filter(function (r) { return r.owed; }).pop();
  return to && !is(on)(to) ? to : null;
}

/** Keeps the rounds this tab left. `opts`:
 *
 * - `board`: the board on screen;
 * - `at()`: the number of its round on screen, null while the page has yet to reach the one its
 *   address names;
 * - `unsent(n)`: whether this tab holds something unsent on its round `n`;
 * - `reloaded`: the page this tab showed last is this one, so nothing was left.
 *
 * Answers `rounds()`, those left, the last one first; `leave(n)`, the reader left round `n` of
 * this board; `returned(to, n)`, they left it to go back to round `to`, `{ board, n }`, which
 * stays the last one left where it was; `keep()`, writes what the next page is to find, for one
 * opened beside this; and `read()`, takes on what later pages of the tab left, where the browser
 * brings this one back as it was. */
export function keepLeft(key, opts) {
  var MOST = 20;
  var left = [];
  var going = null;

  function is(a) { return function (b) { return b.board === a.board && b.n === a.n; }; }
  function others(view) { return left.filter(function (v) { return !is(view)(v); }); }
  function here(n) { return { board: opts.board, n: n, unsent: opts.unsent(n) }; }
  function rounds() { return left.map(function (v) { return v.board === opts.board ? here(v.n) : v; }); }
  function add(view) { left = [view].concat(others(view)).slice(0, MOST); }
  function read(reloaded) {
    try {
      var kept = JSON.parse(window.sessionStorage.getItem(key)) || {};
      left = (kept.left || []).filter(function (v) { return typeof v.board === 'string' && v.n > 0; });
      if (kept.at && !reloaded) add(kept.at);
    } catch (e) { /* storage off or unreadable: what this page saw left */ }
  }

  read(opts.reloaded);
  function keep() {
    var n = going ? null : opts.at();
    var kept = { at: n === null ? null : here(n), left: going || rounds() };
    going = null;
    try { window.sessionStorage.setItem(key, JSON.stringify(kept)); } catch (e) { /* storage off */ }
  }
  window.addEventListener('pagehide', keep);
  return {
    rounds: rounds,
    leave: function (n) { add(here(n)); },
    returned: function (to, n) {
      var was = left;
      var back = left.filter(is(to))[0];
      add(here(n));
      if (back) add(back);
      if (to.board === opts.board) return;
      // This page keeps its own where the round is on another, as the views do.
      going = rounds();
      left = was;
    },
    keep: keep,
    read: function () { read(false); },
  };
}
