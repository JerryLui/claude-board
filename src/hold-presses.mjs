// A list or a mission's page opened on the tap cookie (src/server.mjs `opensOnTap`) takes no
// click until the reader has seen it for a second. Safari's `Sec-Fetch-Site: none` is no proof
// that a person opened it: a script on another site gets the same by walking the tab's history
// (ADR 187), and would do it under a double click, whose second half must not land on a button
// that writes in one press. A click that comes too early starts the second again, and the
// first to land ends the hold for good.

export const HOLD_MS = 1000;

function holdPresses(ms) {
  var until = 0, over = false;
  function hold() { if (!over) until = Date.now() + ms; }
  hold();
  window.addEventListener('pageshow', hold);
  window.addEventListener('focus', hold);
  document.addEventListener('visibilitychange', hold);
  window.addEventListener('click', function (ev) {
    if (Date.now() >= until) { over = true; return; }
    hold();
    ev.preventDefault();
    ev.stopImmediatePropagation();
  }, true);
}

export const holdPressesScript = `(${holdPresses.toString()})(${HOLD_MS});`;
