// Real-browser check for a round that asks (src/question-page.mjs), at 390, 820, 1288 and
// 1600px in the light and the dark theme: from 1000px a question stands beside its pictures
// in one window, the pane down to the window's foot and scrolling inside; under that they
// stand between what is asked and the options, most of one on a phone's first screen, the Tab
// key going the same way, and Send stays on screen. Nothing scrolls sideways, every text of the page
// clears 4.5:1 on what is drawn under it, a phone's targets are 44px, and a picture not on
// screen is laid out at the size it is shown at. The outline opens shrunk and the reader's own
// choice is kept; one press of Send on a round with one question sends, its button saying so while the
// daemon is slow, once it went and where it did not; and a Send goes back through the tab's own history of views. Layout, a real
// page load and a real `pagehide` are what the DOM stand-in has none of (QUIRKS.md "The DOM
// stand-in's ceilings"): test/check-question-page.mjs holds which round, which question and
// which picture, and test/browser-check-full-size.mjs full size.
//
// NOT wired into test/run.mjs's `checks` array, on purpose: that suite has to pass on a
// machine with no Chrome installed. Run this one by hand, with CLAUDE_BOARD_QUESTION_KEEP set
// to a folder to keep a screenshot of every view:
//
//   node test/browser-check-question-page.mjs

import assert from 'node:assert/strict';
import { mkdirSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { SECRET_HEADER, sessionToken } from '../src/secret.mjs';
import { readBoard } from '../src/store.mjs';
import { runMain, sleep, waitFor } from './support.mjs';
import { clickAt, evalIn, guardRun, openPhone, openTab, postJson, pressKey, requireChrome, row, startScratchDaemon, withChrome } from './browser-support.mjs';

guardRun('browser-check-question-page', { deadlineMs: 300000 });

const VIEWS = [390, 820, 1288, 1600].flatMap(width => ['light', 'dark'].map(theme => ({ width, height: width === 390 ? 844 : 900, theme })));
const BESIDE = 1000;

const mock = (name, colour) => ({ kind: 'html', html: `<style>body{margin:0;font:16px system-ui;background:${colour};color:#123}main{padding:32px;height:2400px}</style><main><h1>${name}</h1><p id="lede">A shelf with a lost atlas.</p></main>` });
const LONG = 'A book is late, then very late, then lost, and each step has its own letter. ';
const BLOCKS = [
  { kind: 'markdown', title: 'What this is about', text: LONG.repeat(60) },
  { kind: 'question', prompt: 'Which shelf page should the library open on?', explainer: 'A borrower lands here from the **search**, and most want one book they know by name.', widget: 'choose-between-rendered-variants',
    options: [{ label: 'A. A list of rows', description: 'Every copy on a row of its own.', block: mock('Rows', '#e8f0ff') }, { label: 'B. A wall of covers with a long name of its own', block: mock('Covers', '#fff0e0') },
      { label: 'C. A diagram', block: { kind: 'mermaid', text: 'flowchart TD\n  a[Search] --> b[Shelf]\n  b --> c[Loan]' } }],
    today: { html: mock('Today', '#eeeeee').html } },
  { kind: 'question', prompt: 'When is a book lost?', widget: 'single', options: [{ label: 'After 30 days', description: 'As the city library does.' }, { label: 'After 60 days' }],
    context: [{ kind: 'markdown', text: `# The three cases\n\n${LONG.repeat(80)}` }, { kind: 'code', lang: 'js', text: Array.from({ length: 80 }, (_, i) => `const day${i} = ${i};`).join('\n') }] },
  { kind: 'question', prompt: `${LONG}Which reminders go out, to whom, and who reads the answers that come back?`, widget: 'multi', options: [{ label: 'After a week' }, { label: 'After a month', description: 'By letter.' }] },
  { kind: 'question', prompt: 'What comes first?', widget: 'rank', options: [{ label: 'The search' }, { label: 'The shelf' }] },
  { kind: 'question', prompt: 'What have we missed?', widget: 'text' },
  { kind: 'mermaid', title: 'The road', text: 'flowchart LR\n  a[30 Dec: PostgreSQL answers every firm] --> b[One good week]\n  b --> c[Test runs on the flag]\n  c --> d[Every condition met]\n  d --> e[The flag goes on]' },
  { kind: 'mermaid', title: 'A small one', text: 'flowchart LR\n  a[Late] --> b[Lost]' },
  { kind: 'mermaid', title: 'Who writes', text: `sequenceDiagram\n${Array.from({ length: 14 }, (_, n) => `  P${n}->>P${n + 1}: a letter`).join('\n')}` },
  { kind: 'markdown', title: 'Decided', text: '1. One letter.\n2. One year.' },
  { kind: 'markdown', title: 'Smaller', text: '- the stamp\n- the card' },
];
const QUESTIONS = 5;

const READ = `(function () {
  function box(el) { var r = el.getBoundingClientRect(); return { x: r.left, y: r.top, r: r.right, b: r.bottom, w: r.width, h: r.height }; }
  function shown(el) { return !!el && el.getClientRects().length > 0 && getComputedStyle(el).visibility !== 'hidden'; }
  function all(sel, from) { return [].slice.call((from || document).querySelectorAll(sel)).filter(shown); }
  var probe = document.createElement('canvas').getContext('2d', { willReadFrequently: true });
  function over(base, css) { probe.fillStyle = 'rgb(' + base.join(',') + ')'; probe.fillRect(0, 0, 1, 1); probe.fillStyle = css; probe.fillRect(0, 0, 1, 1); return [].slice.call(probe.getImageData(0, 0, 1, 1).data, 0, 3); }
  function under(el) { var up = []; for (var n = el; n; n = n.parentElement) up.unshift(getComputedStyle(n).backgroundColor); return up.reduce(over, [255, 255, 255]); }
  function lum(c) { var v = c.map(function (x) { x /= 255; return x <= 0.03928 ? x / 12.92 : Math.pow((x + 0.055) / 1.055, 2.4); }); return 0.2126 * v[0] + 0.7152 * v[1] + 0.0722 * v[2]; }
  function ratio(el) { var bg = under(el), fg = over(bg, getComputedStyle(el).color), a = lum(fg), b = lum(bg); return (Math.max(a, b) + 0.05) / (Math.min(a, b) + 0.05); }
  var texts = all('.lead-eye, .lead-part .card-title, .lead-line, .lead-points > li, .lead-count, .ask-step b, .ask-step span, .ask-tab span, .ask-full, .comment-btn, .ask-move, .is-asked .question-prompt, .is-asked .question-explainer p, .is-asked .question-picks, .is-asked .opt-label, .is-asked .opt-desc, .is-asked .note-head label, .is-asked .btn-defer, .btn-send, .btn-discuss, .questions-left-pill, .head-round-label, .round-meta')
    .filter(function (el) { return el.textContent.trim() && !el.disabled; });
  var q = document.querySelector('.round-current .is-asked');
  var on = document.querySelector('.round-current.asks-lead') ? null : q;
  var pane = on && on.querySelector('.ask-pane');
  var seen = pane && all('.ask-picture', pane)[0];
  return {
    scrollW: document.documentElement.scrollWidth, clientW: document.documentElement.clientWidth,
    scrollH: document.documentElement.scrollHeight, win: window.innerHeight,
    step: on ? on.querySelector('.question-prompt').textContent : 'lead',
    questions: all('.ask-question').length,
    head: on && box(on.querySelector('.question-head')), answer: on && box(on.querySelector('.ask-answer')), pane: pane && box(pane), picture: seen && box(seen),
    scrolls: seen && seen.scrollHeight > seen.clientHeight + 1, pictureSideways: seen && seen.scrollWidth > seen.clientWidth + 1,
    frames: pane ? [].slice.call(pane.querySelectorAll('iframe.html-stage')).map(function (f) { var r = f.getBoundingClientRect(); return [Math.round(r.width), Math.round(r.height)]; }) : [],
    comment: pane && all('.ask-pane .comment-btn', on).map(box), full: pane && box(pane.querySelector('.ask-full')),
    svg: !!(pane && pane.querySelector('pre.mermaid svg')),
    send: box(document.getElementById('send-btn')), bar: box(document.querySelector('.send-bar')),
    low: texts.filter(function (el) { return ratio(el) < 4.5; }).map(function (el) { return el.className + ' ' + el.textContent.trim().slice(0, 30) + ' ' + ratio(el).toFixed(2); }), texts: texts.length,
    small: all('.lead-more > summary, .ask-step, .ask-tab, .ask-full, .comment-btn, .ask-move, .is-asked .card-choice, .is-asked .rank-move, .is-asked .btn-defer, .btn-send, .btn-discuss').map(function (el) { var r = box(el); return [el.className, Math.round(r.w), Math.round(r.h)]; }).filter(function (t) { return t[1] < 44 || t[2] < 44; }),
    cut: on ? all('.question-prompt, .card-choice, .rank-list li, .note-field textarea, .ask-move', on).filter(function (el) { var r = el.getBoundingClientRect(); return r.left < -0.5 || r.right > window.innerWidth + 0.5; }).length : 0,
    slim: document.documentElement.getAttribute('data-outline'), outline: shown(document.querySelector('aside.outline')) ? box(document.querySelector('aside.outline')).w : 0,
  };
})()`;

/** Waits until `expression` holds in `tab`, across the page loads on the way there. */
const landed = (tab, expression) => waitFor(() => tab.evalPage(expression).catch(() => false), { what: expression });

async function main() {
  requireChrome('browser-check-question-page');
  const daemon = await startScratchDaemon('cb-question');
  try {
    const origin = `http://127.0.0.1:${await daemon.port()}`;
    const post = (route, body) => postJson(`${origin}${route}`, body, daemon.secret);
    await post('/api/mission/SHELF', { title: 'A lost book no longer blocks the shelf', state: 'working' });
    const { boardId } = await post('/api/board', { title: 'Shelves: the grill', mission: 'SHELF', fresh: true, blocks: BLOCKS });
    const cookie = sessionToken(daemon.secret);
    await withChrome({ tag: 'cb-question', classicScrollbars: true }, async ({ send, onEvent }) => {
      const open = (url, view) => (view.width === 390
        ? openPhone(send, onEvent, url, cookie, { theme: view.theme })
        : openTab(send, onEvent, url, cookie, { ...view, expr: '1' }));
      const read = async tab => { await tab.quiet(); return tab.evalPage(READ); };
      const press = async (tab, sel, n = 0) => { await tab.evalPage(`document.querySelectorAll(${JSON.stringify(sel)})[${n}].click()`); return read(tab); };
      const clickOn = async (tab, sel) => clickAt(tab, await tab.evalPage(`(function () { var r = document.querySelector(${JSON.stringify(sel)}).getBoundingClientRect(); return { x: r.left + r.width / 2, y: r.top + r.height / 2 }; })()`));
      const keep = async (tab, name) => {
        const dir = process.env.CLAUDE_BOARD_QUESTION_KEEP;
        if (!dir) return;
        mkdirSync(dir, { recursive: true });
        const { data } = await tab.sp('Page.captureScreenshot', { format: 'png' });
        writeFileSync(path.join(dir, `${name}.png`), Buffer.from(data, 'base64'));
      };

      for (const view of VIEWS) {
        const beside = view.width >= BESIDE;
        await row(`at ${view.width} ${view.theme}: the lead, then each question ${beside ? 'beside its pictures in one window' : 'over its pictures and they over its options'}, Send on screen, nothing cut, nothing sideways, every text readable`, async note => {
          const tab = await open(`${origin}/b/${boardId}`, view);
          try {
            for (let step = 0; step <= QUESTIONS; step++) {
              const m = step === 0 ? await read(tab) : await press(tab, '.ask-step', step);
              await keep(tab, `${view.width}-${view.theme}-${step}`);
              const at = `step ${step}`;
              assert.equal(m.step, step === 0 ? 'lead' : BLOCKS[step].prompt, 'setup: the step on screen');
              assert.equal(m.questions, step === 0 ? 0 : 1, `${at}: one question on screen`);
              assert.ok(m.scrollW <= m.clientW, `${at}: the page scrolls sideways: ${m.scrollW}px in ${m.clientW}px`);
              assert.equal(m.cut, 0, `${at}: something is cut at the window's edge`);
              assert.deepEqual(m.low, [], `${at}: text under 4.5:1`);
              if (view.width === 390) assert.deepEqual(m.small, [], `${at}: a target under 44px`);
              if (m.pane) {
                assert.equal(m.pictureSideways, false, `${at}: the picture scrolls sideways`);
                assert.ok(m.frames.every(([w, h]) => w === m.frames[0][0] && w > m.pane.w - 4 && h > 200), `${at}: a picture off screen has another size: ${JSON.stringify(m.frames)}`);
              }
              if (step === 1) {
                const [c] = m.comment;
                assert.equal(m.comment.length, 1, `${at}: one Comment button`);
                assert.ok(c.r <= m.full.x && m.full.x - c.r < 16 && c.y === m.full.y && c.h === m.full.h && c.b <= m.picture.y, `${at}: Comment is not beside Full size over the picture: ${JSON.stringify([c, m.full, m.picture])}`);
              } else if (m.pane) assert.deepEqual(m.comment, [], `${at}: no Comment over a text`);
              if (m.pane && beside) {
                assert.ok(m.pane.x >= m.head.r && m.pane.x >= m.answer.r && m.pane.y <= m.head.y + 2 && m.answer.y >= m.head.b, `${at}: the pane is not beside the question and its answer`);
                assert.ok(m.scrollH <= m.win, `${at}: the page itself scrolls`);
                assert.ok(m.pane.b <= m.win && m.pane.b > m.win - 40, `${at}: the pane ends at ${m.pane.b} of ${m.win}`);
              }
              if (m.pane && !beside) {
                assert.ok(m.pane.y >= m.head.b && m.answer.y >= m.pane.b, `${at}: not what is asked, then its pictures, then its options`);
                assert.ok(Math.abs(m.picture.h - 0.45 * m.win) <= 1, `${at}: the picture is ${m.picture.h}px of ${m.win}`);
              }
              if (step === 1 && view.width === 390) {
                const seen = (m.win - m.picture.y) / m.picture.h;
                note(`the picture from ${Math.round(m.picture.y)}px, ${Math.round(100 * Math.min(1, seen))}% of it on the first screen`);
                assert.ok(seen >= 0.8, `${at}: ${Math.round(100 * seen)}% of the picture is on the first screen`);
              }
              if (step > 0 && !m.pane && beside) assert.ok(Math.abs((m.answer.x + m.answer.r) / 2 - (m.bar.x + m.bar.r) / 2) <= 1, `${at}: a question alone is not in the middle`);
              await tab.evalPage(`window.scrollTo({ top: 1e6, behavior: 'instant' })`);
              const low = await read(tab);
              assert.ok(low.send.y >= 0 && low.send.b <= low.win && low.send.x >= 0 && low.send.r <= low.clientW, `${at}: Send leaves the window when the page is scrolled to its end`);
              await tab.evalPage(`window.scrollTo({ top: 0, behavior: 'instant' })`);
            }
            const text = await press(tab, '.ask-step', 2);
            assert.equal(text.scrolls, true, 'a long text scrolls in the pane');
            if (beside) note(`question ${Math.round(text.answer.w)}px, picture ${Math.round(text.pane.w)}px by ${Math.round(text.picture.h)}px`);
          } finally { await tab.close(); }
        });
      }

      await row('on a phone Next, pressed at the foot of a step, opens the one after it at the top of the page, and the button it was stands clear of the home indicator', async note => {
        const tab = await open(`${origin}/b/${boardId}`, { width: 390, theme: 'light' });
        try {
          const INDICATOR = 34;
          await tab.sp('Emulation.setSafeAreaInsetsOverride', { insets: { bottom: INDICATOR, bottomMax: INDICATOR } });
          const NEXT = `[].slice.call(document.querySelectorAll('.round-current .ask-move[data-ask-move="1"]')).filter(function (b) { return b.checkVisibility({ checkVisibilityCSS: true }); })[0]`;
          const from = [];
          for (let step = 0; step < QUESTIONS; step++) {
            await tab.evalPage(`window.scrollTo({ top: 1e6, behavior: 'instant' })`);
            await tab.quiet();
            const at = await tab.evalPage(`(function () { var r = ${NEXT}.getBoundingClientRect(); return { x: r.left + r.width / 2, y: r.top + r.height / 2, under: window.innerHeight - r.bottom, scrolled: window.scrollY }; })()`);
            if (at.scrolled) assert.ok(at.under >= INDICATOR + 24, `step ${step}: the button stands ${at.under}px over the window's end`);
            from.push(at.scrolled);
            await clickAt(tab, at);
            const m = await read(tab);
            assert.equal(m.step, BLOCKS[step + 1].prompt, 'setup: the step on screen');
            assert.equal(await tab.evalPage('window.scrollY'), 0, `step ${step + 1} opens scrolled down, from ${at.scrolled}px`);
          }
          note(`pressed from ${from.join(', ')}px`);
          assert.ok(from.filter(Boolean).length >= 3, 'setup: the steps are longer than the window');
        } finally { await tab.close(); }
      });

      for (const [width, last] of [[390, 5], [820, 5], [1288, 3]]) {
        await row(`at ${width} Back and the row of steps open a step at the top of the page`, async () => {
          const tab = await open(`${origin}/b/${boardId}`, { width, height: width < BESIDE ? 700 : 500, theme: 'light' });
          try {
            for (const [sel, from, to] of [['.ask-step', 0, last], ['.is-asked .ask-move[data-ask-move="-1"]', last, last - 1], ['.ask-step', 0, 1]]) {
              await press(tab, '.ask-step', from);
              await tab.evalPage(`window.scrollTo({ top: 1e6, behavior: 'instant' })`);
              const m = await press(tab, sel, sel === '.ask-step' ? to : 0);
              assert.equal(m.step, BLOCKS[to].prompt, 'setup: the step on screen');
              assert.equal(await tab.evalPage('window.scrollY'), 0, `step ${to}, from ${from}`);
            }
            if (width < BESIDE) return;
            const answer = `document.querySelector('.is-asked .ask-answer')`;
            assert.ok(await tab.evalPage(`(function () { var a = ${answer}; a.scrollTop = 1e6; return a.scrollTop; })()`) > 0, 'setup: the answer is longer than its column');
            await press(tab, '.ask-step', 2);
            await press(tab, '.ask-step', 1);
            assert.equal(await tab.evalPage(`${answer}.scrollTop`), 0, 'the answer beside its pictures opens at its own top');
          } finally { await tab.close(); }
        });
      }

      await row('the part read first has one heading, its opening text\'s own, else the round\'s title', async () => {
        const { boardId: bare } = await post('/api/board', { title: 'Shelves: what a lost book costs', fresh: true, blocks: [{ kind: 'markdown', text: 'It blocks its shelf.' }, BLOCKS[5]] });
        for (const [id, want] of [[boardId, 'What this is about'], [bare, 'What a lost book costs']]) {
          const tab = await open(`${origin}/b/${id}`, { width: 1288, height: 900, theme: 'light' });
          try {
            await read(tab);
            assert.deepEqual(await tab.evalPage(`[].filter.call(document.querySelectorAll('.lead-title, .lead-open .card-title'), function (h) { return h.checkVisibility({ checkVisibilityCSS: true }) && parseFloat(getComputedStyle(h).fontSize) === 32; }).map(function (h) { return h.textContent; })`), [want]);
          } finally { await tab.close(); }
        }
      });

      const { boardId: inText } = await post('/api/board', { title: 'Shelves: a road in words', fresh: true, blocks: [
        { kind: 'markdown', title: 'The road in words', text: `A letter goes out at each step.\n\n\`\`\`mermaid\n${BLOCKS.find(b => b.title === 'The road').text}\n\`\`\`\n\nThen the book is lost.` },
        BLOCKS.find(b => b.title === 'A small one'), BLOCKS.find(b => b.title === 'Who writes'), BLOCKS.at(-1), BLOCKS[5]] });
      const ROAD = `(function () {
        var pre = document.querySelector('.lead-part pre.mermaid'), svg = pre.querySelector('svg');
        if (!svg || svg.querySelectorAll('.node').length < 5) return {};
        var r = svg.getBoundingClientRect(), p = pre.getBoundingClientRect();
        var nodes = [].map.call(svg.querySelectorAll('.node'), function (n) { return n.getBoundingClientRect(); });
        var pin = pre.parentElement.querySelector('.anchor-pin'), at = pin && pin.getBoundingClientRect();
        var second = [].filter.call(svg.querySelectorAll('.node'), function (n) { return /One good week/.test(n.textContent); })[0].getBoundingClientRect();
        return { px: parseFloat(getComputedStyle(svg.querySelector('.nodeLabel')).fontSize) * r.width / svg.viewBox.baseVal.width,
          inSight: nodes.filter(function (n) { return n.left >= p.left - 1 && n.right <= p.right + 1 && n.width > 0; }).length,
          over: pre.scrollWidth - pre.clientWidth, stop: pre.tabIndex, down: nodes[4].top > nodes[0].bottom, view: svg.getAttribute('viewBox'),
          second: [second.left + second.width / 2, second.top + 8], pinned: !!at && at.width > 0 && at.left < second.right && at.right > second.left && at.top < second.bottom && at.bottom > second.top };
      })()`;

      for (const width of [390, 1288]) for (const [where, id] of [['', boardId], [' in the opening text', inText]]) {
        await row(`at ${width} a flowchart read first${where} with no room as it was sent shows every step in its box with text at 14.5px or larger; a small one stays as it was sent, and another kind that is too wide scrolls, by the arrow keys too, and Enter opens a closed row`, async note => {
          const tab = await open(`${origin}/b/${id}`, { width, height: width === 390 ? 844 : 900, theme: 'light' });
          try {
            await read(tab);
            await tab.until(`document.querySelectorAll('.lead-part pre.mermaid > svg').length === 3`, 'the diagrams');
            const road = await tab.evalPage(ROAD);
            await keep(tab, `lead-diagram-${width}${where ? '-in-text' : ''}`);
            note(`${road.px.toFixed(1)}px text, ${road.down ? 'top to bottom' : 'left to right'}`);
            assert.deepEqual([road.inSight, road.over <= 0, road.stop, road.px >= 14.49 && road.px <= 17.1], [5, true, -1, true], JSON.stringify(road));
            const [small, wide] = await tab.evalPage(`[].slice.call(document.querySelectorAll('.lead-part pre.mermaid'), 1).map(function (p) {
              var r = p.querySelector('svg').getBoundingClientRect(), n = p.querySelectorAll('.node');
              return { over: p.scrollWidth - p.clientWidth, stop: p.tabIndex, side: r.left - p.getBoundingClientRect().left, room: p.clientWidth - r.width, row: n.length === 2 && Math.abs(n[0].getBoundingClientRect().top - n[1].getBoundingClientRect().top) < 2 };
            })`);
            assert.ok(small.row && small.over <= 0 && small.stop === -1 && Math.abs(small.side - small.room / 2) <= 1, `the small one: ${JSON.stringify(small)}`);
            assert.ok(wide.over > 200 && wide.stop === 0, `the wide one: ${JSON.stringify(wide)}`);
            await tab.evalPage(`document.querySelectorAll('.lead-part pre.mermaid')[2].focus()`);
            await pressKey(tab, 'ArrowRight');
            await tab.until(`document.querySelectorAll('.lead-part pre.mermaid')[2].scrollLeft > 0`, 'the arrow key');
            assert.equal(await tab.evalPage(`document.querySelector('.lead-in').checkVisibility({ contentVisibilityAuto: true, checkVisibilityCSS: true }) && document.querySelector('.lead-more').open`), false, 'setup: a closed row');
            await tab.evalPage(`document.querySelector('.lead-more > summary').focus()`);
            await pressKey(tab, 'Enter');
            await tab.until(`document.querySelector('.lead-more').open && document.querySelector('.lead-in').getBoundingClientRect().height > 40`, 'the row to open');
          } finally { await tab.close(); }
        });
      }

      await row('a comment on a step of a flowchart laid out again stays on that step as the window narrows and widens, in the dark too, and its Pull-out opens it as it stands', async () => {
        const tab = await open(`${origin}/b/${boardId}`, { width: 1288, height: 900, theme: 'light' });
        const resize = width => tab.sp('Emulation.setDeviceMetricsOverride', { width, height: 900, deviceScaleFactor: 1, mobile: false });
        const settled = async (down, what) => { await tab.until(`${ROAD}.down === ${down}`, what); await tab.quiet(); const m = await tab.evalPage(ROAD); assert.deepEqual([m.inSight, m.pinned], [5, true], `${what}: ${JSON.stringify(m)}`); return m; };
        try {
          await read(tab);
          await tab.evalPage(`document.querySelector('.lead-drawing .comment-btn').scrollIntoView({ block: 'center', behavior: 'instant' })`);
          await tab.quiet();
          await clickOn(tab, '.lead-drawing .comment-btn');
          await tab.evalPage(`document.querySelector('.lead-part pre.mermaid').scrollIntoView({ block: 'center', behavior: 'instant' })`);
          await tab.quiet();
          const start = await tab.evalPage(ROAD);
          assert.equal(start.down, false, 'setup: across at 1288');
          await clickAt(tab, { x: start.second[0], y: start.second[1] });
          await tab.until(`!!document.querySelector('.lead-drawing .comment-form.open')`, 'the comment form');
          await tab.evalPage(`(function () { var f = document.querySelector('.lead-drawing .comment-form'); f.querySelector('input[type=text]').value = 'Two weeks'; f.requestSubmit(); })()`);
          await settled(false, 'the comment');
          await resize(500);
          const narrow = await settled(true, 'the narrow window');
          await tab.evalPage(`document.querySelector('.lead-drawing .pull-out').click()`);
          await tab.until(`!!document.querySelector('.lens-stage svg')`, 'full size');
          const full = await tab.evalPage(`[document.querySelector('.lens-stage svg').getAttribute('viewBox'), document.querySelectorAll('.lens-stage .anchor-pin').length]`);
          assert.deepEqual(full, [narrow.view, 1]);
          await tab.sp('Emulation.setEmulatedMedia', { features: [{ name: 'prefers-color-scheme', value: 'dark' }] });
          await tab.quiet();
          assert.equal(await tab.evalPage(`document.querySelector('.lens-stage svg').getAttribute('viewBox')`), narrow.view, 'a theme switch keeps the way it lies');
          // Heard while it is still open, so that nothing about its width changes as it closes.
          await resize(1288);
          await tab.until(`document.querySelector('.lead-part pre.mermaid').clientWidth > 800`, 'full size in the wide window');
          await tab.quiet();
          await pressKey(tab, 'Escape');
          await settled(false, 'the wide window again');
        } finally { await tab.close(); }
      });

      // Classic scrollbars take 11px: a drawing that fits by less than that, on a page only its own height
      // makes scroll, is what a room that followed the scrollbar would draw over and over. The library's
      // tooltip, 6px under the document (QUIRKS.md), hides that by scrolling every page: here it is pinned.
      const chain = (from, n) => Array.from({ length: n }, (_, i) => `  ${from}${i}[Then step ${i}] --> ${from}${i + 1}[Then step ${i + 1}]`).join('\n');
      const fan = (n, long) => `flowchart TB\n${Array.from({ length: n }, (_, i) => `  s[The start] --> f${i}[A letter goes out to borrower ${i} of the shelf] --> c0`).join('\n')}\n${chain('c', long)}`;
      const DRAWING = `(function () { var pre = document.querySelector('.lead-part pre.mermaid'), svg = pre && pre.querySelector('svg'); return !svg ? {} : { room: pre.clientWidth, view: svg.viewBox.baseVal.width, height: svg.getBoundingClientRect().height, page: document.documentElement.scrollHeight, over: pre.scrollWidth - pre.clientWidth }; })()`;
      const lone = async text => (await post('/api/board', { title: 'Shelves: one flowchart', fresh: true, blocks: [{ kind: 'mermaid', title: 'The road', text }, BLOCKS[5]] })).boardId;

      await row('a flowchart that fits as sent by less than a scrollbar, on a page its own height makes scroll, is laid out a few times at the most and stands still', async note => {
        const tab = await open(`${origin}/b/${await lone(fan(3, 7))}`, { width: 1150, height: 400, theme: 'light' });
        const resize = (width, height) => tab.sp('Emulation.setDeviceMetricsOverride', { width, height, deviceScaleFactor: 1, mobile: false });
        try {
          await read(tab);
          const sent = await tab.evalPage(DRAWING);
          assert.ok(sent.view > 850 && sent.view * 14.5 / 13 <= sent.room && sent.over <= 0, `setup: it fits as sent: ${JSON.stringify(sent)}`);
          const fits = 1150 - (sent.room - Math.ceil(sent.view * 14.5 / 13));
          await tab.evalPage(`(function () { window.__laid = 0; new MutationObserver(function (all) { window.__laid += all.filter(function (m) { return m.addedNodes.length; }).length; }).observe(document.querySelector('.lead-part pre.mermaid'), { childList: true }); })()`);
          await tab.evalPage(`document.head.insertAdjacentHTML('beforeend', '<style>.mermaidTooltip{top:0;left:0}</style>')`);
          const count = () => tab.evalPage('window.__laid');
          const stood = async (width, height) => { await resize(width, height); await sleep(400); return tab.evalPage(DRAWING); };
          const moving = [];
          // Between the height of the page with the drawing as it lies in a tall window and in a short one.
          for (const width of [fits - 9, fits - 3, fits + 3]) {
            const tall = await stood(width, 3000);
            const short = await stood(width, 300);
            await stood(width, Math.round(short.page + (tall.height - short.height) / 2));
            const before = await count();
            await sleep(500);
            moving.push(await count() - before);
          }
          const laid = await count();
          note(`fits as sent from ${fits}px; laid out ${laid} times over nine windows`);
          assert.deepEqual([moving, laid >= 1 && laid <= 9], [[0, 0, 0], true], `${laid} times in all`);
        } finally { await tab.close(); }
      });

      await row('a tall flowchart too wide every way it is laid out keeps the narrowest, never one long row', async note => {
        const tab = await open(`${origin}/b/${await lone(fan(5, 12))}`, { width: 900, height: 900, theme: 'light' });
        try {
          await read(tab);
          const m = await tab.evalPage(DRAWING);
          note(`${Math.round(m.view)} by ${Math.round(m.height)}, ${Math.round(m.over)}px to scroll`);
          assert.ok(m.over > 0 && m.over < 600 && m.height > m.view / 2, JSON.stringify(m));
        } finally { await tab.close(); }
      });

      for (const [width, height] of [[390, 844], [1288, 900], [1600, 900]]) {
        await row(`at ${width} the Tab key, from the page's top, reaches every control of a question once each, in the order of the markup: the names, the picture, the options, the note and the way on`, async note => {
          const tab = await open(`${origin}/b/${boardId}`, { width, height, theme: 'light' });
          try {
            await tab.sp('Emulation.setFocusEmulationEnabled', { enabled: true });
            for (const step of [1, 2]) {
              await press(tab, '.ask-step', step);
              const owed = await tab.evalPage(`(function () {
                window.scrollTo(0, 0);
                var top = document.createElement('span'); top.tabIndex = -1; document.body.prepend(top); top.focus(); top.remove();
                window.__owed = [].filter.call(document.querySelectorAll('.is-asked :is(button, textarea, input, iframe)'), function (el) { return !el.disabled && el.checkVisibility({ checkVisibilityCSS: true }); });
                return window.__owed.map(function (el) { return el.tagName.toLowerCase() + ' ' + (el.getAttribute('aria-label') || el.textContent || el.placeholder || '').trim().slice(0, 30); });
              })()`);
              assert.ok(owed.length >= 8, `setup: ${owed.length} controls`);
              const walked = [];
              for (let i = 0, out = 0; i < 80 && out < 3; i++) {
                await pressKey(tab, 'Tab');
                await sleep(40);
                const at = await tab.evalPage(`document.activeElement === document.body ? null : window.__owed.indexOf(document.activeElement)`);
                out = at === null ? out + 1 : 0;
                if (walked.includes(at) && at !== walked.at(-1)) break;
                if (at !== null && at !== -1 && at !== walked.at(-1)) walked.push(at);
              }
              note(`question ${step}: ${walked.length} controls`);
              assert.deepEqual(walked.map(k => owed[k]), owed, `question ${step}`);
            }
          } finally { await tab.close(); }
        });
      }

      await row('the outline opens shrunk on a round that asks, from the first paint, and the reader\'s own choice stays wide', async () => {
        const tab = await open(`${origin}/b/${boardId}`, { width: 1288, height: 900, theme: 'light' });
        try {
          const m = await read(tab);
          assert.deepEqual([m.slim, m.outline], ['slim', 66]);
          const served = await (await fetch(`${origin}/b/${boardId}`, { headers: { [SECRET_HEADER]: daemon.secret } })).text();
          assert.match(served, /<html[^>]*data-outline="slim"/);
          assert.equal(await tab.evalPage(`localStorage.getItem('cb-outline')`), null);
        } finally { await tab.close(); }
      });

      await row('in comment mode a click on a mock beside its question comments on what was clicked, framed under the mouse before: the pin stands there, and the comment is listed under the mock, in the pane; an option still picks', async note => {
        const tab = await open(`${origin}/b/${boardId}`, { width: 1288, height: 900, theme: 'light' });
        try {
          await press(tab, '.ask-step', 1);
          await clickOn(tab, '.is-asked .ask-tabs .comment-btn');
          assert.deepEqual(await tab.evalPage(`[document.querySelector('.is-asked .comment-btn').getAttribute('aria-pressed'), document.querySelectorAll('.comment-form.open').length]`), ['true', 0]);
          const frame = await tab.evalPage(`(function () { var r = document.querySelector('.is-asked .ask-picture.is-shown iframe').getBoundingClientRect(); return [r.left, r.top]; })()`);
          await tab.sp('Input.dispatchMouseEvent', { type: 'mouseMoved', x: frame[0] + 80, y: frame[1] + 121 });
          const framed = async () => {
            for (const { targetId } of (await send('Target.getTargets')).targetInfos.filter(t => t.type === 'iframe')) {
              const { sessionId } = await send('Target.attachToTarget', { targetId, flatten: true });
              if (await evalIn(send, sessionId, `(document.querySelector('h1') || {}).textContent === 'Rows' && getComputedStyle(document.querySelector('#lede')).outlineStyle === 'solid'`)) return true;
            }
            return false;
          };
          await waitFor(framed, { what: 'the frame round the part under the mouse' });
          await keep(tab, 'comment-hover');
          await clickAt(tab, { x: frame[0] + 80, y: frame[1] + 121 });
          await tab.until(`!!document.querySelector('.is-asked .ask-picture.is-shown .comment-form.open')`, 'the comment form');
          await tab.evalPage(`(function () { var f = document.querySelector('.is-asked .ask-picture.is-shown .comment-form'); f.querySelector('input[type=text]').value = 'Keep the atlas'; f.requestSubmit(); })()`);
          const m = await read(tab);
          await keep(tab, 'comment');
          const pin = await tab.until(`(function () { var p = document.querySelector('.is-asked .ask-picture.is-shown .anchor-pin'); var r = p && p.getBoundingClientRect(); return r && r.width ? [r.left - ${frame[0]}, r.top - ${frame[1]}] : null; })()`, 'the pin');
          note(`clicked at 80, 121 in the mock; the pin at ${pin.map(Math.round).join(', ')}`);
          assert.ok(pin[0] > 0 && pin[0] < 806 && Math.abs(pin[1] - 121) < 40, `the pin is not on what was clicked: ${pin}`);
          const item = await tab.evalPage(`(function () { var r = document.querySelector('.is-asked .ask-picture.is-shown .comment-item').getBoundingClientRect(); return [r.top, r.bottom, r.height]; })()`);
          assert.ok(item[2] > 0 && item[0] >= m.pane.y && item[1] <= m.pane.b + 1, `the comment is on screen in the pane: ${item}`);
          assert.ok(m.frames[0][1] > 300, 'and leaves the mock most of it');
          await clickOn(tab, '.is-asked [data-choice]:nth-of-type(2)');
          assert.deepEqual(await tab.evalPage(`[document.querySelectorAll('.is-asked .selected').length, document.querySelector('.is-asked .comment-btn').getAttribute('aria-pressed')]`), [1, 'true']);
        } finally { await tab.close(); }
      });

      await row('Enter on the pane\'s Comment button opens the comment on the whole picture in view, the writing in its field', async () => {
        const tab = await open(`${origin}/b/${boardId}`, { width: 1288, height: 900, theme: 'light' });
        try {
          await press(tab, '.ask-step', 1);
          await press(tab, '.is-asked .ask-tab', 1);
          await tab.evalPage(`document.querySelector('.is-asked .ask-tabs .comment-btn').focus()`);
          await pressKey(tab, 'Enter');
          assert.deepEqual(await tab.evalPage(`(function () { var f = document.activeElement.closest('.comment-form'); return [document.body.classList.contains('comment-mode'), !!f && f.classList.contains('open') && !!f.closest('.ask-picture.is-shown'), f && f.getAttribute('data-anchor-kind')]; })()`), [true, true, 'block']);
        } finally { await tab.close(); }
      });

      await row('on a landing an option drawn as a diagram is picked by a click on one of its steps with Comment on, and no comment opens', async () => {
        const { boardId: built } = await post('/api/board', { title: 'Shelves: built', fresh: true, blocks: [{ ...mock('Built', '#eeeeee'), page: 'landing' }, { ...BLOCKS[1], today: undefined, options: [BLOCKS[1].options[2], BLOCKS[1].options[0]] }] });
        const tab = await open(`${origin}/b/${built}`, { width: 1288, height: 900, theme: 'light' });
        try {
          await tab.until(`!!document.querySelector('.choice-variant pre.mermaid svg .node')`, 'the diagram');
          await clickOn(tab, '#comment-mode-toggle');
          await tab.evalPage(`document.querySelector('.choice-variant .node').scrollIntoView({ block: 'center', behavior: 'instant' })`);
          await tab.quiet();
          await keep(tab, 'landing-variant');
          await clickOn(tab, '.choice-variant .node');
          assert.deepEqual(await tab.evalPage(`[document.body.classList.contains('comment-mode'), document.querySelector('.choice-variant').classList.contains('selected'), document.querySelectorAll('.comment-form.open').length, document.querySelectorAll('.round-current .comment-btn').length]`), [true, true, 0, 0]);
        } finally { await tab.close(); }
      });

      const ONE = { kind: 'question', prompt: 'Which?', widget: 'single', options: [{ label: 'This' }, { label: 'That' }] };
      const NOTE_FIELD = '.is-asked textarea[data-note-for]';
      const typed = async (tab, text) => { await clickOn(tab, NOTE_FIELD); await tab.sp('Input.insertText', { text }); };
      for (const [width, where, sel] of [[1288, 'the bar', '#send-btn'], [1288, 'the foot', '.is-asked .ask-send'], [390, 'the bar', '#send-btn'], [390, 'the foot', '.is-asked .ask-send']]) {
        await row(`at ${width} on a round with one question, one click on Send in ${where} sends, a pick or a note alone: its button reads that it is sending, that it did not go and why with the answer kept, and that it went`, async () => {
          for (const [what, answer, want] of [
            ['a pick', tab => clickOn(tab, '.is-asked .choice-single'), ['answered', 'This', '']],
            ['a pick and a note', async tab => { await clickOn(tab, '.is-asked .choice-single'); await typed(tab, 'after June'); }, ['answered', 'This', 'after June']],
            ['a note alone', tab => typed(tab, 'neither'), ['unanswered', null, 'neither']],
          ]) {
            const { boardId: one } = await post('/api/board', { title: `Loans: ${what}`, fresh: true, blocks: [ONE] });
            const tab = await open(`${origin}/b/${one}`, { width, height: width === 390 ? 844 : 900, theme: 'dark' });
            const out = [];
            const off = onEvent(m => { if (m.method === 'Fetch.requestPaused' && m.sessionId === tab.sessionId) out.push(m.params.requestId); });
            // The words on the pressed button as a reader has them: on screen, uncovered, at full strength.
            const said = () => tab.evalPage(`(function () {
              var b = document.querySelector(${JSON.stringify(sel)}), r = b && b.getBoundingClientRect();
              if (!r || !r.width) return null;
              var over = document.elementFromPoint(r.left + r.width / 2, r.top + r.height / 2);
              return { text: b.textContent, off: b.disabled, seen: b.contains(over), dim: getComputedStyle(b).opacity !== '1', why: document.getElementById('send-status').textContent };
            })()`);
            try {
              await tab.sp('Fetch.enable', { patterns: [{ urlPattern: '*/submit' }] });
              await answer(tab);
              await clickOn(tab, sel);
              assert.deepEqual(await said(), { text: 'Sending…', off: true, seen: true, dim: false, why: '' }, `${what}: while the daemon has not answered`);
              await waitFor(() => out.length, { what: 'the submit' });
              await keep(tab, `one-${width}-${where.slice(4)}-sending`);
              await clickOn(tab, sel);
              await tab.sp('Fetch.failRequest', { requestId: out[0], errorReason: 'ConnectionRefused' });
              await tab.until(`document.querySelector(${JSON.stringify(sel)}).textContent !== 'Sending…'`, 'the failure said');
              await keep(tab, `one-${width}-${where.slice(4)}-failed`);
              assert.deepEqual(await said(), { text: 'Not sent, try again', off: false, seen: true, dim: false, why: 'The board did not answer. What you picked and wrote is still here.' }, what);
              assert.deepEqual([out.length, readBoard(one, daemon.home).rounds[0].status], [1, 'open'], `${what}: a second click while it is out posts nothing`);
              await clickOn(tab, sel);
              await waitFor(() => out.length === 2, { what: 'the second submit' });
              await tab.sp('Fetch.continueRequest', { requestId: out[1] });
              await tab.until(`(document.querySelector(${JSON.stringify(sel)}) || {}).textContent === 'Sent'`, 'that it went');
              await keep(tab, `one-${width}-${where.slice(4)}-sent`);
              assert.deepEqual(await said(), { text: 'Sent', off: true, seen: true, dim: false, why: '' }, what);
              const sent = readBoard(one, daemon.home);
              const { status, choice, note: words } = Object.values(sent.answers)[0];
              assert.deepEqual([sent.rounds[0].status, status, choice, words], ['sent', ...want], what);
              await landed(tab, `location.pathname === '/'`);
            } finally { off(); await tab.close(); }
          }
        });
      }

      await row('before the page\'s script is live an option, a note and Send take neither a click nor the keyboard, looking as they will; once it is, one press of each sends', async () => {
        const { boardId: late } = await post('/api/board', { title: 'Loans: a late script', fresh: true, blocks: [ONE] });
        const PARTS = ['.is-asked .choice-single', NOTE_FIELD, '#send-btn', '.is-asked .ask-send'];
        const LOOKS = `${JSON.stringify(PARTS)}.map(function (sel) { var s = getComputedStyle(document.querySelector(sel)); return [s.color, s.backgroundColor, s.borderTopColor, s.opacity]; })`;
        const held = {};
        const off = onEvent(m => { if (m.method === 'Fetch.requestPaused' && m.sessionId === held.sessionId) held.script = m.params.requestId; });
        const opening = open(`${origin}/b/${late}`, { width: 1288, height: 900, theme: 'dark', prepare: async (sp, sessionId) => {
          Object.assign(held, { sp, sessionId, evalPage: expression => sp('Runtime.evaluate', { expression, returnByValue: true }).then(r => r.result.value) });
          await sp('Fetch.enable', { patterns: [{ urlPattern: '*/ui-*.js' }] });
        } });
        try {
          await waitFor(() => held.script, { what: 'the script asked for' });
          await waitFor(() => held.evalPage(`!!document.querySelector('#send-btn') && document.querySelector('#send-btn').getClientRects().length > 0`), { what: 'the page drawn' });
          const before = await held.evalPage(LOOKS);
          await held.evalPage(`window.__took = []; ['click', 'focusin'].forEach(function (type) { document.addEventListener(type, function (ev) { if (ev.target.closest('button, textarea')) window.__took.push(type + ' ' + ev.target.className); }, true); })`);
          for (const sel of PARTS) {
            await clickOn(held, sel);
            await held.evalPage(`document.querySelector(${JSON.stringify(sel)}).focus()`);
          }
          assert.deepEqual(await held.evalPage('window.__took'), []);
          await held.sp('Fetch.continueRequest', { requestId: held.script });
          const tab = await opening;
          assert.deepEqual(await tab.evalPage(LOOKS), before);
          await clickOn(tab, PARTS[0]);
          await clickOn(tab, '#send-btn');
          await landed(tab, `location.pathname === '/'`);
          assert.deepEqual(Object.values(readBoard(late, daemon.home).answers).map(a => a.choice), ['This']);
          await tab.close();
        } finally { off(); }
      });

      await row('a Send goes back to Boards, with its search, when the round was opened from there, a reload between them', async () => {
        const { boardId: asked } = await post('/api/board', { title: 'Loans: one question', fresh: true, blocks: [ONE] });
        const tab = await open(`${origin}/boards?q=loans`, { width: 1288, height: 900, theme: 'light' });
        try {
          await tab.evalPage(`location.assign('/b/${asked}')`);
          await landed(tab, `document.readyState === 'complete' && !!document.querySelector('.is-asked')`);
          await tab.evalPage(`window.__cbBefore = true`);
          await tab.sp('Page.reload');
          await landed(tab, `!window.__cbBefore && document.readyState === 'complete' && !!document.querySelector('.is-asked')`);
          await press(tab, '.is-asked .choice-single');
          await tab.evalPage(`document.getElementById('send-btn').click()`);
          await landed(tab, `location.pathname === '/boards'`);
          assert.equal(await tab.evalPage(`location.search`), '?q=loans');
          assert.equal(readBoard(asked, daemon.home).rounds[0].status, 'sent');
        } finally { await tab.close(); }
      });
    });
  } finally {
    await daemon.stop();
  }
}

await runMain(null, main, { failText: n => `${n} row(s) FAILED` });
console.log('\nall rows ok');
