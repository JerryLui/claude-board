// A comment on one part of a mock, in real Chrome: what the frame says of the part a press lands
// on, and where the comment box then stands, in every home a mock has. The stand-in browser of the
// `check-` files lays nothing out, so all of it is only true or false here.

import assert from 'node:assert/strict';
import path from 'node:path';
import { sessionToken } from '../src/secret.mjs';
import { numberOn, runMain, waitFor } from './support.mjs';
import { assertPhone, clickAt, copyArchive, getJson, guardRun, mocksAtHeight, openPhone, openTab, phoneFaults, postJson, pressKey, pressMock, requireChrome, row, startScratchDaemon, withChrome } from './browser-support.mjs';

guardRun('browser-check-part-comment', { deadlineMs: 180000 });

const TALL = `<header style="height:60px">Topp</header>
<section style="height:1000px;padding:20px;box-sizing:border-box"><h2 style="margin:0;height:40px">Nästa steg</h2>
<ul style="margin:0;padding:0;height:400px;list-style:none"><li style="height:50px;padding:10px;box-sizing:border-box"><span style="display:inline-block;padding:2px"><b style="display:inline-block;width:80px;height:20px">Skicka</b></span> kallelser</li></ul></section>
<section style="height:2640px"><h2 style="margin:0">Historik</h2><p>Inget än</p></section>`;
const SHORT = '<section style="width:300px;height:60px"><h2 style="margin:0;width:100px;font:16px/20px sans-serif">Kort</h2></section>';
const FILLED = '<div style="height:300px;padding:20px;box-sizing:border-box"><h2 style="margin:0">Hela</h2><button style="width:100px;height:40px">Spara</button></div>';
const PANE = '<div style="height:100vh;overflow-y:auto"><section style="height:900px"><h2 style="margin:0">Först</h2></section><section style="height:900px"><h2>Sen</h2></section></div>';
const MOCKS = [TALL, SHORT, FILLED, PANE];
// Its script draws a heading and a row, puts a line before all of it, draws a pressed button anew,
// and tells the page of each press, tick and turn it hears, on the window's way down included.
const DRAWN = `<h2 style="margin:0;height:30px">Förslag</h2><div id="rows"></div>
<h2 style="margin:0;height:30px">Nästa steg</h2><p style="margin:0;width:200px;height:30px">Skicka kallelser</p>
<details><summary style="height:30px">Mer</summary>Inget</details><div style="height:300px"></div>
<script>
  var rows = document.getElementById('rows');
  rows.innerHTML = '<h3 style="margin:0;height:30px">Barn</h3><div style="height:40px;width:500px"><label><input type="checkbox"><b>Eva Marie Sandersson</b><span>Huvudkontakten</span></label></div><button aria-label="Dölj" style="position:absolute;left:300px;top:92px;width:30px;height:30px;padding:0"><svg width="20" height="20"></svg></button><div id="act" style="height:40px"></div>';
  function act() { document.getElementById('act').innerHTML = '<button style="width:150px;height:30px">Lägg till →</button>'; document.querySelector('#act button').onclick = act; }
  act();
  document.body.insertAdjacentHTML('afterbegin', '<p style="margin:0;height:30px">Utkast</p>');
  ['pointerdown', 'mousedown', 'touchstart', 'pointerup', 'mouseup', 'touchend', 'click', 'change', 'toggle', 'selectionchange'].forEach(function (name) {
    document.addEventListener(name, function () { if (name !== 'selectionchange' || String(getSelection())) parent.postMessage({ mock: name }, '*'); }, true);
  });
</script>`;

const HEAR = `window.__heard = []; window.addEventListener('message', function (ev) {
  if (ev.data && ev.data.cb === 'cb-stage' && /^(click|around|positions|hover)$/.test(ev.data.type)) window.__heard.push(ev.data);
});`;

/** Where the open box, the line round its part and the window stand, once the box is still. */
const BOX = `(function () {
  var f = [].filter.call(document.querySelectorAll('.comment-form.open'), function (el) { return el.checkVisibility({ visibilityProperty: true, opacityProperty: true }); }).pop();
  if (!f) return null;
  var b = function (el) { var r = el && el.getBoundingClientRect(); return r && r.width ? { left: r.left, top: r.top, right: r.right, bottom: r.bottom, width: r.width, height: r.height } : null; };
  var s = f.parentElement.closest('[data-block-id]'), m = b(s.querySelector('.html-stage') || s.querySelector('.stage-wrap'));
  var on = document.elementFromPoint(b(f).left + b(f).width / 2, b(f).top + b(f).height / 2);
  return { box: b(f), part: b(s.querySelector('.comment-part')), mock: m, reads: f.querySelector('.comment-on').textContent, text: f.querySelector('input').value,
    onTop: !!on && f.contains(on), focus: f.contains(document.activeElement), y: pageYOffset, w: document.documentElement.clientWidth, h: innerHeight };
})()`;
const OPEN = `document.querySelector('.comment-form.open')`;
/** One press on a mock, and what it opens: a box, or what `ready` says. */
async function pressOpen(tab, at, ready = OPEN) {
  await pressMock(tab, at);
  await tab.until(ready, `what a press at ${JSON.stringify(at)} opens`);
}
/** A mouse's press on a Comment button: one with no detail is the keyboard's, and opens the box on
 * the whole mock. */
const pressComment = (tab, sel = '.comment-btn') => tab.evalPage(`document.querySelector('${sel}').dispatchEvent(new MouseEvent('click', { bubbles: true, detail: 1 }))`);
/** The middle of number `n`, once it is drawn and still. */
async function numberAt(tab, n) {
  await tab.quiet();
  return tab.until(`(function () { var p = [].filter.call(document.querySelectorAll('.anchor-pin'), function (e) { return e.textContent === '${n}' && e.checkVisibility({ visibilityProperty: true }); })[0]; var r = p && p.getBoundingClientRect(); return r && r.width && { x: r.left + r.width / 2, y: r.top + r.height / 2 }; })()`, `number ${n}`);
}
const wheelIn = (tab, at, deltaY) => tab.sp('Input.dispatchMouseEvent', { type: 'mouseWheel', x: at.x, y: at.y, deltaX: 0, deltaY });
async function boxIn(tab, ready = () => true, what = 'the box in its place') {
  let last = null;
  return waitFor(async () => {
    const m = await tab.evalPage(BOX);
    const still = m && JSON.stringify(m) === last;
    last = JSON.stringify(m);
    return still && ready(m) ? m : null;
  }, { what, intervalMs: 60 }).catch(err => { throw new Error(`${err.message}; last seen ${last}`); });
}
/** Wholly in the window, over everything, inside its mock's sides and clear of its part. */
function assertBeside(m, what) {
  const say = `${what}: ${JSON.stringify(m)}`;
  assert.ok(m.box.left >= 0 && m.box.top >= 0 && m.box.right <= m.w && m.box.bottom <= m.h, `in the window, ${say}`);
  assert.ok(m.box.left >= m.mock.left && m.box.right <= m.mock.right, `in its mock's sides, ${say}`);
  assert.ok(m.onTop, `over everything, ${say}`);
  assert.ok(m.box.left >= m.part.right || m.box.top >= m.part.bottom || m.box.bottom <= m.part.top, `clear of its part, ${say}`);
}

/** `[r, g, b, a]` of a colour as the browser says it, or of a hex. */
const channels = colour => (colour.startsWith('#') ? [1, 3, 5].map(i => parseInt(colour.slice(i, i + 2), 16)) : colour.match(/[\d.]+/g).map(Number)).concat(1).slice(0, 4);
const over = (top, under) => { const [t, u] = [top, under].map(channels); return `rgb(${[0, 1, 2].map(i => t[i] * t[3] + u[i] * (1 - t[3])).join(', ')})`; };
/** WCAG's contrast between two opaque colours. */
function contrast(a, b) {
  const [x, y] = [a, b].map(c => channels(c).slice(0, 3).map(v => (v / 255 <= 0.03928 ? v / 255 / 12.92 : ((v / 255 + 0.055) / 1.055) ** 2.4)).reduce((sum, v, i) => sum + v * [0.2126, 0.7152, 0.0722][i], 0));
  return (Math.max(x, y) + 0.05) / (Math.min(x, y) + 0.05);
}

async function main() {
  requireChrome('browser-check-part-comment');
  const daemon = await startScratchDaemon('part-comment');
  try {
    const port = await daemon.port();
    const { boardId } = await postJson(`http://127.0.0.1:${port}/api/board`, {
      title: 'Parts', blocks: [...MOCKS.map(html => ({ kind: 'html', html })), { kind: 'markdown', text: 'Four mocks.' }],
    }, daemon.secret);
    await withChrome({ tag: 'part-comment' }, async ({ send, onEvent }) => {
      const tab = await openTab(send, onEvent, `http://127.0.0.1:${port}/b/${boardId}`, sessionToken(daemon.secret), { width: 1280, height: 900, theme: 'light', expr: HEAR });
      const frameAt = i => `document.querySelectorAll('iframe.html-stage')[${i}]`;
      await mocksAtHeight(tab);
      await tab.evalPage(`document.querySelector('.mode-toggle').click()`);

      /** Mock `i` in view and still, and where its frame's viewport starts in the window. */
      const originOf = async i => {
        await tab.evalPage(`${frameAt(i)}.scrollIntoView({ block: 'center', behavior: 'instant' })`);
        await tab.quiet();
        return tab.evalPage(`(function () { var f = ${frameAt(i)}, r = f.getBoundingClientRect(); return { x: r.left + f.clientLeft, y: r.top + f.clientTop, width: f.clientWidth, height: f.clientHeight }; })()`);
      };
      const heard = type => tab.until(`window.__heard.filter(function (m) { return m.type === '${type}'; }).pop()`, `a "${type}" message`);
      /** Presses mock `i` at `x`, `y` in its frame, and answers what the frame said, the box it
       * opened, and the parts it outlined on the way. */
      const press = async (i, x, y) => {
        const at = await originOf(i);
        assert.ok(y < at.height, `setup failure: mock ${i} is ${at.height}px tall, and ${y} is outside it`);
        await tab.evalPage('window.__heard = []');
        await pressMock(tab, { x: at.x + x, y: at.y + y });
        const said = await heard('click');
        const outlined = await tab.evalPage(`window.__heard.filter(function (m) { return m.type === 'hover' && m.ref; }).map(function (m) { return m.ref; })`);
        const opened = await tab.evalPage(`(function () { var t = ${frameAt(i)}.closest('.html-block').querySelector('.comment-form.open .comment-on'); return t ? t.textContent : null; })()`);
        return { said, outlined, opened, at };
      };
      const ask = async (i, message) => {
        await tab.evalPage(`window.__heard = []; ${frameAt(i)}.contentWindow.postMessage(${JSON.stringify({ cb: 'cb-stage', requestId: 'row', ...message })}, '*')`);
        return heard(message.type === 'locate' ? 'positions' : message.type);
      };

      await row('a press on a part says its place in the frame and which heading stands before it, and names it by that section', async () => {
        const { said, opened, outlined } = await press(0, 60, 140);
        assert.deepEqual({ ref: said.ref, tag: said.tag, text: said.text, heading: said.heading, holds: said.holds, whole: said.whole },
          { ref: '2.2.1.1.1', tag: 'B', text: 'Skicka', heading: 0, holds: -1, whole: false });
        assert.deepEqual([said.box.left, said.box.width, said.box.height], [32, 80, 20]);
        assert.ok(said.box.top >= 130 && said.box.top <= 140, `the word stands in the first row, at ${said.box.top}`);
        assert.deepEqual(outlined, ['2.2.1.1.1']);
        assert.equal(opened, 'Skicka in Nästa steg');
      });

      await row('a gap inside a section picks the section, by the heading in it', async () => {
        const { said, opened } = await press(0, 600, 570);
        assert.deepEqual([said.ref, said.heading, said.holds, said.whole], ['2', -1, 0, false]);
        assert.deepEqual([said.box.top, said.box.height], [60, 1000]);
        assert.equal(opened, 'Nästa steg');
      });

      await row('an empty spot is the page beside a short mock and under it, and an element as large as the mock: it outlines nothing and takes the whole mock', async () => {
        for (const [i, x, y, what] of [[1, 900, 30, 'beside a short mock'], [1, 40, 100, 'under a short mock'], [2, 500, 200, 'in a mock\'s one wrapper']]) {
          const { said, opened, outlined } = await press(i, x, y);
          assert.deepEqual([said.ref, said.whole, said.heading, said.holds], [null, true, -1, -1], what);
          assert.deepEqual(outlined, [], what);
          assert.equal(opened, 'The whole mock', what);
        }
      });

      await row('a single section smaller than its mock is still a part, as is one in a pane that scrolls inside the mock', async () => {
        const short = await press(1, 200, 40);
        assert.deepEqual([short.said.ref, short.said.whole, short.opened], ['1', false, 'Kort']);
        const pane = await press(3, 500, 200);
        assert.deepEqual([pane.said.ref, pane.said.whole, pane.opened], ['1.1', false, 'Först']);
      });

      await row('where a part stands is said with its size, and one that is not there stands nowhere and has nothing around it', async () => {
        const { positions } = await ask(0, { type: 'locate', refs: ['2.2', '9.9'] });
        assert.deepEqual([positions['2.2'].width, positions['2.2'].height, positions['9.9']], [(await originOf(0)).width - 40, 400, null]);
        assert.equal((await ask(0, { type: 'around', ref: '9.9' })).whole, true);
      });

      const type = text => tab.sp('Input.insertText', { text });
      const tap = async (t, sel) => {
        const at = await t.until(`(function () { var el = [].filter.call(document.querySelectorAll(${JSON.stringify(sel)}), function (e) { return e.checkVisibility(); })[0]; var r = el && el.getBoundingClientRect(); return r && r.width && { x: r.left + r.width / 2, y: r.top + r.height / 2 }; })()`, `${sel} drawn`);
        await clickAt(t, at);
      };
      const acts = name => `.comment-form.open ${name === 'Add' ? '[type=submit]' : `.comment-${name}`}`;

      await row('a click near the top of a tall mock moves the page 0 pixels, and the box follows its part through the page\'s scroll and the mock\'s own, to the nearest edge once it is gone', async () => {
        await tab.evalPage(`scrollTo({ top: 0, behavior: 'instant' })`);
        await tab.quiet();
        const f = await tab.evalPage(`(function () { var r = ${frameAt(0)}.getBoundingClientRect(); return { x: r.left, y: r.top }; })()`);
        await pressMock(tab, { x: f.x + 60, y: f.y + 140 });
        const start = await boxIn(tab, m => m.reads === 'Skicka in Nästa steg');
        assertBeside(start, 'at the click');
        assert.deepEqual([start.y, start.focus], [0, true]);
        assert.deepEqual([start.box.left - start.part.right, start.box.top - start.part.bottom].map(Math.round), [9, 5], 'under the word, 10 pixels below it, and to the right of the line round it');
        await tab.evalPage(`scrollTo({ top: 60, behavior: 'instant' })`);
        const down = await boxIn(tab, m => m.y === 60);
        assert.deepEqual([down.part.top - start.part.top, down.box.top - start.box.top], [-60, -60]);

        await wheelIn(tab, { x: f.x + 600, y: f.y + 300 }, 40);
        const inner = await boxIn(tab, m => m.part.top < down.part.top - 20);
        assert.equal(Math.round(inner.box.top - down.box.top), Math.round(inner.part.top - down.part.top), 'the mock scrolled in its frame');
        await wheelIn(tab, { x: f.x + 600, y: f.y + 300 }, 900);
        const gone = await boxIn(tab, m => !m.part || m.part.bottom < m.mock.top);
        assert.ok(gone.box.top >= gone.mock.top - 1 && gone.box.top <= Math.max(gone.mock.top, 90) + 20, `at the mock's top edge: ${JSON.stringify(gone)}`);
        await wheelIn(tab, { x: f.x + 600, y: f.y + 300 }, -2000);
        await boxIn(tab, m => m.part && Math.round(m.box.top - m.part.top) === Math.round(start.box.top - start.part.top));
      });

      await row('Bigger part grows the line round the part from word to whole and back to the word, keeping what is written and the focus; a click elsewhere in the mock is not taken, one in another mock opens its own', async () => {
        await type('Kortare');
        const seen = [];
        for (let i = 0; i < 5; i++) {
          const m = await boxIn(tab, n => n.part && (!seen.length || Math.round(n.part.height) !== seen.at(-1)[1]));
          seen.push([m.reads, Math.round(m.part.height), m.text, m.focus]);
          await tap(tab, acts('bigger'));
        }
        const back = await boxIn(tab, m => m.part && Math.round(m.part.height) === seen[0][1]);
        assert.deepEqual(seen, [
          ['Skicka in Nästa steg', 30], ['Skicka kallelser in Nästa steg', 60], ['Skicka kallelser in Nästa steg', 410], ['Nästa steg', 1010],
          ['The whole mock', Math.round(back.mock.height - 2)],
        ].map(s => [...s, 'Kortare', true]));
        assertBeside(back, 'back on the word');
        await pressMock(tab, { x: back.mock.left + 700, y: back.mock.top + 500 });
        await tab.quiet();
        assert.deepEqual(await tab.evalPage(`[document.querySelectorAll('.comment-form.open').length, document.querySelector('.comment-form.open .comment-on').textContent]`), [1, 'Skicka in Nästa steg']);
        await press(1, 40, 10);
        assert.equal(await tab.evalPage(`document.querySelectorAll('.comment-form.open').length`), 2);
      });

      await row('over a mock too short for it the box reaches past the mock\'s foot, with nothing cutting it off, and Escape closes it empty with the page where it was', async () => {
        const m = await boxIn(tab, n => n.reads === 'Kort');
        assertBeside(m, 'the short mock');
        assert.ok(m.box.bottom > m.mock.bottom, JSON.stringify(m));
        await pressKey(tab, 'Escape');
        assert.deepEqual(await tab.evalPage(`[document.querySelectorAll('.comment-form.open').length, pageYOffset, document.activeElement === ${frameAt(1)}]`), [1, m.y, true]);
      });

      await row('a draft kept over a reload comes back in its box beside its part, and Bigger part still ends at the part first clicked', async () => {
        await tab.evalPage(`${frameAt(0)}.scrollIntoView({ block: 'start', behavior: 'instant' }); scrollBy(0, -120)`);
        await boxIn(tab);
        await tap(tab, acts('bigger'));
        const m = await boxIn(tab, n => n.part && n.reads !== 'Skicka in Nästa steg');
        await tab.sp('Page.reload', {});
        const back = await boxIn(tab, n => n.part && n.reads === m.reads && n.text === 'Kortare', 'the draft back on its part');
        assertBeside(back, 'after the reload');
        assert.equal(back.focus, false);
        for (let i = 0; i < 4; i++) {
          const before = await boxIn(tab, n => !!n.part);
          await tap(tab, acts('bigger'));
          await boxIn(tab, n => n.part && n.part.height !== before.part.height, `step ${i}`);
        }
        assert.equal((await boxIn(tab)).reads, 'Skicka in Nästa steg');
        await tap(tab, acts('cancel'));
        assert.equal(await tab.evalPage(`document.querySelectorAll('.comment-form.open, .comment-marks').length`), 0);
      });
      await tab.close();

      const post = async body => (await postJson(`http://127.0.0.1:${port}/api/board`, { fresh: true, ...body }, daemon.secret)).boardId;
      const HOME = '<section style="padding:20px"><h2 style="margin:0">Nästa steg</h2><p style="width:120px;margin:12px 0">Skicka kallelser</p></section><section style="height:900px"><h2>Historik</h2></section>';
      const DIAGRAM = { kind: 'mermaid', text: 'flowchart LR\n  a[Klick] --> b[Ruta]' };
      const TEXT = { kind: 'markdown', text: 'Ett stycke.' };
      const single = { kind: 'question', prompt: 'Which one?', widget: 'single', options: [{ label: 'Yes' }, { label: 'No' }] };
      const SHOTS = ['One', 'Two'].map(title => ({ title, after: { kind: 'html', html: HOME } }));
      const landing = (...rest) => ({ blocks: [{ kind: 'html', page: 'landing', html: '<h1>Klart</h1>' }, ...rest] });
      const STRIP = { kind: 'strip', title: 'The screens', shots: SHOTS };
      const homes = {
        'a mock beside its question': { boards: { blocks: [{ ...single, context: [{ kind: 'html', html: HOME }] }] } },
        'a page that is one mock alone': { boards: { wait: true, blocks: [{ kind: 'html', html: HOME.replace('20px', '90px 20px') }] }, down: 212 },
        'a mock read before the questions': { boards: { blocks: [{ kind: 'html', html: HOME, title: 'Förslaget' }, single] } },
        'a landing\'s strip': { boards: landing(STRIP, single), within: '.strip-block' },
        'a compare side': { boards: { blocks: [{ kind: 'compare', left: { label: 'Nu', block: { kind: 'html', html: HOME } }, right: { label: 'Sen', block: { kind: 'html', html: HOME } } }, single] } },
        'a strip at full size': { boards: landing(STRIP, single), full: '.strip-shot-current .pull-out' },
        'a part of a go page': { boards: { blocks: [{ kind: 'html', page: 'go', html: HOME }, single] } },
        'a mock in a landing\'s closed row': { boards: landing({ ...single, action: 'merge' }, STRIP), within: '.strip-fold' },
        'the screen before, folded under the one after': { boards: landing({ ...STRIP, shots: SHOTS.map(s => ({ ...s, before: s.after })) }, single), within: '.strip-shot-current .strip-before' },
        'a mock alone at full size': { boards: { blocks: [{ kind: 'html', html: HOME, title: 'Förslaget' }, TEXT] }, full: '.html-block .pull-out' },
      };
      for (const [what, { boards, full, within = full ? '.fs-on' : 'body', down = 75 }] of Object.entries(homes)) {
        await row(`${what}: the box stands beside the part, over everything, and adds to the list there`, async note => {
          const id = await post({ title: what, ...boards });
          const home = await openTab(send, onEvent, `http://127.0.0.1:${port}/b/${id}`, sessionToken(daemon.secret), { width: 1280, height: 900, theme: 'light', expr: '1' });
          try {
            await home.evalPage(`document.body.classList.contains('comment-mode') || document.querySelector('.mode-toggle').click()`);
            if (full) { await home.evalPage(`document.querySelector('${full}').click()`); await home.until(`document.querySelector('.fs-on')`, 'full size'); }
            if (/fold|before/.test(within)) {
              await home.until(`document.querySelector('${within}')`, 'the closed row');
              assert.equal(await home.evalPage(`document.querySelector('${within}').open`), false, 'setup: it is closed');
              await home.evalPage(`document.querySelector('${within} > summary').click()`);
              await home.quiet();
            }
            // The landing's top is as tall as its own words once it has said so.
            if (boards.blocks[0].page === 'landing') await home.until(`document.querySelector('.html-stage').clientHeight < 200`, 'the landing at its height');
            const FRAME = `[].filter.call(document.querySelectorAll('${within} iframe.html-stage'), function (el) { var r = el.getBoundingClientRect(); return el.checkVisibility() && r.right <= innerWidth + 1; })[0]`;
            // One below the window grows once it has been in it.
            for (let i = 0; i < 2; i++) {
              await home.evalPage(`(function () { var top = ${FRAME}.getBoundingClientRect().top; if (top > 500) scrollBy({ top: top - 200, behavior: 'instant' }); })()`);
              await home.quiet();
            }
            const at = await home.evalPage(`(function () { var r = ${FRAME}.getBoundingClientRect(); return { x: r.left + 50, y: r.top + ${down}, scroll: pageYOffset }; })()`);
            await pressOpen(home, at, OPEN);
            const m = await boxIn(home, n => n.part && n.reads.startsWith('Skicka kallelser'));
            note(`${Math.round(m.box.width)}px wide at ${Math.round(m.box.left)}, ${Math.round(m.box.top)}`);
            assertBeside(m, what);
            assert.deepEqual([m.y, m.focus], [at.scroll, true]);
            await home.sp('Input.insertText', { text: 'Kortare' });
            await pressKey(home, 'Escape');
            assert.equal((await boxIn(home)).text, 'Kortare', 'Escape leaves a box that holds text');
            await pressKey(home, 'Enter');
            await home.until(`document.querySelectorAll('.comment-item').length === 1 && !document.querySelector('.comment-form.open')`, 'the comment listed');
            assert.equal(await home.evalPage('pageYOffset'), at.scroll);
            await home.evalPage(`document.querySelector('.mode-toggle').click()`);
            await clickAt(home, await numberAt(home, 1));
            assertBeside(await boxIn(home, n => n.part && n.text === 'Kortare'), `${what}, its number pressed`);
            await tap(home, acts('cancel'));
            // Out of view, in the mock or on the page, and back by its entry.
            await wheelIn(home, { x: at.x + 40, y: at.y + 60 }, 900);
            await home.quiet();
            await home.evalPage(`document.querySelector('.comment-item').scrollIntoView({ block: 'center', behavior: 'instant' })`);
            await home.quiet();
            await tap(home, '.comment-item .comment-anchor');
            const back = await boxIn(home, n => n.part && n.text === 'Kortare' && n.part.top >= Math.max(0, n.mock.top - 5) && n.part.bottom <= Math.min(n.h, n.mock.bottom), 'the part back in view');
            assertBeside(back, `${what}, its entry pressed`);
            assert.equal(back.reads, `Changing your comment on: ${m.reads}`);
          } finally { await home.close(); }
        });
      }

      await row('a diagram\'s node takes the box beside it, inline and zoomed at full size, and Bigger part goes straight to the whole diagram and back', async () => {
        const id = await post({ title: 'Flow', blocks: [DIAGRAM, TEXT] });
        const home = await openTab(send, onEvent, `http://127.0.0.1:${port}/b/${id}`, sessionToken(daemon.secret), { width: 1280, height: 900, theme: 'light', expr: '1' });
        try {
          await home.until(`document.querySelector('pre.mermaid svg g.node')`, 'the diagram drawn');
          await home.evalPage(`document.querySelector('.mode-toggle').click()`);
          for (const over of ['pre.mermaid', '.lens-canvas']) {
            if (over === '.lens-canvas') { await home.evalPage(`document.querySelector('.mermaid-block .pull-out').click()`); await home.until(`document.querySelector('.lens-canvas g.node')`, 'full size'); }
            await tap(home, `${over} g.node`);
            const node = await boxIn(home, m => m.part && m.reads === 'Klick');
            assertBeside(node, over);
            if (over === '.lens-canvas') {
              await wheelIn(home, { x: 640, y: 700 }, 200);
              const zoomed = await boxIn(home, m => m.part && m.part.width < node.part.width - 4, 'the line round the node after the zoom');
              assertBeside(zoomed, 'zoomed out');
            }
            await tap(home, acts('bigger'));
            const whole = await boxIn(home, m => m.reads === 'The whole diagram');
            assert.ok(whole.part.width > node.part.width);
            await tap(home, acts('bigger'));
            await boxIn(home, m => m.reads === 'Klick');
            await pressKey(home, 'Escape');
            assert.deepEqual(await home.evalPage(`[document.querySelectorAll('.comment-form.open').length, !!document.querySelector('.fs-on')]`), [0, over === '.lens-canvas']);
          }
          await tap(home, '.lens-canvas g.node');
          await boxIn(home, m => m.reads === 'Klick');
          await home.sp('Input.insertText', { text: 'Kortare' });
          await pressKey(home, 'Enter');
          await home.until(`!document.querySelector('.comment-form.open')`, 'the comment added');
          await clickAt(home, await numberAt(home, 1));
          const again = await boxIn(home, m => m.reads !== 'Klick');
          assert.deepEqual([again.reads, again.text], ['Changing your comment on: Klick', 'Kortare']);
        } finally { await home.close(); }
      });

      const chain = (way, n) => ({ kind: 'mermaid', title: 'Flödet', text: `flowchart ${way}\n${Array.from({ length: n }, (_, i) => `  s${i}[Steg nummer ${i + 1}] --> s${i + 1}[Steg nummer ${i + 2}]`).join('\n')}` });
      // Too wide whichever way it is drawn: seven rows of seven.
      const GRID = { kind: 'mermaid', title: 'Flödet', text: `flowchart LR\n${Array.from({ length: 7 }, (_, r) => `  a[Början] --> ${Array.from({ length: 7 }, (__, c) => `s${r}${c}[Steg nummer ${r * 7 + c + 1}]`).join(' --> ')}`).join('\n')}` };
      const diagrams = {
        'a diagram on the page': { blocks: [chain('TD', 14), TEXT], at: 0 },
        'a diagram read before the questions, which scrolls sideways': { blocks: [GRID, single], at: 48, sideways: true },
        'a diagram beside its question': { blocks: [{ ...single, context: [chain('TD', 14)] }], at: 0 },
        'a diagram at full size, zoomed in': { blocks: [chain('TD', 14), TEXT], at: 0, full: true },
      };
      for (const [what, { blocks, at, full, sideways = false }] of Object.entries(diagrams)) {
        await row(`${what}: a node's number stands at its corner, clear of its words, and its entry brings the node into view with its box beside it`, async () => {
          const id = await post({ title: what, blocks });
          const home = await openTab(send, onEvent, `http://127.0.0.1:${port}/b/${id}`, sessionToken(daemon.secret), { width: 1280, height: 900, theme: 'light', expr: '1' });
          try {
            await home.until(`document.querySelector('pre.mermaid svg g.node')`, 'the diagram drawn');
            await home.evalPage(`document.body.classList.contains('comment-mode') || document.querySelector('.mode-toggle').click()`);
            const over = full ? '.lens-canvas' : 'pre.mermaid';
            if (full) { await home.evalPage(`document.querySelector('.mermaid-block .pull-out').click()`); await home.until(`document.querySelector('.lens-canvas g.node')`, 'full size'); }
            await home.quiet();
            const NODE = `[].filter.call(document.querySelectorAll('${over} g.node'), function (n) { return n.textContent.trim() === 'Steg nummer ${at + 1}'; })[0]`;
            const seen = `(function () { var n = ${NODE}.getBoundingClientRect(), v = document.querySelector('${full ? '.lens-stage' : 'pre.mermaid'}').getBoundingClientRect(); return n.left >= v.left - 1 && n.right <= v.right + 1 && n.top >= Math.max(0, v.top - 1) && n.bottom <= Math.min(innerHeight, v.bottom + 1); })()`;
            assert.equal(await home.evalPage(`(function () { var p = document.querySelector('pre.mermaid'); return p.scrollWidth > p.clientWidth + 1; })()`), sideways, 'setup: whether it scrolls sideways');
            await home.evalPage(`${NODE}.scrollIntoView({ block: 'center', inline: 'center', behavior: 'instant' })`);
            await home.quiet();
            await clickAt(home, await home.evalPage(`(function () { var r = ${NODE}.getBoundingClientRect(); return { x: r.left + r.width / 2, y: r.top + r.height / 2 }; })()`));
            await boxIn(home, m => m.reads === `Steg nummer ${at + 1}`);
            await home.sp('Input.insertText', { text: 'Kortare' });
            await pressKey(home, 'Enter');
            await home.until(`!${OPEN}`, 'the comment added');
            const n = await numberAt(home, 1);
            const node = await home.evalPage(`(function () { var g = ${NODE}, r = g.getBoundingClientRect(), t = document.createRange(); t.selectNodeContents(g.querySelector('foreignObject p, foreignObject span, text')); var w = t.getBoundingClientRect(); return { left: r.left, top: r.top, words: w.left, over: w.top }; })()`);
            assert.ok(Math.abs(n.x - node.left) <= 14 && Math.abs(n.y - node.top) <= 14 && (n.x + 10 <= node.words || n.y + 10 <= node.over), `${JSON.stringify([n, node])}`);

            if (full) {
              const far = await home.evalPage(`(function () { var r = document.querySelector('.lens-stage').getBoundingClientRect(); return { x: r.left + r.width / 2, y: r.bottom - 60 }; })()`);
              for (let i = 0; i < 4; i++) await wheelIn(home, far, -400);
            } else {
              await home.evalPage(`document.querySelector('pre.mermaid').scrollLeft = 0; document.querySelector('.comment-item').scrollIntoView({ block: 'start', behavior: 'instant' })`);
            }
            await home.quiet();
            assert.equal(await home.evalPage(seen), false, 'setup: the node is out of view');
            await tap(home, '.comment-item .comment-anchor');
            const back = await boxIn(home, m => m.part && m.text === 'Kortare');
            assert.equal(await home.evalPage(seen), true, `the node back in view: ${JSON.stringify(back)}`);
            assertBeside(back, what);
          } finally { await home.close(); }
        });
      }

      /** A mock of two parts close to one corner, on a tab of its own with Comment on. */
      const PAIR = '<section style="padding:20px;height:260px;box-sizing:border-box"><h2 style="margin:0">Nästa steg</h2><button style="display:block;width:140px;height:40px;margin:12px 0">Skicka</button></section><section style="height:900px"><h2>Historik</h2></section>';
      const pair = async (openIt, size) => {
        const id = await post({ title: 'Numbers', blocks: [{ kind: 'html', html: PAIR, title: 'Förslaget' }, single] });
        const home = await openIt(id, size);
        await home.until(`document.querySelector('.html-block.stage-folded')`, 'the mock at its height');
        await pressComment(home);
        await home.quiet();
        const at = await home.evalPage(`(function () { var r = document.querySelector('.html-stage').getBoundingClientRect(); return { x: r.left, y: r.top }; })()`);
        const say = async (x, y, text) => {
          await pressOpen(home, { x: at.x + x, y: at.y + y }, OPEN);
          await home.sp('Input.insertText', { text });
          await pressKey(home, 'Enter');
          await home.until(`!${OPEN}`, 'the comment added');
        };
        await say(60, 80, 'Ett');
        await say(60, 80, 'Två');
        await say(140, 34, 'Rubrik');
        await home.until(`document.querySelectorAll('.anchor-pin').length === 3`, 'three numbers');
        await home.quiet();
        await pressComment(home);
        return { home, id };
      };
      const desktop = id => openTab(send, onEvent, `http://127.0.0.1:${port}/b/${id}`, sessionToken(daemon.secret), { width: 1280, height: 900, theme: 'light', expr: '1' });
      const phoneTab = id => openPhone(send, onEvent, `http://127.0.0.1:${port}/b/${id}`, sessionToken(daemon.secret));
      const PINS = `[].filter.call(document.querySelectorAll('.anchor-pin'), function (p) { return p.checkVisibility(); }).map(function (p) { var r = p.getBoundingClientRect(); return { n: p.textContent, left: r.left, top: r.top, right: r.right, bottom: r.bottom }; })`;

      await row('two comments on one part stand side by side, each number whole and inside the mock; one pressed opens its own comment, Delete takes it off, and a number goes out of sight with its part', async () => {
        const { home } = await pair(desktop);
        try {
          const pins = await home.evalPage(PINS);
          assert.deepEqual(pins.map(p => p.n), ['1', '2', '3']);
          pins.forEach((a, i) => pins.slice(i + 1).forEach(b => assert.ok(a.right <= b.left || b.right <= a.left || a.bottom <= b.top || b.bottom <= a.top, `${JSON.stringify([a, b])} lie over one another`)));
          assert.equal(pins[0].top, pins[1].top);
          const y = await home.evalPage('pageYOffset');
          await clickAt(home, await numberAt(home, 2));
          const box = await boxIn(home, m => m.text === 'Två');
          assertBeside(box, 'the second number');
          assert.deepEqual([box.y, box.reads], [y, 'Changing your comment on: Skicka in Nästa steg']);
          assert.deepEqual(await home.evalPage(`[].map.call(document.querySelectorAll('.comment-form.open .comment-acts button:not([hidden])'), function (b) { var r = b.getBoundingClientRect(); return [b.textContent, Math.round(r.top)]; })`).then(all => [all.map(b => b[0]), new Set(all.map(b => b[1])).size]), [['Bigger part', 'Delete', 'Cancel', 'Save'], 1], 'in one row');
          await clickAt(home, await numberAt(home, 1));
          assert.equal((await boxIn(home)).text, 'Två', 'the box holds something');
          await tap(home, acts('remove'));
          await home.until(`document.querySelectorAll('.anchor-pin').length === 2`, 'the number gone');
          assert.deepEqual(await home.evalPage(`[].map.call(document.querySelectorAll('.comment-item'), function (i) { return i.textContent; })`), ['#1 · Skicka in Nästa stegEtt×', '#2 · Nästa stegRubrik×']);
          const f = await home.evalPage(`(function () { var r = document.querySelector('.html-stage').getBoundingClientRect(); return { x: r.left + 300, y: r.top + 200 }; })()`);
          await wheelIn(home, f, 500);
          await home.until(`${PINS}.length === 0`, 'the numbers out of sight');
          await wheelIn(home, f, -900);
          await home.until(`${PINS}.length === 2`, 'the numbers back');
        } finally { await home.close(); }
      });

      await row('by keyboard a number takes the focus, Enter opens its comment, Escape does not lose what is in it, and Cancel gives the focus back; an entry answers Enter too', async () => {
        const { home } = await pair(desktop);
        try {
          await home.evalPage(`document.querySelectorAll('.anchor-pin')[0].focus()`);
          await pressKey(home, 'Tab');
          assert.equal(await home.evalPage(`document.activeElement.getAttribute('aria-label')`), 'Comment 2 on Skicka in Nästa steg');
          await pressKey(home, 'Enter');
          const box = await boxIn(home, m => m.text === 'Två');
          assert.equal(box.focus, true);
          await pressKey(home, 'Escape');
          assert.equal((await boxIn(home)).text, 'Två');
          await tap(home, acts('cancel'));
          assert.equal(await home.evalPage(`document.activeElement.textContent`), '2');
          await home.evalPage(`document.querySelectorAll('.comment-item .comment-anchor')[2].focus()`);
          await pressKey(home, 'Enter');
          await boxIn(home, m => m.text === 'Rubrik');
        } finally { await home.close(); }
      });

      await row('on a phone a tap on a number opens its own comment, beside one 24 pixels off too, every control is 44 pixels, and the page does not scroll sideways', async () => {
        const { home } = await pair(phoneTab);
        try {
          const wanted = ['.anchor-pin', '.comment-anchor', '.comment-delete'];
          assertPhone(await phoneFaults(home, wanted), wanted);
          const tapAt = async at => {
            await home.sp('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [at] });
            await home.sp('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
          };
          await home.evalPage(`document.querySelector('.html-stage').scrollIntoView({ block: 'start', behavior: 'instant' }); scrollBy(0, -120)`);
          await home.quiet();
          assert.deepEqual((await home.evalPage(PINS)).map(p => Math.round(p.bottom - p.top)), [20, 20, 20], 'drawn no larger');
          for (const [n, dx, text] of [[1, 8, 'Ett'], [2, -8, 'Två'], [2, 0, 'Två']]) {
            const at = await numberAt(home, n);
            await tapAt({ x: at.x + dx, y: at.y });
            const m = await boxIn(home, b => b.text === text, `number ${n} at ${dx}`);
            assertBeside(m, text);
            const inBox = ['.comment-bigger', '.comment-remove', '.comment-cancel', '.comment-form.open [type=submit]'];
            if (n === 1) assertPhone(await phoneFaults(home, inBox), inBox);
            await home.evalPage(`document.querySelector('.comment-form.open .comment-cancel').click(); document.querySelector('.html-stage').scrollIntoView({ block: 'start', behavior: 'instant' }); scrollBy(0, -120)`);
            await home.quiet();
          }
        } finally { await home.close(); }
      });

      await row('once sent, in the sent round and in its file on disk, a number and an entry still show the comment\'s words, and nothing there can be changed', async () => {
        const { home, id } = await pair(desktop);
        await home.close();
        await postJson(`http://127.0.0.1:${port}/api/board/${id}/submit`, { action: 'send', round: 1, answers: [{ id: 'q1', status: 'answered', choice: 'Yes', note: '' }],
          comments: [{ blockId: 'h1', anchor: { kind: 'dom', ref: '1.2', hint: 'Skicka in Nästa steg' }, text: 'Ett' }, { blockId: 'h1', anchor: { kind: 'block' }, text: 'Allt' }] }, daemon.secret);
        const { pageUrl } = copyArchive(path.join(daemon.home, 'pages'), id, 'part-comment');
        for (const [what, url] of [['sent', `http://127.0.0.1:${port}/b/${id}`], ['on disk', pageUrl]]) {
          const tab = await openTab(send, onEvent, url, sessionToken(daemon.secret), { width: 1280, height: 900, theme: 'light', expr: '1' });
          try {
            const SAID = `(function () { var b = document.querySelector('.comment-said'), r = b && b.getBoundingClientRect(); return r && r.width ? { text: b.textContent, inputs: b.querySelectorAll('input').length, inWindow: r.left >= 0 && r.top >= 0 && r.right <= innerWidth && r.bottom <= innerHeight, focus: document.activeElement.textContent } : null; })()`;
            await clickAt(tab, await numberAt(tab, 1));
            assert.deepEqual(await tab.until(SAID, `${what}: the comment read`), { text: 'Comment 1 on Skicka in Nästa stegEttClose', inputs: 0, inWindow: true, focus: 'Close' }, what);
            await pressKey(tab, 'Escape');
            await tab.until(`!document.querySelector('.comment-said') && document.activeElement.textContent === '1'`, `${what}: Escape closes it`);
            await tab.evalPage(`document.querySelector('.comment-list').scrollIntoView({ block: 'center', behavior: 'instant' })`);
            await tab.quiet();
            await tap(tab, '.comment-item:nth-child(2) .comment-anchor');
            assert.equal((await tab.until(SAID, `${what}: the entry's`)).text, 'Comment 2 on The whole mockAlltClose', what);
            await tab.quiet();
            await tap(tab, '.comment-close');
            await tab.until(`!document.querySelector('.comment-said')`, `${what}: Close closes it`);
          } finally { await tab.close(); }
        }
      });

      await row('on a go page an entry brings its part into view under the header, with its box beside it', async () => {
        const id = await post({ title: 'Go', blocks: [{ kind: 'html', page: 'go', html: '<h1>Fråga</h1><section style="height:1400px"><h2>Nästa steg</h2><p>Skicka kallelser</p></section>' }, single] });
        const tab = await openTab(send, onEvent, `http://127.0.0.1:${port}/b/${id}`, sessionToken(daemon.secret), { width: 1280, height: 900, theme: 'light', expr: '1' });
        try {
          await tab.evalPage(`document.querySelector('#comment-mode-toggle').click(); document.querySelector('.html-stage').scrollIntoView({ block: 'start', behavior: 'instant' }); scrollBy(0, -100)`);
          await tab.quiet();
          const at = await tab.evalPage(`(function () { var f = document.querySelector('.html-stage'), r = f.getBoundingClientRect(); return { x: r.left, y: r.top, w: r.width }; })()`);
          for (let y = 60; y < 260 && !(await tab.evalPage(`!!${OPEN} && /^Skicka/.test(document.querySelector('.comment-form.open .comment-on').textContent)`)); y += 14) {
            await pressMock(tab, { x: at.x + 90, y: at.y + y });
            await tab.quiet();
          }
          const first = await boxIn(tab, m => m.reads === 'Skicka kallelser in Nästa steg');
          await tab.sp('Input.insertText', { text: 'Kortare' });
          await pressKey(tab, 'Enter');
          await tab.until(`document.querySelector('.comment-item')`, 'the comment listed');
          await tab.evalPage(`document.querySelector('.comment-item').scrollIntoView({ block: 'center', behavior: 'instant' })`);
          await tab.quiet();
          const gone = await tab.evalPage(`[document.querySelector('.anchor-pin').getBoundingClientRect().top, document.querySelector('.html-stage').getBoundingClientRect().height, pageYOffset]`);
          assert.ok(gone[0] < 0, `setup: the part is out of view: ${gone}`);
          await tap(tab, '.comment-item .comment-anchor');
          const back = await boxIn(tab, m => m.part && m.text === 'Kortare' && m.part.top > 40 && m.part.bottom < m.h, 'the part back in view');
          assertBeside(back, 'a go page');
          assert.equal(Math.round(back.part.height), Math.round(first.part.height));
        } finally { await tab.close(); }
      });

      await row('a part in a closed row of a go page: the box stands beside it, its number waits on the row once that is shut, and its entry opens the row again', async () => {
        const id = await post({ title: 'Go', blocks: [{ kind: 'html', page: 'go', html: HOME + '<div class="folds"><details class="fold"><summary>Checklistan</summary><div class="text"><p style="width:120px">Rad ett</p></div></details></div>' }, single] });
        const tab = await openTab(send, onEvent, `http://127.0.0.1:${port}/b/${id}`, sessionToken(daemon.secret), { width: 1280, height: 900, theme: 'light', expr: HEAR });
        try {
          await tab.until(`document.querySelector('.html-stage').clientHeight > 900`, 'the page at its height');
          /** Where the middle of the element `ref` stands in the window, brought into it. */
          const middle = async ref => {
            for (let last = null, tries = 0; tries < 20; tries++) {
              await tab.evalPage(`window.__heard = []; document.querySelector('.html-stage').contentWindow.postMessage({ cb: 'cb-stage', type: 'locate', requestId: 'row', refs: ['${ref}'] }, '*')`);
              const at = await tab.until(`(function () { var m = window.__heard.filter(function (h) { return h.type === 'positions' && h.requestId === 'row'; })[0], r = document.querySelector('.html-stage').getBoundingClientRect(); var p = m && m.positions['${ref}']; return p && { x: Math.round(r.left + p.left + p.width / 2), y: Math.round(r.top + p.top + p.height / 2) }; })()`, `where ${ref} stands`);
              if (JSON.stringify(at) === JSON.stringify(last) && at.y > 200 && at.y < 700) return at;
              last = at;
              await tab.evalPage(`scrollBy({ top: ${at.y < 200 || at.y > 700 ? at.y - 450 : 0}, behavior: 'instant' })`);
              await tab.quiet();
            }
            throw new Error(`setup: ${ref} never stood still in the window`);
          };
          const [HEAD, LINE] = ['3.1.1', '3.1.2.1'];
          await clickAt(tab, await middle(HEAD));
          await tab.quiet();
          await tab.evalPage(`document.querySelector('#comment-mode-toggle').click()`);
          await pressMock(tab, await middle(LINE));
          const open = await boxIn(tab, m => m.part && m.reads === 'Rad ett in Historik');
          assertBeside(open, 'in the open row');
          await tab.sp('Input.insertText', { text: 'Kortare' });
          await pressKey(tab, 'Enter');
          await tab.until(`!${OPEN}`, 'the comment added');
          await tab.evalPage(`document.querySelector('#comment-mode-toggle').click()`);
          const head = await middle(HEAD);
          await clickAt(tab, head);
          await tab.quiet();
          assert.deepEqual(await middle(LINE), await middle(HEAD), 'the row is shut: the line is where its heading is');
          assert.ok(Math.abs((await numberAt(tab, 1)).y - (await middle(HEAD)).y) < 40, 'the number on the shut row');
          await tap(tab, '.comment-item .comment-anchor');
          const back = await boxIn(tab, m => m.part && m.text === 'Kortare' && Math.round(m.part.width) === Math.round(open.part.width), 'the box beside the line in the row it opened');
          assertBeside(back, 'by its entry');
          assert.notDeepEqual(await middle(LINE), await middle(HEAD), 'the row stands open');
        } finally { await tab.close(); }
      });

      await row('what the Tab key goes to is never left under the box: it steps aside, open and with what it holds, and stands beside its part again once the focus is elsewhere', async () => {
        const links = Array.from({ length: 12 }, (_, i) => `[Länk ${i + 1}, lång nog att nå in under rutan](https://example.com/${i + 1})`).join('\n\n');
        const id = await post({ title: 'Tab', blocks: [{ kind: 'html', html: '<h2 style="margin:90px 0 0;width:100px;height:20px">Kort</h2>' }, { kind: 'markdown', text: links }] });
        const home = await desktop(id);
        try {
          await home.until(`document.querySelector('.html-stage').clientHeight < 200`, 'the mock at its height');
          await home.evalPage(`document.querySelector('.mode-toggle').click()`);
          const at = await home.evalPage(`(function () { var r = document.querySelector('.html-stage').getBoundingClientRect(); return { x: r.left + 50, y: r.top + 100 }; })()`);
          for (const text of ['', 'Kortare']) {
            await pressOpen(home, at, OPEN);
            if (text) await home.sp('Input.insertText', { text });
            const start = await boxIn(home, m => m.part && m.reads === 'Kort' && m.text === text && m.focus);
            const under = await home.evalPage(`[].filter.call(document.querySelectorAll('.markdown-block a[href]'), function (a) { var r = a.getBoundingClientRect(); return r.left < ${start.box.right} && r.right > ${start.box.left} && r.top < ${start.box.bottom} && r.bottom > ${start.box.top}; }).map(function (a) { return a.textContent; })`);
            assert.ok(under.length > 1, `setup: links stand under the box: ${under}`);
            const met = [];
            for (let i = 0; i < 40 && met.length < under.length; i++) {
              await pressKey(home, 'Tab');
              const on = await home.evalPage('document.activeElement.textContent');
              if (!under.includes(on)) continue;
              const m = await boxIn(home, b => !b.focus);
              const r = await home.evalPage(`(function () { var r = document.activeElement.getBoundingClientRect(); return { left: r.left, top: r.top, right: r.right, bottom: r.bottom }; })()`);
              assert.ok(m.box.left >= r.right || m.box.right <= r.left || m.box.top >= r.bottom || m.box.bottom <= r.top, `${on} is under the box: ${JSON.stringify([r, m.box])}`);
              assert.ok(m.text === text && m.onTop && m.box.left >= 0 && m.box.top >= 0 && m.box.right <= m.w && m.box.bottom <= m.h, JSON.stringify(m));
              met.push(on);
            }
            assert.deepEqual(met, under);
            await home.evalPage(`document.querySelector('.comment-form.open input').focus()`);
            const again = await boxIn(home, m => m.focus);
            assert.deepEqual([again.box.left, again.box.top - again.part.top], [start.box.left, start.box.top - start.part.top]);
            if (!text) await pressKey(home, 'Escape');
          }
        } finally { await home.close(); }
      });

      await row('a click beside a drawn diagram\'s nodes opens the box on the whole of it, inline and zoomed, and a drag that pans it does not', async () => {
        const id = await post({ title: 'Flow', blocks: [DIAGRAM, TEXT] });
        const home = await desktop(id);
        try {
          await home.until(`document.querySelector('pre.mermaid svg g.node')`, 'the diagram drawn');
          await home.evalPage(`document.querySelector('.mode-toggle').click()`);
          const beside = sel => home.evalPage(`(function () { var r = document.querySelector('${sel}').getBoundingClientRect(), n = document.querySelectorAll('${sel} g.node')[1].getBoundingClientRect(); return { x: Math.min(n.right + 60, r.right - 6), y: r.bottom - 6 }; })()`);
          await clickAt(home, await beside('pre.mermaid'));
          await boxIn(home, m => m.reads === 'The whole diagram');
          await pressKey(home, 'Escape');
          await home.evalPage(`document.querySelector('.mermaid-block .pull-out').click()`);
          await home.until(`document.querySelector('.lens-canvas g.node')`, 'full size');
          await home.quiet();
          const at = await beside('.lens-stage');
          await home.sp('Input.dispatchMouseEvent', { type: 'mousePressed', ...at, button: 'left', clickCount: 1 });
          for (let i = 1; i <= 5; i++) await home.sp('Input.dispatchMouseEvent', { type: 'mouseMoved', x: at.x - 20 * i, y: at.y - 10 * i, button: 'left', buttons: 1 });
          await home.sp('Input.dispatchMouseEvent', { type: 'mouseReleased', x: at.x - 100, y: at.y - 50, button: 'left', clickCount: 1 });
          await home.quiet();
          assert.equal(await home.evalPage(`!!${OPEN}`), false, 'a drag is no click');
          await clickAt(home, await beside('.lens-stage'));
          await boxIn(home, m => m.reads === 'The whole diagram');
        } finally { await home.close(); }
      });

      await row('a box that holds text stays open and on top as its mock goes to full size and back, Comment off', async () => {
        const id = await post({ title: 'Kept', blocks: [{ kind: 'html', html: HOME, title: 'Förslaget' }, TEXT] });
        const home = await openTab(send, onEvent, `http://127.0.0.1:${port}/b/${id}`, sessionToken(daemon.secret), { width: 1280, height: 900, theme: 'light', expr: '1' });
        try {
          await home.evalPage(`document.querySelector('.mode-toggle').click()`);
          const at = await home.evalPage(`(function () { var r = document.querySelector('.html-stage').getBoundingClientRect(); return { x: r.left + 50, y: r.top + 75 }; })()`);
          await pressOpen(home, at, OPEN);
          await home.sp('Input.insertText', { text: 'Kortare' });
          const before = await boxIn(home, m => m.part && m.text === 'Kortare');
          await home.evalPage(`document.querySelector('.mode-toggle').click(); document.querySelector('.html-block .pull-out').click()`);
          const full = await boxIn(home, m => m.part && m.mock.height > before.mock.height + 50);
          assertBeside(full, 'at full size');
          await pressKey(home, 'Escape');
          assert.deepEqual([(await boxIn(home)).text, await home.evalPage(`!!document.querySelector('.fs-on')`)], ['Kortare', true]);
          await home.evalPage(`document.querySelector('.fs-back').click()`);
          const back = await boxIn(home, m => m.part && m.mock.height === before.mock.height);
          assertBeside(back, 'back on the page');
          assert.equal(back.text, 'Kortare');
        } finally { await home.close(); }
      });

      await row('an update that sends the mock again as it was leaves the open box on its part, with its words, and Enter adds it there', async () => {
        const mock = { kind: 'html', html: HOME, title: 'Förslaget' };
        const id = await post({ title: 'Sent again', wait: true, blocks: [mock, single] });
        const home = await desktop(id);
        try {
          await pressComment(home);
          const at = await home.evalPage(`(function () { var r = document.querySelector('.html-stage').getBoundingClientRect(); return { x: r.left + 50, y: r.top + 75 }; })()`);
          await pressOpen(home, at, OPEN);
          await home.sp('Input.insertText', { text: 'Kortare' });
          const before = await boxIn(home, m => m.part && m.text === 'Kortare');
          await home.evalPage(`${OPEN}.__old = true`);
          await postJson(`http://127.0.0.1:${port}/api/board`, { boardId: id, blocks: [{ id: 'h1', ...mock }] }, daemon.secret);
          await home.until(`${OPEN} && !${OPEN}.__old`, 'the update');
          const after = await boxIn(home, m => m.text === 'Kortare' && m.part);
          assert.deepEqual([after.box, after.part, after.reads, after.onTop], [before.box, before.part, before.reads, true]);
          await home.evalPage(`${OPEN}.querySelector('input').focus()`);
          await pressKey(home, 'Enter');
          await home.until(`!${OPEN}`, 'the comment added');
          assert.ok(await numberAt(home, 1));
        } finally { await home.close(); }
      });

      // A mock that says what it is told to, as its own script could at any moment.
      const LOW = (name, height = 260) => `<section style="padding:20px;box-sizing:border-box;height:${height}px"><h2 style="margin:0;height:30px">${name}</h2><p style="margin:0;width:120px;height:30px">Rad i ${name}</p><p style="position:absolute;margin:0;left:20px;top:${height - 30}px;width:120px;height:20px">Fot i ${name}</p></section><script>addEventListener('message', function (ev) { if (ev.data && ev.data.forge) parent.postMessage(Object.assign({ cb: 'cb-stage', type: 'click', tag: 'P', heading: 0, holds: -1 }, ev.data.forge), '*'); });</script>`;
      const forge = (tab, i, data) => tab.evalPage(`document.querySelectorAll('.html-stage')[${i}].contentWindow.postMessage({ forge: ${JSON.stringify(data)} }, '*')`);
      const READS = name => `(${OPEN} || document.body).querySelector('.comment-on').textContent === '${name}'`;
      const opened = tab => tab.evalPage(`[].map.call(document.querySelectorAll('.comment-form.open .comment-on'), function (e) { return e.textContent; })`);
      const spot = (tab, i, x, y) => tab.evalPage(`(function () { var f = document.querySelectorAll('.html-stage')[${i}], r = f.getBoundingClientRect(); return { x: r.left + f.clientLeft + ${x}, y: r.top + f.clientTop + ${y} }; })()`);

      for (const [how, open, finger] of [['a mouse', desktop, false], ['a finger', phoneTab, true]]) {
        await row(`the first press of ${how} on a page, with the focus nowhere or in an empty answer, opens the box with the focus in it, and one in another mock closes it empty and opens its own; a click a mock only says leaves the focus and the other box where they are`, async () => {
          const FIELD = `document.querySelector('textarea[data-answer-for]')`;
          for (const from of ['nowhere', 'an empty answer']) {
            const id = await post({ title: 'Pressed: ready to build', blocks: [{ kind: 'html', html: LOW('Ett'), title: 'Ett' }, { kind: 'html', html: LOW('Två'), title: 'Två' }, { kind: 'question', prompt: 'Why?', widget: 'text' }] });
            const tab = await open(id);
            try {
              await mocksAtHeight(tab);
              await pressComment(tab);
              if (from !== 'nowhere') assert.ok(await tab.evalPage(`${FIELD}.focus({ preventScroll: true }), document.activeElement === ${FIELD}`), 'setup: the answer has the focus');
              assert.deepEqual(await opened(tab), [], 'setup: no box is open');
              await tab.quiet();
              for (const [i, name] of [[0, 'Ett'], [1, 'Två'], [0, 'Ett']]) {
                await tab.evalPage(`document.querySelectorAll('.html-stage')[${i}].scrollIntoView({ block: 'center', behavior: 'instant' })`);
                await tab.quiet();
                await pressMock(tab, await spot(tab, i, 40, 65), { finger });
                const m = await boxIn(tab, b => b.reads === `Rad i ${name} in ${name}`, `the box of ${name}, from ${from}`);
                assert.deepEqual([m.focus, await opened(tab)], [true, [`Rad i ${name} in ${name}`]], `${name}, from ${from}`);
              }
              await tab.evalPage(`${FIELD}.focus({ preventScroll: true })`);
              await forge(tab, 1, { ref: '1.2', text: 'Rad i Två' });
              await tab.until(`document.querySelectorAll('.comment-form.open').length === 2`, 'the box the mock asked for');
              await tab.sp('Input.insertText', { text: 'Till frågan' });
              assert.deepEqual(await tab.evalPage(`[${FIELD}.value].concat([].map.call(document.querySelectorAll('.comment-form.open input'), function (e) { return e.value; }))`), ['Till frågan', '', '']);
            } finally { await tab.close(); }
          }
        });
      }

      await row('a mock on another screen of its strip opens no box and closes none', async () => {
        const id = await post({ title: 'Out of sight', blocks: [{ kind: 'strip', title: 'The screens', shots: ['Ett', 'Två'].map(title => ({ title, after: { kind: 'html', html: LOW(title) } })) }, single] });
        const tab = await desktop(id);
        try {
          await pressComment(tab);
          await tab.quiet();
          await pressOpen(tab, await spot(tab, 0, 40, 65), READS('Rad i Ett in Ett'));
          await tab.evalPage(`window.__said = 0; window.addEventListener('message', function (ev) { if (ev.data && ev.data.type === 'click') window.__said++; }); document.querySelectorAll('.html-stage')[1].focus()`);
          await forge(tab, 1, { ref: '1.2', text: 'Rad i Två' });
          await tab.until('window.__said === 1', 'the click the hidden mock says');
          assert.deepEqual(await opened(tab), ['Rad i Ett in Ett']);
        } finally { await tab.close(); }
      });

      await row('the box of a part at its mock\'s foot, or of one a mock says stands past it, stays in the mock where it fits, off the page\'s own controls', async () => {
        const id = await post({ title: 'At the foot', blocks: [{ kind: 'html', html: LOW('Ett', 400), title: 'Ett' }, single] });
        const tab = await desktop(id);
        try {
          await mocksAtHeight(tab);
          await pressComment(tab);
          await tab.quiet();
          await pressOpen(tab, await spot(tab, 0, 40, 380), READS('Fot i Ett in Ett'));
          const inside = (m, what) => assert.ok(m.box.top >= m.mock.top && m.box.bottom <= m.mock.bottom, `${what}: ${JSON.stringify(m)}`);
          const foot = await boxIn(tab, m => m.part && m.reads === 'Fot i Ett in Ett');
          inside(foot, 'pressed');
          assertBeside(foot, 'pressed');
          for (const [what, top] of [['under', 395], ['over', -20]]) {
            await forge(tab, 0, { ref: what === 'under' ? '1.2' : '1.1', text: what, box: { left: 0, top, width: 100, height: 10 } });
            inside(await boxIn(tab, m => m.reads.startsWith(what)), what);
          }
        } finally { await tab.close(); }
      });

      await row('the box of a wide row in the middle of a mock with no room over or under it there reaches past the mock and leaves the row in view', async () => {
        const id = await post({ title: 'Little room', blocks: [{ kind: 'html', html: '<section style="height:300px"><h2 style="margin:0;height:140px">Ett</h2><p style="margin:0;height:40px">Mitt i</p></section>', title: 'Ett' }, single] });
        const tab = await desktop(id);
        try {
          await mocksAtHeight(tab);
          await pressComment(tab);
          await tab.quiet();
          await pressOpen(tab, await spot(tab, 0, 40, 160), READS('Mitt i in Ett'));
          assertBeside(await boxIn(tab, m => m.part), 'in the middle');
        } finally { await tab.close(); }
      });

      await row('on a page zoomed by the fingers, where the window measures less than the page shows, a press in a mock lower down still opens its box', async () => {
        const id = await post({ title: 'Zoomed', blocks: [...['Ett', 'Två'].map(title => ({ kind: 'html', html: LOW(title, 260), title })), single] });
        const tab = await desktop(id);
        try {
          await mocksAtHeight(tab);
          await pressComment(tab);
          await tab.quiet();
          const at = await spot(tab, 1, 40, 65);
          await tab.evalPage(`void [['visualViewport', { scale: 2, offsetTop: 300, height: 450 }], ['innerHeight', 300]].forEach(function (e) { Object.defineProperty(window, e[0], { configurable: true, value: e[1] }); })`);
          assert.ok(at.y > 300, `setup: the press is lower than the window says it is tall: ${at.y}`);
          await pressOpen(tab, at, READS('Rad i Två in Två'));
        } finally { await tab.close(); }
      });

      await row('Send with a comment never added brings what it is on back into view, its box beside it', async () => {
        const id = await post({ title: 'Not added', blocks: [{ kind: 'html', html: TALL, title: 'Förslaget' }, { kind: 'markdown', text: 'Ett stycke.\n\n'.repeat(60) }, { ...single, widget: 'rank' }] });
        const tab = await desktop(id);
        try {
          await mocksAtHeight(tab);
          await pressComment(tab);
          await tab.quiet();
          await pressOpen(tab, await spot(tab, 0, 60, 140), READS('Skicka in Nästa steg'));
          await tab.sp('Input.insertText', { text: 'Kortare' });
          await tab.evalPage(`scrollTo({ top: document.documentElement.scrollHeight, behavior: 'instant' })`);
          await tab.quiet();
          await tab.until(`document.querySelector('.html-stage').getBoundingClientRect().bottom < 0`, 'setup: the mock out of view');
          await clickAt(tab, await tab.evalPage(`(function () { var r = document.querySelector('button#send-btn').getBoundingClientRect(); return { x: r.left + r.width / 2, y: r.top + r.height / 2 }; })()`));
          await tab.until(`/not added/.test(document.querySelector('button#send-btn').textContent)`, 'Send asks');
          const m = await boxIn(tab, b => b.part && b.part.top > 0 && b.part.bottom < b.h, 'the part back in view');
          assertBeside(m, 'after Send asked');
        } finally { await tab.close(); }
      });

      await row('the box keeps clear of the bar at the window\'s foot and of a phone\'s keyboard, and typing in one whose mock is out of view brings the mock back', async () => {
        for (const open of [desktop, phoneTab]) {
          const id = await post({ title: 'Kept clear: ready to build', blocks: [...['Noll', 'Ett', 'Två', 'Tre'].map(title => ({ kind: 'html', html: LOW(title, 700), title })), single] });
          const tab = await open(id);
          try {
            await mocksAtHeight(tab);
            await pressComment(tab);
            await tab.evalPage(`document.querySelectorAll('.html-stage')[1].scrollIntoView({ block: 'center', behavior: 'instant' }); scrollBy({ top: -150, behavior: 'instant' })`);
            await tab.quiet();
            await pressOpen(tab, await spot(tab, 1, 40, 65), READS('Rad i Ett in Ett'));
            const start = await boxIn(tab, m => m.part && m.box.top >= m.part.bottom);
            const line = Math.round(start.part.bottom) + 60;
            assert.ok(start.box.bottom > line, 'setup: the box stands where the keyboard comes');
            await tab.evalPage(`void Object.defineProperty(window, 'visualViewport', { configurable: true, value: { scale: 1, offsetTop: 0, height: ${line} } })`);
            const typed = await boxIn(tab, m => m.box.bottom <= line, 'the box over the keyboard');
            assertBeside(typed, 'over the keyboard');
            await tab.evalPage(`delete window.visualViewport`);
            await boxIn(tab, m => m.box.top === start.box.top, 'the box back under the part');
            const bar = `document.querySelector('.send-bar').getBoundingClientRect().top`;
            // The part just over the bar, where under it the box would stand on the bar.
            await tab.evalPage(`scrollBy({ top: ${start.part.bottom} - ${bar} + 60, behavior: 'instant' })`);
            const low = await boxIn(tab, m => m.y !== start.y || m.part.bottom !== start.part.bottom);
            const top = await tab.evalPage(bar);
            assert.ok(low.part.bottom < top && low.part.bottom + 10 + low.box.height > top, `setup: under the part the box would stand on the bar: ${JSON.stringify([low, top])}`);
            assert.ok(low.box.bottom <= top, `${low.box.bottom} over the bar at ${top}`);
            assertBeside(low, 'over the bar');

            await tab.evalPage(`scrollTo({ top: document.documentElement.scrollHeight, behavior: 'instant' })`);
            await tab.until(`document.querySelector('.comment-form.open').classList.contains('is-away')`, 'the mock out of view');
            await tab.sp('Input.insertText', { text: 'K' });
            assertBeside(await boxIn(tab, m => m.text === 'K' && m.part && m.mock.bottom > 0), 'its mock back');
          } finally { await tab.close(); }
        }
      });

      const WHITE = '#ffffff', DARK = '#141824';
      const HALVES = [WHITE, DARK].map(colour => `<section style="position:relative;height:300px;margin:0;background:${colour};color:${colour === DARK ? WHITE : DARK}"><h2 style="margin:0;height:30px">Del</h2><b style="position:absolute;left:40px;top:60px;width:60px;height:20px;font:16px/20px sans-serif">Skicka</b> </section>`).join('');
      for (const [what, page] of [['a mock', null], ['a go page', 'go']]) {
        await row(`${what}, in both themes, on white and on dark: the line round a part is 3 to 1 against what is under it, the box has an edge, and the number leaves the word clear`, async () => {
          const id = await post({ title: 'Halves', blocks: [{ kind: 'html', html: HALVES, ...(page ? { page } : { title: 'Förslaget' }) }, single] });
          for (const theme of ['light', 'dark']) {
            const tab = await openTab(send, onEvent, `http://127.0.0.1:${port}/b/${id}`, sessionToken(daemon.secret), { width: 1280, height: 900, theme, expr: HEAR });
            try {
              await pressComment(tab, page ? '#comment-mode-toggle' : '.comment-btn');
              for (const [n, ref, under] of [[1, '1.2', WHITE], [2, '2.2', DARK]]) {
                await tab.quiet();
                const wordAt = async () => {
                  await tab.evalPage(`window.__heard = []; document.querySelector('.html-stage').contentWindow.postMessage({ cb: 'cb-stage', type: 'locate', requestId: 'row', refs: ['${ref}'] }, '*')`);
                  return tab.until(`(function () { var m = window.__heard.filter(function (h) { return h.type === 'positions' && h.requestId === 'row'; })[0], f = document.querySelector('.html-stage'), r = f.getBoundingClientRect(), p = m && m.positions['${ref}']; return p && { x: r.left + f.clientLeft + p.left, y: r.top + f.clientTop + p.top, height: p.height }; })()`, `where ${ref} stands`);
                };
                const at = await wordAt();
                await pressOpen(tab, { x: at.x + 30, y: at.y + 10 }, OPEN);
                const box = await boxIn(tab, m => m.part && m.reads === 'Skicka in Del');
                assertBeside(box, `${theme} ${under}`);
                const drawn = await tab.evalPage(`(function () { var f = getComputedStyle(${OPEN}), p = getComputedStyle(document.querySelector('.comment-part')); return { line: p.borderTopColor, second: p.boxShadow.match(/^(rgb[^)]*\\)|color[^)]*\\))/)[0], fill: f.backgroundColor, edge: f.borderTopColor, wide: f.borderTopWidth }; })()`);
                assert.ok(Math.max(contrast(drawn.line, under), contrast(drawn.second, under)) >= 3, `${theme}, on ${under}: ${JSON.stringify(drawn)}`);
                assert.equal(drawn.wide, '1px');
                assert.ok(contrast(over(drawn.edge, drawn.fill), under) >= 1.4, `the box's edge, ${theme}, on ${under}: ${JSON.stringify(drawn)}`);
                await tab.sp('Input.insertText', { text: 'Kortare' });
                await pressKey(tab, 'Enter');
                await tab.until(`!${OPEN}`, 'the comment added');
                const number = await numberAt(tab, n), word = await wordAt();
                const on = numberOn({ left: word.x, top: word.y, height: word.height });
                assert.ok(Math.abs(number.x - on.left) <= 1 && Math.abs(number.y - on.top) <= 1, `number ${n}, ${theme}: ${JSON.stringify([number, word])}`);
              }
              await tab.evalPage(`localStorage.clear()`);
            } finally { await tab.close(); }
          }
        });
      }

      await row('a node of a diagram drawn in a mock is outlined alone, and Bigger part goes to its whole diagram, then to what is around it', async () => {
        const id = await post({ title: 'Drawn in a mock', blocks: [{ kind: 'html', title: 'Flödet', html: '<section style="padding:20px;height:420px"><h2 style="margin:0">Under</h2><pre class="mermaid">flowchart LR\n  a[Klick] --> b[Ruta]</pre></section><section style="height:300px"><p>Mer</p></section>' }, TEXT] });
        const home = await openTab(send, onEvent, `http://127.0.0.1:${port}/b/${id}`, sessionToken(daemon.secret), { width: 1280, height: 900, theme: 'light', expr: HEAR });
        try {
          await home.evalPage(`document.querySelector('.mode-toggle').click()`);
          await home.until(`parseInt(document.querySelector('.html-stage').style.height, 10) > 500`, 'the mock at its height');
          await home.quiet();
          const f = await home.evalPage(`(function () { var r = document.querySelector('.html-stage').getBoundingClientRect(); return { x: r.left, y: r.top }; })()`);
          for (let dy = 80; dy < 200; dy += 12) {
            await pressMock(home, { x: f.x + 70, y: f.y + dy });
            if (await waitFor(() => home.evalPage(`(document.querySelector('.comment-form.open .comment-on') || {}).textContent === 'Graph: Klick in Under'`), { timeoutMs: 700 }).catch(() => false)) break;
          }
          const node = await boxIn(home, m => m.part && m.reads === 'Graph: Klick in Under');
          assertBeside(node, 'the node');
          await tap(home, acts('bigger'));
          const graph = await boxIn(home, m => m.part && m.reads === 'Graph in Under');
          assert.ok(graph.part.width > node.part.width * 2 && graph.part.height >= node.part.height, JSON.stringify([node.part, graph.part]));
          await tap(home, acts('bigger'));
          await boxIn(home, m => m.part && m.reads === 'Under' && m.part.height > graph.part.height);
          await tap(home, acts('cancel'));
          // Its number stands on the node, not where the graph starts.
          let x = node.part.left + node.part.width / 2;
          for (const name of ['Klick', 'Ruta']) {
            for (;; x += 20) {
              assert.ok(x < graph.part.right, `setup: no node ${name}`);
              await pressMock(home, { x, y: node.part.top + node.part.height / 2 });
              if (await waitFor(() => home.evalPage(`(document.querySelector('.comment-form.open .comment-on') || {}).textContent === 'Graph: ${name} in Under'`), { timeoutMs: 400 }).catch(() => false)) break;
              await pressKey(home, 'Escape'); // the box may stand over the next node
            }
            await home.sp('Input.insertText', { text: name });
            await pressKey(home, 'Enter');
            await home.until(`!${OPEN}`, 'added');
          }
          const pins = await home.until(`(function () { var p = document.querySelectorAll('.anchor-pin'); return p.length === 2 && [].map.call(p, function (e) { var r = e.getBoundingClientRect(); return r.left + r.width / 2; }); })()`, 'two numbers');
          assert.ok(Math.abs(pins[0] - node.part.left) < 12 && pins[1] - pins[0] > node.part.width, `${pins} by nodes from ${node.part.left}, ${node.part.width} wide`);
          await clickAt(home, await numberAt(home, 2));
          const again = await boxIn(home, m => m.part && m.text === 'Ruta');
          assert.ok(Math.abs(again.part.width - node.part.width) < 40 && again.part.left > node.part.right, `the line is round the node again: ${JSON.stringify(again.part)}`);
        } finally { await home.close(); }
      });

      await row('parts a mock\'s script draws are pressed with Comment on and nothing in the mock acts, are named in words kept apart and by the stored section around them past a smaller heading the script draws, and read the same in the box, the list, the packet and the page after Send', async () => {
        const id = await post({ title: 'Drawn by its script', blocks: [{ kind: 'html', html: DRAWN, title: 'Förslaget' }, TEXT] });
        const home = await openTab(send, onEvent, `http://127.0.0.1:${port}/b/${id}`, sessionToken(daemon.secret), { width: 1280, height: 900, theme: 'light', expr: `window.__mock = []; window.addEventListener('message', function (ev) { if (ev.data && ev.data.mock) window.__mock.push(ev.data.mock); });` });
        try {
          await home.until(`document.querySelector('.html-stage').clientHeight > 400`, 'the mock at its height');
          await pressComment(home);
          await home.quiet();
          const f = await home.evalPage(`(function () { var r = document.querySelector('.html-stage').getBoundingClientRect(); return { x: r.left, y: r.top }; })()`);
          const spots = { 'a drawn tick box': [10, 99], 'the name beside it': [40, 107], 'a button its script draws anew': [60, 145], 'a stored part it moved': [60, 215], 'a row that opens': [60, 245], 'a drawn sign with a label': [314, 106] };
          const names = [];
          for (const [what, [x, y]] of Object.entries(spots)) {
            await pressOpen(home, { x: f.x + x, y: f.y + y }, OPEN);
            const m = await boxIn(home, n => n.part);
            assertBeside(m, what);
            assert.equal(m.focus, true, `${what}: ${JSON.stringify(m)}`);
            names.push(m.reads);
            if (what === 'the name beside it') {
              await tap(home, acts('bigger'));
              names.push((await boxIn(home, n => n.part && n.part.width > m.part.width + 20)).reads);
            }
            if (what === 'a drawn tick box') { await pressKey(home, 'Escape'); continue; }
            await home.sp('Input.insertText', { text: what });
            await pressKey(home, 'Enter');
            await home.until(`!${OPEN}`, 'the comment added');
          }
          assert.deepEqual(names, ['field in Förslag', 'Eva Marie Sandersson in Förslag', 'Eva Marie Sandersson Huvudkontakten in Förslag', 'Lägg till in Förslag', 'Skicka kallelser in Nästa steg', 'Mer in Nästa steg', 'Dölj in Förslag']);
          assert.deepEqual(await home.evalPage('window.__mock'), [], 'the mock heard nothing of it');
          const kept = names.slice(2);
          const LISTED = `[].map.call(document.querySelectorAll('.comment-anchor'), function (e) { return e.textContent.replace(/^#[0-9]+ · /, ''); })`;
          assert.deepEqual(await home.evalPage(LISTED), kept, 'the list');

          await pressComment(home);
          await home.quiet();
          await pressMock(home, { x: f.x + 60, y: f.y + 107 });
          await home.until(`window.__mock.indexOf('change') !== -1`, 'with Comment off the box ticks');

          await home.sp('Page.reload', {});
          await home.until(`JSON.stringify(${LISTED}) === ${JSON.stringify(JSON.stringify(kept))}`, 'the unsent comments back');
          await tap(home, 'button#send-btn');
          const { comments } = await getJson(`http://127.0.0.1:${port}/api/board/${id}/wait?round=1`, daemon.secret);
          assert.deepEqual(comments.map(c => [c.part || c.anchor.hint, c.lost]), kept.map(name => [name, undefined]), 'the packet');
          await home.sp('Page.reload', {});
          await home.until(`document.querySelectorAll('.anchor-pin:not(.pin-pending):not(.pin-lost)').length === ${kept.length}`, 'a number on each part');
          assert.deepEqual(await home.evalPage(LISTED), kept, 'the list after Send');
        } finally { await home.close(); }
      });

      await row('on a page that is one mock a press is the mock\'s own too: one on a label comments on the label\'s words and ticks its box, and one in a text field opens the box and leaves the reader typing in the field', async () => {
        const html = `<h2 style="margin:0;height:120px;padding-top:90px">Val</h2><label style="display:block;width:200px;height:30px"><input type="checkbox">Betalt</label><input id="n" aria-label="Namn" style="display:block;width:200px;height:30px"><div style="height:900px"></div>
<script>document.addEventListener('input', function (ev) { parent.postMessage({ mock: ev.target.id ? ev.target.value : ev.target.checked }, '*'); });</script>`;
        const id = await post({ title: 'One mock', wait: true, blocks: [{ kind: 'html', html }] });
        const home = await openTab(send, onEvent, `http://127.0.0.1:${port}/b/${id}`, sessionToken(daemon.secret), { width: 1280, height: 900, theme: 'light', expr: `window.__mock = []; ${HEAR} window.addEventListener('message', function (ev) { if (ev.data && 'mock' in ev.data) window.__mock.push(ev.data.mock); });` });
        try {
          await home.until(`document.body.classList.contains('comment-mode')`, 'Comment on');
          await home.sp('Emulation.setFocusEmulationEnabled', { enabled: true });
          await home.quiet();
          const where = async ref => {
            await home.evalPage(`window.__heard = []; document.querySelector('.html-stage').contentWindow.postMessage({ cb: 'cb-stage', type: 'locate', requestId: 'row', refs: ['${ref}'] }, '*')`);
            return home.until(`(function () { var m = window.__heard.filter(function (h) { return h.requestId === 'row'; })[0], p = m && m.positions['${ref}'], r = document.querySelector('.html-stage').getBoundingClientRect(); return p && { x: r.left + p.left + 45, y: r.top + p.top + 12 }; })()`, ref);
          };
          const label = await where('2');
          await home.evalPage('window.__heard = []');
          await pressOpen(home, label, OPEN);
          assert.equal((await boxIn(home, m => m.part)).reads, 'Betalt in Val');
          assert.deepEqual(await home.evalPage(`[window.__heard.filter(function (h) { return h.type === 'click'; }).length, window.__mock]`), [1, [true]]);
          await pressKey(home, 'Escape');
          await home.until(`!${OPEN}`, 'closed empty');
          await pressOpen(home, await where('3'), OPEN);
          const box = await boxIn(home, m => m.reads === 'Namn in Val');
          assert.equal(box.focus, false);
          await home.evalPage(`window.__mock = []`);
          for (const type of ['keyDown', 'keyUp']) await home.sp('Input.dispatchKeyEvent', { type, key: 'a', code: 'KeyA', ...(type === 'keyDown' ? { text: 'a' } : {}) });
          await home.until(`window.__mock.join() === 'a'`, 'the field takes the key');
          assert.equal((await boxIn(home)).text, '');
        } finally { await home.close(); }
      });

      await row('an entry whose part is in another question\'s picture brings that question and that picture into view, with its box beside the part', async () => {
        const about = (prompt, ...html) => ({ ...single, prompt, context: html.map((h, i) => ({ kind: 'html', title: `Bild ${i + 1}`, html: h })) });
        const id = await post({ title: 'Two questions', blocks: [about('Först?', '<h2>Annat</h2>', HOME), about('Sen?', '<h2>Mer</h2>')] });
        const home = await desktop(id);
        const SEEN = `[document.querySelector('.is-asked .question-prompt').textContent, document.querySelector('.is-asked .ask-tab[aria-current]').textContent]`;
        try {
          await home.evalPage(`document.querySelectorAll('.is-asked .ask-tab')[1].click()`);
          await pressComment(home, '.is-asked .comment-btn');
          await home.quiet();
          const at = await home.evalPage(`(function () { var r = document.querySelector('.is-asked .ask-picture.is-shown iframe').getBoundingClientRect(); return { x: r.left + 50, y: r.top + 75 }; })()`);
          await pressOpen(home, at, READS('Skicka kallelser in Nästa steg'));
          await home.sp('Input.insertText', { text: 'Kortare' });
          await pressKey(home, 'Enter');
          await home.until(`!${OPEN}`, 'added');
          await home.evalPage(`document.querySelectorAll('.is-asked .ask-tab')[0].click(); document.querySelectorAll('.ask-step')[1].click()`);
          await home.until(`${SEEN}[0] === 'Sen?'`, 'the other question');
          await home.evalPage(`document.querySelector('.comment-pending .comment-anchor').click()`);
          const m = await boxIn(home, b => b.part && b.text === 'Kortare');
          assertBeside(m, 'brought up');
          assert.deepEqual(await home.evalPage(SEEN), ['Först?', 'Bild 2']);
        } finally { await home.close(); }
      });

      await row('on a phone a tap picks a part, the box is as wide as its mock allows with every control 44 pixels, and the page scrolls neither way', async () => {
        const id = await post({ title: 'Phone', blocks: [{ kind: 'html', html: HOME, title: 'Förslaget' }, single] });
        const phone = await openPhone(send, onEvent, `http://127.0.0.1:${port}/b/${id}`, sessionToken(daemon.secret));
        try {
          await phone.evalPage(`document.querySelector('.mode-toggle').click()`);
          const at = await phone.evalPage(`(function () { var r = document.querySelector('.html-stage').getBoundingClientRect(); return { x: r.left + 50, y: r.top + 75, scroll: pageYOffset }; })()`);
          await pressMock(phone, at, { finger: true });
          const m = await boxIn(phone, n => n.part && n.reads.startsWith('Skicka kallelser'));
          assertBeside(m, 'phone');
          assert.equal(m.y, at.scroll);
          assert.ok(m.mock.width - m.box.width <= 20, JSON.stringify(m));
          assertPhone(await phoneFaults(phone, ['.comment-bigger', '.comment-cancel', '.comment-form.open [type=submit]', '.comment-form.open input']), ['.comment-bigger', '.comment-cancel', '.comment-form.open [type=submit]', '.comment-form.open input']);
        } finally { await phone.close(); }
      });
    });
  } finally {
    await daemon.stop();
  }
}

runMain('browser-check-part-comment', main);
