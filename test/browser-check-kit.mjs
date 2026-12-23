// Real-browser check for the page kit (src/kit.mjs) and a named round: a go page and a
// landing at 390, 820, 1288 and 1600px in light and dark. No sideways scroll, each stage
// drawn whole on a see-through ground, each flow graph's direction and its smallest text,
// Inter in the frame, copying in the frame (served and from a saved page), a comment on a
// drawn graph, the keys and one Show step; a landing's closed rows and tabs, their graphs drawn once
// opened, by keyboard, through a push and in the saved round.
//
// NOT on test/run.mjs's list: that suite passes with no Chrome installed. By hand:
//
//   node test/browser-check-kit.mjs
//   CLAUDE_BOARD_KIT_SHOTS=/tmp/shots node test/browser-check-kit.mjs   (and keep pictures)

import assert from 'node:assert/strict';
import { mkdirSync, rmSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { createBoard } from '../src/board.mjs';
import { sessionToken } from '../src/secret.mjs';
import { writeBoard, writePage } from '../src/store.mjs';
import { renderBoardPage } from '../src/render.mjs';
import { runMain, sleep } from './support.mjs';
import {
  copyArchive, evalIn, guardRun, openTab, postJson, pressKey, requireChrome, row, startScratchDaemon, unfitBoxes, withChrome,
} from './browser-support.mjs';
import { kitPalettes } from '../src/kit.mjs';
import { goBlocks, labelBlock, landingBlocks, pictureStrip, rowsLanding, COMMAND } from './fixtures/kit-pages.mjs';

guardRun('browser-check-kit', { deadlineMs: 420000 });

const SHOTS = process.env.CLAUDE_BOARD_KIT_SHOTS || null;
const WIDTHS = [390, 820, 1288, 1600];

/** A graph of a loan too wide for a phone at 12px, which no way of drawing it can fold. */
const WIDE_GRAPH = `<figure class="graph" aria-label="One loan, start to finish"><pre class="mermaid">sequenceDiagram
  actor Ana
  participant Desk as The desk
  participant Shelf as The shelf list
  Ana->>Desk: Asks for a shelf
  Desk->>Shelf: Reads what is on it
  Shelf-->>Desk: One book is lost
  Desk-->>Ana: Lends the rest</pre></figure>`;
/** The landing with that graph after its own two. */
const landingWithWide = () => landingBlocks().map(b => (b.id === 'land-hood' ? { ...b, html: b.html.replace('<ol class="points">', `${WIDE_GRAPH}<ol class="points">`) } : b));

function boardNamed(page, blocks) {
  return createBoard({ title: 'Lost books', blocks: blocks.map(({ id: _id, ...b }, i) => (i ? b : { ...b, page })) });
}

/** Runs `fn` with an `inStage(expr, more)` that reads the stage holding `selector`. */
async function stagesOf(send, onEvent, tab) {
  const sessions = [];
  const off = onEvent(msg => { if (msg.method === 'Target.attachedToTarget' && msg.params.targetInfo.type === 'iframe') sessions.push(msg.params.sessionId); });
  await tab.sp('Target.setAutoAttach', { autoAttach: true, waitForDebuggerOnStart: false, flatten: true });
  await sleep(400);
  off();
  return async selector => {
    for (const id of sessions) {
      if (await evalIn(send, id, `!!document.querySelector(${JSON.stringify(selector)})`).catch(() => false)) return (expr, more) => evalIn(send, id, expr, more);
    }
    throw new Error(`no stage holds ${selector} (${sessions.length} attached)`);
  };
}

/** `read()` until it answers truthy, then until it answers the same twice running. */
async function settled(read, what) {
  let last = null;
  for (let i = 0; i < 80; i++) {
    const now = await read();
    if (now && JSON.stringify(now) === JSON.stringify(last)) return now;
    last = now;
    await sleep(250);
  }
  throw new Error(`${what} never settled: ${JSON.stringify(last)}`);
}

const PAGE = `(function () {
  var frames = [].slice.call(document.querySelectorAll('.round-current iframe[data-kit]'));
  if (!frames.length || frames.some(function (f) { return !(f.__cbStageContentH > 0) || !f.__cbStageParts; })) return null;
  return {
    wide: document.documentElement.scrollWidth - document.documentElement.clientWidth,
    frames: frames.map(function (f) { var cs = getComputedStyle(f); return { box: f.getBoundingClientRect().height, said: f.__cbStageContentH, border: cs.borderTopWidth, ground: cs.backgroundColor, parts: f.__cbStageParts.parts.length }; }),
    cards: [].filter.call(document.querySelectorAll('.round-current .block, .round-current .strip-shot'), function (b) { var cs = getComputedStyle(b); return cs.borderTopWidth !== '0px' || cs.boxShadow !== 'none' || cs.backgroundColor !== 'rgba(0, 0, 0, 0)'; }).length,
  };
})()`;

const GRAPHS = `(function () {
  var drawn = [].slice.call(document.querySelectorAll('.kit-drawn'));
  if (drawn.length !== document.querySelectorAll('pre.mermaid').length) return null;
  var root = document.documentElement;
  return { width: root.clientWidth, wide: root.scrollWidth - root.clientWidth, font: document.fonts.check('600 16px Inter'), ink: getComputedStyle(document.body).color,
    graphs: drawn.map(function (box) {
      var svg = box.querySelector('svg'), scale = svg.getBoundingClientRect().width / svg.viewBox.baseVal.width;
      var words = [].filter.call(svg.querySelectorAll('text, .nodeLabel, .edgeLabel p'), function (t) { return t.textContent.trim(); });
      var at = [].slice.call(svg.querySelectorAll('.node')).slice(0, 2).map(function (n) { var b = n.getBoundingClientRect(); return [b.left + b.width / 2, b.top + b.height / 2]; });
      return { flow: svg.classList.contains('flowchart'), text: Math.min.apply(null, words.map(function (t) { return parseFloat(getComputedStyle(t).fontSize) * scale; })),
        spills: [].filter.call(svg.querySelectorAll('.node'), function (n) { var b = n.getBoundingClientRect(), l = n.querySelector('.nodeLabel'); l = l ? l.getBoundingClientRect() : b; return l.left < b.left - 1 || l.right > b.right + 1; }).length,
        across: at.length > 1 && Math.abs(at[1][0] - at[0][0]) > Math.abs(at[1][1] - at[0][1]), scrolls: box.scrollWidth > box.clientWidth + 1 };
    }) };
})()`;

/** `#rrggbb` as a computed style reads it. */
const rgb = hex => `rgb(${[1, 3, 5].map(i => parseInt(hex.slice(i, i + 2), 16)).join(', ')})`;

async function shoot(tab, name) {
  if (!SHOTS) return;
  mkdirSync(SHOTS, { recursive: true });
  const { data } = await tab.sp('Page.captureScreenshot', { format: 'png' });
  writeFileSync(path.join(SHOTS, `${name}.png`), Buffer.from(data, 'base64'));
}

/** Presses the copy button in the box that holds `words`, and answers what a paste gives. */
const COPY = words => `(function () {
  var pre = [].find.call(document.querySelectorAll('pre'), function (p) { return p.textContent.indexOf(${JSON.stringify(words)}) !== -1; });
  for (var d = pre.closest('details'); d; d = d.parentElement.closest('details')) d.open = true;
  var button = pre.querySelector('.kit-copy'), got = null;
  document.addEventListener('copy', function (ev) { got = ev; }, true);
  button.click();
  return button.getAttribute('aria-label');
})()`;
const PASTE = `(function () {
  var box = document.createElement('textarea');
  document.body.appendChild(box);
  box.focus();
  document.execCommand('paste');
  var v = box.value;
  box.remove();
  return v;
})()`;

/** What the clipboard holds, read by the page itself. */
async function copiedText(send, tab) {
  await send('Target.activateTarget', { targetId: tab.targetId });
  const { result } = await tab.sp('Runtime.evaluate', { expression: 'window.focus(), navigator.clipboard.readText()', awaitPromise: true, returnByValue: true, userGesture: true });
  return result.value;
}

async function main() {
  requireChrome('browser-check-kit');
  const boards = { go: boardNamed('go', goBlocks()), landing: boardNamed('landing', landingWithWide()), labels: boardNamed('go', [labelBlock()]), pictures: boardNamed('landing', [landingBlocks()[0], pictureStrip()]), rows: boardNamed('landing', rowsLanding()) };
  const daemon = await startScratchDaemon('kit-check');
  try {
    const port = await daemon.port();
    const cookie = sessionToken(daemon.secret);
    for (const board of Object.values(boards)) { writeBoard(board, daemon.home); writePage(board.id, renderBoardPage(board), daemon.home); }
    const urlOf = page => `http://127.0.0.1:${port}/b/${boards[page].id}`;

    await withChrome({ tag: 'kit' }, async ({ send, onEvent }) => {
      for (const page of ['go', 'landing']) for (const theme of ['light', 'dark']) for (const width of WIDTHS) {
        await row(`${page}, ${width}px, ${theme}: one page, nothing scrolls sideways, graphs turned and readable`, async () => {
          const tab = await openTab(send, onEvent, urlOf(page), cookie, { width, height: 9000, theme, expr: '1' });
          try {
            const stage = await (await stagesOf(send, onEvent, tab))('.graph');
            const inside = await settled(() => stage(GRAPHS), 'the graphs');
            const m = await settled(() => tab.evalPage(PAGE), 'the page');
            await shoot(tab, `${page}-${width}-${theme}`);
            assert.equal(m.wide, 0, 'the page scrolls sideways');
            assert.equal(m.cards, 0, 'a block draws a card');
            for (const f of m.frames) {
              assert.deepEqual([f.border, f.ground], ['0px', 'rgba(0, 0, 0, 0)']);
              assert.ok(Math.abs(f.box - f.said) <= 1, `a stage stands ${f.box}px for ${f.said}px of page`);
            }
            assert.equal(inside.wide, 0, 'a stage scrolls sideways');
            assert.equal(inside.font, true, 'Inter reached the frame');
            for (const g of inside.graphs) {
              assert.ok(g.text >= 11.99, `a graph's text draws at ${g.text}px`);
              if (g.flow) assert.equal(g.spills, 0, 'a label stands wider than its node');
            }
            // Eight steps with a fork run across in the 1006px of page a 1288px window leaves
            // beside the outline, and turn at 820px, too narrow for them at 12px.
            assert.equal(inside.graphs[0].across, width >= 1288, `the long graph runs ${inside.graphs[0].across ? 'across' : 'down'}`);
            if (width >= 820) assert.equal(inside.graphs[0].scrolls, false, 'and fits');
            if (page === 'landing') assert.equal(inside.graphs[1].across, inside.width >= 720, 'a graph that fits turns at 720px, whatever its source says');
          } finally { await tab.close(); }
        });
      }

      await row('every box of a graph is as large as its words are drawn, on the page and in Show', async () => {
        const tab = await openTab(send, onEvent, urlOf('labels'), cookie, { width: 1288, height: 900, theme: 'light', expr: '1' });
        try {
          const stage = await (await stagesOf(send, onEvent, tab))('.graph');
          assert.deepEqual(await settled(() => stage(unfitBoxes('.kit-drawn')), 'the graph'), { nodes: 8, unfit: [] });
          await tab.evalPage(`document.querySelector('iframe[data-kit]').contentWindow.postMessage({ cb: 'cb-stage', type: 'show', step: 0, hood: true }, '*')`);
          await settled(() => stage(`document.documentElement.hasAttribute('data-kit-show')`), 'the Show step');
          assert.deepEqual(await settled(() => stage(unfitBoxes('.kit-drawn')), 'the graph in Show'), { nodes: 8, unfit: [] });
        } finally { await tab.close(); }
      });
      const PICTURE = `(function () {
        var shot = document.querySelector('.strip-shot-current'), frame = shot && shot.querySelector('.html-stage');
        if (!frame || !(frame.__cbStageContentH > 0)) return null;
        var box = function (el) { var r = el.getBoundingClientRect(); return { left: r.left, right: r.right, top: r.top, bottom: r.bottom }; };
        var cs = getComputedStyle(frame), root = document.documentElement;
        return { wide: root.scrollWidth - root.clientWidth, border: cs.borderTopWidth, ground: cs.backgroundColor, tall: frame.getBoundingClientRect().height, said: frame.__cbStageContentH, pins: getComputedStyle(shot.querySelector('.pin-layer')).overflowX,
          frame: box(frame), full: box(shot.querySelector('.pull-out')), title: box(shot.querySelector('.strip-shot-title')), comment: box(shot.querySelector('.comment-btn')) };
      })()`;
      const INSIDE = `(function () {
        var img = document.querySelector('.shot img'), at = img.getBoundingClientRect(), frame = document.querySelector('.shot .frame').getBoundingClientRect();
        if (!(at.width > 0)) return null;
        var part = function (sel) { var r = document.querySelector(sel).getBoundingClientRect(); return [r.left - frame.left, r.top - frame.top, r.width].map(function (n, i) { return Math.round(1000 * n / (i === 1 ? frame.height : frame.width)) / 10; }); };
        var css = function (sel) { return getComputedStyle(document.querySelector(sel)); };
        return { left: at.left, spare: document.documentElement.clientWidth - at.right, shape: at.width / at.height, edge: css('.shot img').borderTopWidth, page: getComputedStyle(document.body).backgroundColor, ink: css('figcaption b').color, theirs: css('body').color, note: css('.note').color,
          under: at.top - document.querySelector('figcaption').getBoundingClientRect().bottom, box: part('.box'), pointer: part('.pointer') };
      })()`;
      for (const theme of ['light', 'dark']) for (const width of [390, 1288]) {
        await row(`a landing's picture, ${width}px, ${theme}: it stands on the page with one hairline and nothing round it, its marks on it, its words in the page's ink and its controls beside its name`, async note => {
          const tab = await openTab(send, onEvent, urlOf('pictures'), cookie, { width, height: 3000, theme, expr: '1' });
          try {
            const find = await stagesOf(send, onEvent, tab);
            const inside = await settled(async () => (await find('.shot .box'))(INSIDE), 'the picture');
            const m = await settled(() => tab.evalPage(PICTURE), 'the strip');
            await shoot(tab, `picture-${width}-${theme}`);
            note(JSON.stringify({ m, inside }));
            assert.deepEqual([m.wide, m.border, m.ground, inside.page], [0, '0px', 'rgba(0, 0, 0, 0)', 'rgba(0, 0, 0, 0)']);
            assert.ok(Math.abs(m.tall - m.said) <= 1, `its frame stands ${m.tall}px for ${m.said}px`);
            assert.deepEqual([inside.left, Math.abs(inside.spare) < 1, inside.edge], [0, true, '1px'], 'the picture fills the column');
            assert.ok(Math.abs(inside.shape - 2) < 0.02, `drawn ${inside.shape} to 1`);
            assert.ok(inside.under > 0, 'its words stand over it');
            assert.deepEqual([inside.box, inside.pointer[0], inside.pointer[2]], [[10, 20, 50], 70, 3]);
            assert.equal(inside.ink, inside.theirs);
            const [ink, muted] = theme === 'dark' ? [kitPalettes.dark['--ink'], kitPalettes.dark['--muted']] : [kitPalettes.light['--ink'], kitPalettes.light['--muted']];
            assert.deepEqual([inside.ink, inside.note], [ink, muted].map(rgb));
            assert.equal(m.pins, 'visible', 'a pin on the picture\'s corner is drawn whole');
            assert.ok(m.full.bottom <= m.frame.top, 'the control for full size stands off the picture');
            for (const other of [m.title, m.comment]) assert.ok(other.right <= m.full.left || other.bottom <= m.full.top, 'and over no other');
          } finally { await tab.close(); }
        });
      }

      const RUN = `(function () {
        var box = function (el) { return el.getBoundingClientRect(); }, out = [], root = document.documentElement;
        [].forEach.call(document.querySelectorAll('.round-current iframe[data-kit]'), function (f) { if (f.closest('.bare.html-block') && f.__cbStageParts && !(f.__cbStageBox >= 0)) out = null; });
        var strip = document.querySelector('.strip-fold'), s = box(strip);
        var stage = function (i) { var f = document.querySelectorAll('.bare.html-block iframe[data-kit]')[i]; return { top: box(f).top, bottom: box(f).bottom, parts: f.__cbStageParts && f.__cbStageParts.parts }; };
        var over = stage(1), under = stage(2);
        return over.parts && under.parts ? { wide: root.scrollWidth - root.clientWidth, strip: [s.left, s.right, s.height], ground: getComputedStyle(strip).backgroundColor,
          tops: over.parts.map(function (p) { return [over.top + p.top, p.height]; }).concat([[s.top, s.height]], under.parts.map(function (p) { return [under.top + p.top, p.height]; })) } : null;
      })()`;
      const HOOD = `(function () {
        var row = document.querySelector('.row.hood'), tabs = [].slice.call(row.querySelectorAll('.kit-tab')), root = document.documentElement;
        var seen = [].filter.call(row.querySelectorAll('[data-tab]'), function (p) { return p.getClientRects().length; });
        var graphs = [].filter.call(row.querySelectorAll('pre.mermaid'), function (g) { return g.getClientRects().length; });
        if (graphs.some(function (g) { return !g.querySelector('svg'); })) return null;
        return { open: row.open, seen: seen.map(function (p) { return p.getAttribute('data-tab'); }), low: Math.min.apply(null, tabs.map(function (t) { return t.getBoundingClientRect().height; })),
          room: Math.min.apply(null, tabs.map(function (t) { return root.clientWidth - t.getBoundingClientRect().right; })), wide: root.scrollWidth - root.clientWidth,
          focus: document.activeElement.textContent, ring: getComputedStyle(document.activeElement).outlineStyle,
          drawn: graphs.map(function (g) { var svg = g.querySelector('svg'); return svg.getBoundingClientRect().width / svg.viewBox.baseVal.width * 16 >= 11.99; }) };
      })()`;
      for (const theme of ['light', 'dark']) for (const width of [390, 1288]) {
        await row(`rows, ${width}px, ${theme}: a landing's rows and its strip's stand as one run, 8px apart; the tab key and Enter open one, the arrow keys turn its tabs, and each graph is drawn once it shows`, async note => {
          const tab = await openTab(send, onEvent, urlOf('rows'), cookie, { width, height: 4200, theme, expr: '1' });
          try {
            const stage = await (await stagesOf(send, onEvent, tab))('.row.hood');
            const run = await settled(() => tab.evalPage(RUN), 'the rows');
            await shoot(tab, `rows-${width}-${theme}`);
            note(JSON.stringify(run));
            assert.equal(run.wide, 0);
            assert.equal(run.ground, rgb(theme === 'dark' ? '#131a27' : '#ffffff'));
            run.tops.slice(1).forEach(([top], i) => assert.ok(Math.abs(top - run.tops[i][0] - run.tops[i][1] - 8) <= 1, `row ${i + 2} stands ${top - run.tops[i][0] - run.tops[i][1]}px under the one before it`));
            await tab.evalPage(`document.querySelectorAll('.bare.html-block iframe[data-kit]')[2].focus()`);
            await stage(`window.focus(), document.querySelector('.row.hood > summary').focus(), 1`);
            await pressKey(tab, 'Enter');
            await sleep(300);
            const first = await settled(() => stage(HOOD), 'the open row');
            assert.deepEqual([first.open, first.seen, first.wide, first.drawn], [true, ['How it flows'], 0, [true]]);
            assert.ok(first.low >= 44 && first.room >= 0, JSON.stringify(first));
            await pressKey(tab, 'Tab');
            await pressKey(tab, 'ArrowRight');
            const next = await settled(() => stage(HOOD), 'the next tab');
            assert.deepEqual([next.seen, next.focus, next.ring, next.drawn], [['What changes'], 'What changes', 'solid', [true]]);
            await shoot(tab, `rows-open-${width}-${theme}`);
          } finally { await tab.close(); }
        });
      }

      await row('the rows a reader opened, a strip\'s too, stand open after a push that puts another page in their place', async () => {
        const tab = await openTab(send, onEvent, urlOf('rows'), cookie, { width: 1288, height: 3000, theme: 'light', expr: '1' });
        try {
          const find = await stagesOf(send, onEvent, tab);
          await (await find('.row.hood'))(`document.querySelector('.row.hood').open = true, document.querySelectorAll('.kit-tab')[2].click(), 1`);
          await tab.evalPage(`document.querySelector('.strip-fold > summary').click()`);
          await sleep(400);
          const frames = [];
          const off = onEvent(msg => { if (msg.method === 'Target.attachedToTarget' && msg.params.targetInfo.type === 'iframe') frames.push(msg.params.sessionId); });
          const hood = boards.rows.blocks.at(-1), strip = boards.rows.blocks.find(b => b.kind === 'strip');
          const again = { ...rowsLanding().at(-1), id: hood.id, html: hood.html.replace('We undo the merge.', 'We take the merge back.') };
          const { id: _id, ...pictures } = rowsLanding().find(b => b.kind === 'strip');
          await postJson(`http://127.0.0.1:${port}/api/board`, { boardId: boards.rows.id, amend: true, blocks: [again, { ...pictures, id: strip.id, title: 'The pictures' }] }, daemon.secret);
          await tab.until(`(document.querySelector('.strip-fold-title') || {}).textContent === 'The pictures'`, 'the push');
          assert.equal(await tab.evalPage(`document.querySelector('.strip-fold').open`), true);
          const OPEN = `document.querySelector('.row.hood').open && document.querySelector('#undo').textContent === 'We take the merge back.' && document.querySelector('#undo').getClientRects().length > 0`;
          await settled(async () => (await Promise.all(frames.map(id => evalIn(send, id, OPEN).catch(() => false)))).includes(true), 'the row open on its tab');
          off();
        } finally { await tab.close(); }
      });

      const SPACE = `(function () {
        return [].slice.call(document.querySelectorAll('body > [data-part] + [data-part]')).map(function (el) { return parseFloat(getComputedStyle(el.previousElementSibling).paddingBottom) + parseFloat(getComputedStyle(el).paddingTop); });
      })()`;
      for (const [page, width, want] of [['go', 1288, [64, 60]], ['go', 390, [40, 60]], ['landing', 1288, [52, 52, 52]], ['landing', 390, [28, 36, 36]]]) {
        await row(`${page}, ${width}px: parts that follow one another stand one space apart, not two`, async () => {
          const tab = await openTab(send, onEvent, urlOf(page), cookie, { width, height: 900, theme: 'light', expr: '1' });
          try {
            assert.deepEqual(await (await (await stagesOf(send, onEvent, tab))('.hero'))(SPACE), want);
          } finally { await tab.close(); }
        });
      }

      await row('spoken words take no room on the page and name a comment on their line; what is removed wears a dashed outline', async () => {
        const tab = await openTab(send, onEvent, urlOf('go'), cookie, { width: 1288, height: 6000, theme: 'light', expr: '1' });
        try {
          const find = await stagesOf(send, onEvent, tab);
          const story = await find('.spoken');
          assert.deepEqual(await story(`(function () { var el = document.querySelector('.spoken'), r = el.getBoundingClientRect(); return [r.width, r.height, getComputedStyle(el).clipPath, el.parentElement.innerText.indexOf('Settled B2')]; })()`), [1, 1, 'inset(50%)', 0]);
          await tab.evalPage(`document.querySelector('#comment-mode-toggle').click()`);
          await sleep(200);
          await story(`document.querySelector('.spoken').parentElement.dispatchEvent(new MouseEvent('click', { bubbles: true }))`);
          await sleep(200);
          assert.match(await tab.evalPage(`document.querySelector('.comment-form.open').closest('.block').querySelector('.comment-target').textContent`), /Settled B2, ask 14: A new shelf/);
          const hood = await find('.graph');
          await settled(() => hood(GRAPHS), 'the graphs');
          assert.deepEqual(await hood(`(function () {
            var red = getComputedStyle(document.querySelector('.hood')).getPropertyValue('--critical').trim(), probe = document.createElement('i');
            probe.style.color = red;
            document.body.appendChild(probe);
            red = getComputedStyle(probe).color;
            probe.remove();
            var mark = function (s) { var cs = getComputedStyle(document.querySelector(s), '::before'); return [cs.borderTopStyle, cs.borderTopColor === red]; };
            var node = getComputedStyle(document.querySelector('.kit-drawn .node.removed rect'));
            return [mark('.key .removed'), mark('.changes .removed'), [node.strokeDasharray !== 'none', node.stroke === red]];
          })()`), [['dashed', true], ['dashed', true], [true, true]]);
        } finally { await tab.close(); }
      });

      for (const [width, height] of [[1288, 9000], [390, 12000]]) {
        await row(`at ${width} a code block keeps its lines and columns and scrolls sideways under a copy button that stays; the page does not scroll`, async () => {
          const tab = await openTab(send, onEvent, urlOf('landing'), cookie, { width, height, theme: 'light', expr: '1' });
          try {
            const stage = await (await stagesOf(send, onEvent, tab))('.prs pre');
            const m = await stage(`(function () {
              var pre = document.querySelector('.prs pre'), box = pre.querySelector('.kit-lines'), button = pre.querySelector('.kit-copy');
              var at = function (words) { var w = document.createTreeWalker(box, 4), n; while ((n = w.nextNode())) { var i = n.data.indexOf(words); if (i < 0) continue; var r = document.createRange(); r.setStart(n, i); r.setEnd(n, i + words.length); return r.getBoundingClientRect(); } };
              var stands = function () { return [button.getBoundingClientRect().left - pre.getBoundingClientRect().left, pre.scrollLeft]; };
              var rest = { cols: [at('look at').left, at('a book').left], button: stands() };
              var lines = pre.textContent.replace(/\\n$/, '').split('\\n').length, cs = getComputedStyle(box);
              box.scrollLeft = 1e6;
              return { rest: rest, moved: box.scrollLeft, after: stands(), end: at('last count').right <= box.getBoundingClientRect().right + 0.5,
                clear: box.getBoundingClientRect().right <= button.getBoundingClientRect().left, high: box.clientHeight - parseFloat(cs.paddingTop) - parseFloat(cs.paddingBottom), want: lines * parseFloat(cs.lineHeight),
                wide: document.documentElement.scrollWidth - document.documentElement.clientWidth };
            })()`);
            assert.equal(m.rest.cols[0], m.rest.cols[1], 'the second column stands in line');
            assert.ok(Math.abs(m.high - m.want) <= 1, `${m.high}px of lines for ${m.want}`);
            assert.ok(m.moved > 0 && m.end, 'it scrolls to the end of the longest line');
            assert.deepEqual(m.after, m.rest.button, 'and the copy button stays');
            assert.equal(m.clear, true, 'no line runs under it');
            assert.equal(m.wide, 0);
          } finally { await tab.close(); }
        });
      }

      for (const [page, width, scrolling] of [['landing', 390, ['graph', 'code']], ['landing', 1288, ['code']]]) {
        await row(`${page}, ${width}px: a graph and a code block fade at the edge more lies beyond, at neither end of the scroll, and not at all where they fit`, async () => {
          const tab = await openTab(send, onEvent, urlOf(page), cookie, { width, height: 12000, theme: 'dark', expr: '1' });
          try {
            const stage = await (await stagesOf(send, onEvent, tab))('.graph');
            await settled(() => stage(GRAPHS), 'the graphs');
            const seen = await stage(`new Promise(function (done) {
              var boxes = [].slice.call(document.querySelectorAll('.kit-drawn, .kit-lines'));
              function edges(box) {
                var mask = getComputedStyle(box).maskImage;
                return (/90deg, rgba\\(0, 0, 0, 0\\)/.test(mask) ? 'left ' : '') + (/rgba\\(0, 0, 0, 0\\)\\)$/.test(mask) ? 'right' : '');
              }
              function next(fn) { requestAnimationFrame(function () { requestAnimationFrame(fn); }); }
              function go(part, then) { boxes.forEach(function (b) { b.scrollLeft = part * (b.scrollWidth - b.clientWidth); }); next(then); }
              function all() { return boxes.map(edges); }
              go(0, function () { var start = all(); go(0.5, function () { var mid = all(); go(1, function () { var end = all();
                done(boxes.map(function (b, i) { return { what: b.classList.contains('kit-lines') ? 'code' : 'graph', scrolls: b.scrollWidth > b.clientWidth + 1, fades: [start[i], mid[i], end[i]].map(function (e) { return e.trim(); }) }; })); }); }); });
            })`, { awaitPromise: true });
            assert.deepEqual([...new Set(seen.filter(b => b.scrolls).map(b => b.what))].sort(), [...scrolling].sort(), 'setup: what scrolls');
            for (const b of seen) assert.deepEqual(b.fades, b.scrolls ? ['right', 'left right', 'left'] : ['', '', ''], JSON.stringify(b));
          } finally { await tab.close(); }
        });
      }

      await row('the copy button copies the box\'s exact text in the frame', async () => {
        await send('Browser.grantPermissions', { permissions: ['clipboardReadWrite', 'clipboardSanitizedWrite'] }).catch(() => {});
        const tab = await openTab(send, onEvent, urlOf('landing'), cookie, { width: 1288, height: 3000, theme: 'light', expr: '1' });
        try {
          const stage = await (await stagesOf(send, onEvent, tab))('.todo');
          assert.equal(await stage(COPY('--quiet'), { gesture: true }), 'Copied');
          assert.equal(await copiedText(send, tab), COMMAND);
        } finally { await tab.close(); }
      });

      await row('the copy button leaves out what the reader cannot see in the box', async () => {
        const tab = await openTab(send, onEvent, urlOf('landing'), cookie, { width: 1288, height: 3000, theme: 'light', expr: '1' });
        try {
          const stage = await (await stagesOf(send, onEvent, tab))('.todo');
          await stage(`[].find.call(document.querySelectorAll('pre'), function (p) { return p.textContent.indexOf('--quiet') !== -1; }).insertAdjacentHTML('beforeend',
            '<span> now</span><span hidden>; one</span><span style="visibility:hidden">; two</span><span style="opacity:0">; <b>three</b></span>')`);
          assert.equal(await stage(COPY('--quiet'), { gesture: true }), 'Copied');
          assert.equal(await copiedText(send, tab), `${COMMAND} now`);
        } finally { await tab.close(); }
      });

      await row('a comment on a drawn graph names the graph and the node, not the source', async () => {
        const tab = await openTab(send, onEvent, urlOf('go'), cookie, { width: 1288, height: 6000, theme: 'light', expr: '1' });
        try {
          const stage = await (await stagesOf(send, onEvent, tab))('.graph');
          await settled(() => stage(GRAPHS), 'the graphs');
          await tab.evalPage(`document.querySelector('#comment-mode-toggle').click()`);
          const label = async (graph, on) => {
            await stage(`document.querySelectorAll('.graph')[${graph}].querySelector('${on}').dispatchEvent(new MouseEvent('click', { bubbles: true }))`);
            await sleep(200);
            return tab.evalPage(`document.querySelector('.comment-form.open').closest('.block').querySelector('.comment-target').textContent`);
          };
          await sleep(200);
          assert.match(await label(0, '.node .nodeLabel'), /How a loan works: Ana asks for a shelf$/);
          assert.match(await label(0, '.node rect'), /How a loan works: Ana asks for a shelf$/);
          assert.match(await label(2, '.node .nodeLabel'), /What is stored: SHELF$/);
          assert.match(await label(1, 'svg'), /The night run$/);
        } finally { await tab.close(); }
      });

      await row('a key pressed in the frame reaches the page, and one Show step stands alone', async () => {
        const tab = await openTab(send, onEvent, urlOf('go'), cookie, { width: 1288, height: 900, theme: 'dark', expr: '1' });
        try {
          const stage = await (await stagesOf(send, onEvent, tab))('.hood');
          await settled(() => stage(GRAPHS), 'the graphs');
          await tab.evalPage(`window.__keys = []; window.addEventListener('cb-stage-key', function (ev) { window.__keys.push(ev.detail.key); });
            var f = [].find.call(document.querySelectorAll('iframe[data-kit]'), function (x) { return x.__cbStageParts && x.__cbStageParts.parts[0].name === 'Under the hood'; }); window.__f = f; f.focus();`);
          await stage(`window.focus(), document.querySelector('.kit-drawn') && 1`);
          await pressKey(tab, 'ArrowRight');
          await pressKey(tab, 'Escape');
          await sleep(200);
          assert.deepEqual(await tab.evalPage('window.__keys'), ['ArrowRight', 'Escape']);

          const seen = `[].filter.call(document.querySelectorAll('[data-bit]'), function (el) { return el.getClientRects().length > 0; }).map(function (el) { return el.getAttribute('data-bit'); })`;
          const all = await stage(seen);
          await tab.evalPage(`window.__f.contentWindow.postMessage({ cb: 'cb-stage', type: 'show', step: 1, hood: true }, '*')`);
          await sleep(400);
          assert.deepEqual(await stage(seen), ['What we change']);
          await shoot(tab, 'show-step');
          await tab.evalPage(`window.__f.contentWindow.postMessage({ cb: 'cb-stage', type: 'show', step: null, hood: false }, '*')`);
          await sleep(400);
          assert.deepEqual(await stage(seen), all);
        } finally { await tab.close(); }
      });

      const saved = copyArchive(path.join(daemon.home, 'pages'), boards.go.id, 'kit-saved');
      await row('a page saved to disk draws its graphs, wears Inter and copies too', async () => {
        const tab = await openTab(send, onEvent, saved.pageUrl, cookie, { width: 1288, height: 6000, theme: 'light', expr: '1' });
        try {
          const find = await stagesOf(send, onEvent, tab);
          const inside = await settled(async () => (await find('.graph'))(GRAPHS), 'the graphs');
          assert.equal(inside.font, true);
          assert.equal(inside.graphs[0].across, true);
          assert.equal(await (await find('.fold'))(COPY('--quiet'), { gesture: true }), 'Copied');
        } finally { await tab.close(); rmSync(saved.dest, { recursive: true, force: true }); }
      });
    });
  } finally { await daemon.stop(); }
}

await runMain(null, main, { failText: n => `${n} assertion group(s) FAILED` });
console.log('\nall assertions ok');
