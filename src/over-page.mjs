// What the views of a board's page that show one thing at a time share: Show (src/show.mjs),
// full size (src/full-size.mjs) and a round that asks (src/question-page.mjs). Spliced into the
// page's script by `.toString()` and handed to each of them, so both name nothing outside themselves.

/** Makes `row` hold `count` buttons, hands each to `draw(button, i)`, marks the one at `at`
 * with `aria-current` as `said`, and scrolls the row by no more than brings that one into it. */
export function fillRow(row, count, at, said, draw) {
  while (row.children.length > count) row.children[row.children.length - 1].remove();
  while (row.children.length < count) {
    var made = document.createElement('button');
    made.type = 'button';
    row.appendChild(made);
  }
  for (var i = 0; i < count; i++) {
    var button = row.children[i];
    draw(button, i);
    if (i === at) button.setAttribute('aria-current', said); else button.removeAttribute('aria-current');
  }
  var on = row.children[at];
  if (!on) return;
  var r = row.getBoundingClientRect(), b = on.getBoundingClientRect();
  if (b.left < r.left) row.scrollLeft -= r.left - b.left; else if (b.right > r.right) row.scrollLeft += b.right - r.right;
  if (b.top < r.top) row.scrollTop -= r.top - b.top; else if (b.bottom > r.bottom) row.scrollTop += b.bottom - r.bottom;
}

/** Keeps a place on the page while what stands round it settles: `hold(stand, longer)` calls
 * `stand` now and on every frame for a second and a half, and after that for as long as
 * `longer()` says so. It ends when another is held, at `drop()`, or when the reader moves,
 * which `moved` hears of with the event; `on()` is whether nothing has ended the last one. */
export function holdPlace(moved) {
  var HOLD_MS = 1500, held = null;
  ['wheel', 'touchstart', 'pointerdown', 'keydown'].forEach(function (name) {
    window.addEventListener(name, function (ev) { held = null; if (moved) moved(ev); }, { capture: true, passive: true });
  });
  return {
    on: function () { return !!held; },
    drop: function () { held = null; },
    hold: function (stand, longer) {
      var mine = held = {}, until = Date.now() + HOLD_MS;
      (function again() {
        if (held !== mine) return;
        stand();
        if (typeof requestAnimationFrame === 'function' && (Date.now() < until || (longer && longer()))) requestAnimationFrame(again);
      })();
    },
  };
}
