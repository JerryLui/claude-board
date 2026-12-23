// Acceptance checks for the send guard (src/ui.mjs, search "the Send guard"):
// an incomplete round arms Send instead of sending it. Same harness idiom as
// test/check-enter.mjs, which this file sits beside and pattern-matches --
// drives the REAL src/ui.mjs client script, in the real DOM stand-in, through
// the actual click/keydown gestures, and asserts on what a reviewer would
// actually see (a scroll call, a ring, a relabelled button, a posted fetch
// body) rather than calling any internal function directly.
//
// Covered end to end:
//   3. a 'deferred' question counts as complete -- only 'unanswered' is
//      outstanding, so a deferred question is never the one Send flags.
//   4. a click on Send with any outstanding question arms instead of
//      submitting: it scrolls to and rings the FIRST outstanding question and
//      relabels the button (correctly singular at exactly one), without
//      posting anything.
//   5. a second click on the armed button submits the partial round, byte-
//      identical to what the Cmd+Enter arm/send route posts for the same
//      filled-in state (both call the identical armSendGuard, ADR.md entry
//      29); Escape disarms without submitting, restoring the label, the
//      button's color, and the ring.
//   one shared armed state: arming by click then confirming by Cmd+Enter (and
//      the reverse) sends on the second input, not a re-arm -- one sendArmed
//      flag, not two independently tracked ones.
//   6 (this chunk's half): the guard never engages in a read-only (file://)
//      archive -- a click on Send there posts nothing, arms nothing, rings
//      nothing.
//   Discuss in chat posts the body Send would, differing only in its action.
//   a rank question is answered by the order it shows: neither the guard nor
//      the pill ever counts an untouched rank list, Send posts it as
//      'answered' with the rendered order as its choice, and Defer is the one
//      way to leave it open -- on a freshly loaded page, on a round pushed
//      over SSE, and never on a round already sent.
//   a sent round is never offered for sending again: a Send that lands keeps
//      the send bar disabled and only a failed one hands it back; the body
//      names the open round, and the daemon's 409 for a round already sent
//      reads as already sent, not as an error to retry.
//   what a re-render must keep: a Defer on a question an amend re-renders
//      unchanged, and the fold's safety valve re-measuring a pushed round
//      once it is attached.
//   a comment box on the round being sent holding text, a pasted image or a
//      changed edit that Add never queued arms Send, naming what would be lost;
//      Discuss and a page round's own Send and Discuss ask the same, each armed
//      on its own.
//
// What this file deliberately does NOT do: re-litigate the Cmd+Enter
// traversal itself (advance-to-next-question, plain Enter, Discuss's dead
// keyboard path, the mid-submit double-send guard, or arriving at Send with
// nothing outstanding) -- all of that is test/check-enter.mjs's contract,
// and re-asserting it here would just be a second, driftable copy of the
// same checks.

import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createBoard, addRound, amendRound, applySubmit } from '../src/board.mjs';
import { renderBoardPage, renderRoundSection, groupCommentsByBlock } from '../src/render.mjs';
import { closeLapsedAwaitedRounds } from '../src/badge.mjs';
// The daemon's own push builder, as test/check-amend-integrity.mjs imports it: an
// amend payload rebuilt here would assert a local copy of the rule.
import { buildRoundPushPayload } from '../src/server.mjs';
import { StandInEvent } from './dom-stand-in.mjs';
import { rowsLanding } from './fixtures/kit-pages.mjs';
import { check, checkAsync, finish, flush, pageHarness } from './support.mjs';

const { loadBoard, loadBoardWithEventSource, openBlocks, answerSingle, deferBlock, withFetchCapture, enableCommentMode } = await pageHarness();

// Three question blocks -- same shape as check-enter.mjs's own fixture, so
// "the first outstanding one" and "deferred vs. unanswered" are meaningfully
// distinct positions rather than a single-question board where every rule
// collapses onto the same block.
const BLOCK_SPEC = [
  { kind: 'question', prompt: 'Q1: pick one', widget: 'single', options: [{ label: 'Yes' }, { label: 'No' }] },
  { kind: 'question', prompt: 'Q2: explain in your own words', widget: 'text', options: [] },
  { kind: 'question', prompt: 'Q3: pick another', widget: 'single', options: [{ label: 'Alpha' }, { label: 'Beta' }] },
];
const board = createBoard({ title: 'Send guard', blocks: BLOCK_SPEC });
const pageHtml = renderBoardPage(board);

// "A question is complete when it carries any status, answered or deferred
// alike; only unanswered counts as outstanding." The decision most likely to
// regress: a deferred question must never be the one Send arms on, and must
// never count toward the outstanding total.

check('a deferred question does not count as outstanding -- Send arms on the still-unanswered one instead, skipping the deferred one', () => {
  const document = loadBoard(pageHtml);
  const blocks = openBlocks(document);
  answerSingle(blocks[0], 'Yes');       // Q1: answered
  deferBlock(blocks[1]);                // Q2: deferred, left blank -- must NOT count as outstanding
  // Q3: left entirely untouched -- the one and only outstanding question
  const sendBtn = document.getElementById('send-btn');

  const calls = withFetchCapture(() => sendBtn.dispatchEvent(new StandInEvent('click')));

  assert.equal(calls.length, 0, 'a deferred + one truly unanswered question must still arm, not send');
  assert.equal(blocks[1].classList.contains('flagged'), false, 'the DEFERRED question must never be the one flagged');
  assert.equal(blocks[2].classList.contains('flagged'), true, 'the actually-unanswered question must be the one flagged');
  assert.equal(sendBtn.textContent, '1 question unanswered — send anyway?',
    'exactly one question (the deferred one does not count) must be reported as outstanding');
});

// "Pressing Send while questions are outstanding arms instead of submitting:
// it scrolls to the first question with no status, rings it, and relabels
// the button. It does not submit."

check('the flagged question is the FIRST one with no status, not merely any outstanding one', () => {
  const document = loadBoard(pageHtml);
  const blocks = openBlocks(document);
  answerSingle(blocks[0], 'Yes'); // Q1: answered -- must never be flagged
  // Q2 and Q3 both left outstanding -- Q2 must be the one flagged, not Q3
  const sendBtn = document.getElementById('send-btn');

  sendBtn.dispatchEvent(new StandInEvent('click'));

  assert.equal(blocks[0].classList.contains('flagged'), false, 'an already-answered question must never be flagged');
  assert.equal(blocks[1].classList.contains('flagged'), true, 'the first outstanding question (Q2) must be flagged');
  assert.equal(blocks[2].classList.contains('flagged'), false, 'a LATER outstanding question (Q3) must not be flagged ahead of the first one');
  assert.equal(blocks[1].scrollIntoViewCallCount, 1, 'the flagged question must be scrolled into view');
  assert.equal(sendBtn.textContent, '2 questions unanswered — send anyway?', 'the label must count every outstanding question, plural at 2');
  assert.equal(document.getElementById('send-status').textContent, 'jumped to the first unanswered',
    'the send-status slot must say where the reviewer was sent');
});

// "A second press of the armed button submits the partial round exactly as
// today, and Escape disarms it, so a reviewer who genuinely wants a partial
// send never leaves the board."

check('a second click on the armed button submits, posting exactly what the Cmd+Enter arm/send route posts for the same partial state', () => {
  // Path A: the click guard. Answer Q1, defer Q2, leave Q3 outstanding,
  // click Send twice -- arm, then confirm.
  const docA = loadBoard(pageHtml);
  const blocksA = openBlocks(docA);
  answerSingle(blocksA[0], 'Yes');
  deferBlock(blocksA[1]);
  const sendBtnA = docA.getElementById('send-btn');
  sendBtnA.dispatchEvent(new StandInEvent('click')); // arms
  assert.equal(sendBtnA.textContent, '1 question unanswered — send anyway?', 'setup failure: first click must arm on the one outstanding question');
  const callsA = withFetchCapture(() => sendBtnA.dispatchEvent(new StandInEvent('click'))); // sends
  assert.equal(callsA.length, 1, 'the second click while armed must submit exactly once');

  // Path B: the SAME partial answers on an independent board, submitted via
  // the Cmd+Enter arm/send pair -- arriving at Send with something
  // outstanding now arms through the identical armSendGuard function the
  // click path calls (src/ui.mjs), the ground truth for
  // "exactly the same" (test/check-enter.mjs pins this route's own
  // contract). Proves the guard reuses submitBoard/collectAnswers rather
  // than posting its own, potentially divergent, body.
  const docB = loadBoard(pageHtml);
  const blocksB = openBlocks(docB);
  answerSingle(blocksB[0], 'Yes');
  deferBlock(blocksB[1]);
  const lastNoteB = blocksB[blocksB.length - 1].querySelector('[data-note-for]');
  const sendBtnB = docB.getElementById('send-btn');
  lastNoteB.focus();
  lastNoteB.dispatchEvent(new StandInEvent('keydown', { key: 'Enter', metaKey: true })); // arms (Q3 still outstanding)
  const callsB = withFetchCapture(() => sendBtnB.dispatchEvent(new StandInEvent('keydown', { key: 'Enter', metaKey: true }))); // sends
  assert.equal(callsB.length, 1, 'setup failure: the Cmd+Enter route must still submit exactly once');

  for (const [calls, path] of [[callsA, 'click'], [callsB, 'Cmd+Enter']]) {
    assert.equal(calls[0].method, 'POST', `the ${path} route must POST`);
    assert.match(calls[0].url, /\/api\/board\/.+\/submit$/, `expected the ${path} route to hit the submit route, got ${JSON.stringify(calls[0].url)}`);
  }
  assert.deepEqual(callsA[0].body, callsB[0].body,
    'the click guard\'s second press must post the identical body the Cmd+Enter arm/send route posts for the same partial state');
  assert.deepEqual(callsA[0].body.answers.map(a => a.status), ['answered', 'deferred', 'unanswered'],
    'the partial round must go out exactly as filled in -- Q3 still unanswered, not silently completed by sending');
});

check('Escape disarms the click-armed Send, restoring its label, color, and the ring, without submitting', () => {
  const document = loadBoard(pageHtml);
  const blocks = openBlocks(document);
  const sendBtn = document.getElementById('send-btn');
  sendBtn.dispatchEvent(new StandInEvent('click')); // arm
  assert.equal(sendBtn.classList.contains('warn'), true, 'setup failure: Send must be armed before Escape is tested');
  const flagged = blocks.find(b => b.classList.contains('flagged'));
  assert.ok(flagged, 'setup failure: some question must be flagged before Escape is tested');

  const calls = withFetchCapture(() => document.body.dispatchEvent(new StandInEvent('keydown', { key: 'Escape' })));

  assert.equal(sendBtn.textContent, 'Send 0 of 3', 'Escape must restore Send\'s original label');
  assert.equal(sendBtn.classList.contains('warn'), false, 'Escape must remove the warning treatment');
  assert.equal(flagged.classList.contains('flagged'), false, 'Escape must remove the ring from the flagged question');
  assert.equal(document.getElementById('send-status').textContent, '', 'Escape must clear the "jumped to" status the guard set');
  assert.equal(calls.length, 0, 'Escape must not submit the board');
});

check('a third state is not reachable: after Escape disarms, Send behaves exactly like an unarmed board again (arms, does not send)', () => {
  const document = loadBoard(pageHtml);
  const sendBtn = document.getElementById('send-btn');
  sendBtn.dispatchEvent(new StandInEvent('click')); // arm
  document.body.dispatchEvent(new StandInEvent('keydown', { key: 'Escape' })); // disarm

  const calls = withFetchCapture(() => sendBtn.dispatchEvent(new StandInEvent('click'))); // must re-arm, not send

  assert.equal(calls.length, 0, 'a click after Escape must arm again, not fall through to a send');
  assert.notEqual(sendBtn.textContent, 'Send 0 of 3', 'the re-click must re-arm the button');
});

// === one shared armed state (not two independently tracked ones) ===============
// "Two independent 'armed' flags on the same button is the failure mode to
// avoid: Escape must disarm whichever way it was armed, and an arm from
// either path must be visible to the other."

check('one shared armed state: arming by click, then confirming with Cmd+Enter, sends -- it does not re-arm a second, independent state', () => {
  const document = loadBoard(pageHtml);
  const sendBtn = document.getElementById('send-btn');
  sendBtn.dispatchEvent(new StandInEvent('click')); // click-arms (outstanding questions present)
  assert.equal(sendBtn.classList.contains('warn'), true, 'setup failure: click must arm the guard state');

  const calls = withFetchCapture(() => sendBtn.dispatchEvent(new StandInEvent('keydown', { key: 'Enter', metaKey: true })));

  assert.equal(calls.length, 1, 'Cmd+Enter while click-armed must submit -- the SAME sendArmed flag, not a second arm');
});

check('one shared armed state: arming by Cmd+Enter, then a plain click on Send, sends -- it does not re-arm a second, independent state', () => {
  const document = loadBoard(pageHtml);
  const blocks = openBlocks(document);
  const lastNote = blocks[blocks.length - 1].querySelector('[data-note-for]');
  const sendBtn = document.getElementById('send-btn');
  lastNote.focus();
  lastNote.dispatchEvent(new StandInEvent('keydown', { key: 'Enter', metaKey: true })); // keyboard-arms (all three questions still outstanding)
  assert.equal(sendBtn.textContent, '3 questions unanswered — send anyway?', 'setup failure: Cmd+Enter must arm via the same guard label a click would show');

  const calls = withFetchCapture(() => sendBtn.dispatchEvent(new StandInEvent('click')));

  assert.equal(calls.length, 1, 'a click on an already Cmd+Enter-armed Send must submit -- the SAME sendArmed flag, not a second arm');
});

// === the questions-left pill's own round-end agreement rule
// (NOT the read-only-archive case covered just below) ============================================
// "The count is live... and it reaches zero exactly when the send guard would no
// longer arm." This file owns the send guard's own outstanding-question rule, so
// this is where the agreement case belongs: one
// check driving BOTH the pill (src/ui.mjs's questions-left-pill, via
// outstandingBlocks()) and the guard (a real click on Send) off the identical
// board state at each step, asserting they agree -- not two independent
// assertions that a version reading two different notions of "outstanding" could
// each still individually satisfy.

check('the questions-left pill and the send guard read the identical outstanding set at every step, and the pill reaches zero at the EXACT point a click on Send stops arming and submits instead', () => {
  const document = loadBoard(pageHtml);
  const blocks = openBlocks(document);
  const pill = document.getElementById('questions-left-pill');
  const sendBtn = document.getElementById('send-btn');
  assert.ok(pill, 'setup failure: no questions-left pill rendered');

  // All three outstanding: the guard arms on Q1 (first), and the pill already
  // agrees on the count before a single click is made.
  assert.equal(pill.textContent, '3 questions left');
  let calls = withFetchCapture(() => sendBtn.dispatchEvent(new StandInEvent('click')));
  assert.equal(calls.length, 0, 'setup check: three outstanding must arm, not send');
  assert.equal(blocks[0].classList.contains('flagged'), true, 'setup check: the guard must flag Q1 first');
  document.body.dispatchEvent(new StandInEvent('keydown', { key: 'Escape' })); // disarm, back to a clean slate

  // Answer Q1 -- two left. The guard now flags Q2 (the new first outstanding
  // question), and the pill's count agrees.
  answerSingle(blocks[0], 'Yes');
  assert.equal(pill.textContent, '2 questions left');
  calls = withFetchCapture(() => sendBtn.dispatchEvent(new StandInEvent('click')));
  assert.equal(calls.length, 0);
  assert.equal(blocks[1].classList.contains('flagged'), true, 'the guard must now flag Q2');
  document.body.dispatchEvent(new StandInEvent('keydown', { key: 'Escape' }));

  // Defer Q2 -- one left (Q3). The "deferred counts as complete" rule and
  // the pill's own matching rule must
  // agree: neither the guard nor the pill count it.
  deferBlock(blocks[1]);
  assert.equal(pill.textContent, '1 question left', 'a deferred question must not count toward the pill\'s own outstanding total, exactly as it does not for the guard');
  calls = withFetchCapture(() => sendBtn.dispatchEvent(new StandInEvent('click')));
  assert.equal(calls.length, 0);
  assert.equal(blocks[2].classList.contains('flagged'), true, 'the guard must skip the deferred Q2 and flag Q3');
  document.body.dispatchEvent(new StandInEvent('keydown', { key: 'Escape' }));

  // Answer Q3 -- nothing left. The pill must read zero and hide itself, and
  // THIS is the exact moment the guard stops arming: a click on Send now
  // submits on the first press rather than arming a second time.
  answerSingle(blocks[2], 'Alpha');
  assert.equal(pill.textContent, '0 questions left', 'the pill must reach zero at the exact point nothing remains outstanding');
  assert.equal(pill.classList.contains('visible'), false, 'a count of zero must never be shown');
  calls = withFetchCapture(() => sendBtn.dispatchEvent(new StandInEvent('click')));
  assert.equal(calls.length, 1, 'the guard must no longer arm once the pill reads zero -- a click now submits on the first press, exactly the moment the count reaches zero');
});

// === the read-only-archive case (this chunk's half) ============================================
// "None of this appears in a read-only archive opened from disk."

check('the send guard never engages in a read-only (file://) archive', () => {
  const document = loadBoard(pageHtml, { protocol: 'file:' });
  const blocks = openBlocks(document);
  const sendBtn = document.getElementById('send-btn');

  const calls = withFetchCapture(() => sendBtn.dispatchEvent(new StandInEvent('click')));

  assert.equal(calls.length, 0, 'a read-only archive must never submit anything');
  assert.equal(sendBtn.textContent, 'Send 0 of 3', 'a read-only archive must never arm Send');
  assert.equal(sendBtn.classList.contains('warn'), false, 'a read-only archive must never apply the warning treatment');
  assert.equal(blocks.some(b => b.classList.contains('flagged')), false, 'a read-only archive must never ring any question');
});

// === Discuss in chat: the other way out, through the same submit ================
// Discuss returns "whatever is filled in", partial answers being the point, so a
// second, hand-copied submit path is how it would quietly come to carry less than
// Send. Two boards filled identically, one sent and one discussed: the bodies
// must differ in `action` alone.

check('Discuss posts exactly the body Send posts for the same filled-in board, queued comment included, differing only in action -- and posts nothing in a read-only archive', () => {
  const board = createBoard({
    title: 'Two ways out',
    blocks: [singleSpec(), { kind: 'html', html: '<p id="mock">the artifact</p>' }],
  });
  const htmlId = board.blocks[1].id;
  const html = renderBoardPage(board);
  function fillAndPress(buttonId, protocol = 'http:') {
    const document = loadBoard(html, { protocol });
    answerSingle(openBlocks(document)[0], 'Yes');
    document.querySelector(`.comment-btn[data-block-id="${htmlId}"]`).dispatchEvent(new StandInEvent('click'));
    const form = document.getElementById('comment-form-' + htmlId);
    if (form) {
      form.querySelector('input[type=text]').value = 'a queued remark';
      form.dispatchEvent(new StandInEvent('submit'));
    }
    return withFetchCapture(() => document.getElementById(buttonId).dispatchEvent(new StandInEvent('click')));
  }
  const sent = fillAndPress('send-btn');
  const discussed = fillAndPress('discuss-btn');
  assert.equal(sent.length, 1, 'setup failure: a complete round must send on the first press');
  assert.equal(discussed.length, 1, 'Discuss must post once');
  assert.equal(sent[0].body.action, 'send');
  assert.equal(discussed[0].body.action, 'discuss', 'the posted body must carry the action the reviewer chose');
  assert.equal(discussed[0].method, sent[0].method);
  assert.equal(discussed[0].url, sent[0].url, 'both go to the one submit route');
  const { action: sentAction, ...sentRest } = sent[0].body;
  const { action: discussedAction, ...discussedRest } = discussed[0].body;
  assert.deepEqual(discussedRest, sentRest, 'everything but the action must be identical: answers, round and queued comments');
  assert.equal(discussedRest.comments.length, 1, 'setup failure: the queued comment must ride both');

  assert.deepEqual(fillAndPress('discuss-btn', 'file:'), [], 'Discuss must post nothing in a read-only archive');
});

// === a rank question is answered by the order it shows =========================
//
// A rank list always SHOWS an order, so there is no blank state for the reviewer
// to see: what is on screen is the answer from the moment it renders, and Defer
// is the one way to leave it open. What that has to mean for this file's own
// subject -- the guard, the pill, and the body a Send posts -- is asserted here
// through the real widgets, never by calling currentAnswer directly.
//
// Ablation for every check below: gate src/ui.mjs's rank branch on an
// interaction flag again ('answered: !!touched[qid]') and an untouched list
// goes back to 'unanswered', arming the guard and counting toward the pill.

/** Fresh block literals every call -- createBoard normalizes in place (it mints
 * ids onto the blocks it is handed), so one shared literal cannot seed two boards. */
function rankSpec(labels) {
  return { kind: 'question', prompt: 'Order these', widget: 'rank', options: labels.map(label => ({ label })) };
}

function singleSpec() {
  return { kind: 'question', prompt: 'Pick one', widget: 'single', options: [{ label: 'Yes' }, { label: 'No' }] };
}

/** A rank question and a single-choice one, in that order: the rank is never
 * what the guard counts or rings, and the single-choice one is the question
 * that legitimately is. */
function loadRankAndSingle() {
  const board = createBoard({ title: 'Rank default', blocks: [rankSpec(['A', 'B', 'C']), singleSpec()] });
  return loadBoard(renderBoardPage(board));
}

check('an untouched rank list is answered by the order it shows: Send posts it as answered with the rendered order as its choice, and the guard neither counts nor rings it', () => {
  const document = loadRankAndSingle();
  const blocks = openBlocks(document);
  const sendBtn = document.getElementById('send-btn');
  const pill = document.getElementById('questions-left-pill');

  assert.equal(pill.textContent, '1 question left',
    'only the single-choice question is outstanding: the rank list already shows an order, so it is answered');

  const armed = withFetchCapture(() => sendBtn.dispatchEvent(new StandInEvent('click')));
  assert.equal(armed.length, 0, 'setup failure: the untouched single-choice question must still arm the guard');
  assert.equal(sendBtn.textContent, '1 question unanswered — send anyway?',
    'the untouched rank must not be counted among the outstanding questions');
  assert.equal(blocks[0].classList.contains('flagged'), false, 'the rank question must never be the one the guard rings');
  assert.equal(blocks[1].classList.contains('flagged'), true, 'the single-choice question must be the one flagged');

  const calls = withFetchCapture(() => sendBtn.dispatchEvent(new StandInEvent('click')));
  assert.equal(calls.length, 1, 'setup failure: the second press must submit');
  const [rank, single] = calls[0].body.answers;
  assert.equal(rank.status, 'answered', 'an untouched rank list goes out answered, never unanswered');
  assert.deepEqual(rank.choice, ['A', 'B', 'C'], 'and its choice is the exact order the reviewer was shown');
  assert.equal(single.status, 'unanswered', 'the genuinely blank question is still reported blank');
});

check('a round whose only question is a rank leaves nothing outstanding: the pill reads zero and the first press of Send submits', () => {
  const board = createBoard({ title: 'Rank only', blocks: [rankSpec(['A', 'B', 'C'])] });
  const document = loadBoard(renderBoardPage(board));
  const pill = document.getElementById('questions-left-pill');

  assert.equal(pill.textContent, '0 questions left', 'a rank question is never outstanding');
  assert.equal(pill.classList.contains('visible'), false, 'a count of zero must never be shown');

  const calls = withFetchCapture(() => document.getElementById('send-btn').dispatchEvent(new StandInEvent('click')));
  assert.equal(calls.length, 1, 'nothing is outstanding, so the first press must submit rather than arm');
  assert.deepEqual(calls[0].body.answers.map(a => a.status), ['answered']);
});

check('Defer is the one way to leave a rank open: a deferred untouched rank posts as deferred, carrying the order it showed', () => {
  const document = loadRankAndSingle();
  const blocks = openBlocks(document);
  deferBlock(blocks[0]);
  answerSingle(blocks[1], 'Yes');

  const calls = withFetchCapture(() => document.getElementById('send-btn').dispatchEvent(new StandInEvent('click')));

  assert.equal(calls.length, 1, 'a deferred rank counts as complete, so the first press submits');
  assert.equal(calls[0].body.answers[0].status, 'deferred',
    'defer must override the order-is-the-answer default -- it is the one way to leave a rank open');
  // The choice rides along: PROTOCOL.md pins that a caller reads `status` and
  // never infers from `choice`, precisely because a deferred answer may carry
  // one (src/board.mjs, normalizeStatus).
  assert.deepEqual(calls[0].body.answers[0].choice, ['A', 'B', 'C']);
});

check('the up and down buttons reorder a rank: rows, numbers and the posted order follow, the first up and last down are disabled, and focus stays on the row moved', () => {
  const document = loadRankAndSingle();
  answerSingle(openBlocks(document)[1], 'Yes');
  const list = document.querySelector('.rank-list');
  const button = (label, direction) => list.querySelectorAll('.rank-move').find(b => b.getAttribute('aria-label') === `Move ${label} ${direction}`);
  const state = () => ({
    rows: list.querySelectorAll('li').map(li => `${li.querySelector('.rank-index').textContent} ${li.getAttribute('data-choice')}`),
    disabled: list.querySelectorAll('.rank-move').filter(b => b.disabled).map(b => b.getAttribute('aria-label')),
    focused: document.activeElement.getAttribute('aria-label'),
  });
  assert.deepEqual(state(), { rows: ['1 A', '2 B', '3 C'], disabled: ['Move A up', 'Move C down'], focused: null });
  for (const b of list.querySelectorAll('.rank-move')) assert.equal(b.getAttribute('type'), 'button');

  const press = (label, direction) => button(label, direction).dispatchEvent(new StandInEvent('click'));
  press('C', 'up');
  assert.deepEqual(state(), { rows: ['1 A', '2 C', '3 B'], disabled: ['Move A up', 'Move B down'], focused: 'Move C up' });
  press('C', 'up');
  assert.deepEqual(state(), { rows: ['1 C', '2 A', '3 B'], disabled: ['Move C up', 'Move B down'], focused: 'Move C down' },
    'the pressed button is disabled at the top, so focus goes to its sibling');
  press('A', 'down');
  assert.deepEqual(state(), { rows: ['1 C', '2 B', '3 A'], disabled: ['Move C up', 'Move A down'], focused: 'Move A up' });

  const calls = withFetchCapture(() => document.getElementById('send-btn').dispatchEvent(new StandInEvent('click')));
  assert.equal(calls.length, 1, 'nothing is outstanding, so the first press must submit');
  assert.deepEqual(calls[0].body.answers[0].choice, ['C', 'B', 'A']);
});

check('a drop renumbers a rank and moves its disabled buttons as a press does', () => {
  const document = loadRankAndSingle();
  const list = document.querySelector('.rank-list');
  const rows = list.querySelectorAll('li');
  rows[0].dispatchEvent(new StandInEvent('dragstart'));
  list.insertBefore(rows[0], null);
  list.dispatchEvent(new StandInEvent('dragend'));

  assert.deepEqual(list.querySelectorAll('.rank-index').map(el => el.textContent), ['1', '2', '3']);
  assert.deepEqual(list.querySelectorAll('.rank-move').filter(b => b.disabled).map(b => b.getAttribute('aria-label')), ['Move B up', 'Move A down']);
});

check('a rank arriving in a round pushed over SSE is answered by the order it shows too', () => {
  const board = createBoard({ title: 'Rank over SSE', blocks: [singleSpec()] });
  applySubmit(board, { action: 'send', answers: [], comments: [] }, 1);
  const { document, es: captured } = loadBoardWithEventSource(renderBoardPage(board));

  const round2 = addRound(board, { blocks: [rankSpec(['D', 'E'])] });
  const pushedRankId = board.blocks[1].id;
  captured.dispatch('round', JSON.stringify({
    round: round2,
    mode: 'new-round',
    blockIds: [pushedRankId],
    html: renderRoundSection(board, round2, groupCommentsByBlock([])),
    board,
  }));

  assert.equal(document.getElementById('questions-left-pill').textContent, '0 questions left',
    'the pushed round is re-wired, so its rank list is answered by the order it shows and nothing is outstanding');

  const calls = withFetchCapture(() => document.getElementById('send-btn').dispatchEvent(new StandInEvent('click')));
  assert.equal(calls.length, 1, 'nothing outstanding: the first press must submit');
  const pushedRank = calls[0].body.answers.find(a => a.id === pushedRankId);
  assert.ok(pushedRank, 'the pushed round\'s rank question must be collected at all');
  assert.equal(pushedRank.status, 'answered',
    'a rank that arrived over a push is answered by the order it shows, exactly like one that was on the page at load');
  assert.deepEqual(pushedRank.choice, ['D', 'E']);
});

check('a rank on a round already sent is never re-collected by a later Send', () => {
  const board = createBoard({ title: 'Sent rank', blocks: [rankSpec(['A', 'B', 'C'])] });
  const sentRank = board.blocks[0].id;
  applySubmit(board, { action: 'send', answers: [{ id: sentRank, status: 'deferred', choice: null, note: '' }], comments: [] }, 1);
  addRound(board, { blocks: [singleSpec()] });
  const document = loadBoard(renderBoardPage(board));

  answerSingle(openBlocks(document)[0], 'Yes');
  const calls = withFetchCapture(() => document.getElementById('send-btn').dispatchEvent(new StandInEvent('click')));

  assert.equal(calls.length, 1, 'setup failure: the open round must submit on the first press');
  assert.equal(calls[0].body.answers.length, 1, 'only the OPEN round is collected -- the sent round\'s rank must not ride along');
  assert.equal(calls[0].body.answers.every(a => a.id !== sentRank), true,
    'a rank deferred on a sent round must never be silently rewritten to answered by a later Send');
});

// AC 4's sent-round half, here because this is the file that already drives a
// round from open to sent through the real client script. A round collapsing
// into history makes its ANSWERS immutable; it does not make its long context
// unreadable, and a settled round is precisely where someone re-reads one -- so
// the fold's control gets the same carve-out from the sent-round disable loop
// that the Pull-out has (src/ui.mjs's markRoundHistory). The
// server-side marking, and the archive half of the same rule, are pinned in
// test/check-pure.mjs and test/check-archive.mjs respectively.

check('the fold\'s Show more control stays live on a round that has just gone to history, while every other control in it is disabled', () => {
  const longProse = Array.from({ length: 20 }, (_, i) => `- a point worth reading, number ${i + 1}`).join('\n');
  const board = createBoard({
    title: 'Fold on a sent round: ready to build',
    blocks: [{ ...singleSpec(), context: [{ kind: 'markdown', text: longProse }] }],
  });
  const { document, es: captured } = loadBoardWithEventSource(renderBoardPage(board));
  const round1 = document.querySelector('.round[data-round="1"]');
  const control = round1.querySelector('.fold-toggle');
  assert.ok(control, 'setup failure: the context item must be long enough to fold');
  assert.equal(control.disabled, false, 'setup failure: it must start live on the open round');

  // Round 1 goes to history live, exactly as a push does it -- markRoundHistory
  // is the loop the carve-out lives in.
  applySubmit(board, { action: 'send', answers: [], comments: [] }, 1);
  const round2 = addRound(board, { blocks: [singleSpec()] });
  captured.dispatch('round', JSON.stringify({
    round: round2,
    mode: 'new-round',
    blockIds: [board.blocks[1].id],
    html: renderRoundSection(board, round2, groupCommentsByBlock([])),
    board,
  }));
  assert.equal(round1.classList.contains('round-history'), true, 'setup failure: round 1 must have collapsed into history');

  assert.equal(round1.querySelector('.btn-defer').disabled, true, 'the sent round\'s own controls are disabled, as always');
  assert.equal(round1.querySelector('.choice-single').disabled, true);
  assert.equal(control.disabled, false, 'but the fold control survives the pass -- the same carve-out .pull-out gets');

  const item = control.parentElement;
  assert.equal(item.classList.contains('folded'), true, 'setup failure: the item must still be folded');
  control.dispatchEvent(new StandInEvent('click'));
  assert.equal(item.classList.contains('folded'), false, 'and it still opens: a settled round is where the context gets re-read');
  assert.equal(control.textContent, 'Show less');
  assert.equal(control.getAttribute('aria-expanded'), 'true');
});

// === a sent round is never offered for sending again ============================
//
// #send-btn lives in .send-bar, OUTSIDE any round section, so markRoundHistory
// (which disables everything inside the round it collapses) never reaches it and
// no CSS hides it. With the old unconditional re-enable in .finally(), a plain
// double-click posted twice: the second landed on an already-sent round, and its
// comments were appended again with fresh numbers -- duplicate pins for one
// comment.

/** Press Send on a complete round with fetch answering `respond()`, and let the
 * submit's .then chain land. Returns what was posted. */
async function pressSendAndLand(document, respond) {
  const original = globalThis.fetch;
  const posted = [];
  globalThis.fetch = (url, opts) => { posted.push(JSON.parse(opts.body)); return respond(); };
  try {
    document.getElementById('send-btn').dispatchEvent(new StandInEvent('click'));
    await flush(1); // a macrotask drains the whole .then chain
  } finally {
    globalThis.fetch = original;
  }
  return posted;
}

await checkAsync('a Send that lands leaves the send bar disabled and its button reading that it went, and only a failed one hands it back, saying it did not and why', async () => {
  const KEPT = '. What you picked and wrote is still here.';
  for (const [outcome, respond, disabledAfter, label, statusText] of [
    ['landed', () => Promise.resolve({ ok: true, status: 200, json: async () => ({}) }), true, 'Sent', ''],
    ['refused with a 500', () => Promise.resolve({ ok: false, status: 500, json: async () => { throw new Error('no JSON'); } }), false, 'Not sent, try again', `The board refused it: the board answered 500${KEPT}`],
    ['refused with a reason', () => Promise.resolve({ ok: false, status: 400, json: async () => ({ error: 'a note is too long' }) }), false, 'Not sent, try again', `The board refused it: a note is too long${KEPT}`],
    ['lost on the wire', () => Promise.reject(new Error('network down')), false, 'Not sent, try again', `The board did not answer${KEPT}`],
  ]) {
    const document = loadBoard(renderBoardPage(createBoard({ title: 'Send once', blocks: [singleSpec()] })));
    answerSingle(openBlocks(document)[0], 'Yes');
    const posted = await pressSendAndLand(document, respond);
    assert.equal(posted.length, 1, `setup failure (${outcome}): a complete round must submit on the first press`);
    assert.equal(document.getElementById('send-btn').disabled, disabledAfter,
      disabledAfter
        ? 'a Send that landed must leave Send disabled: the round is out, and a second press would post it again'
        : `a Send ${outcome} sent nothing, so Send must come back for a retry`);
    assert.equal(document.getElementById('discuss-btn').disabled, disabledAfter, `Discuss follows Send (${outcome})`);
    assert.deepEqual([document.getElementById('send-btn').textContent, document.getElementById('send-btn').classList.contains('warn')], [label, !disabledAfter]);
    assert.equal(document.getElementById('send-status').textContent, statusText);
    if (!disabledAfter) assert.equal((await pressSendAndLand(document, respond)).length, 1, `a Send ${outcome} goes again on one press`);
  }
});

for (const [what, questions, posts, label] of [
  ['the round\'s only question sends on the first press', 1, 1, 'Sending…'],
  ['one of two questions still asks', 2, 0, '2 questions unanswered — send anyway?'],
]) {
  check(`a note written and nothing picked: ${what}`, () => {
    const document = loadBoard(renderBoardPage(createBoard({ title: 'In words', blocks: Array.from({ length: questions }, singleSpec) })));
    const note = openBlocks(document)[0].querySelector('textarea[data-note-for]');
    note.value = 'neither, wait a day';
    note.dispatchEvent(new StandInEvent('input'));
    const sendBtn = document.getElementById('send-btn');
    const calls = withFetchCapture(() => sendBtn.dispatchEvent(new StandInEvent('click')));
    assert.deepEqual([calls.length, sendBtn.textContent], [posts, label]);
    if (posts) assert.deepEqual(calls[0].body.answers.map(a => [a.status, a.choice, a.note]), [['unanswered', null, 'neither, wait a day']]);
  });
}

await checkAsync('Send names the open round in its body, and a 409 for a round already sent reads as already sent: no error, no Send offering it again, and the tab reading "submitted" once the 409 lands, never while the Send is in flight', async () => {
  const board = createBoard({ title: 'Already sent', blocks: [singleSpec()] });
  applySubmit(board, { action: 'send', answers: [], comments: [] }, 1);
  addRound(board, { blocks: [singleSpec()] });
  assert.equal(closeLapsedAwaitedRounds(board, Date.parse(board.rounds[1].awaitDeadline)), 1, 'setup: the round\'s wait lapsed, so no countdown holds its tab');
  const document = loadBoard(renderBoardPage(board));
  const tab = () => document.querySelector('span#round-meta').textContent;
  answerSingle(openBlocks(document)[0], 'Yes');
  assert.equal(tab(), 'open', 'setup: the unsent round\'s tab reads "open"');

  let land;
  const posted = await pressSendAndLand(document, () => new Promise(resolve => { land = resolve; }));
  assert.equal(posted.length, 1, 'setup failure: the open round must submit on the first press');
  assert.equal(posted[0].round, 2, 'the body must name the round it is for, or the daemon cannot refuse a stale submit');
  assert.equal(tab(), 'open', 'a Send in flight leaves the tab\'s word alone');
  land({ ok: false, status: 409, json: async () => ({}) });
  await flush(1);
  assert.equal(document.getElementById('send-btn').textContent, 'Already sent',
    'a 409 means the round already went out -- not a red error the reviewer clears by pressing Send again');
  assert.equal(document.getElementById('send-btn').disabled, true, 'and Send stays disabled, as on a Send that landed');
  assert.equal(tab(), 'submitted', 'the 409 says another tab sent the round, so this tab reads it sent with no push');
});

// === Send covers the page on screen ==============================================
// The daemon stores only the answers of the round a submit names, so the check,
// the count, the ask and the posted answers are the page on screen's alone: an
// earlier page still open keeps what was typed on it and its mark in the outline, and
// sends from its own page.

await checkAsync('Send on the newest page covers that page alone: an earlier open page\'s blank neither counts nor asks, keeps its typed note and its mark, and asks about its blank from its own page', async () => {
  const q = prompt => ({ kind: 'question', prompt, widget: 'single', options: [{ label: 'Yes' }, { label: 'No' }] });
  const board = createBoard({ title: 'Two open pages', blocks: [q('P1: ship it?'), q('P1: rename it?')] });
  const round2 = addRound(board, { title: 'Second page', blocks: [q('P2: merge it?'), q('P2: tag it?'), q('P2: announce it?')] });
  const [p1a, p1b, p2a, p2b, p2c] = board.blocks.map(b => b.id);
  const { document, es: captured } = loadBoardWithEventSource(renderBoardPage(board));
  const block = id => document.querySelector(`.question-block[data-block-id="${id}"]`);
  const page = n => document.querySelector(`.outline-nav a[data-round="${n}"]`);
  const sendBtn = document.getElementById('send-btn');
  const pill = document.getElementById('questions-left-pill');
  const press = () => withFetchCapture(() => sendBtn.dispatchEvent(new StandInEvent('click')));

  assert.equal(pill.textContent, '3 questions left', 'the pill counts the page on screen, not the earlier page\'s two');
  page(1).dispatchEvent(new StandInEvent('click'));
  assert.equal(pill.textContent, '2 questions left', 'flipped to page 1, the pill counts page 1');
  answerSingle(block(p1a), 'Yes');
  const note = block(p1a).querySelector('textarea[data-note-for]');
  note.value = 'keep this note';
  note.dispatchEvent(new StandInEvent('input'));
  assert.equal(pill.textContent, '1 question left');

  page(round2).dispatchEvent(new StandInEvent('click'));
  answerSingle(block(p2a), 'Yes');
  answerSingle(block(p2b), 'No');
  deferBlock(block(p2c));
  assert.equal(pill.textContent, '0 questions left', 'page 2 is complete; page 1\'s blank is not on screen');
  const sent = press();
  assert.equal(sent.length, 1, 'Send on a complete page posts on the first press, with no ask about another page');
  assert.equal(sendBtn.textContent, 'Sending…', 'and never relabels to the unanswered ask');
  assert.equal(block(p1b).classList.contains('flagged'), false, 'nor rings the earlier page\'s blank');
  assert.equal(sent[0].body.round, round2, 'the body names the page on screen');
  assert.deepEqual(sent[0].body.answers.map(a => [a.id, a.status, a.choice]),
    [[p2a, 'answered', 'Yes'], [p2b, 'answered', 'No'], [p2c, 'deferred', null]], 'only that page\'s answers are posted');

  applySubmit(board, { action: 'send', answers: sent[0].body.answers, comments: [] }, round2);
  captured.dispatch('submitted', JSON.stringify({ round: round2, board, html: renderRoundSection(board, round2, groupCommentsByBlock([])) }));
  await flush(1);
  const waits = n => document.querySelector(`.outline-entry[data-round="${n}"]`).classList.contains('is-waiting');
  assert.deepEqual([waits(1), waits(round2)], [true, false], 'the earlier page keeps its mark');

  page(1).dispatchEvent(new StandInEvent('click'));
  assert.equal(block(p1a).querySelector('textarea[data-note-for]').value, 'keep this note', 'the earlier page keeps its typed note');
  assert.equal(sendBtn.disabled, false, 'an earlier unsent page sends from its own page');
  assert.equal(press().length, 0, 'its own Send asks about its blank');
  assert.equal(sendBtn.textContent, '1 question unanswered — send anyway?');
  assert.equal(block(p1b).classList.contains('flagged'), true);
  const confirmed = press();
  assert.equal(confirmed.length, 1);
  assert.equal(confirmed[0].body.round, 1);
  assert.deepEqual(confirmed[0].body.answers.map(a => [a.id, a.status, a.choice, a.note]),
    [[p1a, 'answered', 'Yes', 'keep this note'], [p1b, 'unanswered', null, '']]);
});

check('a Send stopped by a comment never added to a landing\'s picture opens the closed row it is in and shows its screen, one before the change too', () => {
  for (const [screen, holds] of [[1, '.strip-shot[data-shot="2"]'], [0, '.strip-shot[data-shot="1"] .strip-before']]) {
    const landing = rowsLanding().map(({ id: _id, ...b }, i) => (i ? b : { ...b, page: 'landing' }));
    const document = loadBoard(renderBoardPage(createBoard({ title: 'Shelf: landing brief', blocks: landing })));
    answerSingle(openBlocks(document)[0], 'Merge');
    const row = document.querySelector('.strip-fold');
    const form = row.querySelector(`${holds} .comment-form`);
    form.querySelector('input[type=text]').value = 'darker';
    row.querySelectorAll('.strip-jump')[1 - screen].dispatchEvent(new StandInEvent('click', { bubbles: true }));
    const calls = withFetchCapture(() => document.getElementById('send-btn').dispatchEvent(new StandInEvent('click')));
    const shut = [];
    for (let up = form.parentElement; up; up = up.parentElement) if (up.tagName === 'DETAILS' && !up.open) shut.push(up.className);
    assert.deepEqual([calls.length, shut, row.querySelector('.strip-shot-current').getAttribute('data-shot'), form.scrollIntoViewCallCount], [0, [], String(screen + 1), 1], holds);
  }
});

check('an armed Send does not carry across a page flip: Send on the arriving page runs its own check', () => {
  const q = prompt => ({ kind: 'question', prompt, widget: 'single', options: [{ label: 'Yes' }, { label: 'No' }] });
  const board = createBoard({ title: 'Armed flip', blocks: [q('P1: ship it?')] });
  addRound(board, { blocks: [q('P2: merge it?')] });
  const document = loadBoard(renderBoardPage(board));
  const sendBtn = document.getElementById('send-btn');
  sendBtn.dispatchEvent(new StandInEvent('click'));
  assert.equal(sendBtn.textContent, '1 question unanswered — send anyway?', 'setup: page 2\'s blank arms Send');
  document.querySelector('.outline-nav a[data-round="1"]').dispatchEvent(new StandInEvent('click'));
  assert.equal(sendBtn.textContent, 'Send 0 of 1', 'leaving the page disarms');
  const calls = withFetchCapture(() => sendBtn.dispatchEvent(new StandInEvent('click')));
  assert.equal(calls.length, 0, 'page 1\'s own blank arms instead of sending');
  assert.equal(document.querySelector(`.question-block[data-block-id="${board.blocks[0].id}"]`).classList.contains('flagged'), true);
});

// A comment goes out with its own page's Send: the daemon files every comment a
// submit carries under the round it names, and the agent waiting on another round
// never hears it. A page that asks nothing has no Send of its own, so its comments
// ride the newest unsent page's.

/** Queue a whole-block comment on `blockId` through its real comment button and form. */
function queueBlockComment(document, blockId, text) {
  document.querySelector(`button.comment-btn[data-block-id="${blockId}"]`).dispatchEvent(new StandInEvent('click'));
  const form = document.getElementById('comment-form-' + blockId);
  assert.ok(form && form.classList.contains('open'), 'setup failure: the comment button did not open its form');
  form.querySelector('input[type=text]').value = text;
  form.dispatchEvent(new StandInEvent('submit'));
}

/** A page's own controls, by round, on a loaded board. */
function pageControls(document) {
  return {
    flip: n => document.querySelector(`.outline-nav a[data-round="${n}"]`).dispatchEvent(new StandInEvent('click')),
    block: id => document.querySelector(`.question-block[data-block-id="${id}"]`),
    press: () => withFetchCapture(() => document.getElementById('send-btn').dispatchEvent(new StandInEvent('click'))),
    queued: () => document.querySelectorAll('.comment-item.comment-pending').length,
  };
}

const mockSpec = text => ({ kind: 'html', html: `<div class="mock">${text}</div>` });

await checkAsync('Send on an older unsent page posts none of the newest page\'s comments: the comment stays queued and goes out with the newest page\'s Send', async () => {
  const board = createBoard({ title: 'Comments by page', blocks: [singleSpec()], wait: true });
  board.rounds[0].awaitDeadline = new Date(Date.now() - 60_000).toISOString(); // round 1 has lapsed, unsent
  const round2 = addRound(board, { blocks: [singleSpec(), mockSpec('page 2')], wait: true });
  const [p1, p2, mock2] = board.blocks.map(b => b.id);
  const { document, es } = loadBoardWithEventSource(renderBoardPage(board));
  const { flip, block, press, queued } = pageControls(document);

  queueBlockComment(document, mock2, 'on the page 2 mock');
  flip(1);
  answerSingle(block(p1), 'Yes');
  const fromPage1 = press();
  await flush(1);
  assert.equal(fromPage1.length, 1, 'setup failure: page 1 is complete, so Send posts on the first press');
  assert.equal(fromPage1[0].body.round, 1);
  assert.deepEqual(fromPage1[0].body.comments, [], 'page 1\'s Send carries no comment on page 2\'s blocks');
  assert.equal(queued(), 1, 'page 2\'s comment stays queued');

  applySubmit(board, { action: 'send', answers: fromPage1[0].body.answers, comments: [] }, 1);
  es.dispatch('submitted', JSON.stringify({ round: 1, board, html: renderRoundSection(board, 1, groupCommentsByBlock([])) }));
  await flush(1);
  flip(round2);
  answerSingle(block(p2), 'Yes');
  const fromPage2 = press();
  assert.equal(fromPage2.length, 1, 'setup failure: page 2 is complete, so Send posts on the first press');
  assert.equal(fromPage2[0].body.round, round2);
  assert.deepEqual(fromPage2[0].body.comments.map(c => [c.blockId, c.text]), [[mock2, 'on the page 2 mock']],
    'page 2\'s Send carries its own comment');
});

await checkAsync('a comment on a page that asks nothing rides the newest unsent page\'s Send, never an older page\'s', async () => {
  const board = createBoard({ title: 'Display page comments', blocks: [singleSpec()] });
  addRound(board, { blocks: [mockSpec('display'), { kind: 'markdown', text: 'nothing asked here' }] });
  const round3 = addRound(board, { blocks: [singleSpec(), mockSpec('page 3')], wait: true });
  const [p1, displayMock, , p3, mock3] = board.blocks.map(b => b.id);
  const { document, es } = loadBoardWithEventSource(renderBoardPage(board));
  const { flip, block, press, queued } = pageControls(document);

  queueBlockComment(document, mock3, 'on the page 3 mock');
  flip(2);
  queueBlockComment(document, displayMock, 'on the display page');
  flip(1);
  answerSingle(block(p1), 'Yes');
  const fromPage1 = press();
  await flush(1);
  assert.deepEqual(fromPage1[0].body.comments, [], 'an older page\'s Send carries neither the display page\'s comment nor the newest page\'s');
  assert.equal(queued(), 2);

  applySubmit(board, { action: 'send', answers: fromPage1[0].body.answers, comments: [] }, 1);
  es.dispatch('submitted', JSON.stringify({ round: 1, board, html: renderRoundSection(board, 1, groupCommentsByBlock([])) }));
  await flush(1);
  flip(round3);
  answerSingle(block(p3), 'Yes');
  const fromPage3 = press();
  await flush(1);
  assert.deepEqual(fromPage3[0].body.comments.map(c => [c.blockId, c.text]).sort(),
    [[displayMock, 'on the display page'], [mock3, 'on the page 3 mock']].sort(),
    'the newest page\'s Send carries its own comment and the display page\'s');
  assert.equal(queued(), 0, 'and both leave the queue once it lands');
});

check('Send and Discuss are off on an older page that asks nothing, and on for the newest page whatever it asks and an older one still asking, the tab of an unsent page with no wait on it reading "open" exactly where they are on', () => {
  const display = () => [{ kind: 'markdown', text: 'read this' }, { kind: 'code', text: 'const a = 1;', lang: 'js' }];
  const board = createBoard({ title: 'Display then ask', blocks: display() });
  addRound(board, { blocks: [singleSpec()], wait: true });
  const document = loadBoard(renderBoardPage(board));
  const { flip } = pageControls(document);
  const bar = doc => [doc.getElementById('send-btn').disabled, doc.getElementById('discuss-btn').disabled];
  const tab = doc => doc.querySelector('span#round-meta').textContent;

  assert.deepEqual(bar(document), [false, false], 'setup: the newest page asks, so its bar is live');
  flip(1);
  assert.deepEqual(bar(document), [true, true], 'no agent waits on the older display page, so neither Send nor Discuss is offered there');
  assert.equal(tab(document), 'read-only', 'and its tab says nothing can be sent from it');
  flip(2);
  assert.deepEqual(bar(document), [false, false], 'flipping back hands the bar back');

  const onlyDisplay = loadBoard(renderBoardPage(createBoard({ title: 'Display only', blocks: display() })));
  assert.equal(onlyDisplay.getElementById('send-btn').disabled, false, 'the newest unsent page keeps its Send even when it asks nothing');
  assert.equal(tab(onlyDisplay), 'open');

  const asked = createBoard({ title: 'Ask then display', blocks: [singleSpec()] });
  addRound(asked, { blocks: display() });
  assert.equal(closeLapsedAwaitedRounds(asked, Date.parse(asked.rounds[0].awaitDeadline)), 1, 'setup: the asking page\'s wait lapsed, so no countdown holds its tab');
  const stillAsking = loadBoard(renderBoardPage(asked));
  pageControls(stillAsking).flip(1);
  assert.deepEqual(bar(stillAsking), [false, false], 'an older unsent page that still asks keeps its bar');
  assert.equal(tab(stillAsking), 'open', 'and its tab reads "open" with it');
});

check('the send bar\'s countdown shows on the newest unsent page alone', () => {
  const board = createBoard({ title: 'Countdown by page', blocks: [singleSpec()] });
  addRound(board, { blocks: [singleSpec()], wait: true });
  const document = loadBoard(renderBoardPage(board));
  const countdown = document.querySelector('span#round-countdown');
  assert.match(countdown.textContent, /^\d+m left$/, 'setup: the newest page is awaited, so its wait counts down');
  pageControls(document).flip(1);
  assert.equal(countdown.textContent, '', 'an older page shows no countdown: its Send answers no agent\'s wait');
  assert.equal(countdown.classList.contains('visible'), false);
});

await checkAsync('a Send that fails while a sent page is on screen leaves Send off there, and the page it was for gets it back, saying it did not go', async () => {
  const board = createBoard({ title: 'Fail on a sent page', blocks: [singleSpec()] });
  applySubmit(board, { action: 'send', answers: [], comments: [] }, 1);
  addRound(board, { blocks: [singleSpec()] });
  const document = loadBoard(renderBoardPage(board));
  const { flip } = pageControls(document);
  const sendBtn = document.getElementById('send-btn');
  answerSingle(openBlocks(document)[0], 'Yes');

  const original = globalThis.fetch;
  let fail;
  globalThis.fetch = () => new Promise((_, reject) => { fail = reject; });
  try {
    sendBtn.dispatchEvent(new StandInEvent('click'));
  } finally {
    globalThis.fetch = original;
  }
  assert.ok(fail, 'setup failure: the complete page must submit on the first press');
  flip(1);
  fail(new Error('network down'));
  await flush(1);
  assert.equal(sendBtn.disabled, true, 'the sent page on screen is never offered for sending');
  assert.equal(document.getElementById('discuss-btn').disabled, true);
  flip(2);
  assert.deepEqual([sendBtn.textContent, sendBtn.disabled], ['Not sent, try again', false], 'the page the failed Send was for gets Send back for a retry');
});

// === what a re-render must keep ================================================

check('a Defer survives an amend that re-renders its question unchanged: the fresh button shows it, matching what Send posts', () => {
  const q = prompt => ({ kind: 'question', prompt, widget: 'single', options: [{ label: 'Yes' }, { label: 'No' }] });
  const board = createBoard({ title: 'Defer across an amend', blocks: [q('Q1: ship it?'), q('Q2: rename it?')] });
  const [q1, q2] = board.blocks.map(b => b.id);
  const { document, es: captured } = loadBoardWithEventSource(renderBoardPage(board));
  const block = id => document.querySelector(`.question-block[data-block-id="${id}"]`);
  const before = block(q1).querySelector('.btn-defer');
  deferBlock(block(q1));
  assert.equal(before.classList.contains('active'), true, 'setup failure: the Defer press must show on the button');

  // The agent re-posts the round with Q1 as it was and Q2 reworded: both are
  // re-rendered, but only Q2 changed, so only Q2's field state is cleared.
  amendRound(board, { blocks: [{ id: q1, ...q('Q1: ship it?') }, { id: q2, ...q('Q2: rename it to what?') }] });
  captured.dispatch('round', JSON.stringify(buildRoundPushPayload(board, 1, 'amend', [q1, q2])));
  const after = block(q1).querySelector('.btn-defer');
  assert.notEqual(after, before, 'setup failure: the amend must have re-rendered Q1');
  assert.equal(after.classList.contains('active'), true,
    'the re-rendered Defer button must show the Defer the tab still holds, or the reviewer sees an open question Send reports deferred');

  answerSingle(block(q2), 'Yes');
  const calls = withFetchCapture(() => document.getElementById('send-btn').dispatchEvent(new StandInEvent('click')));
  assert.equal(calls.length, 1, 'setup failure: Q1 deferred and Q2 answered, so the first press must submit');
  assert.equal(calls[0].body.answers.find(a => a.id === q1).status, 'deferred', 'and Send posts it deferred, as the button says');
});

check('a fold that settles once a pushed round is attached is dropped then, while one that still overflows stays folded', () => {
  // The push wires its fragment DETACHED, where the safety valve measures 0/0 and
  // keeps the server's marking (QUIRKS.md: "`scrollHeight` and `clientHeight`
  // model exactly one fact"), so only the re-measure after attaching can drop a
  // fold that turns out to fit. The heights are declared on the pushed markup,
  // read only once it is in the document.
  const longProse = n => Array.from({ length: 20 }, (_, i) => `- point ${n}.${i + 1}`).join('\n');
  const board = createBoard({ title: 'Fold valve on a push', blocks: [singleSpec()] });
  const { document, es: captured } = loadBoardWithEventSource(renderBoardPage(board));
  applySubmit(board, { action: 'send', answers: [], comments: [] }, 1);
  const round2 = addRound(board, { blocks: [{ kind: 'markdown', text: longProse(1) }, { kind: 'markdown', text: longProse(2) }] });
  const [fits, overflows] = [board.blocks[1].id, board.blocks[2].id];
  const declare = (html, id, client, scroll) => html.replace(`id="fold-${id}"`,
    `id="fold-${id}" data-standin-client-height="${client}" data-standin-scroll-height="${scroll}"`);
  let html = renderRoundSection(board, round2, groupCommentsByBlock([]));
  html = declare(declare(html, fits, 300, 300), overflows, 300, 900);
  assert.ok(html.includes('data-standin-scroll-height="900"') && html.includes('data-standin-scroll-height="300"'),
    'setup failure: both pushed blocks must fold');
  captured.dispatch('round', JSON.stringify({ round: round2, mode: 'new-round', blockIds: board.blocks.slice(1).map(b => b.id), html, board }));

  const item = id => document.querySelector(`.block[data-block-id="${id}"]`);
  assert.equal(item(fits).classList.contains('folded'), false, 'a fold whose body fits once attached must be dropped by the push path');
  assert.equal(item(fits).querySelector('.fold-toggle'), null, 'taking its Show more control with it');
  assert.equal(item(overflows).classList.contains('folded'), true, 'a body that still overflows keeps its fold');
  assert.ok(item(overflows).querySelector('.fold-toggle'), 'and its control');
});

// A question's chip, at the right edge of its card head, says where its answer
// stands as the reviewer works, by the same rule Send reads: answered, deferred,
// or nothing yet.
check('each open question\'s chip follows its answer live: Answered on a pick, Deferred on Defer, back to nothing when the defer is undone', () => {
  const document = loadBoard(pageHtml);
  const blocks = openBlocks(document);
  const chip = b => {
    const el = b.querySelectorAll('.answer-status')[0];
    return [el.getAttribute('data-status'), el.textContent];
  };
  assert.deepEqual(blocks.map(chip), [['unanswered', ''], ['unanswered', ''], ['unanswered', '']], 'nothing answered yet');
  answerSingle(blocks[0], 'Yes');
  deferBlock(blocks[2]);
  assert.deepEqual(blocks.map(chip), [['answered', 'Answered'], ['unanswered', ''], ['deferred', 'Deferred']]);
  deferBlock(blocks[2]);
  assert.deepEqual(chip(blocks[2]), ['unanswered', ''], 'undoing the defer clears the chip');
});

// === A comment box holding what was never added ===================================
// Send rebuilds the round it sends, so a comment box on that round holding typed text
// or a pasted image nobody pressed Add on would be emptied: Send asks first, naming
// what would be lost, as it does for an unanswered question.

globalThis.FileReader ??= class {
  readAsDataURL(file) {
    file.arrayBuffer().then(b => { this.result = `data:${file.type};base64,${Buffer.from(b).toString('base64')}`; this.onload(); },
      err => { this.error = err; this.onerror(); });
  }
};
const PNG = Buffer.from('89504e470d0a1a0a0000000d4948445200000001000000010806000000', 'hex');

async function pasteImage(input) {
  input.dispatchEvent(new StandInEvent('paste', { clipboardData: { files: [new File([PNG], 'clip', { type: 'image/png' })] } }));
  await flush();
}

/** A question and a mock, the round's question answered and the mock's comment box open. */
function loadAnsweredWithOpenBox(blocks = [singleSpec(), mockSpec('<button>Buy</button>')]) {
  const board = createBoard({ title: 'Draft on Send', blocks });
  const document = loadBoard(renderBoardPage(board));
  const mockId = board.blocks.find(b => b.kind === 'html').id;
  document.querySelector(`button.comment-btn[data-block-id="${mockId}"]`).dispatchEvent(new StandInEvent('click'));
  const form = document.getElementById('comment-form-' + mockId);
  assert.ok(form && form.classList.contains('open'), 'setup failure: the comment button did not open its form');
  return { board, document, form, input: form.querySelector('input[type=text]') };
}

const SEND_GESTURES = [
  ['a click', btn => btn.dispatchEvent(new StandInEvent('click'))],
  ['Cmd+Enter', btn => btn.dispatchEvent(new StandInEvent('keydown', { key: 'Enter', metaKey: true }))],
];

for (const [what, fill, label] of [
  ['typed text', async input => { input.value = 'typed, never added'; }, '1 comment not added — send anyway?'],
  ['a pasted image', pasteImage, '1 image not added — send anyway?'],
]) {
  for (const [gesture, press] of SEND_GESTURES) {
    await checkAsync(`Send by ${gesture} with the round's comment box holding ${what} never added asks first, naming it, and posts nothing; the next press sends without it`, async () => {
      const { document, form, input } = loadAnsweredWithOpenBox();
      answerSingle(openBlocks(document)[0], 'Yes');
      await fill(input);
      const sendBtn = document.getElementById('send-btn');

      const first = withFetchCapture(() => press(sendBtn));
      assert.equal(first.length, 0, 'a Send that would empty the comment box must ask first');
      assert.equal(sendBtn.textContent, label);
      assert.equal(sendBtn.classList.contains('warn'), true);
      assert.equal(document.getElementById('send-status').textContent, 'jumped to the comment not added');
      assert.equal(form.scrollIntoViewCallCount, 1, 'the comment box must be brought on screen');
      assert.equal(input.value, what === 'typed text' ? 'typed, never added' : '', 'asking keeps the typed text');
      assert.equal(form.querySelectorAll('.thumb-row img').length, what === 'a pasted image' ? 1 : 0, 'asking keeps the pasted image');

      const second = withFetchCapture(() => press(sendBtn));
      assert.equal(second.length, 1, 'the second press is the confirmation and sends');
      assert.deepEqual(second[0].body.comments, [], 'what was never added is not posted');
      assert.equal(sendBtn.classList.contains('warn'), false, 'the confirming press clears the warning');
      assert.deepEqual([sendBtn.textContent, document.getElementById('send-status').textContent], ['Sending…', ''], 'and the guard\'s status line');
    });
  }
}

await checkAsync('Escape disarms a Send armed by a comment box alone: the label, the warning and the status clear, and nothing posts', async () => {
  const { document, input } = loadAnsweredWithOpenBox();
  answerSingle(openBlocks(document)[0], 'Yes');
  input.value = 'typed, never added';
  const sendBtn = document.getElementById('send-btn');
  assert.equal(withFetchCapture(() => sendBtn.dispatchEvent(new StandInEvent('click'))).length, 0);

  const calls = withFetchCapture(() => document.dispatchEvent(new StandInEvent('keydown', { key: 'Escape' })));

  assert.equal(calls.length, 0);
  assert.deepEqual([sendBtn.textContent, sendBtn.classList.contains('warn'), document.getElementById('send-status').textContent], ['Send 1 of 1', false, '']);
  assert.equal(input.value, 'typed, never added', 'Escape keeps the typed text');
});

await checkAsync('Send with a question unanswered and a comment box holding text and an image names all three, and rings the question', async () => {
  const { document, input } = loadAnsweredWithOpenBox();
  input.value = 'typed, never added';
  await pasteImage(input);
  const sendBtn = document.getElementById('send-btn');

  const calls = withFetchCapture(() => sendBtn.dispatchEvent(new StandInEvent('click')));

  assert.equal(calls.length, 0);
  assert.equal(sendBtn.textContent, '1 question unanswered, 1 comment and 1 image not added — send anyway?');
  assert.equal(openBlocks(document)[0].classList.contains('flagged'), true);
  assert.equal(document.getElementById('send-status').textContent, 'jumped to the first unanswered');
  document.dispatchEvent(new StandInEvent('keydown', { key: 'Escape' }));
  assert.equal(sendBtn.textContent, 'Send 0 of 1');
  assert.equal(sendBtn.classList.contains('warn'), false);
});

await checkAsync('Send while a comment box\'s pasted image is still being read, with no Add, asks first, naming the image, and posts nothing; the image lands in the box', async () => {
  const { document, form, input } = loadAnsweredWithOpenBox();
  answerSingle(openBlocks(document)[0], 'Yes');
  input.dispatchEvent(new StandInEvent('paste', { clipboardData: { files: [new File([PNG], 'clip', { type: 'image/png' })] } }));
  const sendBtn = document.getElementById('send-btn');

  const calls = withFetchCapture(() => sendBtn.dispatchEvent(new StandInEvent('click')));
  await flush();

  assert.equal(calls.length, 0, 'an image still being read would be lost with its box, so Send asks');
  assert.equal(sendBtn.textContent, '1 image still loading — send anyway?');
  assert.equal(document.getElementById('send-status').textContent, 'jumped to the comment not added');
  assert.equal(form.querySelectorAll('.thumb-row img').length, 1, 'the image lands in the box it was pasted on');
});

await checkAsync('Send while two pasted images are read, one unreadable, names them as loading, not as images that will land; once read it names the one that did', async () => {
  const { document, form, input } = loadAnsweredWithOpenBox();
  answerSingle(openBlocks(document)[0], 'Yes');
  const unreadable = { name: 'broken.png', type: 'image/png', size: PNG.length, arrayBuffer: () => Promise.reject(new Error('unreadable')) };
  input.dispatchEvent(new StandInEvent('paste', { clipboardData: { files: [new File([PNG], 'clip', { type: 'image/png' }), unreadable] } }));
  const sendBtn = document.getElementById('send-btn');

  assert.equal(withFetchCapture(() => sendBtn.dispatchEvent(new StandInEvent('click'))).length, 0);
  assert.equal(sendBtn.textContent, '2 images still loading — send anyway?');
  document.dispatchEvent(new StandInEvent('keydown', { key: 'Escape' }));
  await flush();

  assert.equal(form.querySelectorAll('.thumb-row img').length, 1, 'setup failure: the readable image lands, the other is refused');
  assert.equal(withFetchCapture(() => sendBtn.dispatchEvent(new StandInEvent('click'))).length, 0);
  assert.equal(sendBtn.textContent, '1 image not added — send anyway?');
});

await checkAsync('Add pressed while its pasted image is read, then Send before the read lands, asks nothing for that box: the press was its Add', async () => {
  const { document, form, input } = loadAnsweredWithOpenBox();
  answerSingle(openBlocks(document)[0], 'Yes');
  input.value = 'with a picture';
  input.dispatchEvent(new StandInEvent('paste', { clipboardData: { files: [new File([PNG], 'clip', { type: 'image/png' })] } }));
  form.dispatchEvent(new StandInEvent('submit'));
  const sendBtn = document.getElementById('send-btn');

  const original = globalThis.fetch;
  const bodies = [];
  globalThis.fetch = (url, opts) => {
    if (String(url).endsWith('/submit')) bodies.push(JSON.parse(opts.body));
    return Promise.resolve({ ok: true, status: 200, json: async () => ({}) });
  };
  try {
    sendBtn.dispatchEvent(new StandInEvent('click'));
    assert.equal(sendBtn.classList.contains('warn'), false, 'a box whose Add is held for its read holds nothing unadded');
    await flush();
  } finally {
    globalThis.fetch = original;
  }

  assert.equal(bodies.length, 1, 'Send waits for the read, then sends');
  assert.deepEqual(bodies[0].comments.map(c => [c.text, (c.images || []).length]), [['with a picture', 1]]);
});

await checkAsync('a comment box holding text on another open round does not hold up this round\'s Send: Send rebuilds only the round it sends', async () => {
  const board = createBoard({ title: 'Draft on another round', blocks: [singleSpec(), mockSpec('<button>Buy</button>')] });
  const round2 = addRound(board, { title: 'Second page', blocks: [singleSpec()] });
  const mockId = board.blocks.find(b => b.kind === 'html').id;
  const q2 = board.blocks.find(b => b.round === round2).id;
  const document = loadBoard(renderBoardPage(board));
  const { flip, block, press } = pageControls(document);
  flip(1);
  document.querySelector(`button.comment-btn[data-block-id="${mockId}"]`).dispatchEvent(new StandInEvent('click'));
  document.getElementById('comment-form-' + mockId).querySelector('input[type=text]').value = 'typed on round 1';
  flip(round2);
  answerSingle(block(q2), 'Yes');

  const calls = press();

  assert.equal(calls.length, 1, 'round 2\'s Send leaves round 1\'s box alone, so it has nothing to ask');
  assert.equal(calls[0].body.round, round2);
});

await checkAsync('a queued comment reopened for an edit holds nothing unadded until its text changes: Send sends it as queued, and asks once it is edited', async () => {
  // A diagram node is where a second click reopens a queued comment; a stage's never does.
  const { svgId } = JSON.parse(readFileSync(new URL('./fixtures/mermaid-real-ids.json', import.meta.url), 'utf8'));
  const nodeId = `${svgId}-flowchart-A-12`;
  const mermaid = {
    initialize() {},
    async run(opts) {
      (opts.nodes || []).forEach(n => { n.innerHTML = `<svg id="${svgId}"><g class="node" id="${nodeId}"><rect></rect><text class="nodeLabel">Buy</text></g></svg>`; });
    },
  };
  for (const [edit, asks] of [[null, false], ['', false], ['edited, not re-added', true]]) {
    const board = createBoard({ title: 'Edit on Send', blocks: [singleSpec(), { kind: 'mermaid', text: 'flowchart LR\n  A[Buy]' }] });
    const diagramId = board.blocks.find(b => b.kind === 'mermaid').id;
    const document = loadBoard(renderBoardPage(board), { mermaid });
    await flush(1);
    answerSingle(openBlocks(document)[0], 'Yes');
    enableCommentMode(document);
    const node = () => document.querySelector(`[id="${nodeId}"]`);
    const form = document.getElementById('comment-form-' + diagramId);
    node().dispatchEvent(new StandInEvent('click'));
    form.querySelector('input[type=text]').value = 'on the buy button';
    form.dispatchEvent(new StandInEvent('submit'));
    node().dispatchEvent(new StandInEvent('click'));
    assert.ok(form.getAttribute('data-editing-id'), 'setup failure: a second click on the anchor must reopen its queued comment');
    assert.equal(form.querySelector('input[type=text]').value, 'on the buy button', 'setup failure: the reopened form shows the queued text');
    if (edit !== null) form.querySelector('input[type=text]').value = edit;
    const sendBtn = document.getElementById('send-btn');

    const calls = withFetchCapture(() => sendBtn.dispatchEvent(new StandInEvent('click')));

    if (asks) {
      assert.equal(calls.length, 0, 'an edit never added would be lost, so Send asks');
      assert.equal(sendBtn.textContent, '1 comment not added — send anyway?');
    } else {
      assert.equal(calls.length, 1, 'an unchanged or emptied reopened comment loses nothing, so Send sends it as queued at once');
      assert.deepEqual(calls[0].body.comments.map(c => c.text), ['on the buy button']);
    }
  }
});

// === Every way out of a round asks =================================================
// Discuss and a page round's own Send and Discuss rebuild the round they submit as
// Send does, so each asks before emptying a comment box, armed on its own: the
// button pressed is the one relabelled, and a second press of that button goes.

/** A page round whose comment box sits open beside its Send and Discuss. */
function loadPageWithBox() {
  const board = createBoard({ title: 'Page', blocks: [mockSpec('<button>Buy</button>')], wait: true });
  const document = loadBoard(renderBoardPage(board));
  const input = document.getElementById('comment-form-' + board.blocks[0].id).querySelector('input[type=text]');
  const status = () => (document.querySelector('.page-send-bar .send-status') || { textContent: '' }).textContent;
  return { document, input, status };
}

const WAYS_OUT = [
  ['Discuss', 'discuss', 'Handing over…', () => {
    const { document, input } = loadAnsweredWithOpenBox();
    return { document, input, btn: document.getElementById('discuss-btn'), status: () => document.getElementById('send-status').textContent };
  }],
  ['a page round\'s Send', 'send', 'Nothing to add', () => {
    const page = loadPageWithBox();
    return { ...page, btn: page.document.querySelector('.page-send-btn') };
  }],
  ['a page round\'s Discuss', 'discuss', 'Discuss in chat', () => {
    const page = loadPageWithBox();
    return { ...page, btn: page.document.querySelector('.page-discuss-btn') };
  }],
];

await checkAsync('a page round\'s Send says beside its button that it is on its way, then why it did not go, and takes the next press', async () => {
  const { document, status } = loadPageWithBox();
  const btn = document.querySelector('.page-send-btn');
  const original = globalThis.fetch;
  let posts = 0;
  let fail;
  globalThis.fetch = () => { posts++; return new Promise((_, reject) => { fail = reject; }); };
  try {
    btn.dispatchEvent(new StandInEvent('click'));
    assert.deepEqual([status(), btn.disabled], ['Sending…', true]);
    fail(new Error('network down'));
    await flush(1);
    assert.deepEqual([status(), btn.disabled], ['Not sent, try again. The board did not answer. What you picked and wrote is still here.', false]);
    btn.dispatchEvent(new StandInEvent('click'));
    assert.equal(posts, 2);
  } finally {
    globalThis.fetch = original;
  }
});

for (const [way, action, going, load] of WAYS_OUT) {
  const anyway = action === 'discuss' ? ' — discuss anyway?' : ' — send anyway?';
  for (const [what, fill, label] of [
    ['typed text', async input => { input.value = 'typed, never added'; }, '1 comment not added' + anyway],
    ['a pasted image', pasteImage, '1 image not added' + anyway],
  ]) {
    await checkAsync(`${way} with the round's comment box holding ${what} never added asks first on that button alone, naming it and the way out, and posts nothing; its next press goes without it`, async () => {
      const { document, input, btn, status } = load();
      await fill(input);

      const first = withFetchCapture(() => btn.dispatchEvent(new StandInEvent('click')));
      assert.equal(first.length, 0, 'a way out that would empty the comment box must ask first');
      assert.deepEqual([btn.textContent, btn.classList.contains('warn'), status()], [label, true, 'jumped to the comment not added']);
      assert.equal(document.getElementById('send-btn').classList.contains('warn') && document.getElementById('send-btn') !== btn, false, 'the main Send is not the button asking');

      const second = withFetchCapture(() => btn.dispatchEvent(new StandInEvent('click')));
      assert.equal(second.length, 1, 'the second press of the same button is the confirmation and goes');
      assert.deepEqual([second[0].body.action, second[0].body.comments], [action, []], 'what was never added is not posted');
      assert.deepEqual([btn.textContent, btn.classList.contains('warn')], [going, false]);
    });
  }
}

await checkAsync('Escape disarms a page round\'s Send armed by its comment box: its label, the warning and the status clear, and nothing posts', async () => {
  const { document, input, status } = loadPageWithBox();
  input.value = 'typed, never added';
  const btn = document.querySelector('.page-send-btn');
  assert.equal(withFetchCapture(() => btn.dispatchEvent(new StandInEvent('click'))).length, 0);

  const calls = withFetchCapture(() => document.dispatchEvent(new StandInEvent('keydown', { key: 'Escape' })));

  assert.equal(calls.length, 0);
  assert.deepEqual([btn.textContent, btn.classList.contains('warn'), status()], ['Nothing to add', false, '']);
  assert.equal(input.value, 'typed, never added', 'Escape keeps the typed text');
});

await checkAsync('a press of another way out while one is armed is no confirmation: Send asks for itself after Discuss asked, and Discuss gets its label back', async () => {
  const { document, input } = loadAnsweredWithOpenBox();
  answerSingle(openBlocks(document)[0], 'Yes');
  input.value = 'typed, never added';
  const discussBtn = document.getElementById('discuss-btn');
  const sendBtn = document.getElementById('send-btn');
  assert.equal(withFetchCapture(() => discussBtn.dispatchEvent(new StandInEvent('click'))).length, 0);

  const calls = withFetchCapture(() => sendBtn.dispatchEvent(new StandInEvent('click')));

  assert.equal(calls.length, 0, 'Send was never asked, so its first press asks');
  assert.deepEqual([sendBtn.textContent, discussBtn.textContent, discussBtn.classList.contains('warn')], ['1 comment not added — send anyway?', 'Discuss in chat', false]);
});

finish('send-guard');
