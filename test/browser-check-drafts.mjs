// Real-browser check for what stays in the browser until it is sent (src/drafts.mjs):
// Chrome's own reload, its own closed tab, a walk to another board and back, and its own
// localStorage and IndexedDB, none of which the DOM stand-in has. test/check-drafts.mjs
// keeps the rest: every kind of answer, what a send or an amend drops, two tabs, a store
// that fails.
//
// NOT wired into test/run.mjs's `checks` array, on purpose: that suite has to pass on a
// machine with no Chrome installed. Run this one by hand:
//
//   node test/browser-check-drafts.mjs
//
// Without Chrome it prints a skip line and exits 0. `CLAUDE_BOARD_SHOTS=<folder>` also
// saves a picture of the page as it came back, at 390 and 1288 px in both themes.

import assert from 'node:assert/strict';
import { existsSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { sessionToken } from '../src/secret.mjs';
import { readBoard } from '../src/store.mjs';
import { runMain, skipFile } from './support.mjs';
import { CHROME, guardRun, openTab, postJson, row, startScratchDaemon, withChrome } from './browser-support.mjs';

if (!existsSync(CHROME)) skipFile('browser-check-drafts', `browser-check-drafts: no Chrome at ${CHROME} (set CLAUDE_BOARD_CHROME_BIN to override)`);

guardRun('browser-check-drafts', { deadlineMs: 180000 });

const SHOTS = process.env.CLAUDE_BOARD_SHOTS || null;
const VIEW = { width: 1288, height: 900, theme: 'light', expr: '1' };
const yesNo = prompt => ({ kind: 'question', prompt, widget: 'single', options: [{ label: 'Yes' }, { label: 'No' }] });
const BOARD = {
  title: 'What is typed is kept', wait: true,
  blocks: [yesNo('Ship it on Monday?'), yesNo('And the docs with it?'), { kind: 'html', html: '<p>A mock to comment on.</p>' }],
};

// What the reviewer sees of what they made, read off the page.
const SEEN = `(function () {
  var texts = function (sel) { return [].slice.call(document.querySelectorAll(sel)).map(function (el) { return el.textContent.trim(); }); };
  return {
    picks: texts('.choice-single.selected'),
    chips: [].slice.call(document.querySelectorAll('.round-open .answer-status')).map(function (el) { return el.getAttribute('data-status'); }),
    notes: [].slice.call(document.querySelectorAll('textarea[data-note-for]')).map(function (el) { return el.value; }),
    queued: [].slice.call(document.querySelectorAll('.comment-pending')).map(function (el) { return el.childNodes[1].textContent; }),
    typing: [].slice.call(document.querySelectorAll('.comment-form.open input[type=text]')).map(function (el) { return el.value; }),
    drawn: [].slice.call(document.querySelectorAll('.thumb-img')).filter(function (el) { return el.complete && el.naturalWidth > 0; }).length,
  };
})()`;
const KEPT = `Object.keys(localStorage).filter(function (k) { return k.indexOf('cb-draft:') === 0; }).length`;
const PICTURES = `new Promise(function (resolve) {
  var opening = indexedDB.open('cb-drafts', 1);
  opening.onsuccess = function () {
    var keys = opening.result.transaction('images').objectStore('images').getAllKeys();
    keys.onsuccess = function () { opening.result.close(); resolve(keys.result.length); };
  };
})`;

// A real picture of some megabytes: noise, which PNG cannot pack.
const PASTE = `new Promise(function (resolve) {
  var c = document.createElement('canvas');
  c.width = 1200; c.height = 900;
  var ctx = c.getContext('2d');
  var px = ctx.createImageData(c.width, c.height);
  for (var i = 0; i < px.data.length; i += 65536) crypto.getRandomValues(px.data.subarray(i, i + 65536));
  ctx.putImageData(px, 0, 0);
  c.toBlob(function (blob) {
    var dt = new DataTransfer();
    dt.items.add(new File([blob], 'shot.png', { type: 'image/png' }));
    document.querySelector('textarea[data-note-for="q1"]').dispatchEvent(new ClipboardEvent('paste', { clipboardData: dt, bubbles: true, cancelable: true }));
    resolve(blob.size);
  }, 'image/png');
})`;

await runMain('browser-check-drafts', async () => {
  const daemon = await startScratchDaemon('drafts');
  try {
    const port = await daemon.port();
    const base = `http://127.0.0.1:${port}`;
    const cookie = sessionToken(daemon.secret);
    const post = body => postJson(`${base}/api/board`, body, daemon.secret);
    const urlOf = id => `${base}/b/${id}`;

    await withChrome({ tag: 'drafts' }, async ({ send, onEvent }) => {
      const dialogs = [];
      onEvent(msg => { if (msg.method === 'Page.javascriptDialogOpening') dialogs.push(msg.params); });
      const open = (url, view = VIEW) => openTab(send, onEvent, url, cookie, view);
      const away = async (tab, go) => {
        const loaded = new Promise(resolve => {
          const off = onEvent(msg => { if (msg.method === 'Page.loadEventFired') { off(); resolve(); } });
        });
        await go();
        await loaded;
        await tab.quiet();
      };
      const awaitIn = (tab, expression) => tab.sp('Runtime.evaluate', { expression, awaitPromise: true, returnByValue: true }).then(r => r.result.value);
      const typeIn = async (tab, selector, text) => {
        // A field on a question off screen takes no focus: the reader steps to it first.
        await tab.evalPage(`(function () {
          var el = document.querySelector(${JSON.stringify(selector)});
          var steps = document.querySelectorAll('.ask-step');
          for (var i = 0; i < steps.length && getComputedStyle(el).visibility === 'hidden'; i++) steps[i].click();
          el.focus();
        })()`);
        await tab.sp('Input.insertText', { text });
      };

      const { boardId } = await post(BOARD);
      const other = await post({ title: 'Another board', wait: true, blocks: [yesNo('Something else?')] });
      const MADE = {
        picks: ['No'], chips: ['answered', 'unanswered'], notes: ['not before Monday', 'only the short ones'],
        queued: ['say it plainer'], typing: ['and the col'], drawn: 1,
      };

      await row('picks, notes, comments and a picture of megabytes are back after a real reload', async note => {
        const tab = await open(urlOf(boardId));
        await tab.evalPage(`document.querySelectorAll('.choice-single[data-question-id="q1"]')[1].click()`);
        await typeIn(tab, 'textarea[data-note-for="q1"]', 'not before Monday');
        await typeIn(tab, 'textarea[data-note-for="q2"]', 'only the short ones');
        note(`the pasted picture is ${await awaitIn(tab, PASTE)} bytes`);
        await tab.until(`document.querySelectorAll('.thumb-img').length === 1`, 'the pasted thumbnail');
        await tab.evalPage(`document.querySelector('.comment-btn[data-block-id="h1"]').click()`);
        await typeIn(tab, '#comment-form-h1 input[type=text]', 'say it plainer');
        await tab.evalPage(`document.querySelector('#comment-form-h1 button[type=submit]').click()`);
        await tab.evalPage(`document.querySelector('.comment-btn[data-block-id="h1"]').click(), document.querySelector('.comment-btn[data-block-id="h1"]').click()`);
        await typeIn(tab, '#comment-form-h1 input[type=text]', 'and the col');
        await away(tab, () => tab.sp('Page.reload'));
        await tab.until(`(${SEEN}).drawn === 1`, 'the picture coming back');
        assert.deepEqual(await tab.evalPage(SEEN), MADE);
        await typeIn(tab, '#comment-form-h1 input[type=text]', 'ours');
        await tab.close();
      });

      await row('a tab closed the moment after a key press loses nothing, and the page draws right at every width', async () => {
        for (const width of [390, 1288]) {
          for (const theme of ['light', 'dark']) {
            const tab = await open(urlOf(boardId), { ...VIEW, width, theme });
            await tab.until(`(${SEEN}).drawn === 1`, 'the picture coming back');
            assert.deepEqual((await tab.evalPage(SEEN)).typing.map(t => t.length), ['and the colours'.length]);
            if (SHOTS) {
              const { data } = await tab.sp('Page.captureScreenshot', { format: 'png', captureBeyondViewport: true });
              writeFileSync(path.join(SHOTS, `drafts-${width}-${theme}.png`), Buffer.from(data, 'base64'));
            }
            await tab.close();
          }
        }
      });

      await row('a walk to another board and back asks nothing and keeps everything', async () => {
        const tab = await open(urlOf(boardId));
        await away(tab, () => tab.sp('Page.navigate', { url: urlOf(other.boardId) }));
        assert.deepEqual((await tab.evalPage(SEEN)).notes, ['']);
        await away(tab, () => tab.sp('Page.navigate', { url: urlOf(boardId) }));
        await tab.until(`(${SEEN}).drawn === 1`, 'the picture coming back');
        assert.deepEqual((await tab.evalPage(SEEN)).notes, MADE.notes);
        assert.deepEqual(dialogs, [], 'no page asked before it was left');
        await tab.close();
      });

      await row('a question amended while its tab reloads comes back empty, whatever Chrome remembers of the field', async () => {
        const { boardId: id } = await post({ ...BOARD, title: 'Amended' });
        const tab = await open(urlOf(id));
        await typeIn(tab, 'textarea[data-note-for="q1"]', 'about the old question');
        await typeIn(tab, 'textarea[data-note-for="q2"]', 'about the docs');
        // The tab's own stream would carry the amend and clear the field first.
        await tab.sp('Emulation.setScriptExecutionDisabled', { value: true });
        await postJson(`${base}/api/board`, { boardId: id, blocks: [{ id: 'q1', ...yesNo('Ship half of it?') }] }, daemon.secret);
        await tab.sp('Emulation.setScriptExecutionDisabled', { value: false });
        assert.deepEqual((await tab.evalPage(SEEN)).notes, ['about the old question', 'about the docs'], 'setup: the open tab has not heard of the amend');
        await away(tab, () => tab.sp('Page.reload'));
        assert.match(await tab.evalPage(`document.querySelector('.question-block').textContent`), /Ship half of it/);
        assert.deepEqual((await tab.evalPage(SEEN)).notes, ['', 'about the docs']);
        await tab.close();
      });

      await row('Send posts what came back, and then nothing is kept', async () => {
        const tab = await open(urlOf(boardId));
        await tab.until(`(${SEEN}).drawn === 1`, 'the picture coming back');
        await tab.evalPage(`document.querySelector('#comment-form-h1 button[type=submit]').click()`);
        // The second question is unanswered, so Send asks once; sent, the page goes home,
        // which shares the board's storage.
        await tab.evalPage(`document.getElementById('send-btn').click()`);
        await away(tab, () => tab.evalPage(`document.getElementById('send-btn').click()`));
        const stored = readBoard(boardId, daemon.home);
        assert.deepEqual([stored.answers.q1.choice, stored.answers.q1.note, stored.answers.q1.images.length, stored.answers.q2.note],
          ['No', 'not before Monday', 1, 'only the short ones']);
        assert.equal(stored.comments.length, 2);
        assert.equal(await tab.evalPage(KEPT.replace("'cb-draft:'", `'cb-draft:${boardId}'`)), 0);
        const again = await open(urlOf(boardId));
        assert.equal(await awaitIn(again, PICTURES), 0, 'the picture is deleted with it');
        await again.close();
        await tab.close();
      });
    });
  } finally {
    await daemon.stop();
  }
});
