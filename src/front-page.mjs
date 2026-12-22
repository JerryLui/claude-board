// A mission's front page (`GET /track/<key>/front`): what it is, what it waits on and what
// comes next, its steps or its phase, the graph of its go page, its latest landing, its open
// question and its pull requests, then what can be done to its session. `frontParts` draws it
// on the server alone, in parts, and frontPageScript swaps the parts that moved. `frontSession`
// draws what turns on a click made here (a stop on its way, an error), so it is self-contained
// ES5 that indexScript carries too, after src/mission-facts.mjs's kit and makeMissionActs.

import { createHash } from 'node:crypto';
import { attrValue, decodeEntities } from './anchor.mjs';
import { GRAPH_SPACING } from './kit.mjs';
import { MERMAID_ASSET } from './vendor/mermaid/index.mjs';
import { makeMissionActs } from './mission-acts.mjs';
import { hangsLeft, makeMissionFacts } from './mission-facts.mjs';
import { missionMarks } from './mission-marks.mjs';
import { HANG_OUTCOMES } from './missions.mjs';
import { makeOutline, OUTLINE_BESIDE_PX, OUTLINE_GROUPS_KEY, OUTLINE_KEY } from './outline.mjs';
import { frontHref, makeTrackStops } from './track-bar.mjs';

const trackStops = makeTrackStops();
const { esc } = trackStops;
const missionFacts = makeMissionFacts(HANG_OUTCOMES, esc);

const GRAPH_TAG = /<!--[\s\S]*?(?:-->|$)|<(script|style)(?![\w-])[\s\S]*?(?:<\/\1|$)|<(\/?[a-z][\w-]*)(?![\w-])((?:"[^"]*"|'[^']*'|[^><"'])*)>/gi;

/** The first graph drawn in an html stage: the source in its first `mermaid` element, named
 * by the figure round it as `missionPages` names one. */
function stageGraph(html) {
  if (typeof html !== 'string' || !/\bmermaid\b/.test(html)) return null;
  let label = null;
  for (const m of html.matchAll(GRAPH_TAG)) {
    const [whole, , tag, attrs] = m;
    if (!tag) continue;
    const name = tag.toLowerCase();
    if (name === 'figure') label = attrValue(attrs, 'aria-label')?.trim() || null;
    else if (name === '/figure') label = null;
    else if (/(?:^|\s)mermaid(?:\s|$)/.test(attrValue(attrs, 'class') || '')) {
      const from = m.index + whole.length;
      const to = html.toLowerCase().indexOf(`</${name}`, from);
      const source = decodeEntities(html.slice(from, to === -1 ? undefined : to)).trim();
      if (source) return { name: label && label.split(/\.(?:\s|$)/)[0], source };
    }
  }
  return null;
}

function blockGraph(b, name = null) {
  if (!b) return null;
  if (b.kind === 'mermaid') return b.text?.trim() ? { name: b.title || name, source: b.text.trim() } : null;
  if (b.kind === 'html') return stageGraph(b.html);
  const inside = b.kind === 'question' ? [...(b.context || []).map(c => [c]), ...(b.options || []).map(o => [o?.block, o?.label]), [b.today, 'Today']]
    : b.kind === 'compare' ? [b.left, b.right].map(side => [side?.block, side?.label]) : [];
  for (const [block, label] of inside) {
    const graph = blockGraph(block, label);
    if (graph) return graph;
  }
  return null;
}

/** The first graph of round `n` among a board's `blocks`, `{ name, source }`, its `name` null
 * where nobody named it; null for a round that draws none. */
export function roundGraph(blocks, n) {
  for (const b of Array.isArray(blocks) ? blocks : []) {
    if (b?.round !== n) continue;
    const graph = blockGraph(b);
    if (graph) return graph;
  }
  return null;
}

const STATES = {
  'needs-you': 'Waits on you', working: 'Agent is on it', waiting: 'Waiting', queued: 'Queued', parked: 'Parked', stalled: 'Stalled', released: 'Finished',
};
const PR_WORDS = {
  green: 'Checks green', red: 'Checks red', open: 'Checks not done', draft: 'Draft', merged: 'Merged', closed: 'Closed without a merge', checking: 'Checks not read yet',
};
const KINDS = { merge: 'Merge', apply: 'Apply', deploy: 'Deploy', script: 'Script', click: 'Click', check: 'Check' };
const ORDINALS = ['', '', 'second', 'third', 'fourth', 'fifth'];

const icon = paths => `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.3" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${paths}</svg>`;
const QUESTION = icon('<path d="M9 9a3 3 0 1 1 4.6 2.5c-1 .7-1.6 1.2-1.6 2.5M12 17.6v.1"/>');
const CHEVRON = icon('<path d="M9.5 6l6 6-6 6"/>');

function dayOf(iso, nowMs) {
  const at = new Date(iso);
  return iso && !Number.isNaN(at.getTime()) ? trackStops.day(at.getFullYear(), at.getMonth(), at.getDate(), nowMs) : '';
}

function headPart({ view }) {
  // What its session left running, unless the step it prepares says it.
  const runs = view.running && !view.track?.current?.running ? trackStops.runs(view.running) : null;
  const state = view.retired ? 'Retired' : STATES[view.view] || '';
  const title = view.title || view.key;
  const about = [title === view.key ? null : view.key, view.handStarted ? 'started by hand' : view.phase, runs].filter(Boolean);
  return `<h2 class="front-title">${esc(title)}</h2>`
    + `<p class="front-ident"><span class="front-state" data-state="${esc(view.view)}">${esc(state)}</span>${about.map(a => `<span>${esc(a)}</span>`).join('')}</p>`
    + (view.summary ? `<p class="front-lead">${esc(view.summary)}</p>` : '');
}

/** What only the PM can put right about its session: `/mission` typed again in its tab, and a
 * call an agent hung on and left. */
function alertsPart({ view, nowMs }) {
  const lines = [];
  if (view.rejoin) lines.push(['rejoin', missionFacts.rejoinLine(view.rejoin, nowMs), `Since ${view.rejoin.since}`]);
  for (const h of hangsLeft(view)) lines.push(['hang', missionFacts.hangLine(h, nowMs), `Hung at ${h.at}`]);
  return lines.length
    ? `<ul class="front-alerts">${lines.map(([kind, text, title]) => `<li data-alert="${kind}" title="${esc(title)}">${esc(text)}</li>`).join('')}</ul>` : '';
}

function nowPart({ view }) {
  const facts = [['waiting', 'Waits on', view.waitingOn], ['next', view.state === 'parked' ? 'Resume' : 'Next', view.next]].filter(([, , text]) => text);
  return facts.length
    ? `<dl class="front-now">${facts.map(([name, label, text]) => `<div data-fact="${name}"><dt>${label}</dt><dd>${esc(text)}</dd></div>`).join('')}</dl>` : '';
}

function stepWait(step, key, nowMs) {
  const w = trackStops.wait(step, key, nowMs);
  if (!w) return '';
  if (w.form === 'broken') return `<span class="front-step-wait is-broken">${esc(`${w.text}: ${step.waitsOn}`)}</span>`;
  const label = step.link ? `: ${step.link.label}` : '';
  return `<span class="front-step-wait">${w.href ? `after <a href="${esc(w.href)}">${esc(w.name + label)}</a>` : esc(w.text + label)}</span>`;
}

/** The pages outside the board where the PM does `step`; its round is the open question's. */
function stepOpens(step) {
  return (step.opens || []).filter(o => o.kind === 'link' && /^https:\/\//.test(o.href))
    .map(o => `<a class="front-step-open" href="${esc(o.href)}" target="_blank" rel="noopener noreferrer">Open ${esc(o.label === 'Link' ? o.host : o.label)}</a>`).join('');
}

/** Every step in order, each `li#step-<id>`, the address another mission's wait links to. */
function stepsPart({ view, pages, nowMs }) {
  const steps = Array.isArray(view.steps) ? view.steps : [];
  if (!view.track || !steps.length) return phasePart(view, pages);
  const currentId = view.track.current?.id;
  const row = step => {
    const done = step.reads === 'done';
    const current = step.id === currentId;
    const said = done ? ['Done', dayOf(step.doneAt, nowMs)].filter(Boolean).join(' ') : trackStops.chipLabel(step);
    return `<li id="step-${esc(step.id)}" data-reads="${esc(step.reads)}"${current ? ' aria-current="step"' : ''}>`
      + `${trackStops.stop(step, steps.length, current)}<div class="front-step-what"><small>${esc(said)}</small><b>${esc(step.label)}</b>`
      + (step.reason ? `<span class="front-step-reason">${esc(step.reason)}</span>` : '')
      + (done ? '' : stepWait(step, view.key, nowMs)) + stepOpens(step)
      + `${step.pr ? missionFacts.stepPrChip(step.pr, view.prs) : ''}<span class="front-said">${KINDS[step.kind] || KINDS.check}</span></div></li>`;
  };
  return `<h3 class="front-hd">Steps <small>${view.track.done} of ${view.track.count} done</small></h3><ol class="front-steps">${steps.map(row).join('')}</ol>`;
}

function phasePart(view, pages) {
  const said = { done: 'Done', lit: 'Now', 'to-come': 'To come' };
  const marks = missionMarks(view, pages).map(({ name, state }) => ({ name, state: view.view === 'released' ? 'done' : state }));
  return `<h3 class="front-hd">Phase</h3><ol class="front-phase">${marks.map(({ name, state }) =>
    `<li data-mark="${state}"${state === 'lit' ? ' aria-current="step"' : ''}><i aria-hidden="true"></i><b>${name}</b><small>${said[state]}</small></li>`).join('')}</ol>`;
}

function planPart({ view, pages, graph, nowMs }) {
  if (!pages.go || !graph) return '';
  const from = [graph.name, `from the go page, ${dayOf(pages.go.postedAt, nowMs)}`].filter(Boolean).join(', ');
  return `<section class="front-plan"><div class="front-plan-head"><div><h3>${view.view === 'released' ? 'What we built' : 'What we’re building'}</h3><p>${esc(from.charAt(0).toUpperCase() + from.slice(1))}</p></div>`
    + `<a class="front-open" href="${esc(pages.go.href)}">${trackStops.pageMark('go')}Open the go page</a></div>`
    + `<div class="front-graph" role="img" aria-label="${esc(graph.name || 'The first graph of the go page')}"><pre>${esc(graph.source)}</pre></div></section>`;
}

function landingName({ landings }) {
  const last = landings.at(-1);
  const which = last.landing > 1 ? `Landing ${last.landing}` : 'Landing';
  return last.brief > 1 ? `${which}, ${ORDINALS[last.brief] ? `${ORDINALS[last.brief]} brief` : `brief ${last.brief}`}` : which;
}

/** Links to the pages a mission is read by: its go page where no graph of it is drawn, its
 * latest landing, and the question open on the PM, the one waiting longest named. */
function cardsPart({ view, pages, graph, nowMs }) {
  const card = (kind, href, name, about) => `<a class="front-card" data-card="${kind}" href="${esc(href)}"><span class="front-card-icon">${kind === 'question' ? QUESTION : trackStops.pageMark(kind)}</span>`
    + `<span><b>${esc(name)}</b><small>${esc(about)}</small></span>${CHEVRON}</a>`;
  const stands = r => (r.waiting ? 'Waits on your answer' : r.sentAt ? `Answered ${dayOf(r.sentAt, nowMs)}` : `Posted ${dayOf(r.postedAt, nowMs)}`);
  const cards = [];
  if (pages.go && !graph) cards.push(card('go', pages.go.href, 'Go page', stands(pages.go)));
  const landing = pages.landings.at(-1);
  if (landing) cards.push(card('landing', landing.href, landingName(pages), stands(landing)));
  const open = view.retired || view.view === 'released' ? [] : pages.rounds.filter(r => r.waiting);
  if (open.length) {
    const [{ board, n, title }] = open;
    cards.push(card('question', missionFacts.askHref({ actions: view.actions, waiting: { board, round: n } }),
      open.length === 1 ? 'Open question' : `${open.length} open questions`, title || `Round ${n}`));
  }
  return cards.length ? `<div class="front-cards">${cards.join('')}</div>` : '';
}

function prsPart({ view }) {
  if (!view.prs?.length) return '';
  return `<h3 class="front-hd">Pull requests</h3><ul class="front-prs">${view.prs.map(pr =>
    `<li data-state="${esc(pr.state)}">${missionFacts.prChip(pr)}<span>${PR_WORDS[pr.state] || esc(pr.state)}</span></li>`).join('')}</ul>`;
}

const PARTS = [['head', headPart], ['alerts', alertsPart], ['now', nowPart], ['steps', stepsPart], ['plan', planPart], ['cards', cardsPart], ['prs', prsPart]];

/** The page of mission `view` (with its `steps`), its `pages` and the first `graph` of its go
 * page or null, in order: `[{ name, print, html }]`, `html` empty for a part with nothing to
 * say and `print` told apart by its text. Ages are read against `now`. */
export function frontParts({ view, pages, graph = null, now = Date.now() }) {
  return PARTS.map(([name, draw]) => {
    const html = draw({ view, pages, graph, nowMs: now });
    return { name, print: createHash('sha256').update(html).digest('hex').slice(0, 12), html };
  });
}

/** What frontSession and makeMissionActs read of `view`, all the page script is given of it. */
export function sessionOf(view) {
  return {
    key: view.key, live: view.live, gone: view.gone, handStarted: view.handStarted === true,
    orders: (view.orders || []).map(({ kind, relayedAt, ackedAt }) => ({ kind, relayedAt, ackedAt })),
  };
}

/** What the page says and offers about the mission's session `m` (`sessionOf`), `ui` being
 * what its reader did here: `{ confirming, sending, error, stopSent }`. */
export function frontSession(m, ui, nowMs, facts, esc) {
  var out = '';
  var orders = facts.orderLines(m.orders, m.live, ui.stopSent);
  var off = ui.sending ? ' disabled' : '';
  if (m.gone) {
    out += '<div class="front-act"><p>' + esc(facts.goneLine(m.gone, nowMs)) + '</p>'
      + '<button type="button" class="front-btn" data-act="recheck"' + off + '>Check again</button></div>';
  }
  orders.lines.forEach(function (line) { out += '<p class="front-order" role="status">' + esc(line) + '</p>'; });
  if (m.live && !m.handStarted && !orders.stopPending) {
    out += '<div class="front-act">' + (ui.confirming
      ? '<p>Stop this session? It finishes its step, writes its Handoff and ends.</p>'
        + '<button type="button" class="front-btn is-danger" data-act="stop"' + off + '>Stop it</button>'
        + '<button type="button" class="front-btn" data-act="keep">Keep it working</button>'
      : '<button type="button" class="front-btn" data-act="ask-stop"' + off + '>Stop the session</button>') + '</div>';
  }
  if (ui.error) out += '<p class="mission-error" role="alert">' + esc(ui.error) + '</p>';
  return out;
}

const canComment = m => m.live && !m.handStarted;

/** `section#front-page` as served. The comment box stands outside what the script redraws, so
 * nothing typed in it is lost to a repaint. */
export function frontPageBody({ view, pages, graph = null, now = Date.now() }) {
  const session = sessionOf(view);
  const acts = frontSession(session, {}, now, missionFacts, esc);
  return `<section class="front-page" id="front-page" aria-label="Front page" data-url="${esc(frontHref(view.key))}" data-session="${esc(JSON.stringify(session))}">
${frontParts({ view, pages, graph, now }).map(p => `<div class="front-part" data-front="${p.name}" data-print="${p.print}">${p.html}</div>`).join('')}
<section class="front-session" aria-label="Its session"${acts || canComment(session) ? '' : ' hidden'}><h3 class="front-hd">Its session</h3>
<div class="front-acts">${acts}</div>
<form class="front-comment"${canComment(session) ? '' : ' hidden'}><label for="front-comment-text">A comment to its session</label>
<textarea id="front-comment-text" rows="3"></textarea><button type="submit" class="front-btn is-primary">Send to session</button></form></section>
</section>`;
}

/** Draws the graph's source in its place with the board's engine, over again as the room for
 * it moves: as its agent wrote it, laid out closer (`spacing`, src/kit.mjs's GRAPH_SPACING)
 * where that has no room at full size, turned to run downwards where that leaves it unreadably
 * small, and scrolled where that does not help. A graph that cannot be drawn stays as its
 * source. Runs in the page. */
function makeFrontGraph(asset, spacing) {
  // 12px, the page kit's smallest, of the engine's 16.
  var LEAST = 0.75;
  var FLOW = /^([ \t]*(?:flowchart|graph))(?:-elk)?(?:[ \t]+(?:LR|RL|TB|TD|BT))?(?=[ \t]*(?:;|$))/m;
  var loading = null;
  var seq = 0;
  var pass = 0;
  var drawn = null;

  function engine() {
    if (window.mermaid) return Promise.resolve(window.mermaid);
    loading = loading || new Promise(function (resolve, reject) {
      var s = document.createElement('script');
      s.src = '/b/' + asset;
      s.onload = function () { resolve(window.mermaid); };
      s.onerror = reject;
      document.head.appendChild(s);
    });
    return loading;
  }

  function config(box, space) {
    var css = window.getComputedStyle(box);
    var v = function (name) { return css.getPropertyValue(name).trim(); };
    var ink = v('--ink'), node = v('--node'), line = v('--node-line'), ground = v('--bg');
    return {
      startOnLoad: false, suppressErrorRendering: true, theme: 'base', flowchart: space,
      themeVariables: {
        fontFamily: 'Inter, system-ui, sans-serif', fontSize: '16px', background: ground, primaryColor: node, primaryTextColor: ink, primaryBorderColor: node,
        lineColor: line, textColor: ink, secondaryColor: node, secondaryTextColor: ink, tertiaryColor: ground, tertiaryTextColor: ink, tertiaryBorderColor: line,
        mainBkg: node, nodeBorder: node, nodeTextColor: ink, titleColor: ink, edgeLabelBackground: ground, clusterBkg: ground, clusterBorder: line,
        noteBkgColor: node, noteTextColor: ink, noteBorderColor: line, actorBkg: node, actorBorder: node, actorTextColor: ink, actorLineColor: line,
        signalColor: line, signalTextColor: ink, labelBoxBkgColor: node, labelBoxBorderColor: line, labelTextColor: ink, loopTextColor: ink,
        attributeBackgroundColorOdd: ground, attributeBackgroundColorEven: node, rowOdd: ground, rowEven: node,
      },
    };
  }

  function place(box, svg, whole) {
    var held = box.querySelector('div') || box.appendChild(document.createElement('div'));
    held.innerHTML = svg;
    box.setAttribute('data-drawn', '');
    var el = held.querySelector('svg');
    var width = el.viewBox.baseVal.width;
    var scale = Math.min(1, box.clientWidth / width);
    el.style.maxWidth = 'none';
    el.style.width = Math.max(scale, LEAST) * width + 'px';
    if (scale < LEAST) box.setAttribute('tabindex', '0'); else box.removeAttribute('tabindex');
    return scale >= (whole ? 1 : LEAST);
  }

  function draw(box) {
    var pre = box && box.querySelector('pre');
    if (!pre) return Promise.resolve();
    var mine = ++pass;
    var source = pre.textContent;
    if (!drawn || drawn.box !== box) drawn = { box: box, svgs: {} };
    var ways = [{ name: 'asked', source: source, space: spacing.roomy }];
    if (FLOW.test(source)) {
      ways[0].whole = true;
      ways.push({ name: 'closer', source: source, space: spacing.tight }, { name: 'down', source: source.replace(FLOW, '$1 TB'), space: spacing.roomy });
    }
    function render(way) {
      if (drawn.svgs[way.name]) return Promise.resolve(drawn.svgs[way.name]);
      var mineToo = drawn;
      return engine().then(function (m) {
        m.initialize(config(box, way.space));
        return m.render('front-graph-' + (++seq), way.source);
      }).then(function (out) { return (mineToo.svgs[way.name] = out.svg); });
    }
    function next(i) {
      return render(ways[i]).then(function (svg) {
        return mine !== pass || place(box, svg, ways[i].whole) || i === ways.length - 1 ? null : next(i + 1);
      });
    }
    return next(0).catch(function () {});
  }

  return draw;
}

// The front page's client, spliced into indexScript: each wake (patchMissionViews) reads this
// page's own address again and swaps the parts whose print moved, so a graph is drawn once and
// a link keeps its focus.
export const frontPageScript = `
${makeMissionActs.toString()}
${frontSession.toString()}
${makeFrontGraph.toString()}
var frontView = null;
var frontConfirming = false;
var frontReading = null;
var frontAgain = false;
var frontActs = makeMissionActs(postMissionJson, readFront, paintFrontSession);
var drawFrontGraph = makeFrontGraph(${JSON.stringify(MERMAID_ASSET)}, ${JSON.stringify(GRAPH_SPACING)});

var makeOutline = ${makeOutline.toString()};
var frontOutline = frontMount() ? makeOutline({
  keys: { slim: ${JSON.stringify(OUTLINE_KEY)}, groups: ${JSON.stringify(OUTLINE_GROUPS_KEY)} }, beside: ${OUTLINE_BESIDE_PX}, kept: true, url: null, board: null, go: null,
  spots: function () { return []; }, clear: function () { return 0; }, scrollTo: function () {}, resized: function () {},
}) : null;
if (frontOutline) frontOutline.show(null);

function frontMount() {
  return document.querySelector('section#front-page');
}

function graphFront() {
  return drawFrontGraph(frontMount().querySelector('div.front-graph'));
}

function readFront() {
  if (frontReading) { frontAgain = true; return frontReading; }
  frontReading = fetch(frontMount().getAttribute('data-url') + '?parts', { credentials: 'same-origin' })
    .then(function (r) {
      if (!r.ok) throw new Error('front page fetch failed: ' + r.status);
      return r.json();
    })
    .then(paintFront)
    .catch(function () {})
    .then(function () {
      frontReading = null;
      if (!frontAgain) return null;
      frontAgain = false;
      return readFront();
    });
  return frontReading;
}

function paintFront(data) {
  data.parts.forEach(function (p) {
    var node = frontMount().querySelector('div[data-front="' + p.name + '"]');
    if (!node || node.getAttribute('data-print') === p.print) return;
    var held = document.activeElement;
    var href = held && held.closest && held.closest('div[data-front="' + p.name + '"]') ? held.getAttribute('href') : null;
    node.innerHTML = p.html;
    node.setAttribute('data-print', p.print);
    var heir = href && Array.prototype.filter.call(node.querySelectorAll('a[href]'), function (a) { return a.getAttribute('href') === href; })[0];
    if (heir) heir.focus({ preventScroll: true });
    if (p.name === 'plan') graphFront();
  });
  frontOutline.take(data.outline);
  frontView = data.session;
  frontActs.settle([frontView]);
  paintFrontSession();
}

function paintFrontSession() {
  var key = frontView.key;
  var box = frontMount().querySelector('section.front-session');
  var acts = box.querySelector('div.front-acts');
  var form = box.querySelector('form.front-comment');
  var html = frontSession(frontView, { confirming: frontConfirming, sending: frontActs.sending[key], error: frontActs.errors[key], stopSent: frontActs.stopSent[key] },
    Date.now(), missionFacts, trackStops.esc);
  var takes = frontView.live && !frontView.handStarted;
  if (html !== acts.getAttribute('data-html')) {
    var held = document.activeElement;
    var act = held && held.getAttribute && held.closest('div.front-acts') ? held.getAttribute('data-act') : null;
    acts.innerHTML = html;
    acts.setAttribute('data-html', html);
    var heir = act && (acts.querySelector('button[data-act="' + act + '"]') || acts.querySelector('button'));
    if (heir) heir.focus({ preventScroll: true });
  }
  form.querySelector('button').disabled = !!frontActs.sending[key];
  if (takes) form.removeAttribute('hidden'); else form.setAttribute('hidden', '');
  if (html || takes) box.removeAttribute('hidden'); else box.setAttribute('hidden', '');
}

function onFrontAct(e) {
  var button = e.target && e.target.closest ? e.target.closest('button[data-act]') : null;
  if (!button || button.disabled) return;
  var act = button.getAttribute('data-act');
  frontConfirming = act === 'ask-stop';
  if (act === 'stop') frontActs.stop(frontView.key);
  else if (act === 'recheck') frontActs.recheck(frontView.key);
  else paintFrontSession();
}

function onFrontComment(e) {
  e.preventDefault();
  var box = frontMount().querySelector('textarea');
  var sent = box.value;
  frontActs.comment(frontView.key, sent).then(function (ok) { if (ok && box.value === sent) box.value = ''; });
}

(function () {
  var mount = frontMount();
  if (!mount) return;
  frontView = JSON.parse(mount.getAttribute('data-session'));
  mount.querySelector('div.front-acts').addEventListener('click', onFrontAct);
  mount.querySelector('form.front-comment').addEventListener('submit', onFrontComment);
  graphFront();
  var queued = false;
  window.addEventListener('resize', function () {
    if (queued) return;
    queued = true;
    requestAnimationFrame(function () { queued = false; graphFront(); });
  });
})();
`;
