// Rounds are the board's pages: one round on screen at a time, landing on the newest; the
// layout, the send bar and the condensed header follow the round on screen, and a page
// already sent is read-only. Which round to go to is the outline's (test/check-outline.mjs);
// a flip here is a click on its entry.

import assert from 'node:assert/strict';
import { createBoard, addRound, applySubmit, abandonOpenRounds } from '../src/board.mjs';
import { renderBoardPage, renderRoundSection, groupCommentsByBlock } from '../src/render.mjs';
import { styles } from '../src/styles.mjs';
import { parseHTML, StandInEvent, resolveComputedProperty } from './dom-stand-in.mjs';
import { check, finish, pageHarness } from './support.mjs';

const { loadBoard, loadBoardWithEventSource, click, answerSingle, reportScroll, condensed } = await pageHarness();

const ARTIFACT = '<style>.doc{font:14px system-ui}</style><div class="doc"><h1>Quarterly</h1></div>';
const Q = { kind: 'question', prompt: 'Ship it?', widget: 'single', options: [{ label: 'Yes' }, { label: 'No' }] };

/** A three-round board: round 1 sent, round 2 sent, round 3 open and asking. */
function threeRounds() {
  const board = createBoard({ title: 'Three rounds', blocks: [Q] });
  applySubmit(board, { action: 'send', answers: [], comments: [] }, 1);
  addRound(board, { title: 'Second thoughts', blocks: [Q] });
  applySubmit(board, { action: 'send', answers: [], comments: [] }, 2);
  addRound(board, { title: 'Last call', blocks: [Q] });
  return board;
}

/** A board whose first round is a rendered artifact and whose second asks a
 * question -- ADR.md entry 42's own example: "a page-board round is one page,
 * filling the viewport; a question round is another, carrying the send bar". */
function artifactThenQuestion() {
  const board = createBoard({ title: 'Artifact', blocks: [{ kind: 'html', html: ARTIFACT }] });
  applySubmit(board, { action: 'send', answers: [], comments: [] }, 1);
  addRound(board, { title: 'Any changes', blocks: [Q] });
  return board;
}

/** Two artifact rounds: both pages lay out as page boards, so the page NOT on
 * screen still has a live, running, reporting stage of its own. Rounds are pages
 * in one document (ADR.md entry 42) and a hidden page is display:none, not
 * removed -- which is the whole reason a report has to be attributed to the
 * frame that sent it rather than to whatever page happens to be showing. */
function twoArtifacts() {
  const board = createBoard({ title: 'Artifact', blocks: [{ kind: 'html', html: ARTIFACT }] });
  applySubmit(board, { action: 'send', answers: [], comments: [] }, 1);
  addRound(board, { title: 'Revision', blocks: [{ kind: 'html', html: ARTIFACT }] });
  return board;
}

const currentPage = document => {
  const els = [...document.querySelectorAll('.round-current')];
  assert.equal(els.length, 1, 'exactly one round section may be the current page at any moment');
  return els[0].getAttribute('data-round');
};
const flipTo = (document, n) => click(document.querySelector(`.outline-nav a[data-round="${n}"]`));

const backToTopVisible = document => {
  const el = document.querySelector('button#back-to-top');
  assert.ok(el, 'setup failure: no back-to-top control rendered');
  return el.classList.contains('visible');
};

// =====================================================================================
// Criterion 19: rounds are pages -- one on screen, flipped, named, opened on the newest.
// =====================================================================================

check('criterion 19: every round renders, exactly one is the current page, and it is the NEWEST -- with the stylesheet showing that one alone', () => {
  const document = parseHTML(renderBoardPage(threeRounds()));
  const sections = [...document.querySelectorAll('.round')];
  assert.equal(sections.length, 3, 'every round is still rendered -- a page is hidden, never dropped, or an earlier round would be unreachable');
  assert.equal(currentPage(document), '3', 'a board opens on its newest round');

  // The showing/hiding is the stylesheet's, resolved through the real cascade
  // rather than by matching a rule's spelling.
  const hidden = sections[0];
  const shown = sections[2];
  assert.equal(resolveComputedProperty(styles, hidden, true, 'display'), 'none', 'a round that is not the current page is not on screen at all');
  assert.equal(resolveComputedProperty(styles, shown, true, 'display'), 'flex', 'and the current one is');

  // No JS has run here: the first paint is already on the right page, so a board
  // never flashes round 1 before settling on the newest.
});

check('criterion 19: a round arriving over SSE becomes the page for a reviewer at the front, and leaves a reviewer reading an earlier page where they are', () => {
  // At the front: the ordinary case -- the board opened on its newest round, the
  // reviewer answered it, and the next round is what they are waiting for.
  const board = createBoard({ title: 'Live arrival', blocks: [Q] });
  const { document, es } = loadBoardWithEventSource(renderBoardPage(board));
  assert.equal(currentPage(document), '1');

  applySubmit(board, { action: 'send', answers: [], comments: [] }, 1);
  addRound(board, { title: 'Next', blocks: [Q] });
  es.dispatch('round', JSON.stringify({
    round: 2, mode: 'new-round', blockIds: [],
    html: renderRoundSection(board, 2, groupCommentsByBlock([])),
    board,
  }));
  assert.equal(currentPage(document), '2', 'the round the reviewer is waiting for becomes the page they are on');

  // Reading an earlier page: not yanked off it. The tab mark and the outline are how the
  // arrival is announced instead.
  const board2 = threeRounds();
  const { document: doc2, es: es2 } = loadBoardWithEventSource(renderBoardPage(board2));
  flipTo(doc2, 1);
  assert.equal(currentPage(doc2), '1');
  applySubmit(board2, { action: 'send', answers: [], comments: [] }, 3);
  addRound(board2, { title: 'Fourth', blocks: [Q] });
  es2.dispatch('round', JSON.stringify({
    round: 4, mode: 'new-round', blockIds: [],
    html: renderRoundSection(board2, 4, groupCommentsByBlock([])),
    board: board2,
  }));
  assert.equal(currentPage(doc2), '1', 'a reviewer who deliberately flipped back keeps the page they chose');
});

check('criterion 19 + ADR 42: the layout follows the PAGE -- an artifact round fills the viewport, the question round next door is an ordinary board', () => {
  const document = loadBoard(renderBoardPage(artifactThenQuestion()));
  assert.equal(currentPage(document), '2');
  assert.equal(document.body.classList.contains('page-board'), false,
    'a board opens on its newest round, and this one is an ordinary question round');

  flipTo(document, 1);
  assert.equal(currentPage(document), '1');
  assert.equal(document.body.classList.contains('page-board'), true,
    'flipping to the artifact page puts the full-viewport layout back -- the page-board class follows the page, not the board');
  assert.equal(document.querySelectorAll('.round[data-round="1"] .card-head').length, 0,
    'and that page is still the one that was RENDERED as a page: no card head over a full-viewport artifact, before or after a round arrived');

  flipTo(document, 2);
  assert.equal(document.body.classList.contains('page-board'), false, 'and flipping back takes it away again');
});

// =====================================================================================
// Criterion 20: a page already sent is read-only.
// =====================================================================================

check('criterion 20: flipping back to a sent page takes the send bar away, returning to the open round brings it back, and an abandoned round is not a sent page (ADR 114)', () => {
  const document = loadBoard(renderBoardPage(threeRounds()));
  const sendBtn = document.querySelector('button#send-btn');
  const discussBtn = document.querySelector('button#discuss-btn');
  const sendBar = document.querySelector('.send-bar');
  assert.equal(sendBtn.disabled, false, 'setup: the open round\'s own page can be sent');

  flipTo(document, 2);
  assert.equal(document.body.classList.contains('sent-page'), true);
  assert.equal(resolveComputedProperty(styles, sendBar, true, 'display'), 'none',
    'the send bar is hidden on a sent page the same way body.readonly hides it -- one rule, the whole bar');
  assert.equal(sendBtn.disabled, true,
    'and hard-disabled as well: the bar lives OUTSIDE every round section, so nothing that disables a sent round\'s widgets reaches it (QUIRKS.md "Readonly is locked twice")');
  assert.equal(discussBtn.disabled, true, 'Discuss is irreversible, so it gets the same lock');

  flipTo(document, 3);
  assert.equal(document.body.classList.contains('sent-page'), false);
  assert.notEqual(resolveComputedProperty(styles, sendBar, true, 'display'), 'none');
  assert.equal(sendBtn.disabled, false, 'the open round is still sendable -- the lock is about the PAGE, not about the board');

  // ADR 114: a round closed as abandoned (its conversation declared a boundary
  // and walked away) still takes a late Send, so the page lock asks "has nobody
  // sent it", never "is it still open".
  const abandoned = createBoard({ title: 'Abandoned', blocks: [Q] });
  assert.deepEqual(abandonOpenRounds(abandoned), [1], 'setup: the one open round is abandoned');
  const abandonedDoc = loadBoard(renderBoardPage(abandoned));
  assert.equal(abandonedDoc.body.classList.contains('sent-page'), false, 'an abandoned round is not a sent page');
  assert.equal(abandonedDoc.querySelector('button#send-btn').disabled, false,
    'an abandoned round keeps Send live -- the daemon still stores a late Send on it');
});

check('criterion 20: the keyboard path cannot send from a sent page either', () => {
  const document = loadBoard(renderBoardPage(threeRounds()));
  flipTo(document, 1);

  const ev = new StandInEvent('keydown');
  ev.key = 'Enter';
  ev.metaKey = true;
  document.dispatchEvent(ev);
  assert.equal(document.querySelector('.send-status').textContent, '',
    'Cmd+Enter on a sent page must not start a submit -- the chord\'s own guard is "the send button is disabled", which the page lock is what makes true here');
});

check('criterion 20: a sent page\'s own controls are inert -- the server renders its widgets disabled, and body.sent-page makes the page itself pointer-inert', () => {
  const board = threeRounds();
  const html = renderBoardPage(board);
  const document = loadBoard(html);
  const sentPage = document.querySelector('.round[data-round="1"]');

  // 1. server-side, in the markup: every widget in a sent round renders disabled
  const choice = sentPage.querySelector('.card-choice');
  assert.equal(choice.disabled, true, 'the server renders a sent round\'s widgets disabled (unchanged by this work)');

  // 2. the stylesheet, while that page is the one showing
  flipTo(document, 1);
  assert.equal(resolveComputedProperty(styles, choice, true, 'pointer-events'), 'none',
    'and body.sent-page makes the page itself inert, the same shape body.readonly uses');

  // The client's own live collapse, for a round that goes sent without a
  // re-render, is driven by the 'submitted' push check below and by
  // test/check-round-end.mjs's SSE rail check.
});

check('criterion 20: a round going sent under the reviewer locks the page they are standing on, with no flip and no reload', () => {
  const board = createBoard({ title: 'Sent under you', blocks: [Q] });
  const { document, es } = loadBoardWithEventSource(renderBoardPage(board));
  assert.equal(document.querySelector('button#send-btn').disabled, false);

  // Another tab (or this one) sent it: the server pushes 'submitted'.
  applySubmit(board, { action: 'send', answers: [], comments: [] }, 1);
  es.dispatch('submitted', JSON.stringify({
    round: 1, board, html: renderRoundSection(board, 1, groupCommentsByBlock([])),
  }));

  assert.equal(currentPage(document), '1', 'the reviewer stays where they were');
  assert.equal(document.body.classList.contains('sent-page'), true, 'and the page turns read-only underneath them');
  assert.equal(document.querySelector('button#send-btn').disabled, true,
    'which is the double-submit hole closed at the page level as well: a second press cannot reach a round that is already out');
});

check('criterion 20: a submit already in the air survives a page flip -- flipping away and back is not a way to re-arm it', () => {
  // The gap this closes is a real one that shipped once already:
  // setSendBarEnabled's own comment records a plain double-click submitting an
  // already-sent round, duplicating its comments and their pin numbers, because
  // the send bar sits outside every round section and nothing round-scoped
  // reaches it. Rounds-as-pages added a NEW way into that gap: refreshPages
  // decides the bar's state purely from "is the open round the page you are on",
  // and a flip away and back is two refreshPagess -- so without the
  // submitInFlight latch the second one hands the button back while the first
  // submit is still in flight. Driven here, rather than pinned by a source-text
  // regex, because the regex form of this check stayed green when the latch was
  // set to `false` (verified).
  const board = threeRounds();
  const document = loadBoard(renderBoardPage(board));
  const sendBtn = document.querySelector('button#send-btn');

  // Answer the open round, so pressing Send submits rather than arming the guard.
  answerSingle(document.querySelector('.round[data-round="3"] .question-block'), 'Yes');
  assert.equal(sendBtn.disabled, false, 'setup: the open round is sendable');

  const originalFetch = globalThis.fetch;
  let calls = 0;
  // A submit that never settles is exactly "in flight": the real one is in this
  // state for as long as the daemon takes to answer, which is the whole window
  // this latch exists for.
  globalThis.fetch = () => { calls++; return new Promise(() => {}); };
  try {
    click(sendBtn);
    assert.equal(calls, 1, 'setup: the click must actually have started a submit');
    assert.equal(sendBtn.disabled, true, 'setup: submitBoard disables the bar for the duration');

    flipTo(document, 1);
    assert.equal(currentPage(document), '1');
    assert.equal(sendBtn.disabled, true, 'a sent page never offers Send anyway');

    flipTo(document, 3);
    assert.equal(currentPage(document), '3', 'setup: back on the open round\'s own page');
    assert.equal(sendBtn.disabled, true,
      'and the button must STAY disabled: the round is already in the air, and a second press would post it twice');
    assert.equal(calls, 1, 'nothing may have submitted a second time on the way');
  } finally {
    globalThis.fetch = originalFetch;
  }
});

check('criterion 19 + ADR 40: the condensed chrome belongs to the page that earned it -- a flip clears it, a repaint does not', () => {
  // The condensed header and the back-to-top control are downstream of ONE
  // page's stage reporting its own scroll, so flipping away has to drop them:
  // otherwise a condensed pill floats over an ordinary board whose header is not
  // fixed, and a control offers to scroll a frame that is no longer what
  // scrolls. But the clearing must live in the FLIP, not in refreshPages --
  // that function is a repaint, run on hydrate and on every SSE arrival too, and
  // clearing there wipes the condensed header out from under a reviewer who is
  // still reading the artifact and has not flipped anywhere. Both failures
  // (clearing in the repaint, and not clearing at all) left the whole suite
  // green before this check existed.
  const board = artifactThenQuestion();
  const { document, es } = loadBoardWithEventSource(renderBoardPage(board));

  // Onto the artifact page, and read into it until the chrome condenses.
  flipTo(document, 1);
  assert.equal(document.body.classList.contains('page-board'), true, 'setup: the artifact page is laid out as a page board');
  const frame = document.querySelector('.round[data-round="1"] .html-stage');
  assert.ok(frame, 'setup failure: no stage on the artifact page');
  frame.loadSrcdoc();
  reportScroll(frame, 640);
  assert.equal(condensed(document), true, 'setup: reading the artifact condenses the header (ADR.md entry 40)');
  assert.equal(backToTopVisible(document), true, 'setup: and floats the back-to-top control');

  // A repaint that is NOT a flip: a third round lands while the reviewer is
  // reading page 1, so applyRoundPush restates the page it is already on.
  applySubmit(board, { action: 'send', answers: [], comments: [] }, 2);
  addRound(board, { title: 'Third', blocks: [Q] });
  es.dispatch('round', JSON.stringify({
    round: 3, mode: 'new-round', blockIds: [],
    html: renderRoundSection(board, 3, groupCommentsByBlock([])),
    board,
  }));
  assert.equal(currentPage(document), '1', 'setup: the reviewer was not following the arrival, so the page did not move');
  assert.equal(condensed(document), true,
    'a round arriving elsewhere must not expand the header under a reviewer who is still scrolled into the artifact');
  assert.equal(backToTopVisible(document), true, 'nor take away the control that gets them back to its top');

  // An actual flip: the chrome goes with the page that earned it.
  flipTo(document, 2);
  assert.equal(currentPage(document), '2');
  assert.equal(condensed(document), false,
    'flipping to another page must expand the header again -- a condensed pill over an ordinary board floats over nothing');
  assert.equal(backToTopVisible(document), false,
    'and the back-to-top control must go with it, or it offers to scroll a frame that is no longer what scrolls');
});

check('ADR 40: the chrome answers to the page ON SCREEN -- a stage on another page neither condenses the header nor is moved by the back-to-top control', () => {
  // Both directions of one mistake. Every round is mounted in ONE document and
  // hidden with display:none, so every round's stage is loaded and running at all
  // times -- and a stage is agent-authored, explicitly assumed hostile by
  // stageAgentScript's own design comment. Inbound, the report was gated on a
  // body class, which describes the page on screen and cannot tell the sending
  // stage from any other, so a stage on a page nobody has opened could take the
  // board's own title and thread line off the page the reviewer IS reading
  // (src/styles.mjs hides them when condensed). Outbound, back-to-top was
  // broadcast to every stage in the document, so a reviewer asking to get back to
  // the top of the artifact in front of them also reset the scroll position of an
  // artifact on another page. "A page board has exactly one stage" was a fact
  // about the page being applied to a document-wide query, and it stopped being
  // true the moment rounds became pages.
  const { document } = loadBoardWithEventSource(renderBoardPage(twoArtifacts()));
  assert.equal(currentPage(document), '2', 'setup: the board opens on its newest page');
  assert.equal(document.body.classList.contains('page-board'), true, 'setup: and that page is an artifact page');

  const offPage = document.querySelector('.round[data-round="1"] .html-stage');
  const onPage = document.querySelector('.round[data-round="2"] .html-stage');
  assert.ok(offPage && onPage, 'setup failure: both artifact pages must have a stage');
  offPage.loadSrcdoc();
  onPage.loadSrcdoc();

  // Inbound: the hidden page's stage claims to have been read all the way down.
  reportScroll(offPage, 9999);
  assert.equal(condensed(document), false,
    'a stage on a page the reviewer has not opened must not condense the header of the page they are reading -- that header is where the board says which board it is');
  assert.equal(backToTopVisible(document), false,
    'nor float a control offering to scroll a frame that is not on screen');

  // The current page's own stage still works, so the gate above is scoping and
  // not a switch that turned the feature off.
  reportScroll(onPage, 800);
  assert.equal(condensed(document), true, 'the page on screen reporting its own scroll still condenses the header');
  assert.equal(backToTopVisible(document), true, 'and still offers the way back up');

  // Outbound: the request to go back to the top reaches that page's stage alone.
  const heard = { off: [], on: [] };
  offPage.contentWindow.addEventListener('message', ev => { if (ev.data && ev.data.type === 'scroll') heard.off.push(ev.data.top); });
  onPage.contentWindow.addEventListener('message', ev => { if (ev.data && ev.data.type === 'scroll') heard.on.push(ev.data.top); });
  click(document.querySelector('button#back-to-top'));
  assert.deepEqual(heard.on, [0], 'back-to-top must reach the stage the reviewer is actually looking at');
  assert.deepEqual(heard.off, [],
    'and must reach no other -- resetting an off-page artifact throws away a reading position the reviewer never asked to lose');
});

check('ADR 40: flipping back to a half-read artifact returns its condensed header and its way back up', () => {
  // The chrome is derived from the arriving page's own last report, not cleared
  // on the flip, and the difference is only visible on the way BACK. A
  // display:none iframe keeps its inner scroll offset and fires no scroll event
  // when it is shown again (measured in Chrome 152 -- QUIRKS.md), so the reader
  // returns to exactly where they left the artifact while nothing re-reports it:
  // a clear-on-flip left them mid-document under an expanded fixed header
  // overlaying the top of the content, with no back-to-top, until they happened
  // to scroll again.
  const { document } = loadBoardWithEventSource(renderBoardPage(artifactThenQuestion()));

  flipTo(document, 1);
  const frame = document.querySelector('.round[data-round="1"] .html-stage');
  assert.ok(frame, 'setup failure: no stage on the artifact page');
  frame.loadSrcdoc();
  reportScroll(frame, 640);
  assert.equal(condensed(document), true, 'setup: reading the artifact condenses the header');

  flipTo(document, 2);
  assert.equal(condensed(document), false, 'setup: and flipping away expands it again');
  assert.equal(backToTopVisible(document), false, 'setup: taking the back-to-top control with it');

  flipTo(document, 1);
  assert.equal(currentPage(document), '1');
  assert.equal(condensed(document), true,
    'coming back to an artifact the reviewer left half-read must condense the header again -- the frame is still at that offset and will never say so unprompted');
  assert.equal(backToTopVisible(document), true, 'and hand back the control that gets them to its top');

  // Not a latch: an artifact left at the top comes back with the header expanded,
  // which is what stops the assertion above being satisfied by "once condensed,
  // always condensed".
  reportScroll(frame, 0);
  assert.equal(condensed(document), false, 'setup: scrolling back to the top expands the header');
  flipTo(document, 2);
  flipTo(document, 1);
  assert.equal(condensed(document), false, 'and returning to an artifact left at ITS top must not condense anything');
});

finish('round-pages', { failText: n => `${n} round-pages check(s) failed` });
