// The header of a board that is no artifact: one bar with a solid ground across the window,
// which never condenses, whatever the document or a stage in it scrolls. The pill an artifact's
// header condenses into is test/check-page-board.mjs's ("criterion 16"). That nothing shows
// through the bar, and that no control of it stands over text, needs layout:
// test/browser-check-widths.mjs, by hand.

import assert from 'node:assert/strict';
import { createBoard, applySubmit } from '../src/board.mjs';
import { renderBoardPage } from '../src/render.mjs';
import { styles } from '../src/styles.mjs';
import { ROUND_OPEN_UNAWAITED_TITLE, PILL_SUBMITTED_TITLE, PILL_READONLY_TITLE } from '../src/badge.mjs';
import { parseHTML, StandInEvent } from './dom-stand-in.mjs';
import { check, finish, pageHarness } from './support.mjs';

const { loadBoard, condensed, progress, computed } = await pageHarness();

// Two blocks (or any non-single-html shape) is deliberately NOT a page board
// (src/render.mjs's isPageBoard, ADR.md entry 33) -- this file's whole subject
// is the board type that scrolls its own document. The second block is `html`
// rather than a second markdown one so the round stays Commentable (ADR 98) and
// its comment toggle renders.
function ordinaryBoard() {
  return createBoard({
    title: 'An ordinary board',
    blocks: [{ kind: 'markdown', text: 'first block' }, { kind: 'html', html: '<p>second block</p>' }],
  });
}

/** Scrolls the document as a browser does: the offset, then its event. */
function scrollDocumentTo(document, top) {
  const window = document.defaultView;
  window.pageYOffset = top;
  window.dispatchEvent(new StandInEvent('scroll'));
}

check('scrolling the document leaves the header as it is: its title in view, its height and its place its own', () => {
  const document = loadBoard(renderBoardPage(ordinaryBoard()));
  const head = document.querySelector('.board-head');
  const ident = document.querySelector('.board-head-ident');
  assert.equal(document.body.classList.contains('page-board'), false, 'setup: two blocks is an ordinary board');
  const look = () => [condensed(document), computed(head, 'position'), computed(head, 'padding'), computed(ident, 'max-width'), computed(ident, 'opacity'), computed(ident, 'display')];
  const before = look();
  scrollDocumentTo(document, 800);
  assert.deepEqual(look(), before);
  assert.deepEqual(before.slice(0, 2), [false, 'sticky']);
  assert.ok(![computed(head, 'padding-inline'), computed(ident, 'max-width')].some(v => /--stage-p/.test(v)));
});

check('the header holds mark, the Outline button (hidden unless the outline is a drawer), the way to the earlier rounds (hidden unless the round is drawn full page), Show (hidden unless the round is a named page), comment toggle, Download round (hidden unless the round is drawn full page), theme, then the state label, in that order', () => {
  const document = loadBoard(renderBoardPage(ordinaryBoard()));
  const head = document.querySelector('.board-head');
  const titleGroup = document.querySelector('.board-head-title');
  const actions = document.querySelector('.board-head-actions');

  assert.equal(head.children[0], titleGroup, 'setup: the mark/identity group leads the header');
  assert.equal(head.children[1], actions, 'setup: the actions group follows it');
  assert.ok(titleGroup.children[0].classList.contains('back-to-index'), 'the mark is the first thing in that group');
  assert.deepEqual(actions.children.map((c) => c.id || c.className), ['outline-open', 'rounds-bar', 'show-open', 'comment-mode-toggle', 'round-download head-download', 'theme-toggle', 'round-meta'],
    'the Outline button, the list of rounds\' (which only a full-page round shows), Show (which only a named page shows), comment toggle, Download round (which only a full-page round shows), theme, state label -- ADR.md entry 152\'s order, with no round badge back between theme and the label');
  assert.equal(computed(actions.children[1], 'display'), 'none', 'the list of rounds\' button stands under this board\'s title');
  assert.equal(actions.children[2].hidden, true, 'this round is no named page');
  assert.equal(computed(actions.children[4], 'display'), 'none',
    'this board\'s rounds each have a chip line with their own Download round, so the strip\'s is hidden');
});

check('the bar takes the clicks on its own box, so nothing it hides is pressed through it; over an artifact the strip leaves them to the page', () => {
  const of = blocks => computed(loadBoard(renderBoardPage(createBoard({ title: 'clicks', blocks }))).querySelector('.board-head'), 'pointer-events');
  assert.notEqual(of([{ kind: 'markdown', text: 'a' }, { kind: 'html', html: '<p>b</p>' }]), 'none');
  assert.equal(of([{ kind: 'html', html: '<p>b</p>' }]), 'none');
});

check('AC 7: the state label shows on an ordinary board too -- the countdown while awaited, "open" on an unsent round whose Send works, and "read-only" on the same page opened from disk', () => {
  const awaited = createBoard({
    title: 'awaited',
    blocks: [{ kind: 'markdown', text: 'a' }, { kind: 'question', text: 'q?', widget: 'text' }],
    wait: true,
  });
  const document = loadBoard(renderBoardPage(awaited));
  const meta = document.querySelector('span#round-meta');
  assert.ok(meta, 'setup: every board renders the slot (src/render.mjs)');
  assert.equal(computed(meta, 'display'), 'inline', 'AC 7: visible on an ordinary board, not just a page board');

  const pageHtml = renderBoardPage(ordinaryBoard());
  const notAwaited = loadBoard(pageHtml);
  const meta2 = notAwaited.querySelector('span#round-meta');
  assert.equal(computed(meta2, 'display'), 'inline');
  // ordinaryBoard()'s round was never Awaited at all, and it is the board's
  // newest unsent round: its Send works, so its tab says so (ADR 156).
  assert.equal(notAwaited.getElementById('send-btn').disabled, false, 'setup: Send works on this round');
  assert.equal(meta2.textContent, 'open', 'a never-Awaited round whose Send works reads "open"');
  // The hover title underneath it must not repeat PILL_READONLY_TITLE's
  // "commenting is off": ordinaryBoard() is a plain, un-awaited board whose
  // one open round has an ENABLED send bar the whole time (src/ui.mjs's
  // setSendBarEnabled reads status/openRoundNumber, never awaited) -- a
  // comment left there is drained to whichever agent asks next
  // (drainUndeliveredComments, src/server.mjs), so "commenting is off" is
  // simply false on this surface. A regression back to PILL_READONLY_TITLE
  // here is exactly what this assertion exists to catch.
  assert.equal(meta2.title, ROUND_OPEN_UNAWAITED_TITLE,
    'an ordinary board\'s open, unawaited round must not claim commenting is off directly above a live Send button');

  // Read from the served bytes, before `ui` runs: the first paint already
  // says what hydrate will.
  const firstPaint = parseHTML(pageHtml).querySelector('span#round-meta');
  assert.deepEqual([firstPaint.textContent, firstPaint.getAttribute('title')], ['open', ROUND_OPEN_UNAWAITED_TITLE],
    'server first paint and client hydrate must show the same word and title');

  // The same bytes are the archive a reader opens from disk, where nothing
  // can be sent: the first paint cannot know, so the page puts the word back.
  const archived = loadBoard(pageHtml, { protocol: 'file:' }).querySelector('span#round-meta');
  assert.deepEqual([archived.textContent, archived.title], ['read-only', ROUND_OPEN_UNAWAITED_TITLE],
    'opened from disk, the tab reads "read-only" under the unchanged hover text');
});

check('AC 7 / ADR 89: an ordinary board whose round was Submitted shows "submitted" in the state label, not "read-only"', () => {
  const board = ordinaryBoard();
  applySubmit(board, { action: 'send', answers: [], comments: [] }, board.rounds[0].n);
  const pageHtml = renderBoardPage(board);
  const document = loadBoard(pageHtml);
  const meta = document.querySelector('span#round-meta');
  assert.equal(computed(meta, 'display'), 'inline');
  assert.equal(meta.textContent, 'submitted', 'a Submitted round gets its own word (ADR 89), not the never-Awaited/Lapsed "read-only"');
  assert.equal(meta.title, PILL_SUBMITTED_TITLE, 'and a title true of a round whose answer went out, not either read-only title');
  assert.notEqual(meta.title, ROUND_OPEN_UNAWAITED_TITLE, 'a Submitted round and an open unawaited one never share a title');
  assert.notEqual(meta.title, PILL_READONLY_TITLE, 'a Submitted round must not claim commenting is off');

  // Hydrate must not flicker: src/render.mjs draws its first-paint word and
  // title from the pageBoardPillMeta src/ui.mjs repaints the slot with, each
  // handing it its own answers -- so the first paint is read from the
  // served bytes before `ui` runs, not from the hydrated document above.
  const firstPaint = parseHTML(pageHtml).querySelector('span#round-meta');
  assert.equal(firstPaint.textContent, meta.textContent, 'server first paint and client hydrate must show the same word');
  assert.equal(firstPaint.getAttribute('title'), meta.title, 'server first paint and client hydrate must show the same title');
});

check('at 560px and under an artifact\'s header does not condense either: the pill\'s width is measured on one row', () => {
  const narrow = styles.match(/@media \(max-width: 560px\) \{([\s\S]*)\}\s*$/);
  assert.ok(narrow, 'setup: the narrow-viewport media block exists');
  // An inline '--stage-p' (applyStageProgress, src/ui.mjs) outranks a rule without it.
  assert.match(narrow[1], /\bbody\s*\{\s*--stage-p:\s*0\s*!important;\s*\}/);
});

check('the header\'s ground and the send bar\'s reach both edges of what the outline leaves, by the measured width and never by a vw unit, and are solid under the bar\'s words', () => {
  const rule = selector => styles.slice(styles.indexOf(`\n${selector} {`)).split('}')[0];
  const shared = rule('body:not(.page-board) .board-head::after, .send-bar::before').replace(/^[\s\S]*\{/, '');
  // '100vw' counts the scrollbar an ordinary board always has, and scrolls the page sideways.
  assert.match(shared || styles.match(/\.board-head::after, \.send-bar::before \{([^}]*)\}/)[1], /left: 50%; transform: translateX\(-50%\); width: calc\(var\(--doc-w, 100%\) - var\(--outline-w\)\)/);
  assert.match(rule('body:not(.page-board) .board-head::after'), /top: 0; bottom: 0;\s*background: linear-gradient\(to bottom, var\(--bg\) calc\(100% - 8px\)/, 'it fades only in the 12px under the words');
  assert.match(rule('.send-bar::before'), /top: 0; bottom: 0; background: linear-gradient\(to top, var\(--bg\) calc\(100% - 12px\)/, 'and the send bar\'s in the 16px over its buttons');
});

finish('header-condense');
