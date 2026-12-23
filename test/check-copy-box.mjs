// Two things about what a round draws: a picture stands in at most one drawn box, and
// every piece of code has a button that copies its exact text. The boxes are read off the
// real stylesheet through the stand-in's cascade, which matches no `>` and no `:hover`;
// test/browser-check-strip.mjs measures a strip in Chrome.

import assert from 'node:assert/strict';
import { applySubmit, createBoard } from '../src/board.mjs';
import { renderBoardPage, renderRefusalPage } from '../src/render.mjs';
import { styles } from '../src/styles.mjs';
import { parseHTML, resolveComputedProperty, StandInEvent } from './dom-stand-in.mjs';
import { check, flush, pageHarness, runMain } from './support.mjs';

const PAGE = { kind: 'html', html: '<p>a page</p>' };
const GRAPH = { kind: 'mermaid', text: 'flowchart LR\n  a --> b' };
const IMAGE = { kind: 'markdown', text: 'Before ![a shot](https://example.com/shot.png) after.' };
const FENCED_GRAPH = { kind: 'markdown', text: 'The flow:\n\n```mermaid\nflowchart LR\n  a --> b\n```' };
const compare = (left, right) => ({ kind: 'compare', left: { label: 'Today', block: left }, right: { label: 'After', block: right } });
const variants = (...blocks) => ({
  kind: 'question', prompt: 'Which?', widget: 'choose-between-rendered-variants',
  options: blocks.map((block, i) => ({ label: `Option ${i + 1}`, block })),
});
const asks = (more = {}) => ({ kind: 'question', prompt: 'Right?', widget: 'single', options: [{ label: 'Option 1' }, { label: 'Option 2' }], ...more });

const PICTURES = [
  ['an embedded page', PAGE, 1],
  ['the two pages of a comparison', compare(PAGE, PAGE), 2],
  ['the two diagrams of a comparison', compare(GRAPH, GRAPH), 2],
  ['a diagram', GRAPH, 1],
  ['a diagram fenced in text', FENCED_GRAPH, 1],
  ['a strip\'s screens and their Before', { kind: 'strip', title: 'Pictures', shots: [{ title: 'One', after: PAGE, before: PAGE }, { title: 'Two', after: PAGE }] }, 3],
  ['options drawn as pages', variants(PAGE, PAGE), 2],
  ['options drawn as comparisons of pages', variants(compare(PAGE, PAGE), PAGE), 3],
  ['options drawn as diagrams', variants(GRAPH, compare(GRAPH, GRAPH)), 3],
  ['a page in a question\'s context', asks({ context: [PAGE] }), 1],
  ['a comparison of pages in a question\'s context', asks({ context: [compare(PAGE, PAGE)] }), 2],
  ['a diagram in a question\'s context', asks({ context: [GRAPH] }), 1],
  ['a comparison of diagrams in a question\'s context', asks({ context: [compare(GRAPH, GRAPH)] }), 2],
  ['an image in a question\'s context', asks({ context: [IMAGE] }), 1],
  ['a diagram fenced in a question\'s context', asks({ context: [FENCED_GRAPH] }), 1],
  ['an option\'s preview image', asks({ options: [{ label: 'Option 1', preview: 'https://example.com/one.png' }, { label: 'Option 2' }] }), 1],
  ['a page in a question asked in another\'s context', asks({ context: [asks({ context: [PAGE] })] }), 1],
];

const PICTURE = ['iframe.html-stage', 'pre.mermaid', '.md-content img', 'img.opt-preview', '.ask-image'];
const NOTHING = /^(|0|none|transparent|inherit|unset)$/;

/** The elements from the round down to the picture itself that draw a box: a border, a
 * shadow, or a background of another colour than the one they stand on. */
function boxesRound(picture) {
  const read = (el, prop) => resolveComputedProperty(styles, el, false, prop).replace(/\s*!important$/, '');
  const chain = [];
  for (let el = picture; !el.classList.contains('round'); el = el.parentElement) chain.unshift(el);
  let ground = 'var(--bg)';
  return chain.filter(el => {
    const fill = read(el, 'background');
    const filled = !NOTHING.test(fill) && fill !== ground;
    if (!NOTHING.test(fill)) ground = fill;
    const edged = ['border', 'border-top', 'border-right', 'border-bottom', 'border-left', 'box-shadow'].some(prop => !NOTHING.test(read(el, prop)));
    return filled || edged;
  }).map(el => `${el.tagName.toLowerCase()}.${el.className}`);
}

const FENCE = 'npm run report -- --from 2026-11-01 \\\n  --out "a & b.json" <in.txt';
const FILE = 'export function add(a, b) {\n\treturn a + b;\n}\n';
const DIFF = '@@ -1,2 +1,2 @@\n one\n-two\n+three';
const fenced = (text, lang = '') => `Run this:\n\n\`\`\`${lang}\n${text}\n\`\`\`\n\nThen wait.`;
const code = (text, more = {}) => ({ kind: 'code', text, ...more });

const CODE = [
  ['a one-line command in a fence', { kind: 'markdown', text: fenced('npm test') }, ['npm test']],
  ['a fence whose language is named on the page', { kind: 'markdown', text: fenced(FENCE, 'bash') }, [FENCE]],
  ['a fenced diff', { kind: 'markdown', text: fenced(DIFF, 'diff') }, [DIFF]],
  ['two fences in one text', { kind: 'markdown', text: `${fenced('one')}\n\n${fenced('two')}` }, ['one', 'two']],
  ['code in a card\'s Details', { kind: 'markdown', text: 'Short.', details: fenced('npm run details') }, ['npm run details']],
  ['a code block with line numbers, its last newline the file\'s own', code(FILE, { lang: 'javascript' }), [FILE]],
  ['a code block that ends on no newline', code('SELECT 1;', { lang: 'sql' }), ['SELECT 1;']],
  ['a diff block', code(DIFF, { lang: 'diff' }), [DIFF]],
  ['a file whose lines end in a carriage return and a newline', code('one\r\ntwo\r\n'), ['one\r\ntwo\r\n']],
  ['code on both sides of a comparison', compare(code('left'), { kind: 'markdown', text: fenced('right') }), ['left', 'right']],
  ['code in a question\'s explainer and context', asks({ explainer: fenced('npm run why'), context: [code('context'), { kind: 'markdown', text: fenced('prose') }] }), ['npm run why', 'context', 'prose']],
  ['a strip\'s note', { kind: 'strip', title: 'Pictures', shots: [{ title: 'One', summary: fenced('npm run shoot'), after: PAGE }] }, ['npm run shoot']],
  ['options drawn as code', variants(code('first'), code('second')), ['first', 'second']],
  ['an option\'s snippet', asks({ options: [{ label: 'Option 1', preview: 'npm run <first>' }, { label: 'Option 2', preview: 'second' }] }), ['npm run <first>', 'second']],
  ['a ranked option\'s snippet', asks({ widget: 'rank', options: [{ label: 'Option 1', preview: 'first' }, { label: 'Option 2' }] }), ['first']],
];

/** Runs `fn(copied)` with a clipboard that keeps what it is given. */
async function withClipboard(fn) {
  const own = Object.getOwnPropertyDescriptor(globalThis, 'navigator');
  const copied = [];
  Object.defineProperty(globalThis, 'navigator', { configurable: true, value: { clipboard: { writeText: async text => { copied.push(text); } } } });
  try { return await fn(copied); } finally {
    if (own) Object.defineProperty(globalThis, 'navigator', own); else delete globalThis.navigator;
  }
}

// A round that asks draws its pictures in a pane beside the question; a go page keeps its
// questions, and theirs, in its flow.
const TITLES = { asks: 'Copy and box', flows: 'Copy and box: ready to build' };
const boardOf = (block, title = TITLES.asks) => createBoard({ title, blocks: [block, { kind: 'markdown', text: 'Last.' }] });
const layoutsOf = block => (block.kind === 'question' ? Object.keys(TITLES) : ['asks']);

function sent(board) {
  const question = board.blocks.find(b => b.kind === 'question');
  applySubmit(board, { action: 'send', round: 1, answers: question ? [{ id: question.id, status: 'answered', choice: 'Option 1', note: '' }] : [], comments: [] }, 1);
  return board;
}

async function main() {
  const { loadBoard, enableCommentMode } = await pageHarness();

  for (const [what, block, count] of PICTURES) {
    await check(`${what}: each picture stands in at most one drawn box, in an open round and in a sent one with its option picked`, () => {
      const states = layoutsOf(block).flatMap(layout => [[`open, ${layout}`, boardOf(block, TITLES[layout])], [`sent, ${layout}`, sent(boardOf(block, TITLES[layout]))]]);
      for (const [state, board] of states) {
        const page = parseHTML(renderBoardPage(board));
        const pictures = PICTURE.flatMap(sel => page.querySelectorAll(`.round ${sel}`));
        assert.equal(pictures.length, count, `setup: the ${state} round draws ${count} of them`);
        for (const picture of pictures) {
          const boxes = boxesRound(picture);
          assert.ok(boxes.length <= 1, `${state}: ${boxes.length} boxes round one picture: ${boxes.join(' > ')}`);
          if (picture.tagName === 'IFRAME') assert.deepEqual(boxes, ['iframe.html-stage'], `${state}: a page keeps the box nearest it, its own frame`);
        }
      }
    });
  }

  await check('a block that holds no picture keeps its card', () => {
    const page = parseHTML(renderBoardPage(createBoard({ title: 'Cards: ready to build', blocks: [asks({ context: [code('one')] }), { kind: 'markdown', text: 'Text.' }, compare(code('a'), code('b'))] })));
    const cards = page.querySelectorAll('.round .block').filter(el => /question|markdown|compare/.test(el.getAttribute('data-block-kind')));
    assert.equal(cards.length, 3, 'setup: the three of them are drawn');
    for (const el of cards) {
      assert.deepEqual(boxesRound(el).length, 1, el.getAttribute('data-block-kind'));
    }
  });

  for (const [what, block, texts] of CODE) {
    await check(`${what}: each has a named button in its corner, which copies its exact text, open, sent and in a file opened from disk`, async () => {
      const states = layoutsOf(block).map(layout => TITLES[layout])
        .flatMap(title => [['open', boardOf(block, title), 'http:'], ['sent', sent(boardOf(block, title)), 'http:'], ['on disk', boardOf(block, title), 'file:']]);
      for (const [state, board, protocol] of states) {
        // A page's raw carriage returns become newlines before a browser parses it.
        const document = loadBoard(renderBoardPage(board).replace(/\r\n?/g, '\n'), { protocol });
        const codes = document.querySelectorAll('.round pre').filter(pre => pre.querySelector('code'));
        assert.equal(codes.length, texts.length, `setup: ${state}, the round draws ${texts.length} pieces of code`);
        const buttons = codes.map(pre => pre.parentElement.querySelector('button.copy-btn'));
        assert.deepEqual(buttons.map(b => b && [b.getAttribute('aria-label'), !!b.disabled, b.getAttribute('tabindex')]), texts.map(() => ['Copy this code', false, null]), state);
        const copied = await withClipboard(async kept => {
          for (const b of buttons) b.dispatchEvent(new StandInEvent('click'));
          await flush(1);
          return kept;
        });
        assert.deepEqual(copied, texts, state);
        assert.deepEqual(buttons.map(b => b.getAttribute('aria-label')), texts.map(() => 'Copied'), `${state}: and says so`);
        assert.equal(document.querySelectorAll('.choice-variant.selected, .card-choice.selected').length, state === 'sent' && ['single', 'choose-between-rendered-variants'].includes(block.widget) ? 1 : 0, `${state}: copying picks no option`);
      }
    });
  }

  await check('the command on a page a browser with no credential gets has the button too, on this Mac and away, shown only once that page\'s own script runs', async () => {
    for (const away of [false, true]) {
      const command = `node bin/${away ? 'away.mjs link' : 'authorize.mjs'} --name 'a "b" & <c>'`;
      const document = parseHTML(renderRefusalPage(command, { away }));
      const button = document.querySelector('button.copy-btn');
      const shown = () => document.documentElement.classList.contains('copies');
      assert.deepEqual([button.getAttribute('aria-label'), shown()], ['Copy this code', false]);
      const own = globalThis.document;
      globalThis.document = document;
      try {
        new Function(document.querySelector('script').textContent)();
        const copied = await withClipboard(async kept => { button.dispatchEvent(new StandInEvent('click')); await flush(1); return kept; });
        assert.deepEqual([copied, shown(), button.getAttribute('aria-label')], [[command], true, 'Copied']);
      } finally { globalThis.document = own; }
    }
  });

  await check('a copy the browser refuses says so, and one pressed in comment mode still copies and opens no comment', async () => {
    const document = loadBoard(renderBoardPage(boardOf(variants(code('first'), GRAPH))));
    enableCommentMode(document);
    const button = document.querySelector('.copy-btn');
    const copied = await withClipboard(async kept => { button.dispatchEvent(new StandInEvent('click')); await flush(1); return kept; });
    assert.deepEqual([copied, document.querySelectorAll('.comment-form.open').length], [['first'], 0]);

    const own = Object.getOwnPropertyDescriptor(globalThis, 'navigator');
    Object.defineProperty(globalThis, 'navigator', { configurable: true, value: { clipboard: { writeText: async () => { throw new Error('denied'); } } } });
    try {
      button.dispatchEvent(new StandInEvent('click'));
      await flush(1);
    } finally { Object.defineProperty(globalThis, 'navigator', own); }
    assert.equal(button.getAttribute('aria-label'), 'Could not copy');
  });
}

await runMain('check-copy-box', main);
