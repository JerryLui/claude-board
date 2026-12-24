import assert from 'node:assert/strict';
import { writeFileSync } from 'node:fs';
import { sessionToken } from '../src/secret.mjs';
import { NUMBER_OFF, png, runMain, sleep } from './support.mjs';
import { clickAt, guardRun, openPhone, openTab, postJson, pressKey, pressMock, requireChrome, row, startScratchDaemon, withChrome } from './browser-support.mjs';

guardRun('browser-check-strip', { deadlineMs: 240000 });

const shotArg = process.argv.find(a => a.startsWith('--shot='));
const SHOT_FILE = shotArg ? shotArg.slice('--shot='.length) : null;

const HEIGHTS = [800, 4000, 212];
const TINTS = [[220, 239, 223], [219, 227, 241], [241, 228, 214]];
const PICTURES = HEIGHTS.map((h, i) => png(1280, h, TINTS[i]));
const THUMB = png(160, 100, [45, 58, 79]);
const screen = i => ({ kind: 'html', html: `<img src="${PICTURES[i % 3]}" width="1280" height="${HEIGHTS[i % 3]}" alt="" style="display:block;max-width:100%;height:auto">` });
const TALL_BEFORE = 900;
const tall = (text, height) => ({ kind: 'html', html: `<div style="height:${height}px;display:flex;align-items:center;justify-content:center;font:600 16px/1.4 sans-serif;background:#f1e4d6">${text}</div>` });
const plain = text => ({ kind: 'html', html: `<div style="height:220px;display:flex;align-items:center;justify-content:center;font:600 16px/1.4 sans-serif;background:#dbe3f1">${text}</div>` });
const SHOTS = Array.from({ length: 15 }, (_, i) => ({
  title: `Screen ${i + 1}`,
  ...(i < 12 && { thumb: THUMB }),
  ...(i === 1 && { summary: 'The save button moved to the foot.' }),
  after: screen(i),
  ...(i === 0 && { before: plain('Screen 1 before') }),
  ...(i === 8 && { before: tall('Screen 9 before', TALL_BEFORE) }),
}));
const STRIP = { kind: 'strip', title: 'Pictures', shots: SHOTS };
const TARGET = { kind: 'html', html: '<div style="height:220px;display:flex;align-items:center;justify-content:center;font:600 16px/1.4 sans-serif;background:#dbe3f1"><b>Target</b></div>' };
const SENT_STRIP = { kind: 'strip', title: 'Sent pictures', shots: [{ title: 'Plain', after: plain('Plain') }, { title: 'Pinned', after: TARGET }] };
const TALL_AFTER = 1400;
const GROW_FROM = 200;
const GROW_STEP = 40;
const TALL_GROW_FROM = 900;
const TALL_GROW_STEP = 300;
const growing = (from, step) => ({ kind: 'html', html: `<div id="rows" style="font:600 16px/1.4 sans-serif;background:#dbe3f1"><div style="height:${from}px">Grows</div></div><script>addEventListener('message', function (e) { if (e.data !== 'grow') return; var r = document.createElement('div'); r.style.height = '${step}px'; r.textContent = 'row'; document.getElementById('rows').appendChild(r); });</script>` });
const WIDE_CONTENT = 960;
const WINDOW_TALL = 700;
const GROW = `document.querySelector('.round-current .strip-shot-current iframe.html-stage').contentWindow.postMessage('grow', '*')`;
const EDGES = { kind: 'strip', title: 'Edges', shots: [
  { title: 'Window-sized', after: { kind: 'html', html: '<style>body { margin: 8px !important; min-height: 100vh; background: #dbe3f1; }</style><p>Sized to its window</p>' } },
  { title: 'Commented', after: tall('<b>Commented</b>', TALL_AFTER) },
  { title: 'Growing', after: growing(GROW_FROM, GROW_STEP) },
  { title: 'Tall, growing', after: growing(TALL_GROW_FROM, TALL_GROW_STEP) },
  { title: 'Window-sized, wide', after: { kind: 'html', html: `<div style="width:${WIDE_CONTENT}px">Wider than the frame under 1000px</div><style>body { margin: 8px !important; min-height: 100vh; background: #dbe3f1; }</style>` } },
  { title: 'Window-sized, commented', after: { kind: 'html', html: `<div style="height:${WINDOW_TALL}px"><b>Window-sized, commented</b></div><style>body { margin: 8px !important; min-height: 100vh; background: #f1e4d6; }</style>` } },
] };
const QUESTION = { kind: 'question', prompt: 'Merge?', widget: 'single', options: [{ label: 'Merge' }, { label: 'Hold' }] };

const MEASURE = `(function () {
  function box(el) { if (!el) return null; var r = el.getBoundingClientRect(); return { left: r.left, right: r.right, top: r.top, bottom: r.bottom, width: r.width, height: r.height }; }
  function shows(el) { return !!el && el.checkVisibility({ checkVisibilityCSS: true }); }
  var current = document.querySelector('.round-current');
  var strip = document.querySelector('.round-current .strip-block');
  if (!strip) return { round: current ? Number(current.getAttribute('data-round')) : null };
  var shots = [].slice.call(strip.querySelectorAll('.strip-shot'));
  var shown = shots.filter(shows);
  var one = shown.length === 1 ? shown[0] : null;
  var frame = one ? one.querySelector('.stage-wrap iframe.html-stage') : null;
  var block = frame ? frame.closest('.html-block') : null;
  var before = one ? one.querySelector('details.strip-before') : null;
  var beforeFrame = before ? before.querySelector('iframe.html-stage') : null;
  return {
    round: current ? Number(current.getAttribute('data-round')) : null,
    title: (strip.querySelector('.card-head .card-title') || {}).textContent || '',
    shown: shown.map(function (s) { return Number(s.getAttribute('data-shot')); }),
    at: shows(strip.querySelector('.strip-nav')) ? strip.querySelector('.strip-at').textContent : null,
    frame: frame ? { box: box(frame), reported: frame.__cbStageContentH || 0, classes: block.className, foldBar: shows(block.querySelector('.stage-fold')) } : null,
    before: before ? { open: before.open, stage: box(beforeFrame), reported: beforeFrame.__cbStageContentH || 0, classes: beforeFrame.closest('.html-block').className } : null,
    nav: shows(strip.querySelector('.strip-nav')),
    navBox: box(strip.querySelector('.strip-nav')),
    headRow: one ? box(one.querySelector('.html-block > .card-head > .strip-shot-title')) : null,
    comment: shows(strip.querySelector('.comment-btn')) ? box(strip.querySelector('.strip-bar > .comment-btn')) : null, comments: strip.querySelectorAll('.comment-btn').length,
    jumpRow: shows(strip.querySelector('.strip-jumps')),
    small: [].slice.call(strip.querySelectorAll('.strip-step, .strip-jump, .comment-btn')).map(box).filter(function (b) { return b.width < 44 || b.height < 44; }),
    jumpBox: box(strip.querySelector('.strip-jumps')),
    jumps: [].slice.call(strip.querySelectorAll('.strip-jump')).map(function (j) {
      return {
        n: j.querySelector('.strip-jump-n').textContent,
        img: !!j.querySelector('img.strip-jump-thumb'),
        chip: j.classList.contains('strip-jump-chip'),
        current: j.getAttribute('aria-current') === 'true',
        seen: shows(j.querySelector('.strip-jump-seen')),
        notes: shows(j.querySelector('.strip-jump-notes')) ? j.querySelector('.strip-jump-notes').textContent : '',
        label: j.getAttribute('aria-label'),
        inRow: (function () { var r = j.parentElement.getBoundingClientRect(), b = j.getBoundingClientRect(); return b.left >= r.left - 1 && b.right <= r.right + 1; })(),
      };
    }),
    shots: shown.map(function (s) { return box(s); }),
    row: box(strip.querySelector('.strip-row')),
    focus: document.activeElement === strip ? 'strip' : document.activeElement && document.activeElement.closest('.strip-block') ? 'in-strip' : 'outside',
    blocks: shots.map(function (s) { return s.querySelector('.html-block').className.split(" ").filter(function (c) { return c === "stage-folded" || c === "stage-opened"; }).join(' '); }),
    page: { scrollWidth: document.documentElement.scrollWidth, clientWidth: document.documentElement.clientWidth },
  };
})()`;

async function settle(tab) {
  let last = null;
  let since = Date.now();
  const deadline = Date.now() + 20000;
  for (;;) {
    await sleep(100);
    const now = JSON.stringify(await tab.evalPage(MEASURE));
    if (now !== last) { last = now; since = Date.now(); } else if (Date.now() - since >= 600) return JSON.parse(now);
    if (Date.now() >= deadline) throw new Error('layout never held still');
  }
}

async function centreOf(tab, expr) {
  return tab.evalPage(`(function () {
    var el = ${expr};
    el.scrollIntoView({ block: 'center' });
    var r = el.getBoundingClientRect();
    return { x: r.left + r.width / 2, y: r.top + r.height / 2 };
  })()`);
}

const SHOWN = `document.querySelector('.round-current .strip-shot.strip-shot-current')`;
const click = async (tab, expr) => { await clickAt(tab, await centreOf(tab, expr)); return settle(tab); };
const step = (tab, dir) => click(tab, `document.querySelector('.round-current .strip-nav .strip-step[data-strip-step="${dir}"]')`);
const jump = (tab, n) => click(tab, `document.querySelector('.round-current .strip-jump[data-shot="${n}"]')`);
const near = (a, b, slack) => Math.abs(a - b) <= slack;

/** Every scroll position from the strip's first pixel in the window to its last, 90px
 * apart: how much of the strip shows between the header and the bar at the bottom, and
 * which of its controls do not, each read by what a press at its middle would land on. */
const SWEEP = `(function () {
  var strip = document.querySelector('.round-current .strip-block');
  var bar = strip.querySelector('.strip-bar');
  var named = [['previous', strip.querySelector('.strip-step')], ['next', strip.querySelectorAll('.strip-step')[1]], ['count', strip.querySelector('.strip-at')], ['jump row', strip.querySelector('.strip-jump[aria-current="true"]')]];
  var over = [].slice.call(document.querySelectorAll('.board-head, .back-to-index, .corner-more-btn')).filter(function (el) { return /fixed|sticky/.test(getComputedStyle(el).position); });
  window.scrollTo(0, 0);
  var start = strip.getBoundingClientRect().top - innerHeight;
  var end = strip.getBoundingClientRect().bottom;
  var rest = bar.getBoundingClientRect().bottom - strip.getBoundingClientRect().top;
  var seen = { positions: 0, hidden: [] };
  for (var y = Math.max(0, Math.ceil(start)); y < end; y += 90) {
    window.scrollTo(0, y);
    var top = Math.max.apply(null, [0].concat(over.map(function (el) { return el.getBoundingClientRect().bottom; })));
    var floor = Math.min(innerHeight, document.querySelector('.send-bar').getBoundingClientRect().top);
    var s = strip.getBoundingClientRect();
    var shows = Math.min(s.bottom, floor) - Math.max(s.top, top);
    if (shows < (s.top >= top ? rest : bar.getBoundingClientRect().height)) continue;
    seen.positions++;
    named.forEach(function (n) {
      var r = n[1].getBoundingClientRect();
      var hit = document.elementFromPoint(r.left + r.width / 2, r.top + r.height / 2);
      if (r.top < top || r.bottom > floor || !(hit === n[1] || n[1].contains(hit))) seen.hidden.push([scrollY, n[0], r.top, r.bottom]);
    });
  }
  return seen;
})()`;

async function assertControlsInView(tab, note) {
  await jump(tab, 2);
  const m = await settle(tab);
  assert.deepEqual(m.shown, [2]);
  const seen = await tab.evalPage(SWEEP);
  note(`${seen.positions} scroll positions over a ${Math.round(m.frame.box.height)}px screen`);
  assert.ok(seen.positions > 8, `setup: the strip is longer than the window, ${seen.positions} positions`);
  assert.deepEqual(seen.hidden, [], 'the controls out of view or covered, by scroll position');
}

async function stillPin(tab) {
  let last = null;
  let since = Date.now();
  const deadline = Date.now() + 20000;
  for (;;) {
    await sleep(100);
    const now = JSON.stringify(await tab.evalPage(`(function () { var pin = document.querySelector('.round-current .strip-shot-current .anchor-pin'); return { left: parseFloat(pin.style.left), top: parseFloat(pin.style.top) }; })()`));
    if (now !== last) { last = now; since = Date.now(); } else if (Date.now() - since >= 600) return JSON.parse(now);
    if (Date.now() >= deadline) throw new Error('the pin never held still');
  }
}

function assertDrawnWhole(f, label) {
  assert.ok(f.box.height >= f.reported + 2 - 0.5, `${label}: the frame is ${f.box.height}px for a ${f.reported}px shot`);
  assert.deepEqual(f.classes.split(/\s+/).filter(c => /^stage-(folded|scrolls)$/.test(c)), [], `${label}: neither folded nor scrolling inside`);
}

function assertWhole(m, height, label) {
  const f = m.frame;
  const drawn = (f.box.width - 2) * height / 1280;
  assert.ok(near(f.reported, drawn, 2), `${label}: the shot reports ${f.reported}px tall, its picture drawn inside a ${f.box.width}px frame is ${drawn.toFixed(1)}px`);
  assert.ok(f.box.height >= f.reported + 2 - 0.5, `${label}: the frame is ${f.box.height}px for a ${f.reported}px shot`);
  assert.equal(f.foldBar, false, `${label}: no fold bar`);
  assert.deepEqual(f.classes.split(/\s+/).filter(c => /^stage-(folded|opened|scrolls)$/.test(c)), [], `${label}: neither folded nor scrolling inside`);
}

async function main() {
  requireChrome('browser-check-strip');
  const daemon = await startScratchDaemon('cb-strip');
  try {
    const port = await daemon.port();
    const origin = `http://127.0.0.1:${port}`;
    const first = await postJson(`${origin}/api/board`, { title: 'strip browser check: ready to build', blocks: [SENT_STRIP, QUESTION] }, daemon.secret);
    await postJson(`${origin}/api/board/${first.boardId}/submit`, { action: 'send', round: 1, answers: [{ id: 'q1', status: 'answered', choice: 'Merge', note: '' }], comments: [{ blockId: 'h2', anchor: { kind: 'dom', ref: '1.1', hint: 'Target' }, text: 'here' }] }, daemon.secret);
    const second = await postJson(`${origin}/api/board`, { boardId: first.boardId, title: 'strip browser check: ready to build', blocks: [STRIP, QUESTION] }, daemon.secret);
    assert.equal(second.round, 2, `setup: the strip is round 2: ${JSON.stringify(second)}`);
    const url = `${origin}${new URL(first.url).pathname}`;
    const edges = await postJson(`${origin}/api/board`, { title: 'strip edges: ready to build', blocks: [EDGES, QUESTION] }, daemon.secret);
    await postJson(`${origin}/api/board/${edges.boardId}/submit`, { action: 'send', round: 1, answers: [{ id: 'q1', status: 'answered', choice: 'Hold', note: '' }], comments: [{ blockId: 'h2', anchor: { kind: 'dom', ref: '1.1', hint: 'Commented' }, text: 'keep in view' }, { blockId: 'h6', anchor: { kind: 'dom', ref: '1.1', hint: 'Window-sized, commented' }, text: 'keep in view too' }] }, daemon.secret);
    const edgesUrl = `${origin}${new URL(edges.url).pathname}`;
    // A named round's header is lower than an ordinary board's.
    const named = await postJson(`${origin}/api/board`, { title: 'strip under a low header', blocks: [{ kind: 'html', page: 'landing', html: '<p style="height:300px">Top</p>' }, STRIP, QUESTION] }, daemon.secret);
    const namedUrl = `${origin}${new URL(named.url).pathname}`;
    await withChrome({ tag: 'cb-strip' }, async ({ send, onEvent }) => {
      const cookie = sessionToken(daemon.secret);

      const desk = await openTab(send, onEvent, url, cookie, { width: 1440, height: 1000, theme: 'light', expr: 'true' });
      try {
        await desk.evalPage(`document.documentElement.style.scrollBehavior = 'auto'`);
        let m = await settle(desk);
        await row('at 1440px the strip shows one screen, its 1280px shot drawn at least 1000px wide and whole', () => {
          assert.equal(m.round, 2);
          assert.deepEqual(m.shown, [1]);
          assert.equal(m.at, '1 of 15');
          assert.ok(m.frame.box.width >= 1000, `the shot draws ${m.frame.box.width}px wide`);
          assertWhole(m, 800, 'screen 1');
          assert.equal(m.nav, true, 'one previous, count and next on the strip');
          const title = m.headRow;
          assert.ok(m.navBox.right <= m.jumpBox.left, `previous, count and next, then the jump row: ${JSON.stringify([m.navBox, m.jumpBox])}`);
          assert.ok(near(m.navBox.top + m.navBox.height / 2, m.jumpBox.top + m.jumpBox.height / 2, 3), 'on one line');
          assert.ok(Math.max(m.navBox.bottom, m.jumpBox.bottom) <= title.top, `over the screen's own title: ${JSON.stringify(m.headRow)}`);
          assert.equal(m.comments, 1, 'one Comment for the strip');
          assert.ok(m.jumpBox.right <= m.comment.left && near(m.jumpBox.top + m.jumpBox.height / 2, m.comment.top + m.comment.height / 2, 3), `Comment ends the controls' line: ${JSON.stringify([m.jumpBox, m.comment])}`);
          assert.ok(m.page.scrollWidth <= m.page.clientWidth, 'the page never scrolls sideways');
        });

        await row('previous and next step the screens, wrap at both ends, and the count reads "n of 15"', async () => {
          const seen = [];
          m = await step(desk, -1);
          seen.push([m.shown, m.at]);
          m = await step(desk, 1);
          seen.push([m.shown, m.at]);
          m = await step(desk, 1);
          m = await step(desk, 1);
          seen.push([m.shown, m.at]);
          assert.deepEqual(seen, [[[15], '15 of 15'], [[1], '1 of 15'], [[3], '3 of 15']]);
        });

        await row('a screen hidden since load draws whole when shown, past the 600px fold, and again after the window changed width while it was hidden', async () => {
          m = await step(desk, -1);
          assert.deepEqual(m.shown, [2]);
          assertWhole(m, HEIGHTS[1], 'screen 2 first shown');
          assert.ok(m.frame.box.height > 3000, `screen 2 stands ${m.frame.box.height}px`);
          m = await step(desk, 1);
          await desk.sp('Emulation.setDeviceMetricsOverride', { width: 1200, height: 1000, deviceScaleFactor: 1, mobile: false });
          m = await step(desk, -1);
          assert.deepEqual(m.shown, [2]);
          assertWhole(m, HEIGHTS[1], 'screen 2 shown again at 1200px');
          await desk.sp('Emulation.setDeviceMetricsOverride', { width: 1440, height: 1000, deviceScaleFactor: 1, mobile: false });
          m = await settle(desk);
          assertWhole(m, HEIGHTS[1], 'screen 2 back at 1440px');
        });

        for (const [width, height] of [[1440, 1000], [1288, 800], [820, 1100]]) {
          await row(`at ${width}px, previous, next, the count and the jump row stay in view and unobstructed at every scroll position that shows the strip, a tall screen in it`, async note => {
            await desk.sp('Emulation.setDeviceMetricsOverride', { width, height, deviceScaleFactor: 1, mobile: false });
            try { await assertControlsInView(desk, note); } finally {
              await desk.sp('Emulation.setDeviceMetricsOverride', { width: 1440, height: 1000, deviceScaleFactor: 1, mobile: false });
              await settle(desk);
            }
          });
        }

        for (const [width, height] of [[1288, 800], [820, 1100]]) {
          await row(`at ${width}px the stuck controls stand right under a named round's header, nothing of the page between the two, and still do once another screen is picked far down one`, async note => {
            const tab = await openTab(send, onEvent, namedUrl, cookie, { width, height, theme: 'light', expr: 'true' });
            const stand = () => tab.evalPage(`(function () {
              var bar = document.querySelector('.round-current .strip-bar').getBoundingClientRect(), row = document.querySelector('.round-current .strip-row').getBoundingClientRect();
              return { head: document.querySelector('.board-head').getBoundingClientRect().bottom, top: bar.top, left: bar.left, width: bar.width, row: row.top };
            })()`);
            const under = s => assert.ok(s.top <= s.head && s.top > s.head - 12, `the controls' bar starts at ${s.top}px under a header ending at ${s.head}px`);
            try {
              await tab.evalPage(`document.documentElement.style.scrollBehavior = 'auto'`);
              await settle(tab);
              await jump(tab, 5);
              await jump(tab, 2);
              await tab.evalPage(`document.querySelector('.round-current .strip-row').scrollIntoView(); window.scrollBy(0, 1000)`);
              await settle(tab);
              const s = await stand();
              note(`header to ${s.head}px, controls from ${s.top}px`);
              assert.ok(s.row < -500, `setup: the screen passes under, its top at ${s.row}px`);
              under(s);
              const between = async shown => {
                await tab.evalPage(`document.querySelector('.round-current .strip-row').style.visibility = '${shown ? '' : 'hidden'}'`);
                await settle(tab);
                return (await tab.sp('Page.captureScreenshot', { format: 'png', clip: { x: s.left + 2, y: await tab.evalPage('window.pageYOffset') + s.head - 16, width: s.width - 4, height: 20, scale: 1 } })).data;
              };
              const [without, withIt] = [await between(false), await between(true)];
              assert.ok(without === withIt, 'the screen shows between the header and the controls');
              await tab.evalPage(`document.querySelector('.round-current .strip-jump[data-shot="5"]').click()`);
              assert.deepEqual((await settle(tab)).shown, [5]);
              under(await stand());
            } finally { await tab.close(); }
          });
        }

        await row('next pressed far down a tall screen opens the next one on its own top, right under the controls', async () => {
          m = await jump(desk, 2);
          await desk.evalPage(`document.querySelector('.round-current .strip-shot-current').scrollIntoView(); window.scrollBy(0, 2000)`);
          m = await settle(desk);
          assert.ok(m.shots[0].top < -1500, `setup: the screen's top is ${m.shots[0].top}px down the window`);
          await clickAt(desk, { x: m.navBox.right - 18, y: m.navBox.top + m.navBox.height / 2 });
          m = await settle(desk);
          assert.deepEqual(m.shown, [3]);
          assert.ok(m.headRow.top >= m.navBox.bottom && m.headRow.top < m.jumpBox.bottom + 40, `its title stands at ${m.headRow.top}px, the controls end at ${m.jumpBox.bottom}px`);
          await jump(desk, 2);
        });

        await row('the controls wear a ground of their own only while a screen passes behind them', async () => {
          const ground = async y => {
            await desk.evalPage(`window.scrollTo(0, ${y})`);
            await settle(desk);
            return desk.evalPage(`(function () { var bar = document.querySelector('.round-current .strip-bar'); return [getComputedStyle(bar).backgroundColor === 'rgba(0, 0, 0, 0)', bar.getBoundingClientRect().bottom > document.querySelector('.round-current .strip-row').getBoundingClientRect().top]; })()`);
          };
          await jump(desk, 2);
          assert.deepEqual([await ground(0), await ground(500), await ground(0)], [[true, false], [false, true], [true, false]]);
        });

        await row('the jump row holds one entry per screen in order, a picture where the shot carries a thumb and a numbered chip where not, the current one marked', async () => {
          m = await jump(desk, 9);
          assert.deepEqual(m.shown, [9]);
          assert.equal(m.at, '9 of 15');
          assert.equal(m.jumpRow, true);
          assert.deepEqual(m.jumps.map(j => [j.n, j.img, j.chip]), SHOTS.map((s, i) => [String(i + 1), i < 12, i >= 12]));
          assert.deepEqual(m.jumps.map((j, i) => j.current ? i + 1 : 0).filter(Boolean), [9]);
        });

        await row('the shown screen\'s Before opens under its click, and a comment on its after and its before counts 2 on its jump entry; the screens opened in this tab are ticked', async () => {
          assert.equal(m.before.open, false, 'the before starts folded');
          m = await click(desk, `${SHOWN}.querySelector('details.strip-before > summary')`);
          assert.equal(m.before.open, true);
          assert.ok(m.before.stage.top >= m.frame.box.bottom, `the before starts at ${m.before.stage.top}px, under its after ending at ${m.frame.box.bottom}px`);
          assert.ok(near(m.before.reported, TALL_BEFORE, 1), `setup: the before reports ${m.before.reported}px, past the 600px fold`);
          assert.ok(m.before.stage.height >= m.before.reported + 2 - 0.5, `the before draws whole: ${m.before.stage.height}px for ${m.before.reported}px`);
          assert.deepEqual(m.before.classes.split(/\s+/).filter(c => /^stage-(folded|opened|scrolls)$/.test(c)), [], 'the before neither folds nor scrolls inside');
          await desk.evalPage(`document.querySelector('.round-current .strip-bar .comment-btn').click()`);
          assert.equal(await desk.evalPage(`document.activeElement.closest('.comment-form.open').closest('.html-block') === document.querySelector('.round-current .strip-shot-current > .html-block')`), true, 'Comment from the keyboard opens on the screen in view');
          const add = side => desk.evalPage(`(function () {
            var form = document.querySelector('${side} .comment-form.open');
            form.querySelector('input[type=text]').value = 'check this';
            form.requestSubmit();
          })()`);
          await add('.round-current .strip-shot-current > .html-block');
          const BEFORE = '.round-current .strip-shot-current details.strip-before .html-block';
          await desk.evalPage(`document.querySelector('${BEFORE} iframe').scrollIntoView({ block: 'center', behavior: 'instant' })`);
          await desk.quiet();
          await pressMock(desk, await desk.evalPage(`(function () { var r = document.querySelector('${BEFORE} iframe').getBoundingClientRect(); return { x: r.left + r.width / 2, y: innerHeight / 2 }; })()`));
          await desk.until(`document.querySelector('${BEFORE} .comment-form.open')`, 'the box of the before, by a press on it');
          await add(BEFORE);
          m = await settle(desk);
          assert.deepEqual(m.jumps.map((j, i) => j.notes ? [i + 1, j.notes] : null).filter(Boolean), [[9, '2']]);
          assert.deepEqual(m.jumps.map((j, i) => j.seen ? i + 1 : 0).filter(Boolean), [1, 2, 3, 9, 15]);
          assert.deepEqual([m.jumps[8].label, m.jumps[3].label, m.jumps[0].label], ['Screen 9: Screen 9, opened, 2 comments', 'Screen 4: Screen 4', 'Screen 1: Screen 1, opened']);
        });

        await row('an entry whose screen is not the one in view brings its screen back, with its comment open', async () => {
          const on = m.shown;
          m = await step(desk, 1);
          assert.notDeepEqual(m.shown, on, 'setup: another screen in view');
          await desk.evalPage(`document.querySelector('.round-current .strip-block .comment-pending .comment-anchor').click()`);
          m = await settle(desk);
          assert.deepEqual(m.shown, on);
          assert.equal(await desk.evalPage(`document.querySelector('.round-current .strip-shot-current .comment-form.open input[type=text]').value`), 'check this');
          await desk.evalPage(`document.querySelector('.comment-form.open .comment-cancel').click()`);
        });

        await row('with focus inside the viewer the arrow keys step screens and the round stays; with focus outside they do nothing', async () => {
          m = await click(desk, `document.querySelector('.round-current .strip-block > .card-head .card-title')`);
          assert.equal(m.focus, 'strip', 'setup: a click on the strip\'s head puts focus in the viewer');
          await pressKey(desk, 'ArrowRight');
          m = await settle(desk);
          assert.deepEqual([m.round, m.shown], [2, [10]]);
          await pressKey(desk, 'ArrowLeft');
          await pressKey(desk, 'ArrowLeft');
          m = await settle(desk);
          assert.deepEqual([m.round, m.shown], [2, [8]]);
          m = await click(desk, `document.querySelector('.round-current .question-prompt')`);
          assert.equal(m.focus, 'outside');
          await pressKey(desk, 'ArrowLeft');
          m = await settle(desk);
          assert.deepEqual([m.round, m.shown], [2, [8]], 'ArrowLeft outside the viewer moves neither');
        });

        await row('after a click on next, the arrow keys step the screen and the round stays, and Enter on next steps again', async () => {
          m = await step(desk, 1);
          assert.deepEqual([m.round, m.shown, m.focus], [2, [9], 'in-strip']);
          await pressKey(desk, 'ArrowRight');
          m = await settle(desk);
          assert.deepEqual([m.round, m.shown], [2, [10]]);
          await pressKey(desk, 'Enter');
          m = await settle(desk);
          assert.deepEqual([m.round, m.shown, m.at], [2, [11], '11 of 15']);
          await pressKey(desk, 'ArrowLeft');
          await pressKey(desk, 'ArrowLeft');
          await pressKey(desk, 'ArrowLeft');
          m = await settle(desk);
          assert.deepEqual([m.round, m.shown], [2, [8]]);
        });

        await row('a live update of the round keeps the reviewer on the screen they were on, its ticks, its queued comments\' count and its jump entry in view', async () => {
          m = await jump(desk, 9);
          assert.deepEqual([m.jumps[8].inRow, m.jumps[0].inRow], [true, false], 'setup: the jump row is scrolled to entry 9');
          const id = await desk.evalPage(`document.querySelector('.round-current .strip-block').getAttribute('data-block-id')`);
          await postJson(`${origin}/api/board`, { boardId: first.boardId, blocks: [{ ...STRIP, id, title: 'Pictures, amended' }] }, daemon.secret);
          await desk.until(`document.querySelector('.round-current .strip-block .card-title').textContent === 'Pictures, amended'`, 'the amend');
          m = await settle(desk);
          assert.deepEqual([m.round, m.shown, m.at], [2, [9], '9 of 15']);
          assert.deepEqual(m.jumps.map((j, i) => j.seen ? i + 1 : 0).filter(Boolean), [1, 2, 3, 8, 9, 10, 11, 15]);
          assert.deepEqual(m.jumps.map((j, i) => j.notes ? [i + 1, j.notes] : null).filter(Boolean), [[9, '2']], 'the two comments queued on screen 9 still count there');
          assert.equal(m.jumps[8].inRow, true, 'entry 9 stays in view in the jump row');
          assertWhole(m, HEIGHTS[8 % 3], 'screen 9 after the update');
        });

        await row('a live update that leaves fewer screens than the one on show moves the reviewer to the last, its jump entry scrolled into view', async () => {
          await jump(desk, 15);
          await desk.evalPage(`document.querySelector('.round-current .strip-jumps').scrollLeft = 0`);
          m = await settle(desk);
          assert.deepEqual([m.jumps[0].inRow, m.jumps[11].inRow], [true, false], 'setup: the jump row is scrolled back to its start, entry 12 out of view');
          const id = await desk.evalPage(`document.querySelector('.round-current .strip-block').getAttribute('data-block-id')`);
          await postJson(`${origin}/api/board`, { boardId: first.boardId, blocks: [{ ...STRIP, id, title: 'Pictures, shrunk', shots: SHOTS.slice(0, 12) }] }, daemon.secret);
          try {
            await desk.until(`document.querySelector('.round-current .strip-block .card-title').textContent === 'Pictures, shrunk'`, 'the shrink');
            m = await settle(desk);
            assert.deepEqual([m.shown, m.at, m.jumps.length], [[12], '12 of 12', 12]);
            assert.deepEqual(m.jumps.map((j, i) => j.current ? i + 1 : 0).filter(Boolean), [12]);
            assert.equal(m.jumps[11].inRow, true, 'entry 12 is scrolled into view in the jump row');
          } finally {
            await postJson(`${origin}/api/board`, { boardId: first.boardId, blocks: [{ ...STRIP, id, title: 'Pictures, restored' }] }, daemon.secret);
            await desk.until(`document.querySelector('.round-current .strip-block .card-title').textContent === 'Pictures, restored'`, 'the restore');
            await settle(desk);
          }
        });

        await row('in a sent round the viewer still steps, and a comment pinned on a screen hidden since load sits on its element once shown', async () => {
          await desk.evalPage(`document.querySelector('.outline-nav a[data-round="1"]').click()`);
          m = await settle(desk);
          assert.deepEqual([m.round, m.shown, m.at], [1, [1], '1 of 2']);
          m = await step(desk, 1);
          assert.deepEqual(m.shown, [2]);
          const pin = await desk.until(`(function () {
            var frame = document.querySelector('.round-current .strip-shot-current iframe.html-stage');
            var pin = document.querySelector('.round-current .strip-shot-current .anchor-pin');
            if (!frame || !pin || !pin.style.left) return null;
            return { left: parseFloat(pin.style.left), top: parseFloat(pin.style.top), width: frame.getBoundingClientRect().width, height: frame.getBoundingClientRect().height };
          })()`, 'the pin');
          const settled = await stillPin(desk);
          assert.ok(near(settled.left + NUMBER_OFF, pin.width / 2, 60) && near(settled.top + NUMBER_OFF, 110, 20), `the pin sits at ${JSON.stringify(settled)} in a ${pin.width}x${pin.height} frame, its element centred`);
          await desk.evalPage(`document.querySelector('.outline-nav a[data-round="2"]').click()`);
          m = await settle(desk);
          assert.equal(m.round, 2);
        });

        if (SHOT_FILE) {
          m = await jump(desk, 2);
          const rect = await desk.evalPage(`(function () { window.scrollTo(0, 0); var r = document.querySelector('.strip-block').getBoundingClientRect(); return { top: r.top, bottom: r.bottom }; })()`);
          await desk.sp('Emulation.setDeviceMetricsOverride', { width: 1440, height: Math.ceil(rect.bottom + 24), deviceScaleFactor: 1, mobile: false });
          await settle(desk);
          const shot = await desk.sp('Page.captureScreenshot', { format: 'png', clip: { x: 0, y: Math.max(0, rect.top - 24), width: 1440, height: Math.ceil(rect.bottom - rect.top + 48), scale: 1 } });
          writeFileSync(SHOT_FILE, Buffer.from(shot.data, 'base64'));
          console.log(`wrote ${SHOT_FILE}`);
        }
      } finally { await desk.close(); }

      const wide = await openTab(send, onEvent, edgesUrl, cookie, { width: 1440, height: 1000, theme: 'light', expr: 'true' });
      try {
        await wide.evalPage(`document.documentElement.style.scrollBehavior = 'auto'`);
        let m;
        await row('a mock sized to its window settles in the viewer at its first height and never grows', async () => {
          m = await settle(wide);
          assert.deepEqual(m.shown, [1]);
          assert.ok(m.frame.box.height < 400, `the window-sized mock stands ${m.frame.box.height}px`);
          await sleep(1000);
          const later = await settle(wide);
          assert.equal(later.frame.box.height, m.frame.box.height, 'a second later it stands where it settled');
        });

        await row('a mock sized to its window keeps its first height while the window changes width', async () => {
          const seen = [];
          for (const width of [1300, 1200, 1440]) {
            await wide.sp('Emulation.setDeviceMetricsOverride', { width, height: 1000, deviceScaleFactor: 1, mobile: false });
            seen.push([width, (await settle(wide)).frame.box.height]);
          }
          assert.deepEqual(seen, [[1300, m.frame.box.height], [1200, m.frame.box.height], [1440, m.frame.box.height]]);
        });

        await row('a comment stored on a screen counts on its jump entry, and that screen keeps its opened mark in the viewer, drawn whole', async () => {
          assert.deepEqual(m.jumps.map(j => j.notes), ['', '1', '', '', '', '1']);
          m = await jump(wide, 2);
          assert.deepEqual(m.shown, [2]);
          assert.ok(near(m.frame.reported, TALL_AFTER, 1), `setup: the screen reports ${m.frame.reported}px`);
          assert.ok(m.frame.box.height >= m.frame.reported + 2 - 0.5, `drawn whole: ${m.frame.box.height}px for ${m.frame.reported}px`);
          assert.equal(m.blocks[1], 'stage-opened');
        });

        await row('a live resize under 560px and back keeps the viewer, its controls and its screen, drawn whole', async () => {
          await wide.sp('Emulation.setDeviceMetricsOverride', { width: 500, height: 1000, deviceScaleFactor: 1, mobile: false });
          m = await settle(wide);
          assert.deepEqual([m.shown, m.at, m.nav, m.jumpRow], [[2], '2 of 6', true, true]);
          assert.equal(m.blocks[1], 'stage-opened');
          assertDrawnWhole(m.frame, 'at 500px');
          await wide.sp('Emulation.setDeviceMetricsOverride', { width: 1440, height: 1000, deviceScaleFactor: 1, mobile: false });
          m = await settle(wide);
          assert.deepEqual([m.shown, m.at, m.nav, m.jumpRow], [[2], '2 of 6', true, true]);
          assert.equal(m.blocks[1], 'stage-opened');
          assert.ok(m.frame.box.height >= m.frame.reported + 2 - 0.5, `drawn whole again: ${m.frame.box.height}px for ${m.frame.reported}px`);
        });

        await row('a screen that grows twice by the same step after load draws whole after each step', async () => {
          m = await jump(wide, 3);
          assert.ok(near(m.frame.reported, GROW_FROM, 1), `setup: the screen reports ${m.frame.reported}px`);
          assertDrawnWhole(m.frame, 'before it grows');
          for (const n of [1, 2]) {
            await wide.evalPage(GROW);
            m = await settle(wide);
            assert.ok(near(m.frame.reported, GROW_FROM + n * GROW_STEP, 1), `setup: after step ${n} the screen reports ${m.frame.reported}px`);
            assertDrawnWhole(m.frame, `after step ${n}`);
          }
        });

        await row('a screen past the 600px fold that grows after its first report draws whole after each step', async () => {
          m = await jump(wide, 4);
          assert.ok(near(m.frame.reported, TALL_GROW_FROM, 1), `setup: the screen reports ${m.frame.reported}px`);
          assertDrawnWhole(m.frame, 'before it grows');
          for (const n of [1, 2]) {
            await wide.evalPage(GROW);
            m = await settle(wide);
            assert.ok(near(m.frame.reported, TALL_GROW_FROM + n * TALL_GROW_STEP, 1), `setup: after step ${n} the screen reports ${m.frame.reported}px`);
            assertDrawnWhole(m.frame, `after step ${n}`);
          }
        });

        const resize = width => wide.sp('Emulation.setDeviceMetricsOverride', { width, height: 1000, deviceScaleFactor: 1, mobile: false });

        await row('an opened screen sized to its window keeps its wide height through three round trips across 560px', async () => {
          m = await jump(wide, 6);
          assert.equal(m.blocks[5], 'stage-opened');
          const wideHeight = m.frame.box.height;
          assert.ok(wideHeight > 584, `setup: the screen stands ${wideHeight}px in the viewer`);
          const seen = [];
          for (let n = 0; n < 3; n++) {
            await resize(500);
            const narrow = await settle(wide);
            assert.equal(narrow.blocks[5], 'stage-opened');
            await resize(1440);
            m = await settle(wide);
            assert.deepEqual(m.shown, [6]);
            seen.push([narrow.frame.box.height, m.frame.box.height]);
          }
          assert.deepEqual(seen.map(s => s[1]), [wideHeight, wideHeight, wideHeight], `the heights at 500px and back at 1440px: ${JSON.stringify(seen)}`);
        });
      } finally { await wide.close(); }

      const phone = await openPhone(send, onEvent, url, cookie, { theme: 'dark', expr: 'true' });
      try {
        const m = await settle(phone);
        await row('on a 390px phone the strip shows one screen at a time at the column\'s width, its controls on one row and each at least 44px to a side', () => {
          assert.deepEqual([m.shown, m.at], [[1], '1 of 15']);
          assert.ok(near(m.shots[0].left, m.row.left, 1) && near(m.shots[0].right, m.row.right, 1), 'the screen spans the column');
          assert.ok(m.navBox.right <= m.jumpBox.left && near(m.navBox.top + m.navBox.height / 2, m.jumpBox.top + m.jumpBox.height / 2, 6), `one row: ${JSON.stringify([m.navBox, m.jumpBox])}`);
          assert.ok(m.jumpBox.right <= m.comment.left && m.comment.right <= m.page.clientWidth && near(m.comment.top + m.comment.height / 2, m.jumpBox.top + m.jumpBox.height / 2, 6), `Comment ends it: ${JSON.stringify(m.comment)}`);
          assert.deepEqual(m.small, [], 'controls under 44px');
          assert.ok(m.page.scrollWidth <= m.page.clientWidth, 'the page never scrolls sideways');
        });
        await row('on a 390px phone the controls stay in view and unobstructed at every scroll position that shows the strip, and a screen taller than 600px is drawn whole', async note => {
          await assertControlsInView(phone, note);
          assertDrawnWhole((await settle(phone)).frame, 'screen 2 on the phone');
        });
        if (SHOT_FILE) {
          const shot = await phone.sp('Page.captureScreenshot', { format: 'png' });
          writeFileSync(SHOT_FILE.replace(/\.png$/, '-phone.png'), Buffer.from(shot.data, 'base64'));
        }
      } finally { await phone.close(); }
    });

    await withChrome({ tag: 'cb-strip-bar', classicScrollbars: true }, async ({ send, onEvent }) => {
      const desk = await openTab(send, onEvent, url, sessionToken(daemon.secret), { width: 1440, height: 1000, theme: 'light', expr: 'true' });
      try {
        await desk.evalPage(`document.documentElement.style.scrollBehavior = 'auto'`);
        await row('under classic scrollbars, at 1440px the shown screen\'s 1280px shot draws whole at the frame\'s full width', async () => {
          const m = await settle(desk);
          assert.deepEqual(m.shown, [1]);
          assertWhole(m, 800, 'screen 1');
        });
        await row('under classic scrollbars, a screen hidden since load draws whole at the frame\'s full width when shown, past the 600px fold', async () => {
          const m = await jump(desk, 2);
          assert.deepEqual(m.shown, [2]);
          assertWhole(m, HEIGHTS[1], 'screen 2');
        });
      } finally { await desk.close(); }

      const wide = await openTab(send, onEvent, edgesUrl, sessionToken(daemon.secret), { width: 1440, height: 1000, theme: 'light', expr: 'true' });
      try {
        await wide.evalPage(`document.documentElement.style.scrollBehavior = 'auto'`);
        await settle(wide);
        const resize = width => wide.sp('Emulation.setDeviceMetricsOverride', { width, height: 1000, deviceScaleFactor: 1, mobile: false });
        await row('a mock sized to its window that draws a sideways scrollbar under some window width keeps its height through three round trips across that width', async () => {
          const m = await jump(wide, 5);
          assert.ok(m.frame.box.width - 2 > WIDE_CONTENT + 16, `setup: at 1440px the frame is ${m.frame.box.width}px, wide enough for the mock`);
          const at1440 = m.frame.box.height;
          const seen = [];
          for (let n = 0; n < 3; n++) {
            await resize(900);
            const narrowed = await settle(wide);
            assert.ok(narrowed.frame.box.width - 2 < WIDE_CONTENT, `setup: at 900px the frame is ${narrowed.frame.box.width}px, narrower than the mock`);
            assert.ok(narrowed.frame.reported > m.frame.reported, `setup: the sideways scrollbar adds to the report, ${narrowed.frame.reported}px at 900px for ${m.frame.reported}px at 1440px`);
            await resize(1440);
            seen.push([narrowed.frame.box.height, (await settle(wide)).frame.box.height]);
          }
          assert.deepEqual(seen.map(s => s[1]), [at1440, at1440, at1440], `the heights at 900px and back at 1440px: ${JSON.stringify(seen)}`);
          assert.ok(seen.every(s => s[0] === seen[0][0]), `the height at 900px holds too: ${JSON.stringify(seen)}`);
        });
      } finally { await wide.close(); }
    });
  } finally {
    await daemon.stop();
  }
}

await runMain('browser-check-strip', main);
