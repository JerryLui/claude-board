// The address of one picture, `#picture:<round>:<block>` on its board's page, with
// `:<which>` behind it where the block holds several: a strip's screen, a stage's figure or a
// graph drawn in a text, counted from 1. What names a picture (src/mission-pages.mjs) writes it here, and
// `makePictureLink`, self-contained and spliced into the page's script by `.toString()`,
// shows what one names, in its place.

/** The address of `picture` (`{ block, at? }`) of round `n`, on its board's page. */
export function pictureFragment(n, { block, at }) {
  return `#picture:${n}:${pictureKey({ block, at })}`;
}

/** `picture` without its round: `h12`, or `s3:2` for the second in its block. */
export function pictureKey({ block, at }) {
  return at ? `${block}:${at}` : block;
}

/** Rings `el` for a moment, `offset` out from its edge: under zero inside it, where the frame
 * of a stage cannot cut the ring off. Spliced into the page and into every stage, whose
 * colours are its own, so the ring's blue is one that clears 3:1 on white and on the kit's
 * dark sheet. An animation and no class, so nothing is left behind in a document a comment
 * points into. */
export function ringForAMoment(el, offset) {
  if (!el || typeof el.animate !== 'function') return;
  var ring = { outline: '3px solid #4f7cf7', outlineOffset: offset };
  el.animate([ring, Object.assign({ offset: 0.6 }, ring), { outline: '3px solid transparent', outlineOffset: offset }], 2400);
}

/** Shows one picture of the round on screen. `opts`:
 *
 * - `find(block)`: the element a block is drawn in, or null; `section()`: the round's;
 * - `figure(block, which)`: the path of a stage's figure in its document, or null;
 * - `ask`: the question page (src/question-page.mjs);
 * - `strip(el, i)`: turns a strip to its screen `i`; `unfold(el)`: opens a text folded short, or a
 *   strip that stands as a closed row;
 * - `tell(frame, message)`: posts to a stage, false while it has not said it is ready;
 * - `top()`: brings the page's own top on screen; `scrollTo(el)`: brings `el` under the header;
 * - `over(node)`: at full size true, once `node` of a diagram, where given, is in view there: the
 *   page behind it stays;
 * - `ring(el)`.
 *
 * What stands over a picture may still be growing when it is reached (a stage before its
 * first height, a graph not drawn yet), so for `SETTLE_MS` it is brought back as things
 * move, until the reader scrolls or presses something.
 *
 * Answers `land(block, which)`, false where the round holds no such block; `reach(block, ref, node)`,
 * the same with no ring, which opens the closed row and the tab it is in, for what stands at path
 * `ref` of a stage, for the element of the block that `node()` answers where given, or for the
 * block itself where both are null; `leave()`, the
 * page goes elsewhere; `heard(frame)`, a stage said it is ready or how tall it is;
 * `placing(frame, id)`, whether a scroll that stage asks for answers this landing, whose `id` its
 * message carried; and `placed()`, that scroll is made. */
export function makePictureLink(opts) {
  var SETTLE_MS = 4000;
  var now = null, landings = 0;

  function heightOf(section) { return section ? section.getBoundingClientRect().height : 0; }
  function frameOf(el) { return el.querySelector('iframe.html-stage'); }
  /** The graph a text draws in place of its nth fence, or the text where that did not draw. */
  function graphIn(el, nth) { return (nth && el.querySelectorAll('pre.mermaid')[nth - 1]) || el; }

  function leave() {
    if (now && now.sizes) now.sizes.disconnect();
    now = null;
  }

  /** Where the page stands now is where it was put. */
  function placed() {
    if (!now) return;
    now.offset = window.pageYOffset;
    now.height = heightOf(opts.section());
  }

  function place() {
    var el = now && opts.find(now.block);
    if (!el || (now.until && Date.now() > now.until)) { leave(); return; }
    var node = now.node && now.node(), at = node || graphIn(el, now.graph);
    var pane = el.closest('.ask-pane');
    var told = !!now.ref && opts.tell(frameOf(el), { type: 'picture', ref: now.ref, ring: now.ring && !now.until, id: now.id });
    if (opts.over(node)) {
      // Full size holds the picture alone, and a mock in it has scrolled itself.
    } else if (pane && opts.ask.split()) {
      opts.top();
      at.scrollIntoView({ block: 'nearest', behavior: 'instant' });
    } else if (pane && !now.graph && !node) opts.scrollTo(pane);
    else if (!told) opts.scrollTo(at);
    if (node) at.scrollIntoView({ block: 'nearest', inline: 'nearest', behavior: 'instant' });
    if (!now.until && (told || !now.ref)) {
      now.until = Date.now() + SETTLE_MS;
      if (!told && now.ring && (now.graph || (!pane && !el.classList.contains('strip-block')))) opts.ring(at);
    }
    placed();
  }

  function found(block) {
    var el = opts.find(block), section = opts.section();
    return el && section && el.closest('.round') === section ? el : null;
  }

  function land(block, which) {
    leave();
    var el = found(block);
    if (!el) return false;
    opts.ask.reveal(el);
    var strip = el.classList.contains('strip-block');
    if (which && strip) opts.strip(el, which - 1);
    now = { block: block, ref: which && frameOf(el) ? opts.figure(block, which) : null, graph: which && !strip && !frameOf(el) ? which : 0, ring: true, until: 0, id: ++landings };
    if (now.graph || strip) opts.unfold(el);
    settle();
    return true;
  }

  function reach(block, ref, node) {
    leave();
    if (!found(block)) return false;
    now = { block: block, ref: ref, graph: 0, node: node, ring: false, until: 0, id: ++landings };
    settle();
    return true;
  }

  function settle() {
    var section = opts.section();
    place();
    if (now && typeof ResizeObserver === 'function') {
      now.sizes = new ResizeObserver(function () {
        if (now && now.height !== heightOf(opts.section())) place();
      });
      now.sizes.observe(section);
    }
  }

  function heard(frame) {
    if (!now || !now.ref) return;
    var el = opts.find(now.block);
    if (el && frameOf(el) === frame) place();
  }

  function placing(frame, id) {
    var el = now && now.ref && now.id === id ? opts.find(now.block) : null;
    return !!el && frameOf(el) === frame;
  }

  ['wheel', 'touchmove', 'pointerdown', 'keydown'].forEach(function (type) {
    window.addEventListener(type, leave, { capture: true, passive: true });
  });
  // A press inside a stage reaches the board as the focus leaving its window.
  window.addEventListener('blur', leave);
  // A wheel turned over a stage reaches the board as a scroll alone.
  window.addEventListener('scroll', function () {
    if (!now || !now.until || now.height !== heightOf(opts.section())) return;
    if (Math.abs(window.pageYOffset - now.offset) > 2) leave();
  }, { passive: true });

  return { land: land, reach: reach, leave: leave, heard: heard, placing: placing, placed: placed };
}
