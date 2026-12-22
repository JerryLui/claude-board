// Real-browser check for the one top bar Flow (`/`) and Boards (`/boards`) share:
// every box in it (the bar, the mark, each side of the switch, the two counts, the timer,
// Comment, theme) lands on the same pixels on both views, at 1440 and 2560 wide, light and
// dark; the switch and the counts hold the places they have at 1280, where the round page's
// wide column is not in force; no two of them touch at 600, 760 or 1000; the boards list and its filter run the bar's whole content
// width; an ordinary board page's own header sits on the same edges; and a click on that
// header's empty part picks nothing it hides, while its controls take theirs. Layout, which the DOM stand-in has none of
// (QUIRKS.md "The DOM stand-in's ceilings"): test/check-topbar.mjs holds the markup.
//
// NOT wired into test/run.mjs's `checks` array, on purpose: that suite has to pass on a
// machine with no Chrome installed. Run this one by hand:
//
//   node test/browser-check-topbar.mjs
//
// Without Chrome it prints a skip line and exits 0.
//
// Harness: test/browser-support.mjs -- the branch's own bin/daemon.mjs on a scratch port
// and a scratch store, headless Chrome over the DevTools Protocol. Run twice, with
// classic scrollbars and with whatever the Mac draws by default (QUIRKS.md "Headless
// Chrome's scrollbars follow the Mac's Show scroll bars setting"): the boards list here
// is long enough to scroll while Flow is not, and a bar that shifted by a
// scrollbar's width between the two is exactly the move this check is for. On an
// overlay-scrollbar Mac the board's restyled bar still takes 11px once a page scrolls.

import assert from 'node:assert/strict';
import { existsSync } from 'node:fs';
import { sessionToken } from '../src/secret.mjs';
import { runMain, skipFile, waitFor } from './support.mjs';
import { CHROME, clickAt, guardRun, measureTab, openTab, postJson, row, startScratchDaemon, withChrome } from './browser-support.mjs';

if (!existsSync(CHROME)) skipFile('browser-check-topbar', `browser-check-topbar: no Chrome at ${CHROME} (set CLAUDE_BOARD_CHROME_BIN to override)`);

const WIDTHS = [1440, 2560];
const NARROW = 1280; // under the round page's wide layout (ADR 138)
const HEIGHT = 900;
const THEMES = ['light', 'dark'];
const BOARDS = 60; // enough that the boards scroll at HEIGHT, with Flow empty

guardRun('browser-check-topbar', { deadlineMs: 180000 });

const px = n => `${Math.round(n * 100) / 100}px`;

// Every box the bar holds, by what a reader sees, plus the boards view's list and form.
const MEASURE_EXPR = `(function () {
  function box(sel) {
    var el = document.querySelector(sel);
    if (!el) return null;
    var r = el.getBoundingClientRect();
    return { left: r.left, top: r.top, width: r.width, height: r.height };
  }
  var bar = document.querySelector('header.board-head');
  var cs = bar ? getComputedStyle(bar) : null;
  var tabs = [].slice.call(document.querySelectorAll('a.view-tab'));
  var parts = {
    bar: box('header.board-head'),
    mark: box('header.board-head a.back-to-index'),
    'timer': box('header.board-head div#pomodoro-widget'),
    'Comment': box('header.board-head button#comment-mode-toggle'),
    'theme': box('header.board-head button#theme-toggle'),
    'need you': box('header.board-head span.bar-stat[data-stat="onYou"]'),
    'active': box('header.board-head span.bar-stat[data-stat="active"]'),
  };
  tabs.forEach(function (t) { var r = t.getBoundingClientRect(); parts['tab ' + t.textContent] = { left: r.left, top: r.top, width: r.width, height: r.height }; });
  return {
    parts: parts,
    content: bar ? { left: bar.getBoundingClientRect().left + parseFloat(cs.paddingLeft), width: bar.clientWidth - parseFloat(cs.paddingLeft) - parseFloat(cs.paddingRight) } : null,
    list: box('div.thread-list'),
    form: box('form.search-form'),
    background: getComputedStyle(document.body).backgroundColor,
    scrolls: document.documentElement.scrollHeight > window.innerHeight,
    docW: document.documentElement.clientWidth,
    scrollW: document.documentElement.scrollWidth,
    innerW: window.innerWidth,
  };
})()`;

/** A tab at `width` x HEIGHT under `theme`, held still on MEASURE_EXPR (openTab's options,
 * test/browser-support.mjs). */
const tabAt = (width, theme) => ({ width, height: HEIGHT, theme, expr: MEASURE_EXPR });

async function main() {
  const daemon = await startScratchDaemon('cb-topbar');
  try {
    const port = await daemon.port();
    const origin = `http://127.0.0.1:${port}`;
    const post = (url, body) => postJson(url, body, daemon.secret);
    const board = body => post(`${origin}/api/board`, body);
    for (let i = 0; i < BOARDS; i++) {
      await board({ title: `Session ${i + 1}`, blocks: [{ kind: 'markdown', text: `Board ${i + 1}` }] });
    }
    // One round waiting, so the bar counts it.
    await board({ title: 'Waiting session', wait: true,
      blocks: [{ kind: 'question', prompt: 'Ready?', widget: 'single', options: [{ label: 'Yes' }] }] });
    const longBoard = await board({ title: 'An ordinary board',
      blocks: Array.from({ length: 30 }, (_, i) => ({ kind: 'markdown', text: `Paragraph ${i + 1}.\n\nMore text, to scroll.` })) });
    const boardUrl = `${origin}${new URL(longBoard.url).pathname}`;
    // A named round's question over enough text to scroll: its options pass under the header.
    // (On a round that only asks, the header scrolls away and the answer bar takes its place.)
    const askedBoard = await board({ title: 'A board with a question', wait: true, blocks: [
      { kind: 'html', page: 'landing', html: '<header class="hero"><h1>Built</h1></header>' },
      { kind: 'question', prompt: 'Which one?', widget: 'single', options: Array.from({ length: 4 }, (_, i) => ({ label: `Option ${i + 1}` })) },
      ...Array.from({ length: 30 }, (_, i) => ({ kind: 'markdown', text: `Paragraph ${i + 1}.\n\nMore text, to scroll.` })) ] });
    const askedUrl = `${origin}${new URL(askedBoard.url).pathname}`;

    for (const [mode, classicScrollbars] of [['classic scrollbars', true], ['default scrollbars', false]]) {
    await withChrome({ tag: 'cb-topbar', classicScrollbars }, async ({ send, onEvent }) => {
      const cookie = sessionToken(daemon.secret);
      const at = {};
      const narrow = {};
      for (const theme of THEMES) narrow[theme] = await measureTab(send, onEvent, `${origin}/`, cookie, tabAt(NARROW, theme));
      for (const width of WIDTHS) {
        for (const theme of THEMES) {
          at[`${width} ${theme}`] = {
            flow: await measureTab(send, onEvent, `${origin}/`, cookie, tabAt(width, theme)),
            boards: await measureTab(send, onEvent, `${origin}/boards`, cookie, tabAt(width, theme)),
            board: await measureTab(send, onEvent, boardUrl, cookie, tabAt(width, theme)),
          };
        }
      }

      for (const width of WIDTHS) {
        await row(`${mode}, setup at ${width}px: light and dark really differ, the boards list scrolls and Flow does not`, note => {
          const light = at[`${width} light`];
          const dark = at[`${width} dark`];
          note(`background light ${light.boards.background}, dark ${dark.boards.background}`);
          assert.notEqual(light.boards.background, dark.boards.background);
          for (const m of [light, dark]) {
            assert.equal(m.boards.scrolls, true, 'the boards list scrolls');
            assert.equal(m.flow.scrolls, false, 'Flow does not');
          }
        });
      }

      for (const [key, m] of Object.entries(at)) {
        await row(`${mode}, at ${key}: every box in the top bar is the same on Flow and on Boards`, note => {
          const wrong = [];
          for (const [name, b] of Object.entries(m.flow.parts)) {
            assert.ok(b && b.width > 0, `setup: ${name} found on Flow`);
            const o = m.boards.parts[name];
            const line = `${name}: ${px(b.left)},${px(b.top)} ${px(b.width)}x${px(b.height)}`;
            note(line);
            if (!o || ['left', 'top', 'width', 'height'].some(k => Math.abs(o[k] - b[k]) > 0.01)) {
              wrong.push(`${line} on Flow, ${o ? `${px(o.left)},${px(o.top)} ${px(o.width)}x${px(o.height)}` : 'missing'} on Boards`);
            }
          }
          assert.deepEqual(Object.keys(m.boards.parts).sort(), Object.keys(m.flow.parts).sort());
          assert.deepEqual(wrong, []);
        });

        await row(`${mode}, at ${key}: the mark, the switch and the counts sit where they do at ${NARROW}px`, note => {
          const base = narrow[key.split(' ')[1]].parts;
          for (const name of ['mark', 'tab Flow', 'tab Boards', 'need you', 'active']) {
            const [a, b] = [m.flow.parts[name], base[name]];
            note(`${name}: ${px(a.left)} + ${px(a.width)}, at ${NARROW}px ${px(b.left)} + ${px(b.width)}`);
            assert.ok(Math.abs(a.left - b.left) <= 0.5 && Math.abs(a.width - b.width) <= 0.5, name);
          }
        });

        await row(`${mode}, at ${key}: the boards list and its filter run the bar's whole content width`, note => {
          const { content, list, form } = m.boards;
          note(`bar content ${px(content.left)} + ${px(content.width)}; list ${px(list.left)} + ${px(list.width)}; filter ${px(form.left)} + ${px(form.width)}`);
          for (const [name, b] of [['list', list], ['filter', form]]) {
            assert.ok(Math.abs(b.left - content.left) <= 0.5, `${name} starts where the bar's content does`);
            assert.ok(Math.abs(b.width - content.width) <= 0.5, `${name} is the bar's content width`);
          }
        });

        await row(`${mode}, at ${key}: an ordinary board page's header sits on the bar's edges`, note => {
          const bar = m.boards.parts.bar;
          const head = m.board.parts.bar;
          note(`bar ${px(bar.left)} + ${px(bar.width)}; board header ${px(head.left)} + ${px(head.width)}`);
          assert.ok(m.board.scrolls, 'setup: the board scrolls, as an ordinary board does');
          assert.ok(Math.abs(head.left - bar.left) <= 0.5 && Math.abs(head.width - bar.width) <= 0.5);
        });
      }

      await row(`${mode}: a click on the board header's empty part picks no option it hides, and one on its theme control is the control's`, async note => {
        const tab = await openTab(send, onEvent, askedUrl, cookie, { width: 1440, height: HEIGHT, theme: 'light', expr: 'true' });
        try {
          // A different option per run: the pick is kept on the board.
          const label = `Option ${classicScrollbars ? 2 : 3}`;
          const option = `[].slice.call(document.querySelectorAll('button.choice-single')).find(function (b) { return b.getAttribute('data-choice') === ${JSON.stringify(label)}; })`;
          await tab.evalPage(`(function () {
            document.documentElement.style.scrollBehavior = 'auto';
            var o = (${option}).getBoundingClientRect();
            var h = document.querySelector('header.board-head').getBoundingClientRect();
            window.scrollBy(0, (o.top + o.height / 2) - (h.top + h.height / 2));
          })()`);
          await tab.quiet();
          // A point inside both the header's box and the option's, on none of the header's controls.
          const at = await tab.evalPage(`(function () {
            var head = document.querySelector('header.board-head');
            var h = head.getBoundingClientRect();
            var opt = ${option};
            var o = opt.getBoundingClientRect();
            var held = [].slice.call(head.querySelectorAll('a, button')).map(function (c) { return c.getBoundingClientRect(); });
            var y = o.top + o.height / 2;
            var x = null;
            for (var i = o.left + 8; i < o.right - 8 && x === null; i += 8) {
              if (i > h.left && i < h.right && !held.some(function (r) { return i >= r.left - 4 && i <= r.right + 4; })) x = i;
            }
            var theme = document.querySelector('header.board-head button#theme-toggle').getBoundingClientRect();
            return { x: x, y: y, inHeader: y > h.top && y < h.bottom, picked: opt.classList.contains('selected'), scrollY: window.scrollY,
              header: h.top + ' to ' + h.bottom, theme: { x: theme.left + theme.width / 2, y: theme.top + theme.height / 2 },
              scheme: document.documentElement.getAttribute('data-theme') };
          })()`);
          note(`board scrolled to ${at.scrollY}px: header ${at.header}px, ${label} under it at ${px(at.x)},${px(at.y)}`);
          assert.ok(at.x !== null && at.inHeader, 'setup: the option lies under the header, clear of the header's controls');
          assert.equal(at.picked, false, 'setup: the option is not picked yet');
          await clickAt(tab, at);
          await clickAt(tab, at.theme);
          const scheme = await waitFor(() => tab.evalPage(`(function () { var t = document.documentElement.getAttribute('data-theme'); return t !== ${JSON.stringify(at.scheme)} && (t || 'none'); })()`), { timeoutMs: 1500 });
          note(`theme control: data-theme ${at.scheme} then ${scheme}`);
          assert.ok(scheme, 'the theme control takes its click');
          assert.equal(await tab.evalPage(`(${option}).classList.contains('selected')`), false, 'the click before it stayed on the header');
        } finally {
          await tab.close();
        }
      });

      await post(`${origin}/api/pomodoro/settings`, { enabled: true });
      for (const width of [600, 760, 1000]) {
        const m = await measureTab(send, onEvent, `${origin}/`, cookie, tabAt(width, 'light'));
        await row(`${mode}, at ${width}px with the timer on: no two boxes in the bar touch, and none leaves it`, note => {
          const boxes = Object.entries(m.parts).filter(([name]) => name !== 'bar');
          note(boxes.map(([name, b]) => `${name} ${px(b.left)},${px(b.top)} ${px(b.width)}x${px(b.height)}`).join('; '));
          const bar = m.parts.bar;
          const wrong = boxes.filter(([, b]) => b.left < bar.left - 0.5 || b.left + b.width > bar.left + bar.width + 0.5).map(([name]) => `${name} leaves the bar`);
          boxes.forEach(([a, p], i) => boxes.slice(i + 1).forEach(([b, q]) => {
            if (p.left < q.left + q.width && q.left < p.left + p.width && p.top < q.top + q.height && q.top < p.top + p.height) wrong.push(`${a} over ${b}`);
          }));
          assert.deepEqual(wrong, []);
        });
      }
      await post(`${origin}/api/pomodoro/settings`, { enabled: false });

      await row(`${mode}: no view scrolls sideways`, note => {
        const wrong = [];
        for (const [key, m] of Object.entries(at)) {
          for (const view of ['flow', 'boards']) {
            const v = m[view];
            if (v.scrollW > v.docW) wrong.push(`${key} ${view}: ${v.scrollW}px of content in a ${v.docW}px document`);
          }
        }
        note(`${Object.keys(at).length * 2} pages`);
        assert.deepEqual(wrong, []);
      });

      await row(`${mode}: at 2560px the bar runs the window, less the shell's gutters`, note => {
        const m = at['2560 light'].boards;
        note(`window ${m.innerW}px, document ${m.docW}px, bar ${px(m.parts.bar.width)}`);
        assert.ok(Math.abs(m.parts.bar.width - (m.docW - 48)) <= 0.5, 'the document width less the shell\'s two 24px gutters');
      });
    });
    }
  } finally {
    await daemon.stop();
  }
}

await runMain(null, main, { failText: n => `${n} row(s) FAILED` });
console.log('\nall rows ok');
