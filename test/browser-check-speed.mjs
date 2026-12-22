// Real-browser check that a board opens and flips no slower than another version of this
// code does: the mission with the most rounds, the largest board, both home views and the
// search, over one store. Each version's daemon runs on a copy of the store, in one Chrome,
// the two taking turns so a loaded machine weighs on both alike, and medians are compared.
//
// Cold, a daemon just started and a browser that holds nothing, is met two ways, told apart:
// "at once" opens a page the moment the daemon listens, counted from the daemon's own start,
// since one version may listen first and read its boards after and another the other way
// round; "cold" opens one SETTLED_MS after it listens, as a person who comes back to it does.
//
// NOT wired into test/run.mjs's `checks` array, on purpose: that suite has to pass on a
// machine with no Chrome installed. Run this one by hand, one to two minutes on a loaded machine:
//
//   node test/browser-check-speed.mjs [--against <commit or folder>] [--runs <n>] [--cold <n>] [--store <folder>]
//
// `--against` is origin/main unless named. The store is a generated one, as large as the one
// this was first measured on: a mission of 77 rounds on 8 boards, a board of 26 MB, 700
// others. `--store` measures a copy of a real one instead, and prints numbers alone, no name
// or text of it.
//
// Without Chrome it prints a skip line and exits 0.

import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { cpSync, existsSync, readFileSync, readdirSync, statSync, constants } from 'node:fs';
import path from 'node:path';
import { sessionToken } from '../src/secret.mjs';
import { addRound, applySubmit, createBoard } from '../src/board.mjs';
import { writeBoard, writeMission } from '../src/store.mjs';
import { png, repoRoot, runMain, skipFile, sleep } from './support.mjs';
import { CHROME, guardRun, openTab, row, scratchDir, startScratchDaemon, withChrome } from './browser-support.mjs';

if (!existsSync(CHROME)) skipFile('browser-check-speed', `browser-check-speed: no Chrome at ${CHROME} (set CLAUDE_BOARD_CHROME_BIN to override)`);
guardRun('browser-check-speed', { deadlineMs: 900000 });

const args = process.argv.slice(2);
const arg = (name, otherwise) => (args.includes(name) ? args[args.indexOf(name) + 1] : otherwise);
const RUNS = Number(arg('--runs', 2)), COLD = Number(arg('--cold', 2)), SETTLED_MS = 1500;

// Slower is over the other version by more than a quarter and more than two frames, at its median
// and at its best alike: a loaded machine moves the one or the other, a slower page both. What
// reads slower after its runs is measured up to MORE times again, so a few runs settle the rest.
const SHARE = 1.25, FRAMES_MS = 34, MORE = 4;
const isSlower = (is, was) => is > Math.max(was * SHARE, was + FRAMES_MS);

// --- the store -------------------------------------------------------------------------------

const said = n => 'A loan that comes back to the wrong shelf is found the same night. '.repeat(n);
const ask = (n, i) => ({ kind: 'question', prompt: `Which shelf takes book ${n}.${i}?`, widget: 'single',
  options: [{ label: 'The low one', description: said(1) }, { label: 'The high one', description: said(1) }] });
const shot = (kb, i) => `data:image/png;base64,${png(320, 200, [i * 5 % 255, 90, 120], { bytes: kb * 1024 }).toString('base64')}`;
// Most of a stage's bytes are an image written into it, as in the boards measured.
const page = (name, kb) => `<style>body{font:15px system-ui;margin:24px}td{padding:6px}</style><h2>${name}</h2><img src="${shot(kb * 0.7, kb)}" alt=""><table>${
  Array.from({ length: 40 }, (_, i) => `<tr><td>Shelf ${i}</td><td>${said(1)}</td></tr>`).join('')}</table>`;
const GRAPH = { kind: 'mermaid', text: `flowchart TD\n${Array.from({ length: 24 }, (_, i) => `  A${i}[Shelf ${i} is read] -->|then| B${i}{Is it full?}\n  B${i} --> A${i + 1}`).join('\n')}` };
const mock = html => ({ kind: 'html', html });
const notes = (n, count, size) => Array.from({ length: count }, (_, i) => ({ kind: 'markdown', title: `Part ${i + 1} of ${n}`, text: `## Shelf ${i}\n\n${said(size)}\n\n- one\n- two` }));

function boardOf(rounds, title, blocks, mission) {
  const board = createBoard({ title: `${title} 1`, blocks: blocks(1), ...(mission ? { mission } : {}) });
  for (let n = 1; ; n += 1) {
    applySubmit(board, { action: 'send', comments: [], answers: board.blocks.filter(b => b.kind === 'question' && b.round === n).map(b => ({ id: b.id, status: 'answered', choice: b.options[0].label })) }, n);
    if (n === rounds) return board;
    addRound(board, { title: `${title} ${n + 1}`, blocks: blocks(n + 1) });
  }
}

/** Fills `home`: the mission SHELVES, whose rounds lie on eight boards as unevenly as the one
 * measured, the mission ATTIC on the large board, and the small boards and missions round them. */
function generate(home) {
  const strip = (count, kb) => ({ kind: 'strip', title: 'The shelves', shots: Array.from({ length: count }, (_, i) => ({ title: `Shelf ${i + 1}`,
    before: mock(`<img src="${shot(kb, i)}">`), after: mock(`<img src="${shot(kb, i + 1)}">`) })) });
  const long = n => {
    if (n === 26 || n === 27) return [...notes(n, 9, 6), GRAPH,
      ...[80, 70, 120, 150, 50, 50, 90].map((kb, i) => ({ kind: 'compare', title: `Shelf ${i}`, left: { label: 'Now', block: mock(page('Now', kb)) }, right: { label: 'Then', block: mock(page('Then', kb)) } })),
      { kind: 'html', html: page('The catalogue', 90) }, { kind: 'html', html: page('The attic', 150) }, ask(n, 1)];
    return [...notes(n, n % 9 === 0 ? 11 : 1, 10), ask(n, 1), ask(n, 2), ...(n % 3 ? [] : [ask(n, 3)])];
  };
  const large = n => {
    const strips = { 1: [3, 60], 6: [26, 80], 17: [30, 85], 22: [22, 75] };
    if (n === 3 || n === 5) return [{ kind: 'html', html: page('The plan', 2600) }];
    return [...notes(n, strips[n] ? 5 : 1, 15), ...(strips[n] ? [GRAPH, strip(...strips[n])] : []), ask(n, 1), ask(n, 2)];
  };
  const store = (key, title, boards, phase, released = false) => {
    boards.forEach(b => writeBoard(b, home));
    const at = new Date(Date.now() - (released ? 20 * 86400_000 : 0)).toISOString(), state = released ? 'released' : 'working';
    writeMission({ key, title, phase, state, ...(released ? { releasedAt: at } : {}), createdAt: at, updatedAt: at, prs: [], orders: [], history: [{ at, phase, state }],
      boards: boards.map(b => ({ id: b.id, url: `http://127.0.0.1/b/${b.id}`, at })) }, home);
  };
  const small = n => [...notes(n, 2, 8), ask(n, 1)];
  for (let i = 0; i < 700; i += 1) {
    const board = boardOf(1 + i % 5, `Book ${i}: round`, small);
    if (i % 3) writeBoard(board, home); else store(`BOOK_${i}`, `Book ${i} is bound again`, [board], 'grill', i > 60);
  }
  // Written last, as work in hand is.
  store('SHELVES', 'A loan is never lost', [1, 1, 9, 1, 2, 1, 2].map((rounds, i) => boardOf(rounds, `Shelf ${i}: round`, small, 'SHELVES'))
    .concat(boardOf(60, 'Shelves: round', long, 'SHELVES')), 'direct');
  store('ATTIC', 'The attic is counted', [boardOf(23, 'Attic: round', large, 'ATTIC')], 'direct');
}

/** What to measure on the store at `home`: the mission with the most rounds, its board with
 * the most, and the largest board, each board with its last round and the heaviest other. */
function subjects(home) {
  const read = (dir, f) => JSON.parse(readFileSync(path.join(home, dir, f), 'utf8'));
  const files = dir => readdirSync(path.join(home, dir)).filter(f => f.endsWith('.json'));
  const boards = new Map();
  let largest = null;
  for (const f of files('boards')) {
    const { id, rounds, blocks } = read('boards', f), bytes = statSync(path.join(home, 'boards', f)).size;
    const last = rounds.length;
    const heavy = rounds.map(r => ({ n: r.n, size: r.n >= last - 1 ? 0 : JSON.stringify(blocks.filter(b => b.round === r.n)).length })).sort((a, b) => b.size - a.size)[0];
    boards.set(id, { id, last, heavy: heavy.n, bytes });
    if (!largest || bytes > largest.bytes) largest = boards.get(id);
  }
  const missions = files('missions').map(f => read('missions', f)).map(m => {
    const of = (m.boards || []).map(b => boards.get(b.id)).filter(Boolean);
    return { key: m.key, boards: of, rounds: of.reduce((n, b) => n + b.last, 0) };
  });
  const mission = missions.sort((a, b) => b.rounds - a.rounds)[0];
  return { mission, long: [...mission.boards].sort((a, b) => b.last - a.last)[0], largest, count: boards.size };
}

// --- the page --------------------------------------------------------------------------------

// Run before the page's own scripts. `__cbDrawn(n)` answers a promise for the moment round `n`
// (null for the one the page opens on, or a page of no rounds) is on screen with every stage in
// the window loaded and every diagram drawn, as milliseconds since the page began.
const WATCH = `(function () {
  var loaded = new WeakSet();
  document.addEventListener('load', function (ev) {
    var f = ev.target;
    if (f && f.tagName === 'IFRAME' && (f.hasAttribute('srcdoc') || f.src)) loaded.add(f);
  }, true);
  function inWindow(el) {
    var r = el.getBoundingClientRect();
    return r.width > 0 && r.height > 0 && r.bottom > 0 && r.top < innerHeight && r.right > 0 && r.left < innerWidth;
  }
  function drawn(n) {
    if (document.readyState === 'loading' || !document.body) return false;
    var round = document.querySelector('.round.round-current');
    if (n !== null && (!round || round.getAttribute('data-round') !== String(n))) return false;
    var frames = document.querySelectorAll('iframe.html-stage'), graphs = document.querySelectorAll('pre.mermaid');
    for (var i = 0; i < frames.length; i++) if (inWindow(frames[i]) && !loaded.has(frames[i])) return false;
    for (var j = 0; j < graphs.length; j++) if (inWindow(graphs[j]) && !graphs[j].querySelector('svg')) return false;
    return [].every.call(document.images, function (img) { return img.complete || !inWindow(img); });
  }
  window.__cbDrawn = function (n) {
    return new Promise(function (resolve) {
      (function again() {
        if (drawn(n)) return requestAnimationFrame(function () { setTimeout(function () { resolve(performance.now()); }, 0); });
        requestAnimationFrame(again);
      })();
    });
  };
  window.__cbOpened = null;
  requestAnimationFrame(function () { window.__cbDrawn(null).then(function (at) { window.__cbOpened = at; }); });
  window.__cbFlip = function (n) {
    var from = performance.now();
    location.hash = '#round:' + n;
    return window.__cbDrawn(n).then(function (at) { return at - from; });
  };
})();`;

const OPENED = `(function () {
  var nav = performance.getEntriesByType('navigation')[0], paint = performance.getEntriesByName('first-contentful-paint')[0];
  return { first: nav.responseStart, paint: paint ? paint.startTime : null, load: nav.loadEventEnd, drawn: window.__cbOpened, kb: Math.round(nav.decodedBodySize / 1024) };
})()`;

const median = list => [...list].sort((a, b) => a - b)[Math.floor((list.length - 1) / 2)];
const told = list => `${Math.round(median(list))} (${Math.round(Math.min(...list))} to ${Math.round(Math.max(...list))})`;

/** The other version's code as a folder: `--against` itself, or that commit's files. */
function otherCode() {
  const against = arg('--against', 'origin/main');
  if (existsSync(path.join(against, 'bin', 'daemon.mjs'))) return path.resolve(against);
  const root = scratchDir('cb-speed-code-');
  const files = execFileSync('git', ['archive', '--format=tar', against, 'bin', 'src', 'package.json'], { cwd: repoRoot, maxBuffer: 256 * 1024 * 1024 });
  execFileSync('tar', ['-xf', '-', '-C', root], { input: files });
  return root;
}

async function main() {
  const store = arg('--store', null) || scratchDir('cb-speed-store-');
  if (!args.includes('--store')) generate(store);
  const { mission, long, largest, count } = subjects(store);
  console.log(`# ${count} boards; the mission: ${mission.rounds} rounds on ${mission.boards.length}; the largest board: ${(largest.bytes / 1e6).toFixed(1)} MB, ${largest.last} rounds`);
  const sides = [{ name: 'then', root: otherCode() }, { name: 'now', root: repoRoot }];
  for (const side of sides) {
    side.home = scratchDir(`cb-speed-${side.name}-`);
    for (const dir of ['boards', 'missions', 'pages']) {
      if (existsSync(path.join(store, dir))) cpSync(path.join(store, dir), path.join(side.home, dir), { recursive: true, preserveTimestamps: true, mode: constants.COPYFILE_FICLONE });
    }
  }
  const boot = async side => {
    const from = performance.now();
    side.daemon = await startScratchDaemon(`cb-speed-${side.name}`, { root: side.root, home: side.home });
    side.origin = `http://127.0.0.1:${await side.daemon.port()}`;
    side.startedMs = performance.now() - from;
  };
  const flips = board => [
    ['its heaviest round', board.heavy], ['one back', board.last - 1], ['the heaviest again', board.heavy],
  ];
  const scenes = [
    { name: 'the mission', path: `/track/${mission.key}` },
    { name: 'its longest board', path: `/b/${long.id}`, flips: flips(long) },
    { name: 'the largest board', path: `/b/${largest.id}`, flips: flips(largest) },
    { name: 'Flow', path: '/' },
    { name: 'Boards', path: '/boards' },
    { name: 'a search', path: '/boards?q=attic' },
  ];

  await withChrome({ tag: 'cb-speed' }, async ({ send, onEvent }) => {
    const numbers = new Map();
    const keep = (what, side, ms) => {
      if (!numbers.has(what)) numbers.set(what, { then: [], now: [] });
      numbers.get(what)[side.name].push(ms);
    };
    const slower = ({ then, now }) => isSlower(median(now), median(then)) && isSlower(Math.min(...now), Math.min(...then));
    const slowerOf = names => [...numbers].some(([what, of]) => names.some(name => what.startsWith(name)) && slower(of));
    const FIRST = 'the first page, from the daemon\'s start';
    const visit = async (scene, side, kind) => {
      const tab = await openTab(send, onEvent, `${side.origin}${scene.path}`, sessionToken(side.daemon.secret), {
        width: 1288, height: 900, theme: 'light', expr: '1',
        prepare: async sp => {
          if (kind === 'cold' || kind === 'at once') await sp('Network.clearBrowserCache');
          await sp('Page.addScriptToEvaluateOnNewDocument', { source: WATCH });
        },
      });
      try {
        await send('Target.activateTarget', { targetId: tab.targetId });
        const opened = await tab.until(`window.__cbOpened && (${OPENED})`, 'the page drawn');
        if (kind === 'at once') { keep(`${FIRST}: drawn`, side, side.startedMs + opened.drawn); return; }
        if (kind === 'filling') return;
        keep(`${scene.name}, ${kind}: drawn`, side, opened.drawn);
        keep(`${scene.name}, ${kind}: first byte`, side, opened.first);
        if (kind === 'warm') for (const [i, [what, n]] of (scene.flips || []).entries()) {
          if (i) await tab.quiet();
          const ms = await tab.sp('Runtime.evaluate', { expression: `window.__cbFlip(${n})`, awaitPromise: true, returnByValue: true });
          keep(`${scene.name}, to ${what}`, side, ms.result.value);
        }
      } finally {
        await tab.close();
      }
    };

    const turns = run => (run % 2 ? sides : [...sides].reverse());
    try {
      const cold = [FIRST, ...scenes.slice(0, 3).map(scene => `${scene.name}, cold`)];
      for (let run = 0; run < COLD || (run < COLD + MORE && slowerOf(cold)); run += 1) for (const side of turns(run)) {
        await side.daemon?.stop();
        await boot(side);
        const three = scenes.slice(0, 3), first = three.splice(run % 3, 1)[0];
        await visit(first, side, 'at once');
        await sleep(SETTLED_MS);
        for (const scene of three) await visit(scene, side, 'cold');
      }
      // The last cold page emptied the cache both versions share: one page a version fills it.
      for (const side of sides) await visit(scenes[1], side, 'filling');
      for (let run = 0; run < RUNS + MORE; run += 1) {
        const due = run < RUNS ? scenes : scenes.filter(scene => slowerOf([`${scene.name}, warm`, `${scene.name}, to`]));
        for (const scene of due) for (const side of turns(run)) await visit(scene, side, 'warm');
      }
    } finally {
      for (const side of sides) await side.daemon?.stop();
    }

    for (const [what, { then, now }] of numbers) {
      await row(what, note => {
        note(`${told(now)} ms, was ${told(then)}`);
        assert.ok(!slower({ then, now }), `${Math.round(median(now))} ms, was ${Math.round(median(then))}`);
      });
    }
  });
}

runMain('browser-check-speed', main);
