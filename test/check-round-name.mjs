// What page a round is: named by its post or read from an older one, and every page of a
// mission gathered from the boards it links.

import assert from 'node:assert/strict';
import { startServer } from '../src/server.mjs';
import { createBoard } from '../src/board.mjs';
import { missionPages } from '../src/mission-pages.mjs';
import { nameOfRound } from '../src/round-name.mjs';
import { boardSummaries, readBoard, writeBoard } from '../src/store.mjs';
import { check, listBoards, postBoard, rawRequest, runMain, secretHome, writeHeaders } from './support.mjs';

const { home, secret: SECRET } = secretHome('claude-board-round-name-');
const ask = (labels, action) => ({ kind: 'question', prompt: 'And now?', widget: 'single', options: labels.map(label => ({ label })), ...(action ? { action } : {}) });
const FIRE = ask(['Fire', 'Hold'], 'fire');
const MERGE = ask(['Merge', 'Hold'], 'merge');
const PICK = ask(['One', 'Two']);
const note = (text, fields) => ({ kind: 'markdown', text, ...fields });

/** Title and blocks of an unnamed round, and the page it reads as. */
const UNNAMED = [
  ['Garden shed: ready to build', [], 'go'],
  ['Garden shed: building', [], 'go'],
  ['Garden shed: landing brief', [], 'landing'],
  ['Garden shed: landing brief 2', [], 'landing'],
  ['Garden shed: landing brief 6', [], 'landing'],
  ['Garden shed: landing brief 2, your preview', [], 'landing'],
  ['Garden shed: landing brief, PR 2', [], 'landing'],
  ['Garden shed: landing brief 2 (roof fix)', [], 'landing'],
  ['Garden shed landing brief', [], 'landing'],
  ['Go pages and landing briefs: landing brief 3', [], 'landing'],
  ['Go pages and landing briefs: the short go page\'s card', [], null],
  ['Garden shed: how the building stands', [], null],
  ['Garden shed: two questions', [PICK], null],
  ['Garden shed: the plan again', [FIRE], 'go'],
  ['Garden shed: the merge again', [MERGE], 'landing'],
  ['Garden shed: the plan, folded', [{ kind: 'compare', left: { label: 'Plan', block: FIRE }, right: null }], 'go'],
];

let server, port;

const post = body => rawRequest(port, 'POST', '/api/board', { headers: writeHeaders(SECRET), body: JSON.stringify(body) });

/** Stores a board whose rounds are `[title, postedAt, blocks, fields]`, and answers its id. */
function storeBoard(rounds) {
  const board = createBoard({ title: 'Garden shed', blocks: [] });
  board.rounds = [];
  rounds.forEach(([title, postedAt, blocks, { choice, ...fields } = {}], i) => {
    const n = i + 1;
    const one = createBoard({ title, blocks });
    board.rounds.push({ ...one.rounds[0], n, postedAt, ...fields });
    for (const b of one.blocks) {
      const id = `${b.id}${n}`;
      board.blocks.push({ ...b, id, round: n });
      if (choice) board.answers[id] = { choice, note: '' };
    }
  });
  return writeBoard(board, home).id;
}

async function main() {
  ({ server, port } = await startServer({ home, port: 0 }));

  await check('a block names its round: stored on the round, on no block, and kept by an amend that names none', async () => {
    const { boardId } = await postBoard(port, SECRET, { title: 'Garden shed', blocks: [note('The plan', { page: 'go' }), FIRE] });
    const first = readBoard(boardId, home);
    assert.equal(first.rounds[0].page, 'go');
    assert.deepEqual(first.blocks.filter(b => 'page' in b), []);

    const amended = await postBoard(port, SECRET, { boardId, blocks: [note('One line more')] });
    assert.equal(amended.round, 1);
    assert.equal(readBoard(boardId, home).rounds[0].page, 'go');

    await postBoard(port, SECRET, { boardId, blocks: [note('It is built', { page: 'landing' })] });
    assert.equal(readBoard(boardId, home).rounds[0].page, 'landing');

    const plain = await postBoard(port, SECRET, { title: 'Garden shed', blocks: [note('Only reading')] });
    await postBoard(port, SECRET, { boardId: plain.boardId, title: 'Garden shed', blocks: [note('Built', { page: 'landing' }), note('Still built', { page: 'landing' })] });
    assert.deepEqual(readBoard(plain.boardId, home).rounds.map(r => r.page), [undefined, 'landing']);
  });

  await check('two names in one post, or a name that is none, refuse it and store nothing', async () => {
    const before = (await listBoards(home)).length;
    const two = await post({ title: 'Garden shed', blocks: [note('a', { page: 'go' }), note('b', { page: 'landing' })] });
    assert.deepEqual([two.status, JSON.parse(two.body)], [400, { error: "one post names its round once: its blocks carry page 'go' and 'landing'" }]);
    const unknown = await post({ title: 'Garden shed', blocks: [note('a', { page: 'cover' })] });
    assert.deepEqual([unknown.status, JSON.parse(unknown.body)], [400, { error: 'unknown page: "cover" (expected one of go, landing)' }]);
    assert.equal((await listBoards(home)).length, before);
  });

  await check('a round without a name is read from what it asks, then from its title\'s end, by the store and by the copy a page carries', () => {
    const carried = new Function(`return ${nameOfRound.toString()}`)();
    for (const [title, blocks, page] of UNNAMED) {
      const board = createBoard({ title, blocks });
      writeBoard(board, home);
      const [round] = boardSummaries(home).find(s => s.id === board.id).rounds;
      assert.deepEqual([round.page, round.named], [page, false], title);
      assert.deepEqual(carried(board.rounds[0], board.blocks), { page, named: false }, title);
    }
  });

  await check('a name wins over what the round asks and its title', () => {
    const board = createBoard({ title: 'Garden shed: ready to build', blocks: [note('Built', { page: 'landing' }), FIRE] });
    writeBoard(board, home);
    const [round] = boardSummaries(home).find(s => s.id === board.id).rounds;
    assert.deepEqual([round.page, round.named], ['landing', true]);
  });

  await check('a round lists its pictures by name with the block that holds each, and which inside it for a strip\'s screen and a figure in a stage, and its parts', () => {
    const stage = html => ({ kind: 'html', html });
    const board = createBoard({
      title: 'Garden shed',
      blocks: [
        stage(`<style>[data-part="Styled"]{}</style><!-- <p data-part="Hidden"> --><header data-part="Top"><h1 title="a data-part='Quoted'">Shed</h1></header>
          <section class='x' data-part='Nails &amp; screws'><figure aria-label="How the roof goes on. Rafters first, then felt."></figure><figure></figure></section>`),
        { kind: 'strip', title: 'Screens', shots: [{ title: 'Front', after: stage('<p>a</p>'), before: stage('<p>b</p>') }] },
        { kind: 'mermaid', title: 'Order of work', text: 'flowchart LR\n a --> b' },
        { kind: 'mermaid', text: 'flowchart LR\n b --> c' },
        { kind: 'compare', title: 'Door', left: { label: 'Today', block: stage('<p>c</p>') }, right: { label: 'After', block: stage('<p>d</p>') } },
        {
          kind: 'question', prompt: 'Which?', widget: 'choose-between-rendered-variants',
          options: [{ label: 'Red', block: stage('<p>e</p>') }, { label: 'Blue', block: null }],
          context: [{ ...stage('<p>f</p>'), title: 'Colours' }, note('Paint')],
        },
        note('Everything else', { title: 'Fold' }),
      ],
    });
    writeBoard(board, home);
    const [roof, strip, order, second, door, question] = board.blocks;
    const [round] = boardSummaries(home).find(s => s.id === board.id).rounds;
    assert.deepEqual(round.pictures, [
      { name: 'How the roof goes on', block: roof.id, at: 1 },
      { name: 'Front', block: strip.id, at: 1 },
      { name: 'Order of work', block: order.id },
      { name: 'Graph 1', block: second.id },
      { name: 'Door: Today', block: door.left.block.id },
      { name: 'Door: After', block: door.right.block.id },
      { name: 'Colours', block: question.context[0].id },
      { name: 'Red', block: question.options[0].block.id },
    ]);
    assert.deepEqual(round.parts, ['Top', 'Nails & screws', 'Screens', 'Order of work', 'Door', 'Fold']);
  });

  await check('a mission\'s rounds on three boards are each listed once, in the order posted, with its go page, landings and questions picked out', () => {
    const at = hour => `2026-12-01T${String(hour).padStart(2, '0')}:00:00.000Z`;
    const sent = choice => ({ status: 'sent', awaited: false, sentAt: at(23), choice });
    const a = storeBoard([
      ['Shed: two questions', at(1), [PICK], sent('One')],
      ['Shed: ready to build', at(3), [FIRE], sent('Hold')],
      ['Shed: landing brief', at(6), [MERGE], sent('Hold')],
    ]);
    const b = storeBoard([
      ['Shed: ready to build', at(4), [FIRE], sent('Fire')],
      ['Shed: landing brief', at(7), [MERGE], sent('Merge')],
      ['Shed: landing brief 3', at(8), [MERGE], sent('Merge')],
    ]);
    const c = storeBoard([
      ['Shed: a sketch', at(2), [{ kind: 'mermaid', title: 'Sketch', text: 'flowchart LR\n a --> b' }]],
      ['Fence: landing brief 2', at(9), [MERGE], { status: 'abandoned' }],
      ['Shed: landing brief', at(10), [MERGE]],
      ['Shed: one more question', at(11), [PICK]],
    ]);
    storeBoard([['Other work: ready to build', at(5), [FIRE]]]);
    const pages = missionPages({ boards: [c, a, b, a, 'b_gone'].map(id => ({ id })) }, boardSummaries(home));
    const href = (board, n) => `/b/${board}#round:${n}`;

    assert.deepEqual(pages.rounds.map(r => r.href), [
      href(a, 1), href(c, 1), href(a, 2), href(b, 1), href(a, 3), href(b, 2), href(b, 3), href(c, 2), href(c, 3), href(c, 4),
    ]);
    assert.equal(pages.go.href, href(b, 1));
    assert.deepEqual(pages.landings.map(l => [l.href, l.landing, l.brief]), [
      [href(a, 3), 1, 1],
      [href(b, 2), 1, 2],
      [href(b, 3), 1, 3],
      [href(c, 2), 2, 1],
      [href(c, 3), 3, 1],
    ]);
    assert.equal(pages.landingCount, 3, 'five briefs of three landings');
    assert.deepEqual(pages.questions.map(r => [r.href, r.open, r.answered, r.waiting]), [
      [href(a, 1), false, true, false],
      [href(c, 4), true, false, true],
    ]);
    const sketch = pages.rounds[1];
    assert.deepEqual([sketch.asks, sketch.open, sketch.waiting], [false, true, false]);
    assert.deepEqual(pages.pictures, [{ name: 'Sketch', block: sketch.pictures[0].block, board: c, n: 1, href: `/b/${c}#picture:1:${sketch.pictures[0].block}` }]);
  });

  /** Each landing of one board whose rounds, an hour apart, are `titles`, none merged:
   * `[landing, brief, work]`. */
  const landingsOf = titles => {
    const id = storeBoard(titles.map((title, i) => [title, `2026-12-02T0${i + 1}:00:00.000Z`, [MERGE], { status: 'abandoned' }]));
    return missionPages({ boards: [{ id }] }, boardSummaries(home)).landings.map(l => [l.landing, l.brief, l.work]);
  };

  await check('a landing\'s briefs are one landing however its work is set off from "landing brief"', () => {
    assert.deepEqual(landingsOf(['Shed: landing brief', 'Shed landing brief 2', 'shed, landing brief 3, your preview']), [[1, 1, 'Shed'], [1, 2, 'Shed'], [1, 3, 'shed']]);
  });

  await check('a landing whose title does not say so goes by the work before its colon, so two works\' landings stay two', () => {
    assert.deepEqual(landingsOf(['Shed: built', 'Fence: built', 'Shed: the roof mended', 'Fence: landing brief']), [[1, 1, 'Shed'], [2, 1, 'Fence'], [1, 2, 'Shed'], [2, 2, 'Fence']]);
  });

  await check('a graph in a stage outside a named figure, one written in a text, and a titled mock on its own are pictures too; a go page\'s own stage is none', () => {
    const drawn = '<pre class="mermaid">flowchart LR\n a --&gt; b</pre>';
    const fence = '```mermaid\nflowchart LR\n  a --> b\n```';
    const stage = { kind: 'html', title: 'The whole plan', html: `<h1>Shed</h1>${drawn}<figure aria-label="The roof. Felt last.">${drawn}</figure><figure>${drawn}</figure>` };
    const picturesOf = blocks => {
      const board = createBoard({ title: 'Garden shed', blocks });
      writeBoard(board, home);
      return boardSummaries(home).find(s => s.id === board.id).rounds[0].pictures.map(p => [p.name, board.blocks.findIndex(b => b.id === p.block), p.at]);
    };
    const inside = [['Graph 1', 0, 1], ['The roof', 0, 2], ['Graph 2', 0, 3]];
    assert.deepEqual(picturesOf([{ ...stage, page: 'go' }]), inside);
    assert.deepEqual(picturesOf([{ ...stage, title: undefined }, note(`First\n\n${fence}\n\nthen\n\n${fence}`), { kind: 'html', title: 'The yard', html: '<p>yard</p>' }]),
      [...inside, ['Graph 3', 1, 1], ['Graph 4', 1, 2], ['The yard', 2, undefined]]);
  });

  await check('a titled mock on a page only read as a go page or a landing is a picture; on one its post named, it is the page', () => {
    for (const [title, page, pictures] of [['Shed: ready to build', null, ['The yard']], ['Shed: landing brief', null, ['The yard']], ['Shed', 'go', []], ['Shed', 'landing', []]]) {
      const board = createBoard({ title, blocks: [{ kind: 'html', title: 'The yard', html: '<p>yard</p>', ...(page ? { page } : {}) }, note('Built')] });
      writeBoard(board, home);
      const [round] = boardSummaries(home).find(s => s.id === board.id).rounds;
      assert.deepEqual([round.page !== null, round.pictures.map(p => p.name)], [true, pictures], `${title}, ${page}`);
    }
  });
}

await runMain('check-round-name', main, {
  cleanup: () => server && new Promise(r => server.close(r)),
});
