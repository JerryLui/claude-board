// Real-browser check for the outline left of the page (src/outline.mjs), at 390, 820, 1288
// and 1600px in the light and the dark theme: from 1000px it stands beside the page, 282px
// wide or 66px shrunk, over nothing, the header, the cards and the send bar whole in what is
// left; under that it is a drawer over an inert page, opened by a button that covers no text,
// keeping the focus inside and closing on Esc. Nothing scrolls sideways, every text in it
// clears 4.5:1 on the background drawn under it, and a phone's targets are 44px. A press on a
// part brings that part under the header and marks it while scrolling, the marks follow a
// round answered on another board, a picture's address brings that picture under the header, a kept shrunk outline is drawn shrunk from the first
// paint, and a page opened from disk moves between its rounds. The button of the list of rounds
// (src/rounds-list.mjs) stands in the header, over nothing, on every kind of round; the list it
// opens is whole inside the window and over the header, scrolls inside itself, and a press on a
// line goes there, in this tab or a new one. The yellow button beside it, back to the round that
// waits, stands in the same row, on a phone 44px tall, and a detour over rounds of this board and
// another ends on the question left, its pick there. On a full-page round both give way to the title by
// the room the outline leaves the header. Layout and a real press are
// what the DOM stand-in has none of (QUIRKS.md "The DOM stand-in's ceilings"):
// test/check-outline.mjs holds what it lists and how it answers.
//
// NOT wired into test/run.mjs's `checks` array, on purpose: that suite has to pass on a
// machine with no Chrome installed. Run this one by hand, with CLAUDE_BOARD_OUTLINE_KEEP set
// to a folder to keep a screenshot of every view:
//
//   node test/browser-check-outline.mjs

import assert from 'node:assert/strict';
import { mkdirSync, rmSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { sessionToken } from '../src/secret.mjs';
import { stageMarks } from '../src/stage-marks.mjs';
import { readBoard } from '../src/store.mjs';
import { runMain, sleep, waitFor } from './support.mjs';
import { rowsLanding } from './fixtures/kit-pages.mjs';
import { clickAt, copyArchive, evalIn, guardRun, openPhone, openTab, postJson, pressKey, pressMock, requireChrome, row, startScratchDaemon, withChrome } from './browser-support.mjs';

guardRun('browser-check-outline', { deadlineMs: 600000 });

const VIEWS = [390, 820, 1288, 1600].flatMap(width => ['light', 'dark'].map(theme => ({ width, height: width === 390 ? 844 : 900, theme })));
const BESIDE = 1000;
const WIDE = 282;
const SLIM = 66;

const ask = (labels, action) => ({ kind: 'question', prompt: 'Which shelf?', widget: 'single', options: labels.map(label => ({ label })), ...(action ? { action } : {}) });
const part = (name, height) => `<section class="part" data-part="${name}" style="min-height:${height}px"><h2>${name}</h2><p>On Monday Bo reports a lost atlas.</p></section>`;
const PARTS = ['Top', 'What happens today', 'Under the hood', 'The steps to done'];
const GO = [
  { kind: 'html', page: 'go', html: PARTS.map((name, i) => part(name, 500 + i * 200)).join('') },
  { kind: 'markdown', title: 'The checklist', text: 'One line.' },
];
const ARTIFACT = '<div style="height:2000px">A shelf plan</div>';
const LONG = 'Lost books: a question whose title is far too long to stand on one line of an outline';

async function seed(origin, secret, home) {
  const post = (route, body) => postJson(`${origin}${route}`, body, secret);
  await post('/api/mission/SHELF', { title: 'A lost book no longer blocks the shelf', state: 'working' });
  const round = (title, blocks, boardId) => post('/api/board', { title, blocks, mission: 'SHELF', ...(boardId ? { boardId } : { fresh: true }) });
  const send = (boardId, n) => post(`/api/board/${boardId}/submit`, { action: 'send', round: n, answers: [], comments: [] });
  const a = (await round('Lost books: two questions', [ask(['One', 'Two'])])).boardId;
  await post(`/api/board/${a}/submit`, { action: 'send', round: 1, answers: [{ id: readBoard(a, home).blocks[0].id, choice: 'One' }], comments: [] });
  await round('Lost books: ready to build', [...GO, ask(['Fire', 'Hold'], 'fire')], a);
  await send(a, 2);
  await round('Lost books: the plan drawn', [{ kind: 'html', html: ARTIFACT }], a);
  await send(a, 3);
  await round(LONG, [{ kind: 'markdown', text: 'Read this first. '.repeat(200) }, ask(['One', 'Two']), ask(['Left', 'Right'])], a);
  const b = (await round('Lost books: landing brief', [ask(['Merge', 'Hold'], 'merge')])).boardId;
  await send(b, 1);
  await round('Lost books: landing brief 2', [ask(['Merge', 'Hold'], 'merge')], b);
  assert.deepEqual([a, b].map(id => readBoard(id, home).rounds.length), [4, 2], 'setup: four rounds and two');
  return { a, b, send };
}

/** Two boards of one mission: one whose sent first round holds a stage twice
 * the window's height, a figure 700px down the next, a graph and a strip; and one to
 * reach them from. */
async function seedPictures(origin, secret) {
  const post = (route, body) => postJson(`${origin}${route}`, body, secret);
  await post('/api/mission/PICTURES', { title: 'A shelf drawn', state: 'working' });
  const round = async (title, blocks, boardId) => (await post('/api/board', { title, blocks, mission: 'PICTURES', ...(boardId ? { boardId } : { fresh: true }) })).boardId;
  const tall = height => ({ kind: 'html', html: `<div style="height:${height}px">A shelf</div>` });
  const board = await round('Shelf: the plan', [
    { ...tall(1800), page: 'go' },
    { kind: 'html', html: `<style>body { margin: 0 }</style><div style="height:700px">Over it</div><figure aria-label="The deep shelf. Four deep." style="margin:0;height:300px"></figure><div style="height:900px"></div>` },
    { kind: 'markdown', text: 'Between them. '.repeat(200) },
    { kind: 'mermaid', title: 'Order of work', text: 'flowchart TB\n  a[Read] --> b[Check]\n  b --> c[Lend]' },
    { kind: 'strip', title: 'Screens', shots: ['The shelf', 'The desk', 'The door'].map((title, i) => ({ title, after: tall(700 + i * 300) })) },
    tall(1500),
  ]);
  await post(`/api/board/${board}/submit`, { action: 'send', round: 1, answers: [], comments: [] });
  await round('Shelf: a last word', [{ kind: 'markdown', text: 'Built. '.repeat(900) }], board);
  await round('Shelf: which door', [ask(['Left', 'Right'])]);
  return { board, other: await round('Shelf: elsewhere', [{ kind: 'markdown', text: 'Here.' }]) };
}

const LONG_WORD = 'Shelf_list_of_everything_that_was_ever_lent';
/** A mission named by one long word, a part and a round too, with 25 answered questions. */
async function seedWords(origin, secret) {
  const post = (route, body) => postJson(`${origin}${route}`, body, secret);
  await post('/api/mission/WORDS', { title: `${LONG_WORD.toUpperCase()} and by whom`, state: 'working' });
  const go = (await post('/api/board', { title: 'Shelves: ready to build', mission: 'WORDS', blocks: [{ kind: 'html', page: 'go', html: part(LONG_WORD, 300) + part('Under the hood', 300) }] })).boardId;
  let boardId;
  for (let n = 1; n <= 26; n++) {
    ({ boardId } = await post('/api/board', { title: n === 3 ? LONG_WORD : `Which shelf comes next, asked ${n}`, mission: 'WORDS', blocks: [ask(['One', 'Two'])], ...(boardId ? { boardId } : { fresh: true }) }));
    if (n < 26) await post(`/api/board/${boardId}/submit`, { action: 'send', round: n, answers: [], comments: [] });
  }
  return go;
}

/** The words drawn on more than one line, what runs out of its own box with no ellipsis, what
 * ends in one, and what is said beside each group. */
const WORDS = `(function () {
  var broken = [], runsOut = [], cut = [];
  [].filter.call(document.querySelectorAll('aside.outline .outline-label, aside.outline .outline-head b, aside.outline small, aside.outline button.outline-part'), function (el) { return el.getClientRects().length && !el.closest('.outline-said'); }).forEach(function (el) {
    var walk = document.createTreeWalker(el, NodeFilter.SHOW_TEXT), text;
    while ((text = walk.nextNode())) {
      if (text.parentElement.closest('.outline-said')) continue;
      var words = /[^\\s-]+/g, word;
      while ((word = words.exec(text.data))) {
        var range = document.createRange(), lines = [];
        range.setStart(text, word.index);
        range.setEnd(text, word.index + word[0].length);
        [].forEach.call(range.getClientRects(), function (r) { if (r.width > 0 && !lines.some(function (y) { return Math.abs(y - r.top) < 2; })) lines.push(r.top); });
        if (lines.length > 1) broken.push(word[0]);
      }
    }
    if (el.scrollWidth <= el.clientWidth) return;
    var cs = getComputedStyle(el);
    (cs.overflowX === 'hidden' && cs.textOverflow === 'ellipsis' ? cut : runsOut).push(el.textContent);
  });
  return { broken: broken, runsOut: runsOut, cut: cut, notes: [].map.call(document.querySelectorAll('.outline-item small'), function (s) { return s.textContent; }) };
})()`;

/** What both readings measure by: an element's box, and its text's contrast on what is drawn under it. */
const MEASURES = `function box(el) { var r = el.getBoundingClientRect(); return { x: r.left, y: r.top, r: r.right, b: r.bottom, w: r.width, h: r.height }; }
  var probe = document.createElement('canvas').getContext('2d', { willReadFrequently: true });
  // A CSS colour painted over an opaque base, as [r, g, b].
  function over(base, css) { probe.fillStyle = 'rgb(' + base.join(',') + ')'; probe.fillRect(0, 0, 1, 1); probe.fillStyle = css; probe.fillRect(0, 0, 1, 1); return [].slice.call(probe.getImageData(0, 0, 1, 1).data, 0, 3); }
  function under(el) { var up = []; for (var n = el; n; n = n.parentElement) up.unshift(getComputedStyle(n).backgroundColor); return up.reduce(over, [255, 255, 255]); }
  function lum(c) { var v = c.map(function (x) { x /= 255; return x <= 0.03928 ? x / 12.92 : Math.pow((x + 0.055) / 1.055, 2.4); }); return 0.2126 * v[0] + 0.7152 * v[1] + 0.0722 * v[2]; }
  function ratio(el) { var bg = under(el), fg = over(bg, getComputedStyle(el).color), a = lum(fg), b = lum(bg); return (Math.max(a, b) + 0.05) / (Math.min(a, b) + 0.05); }`;

const READ = `(function () {
  ${MEASURES}
  function shown(el) { return !!el && el.getClientRects().length > 0 && getComputedStyle(el).visibility !== 'hidden'; }
  function all(sel) { return [].slice.call(document.querySelectorAll(sel)).filter(shown); }
  var aside = document.querySelector('aside.outline');
  var texts = all('aside.outline .outline-label, aside.outline small, aside.outline .outline-head b, aside.outline .outline-state, aside.outline .outline-state em, aside.outline .outline-part, .outline-open, .page-mark')
    .filter(function (el) { return el.textContent.trim(); });
  var opener = document.querySelector('.outline-open');
  var textsUnder = shown(opener) ? all('.board-head h1, .board-head .meta, .head-round, .page-mark, .view-tab, .bar-stat').filter(function (el) {
    var a = box(el), b = box(opener);
    return a.x < b.r - 0.5 && a.r > b.x + 0.5 && a.y < b.b - 0.5 && a.b > b.y + 0.5;
  }).map(function (el) { return el.className || el.tagName; }) : [];
  return {
    scrollW: document.documentElement.scrollWidth, clientW: document.documentElement.clientWidth,
    aside: shown(aside) ? box(aside) : null, asideSideways: [aside].concat([].slice.call(aside.querySelectorAll('.outline-list'))).some(function (el) { return el.scrollWidth > el.clientWidth; }),
    shell: box(document.querySelector('.board-shell')), head: box(document.querySelector('.board-head')),
    cards: all('.round-current .block').map(box), send: all('.send-bar').map(box),
    opener: shown(opener) ? box(opener) : null, textsUnder: textsUnder,
    low: texts.filter(function (el) { return ratio(el) < 4.5; }).map(function (el) { return el.textContent.trim() + ' ' + ratio(el).toFixed(2); }), texts: texts.length,
    small: all('aside.outline a, aside.outline button').map(function (el) { var r = box(el); return { t: el.className + ' ' + el.textContent.trim(), w: r.w, h: r.h }; }).filter(function (t) { return t.w < 44 || t.h < 44; }),
    round: (document.querySelector('.round-current') || document.body).getAttribute('data-round'),
    current: (all('aside.outline a.is-current .outline-label')[0] || {}).textContent,
    slim: document.documentElement.getAttribute('data-outline') === 'slim',
    focusIn: aside.contains(document.activeElement), focus: document.activeElement.className,
    on: all('.outline-part.is-on').map(function (el) { return el.textContent; }),
    waiting: all('aside.outline .outline-waiting .outline-label').map(function (el) { return el.firstChild.data; }),
  };
})()`;

const ROUNDS = `(function () {
  ${MEASURES}
  function shown(el) { return el.checkVisibility({ checkVisibilityCSS: true, opacityProperty: true }) && el.getClientRects().length > 0; }
  function all(sel) { return [].slice.call(document.querySelectorAll(sel)).filter(shown); }
  // Of a text its words, since its box may run on under what stands beside them.
  function words(el) { var range = document.createRange(); range.selectNodeContents(el); var r = range.getBoundingClientRect(), b = box(el); return { x: Math.max(r.left, b.x), y: b.y, r: Math.min(r.right, b.r), b: b.b }; }
  var buttons = all('button.rounds-open'), button = buttons[0], list = document.querySelector('.rounds-list'), open = shown(list), at = open && box(list);
  var others = all('.board-head h1, .board-head .back-to-index, .board-head .meta, .board-head .head-round, .board-head button, .board-head .round-meta, a.rounds-back').filter(function (el) { return el !== button; }), back = all('a.rounds-back')[0];
  return {
    scrollW: document.documentElement.scrollWidth, clientW: document.documentElement.clientWidth, innerH: innerHeight,
    shell: box(document.querySelector('.board-shell')), head: box(document.querySelector('.board-head')), title: box(document.querySelector('.board-head h1')),
    sends: all('.send-bar').map(function (el) { var b = box(el); b.b -= parseFloat(getComputedStyle(el).paddingBottom); return b; }), buttons: buttons.length, button: button && box(button), says: button && button.textContent,
    crossed: [button, back].filter(Boolean).flatMap(function (own) { return others.concat(button || []).filter(function (el) { if (el === own) return false; var a = /^(BUTTON|A)$/.test(el.tagName) ? box(el) : words(el), b = box(own); return a.x < b.r - 0.5 && a.r > b.x + 0.5 && a.y < b.b - 0.5 && a.b > b.y + 0.5; }).map(function (el) { return el.className || el.tagName; }); }),
    back: back ? { x: box(back).x, y: box(back).y, r: box(back).r, b: box(back).b, h: box(back).h, says: back.innerText.trim(), name: back.getAttribute('aria-label') } : null, backs: all('a.rounds-back').length,
    outside: others.map(function (el) { return [el.className || el.tagName, box(el)]; }).filter(function (o) { return o[1].r > document.documentElement.clientWidth + 0.5 || o[1].x < -0.5; }).map(function (o) { return o[0]; }),
    list: at, listSideways: open && list.scrollWidth > list.clientWidth, listScrolls: open && list.scrollHeight > list.clientHeight,
    // Every corner of the list, and its middle, is the list's own to press.
    cut: open ? [[at.x + 16, at.y + 6], [at.r - 16, at.y + 6], [at.x + 16, at.b - 6], [at.r - 16, at.b - 6], [(at.x + at.r) / 2, (at.y + at.b) / 2]].filter(function (p) { var el = document.elementFromPoint(p[0], p[1]); return !el || !el.closest('.rounds-list'); }) : [],
    low: buttons.concat(all('a.rounds-back, .rounds-list .rounds-title, .rounds-list .rounds-said, .rounds-list .rounds-number, .rounds-list .rounds-day')).filter(function (el) { return ratio(el) < 4.5; }).map(function (el) { return el.textContent.trim() + ' ' + ratio(el).toFixed(2); }),
    lines: all('a.rounds-line').length, short: all('a.rounds-line').filter(function (el) { return box(el).h < 44; }).length,
    focus: document.activeElement.className,
    pill: (function () { var head = document.querySelector('.board-head'), b = box(head), cs = getComputedStyle(head, '::before'); return { x: b.x + parseFloat(cs.left), r: b.r - parseFloat(cs.right) }; })(),
    controls: all('.board-head-actions > *').map(box),
  };
})()`;

async function main() {
  requireChrome('browser-check-outline');
  const daemon = await startScratchDaemon('cb-outline');
  try {
    const origin = `http://127.0.0.1:${await daemon.port()}`;
    const { a, b, send: sendRound } = await seed(origin, daemon.secret, daemon.home);
    const cookie = sessionToken(daemon.secret);
    await withChrome({ tag: 'cb-outline', classicScrollbars: true }, async ({ send, onEvent }) => {
      const open = async (url, view) => {
        const tab = view.width === 390
          ? await openPhone(send, onEvent, url, cookie, { theme: view.theme })
          : await openTab(send, onEvent, url, cookie, { ...view, expr: '1' });
        await tab.evalPage(`document.documentElement.style.scrollBehavior = 'auto'`);
        return tab;
      };
      const read = async tab => { await tab.quiet(); return tab.evalPage(READ); };
      const press = async (tab, sel) => { await tab.evalPage(`document.querySelector(${JSON.stringify(sel)}).click()`); return read(tab); };
      const keep = async (tab, name) => {
        const dir = process.env.CLAUDE_BOARD_OUTLINE_KEEP;
        if (!dir) return;
        mkdirSync(dir, { recursive: true });
        const { data } = await tab.sp('Page.captureScreenshot', { format: 'png' });
        writeFileSync(path.join(dir, `${name}.png`), Buffer.from(data, 'base64'));
      };
      const flip = (tab, n) => press(tab, `.outline-nav a[data-round="${n}"][data-board="${a}"]`);

      // A stage answers in its own time and its box shrinks 300 ms late.
      const atRest = async tab => {
        const place = () => tab.evalPage(`[window.pageYOffset, document.documentElement.scrollHeight].join()`);
        let same = 0, was = await place();
        await waitFor(async () => { await sleep(200); const now = await place(); same = now === was ? same + 1 : 0; was = now; return same >= 4; }, { timeoutMs: 15000, what: 'the page at rest' });
      };

      for (const view of VIEWS) {
        const at = `at ${view.width} ${view.theme}`;
        const clean = m => {
          assert.ok(m.scrollW <= m.clientW, `the page scrolls sideways: ${m.scrollW}px in ${m.clientW}px`);
          assert.equal(m.asideSideways, false, 'the outline scrolls sideways');
          assert.deepEqual(m.low, [], 'text under 4.5:1');
          assert.deepEqual(m.textsUnder, [], 'the Outline button covers text');
        };
        if (view.width >= BESIDE) {
          await row(`${at}: the outline stands beside the page, wide and shrunk, on a question, a go page and a page the width of the window, over none of it`, async note => {
            const tab = await open(`${origin}/b/${a}`, view);
            try {
              for (const n of [4, 2, 3, 1]) {
                // A round that asks opens with it shrunk, any other as the reader keeps it.
                const asks = [4, 1].includes(n);
                const opened = await flip(tab, n);
                assert.equal(opened.round, String(n), 'setup: the round flipped to');
                await keep(tab, `round-${n}-${view.width}-${view.theme}${asks ? '-slim' : ''}`);
                const pressed = await press(tab, '.outline-shrink');
                await keep(tab, `round-${n}-${view.width}-${view.theme}${asks ? '' : '-slim'}`);
                const back = asks ? null : await press(tab, '.outline-shrink');
                const [wide, slim] = asks ? [pressed, opened] : [opened, pressed];
                note(`round ${n}: page from ${wide.shell.x} wide, ${slim.shell.x} shrunk; ${wide.texts} texts`);
                for (const [m, width] of [[wide, WIDE], [slim, SLIM], ...(back ? [[back, WIDE]] : [])]) {
                  clean(m);
                  assert.deepEqual([m.aside.x, m.aside.y, m.aside.w, m.aside.h], [0, 0, width, view.height]);
                  assert.equal(m.opener, null, 'no Outline button beside it');
                  const under = [m.shell, m.head, ...m.cards, ...m.send].filter(box => box.w > 0 && (box.x < width - 0.5 || box.r > m.clientW + 0.5));
                  assert.deepEqual(under, [], `round ${n}: under the outline, or past the window`);
                }
              }
            } finally { await tab.close(); }
          });
        } else {
          await row(`${at}: the outline is a drawer behind its button, the focus inside it, Tab never leaving it, and Esc closing it back to the button`, async note => {
            const tab = await open(`${origin}/b/${a}`, view);
            try {
              const shut = await read(tab);
              await keep(tab, `round-4-${view.width}-${view.theme}`);
              clean(shut);
              assert.equal(shut.aside, null, 'shut, nothing of it shows');
              assert.equal(shut.shell.x, 0, 'and it takes no room');
              assert.ok(shut.opener, 'its button shows');
              if (view.width === 390) assert.deepEqual([shut.opener.w, shut.opener.h], [44, 44]);
              const drawn = await press(tab, '.outline-open');
              await keep(tab, `round-4-${view.width}-${view.theme}-drawer`);
              clean(drawn);
              note(`the drawer ${drawn.aside.w}px of ${view.width}px, ${drawn.texts} texts`);
              assert.deepEqual([drawn.aside.x, drawn.focusIn], [0, true]);
              assert.ok(drawn.aside.r < view.width, 'the page shows beside it');
              if (view.width === 390) assert.deepEqual(drawn.small, [], 'targets under 44px');
              const seen = [];
              for (let i = 0; i < 25; i++) {
                await pressKey(tab, 'Tab');
                seen.push((await tab.evalPage(READ)).focusIn);
              }
              assert.deepEqual(seen.filter(inside => !inside), [], 'Tab left the drawer');
              await pressKey(tab, 'Escape');
              const closed = await read(tab);
              assert.deepEqual([closed.aside, closed.focus.includes('outline-open')], [null, true]);
              await press(tab, '.outline-open');
              const picked = await flip(tab, 1);
              assert.deepEqual([picked.round, picked.aside], ['1', null], 'a pick shows its round and closes it');
            } finally { await tab.close(); }
          });
        }
      }

      const words = await seedWords(origin, daemon.secret);
      for (const [width, theme] of [[1288, 'light'], [820, 'light'], [390, 'dark']]) {
        await row(`at ${width} no label of the outline breaks inside a word, 25 answered questions beside theirs; a word longer than its line ends in an ellipsis`, async () => {
          const tab = await open(`${origin}/b/${words}`, { width, height: 900, theme });
          try {
            if (width < BESIDE) await press(tab, '.outline-open');
            // What a page before it left open is open here too.
            if (!(await tab.evalPage(`document.querySelector('[data-group="questions"]').classList.contains('is-open')`))) await press(tab, '[data-group="questions"] .outline-fold');
            await keep(tab, `words-${width}-${theme}`);
            const m = await tab.evalPage(WORDS);
            assert.ok(m.notes.includes('25 answered'), `setup: ${m.notes.join(', ')}`);
            assert.deepEqual([m.broken, m.runsOut], [[], []]);
            assert.deepEqual([...new Set(m.cut)], [`${LONG_WORD.toUpperCase()} and by whom`, LONG_WORD]);
          } finally { await tab.close(); }
        });
      }

      for (const view of VIEWS) {
        await row(`at ${view.width} ${view.theme}: the front page has the outline too, its own entry the current one, over none of the page`, async () => {
          const tab = await open(`${origin}/track/SHELF/front`, view);
          try {
            const shut = await read(tab);
            await keep(tab, `front-${view.width}-${view.theme}`);
            const m = view.width >= BESIDE ? shut : await press(tab, '.outline-open');
            for (const seen of [shut, m]) {
              assert.ok(seen.scrollW <= seen.clientW, `the page scrolls sideways: ${seen.scrollW}px in ${seen.clientW}px`);
              assert.deepEqual([seen.low, seen.textsUnder], [[], []]);
            }
            assert.equal(m.current, 'Front page');
            assert.equal(shut.shell.x, view.width >= BESIDE ? WIDE : 0);
          } finally { await tab.close(); }
        });
      }

      await row('a press on a part brings it under the header, the part in view is marked while scrolling, and the last one at the page\'s end', async note => {
        const tab = await open(`${origin}/b/${a}#round:2`, { width: 1288, height: 900, theme: 'light' });
        try {
          // Before its stage has its height the page ends right under it, so the last part is marked for a moment.
          await tab.until(`document.querySelector('.round-current[data-round="2"]') && [].map.call(document.querySelectorAll('.outline-part.is-on'), function (el) { return el.textContent; }).join() === 'Top'`, 'the go page marking its first part alone');
          const topOf = name => tab.evalPage(`(function () { var f = document.querySelector('.round-current iframe.html-stage'); var p = f.__cbStageParts.parts.filter(function (p) { return p.name === ${JSON.stringify(name)}; })[0]; return f.getBoundingClientRect().top + p.top; })()`);
          for (const name of ['Under the hood', 'What happens today']) {
            const m = await press(tab, `.outline-part[data-outline-part="${name}"]`);
            await atRest(tab);
            const top = await topOf(name);
            note(`${name} at ${Math.round(top)}px`);
            assert.ok(top >= m.head.b - 1 && top < 140, `${name} lands at ${top}px, the header ends at ${m.head.b}px`);
            await tab.until(`(document.querySelector('.outline-part.is-on') || {}).textContent === ${JSON.stringify(name)}`, `${name} marked`);
          }
          await tab.evalPage(`window.scrollTo(0, document.documentElement.scrollHeight)`);
          await tab.until(`(document.querySelector('.outline-part.is-on') || {}).textContent === 'The checklist'`, 'the last part marked');
        } finally { await tab.close(); }
      });

      await row('a part pressed while its stage still has less room than it takes, or one under that stage, is under the header once the stage has it', async note => {
        for (const name of ['Under the hood', 'The checklist']) {
          const tab = await open(`${origin}/b/${a}#round:4`, { width: 1288, height: 900, theme: 'light' });
          try {
            await tab.evalPage(`window.__raf = window.requestAnimationFrame, window.__held = [], window.requestAnimationFrame = function (f) { return window.__held.push(f); }, 1`);
            await tab.evalPage(`document.querySelector('.outline-nav a[data-round="2"][data-board="${a}"]').click()`);
            const STAGE = `document.querySelector('.round-current[data-round="2"] iframe.html-stage')`;
            await tab.until(`${STAGE} && ${STAGE}.__cbStageParts`, 'the stage saying where its parts are');
            assert.ok(await tab.evalPage(`!(${STAGE}.__cbStageBox > 0)`), 'setup: it has no room yet');
            await tab.evalPage(`document.querySelector('.outline-part[data-outline-part="${name}"]').click(), window.requestAnimationFrame = window.__raf, window.__held.forEach(function (f) { window.requestAnimationFrame(f); })`);
            await atRest(tab);
            const at = await tab.evalPage(`(function () { var r = document.querySelector('.round-current'); return { top: ${name === 'The checklist' ? `r.querySelector('.markdown-block').getBoundingClientRect().top` : `${STAGE}.getBoundingClientRect().top + ${STAGE}.__cbStageParts.parts.filter(function (p) { return p.name === 'Under the hood'; })[0].top`},
              end: document.documentElement.scrollHeight - window.innerHeight - window.pageYOffset, head: parseFloat(getComputedStyle(document.documentElement).getPropertyValue('--head-clear')) }; })()`);
            note(`${name} at ${Math.round(at.top)}px, ${Math.round(at.end)}px of the page under the window`);
            assert.ok(Math.abs(at.top - at.head) <= 2 || (at.top > at.head && at.top < 900 && at.end <= 1), `${name} stands at ${at.top}px`);
          } finally { await tab.close(); }
        }
      });

      await postJson(`${origin}/api/mission/MOVES`, { title: 'A shelf that grows', state: 'working' }, daemon.secret);
      const moves = (await postJson(`${origin}/api/board`, { title: 'Shelf: ready to build', mission: 'MOVES', fresh: true, blocks: [
        { kind: 'html', page: 'go', html: '<div class="rows"><details class="row" data-part="The long row"><summary>The long row</summary><div style="height:900px">Every copy</div></details></div>' },
        { kind: 'html', html: `<div id="late" style="height:200px">A picture comes late</div><script>addEventListener('message', function (ev) { if (ev.data === 'grow') document.getElementById('late').style.height = '900px'; });</script>` },
        { kind: 'markdown', title: 'After them', text: 'One line.' },
        { kind: 'html', html: '<div style="height:1500px">A shelf</div>' },
      ] }, daemon.secret)).boardId;
      for (const [what, before, after] of [
        ['a row over it opened by the press just before', `document.querySelector('.outline-part[data-outline-part="The long row"]').click()`, '1'],
        ['a picture over it that comes after its page has said its height', '1', `document.querySelectorAll('.bare.html-block iframe.html-stage')[1].contentWindow.postMessage('grow', '*'), 1`],
      ]) {
        await row(`a part that opens nothing is under the header at rest whatever pushes it down: ${what}`, async note => {
          const tab = await open(`${origin}/b/${moves}`, { width: 1288, height: 900, theme: 'light' });
          try {
            await tab.until(`[].slice.call(document.querySelectorAll('.bare.html-block iframe.html-stage'), 0, 2).every(function (f) { return f.__cbStageBox > 0; })`, 'the two stages at their height');
            await atRest(tab);
            const tall = await tab.evalPage(`document.documentElement.scrollHeight`);
            await tab.evalPage(`${before}, document.querySelector('.outline-part[data-outline-part="After them"]').click(), ${after}`);
            await tab.until(`document.documentElement.scrollHeight > ${tall + 500}`, 'the page growing');
            await atRest(tab);
            const at = await tab.evalPage(`({ top: document.querySelector('.round-current .markdown-block').getBoundingClientRect().top, head: parseFloat(getComputedStyle(document.documentElement).getPropertyValue('--head-clear')) })`);
            note(`${Math.round(at.top)}px, the header clears ${at.head}px`);
            assert.ok(Math.abs(at.top - at.head) <= 2, `it stands at ${at.top}px, not ${at.head}px`);
          } finally { await tab.close(); }
        });
      }

      await postJson(`${origin}/api/mission/ROWS`, { title: 'A shelf in rows', state: 'working' }, daemon.secret);
      const rows = (await postJson(`${origin}/api/board`, { title: 'Shelf: landing brief', mission: 'ROWS', fresh: true, blocks: rowsLanding().map(({ id: _id, ...b }, i) => (i ? b : { ...b, page: 'landing' })) }, daemon.secret)).boardId;
      const REFUSAL = stageMarks(rowsLanding().at(-1)).figures[1].ref;
      for (const view of [{ width: 1288, height: 900, theme: 'light' }, { width: 390, height: 844, theme: 'dark' }]) {
        await row(`at ${view.width} a press on a closed row's part, on a strip's and on a picture in a tab opens it and brings it under the header, the last of two pressed in a row too`, async note => {
          const tab = await open(`${origin}/b/${rows}`, view);
          try {
            await tab.until(`[].every.call(document.querySelectorAll('.bare.html-block iframe[data-kit]'), function (f) { return !!f.__cbStageParts; })`, 'the stages');
            const tall = () => tab.evalPage(`document.documentElement.scrollHeight`);
            const stands = sel => tab.evalPage(`(function () { ${sel === 'hood' ? `var f = document.querySelectorAll('.bare.html-block iframe[data-kit]')[2]; var top = f.getBoundingClientRect().top + f.__cbStageParts.parts[0].top;` : `var top = document.querySelector('.strip-fold').getBoundingClientRect().top;`} return { top: top, head: parseFloat(getComputedStyle(document.documentElement).getPropertyValue('--head-clear')), row: document.querySelector('.strip-fold').open }; })()`);
            for (const [sel, name, grows] of [['hood', '.outline-part[data-outline-part="Under the hood"]', 200], ['strip', '.outline-part[data-outline-part="Pictures"]', 100]]) {
              const was = await tall();
              await tab.evalPage(`document.querySelector(${JSON.stringify(name)}).click()`);
              await waitFor(async () => (await tall()) > was + grows, { timeoutMs: 8000, what: `${sel} opening` });
              await atRest(tab);
              const m = await stands(sel);
              note(`${sel} at ${Math.round(m.top)}px, the header clears ${m.head}px`);
              assert.ok(Math.abs(m.top - m.head) <= 14, `${sel} stands at ${m.top}px, not ${m.head}px`);
              if (sel === 'strip') assert.equal(m.row, true);
            }
            await tab.evalPage(`[].find.call(document.querySelectorAll('.outline-picture'), function (a) { return a.textContent.indexOf('A refusal') === 0; }).click()`);
            await atRest(tab);
            await keep(tab, `rows-picture-${view.width}`);
            await tab.evalPage(`(function () {
              var f = document.querySelectorAll('.bare.html-block iframe[data-kit]')[2], ref = ${JSON.stringify(REFUSAL)};
              window.addEventListener('message', function (ev) { if (ev.data && ev.data.requestId === 'here') window.__at = { top: f.getBoundingClientRect().top + ev.data.positions[ref].top, end: document.documentElement.scrollHeight - window.innerHeight - window.pageYOffset, head: parseFloat(getComputedStyle(document.documentElement).getPropertyValue('--head-clear')) }; });
              f.contentWindow.postMessage({ cb: 'cb-stage', type: 'locate', requestId: 'here', refs: [ref] }, '*');
            })()`);
            const at = await tab.until('window.__at', 'the picture\'s place');
            note(`the picture at ${Math.round(at.top)}px, ${Math.round(at.end)}px of the page under the window`);
            assert.ok(Math.abs(at.top - at.head) <= 2 || (at.top > at.head && at.top < view.height && at.end <= 1), `the picture stands at ${at.top}px, not ${at.head}px or in the window at the page's end`);

            await tab.evalPage(`['Under the hood', 'Pictures'].forEach(function (name) { document.querySelector('.outline-part[data-outline-part="' + name + '"]').click(); })`);
            await atRest(tab);
            const last = await stands('strip');
            assert.ok(Math.abs(last.top - last.head) <= 14, `pressed last, the strip stands at ${last.top}px, not ${last.head}px`);
          } finally { await tab.close(); }
        });
      }

      await row('a row or a tab the outline has just opened answers the reader\'s own press: closed by its heading it stays closed, and another tab picked stays picked', async note => {
        const tab = await open(`${origin}/b/${rows}`, { width: 1288, height: 900, theme: 'light' });
        try {
          const HOOD = `document.querySelectorAll('.bare.html-block iframe[data-kit]')[2]`;
          const tall = () => tab.evalPage(`${HOOD}.__cbStageParts.parts[0].height`);
          const from = async name => { await clickAt(tab, await tab.evalPage(`(function () { var a = [].find.call(document.querySelectorAll('.outline-part, .outline-picture'), function (el) { return el.textContent.indexOf(${JSON.stringify(name)}) === 0; }); a.scrollIntoView({ block: 'center' }); var r = a.getBoundingClientRect(); return { x: r.left + 40, y: r.top + r.height / 2 }; })()`)); };
          const inRow = async (x, y) => { await clickAt(tab, await tab.evalPage(`(function () { var r = ${HOOD}.getBoundingClientRect(); return { x: r.left + ${x}, y: r.top + ${HOOD}.__cbStageParts.parts[0].top + ${y} }; })()`)); };
          const settled = async () => { let was = null, now = await tall(); while (was !== now) { await sleep(400); was = now; now = await tall(); } return now; };
          await tab.until(`${HOOD}.__cbStageParts`, 'the stage');
          await press(tab, '[data-group="pictures"] .outline-fold');
          const shut = await tall();
          await from('Under the hood');
          await tab.until(`${HOOD}.__cbStageParts.parts[0].height > ${shut + 200}`, 'the row opened');
          const first = await settled();
          await inRow(300, 26);
          const closed = await settled();
          await from('A refusal');
          await tab.until(`${HOOD}.__cbStageParts.parts[0].height > ${shut + 200}`, 'the picture\'s tab');
          const second = await settled();
          await inRow(180, 90);
          const back = await settled();
          note(`${shut}px shut, ${first}px open, ${closed}px after its heading, ${second}px on the second tab, ${back}px after the first`);
          assert.ok(Math.abs(first - second) > 50, 'setup: the two tabs differ in height');
          assert.deepEqual([closed, back], [shut, first]);
        } finally { await tab.close(); }
      });

      const pics = await seedPictures(origin, daemon.secret);
      for (const view of [{ width: 1288, height: 900, theme: 'light' }, { width: 390, height: 844, theme: 'dark' }]) {
        await row(`at ${view.width} an address naming a picture brings it under the header, whatever was still to be drawn over it, and Back finds the picture before it; a reader who scrolls is left alone`, async note => {
          const under = (tab, sel, frame) => tab.evalPage(`(function () { var r = document.querySelector('.round-current'); var el = ${frame ? `r.querySelectorAll('iframe.html-stage')[${frame}]` : `r.querySelector(${JSON.stringify(sel)})`}; var b = el.getBoundingClientRect();
            return { top: Math.round(b.top), bottom: Math.round(b.bottom), y: Math.round(window.pageYOffset), round: r.getAttribute('data-round'), at: (r.querySelector('.strip-at') || {}).textContent, head: Math.round(parseFloat(getComputedStyle(document.documentElement).getPropertyValue('--head-clear'))) }; })()`);
          const links = await (async () => {
            const tab = await open(`${origin}/b/${pics.other}`, view);
            try { return Object.fromEntries(await tab.evalPage(`[].map.call(document.querySelectorAll('.outline-picture'), function (a) { return [a.querySelector('.outline-label').textContent, a.getAttribute('href')]; })`)); } finally { await tab.close(); }
          })();
          const figureTop = 700;
          // A stage outside the window reports no height, so its box waits until it is near.
          const settled = async tab => {
            await waitFor(() => tab.evalPage(`[].every.call(document.querySelectorAll('.round-current .html-stage'), function (f) { var b = f.getBoundingClientRect(); return !b.height || b.bottom < 0 || b.top > window.innerHeight || f.__cbStageBox > 320; })`), { what: 'the stages in the window at their height' });
            await tab.quiet();
          };
          for (const [name, sel, frame] of [['The deep shelf', null, 1], ['Order of work', '.mermaid-block', 0], ['The door', '.strip-block', 0]]) {
            const tab = await open(origin + links[name], view);
            try {
              await settled(tab);
              const m = await under(tab, sel, frame);
              const top = m.top + (frame ? figureTop : 0);
              note(`${name} at ${top}px, the header clears ${m.head}px`);
              assert.ok(Math.abs(top - m.head) <= 2, `${name} stands at ${top}px, not ${m.head}px`);
              if (name === 'The door') assert.equal(m.at, '3 of 3');
              await keep(tab, `picture-${name.replace(/ /g, '-')}-${view.width}`);
            } finally { await tab.close(); }
          }
          const tab = await open(`${origin}/b/${pics.board}`, view);
          try {
            await settled(tab);
            const go = async name => { await tab.evalPage(`document.querySelector('.outline-picture[href="${links[name].slice(links[name].indexOf('#'))}"]').click()`); await settled(tab); };
            await go('Order of work');
            await go('The door');
            await tab.evalPage('history.back()');
            await tab.until(`location.hash.indexOf(':m') > 0`, 'the address before it');
            await tab.quiet();
            const back = await under(tab, '.mermaid-block', 0);
            assert.ok(Math.abs(back.top - back.head) <= 2, `back at ${back.top}px`);
            await tab.evalPage('history.back()');
            await tab.until(`document.querySelector('.round-current').getAttribute('data-round') === '2'`, 'the round the first press was made on');
            await go('Order of work');
            await tab.evalPage(`window.scrollBy(0, 300)`);
            await tab.quiet();
            const moved = await under(tab, '.mermaid-block', 0);
            await tab.evalPage(`document.querySelector('.round-current .markdown-block').style.minHeight = '900px'`);
            await tab.quiet();
            const after = await under(tab, '.mermaid-block', 0);
            assert.ok(after.top < after.head - 100 || after.top > after.head + 100, `${moved.top}px, then brought back to ${after.top}px`);
          } finally { await tab.close(); }
        });
      }

      const KINDS = [['an ordinary round', 'ordinary', `${pics.board}#round:2`], ['a round that asks', 'asks', `${a}#round:4`], ['a go page', 'go', `${a}#round:2`], ['a full-page round', 'full', `${a}#round:3`]];
      for (const view of VIEWS) {
        const phone = view.width === 390;
        for (const [what, kind, route] of KINDS) {
          const inMenu = phone && kind === 'full';
          await row(`at ${view.width} ${view.theme}: ${what} has the button of the list of rounds ${inMenu ? 'in the ⋯ menu' : phone ? 'in a row under the header, which scrolls away' : kind === 'full' ? 'among the header\'s controls, there once the mock is scrolled too' : 'under its title'}, over nothing, and the list it opens is whole in the window`, async note => {
            const tab = await open(`${origin}/b/${route}`, view);
            try {
              const seen = async name => { await tab.quiet(); await keep(tab, `rounds-${kind}-${view.width}-${view.theme}${name}`); return tab.evalPage(ROUNDS); };
              const openIt = async () => {
                if (inMenu) await tab.evalPage(`document.querySelector('button.corner-more-btn').click(), [].find.call(document.querySelectorAll('.corner-menu .corner-item'), function (el) { return /^Earlier rounds · \\d+$/.test(el.textContent.trim()) && el.getClientRects().length; }).click()`);
                else await clickAt(tab, await tab.evalPage(`(function () { var r = [].find.call(document.querySelectorAll('button.rounds-open'), function (b) { return b.getClientRects().length && getComputedStyle(b).visibility !== 'hidden'; }).getBoundingClientRect(); return { x: r.left + r.width / 2, y: r.top + r.height / 2 }; })()`));
              };
              const whole = m => {
                assert.deepEqual([m.crossed, m.outside, m.low], [[], [], []], 'the button crosses something, a control runs out of the window, or a text is under 4.5:1');
                assert.ok(m.scrollW <= m.clientW, `the page scrolls sideways: ${m.scrollW}px in ${m.clientW}px`);
              };
              const rest = await seen('');
              note(`button ${JSON.stringify(rest.button)} "${rest.says}"; header to ${rest.head.b}px`);
              whole(rest);
              assert.equal(rest.buttons, inMenu ? 0 : 1);
              if (!inMenu) {
                assert.match(rest.says, /^Earlier rounds · \d+$/);
                if (phone) assert.ok(rest.button.y >= rest.head.b && rest.button.h >= 44, 'in its own row, 44px tall');
                else if (kind === 'full') assert.ok(rest.button.y >= rest.head.y && rest.button.b <= rest.head.b);
                else assert.ok(rest.button.y >= rest.title.b - 1 && rest.button.b <= rest.head.b, 'under the title, in the header');
              }
              // The round that asks is the one that waits.
              if (inMenu || kind === 'asks') assert.equal(rest.back, null);
              else {
                note(`back ${Math.round(rest.back.x)}..${Math.round(rest.back.r)} "${rest.back.says}"; title ${Math.round(rest.title.w)}px`);
                // Among the controls, by the room the header has beside the outline.
                const says = phone || (kind === 'full' && view.width === 1288) ? 'Open question' : kind === 'full' && view.width === 820 ? '' : 'Back to the open question';
                assert.deepEqual([rest.backs, rest.back.says, rest.back.name], [1, says, 'Back to the open question']);
                assert.ok(Math.abs(rest.back.y + rest.back.b - rest.button.y - rest.button.b) <= 2 && rest.back.x >= rest.button.r && rest.back.r <= rest.clientW, 'beside it, whole');
                if (phone) assert.ok(rest.back.h >= 44, `${rest.back.h}px tall`);
              }
              if (inMenu) {
                const items = await tab.evalPage(`(document.querySelector('button.corner-more-btn').click(), [].filter.call(document.querySelectorAll('.corner-menu .corner-item'), function (el) { return el.getClientRects().length; }).map(function (el) { return [el.textContent.trim(), Math.round(el.getBoundingClientRect().height)]; }))`);
                await seen('-menu');
                assert.deepEqual([items[1][0], items[1][1] >= 44], ['Open question', true]);
                await tab.evalPage(`document.querySelector('button.corner-more-btn').click()`);
              }
              await openIt();
              const m = await seen('-open');
              note(`list ${Math.round(m.list.x)}..${Math.round(m.list.r)} by ${Math.round(m.list.y)}..${Math.round(m.list.b)}, ${m.lines} lines`);
              whole(m);
              assert.ok(m.list.x >= m.shell.x && m.list.r <= m.clientW && m.list.b <= m.innerH && m.list.y >= (m.button ? m.button.b : 52), JSON.stringify(m.list));
              assert.deepEqual([m.cut, m.listSideways, m.short], [[], false, 0], 'cut by something, sideways, or a line under 44px');
              await pressKey(tab, 'Escape');
              const closed = await tab.evalPage(ROUNDS);
              assert.deepEqual([closed.list, closed.focus], [false, inMenu ? 'corner-more-btn' : 'rounds-open']);

              if (kind === 'full') {
                await tab.inMocks(`window.scrollTo(0, 700)`);
                await tab.until(`parseFloat(document.body.style.getPropertyValue('--stage-p')) === 1`, 'the mock scrolled');
                const down = await seen('-scrolled');
                whole(down);
                assert.equal(down.buttons, inMenu ? 0 : 1, 'it stays');
                if (!phone) assert.deepEqual(down.controls.filter(c => c.x < down.pill.x || c.r > down.pill.r), [], `in the pill, ${down.pill.x} to ${down.pill.r}`);
                await openIt();
                const under = await seen('-scrolled-open');
                whole(under);
                assert.deepEqual([under.cut, under.list.b <= under.innerH], [[], true]);
                const mock = await tab.evalPage(`(function () { var r = document.querySelector('.rounds-list').getBoundingClientRect(); return { x: innerWidth - 40, y: Math.min(innerHeight - 120, r.bottom + 40) }; })()`);
                await pressMock(tab, mock, { finger: phone });
                await tab.until(`document.querySelector('.rounds-list').hasAttribute('hidden')`, 'a press inside the mock closing it');
                if (inMenu) {
                  await clickAt(tab, await tab.evalPage(`(function () { document.querySelector('button.corner-more-btn').click(); var r = document.querySelector('.corner-item[data-proxy$="a.rounds-back"]').getBoundingClientRect(); return { x: r.left + 40, y: r.top + r.height / 2 }; })()`));
                  await tab.until(`document.querySelector('.round-current').getAttribute('data-round') === '4'`, 'the menu\'s way back');
                }
                return;
              }
              // What a jump brings on screen stands clear of what holds the window's top.
              const landed = await tab.evalPage(`(function () {
                var host = document.querySelector('.round-current'), p = document.createElement('div');
                p.innerHTML = '<div style="height:300px"></div><p id="mark">Here</p><div style="height:2000px"></div>';
                host.appendChild(p);
                document.getElementById('mark').scrollIntoView({ block: 'start', behavior: 'instant' });
                return true;
              })()`) && await seen('-jumped');
              const mark = await tab.evalPage(`document.getElementById('mark').getBoundingClientRect().top`);
              const bars = [landed.head, ...landed.sends].filter(b => b.y < 200).map(b => b.b);
              note(`a jump lands at ${Math.round(mark)}px under ${bars.map(Math.round).join(' and ')}px`);
              assert.ok(bars.every(b => mark >= b) && mark <= Math.max(0, ...bars) + 40, `it lands at ${mark}px under ${bars}`);
              if (phone) assert.ok(!landed.button || landed.button.b < 0, 'the row has scrolled away');
              if (phone && kind === 'asks') assert.equal(Math.round(landed.sends[0].y), Math.round(landed.head.b), 'the send bar stands right under the header');
            } finally { await tab.close(); }
          });
        }
      }

      for (const view of [{ width: 1288, height: 900, theme: 'light' }, { width: 390, height: 844, theme: 'dark' }]) {
        await row(`at ${view.width} ${view.theme} one pick made and not sent, an earlier round read, then two of another board: the yellow button is back on the same question with the pick there, each time, and Send goes to Flow, where the tab came from`, async note => {
          const mission = `BACK${view.width}${view.theme.toUpperCase()}`;
          const post = (route, body) => postJson(`${origin}${route}`, body, daemon.secret);
          await post(`/api/mission/${mission}`, { title: 'A shelf with a detour', state: 'working' });
          const round = async (title, blocks, boardId) => (await post('/api/board', { title, blocks, mission, ...(boardId ? { boardId } : { fresh: true }) })).boardId;
          const other = await round('Shelf: which wall', [ask(['North', 'South'])]);
          await sendRound(other, 1);
          await round('Shelf: which wood', [ask(['Oak', 'Pine'])], other);
          await sendRound(other, 2);
          const main = await round('Shelf: how deep', [ask(['Two', 'Four'])]);
          await sendRound(main, 1);
          await round('Shelf: where it stands and who lifts it', [{ kind: 'markdown', text: 'Two calls. '.repeat(60) }, ask(['One', 'Two']), ask(['Left', 'Right'])], main);
          const tab = await open(`${origin}/`, view);
          try {
            const at = sel => tab.evalPage(`(function () { var r = [].find.call(document.querySelectorAll(${JSON.stringify(sel)}), function (el) { return el.checkVisibility({ checkVisibilityCSS: true }); }).getBoundingClientRect(); return { x: r.left + Math.min(60, r.width / 2), y: r.top + r.height / 2 }; })()`);
            const pressAt = async sel => clickAt(tab, await at(sel));
            const arrive = async (board, n) => {
              await tab.until(`document.readyState === 'complete' && location.pathname === '/b/${board}' && document.querySelector('.round-current').getAttribute('data-round') === '${n}'`, `round ${n} of ${board}`);
              await tab.quiet();
            };
            const stands = () => tab.evalPage(`(function () { var on = document.querySelector('.round-current .is-asked'); return { step: document.querySelector('.ask-step[aria-current]').textContent, picked: [].map.call(on.querySelectorAll('.choice-single.selected'), function (el) { return el.textContent.trim(); }), back: [].filter.call(document.querySelectorAll('a.rounds-back'), function (a) { return a.getClientRects().length; }).length }; })()`);
            const line = async (board, n) => { await pressAt('button.rounds-open'); await pressAt(`.rounds-list a[data-board="${board}"][data-round="${n}"]`); await arrive(board, n); };
            await tab.evalPage(`location.href = '/b/${main}'`);
            await arrive(main, 2);
            await pressAt('.ask-step[data-ask-step="2"]');
            await pressAt('.round-current .is-asked .choice-single');
            const left = await stands();
            assert.deepEqual([left.step, left.picked, left.back], ['2Left', ['Left'], 0], 'setup: the pick made on the second question');
            await line(main, 1);
            await keep(tab, `back-${view.width}-${view.theme}`);
            await pressAt('a.rounds-back');
            await arrive(main, 2);
            await keep(tab, `back-${view.width}-${view.theme}-returned`);
            assert.deepEqual(await stands(), left);
            await line(other, 1);
            await line(other, 2);
            await keep(tab, `back-${view.width}-${view.theme}-other-board`);
            await pressAt('a.rounds-back');
            await arrive(main, 2);
            assert.deepEqual(await stands(), left, 'and from another board');
            await tab.evalPage(`(function () { var send = document.getElementById('send-btn'); send.click(); if (send.classList.contains('warn')) send.click(); })()`);
            // A read that meets the load itself is asked again.
            const where = () => tab.evalPage(`document.readyState === 'complete' && location.pathname + ' ' + ((document.querySelector('.round-current') || document.body).getAttribute('data-round') || '')`).catch(() => null);
            const moved = await waitFor(async () => { const now = await where(); return now && now !== `/b/${main} 2` && now; }, { timeoutMs: 8000, what: 'the page moving on' });
            assert.equal(moved, '/ ');
            note(`round 2 on "${left.step}" twice, then Flow`);
          } finally { await tab.close(); }
        });
      }

      for (const view of [{ width: 1288, height: 700, theme: 'light' }, { width: 390, height: 844, theme: 'dark' }]) {
        await row(`at ${view.width} a list longer than the window scrolls inside itself, opened with the round on screen in sight, and keeps the reader's place as a round comes in on top; Tab out of it closes it`, async note => {
          const tab = await open(`${origin}/b/${words}`, view);
          try {
            await tab.evalPage(`[].find.call(document.querySelectorAll('button.rounds-open'), function (b) { return b.getClientRects().length; }).click()`);
            const STANDS = `(function () { var list = document.querySelector('.rounds-list'), room = list.getBoundingClientRect(); var line = list.querySelector('a[data-round="10"]:not(.is-current)').getBoundingClientRect(), here = list.querySelector('a.is-current').getBoundingClientRect(); return { line: line.top, here: here.top >= room.top && here.bottom <= room.bottom, top: room.top, bottom: room.bottom, lines: list.querySelectorAll('a').length, focus: document.activeElement.getAttribute('data-round'), page: window.pageYOffset }; })()`;
            await keep(tab, `rounds-long-${view.width}`);
            const opened = await tab.evalPage(STANDS);
            const m = await tab.evalPage(ROUNDS);
            assert.deepEqual([m.listScrolls, m.listSideways, m.list.b <= m.innerH, opened.here, opened.lines >= 27], [true, false, true, true, true]);
            await tab.evalPage(`document.querySelector('.rounds-list a[data-round="10"]:not(.is-current)').focus(), document.querySelector('.rounds-list').scrollTop = 700`);
            const before = await tab.evalPage(STANDS);
            await postJson(`${origin}/api/board`, { title: 'Shelves: one more', mission: 'WORDS', fresh: true, blocks: [ask(['One', 'Two'])] }, daemon.secret);
            const lines = await tab.until(`document.querySelectorAll('.rounds-list a').length > ${before.lines} && document.querySelectorAll('.rounds-list a').length`, 'the new round in the list');
            const after = await tab.evalPage(STANDS);
            note(`${before.lines} lines, then ${lines}: round 10 at ${before.line}px, then ${after.line}px`);
            assert.ok(Math.abs(after.line - before.line) <= 1);
            assert.deepEqual([after.focus, after.page], ['10', 0]);
            await tab.evalPage(`[].slice.call(document.querySelectorAll('.rounds-list a')).pop().focus()`);
            await pressKey(tab, 'Tab');
            assert.equal(await tab.evalPage(`document.querySelector('.rounds-list').hasAttribute('hidden')`), true);
          } finally { await tab.close(); }
        });
      }

      await postJson(`${origin}/api/mission/PLAN`, { title: 'A shelf plan', state: 'working' }, daemon.secret);
      await postJson(`${origin}/api/board`, { title: 'Plan: first', mission: 'PLAN', fresh: true, blocks: [ask(['One', 'Two'])] }, daemon.secret);
      const awaited = (await postJson(`${origin}/api/board`, { title: 'Plan: the whole shelf, drawn', mission: 'PLAN', fresh: true, wait: true, blocks: [{ kind: 'html', html: ARTIFACT }] }, daemon.secret)).boardId;
      for (const width of [600, 820, 1000]) {
        await row(`at ${width} the header of a full-page round that waits has room for the button beside Comment, Download round, the theme, the time left and the title`, async note => {
          const tab = await open(`${origin}/b/${awaited}`, { width, height: 800, theme: 'light' });
          try {
            const m = await tab.evalPage(ROUNDS);
            await keep(tab, `rounds-awaited-${width}`);
            note(`button ${Math.round(m.button.x)}..${Math.round(m.button.r)}, back ${Math.round(m.back.x)}..${Math.round(m.back.r)}, title ${Math.round(m.title.w)}px, ${m.controls.length} controls`);
            assert.deepEqual([m.buttons, m.says, m.back.says, m.crossed, m.outside], [1, 'Earlier rounds · 1', '', [], []]);
            assert.equal(m.back.name, 'Back to the open question');
            assert.ok(m.scrollW <= m.clientW && m.title.w >= 80, `a title of ${m.title.w}px`);
          } finally { await tab.close(); }
        });
      }

      const TITLE = `(function () {
        function ends(el) { var cs = getComputedStyle(el); return el.scrollWidth <= el.clientWidth ? 'whole' : cs.overflowX === 'hidden' && cs.textOverflow === 'ellipsis' ? 'ellipsis' : 'cut'; }
        var h1 = document.querySelector('.board-head h1');
        return { title: ends(h1), ids: ends(document.querySelector('.board-head .meta')), needs: h1.scrollWidth, room: h1.clientWidth };
      })()`;
      await postJson(`${origin}/api/mission/DESK`, { title: 'A reader can reserve a book that is out', state: 'working' }, daemon.secret);
      await postJson(`${origin}/api/board`, { title: 'Hold requests: the shelf label', mission: 'DESK', fresh: true, blocks: [ask(['One', 'Two'])] }, daemon.secret);
      const drawn = async (title, wait) => (await postJson(`${origin}/api/board`, { title, mission: 'DESK', fresh: true, ...(wait ? { wait } : {}), blocks: [{ kind: 'html', html: ARTIFACT }] }, daemon.secret)).boardId;
      const named = 'Hold requests: the desk screen drawn';
      const titled = [
        ['read-only', await drawn(named), () => 'whole'],
        // Comment and the time left stand there too, and in 718px even the narrowest controls leave under 359px.
        ['waiting', await drawn(named, true), (width, slim) => (width === 1000 && !slim ? 'ellipsis' : 'whole')],
        ['very long', await drawn(`${named}, ${'with every book that is set aside for a reader, '.repeat(5)}and by whom`), () => 'ellipsis'],
      ];
      for (const width of [1000, 1288, 1600]) {
        await row(`at ${width} the two buttons of a full-page round give way to its title, the outline open and shrunk: a title of 36 letters is whole, a very long one ends in an ellipsis, and nothing is cut mid-word`, async note => {
          for (const [what, board, ends] of titled) {
            const tab = await open(`${origin}/b/${board}`, { width, height: 900, theme: 'light' });
            try {
              if ((await read(tab)).slim) await press(tab, '.outline-shrink');
              for (const slim of [false, true]) {
                if (slim) await press(tab, '.outline-shrink');
                const at = `${what}, the outline ${slim ? 'shrunk' : 'open'}`;
                const m = { ...await tab.evalPage(ROUNDS), ...await tab.evalPage(TITLE) };
                await keep(tab, `title-${what.replace(' ', '-')}-${width}${slim ? '-slim' : ''}`);
                note(`${at}: ${m.needs}px in ${m.room}px, ids ${m.ids}, back "${m.back.says}"`);
                assert.equal(m.shell.x, slim ? SLIM : WIDE, `setup: ${at}`);
                assert.equal(m.title, ends(width, slim), at);
                assert.notEqual(m.ids, 'cut', at);
                assert.deepEqual([m.backs, m.buttons, m.crossed, m.outside], [1, 1, [], []], at);
              }
              await press(tab, '.outline-shrink');
            } finally { await tab.close(); }
          }
        });
      }

      await row('at 1288 a line of the list pressed in place, down the page, opens an ordinary round and a landing at the page\'s top, and so does the yellow button the landing that waits', async note => {
        const post = (route, body) => postJson(`${origin}${route}`, body, daemon.secret);
        await post('/api/mission/TOPS', { title: 'A shelf read from its top', state: 'working' });
        const landing = [{ kind: 'html', page: 'landing', html: part('Top', 1500) }, ask(['Merge', 'Hold'], 'merge')];
        const { boardId } = await post('/api/board', { title: 'Shelf: what was found', mission: 'TOPS', fresh: true, blocks: ['The shelf', 'The desk', 'The door', 'The cellar', 'The attic', 'The yard'].map(title => ({ kind: 'markdown', title, text: 'A lost atlas.\n\n'.repeat(80) })) });
        await sendRound(boardId, 1);
        await post('/api/board', { title: 'Shelf: landing brief', mission: 'TOPS', boardId, blocks: landing });
        await sendRound(boardId, 2);
        await post('/api/board', { title: 'Shelf: landing brief 2', mission: 'TOPS', boardId, blocks: landing });
        const tab = await open(`${origin}/b/${boardId}`, { width: 1288, height: 900, theme: 'light' });
        try {
          const centre = sel => tab.evalPage(`(function () { var r = [].find.call(document.querySelectorAll(${JSON.stringify(sel)}), function (el) { return el.getClientRects().length; }).getBoundingClientRect(); return { x: r.left + Math.min(60, r.width / 2), y: r.top + r.height / 2 }; })()`);
          const line = n => `.rounds-list a[data-board="${boardId}"][data-round="${n}"]`;
          for (const [what, n, presses] of [
            ['an ordinary round', 1, ['button.rounds-open', line(1)]],
            ['a landing', 2, ['button.rounds-open', line(2)]],
            ['the landing that waits', 3, ['a.rounds-back']],
          ]) {
            await atRest(tab);
            await tab.evalPage('window.scrollTo(0, 400)');
            assert.equal(await tab.evalPage('window.pageYOffset'), 400, 'setup: down the page');
            for (const sel of presses) await clickAt(tab, await centre(sel));
            await tab.until(`document.querySelector('.round-current').getAttribute('data-round') === '${n}'`, what);
            await atRest(tab);
            const [y, room] = await tab.evalPage('[window.pageYOffset, document.documentElement.scrollHeight - window.innerHeight]');
            note(`${what}: ${y}px down, ${room}px to scroll`);
            assert.ok(room > 400, `setup: ${what} is taller than the window`);
            assert.equal(y, 0, `${what} opens ${y}px down`);
          }
        } finally { await tab.close(); }
      });

      await row('a press on a line of another board loads it here and Back finds the round left; with Cmd, or while this tab alone holds an answer, it opens in a tab of its own and this one stays', async () => {
        const tab = await open(`${origin}/b/${a}#round:4`, { width: 1288, height: 900, theme: 'light' });
        try {
          const pages = async () => (await send('Target.getTargets')).targetInfos.filter(t => t.type === 'page').map(t => t.targetId);
          const pressLine = async (modifiers = 0) => {
            await tab.evalPage(`document.querySelector('.board-head-ident button.rounds-open').click()`);
            const at = await tab.evalPage(`(function () { var r = document.querySelector('.rounds-list a[data-board="${b}"][data-round="1"]').getBoundingClientRect(); return { x: r.left + 60, y: r.top + r.height / 2 }; })()`);
            await tab.sp('Input.dispatchMouseEvent', { type: 'mouseMoved', ...at });
            for (const type of ['mousePressed', 'mouseReleased']) await tab.sp('Input.dispatchMouseEvent', { type, ...at, button: 'left', clickCount: 1, modifiers });
          };
          const opensBeside = async modifiers => {
            const had = await pages();
            await pressLine(modifiers);
            const fresh = await waitFor(async () => (await pages()).find(id => !had.includes(id)), { what: 'a new tab' });
            await send('Target.closeTarget', { targetId: fresh });
            await send('Target.activateTarget', { targetId: tab.targetId });
            assert.deepEqual(await tab.evalPage(`[location.pathname, document.querySelector('.round-current').getAttribute('data-round'), document.querySelector('.rounds-list').hasAttribute('hidden')]`), [`/b/${a}`, '4', true]);
          };
          await opensBeside(4);
          await tab.evalPage(`Storage.prototype.setItem = function () { throw new Error('full'); }, document.querySelector('.round-current .card-choice').click()`);
          await opensBeside(0);
          await tab.evalPage(`document.querySelector('.round-current .card-choice').click()`);
          await tab.evalPage(`delete Storage.prototype.setItem, 1`);
          await tab.sp('Page.reload');
          await tab.until(`document.readyState === 'complete' && document.body.classList.contains('has-rounds')`, 'the page again');
          await tab.quiet();
          await pressLine();
          await tab.until(`location.pathname === '/b/${b}' && document.readyState === 'complete'`, 'the other board in this tab');
          assert.equal(await tab.evalPage(`document.querySelector('.round-current').getAttribute('data-round')`), '1');
          await tab.evalPage('history.back()');
          await tab.until(`location.pathname === '/b/${a}' && location.hash === '#round:4'`, 'Back');
        } finally { await tab.close(); }
      });

      await row('the way back opened in a new tab, while this one alone holds a pick, stands on the question this tab left it on, and Send there goes where this tab came from', async () => {
        const post = (route, body) => postJson(`${origin}${route}`, body, daemon.secret);
        await post('/api/mission/APART', { title: 'A shelf in two tabs', state: 'working' });
        const round = async (title, blocks) => (await post('/api/board', { title, mission: 'APART', fresh: true, blocks })).boardId;
        const [main, other] = [await round('Shelf: how deep', [ask(['One', 'Two']), ask(['Left', 'Right'])]), await round('Shelf: which wall', [ask(['North', 'South'])])];
        const tab = await open(`${origin}/boards`, { width: 1288, height: 900, theme: 'light' });
        try {
          const pages = async () => (await send('Target.getTargets')).targetInfos.filter(t => t.type === 'page').map(t => t.targetId);
          const goTo = async id => {
            await tab.evalPage(`location.href = '/b/${id}'`);
            await tab.until(`document.readyState === 'complete' && location.pathname === '/b/${id}'`, 'the page');
            await tab.quiet();
          };
          await goTo(main);
          await tab.evalPage(`document.querySelector('.ask-step[data-ask-step="1"]').click()`);
          await goTo(other);
          await tab.evalPage(`(function () { var set = Storage.prototype.setItem; Storage.prototype.setItem = function (k, v) { if (this === localStorage) throw new Error('full'); return set.call(this, k, v); }; document.querySelector('.round-current .is-asked .choice-single').click(); })()`);
          const had = await pages();
          await clickAt(tab, await tab.evalPage(`(function () { var r = document.querySelector('.board-head-ident a.rounds-back').getBoundingClientRect(); return { x: r.left + 40, y: r.top + r.height / 2 }; })()`));
          const fresh = await waitFor(async () => (await pages()).find(id => !had.includes(id)), { what: 'a new tab' });
          const { sessionId } = await send('Target.attachToTarget', { targetId: fresh, flatten: true });
          const there = (expr, what) => waitFor(() => evalIn(send, sessionId, `document.readyState === 'complete' && ${expr}`).catch(() => null), { timeoutMs: 8000, what });
          assert.deepEqual(await there(`document.querySelector('.ask-step[aria-current]') && [location.pathname, document.querySelector('.ask-step[aria-current]').getAttribute('data-ask-step')]`, 'the round in the new tab'), [`/b/${main}`, '1']);
          await evalIn(send, sessionId, `(function () { var send = document.getElementById('send-btn'); send.click(); if (send.classList.contains('warn')) send.click(); })()`);
          assert.equal(await there(`location.pathname !== '/b/${main}' && location.pathname`, 'the new tab moving on'), '/boards');
          assert.equal(await tab.evalPage('location.pathname'), `/b/${other}`, 'this tab stays');
          await send('Target.closeTarget', { targetId: fresh });
        } finally { await tab.close(); }
      });

      await row('in a window too short for it the outline\'s rows scroll by themselves between a head and a Shrink button that stand still, over none of them, and the round flipped to is brought in sight', async note => {
        const tab = await open(`${origin}/b/${a}`, { width: 1288, height: 420, theme: 'light' });
        try {
          await flip(tab, 1);
          await press(tab, '.outline-shrink');
          const stands = () => tab.evalPage(`(function () { function b(s) { var r = document.querySelector(s).getBoundingClientRect(); return [Math.round(r.top), Math.round(r.bottom)]; }
            var list = document.querySelector('.outline-list');
            return { scrolled: list.scrollTop, still: [b('.outline-home'), b('.outline-head'), b('.outline-shrink')], list: b('.outline-list'), entry: b('aside.outline a.is-current'), page: window.pageYOffset }; })()`);
          await tab.evalPage(`document.querySelector('.outline-list').scrollTop = 0`);
          const rest = await stands();
          await flip(tab, 3);
          await keep(tab, 'short-window');
          const m = await stands();
          note(JSON.stringify(m));
          assert.ok(m.scrolled > 0, 'setup: the outline is taller than the window');
          assert.deepEqual(m.still, rest.still, 'Back to Flow, the name and Shrink stand still');
          const [home, head, shrink] = m.still;
          assert.ok(home[0] >= 0 && head[1] <= m.list[0] && m.list[1] <= shrink[0] && shrink[1] <= 420, 'what scrolls is under neither');
          assert.ok(m.entry[0] >= m.list[0] && m.entry[1] <= m.list[1], 'the entry is in sight');
          assert.equal(m.page, 0);
        } finally { await tab.close(); }
      });

      await row('a kept shrunk outline is drawn shrunk on the next page, before its script runs', async () => {
        const view = { width: 1288, height: 900, theme: 'dark' };
        const first = await open(`${origin}/b/${b}`, view);
        assert.equal((await press(first, '.outline-shrink')).slim, true);
        await first.close();
        const next = await openTab(send, onEvent, `${origin}/b/${b}`, cookie, { ...view, expr: '1',
          prepare: sp => sp('Page.addScriptToEvaluateOnNewDocument', { source: `new MutationObserver(function (_, o) { if (!document.querySelector('aside.outline')) return; o.disconnect(); window.__first = document.documentElement.getAttribute('data-outline'); }).observe(document, { childList: true, subtree: true });` }) });
        assert.equal(await next.evalPage('window.__first'), 'slim');
        assert.equal((await read(next)).aside.w, SLIM);
        await press(next, '.outline-shrink');
        await next.close();
      });

      await row('a round answered on one board leaves the amber of a page open on the other', async note => {
        const tab = await open(`${origin}/b/${b}`, { width: 1288, height: 900, theme: 'light' });
        try {
          const before = await read(tab);
          assert.equal(before.waiting.length, 1);
          await sendRound(a, 4);
          await tab.until(`!document.querySelector('.outline-waiting')`, 'the answered question leaving the amber');
          note(`"${before.waiting[0].slice(0, 30)}…" folded`);
          assert.equal((await read(tab)).round, '2', 'the page stays');
        } finally { await tab.close(); }
      });

      const saved = copyArchive(path.join(daemon.home, 'pages'), a, 'cb-outline-saved');
      for (const width of [1288, 390]) {
        await row(`at ${width} a saved board moves between its own rounds from its outline, with no daemon`, async () => {
          const tab = await open(saved.pageUrl, { width, height: width === 390 ? 844 : 900, theme: 'light' });
          try {
            if (width === 390) await press(tab, '.outline-open');
            await keep(tab, `saved-${width}`);
            assert.equal(await tab.evalPage(`[].filter.call(document.querySelectorAll('button.rounds-open'), function (b) { return b.checkVisibility({ checkVisibilityCSS: true }) && !b.disabled; }).length`), 1, 'its button of the list of rounds');
            assert.equal(await tab.evalPage(`document.querySelectorAll('.outline-nav a:not([href^="#round:"])').length`), 1, 'no address but Flow\'s');
            assert.equal(await tab.evalPage(`document.querySelector('.outline-home').getClientRects().length`), 0, 'which is not drawn');
            const m = await flip(tab, 1);
            assert.equal(m.round, '1');
            assert.ok(m.scrollW <= m.clientW);
          } finally { await tab.close(); }
        });
      }
      rmSync(saved.dest, { recursive: true, force: true });
    });
  } finally {
    await daemon.stop();
  }
}

await runMain(null, main, { failText: n => `${n} row(s) FAILED` });
console.log('\nall rows ok');
