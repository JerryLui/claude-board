// Real-browser check for full size (src/full-size.mjs), at 390 and 1288px in the light and the
// dark theme: each kind of picture beside a question fills the window under its bar, nothing is
// cut and nothing scrolls sideways, every text of the bar and the list clears 4.5:1, and a
// phone's targets are 44px. The keys work after a real click inside a mock, in either kind of
// focus; a part is gone to in the mock's own scroll and in an inner pane's; Esc comes back with
// the mock still loaded, on what the reader had at the top; a diagram zooms and pans; a comment
// is pinned where the click was; and a strip's screens, in a landing, come back the same way, as do
// a mock and a diagram standing alone.
// Layout, focus in a frame, scrolling and the top layer are what the DOM stand-in has none of
// (QUIRKS.md "The DOM stand-in's ceilings"): test/check-full-size.mjs holds which picture, which
// part and which question.
//
// NOT wired into test/run.mjs's `checks` array, on purpose: that suite has to pass on a
// machine with no Chrome installed. Run this one by hand, with CLAUDE_BOARD_FULL_KEEP set to a
// folder to keep a screenshot of every view:
//
//   node test/browser-check-full-size.mjs

import assert from 'node:assert/strict';
import { mkdirSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { crc32, deflateSync } from 'node:zlib';
import { sessionToken } from '../src/secret.mjs';
import { NUMBER_OFF, runMain, waitFor } from './support.mjs';
import { clickAt, evalIn, guardRun, openPhone, openTab, postJson, pressKey, requireChrome, row, startScratchDaemon, withChrome } from './browser-support.mjs';

guardRun('browser-check-full-size', { deadlineMs: 300000 });

const VIEWS = [390, 1288].flatMap(width => ['light', 'dark'].map(theme => ({ width, height: width === 390 ? 844 : 900, theme })));

const TEXT = 'Every copy has a row: where it stands, who has it and who asked for it last. ';
const sections = (n, tag) => Array.from({ length: n }, (_, i) => `<${tag}><h2>Part ${i + 1}</h2><p>${TEXT.repeat(9)}</p></${tag}>`).join('');
const LOOK = '<style>*{box-sizing:border-box}body{margin:0;font:17px/1.6 system-ui;background:#f4f7fc;color:#16324a}main{padding:28px}h1{margin:0}</style>';
const PLAIN = `${LOOK}<main><h1>Rows</h1>${sections(8, 'section')}</main>`;
const MARKED = `${LOOK}<main><h1>Covers</h1>${['The top', 'The covers', 'The map', 'The foot'].map(n => `<div data-part="${n}"><h2>${n} of the page</h2><p>${TEXT.repeat(12)}</p></div>`).join('')}</main>`;
const PANED = `${LOOK}<style>body{display:grid;grid-template-columns:90px minmax(0,1fr);height:100vh}main{height:100vh;overflow:auto}aside{background:#16324a}</style><aside></aside><main><h1>Panes</h1>${sections(7, 'section')}</main>`;
/** A PNG a browser draws, `w` by `h`, in diagonal bands. */
function drawnPng(w, h) {
  const chunk = (type, data) => {
    const body = Buffer.concat([Buffer.from(type), data]);
    const out = Buffer.alloc(body.length + 8);
    out.writeUInt32BE(data.length, 0);
    body.copy(out, 4);
    out.writeUInt32BE(crc32(body), body.length + 4);
    return out;
  };
  const head = Buffer.alloc(13);
  head.writeUInt32BE(w, 0);
  head.writeUInt32BE(h, 4);
  head[8] = 8;
  const rows = Buffer.alloc(h * (w + 1));
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) rows[y * (w + 1) + 1 + x] = (x + y) % 160 < 80 ? 90 : 190;
  return `data:image/png;base64,${Buffer.concat([Buffer.from('89504e470d0a1a0a', 'hex'), chunk('IHDR', head), chunk('IDAT', deflateSync(rows)), chunk('IEND', Buffer.alloc(0))]).toString('base64')}`;
}
const PICTURE = drawnPng(1400, 900);
const BLOCKS = [
  { kind: 'question', prompt: 'Which shelf page should the library open on?', explainer: 'A borrower lands here from the search.', widget: 'choose-between-rendered-variants',
    options: [{ label: 'A. Rows', block: { kind: 'html', html: PLAIN } }, { label: 'B. A wall of covers with a long name', block: { kind: 'html', html: MARKED } }, { label: 'C. Two panes', block: { kind: 'html', html: PANED } }, { label: 'D. A flow', block: { kind: 'mermaid', text: 'flowchart LR\n  a[Search] --> b[Shelf]\n  b --> c[Loan]\n  c --> d[Return]\n  d --> b' } }],
    today: { html: `${LOOK}<main><h1>Today</h1><p>${TEXT}</p></main>` } },
  { kind: 'question', prompt: 'When is a book lost?', widget: 'multi', options: [{ label: 'After 30 days' }, { label: 'The short call', preview: 'shelf.find(id)' }],
    context: [{ kind: 'markdown', text: `# The three cases\n\n${TEXT.repeat(20)}\n\n## Late\n\n${TEXT.repeat(30)}\n\n## Lost\n\n${TEXT.repeat(30)}` }, { kind: 'code', lang: 'js', text: Array.from({ length: 90 }, (_, i) => `const day${i} = shelf.days(${i});`).join('\n') }, { kind: 'markdown', text: '![The photo](/shelf.png)' }] },
];
const ALONE = [
  { kind: 'markdown', text: TEXT.repeat(6) }, { kind: 'html', title: 'The shelf page', summary: 'What a borrower sees.', html: PLAIN },
  { kind: 'mermaid', title: 'How a loan works', text: 'flowchart LR\n  a[Search] --> b[Shelf]\n  b --> c[Loan]\n  c --> d[Return]' }, { kind: 'markdown', text: TEXT.repeat(40) },
];
const LANDING = [
  { kind: 'html', page: 'landing', title: 'Top', html: '<header class="hero" data-part="The result"><h1>A lost book no longer blocks the shelf</h1></header>' },
  { kind: 'strip', title: 'The screens', shots: [
    { title: 'The shelf', after: { kind: 'html', html: PLAIN } },
    { title: 'The desk', summary: 'The desk has a list.', after: { kind: 'html', html: MARKED }, before: { kind: 'html', html: `${LOOK}<main><h1>The old desk</h1><p>${TEXT.repeat(20)}</p></main>` } },
    { title: 'The door', after: { kind: 'html', html: `${LOOK}<main><h1>Door</h1></main>` } }] },
  { kind: 'question', prompt: 'Merge?', widget: 'single', options: [{ label: 'Merge' }, { label: 'Hold' }] },
];

const READ = `(function () {
  function shown(el) { return !!el && el.getClientRects().length > 0 && getComputedStyle(el).visibility !== 'hidden'; }
  function all(sel, from) { return [].slice.call((from || document).querySelectorAll(sel)).filter(shown); }
  function box(el) { var r = el.getBoundingClientRect(); return { x: r.left, y: r.top, r: r.right, b: r.bottom, w: r.width, h: r.height }; }
  var probe = document.createElement('canvas').getContext('2d', { willReadFrequently: true });
  function over(base, css) { probe.fillStyle = 'rgb(' + base.join(',') + ')'; probe.fillRect(0, 0, 1, 1); probe.fillStyle = css; probe.fillRect(0, 0, 1, 1); return [].slice.call(probe.getImageData(0, 0, 1, 1).data, 0, 3); }
  function under(el) { var up = []; for (var n = el; n; n = n.parentElement) up.unshift(getComputedStyle(n).backgroundColor); return up.reduce(over, [255, 255, 255]); }
  function lum(c) { var v = c.map(function (x) { x /= 255; return x <= 0.03928 ? x / 12.92 : Math.pow((x + 0.055) / 1.055, 2.4); }); return 0.2126 * v[0] + 0.7152 * v[1] + 0.0722 * v[2]; }
  function ratio(el) { var bg = under(el), fg = over(bg, getComputedStyle(el).color), a = lum(fg), b = lum(bg); return (Math.max(a, b) + 0.05) / (Math.min(a, b) + 0.05); }
  var on = document.querySelector('.fs-on');
  var controls = all('.fs-bars button');
  var pic = on && (all('.ask-picture', on)[0] || all('.strip-shot', on)[0] || on);
  var frame = pic && pic.querySelector('iframe');
  return {
    on: document.body.classList.contains('full-size'), name: (document.querySelector('.fs-names [aria-current]') || {}).textContent,
    part: (document.querySelector('.fs-parts [aria-current]') || {}).textContent, parts: all('.fs-parts button').map(function (b) { return b.textContent; }),
    box: on && box(on), bar: on && box(document.querySelector('.fs-bar')), picture: pic && box(pic), frame: frame && box(frame),
    sideways: !!on && (on.scrollWidth > on.clientWidth + 1 || pic.scrollWidth > pic.clientWidth + 1 || document.documentElement.scrollWidth > window.innerWidth),
    low: controls.filter(function (b) { return !b.disabled && b.textContent.trim() && ratio(b) < 4.5; }).map(function (b) { return b.className + ' ' + b.textContent + ' ' + ratio(b).toFixed(2); }),
    small: controls.map(function (b) { var r = box(b); return [b.textContent.trim().slice(0, 20), Math.round(r.w), Math.round(r.h)]; }).filter(function (t) { return t[1] < 44 || t[2] < 44; }),
    out: all('.fs-bar > *').filter(function (el) { var r = box(el); var bar = box(document.querySelector('.fs-bar')); return r.x < 0 || r.r > window.innerWidth + 0.5 || r.y < bar.y || r.b > bar.b; }).map(function (el) { return el.className; }),
    under: [].slice.call(document.querySelectorAll('.board-shell, .board-shell *, .outline, .outline *')).filter(function (el) { return shown(el) && !(on && on.contains(el)); }).map(function (el) { return el.className; }),
    image: pic && pic.querySelector('.md-content img') && pic.querySelector('.md-content img').naturalWidth ? Math.round(pic.querySelector('.md-content img').getBoundingClientRect().width) : 0,
    y: window.pageYOffset, pick: (all('.fs-pick')[0] || {}).textContent, active: document.activeElement && (document.activeElement.className || document.activeElement.tagName),
  };
})()`;

async function main() {
  requireChrome('browser-check-full-size');
  const daemon = await startScratchDaemon('cb-full');
  try {
    const origin = `http://127.0.0.1:${await daemon.port()}`;
    const post = body => postJson(`${origin}/api/board`, body, daemon.secret);
    const { boardId } = await post({ title: 'Shelves: the grill', fresh: true, blocks: BLOCKS });
    const { boardId: landing } = await post({ title: 'Shelves: landing brief', fresh: true, blocks: LANDING });
    const cookie = sessionToken(daemon.secret);
    await withChrome({ tag: 'cb-full' }, async ({ send, onEvent }) => {
      const open = async (url, view) => {
        const tab = await (view.width === 390 ? openPhone(send, onEvent, url, cookie, { theme: view.theme }) : openTab(send, onEvent, url, cookie, { ...view, expr: '1' }));
        await tab.sp('Emulation.setFocusEmulationEnabled', { enabled: true });
        return tab;
      };
      const read = async tab => { await tab.quiet(); return tab.evalPage(READ); };
      const press = async (tab, sel, n = 0) => { await tab.evalPage(`document.querySelectorAll(${JSON.stringify(sel)})[${n}].click()`); return read(tab); };
      const key = async (tab, name) => { await pressKey(tab, name); return read(tab); };
      const keep = async (tab, name) => {
        const dir = process.env.CLAUDE_BOARD_FULL_KEEP;
        if (!dir) return;
        mkdirSync(dir, { recursive: true });
        await tab.sp('Emulation.setScrollbarsHidden', { hidden: false });
        const { data } = await tab.sp('Page.captureScreenshot', { format: 'png' });
        writeFileSync(path.join(dir, `${name}.png`), Buffer.from(data, 'base64'));
      };
      const settle = async (tab, holds, what) => { await waitFor(async () => holds(await read(tab)), { what }); return read(tab); };

      for (const view of VIEWS) {
        const phone = view.width === 390;
        const at = `${view.width} ${view.theme}`;
        await row(`at ${at}: every kind of picture fills the window under its bar, nothing cut or sideways, every text readable, and the rest of the page is off the screen`, async () => {
          const tab = await open(`${origin}/b/${boardId}`, view);
          try {
            // A text's image is the daemon's own file; here the page is handed one.
            await tab.evalPage(`document.querySelector('.md-content img').src = ${JSON.stringify(PICTURE)}`);
            for (const [step, count] of [[0, 5], [1, 4]]) {
              await press(tab, '.ask-step', step);
              await tab.until(step ? 'true' : `!!document.querySelector('pre.mermaid svg')`, 'the diagram drawn');
              let m = await press(tab, '.is-asked .ask-full');
              assert.equal(m.on, true, 'it opens');
              for (let i = 0; i < count; i++) {
                await new Promise(r => setTimeout(r, 250));
                m = await read(tab);
                await keep(tab, `${view.width}-${view.theme}-${step}-${i}`);
                const what = `question ${step + 1}, ${m.name}`;
                assert.ok(m.box.w > view.width - 260 && m.box.h > view.height - 190, `${what}: ${JSON.stringify(m.box)}`);
                assert.ok(m.box.y >= m.bar.b - 1, `${what}: the bar covers the picture`);
                assert.deepEqual([m.sideways, m.out, m.low, m.under], [false, [], [], []], what);
                if (m.name === 'The photo') assert.ok(m.image > (phone ? 300 : 1100), `${what}: the image is ${m.image}px wide`);
                if (phone) assert.deepEqual(m.small, [], `${what}: a target under 44px`);
                await key(tab, 'ArrowRight');
              }
              await key(tab, 'Escape');
            }
          } finally { await tab.close(); }
        });
      }

      // What the mock whose title is `h1` has at the top of what scrolls in it, `[heading, px]`,
      // and whether it is the document it was: a mark left on its window goes with a reload.
      const inMock = async (h1, expression) => {
        const { targetInfos } = await send('Target.getTargets');
        for (const { targetId } of targetInfos.filter(t => t.type === 'iframe')) {
          const { sessionId } = await send('Target.attachToTarget', { targetId, flatten: true });
          if (await evalIn(send, sessionId, `(document.querySelector('h1') || {}).textContent === ${JSON.stringify(h1)}`)) return evalIn(send, sessionId, expression);
        }
        throw new Error(`no mock titled ${h1}`);
      };
      const TOP = `(function () { var at = [].slice.call(document.querySelectorAll('h1, h2')).map(function (h) { return [h.textContent, Math.round(h.getBoundingClientRect().top)]; }).filter(function (h) { return h[1] > -40; })[0]; return at.concat(!!window.__mark); })()`;
      const wide = { width: 1288, height: 900, theme: 'light' };
      const middle = async tab => { const { frame } = await read(tab); await clickAt(tab, { x: Math.round(frame.x + frame.w / 2), y: Math.round(frame.y + frame.h / 2) }); };

      for (const view of VIEWS) {
        const at = `${view.width} ${view.theme}`;
        await row(`at ${at}: a mock and a diagram standing alone fill the window the same way, with no names; a comment is pinned where the click was, the mock scrolls inside, nothing under it moves, and Esc comes back to the same place`, async note => {
          // A board of its own each: the browser keeps what is not sent.
          const { boardId: alone } = await post({ title: 'Shelves: two pictures', fresh: true, blocks: ALONE });
          const tab = await open(`${origin}/b/${alone}`, view);
          try {
            for (const [what, sel, target] of [['mock', '.html-block', '.html-stage'], ['diagram', '.mermaid-block', '.lens-stage']]) {
              const under = `Math.round(document.querySelector('.round-current .markdown-block:last-of-type, .round-current > .block:nth-last-of-type(1)').getBoundingClientRect().top)`;
              await tab.until(`document.querySelector('${sel} .pull-out')${what === 'diagram' ? ` && document.querySelector('${sel} pre.mermaid svg')` : ''}`, `the ${what} drawn`);
              await tab.evalPage(`document.querySelector('${sel} .pull-out').scrollIntoView({ block: 'center', behavior: 'instant' }); 1`);
              await tab.quiet();
              const before = await tab.evalPage(`[Math.round(pageYOffset), ${under}]`);
              await press(tab, `${sel} .pull-out`);
              const seen = await tab.evalPage(`(function () {
                var b = function (el) { var r = el.getBoundingClientRect(); return { x: r.left, y: r.top, r: r.right, b: r.bottom, w: r.width, h: r.height }; };
                return { on: document.querySelector('.fs-on').matches('${sel}'), names: document.querySelector('.fs-names').getClientRects().length, bar: b(document.querySelector('.fs-bar')),
                  pic: b(document.querySelector('.fs-on ${target}')), under: ${under}, sideways: document.documentElement.scrollWidth - innerWidth };
              })()`);
              const read1 = await read(tab);
              await keep(tab, `alone-${what}-${view.width}-${view.theme}`);
              note(`${what}: ${Math.round(seen.pic.w)}x${Math.round(seen.pic.h)} under a ${Math.round(seen.bar.h)}px bar`);
              assert.deepEqual([seen.on, seen.names, seen.under, read1.under, read1.low, read1.out], [true, 0, before[1], [], [], []], what);
              assert.ok(seen.sideways <= 0 && seen.pic.y >= seen.bar.b - 1 && seen.pic.h >= view.height * 0.66 && seen.pic.w >= view.width - 262, JSON.stringify(seen));
              if (what === 'mock') assert.ok(read1.parts.length > 1, 'its parts are listed');
              assert.equal(await tab.evalPage(`[].filter.call(document.querySelectorAll('.comment-btn, .fs-tool[data-fs="comment"]'), function (b) { return b.checkVisibility({ checkVisibilityCSS: true }); }).length`), 1, 'one Comment, in the bar');
              await press(tab, '.fs-tool[data-fs="comment"]');
              const spot = await tab.evalPage(what === 'mock'
                ? `(function () { var r = document.querySelector('.fs-on iframe').getBoundingClientRect(); return { x: r.left + 60, y: r.top + 60 }; })()`
                : `(function () { var r = document.querySelectorAll('.fs-on .lens-canvas .node')[1].getBoundingClientRect(); return { x: r.left + r.width / 2, y: r.top + r.height / 2 }; })()`);
              await clickAt(tab, spot);
              await tab.until(`document.querySelector('.fs-on .comment-form.open')`, `the ${what}'s comment form`);
              await tab.evalPage(`(function () { var f = document.querySelector('.fs-on .comment-form.open'); f.querySelector('input[type=text]').value = 'Say copies'; f.requestSubmit(); })()`);
              await tab.until(`document.querySelector('.fs-on ${what === 'mock' ? '' : '.lens-canvas '}.anchor-pin')`, `the ${what}'s pin`);
              assert.equal(await tab.evalPage(`document.querySelectorAll('.fs-on .comment-item').length`), 1);
              await press(tab, '.fs-tool[data-fs="comment"]');
              await key(tab, 'Escape');
              await settle(tab, r => !r.on && Math.abs(r.y - before[0]) <= 1, `the ${what} back at ${before[0]}px`);
              assert.equal(await tab.evalPage(`document.activeElement === document.querySelector('${sel} .pull-out')`), true);
            }
          } finally {
            await tab.close();
          }
        });
      }

      await row('after a click inside a mock the keys go on: up and down its headings in its own scroll, left and right the pictures, and Esc comes back to the mock as it was left, still loaded, the same heading at its top', async note => {
        const tab = await open(`${origin}/b/${boardId}`, wide);
        try {
          await inMock('Rows', 'window.__mark = 1');
          await press(tab, '.is-asked .ask-full');
          await middle(tab);
          assert.equal((await read(tab)).active, 'html-stage', 'setup: the focus is in the mock');
          for (const name of ['ArrowDown', 'ArrowDown', 'ArrowDown', 'ArrowDown', 'ArrowDown', 'ArrowUp']) await key(tab, name);
          let m = await settle(tab, now => now.part === 'Part 4', 'the fourth part');
          assert.deepEqual(m.parts.slice(0, 3), ['Rows', 'Part 1', 'Part 2']);
          await waitFor(async () => (await inMock('Rows', TOP)).slice(0, 2).join() === 'Part 4,12', { what: 'the mock scrolled to it' });
          assert.deepEqual(await inMock('Rows', TOP), ['Part 4', 12, true]);
          m = await key(tab, 'Escape');
          assert.deepEqual([m.on, m.y, m.active], [false, 0, 'ask-full']);
          await waitFor(async () => (await inMock('Rows', 'innerWidth')) < 1000, { what: 'the mock back beside its question' });
          const back = await inMock('Rows', TOP);
          note(`${back[0]} ${back[1]}px down on the way back`);
          assert.deepEqual([back[0], back[2]], ['Part 4', true]);
          assert.ok(Math.abs(back[1] - 12) <= 2, `the heading is ${back[1]}px down`);

          await press(tab, '.is-asked .ask-full');
          await middle(tab);
          await key(tab, 'ArrowRight');
          m = await key(tab, 'ArrowRight');
          assert.equal(m.name, 'C. Two panes');
          await key(tab, 'ArrowDown');
          await key(tab, 'ArrowDown');
          await key(tab, 'ArrowDown');
          await settle(tab, now => now.part === 'Part 3', 'the third part of a pane');
          await waitFor(async () => (await inMock('Panes', TOP)).slice(0, 2).join() === 'Part 3,12', { what: 'the pane scrolled to it' });
          m = await key(tab, 'Escape');
          assert.equal(await tab.evalPage(`document.querySelector('.is-asked .ask-tab[aria-current]').textContent`), 'C. Two panes');
          await waitFor(async () => (await inMock('Panes', 'innerWidth')) < 1000, { what: 'the panes back beside the question' });
          await new Promise(res => setTimeout(res, 400));
          const pane = await inMock('Panes', TOP);
          assert.deepEqual([pane[0], Math.abs(pane[1] - 12) <= 2], ['Part 3', true], `${pane}`);
        } finally { await tab.close(); }
      });

      await row('Esc while a mock is still on its way to a part comes back with that part at its top', async note => {
        const tab = await open(`${origin}/b/${boardId}`, wide);
        try {
          for (const delay of [0, 120, 300]) {
            await press(tab, '.is-asked .ask-full');
            await middle(tab);
            await waitFor(async () => (await inMock('Rows', 'innerWidth')) > 1000, { what: 'the mock at full size' });
            await inMock('Rows', `window.scrollTo({ top: 0, behavior: 'instant' })`);
            await settle(tab, now => now.part === 'Rows', 'the mock at its top');
            await key(tab, 'ArrowDown');
            await key(tab, 'ArrowDown');
            await key(tab, 'ArrowDown');
            const { part } = await read(tab);
            assert.equal(part, 'Part 3', 'setup: the third part is asked for');
            await new Promise(res => setTimeout(res, delay));
            await pressKey(tab, 'Escape');
            await waitFor(async () => (await inMock('Rows', 'innerWidth')) < 1000, { what: 'the mock back beside its question' });
            await new Promise(res => setTimeout(res, 400));
            const back = await inMock('Rows', TOP);
            note(`Esc ${delay} ms on: ${back[0]} ${back[1]}px down`);
            assert.deepEqual([back[0], Math.abs(back[1] - 12) <= 2], ['Part 3', true]);
          }
        } finally { await tab.close(); }
      });

      await row('a part follows the reader\'s own wheel, and a text keeps its place both ways', async () => {
        const tab = await open(`${origin}/b/${boardId}`, wide);
        const top = `(function () { var p = document.querySelector('.is-asked .ask-picture.is-shown'), at = p.getBoundingClientRect().top; return [].slice.call(p.querySelectorAll('p:not(.ask-picture-name), h2')).map(function (e) { return [e.textContent.slice(0, 12), Math.round(e.getBoundingClientRect().top - at)]; }).filter(function (e) { return e[1] > -5; })[0]; })()`;
        try {
          await press(tab, '.is-asked .ask-full');
          const { frame } = await read(tab);
          await tab.sp('Input.dispatchMouseEvent', { type: 'mouseWheel', x: frame.x + 200, y: frame.y + 200, deltaX: 0, deltaY: 900 });
          await settle(tab, now => /^Part/.test(now.part), 'the part the wheel came to');
          await key(tab, 'Escape');
          await press(tab, '.ask-step', 1);
          await press(tab, '.is-asked .ask-full');
          await key(tab, 'ArrowDown');
          await key(tab, 'ArrowDown');
          await settle(tab, now => now.part === 'Lost', 'the last part');
          await new Promise(res => setTimeout(res, 900));
          const wideTop = await tab.evalPage(top);
          await key(tab, 'Escape');
          const beside = await tab.evalPage(top);
          assert.deepEqual([wideTop[0], beside[0]], ['Lost', 'Lost'], `${wideTop} then ${beside}`);
        } finally { await tab.close(); }
      });

      await row('at full size with Comment on, an option\'s diagram has its nodes as Tab stops, Enter comments on one, and a double click or double tap zooms and leaves no box open', async () => {
        const OPEN = `!!document.querySelector('.comment-form.open')`;
        const scale = `parseInt(document.querySelector('.fs-zoom .lens-pct').textContent, 10)`;
        const { boardId: picked } = await post({ title: 'Shelves: which flow', fresh: true, blocks: [LANDING[0], { ...BLOCKS[0], today: undefined, options: [BLOCKS[0].options[3], { label: 'Neither', block: null }] }] });
        for (const [view, card] of [[wide], [VIEWS[0]], [wide, true]]) {
          const tab = await open(`${origin}/b/${card ? picked : boardId}`, view);
          try {
            await tab.until(`!!document.querySelector('pre.mermaid svg')`, 'the diagram drawn');
            if (card) {
              assert.equal(await tab.evalPage(`!!document.querySelector('.choice-variant pre.mermaid svg')`), true, 'setup: an option\'s own card');
              await press(tab, '.choice-variant .pull-out');
              await press(tab, '[data-fs="comment"]');
            } else {
              await press(tab, '.is-asked .ask-tab', 3);
              await press(tab, '.is-asked .comment-btn');
              await press(tab, '.is-asked .ask-full');
            }
            assert.equal(await tab.evalPage(`document.querySelectorAll('.lens-canvas svg [tabindex="0"]').length === document.querySelectorAll('.lens-canvas svg g.node').length`), true);
            await tab.evalPage(`document.querySelector('.lens-canvas svg g.node').focus()`);
            await pressKey(tab, 'Enter');
            await tab.until(OPEN, 'the box, by Enter');
            await pressKey(tab, 'Escape');
            await tab.until(`!(${OPEN})`, 'closed empty');
            const at = await tab.evalPage(`(function () { var r = document.querySelector('.lens-canvas svg g.node').getBoundingClientRect(); return { x: r.left + r.width / 2, y: r.top + r.height / 2 }; })()`);
            const before = await tab.evalPage(scale);
            for (const clickCount of [1, 2]) {
              if (view === wide) for (const type of ['mousePressed', 'mouseReleased']) await tab.sp('Input.dispatchMouseEvent', { type, ...at, button: 'left', clickCount });
              else {
                await tab.sp('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [at] });
                await tab.sp('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
              }
            }
            await tab.until(`${scale} > ${before} * 1.8`, 'zoomed');
            await tab.quiet();
            assert.equal(await tab.evalPage(OPEN), false, `${view.width}`);
          } finally { await tab.close(); }
        }
      });

      await row('a diagram zooms and pans over the window and is as it was beside the question; a comment on one stands at its node\'s corner, and one on a mock where the click was', async () => {
        const tab = await open(`${origin}/b/${boardId}`, wide);
        try {
          await tab.until(`!!document.querySelector('pre.mermaid svg')`, 'the diagram drawn');
          await press(tab, '.is-asked .ask-tab', 3);
          await press(tab, '.is-asked .ask-full');
          const scale = `document.querySelector('.fs-zoom .lens-pct').textContent`;
          assert.equal(await tab.evalPage(scale), '100%');
          await tab.sp('Input.dispatchMouseEvent', { type: 'mouseWheel', x: 640, y: 450, deltaX: 0, deltaY: -300 });
          await waitFor(async () => parseInt(await tab.evalPage(scale), 10) > 120, { what: 'the wheel zooms' });
          await press(tab, '.fs-zoom [data-lens="fit"]');
          const node = `(function () { var r = [].slice.call(document.querySelectorAll('.fs-on .lens-canvas svg g.node')).filter(function (g) { return g.textContent.trim() === 'Shelf'; })[0].getBoundingClientRect(); return { x: r.left + r.width / 2, y: r.top + r.height / 2 }; })()`;
          const corner = `(function () { var r = [].slice.call(document.querySelectorAll('.fs-on .lens-canvas svg g.node')).filter(function (g) { return g.textContent.trim() === 'Shelf'; })[0].getBoundingClientRect(); return { x: r.left, y: r.top }; })()`;
          await press(tab, '[data-fs="comment"]');
          const spot = await tab.evalPage(node);
          await clickAt(tab, spot);
          await tab.until(`!!document.querySelector('.fs-on .is-shown .comment-form.open')`, 'the comment form under the diagram');
          const say = text => tab.evalPage(`(function () { var f = document.querySelector('.fs-on .is-shown .comment-form.open'); f.querySelector('input[type=text]').value = ${JSON.stringify(text)}; f.requestSubmit(); })()`);
          await say('Which shelf?');
          const pinAt = sel => tab.until(`(function () { var p = document.querySelector(${JSON.stringify(sel)}); var r = p && p.getBoundingClientRect(); return r && r.width ? { x: r.left + r.width / 2, y: r.top + r.height / 2 } : null; })()`, 'the pin');
          const pin = await pinAt('.fs-on .lens-stage .anchor-pin');
          const now = await tab.evalPage(corner);
          assert.ok(Math.abs(pin.x + NUMBER_OFF - now.x) < 4 && Math.abs(pin.y + NUMBER_OFF - now.y) < 4, `${JSON.stringify(pin)} on ${JSON.stringify(now)}`);
          await keep(tab, 'comment-diagram');

          await press(tab, '.fs-names button', 0);
          const { frame } = await read(tab);
          await clickAt(tab, { x: frame.x + 90, y: frame.y + 50 });
          await tab.until(`!!document.querySelector('.fs-on .is-shown .comment-form.open')`, 'the comment form under the mock');
          await say('Say copies');
          const on = await pinAt('.fs-on .is-shown .anchor-pin');
          await keep(tab, 'comment-mock');
          const m = await key(tab, 'Escape');
          assert.deepEqual([m.on, await tab.evalPage(`document.querySelectorAll('.is-asked .lens-stage').length`), await tab.evalPage(`document.querySelectorAll('.is-asked .comment-item').length`)], [false, 0, 2]);
          assert.ok(on.y - frame.y < 110, `the pin is ${on.y - frame.y}px down the mock`);
        } finally { await tab.close(); }
      });

      for (const view of VIEWS) {
        await row(`at ${view.width} ${view.theme}: a landing's strip opens on the screen in view, moves between its screens and to a before, and Esc comes back to the same screen at the same place`, async note => {
          const tab = await open(`${origin}/b/${landing}`, view);
          const where = `(function () { var s = document.querySelector('.strip-shot-current'), f = s.querySelector('iframe').getBoundingClientRect(); return [s.querySelector('.strip-shot-title').textContent, Math.round(f.top), Math.round(f.height)]; })()`;
          try {
            await tab.until(`document.querySelector('.strip-shot-current iframe').getBoundingClientRect().height > 900`, 'the first screen at its height');
            await tab.evalPage(`document.querySelector('.strip-block').scrollIntoView({ block: 'start', behavior: 'instant' })`);
            const start = (await read(tab)).y;
            await press(tab, '.strip-shot-current .pull-out');
            await new Promise(res => setTimeout(res, 700));
            let m = await read(tab);
            await keep(tab, `strip-${view.width}-${view.theme}`);
            assert.deepEqual([m.on, m.name, m.sideways, m.out, m.low, m.under], [true, 'The shelf', false, [], [], []]);
            if (view.width === 390) assert.deepEqual(m.small, []);
            assert.ok(m.box.w > view.width - 260 && m.box.h > view.height - 190, JSON.stringify(m.box));
            m = await key(tab, 'Escape');
            assert.deepEqual([m.on, m.y], [false, start], 'nothing moved, so the page stands where it stood');

            await press(tab, '.strip-shot-current .pull-out');
            m = await key(tab, 'ArrowRight');
            assert.equal(m.name, 'The desk');
            await tab.until(`document.querySelector('.strip-shot-current iframe').getBoundingClientRect().height > 900`, 'the second screen at its height');
            await middle(tab);
            await key(tab, 'ArrowDown');
            await key(tab, 'ArrowDown');
            await settle(tab, now => now.part === 'The map', 'the third part');
            await new Promise(res => setTimeout(res, 900));
            const { bar } = await read(tab);
            const [, fullTop, fullH] = await tab.evalPage(where);
            await key(tab, 'Escape');
            await new Promise(res => setTimeout(res, 1700));
            const [title, top, h] = await tab.evalPage(where);
            const under = await tab.evalPage(`document.querySelector('.strip-bar').getBoundingClientRect().bottom`);
            const inFull = (bar.b - fullTop) / fullH, back = (under - top) / h;
            note(`${(inFull * 100).toFixed(1)}% down the screen at full size, ${(back * 100).toFixed(1)}% on the way back`);
            assert.equal(title, 'The desk');
            assert.ok(Math.abs(inFull - back) < 0.05);

            await press(tab, '.strip-shot-current .pull-out');
            await press(tab, '[data-fs="before"]');
            await tab.until(`(function () { var b = document.querySelector('.fs-on .strip-before').getBoundingClientRect(), on = document.querySelector('.fs-on').getBoundingClientRect(); return document.querySelector('.fs-on .strip-before').open && b.top < on.bottom; })()`, 'the before in view');
            await keep(tab, `before-${view.width}-${view.theme}`);
          } finally { await tab.close(); }
        });
      }
    });
  } finally {
    await daemon.stop();
  }
}

await runMain(null, main, { failText: n => `${n} row(s) FAILED` });
console.log('\nall rows ok');
