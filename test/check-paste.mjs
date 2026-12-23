// Images given to a round's answers before Send (src/ui.mjs, search "images pasted or
// dropped"), driven through the real client script in the DOM stand-in: what Send posts
// for them, and what an amend's re-render keeps. Pasting, dropping, the thumbnail's
// remove and the size refusals need a real browser's clipboard, drag and image decoding:
// test/browser-check-paste.mjs keeps those, run by hand.

import assert from 'node:assert/strict';
import { createBoard, amendRound } from '../src/board.mjs';
import { renderBoardPage } from '../src/render.mjs';
import { buildRoundPushPayload } from '../src/server.mjs';
import { MAX_IMAGE_BYTES } from '../src/post-limit.mjs';
import { StandInEvent } from './dom-stand-in.mjs';
import { checkAsync, finish, flush, pageHarness } from './support.mjs';
import { sentAnswer, withSendClock } from './send-clock.mjs';

const { loadBoardWithEventSource, answerSingle, click, withFetchCapture } = await pageHarness();

// Two different images, so an order or a mix-up shows.
const PNG = Buffer.from('89504e470d0a1a0a0000000d4948445200000001000000010806000000', 'hex');
const GIF = Buffer.from('474946383961010001000000002c00000000010001000002024401003b', 'hex');
const asUrl = (type, bytes) => `data:${type};base64,${bytes.toString('base64')}`;

const single = prompt => ({ kind: 'question', prompt, widget: 'single', options: [{ label: 'Yes' }, { label: 'No' }] });

// The DOM stand-in has no FileReader: this one answers readAsDataURL as a browser does
// for a typed file, some ticks later.
globalThis.FileReader ??= class {
  readAsDataURL(file) {
    file.arrayBuffer().then(b => { this.result = `data:${file.type};base64,${Buffer.from(b).toString('base64')}`; this.onload(); },
      err => { this.error = err; this.onerror(); });
  }
};

/** Pastes one file on `el` as the clipboard would hand it over, and lets it be read
 * unless `settle` is false. */
async function paste(el, bytes, type, { settle = true } = {}) {
  assert.ok(el, 'setup failure: no field to paste on');
  el.dispatchEvent(new StandInEvent('paste', { clipboardData: { files: [new File([bytes], 'clip', { type })] } }));
  if (settle) await flush();
}

/** Presses Send and lets whatever it waits on land, answering each submit 200: the
 * bodies posted. */
async function sendSettled(document, atPress = () => {}) {
  const original = globalThis.fetch;
  const bodies = [];
  globalThis.fetch = (url, opts) => {
    if (String(url).endsWith('/submit')) bodies.push(JSON.parse(opts.body));
    return Promise.resolve({ ok: true, status: 200, json: async () => ({}) });
  };
  try {
    document.getElementById('send-btn').dispatchEvent(new StandInEvent('click'));
    atPress();
    await flush();
  } finally {
    globalThis.fetch = original;
  }
  return bodies;
}

function send(document) {
  const calls = withFetchCapture(() => document.getElementById('send-btn').dispatchEvent(new StandInEvent('click')));
  assert.equal(calls.length, 1, 'setup failure: every question answered, so Send must post once');
  return calls[0].body;
}

await checkAsync('Send posts a text answer\'s and its note\'s images on that answer, the answer\'s first, and no images key on an answer or a comment given none', async () => {
  const board = createBoard({ title: 'Images on Send', blocks: [
    single('Q1: ship it?'),
    { kind: 'question', prompt: 'Q2: why?', widget: 'text', options: [] },
    { kind: 'html', html: '<p>mock</p>' },
  ] });
  const [q1, q2, h] = board.blocks.map(b => b.id);
  const { document } = loadBoardWithEventSource(renderBoardPage(board));
  const answerBox = document.querySelector(`textarea[data-answer-for="${q2}"]`);
  answerBox.value = 'because';
  answerBox.dispatchEvent(new StandInEvent('input'));
  await paste(document.querySelector(`textarea[data-note-for="${q2}"]`), GIF, 'image/gif');
  await paste(answerBox, PNG, 'image/png');
  answerSingle(document.querySelector(`.question-block[data-block-id="${q1}"]`), 'Yes');
  click(document.querySelector(`.comment-btn[data-block-id="${h}"]`));
  const form = document.querySelector(`form#comment-form-${h}`);
  form.querySelector('input[type=text]').value = 'plain words';
  form.dispatchEvent(new StandInEvent('submit'));

  const body = send(document);
  const byId = id => body.answers.find(a => a.id === id);
  assert.deepEqual(byId(q2).images, [asUrl('image/png', PNG), asUrl('image/gif', GIF)]);
  assert.equal('images' in byId(q1), false, 'an answer given no image carries no images key');
  assert.equal(body.comments.length, 1, 'setup failure: the comment must be queued');
  assert.equal('images' in body.comments[0], false, 'a comment given no image carries no images key');
});

await checkAsync('the paste hint under every composer names the one-image limit the daemon enforces', async () => {
  const board = createBoard({ title: 'Hint', blocks: [{ kind: 'question', prompt: 'Q1: why?', widget: 'text', options: [] }, { kind: 'html', html: '<p>mock</p>' }] });
  const { document } = loadBoardWithEventSource(renderBoardPage(board));
  const hints = document.querySelectorAll('p.paste-hint').map(p => p.textContent);
  assert.equal(hints.length, 2, 'setup failure: the note and the mock\'s comment form each carry the hint');
  for (const hint of hints) assert.equal(hint, `Paste or drop images, up to ${MAX_IMAGE_BYTES / (1024 * 1024)} MB each`);
});

await checkAsync('a comment of an image and no words queues, and Send posts it with empty text and the image', async () => {
  const board = createBoard({ title: 'An image alone', blocks: [single('Q1: ship it?'), { kind: 'html', html: '<p>mock</p>' }] });
  const [q1, h] = board.blocks.map(b => b.id);
  const { document } = loadBoardWithEventSource(renderBoardPage(board));
  click(document.querySelector(`.comment-btn[data-block-id="${h}"]`));
  const form = document.querySelector(`form#comment-form-${h}`);
  await paste(form.querySelector('input[type=text]'), PNG, 'image/png');
  form.dispatchEvent(new StandInEvent('submit'));
  answerSingle(document.querySelector(`.question-block[data-block-id="${q1}"]`), 'Yes');
  const { comments } = send(document);
  assert.equal(comments.length, 1, 'the image alone queued a comment');
  assert.equal(comments[0].text, '');
  assert.deepEqual(comments[0].images, [asUrl('image/png', PNG)]);
});

await checkAsync('a Send pressed while a pasted image is still being read waits for it, its button saying it is on its way, and posts it on its answer once', async () => {
  const board = createBoard({ title: 'Send mid-read', blocks: [single('Q1: ship it?')] });
  const [q1] = board.blocks.map(b => b.id);
  const { document } = loadBoardWithEventSource(renderBoardPage(board));
  answerSingle(document.querySelector(`.question-block[data-block-id="${q1}"]`), 'Yes');
  await paste(document.querySelector(`textarea[data-note-for="${q1}"]`), PNG, 'image/png', { settle: false });
  const bodies = await sendSettled(document, () => assert.equal(document.getElementById('send-btn').textContent, 'Sending…'));
  assert.equal(bodies.length, 1);
  assert.deepEqual(bodies[0].answers[0].images, [asUrl('image/png', PNG)]);
});

await checkAsync('a Send pressed while a pasted image is still being read does not go once the image cannot be: the line says nothing was sent, and Send is back', async () => {
  const board = createBoard({ title: 'Unreadable mid-read', blocks: [single('Q1: ship it?')] });
  const [q1] = board.blocks.map(b => b.id);
  const { document } = loadBoardWithEventSource(renderBoardPage(board));
  answerSingle(document.querySelector(`.question-block[data-block-id="${q1}"]`), 'Yes');
  const unreadable = Object.assign(new File([PNG], 'gone.png', { type: 'image/png' }), { arrayBuffer: () => Promise.reject(new Error('gone')) });
  document.querySelector(`textarea[data-note-for="${q1}"]`).dispatchEvent(new StandInEvent('paste', { clipboardData: { files: [unreadable] } }));
  assert.deepEqual(await sendSettled(document), []);
  assert.equal(document.querySelector('p.image-refusal').textContent, 'gone.png could not be loaded. Nothing was sent; your answers are kept.');
  assert.deepEqual([document.getElementById('send-btn').textContent, document.getElementById('send-btn').disabled, document.getElementById('send-status').textContent],
    ['Not sent, try again', false, 'A picture could not be loaded. What you picked and wrote is still here.']);
});

await checkAsync('a Send held for a pasted image that cannot be read reads "Already sent" where the round went from elsewhere meanwhile, and the page goes back', async () => {
  const board = createBoard({ title: 'Sent while held', blocks: [single('Q1: ship it?')] });
  const [q1] = board.blocks.map(b => b.id);
  const location = { protocol: 'http:' };
  const { document, es } = loadBoardWithEventSource(renderBoardPage(board), { location, storage: { getItem: () => null, setItem() {} } });
  const sendBtn = document.getElementById('send-btn');
  answerSingle(document.querySelector(`.question-block[data-block-id="${q1}"]`), 'Yes');
  const { submitted } = await sentAnswer(board, 1).json();
  let fail;
  const unreadable = Object.assign(new File([PNG], 'gone.png', { type: 'image/png' }), { arrayBuffer: () => new Promise((_, reject) => { fail = reject; }) });
  document.querySelector(`textarea[data-note-for="${q1}"]`).dispatchEvent(new StandInEvent('paste', { clipboardData: { files: [unreadable] } }));
  await withSendClock(() => ({ ok: false, status: 404, json: async () => ({}) }), async clock => {
    sendBtn.dispatchEvent(new StandInEvent('click'));
    es.dispatch('submitted', JSON.stringify(submitted));
    assert.equal(sendBtn.textContent, 'Sending…', 'setup: the press is held');
    fail(new Error('gone'));
    await flush();
    assert.deepEqual([sendBtn.textContent, sendBtn.disabled, document.getElementById('send-status').textContent], ['Already sent', true, '']);
    assert.equal(clock.posts.filter(p => p.url.endsWith('/submit')).length, 0);
    clock.elapse(1100);
  });
  assert.equal(location.href, '/');
});

await checkAsync('a comment added while its pasted image is still being read keeps the image', async () => {
  const board = createBoard({ title: 'Add mid-read', blocks: [single('Q1: ship it?'), { kind: 'html', html: '<p>mock</p>' }] });
  const [q1, h] = board.blocks.map(b => b.id);
  const { document } = loadBoardWithEventSource(renderBoardPage(board));
  click(document.querySelector(`.comment-btn[data-block-id="${h}"]`));
  const form = document.querySelector(`form#comment-form-${h}`);
  const input = form.querySelector('input[type=text]');
  input.value = 'see the shot';
  await paste(input, GIF, 'image/gif', { settle: false });
  form.dispatchEvent(new StandInEvent('submit'));
  answerSingle(document.querySelector(`.question-block[data-block-id="${q1}"]`), 'Yes');
  const [body] = await sendSettled(document);
  assert.deepEqual(body.comments.map(c => [c.text, c.images]), [['see the shot', [asUrl('image/gif', GIF)]]]);
});

await checkAsync('an amend that re-renders a question keeps the thumbnails its note holds, and Send still posts them', async () => {
  const board = createBoard({ title: 'Images across an amend', blocks: [single('Q1: ship it?')] });
  const [q1] = board.blocks.map(b => b.id);
  const { document, es } = loadBoardWithEventSource(renderBoardPage(board));
  await paste(document.querySelector(`textarea[data-note-for="${q1}"]`), PNG, 'image/png');
  const thumbs = () => document.querySelectorAll(`div.thumb-row[data-images-for="note:${q1}"] .thumb`);
  assert.equal(thumbs().length, 1, 'setup failure: the paste must show a thumbnail');
  const rowBefore = document.querySelector(`div.thumb-row[data-images-for="note:${q1}"]`);

  amendRound(board, { blocks: [{ id: q1, ...single('Q1: ship it now?') }] });
  es.dispatch('round', JSON.stringify(buildRoundPushPayload(board, 1, 'amend', [q1])));
  assert.notEqual(document.querySelector(`div.thumb-row[data-images-for="note:${q1}"]`), rowBefore, 'setup failure: the amend must re-render Q1');
  assert.equal(thumbs().length, 1, 'the re-rendered note shows the image the tab still holds');

  answerSingle(document.querySelector(`.question-block[data-block-id="${q1}"]`), 'No');
  assert.deepEqual(send(document).answers[0].images, [asUrl('image/png', PNG)]);
});

finish();
