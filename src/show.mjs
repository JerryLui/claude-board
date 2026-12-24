// Show: a go page or a landing one part at a time over the whole screen, for someone who
// sits beside the reader. The button that opens it (src/render.mjs draws it), what it walks
// (`showSteps`), its script (`showClient`) and its rules (`SHOW_CSS`, on src/styles.mjs's tokens).
//
// No frame is moved: a moved iframe loads again. Show is a class on the body and one on the
// block that holds the step, and a stage puts the one step alone itself (`show`, src/kit.mjs).
//
// `showSteps` and `showClient` are spliced into the page's script by `.toString()`, so each
// names nothing outside itself.

import { strokeIcon as icon } from './icon.mjs';

export const SHOW_ICON = icon('<path d="M8 16L18 6M9.5 6H18v8.5"/>', 15);

/** Every board's header carries it, hidden: only the page knows which round is on screen and
 * whether it has a step to show. */
export const SHOW_BUTTON = `<button type="button" id="show-open" class="show-open" title="Show this page one part at a time" hidden>${SHOW_ICON}Show</button>`;

/** The bar of names over the step and the row of controls under it, put in the page while
 * Show is open. */
export const SHOW_BARS = `<nav class="show-names" aria-label="Parts of this page"></nav>
<div class="show-foot">
  <button type="button" class="show-key" data-show="leave" aria-label="Leave Show">${icon('<path d="M6.5 6.5l11 11M17.5 6.5l-11 11"/>', 16)}<span class="show-word">Leave</span><kbd>Esc</kbd></button>
  <span class="show-steps"><button type="button" data-show="back" aria-label="Previous">${icon('<path d="M14.5 6l-6 6 6 6"/>', 21)}</button><button type="button" data-show="next" aria-label="Next">${icon('<path d="M9.5 6l6 6-6 6"/>', 21)}</button></span>
  <button type="button" class="show-key" data-show="hood" aria-pressed="false"><span class="show-word">Under the hood</span><kbd>T</kbd></button>
</div>
<p class="show-said" role="status"></p>`;

/** What Show walks in a named round's `blocks`, in page order: `{ block, name, step, hood }`,
 * `step` the place among the stage's own `data-bit` elements, or null for a block shown whole.
 * A stage gives its steps, a strip is one, and so is any other titled block. Left out is what
 * is between the reader and the agent: a step in a `data-own` element, the questions, and the
 * settled text, which is a markdown block. A `data-hood` step is there only with `hood`.
 * `marksOf(id)` is what the stage in block `id` names (src/stage-marks.mjs), or null. */
export function showSteps(blocks, hood, marksOf) {
  var steps = [];
  blocks.forEach(function (b) {
    if (b.kind === 'question' || b.kind === 'markdown') return;
    if (b.kind !== 'html') {
      var title = b.title || (b.kind === 'strip' ? 'The screens' : '');
      if (title) steps.push({ block: b.id, name: title, step: null, hood: false });
      return;
    }
    ((marksOf(b.id) || {}).steps || []).forEach(function (s, i) {
      if (s.own || (s.hood && !hood)) return;
      steps.push({ block: b.id, name: s.name, step: i, hood: s.hood });
    });
  });
  return steps;
}

/** Show's half of the page's script. `page` is what it asks of src/ui.mjs: `steps` (showSteps),
 * `bars` (SHOW_BARS), `round()` the round on screen, `blocks()` its blocks where its post named
 * it and none elsewhere, `marks(id)`, showSteps's `marksOf`, `section(n)`, `block(section, id)`, `post(frame, message)`, `strip`
 * (`count(el)`, `at(el)`, `show(el, n)`, `open(el, on)`, which opens or closes one that stands as a
 * closed row and answers whether it was open, null for any other),
 * `watchEdges` (src/fading-edges.mjs), `comments` (`on()`, `set(on)`), `left()`, called once the page stands there again, and
 * `fillRow` and `holdPlace` (src/over-page.mjs).
 *
 * The arrow keys and the two buttons are one walk: inside a strip they go through its screens,
 * then on to the next step, and coming back into one starts at its last screen. The strip's own
 * arrows and names move its screens alone, and the bar's names jump from step to step.
 *
 * It answers `on()`, `refresh()`, to be called whenever the round on screen or its blocks may
 * have changed, and `key(ev)`, true for every key pressed while Show is open, since the page
 * under it takes none. */
export function showClient(page) {
  var root = document.documentElement;
  var opener = document.querySelector('button#show-open');
  var MOST_NAMES = 7;
  var st = null, bars = null, place = page.holdPlace();

  function part(selector) { return bars.querySelector(selector); }
  function steps(hood) { return page.steps(page.blocks(), hood, page.marks); }
  function current() { return st.list[st.at]; }
  function elementOf(step) {
    var section = page.section(st.round);
    return section ? page.block(section, step.block) : null;
  }
  /** A stage's own frame: a strip's pictures may wear the kit too, and scroll with the strip. */
  function frameOf(el) { return el && el.classList.contains('html-block') ? el.querySelector('iframe[data-kit]') : null; }

  function indexOf(list, step) {
    var tests = [
      function (s) { return s.block === step.block && s.step === step.step && s.name === step.name; },
      function (s) { return s.block === step.block && s.name === step.name; },
      function (s) { return s.name === step.name; },
    ];
    for (var t = 0; t < tests.length; t++) {
      for (var i = 0; i < list.length; i++) if (tests[t](list[i])) return i;
    }
    return -1;
  }

  // What stands in the frame now is remembered by the frame itself, its content's name and the
  // step, so a push that changes nothing here leaves the reader's place in a long step alone.
  function tell(again) {
    var step = current(), frame = frameOf(elementOf(step));
    if (!frame || step.step === null) { st.told = null; return; }
    var sha = frame.getAttribute('data-sha'), was = st.told;
    if (!again && was && was.frame === frame && was.sha === sha && was.step === step.step && was.hood === st.hood) return;
    st.told = { frame: frame, sha: sha, step: step.step, hood: st.hood };
    page.post(frame, { type: 'show', step: step.step, hood: st.hood });
  }

  function screens(el) { return current().step === null && el ? page.strip.count(el) : 0; }

  // A block that is no stage scrolls here; a stage scrolls, and fades, in its own frame.
  function fadeFoot(el) {
    if (!el || frameOf(el)) return;
    if (!el.__cbFoot) el.__cbFoot = page.watchEdges(el, true);
    el.__cbFoot();
  }

  function drawBars() {
    var names = part('nav.show-names'), step = current(), el = elementOf(step);
    var count = screens(el), at = count ? page.strip.at(el) : 0;
    names.classList.toggle('show-many', st.list.length > MOST_NAMES);
    page.fillRow(names, st.list.length, st.at, 'step', function (button, i) {
      var name = st.list[i].name;
      button.textContent = name;
      button.title = name;
      button.setAttribute('aria-label', name);
      button.setAttribute('data-at', String(i));
      button.classList.toggle('show-past', i < st.at);
    });
    part('[data-show="back"]').disabled = st.at === 0 && !(count && at > 0);
    part('[data-show="next"]').disabled = st.at === st.list.length - 1 && !(count && at < count - 1);
    var hood = part('[data-show="hood"]');
    hood.hidden = !st.hood && !steps(true).some(function (s) { return s.hood; });
    hood.setAttribute('aria-pressed', st.hood ? 'true' : 'false');
    var said = (st.at + 1) + ' of ' + st.list.length + ': ' + step.name;
    if (part('p.show-said').textContent !== said) part('p.show-said').textContent = said;
  }

  // A strip that stands as a closed row is open while its step is on screen, on every draw: a
  // push draws it again as the reader left it.
  function openRow(el) {
    if (!el || current().step !== null) return;
    var was = page.strip.open(el, true), id = current().block;
    if (was !== null && !(id in st.rows)) st.rows[id] = was;
  }

  function draw() {
    var section = page.section(st.round), el = elementOf(current());
    openRow(el);
    tell(false);
    [].slice.call(section.querySelectorAll('.show-cur')).forEach(function (old) { if (old !== el) old.classList.remove('show-cur'); });
    if (el) el.classList.add('show-cur');
    fadeFoot(el);
    drawBars();
  }

  // The keys are the page's own wherever the focus is: a stage hands over the ones pressed in
  // it. The step has it so that the up and down arrows, Space and Page Down scroll a tall one.
  function focusStep() {
    var el = elementOf(current()), to = frameOf(el) || el;
    if (!to) return;
    if (to === el && !el.hasAttribute('tabindex')) el.setAttribute('tabindex', '-1');
    to.focus({ preventScroll: true });
  }

  /** `from` is where a strip is entered: 'start', 'end', or null to leave its screen. */
  function go(at, from) {
    st.at = Math.max(0, Math.min(st.list.length - 1, at));
    var el = elementOf(current()), count = screens(el);
    if (count && from) {
      var id = current().block;
      if (!(id in st.screens)) st.screens[id] = page.strip.at(el);
      page.strip.show(el, from === 'end' ? count - 1 : 0);
    }
    draw();
    if (el && current().step === null) el.scrollTop = 0;
  }

  // A screen opens on its own top, however far down the one before it stood.
  function newScreen(el) {
    el.scrollTop = 0;
    fadeFoot(el);
    drawBars();
  }

  function walk(by) {
    var el = elementOf(current()), count = screens(el);
    var next = count ? page.strip.at(el) + by : -1;
    if (count && next >= 0 && next < count) { page.strip.show(el, next); newScreen(el); return; }
    if (st.at + by < 0 || st.at + by >= st.list.length) return;
    go(st.at + by, by < 0 ? 'end' : 'start');
  }

  function toggleHood() {
    var all = steps(!st.hood), was = current(), at = -1;
    if (st.hood) {
      at = indexOf(all, was);
      if (at === -1 && st.stood) at = indexOf(all, st.stood);
      if (!all.length) return;
    } else {
      all.forEach(function (s, i) { if (s.hood && at === -1) at = i; });
      if (at === -1) return;
      st.stood = was;
    }
    st.hood = !st.hood;
    st.list = all;
    go(at, null);
  }

  function open() {
    var list = steps(false);
    if (st || !list.length) return;
    place.drop();
    st = { round: page.round(), list: list, at: 0, hood: false, stood: null, told: null, screens: {}, rows: {}, full: false,
      y: window.pageYOffset || 0, comments: page.comments.on() };
    if (st.comments) page.comments.set(false);
    bars = document.createElement('div');
    bars.className = 'show-bars';
    bars.innerHTML = page.bars;
    bars.addEventListener('click', onBars);
    document.body.appendChild(bars);
    document.body.classList.add('showing');
    go(0, 'start');
    focusStep();
    fillScreen();
  }

  function fillScreen() {
    if (typeof root.requestFullscreen !== 'function') return;
    var mine = st, asked = null;
    try { asked = root.requestFullscreen({ navigationUI: 'hide' }); } catch (e) { return; }
    if (asked && asked.then) asked.then(function () { if (st !== mine) leaveScreen(); }, function () {});
  }
  function leaveScreen() {
    if (!document.fullscreenElement || typeof document.exitFullscreen !== 'function') return;
    var left = document.exitFullscreen();
    if (left && left.catch) left.catch(function () {});
  }

  function leave() {
    var was = st, section = page.section(was.round);
    Object.keys(was.screens).forEach(function (id) {
      var el = section && page.block(section, id);
      if (el) page.strip.show(el, was.screens[id]);
    });
    Object.keys(was.rows).forEach(function (id) {
      var el = section && page.block(section, id);
      if (el) page.strip.open(el, was.rows[id]);
    });
    st = null;
    bars.remove();
    bars = null;
    document.body.classList.remove('showing');
    if (section) {
      [].slice.call(section.querySelectorAll('.show-cur')).forEach(function (el) { el.classList.remove('show-cur'); });
      [].slice.call(section.querySelectorAll('iframe[data-kit]')).forEach(function (frame) {
        page.post(frame, { type: 'show', step: null, hood: false });
        page.post(frame, { type: 'height' });
      });
    }
    if (was.comments && !document.body.classList.contains('sent-page')) page.comments.set(true);
    leaveScreen();
    page.left();
    if (page.round() !== was.round) return;
    // The page is back at once, but the window may take a second to leave the full screen and a
    // strip's screens to answer their old width: its place is held until both have.
    place.hold(function () {
      if (typeof window.scrollTo === 'function' && Math.abs((window.pageYOffset || 0) - was.y) >= 1) window.scrollTo({ top: was.y, left: 0, behavior: 'instant' });
    }, function () { return !!document.fullscreenElement; });
    if (!opener) return;
    opener.focus({ preventScroll: true });
    // On a phone the button lives in the corner menu, and the control on screen is the menu's.
    var menu = document.querySelector('button.corner-more-btn');
    if (document.activeElement !== opener && menu) menu.focus({ preventScroll: true });
  }

  function press(key) {
    if (key === 'ArrowRight') walk(1);
    else if (key === 'ArrowLeft') walk(-1);
    else if (key === 't' || key === 'T') toggleHood();
    else if (key === 'Escape') { leave(); return true; }
    else return false;
    focusStep();
    return true;
  }

  function onBars(ev) {
    var button = ev.target && ev.target.closest ? ev.target.closest('button') : null;
    if (!button || button.disabled) return;
    var act = button.getAttribute('data-show');
    if (act === 'leave') { leave(); return; }
    if (act === 'hood') toggleHood();
    else if (act) walk(act === 'back' ? -1 : 1);
    else go(Number(button.getAttribute('data-at')), 'start');
    // A press from the keyboard leaves the focus on the button it was made on.
    if (ev.detail !== 0 || button.disabled) focusStep();
  }

  function refresh() {
    var list = steps(!!st && st.hood);
    if (opener) opener.hidden = !steps(false).length;
    if (!st) return;
    if (page.round() !== st.round || !list.length) { leave(); return; }
    var at = indexOf(list, current());
    st.list = list;
    st.at = at === -1 ? Math.min(st.at, list.length - 1) : at;
    draw();
    // A push that replaced the frame took the focus with it.
    if (document.activeElement === document.body) focusStep();
  }

  if (opener) opener.addEventListener('click', open);
  window.addEventListener('cb-stage-key', function (ev) { if (st) press(ev.detail.key); });
  // A stage says where its parts are only while it shows its whole page, so one heard from
  // the frame on screen is a fresh document that has yet to be told its step.
  window.addEventListener('cb-stage-parts', function (ev) { if (st && st.told && st.told.frame === ev.detail.frame) tell(true); });
  document.addEventListener('click', function (ev) {
    if (st && ev.target && ev.target.closest && ev.target.closest('.strip-step, .strip-jump')) newScreen(elementOf(current()));
  });
  document.addEventListener('fullscreenchange', function () {
    if (!st) return;
    if (document.fullscreenElement) st.full = true;
    else if (st.full) leave();
  });

  return {
    on: function () { return !!st; },
    refresh: refresh,
    key: function (ev) {
      if (!st) return false;
      if (!ev.metaKey && !ev.ctrlKey && !ev.altKey && (!ev.shiftKey || ev.key === 'T') && press(ev.key)) ev.preventDefault();
      return true;
    },
  };
}

export const SHOW_CSS = `
/* --- Show (src/show.mjs): one part of a named round over the whole window --- */
.show-open { display: inline-flex; align-items: center; gap: 6px; font: inherit; font-size: 11.5px; font-weight: 600; line-height: 1.2;
  color: var(--bg); background: var(--ink); border: 1px solid var(--ink); border-radius: var(--r-pill); padding: 6px 13px; }
.show-open:hover { background: var(--ink-2); border-color: var(--ink-2); }
.show-open[hidden] { display: none; }
body.showing { --show-top: calc(62px + env(safe-area-inset-top, 0px)); --show-foot: calc(78px + env(safe-area-inset-bottom, 0px)); overflow: hidden; }
body.showing .board-shell > :not(.blocks), body.showing .round-current > :not(.show-cur) { display: none !important; }
body.showing .board-shell { position: static; }
/* hidden in its place, so the page comes back as wide as it was left */
body.showing .outline { visibility: hidden; }
body.showing .round.round-current { position: fixed; z-index: 1; inset: var(--show-top) 0 var(--show-foot); display: block; margin: 0; }
.round .show-cur.block { height: 100%; margin: 0; overflow-y: auto; animation: show-in var(--dur) var(--ease); }
.show-cur:not(.html-block):is([data-more="after"], [data-more="both"]) { -webkit-mask-image: linear-gradient(black calc(100% - 64px), transparent); mask-image: linear-gradient(black calc(100% - 64px), transparent); }
.show-cur:focus, .show-cur .html-stage:focus { outline: none; }
.round .show-cur.html-block { overflow: hidden; }
.show-cur.html-block > .stage-wrap { height: 100%; }
.show-cur.html-block > .stage-wrap > .html-stage { height: 100% !important; }
.show-cur.html-block > :not(.stage-wrap), .show-cur .pin-layer, .show-cur .pull-out, .show-cur .comment-btn, .show-cur .comment-marks,
.show-cur .comment-form, .show-cur .comment-said, .show-cur .comment-list, .show-cur > .card-details { display: none !important; }
.round .show-cur.block:not(.html-block) { padding: 20px var(--page-gutter) 28px; }
.show-cur.bare > .card-head > .card-title { font-size: 34px; }
.show-cur .strip-shot-title { font-size: 20px; }
.show-cur .strip-fold { background: none; }
.show-cur .strip-fold > summary { min-height: 0; margin-bottom: 8px; padding: 0; font-size: 34px; line-height: 1.2; letter-spacing: -0.022em; pointer-events: none; }
.show-cur .strip-fold > summary::before { display: none; }
.show-cur .strip-fold > summary small { letter-spacing: 0; }
.show-cur .strip-fold > :not(summary) { margin-inline: 0; }
.show-cur .strip-over .strip-bar { background: var(--bg); }
/* the strip's bar sticks on the board's flat colour, which shows as a box over the page's light */
body.showing:has(.show-cur.strip-block)::before { background: none; }
.show-cur.strip-block .strip-bar { top: -20px; }
@container (max-width: 719.98px) { .round .show-cur.block:not(.html-block) { padding-inline: 20px; } .show-cur.bare > .card-head > .card-title, .show-cur .strip-fold > summary { font-size: 28px; } }
@keyframes show-in { from { opacity: 0; } }
.show-names { position: fixed; z-index: 2; top: env(safe-area-inset-top, 0px); left: 0; right: 0; height: 62px; display: flex; align-items: flex-start; gap: 7px; padding: 8px 28px 0; }
.show-names button { flex: 1; min-width: 0; min-height: 44px; position: relative; padding: 22px 0 0; border: 0; background: none; font: inherit; font-size: 13.5px;
  font-weight: 500; line-height: 1.3; text-align: left; color: var(--muted); white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
.show-names button::before { content: ""; position: absolute; left: 0; right: 0; top: 10px; height: 5px; border-radius: 9px; background: var(--panel-3); }
.show-names button:hover { color: var(--ink); }
.show-names .show-past::before { background: var(--muted); }
.show-names [aria-current] { color: var(--ink); font-weight: 600; }
.show-names [aria-current]::before { background: var(--show-k); }
.show-names.show-many button:not([aria-current]) { font-size: 0; }
.show-names.show-many [aria-current] { flex: 2.4 0 max-content; max-width: 70%; }
.show-foot { position: fixed; z-index: 2; bottom: env(safe-area-inset-bottom, 0px); left: 0; right: 0; height: 78px; display: flex; align-items: center; gap: 12px; padding: 0 28px; }
.show-steps { position: absolute; left: 50%; transform: translateX(-50%); display: flex; gap: 12px; }
.show-steps button { width: 48px; height: 48px; padding: 0; border: 0; border-radius: 14px; display: grid; place-items: center; background: var(--panel-3); color: var(--ink); }
.show-steps button:disabled { opacity: 0.35; }
.show-key { min-height: 44px; padding: 0 16px; border: 0; border-radius: 12px; display: inline-flex; align-items: center; gap: 9px; font: inherit; font-size: 15px; font-weight: 600;
  background: var(--panel-2); color: var(--ink-2); }
.show-key:hover { color: var(--ink); }
.show-key[hidden] { display: none; }
.show-key[data-show="hood"] { margin-left: auto; }
.show-key[aria-pressed="true"] { background: var(--ink); color: var(--bg); }
.show-key kbd { font: 600 12.5px ui-monospace, "SF Mono", Menlo, monospace; padding: 2px 7px; border-radius: 6px; background: var(--panel-3); color: var(--ink-2); }
.show-said { position: absolute; top: 0; width: 1px; height: 1px; margin: 0; overflow: hidden; clip-path: inset(50%); white-space: nowrap; }
body[data-round-page="go"] .show-bars { --show-k: var(--go); }
body[data-round-page="landing"] .show-bars { --show-k: var(--land); }
@media (min-width: 1600px) { .show-names button { font-size: 16px; } .show-names.show-many button:not([aria-current]) { font-size: 0; } }
@media (max-width: 620px) {
  .show-names, .show-foot { padding-inline: 16px; }
  .show-names { gap: 5px; }
  .show-names button:not([aria-current]) { font-size: 0; }
  .show-names [aria-current] { flex: 2.4 0 max-content; max-width: 70%; }
  .show-key { padding: 0 14px; font-size: 14px; }
  .show-key kbd, .show-key[data-show="leave"] .show-word { display: none; }
  .show-steps { position: static; transform: none; margin-inline: auto; }
  .show-key[data-show="hood"] { margin-left: 0; }
}
`;
