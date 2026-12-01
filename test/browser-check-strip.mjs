import assert from 'node:assert/strict';
import { writeFileSync } from 'node:fs';
import { sessionToken } from '../src/secret.mjs';
import { runMain, sleep } from './support.mjs';
import { guardRun, openPhone, openTab, postJson, requireChrome, row, startScratchDaemon, withChrome } from './browser-support.mjs';

guardRun('browser-check-strip', { deadlineMs: 180000 });

const shotArg = process.argv.find(a => a.startsWith('--shot='));
const SHOT_FILE = shotArg ? shotArg.slice('--shot='.length) : null;

const screen = (text, tint) => ({ kind: 'html', html: `<div style="height:220px;display:flex;align-items:center;justify-content:center;font:600 16px/1.4 sans-serif;color:#2d3a4f;background:${tint}">${text}</div>` });
const SHOTS = [
  { title: 'Case list', after: screen('Case list after', '#dcefdf'), before: screen('Case list before', '#dbe3f1') },
  { title: 'Settings', summary: 'The save button moved to the foot.', after: screen('Settings after', '#dcefdf'), before: screen('Settings before', '#dbe3f1') },
  { title: 'Case chat', after: screen('Case chat after', '#dcefdf') },
  { title: 'Sign-in', after: screen('Sign-in after', '#dcefdf'), before: screen('Sign-in before', '#dbe3f1') },
];
const BOARD = {
  title: 'strip browser check',
  blocks: [
    { kind: 'strip', title: 'Pictures', shots: SHOTS },
    { kind: 'question', prompt: 'Merge?', widget: 'single', options: [{ label: 'Merge' }, { label: 'Hold' }] },
  ],
};

const MEASURE = `(function () {
  function box(el) { if (!el) return null; var r = el.getBoundingClientRect(); return { left: r.left, right: r.right, top: r.top, bottom: r.bottom, height: r.height }; }
  var strip = document.querySelector('.round-current .strip-block');
  var row = strip.querySelector('.strip-row');
  return {
    row: { box: box(row), scrollWidth: row.scrollWidth, clientWidth: row.clientWidth },
    page: { scrollWidth: document.documentElement.scrollWidth, clientWidth: document.documentElement.clientWidth },
    shots: [].slice.call(row.children).map(function (s) {
      var before = s.querySelector('details.strip-before');
      return {
        box: box(s),
        after: box(s.querySelector('.stage-wrap')),
        beforeOpen: before ? before.open : null,
        beforeStage: before ? box(before.querySelector('.stage-wrap')) : null,
        noteOpen: s.querySelector('details.strip-note') ? s.querySelector('details.strip-note').open : null,
      };
    }),
  };
})()`;

async function settle(tab) {
  let last = null;
  let since = Date.now();
  const deadline = Date.now() + 20000;
  for (;;) {
    await sleep(100);
    const now = JSON.stringify(await tab.evalPage(MEASURE));
    if (now !== last) { last = now; since = Date.now(); } else if (Date.now() - since >= 500) return JSON.parse(now);
    if (Date.now() >= deadline) throw new Error('layout never held still');
  }
}

async function main() {
  requireChrome('browser-check-strip');
  const daemon = await startScratchDaemon('cb-strip');
  try {
    const port = await daemon.port();
    const origin = `http://127.0.0.1:${port}`;
    const posted = await postJson(`${origin}/api/board`, BOARD, daemon.secret);
    assert.ok(posted.url, JSON.stringify(posted));
    const url = `${origin}${new URL(posted.url).pathname}`;
    await withChrome({ tag: 'cb-strip' }, async ({ send, onEvent }) => {
      const cookie = sessionToken(daemon.secret);

      const desk = await openTab(send, onEvent, url, cookie, { width: 1440, height: 1200, theme: 'light', expr: 'true' });
      try {
        const m = await settle(desk);
        await row('at 1440px the after shots sit in one row, left to right, each stage drawn', () => {
          const tops = m.shots.map(s => Math.round(s.box.top));
          assert.deepEqual(tops, tops.map(() => tops[0]));
          m.shots.slice(1).forEach((s, i) => assert.ok(s.box.left > m.shots[i].box.right, `shot ${i + 2} starts right of shot ${i + 1}`));
          m.shots.forEach((s, i) => assert.ok(s.after.height >= 200, `shot ${i + 1}'s after stage is ${s.after.height}px tall`));
          assert.ok(m.page.scrollWidth <= m.page.clientWidth, 'the page itself never scrolls sideways');
        });
        await row('each before and each note starts closed', () => {
          assert.deepEqual(m.shots.map(s => s.beforeOpen), [false, false, null, false]);
          assert.deepEqual(m.shots.map(s => s.noteOpen), [null, false, null, null]);
        });
        await desk.evalPage(`document.querySelectorAll('.round-current .strip-shot')[1].querySelector('details.strip-before > summary').click()`);
        const opened = await settle(desk);
        await row('a click on Before opens that shot\'s before stage under its after, drawn, and no other', () => {
          assert.deepEqual(opened.shots.map(s => s.beforeOpen), [false, true, null, false]);
          const s = opened.shots[1];
          assert.ok(s.beforeStage.height >= 200, `the before stage is ${s.beforeStage.height}px tall`);
          assert.ok(s.beforeStage.top >= s.after.bottom, 'the before sits under the after');
        });
        if (SHOT_FILE) {
          const bottom = await desk.evalPage(`document.querySelector('.round-current .strip-block').getBoundingClientRect().bottom`);
          const shot = await desk.sp('Page.captureScreenshot', { format: 'png', clip: { x: 0, y: 0, width: 1440, height: Math.ceil(bottom + 24), scale: 1 } });
          writeFileSync(SHOT_FILE, Buffer.from(shot.data, 'base64'));
          console.log(`wrote ${SHOT_FILE}`);
        }
      } finally { await desk.close(); }

      const phone = await openPhone(send, onEvent, url, cookie, { theme: 'dark', expr: 'true' });
      try {
        const m = await settle(phone);
        await row('on a 390px phone the shots stack in one column, full width, and nothing scrolls sideways', () => {
          m.shots.slice(1).forEach((s, i) => assert.ok(s.box.top >= m.shots[i].box.bottom, `shot ${i + 2} sits under shot ${i + 1}`));
          m.shots.forEach((s, i) => assert.ok(Math.abs(s.box.left - m.shots[0].box.left) < 1 && s.box.right <= m.row.box.right + 1, `shot ${i + 1} spans the column`));
          assert.ok(m.row.scrollWidth <= m.row.clientWidth, 'the row never scrolls sideways');
          assert.ok(m.page.scrollWidth <= m.page.clientWidth, 'the page never scrolls sideways');
        });
        if (SHOT_FILE) {
          const shot = await phone.sp('Page.captureScreenshot', { format: 'png' });
          writeFileSync(SHOT_FILE.replace(/\.png$/, '-phone.png'), Buffer.from(shot.data, 'base64'));
        }
      } finally { await phone.close(); }
    });
  } finally {
    await daemon.stop();
  }
}

await runMain('browser-check-strip', main);
