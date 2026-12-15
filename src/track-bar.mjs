// The track bar's stops, drawn the same by every view: the Missions card (folded), a round's
// page, the track page and the Flow tab (full). makeTrackStops is self-contained ES5 so its
// source travels into a page script whole (`trackStopsScript`) and the server and the browser
// draw from one copy; its styles are the `.track-*` rules in src/styles.mjs. The full form's
// one pitch, a CELL-wide cell for each stop and GAP between, is defined here alone: the
// stylesheet writes it as `--track-cell` and `--track-gap`, and the Flow tab's arrows are
// drawn from it, so a step sits at the same offset in every full bar. Flow's full bar passes
// `fold` and lays its columns by `plan`: the done steps' stack, the stops, then the "+N".
// A linked stop names its step in `data-stop`.

export function makeTrackStops() {
  var KIND_GLYPHS = {
    merge: '<circle cx="4" cy="3.5" r="1.7"/><circle cx="4" cy="12.5" r="1.7"/><circle cx="12" cy="9" r="1.7"/><path d="M4 5.2v5.6M4 6c0 3 3 3 6.3 3"/>',
    apply: '<path d="M2 5l6-3 6 3-6 3zM2 8l6 3 6-3M2 11l6 3 6-3"/>',
    deploy: '<path d="M8 10.5v-8M4.8 5.7L8 2.5l3.2 3.2M2.5 10v3.5h11V10"/>',
    script: '<path d="M2 3h12v10H2zM4.5 6.5l2 1.5-2 1.5M8.5 10h2.5"/>',
    click: '<circle cx="8" cy="5" r="2.5"/><path d="M3 14c0-3 2.2-4.5 5-4.5s5 1.5 5 4.5"/>',
    check: '<circle cx="8" cy="8" r="6"/><path d="M5.5 8.2l1.8 1.8 3.2-3.5"/>',
  };
  var MARK_GLYPHS = {
    tick: '<path d="M3.5 8.5l3 3 6-7"/>',
    you: KIND_GLYPHS.click,
    agent: '<rect x="3" y="5" width="10" height="8" rx="2"/><path d="M8 5V2.5M6 9v1M10 9v1"/>',
    clock: '<circle cx="8" cy="8" r="6"/><path d="M8 4.5V8l2.5 1.5"/>',
    link: '<path d="M6.5 9.5l3-3M7 5.2l1.3-1.3a2.4 2.4 0 013.4 3.4L10.4 8.6M9 10.8l-1.3 1.3a2.4 2.4 0 01-3.4-3.4L5.6 7.4"/>',
    unlink: '<path d="M7 5.2l1.3-1.3a2.4 2.4 0 013.4 3.4L10.4 8.6M9 10.8l-1.3 1.3a2.4 2.4 0 01-3.4-3.4L5.6 7.4M2.5 2.5l2 2M13.5 13.5l-2-2"/>',
    gone: '<rect x="3" y="5" width="10" height="8" rx="2"/><path d="M8 5V2.5M2 14L14 2"/>',
  };
  var READ_CLASS = {
    done: 'reads-done', you: 'reads-you', agent: 'reads-agent', preparing: 'reads-preparing', queued: 'reads-queued',
    idle: 'reads-idle', nobody: 'reads-nobody', held: 'reads-held', clock: 'reads-clock', broken: 'reads-broken', 'to-come': 'reads-to-come',
  };
  var HOLDER_CLASS = { you: 'holder-you', agent: 'holder-agent', clock: 'holder-clock', other: 'holder-other' };
  var READ_MARK = { done: 'tick', preparing: 'agent', queued: 'clock', idle: 'agent', nobody: 'gone', held: 'link', clock: 'clock', broken: 'unlink' };
  var CHIPS = {
    done: ['Done', 'tick'], you: ['Waits on you', 'you'], agent: ['Agent is on it', 'agent'], preparing: ['Agent preparing it', 'agent'],
    queued: ['Queued', 'clock'], idle: ['Agent idle, nothing asked', 'agent'], nobody: ['No agent on it', 'gone'],
    clock: ['On the clock', 'clock'], held: ['Other work', 'link'], broken: ['Broken link', 'unlink'],
  };
  var LATER_CHIPS = { you: ['You, later', 'you'], agent: ['Agent, later', 'agent'], clock: ['On the clock', 'clock'], other: ['Other work', 'link'] };
  var FOLDED_AFTER = 7;
  var CELL = 34;
  var GAP = 22;
  var MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
  var DATE_WAIT = /^date:(\d{4})-(\d{2})-(\d{2})$/;

  function esc(s) {
    return String(s == null ? '' : s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
  }

  function day(y, month, d, nowMs) {
    return d + ' ' + MONTHS[month] + (y === new Date(isFinite(nowMs) ? nowMs : Date.now()).getFullYear() ? '' : ' ' + y);
  }

  // What `step` of work `key` waits on, worded the same in every view: `{ form, text }`, a
  // wait on another work's step also its `name` and the `href` of that step; null when it
  // waits on nothing. The step's `link` is the server's reading of a `step:` wait.
  function wait(step, key, nowMs) {
    var text = typeof step.waitsOn === 'string' ? step.waitsOn : '';
    if (!text) return null;
    if (step.reads === 'broken') return { form: 'broken', text: 'broken link' };
    var to = step.link;
    if (to && to.key !== key) {
      var name = (to.title || to.key) + ', step ' + to.n;
      return { form: 'step', text: 'after ' + name, name: name, href: href(to.key) + '#step-' + encodeURIComponent(to.id) };
    }
    if (to) return { form: 'own', text: 'after step ' + to.n };
    var date = DATE_WAIT.exec(text);
    if (date) return { form: 'date', text: 'after ' + day(Number(date[1]), Number(date[2]) - 1, Number(date[3]), nowMs) };
    return { form: 'text', text: text };
  }

  function svg(glyph) {
    return '<svg class="track-ic" viewBox="0 0 16 16" aria-hidden="true">' + glyph + '</svg>';
  }

  function kindIcon(kind) {
    return svg(KIND_GLYPHS[kind] || KIND_GLYPHS.check);
  }

  function readingIcon(step) {
    var mark = READ_MARK[step.reads];
    return mark ? svg(MARK_GLYPHS[mark]) : kindIcon(step.kind);
  }

  function chipOf(step) {
    if (step.reads === 'to-come') return LATER_CHIPS[step.holder] || LATER_CHIPS.other;
    return CHIPS[step.reads] || LATER_CHIPS.other;
  }

  function chipLabel(step) {
    return chipOf(step)[0];
  }

  function chip(step) {
    var c = chipOf(step);
    return '<span class="track-chip ' + (READ_CLASS[step.reads] || READ_CLASS['to-come']) + ' ' + (HOLDER_CLASS[step.holder] || HOLDER_CLASS.other) + '">'
      + svg(MARK_GLYPHS[c[1]]) + esc(c[0]) + '</span>';
  }

  function stopName(step, count) {
    var said = chipLabel(step);
    var held = step.reads === 'held' ? wait(step) : null;
    return 'Step ' + step.n + ' of ' + count + ': ' + step.label + ', ' + said.charAt(0).toLowerCase() + said.slice(1) + (held ? ', ' + held.text : '');
  }

  function href(key) {
    return '/track/' + encodeURIComponent(key);
  }

  function reasonOf(current, key, nowMs) {
    if (current.reads === 'broken') return current.reason ? 'broken link, ' + current.reason : 'broken link';
    if (current.reason) return current.reason;
    var w = wait(current, key, nowMs);
    return w ? w.text : '';
  }

  // The one line of work `key`'s `track`: its current step's reason, else what it waits on.
  function line(track, key, nowMs) {
    if (!track.current) return '<span class="track-count">' + track.count + ' of ' + track.count + '</span> · all steps done';
    var reason = reasonOf(track.current, key, nowMs);
    return '<span class="track-count">' + track.current.n + ' of ' + track.count + '</span> · ' + esc(track.current.label)
      + (reason ? '<span class="track-reason">, ' + esc(reason) + '</span>' : '');
  }

  // `link` is the stop's href, or `{ href, blank }`, blank opening it in a new tab.
  function stop(step, count, current, index, link) {
    var to = typeof link === 'string' ? { href: link } : link || { href: '' };
    var tag = to.href ? 'a' : 'span';
    return '<' + tag + ' class="track-stop ' + (READ_CLASS[step.reads] || READ_CLASS['to-come']) + ' ' + (HOLDER_CLASS[step.holder] || HOLDER_CLASS.other)
      + (current ? ' track-current' : '') + '"' + (index ? ' data-i="' + index + '"' : '')
      + (to.href ? ' href="' + esc(to.href) + '"' + (to.blank ? ' target="_blank" rel="noopener noreferrer"' : '')
        + ' data-stop="' + esc(step.id) + '" aria-label="' + esc(stopName(step, count)) + '"' : '')
      + (count ? ' title="' + esc(stopName(step, count)) + '"' : '') + '>' + readingIcon(step) + '</' + tag + '>';
  }

  function gap(done, index) {
    return '<i class="track-gap' + (done ? ' is-done' : '') + '"' + (index ? ' data-i="' + index + '"' : '') + '></i>';
  }

  function stack(tag, count, attrs) {
    return '<' + tag + ' class="track-done"' + attrs + '>' + (count > 1 ? '<i></i><i></i>' : '') + '<b>' + count + '</b></' + tag + '>';
  }

  function doneWords(count) {
    return count + (count === 1 ? ' done step' : ' done steps');
  }

  function currentOf(steps) {
    for (var i = 0; i < steps.length; i++) if (steps[i].reads !== 'done') return i;
    return -1;
  }

  // Where each step of a line of at most `fold.max` columns sits: `cols`, each the done
  // steps' stack (`done`), one step (`step`, its index `at`) or the "+N" of later steps
  // (`later`), the two folds with the indexes they `hold`; and `colOf`, each step's column.
  // The current step and every step that waits on the PM show while they and the "+N" fit;
  // past that, the ones furthest from the current step fold with the later steps, so the
  // line never outgrows `fold.max`. The stack shows whenever a step is done and holds them
  // all until `fold.open`; then the done steps nearest the current one take the room before
  // any later step does, at most enough to keep the current step at column `fold.lead`.
  function plan(steps, fold) {
    var done = [];
    var must = [];
    var rest = [];
    var currentAt = currentOf(steps);
    for (var i = 0; i < steps.length; i++) {
      if (steps[i].reads === 'done') done.push(i);
      else if (i === currentAt || steps[i].reads === 'you') must.push(i);
      else rest.push(i);
    }
    var room = fold.max - (done.length ? 1 : 0);
    if (must.length + (rest.length ? 1 : 0) > room) {
      rest = rest.concat(must.splice(Math.max(1, room - 1))).sort(function (a, b) { return a - b; });
    }
    var free = room - must.length;
    var shownDone = 0;
    var shownRest = rest.length <= free ? rest.length : Math.max(0, free - 1);
    var lead = fold.lead === undefined ? done.length : Math.min(done.length, Math.max(0, fold.lead - 1));
    if (fold.open && lead + rest.length <= free) {
      shownDone = lead;
      shownRest = rest.length;
    } else if (fold.open) {
      shownDone = Math.min(lead, Math.max(0, free - (rest.length ? 1 : 0)));
      shownRest = Math.max(0, free - shownDone - 1);
    }
    var shown = {};
    done.slice(done.length - shownDone).concat(must, rest.slice(0, shownRest)).forEach(function (k) { shown[k] = true; });
    var cols = [];
    var colOf = [];
    var held = { done: [], later: [] };
    if (done.length) cols.push({ kind: 'done', holds: held.done });
    for (var s = 0; s < steps.length; s++) {
      if (shown[s]) {
        colOf[s] = cols.length;
        cols.push({ kind: 'step', at: s });
      } else held[steps[s].reads === 'done' ? 'done' : 'later'].push(s);
    }
    if (held.later.length) cols.push({ kind: 'later', holds: held.later });
    held.done.forEach(function (k) { colOf[k] = 0; });
    held.later.forEach(function (k) { colOf[k] = cols.length - 1; });
    return { cols: cols, colOf: colOf, currentAt: currentAt };
  }

  function holds(steps, list) {
    return list.map(function (k) { return steps[k].id; }).join(' ');
  }

  function doneFold(steps, col, fold) {
    var count = steps.filter(function (s) { return s.reads === 'done'; }).length;
    var say = (fold.open ? 'Fold the ' : 'Show the ') + doneWords(count);
    return stack('button', count, ' type="button" data-fold="' + esc(fold.key) + '" aria-expanded="' + (fold.open ? 'true' : 'false')
      + '" aria-label="' + esc(say) + '" title="' + esc(say) + '" data-holds="' + esc(holds(steps, col.holds)) + '"');
  }

  function later(steps, col) {
    var names = col.holds.map(function (k) { return stopName(steps[k], steps.length); });
    var n = col.holds.length;
    return '<span class="track-later" role="img" aria-label="' + esc(n + (n === 1 ? ' later step: ' : ' later steps: ') + names.join('; '))
      + '" title="' + esc(names.join('\n')) + '" data-holds="' + esc(holds(steps, col.holds)) + '">+' + n + '</span>';
  }

  function folded(steps) {
    var count = steps.length;
    var done = steps.filter(function (s) { return s.reads === 'done'; }).length;
    var open = steps.filter(function (s) { return s.reads !== 'done'; });
    var out = done ? stack('span', done, ' title="' + esc(doneWords(done)) + '"') : '';
    if (!open.length) return out;
    if (done) out += gap(true, 0);
    out += stop(open[0], count, true, 0);
    var after = open.slice(1, 1 + FOLDED_AFTER);
    var beyond = open.length - 1 - after.length;
    for (var i = 0; i < after.length; i++) out += gap(false, i + 1) + stop(after[i], count, false, i + 1);
    for (var cut = 0; cut < after.length; cut++) {
      out += '<span class="track-more" data-cut="' + cut + '">+' + (after.length - cut + beyond) + '</span>';
    }
    if (beyond) out += '<span class="track-more track-rest" data-cut="' + after.length + '">+' + beyond + '</span>';
    return out;
  }

  function full(steps, stopHref, fold) {
    var count = steps.length;
    var p = fold ? plan(steps, fold) : { cols: steps.map(function (s, i) { return { kind: 'step', at: i }; }), currentAt: currentOf(steps) };
    var isDone = function (col) { return col.kind === 'step' && steps[col.at].reads === 'done'; };
    var out = '';
    p.cols.forEach(function (col, k) {
      var before = p.cols[k - 1];
      if (k) out += gap(before.kind === 'done' || (isDone(before) && isDone(col)), 0);
      if (col.kind === 'done') out += doneFold(steps, col, fold);
      else if (col.kind === 'later') out += later(steps, col);
      else out += stop(steps[col.at], count, col.at === p.currentAt, 0, stopHref ? stopHref(steps[col.at]) : '');
    });
    return out;
  }

  function bar(steps, opts) {
    var list = Array.isArray(steps) ? steps : [];
    var o = opts || {};
    var form = o.form === 'full' ? 'full' : 'folded';
    var done = list.filter(function (s) { return s.reads === 'done'; }).length;
    var summary = done + ' of ' + list.length + ' steps done';
    var stopHref = form === 'full' && typeof o.stopHref === 'function' ? o.stopHref : null;
    var fold = form === 'full' && o.fold ? o.fold : null;
    var row = '<span class="track-row">' + (form === 'full' ? full(list, stopHref, fold) : folded(list)) + '</span>';
    if (stopHref) return '<div class="track-bar" data-form="full" role="group" aria-label="' + esc(summary) + '">' + row + '</div>';
    return '<a class="track-bar" data-form="' + form + '" href="' + esc(o.href) + '" aria-label="' + esc(summary) + '">' + row + '</a>';
  }

  return {
    bar: bar, plan: plan, currentOf: currentOf, line: line, wait: wait, day: day, chip: chip, chipLabel: chipLabel, esc: esc,
    kindIcon: kindIcon, readingIcon: readingIcon, doneStack: function (count) { return stack('span', count, ''); }, href: href, cell: CELL, gap: GAP,
    stop: function (step, count, current) { return stop(step, count, current, 0, ''); },
  };
}

export const trackStopsScript = 'var trackStops = (' + makeTrackStops.toString() + ')();';

const kit = makeTrackStops();
export const trackBar = kit.bar;
export const trackLine = kit.line;
export const holderChip = kit.chip;
export const trackHref = kit.href;
export const TRACK_CELL = kit.cell;
export const TRACK_GAP = kit.gap;
