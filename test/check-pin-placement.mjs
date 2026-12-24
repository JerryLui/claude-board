// "every pin lands where it is named" -- re-earned. Fixes findings C4 and U6; U3 is covered in
// test/check-anchor-push.mjs (it is specifically about SSE-pushed content).
//
// C4: three sections invited the click-to-anchor gesture but had no pin-layer to
// draw into -- a compare block's own `.compare-side`/`.compare-grid` chrome, a
// markdown block's `.resolve-error` branch, and a mermaid block's `.resolve-error`
// branch. Two of the three are retired rather than fixed now: ADR.md entry 28 took
// the affordance off the compare wrapper, and entry 28 took it off `markdown`
// entirely (test/check-comment-mode.mjs drives the compare wrapper's inert
// chrome; test/check-pure.mjs pins that it renders no pin-layer of its own). What
// survives is the mermaid case
// (a mermaid section's ONLY pin-layer used to be the stage-scoped one
// nested inside `.stage-wrap`, entirely absent when the block errored). A `dom`
// anchor rooted at any of these still resolved server-side (resolveDomAnchorInSection
// walks the whole section), so the comment recorded as `resolved: true` with no
// pin anywhere on the page. The real layout model (test/dom-stand-in.mjs) is what makes "the pin lands where it
// is named" independently checkable here, not just "a pin exists somewhere": every
// check below recomputes the expected position the exact way src/ui.mjs's
// renderDomPins does (`elBox.left - stageBox.left`, `elBox.top - stageBox.top`), beside
// its first line (numberOn), and compares it against what was actually drawn.
//
// U6: a per-layer counter used to live for the page's whole lifetime while its
// layer was emptied of the pins it was counting, so a lost pin's fallback position drifted further from the layer's top-left on every
// re-render -- walking off the section after enough pushes/resizes/queued
// comments. Checked here by forcing several independent re-renders of the SAME
// layer (via several unrelated comment submissions elsewhere on the page, each of
// which -- src/ui.mjs's comment-form submit handler -- calls refreshPins(document),
// which re-renders every page-scoped pin layer, this one included) and asserting
// the lost pin's fallback position is IDENTICAL every time, not walking outward.

import assert from 'node:assert/strict';
import { createBoard, addRound, applySubmit } from '../src/board.mjs';
import { standPins } from '../src/pins.mjs';
import { renderBoardPage } from '../src/render.mjs';
import { StandInEvent, openWholeComment } from './dom-stand-in.mjs';
import { check, finish, numberOn, pageHarness } from './support.mjs';

const { loadBoard, enableCommentMode, directChildPinLayer } = await pageHarness();

function clickAndSubmit(document, el, blockId, text) {
  el.dispatchEvent(new StandInEvent('click'));
  const form = document.getElementById('comment-form-' + blockId);
  assert.ok(form && form.classList.contains('open'), `setup failure: clicking the target element did not open block ${blockId}'s comment form`);
  const input = form.querySelector('input[type=text]');
  input.value = text;
  form.dispatchEvent(new StandInEvent('submit'));
  return form;
}

// ADR.md entry 28 draws the comment rule on KIND and never on position, so the
// compare case re-points at the wrapper's nested content, now a rendered block: a
// `mermaid` diagram inside a compare side is exactly as commentable as one at the
// top level.
// Its errored branch is used because that is the one part of a
// mermaid section the generic page-scoped gesture can reach -- `pre.mermaid` and
// `.stage-wrap` are chrome, and a node click is the diagram's own gesture,
// covered end to end in test/check-mermaid-anchor.mjs.
check('C4, re-pointed: a mermaid block NESTED inside a compare side is genuinely anchorable in ITS OWN pin-layer -- the comment rule is drawn on kind, not on where the block sits', () => {
  const board = createBoard({
    title: 'ADR entry 28 -- a compare side\'s nested diagram stays commentable',
    blocks: [{
      kind: 'compare',
      left: { label: 'Before', block: { kind: 'mermaid', text: '' } },
      right: { label: 'After', block: { kind: 'markdown', text: 'new copy' } },
    }],
  });
  // A failed reference as an ALREADY-STORED board carries it: the post that named
  // one is refused whole now (ADR.md entry 112), so this shape only ever comes off
  // disk. Minted by value so the nested block still gets a real id; `text: ''`
  // already carries the sha a failed resolve produced.
  Object.assign(board.blocks[0].left.block, {
    source: { path: 'no-such-diagram-28.mmd' },
    error: 'cannot read no-such-diagram-28.mmd: no such file',
  });
  const document = loadBoard(renderBoardPage(board));
  enableCommentMode(document);

  const compareSection = document.querySelector('.compare-block');
  assert.ok(compareSection, 'setup failure: no .compare-block section rendered');
  const nestedSection = compareSection.querySelector('.mermaid-block');
  assert.ok(nestedSection, 'setup failure: no nested .mermaid-block rendered inside the compare side');
  const nestedBlockId = nestedSection.getAttribute('data-block-id');
  assert.notEqual(nestedBlockId, board.blocks[0].id, 'setup failure: the nested block must carry its OWN id, not the compare wrapper\'s');

  // The markdown side, by contrast, carries no affordance at all -- same rule,
  // same position, opposite answer.
  const nestedMd = compareSection.querySelector('.markdown-block');
  assert.ok(nestedMd, 'setup failure: no nested .markdown-block rendered inside the other compare side');
  assert.equal(directChildPinLayer(nestedMd), null, 'a markdown block nested in a compare side must carry no pin-layer (ADR.md entry 28)');
  assert.equal(document.getElementById('comment-form-' + nestedMd.getAttribute('data-block-id')), null, 'a markdown block nested in a compare side must carry no comment form');

  const layer = directChildPinLayer(nestedSection);
  assert.ok(layer, 'setup failure: the nested mermaid block has no direct-child page-scoped pin-layer of its own');
  assert.equal(layer.querySelectorAll('.anchor-pin').length, 0, 'setup failure: a pin already exists before anything was queued');

  const content = nestedSection.querySelector('.resolve-error');
  assert.ok(content, 'setup failure: no .resolve-error rendered inside the nested mermaid block');

  clickAndSubmit(document, content, nestedBlockId, 'a comment on the nested block itself');

  const pins = layer.querySelectorAll('.anchor-pin');
  assert.equal(pins.length, 1, `expected exactly one pin in the nested block's OWN pin-layer, got ${pins.length}`);
  assert.equal(pins[0].classList.contains('pin-lost'), false);

  const elBox = content.getBoundingClientRect();
  const sectionBox = nestedSection.getBoundingClientRect();
  const { left: expectedLeft, top: expectedTop } = numberOn({ left: elBox.left - sectionBox.left, top: elBox.top - sectionBox.top, height: elBox.height });
  assert.equal(pins[0].style.left, expectedLeft + 'px', `expected the pin positioned at the nested content itself (${expectedLeft}px), got ${JSON.stringify(pins[0].style.left)}`);
  assert.equal(pins[0].style.top, expectedTop + 'px', `expected the pin positioned at the nested content itself (${expectedTop}px), got ${JSON.stringify(pins[0].style.top)}`);

  // And the OUTER compare section still has no pin-layer of its own -- the
  // nested block's pin is not mistakenly attributed to the wrapper.
  assert.equal(directChildPinLayer(compareSection), null, 'the compare wrapper must still carry no page-scoped pin-layer of its own even once its nested content has a live pin');
});

// --- C4: a markdown block's own resolve-error branch (retired by ADR.md 28) ----
//
// This slot used to hold the exact twin of the mermaid case below, for a
// markdown block whose reference failed to resolve. ADR.md entry 28 retires it:
// `markdown` carries no comment affordance at all now, errored or not, so there
// is no pin-layer to draw into and nothing for a click to mint. The negative is
// asserted in test/check-comment-mode.mjs rather than restated here.

// --- C4: a mermaid block's own resolve-error branch ------------------------------

check('C4: a mermaid block that failed to resolve is still anchorable -- clicking its .resolve-error note draws a correctly positioned pin, even though the block has no stage-wrap/live-svg at all', () => {
  const board = createBoard({
    title: 'a broken mermaid reference is still commentable',
    blocks: [{ kind: 'mermaid', text: '' }],
  });
  // Same stored-failure shape as the compare-side case above, and for the same
  // reason (ADR.md entry 112 refuses the post that names an unresolvable reference).
  board.blocks[0] = {
    ...board.blocks[0],
    source: { path: 'no-such-diagram-09.mmd' },
    error: 'cannot read no-such-diagram-09.mmd: no such file',
  };
  const blockId = board.blocks[0].id;
  assert.equal(typeof board.blocks[0].error, 'string', 'setup failure: the block must carry a stored failed reference');
  const document = loadBoard(renderBoardPage(board));
  enableCommentMode(document);

  const section = document.querySelector('.mermaid-block');
  assert.ok(section, 'setup failure: no .mermaid-block section rendered');
  assert.equal(section.querySelectorAll('.stage-wrap').length, 0, 'setup failure: this check must exercise the errored, no-stage-wrap path');
  const errorNote = section.querySelector('.resolve-error');
  assert.ok(errorNote, 'setup failure: no .resolve-error note rendered');

  const layer = directChildPinLayer(section);
  assert.ok(layer, 'setup failure: an errored mermaid block has no page-scoped pin-layer -- C4 is unfixed');

  clickAndSubmit(document, errorNote, blockId, 'what happened to this diagram?');

  const pins = layer.querySelectorAll('.anchor-pin');
  assert.equal(pins.length, 1, `expected exactly one pin, got ${pins.length}`);
  assert.equal(pins[0].classList.contains('pin-lost'), false);

  const elBox = errorNote.getBoundingClientRect();
  const sectionBox = section.getBoundingClientRect();
  const at = numberOn({ left: elBox.left - sectionBox.left, top: elBox.top - sectionBox.top, height: elBox.height });
  assert.equal(pins[0].style.left, at.left + 'px');
  assert.equal(pins[0].style.top, at.top + 'px');
});

// --- U6: the stacked offset must not drift across repeated re-renders -----------

check('U6: a lost pin\'s fallback stacked position stays put across repeated re-renders of its layer, never walking outward (ablation: a corner that moves on with each pass makes this fail after the second re-render)', () => {
  const board = createBoard({
    title: 'stacked offset must not drift',
    blocks: [{ kind: 'mermaid', text: 'flowchart TD\n  A[Stale] --> B[Gone]' }],
  });
  const staleBlockId = board.blocks[0].id;
  const round2 = addRound(board, { blocks: [{ kind: 'mermaid', text: 'flowchart TD\n  C[Open] --> D[Round]' }] });
  const openBlockId = board.blocks.find(b => b.round === round2).id;

  // A comment whose ref no longer resolves to anything -- server-verdict lost,
  // client draws it via the stacked-offset fallback (position === null).
  applySubmit(board, {
    action: 'send',
    answers: [],
    comments: [{ blockId: staleBlockId, anchor: { kind: 'dom', ref: '999.999', hint: 'a stale reference' }, text: 'this is now lost' }],
  }, 1);

  const document = loadBoard(renderBoardPage(board));
  enableCommentMode(document);

  const staleSection = document.querySelector(`[data-block-id="${staleBlockId}"]`);
  const staleLayer = directChildPinLayer(staleSection);
  assert.ok(staleLayer, 'setup failure: the stale block has no page-scoped pin-layer');

  function lostPinPosition() {
    const lostPins = staleLayer.querySelectorAll('.anchor-pin.pin-lost');
    assert.equal(lostPins.length, 1, `expected exactly one lost pin throughout, got ${lostPins.length}`);
    return { left: lostPins[0].style.left, top: lostPins[0].style.top };
  }

  const baseline = lostPinPosition();
  assert.ok(baseline.left && baseline.top, 'setup failure: the lost pin has no fallback position at all');

  // Trigger several independent, unrelated refreshPins(document) passes -- each
  // comment queued anywhere on the page re-renders EVERY page-scoped pin layer
  // (src/ui.mjs's comment-form submit handler), the stale block's included, same
  // as a real reviewer queueing several comments, a window resize, or a follow-up
  // SSE push all would.
  // ADR.md entry 28 left `mermaid` and `html` as the only commentable kinds, so
  // the unrelated submissions are three whole-block comments on the open round's
  // own diagram rather than clicks on three list items of a markdown block. A
  // whole-block comment is deliberately additive (several may share one block),
  // and each submission calls refreshPins(document) exactly the same way.
  for (let i = 0; i < 3; i++) {
    openWholeComment(document, openBlockId);
    const form = document.getElementById('comment-form-' + openBlockId);
    form.querySelector('input[type=text]').value = 'comment #' + i;
    form.dispatchEvent(new StandInEvent('submit'));
    assert.equal(document.querySelectorAll('.comment-pending').length, i + 1, 'setup failure: the comment was not queued');
    const now = lostPinPosition();
    assert.equal(now.left, baseline.left, `after re-render #${i + 1}, the lost pin's fallback left drifted from ${baseline.left} to ${now.left} across passes`);
    assert.equal(now.top, baseline.top, `after re-render #${i + 1}, the lost pin's fallback top drifted from ${baseline.top} to ${now.top} across passes`);
  }
});

check('the numbers of a diagram\'s nodes stand up and to the left of the node\'s corner, inside their mock, clear of one another and of the control in its corner, and one whose part is out of view stands nowhere', () => {
  const at = (left, top, width = 20) => ({ left, top, width });
  const room = { width: 400, height: 300 };
  const corner = { left: 360, top: 4, right: 396, bottom: 40 };
  const rows = [
    ['apart: each on its own part', [at(50, 60), at(200, 90)], [[41, 51], [191, 81]]],
    ['two on one part: side by side', [at(50, 60), at(50, 60), at(50, 60)], [[41, 51], [65, 51], [89, 51]]],
    ['two parts with corners close together', [at(50, 60), at(56, 66)], [[41, 51], [65, 57]]],
    ['a wide number takes its own room', [at(50, 60, 33), at(50, 60)], [[34.5, 51], [65, 51]]],
    ['the third fills no gap it does not fit', [at(50, 60), at(90, 60), at(50, 60)], [[41, 51], [81, 51], [105, 51]]],
    ['at the right edge the next goes to the left', [at(388, 200), at(388, 200)], [[379, 191], [355, 191]]],
    ['a part at the mock\'s corner: whole inside it', [at(0, 0), at(400, 300)], [[12, 12], [388, 288]]],
    ['one with no place: in the corner, beside another there', [{ left: null, top: null, width: 20 }, at(0, 0)], [[12, 12], [36, 12]]],
    ['one with no place where a header lies over the top: under that', [{ left: null, top: 76, width: 20 }], [[12, 86]]],
    ['under the corner\'s control: beside it', [at(378, 20)], [[346, 12]], [corner]],
    ['scrolled out over, under and beside', [at(50, -11), at(50, 311), at(-11, 50), at(411, 50)], [null, null, null, null]],
    ['a place no mock has', [at(9e9, 9e9), at(-9e9, 0)], [null, null]],
  ];
  for (const [what, pins, spots, taken = []] of rows) {
    assert.deepEqual(standPins(pins, room, taken).map(s => s && [s.left, s.top]), spots, what);
  }
  assert.deepEqual(standPins([at(-30, 5), at(-30, 5)], null, []).map(s => [s.left, s.top]), [[-39, -4], [-15, -4]], 'in a layer with no size yet, where it is said to be');
  const crowd = standPins(Array.from({ length: 60 }, () => at(20, 20)), { width: 120, height: 400 }, []);
  crowd.forEach((a, i) => crowd.slice(i + 1).forEach(b => assert.ok(Math.abs(a.left - b.left) > 21 || Math.abs(a.top - b.top) > 21, `${JSON.stringify([a, b])} in a crowd`)));
});

check('any other number stands left of its part, level with the first line, two on one part side by side there, and after its words where the mock has no room before them', () => {
  const at = (left, top, tall, width = 20) => ({ left, top, tall, width });
  const said = (left, right, n) => Array.from({ length: n }, () => ({ ...at(left - 6, 60, 20), words: { left, right } }));
  const room = { width: 400, height: 300 };
  const rows = [
    ['a row of a list: at its middle', [at(80, 60, 20)], [[70, 70]]],
    ['a tall section: at its first line', [at(80, 60, 900)], [[70, 71]]],
    ['a wide number clears it too', [at(80, 60, 20, 33)], [[63.5, 70]]],
    ['two on one row: side by side', [at(80, 60, 20), at(80, 60, 20)], [[46, 70], [70, 70]]],
    ['two parts that start close together', [at(80, 60, 20), at(82, 60, 20)], [[70, 70], [46, 70]]],
    ['two up to the words', said(46, 150, 2), [[12, 70], [36, 70]]],
    ['a part in another, with room before them for one: the second after the words', [{ ...at(24, 58, 24), words: { left: 24, right: 120 } }, { ...at(24, 60, 20), words: { left: 24, right: 120 } }], [[14, 69], [138, 70]]],
    ['no room for three: after the words', said(46, 150, 3), [[168, 70], [192, 70], [216, 70]]],
    ['nor there: over the part, inside the mock', said(46, 390, 3), [[12, 70], [36, 70], [60, 70]]],
    ['a part at the mock\'s left edge: after its words', said(6, 90, 1), [[108, 70]]],
    ['and one with no words: whole inside the mock', [at(0, 60, 20)], [[12, 70]]],
    ['the first line scrolled out at the top and the foot, the last pixels still in view', [at(80, -15, 20), at(80, 291, 20)], [null, null]],
  ];
  for (const [what, pins, spots] of rows) assert.deepEqual(standPins(pins, room, []).map(s => s && [s.left, s.top]), spots, what);
});

check('two numbers said to stand further out than a step can be told apart both get a spot', () => {
  const far = { left: 1e17, top: 0, tall: 20, width: 20 };
  assert.equal(standPins([far, far], null, []).filter(Boolean).length, 2);
});

finish('pin-placement');
