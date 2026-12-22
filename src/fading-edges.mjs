// The edge of a box that scrolls sideways fades where more lies beyond it, and stands whole at
// an end of the scroll or where nothing scrolls: a graph and a code block of a kit page
// (src/kit.mjs) and the front page's graph. In Show (src/show.mjs) the foot of a part taller
// than the screen fades the same way. By script and not by a scroll timeline, which hung
// the front page in Chrome (QUIRKS.md "A scroll timeline on a box of the board's own page hangs it").

const FADE_PX = 36;

/** The rules for `selector`, by the `data-more` that `watchEdges` keeps on it. */
export function fadingEdges(selector) {
  const left = `transparent,black ${FADE_PX}px`, right = `black calc(100% - ${FADE_PX}px),transparent`;
  return [['before', left], ['after', right], ['both', `${left},${right}`]]
    .map(([more, stops]) => `${selector}[data-more="${more}"]{-webkit-mask-image:linear-gradient(90deg,${stops});mask-image:linear-gradient(90deg,${stops})}`)
    .join('') + `@media print{${selector}{-webkit-mask-image:none!important;mask-image:none!important}}`;
}

/** Keeps `box`'s `data-more` true as it scrolls, sideways or `down`, and changes size: more
 * lies `before` what is seen, `after` it or on `both` sides. `box` may be the page's root. Answers the look to take
 * again when what it holds is drawn anew. Self-contained, spliced by `.toString()`. */
export function watchEdges(box, down) {
  function look() {
    var beyond = down ? box.scrollHeight - box.clientHeight : box.scrollWidth - box.clientWidth;
    var at = down ? box.scrollTop : box.scrollLeft;
    var before = at > 1;
    var after = at < beyond - 1;
    if (beyond > 1 && (before || after)) box.setAttribute('data-more', before && after ? 'both' : before ? 'before' : 'after');
    else box.removeAttribute('data-more');
  }
  (box === document.documentElement ? document : box).addEventListener('scroll', look, { passive: true });
  if (typeof ResizeObserver === 'function') {
    var sizes = new ResizeObserver(look);
    [box].concat([].slice.call(box.children)).forEach(function (el) { sizes.observe(el); });
  }
  look();
  return look;
}
