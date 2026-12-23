// One read out at a time, for a page that asks again whenever it is told something moved.
// Spliced into the client scripts by `.toString()`, so it names nothing outside itself.

/** `read`, which answers a promise, as a function that never runs it twice at once: two answers
 * out together may land in either order and leave the older one drawn. A call while one is out
 * is remembered, since the answer on the wire may predate what it was told of, and however many
 * there are they owe one read more, whether or not the one out failed. A failed read is
 * swallowed: the page stays as drawn. Each call answers a promise of the reads then owed. */
export function oneAtATime(read) {
  var out = null;
  var again = false;
  return function ask() {
    if (out) { again = true; return out; }
    out = Promise.resolve(read()).catch(function () {}).then(function () {
      out = null;
      if (!again) return null;
      again = false;
      return ask();
    });
    return out;
  };
}
