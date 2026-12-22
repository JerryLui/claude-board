// Full size: a question's pictures, a strip's screens, or a mock or diagram standing alone,
// over the whole window, one at a time, with the way to the others, to the parts of the one
// in view and back. Its controls
// (`FULL_BARS`), its script (`fullSizeClient`) and its rules (`FULL_CSS`, on src/styles.mjs's
// tokens).
//
// The pictures are shown where they stand in the document: the box that holds them goes to the
// browser's top layer as a manual popover, and the rest of the page is hidden in its place. A
// moved iframe loads again and a second one is told nothing, so either way a mock would lose
// what the reader did in it, its pins and its comment form. This way they are the ones beside
// the question.
//
// `fullSizeClient` is spliced into the page's script by `.toString()`, so it names nothing
// outside itself.

const icon = (shapes, size = 17) => `<svg viewBox="0 0 24 24" width="${size}" height="${size}" fill="none" stroke="currentColor" stroke-width="2.3" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${shapes}</svg>`;

const tool = (act, name, shapes, more = '') =>
  `<button type="button" class="fs-tool" data-fs="${act}" aria-label="${name}" title="${name}"${more}>${icon(shapes)}<span>${name}</span></button>`;

/** The bar over the picture and the list of its parts, put in the page while it is open. */
export const FULL_BARS = `<div class="fs-bar" role="toolbar" aria-label="Full size">
  <button type="button" class="fs-back" data-fs="back" title="Back (Esc)">${icon('<path d="M14.5 6l-6 6 6 6"/>')}<span></span></button>
  <nav class="fs-names" aria-label="Pictures"></nav>
  <span class="fs-tools"><span class="fs-zoom"></span>${
    tool('before', 'Before', '<path d="M4.5 12a7.5 7.5 0 1 0 2.4-5.5M4.5 4v4.5H9"/>', ' aria-expanded="false"')}${
    tool('comment', 'Comment', '<path d="M21 15a2 2 0 0 1-2 2H7l-4 4V5a2 2 0 0 1 2-2h14a2 2 0 0 1 2 2z"/>', ' aria-pressed="false"')}${
    tool('download', 'Download', '<path d="M12 4v11M7 10.5l5 5 5-5M5 20h14"/>')}</span>
  <button type="button" class="fs-pick" data-fs="pick">${icon('<path d="M5 12.5l4.5 4.5L19 7.5"/>')}<span></span></button>
</div>
<nav class="fs-parts" aria-label="Parts of this picture"></nav>
<p class="fs-said" role="status"></p>`;

/** Full size's half of the page's script. `page` is what it asks of src/ui.mjs: `bars`
 * (FULL_BARS), `round()` the round on screen, `block(id)` a block's element on that round,
 * `blocked()` where nothing may open, `see(question, picture)`, `strip` (`at(el)`,
 * `show(el, n)`, `clear(el)` how far down the window its screens start), `post(frame,
 * message)`, `wired(frame)`, `diagram(block)` puts a drawn diagram's zoom and pan over it and
 * answers its controls, null for none and to take them away, `comments` (`can()`, `on()`,
 * `set(on)`), `option(picture)` the button of the option it draws, `pick(option)`, `download(btn, block)`,
 * which with no block takes back what `btn` says of the last one, null where nothing is saved, `placed(host)`, called once its pictures have another size,
 * and `left()`, called once it has closed.
 *
 * It answers `open(host, btn, el)`, `host` a question, a strip or the block of a picture
 * standing alone, and `el` a block of the picture to stand on; `on()`; `leave()`; `refresh()`, to be called whenever the round or its blocks may
 * have changed; `draw()`, whenever what the bar says may have; `placed()`, a stage was
 * scrolled; and `key(ev)`, true for every key pressed while it is open. */
export function fullSizeClient(page) {
  var HOLD_MS = 1500, JUMP_MS = 900, STEERED_MS = 600, NEAR = 60, AIR = 12;
  var st = null, bars = null, held = null;

  function all(sel, from) { return [].slice.call(from.querySelectorAll(sel)); }
  function isStrip(host) { return host.classList.contains('strip-block'); }
  /** Whether `host` is a mock or a diagram standing alone: the one picture there is, and the box
   * that holds it. */
  function isAlone(host) { return ['html-block', 'mermaid-block'].some(function (c) { return host.classList.contains(c); }); }
  /** What is open, as the page has it now: null once an amend took it or the last of its pictures. */
  function hostNow() {
    var host = page.block(st.id);
    return host && bodyOf(host) && picturesOf(host).length ? host : null;
  }
  function bodyOf(host) { return isAlone(host) ? host : host.querySelector(isStrip(host) ? '.strip-row' : '.ask-pictures'); }
  function textOf(el) { return el ? el.textContent.replace(/\s+/g, ' ').trim() : ''; }

  /** What there is to look at, in order: `{ name, el }`. */
  function picturesOf(host) {
    if (isAlone(host)) return [{ name: textOf(host.querySelector('.card-title')) || 'Picture', el: host }];
    var strip = isStrip(host);
    return all(strip ? '.strip-shot' : '.ask-picture', bodyOf(host)).map(function (el, i) {
      return { name: textOf(el.querySelector(strip ? '.strip-shot-title' : '.ask-picture-name')) || 'Screen ' + (i + 1), el: el };
    });
  }
  function atOf(host) {
    if (isStrip(host)) return page.strip.at(host);
    var on = 0;
    picturesOf(host).forEach(function (p, i) { if (p.el.classList.contains('is-shown')) on = i; });
    return on;
  }
  function inView(host) { return picturesOf(host)[atOf(host)].el; }

  /** The block a picture is, when it is a mock or a diagram; null for text, code, an image and
   * a question. */
  function drawnIn(el) {
    if (isAlone(el)) return el;
    return el.querySelector('.question-block') ? null : el.querySelector('.html-block, .mermaid-block');
  }
  function frameOf(el) { var block = drawnIn(el); return block ? block.querySelector('iframe.html-stage') : null; }
  /** What scrolls the picture `el`, null for a mock beside a question, which scrolls itself. */
  function scrollerOf(host, el) { return isStrip(host) ? bodyOf(host) : frameOf(el) ? null : el; }

  /** The parts of the picture `el`: `{ name, top }`, `top` how far under the top of what is in
   * view each stands. A mock names its own (src/stage-marks.mjs), by its headings where it
   * marks none; any other picture has the headings of its text. */
  function partsOf(host, el) {
    var frame = frameOf(el), scroller = scrollerOf(host, el);
    if (!frame) {
      return drawnIn(el) ? [] : all('h1, h2, h3', el).filter(textOf).map(function (h) {
        return { name: textOf(h), top: h.getBoundingClientRect().top - scroller.getBoundingClientRect().top };
      });
    }
    var said = frame.__cbStageParts || { parts: [] };
    var of = said.parts.length ? 'parts' : 'headings';
    var from = scroller ? frame.getBoundingClientRect().top - scroller.getBoundingClientRect().top : -(frame.__cbStageTop || 0);
    return (said[of] || []).map(function (p, i) { return { name: p.name, top: from + p.top, seen: p.height > 0, of: of, at: i }; })
      .filter(function (p) { return p.seen; });
  }
  /** The part the reader stands in: the last one gone to, until they scroll on their own, and
   * the first at the very top, however close the second stands to it. */
  function partAt(host, el, parts) {
    if (st.part !== null && Date.now() < st.partUntil) return Math.min(st.part, parts.length - 1);
    var scroller = scrollerOf(host, el), on = 0;
    if ((scroller ? scroller.scrollTop : frameOf(el).__cbStageTop) > 0) parts.forEach(function (p, i) { if (p.top <= NEAR) on = i; });
    st.part = on;
    return on;
  }

  function goToPart(i) {
    var host = hostNow(), el = inView(host), part = partsOf(host, el)[i];
    if (!part) return;
    st.part = i;
    st.moved = true;
    st.partUntil = Date.now() + JUMP_MS;
    held = null;
    var scroller = scrollerOf(host, el);
    if (scroller) scroller.scrollTo({ top: scroller.scrollTop + part.top - AIR, behavior: 'smooth' });
    else page.post(frameOf(el), { type: 'part', of: part.of, at: part.at });
    drawParts();
  }

  /** Makes `row` hold one button per name, the one at `at` the current one, and in sight. */
  function drawRow(row, names, at, attr) {
    while (row.children.length > names.length) row.children[row.children.length - 1].remove();
    while (row.children.length < names.length) {
      var made = document.createElement('button');
      made.type = 'button';
      row.appendChild(made);
    }
    names.forEach(function (name, i) {
      var button = row.children[i];
      if (button.textContent !== name) button.textContent = name;
      button.title = name;
      button.setAttribute(attr, String(i));
      if (i === at) button.setAttribute('aria-current', 'true'); else button.removeAttribute('aria-current');
    });
    var on = row.children[at];
    if (!on) return;
    var r = row.getBoundingClientRect(), b = on.getBoundingClientRect();
    if (b.left < r.left) row.scrollLeft -= r.left - b.left; else if (b.right > r.right) row.scrollLeft += b.right - r.right;
    if (b.top < r.top) row.scrollTop -= r.top - b.top; else if (b.bottom > r.bottom) row.scrollTop += b.bottom - r.bottom;
  }

  function drawParts() {
    var host = hostNow(), el = inView(host), parts = partsOf(host, el);
    var many = parts.length > 1;
    document.body.classList.toggle('fs-has-parts', many);
    drawRow(bars.querySelector('.fs-parts'), many ? parts.map(function (p) { return p.name; }) : [], many ? partAt(host, el, parts) : -1, 'data-fs-part');
  }

  function act(name) { return bars.querySelector('[data-fs="' + name + '"]'); }

  function draw() {
    var host = st && hostNow();
    if (!host) return;
    var pictures = picturesOf(host), at = atOf(host), el = pictures[at].el, block = drawnIn(el);
    var alone = isAlone(host);
    var title = alone ? '' : textOf(host.querySelector(isStrip(host) ? '.card-title' : '.question-prompt')) || 'The screens';
    act('back').querySelector('span').textContent = title || 'Back';
    act('back').setAttribute('aria-label', title ? 'Back to ' + title : 'Back');
    bars.querySelector('.fs-names').hidden = alone;
    drawRow(bars.querySelector('.fs-names'), pictures.map(function (p) { return p.name; }), at, 'data-fs-picture');
    var before = isStrip(host) && el.querySelector('.strip-before');
    act('before').hidden = !before;
    if (before) act('before').setAttribute('aria-expanded', before.open ? 'true' : 'false');
    act('comment').hidden = !page.comments.can();
    act('comment').setAttribute('aria-pressed', page.comments.on() ? 'true' : 'false');
    act('download').hidden = !block || !page.download;
    var option = page.option(el), pick = act('pick');
    pick.hidden = !option || option.disabled;
    if (!pick.hidden) {
      var picked = option.classList.contains('selected');
      pick.querySelector('span').textContent = (!picked ? 'Pick ' : option.classList.contains('choice-multi') ? 'Unpick ' : 'Picked ') + option.getAttribute('data-choice');
      pick.disabled = page.comments.on();
      pick.title = pick.disabled ? 'Comment mode is on, answers locked' : '';
    }
    var said = (at + 1) + ' of ' + pictures.length + ': ' + pictures[at].name;
    if (bars.querySelector('.fs-said').textContent !== said) bars.querySelector('.fs-said').textContent = said;
    drawParts();
  }

  /** Puts the picture in view on the whole window, in whatever elements the page has now. */
  function mount() {
    var host = hostNow(), body = bodyOf(host), el = inView(host), frame = frameOf(el);
    all('.fs-on', document).forEach(function (old) { if (old !== body) lower(old); });
    if (!body.classList.contains('fs-on')) {
      if (isStrip(host)) host.style.minHeight = host.getBoundingClientRect().height + 'px';
      if (isAlone(host)) keepSpot(host);
      body.classList.add('fs-on');
      body.classList.toggle('fs-alone', isAlone(host));
      body.setAttribute('popover', 'manual');
      if (body.showPopover) body.showPopover();
      body.addEventListener('scroll', placed, true);
    }
    var zoom = bars.querySelector('.fs-zoom'), block = drawnIn(el);
    var controls = page.diagram(block && block.querySelector('pre.mermaid svg') ? block : null);
    if (controls && controls.parentElement !== zoom) zoom.appendChild(controls);
    if (frame) page.post(frame, { type: 'full', on: true });
  }
  // What stands where a picture standing alone stood, so nothing under it moves: a mock that
  // slid into the window would lay itself out and say so.
  var spot = null;
  function keepSpot(host) {
    // An amend put another element where the one it stood in for was.
    if (spot) spot.remove();
    spot = document.createElement('div');
    spot.style.height = host.getBoundingClientRect().height + 'px';
    spot.style.margin = window.getComputedStyle ? window.getComputedStyle(host).margin || '' : '';
    host.parentElement.insertBefore(spot, host);
  }
  function lower(body) {
    if (spot) { spot.remove(); spot = null; }
    body.removeEventListener('scroll', placed, true);
    body.classList.remove('fs-on');
    body.classList.remove('fs-alone');
    body.removeAttribute('popover');
    if (body.parentElement) body.parentElement.style.minHeight = '';
  }

  // The keys are heard wherever the focus is: a mock hands over the ones pressed in it. The
  // picture has it, so Space and Page Down scroll it.
  function focusPicture() {
    var host = hostNow(), el = inView(host), frame = frameOf(el);
    var to = frame && page.wired(frame) ? frame : scrollerOf(host, el) || el;
    if (to !== frame && !to.hasAttribute('tabindex')) to.setAttribute('tabindex', '-1');
    to.focus({ preventScroll: true });
  }

  /** A strip's screens take another height when their width changes, a moment later, so a place
   * in one is held for a while by `stand`, or until the reader moves. */
  function hold(stand) {
    var mine = held = {}, until = Date.now() + HOLD_MS;
    (function again() {
      if (held !== mine) return;
      stand();
      if (typeof requestAnimationFrame === 'function' && Date.now() < until) requestAnimationFrame(again);
    })();
  }
  ['wheel', 'touchstart', 'pointerdown', 'keydown'].forEach(function (name) {
    window.addEventListener(name, function () { held = null; if (st) st.partUntil = 0; }, { capture: true, passive: true });
  });
  /** How far into the screen `el` the point `y` of the window is, 0 to 1. */
  function share(el, y) {
    var box = el.getBoundingClientRect();
    return box.height > 0 ? Math.max(0, Math.min(1, (y - box.top) / box.height)) : 0;
  }

  function see(i) {
    var host = hostNow(), pictures = picturesOf(host);
    if (i === atOf(host) || !pictures[i]) return;
    held = null;
    st.part = null;
    if (page.download) page.download(act('download'), null);
    if (isStrip(host)) { page.strip.show(host, i); bodyOf(host).scrollTop = 0; } else page.see(host, pictures[i].el);
    mount();
    draw();
  }

  function open(host, btn, el) {
    if (st || page.blocked() || !bodyOf(host) || !picturesOf(host).length) return;
    var strip = isStrip(host), shot = inView(host);
    var share0 = strip ? share(shot, page.strip.clear(host)) : 0;
    st = { id: host.getAttribute('data-block-id'), round: page.round(), y: window.pageYOffset || 0, btn: strip ? null : btn,
      part: null, partUntil: 0, pickFrom: 0, shot: strip ? atOf(host) : 0, moved: false };
    bars = document.createElement('div');
    bars.className = 'fs-bars';
    bars.innerHTML = page.bars;
    bars.addEventListener('click', onBars);
    document.body.appendChild(bars);
    document.body.classList.add('full-size');
    document.body.classList.toggle('fs-lone', isAlone(host));
    mount();
    draw();
    focusPicture();
    page.placed(host);
    if (!strip) return;
    var body = bodyOf(host), before = el && el.closest('.strip-before');
    hold(function () {
      body.scrollTop = before ? body.scrollTop + before.getBoundingClientRect().top - body.getBoundingClientRect().top - AIR
        : share0 * shot.getBoundingClientRect().height;
    });
  }

  function leave() {
    var was = st, host = hostNow();
    var strip = !!host && isStrip(host), shot = strip ? inView(host) : null;
    var body = host && bodyOf(host);
    var place = strip ? share(shot, body.getBoundingClientRect().top) : 0;
    var frame = host && inView(host) ? frameOf(inView(host)) : null;
    page.diagram(null);
    st = null;
    held = null;
    bars.remove();
    bars = null;
    document.body.classList.remove('full-size');
    document.body.classList.remove('fs-has-parts');
    document.body.classList.remove('fs-lone');
    all('.fs-on', document).forEach(lower);
    if (host) all('iframe.html-stage', body).forEach(function (f) { page.post(f, { type: 'full', on: false }); });
    if (frame) page.post(frame, { type: 'height' });
    page.left();
    if (page.round() !== was.round) return;
    if (host) page.placed(host);
    var back = strip && (was.moved || atOf(host) !== was.shot);
    hold(function () {
      if (typeof window.scrollTo !== 'function') return;
      var y = was.y;
      if (back) {
        var box = shot.getBoundingClientRect();
        y = (window.pageYOffset || 0) + box.top + place * box.height - page.strip.clear(host);
      }
      if (Math.abs((window.pageYOffset || 0) - y) >= 1) window.scrollTo({ top: Math.max(0, y), left: 0, behavior: 'instant' });
    });
    var to = host && (strip ? host : host.querySelector('.ask-full, .pull-out'));
    if (to) to.focus({ preventScroll: true });
  }

  function press(key) {
    var host = hostNow(), count = picturesOf(host).length;
    if (key === 'Escape') { leave(); return true; }
    if (key === 'ArrowLeft' || key === 'ArrowRight') {
      see((atOf(host) + (key === 'ArrowLeft' ? count - 1 : 1)) % count);
      focusPicture();
      return true;
    }
    if (key !== 'ArrowUp' && key !== 'ArrowDown') return false;
    var parts = partsOf(host, inView(host));
    if (parts.length < 2) return false;
    goToPart(Math.max(0, Math.min(parts.length - 1, (st.part || 0) + (key === 'ArrowUp' ? -1 : 1))));
    return true;
  }

  function onBars(ev) {
    var button = ev.target && ev.target.closest ? ev.target.closest('button') : null;
    if (!button || button.disabled) return;
    var host = hostNow(), el = inView(host), name = button.getAttribute('data-fs');
    if (button.hasAttribute('data-fs-picture')) see(Number(button.getAttribute('data-fs-picture')));
    else if (button.hasAttribute('data-fs-part')) goToPart(Number(button.getAttribute('data-fs-part')));
    else if (name === 'back') { leave(); return; }
    else if (name === 'pick' && Date.now() < st.pickFrom) return;
    else if (name === 'pick') { page.pick(page.option(el)); leave(); return; }
    else if (name === 'comment') page.comments.set(!page.comments.on());
    else if (name === 'download') { if (page.download) page.download(button, drawnIn(el)); return; }
    else if (name === 'before') {
      var before = el.querySelector('.strip-before'), body = bodyOf(host);
      before.open = !before.open;
      st.moved = true;
      hold(function () { body.scrollTop = before.open ? body.scrollTop + before.getBoundingClientRect().top - body.getBoundingClientRect().top - AIR : 0; });
      draw();
    } else return;
    // A press from the keyboard leaves the focus on the button it was made on.
    if (ev.detail !== 0) focusPicture();
  }

  function placed(ev) {
    if (!st) return;
    if (ev && !held) st.moved = true;
    drawParts();
  }

  function refresh() {
    if (!st) return;
    var host = hostNow();
    if (page.round() !== st.round || !host) { leave(); return; }
    mount();
    draw();
    // A push that replaced the picture took the focus with it.
    if (document.activeElement === document.body) focusPicture();
  }

  // A mock's own script can send a key too, as the pointer comes down on Pick: that press must
  // not pick the picture the key brought in.
  window.addEventListener('cb-stage-key', function (ev) {
    if (!st) return;
    if (ev.detail.key === 'ArrowLeft' || ev.detail.key === 'ArrowRight') st.pickFrom = Date.now() + STEERED_MS;
    press(ev.detail.key);
  });
  // Heard from a fresh document too, which has yet to be told it is at full size.
  window.addEventListener('cb-stage-parts', function (ev) {
    if (!st || frameOf(inView(hostNow())) !== ev.detail.frame) return;
    page.post(ev.detail.frame, { type: 'full', on: true });
    drawParts();
  });

  return {
    on: function () { return !!st; },
    leave: function () { if (st) leave(); },
    open: open, refresh: refresh, draw: draw, placed: placed,
    key: function (ev) {
      if (!st) return false;
      if (ev.metaKey || ev.ctrlKey || ev.altKey || ev.shiftKey) return true;
      var at = ev.target;
      var typing = at && at.closest && at.closest('input, textarea, select, [contenteditable]');
      if ((!typing || ev.key === 'Escape') && press(ev.key)) ev.preventDefault();
      return true;
    },
  };
}

export const FULL_CSS = `
/* --- full size (src/full-size.mjs): a question's pictures, a strip's screens or a picture standing alone over the whole window --- */
body.full-size { --fs-top: calc(64px + env(safe-area-inset-top, 0px)); --fs-side: 18px; --fs-foot: calc(18px + env(safe-area-inset-bottom, 0px)); }
body.full-size.fs-has-parts { --fs-side: 224px; }
:root:has(> body.full-size) { overflow: hidden; }
/* hidden in its place, so the page comes back as it was left */
body.full-size > :not(.fs-bars), body.full-size .outline-open, body.full-size .notice { visibility: hidden; }
body.full-size .fs-on { visibility: visible; position: fixed; z-index: 1; inset: var(--fs-top) var(--fs-side) var(--fs-foot) 18px; width: auto; height: auto; max-width: none; max-height: none;
  margin: 0; padding: 0; border: 0; color: inherit; background: none; overflow: hidden; }
.fs-on .pull-out { display: none; }
.fs-on .ask-picture[data-framed], .fs-on .ask-picture:has(> .mermaid-block) { padding: 0; }
.fs-on .ask-picture .context-item .md-content { max-width: none; font-size: 17px; }
.fs-on .ask-picture > [data-block-kind="markdown"]:not(:has(img)) { max-width: 900px; margin-inline: auto; }
.fs-on .ask-picture .md-content :has(> img) { max-width: none; }
.fs-on .ask-picture .code-block pre code { font-size: 14.5px; }
.fs-on .ask-picture > .mermaid-block { display: flex; flex-direction: column; box-sizing: border-box; height: 100%; }
.fs-on .ask-picture > .mermaid-block > .stage-wrap { flex: 1; min-height: 0; }
.fs-on .ask-picture > .mermaid-block > :not(.stage-wrap) { margin-inline: 16px; }
.fs-on .ask-picture > .mermaid-block > .card-head { margin-top: 12px; }
.stage-wrap > .lens-stage { position: absolute; inset: 0; z-index: 2; border-radius: 18px; background: var(--panel); }
.stage-wrap > .lens-stage:focus { outline: none; }
/* a picture standing alone brings its card: the mock or diagram takes the window, the way to
   comment on the whole of it stands under it, and the card's own words stay on the page */
.fs-on.fs-alone { display: flex; flex-direction: column; box-sizing: border-box; }
.fs-alone > .stage-wrap { flex: 1; min-height: 0; }
.fs-alone .stage-wrap .html-stage { height: 100% !important; min-height: 0; max-height: none; border-color: var(--hairline-2); border-radius: 18px; outline: none; pointer-events: auto; }
.fs-alone > .stage-wrap > pre.mermaid { visibility: hidden; }
.fs-alone > :is(.card-summary, .card-details, .stage-fold), .fs-alone > .card-head > :not(.comment-btn) { display: none; }
.fs-alone > .card-head { order: 1; margin: 8px 0 0; }
.fs-alone > .context-tools { margin: 8px 0 0; }
.fs-alone > .comment-target, .fs-alone > .comment-form { order: 1; }
.fs-alone > .comment-list { order: 1; flex: 0 1 auto; max-height: 34%; margin: 8px 0 0; overflow-y: auto; }
body.full-size .strip-row.fs-on { display: block; overflow-y: auto; overscroll-behavior: contain; }
.strip-row.fs-on:focus, .fs-alone:focus, .fs-on .ask-picture:focus, .fs-on .html-stage:focus { outline: none; }

.fs-bar { position: fixed; z-index: 2; top: env(safe-area-inset-top, 0px); left: 0; right: 0; height: 64px; box-sizing: border-box; display: flex; align-items: center; gap: 9px; padding: 0 18px; }
.fs-bar button, .fs-parts button { font: inherit; border: 0; }
.fs-bar button[hidden], .fs-names[hidden] { display: none; }
.fs-back { display: inline-flex; flex: 0 1 auto; align-items: center; gap: 8px; min-width: 44px; max-width: 20vw; min-height: 44px; padding: 0 10px 0 0; font-size: 15px; font-weight: 600; color: var(--ink-2); background: none; }
.fs-back:hover { color: var(--ink); }
.fs-back > svg, .fs-tool > svg, .fs-pick > svg { flex: none; }
.fs-back > span, .fs-pick > span { min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.fs-names { display: flex; flex: 0 1 auto; gap: 4px; min-width: 0; padding: 4px; border-radius: 13px; overflow-x: auto; scrollbar-width: none; background: var(--panel-2); }
.fs-names button { flex: none; max-width: 30ch; min-height: 36px; padding: 0 14px; border-radius: 10px; font-size: 14.5px; color: var(--ink-2); background: none; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.fs-names button:hover { color: var(--ink); }
.fs-names [aria-current] { font-weight: 600; color: var(--bg); background: var(--ink); }
.fs-names [aria-current]:hover { color: var(--bg); }
.fs-tools { display: inline-flex; flex: none; align-items: center; gap: 6px; margin-left: auto; }
.fs-tool { position: relative; display: inline-flex; align-items: center; justify-content: center; gap: 8px; min-width: 44px; min-height: 42px; padding: 0 14px; border-radius: 12px; font-size: 15px; font-weight: 600; color: var(--ink); background: var(--panel-3); }
.fs-tool:hover:not(:disabled) { background: var(--accent-soft); }
.fs-tool[aria-pressed="true"], .fs-tool[aria-expanded="true"] { color: var(--bg); background: var(--ink); }
.fs-tool[aria-expanded="true"]:hover, .fs-tool[aria-pressed="true"]:hover { color: var(--bg); background: var(--ink-2); }
.fs-tool:disabled { opacity: 0.6; cursor: progress; }
.fs-zoom .lens-tools { display: inline-flex; align-items: center; gap: 6px; font-size: 14px; }
.fs-zoom .lens-btn { min-width: 44px; min-height: 42px; padding: 0 12px; border-radius: 12px; font-size: 15px; color: var(--ink); background: var(--panel-3); }
.fs-pick { display: inline-flex; flex: none; align-items: center; gap: 8px; min-width: 88px; max-width: 220px; min-height: 42px; padding: 0 16px; border-radius: 12px; font-size: 15px; font-weight: 600; color: var(--accent-ink); background: var(--accent); }
.fs-pick:hover:not(:disabled) { filter: brightness(1.08); }
.fs-pick:disabled { color: var(--muted); background: var(--panel-2); cursor: not-allowed; }
.fs-parts { display: none; }
.fs-has-parts .fs-parts { position: fixed; z-index: 2; top: var(--fs-top); right: 14px; bottom: var(--fs-foot); width: 196px; display: flex; flex-direction: column; gap: 2px; overflow-y: auto; scrollbar-width: thin; }
.fs-parts button { flex: none; min-height: 38px; padding: 8px 13px; border-radius: 10px; font-size: 15px; line-height: 1.35; text-align: left; overflow-wrap: anywhere; color: var(--ink-2); background: none; }
.fs-parts button:hover { background: var(--panel-2); }
.fs-parts [aria-current] { font-weight: 600; color: var(--ink); background: var(--panel-2); }
@media (hover: hover) and (min-width: 1000px) { .fs-parts::after { content: "\\2191 \\2193  next part\\A \\2190 \\2192  next picture\\A Esc  back"; flex: none; padding: 16px 13px; font-size: 13.5px; line-height: 1.7; white-space: pre; color: var(--muted); }
  .fs-lone .fs-parts::after { content: "\\2191 \\2193  next part\\A Esc  back"; } }
.fs-said { position: fixed; top: 0; width: 1px; height: 1px; margin: 0; overflow: hidden; clip-path: inset(50%); white-space: nowrap; }
@media (max-width: 1279px) {
  .fs-tool { padding: 0; }
  .fs-tool > span:not(.download-note) { position: absolute; width: 1px; height: 1px; overflow: hidden; clip-path: inset(50%); }
}
@media (max-width: 999px) {
  body.full-size { --fs-top: calc(112px + env(safe-area-inset-top, 0px)); --fs-side: 10px; --fs-foot: calc(10px + env(safe-area-inset-bottom, 0px)); }
  body.full-size.fs-has-parts { --fs-side: 10px; --fs-foot: calc(62px + env(safe-area-inset-bottom, 0px)); }
  body.full-size .fs-on { left: 10px; }
  body.full-size.fs-lone { --fs-top: calc(64px + env(safe-area-inset-top, 0px)); }
  .fs-lone .fs-bar { height: 64px; }
  .fs-bar { height: 112px; display: grid; grid-template-columns: minmax(44px, 1fr) auto minmax(0, max-content); align-content: center; gap: 6px; padding: 0 10px; }
  .fs-back { max-width: none; }
  .fs-pick { max-width: none; min-height: 44px; padding: 0 12px; }
  .fs-tool, .fs-zoom .lens-btn { min-height: 44px; }
  .fs-names { grid-row: 2; grid-column: 1 / -1; justify-self: start; max-width: 100%; box-sizing: border-box; padding: 2px; }
  .fs-names button { min-height: 44px; }
  .fs-has-parts .fs-parts { top: auto; left: 10px; right: 10px; bottom: env(safe-area-inset-bottom, 0px); width: auto; height: 60px; flex-direction: row; align-items: center; overflow-x: auto; overflow-y: hidden; scrollbar-width: none; }
  .fs-parts button { min-height: 44px; max-width: 26ch; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
}
@media (max-width: 560px) {
  .fs-back > span { display: none; }
  .fs-zoom .lens-pct { display: none; }
}
`;
