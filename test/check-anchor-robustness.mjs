// `decodeEntities` used to raise
// `RangeError` on an out-of-range numeric entity (`&#1114112;`, one past Unicode's
// max; `&#x999999999;`, wildly larger), contradicting parseHtmlTree's own "Never
// throws" contract. The only reachable input is raw `block.html` on an `html`
// stage -- markdown escapes `&` before block parsing -- resolved server-side only
// when a `dom` comment anchored to that block is walked by resolveComment
// (src/board.mjs), which every submit does via renderBoardPage/writePage
// (src/server.mjs's handleSubmit).
//
// This file drives that exact path over real HTTP, the way check-http.mjs drives
// every other route: no unit call on decodeEntities anywhere here. Before the fix,
// this check's first `check()` failed the submit with a 500 (the throw happening
// inside `renderBoardPage` at src/server.mjs's old writeBoard-then-writePage
// ordering, AFTER the board was already durably written) and every GET/`/wait`
// after it also 500'd, forever.

import assert from 'node:assert/strict';
import { rmSync, readFileSync, existsSync } from 'node:fs';
import path from 'node:path';
import { startServer } from '../src/server.mjs';
import { resolveComments } from '../src/board.mjs';
import { readBoard } from '../src/store.mjs';
import { StandInEvent, parseHTML } from './dom-stand-in.mjs';
import { check, openSseClient, pageHarness, postBoard, runMain, secretFetch, secretHome, sleep, submitAndWait, writeHeaders } from './support.mjs';

const { home, secret: SECRET } = secretHome('claude-board-anchor-robustness-', { secret: 'b'.repeat(64) });

const SSE_HEARTBEAT_MS = 40;
process.env.CLAUDE_BOARD_SSE_HEARTBEAT_MS = String(SSE_HEARTBEAT_MS);

/** `fetch`, shadowed for this module only, carrying the secret on every call — reads are
 * gated too now, and nothing in this file is about the credential.
 * test/check-http.mjs owns the gate itself and does the same thing for the same reason. */
const fetch = secretFetch(SECRET);

const { loadBoard, enableCommentMode, click, withFetchCapture } = await pageHarness();

// Swedish copy, since a name mixes the mock's own words with the board's English ones. Its last
// line wears classes the board gives its own controls.
const NAMED_MOCK = `<p>Överst</p><hr><div class="top"><img alt="Loggan"><a aria-label="Hem"><svg></svg></a><input aria-label="Fråga"></div>
<section><h1>Ärendet  <em>Sandersson</em></h1><p>Inledning</p></section>
<section><h2>Nästa steg</h2><div><button>Skicka kallelser</button><img src="data:image/png;base64,AA=="><svg></svg><b></b></div></section>
<h3> </h3>
<video aria-label="Så går det till"></video>
<div class="card-head">Mål <button class="copy-btn">Kopiera</button></div><details class="card-details"><p>Mer</p></details>
<div class="heir"><b>Eva Marie Sandersson</b><span>Huvudkontakten</span><i>·</i><em>50</em><u>%</u></div><a href="#x">Skicka alla <i>→</i></a><i class="sign">→</i>
<ul><li>Eva Marie Sandersson</li><li>Olof Henning Sandersson</li><li>Nils Oskar Lundbergson</li></ul>
<div class="tools"><button aria-label="Dölj">×</button><button title="Stäng"><svg><path/></svg></button><img alt="Karta"><input aria-label="Sök"><button class="said" aria-label="Dölj rutan">Göm</button><button class="bare"></button></div>`;
const SIDE = '<h2>Knappar</h2><button>Spara</button>';

let server, port, base, sse;

async function main() {
  ({ server, port } = await startServer({ home, port: 0 }));
  base = `http://127.0.0.1:${port}`;

  // The entities that used to raise RangeError inside String.fromCodePoint:
  // 0x110000 is exactly one past Unicode's max (0x10FFFF), and the hex form is an
  // arbitrarily large finite number nowhere near any valid code point -- both
  // Number.isFinite(code) and (pre-fix) that was the whole guard.
  const badHtml = '<div class="mock">bad entity &#1114112; and huge &#x999999999; entity <button>Send</button></div>';

  let boardId;

  await check('a submit carrying a dom comment anchored to an html block with out-of-range numeric entities does not 500, and the SSE "submitted" event still fires', async () => {
    // Setup: the post and a first render both succeed -- the html is stored verbatim and
    // the page escapes it into `srcdoc`, so neither reaches decodeEntities. The submit
    // below, which resolves a dom anchor against this block, is the first thing that does.
    ({ boardId } = await postBoard(port, SECRET, { title: 'V5a robustness', blocks: [{ kind: 'html', html: badHtml }] }));
    assert.equal((await fetch(`${base}/b/${boardId}`)).status, 200, 'setup failure: the freshly-posted board must render');

    sse = await openSseClient(port, boardId, { secret: SECRET, comments: false });
    await sleep(100);

    const board = readBoard(boardId, home);
    const htmlBlockId = board.blocks[0].id;

    const submitRes = await fetch(`${base}/api/board/${boardId}/submit`, {
      method: 'POST',
      headers: writeHeaders(SECRET),
      body: JSON.stringify({
        round: 1,
        action: 'send',
        answers: [],
        comments: [
          { blockId: htmlBlockId, anchor: { kind: 'dom', ref: '1.1', hint: 'Send' }, text: 'this walks resolveDomAnchor -> parseHtmlTree(block.html) -> decodeEntities on the bad entity above' },
        ],
      }),
    });
    // Before the fix: decodeEntities threw RangeError deep inside renderBoardPage,
    // which handleSubmit called AFTER writeBoard already durably persisted the
    // submit -- so this assertion is the one that used to fail with a 500 while
    // the store already held the "sent" round underneath it.
    assert.equal(submitRes.status, 200, 'submit must succeed even though the anchored block carries an entity that cannot be decoded');

    await sleep(200);
    const submitted = sse.events.find(e => e.event === 'submitted');
    assert.ok(submitted, 'the "submitted" SSE broadcast must fire -- before the fix, the throw happened before sse.broadcast ever ran');
  });

  await check('the archive (pages/<id>.html) reflects the sent round, not a stale pre-submit snapshot', async () => {
    const pagePath = path.join(home, 'pages', `${boardId}.html`);
    assert.ok(existsSync(pagePath), 'page projection must exist');
    const html = readFileSync(pagePath, 'utf8');
    // The inlined #board-data JSON is the authoritative signal that writePage ran
    // against the POST-submit board, not the pre-submit one: before the fix,
    // writeBoard ran (the JSON store already said "sent") but writePage never did
    // (the throw happened before it), so the archive silently stayed a round
    // behind the JSON -- this is the assertion that catches exactly that gap.
    assert.match(html, /"status":"sent"|"state":"submitted"/, 'the archived page must show the round as sent, proving writePage ran after the submit, not before it threw');
  });

  await check('GET /b/:id and /wait keep working after the submit, and the anchor beside the undecodable entities still resolves', async () => {
    const page = await fetch(`${base}/b/${boardId}`);
    assert.equal(page.status, 200, 'a board that once carried an undecodable entity must not 500 on every future read');

    const waitRes = await fetch(`${base}/api/board/${boardId}/wait?round=1`);
    assert.equal(waitRes.status, 200);
    const packet = await waitRes.json();
    assert.equal(packet.status, 'submitted');
    assert.equal(packet.comments.length, 1);
    // decodeEntities leaves an out-of-range entity as its own text, so the tree walk
    // still sees `<div>` with the button as its first element child: ref 1.1, hint
    // "Send" is the ordinary resolved case, and the packet says so by carrying no
    // `lost` (ADR 99: and no `resolved` key either).
    assert.equal(packet.comments[0].lost, undefined, 'the out-of-range entities must not knock the dom anchor off the button it names');
  });

  // A row: what is pressed, the anchor's hint, and the name the box, the list and the packet draw.
  const PRESSED = [
    ['p', 'Överst', undefined],
    ['hr', 'hr', 'line'],
    ['.top img', 'image', 'Loggan'],
    ['.top a', 'link', 'Hem'],
    ['.top input', 'field', 'Fråga'],
    ['h1 em', 'Sandersson in Ärendet Sandersson', 'Sandersson in Ärendet Sandersson'],
    ['section', 'Ärendet SanderssonInledning in Ärendet Sandersson', 'Ärendet Sandersson'],
    ['h2', 'Nästa steg in Nästa steg', 'Nästa steg'],
    ['button', 'Skicka kallelser in Nästa steg', 'Skicka kallelser in Nästa steg'],
    ['section img', 'image in Nästa steg', 'image in Nästa steg'],
    ['section svg', 'svg in Nästa steg', 'image in Nästa steg'],
    ['b', 'b in Nästa steg', 'area in Nästa steg'],
    ['video', 'Så går det till in Nästa steg at 0:07', 'Så går det till in Nästa steg at 0:07'],
    ['.card-head', 'Mål Kopiera in Nästa steg', 'Mål Kopiera in Nästa steg'],
    ['.copy-btn', 'Kopiera in Nästa steg', 'Kopiera in Nästa steg'],
    ['.card-details p', 'Mer in Nästa steg', 'Mer in Nästa steg'],
    ['.heir', 'Eva Marie SanderssonHuvudkontakten·50% in Nästa steg', 'Eva Marie Sandersson Huvudkontakten 50% in Nästa steg'],
    ['a[href]', 'Skicka alla → in Nästa steg', 'Skicka alla in Nästa steg'],
    ['.sign', '→ in Nästa steg', '→ in Nästa steg'],
    ['.tools button', '× in Nästa steg', 'Dölj in Nästa steg'],
    ['.tools path', 'path in Nästa steg', 'Stäng in Nästa steg'],
    ['.tools img', 'image in Nästa steg', 'Karta in Nästa steg'],
    ['.tools input', 'field in Nästa steg', 'Sök in Nästa steg'],
    ['.tools .said', 'Göm in Nästa steg', 'Göm in Nästa steg'],
    ['.tools .bare', 'button in Nästa steg', 'button in Nästa steg'],
    ['ul', 'Eva Marie SanderssonOlof Henning SanderssonNils Oskar Lundbergson in Nästa steg', 'Eva Marie Sandersson Olof Henning Sandersson… in Nästa steg'],
  ];
  await check('a part is named by its own words and the last heading before it, one holding a heading by that alone, one without words by its label or that of the button it is drawn in, else by what it is, words of separate elements apart, a sign at their edge left out and a long text cut at a word: the same in the box, the list and the packet, and found again', async () => {
    const posted = await postBoard(port, SECRET, { title: 'Named parts', blocks: [
      { kind: 'html', html: NAMED_MOCK },
      { kind: 'compare', left: { label: 'Before', block: { kind: 'html', html: SIDE } }, right: { label: 'After', block: { kind: 'html', html: SIDE } } },
    ] });
    const pageUrl = `${base}/b/${posted.boardId}`;
    const document = loadBoard(await (await fetch(pageUrl)).text());
    enableCommentMode(document);
    const blocks = readBoard(posted.boardId, home).blocks;
    const after = blocks[1].right.block.id;
    const queue = (blockId, el) => {
      el.dispatchEvent(new StandInEvent('click'));
      const form = document.getElementById(`comment-form-${blockId}`);
      assert.equal(form.classList.contains('open'), true, 'setup failure: the press opened no box');
      form.querySelector('input[type=text]').value = 'x';
      form.dispatchEvent(new StandInEvent('submit'));
      return document.getElementById(`comment-on-${blockId}`).textContent;
    };
    const stageOf = blockId => {
      const frame = document.querySelector(`.html-block[data-block-id="${blockId}"]`).querySelector('.html-stage');
      frame.loadSrcdoc();
      return frame.contentDocument;
    };
    const stage = stageOf(blocks[0].id);
    stage.querySelector('video').currentTime = 7.4;
    const rows = [...PRESSED, ['button', 'Spara button in After stage in Knappar', 'Spara in Knappar']];
    const boxes = PRESSED.map(([sel]) => queue(blocks[0].id, stage.querySelector(sel)));
    boxes.push(queue(after, stageOf(after).querySelector('button')));
    const drawn = rows.map(([, hint, part]) => part || hint);
    assert.deepEqual(boxes, drawn.map(name => `${name}`), 'the box');
    const listed = doc => doc.querySelectorAll('.comment-anchor').map(el => el.textContent.replace(/^#\d+ · /, ''));
    assert.deepEqual(listed(document), drawn, 'the list before Send');

    const [{ body }] = withFetchCapture(() => click(document.getElementById('send-btn')));
    assert.deepEqual(body.comments.map(c => c.drawn), rows.map(([, hint, part], i) => ({ sha: (i < PRESSED.length ? blocks[0] : blocks[1].right.block).sha, name: part || hint })), 'each says the mock it was written on and the name it was drawn under');
    assert.ok(body.comments.every(c => Object.keys(c.anchor).every(k => ['kind', 'ref', 'hint', 'time'].includes(k))));
    const { comments } = await submitAndWait(port, SECRET, posted.boardId, body);
    assert.deepEqual(comments.map(c => [c.anchor.hint, c.part, c.lost]), rows.map(([, hint, part]) => [hint, part, undefined]), 'the packet');
    assert.deepEqual(listed(parseHTML(await (await fetch(pageUrl)).text())), drawn, 'the list after Send');
  });

  await check('a comment stored before names carried a section reads as it did, and one whose words end like a section is not taken for a new one', async () => {
    const html = '<h2>Nästa steg</h2><button>Skicka</button><div><h2>Klart</h2>Allt</div><p>Klar in Klart</p>';
    const posted = await postBoard(port, SECRET, { title: 'Older names', blocks: [{ kind: 'html', html }] });
    const { id } = readBoard(posted.boardId, home).blocks[0];
    const hints = [['2', 'Skicka'], ['3', 'KlartAllt'], ['4', 'Klar in Klart'], ['2', 'Spara in Nästa steg']];
    const { comments } = await submitAndWait(port, SECRET, posted.boardId, { comments: hints.map(([ref, hint]) => ({ blockId: id, anchor: { kind: 'dom', ref, hint }, text: 'x' })) });
    assert.deepEqual(comments.map(c => [c.part, c.lost]), [[undefined, undefined], [undefined, undefined], [undefined, undefined], [undefined, 'Spara in Nästa steg']]);
  });

  await check('a comment on a part the mock\'s own script draws is found under the name the reader saw, while the mock is the one it was written on; in a mock with no script, or said wrongly, it is lost', async () => {
    const SCRIPTED = '<h2>Förslag</h2><div></div><p>Kvar</p><script>draw()</script>';
    const posted = await postBoard(port, SECRET, { title: 'Drawn', blocks: [
      { kind: 'html', html: SCRIPTED }, { kind: 'html', html: '<div onload="draw()"></div>' },
      { kind: 'html', html: '<div title="an onclick=x and a <script>">&lt;script&gt;</div>' },
    ] });
    const [scripted, handler, still] = readBoard(posted.boardId, home).blocks;
    const drawn = { sha: scripted.sha, name: 'Eva Marie Sandersson' };
    // A row: the block, the anchor's path and hint, what is said of the drawing, and what the packet then calls it, null where it is lost.
    const rows = [
      [scripted, '2.1', 'Eva MarieSandersson', drawn, 'Eva Marie Sandersson'],
      [scripted, '4', 'Kvar in Förslag', { sha: scripted.sha, name: 'Kvar in Förslag', extra: 1 }, 'Kvar in Förslag'],
      [scripted, '2.1', 'Lång', { ...drawn, name: 'x'.repeat(2000) }, 'x'.repeat(1024)],
      [handler, '1.1', 'Eva', { sha: handler.sha, name: 'Eva' }, 'Eva'],
      [scripted, '3', 'Kvar in Förslag', { sha: scripted.sha, name: 'Kvar in Förslag' }, 'Kvar in Förslag', 'as today'],
      [still, '1.1', 'Eva', { sha: still.sha, name: 'Eva' }, null],
      ...[undefined, null, 'x', {}, { ...drawn, sha: handler.sha }, { name: 'Eva' }, { ...drawn, name: 7 }, { ...drawn, name: ' ' }, { ...drawn, name: ['Eva'] }].map(said => [scripted, '2.1', 'Eva', said, null]),
    ];
    const { comments } = await submitAndWait(port, SECRET, posted.boardId, { comments: rows.map(([block, ref, hint, said]) => ({ blockId: block.id, anchor: { kind: 'dom', ref, hint }, drawn: said, text: 'x' })) });
    const named = comments => comments.map(c => (c.lost === undefined ? c.part : null));
    assert.deepEqual(named(comments), rows.map(row => row[4]));
    assert.ok(comments.every(c => !('drawn' in c)), 'the packet says it as any other');

    const board = readBoard(posted.boardId, home);
    assert.deepEqual(board.comments.map(c => c.drawn), rows.map(([block, , , , name, asToday]) => (name && !asToday ? { sha: block.sha, name } : undefined)));
    board.blocks[0].sha = 'another';
    assert.deepEqual(named(resolveComments(board, board.comments)), rows.map(([block, , , , name, asToday]) => (block !== scripted || asToday ? name : null)), 'once the mock changed its own html decides');
  });

  await check('a comment forged onto the head of a mock\'s own card stays lost, with the head\'s own words as its hint', async () => {
    const posted = await postBoard(port, SECRET, { title: 'Forged', blocks: [{ kind: 'html', title: 'Knappar', html: SIDE }, { kind: 'markdown', text: 'One mock.' }] });
    const { id } = readBoard(posted.boardId, home).blocks[0];
    const head = parseHTML(await (await fetch(`${base}/b/${posted.boardId}`)).text()).querySelector(`[data-block-id="${id}"]`).children[0];
    assert.equal(head.classList.contains('card-head'), true, 'setup failure: the card opens with its head');
    const [title] = head.children;
    const { comments } = await submitAndWait(port, SECRET, posted.boardId, { comments: [{ blockId: id, anchor: { kind: 'dom', ref: '1.1', hint: title.textContent }, text: 'x' }] });
    assert.deepEqual(comments.map(c => c.lost), ['Knappar']);
  });

  if (sse) sse.req.destroy();
}

runMain('anchor-robustness', main, {
  cleanup: () => {
    if (sse) sse.req.destroy();
    if (server) server.close();
    rmSync(home, { recursive: true, force: true });
  },
});
