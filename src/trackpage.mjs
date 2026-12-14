// A work's track page (`GET /track/<key>`): its head, the full track bar, every step as a row
// of one ordered timeline, then the fields that left its Missions card. trackPageParts is
// self-contained ES5 over the kits `trackStops` (src/track-bar.mjs) and `missionFacts`
// (src/mission-facts.mjs), so the server draws the first paint and indexScript, which carries
// its source after theirs, redraws from `GET /api/missions?steps=1`.

import { makeTrackStops } from './track-bar.mjs';
import { makeMissionFacts } from './mission-facts.mjs';
import { HANG_OUTCOMES } from './missions.mjs';

const trackStops = makeTrackStops();
const missionFacts = makeMissionFacts(HANG_OUTCOMES, trackStops.esc);

/** The mount's contents for work `view` (a view with `steps`, each wait on a step carrying
 * its `link`), dates read against `overview.now`. */
export function trackPageParts(view, overview) {
  var KINDS = { merge: 'Merge', apply: 'Apply', deploy: 'Deploy', script: 'Script', click: 'Click', check: 'Check' };
  var esc = trackStops.esc;
  var data = overview || {};
  var nowMs = Date.parse(data.now);
  if (!isFinite(nowMs)) nowMs = Date.now();
  var m = view || {};
  var steps = Array.isArray(m.steps) ? m.steps : [];
  var prs = Array.isArray(m.prs) ? m.prs : [];
  var tracked = !!m.track && steps.length > 0;
  var currentId = tracked && m.track.current ? m.track.current.id : null;

  function plural(n, one, many) {
    return n + ' ' + (n === 1 ? one : many);
  }

  function countsLine() {
    var by = { you: 0, held: 0, clock: 0, broken: 0, done: 0 };
    steps.forEach(function (s) { if (by[s.reads] !== undefined) by[s.reads] += 1; });
    var out = ['<b>' + by.done + ' of ' + steps.length + ' done</b>'];
    if (by.you) out.push(plural(by.you, 'waits', 'wait') + ' on you');
    if (by.held) out.push(by.held + ' on other work');
    if (by.clock) out.push(by.clock + ' on the clock');
    if (by.broken) out.push(plural(by.broken, 'broken link', 'broken links'));
    return out.join(' · ');
  }

  function waitLine(step) {
    var w = trackStops.wait(step, m.key, nowMs);
    if (!w) return '';
    if (w.form === 'broken') {
      return '<p class="track-step-wait mission-error">' + trackStops.readingIcon({ reads: 'broken' }) + esc(w.text + ': ' + step.waitsOn) + '</p>';
    }
    var label = step.link ? ': ' + step.link.label : '';
    return '<p class="track-step-wait">'
      + (w.href ? 'after <a class="track-step-link" href="' + esc(w.href) + '">' + esc(w.name + label) + '</a>' : esc(w.text + label)) + '</p>';
  }

  function doneDate(step) {
    var at = new Date(step.doneAt);
    if (step.reads !== 'done' || !step.doneAt || isNaN(at.getTime())) return '';
    return '<time class="track-step-date" datetime="' + esc(step.doneAt) + '" title="' + esc('Done ' + step.doneAt) + '">'
      + trackStops.day(at.getFullYear(), at.getMonth(), at.getDate(), nowMs) + '</time>';
  }

  function row(step) {
    var current = step.id === currentId;
    var done = step.reads === 'done';
    var marked = trackStops.readingIcon(step) !== trackStops.kindIcon(step.kind);
    var kind = KINDS[step.kind] || KINDS.check;
    var what = (current ? '<span class="track-here">You are here</span>' : '')
      + '<span class="track-step-line">'
      + (marked ? '<span class="track-step-kind" role="img" aria-label="' + kind + '" title="' + kind + '">' + trackStops.kindIcon(step.kind) + '</span>' : '')
      + '<span class="track-step-text"><b class="track-step-label">' + esc(step.label) + '</b>'
      + (step.reason ? '<span class="track-reason"> · ' + esc(step.reason) + '</span>' : '') + '</span></span>'
      + waitLine(step);
    var side = (step.pr ? missionFacts.stepPrChip(step.pr, prs) : '') + (done ? doneDate(step) : trackStops.chip(step));
    return '<li class="track-step' + (done ? ' is-done' : '') + (current ? ' is-current' : '') + '" id="step-' + esc(step.id) + '"'
      + (current ? ' aria-current="step"' : '') + ' data-reads="' + esc(step.reads) + '">'
      + '<span class="track-step-n">' + step.n + '</span>'
      + trackStops.stop(step, steps.length, current)
      + '<div class="track-step-what">' + what + '</div>'
      + '<div class="track-step-side">' + side + '</div></li>';
  }

  function fact(name, label, body) {
    return '<div class="track-fact" data-fact="' + name + '"><dt>' + label + '</dt><dd>' + body + '</dd></div>';
  }

  function facts() {
    var out = '';
    if (m.summary) out += fact('summary', 'Summary', esc(m.summary));
    if (m.waitingOn) out += fact('waiting', 'Waiting on', esc(m.waitingOn));
    if (m.next) out += fact('next', m.state === 'parked' ? 'Resume' : 'Next', esc(m.next));
    if (prs.length) out += fact('prs', 'PRs', '<span class="track-fact-prs">' + prs.map(missionFacts.prChip).join('') + '</span>');
    var hangs = (Array.isArray(m.hangs) ? m.hangs : []).slice().sort(function (a, b) { return String(b.at).localeCompare(String(a.at)); });
    if (hangs.length) {
      out += fact('hangs', 'Hung calls', '<ul class="track-hangs">' + hangs.map(function (h) {
        return '<li title="' + esc('Hung at ' + h.at) + '">' + esc(missionFacts.hangLine(h, nowMs)) + '</li>';
      }).join('') + '</ul>');
    }
    return out ? '<dl class="track-facts">' + out + '</dl>' : '';
  }

  var head = '<header class="track-head"><h2 class="track-title">' + esc(m.title || m.key) + '</h2>'
    + '<p class="track-ident">' + esc(m.key) + ' · ' + esc(m.phase) + '</p>'
    + '<p class="track-counts">' + (tracked ? countsLine() : 'No track') + '</p></header>';
  if (!tracked) return head + facts();
  return head + trackStops.bar(steps, { form: 'full', stopHref: function (s) { return '#step-' + s.id; } })
    + '<ol class="track-steps">' + steps.map(row).join('') + '</ol>' + facts();
}

// The track page's client, spliced into indexScript after trackPageParts' source: redraws this
// work from each read of the missions (src/indexpage.mjs's patchMissionViews). A work off that
// list keeps the page last drawn.
export const trackPageScript = `
var trackPageHtml = null;

function trackPageMount() {
  return document.querySelector('section#track-page');
}

function paintTrackPage(mount, data) {
  var key = mount.getAttribute('data-key');
  var view = data.missions.filter(function (w) { return w.key === key; })[0];
  if (!view) return;
  var html = trackPageParts(view, data);
  if (html === trackPageHtml) return;
  trackPageHtml = html;
  mount.innerHTML = html;
}
`;
