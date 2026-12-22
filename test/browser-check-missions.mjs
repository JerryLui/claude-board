// Real-browser check for the views drawn from the missions, and for the boards list. The boards
// list is one grouped list at 1280, 1440 and 2560, a 62px line a board under "Waiting on you" and
// "Boards outside a mission", the whole line a link (test/check-boards-list.mjs owns the search); on a 390px touch screen
// Flow and Boards scroll nothing sideways with every control at least 44px, under a top bar that
// scrolls away (ADR 124): the Flow and Boards switch page text, the mark and ⋯ floating in the top
// corners, ⋯ holding Comment, the theme control, the timer's switch and Settings, whose panel
// opens under ⋯ with the focus; at 1280 the bar is sticky and holds its controls.
//
// Then the track views, on a store of their own (test/track-fixture.mjs), at 1440, 2560 and
// 390 in the light and the dark theme, a row a view and a cell: on Flow, the track
// page and a round's page nothing scrolls sideways, every stop, chip and one line is drawn
// inside the window, stops and chips clear 4.5:1 on their own computed background, and no two
// readings differ by colour alone; the track page's head, rows, "You are here",
// dated done rows, a link to another work's step, a trackless work's fields, its labels on one
// edge, its open rows stacked and its done rows one line on a phone; the home bar on the same
// pixels on `/`, `/boards` and the track page; Flow's lines,
// lists of one item shape, arrows ending on their stops' tops and touching no other stop or
// caption, captions centred and at most five pitches, a shared wait's line from the first
// column, a long PR chip cut inside its row, labels over the arrows on the panel's
// background, a 1480px column from 1600px, the map scrolling in its own box on a phone; the
// round's bar between the header and the round,
// gone on a full-page round, the header and pager as without it; one pitch for every bar
// (56px, 44px on the round's page and the track page at 560px and under, 34px rows); chips
// 20px tall with a 44px hit area; and a step moved through the daemon redrawing the
// track page and Flow live. At 1000px, light and dark: Flow scrolls sideways nowhere, its long
// line folding later steps into "+N", its readings' colours as the legend's, and Enter and a
// click on a line's stack opening and folding its done steps, a live repaint keeping them
// open. Flow's lines that wait on the PM come first and yellow, an unfilled button centred under
// each stop that waits, the three boxes side by side and their buttons on the title's line; a
// press on a line opens its board at the owed round, on its "n of N" and on a row of Nobody on
// it the track page, and Done beside a link ticks the step live. Layout and a real press, which the DOM stand-in has none of
// (QUIRKS.md "The DOM stand-in's ceilings"): test/check-missions-view.mjs holds the markup and
// the requests.
//
// NOT wired into test/run.mjs's `checks` array, on purpose: that suite has to pass on a
// machine with no Chrome installed. Run this one by hand:
//
//   node test/browser-check-missions.mjs
//
// Without Chrome it prints a skip line and exits 0.
//
// Harness: test/browser-support.mjs -- the branch's own bin/daemon.mjs on a scratch port
// and a scratch store, headless Chrome over the DevTools Protocol, with classic scrollbars
// and with whatever the Mac draws by default (QUIRKS.md "Headless Chrome's scrollbars
// follow the Mac's Show scroll bars setting").

import assert from 'node:assert/strict';
import { existsSync } from 'node:fs';
import { sessionToken } from '../src/secret.mjs';
import { runMain, skipFile, sleep } from './support.mjs';
import { LONG_REPO, seedTrackFixture, SHARED_WAIT, TRACK_KEYS } from './track-fixture.mjs';
import {
  assertPhone, CHROME, clickAt, FIXED_TOP_EXPR, guardRun, hitBox, measureTab, openPhone, openTab, phoneFaults, postJson, pressKey, row,
  startScratchDaemon, withChrome,
} from './browser-support.mjs';

if (!existsSync(CHROME)) skipFile('browser-check-missions', `browser-check-missions: no Chrome at ${CHROME} (set CLAUDE_BOARD_CHROME_BIN to override)`);

const WIDTHS = [1440, 2560];
const HEIGHT = 900;
const THEMES = ['light', 'dark'];
const BOARDS = 14; // enough rows that the boards list scrolls at HEIGHT
const NARROW = 1280; // the Boards view is measured here too, so it is checked at every width
const LINE = 62; // a line on the Boards view
const words = (n, seed) => Array.from({ length: n }, (_, i) => `${seed}${i}`).join(' ');
const longText = (max, seed) => words(200, seed).slice(0, max);
const LONG_BOARD = longText(400, 'boardtitle'); // a board title far wider than its line
guardRun('browser-check-missions', { deadlineMs: 540000 });

const px = n => `${Math.round(n * 100) / 100}px`;

const MEASURE_EXPR = `(function () {
  function rect(el) {
    if (!el) return null;
    var r = el.getBoundingClientRect();
    return { left: r.left, top: r.top, width: r.width, height: r.height };
  }
  var bar = document.querySelector('header.board-head');
  var cs = getComputedStyle(bar);
  return {
    content: { left: bar.getBoundingClientRect().left + parseFloat(cs.paddingLeft), width: bar.clientWidth - parseFloat(cs.paddingLeft) - parseFloat(cs.paddingRight) },
    boardList: (function () {
      var lists = document.querySelectorAll('div.thread-list');
      if (!lists.length) return null;
      var long = [].slice.call(document.querySelectorAll('div.thread-title')).filter(function (t) { return t.textContent === ${JSON.stringify(LONG_BOARD)}; })[0];
      var ls = long && getComputedStyle(long);
      return {
        panels: lists.length,
        list: rect(lists[0]),
        form: rect(document.querySelector('form.search-form')),
        groups: [].slice.call(document.querySelectorAll('div.thread-group')).map(function (g) {
          var head = g.querySelector('h2.thread-group-head');
          var count = head.querySelector('.thread-group-count').textContent;
          return { key: g.getAttribute('data-group'), label: head.textContent.slice(0, -count.length).trim(), count: Number(count), head: rect(head),
            lines: [].slice.call(g.querySelectorAll('a.thread-item')).map(function (a) { return Object.assign(rect(a), { live: a.getAttribute('data-live') }); }) };
        }),
        longTitle: long ? { whiteSpace: ls.whiteSpace, textOverflow: ls.textOverflow, lineHeight: parseFloat(ls.lineHeight), height: long.getBoundingClientRect().height, client: long.clientWidth, scroll: long.scrollWidth } : null,
      };
    })(),
    docW: document.documentElement.clientWidth,
    scrollW: document.documentElement.scrollWidth,
  };
})()`;

/** A tab at `width` x HEIGHT under `theme`, held still on MEASURE_EXPR (openTab's options). */
const tabAt = (width, theme) => ({ width, height: HEIGHT, theme, expr: MEASURE_EXPR });

/** Presses the element `selector` names with a real mouse, at the centre of its first box (a
 * link that wraps draws one a line), with the DevTools `modifiers` bitmask held (1 Alt, 2 Ctrl,
 * 4 Cmd, 8 Shift), `times` presses in a row on the same spot as a double-click lands them. */
async function press(tab, selector, modifiers = 0, times = 1) {
  const at = await tab.evalPage(`(function () {
    var el = document.querySelector(${JSON.stringify(selector)});
    if (!el) return null;
    el.scrollIntoView({ block: 'center' });
    var r = el.getClientRects()[0];
    return { x: r.left + r.width / 2, y: r.top + r.height / 2 };
  })()`);
  assert.ok(at, `nothing to press at ${selector}`);
  await tab.sp('Input.dispatchMouseEvent', { type: 'mouseMoved', x: at.x, y: at.y, button: 'left', modifiers, clickCount: 0 });
  for (let n = 1; n <= times; n++) {
    for (const type of ['mousePressed', 'mouseReleased']) {
      await tab.sp('Input.dispatchMouseEvent', { type, x: at.x, y: at.y, button: 'left', modifiers, clickCount: n });
    }
  }
}

/** The path and fragment the tab's top frame has gone to once it leaves `from`,
 * or `from` when it has not left within five seconds. A read that
 * lands mid-swap ("Not attached to an active page") is read again. */
async function landedAt(tab, from) {
  let path = from;
  for (let i = 0; i < 100 && path === from; i++) {
    try {
      const { currentIndex, entries } = await tab.sp('Page.getNavigationHistory');
      const { pathname, hash } = new URL(entries[currentIndex].url);
      path = pathname + hash;
    } catch (err) {
      if (!/Not attached to an active page/.test(err.message)) throw err;
    }
    if (path === from) await new Promise(r => setTimeout(r, 50));
  }
  return path;
}

/** `expr` read on the tab's page, again every 50 ms until truthy or five seconds pass,
 * through the page swap a navigation makes. */
async function readUntil(tab, expr) {
  let value = null;
  for (let i = 0; i < 100 && !value; i++) {
    try {
      value = await tab.evalPage(expr);
    } catch (err) {
      if (!/Not attached to an active page|context was destroyed|Cannot find context/.test(err.message)) throw err;
    }
    if (!value) await new Promise(r => setTimeout(r, 50));
  }
  return value;
}

/** A home view's top: its bar, the Flow and Boards switch, the corner buttons, whether
 * the bar's own timer, Comment and theme controls are drawn, and every fixed element in
 * its first 60px. */
const HOME_TOP_EXPR = `(function () {
  function box(el) {
    var r = el.getBoundingClientRect();
    return { x: Math.round(r.left), y: Math.round(r.top), r: Math.round(r.right), b: Math.round(r.bottom),
      w: Math.round(r.width), h: Math.round(r.height), position: getComputedStyle(el).position,
      shown: el.checkVisibility({ checkVisibilityCSS: true }) };
  }
  function drawn(sel) { var el = document.querySelector(sel); return !!el && el.checkVisibility({ checkVisibilityCSS: true }); }
  return {
    scrollY: scrollY,
    head: box(document.querySelector('header.board-head')),
    tabs: [].slice.call(document.querySelectorAll('a.view-tab')).map(function (t) {
      return Object.assign(box(t), { text: t.firstChild.textContent.trim() });
    }),
    home: box(document.querySelector('a.back-to-index')),
    homeHref: document.querySelector('a.back-to-index').getAttribute('href'),
    more: box(document.querySelector('button.corner-more-btn')),
    barControls: ['div#pomodoro-widget', 'button#comment-mode-toggle', 'button#theme-toggle'].map(drawn),
    fixedTop: ${FIXED_TOP_EXPR},
  };
})()`;

/** The ⋯ menu on a home view: open or not, its items as a screen reader is offered them,
 * the settings panel's box, where the focus is and the theme. */
const HOME_MENU_EXPR = `(function () {
  var menu = document.querySelector('div.corner-menu');
  var form = document.querySelector('form#pomodoro-settings-form');
  var more = document.querySelector('button.corner-more-btn');
  var fr = form.getBoundingClientRect();
  var focus = document.activeElement;
  return {
    open: !menu.hidden && menu.checkVisibility({ checkVisibilityCSS: true }),
    items: [].slice.call(menu.querySelectorAll('[role^="menuitem"]')).filter(function (el) {
      return el.checkVisibility({ checkVisibilityCSS: true });
    }).map(function (el) {
      var r = el.getBoundingClientRect();
      return { role: el.getAttribute('role'), name: el.textContent.replace(/\\s+/g, ' ').trim(), disabled: el.disabled,
        h: Math.round(r.height), inWindow: r.left >= 0 && r.right <= innerWidth };
    }),
    panel: { shown: form.checkVisibility({ checkVisibilityCSS: true }), x: Math.round(fr.left), y: Math.round(fr.top), r: Math.round(fr.right), b: Math.round(fr.bottom) },
    moreB: Math.round(more.getBoundingClientRect().bottom),
    focus: focus === more ? 'more' : focus ? focus.tagName.toLowerCase() : null,
    focusInPanel: !!focus && form.contains(focus),
    theme: document.documentElement.getAttribute('data-theme') || 'system',
  };
})()`;

async function main() {
  const daemon = await startScratchDaemon('cb-missions');
  try {
    const port = await daemon.port();
    const origin = `http://127.0.0.1:${port}`;
    const post = (route, body) => postJson(`${origin}${route}`, body, daemon.secret);
    for (let i = 0; i < BOARDS; i++) {
      await post('/api/board', { title: `Session ${i + 1}`, blocks: [{ kind: 'markdown', text: `Board ${i + 1}` }] });
    }
    await post('/api/board', { title: LONG_BOARD, blocks: [{ kind: 'markdown', text: 'A title wider than its line' }] });
    await post('/api/board', { title: 'Invoice reminders: notes', blocks: [{ kind: 'markdown', text: 'Settled, beside the waiting grill board' }] });
    await post('/api/board', { title: 'Invoice reminders: grill', wait: true, blocks: [
      { kind: 'question', prompt: 'Fire /direct on the spec?', widget: 'single', action: 'fire', options: [{ label: 'Fire' }, { label: 'Not yet' }] },
    ] });

    for (const [mode, classicScrollbars] of [['classic scrollbars', true], ['default scrollbars', false]]) {
      await withChrome({ tag: 'cb-missions', classicScrollbars }, async ({ send, onEvent }) => {
        const cookie = sessionToken(daemon.secret);
        const at = {};
        const narrow = {};
        for (const width of WIDTHS) {
          for (const theme of THEMES) {
            at[`${width} ${theme}`] = await measureTab(send, onEvent, `${origin}/boards`, cookie, tabAt(width, theme));
          }
        }
        for (const theme of THEMES) narrow[theme] = await measureTab(send, onEvent, `${origin}/boards`, cookie, tabAt(NARROW, theme));

        const boardsAt = [
          ...Object.entries(at),
          ...Object.entries(narrow).map(([theme, m]) => [`${NARROW} ${theme}`, m]),
        ];
        for (const [key, m] of boardsAt) {
          await row(`${mode}, at ${key}: the Boards view is one list in one panel under the filter, a ${LINE}px line a board, Waiting on you over Boards outside a mission, each header with its count`, note => {
            const { content, boardList: b } = m;
            assert.ok(b, 'setup: the Boards view has its list');
            assert.equal(b.panels, 1, 'one panel');
            note(`list ${px(b.list.left)} + ${px(b.list.width)} at ${px(b.list.top)}; filter ends at ${px(b.form.top + b.form.height)}; content ${px(content.left)} + ${px(content.width)}`);
            assert.ok(b.form.top + b.form.height <= b.list.top, 'the filter sits above the list');
            assert.ok(Math.abs(b.list.left - content.left) <= 0.5 && Math.abs(b.list.width - content.width) <= 0.5, 'the list runs the bar\'s content width');
            note(b.groups.map(g => `${g.label} ${g.count}: ${g.lines.length} lines`).join('; '));
            assert.deepEqual(b.groups.map(g => [g.key, g.label]), [['waiting', 'Waiting on you'], ['boards', 'Boards outside a mission']]);
            const lines = b.groups.flatMap(g => g.lines);
            assert.ok(lines.length >= BOARDS + 2, 'setup: every board is on the view');
            for (const g of b.groups) {
              assert.equal(g.count, g.lines.length, `${g.label} counts its own lines`);
              assert.ok(g.lines.every(l => l.live === (g.key === 'waiting' ? 'true' : 'false')), `${g.label} holds exactly the boards ${g.key === 'waiting' ? 'with' : 'without'} a round waiting`);
              assert.ok(g.head.top + g.head.height <= g.lines[0].top + 0.5, `${g.label}'s header sits above its boards`);
            }
            const lastWaiting = b.groups[0].lines[b.groups[0].lines.length - 1];
            assert.ok(lastWaiting.top + lastWaiting.height <= b.groups[1].head.top + 0.5, 'the other boards start under the last waiting one');
            const heights = [...new Set(lines.map(l => px(l.height)))];
            note(`line heights ${heights.join(', ')}`);
            assert.ok(lines.every(l => Math.abs(l.height - LINE) <= 1), `every line ${LINE}px tall, within 1px`);
            for (let i = 1; i < lines.length; i++) assert.ok(lines[i].top >= lines[i - 1].top + lines[i - 1].height - 0.5, 'one board a line');
            assert.ok(lines.every(l => l.left >= b.list.left && l.left + l.width <= b.list.left + b.list.width + 0.5), 'every line inside the one panel');
            const t = b.longTitle;
            assert.ok(t, 'setup: the long-titled board is on the view');
            note(`long title: ${px(t.client)} shown of ${px(t.scroll)}, ${px(t.height)} tall at line-height ${px(t.lineHeight)}`);
            assert.deepEqual([t.whiteSpace, t.textOverflow], ['nowrap', 'ellipsis'], 'cut on one line with an ellipsis');
            assert.ok(t.scroll > t.client + 1, 'the title has more than it shows');
            assert.ok(t.height <= t.lineHeight + 1, 'one line tall');
          });
        }

        await row(`${mode}: the boards list scrolls sideways at no width`, note => {
          const wrong = boardsAt.filter(([, m]) => m.scrollW > m.docW).map(([key, m]) => `${key}: ${m.scrollW}px in ${m.docW}px`);
          note(`${boardsAt.length} pages`);
          assert.deepEqual(wrong, []);
        });
      });
    }

    await withChrome({ tag: 'cb-missions-boards' }, async ({ send, onEvent }) => {
      const cookie = sessionToken(daemon.secret);
      for (const width of [NARROW, ...WIDTHS]) {
        await row(`at ${width}px: a press anywhere on a board's line opens that board, its far end included`, async note => {
          const tab = await openTab(send, onEvent, `${origin}/boards`, cookie, { width, height: HEIGHT, theme: 'dark', expr: '1' });
          try {
            const target = await tab.evalPage(`(function () {
              var a = [].slice.call(document.querySelectorAll('a.thread-item')).filter(function (l) {
                return l.querySelector('div.thread-title').textContent === 'Session 3';
              })[0];
              a.scrollIntoView({ block: 'center' });
              var r = a.getBoundingClientRect();
              return { href: a.getAttribute('href'), x: r.right - 6, y: r.top + r.height / 2 };
            })()`);
            note(`press at ${px(target.x)},${px(target.y)}, the line's last 6px`);
            await tab.sp('Input.dispatchMouseEvent', { type: 'mouseMoved', x: target.x, y: target.y, button: 'left', clickCount: 0 });
            for (const type of ['mousePressed', 'mouseReleased']) {
              await tab.sp('Input.dispatchMouseEvent', { type, x: target.x, y: target.y, button: 'left', clickCount: 1 });
            }
            let at = null;
            for (let i = 0; i < 50 && at !== target.href; i++) {
              await sleep(100);
              at = await tab.evalPage('location.pathname + location.hash').catch(() => null);
            }
            note(`landed on ${at}`);
            assert.equal(at, target.href, 'the board the line names opened');
          } finally {
            await tab.close();
          }
        });
      }

      const BAR = ['.back-to-index', '.view-tab', '.corner-more-btn'];
      const onPhone = async (path, theme, fn) => {
        const tab = await openPhone(send, onEvent, `${origin}${path}`, cookie, { theme });
        try { await fn(tab); } finally { await tab.close(); }
      };
      const hold = async (tab, note, what, expected) => {
        const faults = await phoneFaults(tab, expected);
        note(`${what}: ${faults.count} controls`);
        assertPhone(faults, expected);
      };
      for (const theme of THEMES) {
        await row(`on a ${theme} phone Flow scrolls nothing sideways, each control at least 44px`, note => onPhone('/', theme, async tab => {
          await hold(tab, note, 'Flow', BAR);
        }));
        await row(`on a ${theme} phone Boards scrolls nothing sideways, each line and control at least 44px and each title on its own line`, note => onPhone('/boards', theme, async tab => {
          await hold(tab, note, 'Boards', [...BAR, '.search-input', '.search-btn', '.thread-item']);
          const cramped = await tab.evalPage(`[].slice.call(document.querySelectorAll('a.thread-item')).filter(function (a) {
            return a.querySelector('.thread-title').getBoundingClientRect().bottom > a.querySelector('.thread-rounds').getBoundingClientRect().top + 1;
          }).length`);
          assert.equal(cramped, 0);
        }));
      }
      await row('on a phone the settings panel holds the same', note => onPhone('/', 'dark', async tab => {
        await tab.evalPage(`document.querySelector('#pomodoro-settings').open = true`);
        await hold(tab, note, 'settings', ['.pomodoro-field select', '.pomodoro-field input', '.pomodoro-btn']);
      }));

      for (const [view, path] of [['Flow', '/'], ['Boards', '/boards']]) {
        await row(`at 390 by 844 ${view}'s top bar scrolls away: the Flow and Boards switch is page text between home and ⋯, which float in the top corners`, note => onPhone(path, 'dark', async tab => {
          await tab.evalPage(`document.body.style.paddingBottom = '2000px'`);
          const rest = await tab.evalPage(HOME_TOP_EXPR);
          note(`at rest: header ${rest.head.position} to ${rest.head.b}px; tabs ${rest.tabs.map(t => `${t.x}-${t.r} at ${t.y}`).join(', ')}; home ${rest.home.w}x${rest.home.h} at ${rest.home.x},${rest.home.y}; ⋯ ${rest.more.w}x${rest.more.h} at ${rest.more.x},${rest.more.y}; fixed at the top: ${rest.fixedTop.join(', ')}`);
          assert.equal(rest.head.position, 'static', 'the bar is page text');
          assert.deepEqual(rest.fixedTop.sort(), ['back-to-index', 'corner-more-btn'], 'nothing else is fixed at the top');
          assert.deepEqual(rest.tabs.map(t => [t.text, t.position, t.shown]), [['Flow', 'static', true], ['Boards', 'static', true]], 'the switch shows, in the page');
          assert.ok(rest.tabs.every(t => t.x >= rest.home.r + 8 && t.r <= rest.more.x - 8 && t.h >= 44), 'the switch sits between the corner buttons, 8px clear of each');
          assert.deepEqual(rest.barControls, [false, false, false], 'the bar\'s own timer, Comment and theme controls are not drawn');
          for (const [name, b] of [['home', rest.home], ['⋯', rest.more]]) {
            assert.deepEqual([b.position, b.shown], ['fixed', true], `${name} floats`);
            assert.ok(b.w >= 44 && b.h >= 44 && b.y <= 16, `${name} is at least 44px square, in the top edge`);
          }
          assert.ok(rest.home.x <= 16 && rest.more.r >= 390 - 16, 'home on the left, ⋯ on the right');
          assert.equal(rest.homeHref, '/', 'home goes where the logo goes');

          await tab.evalPage(`document.documentElement.style.scrollBehavior = 'auto'; window.scrollTo(0, 400)`);
          await tab.quiet();
          const down = await tab.evalPage(HOME_TOP_EXPR);
          note(`scrolled to ${down.scrollY}px: header bottom ${down.head.b}px`);
          assert.equal(down.scrollY, 400, 'setup: the view scrolls');
          assert.ok(down.head.b <= 0 && down.tabs.every(t => t.b <= 0), 'the bar and its switch scrolled away');
          assert.deepEqual([down.home.x, down.home.y, down.more.x, down.more.y, down.home.shown, down.more.shown],
            [rest.home.x, rest.home.y, rest.more.x, rest.more.y, true, true], 'the corner buttons stay put');
        }));
      }

      await row('at 390 ⋯ on Flow holds Comment, off as in the bar, the theme control and Settings, the timer\'s settings opening from it under ⋯ with the focus, and ⋯ and the settings never open together', note => onPhone('/', 'dark', async tab => {
        await tab.evalPage(`document.querySelector('button.corner-more-btn').click()`);
        const opened = await tab.evalPage(HOME_MENU_EXPR);
        note(`items: ${opened.items.map(i => `${i.role} "${i.name}"${i.disabled ? ' (off)' : ''}`).join(', ')}`);
        assert.equal(opened.open, true, '⋯ opens its menu');
        assert.deepEqual(opened.items.map(i => i.role), ['menuitemcheckbox', 'menuitem', 'menuitem']);
        assert.deepEqual(opened.items.map(i => i.name.replace(/:.*/, '')), ['Comment', 'Theme', 'Settings']);
        assert.ok(opened.items.every(i => i.h >= 44 && i.inWindow), 'each item at least 44px tall, inside the window');
        assert.deepEqual(opened.items.map(i => i.disabled), [true, false, false], 'nothing here takes a comment');

        await tab.evalPage(`document.querySelector('.corner-menu [data-mirror][data-keep-open]').click()`);
        const themed = await tab.evalPage(HOME_MENU_EXPR);
        assert.notEqual(themed.theme, opened.theme, 'the theme item switches the theme');
        assert.equal(themed.open, true, 'and leaves the menu open');

        await tab.evalPage(`document.querySelector('.corner-menu [data-proxy^="summary"]').click()`);
        await tab.quiet();
        const settings = await tab.evalPage(HOME_MENU_EXPR);
        note(`settings: ${settings.panel.x},${settings.panel.y} to ${settings.panel.r},${settings.panel.b}; focus on ${settings.focus}`);
        assert.deepEqual([settings.open, settings.panel.shown], [false, true], 'Settings closes the menu and opens the panel');
        assert.ok(settings.panel.x >= 0 && settings.panel.r <= 390 && settings.panel.y >= settings.moreB && settings.panel.b <= 844, 'the panel lies in the window, under ⋯');
        assert.equal(settings.focusInPanel, true, 'the panel takes the focus');
        await hold(tab, note, 'settings from ⋯', ['.pomodoro-field select', '.pomodoro-field input', '.pomodoro-btn']);

        await clickAt(tab, await tab.evalPage(`(function () { var r = document.querySelector('button.corner-more-btn').getBoundingClientRect();
          return { x: r.left + r.width / 2, y: r.top + r.height / 2 }; })()`));
        await tab.quiet();
        const swapped = await tab.evalPage(HOME_MENU_EXPR);
        assert.deepEqual([swapped.open, swapped.panel.shown], [true, false], '⋯ over the open panel opens its menu and closes the panel');
        await tab.evalPage(`document.querySelector('.corner-menu [data-proxy^="summary"]').click()`);
        await tab.quiet();
        assert.deepEqual(await tab.evalPage(`(function (m) { return [m.open, m.panel.shown]; })(${HOME_MENU_EXPR})`), [false, true], 'Settings opens the panel again');
        await tab.evalPage(`document.querySelector('button.corner-more-btn').focus()`);
        await pressKey(tab, 'ArrowDown');
        await tab.quiet();
        const keyed = await tab.evalPage(HOME_MENU_EXPR);
        assert.deepEqual([keyed.open, keyed.panel.shown], [true, false], 'ArrowDown on ⋯ over the open panel opens its menu and closes the panel');
        await tab.evalPage(`document.querySelector('.corner-menu [data-proxy^="summary"]').click()`);
        await tab.quiet();

        await tab.evalPage(`document.querySelector('form#pomodoro-settings-form input').focus()`);
        await pressKey(tab, 'Escape');
        await tab.quiet();
        const closed = await tab.evalPage(HOME_MENU_EXPR);
        assert.deepEqual([closed.panel.shown, closed.focus], [false, 'more'], 'Escape closes the panel and hands the focus to ⋯');
      }));

      await row('at 390 ⋯ on Boards offers Comment off, as the bar does with nothing a comment can reach', note => onPhone('/boards', 'dark', async tab => {
        await tab.evalPage(`document.querySelector('button.corner-more-btn').click()`);
        const opened = await tab.evalPage(HOME_MENU_EXPR);
        note(`items: ${opened.items.map(i => `"${i.name}"${i.disabled ? ' (off)' : ''}`).join(', ')}`);
        assert.deepEqual(opened.items.map(i => [i.name.replace(/:.*/, ''), i.disabled]), [['Comment', true], ['Theme', false], ['Settings', false]]);
      }));

      await row('on a phone the settings panel and the bar hold the same with the timer on, and ⋯ starts and pauses it', async note => {
        await post('/api/pomodoro/settings', { enabled: true });
        await onPhone('/', 'dark', async tab => {
          await tab.evalPage(`document.querySelector('button.corner-more-btn').click()`);
          const opened = await tab.evalPage(HOME_MENU_EXPR);
          note(`items: ${opened.items.map(i => `"${i.name}"`).join(', ')}`);
          assert.deepEqual(opened.items.map(i => i.name.replace(/:.*/, '')), ['Comment', 'Theme', 'Start pomodoro', 'Settings']);
          await tab.evalPage(`document.querySelector('.corner-menu [data-proxy="button#pomodoro-toggle"]').click()`);
          await tab.until(`document.querySelector('button#pomodoro-toggle').getAttribute('aria-checked') === 'true'`, 'the timer running');
          await tab.evalPage(`document.querySelector('button.corner-more-btn').click()`);
          const running = await tab.evalPage(HOME_MENU_EXPR);
          assert.equal(running.items[2].name, 'Pause pomodoro', 'the item names what a press does now');
          await tab.evalPage(`document.querySelector('.corner-menu [data-proxy="button#pomodoro-toggle"]').click()`);
          await tab.until(`document.querySelector('button#pomodoro-toggle').getAttribute('aria-checked') === 'false'`, 'the timer paused');
          await tab.evalPage(`document.querySelector('#pomodoro-settings').open = true`);
          await hold(tab, note, 'the timer on', ['.pomodoro-field input[type="number"]']);
        });
      });

      for (const [view, path] of [['Flow', '/'], ['Boards', '/boards']]) {
        await row(`at 1280 ${view}'s top bar is sticky, its switch, timer, Comment and theme drawn in it, no ⋯`, async note => {
          const tab = await openTab(send, onEvent, `${origin}${path}`, cookie, { width: 1280, height: 900, theme: 'light', expr: '1' });
          try {
            const m = await tab.evalPage(HOME_TOP_EXPR);
            note(`header ${m.head.position} ${m.head.h}px; mark ${m.home.w}px; tabs at ${m.tabs.map(t => t.y).join(', ')}`);
            assert.equal(m.head.position, 'sticky');
            assert.deepEqual(m.barControls, [true, true, true], 'timer, Comment and theme drawn');
            assert.deepEqual([m.more.shown, m.home.w, m.home.position], [false, 30, 'static'], 'the mark is the bar\'s own 30px, and no ⋯');
            assert.ok(m.tabs.every(t => t.shown && t.y > m.head.y && t.b < m.head.b), 'the tabs sit in the bar');
          } finally {
            await tab.close();
          }
        });
      }
    });
  } finally {
    await daemon.stop();
  }
}

// ---------------------------------------------------------------------------
// The track views, on a store of their own (test/track-fixture.mjs):
// the track page, Flow and the round's bar, each at 1440, 2560 and 390 in the light
// and the dark theme, a row a view and a cell.

const T = TRACK_KEYS;
// The width of each button under a stop that the Flow map's arrow lanes keep clear of (src/flow.mjs).
const OPEN_WIDTHS = { GitHub: 84, Board: 76, Link: 68 };
const CELLS = [1440, 2560, 390].flatMap(width => THEMES.map(theme => ({ width, theme, name: `${width} ${theme}` })));
const CELL = 34; // a bar's stop cell
const PITCH = 56; // a cell and the 22px gap after it
const PHONE_PITCH = 44; // the 10px gap the bars outside Flow close to at 560px and under
// Each work's one line, the round's page's and the Flow lists'.
const LINES = {
  [T.you]: '9 of 13 · Merge the sweep fix, pick the review depth',
  [T.agent]: '9 of 11 · Memory fix for the production copy, building it on a copy of the production database, then it waits for your access window on Thursday',
  [T.held]: '6 of 8 · Search index moves to the new cloud region with its replicas, after Numbered SQL files before each deploy, step 11',
  [T.clock]: '2 of 4 · Location check, after 18:00 today',
  [T.broken]: '3 of 5 · Rerun the ledger, broken link',
  [T.allDone]: '3 of 3 · all steps done',
  [T.long]: '3 of 14 · Table 3 copied',
  [T.hand]: '2 of 2 · Prune the branches, the release window',
  [T.trackless]: 'round 2 of the grill',
  [T.preparing]: '1 of 2 · Approve the search tuning, nothing asked yet',
  [T.idle]: '1 of 2 · Approve the pdf export, nothing asked yet',
  [T.queued]: '1 of 2 · Read the audit brief, nothing asked yet',
};
// The one line of the later step of the clock's work that waits on the PM by its link.
const CONFIRM_LINE = '4 of 4 · Confirm the bill, approve it in the console';
// How many steps of each tracked work are not done.
const OPEN = { [T.you]: 5, [T.agent]: 3, [T.held]: 3, [T.clock]: 3, [T.broken]: 3, [T.allDone]: 0, [T.long]: 12, [T.hand]: 1, [T.preparing]: 2, [T.idle]: 2, [T.queued]: 2 };
const TITLES = { [T.you]: 'Preview copies and the capacity plan', [T.hand]: 'Local cleanup', [T.trackless]: 'Mail templates',
  [T.agent]: 'Numbered SQL files before each deploy', [T.held]: 'Everything moves to the new region', [T.broken]: 'Roles and permissions',
  [T.long]: 'Data migration, table by table', [T.clock]: 'Old test instance cleanup', [T.preparing]: 'Search tuning', [T.idle]: 'PDF export', [T.queued]: 'Audit log' };

// Functions every track view's page expression opens with. A colour is read as the page
// computes it; a box's background is its own over each ancestor's until an opaque one, as
// test/check-contrast.mjs composites an alpha surface. A stop's fill is none (transparent
// or the panel's own), soft (an alpha tint) or solid.
const PAGE_KIT = `
  document.documentElement.style.scrollBehavior = 'auto';
  function shown(el) { return !!el && el.getClientRects().length > 0 && el.checkVisibility({ checkVisibilityCSS: true }); }
  function rect(el) { var r = el.getBoundingClientRect(); return { x: r.left, y: r.top, w: r.width, h: r.height, r: r.right, b: r.bottom }; }
  function centre(el) { var r = el.getBoundingClientRect(); return { x: r.left + r.width / 2, y: r.top + r.height / 2, h: r.height }; }
  function named(el) {
    var cls = typeof el.className === 'string' ? el.className.trim().split(' ').filter(Boolean).join('.') : '';
    var at = el.closest('[data-mission-key], .flow-line[data-key], li.track-step, .round-track, .flow-legend, .flow-list');
    var where = !at ? '' : at.getAttribute('data-mission-key') || at.getAttribute('data-key') || at.id || at.className.split(' ')[0];
    return el.tagName.toLowerCase() + '.' + cls + (where ? ' in ' + where : '') + ' "' + (el.getAttribute('title') || el.textContent || '').trim().slice(0, 40) + '"';
  }
  function rgba(c) {
    var parts = c.slice(c.indexOf('(') + 1, c.lastIndexOf(')')).replace(/[,\\/]/g, ' ').split(' ').filter(Boolean);
    if (c.indexOf('color(') === 0) return { r: parts[1] * 255, g: parts[2] * 255, b: parts[3] * 255, a: parts.length > 4 ? Number(parts[4]) : 1 };
    return { r: Number(parts[0]), g: Number(parts[1]), b: Number(parts[2]), a: parts.length > 3 ? Number(parts[3]) : 1 };
  }
  function over(f, b) { return f.a >= 1 ? f : { r: f.r * f.a + b.r * (1 - f.a), g: f.g * f.a + b.g * (1 - f.a), b: f.b * f.a + b.b * (1 - f.a), a: 1 }; }
  function surface(el) {
    var layers = [];
    for (var p = el; p; p = p.parentElement) {
      var c = rgba(getComputedStyle(p).backgroundColor);
      if (c.a > 0) layers.push(c);
      if (c.a >= 1) break;
    }
    var out = { r: 255, g: 255, b: 255, a: 1 };
    for (var i = layers.length - 1; i >= 0; i--) out = over(layers[i], out);
    return out;
  }
  function lum(c) {
    function lin(v) { v /= 255; return v <= 0.03928 ? v / 12.92 : Math.pow((v + 0.055) / 1.055, 2.4); }
    return 0.2126 * lin(c.r) + 0.7152 * lin(c.g) + 0.0722 * lin(c.b);
  }
  function contrast(el) {
    var bg = surface(el), fg = over(rgba(getComputedStyle(el).color), bg), a = lum(fg), b = lum(bg);
    return (Math.max(a, b) + 0.05) / (Math.min(a, b) + 0.05);
  }
  var PANEL = (function () {
    var d = document.createElement('div');
    d.style.background = 'var(--panel)';
    document.body.appendChild(d);
    var c = getComputedStyle(d).backgroundColor;
    d.remove();
    return c;
  })();
  function fill(el) { var bg = getComputedStyle(el).backgroundColor, c = rgba(bg); return c.a === 0 || bg === PANEL ? 'none' : c.a < 1 ? 'soft' : 'solid'; }
  function reading(el) { var m = / reads-([a-z-]+) /.exec(' ' + el.className + ' '); return m ? m[1] : null; }
  ${hitBox.toString()}
  function pitch(bar) {
    if (!shown(bar)) return null;
    var b = bar.getBoundingClientRect();
    return { rows: getComputedStyle(bar.querySelector('.track-row')).gridTemplateRows,
      stops: [].slice.call(bar.querySelectorAll('.track-row > :not(.track-gap)')).map(function (s) { var c = centre(s); return [c.x - b.left, c.y - b.top]; }) };
  }
  function scroller(el) {
    for (var p = el.parentElement; p && p !== document.body; p = p.parentElement) {
      var o = getComputedStyle(p).overflowX;
      if (o === 'auto' || o === 'scroll') return p;
    }
    return null;
  }
  function viewFaults(lineSel) {
    var W = document.documentElement.clientWidth;
    var out = { scrollW: document.documentElement.scrollWidth, clientW: W, count: { stops: 0, chips: 0, lines: 0 },
      hidden: [], outside: [], contrast: [], colourOnly: [], minRatio: null, readings: [] };
    function inside(el) {
      var r = el.getBoundingClientRect(), sc = scroller(el);
      if (!sc) return r.left >= -0.5 && r.right <= W + 0.5;
      var s = sc.getBoundingClientRect(), x = r.left - s.left + sc.scrollLeft;
      return x >= -0.5 && x + r.width <= sc.scrollWidth + 0.5 && s.left >= -0.5 && s.right <= W + 0.5;
    }
    var sigs = [];
    [['stops', '.track-stop'], ['chips', '.track-chip, .mission-pr, .track-done'], ['lines', lineSel]].forEach(function (set) {
      [].slice.call(document.querySelectorAll(set[1])).forEach(function (el) {
        out.count[set[0]] += 1;
        var r = el.getBoundingClientRect();
        if (!shown(el) || r.width < 1 || r.height < 1) { out.hidden.push(named(el)); return; }
        if (!inside(el)) out.outside.push(named(el) + ' ' + Math.round(r.left) + ' to ' + Math.round(r.right));
        if (set[0] === 'lines') return;
        var q = contrast(el);
        if (out.minRatio === null || q < out.minRatio) out.minRatio = q;
        if (q < 4.5) out.contrast.push(named(el) + ' ' + q.toFixed(2) + ':1');
        if (set[0] === 'stops') {
          var cs = getComputedStyle(el);
          sigs.push({ name: named(el), reads: reading(el), sig: [fill(el), cs.borderTopStyle, el.querySelector('svg').innerHTML, Math.round(r.width)].join(' | ') });
        }
      });
    });
    var seen = {};
    sigs.forEach(function (a) {
      if (out.readings.indexOf(a.reads) === -1) out.readings.push(a.reads);
      sigs.forEach(function (b) {
        var pair = a.reads + ' and ' + b.reads + ': ' + a.sig.split(' | ').filter(function (v, i) { return i !== 2; }).join(', ');
        if (a.reads < b.reads && a.sig === b.sig && !seen[pair]) { seen[pair] = true; out.colourOnly.push(pair + ' (' + a.name + ', ' + b.name + ')'); }
      });
    });
    out.readings.sort();
    return out;
  }
  function head() {
    return {
      tabs: [].slice.call(document.querySelectorAll('header.board-head .view-tab')).map(function (t) { return t.firstChild.textContent.trim(); }),
      boxes: [].slice.call(document.querySelectorAll('header.board-head .view-tab, header.board-head .bar-stat, header.board-head .board-head-actions > *')).map(function (el) {
        var r = el.getBoundingClientRect();
        return (el.id || (el.matches('.view-tab') ? 'tab ' + el.firstChild.textContent.trim() : el.tagName.toLowerCase() + '.' + el.classList[0])) + ' ' + [r.left, r.top, r.width, r.height].map(function (n) { return Math.round(n * 100) / 100; }).join(',');
      }),
    };
  }
  function chips() {
    var out = [].slice.call(document.querySelectorAll('.mission-pr, .track-chip')).filter(shown).map(function (c) {
      c.scrollIntoView({ block: 'center', inline: 'nearest' });
      var r = c.getBoundingClientRect(), x = r.left + r.width / 2;
      var lands = function (y) { var hit = document.elementFromPoint(x, y); return !!hit && hit.closest('.mission-pr, .track-chip') === c; };
      return { name: named(c), pr: c.matches('.mission-pr'), h: r.height, above: lands(r.top - 10), below: lands(r.bottom + 10) };
    });
    scrollTo(0, 0);
    return out;
  }
  function prChips(within) {
    return [].slice.call(document.querySelectorAll('.mission-pr')).filter(shown).map(function (c) {
      var box = c.closest(within), bs = getComputedStyle(box), b = box.getBoundingClientRect(), r = c.getBoundingClientRect();
      var repo = c.querySelector('span'), number = document.createRange();
      number.selectNodeContents(c.lastChild);
      var n = number.getBoundingClientRect();
      var inner = b.width - parseFloat(bs.borderLeftWidth) - parseFloat(bs.paddingLeft) - parseFloat(bs.borderRightWidth) - parseFloat(bs.paddingRight);
      var row = c.closest('li.track-step'), what = row && row.querySelector('.track-step-what');
      return { name: c.textContent.slice(1), title: c.getAttribute('title'), done: !!row && row.classList.contains('is-done'),
        share: r.width / inner, label: what ? what.getBoundingClientRect().width / inner : null,
        over: Math.max(b.left + parseFloat(bs.borderLeftWidth) + parseFloat(bs.paddingLeft) - r.left, r.right - (b.right - parseFloat(bs.borderRightWidth) - parseFloat(bs.paddingRight))),
        cut: repo.scrollWidth > repo.clientWidth, ellipsis: getComputedStyle(repo).textOverflow,
        numberWhole: n.width > 0 && n.left >= repo.getBoundingClientRect().right - 0.5 && n.right <= r.right + 0.5 };
    });
  }
  function linkedStops() {
    var out = [].slice.call(document.querySelectorAll('.track-bar a.track-stop')).filter(shown).map(function (s) {
      s.scrollIntoView({ block: 'center', inline: 'center' });
      var hb = hitBox(s), c = centre(s), hit = document.elementFromPoint(c.x, c.y);
      return { name: named(s), w: hb.width, h: hb.height, centre: !!hit && hit.closest('a.track-stop') === s };
    });
    [].slice.call(document.querySelectorAll('.flow-map')).forEach(function (m) { m.scrollLeft = 0; });
    scrollTo(0, 0);
    return out;
  }
`;

/** The boards list's home bar. */
const BOARDS_EXPR = `(function () { ${PAGE_KIT}
  return head();
})()`;

/** A track page: the every-view faults, the home bar, its head, bar and rows, its facts. */
const TRACK_EXPR = `(function () { ${PAGE_KIT}
  var page = document.querySelector('section#track-page');
  var bar = page.querySelector('.track-bar');
  function text(sel) { var el = page.querySelector(sel); return el ? el.textContent : null; }
  var rows = [].slice.call(page.querySelectorAll('li.track-step')).map(function (li) {
    scrollTo(0, 0);
    var what = li.querySelector('.track-step-what'), date = li.querySelector('time.track-step-date'), link = li.querySelector('a.track-step-link');
    return { id: li.id, current: li.classList.contains('is-current'), done: li.classList.contains('is-done'), here: li.querySelectorAll('.track-here').length,
      date: date ? date.textContent : null, chips: li.querySelectorAll('.track-chip').length,
      edges: [].slice.call(li.querySelectorAll('.track-here, .track-step-label, .track-step-wait')).filter(shown).map(function (el) { return Math.round(el.getBoundingClientRect().left * 100) / 100; }),
      waitBox: (function (w) { return w && shown(w) ? rect(w) : null; })(li.querySelector('.track-step-wait')),
      chipsAt: (function (c) { return c ? Math.round(c.getBoundingClientRect().left * 100) / 100 : null; })(li.querySelector('.track-step-side > *')),
      label: rect(li.querySelector('.track-step-label')), dateBox: date ? rect(date) : null, lh: parseFloat(getComputedStyle(what).lineHeight),
      whatColour: getComputedStyle(what).color, nColour: getComputedStyle(li.querySelector('.track-step-n')).color,
      what: rect(what), side: rect(li.querySelector('.track-step-side')), link: link ? [link.getAttribute('href'), link.textContent] : null,
      linkHit: link ? (function () {
        link.scrollIntoView({ block: 'center' });
        var r = link.getBoundingClientRect(), hit = document.elementFromPoint(r.left + Math.min(10, r.width / 2), r.top + r.height / 2);
        return !!hit && hit.closest('a') === link;
      })() : null };
  });
  scrollTo(0, 0);
  return { faults: viewFaults('.track-counts'), head: head(), title: text('.track-title'), ident: text('.track-ident'), counts: text('.track-counts'),
    bar: bar ? bar.querySelectorAll('.track-stop').length : null, pitch: pitch(bar), rows: rows,
    facts: [].slice.call(page.querySelectorAll('.track-fact')).map(function (f) { return [f.querySelector('dt').textContent, f.querySelector('dd').textContent]; }),
    chips: chips(), linked: linkedStops(), prs: prChips('li.track-step, .track-fact dd') };
})()`;

/** Flow: the every-view faults, the home bar, its lines and arrows, labels, lists. */
const FLOW_EXPR = `(function () { ${PAGE_KIT}
  var faults = viewFaults('.flow-item-line');
  var map = document.querySelector('.flow-map');
  function at(el, x, y) { var p = new DOMPoint(x, y).matrixTransform(el.getScreenCTM()); return { x: p.x, y: p.y }; }
  function stopAt(ref) {
    var k = ref.split('/'), line = '.flow-line[data-key="' + k[0] + '"] ';
    var a = document.querySelector(line + 'a.track-stop[data-stop="' + k[1] + '"]') || document.querySelector(line + '[data-holds~="' + k[1] + '"]');
    return a ? centre(a) : null;
  }
  var arrows = [].slice.call(document.querySelectorAll('svg.flow-arrows g.flow-arrow')).map(function (g) {
    var p = g.querySelector('path'), a = p.getPointAtLength(0), z = p.getPointAtLength(p.getTotalLength());
    var from = g.getAttribute('data-from'), to = g.getAttribute('data-to');
    return { from: from, to: to, wait: g.getAttribute('data-wait'), done: g.classList.contains('is-done'),
      start: at(p, a.x, a.y), end: at(p, z.x, z.y), fromStop: from ? stopAt(from) : null, toStop: stopAt(to) };
  });
  var waitLines = [].slice.call(document.querySelectorAll('svg.flow-arrows line.flow-wait-line')).map(function (l) {
    return { wait: l.getAttribute('data-wait'), a: at(l, l.x1.baseVal.value, l.y1.baseVal.value), b: at(l, l.x2.baseVal.value, l.y2.baseVal.value) };
  });
  function list(kind) {
    var s = document.querySelector('section.flow-list[data-list="' + kind + '"]');
    return { box: rect(s), items: [].slice.call(s.querySelectorAll('.flow-item')).map(function (i) {
      return [i.querySelector('.flow-item-work').textContent, i.querySelector('.flow-item-line').textContent]; }) };
  }
  var name = document.querySelector('.flow-name'), nameAt = name.getBoundingClientRect().left;
  map.scrollLeft = 200;
  var scrolled = { by: map.scrollLeft, nameMoved: name.getBoundingClientRect().left - nameAt };
  map.scrollLeft = 0;
  var trackless = document.querySelector('.flow-trackless a');
  var routes = [].slice.call(document.querySelectorAll('svg.flow-arrows g.flow-arrow')).map(function (g) {
    var p = g.querySelector('path'), len = p.getTotalLength(), pts = [];
    for (var d = 0; d <= len; d += 2) { var q = p.getPointAtLength(Math.min(d, len)); pts.push(at(p, q.x, q.y)); }
    return { to: g.getAttribute('data-to'), points: pts };
  });
  var boxes = [].slice.call(document.querySelectorAll('.flow-line .track-stop, .flow-line .track-done, .flow-line .track-later, .flow-label, .flow-label .track-chip, .flow-opens .flow-open')).map(function (el) {
    return { name: named(el), r: rect(el) };
  });
  var captions = [].slice.call(document.querySelectorAll('.flow-label')).map(function (l) {
    var line = l.closest('.flow-line'), cur = line.querySelector('.track-current');
    return { key: line.getAttribute('data-key'), lineLeft: line.querySelector('.track-bar').getBoundingClientRect().left, box: rect(l), stop: centre(cur), stopBox: rect(cur),
      lineH: parseFloat(getComputedStyle(l).lineHeight) };
  });
  var items = [].slice.call(document.querySelectorAll('.flow-item')).map(function (li) {
    var link = li.querySelector('.flow-item-link'), work = li.querySelector('.flow-item-work'), chip = li.querySelector('.track-chip'), line = li.querySelector('.flow-item-line');
    return { name: work.textContent, link: rect(link), work: rect(work), chip: chip ? rect(chip) : null, line: rect(line),
      workLh: parseFloat(getComputedStyle(work).lineHeight), lineLh: parseFloat(getComputedStyle(line).lineHeight) };
  });
  var column = rect(document.querySelector('section#flow'));
  var warning = (function () { var d = document.createElement('i'); d.style.color = 'var(--warning)'; document.body.appendChild(d); var c = getComputedStyle(d).color; d.remove(); return c; })();
  var opens = [].slice.call(document.querySelectorAll('.flow-opens')).map(function (g) {
    var line = g.closest('.flow-line'), stop = line.querySelector('.track-stop[data-stop="' + g.getAttribute('data-stop') + '"]'), lr = line.getBoundingClientRect();
    return { key: line.getAttribute('data-key'), box: rect(g), stop: centre(stop), stopBox: rect(stop), lineLeft: line.querySelector('.track-bar').getBoundingClientRect().left, lineBottom: lr.bottom,
      buttons: [].slice.call(g.querySelectorAll('.flow-open')).map(function (b) { var cs = getComputedStyle(b); return [b.textContent, cs.backgroundColor, cs.borderTopColor, cs.color === warning, b.getBoundingClientRect().width]; }) };
  });
  var rowOpens = [].slice.call(document.querySelectorAll('section.flow-list[data-list="you"] .flow-item-opens')).map(function (o) {
    var li = o.closest('.flow-item');
    return { name: li.querySelector('.flow-item-work').textContent, box: rect(o), row: rect(li.querySelector('.flow-item-link')), work: rect(li.querySelector('.flow-item-work')),
      buttons: [].slice.call(o.children).map(function (b) { return b.textContent; }) };
  });
  var order = [].slice.call(document.querySelectorAll('.flow-line[data-key]')).map(function (l) { return [l.getAttribute('data-key'), l.classList.contains('flow-on-you'), l.getBoundingClientRect().top]; });
  return { faults: faults, head: head(), routes: routes, boxes: boxes, captions: captions, items: items, column: column, viewW: document.documentElement.clientWidth,
    mapBox: rect(map),
    lines: [].slice.call(document.querySelectorAll('.flow-line[data-key]')).map(function (l) {
      return { key: l.getAttribute('data-key'), sub: l.querySelector('.flow-sub').textContent, pitch: pitch(l.querySelector('.track-bar')),
        current: !!l.querySelector('.track-current') }; }),
    waitRows: [].slice.call(document.querySelectorAll('.flow-line.flow-wait')).map(function (l) { return l.getAttribute('data-wait'); }),
    arrows: arrows, waitLines: waitLines, firstColumn: document.querySelector('.flow-line[data-key] .track-bar .track-row').getBoundingClientRect().left,
    labels: [].slice.call(document.querySelectorAll('.flow-label')).map(function (l) {
      var t = l.querySelector('.flow-label-text'), cs = getComputedStyle(l);
      return { text: t.textContent, title: l.getAttribute('title'), cut: t.scrollWidth > t.clientWidth, z: cs.zIndex, bg: cs.backgroundColor }; }),
    arrowsZ: getComputedStyle(document.querySelector('svg.flow-arrows')).zIndex, nameZ: getComputedStyle(name).zIndex,
    mapBg: getComputedStyle(map).backgroundColor, map: { scrollW: map.scrollWidth, clientW: map.clientWidth, scrolled: scrolled },
    you: list('you'), moving: list('moving'), nobody: list('nobody'), opens: opens, rowOpens: rowOpens, order: order, warning: warning, trackless: trackless ? [trackless.getAttribute('href'), trackless.textContent] : null,
    chips: chips(), linked: linkedStops() };
})()`;

/** Flow at 1000px: the page's and the map's widths, each line's columns and "+N", and the
 * colours the legend's stops, the map's later stops and the theme's tokens compute to. */
const FLOW_NARROW_EXPR = `(function () { ${PAGE_KIT}
  var map = document.querySelector('.flow-map');
  function token(v) { var d = document.createElement('i'); d.style.color = 'var(' + v + ')'; document.body.appendChild(d); var c = getComputedStyle(d).color; d.remove(); return c; }
  var legend = {};
  [].slice.call(document.querySelectorAll('.flow-legend .track-stop')).forEach(function (s) { var cs = getComputedStyle(s); legend[reading(s)] = { edge: cs.borderTopColor, ink: cs.color }; });
  var later = {};
  [].slice.call(document.querySelectorAll('.flow-line .track-stop.reads-to-come')).forEach(function (s) {
    var holder = / holder-([a-z]+)/.exec(s.className)[1];
    later[holder + ' ' + getComputedStyle(s).borderTopColor + ' ' + getComputedStyle(s).color] = true;
  });
  return { page: { scrollW: document.documentElement.scrollWidth, clientW: document.documentElement.clientWidth }, map: { scrollW: map.scrollWidth, clientW: map.clientWidth },
    lines: [].slice.call(document.querySelectorAll('.flow-line[data-key]')).map(function (l) {
      var more = l.querySelector('.track-later');
      return { key: l.getAttribute('data-key'), cols: l.querySelectorAll('.track-row > :not(.track-gap)').length, later: more ? [more.textContent, more.getAttribute('data-holds')] : null };
    }),
    tokens: { warning: token('--warning'), accent: token('--accent'), muted: token('--muted'), hairline: token('--hairline-2') },
    legend: legend, later: Object.keys(later) };
})()`;

/** A round's page as it stands: the round on screen, the header, the pager dock, the bar and
 * the round's box; with `full`, the every-view faults and the chips too. */
const roundRead = full => `(function () { ${PAGE_KIT}
  scrollTo(0, 0);
  function size(el) { if (!shown(el)) return null; var r = el.getBoundingClientRect(); return { w: r.width, h: r.height, top: r.top, bottom: r.bottom }; }
  var cur = document.querySelector('section.round.round-current'), track = document.querySelector('.round-track');
  var bar = track && track.querySelector('.track-bar');
  var out = { round: cur ? cur.getAttribute('data-round') : null, page: document.body.classList.contains('page-board'),
    head: size(document.querySelector('header.board-head')), dock: size(document.querySelector('.round-pager-dock')),
    track: size(track), content: size(cur), bar: bar ? [bar.tagName.toLowerCase(), bar.getAttribute('href')] : null,
    line: track ? track.querySelector('.round-track-line').textContent : null, pitch: pitch(bar) };
  ${full ? "out.faults = viewFaults('.round-track-line'); out.chips = chips();" : ''}
  return out;
})()`;

/** Each stop of `p` (pitch()'s answer) off the place a bar at `step` px a stop puts it,
 * packed from the left and wrapping onto rows `step` apart, and any grid row not one cell tall. */
function pitchFaults(p, step) {
  const perRow = p.stops.filter(([, y]) => Math.abs(y - p.stops[0][1]) < 1).length;
  const wrong = p.stops.flatMap(([x, y], i) => {
    const ex = step * (i % perRow) + CELL / 2;
    const ey = step * Math.floor(i / perRow) + CELL / 2;
    return Math.abs(x - ex) > 0.5 || Math.abs(y - ey) > 0.5 ? [`stop ${i + 1} at ${px(x)},${px(y)}, not ${ex},${ey}`] : [];
  });
  const rows = p.rows.split(' ');
  if (rows.some(r => r !== `${CELL}px`)) wrong.push(`grid rows ${p.rows}`);
  return { wrong, perRow, rows: rows.length };
}

/** An arrow end `end` lands on the stop `stop` (its centre and height): on its top edge,
 * straight above its centre, within 2px. */
const onStop = (end, stop) => !!stop && Math.abs(end.x - stop.x) <= 2 && Math.abs(stop.y - stop.h / 2 - end.y) <= 2;

async function trackViews() {
  const daemon = await startScratchDaemon('cb-track');
  try {
    const port = await daemon.port();
    const origin = `http://127.0.0.1:${port}`;
    const post = (route, body) => postJson(`${origin}${route}`, body, daemon.secret);
    const boards = await seedTrackFixture(post);
    const cookie = sessionToken(daemon.secret);

    await withChrome({ tag: 'cb-track', classicScrollbars: true }, async ({ send, onEvent }) => {
      const open = (path, cell, expr) => (cell.width === 390
        ? openPhone(send, onEvent, `${origin}${path}`, cookie, { theme: cell.theme, expr })
        : openTab(send, onEvent, `${origin}${path}`, cookie, { width: cell.width, height: HEIGHT, theme: cell.theme, expr }));
      const measure = async (path, cell, expr) => {
        const tab = await open(path, cell, expr);
        await tab.close();
        return tab.measured;
      };
      const flipTo = async (tab, n) => {
        await tab.evalPage(`document.querySelector('.round-page[data-round="${n}"]').click()`);
        await tab.until(`document.querySelector('section.round[data-round="${n}"]').classList.contains('round-current')`, `the flip to round ${n}`);
        await tab.quiet();
      };
      // Rounds 3 (asking), 1 (ordinary), 2 (full page) and 3 again.
      const rounds = async (boardId, cell) => {
        const tab = await open(`/b/${boardId}`, cell, roundRead(true));
        try {
          const seen = [tab.measured];
          for (const n of [1, 2, 3]) {
            await flipTo(tab, n);
            seen.push(await tab.evalPage(roundRead(false)));
          }
          return seen;
        } finally {
          await tab.close();
        }
      };

      for (const cell of CELLS) {
        const v = {
          boards: await measure('/boards', cell, BOARDS_EXPR),
          track: await measure(`/track/${T.you}`, cell, TRACK_EXPR),
          held: await measure(`/track/${T.held}`, cell, TRACK_EXPR),
          trackless: await measure(`/track/${T.trackless}`, cell, TRACK_EXPR),
          flow: await measure('/', cell, FLOW_EXPR),
          round: await rounds(boards.tracked, cell),
          plain: await rounds(boards.untracked, cell),
        };
        const at = `at ${cell.name}`;
        const phone = cell.width === 390;
        const views = [['the track page', v.track.faults], ['a held work\'s track page', v.held.faults],
          ['a trackless work\'s track page', v.trackless.faults], ['Flow', v.flow.faults], ['the round\'s page', v.round[0].faults]];

        for (const [view, f] of views) {
          await row(`${view}, ${at}: nothing scrolls sideways; every stop, chip and one line is drawn inside the window; stops and chips clear 4.5:1 on their own background; no two readings differ by colour alone`, note => {
            note(`${f.count.stops} stops, ${f.count.chips} chips, ${f.count.lines} lines; readings ${f.readings.join(', ') || 'none'}; lowest contrast ${f.minRatio === null ? '-' : f.minRatio.toFixed(2)}:1; ${f.scrollW}px in ${f.clientW}px`);
            assert.ok(f.scrollW <= f.clientW, `the page scrolls sideways: ${f.scrollW}px in ${f.clientW}px`);
            assert.deepEqual(f.hidden, [], 'drawn with no box');
            assert.deepEqual(f.outside, [], 'past the window, in no scroller of its own');
            assert.deepEqual(f.contrast, [], 'under 4.5:1');
            assert.deepEqual(f.colourOnly, [], 'two readings told apart by colour alone (fill, edge, size)');
          });
        }

        await row(`setup ${at}: every reading is on screen, on the track page and Flow`, () => {
          assert.deepEqual(v.flow.faults.readings, ['agent', 'broken', 'clock', 'done', 'held', 'idle', 'nobody', 'preparing', 'queued', 'to-come', 'you'], 'the map\'s and the legend\'s');
          assert.deepEqual(v.track.faults.readings, ['clock', 'done', 'to-come', 'you']);
        });

        const chipFaults = list => list.filter(c => c.over > 0.5 || !c.numberWhole || c.ellipsis !== 'ellipsis' || !c.title.startsWith(`${c.name}: `))
          .map(c => `${c.name}: ${px(c.over)} out, number ${c.numberWhole ? 'whole' : 'cut'}, ${c.ellipsis}, title ${c.title}`);
        await row(`home bar, ${at}: its switch, counts and controls on the same pixels on /, /boards and /track/<key>`, note => {
          note(v.flow.head.boxes.join('; '));
          assert.deepEqual(v.flow.head.tabs, ['Flow', 'Boards']);
          assert.deepEqual(v.boards, v.flow.head, 'Boards');
          assert.deepEqual(v.track.head, v.flow.head, 'the track page');
        });

        await row(`track page, ${at}: its head, counts line, bar and one row a step in order; "You are here" on the current row alone; done rows dimmed and dated with no chip`, note => {
          const p = v.track;
          note(`${p.counts}; ${p.rows.length} rows, current ${p.rows.filter(r => r.current).map(r => r.id)}`);
          assert.deepEqual([p.title, p.ident, p.counts], [TITLES[T.you], `${T.you} · landing`, '8 of 13 done · 1 waits on you · 1 on the clock']);
          assert.equal(p.bar, 13);
          assert.deepEqual(p.rows.map(r => r.id), ['p1', 'p2', 'p3', 'p4', 'p5', 'p6', 'p7', 'p8', 'sweep', 'slowlog', 'script', 'wave', 'cleanup'].map(id => `step-${id}`));
          assert.deepEqual(p.rows.filter(r => r.here).map(r => [r.id, r.here, r.current]), [['step-sweep', 1, true]]);
          const current = p.rows.find(r => r.current);
          const done = p.rows.filter(r => r.done);
          assert.equal(done.length, 8);
          assert.deepEqual(done.filter(r => !r.date || r.chips || r.whatColour !== r.nColour || r.whatColour === current.whatColour)
            .map(r => `${r.id}: date ${r.date}, ${r.chips} chips, ${r.whatColour}`), []);
        });

        await row(`track page, ${at}: a wait on another work's step is a link, its title, number and label, to that work's track page at the step, a released work's too`, () => {
          assert.deepEqual(v.held.rows.filter(r => r.link).map(r => [r.id, r.link]),
            [['step-h5', [`/track/${T.agent}#step-a1`, 'Numbered SQL files before each deploy, step 1: Numbering rule merged']],
              ['step-search', [`/track/${T.agent}#step-ledger`, 'Numbered SQL files before each deploy, step 11: Ledger copy']],
              ['step-stage2', [`/track/${T.released}#step-o2`, 'Old search index, step 2: Reindex the archive']]], 'a released work\'s step too');
        });

        await row(`track page, ${at}: a work with no track holds its Summary, Waiting on and Next, and no bar`, () => {
          const p = v.trackless;
          assert.deepEqual([p.counts, p.bar, p.rows.length], ['No track', null, 0]);
          assert.deepEqual(p.facts.slice(0, 3), [['Summary', 'Grilling the template copy.'], ['Waiting on', 'round 2 of the grill'], ['Next', 'write the footer copy']]);
        });

        await row(`track page, ${at}: a step's row ${phone ? 'stacks its chips under its text' : 'holds its chips beside its text'}`, note => {
          const r = v.track.rows.find(x => x.current);
          note(`text ${px(r.what.x)} to ${px(r.what.r)}, ${px(r.what.y)} to ${px(r.what.b)}; chips ${px(r.side.x)} to ${px(r.side.r)}, ${px(r.side.y)} to ${px(r.side.b)}`);
          if (phone) assert.ok(r.side.y >= r.what.b - 0.5 && Math.abs(r.side.x - r.what.x) <= 0.5, 'under the text, at its left');
          else assert.ok(r.side.x >= r.what.r - 0.5 && r.side.y < r.what.b, 'beside the text');
        });

        await row(`track page, ${at}: a long PR chip stays inside its step's row, a done row's and an open row's, and its PRs fact, its number whole and its full name in its title; on a done row it takes at most 40% of the row, its label keeping 30% or more`, note => {
          const long = v.held.prs.filter(c => c.name.startsWith(`${LONG_REPO} #`));
          note(long.map(c => `${c.name}${c.done ? ' (done row)' : ''}: ${c.cut ? 'cut' : 'whole'}, ${px(c.over)} out, ${Math.round(c.share * 100)}% of its box${c.label === null ? '' : `, label ${Math.round(c.label * 100)}%`}`).join('; '));
          assert.deepEqual(long.map(c => [c.name, c.done]).sort(), [[`${LONG_REPO} #11`, false], [`${LONG_REPO} #11`, true], [`${LONG_REPO} #12`, false], [`${LONG_REPO} #12`, false]],
            'setup: the long chips on a done row, an open row and in the PRs fact');
          assert.deepEqual(chipFaults(v.held.prs), []);
          assert.deepEqual(long.filter(c => c.done && (c.share > 0.4 + 0.005 || c.label < 0.3)).map(c => `${c.name}: ${Math.round(c.share * 100)}%, label ${Math.round(c.label * 100)}%`), []);
        });

        await row(`Flow, ${at}: one line a tracked open work, the shared wait's line, On you now, Moving without you and Nobody on it, the trackless count linking to /`, note => {
          const f = v.flow;
          note(`lines ${f.lines.map(l => l.key).join(', ')}; waits ${f.waitRows.join(', ')}`);
          assert.deepEqual(f.lines.map(l => l.key).sort(), Object.keys(OPEN).sort());
          assert.deepEqual(f.waitRows.map(w => w.toLowerCase()), [SHARED_WAIT.toLowerCase()], 'named as the first line to wait on it spells it');
          assert.deepEqual(f.you.items.slice(0, -1).sort(), [[TITLES[T.you], LINES[T.you]], [TITLES[T.agent], LINES[T.agent]], [TITLES[T.clock], CONFIRM_LINE]].sort());
          assert.deepEqual(f.you.items[f.you.items.length - 1], [TITLES[T.trackless], LINES[T.trackless]]);
          assert.deepEqual(f.moving.items.sort(), [T.held, T.broken, T.long, T.preparing, T.queued].map(k => [TITLES[k], LINES[k]]).sort());
          assert.deepEqual(f.nobody.items.sort(), [T.hand, T.idle].map(k => [TITLES[k], LINES[k]]).sort());
          assert.deepEqual(f.trackless, ['/', '1 work has no track']);
        });

        await row(`Flow, ${at}: every arrow's two ends land on its two stops' top edges, or a folded step's fold's, a shared wait's start on its line, within 2px; a step held by a released work or by a done step in its stack draws none`, note => {
          const f = v.flow;
          assert.deepEqual(f.arrows.map(a => [a.from || a.wait, a.to]).sort(),
            [[`${T.agent}/ledger`, `${T.held}/search`], [`${T.agent}/ledger`, `${T.long}/t14`], [`${T.long}/t12`, `${T.broken}/deploy`],
              [f.waitRows[0], `${T.you}/wave`], [f.waitRows[0], `${T.clock}/drop`]].sort());
          const wrong = [];
          for (const a of f.arrows) {
            note(`${a.from || a.wait} to ${a.to}: ${px(a.start.x)},${px(a.start.y)} to ${px(a.end.x)},${px(a.end.y)}`);
            if (!onStop(a.end, a.toStop)) wrong.push(`${a.to}: ends at ${px(a.end.x)},${px(a.end.y)}, its stop at ${a.toStop && `${px(a.toStop.x)},${px(a.toStop.y)}`}`);
            if (a.from && !onStop(a.start, a.fromStop)) wrong.push(`${a.from}: starts at ${px(a.start.x)},${px(a.start.y)}, its stop at ${a.fromStop && `${px(a.fromStop.x)},${px(a.fromStop.y)}`}`);
            const line = a.wait && f.waitLines.find(l => l.wait === a.wait);
            if (a.wait && !(line && Math.abs(a.start.y - line.a.y) <= 2 && a.start.x >= line.a.x - 2 && a.start.x <= line.b.x + 2)) wrong.push(`${a.to}: starts off its wait's line`);
          }
          assert.deepEqual(wrong, []);
        });

        await row(`Flow, ${at}: a shared wait's dashed line starts at the line's first column, where every line's first stop sits, and runs to its arrows`, note => {
          const f = v.flow;
          const line = f.waitLines.find(l => l.wait === f.waitRows[0]);
          const starts = f.arrows.filter(a => a.wait === f.waitRows[0]).map(a => a.start.x);
          note(`from ${px(line.a.x)} to ${px(line.b.x)}; the lines' first column at ${px(f.firstColumn)}; arrows rise at ${starts.map(px).join(', ')}`);
          assert.ok(Math.abs(line.a.x - f.firstColumn) <= 1, `starts at ${px(line.a.x)}, the first column at ${px(f.firstColumn)}`);
          assert.ok(starts.length === 2 && starts.every(x => x > line.a.x && x < line.b.x), 'each arrow rises from the line');
        });

        await row(`Flow, ${at}: a current stop's label paints above the arrows (2 over 1, the names 3) on the panel's own background, and a cut label keeps the step's whole label in its title`, note => {
          const f = v.flow;
          const cut = f.labels.filter(l => l.cut);
          note(`labels z ${[...new Set(f.labels.map(l => l.z))]}, arrows z ${f.arrowsZ}, names z ${f.nameZ}; ${cut.length} cut; panel ${f.mapBg}`);
          assert.deepEqual([[...new Set(f.labels.map(l => l.z))], f.arrowsZ, f.nameZ], [['2'], '1', '3']);
          assert.deepEqual(f.labels.filter(l => l.bg !== f.mapBg).map(l => `${l.text}: ${l.bg}`), []);
          assert.ok(cut.length > 0, 'setup: a label is cut');
          const tail = s => s.slice(s.indexOf(': ') + 2);
          assert.deepEqual(cut.filter(l => tail(l.title) !== tail(l.text)).map(l => `${l.text} / ${l.title}`), []);
        });

        await row(`Flow, ${at}: ${phone ? 'the map scrolls in its own box with the names pinned, the three boxes stacked' : 'the three boxes side by side over the map'}`, note => {
          const f = v.flow;
          note(`map ${f.map.scrollW}px in ${f.map.clientW}px, scrolled ${f.map.scrolled.by}px, names moved ${px(f.map.scrolled.nameMoved)}; boxes at ${px(f.you.box.y)}, ${px(f.moving.box.y)} and ${px(f.nobody.box.y)}`);
          if (phone) {
            assert.ok(f.map.scrollW > f.map.clientW && f.map.scrolled.by > 0, 'the map scrolls sideways');
            assert.ok(Math.abs(f.map.scrolled.nameMoved) <= 0.5, 'the names stay put');
            assert.ok(f.moving.box.y >= f.you.box.b - 0.5 && f.nobody.box.y >= f.moving.box.b - 0.5, 'each box under the one before');
          } else {
            assert.ok(Math.abs(f.moving.box.y - f.you.box.y) <= 0.5 && f.moving.box.x >= f.you.box.r, 'Moving without you beside On you now');
            assert.ok(Math.abs(f.nobody.box.y - f.you.box.y) <= 0.5 && f.nobody.box.x >= f.moving.box.r, 'Nobody on it beside them');
          }
        });

        await row(`Flow, ${at}: no arrow touches a stop that is not one of its ends, a caption or a caption's chip, measured along its drawn path every 2px`, note => {
          const f = v.flow;
          const wrong = [];
          for (const route of f.routes) {
            for (const b of f.boxes) {
              const hit = route.points.find(p => p.x > b.r.x + 1 && p.x < b.r.r - 1 && p.y > b.r.y + 1 && p.y < b.r.b - 1);
              if (hit) wrong.push(`${route.to} at ${px(hit.x)},${px(hit.y)}: ${b.name}`);
            }
          }
          note(`${f.routes.length} arrows, ${f.routes.reduce((s, r) => s + r.points.length, 0)} points, ${f.boxes.length} boxes`);
          assert.ok(f.routes.length >= 3, 'setup: the arrows');
          assert.deepEqual(wrong, []);
        });

        await row(`Flow, ${at}: a current stop's caption is centred under it, never left of its line (near the line's start it starts at the line's edge), one line, at most five pitches wide, clear of its stop`, note => {
          const f = v.flow;
          const wrong = f.captions.flatMap(c => {
            const out = [];
            const mid = c.box.x + c.box.w / 2;
            const want = Math.max(c.lineLeft, c.stop.x - c.box.w / 2);
            if (Math.abs(c.box.x - want) > 1) out.push(`${c.key}: from ${px(c.box.x)} (centre ${px(mid)}), not ${px(want)}, its stop at ${px(c.stop.x)}, its line from ${px(c.lineLeft)}`);
            if (c.box.w > 5 * PITCH + 0.5) out.push(`${c.key}: ${px(c.box.w)} wide`);
            if (c.box.h > c.lineH + 0.5) out.push(`${c.key}: ${px(c.box.h)} tall`);
            if (c.box.y < c.stopBox.b) out.push(`${c.key}: overlaps its stop`);
            return out;
          });
          note(f.captions.map(c => `${c.key} ${px(c.box.w)}`).join(', '));
          assert.ok(f.captions.length >= 5, 'setup: the captions');
          assert.ok(f.captions.some(c => c.box.w > 3 * PITCH + 0.5), 'setup: a caption wider than three pitches');
          assert.deepEqual(wrong, []);
        });

        await row(`Flow, ${at}: every list item one shape: the title one line with its chip at that line's right end, the one line under it at most two lines${phone ? '' : '; the three boxes one height'}`, note => {
          const f = v.flow;
          const wrong = f.items.flatMap(i => {
            const out = [];
            if (i.work.h > i.workLh + 0.5) out.push(`${i.name}: title ${px(i.work.h)} tall`);
            if (i.chip && (Math.abs(i.chip.r - i.link.r) > 0.5 || Math.abs((i.chip.y + i.chip.h / 2) - (i.work.y + i.work.h / 2)) > 1)) out.push(`${i.name}: chip off the title line's right end`);
            if (i.line.y < i.work.b - 0.5 || (i.chip && i.line.y < i.chip.b - 0.5)) out.push(`${i.name}: the one line not under the title`);
            if (i.line.h > 2 * i.lineLh + 0.5) out.push(`${i.name}: the one line ${px(i.line.h)} tall`);
            return out;
          });
          note(`${f.items.length} items, ${f.items.filter(i => i.chip).length} chips; boxes ${px(f.you.box.h)}, ${px(f.moving.box.h)} and ${px(f.nobody.box.h)} tall`);
          assert.ok(f.items.some(i => i.line.h > 1.5 * i.lineLh), 'setup: an item whose one line wraps');
          assert.deepEqual(wrong, []);
          if (!phone) assert.ok(Math.abs(f.you.box.h - f.moving.box.h) <= 0.5 && Math.abs(f.you.box.h - f.nobody.box.h) <= 0.5, 'the three boxes one height');
        });

        await row(`Flow, ${at}: the lines that wait on the PM yellow and above the rest; under each stop that waits an unfilled button as wide as the arrows' lanes keep clear of, centred on it (from the line's edge near its start) inside its line; in On you now the buttons at the title line's right end inside the row`, note => {
          const f = v.flow;
          const yellow = f.order.filter(o => o[1]).map(o => o[0]);
          note(`yellow ${yellow.join(', ')}; ${f.opens.length} button groups; rows ${f.rowOpens.map(r => `${r.name}: ${r.buttons.join(' ')}`).join('; ')}`);
          assert.deepEqual(yellow.slice().sort(), [T.you, T.agent, T.clock].sort());
          const lastYellow = Math.max(...f.order.filter(o => o[1]).map(o => o[2]));
          assert.ok(f.order.filter(o => !o[1]).every(o => o[2] > lastYellow), 'every yellow line above the rest');
          assert.deepEqual(f.opens.map(g => [g.key, g.buttons.map(b => b[0])]).sort(), [[T.agent, ['Board']], [T.clock, ['Link']], [T.you, ['GitHub', 'Board']]].sort());
          const wrong = f.opens.flatMap(g => {
            const out = [];
            const want = Math.max(g.lineLeft, g.stop.x - g.box.w / 2);
            if (Math.abs(g.box.x - want) > 1) out.push(`${g.key}: from ${px(g.box.x)}, not ${px(want)}, its stop at ${px(g.stop.x)}`);
            if (g.box.y < g.stopBox.b || g.box.b > g.lineBottom + 0.5) out.push(`${g.key}: ${px(g.box.y)} to ${px(g.box.b)}, its stop to ${px(g.stopBox.b)}, its line to ${px(g.lineBottom)}`);
            g.buttons.forEach(b => { if (b[1] !== 'rgba(0, 0, 0, 0)' || b[2] !== f.warning || !b[3]) out.push(`${g.key} ${b[0]}: fill ${b[1]}, edge ${b[2]}`); });
            g.buttons.forEach(b => { if (Math.abs(b[4] - OPEN_WIDTHS[b[0]]) > 0.5) out.push(`${g.key} ${b[0]}: ${px(b[4])} wide, not the ${OPEN_WIDTHS[b[0]]}px its lanes keep clear`); });
            return out;
          });
          assert.deepEqual(wrong, []);
          assert.deepEqual(f.rowOpens.map(r => r.buttons).sort(), [['Board'], ['Link', 'Done'], ['GitHub', 'Board']].sort(), 'no Done beside the merge step naming a PR, which its merge alone moves');
          assert.deepEqual(f.rowOpens.filter(r => r.box.r > r.row.r + 0.5 || r.box.x < r.work.r - 0.5 || Math.abs((r.box.y + r.box.h / 2) - (r.work.y + r.work.h / 2)) > 1)
            .map(r => `${r.name}: ${px(r.box.x)} to ${px(r.box.r)} in ${px(r.row.x)} to ${px(r.row.r)}`), []);
        });

        await row(`Flow, ${at}: ${cell.width >= 1600 ? 'the content one centred column 1480px wide, the map as wide' : 'the content as wide as the page, the map as wide'}`, note => {
          const f = v.flow;
          note(`column ${px(f.column.x)} to ${px(f.column.r)} in ${f.viewW}px; map ${px(f.mapBox.w)}`);
          if (cell.width >= 1600) {
            assert.ok(Math.abs(f.column.w - 1480) <= 0.5 && Math.abs(f.column.x - (f.viewW - f.column.r)) <= 1, 'centred, 1480px');
          }
          assert.ok(Math.abs(f.mapBox.w - f.column.w) <= 0.5, 'the map spans the column');
        });

        await row(`track page, ${at}: every row's label, "You are here" and what it waits on${phone ? ', and an open row\'s chips row under them,' : ''} start on one edge`, note => {
          const rows = [...v.track.rows, ...v.held.rows];
          const edges = rows.flatMap(r => (phone && !r.done && r.chipsAt !== null ? [...r.edges, r.chipsAt] : r.edges));
          if (phone) assert.ok(rows.filter(r => !r.done && r.chipsAt !== null).length > 3, 'setup: open rows with chips under their text');
          note(`edges ${[...new Set(edges.map(px))].join(', ')}`);
          assert.ok(edges.length > v.track.rows.length, 'setup: rows with more than a label');
          assert.ok(Math.max(...edges) - Math.min(...edges) <= 0.5, `edges from ${px(Math.min(...edges))} to ${px(Math.max(...edges))}`);
        });

        await row(`track page, ${at}: a done row is one line, its label and its date at the right end on that line; one that waited on a step shows that wait under its label, its link pressable${phone ? ', the date on the label\'s line' : ''}`, note => {
          const done = [...v.track.rows, ...v.held.rows].filter(r => r.done);
          const waited = done.filter(r => r.waitBox);
          const wrong = done.flatMap(r => {
            const out = [];
            const dateMid = r.dateBox && r.dateBox.y + r.dateBox.h / 2;
            const band = phone ? r.label : r.what;
            if (!r.dateBox || r.dateBox.x < r.what.r - 0.5 || dateMid < band.y || dateMid > band.b) out.push(`${r.id}: date ${r.dateBox ? `at ${px(r.dateBox.x)},${px(r.dateBox.y)}` : 'missing'}, not at the ${phone ? 'label line' : 'text'}'s right end`);
            if (!r.waitBox && r.what.h > r.lh + 0.5) out.push(`${r.id}: ${px(r.what.h)} tall`);
            if (r.waitBox && (r.label.h > r.lh + 0.5 || r.waitBox.y < r.label.b - 0.5 || !r.link || !r.linkHit)) out.push(`${r.id}: wait at ${px(r.waitBox.y)} under a label to ${px(r.label.b)}, link ${r.link ? (r.linkHit ? 'pressable' : 'covered') : 'missing'}`);
            return out;
          });
          note(`${done.length} done rows, ${waited.length} with a wait; text ${[...new Set(done.map(r => px(r.what.h)))].join(', ')} tall`);
          assert.equal(done.length, 13);
          assert.deepEqual(waited.map(r => r.id), ['step-h5'], 'the done row that waited on another work\'s step shows its wait');
          assert.deepEqual(wrong, []);
        });

        const [r3, r1, r2, back] = v.round;
        await row(`round's page, ${at}: the bar sits between the header and the round on rounds 3 and 1, opens the track page and reads the one line; it leaves the full-page round 2 and is back on round 3`, note => {
          note(`round 3: header to ${px(r3.head.bottom)}, bar ${px(r3.track.top)} to ${px(r3.track.bottom)}, round from ${px(r3.content.top)}`);
          assert.deepEqual([r3.round, r1.round, r2.round, back.round], ['3', '1', '2', '3']);
          for (const r of [r3, r1, back]) {
            assert.ok(r.track, `round ${r.round}: the bar shows`);
            assert.ok(r.head.bottom <= r.track.top + 0.5 && r.track.bottom <= r.content.top + 0.5, `round ${r.round}: between the header and the round`);
          }
          assert.deepEqual([r2.page, r2.track], [true, null], 'round 2 is drawn full page, with no bar');
          assert.deepEqual(r3.bar, ['a', `/track/${T.you}`]);
          assert.equal(r3.line, LINES[T.you]);
        });

        await row(`round's page, ${at}: the header and the pager dock measure as on the same board linked to no work, which draws no bar`, note => {
          const plain = v.plain;
          assert.deepEqual(plain.map(r => r.track), [null, null, null, null]);
          const wrong = [];
          v.round.forEach((r, i) => {
            for (const part of ['head', 'dock']) {
              const a = r[part], b = plain[i][part];
              if (!a || !b || Math.abs(a.w - b.w) > 0.5 || Math.abs(a.h - b.h) > 0.5) wrong.push(`round ${r.round} ${part}: ${a && `${px(a.w)}x${px(a.h)}`} with the bar, ${b && `${px(b.w)}x${px(b.h)}`} without`);
            }
          });
          note(`header ${px(r3.head.w)}x${px(r3.head.h)}, dock ${r3.dock && `${px(r3.dock.w)}x${px(r3.dock.h)}`}`);
          assert.deepEqual(wrong, []);
        });

        const step = phone ? PHONE_PITCH : PITCH;
        for (const [view, p] of [['the round\'s page', r3.pitch], ['the track page', v.track.pitch]]) {
          await row(`one pitch, ${view}, ${at}: stop i of the bar centred ${step}·i + 17px from its left, rows ${step}px apart and one cell tall`, note => {
            const got = pitchFaults(p, step);
            note(`${p.stops.length} stops, ${got.perRow} a row, ${got.rows} row(s)`);
            if (phone) assert.ok(got.rows > 1, 'setup: the bar wraps');
            assert.deepEqual(got.wrong, []);
          });
        }
        await row(`one pitch, Flow, ${at}: stop i of every line centred 56·i + 17px from its left, one row a cell tall`, note => {
          const wrong = v.flow.lines.flatMap(l => pitchFaults(l.pitch, PITCH).wrong.map(w => `${l.key}: ${w}`));
          note(`${v.flow.lines.length} lines, ${v.flow.lines.reduce((s, l) => s + l.pitch.stops.length, 0)} stops`);
          assert.deepEqual(wrong, []);
        });

        await row(`chips and tap areas, ${at}: every PR chip and holder chip 20px tall on every view; every linked stop a hit area of 44px or more${phone ? '; 10px above and below a PR chip is still the chip' : ''}`, note => {
          const all = [['the track page', v.track.chips], ['a trackless track page', v.trackless.chips], ['Flow', v.flow.chips], ['the round\'s page', r3.chips]]
            .flatMap(([view, list]) => list.map(c => ({ ...c, view })));
          const linked = [...v.track.linked, ...v.flow.linked];
          note(`${all.filter(c => c.pr).length} PR chips, ${all.filter(c => !c.pr).length} holder chips, ${linked.length} linked stops, smallest hit ${linked.length ? `${px(Math.min(...linked.map(s => s.w)))}x${px(Math.min(...linked.map(s => s.h)))}` : '-'}`);
          assert.ok(all.some(c => c.pr) && all.some(c => !c.pr) && linked.length > 0, 'setup: chips of both kinds and linked stops');
          assert.deepEqual(all.filter(c => Math.abs(c.h - 20) > 0.5).map(c => `${c.view}: ${c.name} ${px(c.h)}`), []);
          assert.deepEqual(linked.filter(s => s.w < 43.95 || s.h < 43.95 || !s.centre).map(s => `${s.name} ${px(s.w)}x${px(s.h)}${s.centre ? '' : ', its centre not its own'}`), []);
          if (phone) assert.deepEqual(all.filter(c => c.pr && !(c.above && c.below)).map(c => `${c.view}: ${c.name} above ${c.above}, below ${c.below}`), []);
        });
      }

      for (const width of [1440, 2560, 390]) {
        const cell = { width, theme: 'light' };
        const go = async (path, selector, what) => {
          const tab = await open(path, cell, 'location.pathname + location.hash');
          try {
            await press(tab, selector).catch(err => {
              if (!/Not attached to an active page/.test(err.message)) throw err;
            });
            const landed = await landedAt(tab, tab.measured);
            return { landed, what: what ? await readUntil(tab, what) : null };
          } finally {
            await tab.close();
          }
        };
        await row(`a press at ${width}px on a held step's wait opens the other work's track page at that step, on screen`, async note => {
          const got = await go(`/track/${T.held}`, 'li#step-search a.track-step-link', `(function () {
            var li = document.querySelector('li#step-ledger');
            if (!li || location.pathname !== '/track/${T.agent}') return null;
            var r = li.getBoundingClientRect();
            return r.top >= 0 && r.bottom <= innerHeight ? Math.round(r.top) : null;
          })()`);
          note(`to ${got.landed}, the step's row at ${got.what}px`);
          assert.equal(got.landed, `/track/${T.agent}#step-ledger`);
          assert.notEqual(got.what, null, 'the step\'s row is on screen');
        });
        await row(`a press at ${width}px on the round's bar opens the track page, and on Flow's trackless count Flow itself`, async note => {
          const bar = await go(`/b/${boards.tracked}`, '.round-track .track-current');
          const count = await go('/flow', '.flow-trackless a');
          note(`bar to ${bar.landed}, count to ${count.landed}`);
          assert.deepEqual([bar.landed, count.landed], [`/track/${T.you}`, '/']);
        });
        await row(`a press at ${width}px on a Flow line opens its board at the round it owes, on its "n of N" its track page, and on a row of Nobody on it that work's track page`, async note => {
          const gap = await go('/flow', `.flow-line[data-key="${T.you}"] .track-gap`);
          const count = await go('/flow', `.flow-line[data-key="${T.you}"] a.flow-sub`);
          const nobody = await go('/flow', `section.flow-list[data-list="nobody"] a.flow-item-link[href="/track/${T.hand}"]`);
          note(`line to ${gap.landed}, its count to ${count.landed}, Nobody on it to ${nobody.landed}`);
          assert.deepEqual([gap.landed, count.landed, nobody.landed], [`/b/${boards.tracked}#round:3`, `/track/${T.you}`, `/track/${T.hand}`]);
        });
      }

      for (const theme of THEMES) {
        const narrow = { width: 1000, theme };
        await row(`Flow at 1000px ${theme}: neither the page nor the map scrolls sideways; every line at most eleven columns, the 14-step line folding its later steps into "+3"; an agent's readings blue, a later step grey whoever holds it, yellow only for a step on the PM`, async note => {
          const m = await measure('/flow', narrow, FLOW_NARROW_EXPR);
          note(`page ${m.page.scrollW}px in ${m.page.clientW}px; map ${m.map.scrollW}px in ${m.map.clientW}px; columns ${m.lines.map(l => `${l.key} ${l.cols}`).join(', ')}`);
          assert.ok(m.page.scrollW <= m.page.clientW, 'the page scrolls sideways');
          assert.ok(m.map.scrollW <= m.map.clientW, 'the map scrolls sideways');
          assert.deepEqual(m.lines.filter(l => l.cols > 11).map(l => `${l.key}: ${l.cols}`), []);
          assert.deepEqual(m.lines.find(l => l.key === T.long).later, ['+3', 't12 t13 t14']);
          const { warning, accent, muted, hairline } = m.tokens;
          const want = { you: [warning, null], agent: [accent, accent], preparing: [accent, accent], queued: [accent, accent], idle: [muted, muted], nobody: [muted, muted], 'to-come': [hairline, muted] };
          assert.deepEqual(Object.fromEntries(Object.keys(want).map(k => [k, m.legend[k] && [m.legend[k].edge, want[k][1] === null ? null : m.legend[k].ink]])), want);
          assert.deepEqual(Object.entries(m.legend).filter(([k, c]) => k !== 'you' && (c.edge === warning || c.ink === warning)).map(([k]) => k), [], 'yellow on no other reading');
          note(`later stops: ${m.later.join('; ')}`);
          assert.ok(new Set(m.later.map(l => l.split(' ')[0])).size > 1, 'setup: later stops of more than one holder');
          assert.deepEqual(m.later.filter(l => !l.endsWith(` ${hairline} ${muted}`)), [], 'every later stop one grey edge and ink, whoever holds it');
        });

        await row(`Flow at 1000px ${theme}: Enter on a line's stack opens its done steps in place, its "+N" holding more and the map still not scrolling; a live repaint keeps them open with the focus on the stack; a click folds them again`, async note => {
          const tab = await open('/flow', narrow, '1');
          const line = `.flow-line[data-key="${T.long}"]`;
          const read = `(function () {
            var l = document.querySelector('${line}'), b = l.querySelector('button.track-done'), more = l.querySelector('.track-later'), map = document.querySelector('.flow-map');
            return { open: b.getAttribute('aria-expanded'), done: l.querySelectorAll('.track-stop.reads-done').length, later: more ? more.textContent : null, focus: document.activeElement === b,
              map: map.scrollWidth - map.clientWidth, page: document.documentElement.scrollWidth - document.documentElement.clientWidth };
          })()`;
          const when = (test, what) => tab.until(`(function () { var v = ${read}; return ${test} ? v : null; })()`, what);
          try {
            await tab.evalPage(`document.querySelector('${line} button.track-done').focus()`);
            await pressKey(tab, 'Enter');
            const opened = await when(`v.open === 'true'`, 'Enter opening the stack');
            note(`opened: ${opened.done} done stops, ${opened.later}, map over by ${opened.map}px`);
            assert.deepEqual([opened.done, opened.later, opened.focus, opened.map <= 0, opened.page <= 0], [2, '+5', true, true, true]);
            await post(`/api/mission/${T.long}/step/t3`, { state: 'done' });
            const repainted = await when('v.done === 3', 'the repaint after a step moved');
            assert.deepEqual([repainted.open, repainted.focus, repainted.map <= 0], ['true', true, true], 'still open, the focus on the stack');
            await post(`/api/mission/${T.long}/step/t3`, { state: 'now' });
            await when('v.done === 2', 'the repaint after the step moved back');
            await press(tab, `${line} button.track-done`);
            const folded = await when(`v.open === 'false'`, 'a click folding the stack');
            assert.deepEqual([folded.done, folded.later], [0, '+3']);
          } finally {
            await tab.close();
          }
        });
      }

      const live = { width: 1440, theme: 'light' };
      const moved = async (path, id, until, what) => {
        const tab = await open(path, live, '1');
        try {
          await tab.evalPage('window.__mark = 1');
          await post(`/api/mission/${T.agent}/step/${id}`, { state: 'done' });
          const seen = await tab.until(until, what);
          assert.equal(await tab.evalPage('window.__mark'), 1, `${what}: the page did not reload`);
          return seen;
        } finally {
          await tab.close();
        }
      };
      await row('Done, pressed beside a link in On you now, ticks that step with no reload: its row leaves and its line stops being yellow', async note => {
        const tab = await open('/flow', live, '1');
        try {
          await tab.evalPage('window.__mark = 1');
          await press(tab, `section.flow-list[data-list="you"] button.flow-done[data-done="${T.clock}"]`);
          const seen = await tab.until(`(function () {
            var l = document.querySelector('.flow-line[data-key="${T.clock}"]');
            return l && !l.classList.contains('flow-on-you') && !document.querySelector('button.flow-done[data-done="${T.clock}"]') ? l.className : null;
          })()`, 'the repaint after Done');
          note(`the line now "${seen}"`);
          assert.equal(seen, 'flow-line');
          assert.equal(await tab.evalPage('window.__mark'), 1, 'the page did not reload');
        } finally {
          await tab.close();
        }
      });
      await row('live: a step moved through the daemon\'s route redraws the track page and the Flow line, its arrows leaving with it into the stack, with no reload', async note => {
        await post(`/api/mission/${T.agent}/step/memory`, { state: 'done' });
        const onPage = await moved(`/track/${T.agent}`, 'access', `(function () {
          var done = document.querySelector('li#step-access.is-done'), now = document.querySelector('li#step-ledger.is-current');
          return done && now ? document.querySelector('.track-counts').textContent : null;
        })()`, 'the track page\'s repaint');
        note(`track page: "${onPage}"`);
        const onFlow = await moved('/flow', 'ledger', `(function () {
          var line = document.querySelector('.flow-line[data-key="${T.agent}"]'), arrow = document.querySelector('g.flow-arrow[data-from="${T.agent}/ledger"]');
          return line && !line.querySelector('.track-current') && !arrow ? line.querySelector('.flow-sub').textContent : null;
        })()`, 'the Flow line\'s repaint');
        note(`Flow: "${onFlow}", its arrows gone with the step into its stack`);
        assert.equal(onPage, '10 of 11 done');
        assert.equal(onFlow, '11 of 11 done · landing');
      });
    });
  } finally {
    await daemon.stop();
  }
}

await runMain(null, async () => {
  await main();
  await trackViews();
}, { failText: n => `${n} row(s) FAILED` });
console.log('\nall rows ok');
