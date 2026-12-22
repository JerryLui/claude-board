// The track bar's stops, drawn the same by every view: a mission's front page and Flow. makeTrackStops is self-contained ES5 so its
// source travels into a page script whole (`trackStopsScript`) and the server and the browser
// draw from one copy; its styles are the `.track-*` rules in src/styles.mjs. The bar's
// one pitch, a CELL-wide cell for each stop and GAP between, is defined here alone: the
// stylesheet writes it as `--track-cell` and `--track-gap`, and the Flow tab's arrows are
// drawn from it, so a step sits at the same offset in every bar. Flow's passes
// `fold` and lays its columns by `plan`: the done steps' stack, the stops, then the "+N".
// Flow's passes `tips` too: what a stop or a fold says goes in `data-tip`, which Flow shows on
// hover and on focus alike, in place of a `title`. A linked stop names its step in `data-stop`.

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
    flag: '<path d="M4 14V2.5M4 3h8l-2 2.8 2 2.8H4"/>',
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
  var HELD_BY = { you: 'you', agent: 'an agent', clock: 'the clock', other: 'other work' };
  var SAID = {
    done: 'done', you: 'waits on you', agent: 'on it now', preparing: 'an agent prepares it', queued: 'queued', idle: 'agent idle, nothing asked',
    nobody: 'no agent on it', held: 'waiting', clock: 'waiting', broken: 'broken link', 'to-come': 'later',
  };
  var CELL = 34;
  var GAP = 22;
  var MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
  var DATE_WAIT = /^date:(\d{4})-(\d{2})-(\d{2})$/;

  function esc(s) {
    return String(s == null ? '' : s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
  }

  // The day `at` (a time as Date takes it) falls on by this Mac's clock, "5 Sep", with its
  // year when that is not `nowMs`'s; '' for no time.
  function dayOf(at, nowMs) {
    var d = new Date(at || NaN);
    if (isNaN(d.getTime())) return '';
    var year = d.getFullYear();
    return d.getDate() + ' ' + MONTHS[d.getMonth()] + (year === new Date(isFinite(nowMs) ? nowMs : Date.now()).getFullYear() ? '' : ' ' + year);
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
      return { form: 'step', text: 'after ' + name, name: name, href: front(to.key) + '#step-' + encodeURIComponent(to.id) };
    }
    if (to) return { form: 'own', text: 'after step ' + to.n };
    var date = DATE_WAIT.exec(text);
    if (date) return { form: 'date', text: 'after ' + dayOf(new Date(Number(date[1]), Number(date[2]) - 1, Number(date[3])), nowMs) };
    return { form: 'text', text: text };
  }

  function capital(text) {
    return text.charAt(0).toUpperCase() + text.slice(1);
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

  // What a session whose turn is over still has running, `{ agents, commands }`.
  function runs(running) {
    var agents = running.agents;
    var commands = running.commands;
    if (!agents) return 'waits on ' + (commands === 1 ? 'a command' : commands + ' commands') + ' it started';
    return agents + (agents === 1 ? ' agent' : ' agents') + ' at work' + (commands ? ', ' + commands + (commands === 1 ? ' command' : ' commands') + ' running' : '');
  }

  function chipOf(step) {
    if (step.reads === 'preparing' && step.running) return [capital(runs(step.running)), 'agent'];
    if (step.reads === 'to-come') return LATER_CHIPS[step.holder] || LATER_CHIPS.other;
    return CHIPS[step.reads] || LATER_CHIPS.other;
  }

  function chipLabel(step) {
    return chipOf(step)[0];
  }

  // A step in words: its number, what it is, who holds it and how it stands.
  function stopName(step, count) {
    var on = step.reads === 'held' || step.reads === 'clock' ? wait(step) : null;
    return 'Step ' + step.n + ' of ' + count + ': ' + step.label + ', held by ' + (HELD_BY[step.holder] || HELD_BY.other) + ', '
      + (on ? on.text : step.reads === 'preparing' && step.running ? runs(step.running) : SAID[step.reads] || SAID['to-come']);
  }

  function said(text, tips) {
    return (tips ? ' data-tip="' : ' title="') + esc(text) + '"';
  }

  // Opening a mission: the round of it that waits on the PM, else its front page.
  function href(key) {
    return '/track/' + encodeURIComponent(key);
  }

  // A mission's front page itself, whatever waits. Each step is `#step-<id>` on it.
  function front(key) {
    return href(key) + '/front';
  }

  // The one mark of a go page (a flag) and of a landing (a merge), in every list and page.
  function pageMark(page) {
    return page === 'go' ? svg(MARK_GLYPHS.flag) : kindIcon('merge');
  }

  // A link to a mission's go page or its latest landing, `count` how many landings it has.
  // `words` says which it is and `about` whose; `tips` as a stop takes it.
  function pageLink(page, href, words, about, count, tips) {
    return '<a class="page-link" data-page="' + page + '" href="' + esc(href) + '" aria-label="' + esc(about ? words + ': ' + about : words) + '"' + said(words, tips) + '>'
      + pageMark(page) + (count ? '<b>' + esc(count) + '</b>' : '') + '</a>';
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
  function stop(step, count, current, link, tips) {
    var to = typeof link === 'string' ? { href: link } : link || { href: '' };
    var tag = to.href ? 'a' : 'span';
    return '<' + tag + ' class="track-stop ' + (READ_CLASS[step.reads] || READ_CLASS['to-come']) + ' ' + (HOLDER_CLASS[step.holder] || HOLDER_CLASS.other)
      + (current ? ' track-current' : '') + '"'
      + (to.href ? ' href="' + esc(to.href) + '"' + (to.blank ? ' target="_blank" rel="noopener noreferrer"' : '')
        + ' data-stop="' + esc(step.id) + '" aria-label="' + esc(stopName(step, count)) + '"' : '')
      + (count ? said(stopName(step, count), tips) : '') + '>' + readingIcon(step) + '</' + tag + '>';
  }

  function gap(done) {
    return '<i class="track-gap' + (done ? ' is-done' : '') + '"></i>';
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
  // any later step does.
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
    if (fold.open && done.length + rest.length <= free) {
      shownDone = done.length;
      shownRest = rest.length;
    } else if (fold.open) {
      shownDone = Math.min(done.length, Math.max(0, free - (rest.length ? 1 : 0)));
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

  function doneFold(steps, col, fold, tips) {
    var count = steps.filter(function (s) { return s.reads === 'done'; }).length;
    var say = (fold.open ? 'Fold the ' : 'Show the ') + doneWords(count);
    return stack('button', count, ' type="button" data-fold="' + esc(fold.key) + '" aria-expanded="' + (fold.open ? 'true' : 'false')
      + '" aria-label="' + esc(say) + '"' + said(say, tips) + ' data-holds="' + esc(holds(steps, col.holds)) + '"');
  }

  function later(steps, col, tips) {
    var names = col.holds.map(function (k) { return stopName(steps[k], steps.length); });
    var n = col.holds.length;
    return '<span class="track-later" role="img"' + (tips ? ' tabindex="0"' : '') + ' aria-label="' + esc(n + (n === 1 ? ' later step: ' : ' later steps: ') + names.join('; '))
      + '"' + said(names.join('\n'), tips) + ' data-holds="' + esc(holds(steps, col.holds)) + '">+' + n + '</span>';
  }

  function row(steps, stopHref, fold, tips) {
    var count = steps.length;
    var p = fold ? plan(steps, fold) : { cols: steps.map(function (s, i) { return { kind: 'step', at: i }; }), currentAt: currentOf(steps) };
    var isDone = function (col) { return col.kind === 'step' && steps[col.at].reads === 'done'; };
    var out = '';
    p.cols.forEach(function (col, k) {
      var before = p.cols[k - 1];
      if (k) out += gap(before.kind === 'done' || (isDone(before) && isDone(col)));
      if (col.kind === 'done') out += doneFold(steps, col, fold, tips);
      else if (col.kind === 'later') out += later(steps, col, tips);
      else out += stop(steps[col.at], count, col.at === p.currentAt, stopHref ? stopHref(steps[col.at]) : '', tips);
    });
    return out;
  }

  // `opts.stopHref` links each stop, else `opts.href` the whole bar; `opts.fold` as `plan` reads
  // it; `opts.tips` as the head of this file says.
  function bar(steps, opts) {
    var list = Array.isArray(steps) ? steps : [];
    var o = opts || {};
    var done = list.filter(function (s) { return s.reads === 'done'; }).length;
    var summary = done + ' of ' + list.length + ' steps done';
    var stops = '<span class="track-row">' + row(list, o.stopHref, o.fold, o.tips) + '</span>';
    if (o.stopHref) return '<div class="track-bar" role="group" aria-label="' + esc(summary) + '">' + stops + '</div>';
    return '<a class="track-bar" href="' + esc(o.href) + '" aria-label="' + esc(summary) + '">' + stops + '</a>';
  }

  return {
    bar: bar, plan: plan, currentOf: currentOf, line: line, wait: wait, dayOf: dayOf, chipLabel: chipLabel, runs: runs, capital: capital, esc: esc,
    kindIcon: kindIcon, readingIcon: readingIcon, markIcon: function (mark) { return svg(MARK_GLYPHS[mark]); }, doneStack: function (count) { return stack('span', count, ''); }, href: href, front: front, pageMark: pageMark, pageLink: pageLink, cell: CELL, gap: GAP,
    stop: function (step, count, current) { return stop(step, count, current, ''); },
  };
}

export const trackStopsScript = 'var trackStops = (' + makeTrackStops.toString() + ')();';

const kit = makeTrackStops();
export const pageMark = kit.pageMark;
export const dayOf = kit.dayOf;
export const trackHref = kit.href;
export const frontHref = kit.front;
export const pageLink = kit.pageLink;
export const TRACK_CELL = kit.cell;
export const TRACK_GAP = kit.gap;
