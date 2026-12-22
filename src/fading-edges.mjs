// The edge of a box that scrolls sideways fades where more lies beyond it, and stands whole at
// an end of the scroll or where nothing scrolls: a graph and a code block of a kit page
// (src/kit.mjs) and the front page's graph. By script and not by a scroll timeline, which hung
// the front page in Chrome (QUIRKS.md "A scroll timeline on a box of the board's own page hangs it").

const FADE_PX = 36;

/** The rules for `selector`, by the `data-more` that `watchEdges` keeps on it. */
export function fadingEdges(selector) {
  const left = `transparent,black ${FADE_PX}px`, right = `black calc(100% - ${FADE_PX}px),transparent`;
  return [['left', left], ['right', right], ['both', `${left},${right}`]]
    .map(([more, stops]) => `${selector}[data-more="${more}"]{-webkit-mask-image:linear-gradient(90deg,${stops});mask-image:linear-gradient(90deg,${stops})}`)
    .join('') + `@media print{${selector}{-webkit-mask-image:none!important;mask-image:none!important}}`;
}

/** Keeps `box`'s `data-more` true as it scrolls and changes size, and answers the look to take
 * again when what it holds is drawn anew. Self-contained, spliced by `.toString()`. */
export function watchEdges(box) {
  function look() {
    var beyond = box.scrollWidth - box.clientWidth;
    var left = box.scrollLeft > 1;
    var right = box.scrollLeft < beyond - 1;
    if (beyond > 1 && (left || right)) box.setAttribute('data-more', left && right ? 'both' : left ? 'left' : 'right');
    else box.removeAttribute('data-more');
  }
  box.addEventListener('scroll', look, { passive: true });
  if (typeof ResizeObserver === 'function') new ResizeObserver(look).observe(box);
  look();
  return look;
}
