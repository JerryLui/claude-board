// Flow, the board's home page (src/flow.mjs): On you, the lines, the folds, the four marks of
// a mission with no steps (src/mission-marks.mjs), the arrows between missions and the legend.
//
// Two layers. What is on Flow, and that nothing is left out, is read off the page a real
// daemon serves over a store seeded through its own routes, and off that page after the REAL
// indexScript repainted it. The grid's arithmetic (columns, folds, arrows) is read off
// `flowParts` drawn straight from views written here. Layout, the tip's place and a real press
// are test/browser-check-missions.mjs's, in a real Chrome; test/check-missions-view.mjs holds
// Flow's repaints and Done.

import assert from 'node:assert/strict';
import { mkdirSync, rmSync } from 'node:fs';
import path from 'node:path';
import { SECRET_HEADER } from '../src/secret.mjs';
import { startServer } from '../src/server.mjs';
import { readBoard, readMission, writeBoard, writeMission } from '../src/store.mjs';
import { flowParts } from '../src/flow.mjs';
import { missionMarks } from '../src/mission-marks.mjs';
import { PHASES, STORED_STATES } from '../src/missions.mjs';
import { StandInEvent, fetchSettler, parseHTML } from './dom-stand-in.mjs';
import { check, deadPid, pageHarness, postBoard as postAnyBoard, rawRequest, runMain, secretHome, writeHeaders, writeStub } from './support.mjs';

const { loadIndexAgainstDaemon } = await pageHarness();
const { home: workDir, secret: SECRET } = secretHome('claude-board-flow-', { secret: 'd'.repeat(64), setHome: false });
const home = path.join(workDir, 'store');
mkdirSync(home, { recursive: true });
process.env.CLAUDE_BOARD_HOME = home;
process.env.CLAUDE_BOARD_STRANDED_GRACE_MS = String(24 * 60 * 60 * 1000);
const stubDir = path.join(workDir, 'bin');
writeStub(stubDir, 'osascript', '#!/bin/sh\nexit 0\n');
process.env.PATH = `${stubDir}:${process.env.PATH}`;

const settler = fetchSettler();
const NOW = Date.now();
const ago = minutes => new Date(NOW - minutes * 60_000).toISOString();
const step = (id, kind, holder, more = {}) => ({ id, label: `Step ${id}`, kind, holder, ...more });
const ASK = (prompt, more = {}) => ({ kind: 'question', prompt, widget: 'single', options: [{ label: 'Yes' }, { label: 'No' }], ...more });
const NOTE = { kind: 'markdown', text: 'Shown.' };

let port;
const get = (route, headers = { [SECRET_HEADER]: SECRET }) => rawRequest(port, 'GET', route, { headers });
async function post(route, body) {
  const r = await rawRequest(port, 'POST', route, { headers: writeHeaders(SECRET), body: JSON.stringify(body) });
  assert.equal(r.status, 200, `setup: ${route} answered ${r.status}: ${r.body}`);
  return JSON.parse(r.body);
}
const mission = (key, fields = {}) => post(`/api/mission/${key}`, { title: `Title ${key}`, phase: 'direct', state: 'working', ...fields });
const track = (key, steps) => post(`/api/mission/${key}/track`, { steps });
const board = body => postAnyBoard(port, SECRET, body);
const session = (id, more = {}) => ({ id, pid: null, procStart: null, kind: 'bg', jobId: id.slice(0, 8), cwd: '/Users/pm/work/repo-a', login: null, name: null, status: 'blocked', reason: null, ...more });
const START = '2026-12-01T08:00:00Z';
const list = sessions => post('/api/sessions', { intervalMs: 600_000, sessions });

/** Flow as the daemon serves it, and again once the page script has repainted it. */
async function bothPaints(assertions) {
  const html = (await get('/')).body;
  await assertions(parseHTML(html));
  const tab = loadIndexAgainstDaemon(port, { secret: SECRET, html, stream: true, settler });
  try {
    await settler.settle();
    await assertions(tab.document);
  } finally {
    tab.restoreFetch();
  }
}

const cards = doc => doc.querySelectorAll('li.flow-ask');
const cardOf = (doc, kind, attr, value) => cards(doc).find(c => c.getAttribute('data-entry') === kind && c.getAttribute(attr) === value) || null;
const lineOf = (doc, key) => doc.querySelectorAll('div.flow-line').find(l => l.getAttribute('data-key') === key) || null;
const titleIn = el => el.querySelector('.flow-title, h3.flow-ask-title').textContent;
const subIn = line => line.querySelector('span.flow-sub').textContent;
const marksIn = el => el.querySelectorAll('li.flow-mark').map(m => [m.textContent, m.getAttribute('data-state')]);
/** A card's rows: each its line, then its buttons as [text, what it opens or copies]. */
const rowsIn = card => card.querySelectorAll('div.flow-ask-row').map(row => [row.querySelector('p.flow-ask-line').textContent,
  row.querySelectorAll('a.flow-open, button').map(b => [b.textContent, b.getAttribute('href') || b.getAttribute('data-copy') || `${b.getAttribute('data-done')}/${b.getAttribute('data-done-id')}`])]);
const pagesIn = el => el.querySelectorAll('a.page-link').map(a => [a.getAttribute('data-page'), a.getAttribute('href'), a.textContent]);

// --- the four marks -----------------------------------------------------------------------

check('a mission\'s marks: the lit one follows the stored phase, Go page while the grill\'s latest round is one, Build again when a landing sends the work back; one that began at its build has the last two', () => {
  const at = '2026-12-01T08:00:00.000Z';
  const view = (...phases) => ({ createdAt: at, phase: phases.at(-1), history: phases.map((phase, i) => ({ at: i ? ago(i) : at, phase, state: 'working' })) });
  const [go, question, landing] = ['go', null, 'landing'].map(page => ({ page }));
  const rows = [
    ['a grill asking', view('grill'), [question], 'Questions* | Go page | Build | Landing'],
    ['a grill with no round yet', view('grill'), [], 'Questions* | Go page | Build | Landing'],
    ['a grill whose latest round is a go page', view('grill'), [question, go], 'Questions+ | Go page* | Build | Landing'],
    ['a grill asking again after its go page', view('grill'), [go, question], 'Questions* | Go page | Build | Landing'],
    ['a build after its go page', view('grill', 'direct'), [question, go], 'Questions+ | Go page+ | Build* | Landing'],
    ['a landing', view('grill', 'direct', 'landing'), [go, landing], 'Questions+ | Go page+ | Build+ | Landing*'],
    ['a landing sent back', view('grill', 'direct', 'landing', 'direct'), [go, landing], 'Questions+ | Go page+ | Build* | Landing'],
    ['began at its build', view('direct'), [], 'Build* | Landing'],
    ['began at its build, landing, with a go page posted', view('direct', 'landing'), [go, landing], 'Build+ | Landing*'],
    ['began at its landing', view('landing'), [], 'Build+ | Landing*'],
    ['began at its build, then grilled', view('direct', 'grill'), [], 'Questions* | Go page | Build | Landing'],
    ['a history past its cap, its start gone', { ...view('direct', 'landing'), createdAt: '2026-11-01T08:00:00.000Z' }, [], 'Questions+ | Go page+ | Build+ | Landing*'],
  ];
  for (const [what, v, rounds, want] of rows) {
    assert.equal(missionMarks(v, { rounds }).map(m => m.name + { done: '+', lit: '*', 'to-come': '' }[m.state]).join(' | '), want, what);
  }
});

// --- the grid -----------------------------------------------------------------------------

const GRID = { CELL: 34, PITCH: 56, COLS: 10, RADIUS: 12, CURRENT: 17, SLOT: 4 };
/** Mission `key` of `n` steps drawn from here: the first `done` done, the next one current,
 * reading `current`, later ones to come, `waits` mapping an index to the [key, id] it waits on. */
const drawnWork = (key, n, { done = 0, current = 'agent', waits = {}, more = {} } = {}) => {
  const steps = Array.from({ length: n }, (_, i) => {
    const [to, id] = waits[i] || [];
    return { n: i + 1, id: `s${i + 1}`, label: `Step ${i + 1}`, kind: 'script', holder: to ? 'other' : 'agent', reads: i < done ? 'done' : to ? 'held' : i === done ? current : 'to-come',
      ...(to ? { waitsOn: `step:${to}/${id}`, link: { key: to, id, n: Number(id.slice(1)), label: `Step ${id.slice(1)}`, title: `Work ${to}` } } : {}) };
  });
  return { key, title: `Work ${key}`, view: 'working', phase: 'direct', track: { count: n, done, current: steps[done] ?? null }, steps, ...more };
};
const drawn = (missions, open) => parseHTML(flowParts({ now: new Date(NOW).toISOString(), missions }, open).html);
const colsIn = el => el.querySelector('span.track-row').children.filter(c => !c.classList.contains('track-gap'));
const colAt = (doc, key, id) => colsIn(lineOf(doc, key)).findIndex(c => c.getAttribute('data-stop') === id || (c.getAttribute('data-holds') || '').split(' ').includes(id));
const colsSaid = (doc, key) => colsIn(lineOf(doc, key)).map(c => c.getAttribute('data-stop') || `${c.tagName === 'BUTTON' ? 'stack' : 'later'} ${c.getAttribute('data-holds')}`);

/** The drawn map in one layout: its rows' height and where stops start in them, as the
 * stylesheet reads them, its arrows with their routes as corners, and its captions. */
function mapIn(doc, layout) {
  const grid = doc.querySelector('div.flow-grid');
  const set = grid.closest('div.flow-map').getAttribute('style') + ';' + grid.getAttribute('style');
  const px = name => Number(new RegExp(`--${layout}-${name}:(\\d+)px`).exec(set)[1]);
  const lines = grid.querySelectorAll('div.flow-line');
  const arrows = grid.querySelectorAll(`svg.flow-arrows-${layout} g.flow-arrow`).map(g => {
    const parts = g.querySelector('path').getAttribute('d').match(/[A-Za-z]|-?\d+(\.\d+)?/g);
    const route = [];
    for (let i = 0, cmd; i < parts.length;) {
      cmd = parts[i];
      const size = { M: 2, L: 2, Q: 4 }[cmd];
      const v = parts.slice(i + 1, i + 1 + size).map(Number);
      if (cmd !== 'L' || i + 1 + size >= parts.length) route.push({ x: v[0], y: v[1] });
      i += 1 + size;
    }
    return { from: g.getAttribute('data-from') || `wait ${g.getAttribute('data-wait')}`, to: g.getAttribute('data-to'), done: g.classList.contains('is-done'), said: g.getAttribute('aria-label'), route };
  });
  return { row: px('row'), top: px('top'), lines, arrows };
}
const LAYOUTS = ['wide', 'narrow'];

/** Where step `id` of `key`'s top edge is on the map: its stop's, or its fold's. */
function topOf(doc, map, key, id) {
  const r = map.lines.findIndex(l => l.getAttribute('data-key') === key);
  const col = colAt(doc, key, id);
  const current = colsIn(map.lines[r])[col].classList.contains('track-current');
  return { x: col * GRID.PITCH + GRID.CELL / 2, y: r * map.row + map.top + GRID.CELL / 2 - (current ? GRID.CURRENT : GRID.RADIUS) };
}

/** Every leg of every arrow that is not straight, runs across outside the clear channel above
 * a row's stops, up or down outside a lane between two columns, or through a stop. */
function routeFaults(map) {
  const wrong = [];
  const stops = map.lines.flatMap((line, r) => (line.querySelector('span.track-row') ? colsIn(line).map((c, i) => {
    const half = (c.classList.contains('track-current') ? GRID.CELL : 24) / 2;
    const [x, y] = [i * GRID.PITCH + GRID.CELL / 2, r * map.row + map.top + GRID.CELL / 2];
    return { name: `row ${r + 1} column ${i + 1}`, x0: x - half, x1: x + half, y0: y - half, y1: y + half };
  }) : []));
  for (const { to, route } of map.arrows) {
    route.slice(1).forEach((b, k) => {
      const a = route[k];
      const leg = `${to} leg ${k + 1} ${a.x},${a.y} to ${b.x},${b.y}`;
      const own = k === 0 || k === route.length - 2;
      const below = ((a.y % map.row) + map.row) % map.row;
      const off = (((a.x - GRID.CELL - (GRID.PITCH - GRID.CELL) / 2) % GRID.PITCH) + GRID.PITCH) % GRID.PITCH;
      if (a.x !== b.x && a.y !== b.y) wrong.push(`${leg}: not at a right angle`);
      if (a.y === b.y && !(below > map.top - 24 && below < map.top)) wrong.push(`${leg}: across outside a channel`);
      if (a.x === b.x && !own && Math.min(off, GRID.PITCH - off) > 2 * GRID.SLOT) wrong.push(`${leg}: up or down outside a lane`);
      for (const s of stops) {
        if (Math.min(a.x, b.x) < s.x1 - 0.5 && Math.max(a.x, b.x) > s.x0 + 0.5 && Math.min(a.y, b.y) < s.y1 - 0.5 && Math.max(a.y, b.y) > s.y0 + 0.5) wrong.push(`${leg}: through ${s.name}`);
      }
    });
  }
  return wrong;
}

/** Each pair of runs of two sources that overlap less than a slot apart. */
function runsOnTop(map) {
  const flat = map.arrows.flatMap(({ from, to, route }) => route.slice(1).map((b, k) => ({ from, to, a: route[k], b })).slice(1, -1)).map(l => (l.a.y === l.b.y
    ? { ...l, axis: 'y', at: l.a.y, lo: Math.min(l.a.x, l.b.x), hi: Math.max(l.a.x, l.b.x) } : { ...l, axis: 'x', at: l.a.x, lo: Math.min(l.a.y, l.b.y), hi: Math.max(l.a.y, l.b.y) }));
  return flat.flatMap((p, i) => flat.slice(i + 1).filter(q => p.from !== q.from && p.axis === q.axis && Math.abs(p.at - q.at) < GRID.SLOT && p.lo < q.hi && q.lo < p.hi).map(q => `${p.to} and ${q.to}`));
}

check('an arrow runs from a step to each step of another line that waits on it, beside the names and under them alike: each end on its stop\'s top edge, through no stop, two sources never on top of each other', () => {
  const waiters = Array.from({ length: 10 }, (_, w) => drawnWork(`W${w}`, 1, { waits: { 0: ['HUB', `s${1 + (w % 5)}`] } }));
  const doc = drawn([drawnWork('HUB', 6), ...waiters, drawnWork('LATE', 14, { done: 2, waits: { 12: ['HUB', 's4'] } })]);
  for (const layout of LAYOUTS) {
    const map = mapIn(doc, layout);
    assert.deepEqual(map.arrows.map(a => [a.from, a.to]), [...waiters.map((w, i) => [`HUB/s${1 + (i % 5)}`, `${w.key}/s1`]), ['HUB/s4', 'LATE/s13']], layout);
    for (const a of map.arrows) {
      const [from, to] = [a.from.split('/'), a.to.split('/')];
      assert.deepEqual([a.route[0], a.route.at(-1)], [topOf(doc, map, ...from), topOf(doc, map, ...to)], `${layout}: ${a.to}`);
    }
    assert.deepEqual([routeFaults(map), runsOnTop(map)], [[], []], layout);
  }
  assert.equal(mapIn(doc, 'wide').arrows[0].said, 'Work W0: Step 1 cannot start before Work HUB: Step 1');
  assert.equal(colsSaid(doc, 'LATE').at(-1), 'later s11 s12 s13 s14', 'setup: the last arrow ends on a "+N"');
});

check('no arrow leaves a done step inside its stack; opened, it is drawn done', () => {
  const works = [drawnWork('HUB', 3, { done: 1 }), drawnWork('AFTER', 1)];
  Object.assign(works[1].steps[0], { waitsOn: 'step:HUB/s1', link: { key: 'HUB', id: 's1', n: 1, label: 'Step 1', title: 'Work HUB' } });
  assert.deepEqual(LAYOUTS.map(l => mapIn(drawn(works), l).arrows), [[], []]);
  const doc = drawn(works, { HUB: true });
  for (const layout of LAYOUTS) {
    const map = mapIn(doc, layout);
    assert.deepEqual(map.arrows.map(a => [a.from, a.to, a.done, a.route[0]]), [['HUB/s1', 'AFTER/s1', true, topOf(doc, map, 'HUB', 's1')]], layout);
  }
});

check('a wait on a mission that has no line in the list is said in words under the stops, the current step\'s included', () => {
  const works = [drawnWork('HERE', 4, { waits: { 0: ['CARD', 's2'], 2: ['FOLDED', 's1'] } }), drawnWork('FREE', 2),
    drawnWork('FOLDED', 1, { more: { view: 'parked' } }), drawnWork('CARD', 2, { more: { view: 'needs-you' } })];
  const doc = parseHTML(flowParts({ now: new Date(NOW).toISOString(), missions: works, onYou: [{ kind: 'mission', key: 'CARD' }] }).html);
  const after = key => { const said = lineOf(doc, key).querySelector('span.flow-after'); return said && said.textContent; };
  assert.deepEqual([after('HERE'), after('FREE')], ['Step 1 after Work CARD, step 2 · Step 3 after Work FOLDED, step 1', null]);
  assert.deepEqual(LAYOUTS.map(l => mapIn(doc, l).arrows.length), [0, 0]);
});

check('a free text two missions\' steps wait on, whatever its case and spaces, is one row named by it with an arrow to each; a text one step waits on has none', () => {
  const works = ['ONE', 'TWO'].map((key, i) => drawnWork(key, 4));
  works[0].steps[3] = { ...works[0].steps[3], waitsOn: 'The outage window' };
  works[1].steps[2] = { ...works[1].steps[2], waitsOn: '  the outage window ' };
  works[1].steps[3] = { ...works[1].steps[3], waitsOn: 'only this one' };
  const doc = drawn(works);
  assert.deepEqual(doc.querySelectorAll('div.flow-wait').map(w => [titleIn(w), subIn(w)]), [['The outage window', '2 steps wait on it']]);
  for (const layout of LAYOUTS) {
    const map = mapIn(doc, layout);
    assert.deepEqual(map.arrows.map(a => a.to), ['ONE/s4', 'TWO/s3'], layout);
    const y = 2 * map.row + map.top + GRID.CELL / 2;
    assert.deepEqual([...new Set(map.arrows.map(a => a.route[0].y))], [y], `${layout}: each leaves the text's row`);
    assert.deepEqual(routeFaults(map), [], layout);
  }
});

check('a line takes ten columns: its done steps one stack a press opens in place, its later steps past them one "+N"', () => {
  const work = drawnWork('LONG', 14, { done: 2 });
  assert.deepEqual(colsSaid(drawn([work]), 'LONG'), ['stack s1 s2', 's3', 's4', 's5', 's6', 's7', 's8', 's9', 's10', 'later s11 s12 s13 s14']);
  assert.deepEqual(colsSaid(drawn([work], { LONG: true }), 'LONG'), ['stack ', 's1', 's2', 's3', 's4', 's5', 's6', 's7', 's8', 'later s9 s10 s11 s12 s13 s14']);
  assert.equal(colsSaid(drawn([drawnWork('FITS', 10)]), 'FITS').length, GRID.COLS);
});

check('a step says its number, what it is and who holds it, to the pointer and the keyboard alike: every stop is a link carrying the words it is named by, the ones folded in a "+N" too', () => {
  const day = { waitsOn: 'date:2099-01-05' };
  const link = { waitsOn: 'step:OTHER/s2', link: { key: 'OTHER', id: 's2', n: 2, label: 'Ship', title: 'Other work' } };
  const rows = [['done', 'agent', {}, 'held by an agent, done'], ['you', 'you', {}, 'held by you, waits on you'], ['agent', 'agent', {}, 'held by an agent, on it now'],
    ['preparing', 'you', {}, 'held by you, an agent prepares it'], ['preparing', 'you', { running: { agents: 1, commands: 0 } }, 'held by you, 1 agent at work'],
    ['preparing', 'you', { running: { agents: 0, commands: 1 } }, 'held by you, waits on a command it started'], ['queued', 'you', {}, 'held by you, queued'], ['idle', 'you', {}, 'held by you, agent idle, nothing asked'],
    ['nobody', 'you', {}, 'held by you, no agent on it'], ['held', 'other', link, 'held by other work, after Other work, step 2'],
    ['clock', 'clock', day, 'held by the clock, after 5 Jan 2099'], ['broken', 'agent', { waitsOn: 'step:NOPE/x', link: null }, 'held by an agent, broken link'],
    ['to-come', 'agent', {}, 'held by an agent, later'], ['to-come', 'you', {}, 'held by you, later']];
  for (const [reads, holder, more, want] of rows) {
    const work = drawnWork('ONE', 2);
    work.steps[1] = { ...work.steps[1], reads, holder, ...more };
    const stop = lineOf(drawn([work], { ONE: true }), 'ONE').querySelectorAll('a.track-stop').find(s => s.getAttribute('data-stop') === 's2');
    const said = `Step 2 of 2: Step 2, ${want}`;
    assert.deepEqual([stop.getAttribute('data-tip'), stop.getAttribute('aria-label'), stop.getAttribute('href'), stop.classList.contains(`reads-${reads}`)],
      [said, said, '/track/ONE/front#step-s2', true], `${reads}, ${holder}`);
  }
  const later = lineOf(drawn([drawnWork('LONG', 12)]), 'LONG').querySelector('span.track-later');
  assert.deepEqual([later.getAttribute('tabindex'), later.getAttribute('data-tip')],
    ['0', ['10', '11', '12'].map(n => `Step ${n} of 12: Step ${n}, held by an agent, later`).join('\n')]);
});

check('the legend is folded behind What the marks mean and holds at most ten marks', () => {
  const legend = drawn([drawnWork('ONE', 2)]).querySelector('details.flow-legend');
  assert.deepEqual([legend.hasAttribute('open'), legend.querySelector('summary').textContent], [false, 'What the marks mean']);
  const words = legend.querySelectorAll('li.flow-key').map(k => k.textContent.replace(/^\d/, ''));
  assert.deepEqual(words, ['Done', 'An agent is on it', 'Waits on you', 'No agent on it', 'Waits on other work', 'Waits for a date', 'Merge, later', 'Deploy, later', 'Check, later', 'Script, later']);
  assert.ok(words.length <= 10);
});

// --- what is on Flow ----------------------------------------------------------------------

async function main() {
  const started = await startServer({ home, port: 0 });
  port = started.port;
  try {
    const seeded = [];
    for (const state of STORED_STATES) {
      for (const phase of PHASES) {
        for (const tracked of [true, false]) {
          const key = `${state}_${phase}_${tracked ? 'STEPS' : 'NONE'}`.toUpperCase().replace(/-/g, '_');
          await mission(key, { phase, state: 'working' });
          if (tracked) await track(key, [step('one', 'script', 'agent', { state: 'done' }), step('two', 'merge', 'agent')]);
          await mission(key, { phase, state });
          seeded.push({ key, state });
        }
      }
    }
    await mission('STALLS_GONE');
    await post('/api/mission/STALLS_GONE/session', { pid: await deadPid() });
    await mission('STALLS_SILENT');
    await post('/api/mission/STALLS_SILENT/session', { id: 'sess-silent' });
    writeMission({ ...readMission('STALLS_SILENT', home), session: { ...readMission('STALLS_SILENT', home).session, seenAt: ago(40) } }, home);
    await mission('RETIRED_OPEN', { state: 'needs-you', next: 'release: the switch' });
    await post('/api/mission/RETIRED_OPEN', { retiredAt: new Date(NOW).toISOString() });
    seeded.push({ key: 'STALLS_GONE', state: 'stalled' }, { key: 'STALLS_SILENT', state: 'stalled' }, { key: 'RETIRED_OPEN', state: 'waiting' });
    const FOLD_OF = { waiting: 'waiting', queued: 'waiting', parked: 'parked', stalled: 'stalled' };

    const tabs = [
      session('hand-busy-1', { kind: 'interactive', jobId: null, pid: 50001, procStart: START, status: 'busy', name: 'Hand, at work' }),
      session('hand-idle-1', { kind: 'interactive', jobId: null, pid: 50002, procStart: START, status: 'idle', name: 'Hand, idle', cwd: '/Users/pm/work/repo-b', lastActiveAt: ago(20) }),
      session('hand-runs-1', { kind: 'interactive', jobId: null, pid: 50004, procStart: START, status: 'idle', name: 'Hand, agents out', running: { agents: 3, commands: 2 } }),
      session('hand-ask-1', { kind: 'interactive', jobId: null, pid: 50003, procStart: START, status: 'idle', name: 'Hand, asking' }),
      session('e0000001-ended', { name: 'Hand, ended', lastActiveAt: ago(3 * 60) }),
      session('e0000002-sign', { name: 'Hand, sign-in', blockedOn: 'browser-sign-in', reason: 'sign in in the browser', login: '/Users/pm/.claude-work' }),
      session('e0000003-limit', { name: 'Hand, limit', blockedOn: 'usage-limit', reason: 'weekly limit', login: '/Users/pm/.claude' }),
      session('e0000004-question', { name: 'Hand, question', blockedOn: 'question', reason: 'reply yes' }),
      session('e0000005-plain', { name: 'Hand, blocked' }),
    ];
    // A hand-started work: a listed session sets a track on a key with no record.
    const own = session('hand-own-1', { kind: 'interactive', jobId: null, pid: process.pid, procStart: START, status: 'idle', name: 'Hand, own work' });
    await list([...tabs, own]);
    await post('/api/mission/HAND_WORK/track', { session: { id: own.id }, steps: [step('h1', 'script', 'you'), step('h2', 'check', 'agent')] });
    const asked = await board({ title: 'Asked by hand', blocks: [ASK('Which way?'), ASK('And when?')], session: { pid: 50003, procStart: START } });
    seeded.push({ key: 'HAND_WORK', state: 'waiting' });

    await check('no open mission is left out: one in every stored state and phase, with steps and without, stalled, retired with work open and hand-started, each has one card or one line, the waiting, parked and stalled ones folded under their counts; a released one has neither', async () => {
      await bothPaints(doc => {
        for (const { key, state } of seeded) {
          const card = cardOf(doc, 'mission', 'data-key', key);
          const lines = doc.querySelectorAll('div.flow-line').filter(l => l.getAttribute('data-key') === key);
          const fold = lines[0]?.closest('details.flow-fold');
          const where = card ? 'card' : fold ? fold.getAttribute('data-fold-name').slice(1) : lines.length ? 'line' : 'nowhere';
          assert.equal(where, { 'needs-you': 'card', working: 'line', released: 'nowhere' }[state] ?? FOLD_OF[state], key);
          assert.equal(lines.length, where === 'card' || where === 'nowhere' ? 0 : 1, `${key}: once`);
          if (where !== 'nowhere') assert.ok((card || lines[0]).querySelector(key.endsWith('_STEPS') || key === 'HAND_WORK' ? '.track-bar' : 'ol.flow-marks'), `${key}: its steps or its marks`);
        }
        const folds = doc.querySelectorAll('details.flow-fold');
        assert.deepEqual(folds.map(f => [f.querySelector('summary b').textContent, f.hasAttribute('open')]), ['waiting', 'parked', 'stalled'].map(col => [
          `${seeded.filter(s => FOLD_OF[s.state] === col).length} ${col}`, false]));
      });
    });

    await check('no hand-started session is left out: one stopped or asking has a card, any other a line that says started by hand, its folder and what it left running or how long it has been idle; none has a Stop or a comment', async () => {
      await bothPaints(doc => {
        const lines = doc.querySelectorAll('div.flow-line').filter(l => l.hasAttribute('data-session'));
        assert.deepEqual(lines.map(l => [titleIn(l), subIn(l), l.querySelector('span.flow-hand').textContent, l.querySelectorAll('a, button, textarea').length]), [
          ['Hand, at work', 'repo-a, at work', 'Started by hand', 0],
          ['Hand, idle', 'repo-b, idle for 20 min', 'Started by hand', 0],
          ['Hand, agents out', 'repo-a, 3 agents at work, 2 commands running', 'Started by hand', 0],
          ['Hand, ended', 'repo-a, ended 3 h ago · leaves in 21 h', 'Started by hand', 0],
        ]);
        const stopped = cards(doc).filter(c => c.getAttribute('data-entry') === 'session');
        assert.deepEqual(stopped.map(c => [titleIn(c), ...rowsIn(c)]), [
          ['Hand, sign-in', ['repo-a, stopped at a sign-in: sign in in the browser', [['Copy', 'CLAUDE_CONFIG_DIR=/Users/pm/.claude-work claude attach e0000002']]]],
          ['Hand, limit', ['repo-a, stopped at a usage limit: weekly limit', [['Copy', 'claude attach e0000003']]]],
          ['Hand, question', ['repo-a, stopped at a question: reply yes', [['Copy', 'claude attach e0000004']]]],
          ['Hand, blocked', ['repo-a, stopped', [['Copy', 'claude attach e0000005']]]],
        ]);
        const round = cardOf(doc, 'question', 'data-round', `${asked.boardId}#1`);
        assert.deepEqual([titleIn(round), ...rowsIn(round)], ['Asked by hand', ['2 questions from Hand, asking, in repo-a', [['Answer', `/b/${asked.boardId}#round:1`]]]]);
        assert.match(subIn(lineOf(doc, 'HAND_WORK')), /^Started by hand · 1 of 2 · Step h1/);
      });
    });

    await check('a mission whose session\'s agents or commands run says so on its line, out of the waiting fold, stored waiting or started by hand', async () => {
      const running = { agents: 3, commands: 0 };
      await list([...tabs, { ...own, running }]);
      await bothPaints(doc => {
        const line = lineOf(doc, 'HAND_WORK');
        assert.match(subIn(line), /^Started by hand · 1 of 2 · Step h1.* · 3 agents at work$/);
        assert.equal(line.closest('details.flow-fold'), null);
      });
      await list([...tabs, own]);
    });

    await check('On you draws the entries the bar counts, one card each, with the button that moves it', async () => {
      await mission('ASKS_LINKS');
      await track('ASKS_LINKS', [step('p1', 'merge', 'you', { state: 'waiting', reason: 'your merge', open: 'https://github.com/o/service/pull/7', pr: 'https://github.com/o/service/pull/7' }),
        step('p2', 'click', 'you', { state: 'waiting', reason: 'the switch', open: 'https://console.example.com/switch' }), step('p3', 'check', 'agent')]);
      await mission('ASKS_FIRE', { phase: 'grill', waitingOn: 'your yes to the build' });
      const fire = await board({ title: 'Go', mission: 'ASKS_FIRE', blocks: [ASK('Start?', { action: 'fire' })] });
      const question = readBoard(fire.boardId, home).blocks.find(b => b.action === 'fire').id;
      await mission('ASKS_WORDS', { state: 'needs-you', waitingOn: 'approve the run on https://github.com/o/infra/actions/runs/9.' });
      await mission('ASKS_ROUND', { waitingOn: 'round 1' });
      await track('ASKS_ROUND', [step('r1', 'script', 'agent', { state: 'now' })]);
      const round = await board({ title: 'A question', mission: 'ASKS_ROUND', blocks: [ASK('Which?')] });
      await mission('HUNG', { state: 'waiting', hangs: [{ agent: 'Build it', at: ago(90), outcome: 'reported' }, { agent: 'Older', at: ago(900), outcome: 'reported' }] });
      await post('/api/mission/CLEARED/join', { id: 'before-clear', pid: process.ppid, procStart: START, phase: 'direct' });
      await list([...tabs, own, session('after-clear', { kind: 'interactive', jobId: null, pid: process.ppid, procStart: START, status: 'idle' })]);

      await bothPaints(async doc => {
        const { onYou } = JSON.parse((await get('/api/waiting')).body);
        assert.deepEqual([cards(doc).length, doc.querySelector('span.bar-stat b').textContent], [onYou, String(onYou)]);
        const said = (kind, key) => rowsIn(cardOf(doc, kind, 'data-key', key));
        assert.deepEqual(said('mission', 'ASKS_LINKS'), [
          ['1 of 3 · Step p1, your merge', [['GitHub', 'https://github.com/o/service/pull/7']]],
          ['2 of 3 · Step p2, the switch', [['Link', 'https://console.example.com/switch'], ['Done', 'ASKS_LINKS/p2']]],
        ], 'a row a step, Done beside a link no pull request moves');
        assert.deepEqual(said('mission', 'ASKS_FIRE'), [['your yes to the build', [['Answer', `/b/${fire.boardId}#question:1:${question}`]]]]);
        assert.deepEqual(said('mission', 'ASKS_WORDS'), [['approve the run on https://github.com/o/infra/actions/runs/9.', [['GitHub', 'https://github.com/o/infra/actions/runs/9']]]]);
        assert.deepEqual(said('mission', 'ASKS_ROUND'), [['round 1', [['Answer', `/b/${round.boardId}#round:1`]]]]);
        assert.deepEqual(said('mission', 'NEEDS_YOU_DIRECT_NONE'), [['Waits on you', [['Open', '/track/NEEDS_YOU_DIRECT_NONE']]]], 'nothing to open but the mission');
        assert.deepEqual(said('hang', 'HUNG'), [['Hung: Build it, 1 h ago, left for the PM', [['Open', '/track/HUNG/front']]]], 'one card, the newest hang');
        assert.deepEqual(said('rejoin', 'CLEARED').map(([, buttons]) => buttons), [[['Copy', '/mission CLEARED']]]);
      });
    });

    await check('a mission with a card of its own has no line below, in a fold or out of it: a hung call\'s card and a lost session\'s carry its steps or its marks and its page links, and beside a card that asks, that one alone', async () => {
      const hangs = [{ agent: 'Build it', at: ago(90), outcome: 'reported' }];
      await mission('HUNG_STEPS', { state: 'waiting', hangs });
      await track('HUNG_STEPS', [step('h1', 'script', 'agent', { state: 'done' }), step('h2', 'merge', 'agent')]);
      const go = await board({ title: 'Hung: ready to build', mission: 'HUNG_STEPS', blocks: [NOTE] });
      await mission('HUNG_ASKS', { state: 'needs-you', waitingOn: 'your word', hangs });
      await bothPaints(doc => {
        assert.deepEqual(['HUNG', 'CLEARED', 'HUNG_STEPS', 'HUNG_ASKS'].filter(key => lineOf(doc, key)), [], 'a second line');
        const stands = (kind, key) => {
          const card = cardOf(doc, kind, 'data-key', key);
          return [card.querySelectorAll('div.track-bar').length, card.querySelectorAll('ol.flow-marks').length, pagesIn(card)];
        };
        assert.deepEqual(stands('hang', 'HUNG_STEPS'), [1, 0, [['go', `/b/${go.boardId}#round:1`, '']]]);
        assert.deepEqual([stands('hang', 'HUNG'), stands('rejoin', 'CLEARED')], [[0, 1, []], [0, 1, []]]);
        assert.deepEqual([stands('mission', 'HUNG_ASKS'), stands('hang', 'HUNG_ASKS')], [[0, 1, []], [0, 0, []]]);
      });
    });

    await check('a day that is all a mission waits on or has next reads on its line as every other day; one inside a sentence stays as it was written', async () => {
      const year = new Date().getFullYear();
      await mission('DAY_WAITED', { state: 'parked', waitingOn: `${year}-12-23` });
      await mission('DAY_NEXT', { state: 'parked', next: '2099-01-05' });
      await mission('DAY_SAID', { state: 'parked', waitingOn: '2099-01-05; the shelf is bound' });
      await bothPaints(doc => assert.deepEqual(['DAY_WAITED', 'DAY_NEXT', 'DAY_SAID'].map(key => subIn(lineOf(doc, key))), ['23 Dec', '5 Jan 2099', '2099-01-05; the shelf is bound']));
    });

    await check('with several rounds waiting, a card\'s Answer opens the one that has waited longest, as opening the mission does, at its Fire or Merge question when it holds one', async () => {
      await mission('ASKS_TWICE');
      const rounds = [];
      for (const [title, action] of [['The older', 'fire'], ['The newer', 'merge']]) {
        rounds.push(await board({ title, mission: 'ASKS_TWICE', blocks: [ASK('Yes?', { action })] }));
      }
      const { missions } = JSON.parse((await get('/api/missions')).body);
      assert.equal(missions.find(m => m.key === 'ASKS_TWICE').waiting.board, rounds[1].boardId, 'setup: the newer round is the one the mission reads as waiting on');
      const question = readBoard(rounds[0].boardId, home).blocks.find(b => b.action === 'fire').id;
      assert.equal((await get('/track/ASKS_TWICE')).headers.location, `/b/${rounds[0].boardId}#round:1`);
      await bothPaints(doc => assert.deepEqual(rowsIn(cardOf(doc, 'mission', 'data-key', 'ASKS_TWICE')).map(([, buttons]) => buttons), [[['Answer', `/b/${rounds[0].boardId}#question:1:${question}`]]]));
    });

    await check('a card of a mission whose session is gone says so and when it was last seen, once, ahead of what it asks', async () => {
      await mission('ASKS_GONE');
      await track('ASKS_GONE', [step('g1', 'click', 'you', { state: 'waiting', reason: 'the window', open: 'https://console.example.com/window' }),
        step('g2', 'click', 'you', { state: 'waiting', reason: 'the switch', open: 'https://console.example.com/switch' })]);
      await post('/api/mission/ASKS_GONE/session', { pid: await deadPid() });
      await bothPaints(doc => assert.deepEqual(cardOf(doc, 'mission', 'data-key', 'ASKS_GONE').querySelectorAll('p.flow-ask-line').map(p => p.textContent),
        ['Session gone, last seen just now', '1 of 2 · Step g1, the window', '2 of 2 · Step g2, the switch']));
      await mission('HUNG_GONE', { state: 'working', hangs: [{ agent: 'Build it', at: ago(90), outcome: 'reported' }] });
      await post('/api/mission/HUNG_GONE/session', { pid: await deadPid() });
      await bothPaints(doc => assert.deepEqual(cardOf(doc, 'hang', 'data-key', 'HUNG_GONE').querySelectorAll('p.flow-ask-line').map(p => p.textContent),
        ['Session gone, last seen just now', 'Hung: Build it, 1 h ago, left for the PM']));
    });

    await check('a question an agent still waits on, on a released mission\'s board or a deleted one\'s, is on the PM; a retired mission\'s is not', async () => {
      const boards = {};
      for (const key of ['FINISHED', 'DELETED', 'CLOSED']) {
        await mission(key);
        boards[key] = await board({ title: `Asked late, ${key}`, mission: key, blocks: [ASK('Delete the old copy?')], wait: true });
      }
      await mission('FINISHED', { state: 'released' });
      rmSync(path.join(home, 'missions', 'DELETED.json'));
      await post('/api/mission/CLOSED', { retiredAt: new Date(NOW).toISOString() });
      await bothPaints(async doc => {
        assert.deepEqual(Object.values(boards).map(b => !!cardOf(doc, 'question', 'data-round', `${b.boardId}#1`)), [true, true, false]);
        assert.equal(cards(doc).length, JSON.parse((await get('/api/waiting')).body).onYou);
      });
    });

    await check('a line links to its go page and to its latest landing with how many it has, a card too; a mission with neither links to none', async () => {
      await mission('PAGES', { phase: 'grill' });
      const go = await board({ title: 'Pages: ready to build', mission: 'PAGES', blocks: [NOTE] });
      const push = body => post('/api/board', { boardId: go.boardId, mission: 'PAGES', ...body });
      await push({ title: 'Pages landing brief', blocks: [NOTE] });
      await push({ title: 'Pages landing brief 2', blocks: [NOTE] });
      await push({ title: 'A note', blocks: [NOTE] });
      const [first, latest] = [`/b/${go.boardId}#round:1`, `/b/${go.boardId}#round:3`];
      await bothPaints(doc => {
        assert.deepEqual(pagesIn(lineOf(doc, 'PAGES')), [['go', first, ''], ['landing', latest, '1']]);
        assert.deepEqual(pagesIn(lineOf(doc, 'WORKING_DIRECT_NONE')), []);
        assert.equal(lineOf(doc, 'PAGES').querySelector('a.flow-title').getAttribute('href'), '/track/PAGES');
      });
      await push({ title: 'One more', blocks: [ASK('Merge?')] });
      await bothPaints(doc => assert.deepEqual(pagesIn(cardOf(doc, 'mission', 'data-key', 'PAGES')), [['go', first, ''], ['landing', latest, '1']]));
    });

    await check('the marks on Flow are read from what the board stores: the phase, its history and the mission\'s rounds', async () => {
      await mission('MARKED', { phase: 'grill' });
      const marks = async () => {
        let said;
        await bothPaints(doc => { said = marksIn(lineOf(doc, 'MARKED') || cardOf(doc, 'mission', 'data-key', 'MARKED')); });
        return said.map(([name, state]) => name + { done: '+', lit: '*', 'to-come': '' }[state]).join(' | ');
      };
      assert.equal(await marks(), 'Questions* | Go page | Build | Landing');
      await board({ title: 'Marked: ready to build', mission: 'MARKED', blocks: [ASK('Start?')] });
      assert.equal(await marks(), 'Questions+ | Go page* | Build | Landing');
      await mission('MARKED', { phase: 'landing' });
      await mission('MARKED', { phase: 'direct' });
      assert.equal(await marks(), 'Questions+ | Go page+ | Build* | Landing');
      await bothPaints(doc => assert.deepEqual(marksIn(lineOf(doc, 'WORKING_LANDING_NONE')), [['Build', 'done'], ['Landing', 'lit']]));
    });

    await check('a fold and the legend stay open over a repaint, Copy copies the words it stands for, and a mark\'s words show on hover and on focus and go on Escape', async () => {
      const tab = loadIndexAgainstDaemon(port, { secret: SECRET, html: (await get('/')).body, stream: true, settler });
      const doc = tab.document;
      const repaint = async () => { tab.stream.dispatch('missions', '{}'); await settler.settle(); };
      const field = Object.getOwnPropertyDescriptor(globalThis, 'navigator');
      const copied = [];
      Object.defineProperty(globalThis, 'navigator', { configurable: true, value: { clipboard: { writeText: async text => { copied.push(text); } } } });
      try {
        await settler.settle();
        for (const name of ['~parked', '~legend']) {
          const fold = () => doc.querySelector(`details[data-fold-name="${name}"]`);
          for (const open of [true, false]) {
            fold().querySelector('summary').dispatchEvent(new StandInEvent('click'));
            await mission('WORKING_DIRECT_NONE', { next: `${name} ${open}` });
            await repaint();
            assert.equal(fold().hasAttribute('open'), open, `${name}: ${open}`);
          }
        }
        cardOf(doc, 'rejoin', 'data-key', 'CLEARED').querySelector('button[data-copy]').dispatchEvent(new StandInEvent('click'));
        await settler.settle();
        assert.deepEqual([copied, cardOf(doc, 'rejoin', 'data-key', 'CLEARED').querySelector('button[data-copy]').textContent], [['/mission CLEARED'], 'Copied']);

        const stop = lineOf(doc, 'WORKING_DIRECT_STEPS').querySelector('a.track-stop');
        const tip = () => { const el = doc.querySelector('div#flow-tip'); return el && !el.hidden ? el.textContent : null; };
        for (const [on, off] of [['mouseover', 'mouseleave'], ['focusin', 'focusout']]) {
          stop.dispatchEvent(new StandInEvent(on));
          assert.equal(tip(), 'Step 2 of 2: Step two, held by an agent, later', on);
          doc.querySelector('section#flow').dispatchEvent(new StandInEvent(off));
          assert.equal(tip(), null, off);
        }
        stop.dispatchEvent(new StandInEvent('focusin'));
        doc.dispatchEvent(new StandInEvent('keydown', { key: 'Escape' }));
        assert.equal(tip(), null, 'Escape');
      } finally {
        Object.defineProperty(globalThis, 'navigator', field);
        tab.restoreFetch();
      }
    });

    await check('a background job still for a day is no card and no line, whatever it stopped at, and a question it asked on a board outside any mission keeps its own card, its wait lapsed, until it is answered', async () => {
      const at = { pid: 50009, procStart: START };
      await list([session('f0000001-asked', { ...at, status: 'idle', name: 'Job, asking' })]);
      const { boardId } = await board({ title: 'Asked by a job', blocks: [ASK('Which shelf?')], session: at });
      const stored = readBoard(boardId, home);
      stored.rounds[0].awaitDeadline = ago(60);
      writeBoard(stored, home);
      await list([session('f0000001-asked', { name: 'Job, asking', blockedOn: 'question', lastActiveAt: ago(25 * 60) }),
        session('f0000002-limit', { name: 'Job, at a limit', blockedOn: 'usage-limit', lastActiveAt: ago(25 * 60) })]);
      const seen = async () => {
        let said;
        await bothPaints(async doc => {
          assert.equal(cards(doc).length, JSON.parse((await get('/api/waiting')).body).onYou, 'the bar counts the cards');
          const round = cardOf(doc, 'question', 'data-round', `${boardId}#1`);
          said = [doc.querySelectorAll('[data-session]').length, round && [titleIn(round), ...rowsIn(round)]];
        });
        return said;
      };
      assert.deepEqual(await seen(), [0, ['Asked by a job', ['1 question', [['Answer', `/b/${boardId}#round:1`]]]]]);
      await post(`/api/board/${boardId}/submit`, { round: 1, answers: [{ id: 'q1', status: 'answered', choice: 'Yes', note: '' }] });
      assert.deepEqual(await seen(), [0, null]);
    });
  } finally {
    started.server.close();
    started.server.closeIdleConnections?.();
    started.server.closeAllConnections?.();
  }
}

runMain('flow', main, { cleanup: () => rmSync(workDir, { recursive: true, force: true }) });
