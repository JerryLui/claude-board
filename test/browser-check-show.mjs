// Real-browser check for Show (src/show.mjs): a go page and a landing at 390, 1288 and
// 1920px in light and dark. Every part alone on the screen in page order with nothing cut
// or scrolled sideways, its text at Show's size, a tall part scrolling, the marks between
// the reader and the agent gone, the keys after a click in the frame, the full screen, and
// the exact place and focus on the way back.
//
// NOT on test/run.mjs's list: that suite passes with no Chrome installed. By hand:
//
//   node test/browser-check-show.mjs
//   CLAUDE_BOARD_SHOW_SHOTS=/tmp/shots node test/browser-check-show.mjs   (and keep pictures)

import assert from 'node:assert/strict';
import { mkdirSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { createBoard } from '../src/board.mjs';
import { sessionToken } from '../src/secret.mjs';
import { writeBoard, writePage } from '../src/store.mjs';
import { renderBoardPage } from '../src/render.mjs';
import { runMain, sleep, waitFor } from './support.mjs';
import { clickAt, evalIn, guardRun, openTab, pressKey, requireChrome, row, startScratchDaemon, withChrome } from './browser-support.mjs';
import { goBlocks, landingBlocks, rowsLanding } from './fixtures/kit-pages.mjs';

guardRun('browser-check-show', { deadlineMs: 420000 });

const SHOTS = process.env.CLAUDE_BOARD_SHOW_SHOTS || null;
const SIZES = [[390, 844], [1288, 800], [1920, 1080]];

const shot = new Set();
const boardNamed = (page, blocks) => createBoard({ title: 'Lost books', blocks: blocks.map(({ id: _id, ...b }, i) => (i ? b : { ...b, page })) });

async function shoot(tab, name) {
  if (!SHOTS) return;
  mkdirSync(SHOTS, { recursive: true });
  const { data } = await tab.sp('Page.captureScreenshot', { format: 'png' });
  writeFileSync(path.join(SHOTS, `${name}.png`), Buffer.from(data, 'base64'));
}

const BARS = `(function () {
  var at = document.querySelector('.show-names [aria-current]'), box = function (el) { return el.getBoundingClientRect(); };
  if (!at) return null;
  var cur = document.querySelector('.show-cur'), frame = cur.classList.contains('html-block') ? cur.querySelector('iframe[data-kit]') : null, c = box(cur);
  return { name: at.textContent, count: document.querySelectorAll('.show-names button').length, kit: !!frame,
    cut: at.scrollWidth > at.clientWidth, screen: frame ? null : cur.querySelector('.strip-at').textContent,
    wide: document.documentElement.scrollWidth - window.innerWidth, tall: document.documentElement.scrollHeight - window.innerHeight,
    top: c.top - box(document.querySelector('.show-names')).bottom, foot: box(document.querySelector('.show-foot')).top - c.bottom, frame: frame ? box(frame).height - c.height : 0,
    small: [].filter.call(document.querySelectorAll('.show-foot button'), function (b) { var r = box(b); return r.width && (r.width < 44 || r.height < 44); }).length,
    over: (function () { var bs = [].filter.call(document.querySelectorAll('.show-foot button'), function (b) { return box(b).width; }).map(box); return bs.some(function (b, i) { return i && b.left < bs[i - 1].right; }); })() };
})()`;

const STEP = `(function () {
  var cur = document.querySelector('.kit-cur'), root = document.documentElement;
  if (!cur || (document.querySelectorAll('pre.mermaid').length && cur.querySelector('pre.mermaid:not([data-drawn])'))) return null;
  var seen = [].filter.call(document.querySelectorAll('[data-bit]'), function (el) { return el.getClientRects().length > 0; });
  var texts = [].filter.call(cur.querySelectorAll('h1, h2, h3, h4, p, li'), function (el) { return el.getClientRects().length > 0 && el.textContent.trim(); });
  return { names: seen.map(function (el) { return el.getAttribute('data-bit'); }), own: [].filter.call(document.querySelectorAll('[data-own]'), function (el) { return el.getClientRects().length > 0; }).length,
    wide: root.scrollWidth - root.clientWidth, over: root.scrollHeight - root.clientHeight, top: root.scrollTop, box: cur.getBoundingClientRect().top + root.scrollTop,
    small: Math.min.apply(null, texts.map(function (el) { return parseFloat(getComputedStyle(el).fontSize); })),
    graphs: [].map.call(cur.querySelectorAll('.kit-drawn'), function (b) { return b.querySelector('svg').getBoundingClientRect().width / b.clientWidth; }) };
})()`;

async function main() {
  requireChrome('browser-check-show');
  const boards = { go: boardNamed('go', goBlocks()), landing: boardNamed('landing', landingBlocks()), rows: boardNamed('landing', rowsLanding()) };
  const daemon = await startScratchDaemon('show-check');
  try {
    const port = await daemon.port();
    const cookie = sessionToken(daemon.secret);
    for (const board of Object.values(boards)) { writeBoard(board, daemon.home); writePage(board.id, renderBoardPage(board), daemon.home); }

    await withChrome({ tag: 'show' }, async ({ send, onEvent }) => {
      /** A tab on `page` with every stage attached and placed, and `stage()`, the one on screen. */
      async function shown(page, width, height, theme) {
        const sessions = [];
        const off = onEvent(msg => { if (msg.method === 'Target.attachedToTarget' && msg.params.targetInfo.type === 'iframe') sessions.push(msg.params.sessionId); });
        const tab = await openTab(send, onEvent, `http://127.0.0.1:${port}/b/${boards[page].id}`, cookie, { width, height, theme, expr: '1' });
        await tab.sp('Target.setAutoAttach', { autoAttach: true, waitForDebuggerOnStart: false, flatten: true });
        await waitFor(() => tab.evalPage(`[].every.call(document.querySelectorAll('.bare.html-block iframe[data-kit]'), function (f) { return !!f.__cbStageParts; })`), { timeoutMs: 15000, what: 'the stages' });
        const step = () => waitFor(async () => {
          for (const id of sessions) { const at = await evalIn(send, id, `document.hidden ? null : ${STEP}`).catch(() => null); if (at && at.names.includes((await tab.evalPage(BARS)).name)) return { ...at, id }; }
          return null;
        }, { timeoutMs: 8000, what: 'a step alone in its stage' });
        const openShow = async () => {
          await send('Target.activateTarget', { targetId: tab.targetId });
          if (!shot.has(`${page}-${width}-${theme}`)) { shot.add(`${page}-${width}-${theme}`); await shoot(tab, `${page}-${width}-${theme}-00`); }
          await tab.evalPage(width <= 560 ? `document.querySelector('.corner-more-btn').click()` : '1');
          // A press sent before the browser has the menu over the stage lands in the stage.
          if (width <= 560) await sleep(300);
          const at = await tab.evalPage(`(function () { var b = document.querySelector(${width <= 560 ? `'.corner-item[data-proxy="button#show-open"]'` : `'#show-open'`}).getBoundingClientRect(); return { x: b.left + b.width / 2, y: b.top + b.height / 2 }; })()`);
          await clickAt(tab, at);
          await tab.until(`document.body.classList.contains('showing')`, 'Show');
          await sleep(500);
        };
        return { tab, step, openShow, close: async () => { off(); await tab.close(); } };
      }

      for (const page of ['go', 'landing', 'rows']) for (const theme of ['light', 'dark']) for (const [width, height] of SIZES) {
        await row(`${page}, ${width}px, ${theme}: every part alone on the screen, in order, whole and readable`, async () => {
          const s = await shown(page, width, height, theme);
          try {
            await s.openShow();
            await pressKey(s.tab, 't');
            await sleep(300);
            await s.tab.evalPage(`document.querySelector('.show-names button').click()`);
            const names = [], screens = [];
            for (let i = 0; i < 40; i++) {
              await sleep(250);
              const bars = await s.tab.evalPage(BARS);
              if (names.at(-1) !== bars.name) names.push(bars.name);
              if (bars.screen) screens.push(bars.screen);
              assert.deepEqual([bars.wide, bars.tall, bars.top, bars.foot, bars.frame, bars.small, bars.over, bars.cut], [0, 0, 0, 0, 0, 0, false, false], `${bars.name}: ${JSON.stringify(bars)}`);
              if (bars.kit) {
                const step = await s.step();
                assert.deepEqual([step.names, step.own, step.wide], [[bars.name], 0, 0], JSON.stringify(step));
                assert.ok(step.box >= 0, `${bars.name} starts above the frame's top, at ${step.box}`);
              }
              await shoot(s.tab, `${page}-${width}-${theme}-${String(names.length).padStart(2, '0')}${bars.screen ? `-${bars.screen[0]}` : ''}`);
              if (await s.tab.evalPage(`document.querySelector('[data-show="next"]').disabled`)) break;
              await pressKey(s.tab, 'ArrowRight');
            }
            const want = { go: ['The idea', 'What happens today', 'What we decided', 'What you will see', 'What it does not do', 'How it works', 'What we change', 'What we turned down', 'How we\'ll know'],
              landing: ['The result', 'What changed', 'Shown working', 'How it works', 'What we change', 'The pull requests', 'The screens'],
              rows: ['The result', 'What changed', 'What you will see', 'What nobody has seen', 'Pictures', 'How it works', 'What we change', 'The pull request', 'The way back'] };
            assert.deepEqual(names, want[page]);
            if (page !== 'go') assert.deepEqual(screens, ['1 of 2', '2 of 2'], 'the keys walk the strip\'s screens at every width');
          } finally { await s.close(); }
        });
      }

      for (const [width, height] of SIZES) {
        await row(`${width}px: Escape after a click in the frame returns to the exact place, the focus back on the control`, async () => {
          const s = await shown('landing', width, height, 'light');
          try {
            // A stage below the first screen reports its height once it has been on it.
            for (const to of [0.25, 0.5, 0.75, 1, 0]) { await s.tab.evalPage(`window.scrollTo({ top: ${to} * document.documentElement.scrollHeight, behavior: 'instant' })`); await sleep(500); }
            const y = await s.tab.evalPage(`window.scrollTo({ top: 700, behavior: 'instant' }), Math.round(window.pageYOffset)`);
            assert.ok(y > 300, `setup: scrolled to ${y}`);
            await sleep(400);
            const was = await s.tab.evalPage(`document.documentElement.scrollHeight`);
            await s.openShow();
            assert.equal(await s.tab.evalPage(`!!document.fullscreenElement`), true, 'the browser gives the full screen');
            await clickAt(s.tab, { x: width / 2, y: height / 2 });
            await pressKey(s.tab, 'ArrowRight');
            assert.equal(await s.tab.evalPage(`document.querySelector('.show-names [aria-current]').textContent`), 'What changed');
            await pressKey(s.tab, 'ArrowRight');
            await pressKey(s.tab, 'ArrowRight');
            await sleep(400);
            await pressKey(s.tab, 'Escape');
            await sleep(1200);
            const back = await s.tab.evalPage(`({ y: Math.round(window.pageYOffset), on: document.body.classList.contains('showing'), full: !!document.fullscreenElement, tall: document.documentElement.scrollHeight, focus: document.activeElement.id || document.activeElement.className })`);
            assert.deepEqual(back, { y, on: false, full: false, tall: was, focus: width <= 560 ? 'corner-more-btn' : 'show-open' });
          } finally { await s.close(); }
        });
      }

      await row('a part taller than the screen fades at its foot until its end, scrolls with the arrow keys and starts at its top', async () => {
        const s = await shown('go', 1288, 500, 'dark');
        try {
          await s.openShow();
          await pressKey(s.tab, 't');
          await sleep(500);
          const before = await s.step();
          assert.ok(before.over > 100 && before.top === 0, JSON.stringify(before));
          const fades = () => evalIn(send, before.id, `getComputedStyle(document.querySelector('.kit-cur'), '::after').content !== 'none'`);
          assert.equal(await fades(), true, 'its foot fades where it runs on');
          await shoot(s.tab, 'foot-of-a-tall-part');
          await evalIn(send, before.id, `document.documentElement.scrollTop = 1e6`);
          await sleep(200);
          assert.equal(await fades(), false, 'and stands whole at its end');
          await evalIn(send, before.id, `document.documentElement.scrollTop = 0`);
          await pressKey(s.tab, 'ArrowDown');
          await sleep(400);
          assert.ok((await s.step()).top > 0, 'the arrow scrolled it');
          await pressKey(s.tab, 'ArrowRight');
          await sleep(300);
          await pressKey(s.tab, 'ArrowLeft');
          await sleep(300);
          assert.equal((await s.step()).top, 0);
        } finally { await s.close(); }
      });

      await row('a strip\'s controls stay in view down a tall screen, whose foot fades until its end, and the next screen opens on its top', async () => {
        for (const [width, height] of [[390, 500], [1288, 500]]) {
          const s = await shown('landing', width, height, 'light');
          try {
            await s.openShow();
            await s.tab.evalPage(`[].slice.call(document.querySelectorAll('.show-names button')).pop().click()`);
            await sleep(600);
            const down = await s.tab.evalPage(`(function () { var c = document.querySelector('.show-cur'); c.scrollTop = 300; return [c.scrollTop, document.querySelector('.strip-bar').getBoundingClientRect().top - c.getBoundingClientRect().top]; })()`);
            assert.deepEqual(down, [300, 0], `${width}px`);
            const foot = [];
            for (const to of [0, 1e6]) { await s.tab.evalPage(`document.querySelector('.show-cur').scrollTop = ${to}`); await sleep(200); foot.push(await s.tab.evalPage(`getComputedStyle(document.querySelector('.show-cur')).maskImage !== 'none'`)); }
            assert.deepEqual(foot, [true, false], `${width}px: the foot, at the top and at the end`);
            await s.tab.evalPage(`document.querySelector('.show-cur').scrollTop = 300`);
            await shoot(s.tab, `strip-down-${width}`);
            await pressKey(s.tab, 'ArrowRight');
            assert.deepEqual(await s.tab.evalPage(`[document.querySelector('.show-cur').scrollTop, document.querySelector('.strip-at').textContent]`), [0, '2 of 2'], `${width}px`);
          } finally { await s.close(); }
        }
      });

      await row('leaving the full screen by the browser\'s own way leaves Show', async () => {
        const s = await shown('go', 1288, 800, 'dark');
        try {
          await s.openShow();
          await s.tab.sp('Runtime.evaluate', { expression: 'document.exitFullscreen()', awaitPromise: true });
          await s.tab.until(`!document.body.classList.contains('showing')`, 'leaving Show');
        } finally { await s.close(); }
      });
    });
  } finally { await daemon.stop(); }
}

await runMain(null, main, { failText: n => `${n} assertion group(s) FAILED` });
console.log('\nall assertions ok');
