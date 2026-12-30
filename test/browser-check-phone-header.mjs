// Real-browser check for the round page's phone header (ADR.md entries 40, 59, 152). At
// 560px wide and under the header is one solid row that stays: the mark in the left corner,
// going where it always went, the Outline button, the board's title on one line over the
// round's state line (its label, then its state, the deadline while it is awaited), and a ⋯ button in the top right opens a
// menu holding Comment (where the header has it), the theme control, Download round and the board's and thread's
// ids, by keyboard as by touch. Under it a row that scrolls away holds the button of the
// list of rounds, where the work has two or more. No countdown shows anywhere else, and nothing fixed lies
// over a card save that row, the send bar and Back to top;
// a read-only page has no home button; a link to an anchor inside a stage lands its target
// just under the row. A full-page round pads
// its mock under the two buttons, and they leave while the mock's own full-size view is
// open. At 1280 the header keeps its title and its controls while the page scrolls.
//
// Layout, hit-testing and focus, which the DOM stand-in has none of (QUIRKS.md "The DOM
// stand-in's ceilings").
//
// NOT wired into test/run.mjs's `checks` array, on purpose: that suite has to pass on a
// machine with no Chrome installed. Run this one by hand:
//
//   node test/browser-check-phone-header.mjs

import assert from 'node:assert/strict';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { sessionToken } from '../src/secret.mjs';
import { repoRoot, runMain, sleep } from './support.mjs';
import {
  clickAt, copyArchive, evalIn, FIXED_TOP_EXPR, guardRun, openPhone, openTab, postJson, pressKey, requireChrome, row, startScratchDaemon, withChrome,
} from './browser-support.mjs';

guardRun('browser-check-phone-header', { deadlineMs: 180000 });

const TITLE = 'Doc batch: scope and hit list: ready to build';
const ROUND_TITLE = 'Doc batch: the scope, the hit list and the landing brief';
const MOCK = readFileSync(path.join(repoRoot, 'test', 'fixtures', 'lens-mock.html'), 'utf8');
const PARA = 'A paragraph long enough to wrap over several lines of a phone, so the round runs well past one screen. ';
const QUESTION = { kind: 'question', prompt: 'Ship it?', widget: 'single', options: [{ label: 'Yes' }, { label: 'No' }] };
const COUNTDOWN = /^\d+m left$/;
const LINK_MOCK = '<p><a id="toc" href="#target" style="display:inline-block;padding:12px">To the target</a></p>'
  + '<div style="height:360px"></div><h2 id="target" style="margin:0">Target</h2><div style="height:60px"></div>';
/** Stands in for the clipboard, the page's one way out to the system: what the
 * clipboard API is given, or with `api` false no API and what `execCommand('copy')`
 * finds selected, lands in `window.__copied`. */
const CLIPBOARD_STAND_IN = api => `(function () {
  window.__copied = null;
  var clip = ${api} ? { writeText: function (text) { window.__copied = text; return Promise.resolve(); } } : undefined;
  Object.defineProperty(Navigator.prototype, 'clipboard', { get: function () { return clip; }, configurable: true });
  document.execCommand = function (cmd) {
    var f = document.activeElement;
    window.__copied = cmd + ': ' + f.value.slice(f.selectionStart, f.selectionEnd);
    return true;
  };
})()`;

/** What the top of the page draws: the header, its title and state line, the two corner
 * buttons, the first card, and every element on screen whose own text is a countdown. */
const TOP_EXPR = `(function () {
  document.documentElement.style.scrollBehavior = 'auto';
  function box(el) {
    if (!el) return null;
    var r = el.getBoundingClientRect();
    return { x: Math.round(r.left), y: Math.round(r.top), r: Math.round(r.right), b: Math.round(r.bottom),
      w: Math.round(r.width), h: Math.round(r.height), shown: el.checkVisibility({ checkVisibilityCSS: true, opacityProperty: true }),
      position: getComputedStyle(el).position };
  }
  var h1 = document.querySelector('.board-head h1');
  var lh = parseFloat(getComputedStyle(h1).lineHeight);
  var counting = [].slice.call(document.querySelectorAll('body *')).filter(function (el) {
    var own = [].slice.call(el.childNodes).filter(function (n) { return n.nodeType === 3; }).map(function (n) { return n.textContent; }).join('').trim();
    if (!/^\\d+m left$/.test(own) || !el.checkVisibility({ checkVisibilityCSS: true, opacityProperty: true })) return false;
    var r = el.getBoundingClientRect();
    return r.bottom > 0 && r.top < innerHeight && r.width > 0;
  }).map(function (el) { return el.className || el.tagName; });
  var fixedTop = ${FIXED_TOP_EXPR};
  return {
    innerW: innerWidth, scrollW: document.documentElement.scrollWidth, scrollY: scrollY,
    head: box(document.querySelector('header.board-head')),
    title: Object.assign(box(h1), { lines: Math.round(h1.getBoundingClientRect().height / lh), clipped: h1.scrollHeight > h1.clientHeight + 1 }),
    line: box(document.querySelector('.head-round')),
    label: document.querySelector('.head-round-label').textContent,
    state: document.querySelector('.head-round-state').textContent,
    home: box(document.querySelector('a.back-to-index')),
    homeHref: document.querySelector('a.back-to-index').getAttribute('href'),
    more: box(document.querySelector('button.corner-more-btn')),
    card: box(document.querySelector('.round-current .block')),
    rounds: box(document.querySelector('.rounds-row button.rounds-open')),
    counting: counting, fixedTop: fixedTop,
  };
})()`;

/** The ⋯ menu as it stands: open or not, the focused element, and each item a screen
 * reader is offered (role, name, checked state). */
const MENU_EXPR = `(function () {
  var menu = document.querySelector('div.corner-menu');
  var focus = document.activeElement;
  return {
    open: !menu.hidden && menu.checkVisibility({ checkVisibilityCSS: true }),
    expanded: document.querySelector('button.corner-more-btn').getAttribute('aria-expanded'),
    role: menu.getAttribute('role'),
    focus: focus ? (focus.matches('button.corner-more-btn') ? 'more' : (focus.closest('.corner-menu') ? focus.textContent.replace(/\\s+/g, ' ').trim() : focus.tagName.toLowerCase())) : null,
    items: [].slice.call(menu.querySelectorAll('[role^="menuitem"]')).filter(function (el) {
      return el.checkVisibility({ checkVisibilityCSS: true });
    }).map(function (el) {
      var r = el.getBoundingClientRect();
      return { role: el.getAttribute('role'), name: el.textContent.replace(/\\s+/g, ' ').trim(), checked: el.getAttribute('aria-checked'), disabled: el.disabled, h: Math.round(r.height), inWindow: r.left >= 0 && r.right <= innerWidth };
    }),
    theme: document.documentElement.getAttribute('data-theme') || 'system',
    commenting: document.body.classList.contains('comment-mode'),
  };
})()`;

/** The first class of every outermost fixed or sticky element drawn over a card of the
 * round in view, at the page's scroll as it stands. */
const OVER_CARDS_EXPR = `(function () {
  var cards = [].slice.call(document.querySelectorAll('.round-current .block')).map(function (el) { return el.getBoundingClientRect(); });
  function pinned(el) { var p = getComputedStyle(el).position; return p === 'fixed' || p === 'sticky'; }
  return [].slice.call(document.querySelectorAll('body *')).filter(function (el) {
    if (!pinned(el) || !el.checkVisibility({ checkVisibilityCSS: true, opacityProperty: true })) return false;
    for (var p = el.parentElement; p && p !== document.body; p = p.parentElement) if (pinned(p)) return false;
    var r = el.getBoundingClientRect();
    if (r.width < 1 || r.height < 1 || r.bottom <= 0 || r.top >= innerHeight) return false;
    return cards.some(function (c) { return r.left < c.right && r.right > c.left && r.top < c.bottom && r.bottom > c.top; });
  }).map(function (el) { return el.classList[0] || el.tagName.toLowerCase(); });
})()`;
const OVER_CARDS_ALLOWED = ['board-head', 'back-to-index', 'outline-open', 'corner-more-btn', 'send-bar', 'back-to-top'];

/** With CLAUDE_BOARD_PHONE_HEADER_KEEP set to a folder, a screenshot of the tab there. */
async function keep(tab, name) {
  const dir = process.env.CLAUDE_BOARD_PHONE_HEADER_KEEP;
  if (!dir) return;
  mkdirSync(dir, { recursive: true });
  const { data } = await tab.sp('Page.captureScreenshot', { format: 'png' });
  writeFileSync(path.join(dir, `${name}.png`), Buffer.from(data, 'base64'));
}

function assertCorners(m, note, what) {
  note(`${what}: home ${m.home.w}x${m.home.h} at ${m.home.x},${m.home.y}; ⋯ ${m.more.w}x${m.more.h} at ${m.more.x},${m.more.y}`);
  for (const [name, b] of [['home', m.home], ['⋯', m.more]]) {
    assert.equal(b.position, 'fixed', `${name} floats`);
    assert.equal(b.shown, true, `${name} shows`);
    assert.ok(b.w >= 44 && b.h >= 44, `${name} is at least 44px square`);
    assert.ok(b.y >= 0 && b.y <= 16, `${name} sits in the top edge`);
  }
  assert.ok(m.home.x <= 16, 'home sits in the left corner');
  assert.ok(m.more.r >= m.innerW - 16 && m.more.r <= m.innerW, '⋯ sits in the right corner');
}

async function main() {
  requireChrome('browser-check-phone-header');
  const daemon = await startScratchDaemon('cb-phone-header');
  try {
    const port = await daemon.port();
    const origin = `http://127.0.0.1:${port}`;
    const post = body => postJson(`${origin}/api/board`, body, daemon.secret);
    const urlOf = created => `${origin}${new URL(created.url).pathname}`;

    const first = await post({ title: TITLE, blocks: [QUESTION] });
    await postJson(`${origin}/api/board/${first.boardId}/submit`, { round: 1, action: 'send', answers: [], comments: [] }, daemon.secret);
    const round = await post({
      boardId: first.boardId, title: ROUND_TITLE, wait: true,
      blocks: [
        { kind: 'markdown', text: PARA.repeat(6) },
        { kind: 'html', html: '<p style="padding:12px">A stage, so the round is commentable.</p>' },
        QUESTION,
        { kind: 'markdown', text: PARA.repeat(12) },
      ],
    });
    const roundUrl = urlOf(round);
    const page = await post({ title: TITLE, wait: true, blocks: [{ id: 'h1', kind: 'html', html: MOCK }] });
    const pageUrl = urlOf(page);
    const landing = await post({ title: TITLE, wait: true, blocks: [QUESTION, { kind: 'html', page: 'landing', html: '<p style="padding:12px">A stage under the header\'s Comment.</p>' }, { kind: 'markdown', text: PARA.repeat(12) }] });
    const linked = await post({ title: TITLE, blocks: [{ kind: 'html', html: LINK_MOCK }, ...Array(6).fill({ kind: 'markdown', text: PARA.repeat(6) })] });
    const linkedUrl = urlOf(linked);

    await withChrome({ tag: 'cb-phone-header' }, async ({ send, onEvent }) => {
      const cookie = sessionToken(daemon.secret);

      for (const [what, open] of [
        ['390 by 844', () => openPhone(send, onEvent, roundUrl, cookie)],
        ['320 by 640', () => openPhone(send, onEvent, roundUrl, cookie, { width: 320, height: 640 })],
      ]) {
        await row(`at ${what} the round page's header is one solid row that stays: home, the Outline button, the title over the round's state line, and ⋯, and no countdown shows but the state line's`, async note => {
          const tab = await open();
          try {
            const rest = await tab.evalPage(TOP_EXPR);
            note(`at rest: title ${rest.title.lines} line(s)${rest.title.clipped ? ', clamped' : ''}; state line "${rest.label}", "${rest.state}"; first card at ${rest.card.y}px; fixed at the top: ${rest.fixedTop.join(', ')}`);
            assert.equal(rest.scrollW, rest.innerW, 'the page scrolls nothing sideways');
            assert.equal(rest.head.position, 'sticky');
            assert.deepEqual([rest.title.lines, rest.title.clipped], [1, true], 'setup: a title longer than its line');
            assert.ok(rest.title.x >= rest.home.r && rest.title.r <= rest.more.x, 'the title sits between the corner buttons');
            assert.deepEqual([rest.label, COUNTDOWN.test(rest.state)], ['Round 2', true], 'the round\'s number joins its state, the deadline');
            await keep(tab, `round-${rest.innerW}-rest`);
            assert.equal(rest.line.shown, true);
            assert.deepEqual(rest.counting, ['head-round-state'], 'the state line is the one countdown on screen');
            assert.equal(rest.homeHref, '/', 'home goes where the logo goes');
            assertCorners(rest, note, 'at rest');
            assert.ok(rest.rounds.shown && rest.rounds.h >= 44 && rest.rounds.y >= rest.head.b && rest.rounds.b <= rest.card.y, `the button of the list of rounds stands 44px tall between the header and the first card: ${JSON.stringify(rest.rounds)}`);
            if (rest.innerW === 390) assert.ok(rest.card.y <= 130, `the first card starts within 130px of the top (at ${rest.card.y}px)`);

            await tab.evalPage('window.scrollTo(0, 600)');
            await tab.quiet();
            const down = await tab.evalPage(TOP_EXPR);
            note(`scrolled to ${down.scrollY}px: title bottom ${down.title.b}px, state line bottom ${down.line.b}px`);
            assert.equal(down.scrollY, 600, 'setup: the round scrolls');
            assert.deepEqual([down.title.y, down.title.b, down.line.b], [rest.title.y, rest.title.b, rest.line.b], 'the title and the state line stay');
            assert.deepEqual(down.counting, ['head-round-state']);
            assert.equal(down.rounds.y, rest.rounds.y - 600, 'the button of the list of rounds goes with the page');
            assertCorners(down, note, 'scrolled');
            await keep(tab, `round-${rest.innerW}-scrolled`);
            assert.deepEqual([down.home.x, down.home.y, down.more.x, down.more.y], [rest.home.x, rest.home.y, rest.more.x, rest.more.y], 'the corner buttons stay put');
          } finally {
            await tab.close();
          }
        });
      }

      await row('at 390 by 844 nothing fixed lies over the round\'s cards save the header and its buttons, the send bar and Back to top', async note => {
        const tab = await openPhone(send, onEvent, roundUrl, cookie);
        try {
          const seen = new Set();
          const height = await tab.evalPage(`document.documentElement.style.scrollBehavior = 'auto'; document.documentElement.scrollHeight`);
          for (let y = 0; y < height; y += 300) {
            await tab.evalPage(`window.scrollTo(0, ${y})`);
            await tab.quiet();
            for (const name of await tab.evalPage(OVER_CARDS_EXPR)) seen.add(name);
          }
          note(`scrolled through ${height}px; over the cards: ${[...seen].join(', ')}`);
          assert.ok(seen.has('board-head') && seen.has('send-bar'), 'setup: both bars pass over the cards');
          assert.deepEqual([...seen].filter(name => !OVER_CARDS_ALLOWED.includes(name)), [], 'nothing else fixed lies over a card');
        } finally {
          await tab.close();
        }
      });

      await row('at 390 a round\'s file opened from disk floats a live ⋯ offering the board and thread ids, and no home button, having no home to go to', async note => {
        const { pageUrl: savedUrl } = copyArchive(path.join(daemon.home, 'pages'), round.boardId, 'cb-phone-header');
        const tab = await openPhone(send, onEvent, savedUrl, cookie);
        try {
          const m = await tab.evalPage(TOP_EXPR);
          assert.equal(await tab.evalPage(`document.body.classList.contains('readonly')`), true, 'setup: the saved copy is read-only');
          assert.deepEqual([m.home.shown, m.more.shown], [false, true]);
          await clickAt(tab, { x: m.more.x + m.more.w / 2, y: m.more.y + m.more.h / 2 });
          const opened = await tab.evalPage(MENU_EXPR);
          note(`items: ${opened.items.map(i => i.name).join(', ')}`);
          assert.equal(opened.open, true, 'a press on ⋯ opens the menu');
          const thread = await tab.evalPage(`JSON.parse(document.querySelector('script#board-data').textContent).thread`);
          assert.deepEqual(opened.items.slice(-2).map(i => [i.name, i.disabled]), [[`Board ${round.boardId}`, false], [`Thread ${thread}`, false]], 'the id items are on offer');
        } finally {
          await tab.close();
        }
      });

      await row('at 390 by 844 a link to an anchor inside a stage scrolls the board so its target lands just under the corner buttons', async note => {
        const tab = await openPhone(send, onEvent, linkedUrl, cookie);
        try {
          await tab.sp('Target.setAutoAttach', { autoAttach: true, waitForDebuggerOnStart: false, flatten: true });
          let frame = null;
          for (let n = 0; n < 40 && !frame; n++) {
            const { targetInfos } = await send('Target.getTargets');
            for (const t of targetInfos.filter(t => t.type === 'iframe')) {
              const { sessionId } = await send('Target.attachToTarget', { targetId: t.targetId, flatten: true });
              if (await evalIn(send, sessionId, `!!document.getElementById('toc')`)) frame = sessionId;
            }
            if (!frame) await sleep(100);
          }
          assert.ok(frame, 'setup: the stage holds the link');
          await tab.until(`document.querySelector('.round-current iframe.html-stage').getBoundingClientRect().height >= 430`, 'the stage fitting its content');
          await tab.quiet();
          const where = async () => {
            const box = await tab.evalPage(`(function () {
              var f = document.querySelector('.round-current iframe.html-stage'), r = f.getBoundingClientRect();
              var corners = [document.querySelector('a.back-to-index'), document.querySelector('button.corner-more-btn')].map(function (el) { return el.getBoundingClientRect().bottom; });
              return { top: r.top + f.clientTop, scrollY: scrollY, room: document.documentElement.scrollHeight - innerHeight, corners: Math.max.apply(null, corners) };
            })()`);
            const inFrame = JSON.parse(await evalIn(send, frame, `JSON.stringify({ target: document.getElementById('target').getBoundingClientRect().top, toc: document.getElementById('toc').getBoundingClientRect() })`));
            return { ...box, target: box.top + inFrame.target, toc: { x: inFrame.toc.left + inFrame.toc.width / 2, y: box.top + inFrame.toc.top + inFrame.toc.height / 2 } };
          };
          const before = await where();
          assert.ok(before.room > before.target, `setup: the board can scroll the target to the top (${JSON.stringify(before)})`);
          await clickAt(tab, before.toc);
          let after = before;
          for (let n = 0, still = 0; n < 60 && still < 4; n++) {
            await sleep(100);
            const now = await where();
            still = now.scrollY === after.scrollY && now.scrollY !== before.scrollY ? still + 1 : 0;
            after = now;
          }
          note(`the target at ${Math.round(before.target)}px, then ${Math.round(after.target)}px after the board scrolled ${before.scrollY} -> ${after.scrollY}; the corner buttons end at ${Math.round(after.corners)}px`);
          assert.ok(after.scrollY > before.scrollY, 'the board scrolled to the target');
          assert.ok(after.target >= after.corners && after.target <= after.corners + 16, `the target lands just under the corner buttons, not at ${Math.round(after.target)}px`);
        } finally {
          await tab.close();
        }
      });

      await row('at 390 a round whose mock has its own Comment button has none in the ⋯ menu: the button is 44px tall in the bar over the mock, a tap turns the mode on and nothing scrolls sideways', async note => {
        const tab = await openPhone(send, onEvent, roundUrl, cookie);
        try {
          const own = () => tab.evalPage(`(function () {
            var b = document.querySelector('.round-current .html-block .comment-btn'), r = b.getBoundingClientRect(), f = document.querySelector('.round-current .html-block .stage-wrap').getBoundingClientRect();
            return { x: r.left, y: r.top, w: r.width, h: r.height, b: r.bottom, r: r.right, frame: f.top, pressed: b.getAttribute('aria-pressed'), forms: document.querySelectorAll('.comment-form.open').length, scrollW: document.documentElement.scrollWidth, innerW: innerWidth };
          })()`);
          await tab.evalPage(`document.querySelector('.round-current .html-block').scrollIntoView({ block: 'center', behavior: 'instant' })`);
          await tab.quiet();
          const m = await own();
          note(JSON.stringify(m));
          assert.ok(m.h >= 44 && m.w >= 44 && m.r <= m.innerW && m.b <= m.frame, JSON.stringify(m));
          await clickAt(tab, { x: m.x + m.w / 2, y: m.y + m.h / 2 });
          const on = await own();
          assert.deepEqual([m.pressed, on.pressed, on.forms, on.scrollW], ['false', 'true', 0, on.innerW]);
          await keep(tab, 'own-comment');
          await tab.evalPage(`document.querySelector('button.corner-more-btn').click()`);
          assert.deepEqual((await tab.evalPage(MENU_EXPR)).items.map(i => i.name).slice(0, 2), ['Theme: System', 'Download round']);
        } finally {
          await tab.close();
        }
      });

      await row('at 390 the ⋯ menu of a landing holds Comment, the theme control, Download round and the board and thread ids, reached by Tab and Enter, with menu roles, walked by the arrows, Home and End, copies an id on Enter with or without the clipboard API, and closes on Escape, Tab out of it or a press outside', async note => {
        const tab = await openPhone(send, onEvent, urlOf(landing), cookie);
        try {
          await tab.evalPage(`document.activeElement && document.activeElement.blur()`);
          const path = [];
          for (let n = 0; n < 4; n++) {
            await pressKey(tab, 'Tab');
            const at = (await tab.evalPage(MENU_EXPR)).focus;
            path.push(at);
            if (at === 'more') break;
          }
          note(`Tab from the top: ${path.join(' -> ')}`);
          assert.equal(path[path.length - 1], 'more', 'Tab reaches ⋯');

          await pressKey(tab, 'Enter');
          const opened = await tab.evalPage(MENU_EXPR);
          note(`items: ${opened.items.map(i => `${i.role} "${i.name}"`).join(', ')}`);
          assert.deepEqual([opened.open, opened.expanded, opened.role], [true, 'true', 'menu'], 'Enter opens it as a menu');
          assert.deepEqual(opened.items.map(i => [i.role, i.name]), [
            ['menuitemcheckbox', 'Comment'],
            ['menuitem', 'Theme: System'],
            ['menuitem', 'Download round'],
            ['menuitem', `Board ${landing.boardId}`],
            ['menuitem', `Thread ${await tab.evalPage(`JSON.parse(document.querySelector('script#board-data').textContent).thread`)}`],
          ]);
          assert.ok(opened.items.every(i => i.h >= 44 && i.inWindow), 'each item at least 44px tall and inside the window');
          assert.equal(opened.focus, 'Comment', 'the first item takes the focus');
          await keep(tab, 'menu-open');

          const visited = [opened.focus];
          for (let n = 1; n < opened.items.length; n++) {
            await pressKey(tab, 'Tab');
            visited.push((await tab.evalPage(MENU_EXPR)).focus);
          }
          assert.deepEqual(visited, opened.items.map(i => i.name), 'Tab walks every item in order');
          await pressKey(tab, 'Tab');
          const left = await tab.evalPage(MENU_EXPR);
          assert.deepEqual([left.open, left.expanded], [false, 'false'], 'Tab past the last item leaves the menu and closes it');
          await tab.evalPage(`document.querySelector('button.corner-more-btn').focus()`);
          await pressKey(tab, 'Enter');

          await pressKey(tab, 'Escape');
          const closed = await tab.evalPage(MENU_EXPR);
          assert.deepEqual([closed.open, closed.expanded, closed.focus], [false, 'false', 'more'], 'Escape closes it and hands the focus back to ⋯');

          await pressKey(tab, 'Enter');
          await pressKey(tab, 'Enter');
          const commenting = await tab.evalPage(MENU_EXPR);
          assert.deepEqual([commenting.commenting, commenting.open], [true, false], 'Enter on Comment turns comment mode on and closes the menu');
          await pressKey(tab, 'Enter');
          const reopened = await tab.evalPage(MENU_EXPR);
          assert.equal(reopened.items[0].checked, 'true', 'Comment reads checked');

          await tab.evalPage(`document.querySelector('.corner-menu [data-proxy="button#theme-toggle"]').focus()`);
          await pressKey(tab, 'Enter');
          const themed = await tab.evalPage(MENU_EXPR);
          note(`theme: ${opened.theme} -> ${themed.theme}, item "${themed.items[1].name}"`);
          assert.notEqual(themed.theme, opened.theme, 'Enter on the theme item switches the theme');
          assert.equal(themed.items[1].name, `Theme: ${themed.theme[0].toUpperCase()}${themed.theme.slice(1)}`, 'and it names the new one');
          assert.equal(themed.open, true, 'the menu stays open for another switch');

          const keyed = [];
          for (const key of ['End', 'Home', 'ArrowDown', 'ArrowUp']) {
            await pressKey(tab, key);
            keyed.push((await tab.evalPage(MENU_EXPR)).focus);
          }
          const names = themed.items.map(i => i.name);
          assert.deepEqual(keyed, [names[4], names[0], names[1], names[0]], 'End, Home and the arrows move through the items');

          await tab.evalPage(CLIPBOARD_STAND_IN(true));
          await pressKey(tab, 'End');
          await pressKey(tab, 'ArrowUp');
          await pressKey(tab, 'Enter');
          const copiedBoard = await tab.evalPage(MENU_EXPR);
          assert.equal(copiedBoard.items[3].name, `Copied ${landing.boardId}`, 'Enter on the Board item says Copied');
          assert.equal(await tab.evalPage('window.__copied'), landing.boardId, 'and the clipboard is given the board id');
          await sleep(1300);
          assert.equal((await tab.evalPage(MENU_EXPR)).items[3].name, `Board ${landing.boardId}`, 'the label comes back');

          await tab.evalPage(CLIPBOARD_STAND_IN(false));
          await pressKey(tab, 'ArrowDown');
          await pressKey(tab, 'Enter');
          const copiedThread = await tab.evalPage(MENU_EXPR);
          const thread = await tab.evalPage(`JSON.parse(document.querySelector('script#board-data').textContent).thread`);
          assert.equal(copiedThread.items[4].name, `Copied ${thread}`, 'with no clipboard API the Thread item still says Copied');
          assert.equal(await tab.evalPage('window.__copied'), `copy: ${thread}`, 'and its fallback copies the thread id, selected');

          await clickAt(tab, { x: 195, y: 600 });
          const outside = await tab.evalPage(MENU_EXPR);
          assert.deepEqual([outside.open, outside.expanded], [false, 'false'], 'a press outside closes it');
        } finally {
          await tab.close();
        }
      });

      await row('at 390 a full-page round pads its mock under the corner buttons, its title leaves as the mock scrolls, and the buttons leave while the mock\'s full-size view is open', async note => {
        const frames = [];
        const tab = await openPhone(send, onEvent, pageUrl, cookie);
        try {
          await tab.sp('Target.setAutoAttach', { autoAttach: true, waitForDebuggerOnStart: false, flatten: true });
          const { targetInfos } = await send('Target.getTargets');
          for (const t of targetInfos.filter(t => t.type === 'iframe')) {
            const { sessionId } = await send('Target.attachToTarget', { targetId: t.targetId, flatten: true });
            if (await evalIn(send, sessionId, `!!document.querySelector('[data-mock="lens"]')`)) frames.push(sessionId);
          }
          assert.equal(frames.length, 1, 'setup: one stage holds the mock');
          const stage = expr => evalIn(send, frames[0], expr);
          await tab.until(`document.body.classList.contains('page-board')`, 'the page board');
          let mockTop = 0;
          for (let n = 0; n < 40 && mockTop < 1; n++) {
            mockTop = await stage(`parseFloat(getComputedStyle(document.body).paddingTop)`);
            if (mockTop < 1) await sleep(100);
          }
          const firstTop = await stage(`Math.round(document.body.firstElementChild.getBoundingClientRect().top)`);
          const frameTop = await tab.evalPage(`Math.round(document.querySelector('.round-current iframe.html-stage').getBoundingClientRect().top)`);
          const rest = await tab.evalPage(TOP_EXPR);
          note(`the mock pads ${mockTop}px; its first element at ${frameTop + firstTop}px; the corner buttons end at ${Math.max(rest.home.b, rest.more.b)}px; state line "${rest.label}", "${rest.state}"`);
          assertCorners(rest, note, 'at rest');
          await keep(tab, 'page-rest');
          assert.ok(frameTop + firstTop >= Math.max(rest.home.b, rest.more.b), 'the mock starts below the corner buttons');
          assert.equal(rest.title.shown, true, 'the title shows at rest');
          assert.deepEqual(rest.counting, ['head-round-state'], 'the state line is the one countdown on screen');

          await stage('window.scrollTo(0, 300)');
          await tab.until(`document.body.classList.contains('stage-scrolled')`, 'the mock scrolling');
          await sleep(400);
          const scrolled = await tab.evalPage(TOP_EXPR);
          assert.deepEqual([scrolled.title.shown, scrolled.line.shown], [false, false], 'the title and the state line leave as the mock scrolls');
          assertCorners(scrolled, note, 'scrolled');
          await stage('window.scrollTo(0, 0)');
          await tab.until(`!document.body.classList.contains('stage-scrolled')`, 'the mock back at its top');

          await stage(`document.getElementById('lens').showModal()`);
          await tab.until(`document.querySelector('.round-current .html-block.stage-modal')`, 'the board hearing of the full-size view');
          const hidden = await tab.evalPage(TOP_EXPR);
          assert.deepEqual([hidden.home.shown, hidden.more.shown], [false, false], 'both buttons leave while the view is open');
          await stage(`document.getElementById('lens').close()`);
          await tab.until(`!document.querySelector('.round-current .html-block.stage-modal')`, 'the board hearing the view closed');
          const back = await tab.evalPage(TOP_EXPR);
          assert.deepEqual([back.home.shown, back.more.shown], [true, true], 'and come back once it closes');
        } finally {
          await tab.close();
        }
      });

      await row('at 1280 the header keeps its title, its ids and its controls while the page scrolls', async note => {
        const tab = await openTab(send, onEvent, roundUrl, cookie, { width: 1280, height: 900, theme: 'dark', expr: '1' });
        try {
          const read = () => tab.evalPage(`(function () {
            function shown(sel) { var el = document.querySelector(sel); return !!el && el.checkVisibility({ checkVisibilityCSS: true }); }
            return {
              position: getComputedStyle(document.querySelector('header.board-head')).position,
              controls: ['button#theme-toggle', '.board-head .meta', '.round-current .round-chips'].map(shown),
              comments: ['button#comment-mode-toggle', '.round-current .html-block .comment-btn'].map(shown),
              phone: ['.head-round', '.corner-more', 'div.corner-menu'].map(shown),
              home: document.querySelector('a.back-to-index').getBoundingClientRect().width,
              condensed: document.body.classList.contains('stage-scrolled'),
            };
          })()`);
          const rest = await read();
          await tab.evalPage(`document.documentElement.style.scrollBehavior = 'auto'; window.scrollTo(0, 800)`);
          await tab.quiet();
          const down = await read();
          note(`at rest ${JSON.stringify(rest)}; scrolled ${JSON.stringify(down)}`);
          assert.equal(rest.position, 'sticky', 'the header is sticky');
          assert.deepEqual([rest.controls, rest.comments], [[true, true, true], [false, true]], 'its controls, ids and the chip line show, and Comment over the mock alone');
          assert.deepEqual(rest.phone, [false, false, false], 'the phone\'s state line and ⋯ do not');
          assert.equal(rest.home, 0, 'the mark stands in the outline beside it');
          assert.deepEqual([down.condensed, down.position, down.controls.slice(0, 2)], [false, 'sticky', [true, true]]);
          assert.deepEqual(down.phone, [false, false, false]);
        } finally {
          await tab.close();
        }
      });
    });
  } finally {
    await daemon.stop();
  }
}

await runMain(null, main, { failText: n => `${n} row(s) FAILED` });
console.log('\nall rows ok');
