// The track bar's stops, drawn the same by every view: the Missions card (folded), a round's
// page, the track page and the Flow tab (full). makeTrackStops is self-contained ES5 so its
// source travels into a page script whole (`trackStopsScript`) and the server and the browser
// draw from one copy; its styles are the `.track-*` rules in src/styles.mjs. The full form's
// one pitch, a CELL-wide cell for each stop and GAP between, is defined here alone: the
// stylesheet writes it as `--track-cell` and `--track-gap`, and the Flow tab's arrows are
// drawn from it, so a step sits at the same offset in every full bar.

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
  };
  var READ_CLASS = {
    done: 'reads-done', you: 'reads-you', agent: 'reads-agent', held: 'reads-held',
    clock: 'reads-clock', broken: 'reads-broken', 'to-come': 'reads-to-come',
  };
  var HOLDER_CLASS = { you: 'holder-you', agent: 'holder-agent', clock: 'holder-clock', other: 'holder-other' };
  var READ_MARK = { done: 'tick', held: 'link', clock: 'clock', broken: 'unlink' };
  var CHIPS = {
    done: ['Done', 'tick'], you: ['Waits on you', 'you'], agent: ['Agent is on it', 'agent'], clock: ['On the clock', 'clock'],
    held: ['Other work', 'link'], broken: ['Broken link', 'unlink'],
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

  function stop(step, count, current, index, link) {
    var tag = link ? 'a' : 'span';
    return '<' + tag + ' class="track-stop ' + (READ_CLASS[step.reads] || READ_CLASS['to-come']) + ' ' + (HOLDER_CLASS[step.holder] || HOLDER_CLASS.other)
      + (current ? ' track-current' : '') + '"' + (index ? ' data-i="' + index + '"' : '')
      + (link ? ' href="' + esc(link) + '" aria-label="' + esc(stopName(step, count)) + '"' : '')
      + (count ? ' title="' + esc(stopName(step, count)) + '"' : '') + '>' + readingIcon(step) + '</' + tag + '>';
  }

  function gap(done, index) {
    return '<i class="track-gap' + (done ? ' is-done' : '') + '"' + (index ? ' data-i="' + index + '"' : '') + '></i>';
  }

  function folded(steps) {
    var count = steps.length;
    var done = steps.filter(function (s) { return s.reads === 'done'; }).length;
    var open = steps.filter(function (s) { return s.reads !== 'done'; });
    var out = done ? '<span class="track-done">' + svg(MARK_GLYPHS.tick) + done + '</span>' : '';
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

  function full(steps, stopHref) {
    var count = steps.length;
    var currentAt = -1;
    for (var c = 0; c < steps.length && currentAt === -1; c++) if (steps[c].reads !== 'done') currentAt = c;
    var out = '';
    for (var i = 0; i < steps.length; i++) {
      if (i) out += gap(steps[i - 1].reads === 'done' && steps[i].reads === 'done', 0);
      out += stop(steps[i], count, i === currentAt, 0, stopHref ? stopHref(steps[i]) : '');
    }
    return out;
  }

  function bar(steps, opts) {
    var list = Array.isArray(steps) ? steps : [];
    var o = opts || {};
    var form = o.form === 'full' ? 'full' : 'folded';
    var done = list.filter(function (s) { return s.reads === 'done'; }).length;
    var summary = done + ' of ' + list.length + ' steps done';
    var stopHref = form === 'full' && typeof o.stopHref === 'function' ? o.stopHref : null;
    var row = '<span class="track-row">' + (form === 'full' ? full(list, stopHref) : folded(list)) + '</span>';
    if (stopHref) return '<div class="track-bar" data-form="full" role="group" aria-label="' + esc(summary) + '">' + row + '</div>';
    return '<a class="track-bar" data-form="' + form + '" href="' + esc(o.href) + '" aria-label="' + esc(summary) + '">' + row + '</a>';
  }

  return {
    bar: bar, line: line, wait: wait, day: day, chip: chip, chipLabel: chipLabel, esc: esc,
    kindIcon: kindIcon, readingIcon: readingIcon, href: href, cell: CELL, gap: GAP,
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
