// Comment mode by keyboard. A pointer comments on whatever it presses in a mock or a diagram, and
// none of that is a control; so while the mode is on, each of them is a stop of the Tab key and
// Enter or Space is the press.
//
// Self-contained, spliced by `.toString()` into a stage's script (src/render.mjs) and the page's
// own (src/ui.mjs).

/** `find()` answers the elements a press would comment on, in document order. Answers
 * `set(on)`: call it when the mode turns, and again while it is on when what is there is drawn
 * anew. Only what it made a stop itself is one no longer when the mode ends. */
export function commentStops(find) {
  var made = [];
  document.addEventListener('keydown', function (ev) {
    if ((ev.key !== 'Enter' && ev.key !== ' ') || ev.metaKey || ev.ctrlKey || ev.altKey || made.indexOf(ev.target) === -1) return;
    ev.preventDefault();
    ev.target.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true }));
  });
  // Chrome brings no part of a drawing on screen when it takes the focus.
  document.addEventListener('focusin', function (ev) {
    if (ev.target.ownerSVGElement && made.indexOf(ev.target) !== -1) ev.target.scrollIntoView({ block: 'nearest', inline: 'nearest' });
  });
  return function (on) {
    made.forEach(function (el) { el.removeAttribute('tabindex'); });
    made = on ? find().filter(function (el) { return !el.hasAttribute('tabindex') && !(el.tabIndex >= 0); }) : [];
    made.forEach(function (el) { el.setAttribute('tabindex', '0'); });
  };
}
