// The Flow tab (`GET /flow`): every open tracked work as one line of the track bar's stops,
// arrows where a step waits on another work's step, the lines that wait on the PM first, and
// above them three boxes: what waits on the PM with what it opens, what moves without them,
// and the works nobody is on. A click on a line opens its board; on what waits, the thing.
// flowParts is self-contained ES5, like src/track-bar.mjs's kit: the server draws the first
// paint with it and indexScript carries its source to repaint, so the two cannot differ.

import { makeTrackStops } from './track-bar.mjs';

const trackStops = makeTrackStops();

export function flowParts(overview, opened, acts) {
  // A line is at most COLS columns, the most that fit ROOM, the px a 1000px window leaves the
  // stops beside the names (measured in Chrome with an 11px scrollbar), its current step at
  // most at the column whose caption still ends inside it: its
  // done steps' stack first, then its stops, then the "+N" of the later steps past them
  // (trackStops.plan); `opened` names the works whose done steps show. Every column is a
  // cell of CELL px, GAP px apart, so column c is centred at c * PITCH + CELL / 2 across, a
  // folded step at its fold's column, and a line r's stops at r * ROW + TOP + CELL / 2 down, a
  // channel of TOP px clear above them and the current stop's caption under them: an arrow's
  // route follows from the grid, with nothing measured. An arrow leaves and enters a stop at
  // its top, runs across only in a channel and up or down only in a lane, the middle of a
  // gap between two columns, the lane nearest its target that no caption on its way covers.
  // A shared wait's dashed line runs from its row's first column, where a line's first stop
  // sits, to the furthest lane its arrows rise in, so it reads as the line its name heads.
  var CELL = trackStops.cell;
  var GAP = trackStops.gap;
  var PITCH = CELL + GAP;
  var TOP = 24;
  var CAPTION_TOP = TOP + CELL + 3;
  var ROW = CAPTION_TOP + 21;
  var CAPTION_HALF = 2.5 * PITCH;
  var CHIP_ROOM = 106;
  var RADIUS = 12;
  var CURRENT_RADIUS = 17;
  var BEND = 6;
  var SLOT = 4;
  var ROOM = 663;
  var COLS = Math.floor(ROOM / PITCH);
  var ORDER = ['needs-you', 'working', 'waiting', 'parked', 'stalled'];
  var HOLDER_WORDS = { you: 'You', agent: 'Agent', clock: 'Clock', other: 'Other work' };
  var esc = trackStops.esc;
  var data = overview || {};
  var nowMs = Date.parse(data.now);
  if (!isFinite(nowMs)) nowMs = Date.now();
  var missions = Array.isArray(data.missions) ? data.missions : [];
  var listed = [];
  ORDER.forEach(function (col) {
    missions.forEach(function (m) { if ((m.view === 'queued' ? 'waiting' : m.view) === col) listed.push(m); });
  });
  var withSteps = listed.filter(function (m) { return m.track && Array.isArray(m.steps) && m.steps.length; });
  var asked = {};
  withSteps.forEach(function (m) { asked['~' + m.key] = asksOf(m); });
  // Every line that waits on the PM leads the map, each group in the columns' order.
  var tracked = withSteps.filter(function (m) { return asked['~' + m.key].length; })
    .concat(withSteps.filter(function (m) { return !asked['~' + m.key].length; }));
  var trackless = listed.filter(function (m) { return !m.track; });
  var rowOf = {};
  var folds = [];
  var plans = [];
  var open = opened || {};
  var ui = acts || {};
  var sending = ui.sending || {};
  var refused = ui.refused || {};
  var OPEN_WIDTH = { GitHub: 84, Board: 76, Link: 68 };
  var OPEN_GAP = 6;
  tracked.forEach(function (m, r) {
    rowOf['~' + m.key] = r;
    var current = m.steps[trackStops.currentOf(m.steps)];
    var chip = current && current.reads === 'broken' ? CHIP_ROOM : 0;
    var lead = COLS - 1;
    while (lead > 0 && Math.max(0, across(lead) - CAPTION_HALF) + 2 * CAPTION_HALF + chip > ROOM) lead -= 1;
    folds[r] = { key: m.key, open: Object.prototype.hasOwnProperty.call(open, m.key) && !!open[m.key], max: COLS, lead: lead };
    plans[r] = trackStops.plan(m.steps, folds[r]);
  });

  function titleOf(m) {
    return m.title || m.key;
  }

  // An open drawn only to a round of this board's own or to an https page.
  function drawable(o) {
    return !!o && typeof o.href === 'string' && (o.kind === 'link' ? /^https:\/\//.test(o.href) : o.kind === 'board' && /^\/b\//.test(o.href));
  }

  // What `m` asks of the PM, each `{ at, step, opens }` under the stop at index `at`: every
  // step reading you with what it opens; the round `m` owes, while no such step opens it,
  // from its current stop, whoever holds that, or its last when every step is done. A
  // retired work asks nothing.
  function asksOf(m) {
    if (m.retired) return [];
    var out = [];
    m.steps.forEach(function (s, i) {
      if (s.reads === 'you') out.push({ at: i, step: s, opens: (Array.isArray(s.opens) ? s.opens : []).filter(drawable) });
    });
    var carried = out.some(function (a) { return a.opens.some(function (o) { return o.kind === 'board'; }); });
    var at = trackStops.currentOf(m.steps);
    if (at === -1) at = m.steps.length - 1;
    if (m.waiting && !carried) {
      var round = { kind: 'board', href: '/b/' + m.waiting.board + '#round:' + m.waiting.round, label: 'Board' };
      var own = out.filter(function (a) { return a.at === at; })[0];
      if (own) own.opens.push(round);
      else out.unshift({ at: at, step: m.steps[at], opens: [round] });
    }
    return out;
  }

  // Where a click on `m`'s line goes: its board at the newest round, else its track page.
  function lineHref(m) {
    return boardHref(m) || trackStops.href(m.key);
  }

  function opensWidth(opens) {
    return opens.reduce(function (w, o, i) { return w + (i ? OPEN_GAP : 0) + (OPEN_WIDTH[o.label] || OPEN_WIDTH.GitHub); }, 0);
  }

  function openButton(o, s) {
    var link = o.kind === 'link';
    var round = /#round:(\d+)$/.exec(o.href);
    return '<a class="flow-open" href="' + esc(o.href) + '"' + (link ? ' target="_blank" rel="noopener noreferrer"' : '')
      + ' style="width:' + (OPEN_WIDTH[o.label] || OPEN_WIDTH.GitHub) + 'px" title="' + esc(link ? o.host : 'Round ' + (round ? round[1] : '') + ' of its board') + '"'
      + ' aria-label="' + esc(o.label + ': ' + s.label + (link ? ', ' + o.host : '')) + '">' + esc(o.label)
      + '<svg class="flow-open-ic" viewBox="0 0 16 16" aria-hidden="true"><path d="M6 3.5h6.5V10M12.5 3.5L4 12"/></svg></a>';
  }

  function across(i) {
    return i * PITCH + CELL / 2;
  }

  function down(r) {
    return r * ROW + TOP + CELL / 2;
  }

  function colOf(r, i) {
    return plans[r].colOf[i];
  }

  function folded(r, i) {
    return plans[r].cols[colOf(r, i)].kind !== 'step';
  }

  function topOf(m, r, i) {
    return { x: across(colOf(r, i)), y: down(r) - (i === trackStops.currentOf(m.steps) && !folded(r, i) ? CURRENT_RADIUS : RADIUS) };
  }

  function channel(r) {
    return r * ROW + TOP / 2;
  }

  function lane(k) {
    return k * PITCH + CELL + GAP / 2;
  }

  // Under a line's stops, the current stop's caption, or on a line that asks the PM, what each
  // asking stop opens in its place, a round owed by a work with every step done under its
  // stack: each a box a lane keeps clear of. An asking step folded into the "+N" leaves its
  // buttons to "On you now".
  var captions = [];
  var groups = [];
  var under = [];
  var cols = 1;
  tracked.forEach(function (m, r) {
    cols = Math.max(cols, plans[r].cols.length);
    under[r] = [];
    var asks = asked['~' + m.key];
    if (asks.length) {
      groups[r] = asks.filter(function (a) { return a.opens.length && (!folded(r, a.at) || a.step.reads === 'done'); }).map(function (a) {
        var x = across(colOf(r, a.at));
        var w = opensWidth(a.opens);
        var left = Math.max(0, x - w / 2);
        under[r].push({ left: left, right: left + w });
        return { x: x, ask: a };
      });
      return;
    }
    var at = trackStops.currentOf(m.steps);
    if (at === -1) return;
    var left = Math.max(0, across(colOf(r, at)) - CAPTION_HALF);
    captions[r] = { at: at, left: left, right: left + 2 * CAPTION_HALF + (m.steps[at].reads === 'broken' ? CHIP_ROOM : 0) };
    under[r].push(captions[r]);
  });

  function laneFree(x, from, to) {
    for (var r = Math.min(from, to); r <= Math.max(from, to); r++) {
      var covered = (under[r] || []).some(function (c) { return x > c.left - 2 * SLOT && x < c.right + 2 * SLOT; });
      if (covered) return false;
    }
    return true;
  }

  // A lane or a channel holds runs on five slots, 4px apart, inside its clear band. Runs of
  // one source (a step, or a shared wait's line) share a slot, one trunk that forks; runs of
  // two sources that overlap never do, until every slot is held: then a lane gives way to the
  // next lane, and a channel, which has no other, puts the run on its least-loaded slot.
  var SLOTS = [0, -1, 1, -2, 2];
  var taken = {};
  function overlaps(u, lo, hi) {
    return u.lo <= hi + SLOT && lo <= u.hi + SLOT;
  }

  function slot(key, a, b, owner, force) {
    var lo = Math.min(a, b);
    var hi = Math.max(a, b);
    var list = taken[key] || (taken[key] = []);
    var mine = list.filter(function (u) { return u.owner === owner && overlaps(u, lo, hi); }).map(function (u) { return u.s; });
    var tries = mine.concat(SLOTS);
    for (var n = 0; n < tries.length; n++) {
      var s = tries[n];
      if (!list.some(function (u) { return u.s === s && u.owner !== owner && overlaps(u, lo, hi); })) {
        list.push({ s: s, lo: lo, hi: hi, owner: owner });
        return s * SLOT;
      }
    }
    if (!force) return null;
    var load = SLOTS.map(function (s) { return list.filter(function (u) { return u.s === s && overlaps(u, lo, hi); }).length; });
    var least = SLOTS[load.indexOf(Math.min.apply(null, load))];
    list.push({ s: least, lo: lo, hi: hi, owner: owner });
    return least * SLOT;
  }

  // The x a run between rows `from` and `to` takes up or down to reach `x`, the run spanning
  // `a` to `b`: the nearest lane that no caption on those rows covers and that has a slot
  // free, a tie going toward `toward`; then the nearest lanes a caption covers, which masks
  // the line; every slot of every lane held, the nearest lane's least-loaded slot.
  function laneFor(x, toward, from, to, a, b, owner) {
    var ks = [];
    for (var k = 0; k < cols; k++) ks.push(k);
    ks.sort(function (p, q) {
      var d = Math.abs(lane(p) - x) - Math.abs(lane(q) - x);
      if (d) return d;
      return toward === null ? lane(p) - lane(q) : Math.abs(lane(p) - toward) - Math.abs(lane(q) - toward);
    });
    var order = ks.filter(function (k) { return laneFree(lane(k), from, to); })
      .concat(ks.filter(function (k) { return !laneFree(lane(k), from, to); }));
    for (var j = 0; j < order.length; j++) {
      var o = slot('lane' + lane(order[j]), a, b, owner, false);
      if (o !== null) return lane(order[j]) + o;
    }
    return lane(order[0]) + slot('lane' + lane(order[0]), a, b, owner, true);
  }

  function sign(n) {
    return n > 0 ? 1 : n < 0 ? -1 : 0;
  }

  function path(points) {
    var p = points.filter(function (q, i) { return !i || q.x !== points[i - 1].x || q.y !== points[i - 1].y; });
    var d = 'M' + p[0].x + ' ' + p[0].y;
    for (var i = 1; i < p.length - 1; i++) {
      var a = p[i - 1];
      var b = p[i];
      var c = p[i + 1];
      var r = Math.min(BEND, (Math.abs(b.x - a.x) + Math.abs(b.y - a.y)) / 2, (Math.abs(c.x - b.x) + Math.abs(c.y - b.y)) / 2);
      d += ' L' + (b.x - sign(b.x - a.x) * r) + ' ' + (b.y - sign(b.y - a.y) * r)
        + ' Q' + b.x + ' ' + b.y + ' ' + (b.x + sign(c.x - b.x) * r) + ' ' + (b.y + sign(c.y - b.y) * r);
    }
    return d + ' L' + p[p.length - 1].x + ' ' + p[p.length - 1].y;
  }

  // The last three legs into stop `end` of row `r`: up or down the lane run at `x` from `y`,
  // across the channel above row `r`, then down into the stop's top.
  function landing(x, y, r, end, owner) {
    var cy = channel(r) + slot('channel' + r, x, end.x, owner, true);
    return [{ x: x, y: y }, { x: x, y: cy }, { x: end.x, y: cy }, end];
  }

  function boardHref(m) {
    var boards = Array.isArray(m.boards) ? m.boards : [];
    if (m.waiting) return '/b/' + m.waiting.board + '#round:' + m.waiting.round;
    return boards.length ? '/b/' + boards[boards.length - 1].id : '';
  }

  // The step of another work on a line of its own that step `s` of `m` waits on, else null.
  function heldBy(m, s) {
    var to = s.link;
    if (!to || to.key === m.key || !Object.prototype.hasOwnProperty.call(rowOf, '~' + to.key)) return null;
    return { work: tracked[rowOf['~' + to.key]], at: to.n - 1 };
  }

  function arrow(points, done, label, attrs) {
    return '<g class="flow-arrow' + (done ? ' is-done' : '') + '" role="img" aria-label="' + esc(label) + '"' + attrs + '><title>' + esc(label) + '</title>'
      + '<path d="' + path(points) + '" marker-end="url(#' + (done ? 'flow-head-done' : 'flow-head') + ')"/></g>';
  }

  function plain(html) {
    return html.replace(/<[^>]*>/g, '').replace(/&quot;/g, '"').replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&amp;/g, '&');
  }

  function item(m, line, href, chip) {
    var tag = href ? 'a' : 'span';
    return '<li class="flow-item"><' + tag + ' class="flow-item-link"' + (href ? ' href="' + esc(href) + '"' : '') + '>'
      + '<b class="flow-item-work" title="' + esc(titleOf(m)) + '">' + esc(titleOf(m)) + '</b>' + chip
      + '<span class="flow-item-line" title="' + esc(plain(line)) + '">' + line + '</span></' + tag + '></li>';
  }

  function list(kind, col, heading, items, none) {
    return '<section class="mission-col flow-list" data-list="' + kind + '" aria-label="' + esc(heading) + '">'
      + '<h2 class="mission-col-head"><span class="mission-badge" data-col="' + col + '">' + esc(heading) + '</span>'
      + '<span class="mission-col-count">' + items.length + '</span></h2>'
      + (items.length ? '<ol class="flow-items">' + items.join('') + '</ol>' : '<p class="flow-none">' + esc(none) + '</p>') + '</section>';
  }

  // A row of "On you now": what the step asks, its row opening the first of them, and Done
  // beside a link of a step stored waiting by it, save a merge step naming a PR, which its
  // PR's fact alone moves (src/step-done.mjs's factBound). Done is busy while it posts and
  // stays disabled once ticked (`sending` a number) until a read asked after it repaints.
  function askItem(m, a) {
    var s = a.step;
    var ref = m.key + '/' + s.id;
    var first = a.opens[0];
    var line = trackStops.line(s.reads === 'done' ? m.track : { count: m.steps.length, current: s }, m.key, nowMs);
    var tickable = s.state === 'waiting' && !(s.kind === 'merge' && typeof s.pr === 'string') && a.opens.some(function (o) { return o.kind === 'link'; });
    var done = tickable
      ? '<button type="button" class="flow-done" data-done="' + esc(m.key) + '" data-done-id="' + esc(s.id) + '" aria-label="' + esc('Done: ' + s.label) + '"'
        + (sending[ref] === true ? ' disabled aria-busy="true"' : sending[ref] !== undefined ? ' disabled' : '') + '>Done</button>' : '';
    var href = first ? first.href : lineHref(m);
    return '<li class="flow-item"><div class="flow-item-link" data-href="' + esc(href) + '"' + (first && first.kind === 'link' ? ' data-blank=""' : '') + '>'
      + '<b class="flow-item-work" title="' + esc(titleOf(m)) + '">' + esc(titleOf(m)) + '</b>'
      + '<span class="flow-item-opens">' + a.opens.map(function (o) { return openButton(o, s); }).join('') + done + '</span>'
      + '<span class="flow-item-line" title="' + esc(plain(line)) + '">' + line + '</span></div>'
      + (refused[ref] ? '<p class="flow-refusal" role="alert">' + esc(refused[ref]) + '</p>' : '') + '</li>';
  }

  var onYou = [];
  var moving = [];
  var nobody = [];
  tracked.forEach(function (m) {
    var asks = asked['~' + m.key];
    asks.forEach(function (a) { onYou.push(askItem(m, a)); });
    var current = m.track.current;
    if (asks.length || !current) return;
    var row = item(m, trackStops.line(m.track, m.key, nowMs), current.reads === 'idle' || current.reads === 'nobody' ? trackStops.href(m.key) : lineHref(m), trackStops.chip(current));
    (current.reads === 'idle' || current.reads === 'nobody' ? nobody : moving).push(row);
  });
  trackless.forEach(function (m) {
    if (m.view === 'needs-you') onYou.push(item(m, esc(m.waitingOn || m.next || ''), boardHref(m), ''));
  });
  var html = '<div class="flow-lists">' + list('you', 'needs-you', 'On you now', onYou, 'Nothing waits on you.')
    + list('moving', 'working', 'Moving without you', moving, 'Nothing is moving without you.')
    + (nobody.length ? list('nobody', 'waiting', 'Nobody on it', nobody, '') : '') + '</div>';

  var waits = {};
  var waitOrder = [];
  tracked.forEach(function (m, r) {
    m.steps.forEach(function (s, i) {
      var w = s.reads === 'done' ? null : trackStops.wait(s, m.key, nowMs);
      var text = w && w.form === 'text' ? w.text.trim() : '';
      if (!text) return;
      var name = '~' + text.toLowerCase();
      if (!Object.prototype.hasOwnProperty.call(waits, name)) {
        waits[name] = { text: text, steps: [] };
        waitOrder.push(name);
      }
      waits[name].steps.push({ m: m, r: r, i: i });
    });
  });
  var shared = waitOrder.map(function (name) { return waits[name]; }).filter(function (w) { return w.steps.length > 1; });

  var rows = '';
  var arrows = '';
  var reach = cols * PITCH;
  tracked.forEach(function (m, r) {
    var label = '';
    var cap = captions[r];
    if (cap) {
      var c = m.steps[cap.at];
      reach = Math.max(reach, cap.right);
      label = '<span class="flow-label" style="--flow-at:' + across(colOf(r, cap.at)) + 'px" title="' + esc(trackStops.chipLabel(c) + ': ' + c.label) + '">'
        + '<span class="flow-label-text">' + esc((HOLDER_WORDS[c.holder] || HOLDER_WORDS.other) + ': ' + c.label) + '</span>'
        + (c.reads === 'broken' ? trackStops.chip(c) : '') + '</span>';
    }
    (groups[r] || []).forEach(function (g, k) {
      reach = Math.max(reach, under[r][k].right);
      label += '<span class="flow-opens" data-stop="' + esc(g.ask.step.id) + '" style="--flow-at:' + g.x + 'px">' + g.ask.opens.map(function (o) { return openButton(o, g.ask.step); }).join('') + '</span>';
    });
    var cur = m.track.current;
    var sub = (cur ? cur.n + ' of ' + m.track.count : m.track.count + ' of ' + m.track.count + ' done') + (m.phase ? ' · ' + m.phase : '');
    var href = lineHref(m);
    var firstOpen = {};
    asked['~' + m.key].forEach(function (a) { if (a.step.reads === 'you' && a.opens.length) firstOpen['~' + a.step.id] = a.opens[0]; });
    rows += '<div class="flow-line' + (asked['~' + m.key].length ? ' flow-on-you' : '') + '" data-key="' + esc(m.key) + '" data-href="' + esc(href) + '"><div class="flow-name">'
      + '<a class="flow-title" href="' + esc(href) + '">' + esc(titleOf(m)) + '</a>'
      + '<a class="flow-sub" href="' + esc(trackStops.href(m.key)) + '" title="' + esc(sub) + '">' + esc(sub) + '</a></div>'
      + '<div class="flow-stops">' + trackStops.bar(m.steps, { form: 'full', fold: folds[r], stopHref: function (s) {
        var o = firstOpen['~' + s.id];
        return o ? { href: o.href, blank: o.kind === 'link' } : href;
      } }) + label + '</div></div>';
    m.steps.forEach(function (s, i) {
      if (s.reads === 'broken') return;
      var source = heldBy(m, s);
      if (!source) return;
      var from = source.work.steps[source.at];
      var sr = rowOf['~' + source.work.key];
      if (from.reads === 'done' && folded(sr, source.at)) return;
      var start = topOf(source.work, sr, source.at);
      var end = topOf(m, r, i);
      var owner = 'step ' + source.work.key + '/' + from.id;
      var x = laneFor(end.x, start.x, Math.min(sr, r), Math.max(sr, r) - 1, channel(sr), channel(r), owner);
      var cy = channel(sr) + slot('channel' + sr, start.x, x, owner, true);
      arrows += arrow([start, { x: start.x, y: cy }].concat(landing(x, cy, r, end, owner)),
        from.reads === 'done', titleOf(m) + ': ' + s.label + ' cannot start before ' + titleOf(source.work) + ': ' + from.label,
        ' data-from="' + esc(source.work.key + '/' + from.id) + '" data-to="' + esc(m.key + '/' + s.id) + '"');
    });
  });
  shared.forEach(function (w, j) {
    var r = tracked.length + j;
    var y = down(r);
    var legs = w.steps.map(function (t) {
      var end = topOf(t.m, t.r, t.i);
      var owner = 'wait ' + w.text;
      return landing(laneFor(end.x, null, t.r, tracked.length - 1, y, channel(t.r), owner), y, t.r, end, owner);
    });
    var xs = legs.map(function (l) { return l[0].x; });
    rows += '<div class="flow-line flow-wait" data-wait="' + esc(w.text) + '"><div class="flow-name">'
      + '<span class="flow-title flow-wait-name">' + esc(w.text) + '</span>'
      + '<span class="flow-sub" title="' + w.steps.length + ' steps wait on it">' + w.steps.length + ' steps wait on it</span></div><div class="flow-stops"></div></div>';
    arrows += '<line class="flow-wait-line" data-wait="' + esc(w.text) + '" x1="0" y1="' + y
      + '" x2="' + (Math.max.apply(null, xs) + GAP / 2) + '" y2="' + y + '"/>';
    w.steps.forEach(function (t, k) {
      var s = t.m.steps[t.i];
      arrows += arrow(legs[k], false,
        titleOf(t.m) + ': ' + s.label + ' waits on ' + w.text, ' data-wait="' + esc(w.text) + '" data-to="' + esc(t.m.key + '/' + s.id) + '"');
    });
  });

  if (tracked.length) {
    var width = Math.ceil(reach);
    var height = (tracked.length + shared.length) * ROW;
    var head = function (id, done) {
      return '<marker id="' + id + '" class="flow-head' + (done ? ' is-done' : '') + '" viewBox="0 0 8 8" refX="6" refY="4" markerWidth="7" markerHeight="7" orient="auto">'
        + '<path d="M1 1l5 3-5 3"/></marker>';
    };
    html += '<div class="flow-map" role="region" aria-label="Tracks" tabindex="0">'
      + '<div class="flow-grid" style="--flow-row:' + ROW + 'px;--flow-top:' + TOP + 'px;--flow-width:' + width + 'px">'
      + rows + '<svg class="flow-arrows" width="' + width + '" height="' + height + '" viewBox="0 0 ' + width + ' ' + height + '" role="group" aria-label="Waits between works">'
      + '<defs>' + head('flow-head', false) + head('flow-head-done', true) + '</defs>' + arrows + '</svg></div></div>';
    var KEYS = [['done', 'check', 'agent'], ['you', 'click', 'you'], ['agent', 'script', 'agent'], ['preparing', 'merge', 'you'],
      ['queued', 'merge', 'you'], ['idle', 'merge', 'you'], ['nobody', 'merge', 'you'], ['held', 'deploy', 'other'],
      ['clock', 'check', 'clock'], ['to-come', 'merge', 'agent'], ['broken', 'script', 'other']];
    html += '<div class="flow-legend" aria-label="Legend">' + KEYS.map(function (k) {
      var s = { reads: k[0], kind: k[1], holder: k[2] };
      return '<span class="flow-key"><span aria-hidden="true">' + trackStops.stop(s) + '</span>' + esc(k[0] === 'to-come' ? 'To come' : trackStops.chipLabel(s)) + '</span>';
    }).join('')
      + '<span class="flow-key"><span aria-hidden="true">' + trackStops.doneStack(3) + '</span>Done steps, folded</span>'
      + '<span class="flow-key"><span class="track-later" aria-hidden="true">+2</span>Later steps, folded</span>'
      + '<span class="flow-key"><svg class="flow-key-line" viewBox="0 0 28 10" aria-hidden="true"><g class="flow-arrow"><path d="M1 5h20" marker-end="url(#flow-head)"/></g></svg>Cannot start before</span>'
      + '<span class="flow-key"><svg class="flow-key-line" viewBox="0 0 28 10" aria-hidden="true"><g class="flow-arrow is-done"><path d="M1 5h20" marker-end="url(#flow-head-done)"/></g></svg>Done, holds nothing</span>'
      + '<span class="flow-key"><svg class="flow-key-line" viewBox="0 0 28 10" aria-hidden="true"><line class="flow-wait-line" x1="1" y1="5" x2="27" y2="5"/></svg>Shared wait</span></div>';
  } else {
    html += '<p class="empty-state">No work has a track yet. A session sets one when its grill closes.</p>';
  }
  var n = trackless.length;
  if (n) html += '<p class="flow-trackless"><a href="/">' + (n === 1 ? '1 work has no track' : n + ' works have no track') + '</a></p>';
  return { html: html };
}

export const flowScript = `
var flowHtml = null;
var flowData = null;
var flowOpen = {};
var flowActs = { sending: {}, refused: {} };

function flowMount() {
  return document.querySelector('section#flow');
}

function flowStillAsks(data, ref) {
  return (data.missions || []).some(function (m) {
    return (m.steps || []).some(function (s) { return m.key + '/' + s.id === ref && s.reads === 'you'; });
  });
}

// A Done in flight, by its step: 'sending' true while it posts, then, once ticked, the count
// of missions reads asked by then; a read asked later ('asked' above it) ends it.
function paintFlow(data, asked) {
  var mount = flowMount();
  if (!mount) return;
  if (data !== flowData) {
    Object.keys(flowActs.refused).forEach(function (ref) { if (!flowStillAsks(data, ref)) delete flowActs.refused[ref]; });
    Object.keys(flowActs.sending).forEach(function (ref) {
      var at = flowActs.sending[ref];
      if (typeof at === 'number' && asked > at) delete flowActs.sending[ref];
    });
  }
  flowData = data;
  var html = flowParts(data, flowOpen, flowActs).html;
  if (html === flowHtml) return;
  var map = mount.querySelector('div.flow-map');
  var left = map ? map.scrollLeft : 0;
  var held = document.activeElement;
  var fold = held && held.getAttribute ? held.getAttribute('data-fold') : null;
  mount.innerHTML = html;
  flowHtml = html;
  var fresh = mount.querySelector('div.flow-map');
  if (fresh && left) fresh.scrollLeft = left;
  if (fold !== null) {
    var again = mount.querySelectorAll('button[data-fold]');
    for (var i = 0; i < again.length; i++) if (again[i].getAttribute('data-fold') === fold) again[i].focus();
  }
}

function flowRepaint() {
  if (flowData) paintFlow(flowData);
  else patchMissionViews();
}

// The browser's one write to a track: Done on a step waiting by its link. A refusal shows
// under its row until the step stops asking.
function flowDone(key, id) {
  var ref = key + '/' + id;
  if (flowActs.sending[ref] !== undefined) return;
  flowActs.sending[ref] = true;
  delete flowActs.refused[ref];
  flowRepaint();
  var said = function (status) { return 'Done was refused (' + status + ').'; };
  postMissionJson('/api/mission/' + encodeURIComponent(key) + '/step/' + encodeURIComponent(id) + '/done', {})
    .then(function (r) {
      if (r.ok) return null;
      return r.json().then(function (b) { return b && b.error ? b.error : said(r.status); }, function () { return said(r.status); });
    }, function () { return 'Done did not reach the board.'; })
    .then(function (refusal) {
      if (refusal) {
        delete flowActs.sending[ref];
        flowActs.refused[ref] = refusal;
      } else flowActs.sending[ref] = missionViewsAsked;
      flowRepaint();
      patchMissionViews();
    });
}

function onFlowClick(e) {
  var t = e.target && e.target.closest ? e.target : null;
  if (!t) return;
  var fold = t.closest('button[data-fold]');
  if (fold) {
    var key = fold.getAttribute('data-fold');
    if (flowOpen[key]) delete flowOpen[key];
    else flowOpen[key] = true;
    fold.focus();
    flowRepaint();
    return;
  }
  var done = t.closest('button[data-done]');
  if (done) {
    flowDone(done.getAttribute('data-done'), done.getAttribute('data-done-id'));
    return;
  }
  if (t.closest('a') || t.closest('button')) return;
  var row = t.closest('[data-href]');
  if (!row) return;
  var href = row.getAttribute('data-href');
  if (row.hasAttribute('data-blank') || e.metaKey || e.ctrlKey) window.open(href, '_blank', 'noopener,noreferrer');
  else location.href = href;
}

(function () {
  var mount = flowMount();
  if (mount) mount.addEventListener('click', onFlowClick);
})();
`;
