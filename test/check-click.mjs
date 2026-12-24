// End-to-end click check: drives the REAL src/ui.mjs
// client script, in a minimal in-repo DOM stand-in (test/dom-stand-in.mjs), through
// the actual gesture a reviewer performs -- click an element inside a hand-mocked
// html stage -- and asserts a comment form opens with the anchor filled in.
//
// It fails if the click path breaks end to end,
// exercising the real gesture rather than the pieces underneath it. src/anchor.mjs's
// pure resolution logic and the rendered markup can both be right while a click
// inside the stage reaches nothing, so each gesture check here loads the page, turns
// comment mode on through its toggle, lets the stage's srcdoc load, and clicks.
//
// Three checks. The first pins the browser behaviour the stand-in has to reproduce
// for the other two to mean anything: an iframe's about:blank placeholder document,
// not its real srcdoc content, is what is live the moment the page's own script
// runs. The second proves the click opens the block's comment form with a dom anchor
// (ref + hint). The third proves the same on a mock that opens with its own
// <style>, and that src/anchor.mjs's resolveDomAnchor accepts the ref the click
// minted.

import assert from 'node:assert/strict';
import { applySubmit, createBoard } from '../src/board.mjs';
import { renderBoardPage } from '../src/render.mjs';
import { resolveDomAnchor } from '../src/anchor.mjs';
import { parseHTML, StandInEvent } from './dom-stand-in.mjs';
import { check, finish, pageHarness } from './support.mjs';

const { loadBoard } = await pageHarness();

// A real board page, rendered exactly as the daemon would serve it: one hand-mocked
// html stage, nothing else, so the only thing the DOM stand-in has to model is the
// one seam this ticket is about (see test/dom-stand-in.mjs's file comment for what
// it does and deliberately does not implement).
// A trailing markdown block, deliberately: a LONE `html` block is a page round
// (ADR.md entry 33) whose comment gesture (ADR.md
// entry 46) gates on being *awaited* -- this file is about the click-to-anchor
// gesture itself, not about awaited-ness or page-board layout, so it stays an
// ORDINARY board (isPageRound false), where that gate never applies and
// comment mode keeps its ordinary off-by-default start (AC 5 only forces it
// on for a page round). ADR.md entry 28 makes an `html` block's own click
// gesture identical on an ordinary board and a page board, so this changes
// nothing about what is under test here.
const board = createBoard({
  title: 'Ticket 01 -- the dead click',
  blocks: [
    { kind: 'html', html: '<div class="mock"><button>Send</button></div>' },
    { kind: 'markdown', text: 'not a page board' },
  ],
});
const blockId = board.blocks[0].id;
const pageHtml = renderBoardPage(board);

// --- credibility: pin the one browser behaviour this check exists to reproduce --
//
// The leading
// hypothesis for the defect is an iframe's initial (about:blank) document being what
// gets wired up, instead of the real one. Before trusting the click check below,
// this pins that the stand-in actually reproduces that shape: the iframe's
// contentDocument is already present, 'complete', and empty the moment the page is
// parsed -- BEFORE the client script runs and BEFORE the real srcdoc content ever
// loads. A stand-in that instead handed the real document straight to the client
// script would make the check below pass for the wrong reason ("a stand-in that
// models the browser wrongly is exactly how this feature
// shipped dead twice").

check('a fresh .html-stage iframe starts out wired to an about:blank-shaped placeholder document, not the real srcdoc content -- the exact browser behaviour the defect turns on', () => {
  const document = parseHTML(pageHtml);
  const frame = document.querySelector('.html-stage');
  assert.ok(frame, 'setup failure: the rendered page has no .html-stage iframe -- fix the board/page fixture, not src/ui.mjs');
  assert.equal(frame.contentDocument.readyState, 'complete', 'about:blank must already report readyState "complete", same as a real browser, before any srcdoc navigation has happened');
  assert.ok(frame.contentDocument.body, 'the placeholder document must have a real <body>, same as a real about:blank document');
  assert.equal(frame.contentDocument.body.children.length, 0, 'the placeholder body must be empty -- it must not already contain the mocked <button>, or this stand-in is not reproducing about:blank at all');
  assert.equal(frame.getAttribute('srcdoc').includes('Send'), true, 'setup failure: the real (not-yet-loaded) srcdoc content should carry the mocked button -- fix the fixture');
});

// --- the actual gesture: click an element inside the stage, end to end ----------

check('clicking an element inside a hand-mocked html stage opens that block\'s comment form with a dom anchor filled in (ref + hint) -- the real click gesture, not the anchor logic underneath it', () => {
  const document = loadBoard(pageHtml);
  const frame = document.querySelector('.html-stage');
  assert.ok(frame, 'setup failure: no .html-stage iframe on the rendered page');

  // One gesture, toggle-gated
  // everywhere, means the stage click no longer fires on its own -- comment mode
  // has to be turned on first, through the actual toggle button, exactly the way
  // a reviewer would. test/check-comment-mode.mjs's own checks cover comment
  // mode OFF leaving this click inert; this file keeps proving what happens once
  // the click lands, same as before.
  const modeToggle = document.getElementById('comment-mode-toggle');
  assert.ok(modeToggle, 'setup failure: no comment-mode toggle rendered on the board page');
  modeToggle.dispatchEvent(new StandInEvent('click'));

  // The synchronous wiring pass inside wireRoot(document) has already run by the
  // time loadBoard() returns above -- against whatever frame.contentDocument WAS AT
  // THAT MOMENT, which per the credibility check above is the about:blank
  // placeholder, not the real content. Only now, mirroring a real browser's
  // asynchronous srcdoc navigation completing after the page's own script has
  // already run once, does the real document arrive and fire 'load'.
  frame.loadSrcdoc();

  const stageDoc = frame.contentDocument;
  const button = stageDoc.querySelector('button');
  assert.ok(button, 'setup failure: the loaded stage document has no <button> -- fix the fixture, not src/ui.mjs');

  // The real gesture: a bubbling click landing on an element inside the stage, with
  // a target -- not a call into any of wireHtmlStage's internals.
  button.dispatchEvent(new StandInEvent('click'));

  const form = document.getElementById('comment-form-' + blockId);
  assert.ok(form, 'setup failure: the board page has no comment-form for the html block');
  assert.equal(
    form.classList.contains('open'), true,
    'clicking an element inside the html stage must open that block\'s comment form -- it did not (the "open" class was never added), meaning no click listener ever fired on the REAL stage document; the click gesture is dead',
  );
  assert.equal(form.getAttribute('data-anchor-kind'), 'dom', `expected the opened form's anchor kind to be "dom", got ${JSON.stringify(form.getAttribute('data-anchor-kind'))}`);
  const ref = form.getAttribute('data-anchor-ref');
  assert.ok(ref && ref.length > 0, `expected a non-empty dom-path ref on the opened form, got ${JSON.stringify(ref)}`);
  const hint = form.getAttribute('data-anchor-label');
  assert.ok(hint && hint.length > 0, `expected a non-empty, human-readable hint on the opened form, got ${JSON.stringify(hint)}`);
  assert.equal(hint, 'Send', `expected the hint to name the clicked element's own text ("Send"), got ${JSON.stringify(hint)}`);

  const target = document.getElementById('comment-on-' + blockId);
  assert.equal(target.textContent, 'Send', 'the box names what was clicked');
});

// --- a mock that inlines its own <style> ------------------
//
// A hand-mocked stage carrying its own styling is the ordinary case -- it is
// what the isolation model makes an author do, since the
// page's tokens deliberately never reach into the sandboxed srcdoc. A real
// browser hoists that leading <style> into <head>, so `document.body`'s first
// child is the mock's own top-level element, not the style tag. This check
// proves BOTH halves of the fix agree, not just one in isolation: the stand-in
// mints the ref the same way a real browser's `frame.contentDocument.body`
// would (test/dom-stand-in.mjs's parseHTML, sharing HEAD_ONLY_TAGS with
// src/anchor.mjs), and the server-side resolver (src/anchor.mjs's
// resolveDomAnchor) accepts exactly that ref -- if either side hoisted and the
// other didn't, this would fail even though each side's own unit checks (this
// file's fixture-free ones, test/check-pure.mjs's) could still pass alone.
// Same reasoning as `board` above: a trailing markdown block keeps this an
// ordinary board, out of page-board layout and its awaited-gated comment
// surface entirely.
const styledBoard = createBoard({
  title: 'Ticket 08 -- a mock that styles itself',
  blocks: [
    { kind: 'html', html: '<style>.mock{font:14px system-ui}</style><div class="mock"><button>Send</button></div>' },
    { kind: 'markdown', text: 'not a page board' },
  ],
});
const styledBlockId = styledBoard.blocks[0].id;
const styledPageHtml = renderBoardPage(styledBoard);

check('C2: clicking an element in a mock whose srcdoc opens with its own <style> mints a ref the server actually resolves, not an off-by-one', () => {
  // The page's real `window` (`document.defaultView`), which test/support.mjs's
  // loadBoard hands the script: src/ui.mjs's own `window.addEventListener('message', ...)`
  // (the parent's half of the postMessage protocol the html-stage click goes over) has
  // to reach a window the stage can actually deliver to.
  const document = loadBoard(styledPageHtml);

  document.getElementById('comment-mode-toggle').dispatchEvent(new StandInEvent('click'));
  const frame = document.querySelector('.html-stage');
  frame.loadSrcdoc();

  // Every html-stage srcdoc now carries a trailing, injected
  // `<script>` (the stage-side agent -- src/render.mjs's `stageAgentScript`,
  // appended AFTER the mock's own markup, never before it -- see that
  // function's own comment on why). A real browser hoists only a LEADING run
  // of head-only elements (HEAD_ONLY_TAGS) into `<head>`; a `<script>` that
  // comes after the mock's own body content is an ordinary, un-hoisted body
  // child, exactly like any script tag placed at the end of a real page's
  // `<body>`. So `document.body` now has TWO children -- the mock's own div,
  // still first, and the agent script, after it -- not one; the div staying
  // FIRST is what keeps the minted ref (`1.1`, asserted below) unchanged by
  // the agent script's presence.
  assert.equal(frame.contentDocument.body.children.length, 2,
    'setup failure: the stand-in must hoist the leading <style> out of body (same as a real browser) while leaving the mock div and the trailing injected stage-agent <script> as body\'s two ordinary children');
  assert.equal(frame.contentDocument.body.children[0].tagName, 'DIV', 'the mock\'s own div must still be body\'s FIRST child');
  const button = frame.contentDocument.querySelector('button');
  button.dispatchEvent(new StandInEvent('click'));

  const form = document.getElementById('comment-form-' + styledBlockId);
  const ref = form.getAttribute('data-anchor-ref');
  const hint = form.getAttribute('data-anchor-label');
  assert.equal(ref, '1.1', `the mock div is body's only child and the button is its only child, so the browser-minted ref must be "1.1", got ${JSON.stringify(ref)}`);
  assert.equal(hint, 'Send');

  // The server-side half: exactly what src/board.mjs's resolveComment calls at
  // packet-assembly/re-render time, against the ORIGINAL srcdoc string (not
  // the stand-in's parsed tree) -- proving the two independent
  // HEAD_ONLY_TAGS-hoisting implementations (src/anchor.mjs's own, and this
  // file's) actually agree on the ref a real click mints.
  assert.equal(resolveDomAnchor(styledBoard.blocks[0].html, ref, hint), true,
    'the server must resolve the exact ref/hint a real click mints against a self-styling mock');
});

// --- an empty spot, and what a message from the frame can and cannot do -------------

const sectionBoard = createBoard({
  title: 'Sections',
  blocks: [
    { kind: 'html', html: '<h2>Först</h2><p>Text</p><h2>Sen</h2><button>Skicka</button>' },
    { kind: 'markdown', text: 'not a page board' },
  ],
});
const sectionBlockId = sectionBoard.blocks[0].id;

/** `board` loaded, comment mode `on`: the stage and the form of its first block, `label`, what the
 * open box is on, null for a closed one, and `say`, a message sent from the stage's own window. */
function openSections(board = sectionBoard, on = true) {
  const document = loadBoard(renderBoardPage(board));
  if (on) document.getElementById('comment-mode-toggle').dispatchEvent(new StandInEvent('click'));
  const frame = document.querySelector('.html-stage');
  frame.loadSrcdoc();
  const form = document.getElementById('comment-form-' + board.blocks[0].id);
  return {
    document, form, stage: frame.contentDocument,
    label: () => (form.classList.contains('open') ? document.getElementById('comment-on-' + board.blocks[0].id).textContent : null),
    say: data => frame.contentWindow.parent.postMessage({ cb: 'cb-stage', ...data }, '*'),
  };
}

check('a press on the page around a mock\'s content, or under its body, opens the box on the whole mock', () => {
  for (const spot of ['body', 'documentElement']) {
    const { stage, form, label } = openSections();
    stage[spot].dispatchEvent(new StandInEvent('click'));
    assert.equal(label(), 'The whole mock', spot);
    assert.equal(form.getAttribute('data-anchor-kind'), 'block', spot);
  }
});

check('a click message names a section only by a number the stored mock has, and one with no usable path opens nothing', () => {
  const click = { type: 'click', ref: '4', tag: 'BUTTON', text: 'Skicka', words: 'Skicka', heading: 1, holds: -1 };
  const rows = [
    [{}, 'Skicka in Sen'],
    [{ words: undefined }, 'Skicka in Sen'],
    [{ words: { length: 3 } }, 'Skicka in Sen'],
    [{ words: 'Skicka '.repeat(500) }, 'Skicka Skicka Skicka Skicka Skicka Skicka… in Sen'],
    [{ heading: 0 }, 'Skicka in Först'],
    [{ holds: 0 }, 'Först'],
    [{ heading: -1 }, 'Skicka'],
    [{ heading: undefined, holds: undefined }, 'Skicka'],
    [{ heading: 2 }, 'Skicka'],
    [{ heading: -2 }, 'Skicka'],
    [{ heading: 0.5 }, 'Skicka'],
    [{ heading: '1' }, 'Skicka'],
    [{ heading: 'Betala nu' }, 'Skicka'],
    [{ holds: 9 }, 'Skicka'],
    [{ box: { left: 0, top: 0, width: -1, height: NaN } }, 'Skicka in Sen'],
    [{ ref: null, whole: true }, 'The whole mock'],
    [{ whole: true }, null],
    [{ ref: null }, null],
    [{ ref: '' }, null],
    [{ ref: '4.0' }, null],
    [{ ref: '4.x' }, null],
    [{ ref: ['4'] }, null],
  ];
  for (const [change, name] of rows) {
    const { say, label } = openSections();
    say({ ...click, ...change });
    assert.equal(label(), name, JSON.stringify(change));
  }
});

check('a part is named by the stored heading before it though the mock\'s script adds, takes away and repeats headings, and by none past one of the script\'s own of the same rank', () => {
  const heading = (tag, text) => `var h = document.createElement('${tag}'); h.textContent = '${text}'; `;
  const html = `<h2>Först</h2><p>Ett</p><div id="a"></div><h2>Bort</h2><h2>Sen</h2><p>Två</p><div id="b"></div><p>Tre</p><div id="c"></div><p>Fem</p><h2>Sist <i>→</i></h2><p>Fyra</p>
<script>
  ${heading('h3', 'Först')}document.querySelector('div#a').appendChild(h);
  document.querySelectorAll('h2')[1].remove();
  ${heading('h3', 'Ny')}document.querySelector('div#b').appendChild(h);
  ${heading('h2', 'Egen')}document.querySelector('div#c').appendChild(h);
</script>`;
  const board = createBoard({ title: 'Drawn headings', blocks: [{ kind: 'html', html }, { kind: 'markdown', text: 'not a page board' }] });
  for (const [word, name] of [['Ett', 'Ett in Först'], ['Två', 'Två in Sen'], ['Ny', 'Ny in Sen'], ['Tre', 'Tre in Sen'], ['Egen', 'Egen'], ['Fem', 'Fem'], ['Fyra', 'Fyra in Sist']]) {
    const { stage, label } = openSections(board);
    stage.querySelectorAll('p, div').find(p => p.textContent === word).dispatchEvent(new StandInEvent('click'));
    assert.equal(label(), name);
  }
});

check('with Comment on a press in a mock picks the part before the mock hears it, one its script draws anew included; with it off the mock has it', () => {
  const html = '<h2>Sen</h2><button>Skicka</button><p></p><script>var b = document.querySelector("button"); b.addEventListener("click", function () { b.remove(); document.querySelector("p").textContent = "pressed"; });</script>';
  const board = createBoard({ title: 'Controls', blocks: [{ kind: 'html', html }, { kind: 'markdown', text: 'not a page board' }] });
  for (const [on, name, said] of [[true, 'Skicka in Sen', ''], [false, null, 'pressed']]) {
    const { stage, label } = openSections(board, on);
    const press = new StandInEvent('click');
    stage.querySelector('button').dispatchEvent(press);
    assert.deepEqual([label(), stage.querySelector('p').textContent, press.defaultPrevented], [name, said, on]);
  }
});

check('a sent comment on a part the mock\'s script drew takes no second one, and leaves open what the script draws in its place', () => {
  const board = createBoard({ title: 'Redrawn', blocks: [{ kind: 'html', html: '<div></div><script>draw()</script>' }, { kind: 'markdown', text: 'not a page board' }] });
  const [{ id, sha }] = board.blocks;
  applySubmit(board, { action: 'send', answers: [], comments: [{ blockId: id, anchor: { kind: 'dom', ref: '1.1', hint: 'Eva' }, drawn: { sha, name: 'Eva' }, text: 'x' }] }, 1);
  board.rounds[0].status = 'open';
  for (const [words, open] of [['Eva', false], ['Karl', true]]) {
    const { form, say } = openSections(board);
    say({ type: 'click', ref: '1.1', tag: 'P', text: words, words });
    assert.equal(form.classList.contains('open'), open, words);
  }
});

check('a press that left the reader in a field of the mock\'s own opens the box and leaves the focus where it is; any other puts it in the box', () => {
  const click = { type: 'click', ref: '4', tag: 'INPUT', text: '', heading: 1, holds: -1 };
  for (const [typing, inBox] of [[true, false], [undefined, true], ['true', true]]) {
    const { document, form, say, label } = openSections();
    say({ ...click, typing });
    assert.deepEqual([label(), document.activeElement === form.querySelector('input[type=text]')], ['field in Sen', inBox], String(typing));
  }
});

check('a place no browser lays a page out to is none: the number stands in the corner', () => {
  const { document, form, stage, say } = openSections();
  const button = stage.querySelector('button');
  for (const [box, left] of [[{ left: 50, top: 40, width: 80, height: 20 }, '40px'], [{ left: 1e17, top: 40, width: 80, height: 20 }, '10px'], [{ left: 50, top: -1e17, width: 80, height: 20 }, '10px']]) {
    button.getBoundingClientRect = () => box;
    if (!document.querySelector('.anchor-pin')) {
      say({ type: 'click', ref: '4', tag: 'BUTTON', text: 'Skicka', heading: 1, holds: -1 });
      form.querySelector('input[type=text]').value = 'Kortare';
      form.dispatchEvent(new StandInEvent('submit'));
    } else say({ type: 'scroll', top: 5 });
    assert.equal(document.querySelector('.anchor-pin').style.left, left, JSON.stringify(box));
  }
});

finish('click');
