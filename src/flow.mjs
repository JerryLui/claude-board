// Flow, the board's home page (`GET /`): On you, one card for each thing only the PM can move
// with the button that moves it; then a line for every open mission with no card there and every session
// started by hand, its steps or its four marks beside its name and its go page and latest
// landing at the end; then the waiting, parked and stalled missions, folded under their counts.
// A step that waits on another mission's has an arrow from it, or words where that mission
// has no line in the same list. flowParts is self-contained ES5 over the kits `trackStops`
// (src/track-bar.mjs) and `missionFacts` (src/mission-facts.mjs): the server draws the first
// paint with it and indexScript carries its source to repaint, so the two cannot differ.

import { HANG_OUTCOMES } from './missions.mjs';
import { watchEdges } from './fading-edges.mjs';
import { makeMissionFacts } from './mission-facts.mjs';
import { makeTrackStops } from './track-bar.mjs';

const trackStops = makeTrackStops();
const missionFacts = makeMissionFacts(HANG_OUTCOMES, trackStops.esc);

/** Flow's contents for `overview` (`GET /api/missions?steps=1`'s answer). `opened` names what
 * the reader has open: a mission's done steps by its key, a fold or the legend by `~` and its
 * name. `acts` holds each Done on its way and each refused, by step. */
export function flowParts(overview, opened, acts) {
  var CELL = trackStops.cell;
  var GAP = trackStops.gap;
  var PITCH = CELL + GAP;
  // The most columns a line's stops take: they fit beside the names at a 1000px window.
  var COLS = 10;
  // A card's stops sit on the narrower pitch and share their row with the page links.
  var CARD_COLS = 7;
  var RADIUS = 12;
  var CURRENT_RADIUS = 17;
  var BEND = 6;
  var SLOT = 4;
  // How far a line can stand from the middle of its lane, channel or stop: the outer of five places.
  var ROOM = 2 * SLOT;
  var CAPTION_MIN = 5 * PITCH;
  var FOLDS = ['waiting', 'parked', 'stalled'];
  var STOPPED = { 'browser-sign-in': 'stopped at a sign-in', 'usage-limit': 'stopped at a usage limit', question: 'stopped at a question' };
  var esc = trackStops.esc;
  var data = overview || {};
  var nowMs = Date.parse(data.now);
  if (!isFinite(nowMs)) nowMs = Date.now();
  var missions = Array.isArray(data.missions) ? data.missions : [];
  var tabs = Array.isArray(data.tabs) ? data.tabs : [];
  var entries = Array.isArray(data.onYou) ? data.onYou : [];
  var open = opened || {};
  var ui = acts || {};
  var sending = ui.sending || {};
  var refused = ui.refused || {};

  function isOpen(name) {
    return Object.prototype.hasOwnProperty.call(open, name) && !!open[name];
  }

  function titleOf(m) {
    return m.title || m.key;
  }

  function byName(list, field, value) {
    return list.filter(function (x) { return x[field] === value; })[0] || null;
  }

  function stepsOf(m) {
    return m.track && Array.isArray(m.steps) ? m.steps : [];
  }

  function plain(html) {
    return html.replace(/<[^>]*>/g, '').replace(/&quot;/g, '"').replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&amp;/g, '&');
  }

  // A mission's go page and its latest landing, that with how many landings it has.
  function pageLinks(m) {
    var pages = m.pages || {};
    return '<span class="flow-pages">' + (pages.go ? trackStops.pageLink('go', pages.go, 'Go page', titleOf(m), 0, true) : '')
      + (pages.landing ? trackStops.pageLink('landing', pages.landing, pages.landings > 1 ? 'Latest of ' + pages.landings + ' landings' : 'Landing', titleOf(m), pages.landings, true) : '') + '</span>';
  }

  // The four named marks of a mission with no steps (src/mission-marks.mjs).
  function marksOf(m) {
    var ICONS = { 'needs-you': 'you', working: 'agent', stalled: 'gone' };
    return '<ol class="flow-marks" aria-label="Where it stands">' + (m.marks || []).map(function (mark) {
      var icon = mark.state === 'done' ? 'tick' : mark.state === 'lit' ? ICONS[m.view] || 'clock' : '';
      return '<li class="flow-mark" data-state="' + esc(mark.state) + '"' + (mark.state === 'lit' ? ' aria-current="step"' : '') + '>'
        + (icon ? trackStops.markIcon(icon) : '') + esc(mark.name) + '</li>';
    }).join('') + '</ol>';
  }

  function barOf(m, cols, stopHref) {
    return trackStops.bar(m.steps, { key: m.key, open: isOpen(m.key), max: cols }, stopHref || function (s) {
      return trackStops.front(m.key) + '#step-' + encodeURIComponent(s.id);
    });
  }

  // The one line under a mission's name: what is wrong with its session or how it was
  // started, then its current step, or what it waits on, else what is next, then what its
  // session left running: last, since the line is cut at its end.
  function subOf(m) {
    var said = m.gone ? missionFacts.goneLine(m.gone, nowMs)
      : m.view === 'stalled' ? 'Silent for ' + (missionFacts.age(m.session && m.session.seenAt, nowMs) || 'a while')
        : m.view === 'queued' ? 'Queued' : m.retired ? 'Retired' : m.handStarted ? 'Started by hand' : '';
    var line = stepsOf(m).length ? trackStops.line(m.track, m.key, nowMs) : esc(trackStops.phrase(m.waitingOn || m.next || m.summary, nowMs));
    var runs = m.running ? trackStops.runs(m.running) : '';
    return [esc(said), line, said || line ? runs : trackStops.capital(runs)].filter(Boolean).join(' · ');
  }

  function name(title, href, sub, pages) {
    return '<div class="flow-head"><div class="flow-name">'
      + (href ? '<a class="flow-title" href="' + esc(href) + '">' : '<span class="flow-title">') + '<span title="' + esc(title) + '">' + esc(title) + '</span>' + (href ? '</a>' : '</span>')
      + '<span class="flow-sub" title="' + esc(plain(sub)) + '">' + sub + '</span></div>' + pages + '</div>';
  }

  function missionLine(m, at) {
    return '<div class="flow-line" data-key="' + esc(m.key) + '" data-href="' + esc(trackStops.href(m.key)) + '">'
      + name(titleOf(m), trackStops.href(m.key), subOf(m), pageLinks(m)) + '<div class="flow-stops">' + at + '</div></div>';
  }

  // A session no mission launched: its folder and what it left running or how long it has been
  // idle, with no page to open and nothing to send it.
  function handLine(t) {
    var facts = missionFacts.sessionFacts(t, nowMs);
    var idle = missionFacts.age(t.lastActiveAt, nowMs);
    var stands = facts.ended ? facts.ended.charAt(0).toLowerCase() + facts.ended.slice(1) : (t.state === 'working' ? (t.running ? trackStops.runs(t.running) : 'at work') : 'idle' + (idle && idle !== 'now' ? ' for ' + idle : ''));
    return '<div class="flow-line" data-session="' + esc(t.id) + '">' + name(facts.title, '', esc((facts.folder ? facts.folder + ', ' : '') + stands), '')
      + '<div class="flow-stops"><span class="flow-hand">' + trackStops.kindIcon('script') + 'Started by hand</span></div></div>';
  }

  // The most px a caption's `text` takes in the stylesheet's 12.5px: the widest usual letter of
  // each kind (t, 4, W, an emoji) in Inter or the system's font.
  function captionRoom(text) {
    return Math.ceil(text.split('').reduce(function (sum, ch) {
      return sum + (/[fijlrt .,:;'()]/.test(ch) ? 5.5 : /[a-z0-9-]/.test(ch) && !/[mw]/.test(ch) ? 8.5 : ch < '\u0250' ? 13 : 18);
    }, 0));
  }

  // The missions `ms`, each a line: those with steps in one box, `id` naming it, where an
  // arrow runs from a step to each step of another line that waits on it, then the rest.
  //
  // Every column of stops is a cell of CELL px, GAP px apart, so column c is centred at
  // c * PITCH + CELL / 2 across, a folded step at its fold's column, and row r's stops sit
  // `top` px down a row `row` px tall, under a clear channel `band` px high: an arrow's route
  // follows from the grid and the most room a caption's words can take, with nothing measured.
  // An arrow leaves and enters a stop on the side that faces the other one, at its top where a
  // caption stands under it. In one column with no stop and no caption between it is one
  // straight line. Else it runs across only in a channel and up or down only in a lane, the
  // middle of a gap between two columns, the lane nearest its target that no caption on its way
  // covers. The names stand beside the stops,
  // or above them where the window is narrow, an arrow passing behind them, so the arrows are
  // drawn once for each and the stylesheet shows one. A free text two lines wait on is a row
  // of its own, named by it, its arrows rising from its dashed line, which runs from the
  // first column to the furthest of them.
  function lines(ms, id) {
    var tracked = ms.filter(function (m) { return stepsOf(m).length; });
    var rest = ms.filter(function (m) { return !stepsOf(m).length; });
    return (tracked.length ? mapOf(tracked, id) : '')
      + rest.map(function (m) { return missionLine(m, marksOf(m)); }).join('');
  }

  function mapOf(tracked, id) {
    var rowOf = {};
    var plans = tracked.map(function (m, r) {
      rowOf['~' + m.key] = r;
      return trackStops.plan(m.steps, { open: isOpen(m.key), max: COLS });
    });
    var cols = Math.max.apply(null, plans.map(function (p) { return p.cols.length; }));
    var reach = cols * PITCH - GAP;

    function across(i) {
      return i * PITCH + CELL / 2;
    }

    function lane(k) {
      return k * PITCH + CELL + GAP / 2;
    }

    function folded(r, i) {
      return plans[r].cols[plans[r].colOf[i]].kind !== 'step';
    }

    // The arrows: from a step to the step of another line that waits on it, none from a step
    // folded in its line's done stack.
    var held = [];
    var captions = [];
    var waits = {};
    var waitOrder = [];
    tracked.forEach(function (m, r) {
      var said = [];
      var first = -1;
      m.steps.forEach(function (s, i) {
        var w = s.reads === 'done' ? null : trackStops.wait(s, m.key, nowMs);
        var text = w && w.form === 'text' ? w.text.trim() : '';
        if (text) {
          var key = '~' + text.toLowerCase();
          if (!Object.prototype.hasOwnProperty.call(waits, key)) {
            waits[key] = { text: text, steps: [] };
            waitOrder.push(key);
          }
          waits[key].steps.push({ m: m, r: r, i: i });
        }
        var to = s.link;
        if (s.reads === 'broken' || !to || to.key === m.key) return;
        var sr = rowOf['~' + to.key];
        if (sr !== undefined) {
          var from = tracked[sr].steps[to.n - 1];
          if (from.reads !== 'done' || !folded(sr, to.n - 1)) held.push({ m: m, r: r, i: i, sr: sr, si: to.n - 1, from: from });
        } else if (s.reads === 'held') {
          if (first === -1) first = i;
          said.push('Step ' + s.n + ' ' + w.text);
        }
      });
      if (!said.length) return;
      var left = Math.max(0, Math.min(plans[r].colOf[first] * PITCH + CELL / 2 - RADIUS, reach - CAPTION_MIN));
      var words = said.join(' · ');
      captions[r] = { text: words, left: left, right: Math.min(Math.max(reach, CAPTION_MIN), left + captionRoom(words)) };
    });
    var shared = waitOrder.map(function (key) { return waits[key]; }).filter(function (w) { return w.steps.length > 1; });
    if (captions.length) reach = Math.max(reach, CAPTION_MIN);
    var roomy = held.length || shared.length || captions.length;
    var WIDE = roomy ? { row: 78, top: 22, band: 22 } : { row: 70, top: 18, band: 18 };
    var NARROW = roomy ? { row: 124, top: 68, band: 20 } : { row: 98, top: 54, band: 10 };

    function arrowsOn(grid, layout) {
      function down(r) {
        return r * grid.row + grid.top + CELL / 2;
      }

      // The end of an arrow at step i of row r: under its stop when asked below, unless a
      // caption stands there, else at its top; by is the channel it is reached from.
      function endAt(r, i, below) {
        var x = across(plans[r].colOf[i]);
        var under = below && clearUnder(r, x);
        return { r: r, x: x, side: under ? 1 : -1, by: under ? r + 1 : r, radius: i === plans[r].currentAt && !folded(r, i) ? CURRENT_RADIUS : RADIUS };
      }

      // Where an arrow off px beside the centre of end e meets its stop's round edge, or the line
      // of a shared wait.
      function touch(e, off) {
        return { x: e.x + off, y: e.line || down(e.r) + e.side * Math.sqrt(e.radius * e.radius - off * off) };
      }

      function channel(r) {
        return r * grid.row + grid.top - grid.band / 2;
      }

      function clearUnder(r, x) {
        var c = captions[r];
        return !c || x <= c.left - ROOM || x >= c.right + ROOM;
      }

      function laneFree(x, from, to) {
        for (var r = from; r < to; r++) if (!clearUnder(r, x)) return false;
        return true;
      }

      function openColumn(x, high, low) {
        for (var r = high + 1; r < low; r++) {
          if (!clearUnder(r, x) || (plans[r] && across(plans[r].cols.length - 1) >= x)) return false;
        }
        return true;
      }

      // The runs in each lane, in each channel and at the stops of each column, by where they
      // are. Each gets a place there, off px from the middle: one of five, SLOT apart. A run
      // tries the middle first, then the side it goes toward.
      var lanes = {};
      var channels = {};
      var columns = {};

      function run(on, at, a, b, owner, toward, straight) {
        var u = { lo: Math.min(a, b), hi: Math.max(a, b), owner: owner, toward: toward || -1, straight: !!straight, off: 0 };
        (on[at] || (on[at] = [])).push(u);
        return u;
      }

      function meets(u, v) {
        return u.lo <= v.hi + SLOT && v.lo <= u.hi + SLOT;
      }

      // Runs of one source (a step, or a shared wait's line) that meet are one trunk, which
      // forks. Trunks of two sources that meet never share a place while five or fewer do; past
      // that a trunk takes the least-loaded one. A straight arrow is placed first and nothing
      // joins it at a stop's centre, its own source's other arrows neither. Placed in the order
      // they start in, a trunk meets only ones that reach its start, so a free place is found
      // whenever there is one.
      function settle(on) {
        Object.keys(on).forEach(function (at) {
          var trunks = [];
          on[at].sort(function (p, q) {
            return (q.straight ? 1 : 0) - (p.straight ? 1 : 0) || p.lo - q.lo;
          }).forEach(function (u) {
            var t = trunks.filter(function (v) { return v.owner === u.owner && v.straight === u.straight && meets(v, u); })[0];
            if (!t) {
              t = { lo: u.lo, hi: u.hi, owner: u.owner, straight: u.straight, toward: u.toward, runs: [] };
              trunks.push(t);
            }
            t.hi = Math.max(t.hi, u.hi);
            t.runs.push(u);
          });
          trunks.forEach(function (t, n) {
            var met = trunks.slice(0, n).filter(function (v) { return meets(v, t); });
            var own = met.filter(function (v) { return v.owner === t.owner && v.place; }).map(function (v) { return v.place; });
            var tries = own.concat([0, t.toward, -t.toward, 2 * t.toward, -2 * t.toward]);
            var load = tries.map(function (place) {
              return met.reduce(function (sum, v) {
                if (v.place !== place) return sum;
                return v.straight && !place ? Infinity : sum + (v.owner === t.owner ? 0 : 1);
              }, 0);
            });
            t.place = tries[load.indexOf(Math.min.apply(null, load))];
            t.runs.forEach(function (u) { u.off = t.place * SLOT; });
          });
        });
      }

      // The lane a run takes between two channels to reach x: of those that fewer than five other
      // sources hold there, or of all when every one is full, the nearest no caption on those
      // rows covers, else the nearest, a tie going toward the source.
      function laneFor(x, toward, from, to, span) {
        var ks = [];
        for (var k = 0; k < cols; k++) ks.push(k);
        ks.sort(function (p, q) {
          return laneFree(lane(q), from, to) - laneFree(lane(p), from, to)
            || Math.abs(lane(p) - x) - Math.abs(lane(q) - x) || Math.abs(lane(p) - toward) - Math.abs(lane(q) - toward) || p - q;
        });
        var open = ks.filter(function (k) {
          return (lanes[k] || []).filter(function (u) { return u.owner !== span.owner && meets(u, span); })
            .map(function (u) { return u.owner; })
            .filter(function (owner, i, all) { return all.indexOf(owner) === i; }).length < 5;
        });
        return open.length ? open[0] : ks[0];
      }

      // One arrow's way between two ends, its places still to be settled: straight, or by a
      // lane, or with both ends on one channel by that channel alone.
      function plot(from, to, owner) {
        var p = { from: from, to: to, owner: owner };
        var high = from.r < to.r ? from : to;
        var low = high === from ? to : from;
        if (high.side > 0 && from.x === to.x && openColumn(to.x, high.r, low.r)) {
          p.straight = run(columns, to.x, touch(from, 0).y, touch(to, 0).y, owner, 0, true);
        } else if (from.by !== to.by) {
          var a = from.line || channel(from.by);
          var b = channel(to.by);
          var span = { lo: Math.min(a, b) - ROOM, hi: Math.max(a, b) + ROOM, owner: owner };
          p.k = laneFor(to.x, from.x, Math.min(from.by, to.by), Math.max(from.by, to.by), span);
          p.lane = run(lanes, p.k, span.lo, span.hi, owner);
        }
        return p;
      }

      function sideways(at, a, b, owner) {
        return run(channels, at, Math.min(a, b) - ROOM, Math.max(a, b) + ROOM, owner);
      }

      // Settles the lanes, then the channels, whose runs end at them, then each stop's sides,
      // whose runs end at those, and gives each arrow its corners. A lane's and a channel's run is
      // taken ROOM longer at each end, what it ends at having no settled place yet.
      function routeAll(plots) {
        var bent = plots.filter(function (p) { return !p.straight; });
        settle(lanes);
        bent.forEach(function (p) {
          p.x = p.lane ? lane(p.k) + p.lane.off : p.to.x;
          if (!p.from.line) p.out = sideways(p.from.by, p.from.x, p.x, p.owner);
          p.into = p.lane ? sideways(p.to.by, p.x, p.to.x, p.owner) : p.out;
        });
        settle(channels);
        bent.forEach(function (p) {
          if (p.out) {
            p.outY = channel(p.from.by) + p.out.off;
            p.leaves = run(columns, p.from.x, touch(p.from, 0).y, p.outY, p.owner, sign(p.x - p.from.x));
          }
          p.intoY = channel(p.to.by) + p.into.off;
          p.lands = run(columns, p.to.x, touch(p.to, 0).y, p.intoY, p.owner, sign((p.lane ? p.x : p.from.x) - p.to.x));
        });
        settle(columns);
        plots.forEach(function (p) {
          if (p.straight) {
            p.points = [touch(p.from, p.straight.off), touch(p.to, p.straight.off)];
            return;
          }
          var end = touch(p.to, p.lands.off);
          p.points = [{ x: p.x, y: p.from.line }];
          if (p.out) {
            var start = touch(p.from, p.leaves.off);
            p.points = [start, { x: start.x, y: p.outY }].concat(p.lane ? [{ x: p.x, y: p.outY }] : []);
          }
          p.points = p.points.concat(p.lane ? [{ x: p.x, y: p.intoY }] : [], [{ x: end.x, y: p.intoY }, end]);
        });
      }

      function sign(n) {
        return n > 0 ? 1 : n < 0 ? -1 : 0;
      }

      function xy(x, y) {
        return Math.round(x * 100) / 100 + ' ' + Math.round(y * 100) / 100;
      }

      function path(points) {
        var p = points.filter(function (q, i) { return !i || q.x !== points[i - 1].x || q.y !== points[i - 1].y; });
        var d = 'M' + xy(p[0].x, p[0].y);
        for (var i = 1; i < p.length - 1; i++) {
          var a = p[i - 1];
          var b = p[i];
          var c = p[i + 1];
          var r = Math.min(BEND, (Math.abs(b.x - a.x) + Math.abs(b.y - a.y)) / 2, (Math.abs(c.x - b.x) + Math.abs(c.y - b.y)) / 2);
          d += ' L' + xy(b.x - sign(b.x - a.x) * r, b.y - sign(b.y - a.y) * r)
            + ' Q' + xy(b.x, b.y) + ' ' + xy(b.x + sign(c.x - b.x) * r, b.y + sign(c.y - b.y) * r);
        }
        return d + ' L' + xy(p[p.length - 1].x, p[p.length - 1].y);
      }

      var head = 'flow-head-' + id + '-' + layout;

      function arrow(points, done, label, attrs) {
        return '<g class="flow-arrow' + (done ? ' is-done' : '') + '" role="img" aria-label="' + esc(label) + '"' + attrs + '>'
          + '<path d="' + path(points) + '" marker-end="url(#' + head + (done ? '-done' : '') + ')"/></g>';
      }

      var arrows = held.map(function (h) {
        return plot(endAt(h.sr, h.si, h.sr < h.r), endAt(h.r, h.i, h.r < h.sr), 'step ' + tracked[h.sr].key + '/' + h.from.id);
      });
      var rises = shared.map(function (w, j) {
        var r = tracked.length + j;
        return w.steps.map(function (t) {
          var to = endAt(t.r, t.i, true);
          return plot({ r: r, x: to.x, by: r, line: down(r) }, to, 'wait ' + w.text);
        });
      });
      routeAll(rises.reduce(function (all, some) { return all.concat(some); }, arrows));

      var out = '';
      held.forEach(function (h, j) {
        var source = tracked[h.sr];
        var s = h.m.steps[h.i];
        out += arrow(arrows[j].points, h.from.reads === 'done',
          titleOf(h.m) + ': ' + s.label + ' cannot start before ' + titleOf(source) + ': ' + h.from.label,
          ' data-from="' + esc(source.key + '/' + h.from.id) + '" data-to="' + esc(h.m.key + '/' + s.id) + '"');
      });
      shared.forEach(function (w, j) {
        var y = down(tracked.length + j);
        out += '<line class="flow-wait-line" data-wait="' + esc(w.text) + '" x1="0" y1="' + y
          + '" x2="' + (Math.max.apply(null, rises[j].map(function (p) { return p.points[0].x; })) + GAP / 2) + '" y2="' + y + '"/>';
        w.steps.forEach(function (t, k) {
          var s = t.m.steps[t.i];
          out += arrow(rises[j][k].points, false, titleOf(t.m) + ': ' + s.label + ' waits on ' + w.text, ' data-wait="' + esc(w.text) + '" data-to="' + esc(t.m.key + '/' + s.id) + '"');
        });
      });
      if (!out) return '';
      var height = (tracked.length + shared.length) * grid.row;
      return '<svg class="flow-arrows ' + (layout === 'wide' ? 'flow-arrows-wide' : 'flow-arrows-narrow') + '" width="' + reach + '" height="' + height + '" viewBox="0 0 ' + reach + ' ' + height + '" role="group" aria-label="Waits between missions">'
        + '<defs>' + arrowHead(head, false) + arrowHead(head + '-done', true) + '</defs>' + out + '</svg>';
    }

    var rows = tracked.map(function (m, r) {
      var c = captions[r];
      return missionLine(m, barOf(m, COLS) + (c ? '<span class="flow-after" style="left:' + c.left + 'px;max-width:' + (c.right - c.left) + 'px" title="' + esc(c.text) + '">' + esc(c.text) + '</span>' : ''));
    }).join('') + shared.map(function (w) {
      return '<div class="flow-line flow-wait" data-wait="' + esc(w.text) + '">' + name(w.text, '', w.steps.length + ' steps wait on it', '') + '<div class="flow-stops"></div></div>';
    }).join('');
    return '<div class="flow-map" data-map="' + esc(id) + '" role="region" aria-label="Missions with steps" tabindex="0" style="--narrow-row:' + NARROW.row + 'px">'
      + '<div class="flow-grid" style="--flow-width:' + reach + 'px;--wide-row:' + WIDE.row + 'px;--wide-top:' + WIDE.top + 'px;--narrow-top:' + NARROW.top + 'px">'
      + rows + arrowsOn(WIDE, 'wide') + arrowsOn(NARROW, 'narrow') + '</div></div>';
  }

  function arrowHead(id, done) {
    return '<marker id="' + esc(id) + '" class="flow-arrowhead' + (done ? ' is-done' : '') + '" viewBox="0 0 8 8" refX="6" refY="4" markerWidth="7" markerHeight="7" orient="auto">'
      + '<path d="M1 1l5 3-5 3"/></marker>';
  }

  // An open drawn only to a round of this board's own or to an https page.
  function drawable(o) {
    return !!o && typeof o.href === 'string' && (o.kind === 'link' ? /^https:\/\//.test(o.href) : o.kind === 'board' && /^\/b\//.test(o.href));
  }

  // What needs-you mission `m` asks of the PM, each `{ step, line, opens }`: every step
  // reading you with what it opens, and the round `m` owes, while no such step opens it, from
  // its current step, whoever holds that. With neither, what it says it waits on, opening
  // the address in those words, else the mission.
  function asksOf(m) {
    var round = missionFacts.askHref(m);
    var answer = { kind: 'board', href: round, label: 'Answer' };
    var steps = stepsOf(m);
    var words = esc(trackStops.phrase(m.waitingOn || m.next, nowMs));
    var out = [];
    var carried = false;
    steps.forEach(function (s) {
      if (s.reads !== 'you') return;
      var opens = (Array.isArray(s.opens) ? s.opens : []).filter(drawable).map(function (o) { return o.kind === 'board' ? answer : o; });
      if (opens.indexOf(answer) !== -1) carried = true;
      out.push({ step: s, line: trackStops.line({ count: steps.length, current: s }, m.key, nowMs), opens: opens });
    });
    if (round && !carried) out.unshift({ step: null, line: words || (steps.length ? trackStops.line(m.track, m.key, nowMs) : 'A question for you'), opens: [answer] });
    if (out.length) return out;
    var url = /https:\/\/([^\s/<>"')]+)[^\s<>"')]*[^\s<>"').,;:]/.exec(m.waitingOn || '');
    return [{ step: null, line: words || 'Waits on you', opens: [url
      ? { kind: 'link', href: url[0], label: url[1] === 'github.com' ? 'GitHub' : 'Link', host: url[1] }
      : { kind: 'page', href: trackStops.href(m.key), label: 'Open' }] }];
  }

  function openButton(o, what) {
    var link = o.kind === 'link';
    return '<a class="flow-open" href="' + esc(o.href) + '"' + (link ? ' target="_blank" rel="noopener noreferrer" title="' + esc(o.host) + '"' : '')
      + ' aria-label="' + esc(o.label + ': ' + what + (link ? ', ' + o.host : '')) + '">' + esc(o.label) + '</a>';
  }

  function copyButton(text, what) {
    return '<button type="button" class="flow-open" data-copy="' + esc(text) + '" title="' + esc(text) + '" aria-label="' + esc('Copy ' + text + ': ' + what) + '">Copy</button>';
  }

  // Done stands beside a link of a step stored waiting by it, save a merge step naming a PR,
  // which its PR's fact alone moves (src/step-done.mjs's factBound). It is busy while it posts
  // and stays disabled once ticked (`sending` a number) until a read asked after it repaints.
  function doneButton(m, a) {
    var s = a.step;
    if (!s || s.state !== 'waiting' || (s.kind === 'merge' && typeof s.pr === 'string') || !a.opens.some(function (o) { return o.kind === 'link'; })) return '';
    var ref = m.key + '/' + s.id;
    return '<button type="button" class="flow-done" data-done="' + esc(m.key) + '" data-done-id="' + esc(s.id) + '" aria-label="' + esc('Done: ' + s.label) + '"'
      + (sending[ref] === true ? ' disabled aria-busy="true"' : sending[ref] !== undefined ? ' disabled' : '') + '>Done</button>';
  }

  // One card of On you: its title, what is wrong with its session if anything (`wrong`), a row
  // for each thing asked with its buttons, and a mission's steps or marks under them. `href` is where a click beside the buttons goes.
  function card(kind, attrs, title, asks, foot, wrong) {
    var first = asks[0].href ? asks[0] : null;
    return '<li class="flow-ask" data-entry="' + kind + '"' + attrs + (first ? ' data-href="' + esc(first.href) + '"' + (first.blank ? ' data-blank=""' : '') : '') + '>'
      + '<h3 class="flow-ask-title" title="' + esc(title) + '">' + esc(title) + '</h3>'
      + (wrong ? '<p class="flow-ask-line">' + esc(wrong) + '</p>' : '')
      + asks.map(function (a) {
        return '<div class="flow-ask-row"' + (a.href ? ' data-href="' + esc(a.href) + '"' + (a.blank ? ' data-blank=""' : '') : '') + '><p class="flow-ask-line" title="' + esc(plain(a.line)) + '">' + a.line + '</p>'
          + '<span class="flow-ask-acts">' + a.acts + '</span></div>' + (a.refusal ? '<p class="flow-refusal" role="alert">' + esc(a.refusal) + '</p>' : '');
      }).join('') + (foot ? '<div class="flow-ask-foot">' + foot + '</div>' : '') + '</li>';
  }

  // Where a mission stands and its pages, under its card's asks: the one place Flow says it for
  // a mission with a card. `firstOpen` holds what a step of it opens, by `~` and its id.
  function standsOf(m, firstOpen) {
    return (stepsOf(m).length ? barOf(m, CARD_COLS, function (s) {
      var o = firstOpen['~' + s.id];
      return o ? { href: o.href, blank: o.kind === 'link' } : trackStops.front(m.key) + '#step-' + encodeURIComponent(s.id);
    }) : marksOf(m)) + pageLinks(m);
  }

  function missionCard(m) {
    var title = titleOf(m);
    var firstOpen = {};
    var asks = asksOf(m).map(function (a) {
      var first = a.opens[0];
      if (a.step && first) firstOpen['~' + a.step.id] = first;
      return {
        line: a.line,
        href: first ? first.href : trackStops.href(m.key),
        blank: !!first && first.kind === 'link',
        acts: a.opens.map(function (o) { return openButton(o, a.step ? a.step.label : title); }).join('') + doneButton(m, a),
        refusal: a.step ? refused[m.key + '/' + a.step.id] : '',
      };
    });
    return card('mission', ' data-key="' + esc(m.key) + '"', title, asks, standsOf(m, firstOpen), m.gone && missionFacts.goneLine(m.gone, nowMs));
  }

  function entryCard(e) {
    if (e.kind === 'question') {
      var href = '/b/' + encodeURIComponent(e.board) + '#round:' + e.round;
      var by = e.id && byName(tabs, 'id', e.id);
      var facts = by && missionFacts.sessionFacts(by, nowMs);
      return card('question', ' data-round="' + esc(e.board + '#' + e.round) + '"', e.title, [{
        line: esc((e.asks === 1 ? '1 question' : e.asks ? e.asks + ' questions' : 'A page to look at')
          + (facts ? ' from ' + facts.title + (facts.folder ? ', in ' + facts.folder : '') : '')),
        href: href, acts: openButton({ kind: 'board', href: href, label: 'Answer' }, e.title),
      }]);
    }
    if (e.kind === 'session') {
      var t = byName(tabs, 'id', e.id);
      return t ? sessionCard(t) : '';
    }
    var m = byName(missions, 'key', e.key);
    if (!m) return '';
    if (e.kind === 'mission') return missionCard(m);
    var key = ' data-key="' + esc(m.key) + '"';
    var foot = standsOn['~' + m.key] === e ? standsOf(m, {}) : '';
    if (e.kind === 'rejoin') return card('rejoin', key, titleOf(m), [{ line: esc(missionFacts.rejoinLine(m.rejoin, nowMs)), acts: copyButton('/mission ' + m.key, titleOf(m)) }], foot);
    var page = trackStops.front(m.key);
    return card('hang', key, titleOf(m), [{ line: esc(missionFacts.hangLine(e.hang, nowMs)), href: page, acts: openButton({ kind: 'page', href: page, label: 'Open' }, titleOf(m)) }], foot, foot && m.gone && missionFacts.goneLine(m.gone, nowMs));
  }

  // The command that opens session `t` in a terminal: its login's own when it has one.
  function opensSession(t) {
    var quoted = function (s) { return /^[\w./~-]+$/.test(s) ? s : "'" + String(s).replace(/'/g, "'\\''") + "'"; };
    var login = t.login && !/\/\.claude\/?$/.test(t.login) ? 'CLAUDE_CONFIG_DIR=' + quoted(t.login) + ' ' : '';
    return t.kind === 'bg' && t.jobId ? login + 'claude attach ' + t.jobId : 'cd ' + quoted(t.cwd) + ' && ' + login + 'claude --resume ' + t.id;
  }

  function sessionCard(t) {
    var facts = missionFacts.sessionFacts(t, nowMs);
    var line = (facts.folder ? facts.folder + ', ' : '') + (STOPPED[t.blockedOn] || 'stopped') + (t.reason ? ': ' + t.reason : '');
    return card('session', ' data-session="' + esc(t.id) + '"', facts.title, [{ line: esc(line), acts: copyButton(opensSession(t), facts.title) }]);
  }

  function columnOf(m) {
    return m.view === 'queued' ? 'waiting' : m.view;
  }

  // The one card of each mission that says where it stands: its own ask's, else its first.
  var standsOn = {};
  var ownCard = {};
  entries.forEach(function (e) {
    if (e.key && (e.kind === 'mission' || !standsOn['~' + e.key])) standsOn['~' + e.key] = e;
    if (e.kind === 'session' || e.kind === 'question') ownCard['#' + e.id] = true;
  });
  var listed = missions.filter(function (m) { return m.view !== 'released' && !standsOn['~' + m.key]; });
  var moving = listed.filter(function (m) { return FOLDS.indexOf(columnOf(m)) === -1; });
  var hand = tabs.filter(function (t) { return !ownCard['#' + t.id]; });

  function legend() {
    var stop = function (reads, kind) { return trackStops.stop({ reads: reads, kind: kind, holder: reads === 'you' ? 'you' : 'agent' }); };
    var before = '<svg class="flow-key-line" viewBox="0 0 28 10" aria-hidden="true"><defs>' + arrowHead('flow-head-key', false)
      + '</defs><g class="flow-arrow"><path d="M1 5h24" marker-end="url(#flow-head-key)"/></g></svg>';
    var KEYS = [['Done', trackStops.doneStack(3)], ['An agent is on it', stop('agent')], ['Waits on you', stop('you')], ['No agent on it', stop('nobody')],
      ['Waits on other work', before + stop('held')], ['Waits for a date', stop('clock')], ['Merge, later', stop('to-come', 'merge')], ['Deploy, later', stop('to-come', 'deploy')],
      ['Check, later', stop('to-come', 'check')], ['Script, later', stop('to-come', 'script')]];
    return '<details class="flow-legend" data-fold-name="~legend"' + (isOpen('~legend') ? ' open' : '') + '><summary>What the marks mean</summary><ul class="flow-keys">'
      + KEYS.map(function (k) { return '<li class="flow-key"><span aria-hidden="true">' + k[1] + '</span>' + esc(k[0]) + '</li>'; }).join('') + '</ul></details>';
  }

  function foldOf(col) {
    var ms = listed.filter(function (m) { return columnOf(m) === col; });
    if (!ms.length) return '';
    var some = ms.slice(0, ms.length > 3 ? 2 : 3).map(titleOf).join(', ');
    return '<details class="flow-fold" data-fold-name="~' + col + '"' + (isOpen('~' + col) ? ' open' : '') + '><summary><b>' + ms.length + ' ' + col + '</b><span class="flow-fold-names">'
      + esc(some + (ms.length > 3 ? ', and ' + (ms.length - 2) + ' more' : '')) + '</span></summary><div class="flow-lines">' + lines(ms, col) + '</div></details>';
  }

  if (!missions.length && !tabs.length && !entries.length) {
    return { html: '<p class="empty-state">No missions yet. Work a session records as a mission shows up here.</p>' };
  }
  return {
    html: '<section class="flow-you" aria-labelledby="flow-you-h"><h2 id="flow-you-h">On you</h2>'
      + (entries.length ? '<ol class="flow-asks">' + entries.map(entryCard).join('') + '</ol>' : '<p class="flow-none">Nothing waits on you.</p>') + '</section>'
      + '<section class="flow-moving" aria-labelledby="flow-moving-h"><div class="flow-moving-head"><h2 id="flow-moving-h">Moving without you</h2>' + legend() + '</div>'
      + (moving.length || hand.length ? '<div class="flow-lines">' + lines(moving, 'moving') + hand.map(handLine).join('') + '</div>' : '<p class="flow-none">Nothing is moving without you.</p>') + '</section>'
      + '<div class="flow-folds">' + FOLDS.map(foldOf).join('') + '</div>',
  };
}

export const flowScript = `
var watchFlowEdges = ${watchEdges.toString()};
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
  var left = {};
  mount.querySelectorAll('div.flow-map').forEach(function (map) { left[map.getAttribute('data-map')] = map.scrollLeft; });
  var held = document.activeElement;
  var focus = held && held.closest && held.closest('section#flow') ? flowSign(held) : null;
  mount.innerHTML = html;
  flowHtml = html;
  flowTipOff();
  mount.querySelectorAll('div.flow-map').forEach(function (map) { map.scrollLeft = left[map.getAttribute('data-map')] || 0; watchFlowEdges(map); });
  if (focus === null) return;
  var again = mount.querySelectorAll('a, button, summary, [tabindex]');
  for (var i = 0; i < again.length; i++) if (flowSign(again[i]) === focus) { again[i].focus(); return; }
}

// What tells one control of Flow from another across a repaint: where it sits and what it does.
function flowSign(el) {
  var at = el.closest('[data-entry], [data-key], [data-fold-name], [data-map]');
  return ['data-entry', 'data-key', 'data-session', 'data-round', 'data-fold-name', 'data-map'].map(function (a) { return (at && at.getAttribute(a)) || ''; })
    .concat(el.tagName, ['href', 'data-stop', 'data-fold', 'data-done-id', 'data-copy'].map(function (a) { return el.getAttribute(a) || ''; })).join('|');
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

// The browser opens and closes a fold itself; what is open is kept for the next repaint.
function onFlowClick(e) {
  var t = e.target && e.target.closest ? e.target : null;
  if (!t) return;
  var summary = t.closest('summary');
  if (summary) {
    var fold = summary.closest('details');
    flowOpen[fold.getAttribute('data-fold-name')] = !fold.hasAttribute('open');
    return;
  }
  var copies = t.closest('button[data-copy]');
  if (copies) {
    copyWords(copies);
    return;
  }
  var stack = t.closest('button[data-fold]');
  if (stack) {
    var key = stack.getAttribute('data-fold');
    if (flowOpen[key]) delete flowOpen[key];
    else flowOpen[key] = true;
    stack.focus();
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

// Puts the words a button carries in data-copy on the clipboard, and says on it for a moment
// whether they are there.
function copyWords(btn) {
  btn.copyLabel = btn.copyLabel || btn.textContent;
  copyText(btn.getAttribute('data-copy'), btn.parentElement, function (ok) {
    btn.textContent = ok ? 'Copied' : 'Not copied';
    setTimeout(function () { btn.textContent = btn.copyLabel; }, 1200);
  });
}

// One tip for every mark that carries data-tip, over it while the pointer or the focus is on
// it, kept inside the window. It hangs off the body, since the box of lines scrolls and would
// cut it. A screen reader has the same words as the mark's name.
var flowTipFor = null;

function flowTip() {
  return document.querySelector('div#flow-tip');
}

function flowTipOff() {
  var tip = flowTip();
  if (tip) tip.hidden = true;
  flowTipFor = null;
}

function flowTipOn(e) {
  var mark = e.target && e.target.closest ? e.target.closest('[data-tip]') : null;
  if (mark === flowTipFor) return;
  flowTipOff();
  if (!mark) return;
  var tip = flowTip();
  if (!tip) {
    tip = document.createElement('div');
    tip.setAttribute('id', 'flow-tip');
    tip.className = 'flow-tip';
    tip.setAttribute('aria-hidden', 'true');
    document.body.appendChild(tip);
  }
  flowTipFor = mark;
  tip.textContent = mark.getAttribute('data-tip');
  tip.hidden = false;
  if (mark.getBoundingClientRect) flowTipPlace(tip, mark.getBoundingClientRect());
}

function flowTipPlace(tip, at) {
  var room = document.documentElement.clientWidth - tip.offsetWidth - 8;
  tip.style.left = Math.max(8, Math.min(at.left + at.width / 2 - tip.offsetWidth / 2, room)) + 'px';
  tip.style.top = (at.top - tip.offsetHeight - 9 < 8 ? at.bottom + 9 : at.top - tip.offsetHeight - 9) + 'px';
}

// The tip stands in the window and its mark scrolls: it goes with the mark, and is hidden while
// the mark is out of the window or under what stands over the page.
function flowTipFollow() {
  var tip = flowTip();
  if (!tip || !flowTipFor) return;
  var at = flowTipFor.getBoundingClientRect();
  var top = document.elementFromPoint(at.left + at.width / 2, at.top + at.height / 2);
  tip.hidden = !flowTipFor.contains(top);
  if (!tip.hidden) flowTipPlace(tip, at);
}

(function () {
  var mount = flowMount();
  if (!mount) return;
  mount.querySelectorAll('div.flow-map').forEach(function (map) { watchFlowEdges(map); });
  mount.addEventListener('click', onFlowClick);
  mount.addEventListener('mouseover', flowTipOn);
  mount.addEventListener('mouseleave', flowTipOff);
  mount.addEventListener('focusin', flowTipOn);
  mount.addEventListener('focusout', flowTipOff);
  document.addEventListener('scroll', flowTipFollow, { capture: true, passive: true });
  document.addEventListener('keydown', function (e) { if (e.key === 'Escape') flowTipOff(); });
})();
`;
