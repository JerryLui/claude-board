import assert from 'node:assert/strict';
import { mkdtempSync, writeFileSync, readFileSync, realpathSync, readdirSync, existsSync, rmSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { startServer, buildRoundPushPayload } from '../src/server.mjs';
import { readBoard } from '../src/store.mjs';
import { renderBoardPage } from '../src/render.mjs';
import { createBoard, amendRound, abandonOpenRounds, applySubmit, findBlock, resolveComment } from '../src/board.mjs';
import { parseHTML, StandInEvent } from './dom-stand-in.mjs';
import { check, runMain, secretHome, secretFetch, writeHeaders, spawnShim, withTimeout, postBoard, rawRequest, png, jpeg, pageHarness, flush, connectStream } from './support.mjs';
import { boardVersionOf } from '../src/browser-stream.mjs';

const { home, secret: SECRET } = secretHome('claude-board-strip-', { secret: 'f'.repeat(64) });
const fetch = secretFetch(SECRET);
const project = realpathSync(mkdtempSync(path.join(tmpdir(), 'claude-board-strip-project-')));
const QUESTION = { kind: 'question', prompt: 'Merge?', widget: 'single', options: [{ label: 'Merge' }, { label: 'Hold' }] };
const boardsDir = path.join(home, 'boards');
const boardCount = () => (existsSync(boardsDir) ? readdirSync(boardsDir).filter(f => f.endsWith('.json')).length : 0);

const SCREENS = {
  'list-after.html': '<button>New case list</button>',
  'list-before.html': '<button>Old case list</button>',
  'settings-after.html': '<button>New settings</button>',
  'settings-before.html': '<button>Old settings</button>',
  'chat-after.html': '<button>Case chat</button>',
};
for (const [name, html] of Object.entries(SCREENS)) writeFileSync(path.join(project, name), html);

const STRIP = {
  kind: 'strip',
  title: 'Pictures',
  shots: [
    { title: 'Case list', after: { kind: 'html', source: { path: 'list-after.html' } }, before: { kind: 'html', source: { path: 'list-before.html' } } },
    { title: 'Settings', summary: 'The **save** button moved.', after: { kind: 'html', source: { path: 'settings-after.html' } }, before: { kind: 'html', source: { path: 'settings-before.html' } } },
    { title: 'Case chat', after: { kind: 'html', source: { path: 'chat-after.html' } } },
  ],
};

let server, port, base, shim, boardId, strip;

const text = el => String(el.textContent || '').replace(/\s+/g, ' ').trim();
const srcdocOf = section => section.querySelector('iframe.html-stage').getAttribute('srcdoc');
// A stored image's name, PROTOCOL.md "Paths": the first 16 hex of its bytes' sha256 and its extension.
const storedName = url => `${createHash('sha256').update(Buffer.from(url.split(',')[1], 'base64')).digest('hex').slice(0, 16)}.${url.startsWith('data:image/png') ? 'png' : 'jpg'}`;

async function main() {
  ({ server, port } = await startServer({ home, port: 0 }));
  base = `http://127.0.0.1:${port}`;
  shim = spawnShim({ CLAUDE_BOARD_HOME: home, CLAUDE_BOARD_PORT: String(port), CLAUDE_BOARD_NO_OPEN: '1', CLAUDE_CODE_ENTRYPOINT: 'cli' });

  await check('a strip block validates and renders each shot\'s after stage, its before behind a click and its note folded', async () => {
    ({ boardId } = await postBoard(port, SECRET, { title: 'Landing', cwd: project, blocks: [STRIP, QUESTION] }));
    strip = readBoard(boardId, home).blocks.find(b => b.kind === 'strip');
    assert.equal(strip.id, 's1');
    assert.equal(strip.title, 'Pictures');
    assert.deepEqual(strip.shots.map(s => [s.title, s.after.kind, s.after.html, s.before?.html ?? null]), [
      ['Case list', 'html', SCREENS['list-after.html'], SCREENS['list-before.html']],
      ['Settings', 'html', SCREENS['settings-after.html'], SCREENS['settings-before.html']],
      ['Case chat', 'html', SCREENS['chat-after.html'], null],
    ]);

    const page = parseHTML(await (await fetch(`${base}/b/${boardId}`)).text());
    const section = page.querySelector('section[data-block-kind="strip"]');
    assert.equal(text(section.querySelector('.card-head .card-title')), 'Pictures');
    assert.equal(text(section.querySelector('.strip-count')), '3 screens');
    const row = section.querySelector('.strip-row');
    const shots = row.children;
    assert.equal(shots.length, 3);
    shots.forEach((shot, i) => {
      assert.ok(shot.classList.contains('strip-shot'));
      const after = shot.children[0];
      assert.equal(after.getAttribute('data-block-kind'), 'html', `shot ${i + 1} opens on its after stage`);
      assert.equal(after.getAttribute('data-block-id'), strip.shots[i].after.id);
      assert.equal(text(after.querySelector('.card-head .strip-shot-title')), strip.shots[i].title);
      assert.ok(srcdocOf(after).includes(strip.shots[i].after.html));
      const before = shot.querySelector('details.strip-before');
      if (!strip.shots[i].before) {
        assert.equal(before, null, `shot ${i + 1} is a new screen, with no before`);
        return;
      }
      assert.equal(before.hasAttribute('open'), false, `shot ${i + 1}'s before waits for a click`);
      assert.equal(text(before.querySelector('summary')), 'Before');
      const beforeStage = before.querySelector('section[data-block-kind="html"]');
      assert.equal(beforeStage.getAttribute('data-block-id'), strip.shots[i].before.id);
      assert.ok(srcdocOf(beforeStage).includes(strip.shots[i].before.html));
    });
    const notes = section.querySelectorAll('details.strip-note');
    assert.equal(notes.length, 1);
    assert.equal(notes[0].hasAttribute('open'), false, 'a shot\'s note is folded');
    assert.equal(notes[0].parentElement, shots[1]);
    assert.equal(text(notes[0].querySelector('.md-content')), 'The save button moved.');
  });

  await check('the strip draws its controls in one bar of its own ahead of the screens: one previous, count and next, in that order, then the jump row, which holds one entry per shot in order: its thumb as a picture, else a chip with its number, and the strip\'s one Comment button last', async () => {
    const thumbs = [png(320, 4), undefined, jpeg(200)];
    const shots = thumbs.map((thumb, i) => ({ title: `Screen ${i + 1}`, ...(thumb && { thumb }), after: { kind: 'html', html: `<p style="height:900px">s${i + 1}</p>` } }));
    const posted = await postBoard(port, SECRET, { title: 'Viewer', cwd: project, blocks: [{ kind: 'strip', title: 'Pictures', shots }, QUESTION] });
    const section = parseHTML(await (await fetch(`${base}/b/${posted.boardId}`)).text()).querySelector('section[data-block-kind="strip"]');

    const nav = section.querySelector('.strip-nav');
    const bar = section.querySelector('.strip-bar');
    assert.equal(bar.parentElement, section, 'the bar is the strip\'s own child, so it can stick for the strip\'s whole height');
    assert.equal(section.children[section.children.indexOf(bar) + 1], section.querySelector('.strip-row'));
    assert.deepEqual(bar.children, [nav, section.querySelector('.strip-jumps'), section.querySelector('.comment-btn')]);
    assert.deepEqual(nav.children.map(el => [el.className, el.getAttribute('data-strip-step'), el.getAttribute('aria-label')]), [
      ['strip-step', '-1', 'Previous screen'],
      ['strip-at', null, null],
      ['strip-step', '1', 'Next screen'],
    ]);
    assert.deepEqual([section.querySelectorAll('.strip-step').length, section.querySelectorAll('.comment-btn').length], [2, 1], 'one pair and one Comment for the strip');

    const jumps = section.querySelector('.strip-jumps').children;
    assert.deepEqual(jumps.map(j => [j.getAttribute('data-shot'), text(j.querySelector('.strip-jump-n')), j.querySelector('img.strip-jump-thumb')?.getAttribute('src') ?? null, j.classList.contains('strip-jump-chip')]), [
      ['1', '1', `${posted.boardId}/${storedName(thumbs[0])}`, false],
      ['2', '2', null, true],
      ['3', '3', `${posted.boardId}/${storedName(thumbs[2])}`, false],
    ]);

    const before = parseHTML(await (await fetch(`${base}/b/${boardId}`)).text()).querySelector('section[data-block-kind="strip"] .strip-jumps').children;
    assert.deepEqual(before.map(j => [text(j.querySelector('.strip-jump-n')), j.querySelectorAll('img').length, j.classList.contains('strip-jump-chip')]), [['1', 0, true], ['2', 0, true], ['3', 0, true]], 'a strip with no thumbs draws numbered chips');
  });

  await check('a comment anchored to a shot\'s before or after stage is stored, drawn on that shot and returned by read naming the shot and side', async () => {
    const beforeId = strip.shots[1].before.id;
    const afterId = strip.shots[0].after.id;
    const r = await fetch(`${base}/api/board/${boardId}/submit`, {
      method: 'POST',
      headers: writeHeaders(SECRET),
      body: JSON.stringify({ action: 'send', round: 1, answers: [{ id: 'q1', status: 'answered', choice: 'Hold', note: '' }], comments: [{ blockId: beforeId, anchor: { kind: 'dom', ref: '1', hint: 'Old settings' }, text: 'keep this label' }, { blockId: afterId, anchor: { kind: 'dom', ref: '1', hint: 'New case list' }, text: 'bigger button' }] }),
    });
    assert.equal(r.status, 200, await r.text());

    const stored = readBoard(boardId, home).comments;
    assert.deepEqual(stored.map(c => [c.blockId, c.anchor, c.text]), [[beforeId, { kind: 'dom', ref: '1', hint: 'Old settings' }, 'keep this label'], [afterId, { kind: 'dom', ref: '1', hint: 'New case list' }, 'bigger button']]);

    const page = parseHTML(await (await fetch(`${base}/b/${boardId}`)).text());
    const shots = page.querySelector('.strip-row').children;
    const drawn = shots.map(shot => shot.querySelectorAll('.comment-item').map(item => [item.closest('section').getAttribute('data-block-id'), text(item.querySelector('.comment-anchor')), text(item).slice(text(item.querySelector('.comment-anchor')).length)]));
    assert.deepEqual(drawn, [[[afterId, '#2 · New case list', 'bigger button']], [[beforeId, '#1 · Old settings', 'keep this label']], []]);

    const result = (await withTimeout(shim.request('tools/call', { name: 'read', arguments: { board: boardId } }), 8000, 'read did not answer')).result;
    assert.equal(result.isError, false, result.content[0].text);
    const byBlock = Object.fromEntries(result.comments.map(c => [c.blockId, c]));
    assert.deepEqual(Object.keys(byBlock).sort(), [afterId, beforeId].sort());
    assert.deepEqual(byBlock[beforeId].shot, { strip: 's1', n: 2, title: 'Settings', side: 'before' });
    assert.deepEqual(byBlock[afterId].shot, { strip: 's1', n: 1, title: 'Case list', side: 'after' });
    assert.equal(byBlock[beforeId].lost, undefined, 'the anchor still resolves on the shot\'s stage');
    assert.equal(byBlock[afterId].lost, undefined);
    assert.ok(result.content[0].text.includes(`${beforeId} (html) on shot 2 "Settings" (before) of strip s1 @`), result.content[0].text);
    assert.ok(result.content[0].text.includes(`${afterId} (html) on shot 1 "Case list" (after) of strip s1 @`), result.content[0].text);
  });

  await check('a round posted after a strip round mints block ids no shot already holds', async () => {
    await postBoard(port, SECRET, { boardId, cwd: project, blocks: [{ kind: 'html', html: '<p>next</p>' }, { ...QUESTION, prompt: 'Again?' }] });
    const stored = readBoard(boardId, home);
    const ids = stored.blocks.flatMap(b => [b.id, ...(b.shots || []).flatMap(s => [s.after.id, s.before?.id]).filter(Boolean)]);
    assert.deepEqual(ids.filter((id, i) => ids.indexOf(id) !== i), [], ids.join(' '));
  });

  await check('re-asking a strip with the same requestId after its screen file was regenerated shows the new screen, one screen counted', async () => {
    writeFileSync(path.join(project, 'regen.html'), '<button>Screen v1</button>');
    const ask = { title: 'Regenerated', cwd: project, requestId: 'strip-regen-1', blocks: [{ kind: 'strip', title: 'Pictures', shots: [{ title: 'Case list', after: { kind: 'html', source: { path: 'regen.html' } } }] }] };
    const first = await postBoard(port, SECRET, ask);
    const page = parseHTML(await (await fetch(`${base}/b/${first.boardId}`)).text());
    assert.equal(text(page.querySelector('.strip-count')), '1 screen');
    const retry = await postBoard(port, SECRET, { ...ask, boardId: first.boardId });
    assert.equal(retry.deduped, true, 'setup: an unchanged re-ask is a retry');

    writeFileSync(path.join(project, 'regen.html'), '<button>Screen v2</button>');
    const regenerated = await postBoard(port, SECRET, { ...ask, boardId: first.boardId });
    assert.ok(!regenerated.deduped, 'a re-ask whose screen file changed is not the request already applied');
    assert.equal(regenerated.round, 2);
    const shots = readBoard(first.boardId, home).blocks.filter(b => b.kind === 'strip').map(b => [b.round, b.shots[0].after.html]);
    assert.deepEqual(shots, [[1, '<button>Screen v1</button>'], [2, '<button>Screen v2</button>']]);
  });

  const after = { kind: 'html', html: '<p>after</p>' };
  const MALFORMED = [
    ['no shots', { kind: 'strip', title: 'P' }, 'strip block s2: `shots` must be a non-empty array'],
    ['an empty shots array', { kind: 'strip', title: 'P', shots: [] }, 'strip block s2: `shots` must be a non-empty array'],
    ['no title', { kind: 'strip', shots: [{ title: 'A', after }] }, 'strip block s2: needs a `title`'],
    ['a shot with no title', { kind: 'strip', title: 'P', shots: [{ after }] }, 'shot 1 of strip block s2: `title` must be a string'],
    ['a shot with no after', { kind: 'strip', title: 'P', shots: [{ title: 'A' }] }, 'shot 1 of strip block s2: needs `after`, an html block'],
    ['a markdown after', { kind: 'strip', title: 'P', shots: [{ title: 'A', after: { kind: 'markdown', text: 'x' } }] }, 'shot 1 of strip block s2: `after` must be an html block'],
    ['a string before', { kind: 'strip', title: 'P', shots: [{ title: 'A', after, before: 'old.png' }] }, 'shot 1 of strip block s2: `before` must be an html block'],
    ['a strip in a question\'s context', { ...QUESTION, context: [{ kind: 'strip', title: 'P', shots: [{ title: 'A', after }] }] }, 'a strip block goes at the top level of a round'],
    ['61 shots', { kind: 'strip', title: 'P', shots: Array.from({ length: 61 }, (_, i) => ({ title: `S${i + 1}`, after })) }, 'strip block s2: 61 shots, over the 60-shot cap'],
    ['a before that does not resolve', { kind: 'strip', title: 'P', shots: [{ title: 'A', after, before: { kind: 'html', source: { path: 'missing.html' } } }] }, 'missing.html'],
  ];
  await check('a malformed strip is refused whole with an error naming the fault, and nothing is stored', async () => {
    const boards = boardCount();
    for (const [what, block, message] of MALFORMED) {
      const r = await rawRequest(port, 'POST', '/api/board', { headers: writeHeaders(SECRET), body: JSON.stringify({ title: what, cwd: project, blocks: [QUESTION, { kind: 'strip', title: 'Pictures', shots: [{ title: 'Ok', after }] }, block] }) });
      assert.equal(r.status, 400, `${what}: answered ${r.status}: ${r.body}`);
      assert.ok(JSON.parse(r.body).error.includes(message), `${what}: ${r.body}`);
    }
    assert.equal(boardCount(), boards);
  });

  await check('a shot\'s thumb, a PNG or JPEG up to 320px wide, 640px tall and 32768 bytes, is stored as an image file beside its board and drawn from there, with no data URL on the page; a shot without one, or with thumb null, stores none', async () => {
    const thumbs = [png(320, 640, undefined, { bytes: 32768 }), jpeg(320, 640), undefined, null];
    const shots = thumbs.map((thumb, i) => ({ title: `S${i + 1}`, ...(thumb !== undefined && { thumb }), after: { kind: 'html', html: `<p>s${i + 1}</p>` } }));
    const posted = await postBoard(port, SECRET, { title: 'Thumbs', cwd: project, blocks: [{ kind: 'strip', title: 'Pictures', shots }, QUESTION] });
    const id = posted.boardId;
    const bytes = thumbs.slice(0, 2).map(url => Buffer.from(url.split(',')[1], 'base64'));
    const names = thumbs.slice(0, 2).map(storedName);
    assert.equal(bytes[0].length, 32768, 'setup: the PNG sits on the byte cap');

    const stored = readBoard(id, home).blocks.find(b => b.kind === 'strip').shots;
    assert.deepEqual(stored.map(s => s.thumb), [...names, undefined, undefined]);
    assert.deepEqual(stored.map(s => 'thumb' in s), [true, true, false, false], 'a shot posted without a thumb, or with thumb null, is stored as one stored before thumbs existed');
    assert.deepEqual(readdirSync(path.join(home, 'pages', id)).sort(), [...names].sort());
    names.forEach((name, i) => assert.deepEqual(readFileSync(path.join(home, 'pages', id, name)), bytes[i]));

    const html = await (await fetch(`${base}/b/${id}`)).text();
    const srcs = parseHTML(html).querySelectorAll('.strip-jumps img.strip-jump-thumb').map(img => img.getAttribute('src'));
    assert.deepEqual(srcs, names.map(name => `${id}/${name}`));
    for (const [i, src] of srcs.entries()) {
      const img = await fetch(new URL(src, `${base}/b/${id}`));
      assert.equal(img.status, 200, src);
      assert.equal(img.headers.get('content-type'), ['image/png', 'image/jpeg'][i]);
      assert.deepEqual(Buffer.from(await img.arrayBuffer()), bytes[i]);
    }
    assert.deepEqual(['data:image/png', 'data:image/jpeg'].filter(url => html.includes(url)), [], 'no thumb rides the page or its #board-data as a data URL');
  });

  await check('a strip whose stored thumb is not an image name draws its chip', async () => {
    const board = readBoard(boardId, home);
    board.blocks.find(b => b.kind === 'strip').shots[0].thumb = png(10, 10);
    const jump = parseHTML(renderBoardPage(board)).querySelector('.strip-jumps').children[0];
    assert.deepEqual([jump.querySelectorAll('img').length, jump.classList.contains('strip-jump-chip')], [0, true]);
  });

  await check('a shot whose thumb is refused (here a PNG 320px wide and 641px tall) is refused naming the shot, and nothing is stored', async () => {
    const boards = boardCount();
    const strip = { kind: 'strip', title: 'P', shots: [{ title: 'A', after }, { title: 'B', thumb: png(320, 641), after }] };
    const r = await rawRequest(port, 'POST', '/api/board', { headers: writeHeaders(SECRET), body: JSON.stringify({ title: 'Tall thumb', cwd: project, blocks: [QUESTION, strip] }) });
    assert.equal(r.status, 400, r.body);
    assert.equal(JSON.parse(r.body).error, 'shot 2 of strip block s1: `thumb` is 641px tall, over the 640px cap');
    assert.equal(boardCount(), boards);
  });

  const CARRIES = [
    { name: 'its after, the strip re-posted as it was', from: ['One', 'Two', 'Three'], on: [2, 'after'], to: ['One', 'Two', 'Three'], lands: [2, 'after'], notes: ['', '1', ''] },
    { name: 'its before, the strip re-posted as it was', from: ['One', 'Two', 'Three'], on: [2, 'before'], to: ['One', 'Two', 'Three'], lands: [2, 'before'], notes: ['', '1', ''] },
    { name: 'a screen inserted ahead of it', from: ['One', 'Two', 'Three'], on: [2, 'after'], to: ['One', 'New', 'Two', 'Three'], lands: [3, 'after'], notes: ['', '', '1', ''] },
    { name: 'two screens sharing its title, one inserted ahead of both', from: ['Same:first', 'Same:second'], on: [2, 'after'], to: ['New', 'Same:first', 'Same:second'], lands: [3, 'after'], notes: ['', '', '1'] },
    { name: 'the page resyncing after a dropped stream, the round closed unsent meanwhile', from: ['One', 'Two', 'Three'], on: [2, 'after'], to: ['One', 'Two', 'Three'], resync: true, lands: [2, 'after'], notes: ['', '1', ''] },
    { name: 'its screen removed', from: ['One', 'Two', 'Three'], on: [3, 'after'], to: ['One', 'Two'], lands: null, notes: ['', ''] },
    { name: 'its screen renamed', from: ['One', 'Two', 'Three'], on: [2, 'before'], to: ['One', 'Deux', 'Three'], lands: null, notes: ['', '', ''] },
    { name: 'its title on more screens than before', from: ['One', 'Same:first'], on: [2, 'after'], to: ['Same:other', 'One', 'Same:first'], lands: null, notes: ['', '', ''] },
    { name: 'its title on fewer screens than before', from: ['One', 'Same:first', 'Same:second'], on: [2, 'after'], to: ['One', 'Same:first'], lands: null, notes: ['', ''] },
    { name: 'its screen renamed, the page resyncing after a dropped stream', from: ['One', 'Two', 'Three'], on: [2, 'after'], to: ['One', 'Deux', 'Three'], resync: true, lands: null, notes: ['', '', ''] },
  ];
  for (const row of CARRIES) {
    await check(`a comment queued on a strip's screen, across a live update of the strip (${row.name}), ${row.lands ? 'follows that screen, never its slot: drawn on its stage, counted on its jump entry, and sent naming the screen\'s new block' : 'has no screen surely its own, so it is listed under its strip with its text, marked lost, and held back from Send, which says it was not sent'}`, async () => {
      const { loadBoardWithEventSource, enableCommentMode } = await pageHarness();
      const stripOf = names => ({ kind: 'strip', title: 'Pictures', shots: names.map(name => {
        const [title, label = title] = name.split(':');
        return { title, after: { kind: 'html', html: `<button>${label} after</button>` }, before: { kind: 'html', html: `<button>${label} before</button>` } };
      }) });
      const board = createBoard({ title: 'Live strip', blocks: [stripOf(row.from), QUESTION] });
      const stripId = board.blocks[0].id;
      const idOf = ([n, side]) => board.blocks[0].shots[n - 1][side].id;
      const { document, es } = loadBoardWithEventSource(renderBoardPage(board));
      const notesOn = () => document.querySelectorAll('.strip-jump').map(j => text(j.querySelector('.strip-jump-notes')));
      const oldId = idOf(row.on);

      document.querySelector('.choice-single[data-choice="Merge"]').dispatchEvent(new StandInEvent('click'));
      document.querySelector(`.strip-jump[data-shot="${row.on[0]}"]`).dispatchEvent(new StandInEvent('click'));
      enableCommentMode(document);
      const frame = document.querySelector(`section[data-block-id="${oldId}"] iframe.html-stage`);
      frame.loadSrcdoc();
      frame.contentDocument.querySelector('button').dispatchEvent(new StandInEvent('click'));
      const form = document.getElementById('comment-form-' + oldId);
      form.querySelector('input[type=text]').value = 'bigger';
      form.dispatchEvent(new StandInEvent('submit'));
      assert.equal(notesOn()[row.on[0] - 1], '1', 'setup: the queued comment counts on its screen');
      assert.equal(document.querySelectorAll(`section[data-block-id="${oldId}"] .pin-layer .anchor-pin`).length, 1, 'setup: its pin is drawn on its screen\'s stage');

      const { blockIds } = amendRound(board, { blocks: [{ ...stripOf(row.to), id: stripId, title: 'Pictures, amended' }] });
      if (row.resync) {
        abandonOpenRounds(board);
        const page = renderBoardPage(board);
        const original = { fetch: globalThis.fetch, DOMParser: globalThis.DOMParser };
        globalThis.fetch = async () => ({ ok: true, status: 200, text: async () => page });
        globalThis.DOMParser = class { parseFromString(html) { return parseHTML(html); } };
        try {
          connectStream(es, boardVersionOf(board));
          await flush(1);
        } finally {
          Object.assign(globalThis, original);
        }
      } else {
        es.dispatch('round', JSON.stringify(buildRoundPushPayload(board, 1, 'amend', blockIds)));
      }
      assert.equal(text(document.querySelector('.strip-block .card-title')), 'Pictures, amended', 'setup: the update landed');
      const newId = row.lands ? idOf(row.lands) : oldId;
      assert.equal(findBlock(board, oldId), null, 'setup: the amend minted every screen a new block id');

      const drawn = {
        notes: notesOn(),
        listedOn: document.querySelectorAll('.comment-item.comment-pending').map(el => el.closest('section[data-block-id]').getAttribute('data-block-id')),
        listed: document.querySelectorAll('.comment-item.comment-pending').map(el => [text(el.querySelector('.comment-anchor')), !!el.querySelector('.comment-anchor.comment-lost'), text(el)]),
        pinnedOn: document.querySelectorAll('.strip-block .pin-layer .anchor-pin').map(el => el.closest('section[data-block-id]').getAttribute('data-block-id')),
      };
      const sent = [];
      const original = globalThis.fetch;
      globalThis.fetch = async (url, opts) => { sent.push(JSON.parse(opts.body)); return { ok: true, status: 200, json: async () => ({}) }; };
      try {
        document.getElementById('send-btn').dispatchEvent(new StandInEvent('click'));
        await flush(1);
      } finally {
        globalThis.fetch = original;
      }
      applySubmit(board, sent[0], 1);
      const read = board.comments.map(c => resolveComment(board, c)).map(c => ({ shot: c.shot, lost: c.lost }));
      const [n, side] = row.lands || [];
      const [title, shown = title] = row.from[row.on[0] - 1].split(':');
      const label = row.lands ? `#1 · ${shown} ${row.on[1]}` : `#1 · lost: screen ${title}${row.on[1] === 'before' ? ' (before)' : ''}`;
      assert.deepEqual({ ...drawn, sent: sent[0].comments.map(c => [c.blockId, c.text]), read, said: text(document.getElementById('send-status')) }, {
        notes: row.notes,
        listedOn: row.lands ? [newId] : [stripId],
        listed: [[label, !row.lands, `${label}bigger×`]],
        pinnedOn: row.lands ? [newId] : [],
        sent: row.lands ? [[newId, 'bigger']] : [],
        read: row.lands ? [{ shot: { strip: stripId, n, title: row.to[n - 1].split(':')[0], side }, lost: undefined }] : [],
        said: row.lands ? '' : 'Sent. 1 comment was not sent, as its screen left the strip: it is still listed there.',
      }, row.lands ? `counted on screen ${n}, listed and pinned on its ${side}'s new block, sent under that block and read back there with its anchor resolving` : 'listed under its strip, marked lost with its text, pinned and counted nowhere, held back from the post and the reader told so');
    });
  }
}

await runMain('check-strip', main, {
  cleanup: async () => {
    if (shim) shim.close();
    if (server) await new Promise(r => server.close(r));
    rmSync(project, { recursive: true, force: true });
  },
});
