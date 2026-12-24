// Where the numbers of the comments on one mock or diagram stand over it. Spliced into the
// page's script by `.toString()`, so it names nothing outside itself.

/** Where the numbers `pins` stand, each `{ left, top, tall, words, width }` with the point its part
 * starts at, how tall that is and where the words of its first line start and end, `{ left,
 * right }`, null for none; a null `left` for one with no place, which stands in the corner, `top` further down:
 * `{ left, top }` of its middle, null for one whose part is out of view. A number stands to the
 * left of its part, level with the first line, so in a list it reads as its own row's and covers
 * none of its words: the numbers of one part in a row there, and after the words where the mock has
 * no room for them before. One with a null `tall`, a diagram's node, stands up and to the left of
 * the corner. They stand inside `room`, `{ width, height }`, null where that is not known, and clear
 * of one another and of the boxes `taken`, `{ left, top, right, bottom }`: the later one steps
 * aside, away from the part first, then after its words, then across them, then to the next row. */
export function standPins(pins, room, taken) {
  var TALL = 20, GAP = 4, EDGE = 2, CORNER = 10, LINE = 11;
  var stood = taken.map(function (b) {
    return { left: (b.left + b.right) / 2, top: (b.top + b.bottom) / 2, width: b.right - b.left, height: b.bottom - b.top };
  });
  /** Where the row of numbers on the part of `p` puts this one, and the way to step aside from
   * there: away from the part. */
  function beside(p) {
    var mates = pins.filter(function (o) { return o.left === p.left && o.top === p.top && o.tall === p.tall; });
    var wide = mates.reduce(function (sum, o) { return sum + o.width + GAP; }, -GAP), start = p.left - wide, way = -1;
    if (room && start < EDGE) {
      var after = p.words && p.words.right + 2 * GAP;
      start = EDGE;
      if (p.words && p.words.left - wide < EDGE && after + wide <= room.width - EDGE) { start = after; way = 1; }
    }
    mates.slice(0, mates.indexOf(p)).forEach(function (o) { start += o.width + GAP; });
    return { left: start + p.width / 2, way: way };
  }
  return pins.map(function (p) {
    var half = p.width / 2, tall = TALL / 2;
    var placed = p.left !== null, line = placed && typeof p.tall === 'number';
    var level = line ? p.top + Math.min(p.tall / 2, LINE) : p.top, slack = line ? 0 : tall;
    if (room && placed && (p.left < -half || p.left > room.width + half || level < -slack || level > room.height + slack)) return null;
    var minX = room ? half + EDGE : -Infinity, maxX = room ? Math.max(minX, room.width - half - EDGE) : Infinity;
    var minY = room ? tall + EDGE : -Infinity, maxY = room ? Math.max(minY, room.height - tall - EDGE) : Infinity;
    var row = line ? beside(p) : null, x0 = line ? row.left : placed ? p.left - half + 1 : CORNER, y0 = line ? level : placed ? p.top - tall + 1 : CORNER + (p.top || 0);
    var from = { left: Math.max(minX, Math.min(x0, maxX)), top: Math.max(minY, Math.min(y0, maxY)) };
    function apart(s) { return (p.width + s.width) / 2 + GAP; }
    function inWay(x, y) {
      return stood.filter(function (s) {
        return Math.abs(x - s.left) < apart(s) - 0.01 && Math.abs(y - s.top) < (TALL + s.height) / 2 + GAP - 0.01;
      })[0];
    }
    function inRow(y) {
      var way0 = line ? row.way : 1, tries = [[from.left, way0], [from.left, -way0]];
      if (way0 === -1 && p.words) tries.splice(1, 0, [p.words.right + 2 * GAP + half, 1]);
      for (var turn = 0; turn < tries.length; turn++) {
        for (var x = tries[turn][0], way = tries[turn][1]; x >= minX && x <= maxX;) {
          var s = inWay(x, y), next = s && s.left + way * apart(s);
          // So far out that a step is lost in the rounding there is no clear spot to find.
          if (!s || next === x) return { left: x, top: y };
          x = next;
        }
      }
      return null;
    }
    var spot = null;
    for (var step = 0, low = true, high = true; !spot && (low || high); step += TALL + GAP) {
      low = from.top + step <= maxY;
      high = step > 0 && from.top - step >= minY;
      spot = (low && inRow(from.top + step)) || (high && inRow(from.top - step)) || null;
    }
    spot = spot || from;
    stood.push({ left: spot.left, top: spot.top, width: p.width, height: TALL });
    return spot;
  });
}
