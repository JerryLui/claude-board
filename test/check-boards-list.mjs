// The Boards view, as the daemon serves it: every mission on one line, open or finished, every
// board outside a mission, and a search that shows the name it matched.

import assert from 'node:assert/strict';
import { mkdirSync, unlinkSync, utimesSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { startServer } from '../src/server.mjs';
import { SECRET_HEADER } from '../src/secret.mjs';
import { createBoard } from '../src/board.mjs';
import { boardsLines, renderBoardsList } from '../src/boards-list.mjs';
import { writeBoard, writeMission } from '../src/store.mjs';
import { parseHTML } from './dom-stand-in.mjs';
import { check, rawRequest, runMain, secretHome, waitFor } from './support.mjs';

const { home, secret: SECRET } = secretHome('claude-board-boards-list-');
const CWD = '/Users/pm/work/garden';
const READ = { kind: 'markdown', text: 'Read this' };
const question = (prompt, options = ['Oak', 'Pine']) => ({ kind: 'question', prompt, widget: 'single', options: options.map(label => ({ label })) });

/** Stores a sent board under `id` whose rounds are `[title, postedAt, blocks, answer]`. */
function board(id, title, rounds, fields = {}) {
  const b = createBoard({ title, blocks: [] });
  Object.assign(b, { id, cwd: CWD, thread: `th_${id}`, rounds: [], blocks: [], answers: {}, updatedAt: rounds.at(-1)[1], ...fields });
  rounds.forEach(([name, postedAt, blocks = [READ], answer], i) => {
    const one = createBoard({ title: name, blocks });
    b.rounds.push({ ...one.rounds[0], n: i + 1, title: name, postedAt, sentAt: postedAt, status: 'sent', awaited: false, ...fields.round });
    for (const block of one.blocks) {
      b.blocks.push({ ...block, id: `${block.id}r${i + 1}`, round: i + 1 });
      if (answer && block.kind === 'question') b.answers[`${block.id}r${i + 1}`] = answer;
    }
  });
  delete b.round;
  writeBoard(b, home);
  return { id, url: `/b/${id}` };
}

function mission(key, title, fields) {
  const at = '2024-01-01T12:00:00.000Z';
  writeMission({ key, title, cwd: CWD, phase: 'direct', state: 'waiting', prs: [], boards: [], history: [], orders: [], createdAt: at, updatedAt: at, ...fields }, home);
}

function seed() {
  mission('ORCHARD', 'Plant the orchard', {
    boards: [
      board('b_orchard_a', 'Orchard', [
        ['Orchard: where the trees stand', '2024-02-01T12:00:00.000Z', [question('Which row first?')], { choice: 'Oak', note: 'the drainage is better there' }],
        ['Orchard: ready to build', '2024-02-02T12:00:00.000Z'],
      ]),
      board('b_orchard_b', 'Orchard, built', [
        ['Orchard: landing brief', '2024-02-03T12:00:00.000Z'],
        ['Orchard: landing brief 2', '2024-02-04T12:00:00.000Z'],
      ], { comments: [{ n: 1, round: 2, text: 'Prune the pear on the left', createdAt: '2024-02-04T13:00:00.000Z' }] }),
    ],
  });
  mission('GATE', 'Hang the gate', {
    boards: [board('b_gate', 'Gate', [['Gate: which hinge', '2024-02-05T12:00:00.000Z', [question('Which hinge?')]]], { round: { status: 'open', sentAt: null } })],
  });
  mission('SHED', 'Repair the shed', {
    state: 'released', releasedAt: '2024-03-05T12:00:00.000Z',
    steps: [{ id: 'ship', label: 'Ship it', kind: 'deploy', holder: 'agent', state: 'done', doneAt: '2024-03-05T12:00:00.000Z' }],
    boards: [board('b_shed', 'Shed', [['Shed: exchange rates read one way: landing brief', '2024-03-04T12:00:00.000Z']])],
  });
  mission('POND', 'Dig the pond', { retiredAt: '2024-04-06T12:00:00.000Z' });
  mission('HEDGE', 'Cut the hedge', {
    handStarted: true,
    steps: [{ id: 'cut', label: 'Cut it', kind: 'check', holder: 'agent', state: 'done', doneAt: '2024-02-07T12:00:00.000Z' }],
  });
  board('b_loose_new', 'Fence colours', [['Fence colours', '2024-02-09T12:00:00.000Z', [question('Green or grey, by exchange rates?')]], ['Fence: ready to build', '2024-02-10T12:00:00.000Z']], { thread: 'th_shared' });
  board('b_loose_old', 'Fence posts', [['Fence posts', '2024-02-08T12:00:00.000Z']], { thread: 'th_shared' });
}

const text = el => el?.textContent.replace(/\s+/g, ' ').trim() ?? null;

/** What a list of lines says, group by group: `[head, ...lines]`, a line its title, where it
 * opens, its page links, and its state or null. */
const read = html => parseHTML(`<main>${html}</main>`).querySelectorAll('div.thread-group').map(g => [
  text(g.querySelector('h2')),
  ...g.querySelectorAll('.mission-line, .thread-item').map(l => {
    const title = l.querySelector('a.mission-line-title');
    return {
      title: text(title || l.querySelector('.thread-title')),
      href: (title || l).getAttribute('href'),
      pages: l.querySelectorAll('a.page-link').map(a => [a.getAttribute('data-page'), a.getAttribute('href'), text(a)]),
      state: text(l.querySelector('.line-state')),
    };
  }),
]);

let server, port;
const get = async route => (await rawRequest(port, 'GET', route, { headers: { [SECRET_HEADER]: SECRET } })).body;
const rows = async q => JSON.parse(await get(`/api/index/rows?q=${encodeURIComponent(q)}`)).html;

/** Each line a search finds: its title, what it says matched, and where that leads. */
const finds = async q => parseHTML(`<main>${await rows(q)}</main>`).querySelectorAll('.mission-line, .thread-item').map(l => {
  const match = l.querySelector('.line-match');
  return [text(l.querySelector('.mission-line-title, .thread-title')), text(match), (match?.getAttribute('href') ?? l.getAttribute('href')) || null];
});

async function main() {
  seed();
  ({ server, port } = await startServer({ home, port: 0 }));

  await check('one line a mission however many boards it links, a finished one and one retired without a release each under a heading of its own with its day, and one a board outside any, two of one session included', async () => {
    const board = (title, id) => ({ title, href: `/b/${id}`, pages: [], state: null });
    assert.deepEqual(read(await rows('')), [
      ['Waiting on you1', { title: 'Hang the gate', href: '/b/b_gate#round:1', pages: [], state: 'Waits on you' }],
      ['Open missions1', {
        title: 'Plant the orchard', href: '/track/ORCHARD', state: 'Waiting',
        pages: [['go', '/b/b_orchard_a#round:2', ''], ['landing', '/b/b_orchard_b#round:2', '1']],
      }],
      ['Finished missions2',
        { title: 'Repair the shed', href: '/track/SHED', pages: [['landing', '/b/b_shed#round:1', '1']], state: 'Finished 5 Mar 2024' },
        { title: 'Cut the hedge', href: '/track/HEDGE', pages: [], state: 'Finished 7 Feb 2024' }],
      ['Retired missions1', { title: 'Dig the pond', href: '/track/POND', pages: [], state: 'Retired 6 Apr 2024' }],
      ['Boards outside a mission2', board('Fence colours', 'b_loose_new'), board('Fence posts', 'b_loose_old')],
    ]);
    const page = await get('/boards');
    assert.ok(page.includes(await rows('')), 'the page is served with the rows a poll answers');
  });

  await check('a daemon that starts reads every stored board ahead, no request made: the newest first, others free to run between two, and neither an unreadable file, a store changed meanwhile nor a stop does harm', async () => {
    const kept = path.join(home, 'read-ahead');
    const dir = path.join(kept, 'boards');
    mkdirSync(dir, { recursive: true });
    const put = (id, at, title) => {
      const file = path.join(dir, `${id}.json`);
      writeFileSync(file, title ? JSON.stringify({ ...createBoard({ title, blocks: [READ] }), id }) : '{"id":');
      utimesSync(file, at, at);
      return file;
    };
    put('b_torn_new', 4000);
    put('b_ahead', 3000, 'As it was');
    const gone = put('b_gone', 2000, 'Gone meanwhile');
    put('b_torn_old', 1000);

    const seen = [], warn = console.warn;
    let onTorn = () => {};
    console.warn = (...said) => {
      const torn = /b_torn_\w+/.exec(said.join(' '))?.[0];
      if (!torn) return warn(...said);
      seen.push(torn);
      onTorn(torn);
    };
    const run = () => startServer({ home: kept, port: 0, secret: SECRET });
    const stop = s => new Promise(done => s.close(done));
    try {
      const stopped = await run();
      await stop(stopped.server);
      await new Promise(done => setTimeout(done, 50));
      assert.deepEqual(seen, [], 'one stopped at once reads nothing');

      onTorn = torn => {
        if (torn !== 'b_torn_new') return;
        put('b_ahead', 5000, 'As it is');
        unlinkSync(gone);
        setImmediate(() => seen.push('others'));
      };
      const started = await run();
      try {
        await waitFor(() => seen.includes('b_torn_old'), { what: 'the oldest file read with no request made' });
        assert.deepEqual(seen, ['b_torn_new', 'others', 'b_torn_old']);
        const { body } = await rawRequest(started.port, 'GET', '/api/index/rows', { headers: { [SECRET_HEADER]: SECRET } });
        assert.deepEqual(read(JSON.parse(body).html), [['Boards outside a mission1', { title: 'As it is', href: '/b/b_ahead', pages: [], state: null }]]);
        assert.equal(seen.length, 3, 'a request after it reads no file again');
      } finally {
        await stop(started.server);
      }
    } finally {
      console.warn = warn;
    }
  });

  await check('a search shows the name it matched and leads there: a landing, a go page, a mission, a name before what is only written on a board', async () => {
    assert.deepEqual(await finds('Exchange RATES'), [
      ['Repair the shed', 'Landing Shed: exchange rates read one way: landing brief4 Mar 2024', '/b/b_shed#round:1'],
      ['Fence colours', 'Question Green or grey, by exchange rates?9 Feb 2024', '/b/b_loose_new#round:1'],
    ]);
    assert.deepEqual(await finds('orchard: ready'), [['Plant the orchard', 'Go page Orchard: ready to build2 Feb 2024', '/b/b_orchard_a#round:2']]);
    assert.deepEqual(await finds('fence: ready'), [['Fence colours', 'Go page Fence: ready to build10 Feb 2024', '/b/b_loose_new#round:2']]);
    assert.deepEqual(await finds('orchard: where'), [['Plant the orchard', 'Round Orchard: where the trees stand1 Feb 2024', '/b/b_orchard_a#round:1']]);
    assert.deepEqual(await finds('dig the'), [['Dig the pond', null, null]]);
    assert.deepEqual(await finds('POND'), [['Dig the pond', null, null]]);
  });

  await check('a search finds what is written on a board: a question, an option, an answer\'s note, a comment, its folder and its session', async () => {
    const orchard = (match, round) => [['Plant the orchard', match, `/b/b_orchard_${round}`]];
    assert.deepEqual(await finds('which row'), orchard('Question Which row first?1 Feb 2024', 'a#round:1'));
    assert.deepEqual(await finds('drainage'), orchard('Note the drainage is better there1 Feb 2024', 'a#round:1'));
    assert.deepEqual(await finds('prune the pear'), orchard('Comment Prune the pear on the left4 Feb 2024', 'b#round:2'));
    assert.deepEqual((await finds('pine')).map(([title, match]) => [title, match.slice(0, 11)]), [
      ['Hang the gate', 'Option Pine'], ['Plant the orchard', 'Option Pine'], ['Fence colours', 'Option Pine']]);
    assert.deepEqual(await finds('th_b_shed'), [['Repair the shed', 'Session th_b_shed', null]]);
    assert.equal((await finds('work/garden')).length, 7);
    assert.equal(text(parseHTML(`<main>${await rows('<b>none')}</main>`).querySelector('.empty-state')), 'Nothing matches “<b>none”.');
  });

  await check('a day of this year carries no year, and a long text is cut around what matched, marked', () => {
    const m = { key: 'WELL', title: 'Line the well', state: 'released', releasedAt: '2026-03-05T12:00:00.000Z' };
    const now = Date.parse('2026-06-01T12:00:00.000Z');
    const lines = boardsLines({ records: [m] });
    assert.equal(read(renderBoardsList({ lines, now }))[0][1].state, 'Finished 5 Mar');
    const b = createBoard({ title: 'Well', blocks: [READ] });
    const hits = [{ boardId: b.id, kind: 'note', text: `${'before '.repeat(40)}<bucket> ${'after '.repeat(40)}`, at: b.createdAt, round: 1 }];
    const doc = parseHTML(`<main>${renderBoardsList({ lines: boardsLines({ summaries: [b] }), query: '<bucket>', hits, now })}</main>`);
    assert.equal(text(doc.querySelector('mark')), '<bucket>');
    const shown = text(doc.querySelector('.line-match-text'));
    assert.ok(shown.startsWith('…before ') && shown.endsWith('…') && shown.length <= 162, shown);
  });

  await check('a day in September reads as the other pages write it', () => {
    const lines = boardsLines({ records: [{ key: 'WELL', title: 'Line the well', state: 'released', releasedAt: '2025-09-05T12:00:00.000Z' }] });
    assert.equal(read(renderBoardsList({ lines, now: Date.parse('2026-06-01T12:00:00.000Z') }))[0][1].state, 'Finished 5 Sep 2025');
  });

  await check('a mission an agent works on says so in the words of its outline and its front page', () => {
    const lines = boardsLines({ records: [{ key: 'WELL', title: 'Line the well', state: 'working' }], views: [{ key: 'WELL', view: 'working' }] });
    assert.equal(read(renderBoardsList({ lines }))[0][1].state, 'Agent is on it');
    const kept = boardsLines({ records: [{ key: 'WELL', title: 'Line the well', state: 'waiting', retiredAt: '2024-05-02T12:00:00.000Z' }], views: [{ key: 'WELL', view: 'waiting', retired: true }] });
    assert.equal(read(renderBoardsList({ lines: kept }))[0][1].state, 'Retired', 'a retired mission with a pull request still open');
  });

  await check('a finished mission with a question an agent still waits on stands under what waits on the PM and opens that round, until it is answered; a retired one\'s asks nothing', async () => {
    const open = { round: { status: 'open', sentAt: null, awaited: true, awaitDeadline: new Date(Date.now() + 3_600_000).toISOString() } };
    const late = (id, fields) => board(id, id, [['Asked late', '2024-05-01T12:00:00.000Z', [question('Delete the old copy?')]]], fields);
    const releasedAt = '2024-05-02T12:00:00.000Z';
    mission('LATE', 'Asked after its release', { state: 'released', releasedAt, boards: [late('b_late', open)] });
    mission('GONE', 'Asked and retired', { state: 'released', releasedAt, retiredAt: releasedAt, boards: [late('b_gone', open)] });
    const line = async title => {
      const [head, found] = read(await rows('')).flatMap(([group, ...lines]) => lines.filter(l => l.title === title).map(l => [group.replace(/\d+$/, ''), l]))[0];
      return [head, found.href, found.state];
    };
    assert.deepEqual(await line('Asked after its release'), ['Waiting on you', '/b/b_late#round:1', 'Waits on you']);
    assert.deepEqual(await line('Asked and retired'), ['Finished missions', '/track/GONE', 'Finished 2 May 2024']);
    late('b_late', {});
    assert.deepEqual(await line('Asked after its release'), ['Finished missions', '/track/LATE', 'Finished 2 May 2024']);
  });
}

await runMain('check-boards-list', main, {
  cleanup: () => server && new Promise(r => server.close(r)),
});
