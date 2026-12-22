// Real-browser check for the Missions view with cards on it: the top bar lands on the same
// pixels on `/` (cards in every column, Comment on offer) as on `/boards`; the columns
// lay out in one row across the bar's whole content width, at 1440 and 2560 wide, light
// and dark, with nothing scrolling sideways; every mission card at rest, a tab card's too,
// is as tall as its own text, in a list's density, its title and one line cut short with an
// ellipsis under one fold that shows them whole; the card's title is a real link whose box
// covers the card under its chips and controls, so a click anywhere else on it or Enter on
// the link opens its board, while in comment mode both open its note instead; its Stop
// shows only on its hover or focus, on a screen with no hover always, keeps clear of a tab
// card's key line, and takes the focus back after Keep or Escape; a retired mission with open
// work waits, tagged Retired in a hue of its own, and one with none shows nowhere; the Boards view is one
// grouped list at 1280, 1440 and 2560, a 38px line a board under "Waiting on you" and
// "Earlier", the whole line a link (test/check-pure.mjs owns the filter); and Stop, pressed
// with a real mouse, plain or with Ctrl, Shift or Alt held, asks once and then sends its
// order, its Stop and Keep on one line, while a Cmd double-press sends one order with no
// question; a waiting merge's card reads what it waits on, its brief's digest whole on its
// track page, and its Merge opens the brief scrolled to its merge question with the round left
// waiting; and on a 390px touch screen both views are one column with nothing scrolling
// sideways and every control at least 44px, the Stop question, a card's note and the settings
// panel too, under a top bar that scrolls away (ADR 124): the Missions, Flow and Boards switch
// page text, the mark and ⋯ floating in the top corners, ⋯ holding Comment, the theme control,
// the timer's switch and Settings, whose panel opens under ⋯ with the focus; at 1280 the bar
// is as before.
//
// Then the track views, on a store of their own (test/track-fixture.mjs), at 1440, 2560 and
// 390 in the light and the dark theme, a row a view and a cell: on Missions, Flow, the track
// page and a round's page nothing scrolls sideways, every stop, chip and one line is drawn
// inside the window, stops and chips clear 4.5:1 on their own computed background, and no two
// readings differ by colour alone; the card's folded bar stays in its card, dropping stops into
// its "+N", the current stop the largest, its one line "<n> of <N> · <label>, <reason>", its bar
// a link to the track page and its title to the board, a hand-started card parked with no
// Stop, its fold shown exactly where text is cut; the track page's head, rows, "You are here",
// dated done rows, a link to another work's step, a trackless work's fields, its labels on one
// edge, its open rows stacked and its done rows one line on a phone; the home bar on the same pixels on `/`, `/flow` and the track page; Flow's lines,
// lists of one item shape, arrows ending on their stops' tops and touching no other stop or
// caption, captions centred and at most five pitches, a shared wait's line from the first
// column, a long PR chip cut inside its card or row, labels over the arrows on the panel's
// background, a 1480px column from 1600px, the map scrolling in its own box on a phone; the round's bar between the header and the round,
// gone on a full-page round, the header and pager as without it; one pitch for every full bar
// (56px, 44px on the round's page and the track page at 560px and under, 34px rows); chips
// 20px tall with a 44px hit area; and a step moved through the daemon redrawing the card, the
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
// follow the Mac's Show scroll bars setting"). A live session is this process's own pid.

import assert from 'node:assert/strict';
import { existsSync } from 'node:fs';
import { sessionToken } from '../src/secret.mjs';
import { deadPid, runMain, skipFile, sleep } from './support.mjs';
import { LONG_REPO, seedTrackFixture, SHARED_WAIT, TRACK_KEYS } from './track-fixture.mjs';
import {
  assertPhone, CHROME, clickAt, FIXED_TOP_EXPR, getJson, guardRun, hitBox, measureTab, openPhone, openTab, phoneFaults, postJson, pressKey, row,
  startScratchDaemon, withChrome,
} from './browser-support.mjs';

if (!existsSync(CHROME)) skipFile('browser-check-missions', `browser-check-missions: no Chrome at ${CHROME} (set CLAUDE_BOARD_CHROME_BIN to override)`);

const WIDTHS = [1440, 2560];
const HEIGHT = 900;
const THEMES = ['light', 'dark'];
const BOARDS = 14; // enough rows that the boards list scrolls at HEIGHT
const COLUMNS = ['needs-you', 'working', 'waiting', 'parked', 'stalled', 'released'];
const NARROW = 1280; // the Boards view is measured here too, so it is checked at every width
const LINE = 38; // a board's line on the Boards view
const LONG = 'LONG_CARD'; // every field at the store's longest
const LONG_TAB = 'tab:tab-long'; // a tab card with its name and blocked reason at their longest (ADR 131)
// The lines each long field stops at, and the class that draws it: a card shows its title and
// one line, what it waits on, else what is next.
const CUTS = { title: ['b.mission-title', 2], 'one line': ['span.mission-line-text', 2] };
const TITLE_ONLY = 'TITLE_ONLY'; // a title and its key line, nothing else
const ASKING_TAB = 'tab:tab-asking'; // a tab card with a round waiting, so a link over its key line
const RETIRED = 'RETIRED_BATCH'; // retired with open work: under Waiting, tagged Retired (ADR 147)
const RETIRED_DONE = 'RETIRED_IMPORT'; // retired with none: on no column
const words = (n, seed) => Array.from({ length: n }, (_, i) => `${seed}${i}`).join(' ');
const longText = (max, seed) => words(200, seed).slice(0, max);
const LONG_BOARD = longText(400, 'boardtitle'); // a board title far wider than its line
// A waiting merge's summary: the landing brief's digest, at the store's longest.
const DIGEST = ('Adds the vendor column to the Models page and its dashboard. Criteria 1 to 6 met; proof: the service and admin '
  + 'checks green on both heads, the dashboard read live at 1440 and 1920. The merge asks you to merge service #1874 and then admin #312, '
  + 'with no release steps.').slice(0, 280);

guardRun('browser-check-missions', { deadlineMs: 540000 });

const px = n => `${Math.round(n * 100) / 100}px`;

const MEASURE_EXPR = `(function () {
  function rect(el) {
    if (!el) return null;
    var r = el.getBoundingClientRect();
    return { left: r.left, top: r.top, width: r.width, height: r.height };
  }
  function box(sel) { return rect(document.querySelector(sel)); }
  var bar = document.querySelector('header.board-head');
  var cs = bar ? getComputedStyle(bar) : null;
  var parts = {
    bar: box('header.board-head'),
    mark: box('header.board-head a.back-to-index'),
    title: box('header.board-head h1'),
    'timer': box('header.board-head div#pomodoro-widget'),
    'Comment': box('header.board-head button#comment-mode-toggle'),
    'theme': box('header.board-head button#theme-toggle'),
    'waiting count': box('header.board-head span#waiting-count'),
  };
  [].slice.call(document.querySelectorAll('a.view-tab')).forEach(function (t) {
    parts['tab ' + t.textContent.replace(/\\d+ waiting$/, '').trim()] = rect(t);
  });
  var cols = {};
  [].slice.call(document.querySelectorAll('section.mission-col')).forEach(function (c) {
    cols[c.getAttribute('data-col')] = Object.assign(rect(c), { cards: c.querySelectorAll('article.mission-card').length });
  });
  var cards = [].slice.call(document.querySelectorAll('article.mission-card')).map(function (c) {
    var list = [].slice.call(c.parentNode.children);
    var fold = c.querySelector('details.mission-more');
    var s = getComputedStyle(c);
    var r = c.getBoundingClientRect();
    // The last child the card lays out, and how far its bottom sits above the card's padding edge.
    var flow = [].slice.call(c.children).filter(function (k) {
      var ks = getComputedStyle(k);
      return ks.position !== 'absolute' && ks.display !== 'none';
    });
    var last = flow[flow.length - 1];
    var title = c.querySelector('b.mission-title');
    var ident = c.querySelector('span.mission-key');
    var stop = c.querySelector('button.mission-stop');
    var link = c.querySelector('a.mission-link');
    // What a press lands on at the card's corners, inside its border.
    var corners = link ? [[r.left + 3, r.top + 3], [r.right - 3, r.bottom - 3], [r.left + 3, r.bottom - 3]].map(function (p) {
      var hit = document.elementFromPoint(p[0], p[1]);
      return hit && hit.closest('a.mission-link') === link;
    }) : null;
    return Object.assign(rect(c), { key: c.getAttribute('data-mission-key'), index: list.indexOf(c),
      col: c.closest('section.mission-col').getAttribute('data-col'),
      fold: fold ? getComputedStyle(fold).display : null,
      footGap: r.bottom - parseFloat(s.borderBottomWidth) - parseFloat(s.paddingBottom) - last.getBoundingClientRect().bottom,
      pad: s.paddingTop + ' ' + s.paddingRight + ' ' + s.paddingBottom + ' ' + s.paddingLeft,
      radius: s.borderRadius, shadow: s.boxShadow,
      title: title ? getComputedStyle(title).fontSize + ' ' + getComputedStyle(title).fontWeight : null,
      ident: ident ? getComputedStyle(ident).fontSize : null,
      stop: stop ? getComputedStyle(stop).visibility : null,
      link: link ? link.getAttribute('href') : null, corners: corners,
      keyClear: stop && ident && !c.querySelector('.mission-age') ? stop.getBoundingClientRect().left - ident.getBoundingClientRect().right : null,
      openButtons: [].slice.call(c.querySelectorAll('a, button')).filter(function (b) { return /Open (board|round)/.test(b.textContent); }).length });
  });
  var tags = [].slice.call(document.querySelectorAll('article.mission-card:not(.tab-card) span.mission-tag')).map(function (t) {
    var ts = getComputedStyle(t);
    return { key: t.closest('article.mission-card').getAttribute('data-mission-key'), text: t.textContent,
      col: t.closest('section.mission-col').getAttribute('data-col'), height: t.getBoundingClientRect().height,
      color: ts.color, border: ts.borderTopColor };
  });
  var merge = document.querySelector('article.mission-card[data-mission-key="MODEL_MAP"]');
  var mergeLine = merge && merge.querySelector('a.mission-line');
  var long = document.querySelector('article.mission-card[data-mission-key=${JSON.stringify(LONG)}]');
  var longTab = document.querySelector('article.mission-card[data-mission-key=${JSON.stringify(LONG_TAB)}]');
  var tabCuts = {};
  [['title', 'b.mission-title'], ['reason', 'p.mission-summary']].forEach(function (e) {
    var el = longTab && longTab.querySelector(e[1]);
    if (!el) return;
    var s = getComputedStyle(el);
    tabCuts[e[0]] = { clamp: s.webkitLineClamp, lineHeight: parseFloat(s.lineHeight), client: el.clientHeight, scroll: el.scrollHeight };
  });
  var cuts = {};
  ${JSON.stringify(Object.entries(CUTS))}.forEach(function (e) {
    var el = long && long.querySelector(e[1][0]);
    if (!el) return;
    var s = getComputedStyle(el);
    cuts[e[0]] = { clamp: s.webkitLineClamp, lineHeight: parseFloat(s.lineHeight), client: el.clientHeight, scroll: el.scrollHeight };
  });
  return {
    parts: parts,
    content: bar ? { left: bar.getBoundingClientRect().left + parseFloat(cs.paddingLeft), width: bar.clientWidth - parseFloat(cs.paddingLeft) - parseFloat(cs.paddingRight) } : null,
    cols: cols,
    cards: cards,
    tags: tags,
    cuts: cuts,
    merge: merge ? { line: mergeLine && mergeLine.textContent, summaries: merge.querySelectorAll('p.mission-summary').length,
      text: merge.textContent } : null,
    longFolds: long ? long.querySelectorAll('details.mission-more').length : 0,
    tabCuts: tabCuts,
    longTabFolds: longTab ? longTab.querySelectorAll('details.mission-more').length : 0,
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
    commentOn: !!document.querySelector('button#comment-mode-toggle:not([disabled])'),
    background: getComputedStyle(document.body).backgroundColor,
    docW: document.documentElement.clientWidth,
    scrollW: document.documentElement.scrollWidth,
  };
})()`;

/** A track page's Summary: its text and whether any of it is cut. */
const DIGEST_EXPR = `(function () {
  var dd = document.querySelector('section#track-page .track-fact[data-fact="summary"] dd');
  return { digest: dd ? { text: dd.textContent, client: dd.clientHeight, scroll: dd.scrollHeight } : null };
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

/** The path and fragment the tab's top frame has gone to once it leaves `from` (the Missions
 * page, `/`, unless named), or `from` when it has not left within five seconds. A read that
 * lands mid-swap ("Not attached to an active page") is read again. */
async function landedAt(tab, from = '/') {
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

/** The stop orders `key`'s card has sent from this tab, once every request the press
 * started, and the repaint after it, has landed (openTab's `quiet`). */
async function ordersSent(tab, key) {
  await tab.quiet();
  return tab.evalPage(`window.__cbNet.requests.filter(function (r) { return r === 'POST /api/mission/${key}/order'; }).length`);
}

/** A home view's top: its bar, the Missions, Flow and Boards switch, the corner buttons, whether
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
 * the settings panel's box, where the focus is, the theme and comment mode. */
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
    commenting: document.body.classList.contains('comment-mode'),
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
    const live = async (key, fields) => {
      await post(`/api/mission/${key}`, { phase: 'direct', state: 'working', ...fields });
      await post(`/api/mission/${key}/session`, { pid: process.pid, id: `sess-${key}` });
    };
    await live('INVOICE_REMINDERS', { title: 'Invoice reminder emails', phase: 'grill', summary: 'Grill closed, spec ready' });
    await post('/api/board', { title: 'Invoice reminders: grill', mission: 'INVOICE_REMINDERS', wait: true, blocks: [
      { kind: 'question', prompt: 'Fire /direct on the spec?', widget: 'single', action: 'fire', options: [{ label: 'Fire' }, { label: 'Not yet' }] },
    ] });
    await live('MODEL_MAP', { title: 'Model vendors dashboard', phase: 'landing', summary: DIGEST, waitingOn: 'your merge yes', prs: [
      { repo: 'service', number: 1874, url: 'https://github.com/o/service/pull/1874', state: 'green' },
      { repo: 'admin', number: 312, url: 'https://github.com/o/admin/pull/312', state: 'green' },
    ] });
    // The landing brief: a first round, then the round whose merge question sits under
    // cards taller than the screen, so landing at the question is a scroll away from the top.
    const brief = await post('/api/board', { title: 'Model vendors: merge', mission: 'MODEL_MAP', blocks: [{ kind: 'markdown', text: 'Build notes' }] });
    await post('/api/board', { boardId: brief.boardId, blocks: [
      ...[1, 2, 3].map(n => ({ kind: 'markdown', text: `## Criterion ${n}\n\n${words(400, `proof${n}-`)}` })),
      { kind: 'question', prompt: 'Merge both PRs?', widget: 'single', action: 'merge', options: [{ label: 'Merge' }, { label: 'Hold' }] },
    ] });
    // A board after the merge round: the card still opens the round waiting on the PM.
    await post('/api/board', { title: 'Model vendors: notes', mission: 'MODEL_MAP', blocks: [{ kind: 'markdown', text: 'Notes' }] });
    await live('FILETYPE_FOLLOWUP', { title: 'File types, part 2', summary: 'Wave 2 of 3, 4 owners', next: 'wave 3',
      prs: [{ repo: 'service', number: 1866, url: 'https://github.com/o/service/pull/1866', state: 'draft' },
        { repo: 'admin', number: 77, url: 'admin#77', state: 'draft' }] });
    await post('/api/board', { title: 'File types: wave 2', mission: 'FILETYPE_FOLLOWUP', blocks: [{ kind: 'markdown', text: 'Wave 2' }] });
    await live(TITLE_ONLY, { title: 'Release notes' });
    await live('ANNOUNCEMENTS', { title: 'In-app announcements', summary: 'Wave 1 of 2, 3 owners' });
    await live('BANK_EXPORT', { title: 'Bank export', summary: 'Wave 1 of 1, 1 owner' });
    await post('/api/board', { title: 'Bank export: plan', mission: 'BANK_EXPORT', blocks: [{ kind: 'markdown', text: 'Plan' }] });
    await post('/api/mission/SCHEDULED', { title: 'Scheduled steps', phase: 'landing', state: 'waiting', waitingOn: 'checks on service #1880' });
    await post('/api/mission/PAGE_READ_ROLLOUT', { title: 'Page reading rollout', phase: 'direct', state: 'queued', next: 'starts when a slot frees' });
    await post('/api/mission/SMALL_FIXES', { title: 'Security small fixes', phase: 'direct', state: 'working', summary: 'Silent since its last step' });
    await post('/api/mission/SMALL_FIXES/session', { pid: await deadPid() });
    await post('/api/mission/ROLES_PERMISSIONS', { title: 'Roles and permissions', phase: 'direct', state: 'working' });
    await post('/api/mission/ROLES_PERMISSIONS/session', { pid: await deadPid() });
    await post('/api/mission/ROLES_PERMISSIONS', { state: 'parked', waitingOn: 'PostgreSQL lands', next: 'start ROLES_PERMISSIONS' });
    await post(`/api/mission/${LONG}`, { title: longText(200, 'title'), phase: 'direct', state: 'waiting',
      summary: longText(280, 'summary'), waitingOn: longText(280, 'waiting'), next: longText(280, 'next') });
    await post('/api/mission/ESTATE_GOLDENS', { title: 'Estate case goldens', phase: 'landing', state: 'released', summary: 'Released, nothing left',
      prs: [{ repo: 'service', number: 1862, url: 'https://github.com/o/service/pull/1862', state: 'merged' }] });
    // A board for the released mission, so a card with no Stop still opens one.
    await post('/api/board', { title: 'Estate goldens: notes', mission: 'ESTATE_GOLDENS', blocks: [{ kind: 'markdown', text: 'Notes' }] });
    // Retired (ADR 147), each with a round still asking and its session gone: one with a PR
    // open and a release step waiting, under Waiting tagged Retired; one with neither, on no column.
    for (const [key, next] of [[RETIRED, 'release: reinstall the board on both Macs'], [RETIRED_DONE, 'nothing']]) {
      await post(`/api/mission/${key}`, { title: key === RETIRED ? 'Board batch' : 'Old import', phase: 'landing', state: 'working', next,
        waitingOn: 'round 3', retiredAt: '2026-11-03T15:45:01Z', prs: [{ repo: 'claude-board', number: 12, url: 'https://github.com/o/claude-board/pull/12' }] });
      await post(`/api/mission/${key}/session`, { pid: await deadPid() });
      await post(`/api/mission/${key}/facts`, { prs: [{ repo: 'claude-board', number: 12, state: key === RETIRED ? 'open' : 'merged', head: 'abc1234' }] });
      await post('/api/board', { title: `${key}: round 3`, mission: key, blocks: [
        { kind: 'question', prompt: 'Import the old cases?', widget: 'single', options: [{ label: 'Yes' }, { label: 'No' }] },
      ] });
    }

    const tabSession = (id, fields) => ({ id, pid: null, procStart: null, kind: 'interactive', jobId: null, cwd: '/Users/pm/work/tab-repo',
      login: '/Users/pm/.claude-a', name: null, status: 'busy', reason: null, ...fields });
    await post('/api/sessions', { intervalMs: 600000, sessions: [
      tabSession('tab-long', { kind: 'bg', jobId: 'job-long', name: longText(200, 'tabname'), status: 'blocked', reason: longText(300, 'reason'),
        cwd: `/Users/pm/work/${'a-folder-name-wider-than-its-line-'.repeat(4)}` }),
      tabSession('tab-short', { pid: 61002, procStart: '2026-10-29T11:10:15Z', name: '/grill' }),
      tabSession(ASKING_TAB.slice(4), { pid: 61003, procStart: '2026-10-29T11:12:00Z', name: '/review', login: '/Users/pm/.claude-b', cwd: '/Users/pm/work/asking-repo' }),
    ] });
    // A round asked from that tab, so its card links to it.
    const asked = await post('/api/board', { title: 'Asked from a tab', session: { pid: 61003, procStart: '2026-10-29T11:12:00Z' }, blocks: [
      { kind: 'question', prompt: 'Which way?', widget: 'single', options: [{ label: 'This way' }, { label: 'That way' }] },
    ] });

    const counts = Object.fromEntries(COLUMNS.map(c => [c, 0]));
    const overview = await getJson(`${origin}/api/missions`, daemon.secret);
    for (const m of overview.missions) counts[m.view === 'queued' ? 'waiting' : m.view] += 1;
    for (const t of overview.tabs) counts[t.state] += 1;
    assert.deepEqual(overview.tabs.map(t => `${t.id} ${t.state}`).sort(), ['tab-asking needs-you', 'tab-long needs-you', 'tab-short working'], 'setup: every tab listed');
    const byKey = Object.fromEntries(overview.missions.map(m => [m.key, m]));
    // Where a click on a card lands: the round waiting on the PM, else the latest board.
    const target = {
      MODEL_MAP: `/b/${byKey.MODEL_MAP.waiting.board}#round:${byKey.MODEL_MAP.waiting.round}`,
      FILETYPE_FOLLOWUP: `/b/${byKey.FILETYPE_FOLLOWUP.boards.at(-1).id}`,
      [ASKING_TAB]: `/b/${asked.boardId}`,
    };
    assert.deepEqual([byKey.MODEL_MAP.waiting.board, byKey.MODEL_MAP.waiting.round], [byKey.MODEL_MAP.actions[0].board, 2], 'setup: MODEL_MAP waits on its merge round, round 2');
    assert.notEqual(byKey.MODEL_MAP.waiting.board, byKey.MODEL_MAP.boards.at(-1).id, 'setup: MODEL_MAP posted a board after its merge round');
    // The cards Stop is offered on: a live session with no stop on its way, and every tab.
    const stoppable = [...overview.missions.filter(m => m.live).map(m => m.key), ...overview.tabs.map(t => `tab:${t.id}`)].sort();

    for (const [mode, classicScrollbars] of [['classic scrollbars', true], ['default scrollbars', false]]) {
      await withChrome({ tag: 'cb-missions', classicScrollbars }, async ({ send, onEvent }) => {
        const cookie = sessionToken(daemon.secret);
        const at = {};
        const narrow = {};
        for (const width of WIDTHS) {
          for (const theme of THEMES) {
            at[`${width} ${theme}`] = {
              missions: await measureTab(send, onEvent, `${origin}/`, cookie, tabAt(width, theme)),
              boards: await measureTab(send, onEvent, `${origin}/boards`, cookie, tabAt(width, theme)),
              track: await measureTab(send, onEvent, `${origin}/track/MODEL_MAP`, cookie, { width, height: HEIGHT, theme, expr: DIGEST_EXPR }),
            };
          }
        }
        for (const theme of THEMES) narrow[theme] = await measureTab(send, onEvent, `${origin}/boards`, cookie, tabAt(NARROW, theme));

        for (const width of WIDTHS) {
          await row(`${mode}, setup at ${width}px: light and dark differ, every column holds its cards, Comment is on offer`, note => {
            const light = at[`${width} light`];
            const dark = at[`${width} dark`];
            note(`background light ${light.missions.background}, dark ${dark.missions.background}`);
            assert.notEqual(light.missions.background, dark.missions.background);
            for (const m of [light, dark]) {
              assert.deepEqual(Object.keys(m.missions.cols), COLUMNS, 'the six columns, in state order, and no other');
              assert.deepEqual(Object.fromEntries(COLUMNS.map(c => [c, m.missions.cols[c]?.cards])), counts);
              assert.equal(m.missions.commentOn, true);
            }
          });
        }

        for (const [key, m] of Object.entries(at)) {
          await row(`${mode}, at ${key}: every box in the top bar is the same on Missions with cards and on Boards`, note => {
            const wrong = [];
            for (const [name, b] of Object.entries(m.missions.parts)) {
              assert.ok(b && b.width > 0, `setup: ${name} found on Missions`);
              const o = m.boards.parts[name];
              const line = `${name}: ${px(b.left)},${px(b.top)} ${px(b.width)}x${px(b.height)}`;
              note(line);
              if (!o || ['left', 'top', 'width', 'height'].some(k => Math.abs(o[k] - b[k]) > 0.01)) {
                wrong.push(`${line} on Missions, ${o ? `${px(o.left)},${px(o.top)} ${px(o.width)}x${px(o.height)}` : 'missing'} on Boards`);
              }
            }
            assert.deepEqual(Object.keys(m.boards.parts).sort(), Object.keys(m.missions.parts).sort());
            assert.deepEqual(wrong, []);
          });

          await row(`${mode}, at ${key}: the six columns sit in one row across the bar's content width`, note => {
            const { content, cols } = m.missions;
            const boxes = COLUMNS.map(c => cols[c]);
            note(`bar content ${px(content.left)} + ${px(content.width)}; columns ${boxes.map(b => `${px(b.left)}+${px(b.width)}`).join(', ')}`);
            for (const b of boxes) {
              assert.ok(Math.abs(b.top - boxes[0].top) <= 0.5, 'one row');
              assert.ok(Math.abs(b.width - boxes[0].width) <= 0.5, 'equal widths');
              assert.ok(b.width >= 200, 'at least 200px each');
            }
            for (let i = 1; i < boxes.length; i++) assert.ok(boxes[i].left > boxes[i - 1].left + boxes[i - 1].width, 'in state order, apart');
            assert.ok(Math.abs(boxes[0].left - content.left) <= 0.5, 'the first starts where the bar\'s content does');
            const last = boxes[boxes.length - 1];
            assert.ok(Math.abs(last.left + last.width - (content.left + content.width)) <= 0.5, 'the last ends where it does');
          });
        }

        for (const [key, m] of Object.entries(at)) {
          await row(`${mode}, at ${key}: every mission card and tab card is as tall as its own text, 6px apart in its column`, note => {
            const { cards } = m.missions;
            const long = cards.find(c => c.key === LONG);
            const short = cards.find(c => c.key === TITLE_ONLY);
            assert.ok(long && short, 'setup: the long and the title-only cards are on the page');
            note(`title-only ${px(short.height)}, long ${px(long.height)}; foot gaps ${[...new Set(cards.map(c => px(c.footGap)))].join(', ')}`);
            assert.ok(short.height < long.height, 'a title-only card is shorter than one with every field');
            assert.deepEqual(cards.filter(c => Math.abs(c.footGap) > 1).map(c => `${c.key} ${px(c.footGap)}`), [],
              'no card has room between its last line and its foot');
            const apart = [];
            for (const col of COLUMNS) {
              const list = cards.filter(c => c.col === col).sort((a, b) => a.index - b.index);
              for (let i = 1; i < list.length; i++) apart.push(`${list[i].key} ${px(list[i].top - list[i - 1].top - list[i - 1].height)}`);
            }
            note(`apart: ${apart.join(', ')}`);
            assert.ok(apart.length > 0, 'setup: a column holds two cards');
            assert.deepEqual(apart.filter(a => a.split(' ')[1] !== '6px'), []);
          });

          await row(`${mode}, at ${key}: every card is padded 10 by 12 with 8px corners and no shadow, its title 13px medium, its key line 12px, no Open board button`, note => {
            const { cards } = m.missions;
            note(`${cards[0].pad}, ${cards[0].radius}, ${cards[0].shadow}, title ${cards[0].title}, key line ${cards[0].ident}`);
            const wrong = cards.filter(c => c.pad !== '10px 12px 10px 12px' || c.radius !== '8px' || c.shadow !== 'none'
              || c.title !== '13px 500' || (c.ident !== null && c.ident !== '12px') || c.openButtons !== 0);
            assert.deepEqual(wrong.map(c => `${c.key}: ${c.pad}, ${c.radius}, ${c.shadow}, ${c.title}, ${c.ident}, ${c.openButtons} open buttons`), []);
          });

          await row(`${mode}, at ${key}: Stop is offered only where a session can be stopped, and hidden at rest`, note => {
            const { cards } = m.missions;
            const offered = cards.filter(c => c.stop !== null);
            note(`Stop on ${offered.length} of ${cards.length} cards: ${[...new Set(offered.map(c => c.stop))].join(', ')}`);
            assert.deepEqual(offered.map(c => c.key).sort(), stoppable);
            assert.deepEqual(offered.filter(c => c.stop !== 'hidden').map(c => c.key), []);
          });

          await row(`${mode}, at ${key}: a card with a board has a real link to it, and a press at the card's corners lands on that link`, note => {
            const { cards } = m.missions;
            note(`MODEL_MAP links ${cards.find(c => c.key === 'MODEL_MAP').link}, FILETYPE_FOLLOWUP ${cards.find(c => c.key === 'FILETYPE_FOLLOWUP').link}`);
            assert.equal(cards.find(c => c.key === 'MODEL_MAP').link, target.MODEL_MAP);
            assert.equal(cards.find(c => c.key === 'FILETYPE_FOLLOWUP').link, target.FILETYPE_FOLLOWUP);
            const linked = cards.filter(c => c.link);
            assert.ok(linked.length >= 4, 'setup: several cards open a board');
            assert.deepEqual(linked.filter(c => c.corners.some(hit => !hit)).map(c => `${c.key} ${c.corners}`), []);
          });

          await row(`${mode}, at ${key}: a retired mission with open work sits under Waiting, its Retired tag a chip as tall as Queued's in a hue of its own; one with none is on no column`, note => {
            const { tags, cards } = m.missions;
            const retired = tags.find(t => t.key === RETIRED);
            const queued = tags.find(t => t.key === 'PAGE_READ_ROLLOUT');
            note(`Retired ${retired && `${retired.col}, ${px(retired.height)}, ${retired.color} on ${retired.border}`}; Queued ${queued && `${px(queued.height)}, ${queued.color} on ${queued.border}`}`);
            assert.deepEqual([retired.text, retired.col, queued.text], ['Retired', 'waiting', 'Queued']);
            assert.equal(retired.height, queued.height);
            assert.notEqual(retired.color, queued.color);
            assert.notEqual(retired.border, queued.border);
            assert.equal(cards.find(c => c.key === RETIRED_DONE), undefined);
          });

          await row(`${mode}, at ${key}: a tab card's Stop keeps clear of its key line's text`, note => {
            const clear = m.missions.cards.filter(c => c.keyClear !== null);
            note(clear.map(c => `${c.key} ${px(c.keyClear)}`).join(', '));
            assert.ok(clear.some(c => c.key === LONG_TAB), 'setup: the long tab card has a key line and Stop');
            assert.deepEqual(clear.filter(c => c.keyClear < 0).map(c => `${c.key} ${px(c.keyClear)}`), []);
          });

          await row(`${mode}, at ${key}: the long card cuts its title and its one line at two lines, with an ellipsis, under one fold`, note => {
            const { cuts, longFolds, cards } = m.missions;
            for (const [field, [, lines]] of Object.entries(CUTS)) {
              const c = cuts[field];
              assert.ok(c, `setup: the long card shows its ${field}`);
              note(`${field}: ${px(c.client)} shown of ${px(c.scroll)}, line-clamp ${c.clamp}`);
              assert.equal(String(c.clamp), String(lines), `${field} is clamped, which draws the ellipsis`);
              assert.ok(Math.abs(c.client - lines * c.lineHeight) <= 1, `${field} shows ${lines} line(s)`);
              assert.ok(c.scroll > c.client + 1, `${field} has more than it shows`);
            }
            assert.equal(longFolds, 1, 'one fold on the card');
            assert.equal(cards.find(c => c.key === LONG).fold, 'block', 'the fold shows while text is cut');
            const short = cards.find(c => c.key === 'SCHEDULED');
            assert.equal(short.fold, 'none', 'a card whose title and one line fit shows no fold, and keeps no room for it');
            assert.equal(cards.find(c => c.key === 'BANK_EXPORT').fold, null, 'a card with a short title and nothing for its line but Open the track has none');
          });

          await row(`${mode}, at ${key}: a waiting merge's card shows its one line, what it waits on, and none of the brief's digest, with no fold; its track page holds the digest whole as its Summary`, note => {
            const { merge, cards } = m.missions;
            const { digest } = m.track;
            assert.ok(merge, 'setup: the merge card is on the page');
            assert.ok(digest, 'setup: the track page shows its Summary');
            note(`card line "${merge.line}"; track page Summary ${px(digest.client)} shown of ${px(digest.scroll)}`);
            assert.equal(merge.line, 'your merge yes');
            assert.equal(merge.summaries, 0);
            assert.equal(merge.text.includes(DIGEST.slice(0, 60)), false, 'the digest is off the card');
            assert.equal(cards.find(c => c.key === 'MODEL_MAP').fold, 'none', 'nothing cut, so no fold');
            assert.equal(digest.text, DIGEST);
            assert.ok(digest.scroll <= digest.client + 1, 'nothing of it is cut');
          });

          await row(`${mode}, at ${key}: the long tab card cuts its name and blocked reason at two lines, with an ellipsis, under one fold`, note => {
            const { tabCuts, longTabFolds, cards } = m.missions;
            for (const field of ['title', 'reason']) {
              const c = tabCuts[field];
              assert.ok(c, `setup: the long tab card shows its ${field}`);
              note(`${field}: ${px(c.client)} shown of ${px(c.scroll)}, line-clamp ${c.clamp}`);
              assert.equal(String(c.clamp), '2', `${field} is clamped, which draws the ellipsis`);
              assert.ok(Math.abs(c.client - 2 * c.lineHeight) <= 1, `${field} shows 2 lines`);
              assert.ok(c.scroll > c.client + 1, `${field} has more than it shows`);
            }
            assert.equal(longTabFolds, 1, 'one fold on the tab card');
            assert.equal(cards.find(c => c.key === LONG_TAB).fold, 'block', 'the fold shows while text is cut');
            assert.equal(cards.find(c => c.key === 'tab:tab-short').fold, null, 'a short tab card has no fold');
          });
        }

        const boardsAt = [
          ...Object.entries(at).map(([key, m]) => [key, m.boards]),
          ...Object.entries(narrow).map(([theme, m]) => [`${NARROW} ${theme}`, m]),
        ];
        for (const [key, m] of boardsAt) {
          await row(`${mode}, at ${key}: the Boards view is one list in one panel under the filter, a ${LINE}px line a board, Waiting on you over Earlier, each header with its count`, note => {
            const { content, boardList: b } = m;
            assert.ok(b, 'setup: the Boards view has its list');
            assert.equal(b.panels, 1, 'one panel');
            note(`list ${px(b.list.left)} + ${px(b.list.width)} at ${px(b.list.top)}; filter ends at ${px(b.form.top + b.form.height)}; content ${px(content.left)} + ${px(content.width)}`);
            assert.ok(b.form.top + b.form.height <= b.list.top, 'the filter sits above the list');
            assert.ok(Math.abs(b.list.left - content.left) <= 0.5 && Math.abs(b.list.width - content.width) <= 0.5, 'the list runs the bar\'s content width');
            note(b.groups.map(g => `${g.label} ${g.count}: ${g.lines.length} lines`).join('; '));
            assert.deepEqual(b.groups.map(g => [g.key, g.label]), [['waiting', 'Waiting on you'], ['earlier', 'Earlier']]);
            const lines = b.groups.flatMap(g => g.lines);
            assert.ok(lines.length >= BOARDS + 2, 'setup: every board is on the view');
            for (const g of b.groups) {
              assert.equal(g.count, g.lines.length, `${g.label} counts its own lines`);
              assert.ok(g.lines.every(l => l.live === (g.key === 'waiting' ? 'true' : 'false')), `${g.label} holds exactly the boards ${g.key === 'waiting' ? 'with' : 'without'} a round waiting`);
              assert.ok(g.head.top + g.head.height <= g.lines[0].top + 0.5, `${g.label}'s header sits above its boards`);
            }
            const lastWaiting = b.groups[0].lines[b.groups[0].lines.length - 1];
            assert.ok(lastWaiting.top + lastWaiting.height <= b.groups[1].head.top + 0.5, 'Earlier starts under the last waiting board');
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

        await row(`${mode}: no view scrolls sideways`, note => {
          const wrong = [];
          for (const [key, m] of Object.entries(at)) {
            for (const view of ['missions', 'boards']) {
              if (m[view].scrollW > m[view].docW) wrong.push(`${key} ${view}: ${m[view].scrollW}px in ${m[view].docW}px`);
            }
          }
          for (const [theme, m] of Object.entries(narrow)) {
            if (m.scrollW > m.docW) wrong.push(`${NARROW} ${theme} boards: ${m.scrollW}px in ${m.docW}px`);
          }
          note(`${Object.keys(at).length * 2 + Object.keys(narrow).length} pages`);
          assert.deepEqual(wrong, []);
        });
      });
    }

    await withChrome({ tag: 'cb-missions-stop' }, async ({ send, onEvent }) => {
      const cookie = sessionToken(daemon.secret);
      await row('Stop, double-pressed with Cmd held, sends one stop order with no question, says so on the card, and opens no board', async note => {
        const tab = await openTab(send, onEvent, `${origin}/`, cookie, tabAt(1440, 'light'));
        try {
          const card = 'article.mission-card[data-mission-key="BANK_EXPORT"]';
          assert.ok(await tab.evalPage(`!!document.querySelector('${card} a.mission-link')`), 'setup: the card opens a board');
          await tab.evalPage(`window.__opened = []; window.open = function (u) { window.__opened.push(u); return null; }`);
          await press(tab, `${card} button.mission-stop`, 4, 2);
          const said = await tab.until(`(document.querySelector('${card} p.mission-order') || {}).textContent`, 'the order line');
          note(said);
          assert.equal(said, 'Stop asked: waiting for the Master Chief to relay it');
          assert.equal(await ordersSent(tab, 'BANK_EXPORT'), 1, 'one order left the tab for the two presses');
          assert.equal(await tab.evalPage(`!!document.querySelector('${card} div.mission-confirm')`), false, 'no question');
          assert.deepEqual(await tab.evalPage('window.__opened'), [], 'the second press opens no board');
          const orders = (await getJson(`${origin}/api/mission/BANK_EXPORT`, daemon.secret)).orders;
          note(`orders: ${orders.map(o => o.kind).join(', ')}`);
          assert.deepEqual(orders.map(o => o.kind), ['stop']);
        } finally {
          await tab.close();
        }
      });

      await row('Stop, pressed plain or with Ctrl, Shift or Alt held, only asks, and Keep shuts the question', async note => {
        const tab = await openTab(send, onEvent, `${origin}/`, cookie, tabAt(1440, 'light'));
        try {
          const card = 'article.mission-card[data-mission-key="ANNOUNCEMENTS"]';
          for (const [held, modifiers] of [['plain', 0], ['Ctrl', 2], ['Shift', 8], ['Alt', 1]]) {
            await press(tab, `${card} button.mission-stop`, modifiers);
            await tab.until(`!!document.querySelector('${card} div.mission-confirm')`, `the Stop question on a ${held} press`);
            assert.equal(await ordersSent(tab, 'ANNOUNCEMENTS'), 0, `${held}: no order left the tab`);
            assert.deepEqual((await getJson(`${origin}/api/mission/ANNOUNCEMENTS`, daemon.secret)).orders, [], `${held}: nothing is posted`);
            await press(tab, `${card} button.mission-stop-cancel`);
            await tab.until(`!document.querySelector('${card} div.mission-confirm')`, `Keep after a ${held} press`);
            note(`${held}: asked, nothing posted`);
          }
        } finally {
          await tab.close();
        }
      });

      for (const width of WIDTHS) {
        for (const theme of THEMES) {
          await row(`Stop and Keep sit side by side on one line, at ${width}px ${theme}`, async note => {
            const tab = await openTab(send, onEvent, `${origin}/`, cookie, tabAt(width, theme));
            try {
              const card = 'article.mission-card[data-mission-key="FILETYPE_FOLLOWUP"]';
              await press(tab, `${card} button.mission-stop`);
              const boxes = await tab.until(`(function () {
                var stop = document.querySelector('${card} button.mission-stop-confirm');
                var keep = document.querySelector('${card} button.mission-stop-cancel');
                if (!stop || !keep) return null;
                var s = stop.getBoundingClientRect(), k = keep.getBoundingClientRect();
                return { stop: { text: stop.textContent, top: s.top, right: s.right }, keep: { text: keep.textContent, top: k.top, left: k.left } };
              })()`, 'the Stop question');
              note(`${boxes.stop.text} top ${px(boxes.stop.top)}, ${boxes.keep.text} top ${px(boxes.keep.top)}`);
              assert.deepEqual([boxes.stop.text, boxes.keep.text], ['Stop', 'Keep']);
              assert.ok(Math.abs(boxes.stop.top - boxes.keep.top) <= 2, 'one line');
              assert.ok(boxes.keep.left > boxes.stop.right, 'Keep beside Stop, after it');
              await press(tab, `${card} button.mission-stop-cancel`);
            } finally {
              await tab.close();
            }
          });
        }
      }

      await row('after Keep and after Escape on the Stop question, the focus is on a visible Stop, which hides again once the focus leaves; the Tab after a card\'s one line, its last link, reaches Stop', async note => {
        const tab = await openTab(send, onEvent, `${origin}/`, cookie, tabAt(1440, 'light'));
        const card = 'article.mission-card[data-mission-key="FILETYPE_FOLLOWUP"]';
        const away = () => tab.sp('Input.dispatchMouseEvent', { type: 'mouseMoved', x: 2, y: HEIGHT - 2, button: 'none', modifiers: 0, clickCount: 0 });
        const focusOnStop = `(function () {
          var stop = document.querySelector('${card} button.mission-stop');
          return { on: document.activeElement === stop, seen: getComputedStyle(stop).visibility, hovered: !!document.querySelector('${card}:hover') };
        })()`;
        // A tab opened in front blurs this one, and Stop hides with the focus on it (QUIRKS.md
        // "A synthetic key with no character opens chrome://help").
        const pages = async () => (await send('Target.getTargets')).targetInfos.filter(t => t.type === 'page').length;
        const open = await pages();
        try {
          for (const [how, shut] of [['Keep', async () => { await pressKey(tab, 'Tab'); await pressKey(tab, 'Enter'); }], ['Escape', () => pressKey(tab, 'Escape')]]) {
            await press(tab, `${card} button.mission-stop`);
            await tab.until(`document.activeElement === document.querySelector('${card} button.mission-stop-confirm')`, `the Stop question before ${how}`);
            await away();
            await shut();
            await tab.until(`!document.querySelector('${card} div.mission-confirm')`, `${how} shutting the question`);
            assert.equal(await pages(), open, `setup: ${how} opened no tab in front of this one`);
            const after = await tab.evalPage(focusOnStop);
            note(`${how}: focus on Stop ${after.on}, Stop ${after.seen}, card hovered ${after.hovered}`);
            assert.deepEqual(after, { on: true, seen: 'visible', hovered: false }, `${how} hands the focus to a visible Stop`);
            await tab.evalPage('document.activeElement.blur()');
            assert.equal((await tab.evalPage(focusOnStop)).seen, 'hidden', `${how}: Stop hides once the focus leaves`);
          }
          await tab.evalPage(`document.querySelector('${card} a.mission-line').focus()`);
          await pressKey(tab, 'Tab');
          const next = await tab.evalPage(focusOnStop);
          note(`Tab after the one line: focus on Stop ${next.on}, Stop ${next.seen}`);
          assert.deepEqual([next.on, next.seen], [true, 'visible']);
        } finally {
          await tab.close();
        }
      });

      await row('a repaint that replaces a card keeps the focus on its link, its one line, or its Stop, still visible', async note => {
        const tab = await openTab(send, onEvent, `${origin}/`, cookie, tabAt(1440, 'light'));
        const card = 'article.mission-card[data-mission-key="FILETYPE_FOLLOWUP"]';
        try {
          for (const [what, sel, n] of [['link', 'a.mission-link', 1], ['one line', 'a.mission-line', 2], ['Stop', 'button.mission-stop', 3]]) {
            await tab.evalPage(`document.querySelector('${card} ${sel === 'button.mission-stop' ? 'a.mission-line' : sel}').focus()`);
            if (sel === 'button.mission-stop') await pressKey(tab, 'Tab');
            const was = await tab.evalPage(`document.activeElement === document.querySelector('${card} ${sel}')`);
            assert.equal(was, true, `setup: the focus is on the card's ${what} before the repaint`);
            const waitingOn = `checks on service #1866, repaint ${n}`;
            await post('/api/mission/FILETYPE_FOLLOWUP', { phase: 'direct', state: 'working', waitingOn });
            await tab.until(`(document.querySelector('${card} a.mission-line') || {}).textContent === ${JSON.stringify(waitingOn)}`, `the repaint (${what})`);
            const after = await tab.evalPage(`(function () {
              var el = document.querySelector('${card} ${sel}');
              return { on: document.activeElement === el, seen: getComputedStyle(el).visibility };
            })()`);
            note(`${what}: focus kept ${after.on}, ${after.seen}`);
            assert.deepEqual(after, { on: true, seen: 'visible' });
          }
        } finally {
          await tab.close();
        }
      });

      await row('on a screen with no hover, Stop shows at rest over the age, and a press on it asks rather than opening the board', async note => {
        const tab = await openTab(send, onEvent, `${origin}/`, cookie, tabAt(1440, 'light'));
        const card = 'article.mission-card[data-mission-key="FILETYPE_FOLLOWUP"]';
        try {
          // Chrome's media emulation takes no 'hover' feature; a touch screen's does.
          await tab.sp('Emulation.setTouchEmulationEnabled', { enabled: true, maxTouchPoints: 1 });
          assert.equal(await tab.evalPage(`matchMedia('(hover: none)').matches`), true, 'setup: the page reads no hover');
          const seen = await tab.evalPage(`[].slice.call(document.querySelectorAll('article.mission-card')).filter(function (c) { return c.querySelector('button.mission-stop'); }).map(function (c) {
            var age = c.querySelector('.mission-age');
            return c.getAttribute('data-mission-key') + ' ' + getComputedStyle(c.querySelector('button.mission-stop')).visibility + ' ' + (age ? getComputedStyle(age).visibility : '-');
          })`);
          note(seen.join(', '));
          assert.deepEqual(seen.map(line => line.split(' ').slice(1).join(' ')).filter(v => v !== 'visible hidden' && v !== 'visible -'), []);
          await press(tab, `${card} button.mission-stop`);
          await tab.until(`!!document.querySelector('${card} div.mission-confirm')`, 'the Stop question');
          assert.equal(await tab.evalPage('location.pathname'), '/', 'still on Missions');
          await press(tab, `${card} button.mission-stop-cancel`);
        } finally {
          await tab.close();
        }
      });

      await row('with Comment on, Enter on a card\'s link opens its note and stays on Missions', async note => {
        const tab = await openTab(send, onEvent, `${origin}/`, cookie, tabAt(1440, 'light'));
        const card = 'article.mission-card[data-mission-key="MODEL_MAP"]';
        try {
          await press(tab, 'button#comment-mode-toggle');
          await tab.until(`document.body.classList.contains('comment-mode')`, 'Comment on');
          await tab.evalPage(`document.querySelector('${card} a.mission-link').focus()`);
          await pressKey(tab, 'Enter');
          await tab.until(`document.activeElement === document.querySelector('${card} textarea.mission-comment-text')`, 'the note, focused');
          const landed = await landedAt(tab);
          note(`note open, on ${landed}`);
          assert.equal(landed, '/');
        } finally {
          await tab.close();
        }
      });

      await row('a real hover on a card, with Stop or without, a link or not, shows its key line in full as a tooltip: a mission\'s exact time, a tab\'s login and folder; on a linked card the press under the age, login and folder is the link\'s own', async note => {
        const tab = await openTab(send, onEvent, `${origin}/`, cookie, tabAt(1440, 'light'));
        // Read now: rows before this one move some missions on.
        const fresh = await getJson(`${origin}/api/missions`, daemon.secret);
        const tabs = Object.fromEntries(fresh.tabs.map(t => [`tab:${t.id}`, t]));
        const byKey = Object.fromEntries(fresh.missions.map(m => [m.key, m]));
        // [card, the span hovered, whether the card offers Stop and a link, the lines its tooltip must hold]
        const cases = [
          ['FILETYPE_FOLLOWUP', '.mission-key', 'Stop, link', [`Updated ${byKey.FILETYPE_FOLLOWUP.updatedAt}`]],
          ['ESTATE_GOLDENS', '.mission-age', 'link', [`Updated ${byKey.ESTATE_GOLDENS.updatedAt}`]],
          ['SCHEDULED', '.mission-age', 'none', [`Updated ${byKey.SCHEDULED.updatedAt}`]],
          ['ANNOUNCEMENTS', '.mission-key', 'Stop', [`Updated ${byKey.ANNOUNCEMENTS.updatedAt}`]],
          [ASKING_TAB, '.tab-login', 'Stop, link', [`Login ${tabs[ASKING_TAB].login}`, `Folder ${tabs[ASKING_TAB].cwd}`]],
          [ASKING_TAB, '.tab-folder', 'Stop, link', [`Login ${tabs[ASKING_TAB].login}`, `Folder ${tabs[ASKING_TAB].cwd}`]],
          ['tab:tab-short', '.tab-folder', 'Stop', [`Login ${tabs['tab:tab-short'].login}`, `Folder ${tabs['tab:tab-short'].cwd}`]],
        ];
        try {
          for (const [key, span, offers, lines] of cases) {
            const card = `article.mission-card[data-mission-key="${key}"]`;
            const at = await tab.evalPage(`(function () {
              var c = document.querySelector('${card}');
              c.scrollIntoView({ block: 'center' });
              var r = c.querySelector('${span}').getBoundingClientRect();
              return { x: r.left + Math.min(6, r.width / 2), y: r.top + r.height / 2,
                offers: [c.querySelector('button.mission-stop') && 'Stop', c.querySelector('a.mission-link') && 'link'].filter(Boolean).join(', ') || 'none' };
            })()`);
            assert.equal(at.offers, offers, `setup: ${key} offers ${offers}`);
            await tab.sp('Input.dispatchMouseEvent', { type: 'mouseMoved', x: at.x, y: at.y, button: 'none', modifiers: 0, clickCount: 0 });
            const seen = await tab.evalPage(`(function () {
              var c = document.querySelector('${card}');
              var hit = document.elementFromPoint(${at.x}, ${at.y});
              var tipped = hit && hit.closest('[title]');
              var age = c.querySelector('.mission-age');
              return { hovered: c.matches(':hover'), tip: tipped && c.contains(tipped) ? tipped.getAttribute('title') : null,
                onLink: !!(hit && hit.closest('a.mission-link')), age: age ? getComputedStyle(age).visibility : null };
            })()`);
            note(`${key} ${span} (${offers}): hovered ${seen.hovered}, age ${seen.age}, on the link ${seen.onLink}, tooltip ${JSON.stringify(seen.tip)}`);
            assert.equal(seen.hovered, true, `${key}: the card is hovered`);
            if (offers.startsWith('Stop') && seen.age !== null) assert.equal(seen.age, 'hidden', `${key}: Stop has taken the age's place`);
            assert.ok(seen.tip && lines.every(l => seen.tip.split('\n').includes(l)), `${key}: the tooltip holds ${lines.join(' and ')}`);
            assert.equal(seen.onLink, offers.endsWith('link'), `${key}: a press there is the link's own exactly where the card has one`);
          }
          // The release that clicks may answer from a page already navigating away.
          await press(tab, `article.mission-card[data-mission-key="${ASKING_TAB}"] .tab-folder`).catch(err => {
            if (!/Not attached to an active page/.test(err.message)) throw err;
          });
          const landed = await landedAt(tab);
          note(`a press on the folder landed on ${landed}`);
          assert.equal(landed, target[ASKING_TAB]);
        } finally {
          await tab.close();
        }
      });

      await row('with Comment on, a middle press on a card opens its note and no board', async note => {
        const tab = await openTab(send, onEvent, `${origin}/`, cookie, tabAt(1440, 'light'));
        const card = 'article.mission-card[data-mission-key="MODEL_MAP"]';
        const boardTabs = async () => (await send('Target.getTargets')).targetInfos.filter(t => t.type === 'page' && /\/b\//.test(t.url)).length;
        try {
          await press(tab, 'button#comment-mode-toggle');
          await tab.until(`document.body.classList.contains('comment-mode')`, 'Comment on');
          const before = await boardTabs();
          const at = await tab.evalPage(`(function () {
            var el = document.querySelector('${card} span.mission-key');
            el.scrollIntoView({ block: 'center' });
            var r = el.getBoundingClientRect();
            var hit = document.elementFromPoint(r.left + 4, r.top + r.height / 2);
            return { x: r.left + 4, y: r.top + r.height / 2, onLink: !!(hit && hit.closest('a.mission-link')) };
          })()`);
          assert.equal(at.onLink, true, 'setup: the press lands on the card\'s link');
          await tab.sp('Input.dispatchMouseEvent', { type: 'mouseMoved', x: at.x, y: at.y, button: 'none', clickCount: 0 });
          for (const type of ['mousePressed', 'mouseReleased']) {
            await tab.sp('Input.dispatchMouseEvent', { type, x: at.x, y: at.y, button: 'middle', clickCount: 1 });
          }
          await tab.until(`!!document.querySelector('${card} textarea.mission-comment-text')`, 'the note');
          await sleep(1000);
          const after = await boardTabs();
          note(`note open; board tabs ${before} before, ${after} after; on ${await tab.evalPage('location.pathname')}`);
          assert.equal(after, before, 'no board opened in a new tab');
          assert.equal(await tab.evalPage('location.pathname'), '/');
        } finally {
          await tab.close();
        }
      });

      await row('a click on a PR chip that is not a web link opens nothing', async note => {
        const tab = await openTab(send, onEvent, `${origin}/`, cookie, tabAt(1440, 'light'));
        const chip = 'article.mission-card[data-mission-key="FILETYPE_FOLLOWUP"] span.mission-pr';
        try {
          assert.equal(await tab.evalPage(`document.querySelector('${chip}').textContent`), '○admin #77', 'setup: the chip is not a link');
          await press(tab, chip);
          const landed = await landedAt(tab);
          note(`on ${landed}`);
          assert.equal(landed, '/');
        } finally {
          await tab.close();
        }
      });

      await row('Stop, pressed with a mouse, asks once, then sends the order and says so on the card', async note => {
        const tab = await openTab(send, onEvent, `${origin}/`, cookie, tabAt(1440, 'light'));
        try {
          const card = 'article.mission-card[data-mission-key="ANNOUNCEMENTS"]';
          await press(tab, `${card} button.mission-stop`);
          const asked = await tab.until(`(document.querySelector('${card} p.mission-confirm-text') || {}).textContent`, 'the Stop question');
          note(asked);
          assert.equal(await ordersSent(tab, 'ANNOUNCEMENTS'), 0, 'the first press sends no order');
          assert.deepEqual((await getJson(`${origin}/api/mission/ANNOUNCEMENTS`, daemon.secret)).orders, [], 'the first press only asks');
          const focused = await tab.evalPage(`document.activeElement && document.activeElement.textContent`);
          assert.equal(focused, 'Stop', 'the question takes the focus to its own Stop');

          await press(tab, `${card} button.mission-stop-confirm`);
          const said = await tab.until(`(document.querySelector('${card} p.mission-order') || {}).textContent`, 'the order line');
          note(said);
          assert.equal(said, 'Stop asked: waiting for the Master Chief to relay it');
          const orders = (await getJson(`${origin}/api/mission/ANNOUNCEMENTS`, daemon.secret)).orders;
          assert.deepEqual(orders.map(o => o.kind), ['stop']);
        } finally {
          await tab.close();
        }
      });

      // ADR 142: the card's Merge opens the brief at its merge question and never answers it.
      await row('Merge, pressed with a mouse, opens the brief scrolled to its merge question, the question on screen with the focus, and the round still waits', async note => {
        const tab = await openTab(send, onEvent, `${origin}/`, cookie, tabAt(1440, 'light'));
        try {
          const merge = byKey.MODEL_MAP.actions.find(a => a.kind === 'merge');
          assert.ok(merge && merge.round > 1, 'setup: the merge question is in a later round of its brief');
          await press(tab, 'article.mission-card[data-mission-key="MODEL_MAP"] a.mission-act[data-action="merge"]').catch(err => {
            if (!/Not attached to an active page/.test(err.message)) throw err;
          });
          const at = await readUntil(tab, `(function () {
            var q = document.activeElement;
            if (!q || !q.matches || !q.matches('section.question-block')) return null;
            var r = q.getBoundingClientRect();
            var m = parseFloat(getComputedStyle(q).scrollMarginTop) || 0;
            // Settled: its top at the header's edge, or the page scrolled to its end.
            var end = window.scrollY + innerHeight >= document.documentElement.scrollHeight - 1;
            if (Math.abs(r.top - m) > 2 && !end) return null;
            return { path: location.pathname, hash: location.hash, round: q.closest('.round').getAttribute('data-round'),
              current: q.closest('.round').classList.contains('round-current'), question: q.getAttribute('data-block-id'),
              top: r.top, bottom: r.bottom, clear: m, height: innerHeight, scrollY: window.scrollY };
          })()`);
          const where = at || await tab.evalPage(`(function () {
            var q = document.activeElement, b = document.querySelector('section.question-block');
            return location.href + ', focus on ' + (q && q.tagName + '.' + q.className) + ', question top '
              + (b && Math.round(b.getBoundingClientRect().top)) + ', scrolled ' + window.scrollY;
          })()`).catch(err => err.message);
          assert.ok(at, `the merge question took the focus and the page settled: ${where}`);
          note(`landed on ${at.path}${at.hash}, round ${at.round}, ${at.question} from ${px(at.top)} to ${px(at.bottom)} of ${at.height}px, scrolled ${px(at.scrollY)}`);
          assert.deepEqual([at.path, at.hash, at.round, at.current, at.question],
            [`/b/${merge.board}`, `#question:${merge.round}:${merge.question}`, String(merge.round), true, merge.question]);
          assert.ok(at.top >= at.clear - 2 && at.bottom <= at.height, 'the whole question is on screen, under the header');
          assert.ok(at.scrollY > 0, 'the page scrolled down past the cards above the question');
          const now = (await getJson(`${origin}/api/missions`, daemon.secret)).missions.find(m => m.key === 'MODEL_MAP');
          assert.deepEqual(now.actions, byKey.MODEL_MAP.actions, 'the round still waits on the PM: nothing was answered');
        } finally {
          await tab.close();
        }
      });

      for (const width of WIDTHS) {
        for (const theme of THEMES) {
          await row(`a click on a card's body, off its title and its one line, opens its latest board, at ${width}px ${theme}`, async note => {
            const tab = await openTab(send, onEvent, `${origin}/`, cookie, tabAt(width, theme));
            try {
              // The release that clicks may answer from a page already navigating away.
              await press(tab, 'article.mission-card[data-mission-key="FILETYPE_FOLLOWUP"] span.mission-key').catch(err => {
                if (!/Not attached to an active page/.test(err.message)) throw err;
              });
              const landed = await landedAt(tab);
              note(`landed on ${landed}`);
              assert.equal(landed, target.FILETYPE_FOLLOWUP);
            } finally {
              await tab.close();
            }
          });

          await row(`Enter on a card's focused link opens the round waiting on the PM, not its later board, at ${width}px ${theme}`, async note => {
            const tab = await openTab(send, onEvent, `${origin}/`, cookie, tabAt(width, theme));
            try {
              await tab.evalPage(`document.querySelector('article.mission-card[data-mission-key="MODEL_MAP"] a.mission-link').focus()`);
              await pressKey(tab, 'Enter');
              const landed = await landedAt(tab);
              note(`landed on ${landed}`);
              assert.equal(landed, target.MODEL_MAP);
            } finally {
              await tab.close();
            }
          });

          await row(`Stop shows on a card's keyboard focus, takes the next Tab, and shows on its hover, at ${width}px ${theme}`, async note => {
            const tab = await openTab(send, onEvent, `${origin}/`, cookie, tabAt(width, theme));
            const seen = sel => tab.evalPage(`getComputedStyle(document.querySelector('${sel} button.mission-stop')).visibility`);
            try {
              const focused = 'article.mission-card[data-mission-key="tab:tab-short"]';
              const hovered = `article.mission-card[data-mission-key="${TITLE_ONLY}"]`;
              assert.deepEqual([await seen(focused), await seen(hovered)], ['hidden', 'hidden'], 'setup: both at rest');
              await tab.evalPage(`document.querySelector('${focused}').focus()`);
              const onFocus = await seen(focused);
              await pressKey(tab, 'Tab');
              const next = await tab.evalPage(`document.activeElement === document.querySelector('${focused} button.mission-stop')`);
              note(`focus: ${onFocus}, the next Tab on Stop: ${next}`);
              assert.equal(onFocus, 'visible');
              assert.equal(next, true);
              await tab.evalPage('document.activeElement.blur()');
              const at = await tab.evalPage(`(function () {
                var el = document.querySelector('${hovered} b.mission-title');
                el.scrollIntoView({ block: 'center' });
                var r = el.getBoundingClientRect();
                return { x: r.left + r.width / 2, y: r.top + r.height / 2 };
              })()`);
              assert.equal(await seen(hovered), 'hidden', 'setup: the mouse is not on it yet');
              await tab.sp('Input.dispatchMouseEvent', { type: 'mouseMoved', x: at.x, y: at.y, button: 'none', modifiers: 0, clickCount: 0 });
              const onHover = await seen(hovered);
              note(`hover: ${onHover}`);
              assert.equal(onHover, 'visible');
            } finally {
              await tab.close();
            }
          });
        }
      }

      await row('Show the rest opens the long card\'s title and one line whole, grows only that card, and stays open across a repaint', async note => {
        const tab = await openTab(send, onEvent, `${origin}/`, cookie, tabAt(1440, 'light'));
        try {
          const card = `article.mission-card[data-mission-key="${LONG}"]`;
          const heights = `(function () {
            var out = {};
            [].slice.call(document.querySelectorAll('article.mission-card')).forEach(function (c) { out[c.getAttribute('data-mission-key')] = c.getBoundingClientRect().height; });
            return out;
          })()`;
          const before = await tab.evalPage(heights);
          await press(tab, `${card} details.mission-more > summary`);
          const whole = `(function () {
            var c = document.querySelector('${card}');
            if (!c || !c.querySelector('details.mission-more[open]')) return null;
            var shown = {};
            ${JSON.stringify(Object.entries(CUTS))}.forEach(function (e) {
              var el = c.querySelector(e[1][0]);
              shown[e[0]] = { text: el.textContent, client: el.clientHeight, scroll: el.scrollHeight, lines: Math.round(el.clientHeight / parseFloat(getComputedStyle(el).lineHeight)) };
            });
            return shown;
          })()`;
          const shown = await tab.until(whole, 'the fold opening');
          const after = await tab.evalPage(heights);
          for (const [field, [, lines]] of Object.entries(CUTS)) {
            note(`${field}: ${shown[field].lines} lines, ${shown[field].text.length} characters`);
            assert.ok(shown[field].scroll <= shown[field].client + 1, `${field} shows whole`);
            assert.ok(shown[field].lines > lines, `${field} runs past its ${lines} line(s)`);
          }
          note(`card ${px(before[LONG])} to ${px(after[LONG])}`);
          assert.ok(after[LONG] > before[LONG], 'the open card grows');
          assert.deepEqual(Object.keys(after).filter(k => k !== LONG && Math.abs(after[k] - before[k]) > 0.5), [], 'no other card moves its height');

          const waitingOn = longText(280, 'later');
          await post(`/api/mission/${LONG}`, { phase: 'direct', state: 'waiting', waitingOn });
          await tab.until(`(document.querySelector('${card} a.mission-line') || {}).textContent === ${JSON.stringify(waitingOn)}`, 'the repaint');
          assert.equal(await tab.evalPage(`!!document.querySelector('${card} details.mission-more[open]')`), true, 'still open after the repaint');
        } finally {
          await tab.close();
        }
      });
    });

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
        await row(`on a ${theme} phone Missions is one column that scrolls nothing sideways, each card and control at least 44px`, note => onPhone('/', theme, async tab => {
          const lefts = await tab.evalPage(`[].slice.call(document.querySelectorAll('section.mission-col')).map(function (c) { return c.getBoundingClientRect().left; })`);
          assert.equal(lefts.length, COLUMNS.length, 'setup: every column');
          assert.equal(new Set(lefts).size, 1, 'one column');
          await hold(tab, note, 'Missions', [...BAR, '.mission-link', '.mission-line', '.mission-stop', '.mission-pr', '.mission-foot .mission-btn', '.mission-more > summary']);
        }));
        await row(`on a ${theme} phone Boards scrolls nothing sideways, each line and control at least 44px and each title on its own line`, note => onPhone('/boards', theme, async tab => {
          await hold(tab, note, 'Boards', [...BAR, '.search-input', '.search-btn', '.thread-item']);
          const cramped = await tab.evalPage(`[].slice.call(document.querySelectorAll('a.thread-item')).filter(function (a) {
            return a.querySelector('.thread-title').getBoundingClientRect().bottom > a.querySelector('.thread-rounds').getBoundingClientRect().top + 1;
          }).length`);
          assert.equal(cramped, 0);
        }));
      }
      await row('on a phone a card\'s Stop question, its note and the settings panel hold the same', note => onPhone('/', 'dark', async tab => {
        await tab.evalPage(`document.querySelector('article.mission-card[data-mission-key="FILETYPE_FOLLOWUP"] button.mission-stop').click()`);
        await tab.until(`document.querySelector('div.mission-confirm')`, 'the Stop question');
        await hold(tab, note, 'Stop question', ['.mission-confirm .mission-btn']);
        await tab.evalPage(`document.querySelector('button.mission-stop-cancel').click(); document.querySelector('#comment-mode-toggle').click();
          document.querySelector('article.mission-card[data-mission-key="FILETYPE_FOLLOWUP"]').click()`);
        await tab.until(`document.querySelector('.mission-comment-text')`, 'the note');
        await hold(tab, note, 'a note', ['.mission-comment-text', '.mission-comment .mission-btn']);
        await tab.evalPage(`document.querySelector('#pomodoro-settings').open = true`);
        await hold(tab, note, 'settings', ['.pomodoro-field select', '.pomodoro-field input', '.pomodoro-btn']);
      }));

      for (const [view, path] of [['Missions', '/'], ['Boards', '/boards']]) {
        await row(`at 390 by 844 ${view}' top bar scrolls away: the Missions, Flow and Boards switch is page text between home and ⋯, which float in the top corners`, note => onPhone(path, 'dark', async tab => {
          await tab.evalPage(`document.body.style.paddingBottom = '2000px'`);
          const rest = await tab.evalPage(HOME_TOP_EXPR);
          note(`at rest: header ${rest.head.position} to ${rest.head.b}px; tabs ${rest.tabs.map(t => `${t.x}-${t.r} at ${t.y}`).join(', ')}; home ${rest.home.w}x${rest.home.h} at ${rest.home.x},${rest.home.y}; ⋯ ${rest.more.w}x${rest.more.h} at ${rest.more.x},${rest.more.y}; fixed at the top: ${rest.fixedTop.join(', ')}`);
          assert.equal(rest.head.position, 'static', 'the bar is page text');
          assert.deepEqual(rest.fixedTop.sort(), ['back-to-index', 'corner-more-btn'], 'nothing else is fixed at the top');
          assert.deepEqual(rest.tabs.map(t => [t.text, t.position, t.shown]), [['Missions', 'static', true], ['Flow', 'static', true], ['Boards', 'static', true]], 'the switch shows, in the page');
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

      await row('at 390 ⋯ on Missions holds Comment, the theme control and Settings, the timer\'s settings opening from it under ⋯ with the focus, and ⋯ and the settings never open together', note => onPhone('/', 'dark', async tab => {
        await tab.evalPage(`document.querySelector('button.corner-more-btn').click()`);
        const opened = await tab.evalPage(HOME_MENU_EXPR);
        note(`items: ${opened.items.map(i => `${i.role} "${i.name}"${i.disabled ? ' (off)' : ''}`).join(', ')}`);
        assert.equal(opened.open, true, '⋯ opens its menu');
        assert.deepEqual(opened.items.map(i => i.role), ['menuitemcheckbox', 'menuitem', 'menuitem']);
        assert.deepEqual(opened.items.map(i => i.name.replace(/:.*/, '')), ['Comment', 'Theme', 'Settings']);
        assert.ok(opened.items.every(i => i.h >= 44 && i.inWindow && !i.disabled), 'each item at least 44px tall, inside the window, on offer');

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

        await tab.evalPage(`document.querySelector('.corner-menu [data-proxy^="button#comment"]').click()`);
        const commenting = await tab.evalPage(HOME_MENU_EXPR);
        assert.equal(commenting.commenting, true, 'Comment turns comment mode on');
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

      for (const [view, path] of [['Missions', '/'], ['Boards', '/boards']]) {
        await row(`at 1280 ${view}' top bar is as before: sticky, its tabs, timer, Comment and theme drawn in it, no ⋯`, async note => {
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
// The track views, on a store of their own (test/track-fixture.mjs): the card's folded bar,
// the track page, the Flow tab and the round's bar, each at 1440, 2560 and 390 in the light
// and the dark theme, a row a view and a cell.

const T = TRACK_KEYS;
// The width of each button under a stop that the Flow map's arrow lanes keep clear of (src/flow.mjs).
const OPEN_WIDTHS = { GitHub: 84, Board: 76, Link: 68 };
const CELLS = [1440, 2560, 390].flatMap(width => THEMES.map(theme => ({ width, theme, name: `${width} ${theme}` })));
const CELL = 34; // a full bar's stop cell
const PITCH = 56; // a cell and the 22px gap after it
const PHONE_PITCH = 44; // the 10px gap the bars outside Flow close to at 560px and under
// Each work's one line, the card's, the round's page's and the Flow lists'.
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
        if (el.closest('.track-bar[data-form="folded"]') && getComputedStyle(el).display === 'none') return;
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
      boxes: [].slice.call(document.querySelectorAll('header.board-head .view-tab, header.board-head .board-head-actions > *')).map(function (el) {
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
    var out = [].slice.call(document.querySelectorAll('.track-bar[data-form="full"] a.track-stop')).filter(shown).map(function (s) {
      s.scrollIntoView({ block: 'center', inline: 'center' });
      var hb = hitBox(s), c = centre(s), hit = document.elementFromPoint(c.x, c.y);
      return { name: named(s), w: hb.width, h: hb.height, centre: !!hit && hit.closest('a.track-stop') === s };
    });
    [].slice.call(document.querySelectorAll('.flow-map')).forEach(function (m) { m.scrollLeft = 0; });
    scrollTo(0, 0);
    return out;
  }
`;

/** The Missions page: the every-view faults, the home bar, each card as the track rows read it. */
const CARDS_EXPR = `(function () { ${PAGE_KIT}
  var faults = viewFaults('a.mission-line');
  var cards = [].slice.call(document.querySelectorAll('article.mission-card')).map(function (c) {
    c.scrollIntoView({ block: 'center' });
    var cs = getComputedStyle(c), cr = c.getBoundingClientRect();
    var innerRight = cr.right - parseFloat(cs.borderRightWidth) - parseFloat(cs.paddingRight);
    var title = c.querySelector('.mission-title'), line = c.querySelector('a.mission-line'), fold = c.querySelector('details.mission-more');
    var link = c.querySelector('a.mission-link');
    function cut(el) { return !!el && el.scrollHeight > el.clientHeight + 1; }
    function hitAt(el, dx) {
      var r = el.getBoundingClientRect(), hit = document.elementFromPoint(r.left + (dx == null ? r.width / 2 : dx), r.top + r.height / 2), a = hit && hit.closest('a');
      return a ? a.className + ' ' + a.getAttribute('href') : null;
    }
    var out = { key: c.getAttribute('data-mission-key'), col: c.closest('section.mission-col').getAttribute('data-col'),
      noOrders: c.hasAttribute('data-no-orders'), stop: !!c.querySelector('button.mission-stop'),
      line: line ? line.textContent : null, cut: cut(title) || cut(line && line.querySelector('span.mission-line-text')), fold: shown(fold),
      link: link ? link.getAttribute('href') : null, titleHit: link ? hitAt(title, Math.min(20, title.getBoundingClientRect().width / 2)) : null,
      lineHit: line ? hitAt(line, Math.min(20, line.getBoundingClientRect().width / 2)) : null };
    var bar = c.querySelector('.track-bar');
    if (bar) {
      var cur = bar.querySelector('.track-current');
      var stops = [].slice.call(bar.querySelectorAll('.track-stop')).filter(shown);
      var right = Math.max.apply(null, [].slice.call(bar.querySelectorAll('.track-row > *')).filter(shown).map(function (k) { return k.getBoundingClientRect().right; }));
      out.bar = { tag: bar.tagName.toLowerCase(), form: bar.getAttribute('data-form'), href: bar.getAttribute('href'), stops: stops.length,
        more: [].slice.call(bar.querySelectorAll('.track-more')).filter(shown).map(function (m) { return Number(m.textContent.slice(1)); }),
        overflow: right - innerRight, barOver: bar.getBoundingClientRect().right - innerRight,
        current: cur ? cur.getBoundingClientRect().width : null,
        others: stops.filter(function (s) { return s !== cur; }).map(function (s) { return s.getBoundingClientRect().width; }),
        hit: cur ? hitAt(cur) : null };
    }
    return out;
  });
  scrollTo(0, 0);
  return { faults: faults, head: head(), cards: cards, chips: chips(), prs: prChips('article.mission-card') };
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
    bar: bar ? { form: bar.getAttribute('data-form'), stops: bar.querySelectorAll('.track-stop').length } : null, pitch: pitch(bar), rows: rows,
    facts: [].slice.call(page.querySelectorAll('.track-fact')).map(function (f) { return [f.querySelector('dt').textContent, f.querySelector('dd').textContent]; }),
    chips: chips(), linked: linkedStops(), prs: prChips('li.track-step, .track-fact dd') };
})()`;

/** The Flow tab: the every-view faults, the home bar, its lines and arrows, labels, lists. */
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

/** Each stop of `p` (pitch()'s answer) off the place a full bar at `step` px a stop puts it,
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
        await tab.evalPage(`document.querySelector('.outline-nav a[data-round="${n}"]').click()`);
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
          missions: await measure('/', cell, CARDS_EXPR),
          track: await measure(`/track/${T.you}`, cell, TRACK_EXPR),
          held: await measure(`/track/${T.held}`, cell, TRACK_EXPR),
          trackless: await measure(`/track/${T.trackless}`, cell, TRACK_EXPR),
          flow: await measure('/flow', cell, FLOW_EXPR),
          round: await rounds(boards.tracked, cell),
          plain: await rounds(boards.untracked, cell),
        };
        const at = `at ${cell.name}`;
        const phone = cell.width === 390;
        const views = [['Missions', v.missions.faults], ['the track page', v.track.faults], ['a held work\'s track page', v.held.faults],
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

        await row(`setup ${at}: every reading is on screen, on the track page, Flow and the card`, () => {
          assert.deepEqual(v.flow.faults.readings, ['agent', 'broken', 'clock', 'done', 'held', 'idle', 'nobody', 'preparing', 'queued', 'to-come', 'you'], 'the map\'s and the legend\'s');
          assert.deepEqual(v.track.faults.readings, ['clock', 'done', 'to-come', 'you']);
          assert.deepEqual(v.missions.faults.readings, ['agent', 'broken', 'clock', 'held', 'idle', 'nobody', 'preparing', 'queued', 'to-come', 'you']);
        });

        const cards = Object.fromEntries(v.missions.cards.map(c => [c.key, c]));
        await row(`card's bar, ${at}: the folded bar never leaves its card, the stops past its room counted in its "+N", every open step a stop or counted, the current stop the largest`, note => {
          const wrong = [];
          for (const [key, open] of Object.entries(OPEN)) {
            const b = cards[key]?.bar;
            if (!b) { wrong.push(`${key}: no bar`); continue; }
            const counted = b.stops + b.more.reduce((s, n) => s + n, 0);
            note(`${key}: ${b.stops} stops + ${b.more.join('+') || '0'} of ${open} open; overflow ${px(b.overflow)}; current ${b.current === null ? '-' : px(b.current)}, others to ${b.others.length ? px(Math.max(...b.others)) : '-'}`);
            if (b.form !== 'folded') wrong.push(`${key}: form ${b.form}`);
            if (b.overflow > 0.5 || b.barOver > 0.5) wrong.push(`${key}: past the card by ${px(Math.max(b.overflow, b.barOver))}`);
            if (counted !== open) wrong.push(`${key}: ${counted} stops and counted, ${open} open`);
            if (open && !(b.current > Math.max(0, ...b.others))) wrong.push(`${key}: the current stop ${b.current}px is not the largest`);
          }
          assert.ok(cards[T.long]?.bar?.more.length > 0, 'setup: the 14-step work drops stops into its "+N"');
          assert.deepEqual(wrong, []);
        });

        await row(`card's one line, ${at}: "<n> of <N> · <label>, <reason>" on a tracked card, what it waits on on a trackless one, which draws no bar`, () => {
          assert.deepEqual(Object.fromEntries(Object.keys(LINES).map(k => [k, cards[k]?.line])), LINES);
          assert.equal(cards[T.trackless].bar, undefined);
        });

        await row(`card's links, ${at}: a press on the bar's current stop is the bar's link to /track/<key>, and on every card's one line, a trackless card's too, the line's link there; a press on the title is the board's link`, () => {
          const works = v.missions.cards.filter(c => !c.key.startsWith('tab:'));
          assert.ok(works.some(c => !c.bar) && works.some(c => c.bar), 'setup: tracked and trackless cards');
          assert.deepEqual(works.map(c => [c.key, c.lineHit]), works.map(c => [c.key, `mission-line /track/${c.key}`]));
          const wrong = [];
          for (const [key, open] of Object.entries(OPEN)) {
            const b = cards[key].bar;
            if (b.tag !== 'a' || b.href !== `/track/${key}`) wrong.push(`${key}: ${b.tag} ${b.href}`);
            if (open && b.hit !== `track-bar /track/${key}`) wrong.push(`${key}: a press on the current stop lands on ${b.hit}`);
          }
          assert.deepEqual(wrong, []);
          assert.equal(cards[T.you].link, `/b/${boards.tracked}#round:3`);
          assert.deepEqual(v.missions.cards.filter(c => c.link).map(c => [c.key, c.titleHit]),
            v.missions.cards.filter(c => c.link).map(c => [c.key, `mission-link ${c.link}`]));
        });

        await row(`card's bar, ${at}: the hand-started card shows its bar, carries no orders and no Stop, and reads Parked`, () => {
          const c = cards[T.hand];
          assert.deepEqual([!!c.bar, c.noOrders, c.stop, c.col], [true, true, false, 'parked']);
        });

        await row(`card's fold, ${at}: Show the rest shows exactly where the title or the one line is cut`, note => {
          const list = v.missions.cards;
          note(`cut: ${list.filter(c => c.cut).map(c => c.key).join(', ') || 'none'}`);
          assert.ok(list.some(c => c.cut) && list.some(c => !c.cut), 'setup: a card cut and a card whole');
          assert.deepEqual(list.filter(c => c.fold !== c.cut).map(c => `${c.key}: fold ${c.fold}, cut ${c.cut}`), []);
        });

        const chipFaults = list => list.filter(c => c.over > 0.5 || !c.numberWhole || c.ellipsis !== 'ellipsis' || !c.title.startsWith(`${c.name}: `))
          .map(c => `${c.name}: ${px(c.over)} out, number ${c.numberWhole ? 'whole' : 'cut'}, ${c.ellipsis}, title ${c.title}`);
        await row(`card's PR chips, ${at}: a long PR chip stays inside its card, its repo name cut with an ellipsis, its number whole and its full name in its title`, note => {
          const long = v.missions.prs.filter(c => c.name.length >= 30);
          note(long.map(c => `${c.name}: ${c.cut ? 'cut' : 'whole'}, ${px(c.over)}`).join('; '));
          assert.deepEqual(long.map(c => c.name).sort(), ['sample-mail-template-rendering-kit #8', `${LONG_REPO} #12`], 'setup: a long chip on a tracked card and on a trackless one');
          if (cell.width === 1440) assert.deepEqual(long.filter(c => !c.cut).map(c => c.name), [], 'setup: each long chip is cut');
          assert.deepEqual(chipFaults(v.missions.prs), []);
        });

        await row(`home bar, ${at}: reads Missions, Flow, Boards, its tabs and controls on the same pixels on /, /flow and /track/<key>`, note => {
          note(v.missions.head.boxes.join('; '));
          assert.deepEqual(v.missions.head.tabs, ['Missions', 'Flow', 'Boards']);
          assert.ok(v.missions.head.boxes.length >= 3, 'setup: the bar has its tabs');
          assert.deepEqual(v.flow.head, v.missions.head, 'Flow');
          assert.deepEqual(v.track.head, v.missions.head, 'the track page');
        });

        await row(`track page, ${at}: its head, counts line, full bar and one row a step in order; "You are here" on the current row alone; done rows dimmed and dated with no chip`, note => {
          const p = v.track;
          note(`${p.counts}; ${p.rows.length} rows, current ${p.rows.filter(r => r.current).map(r => r.id)}`);
          assert.deepEqual([p.title, p.ident, p.counts], [TITLES[T.you], `${T.you} · landing`, '8 of 13 done · 1 waits on you · 1 on the clock']);
          assert.deepEqual(p.bar, { form: 'full', stops: 13 });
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
          await row(`one pitch, ${view}, ${at}: stop i of the full bar centred ${step}·i + 17px from its left, rows ${step}px apart and one cell tall`, note => {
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

        await row(`chips and tap areas, ${at}: every PR chip and holder chip 20px tall on every view; every linked full-bar stop a hit area of 44px or more${phone ? '; 10px above and below a PR chip is still the chip' : ''}`, note => {
          const all = [['Missions', v.missions.chips], ['the track page', v.track.chips], ['a trackless track page', v.trackless.chips], ['Flow', v.flow.chips], ['the round\'s page', r3.chips]]
            .flatMap(([view, list]) => list.map(c => ({ ...c, view })));
          const linked = [...v.track.linked, ...v.flow.linked];
          note(`${all.filter(c => c.pr).length} PR chips, ${all.filter(c => !c.pr).length} holder chips, ${linked.length} linked stops, smallest hit ${linked.length ? `${px(Math.min(...linked.map(s => s.w)))}x${px(Math.min(...linked.map(s => s.h)))}` : '-'}`);
          assert.ok(all.some(c => c.pr) && all.some(c => !c.pr) && linked.length > 0, 'setup: chips of both kinds and linked stops');
          assert.deepEqual(all.filter(c => Math.abs(c.h - 20) > 0.5).map(c => `${c.view}: ${c.name} ${px(c.h)}`), []);
          assert.deepEqual(linked.filter(s => s.w < 43.95 || s.h < 43.95 || !s.centre).map(s => `${s.name} ${px(s.w)}x${px(s.h)}${s.centre ? '' : ', its centre not its own'}`), []);
          if (phone) assert.deepEqual(all.filter(c => c.pr && !(c.above && c.below)).map(c => `${c.view}: ${c.name} above ${c.above}, below ${c.below}`), []);
        });
      }

      for (const theme of THEMES) {
        await row(`on a ${theme} phone, tracked cards: every card's bar, one line, PR chip and link a press area of 44px or more, nothing sideways`, async note => {
          const tab = await openPhone(send, onEvent, `${origin}/`, cookie, { theme });
          try {
            const expected = ['.track-bar', '.mission-line', '.mission-pr', '.mission-link'];
            const faults = await phoneFaults(tab, expected);
            note(`Missions: ${faults.count} controls`);
            assertPhone(faults, expected);
          } finally {
            await tab.close();
          }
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
        await row(`a press at ${width}px on a card's bar opens its track page, and on its title its board`, async note => {
          const bar = await go('/', `article.mission-card[data-mission-key="${T.you}"] .track-current`);
          const title = await go('/', `article.mission-card[data-mission-key="${T.you}"] .mission-link`);
          note(`bar to ${bar.landed}, title to ${title.landed}`);
          assert.deepEqual([bar.landed, title.landed], [`/track/${T.you}`, `/b/${boards.tracked}#round:3`]);
        });
        await row(`a press at ${width}px on a card's one line opens its track page, a trackless card's too`, async note => {
          const tracked = await go('/', `article.mission-card[data-mission-key="${T.you}"] span.mission-line-text`);
          const trackless = await go('/', `article.mission-card[data-mission-key="${T.trackless}"] span.mission-line-text`);
          note(`tracked to ${tracked.landed}, trackless to ${trackless.landed}`);
          assert.deepEqual([tracked.landed, trackless.landed], [`/track/${T.you}`, `/track/${T.trackless}`]);
        });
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
        await row(`a press at ${width}px on the round's bar opens the track page, and on Flow's trackless count the Missions tab`, async note => {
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
      await row('live: a step moved through the daemon\'s route redraws the card\'s bar and one line, the track page and the Flow line, its arrows leaving with it into the stack, with no reload', async note => {
        const card = `article.mission-card[data-mission-key="${T.agent}"]`;
        const onCard = await moved('/', 'memory', `(function () {
          var line = document.querySelector('${card} a.mission-line'), done = document.querySelector('${card} .track-done');
          return line && line.textContent === '10 of 11 · Access window' && done && done.textContent === '9' ? line.textContent : null;
        })()`, 'the card\'s repaint');
        note(`card: "${onCard}"`);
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
