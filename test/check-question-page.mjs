// A round that asks shows one question at a time, its pictures beside it (src/question-page.mjs):
// which rounds do, what each shows, every widget answered through it and sent, the jumps, an
// amend, and where a Send leads back to. Driven through the page's own script in the DOM
// stand-in; test/browser-check-question-page.mjs measures the layout in Chrome.

import assert from 'node:assert/strict';
import { abandonOpenRounds, addRound, amendRound, applySubmit, createBoard, findBlock } from '../src/board.mjs';
import { cameFromScript } from '../src/came-from.mjs';
import { roundFacts } from '../src/mission-pages.mjs';
import { renderBoardPage } from '../src/render.mjs';
import { buildRoundPushPayload, buildSubmittedPushPayload } from '../src/server.mjs';
import { styles } from '../src/styles.mjs';
import { StandInEvent, StandInHistory, StandInLocalStorage, parseHTML, resolveComputedProperty, pressByKeyboard } from './dom-stand-in.mjs';
import { sentAnswer, withSendClock } from './send-clock.mjs';
import { check, connectStream, flush, pageHarness, runMain, waitFor } from './support.mjs';

const { loadBoard, loadBoardWithEventSource, click, answerSingle, deferBlock, withFetchCapture, enableCommentMode } = await pageHarness();

const mock = text => ({ kind: 'html', html: `<p>${text}</p>` });
const pick = (prompt, more = {}) => ({ kind: 'question', prompt, widget: 'single', options: [{ label: 'Yes' }, { label: 'No' }], ...more });
const DESIGNS = {
  kind: 'question', prompt: 'Which shelf page?', widget: 'choose-between-rendered-variants',
  options: [{ label: 'Rows', description: 'Every copy on a row.', block: mock('Rows') }, { label: 'Covers', block: mock('Covers') }, { label: 'Neither', block: null }],
  today: { html: '<p>The page as it is</p>' },
};
const CONTEXT = {
  kind: 'question', prompt: 'When is a book lost?', widget: 'single', options: [{ label: 'After 30 days' }, { label: 'After 60 days' }],
  context: [
    { kind: 'markdown', text: '# The three cases\n\nLate, very late, lost.' },
    { kind: 'code', text: 'shelf.block(7);' },
    { kind: 'mermaid', title: 'How a loan ends', text: 'flowchart LR\n  a[Late] --> b[Lost]' },
    { kind: 'compare', left: { label: 'Before', block: mock('before') }, right: { label: 'After', block: mock('after') } },
  ],
};
const NOTE = { kind: 'markdown', title: 'What this is about', text: 'A lost book.' };
const boardOf = (blocks, title = 'Shelves') => createBoard({ title, blocks });
const page = (board, opts) => loadBoard(renderBoardPage(board), opts);

const roundOnScreen = document => document.querySelector('.round-current');
const drawn = el => {
  for (let at = el; at; at = at.parentElement) {
    if (['display', 'visibility'].some(prop => ['none', 'hidden'].includes(resolveComputedProperty(styles, at, false, prop)))) return false;
  }
  return true;
};
/** The step on screen: a question's prompt, or 'lead' for the round's other blocks. */
const onScreen = document => {
  const round = roundOnScreen(document);
  const asked = round.querySelectorAll('.ask-question').filter(q => q.classList.contains('is-asked'));
  if (round.classList.contains('asks-lead')) return 'lead';
  assert.equal(asked.length, 1, 'one question shown');
  return asked[0].querySelector('.question-prompt').textContent;
};
const question = (document, prompt) => document.querySelectorAll('.ask-question').find(q => q.querySelector('.question-prompt').textContent === prompt);
const names = q => q.querySelectorAll('.ask-tab').map(t => t.textContent);
const shown = q => {
  const pictures = q.querySelectorAll('.ask-picture').filter(drawn);
  const tabs = q.querySelectorAll('.ask-tab').filter(t => t.hasAttribute('aria-current'));
  assert.deepEqual([pictures.length, tabs.length], [1, 1], 'one picture shown, and its name marked');
  assert.equal(pictures[0].querySelector('.ask-picture-name').textContent, tabs[0].textContent);
  return tabs[0].textContent;
};
const show = (q, name) => click(q.querySelectorAll('.ask-tab').find(t => t.textContent === name));
const move = (document, by) => {
  const round = roundOnScreen(document);
  const step = round.classList.contains('asks-lead') ? round : round.querySelectorAll('.ask-question').find(q => q.classList.contains('is-asked'));
  click(step.querySelectorAll('.ask-move').find(b => b.getAttribute('data-ask-move') === String(by) && (step !== round || b.closest('.ask-lead-foot'))));
};
const bar = document => document.querySelectorAll('.ask-step').map(s => [s.querySelector('b').textContent, s.querySelector('span').textContent].filter(Boolean).join(' '));
const stepTo = (document, n) => click(document.querySelectorAll('.ask-step').find(s => s.querySelector('b').textContent === String(n)));
const sendBtn = document => document.getElementById('send-btn');
/** What is drawn at the foot of the question on screen; one that takes no press in brackets. */
const foot = document => question(document, onScreen(document)).querySelectorAll('.ask-move').filter(drawn).map(b => (b.disabled ? `(${b.textContent})` : b.textContent));
const footSend = document => question(document, onScreen(document)).querySelector('.ask-send');
const key = (document, target, name, more = {}) => target.dispatchEvent(Object.assign(new StandInEvent('keydown'), { key: name, ...more }));

async function main() {
  await check('a round shows its questions one at a time when it asks at its top level and is no go page or landing, sent or open, named by its post or read from its title', () => {
    const asks = (blocks, title, more) => parseHTML(renderBoardPage(boardOf(blocks, title))).querySelectorAll('.round-asks').length === 1;
    const rows = [
      ['a question', [pick('Which?')], 'Shelves', true],
      ['a question among other blocks', [NOTE, pick('Which?'), mock('a')], 'Shelves', true],
      ['blocks that ask nothing', [NOTE, mock('a')], 'Shelves', false],
      ['one mock alone', [mock('a')], 'Shelves', false],
      ['a question inside a comparison', [{ kind: 'compare', left: { label: 'A', block: pick('Which?') }, right: { label: 'B', block: NOTE } }], 'Shelves', false],
      ['a go page by its name', [{ ...mock('a'), page: 'go' }, pick('Fire?')], 'Shelves', false],
      ['a landing by its name', [{ ...mock('a'), page: 'landing' }, pick('Merge?')], 'Shelves', false],
      ['a go page by its title', [pick('Build it?')], 'Shelves: ready to build', false],
      ['a landing by its question', [NOTE, pick('Merge?', { action: 'merge' })], 'Shelves', false],
    ];
    assert.deepEqual(rows.map(([what, blocks, title]) => [what, asks(blocks, title)]), rows.map(([what, , , want]) => [what, want]));

    const old = boardOf([NOTE, pick('Which?')]);
    applySubmit(old, { action: 'send', answers: [], comments: [] }, 1);
    assert.equal(parseHTML(renderBoardPage(old)).querySelectorAll('.round-asks.round-history').length, 1, 'a sent round too');
  });

  await check('the round opens on its other blocks, then each question alone; Back and Next walk them, the last question has Send in place of Next, and the bar goes to any', () => {
    const document = page(boardOf([NOTE, pick('One?'), { kind: 'code', text: 'let a;' }, pick('Two?')]));
    const lead = () => document.querySelectorAll('.markdown-block, .code-block').filter(b => b.classList.contains('block')).map(b => b.parentElement === roundOnScreen(document));
    assert.deepEqual([onScreen(document), lead()], ['lead', [true, true]], 'both blocks lead, the one after a question too');
    move(document, 1);
    assert.equal(onScreen(document), 'One?');
    assert.deepEqual(foot(document), ['Back', 'Next']);
    move(document, 1);
    assert.equal(onScreen(document), 'Two?');
    assert.deepEqual(foot(document), ['Back', 'Send']);
    move(document, -1);
    move(document, -1);
    assert.equal(onScreen(document), 'lead');
    stepTo(document, 2);
    assert.equal(onScreen(document), 'Two?');
    assert.deepEqual(bar(document), ['Read first', '1', '2']);

    const bare = page(boardOf([pick('Only?')]));
    assert.equal(onScreen(bare), 'Only?', 'a round of questions alone opens on the first');
    assert.deepEqual(foot(bare), ['(Back)', 'Send']);
  });

  await check('Send at the foot of the last question is the bar\'s Send: it stops on a question unanswered, naming it at the foot too, goes on the second press, and is off while the round is out', () => {
    const document = page(boardOf([pick('One?'), pick('Two?')]));
    stepTo(document, 2);
    let posts = withFetchCapture(() => click(footSend(document)));
    assert.deepEqual([posts.length, onScreen(document), sendBtn(document).textContent], [0, 'One?', '2 questions unanswered \u2014 send anyway?']);
    stepTo(document, 2);
    assert.deepEqual([foot(document), sendBtn(document).textContent], [['Back', 'Send'], 'Send 0 of 2'], 'going on takes the question back');

    answerSingle(question(document, 'One?'), 'Yes');
    withFetchCapture(() => click(footSend(document)));
    assert.deepEqual([onScreen(document), foot(document)], ['Two?', ['Back', '1 question unanswered \u2014 send anyway?']]);
    key(document, footSend(document), 'Escape');
    assert.deepEqual(foot(document), ['Back', 'Send']);
    withFetchCapture(() => click(footSend(document)));
    posts = withFetchCapture(() => { click(footSend(document)); assert.deepEqual(foot(document), ['Back', '(Sending…)']); stepTo(document, 1); stepTo(document, 2); assert.deepEqual(foot(document), ['Back', '(Sending…)'], 'walking the questions leaves it so'); click(footSend(document)); });
    assert.deepEqual(posts.map(p => [p.body.action, p.body.round, p.body.answers.map(a => a.choice)]), [['send', 1, ['Yes', null]]]);
  });

  await check('an answer that changes how many are unanswered takes the warning and the ring off, on both Sends; one changed for another leaves them', () => {
    const document = page(boardOf([pick('One?'), pick('Two?')]));
    const sends = () => [sendBtn(document), footSend(document)].map(b => [b.textContent, b.classList.contains('warn')]);
    answerSingle(question(document, 'One?'), 'Yes');
    withFetchCapture(() => click(footSend(document)));
    answerSingle(question(document, 'One?'), 'No');
    const warned = ['1 question unanswered \u2014 send anyway?', true];
    assert.deepEqual([sends(), document.querySelectorAll('.flagged').length], [[warned, warned], 1]);
    answerSingle(question(document, 'Two?'), 'Yes');
    assert.deepEqual([sends(), document.querySelectorAll('.flagged').length], [[['Send 2 of 2', false], ['Send', false]], 0]);
  });

  await check('Send at the foot stops on a comment never added, as the bar\'s does', () => {
    const document = page(boardOf([mock('a shelf'), pick('One?')]));
    stepTo(document, 1);
    answerSingle(question(document, 'One?'), 'Yes');
    document.querySelector('.html-block .comment-form input[type=text]').value = 'keep the search';
    const posts = withFetchCapture(() => click(footSend(document)));
    assert.deepEqual([posts.length, onScreen(document), sendBtn(document).textContent], [0, 'lead', '1 comment not added \u2014 send anyway?']);
  });

  /** Each block read before the questions as it reads: its class, the name on it, what its
   * numbered lines or its closed row's right end say, and whether its text is in view. */
  const leads = document => roundOnScreen(document).querySelectorAll('.lead-part').map(b => {
    const row = b.querySelector('.lead-more');
    return [b.classList.contains('lead-row') ? 'row' : /lead-(open|drawing|decided|text)/.exec(b.className)[1], b.querySelector('.card-title')?.textContent ?? '',
      row ? row.querySelector('.lead-count').textContent : (b.querySelector('.lead-points')?.children.length ?? 0), row ? row.hasAttribute('open') : b.querySelectorAll('.fold-toggle').length === 0];
  });
  const ROADS = [
    { kind: 'markdown', title: 'A lost book leaves the shelf', text: 'You settle **two things. Both** cost money, e.g. a letter. The rest is below.\n\n**Taken for you:**\n\n- It is lost after 60 days.\n- The borrower pays.\n\nWrite on any line.' },
    { kind: 'mermaid', title: 'How a loan ends', text: 'flowchart LR\n  a[Late] --> b[Lost]' },
    { kind: 'markdown', text: '## Decided\n\n1. One letter.\n2. One year.\n   - as today' },
    { kind: 'markdown', title: 'Smaller', status: { label: 'Checked', tone: 'good' }, text: 'Two of them:\n\n- the stamp\n- the card' },
    { kind: 'markdown', text: '# What breaks\n\nThe old list.' },
    { kind: 'markdown', text: 'A text nobody named.' },
    { kind: 'markdown', title: 'A drawn text', text: '```mermaid\nflowchart LR\n  c --> d\n```' },
    { kind: 'code', title: 'The check', text: 'let a;\nlet b;\n' },
  ];

  await check('the part read first opens on a heading and one line, shows its drawings and what is decided as numbered lines, and closes every other named block under a row that says its name and size; a text with no name stays open, all in the order posted', () => {
    const document = page(boardOf([...ROADS, pick('One?'), pick('Two?')], 'Shelves: a lost book'));
    assert.deepEqual(leads(document), [
      ['open', 'A lost book leaves the shelf', 2, true], ['drawing', 'How a loan ends', 0, true], ['decided', 'Decided', 2, true],
      ['row', 'Smaller', '2 points', false], ['row', 'What breaks', '', false], ['text', '', 0, true], ['drawing', 'A drawn text', 0, true], ['row', 'The check', '2 lines', false],
    ]);
    const open = document.querySelector('.lead-open .md-content');
    assert.deepEqual(open.children.map(el => el.textContent.trim()).filter((_, i) => i !== 3), ['You settle two things. Both cost money, e.g. a letter.', 'The rest is below.', 'Taken for you', 'Write on any line.'], 'the first sentence is the line');
    assert.deepEqual([open.querySelectorAll('.lead-line').length, open.querySelector('.lead-sub').getAttribute('role')], [1, 'heading']);
    assert.equal(document.querySelector('.lead-row .card-status').textContent, 'Checked');
    assert.equal(document.querySelector('.ask-to').textContent, 'To the 2 questions');
  });

  await check('what the reader accepts by saying nothing stands open as numbered lines whatever its title calls it, one that only its text invites an objection to stands open under its title, and one that only names fixes or a comment is a closed row', () => {
    const rows = [
      ['Decided for you, comment to change', 'decided'], ['Fixed in the spec, comment to veto', 'decided'], ['Fixes to the plan', 'decided'], ['Mechanism fixes, taken unless you veto (15)', 'decided'], ['Red-team: 12 findings, each a default (veto in a note)', 'decided'], ['Mechanism fixes taken', 'decided'],
      ['Review findings and their fixes', 'row'], ['Small fixes: ready to build', 'row'], ['Your comment: the design', 'row'], ['What was not decided', 'row'],
    ];
    const document = page(boardOf([NOTE, ...rows.map(([title]) => ({ kind: 'markdown', title, text: '- The borrower pays.\n- One letter.' })), pick('One?')]));
    assert.deepEqual(leads(document).slice(1).map(([kind, title, said, open]) => [title, kind, said, open]), rows.map(([title, kind]) => [title, kind, kind === 'row' ? '2 points' : 2, kind !== 'row']));

    const texts = [
      ['**Defaults, comment to veto:**\n\n- One letter.', 'text'], ['Each stands unless you object.', 'text'], ['The library vetoed it.', 'text'], ['Mechanism fixes taken for you.', 'row'], ['Your comment is fixed.', 'row'],
    ];
    const said = page(boardOf([NOTE, ...texts.map(([text]) => ({ kind: 'markdown', title: 'Tree status', text })), { kind: 'code', title: 'The check', text: '// a comment to the reader' }, pick('One?')]));
    assert.deepEqual(leads(said).slice(1).map(([kind, title, , open]) => [kind, title, open]), [...texts.map(([, kind]) => [kind, 'Tree status', kind === 'text']), ['row', 'The check', false]]);
  });

  // Which of the two headings is drawn is measured in Chrome (test/browser-check-question-page.mjs).
  await check('the round\'s own title, its work left out, stands ready over an opening text with no heading, a long text is never cut, and a list or a table it opens on makes no line', () => {
    const heading = document => document.querySelectorAll('.lead-title, .lead-open .card-title').map(h => h.textContent);
    for (const [text, line] of [['A lost book. It costs.', 'A lost book.'], [`${'A book is late. '.repeat(400)}`, 'A book is late.'], ['- one\n- two', undefined], ['| a |\n|---|\n| 1 |', undefined], ['**Decided**\n\n1. One.', undefined]]) {
      const document = page(boardOf([{ kind: 'markdown', text }, pick('One?')], 'Shelves: what a lost book costs'));
      assert.deepEqual([heading(document), document.querySelector('.lead-line')?.textContent, document.querySelectorAll('.fold-toggle').length, document.querySelector('.ask-to').textContent], [['What a lost book costs'], line, 0, 'To the question'], text.slice(0, 20));
    }
  });

  await check('the outline\'s name of a closed row opens it, and an amend leaves it open and counts the questions anew', () => {
    const board = boardOf([pick('Before?')]);
    addRound(board, { title: 'Shelves: a lost book', blocks: [...ROADS, pick('One?')] });
    const { document, window, es } = loadBoardWithEventSource(renderBoardPage(board));
    window.scrollTo = () => {};
    stepTo(document, 1);
    click(document.querySelectorAll('.outline-part').find(p => p.textContent === 'Smaller'));
    const rows = () => leads(document).filter(([kind]) => kind === 'row').map(([, name, , open]) => [name, open]);
    assert.deepEqual([onScreen(document), rows()], ['lead', [['Smaller', true], ['What breaks', false], ['The check', false]]]);
    const { id } = board.blocks.find(b => b.title === 'Smaller');
    es.dispatch('round', JSON.stringify(buildRoundPushPayload(board, 2, 'amend', amendRound(board, { blocks: [{ kind: 'markdown', id, title: 'Smaller still', text: 'One.' }, pick('Two?')] }).blockIds)));
    assert.deepEqual([rows()[0], roundOnScreen(document).querySelector('.ask-to').textContent], [['Smaller still', true], 'To the 2 questions']);
  });

  await check('a question shows its pictures by name: what its context holds first, then its options, then Today, which is no option; one with neither has no pane', () => {
    const document = page(boardOf([DESIGNS, CONTEXT, pick('Plain?')]));
    const designs = question(document, 'Which shelf page?');
    assert.deepEqual(names(designs), ['Rows', 'Covers', 'Today']);
    assert.deepEqual(designs.querySelectorAll('[data-choice]').map(o => o.getAttribute('data-choice')), ['Rows', 'Covers', 'Neither'], 'three options, Today not among them');
    const today = designs.querySelectorAll('.ask-picture').at(-1);
    assert.equal(today.hasAttribute('data-option'), false);
    assert.ok(today.querySelector('iframe').getAttribute('srcdoc').includes('The page as it is'));

    const context = question(document, 'When is a book lost?');
    assert.deepEqual(names(context), ['The three cases', 'Code', 'How a loan ends', 'Before', 'After']);
    const both = boardOf([{ ...DESIGNS, prompt: 'Both?', context: CONTEXT.context.slice(0, 2) }]);
    assert.deepEqual(names(question(page(both), 'Both?')), ['The three cases', 'Code', 'Rows', 'Covers', 'Today']);
    assert.deepEqual(['.ask-pane', '.ask-tab'].map(sel => question(document, 'Plain?').querySelectorAll(sel).length), [0, 0]);
    assert.equal(question(document, 'Plain?').classList.contains('has-pictures'), false);
  });

  await check('a post\'s `today` is an html block like an option\'s, stored under an id of its own and found with the question\'s pictures; any other kind is refused, naming the question', () => {
    const board = boardOf([{ ...DESIGNS, id: 'q7' }]);
    const [q] = board.blocks;
    assert.deepEqual([q.today.kind, q.today.html, typeof q.today.sha, new Set([...q.options.flatMap(o => (o.block ? [o.block.id] : [])), q.today.id]).size], ['html', DESIGNS.today.html, 'string', 3]);
    assert.equal(findBlock(board, q.today.id), q.today);
    assert.deepEqual(roundFacts(board.rounds, board.blocks, board.blocks)[0].pictures.map(p => p.name), ['Rows', 'Covers', 'Today']);
    assert.equal('today' in boardOf([pick('Plain?')]).blocks[0], false, 'and absent where none was sent');
    for (const today of [{ kind: 'markdown', text: 'as it is' }, 'a page', []]) {
      assert.throws(() => boardOf([pick('Which?', { today })]), /question q1: `today` must be an html block/, JSON.stringify(today));
    }
  });

  await check('a question is in the document as it reads on a phone: what is asked, its pictures, then its options, its note and the way on', () => {
    const q = question(page(boardOf([DESIGNS])), 'Which shelf page?');
    const order = [...q.querySelectorAll('*')];
    const at = ['.question-prompt', '.ask-tab', '.ask-picture', '[data-choice]', '[data-note-for]', '.ask-move'].map(sel => order.indexOf(q.querySelector(sel)));
    assert.equal(at.includes(-1), false, 'setup: each is there');
    assert.deepEqual(at, [...at].sort((a, b) => a - b));
  });

  await check('one picture is shown at a time: picking an option shows its picture, showing one picks nothing, and an option without a picture leaves the one on screen', () => {
    const document = page(boardOf([DESIGNS, { ...CONTEXT, widget: 'multi' }, pick('Which call?', { options: [{ label: 'Short', preview: 'find(id)' }, { label: 'Long', preview: 'https://example.com/long.png' }] })]));
    const designs = question(document, 'Which shelf page?');
    const picked = () => designs.querySelectorAll('.selected').map(o => o.getAttribute('data-choice'));
    const option = label => designs.querySelectorAll('[data-choice]').find(o => o.getAttribute('data-choice') === label);
    assert.deepEqual([shown(designs), picked()], ['Rows', []]);
    show(designs, 'Today');
    assert.deepEqual([shown(designs), picked()], ['Today', []]);
    click(option('Covers'));
    assert.deepEqual([shown(designs), picked()], ['Covers', ['Covers']]);
    show(designs, 'Rows');
    assert.deepEqual([shown(designs), picked()], ['Rows', ['Covers']]);
    click(option('Neither'));
    assert.deepEqual([shown(designs), picked()], ['Rows', ['Neither']]);

    stepTo(document, 3);
    const call = question(document, 'Which call?');
    assert.deepEqual([names(call), shown(call)], [['Short', 'Long'], 'Short']);
    click(call.querySelectorAll('.choice-single')[1]);
    assert.equal(shown(call), 'Long');
    assert.equal(call.querySelectorAll('.choice-single pre, .choice-single img').length, 0, 'a snippet or an image is beside the options, never in one');
  });

  await check('every widget is answered on its page: the bar shows each pick, Send how many are answered, and Send posts them all in order', () => {
    const board = boardOf([
      pick('Single?'),
      { kind: 'question', prompt: 'Multi?', widget: 'multi', options: [{ label: 'A' }, { label: 'B' }, { label: 'C' }] },
      { kind: 'question', prompt: 'Text?', widget: 'text' },
      { kind: 'question', prompt: 'Rank?', widget: 'rank', options: [{ label: 'First' }, { label: 'Second' }] },
      DESIGNS,
      pick('Later?', { explainer: 'It can wait.' }),
    ]);
    const document = page(board);
    assert.deepEqual([bar(document), sendBtn(document).textContent], [['1', '2', '3', '4 First', '5', '6'], 'Send 1 of 6'], 'a rank shows an order, so it is answered');
    answerSingle(question(document, 'Single?'), 'No');
    move(document, 1);
    const multi = question(document, 'Multi?').querySelectorAll('.choice-multi');
    click(multi[0]);
    assert.equal(bar(document)[1], '2 A');
    click(multi[2]);
    move(document, 1);
    const text = question(document, 'Text?').querySelector('textarea[data-answer-for]');
    text.value = 'Because.';
    text.dispatchEvent(new StandInEvent('input'));
    move(document, 1);
    click(question(document, 'Rank?').querySelectorAll('.rank-move').find(b => !b.disabled && b.getAttribute('data-move') === 'up'));
    move(document, 1);
    click(question(document, 'Which shelf page?').querySelectorAll('[data-choice]')[1]);
    const note = question(document, 'Which shelf page?').querySelector('[data-note-for]');
    note.value = 'With dates.';
    note.dispatchEvent(new StandInEvent('input'));
    move(document, 1);
    assert.equal(sendBtn(document).classList.contains('all-answered'), false);
    deferBlock(question(document, 'Later?'));
    assert.deepEqual([bar(document), sendBtn(document).textContent, sendBtn(document).classList.contains('all-answered')],
      [['1 No', '2 2 picked', '3 Written', '4 Second', '5 Covers', '6 Deferred'], 'Send 6 of 6', true]);

    const [post] = withFetchCapture(() => click(sendBtn(document)));
    assert.deepEqual(post.body.answers.map(a => [a.status, a.choice, a.note]), [
      ['answered', 'No', ''], ['answered', ['A', 'C'], ''], ['answered', 'Because.', ''], ['answered', ['Second', 'First'], ''], ['answered', 'Covers', 'With dates.'], ['deferred', null, ''],
    ]);
  });

  await check('a sent round reads the same way, one question at a time with its pick\'s picture and its pick in the bar, and takes no answer; so does a saved page', () => {
    const board = boardOf([DESIGNS, pick('Then?')]);
    const [designs] = board.blocks;
    applySubmit(board, { action: 'send', answers: [{ id: designs.id, status: 'answered', choice: 'Covers', note: '' }], comments: [] }, 1);
    for (const opts of [{}, { protocol: 'file:' }]) {
      const document = page(board, opts);
      const q = question(document, 'Which shelf page?');
      assert.deepEqual([onScreen(document), shown(q), bar(document)], ['Which shelf page?', 'Covers', ['1 Covers', '2']]);
      show(q, 'Today');
      move(document, 1);
      assert.equal(onScreen(document), 'Then?');
      assert.deepEqual(foot(document), ['Back'], 'nothing to send');
      stepTo(document, 1);
      assert.equal(shown(q), 'Today');
      assert.equal(q.querySelectorAll('.choice-single, textarea, .btn-defer').every(el => el.disabled), true);
      assert.equal(resolveComputedProperty(styles, sendBtn(document), true, 'display'), 'none');
    }
  });

  await check('a jump lands on its question: an address, the questions left, a Send that stops, and Cmd+Enter from a note', () => {
    const board = boardOf([NOTE, pick('One?'), pick('Two?'), { ...DESIGNS, prompt: 'Three?' }]);
    const three = board.blocks.at(-1);
    const addressed = page(board, { location: { protocol: 'http:', hash: `#question:1:${three.id}` } });
    addressed.defaultView.dispatchEvent(new StandInEvent('load'));
    assert.equal(onScreen(addressed), 'Three?', 'the address of a question');

    const document = page(board);
    answerSingle(question(document, 'One?'), 'Yes');
    click(document.getElementById('questions-left-pill'));
    assert.equal(onScreen(document), 'Two?', 'the first left');
    stepTo(document, 1);
    withFetchCapture(() => click(sendBtn(document)));
    assert.equal(onScreen(document), 'Two?', 'the first unanswered');
    assert.equal(question(document, 'Two?').classList.contains('flagged'), true);
    assert.equal(sendBtn(document).textContent, '2 questions unanswered — send anyway?');
    move(document, 1);
    assert.deepEqual([onScreen(document), sendBtn(document).textContent], ['Three?', 'Send 1 of 3'], 'going on takes the question back');
    stepTo(document, 1);
    key(document, question(document, 'One?').querySelector('[data-note-for]'), 'Enter', { metaKey: true });
    assert.equal(onScreen(document), 'Two?');
    assert.equal(document.activeElement, question(document, 'Two?').querySelector('[data-note-for]'));
  });

  await check('a Send stopped by a comment never added shows the question and the picture it was typed on', () => {
    const document = page(boardOf([pick('One?'), DESIGNS]));
    const designs = question(document, 'Which shelf page?');
    answerSingle(question(document, 'One?'), 'Yes');
    click(designs.querySelectorAll('[data-choice]')[0]);
    const today = designs.querySelectorAll('.ask-picture').at(-1);
    show(designs, 'Today');
    pressByKeyboard(designs.querySelector('.ask-tabs .comment-btn'));
    show(designs, 'Rows');
    today.querySelector('.comment-form input[type=text]').value = 'keep the search';
    assert.deepEqual([onScreen(document), shown(designs)], ['One?', 'Rows'], 'setup: another question, another picture');
    const posts = withFetchCapture(() => click(sendBtn(document)));
    assert.deepEqual([posts.length, onScreen(document), shown(designs)], [0, 'Which shelf page?', 'Today']);
  });

  await check('comment mode shows, moves and picks as ever', () => {
    const document = page(boardOf([DESIGNS, pick('Then?')]));
    enableCommentMode(document);
    const designs = question(document, 'Which shelf page?');
    show(designs, 'Covers');
    click(designs.querySelectorAll('[data-choice]')[0]);
    assert.deepEqual([shown(designs), designs.querySelectorAll('.selected').map(o => o.getAttribute('data-choice'))], ['Rows', ['Rows']]);
    move(document, 1);
    assert.equal(onScreen(document), 'Then?');
    move(document, -1);
    click(document.getElementById('questions-left-pill'));
    assert.deepEqual([onScreen(document), document.body.classList.contains('comment-mode')], ['Then?', true]);
  });

  await check('the pane\'s one Comment button, beside Full size, is there while the picture in view is a mock or a diagram, from the first paint on, and gone on text, code and an image', () => {
    const board = boardOf([CONTEXT]);
    const button = q => q.querySelectorAll('.ask-pane .comment-btn');
    const served = parseHTML(renderBoardPage(board)).querySelector('.ask-question');
    assert.deepEqual(button(served).map(b => b.hasAttribute('hidden')), [true], 'it opens on a text');
    const q = question(page(board), CONTEXT.prompt);
    assert.deepEqual(q.querySelector('.ask-tabs').children.slice(-2), [button(q)[0], q.querySelector('.ask-full')]);
    const seen = names(q).map(name => { show(q, name); return [name, drawn(button(q)[0])]; });
    assert.deepEqual(seen, [['The three cases', false], ['Code', false], ['How a loan ends', true], ['Before', true], ['After', true]]);
    assert.equal(question(page(boardOf([{ ...pick('Plain?'), context: [NOTE] }])), 'Plain?').querySelectorAll('.comment-btn').length, 0);
  });

  await check('a round pushed while Comment is on shows its buttons pressed', () => {
    const board = boardOf([DESIGNS]);
    const { document, es } = loadBoardWithEventSource(renderBoardPage(board));
    click(document.querySelector('.ask-tabs .comment-btn'));
    const n = addRound(board, { title: 'Next', blocks: [CONTEXT, mock('Alone')] });
    es.dispatch('round', JSON.stringify(buildRoundPushPayload(board, n, 'new-round', board.blocks.filter(b => b.round === n).map(b => b.id))));
    assert.deepEqual(document.querySelectorAll('.comment-btn').map(b => b.getAttribute('aria-pressed')), ['true', 'true', 'true']);
  });

  await check('an amend and a round arriving keep the question and the picture on screen; a reader who has answered nothing on a round nobody waits for follows the new one', () => {
    const board = boardOf([NOTE, pick('One?'), DESIGNS]);
    const { document, es } = loadBoardWithEventSource(renderBoardPage(board));
    stepTo(document, 2);
    show(question(document, 'Which shelf page?'), 'Today');
    const push = (mode, round, ids) => es.dispatch('round', JSON.stringify(buildRoundPushPayload(board, round, mode, ids)));
    const id = board.blocks.at(-1).id;
    push('amend', 1, amendRound(board, { blocks: [{ ...DESIGNS, id, explainer: 'Now with a reason.' }, pick('Three?')] }).blockIds);
    const designs = question(document, 'Which shelf page?');
    assert.deepEqual([onScreen(document), shown(designs), bar(document)], ['Which shelf page?', 'Today', ['Read first', '1', '2', '3']]);
    assert.deepEqual(foot(document), ['Back', 'Next'], 'no longer the last');
    stepTo(document, 3);
    assert.deepEqual(foot(document), ['Back', 'Send']);
    stepTo(document, 2);
    assert.ok(designs.querySelector('.question-explainer'), 'setup: the amended question');

    const arrive = title => { const n = addRound(board, { title, blocks: [pick(`${title}?`)] }); push('new-round', n, board.blocks.filter(b => b.round === n).map(b => b.id)); };
    arrive('Second');
    assert.deepEqual([roundOnScreen(document).getAttribute('data-round'), onScreen(document)], ['1', 'Which shelf page?']);

    const left = boardOf([pick('Left?')]);
    abandonOpenRounds(left);
    left.rounds[0].awaited = false;
    const idle = loadBoardWithEventSource(renderBoardPage(left));
    const n = addRound(left, { title: 'Next', blocks: [pick('Next?')] });
    idle.es.dispatch('round', JSON.stringify(buildRoundPushPayload(left, n, 'new-round', [left.blocks.at(-1).id])));
    assert.equal(onScreen(idle.document), 'Next?');
  });

  await check('an amend that makes the round a go page reads the page again, and one that leaves it asking does not', () => {
    for (const [more, reloads] of [[pick('Build it?', { action: 'fire' }), 1], [pick('Another?'), 0]]) {
      const board = boardOf([pick('One?')]);
      const location = { protocol: 'http:', count: 0, reload() { this.count++; } };
      const { es } = loadBoardWithEventSource(renderBoardPage(board), { location });
      es.dispatch('round', JSON.stringify(buildRoundPushPayload(board, 1, 'amend', amendRound(board, { blocks: [more] }).blockIds)));
      assert.equal(location.count, reloads, more.prompt);
    }
  });

  await check('an amend that makes the round another kind of page reads it again only once the browser holds what is picked there, never while this tab alone does', () => {
    for (const [storage, reloads] of [[undefined, 0], [new StandInLocalStorage(), 1]]) {
      const board = boardOf([pick('One?')]);
      const location = { protocol: 'http:', count: 0, reload() { this.count++; } };
      const { document, es } = loadBoardWithEventSource(renderBoardPage(board), { location, storage });
      answerSingle(document.querySelector('.question-block'), 'Yes');
      es.dispatch('round', JSON.stringify(buildRoundPushPayload(board, 1, 'amend', amendRound(board, { blocks: [pick('Build it?', { action: 'fire' })] }).blockIds)));
      assert.equal(location.count, reloads);
    }
  });

  await check('an amend that makes the round another kind of page waits for a picture being pasted there, and reads it again once the browser holds it', async () => {
    const reader = globalThis.FileReader;
    let land;
    globalThis.FileReader = class { readAsDataURL() { land = () => { this.result = 'data:image/png;base64,iVBORw0KGgo='; this.onload(); }; } };
    try {
      const board = boardOf([pick('One?')]);
      const location = { protocol: 'http:', count: 0, reload() { this.count++; } };
      let keep;
      const indexedDB = { open() {
        const opening = {};
        queueMicrotask(() => {
          opening.result = { close() {}, transaction() {
            const tx = { objectStore: () => ({ put() { keep = () => tx.oncomplete(); }, getAllKeys: () => ({}) }) };
            return tx;
          } };
          opening.onsuccess();
        });
        return opening;
      } };
      const { document, es } = loadBoardWithEventSource(renderBoardPage(board), { location, storage: new StandInLocalStorage(), indexedDB });
      document.querySelector('.question-block [data-note-for]').dispatchEvent(new StandInEvent('paste', { clipboardData: { files: [new File(['x'], 'shot.png', { type: 'image/png' })] } }));
      es.dispatch('round', JSON.stringify(buildRoundPushPayload(board, 1, 'amend', amendRound(board, { blocks: [pick('Build it?', { action: 'fire' })] }).blockIds)));
      assert.equal(location.count, 0, 'the picture is still being read');
      land();
      await flush();
      assert.equal(location.count, 0, 'and then written');
      keep();
      await flush();
      assert.equal(location.count, 1);
    } finally {
      globalThis.FileReader = reader;
    }
  });

  for (const [what, blocks, amend, button] of [
    ['a question round', [pick('One?')], pick('Build it?', { action: 'fire' }), '#send-btn'],
    ['a full-page mock', [mock('a page')], pick('One?'), '.page-send-btn'],
  ]) {
    await check(`an amend that makes ${what} another kind of page waits while its Send is out, and reads it again once that Send has failed`, async () => {
      const board = createBoard({ title: 'Shelves', blocks, wait: true });
      const location = { protocol: 'http:', count: 0, reload() { this.count++; } };
      const { document, es } = loadBoardWithEventSource(renderBoardPage(board), { location, storage: new StandInLocalStorage() });
      await withSendClock(call => {
        if (call.method !== 'POST') throw new Error('no daemon');
        es.dispatch('round', JSON.stringify(buildRoundPushPayload(board, 1, 'amend', amendRound(board, { blocks: [amend] }).blockIds)));
        assert.equal(location.count, 0, 'the Send is out');
        return { ok: false, status: 500, json: async () => ({}) };
      }, async clock => {
        const btn = document.querySelector(button);
        click(btn);
        if (!clock.posts.length) click(btn);
        await flush();
        assert.equal(clock.posts.length, 1, 'setup failure: Send must post once');
      });
      assert.equal(location.count, 1);
    });
  }

  await check('an amend that makes the round another kind of page reads it again after an Add held for a picture that could not be read', async () => {
    const reader = globalThis.FileReader;
    let fail;
    globalThis.FileReader = class { readAsDataURL() { fail = () => this.onerror(); } };
    try {
      const board = boardOf([pick('One?'), mock('a')]);
      const location = { protocol: 'http:', count: 0, reload() { this.count++; } };
      const { document, es } = loadBoardWithEventSource(renderBoardPage(board), { location, storage: new StandInLocalStorage() });
      const form = document.querySelector('.comment-form');
      const field = form.querySelector('input[type=text]');
      field.value = 'a remark';
      field.dispatchEvent(new StandInEvent('paste', { clipboardData: { files: [new File(['x'], 'shot.png', { type: 'image/png' })] } }));
      form.dispatchEvent(new StandInEvent('submit'));
      es.dispatch('round', JSON.stringify(buildRoundPushPayload(board, 1, 'amend', amendRound(board, { blocks: [pick('Build it?', { action: 'fire' })] }).blockIds)));
      assert.equal(location.count, 0, 'the picture is still being read');
      fail();
      await flush();
      assert.deepEqual([document.querySelectorAll('.comment-pending').length, location.count], [1, 1]);
    } finally {
      globalThis.FileReader = reader;
    }
  });

  await check('an amend that names a round read as a go page, or names a page the other one, reads the page again; one that repeats the name does not', () => {
    const FIRE = pick('Build it?', { action: 'fire' });
    for (const [was, named, reloads] of [[null, 'go', 1], ['go', 'landing', 1], ['go', 'go', 0]]) {
      const board = boardOf([{ ...NOTE, ...(was ? { page: was } : {}) }, FIRE]);
      const location = { protocol: 'http:', count: 0, reload() { this.count++; } };
      const { es } = loadBoardWithEventSource(renderBoardPage(board), { location });
      es.dispatch('round', JSON.stringify(buildRoundPushPayload(board, 1, 'amend', amendRound(board, { blocks: [{ ...NOTE, id: board.blocks[0].id, page: named }] }).blockIds)));
      assert.equal(location.count, reloads, `${was} named ${named}`);
    }
  });

  await check('an amend missed while the stream was down that only names the page reads it again on the reconnect, and a reconnect that missed no name does not', async () => {
    const original = { fetch: globalThis.fetch, parser: globalThis.DOMParser };
    globalThis.DOMParser = class { parseFromString(text) { return parseHTML(text); } };
    try {
      for (const [named, reloads] of [['go', 1], [null, 0]]) {
        const board = boardOf([NOTE, pick('Build it?', { action: 'fire' })]);
        const location = { protocol: 'http:', count: 0, reload() { this.count++; } };
        const { es } = loadBoardWithEventSource(renderBoardPage(board), { location });
        amendRound(board, { blocks: [{ ...NOTE, id: board.blocks[0].id, ...(named ? { page: named } : {}) }] });
        let reads = 0;
        globalThis.fetch = async url => { if (String(url).endsWith('?stages=held')) reads++; return { ok: true, status: 200, text: async () => renderBoardPage(board) }; };
        connectStream(es, 'another version');
        await flush();
        assert.deepEqual([reads, location.count], [1, reloads], String(named));
      }
    } finally {
      globalThis.fetch = original.fetch;
      globalThis.DOMParser = original.parser;
    }
  });

  await check('an amend to a round off screen leaves the reader where they are, and that round is read again when they open it, by its address', () => {
    const board = boardOf([pick('One?')]);
    addRound(board, { title: 'Two', blocks: [pick('Two?')], wait: true });
    const location = { protocol: 'http:', hash: '', count: 0, reload() { this.count++; } };
    const { document, window, es } = loadBoardWithEventSource(renderBoardPage(board), { location });
    window.history = new StandInHistory(location);
    click(document.querySelector('.outline-nav a[data-round="1"]'));
    es.dispatch('round', JSON.stringify(buildRoundPushPayload(board, 2, 'amend', amendRound(board, { blocks: [pick('Build it?', { action: 'fire' })] }).blockIds)));
    assert.deepEqual([location.count, roundOnScreen(document).getAttribute('data-round')], [0, '1']);
    click(document.querySelector('.outline-nav a[data-round="2"]'));
    assert.deepEqual([location.count, location.hash], [1, '#round:2']);
  });

  await check('a round arriving takes no go page from a reader with a pick, a note or a comment being typed on it, and takes one that holds nothing', () => {
    const holds = {
      nothing: () => {},
      'a pick': document => answerSingle(document.querySelector('.question-block'), 'Yes'),
      'a note': document => { const box = document.querySelector('[data-note-for]'); box.value = 'after lunch'; box.dispatchEvent(new StandInEvent('input')); },
      'a comment not added': document => { document.querySelector('.comment-form input[type=text]').value = 'keep the search'; },
    };
    for (const [what, hold] of Object.entries(holds)) {
      const board = boardOf([mock('a shelf'), NOTE, pick('Build it?', { action: 'fire' })]);
      const { document, es } = loadBoardWithEventSource(renderBoardPage(board));
      hold(document);
      const n = addRound(board, { title: 'Next', blocks: [pick('Next?')] });
      es.dispatch('round', JSON.stringify(buildRoundPushPayload(board, n, 'new-round', [board.blocks.at(-1).id])));
      assert.equal(roundOnScreen(document).getAttribute('data-round'), what === 'nothing' ? '2' : '1', what);
    }
  });

  await check('a reload in the same tab comes back to the question and the picture it left, and a new tab starts from the top', () => {
    const board = boardOf([NOTE, pick('One?'), DESIGNS]);
    const session = new StandInLocalStorage();
    const first = page(board, { session });
    stepTo(first, 2);
    show(question(first, 'Which shelf page?'), 'Today');
    const again = page(board, { session });
    assert.deepEqual([onScreen(again), shown(question(again, 'Which shelf page?'))], ['Which shelf page?', 'Today']);
    assert.equal(onScreen(page(board, { session: new StandInLocalStorage() })), 'lead');
  });

  await check('a downloaded round stacks its questions, each picture under its name, with no way between them', async () => {
    const original = { create: URL.createObjectURL, timeout: globalThis.setTimeout, parser: globalThis.DOMParser };
    const saved = [];
    globalThis.DOMParser = class { parseFromString(text) { return parseHTML(text); } };
    URL.createObjectURL = blob => { saved.push(blob); return `blob:stub/${saved.length}`; };
    globalThis.setTimeout = (fn, ms, ...rest) => (ms >= 1000 ? 0 : original.timeout(fn, ms, ...rest));
    try {
      const document = page(boardOf([NOTE, { kind: 'markdown', title: 'Smaller', text: 'The stamp.' }, { ...CONTEXT, context: CONTEXT.context.filter(c => c.kind !== 'mermaid') }, pick('Then?')]));
      const create = document.createElement.bind(document);
      document.defaultView.console = console;
      document.createElement = tag => Object.assign(create(tag), tag === 'a' ? { click() {} } : {});
      click(document.querySelector('.head-download'));
      await waitFor(() => saved.length, { what: 'the round\'s file' });
      const file = parseHTML(await saved[0].text());
      assert.deepEqual(file.querySelectorAll('.question-prompt').map(p => [p.textContent, drawn(p)]), [['When is a book lost?', true], ['Then?', true]]);
      assert.deepEqual(file.querySelectorAll('.ask-picture-name').map(p => [p.textContent, drawn(p)]), ['The three cases', 'Code', 'Before', 'After'].map(n => [n, true]));
      assert.equal(file.querySelectorAll('button, .ask-tabs, .ask-foot').length, 0);
      assert.deepEqual(file.querySelectorAll('.lead-more').map(row => [row.hasAttribute('open'), row.querySelector('.card-title').textContent, row.querySelector('.lead-in').textContent.trim()]), [[true, 'Smaller', 'The stamp.']], 'a closed row is saved open');
    } finally {
      URL.createObjectURL = original.create;
      globalThis.setTimeout = original.timeout;
      globalThis.DOMParser = original.parser;
    }
  });

  await check('an outline shrunk for a question page is wide again on a page that asks nothing, and the reader\'s own choice is untouched', () => {
    const board = boardOf([mock('a'), NOTE]);
    addRound(board, { title: 'Asks', blocks: [pick('Which?')] });
    const storage = new StandInLocalStorage();
    const { document, es } = loadBoardWithEventSource(renderBoardPage(board), { storage });
    const sent = b => { applySubmit(b, { action: 'send', answers: [], comments: [] }, 2); return buildSubmittedPushPayload(b, 2); };
    const slim = () => document.documentElement.getAttribute('data-outline');
    assert.equal(slim(), 'slim');
    click(document.querySelector('.outline-nav a[data-round="1"]'));
    assert.deepEqual([slim(), storage.getItem('cb-outline')], [null, null]);
    click(document.querySelector('.outline-nav a[data-round="2"]'));
    click(document.querySelector('.outline-shrink'));
    answerSingle(question(document, 'Which?'), 'Yes');
    es.dispatch('submitted', JSON.stringify(sent(board)));
    assert.equal(slim(), null, 'and one widened beside the question stays wide');
  });

  // --- where a Send leads back to ---

  /** Presses `button` on round `n` of `document` and lets the second after its Send pass. */
  async function sendAndWait(document, board, n, button = 'send-btn', action = 'send') {
    await withSendClock(() => sentAnswer(board, n, action), async clock => {
      const btn = document.getElementById(button);
      click(btn);
      if (btn.classList.contains('warn')) click(btn);
      await flush();
      assert.equal(clock.posts.length, 1, 'setup: it went out');
      clock.elapse(900);
      assert.equal(roundOnScreen(document).getAttribute('data-round'), String(n), 'the page says it was sent for about a second');
      clock.elapse(200);
    });
  }
  const threeWaiting = () => {
    const board = boardOf([mock('commented'), pick('One?')]);
    addRound(board, { title: 'Two', blocks: [pick('Two?')], wait: true });
    addRound(board, { title: 'Three', blocks: [pick('Three?')], wait: true });
    return board;
  };
  /** The tab's storage after `visits`, each a page of the board left for the next. */
  const after = (visits, session = new StandInLocalStorage()) => {
    for (const visit of visits) {
      if (typeof visit === 'string') {
        const [pathname, search = ''] = visit.split(/(?=\?)/);
        loadBoard('<p></p>', { session, location: { pathname, search }, script: cameFromScript }).defaultView.dispatchEvent(new StandInEvent('pagehide'));
      } else page(visit, { session }).defaultView.dispatchEvent(new StandInEvent('pagehide'));
    }
    return session;
  };

  const board = threeWaiting();
  const other = threeWaiting();
  for (const [what, visits, want] of [
    ['no view of the board', [], '/'],
    ['Flow', ['/'], '/'],
    ['Boards, its search kept', ['/', '/boards?q=lost'], '/boards?q=lost'],
    ['a mission\'s front page', ['/track/SHELF/front'], '/track/SHELF/front'],
    ['another board, on the round it showed', ['/boards', other], `/b/${other.id}#round:3`],
    ['Boards, then a reload', ['/boards', board, board], '/boards'],
    ['an address another site would answer, which is none', ['/boards', '//shelf.example/boards'], '/boards'],
  ]) {
    await check(`Send and Discuss go back to where the round was opened from, ${what}, with other rounds waiting and a comment queued on one`, async () => {
      for (const [button, action] of [['send-btn', 'send'], ['discuss-btn', 'discuss']]) {
        const location = { protocol: 'http:' };
        // What waits is kept, so the page may leave it (test/check-drafts.mjs holds the rest).
        const document = page(board, { location, session: after(visits), storage: new StandInLocalStorage() });
        const form = document.querySelector('.round[data-round="1"] .comment-form');
        form.querySelector('input[type=text]').value = 'not sent yet';
        form.dispatchEvent(new StandInEvent('submit'));
        await sendAndWait(document, board, 3, button, action);
        assert.equal(location.href, want, action);
      }
    });
  }

  await check('a round opened from another round goes back to that one, its answer still there, and that one on to where the tab came from', async () => {
    const location = { protocol: 'http:' };
    const document = page(board, { location, session: after(['/boards']) });
    answerSingle(question(document, 'Three?'), 'Yes');
    click(document.querySelector('.outline-nav a[data-round="2"]'));
    await sendAndWait(document, board, 2);
    assert.deepEqual([roundOnScreen(document).getAttribute('data-round'), location.href, bar(document)], ['3', undefined, ['1 Yes']]);
    await sendAndWait(document, board, 3);
    assert.equal(location.href, '/boards');
  });

  await check('a round opened from another, left unsent and opened again from Flow, goes back to Flow', async () => {
    const session = after(['/boards']);
    const first = page(board, { session });
    for (const n of [2, 3]) click(first.querySelector(`.outline-nav a[data-round="${n}"]`));
    first.defaultView.dispatchEvent(new StandInEvent('pagehide'));
    after(['/'], session);
    const location = { protocol: 'http:' };
    const document = page(board, { location, session });
    await sendAndWait(document, board, 3);
    assert.deepEqual([roundOnScreen(document).getAttribute('data-round'), location.href], ['3', '/']);
  });

  await check('no way back leads to a round just sent: a board opened from another goes back to it, and that one on to where it was opened from', async () => {
    const session = after(['/boards', board]);
    const [opened, came] = [{ protocol: 'http:' }, { protocol: 'http:' }];
    const document = page(other, { location: opened, session });
    await sendAndWait(document, other, 3);
    assert.equal(opened.href, `/b/${board.id}#round:3`);
    document.defaultView.dispatchEvent(new StandInEvent('pagehide'));
    await sendAndWait(page(board, { location: came, session }), board, 3);
    assert.equal(came.href, '/boards');
  });

  await check('a key press in an answer searches the document as often on a round of eight questions as on one of four', () => {
    const searches = n => {
      const document = page(boardOf(Array.from({ length: n }, (_, i) => ({ kind: 'question', prompt: `Why ${i + 1}?`, widget: 'text', options: [] }))));
      const field = question(document, 'Why 1?').querySelector('[data-answer-for]');
      const all = document.querySelectorAll.bind(document);
      let count = 0;
      document.querySelectorAll = sel => { count++; return all(sel); };
      field.value = 'because';
      field.dispatchEvent(new StandInEvent('input'));
      return count;
    };
    assert.ok(searches(4) > 0, 'setup failure: a key press must repaint the chips');
    assert.equal(searches(8), searches(4));
  });
}

await runMain('check-question-page', main);
