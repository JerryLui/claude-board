// The session list (src/sessions.mjs) through its own exports, with an injected clock where
// a rule is about a wait no check should sit through: the watcher down from the daemon's
// start, the snapshot's refusals, and the tab cards a list derives against mission records
// and boards. The routes, the board post's `session` and the no-name-on-disk rule are
// test/check-http.mjs's.

import assert from 'node:assert/strict';
import { addRound, createBoard } from '../src/board.mjs';
import { sessionsMovedOn } from '../src/missions.mjs';
import { boardLink, createSessionList, deriveTabs, DEFAULT_INTERVAL_MS, ENDED_TAB_MS, MAX_SESSIONS, MAX_NAME_CHARS } from '../src/sessions.mjs';
import { check, runMain } from './support.mjs';

const T0 = Date.parse('2026-10-29T12:00:00.000Z');
const CANARY = 'SNAPSHOT-VALUE-CANARY';

function session(fields = {}) {
  return {
    id: 'a1b2c3d4-0000-4000-8000-000000000001', pid: 4242, procStart: '2026-10-29T11:10:15Z', kind: 'interactive',
    jobId: null, cwd: '/Users/pm/work/repo-a', login: '/Users/pm/.claude-a', name: '/grill tab capture', status: 'idle', reason: null,
    ...fields,
  };
}

const openStep = { id: 'a', label: 'Step a', kind: 'check', holder: 'agent', state: 'to-come' };

function rig() {
  const clock = { t: T0 };
  let changes = 0;
  const list = createSessionList({ now: () => clock.t, onChange: () => { changes += 1; } });
  return { clock, list, changes: () => changes };
}

/** A board with one round asking a question, recorded as posted by `owner`. */
function questionBoard(owner, { sent = false, mission = null } = {}) {
  const board = createBoard({ title: 'a round', blocks: [{ kind: 'question', prompt: 'Go?', widget: 'single', options: [{ label: 'Yes' }] }] });
  board.session = owner;
  if (mission) board.mission = mission;
  if (sent) board.rounds[0].status = 'sent';
  return board;
}

async function main() {
  await check('the watcher reads up for two default intervals after the daemon starts with no snapshot, then down, published once', () => {
    const { clock, list, changes } = rig();
    try {
      assert.deepEqual(list.watcher(), { up: true, lastAt: null });
      clock.t = T0 + 2 * DEFAULT_INTERVAL_MS - 1;
      assert.equal(list.watcher().up, true);
      clock.t = T0 + 2 * DEFAULT_INTERVAL_MS;
      assert.deepEqual(list.watcher(), { up: false, lastAt: null });
    } finally {
      list.close();
    }
    assert.equal(changes(), 0, 'a read publishes nothing');
  });

  await check('a snapshot holds its sessions for two of its own intervals, then the list reads empty and down until the next one', () => {
    const { clock, list, changes } = rig();
    try {
      list.replace({ intervalMs: 5_000, sessions: [session()] });
      assert.equal(changes(), 1);
      list.replace({ intervalMs: 5_000, sessions: [session()] });
      assert.equal(changes(), 1, 'a snapshot repeating the last one publishes nothing');
      clock.t = T0 + 9_999;
      assert.equal(list.entries().length, 1);
      clock.t = T0 + 10_000;
      assert.deepEqual(list.entries(), []);
      assert.deepEqual(list.watcher(), { up: false, lastAt: new Date(T0).toISOString() });
      assert.equal(list.matchId(4242, '2026-10-29T11:10:15Z'), null, 'a dropped list resolves no round');
      list.replace({ intervalMs: 5_000, sessions: [session()] });
      assert.equal(list.watcher().up, true);
      assert.equal(changes(), 2, 'the watcher coming back up publishes, though the sessions repeat');
    } finally {
      list.close();
    }
  });

  await check('listed() answers the latest snapshot\'s time and each session\'s id, process, kind, status and what it left running with when a snapshot first listed it so, a /clear or a resume listed afresh; null before any snapshot and while the watcher reads down', () => {
    const { clock, list } = rig();
    const first = session();
    try {
      assert.equal(list.listed(), null, 'no snapshot yet: the missions read heartbeats alone');
      list.replace({ intervalMs: 5_000, sessions: [first] });
      clock.t = T0 + 4_000;
      const cleared = session({ id: 'a1b2c3d4-0000-4000-8000-000000000002' });
      const resumed = session({ id: 'a1b2c3d4-0000-4000-8000-000000000003', pid: 4343, kind: 'bg', status: 'busy', running: { agents: 2, commands: 1 } });
      list.replace({ intervalMs: 5_000, sessions: [{ ...first, running: { agents: 0, commands: 0 } }, resumed] });
      assert.deepEqual(list.listed().sessions.map(s => s.running), [undefined, { agents: 2, commands: 1 }], 'a count of nothing is none');
      clock.t = T0 + 8_000;
      list.replace({ intervalMs: 5_000, sessions: [cleared, { ...resumed, pid: 4444, procStart: '2026-10-29T12:00:07Z' }] });
      assert.deepEqual(list.listed(), {
        at: T0 + 8_000,
        sessions: [
          { id: cleared.id, pid: 4242, procStart: first.procStart, kind: 'interactive', status: 'idle', since: T0 + 8_000 },
          { id: resumed.id, pid: 4444, procStart: '2026-10-29T12:00:07Z', kind: 'bg', status: 'busy', since: T0 + 8_000, running: { agents: 2, commands: 1 } },
        ],
      });
      list.replace({ intervalMs: 5_000, sessions: [cleared] });
      clock.t = T0 + 12_000;
      list.replace({ intervalMs: 5_000, sessions: [cleared, first] });
      assert.deepEqual(list.listed().sessions.map(s => s.since), [T0 + 8_000, T0 + 12_000], 'a session still listed keeps its first time; one listed again starts over');
      clock.t = T0 + 22_000;
      assert.equal(list.listed(), null, 'a watcher read down lists nothing');
    } finally {
      list.close();
    }
  });

  await check('a malformed snapshot is refused whole with a 400 naming the field, never a value, and the list stays as it was', () => {
    const { list } = rig();
    try {
      list.replace({ intervalMs: 30_000, sessions: [session()] });
      const rows = [
        ['an unknown field', { intervalMs: 30_000, sessions: [{ ...session(), extra: CANARY }] }],
        ['an id off the pattern', { intervalMs: 30_000, sessions: [session({ id: `../${CANARY}` })] }],
        ['a pid with no process start', { intervalMs: 30_000, sessions: [session({ procStart: null, name: CANARY })] }],
        ['a process start with an offset, not UTC', { intervalMs: 30_000, sessions: [session({ procStart: '2026-10-29T13:10:15+02:00', name: CANARY })] }],
        ['no pid on a session that is not a blocked job', { intervalMs: 30_000, sessions: [session({ pid: null, procStart: null, name: CANARY })] }],
        ['a relative cwd', { intervalMs: 30_000, sessions: [session({ cwd: CANARY })] }],
        ['an unknown status', { intervalMs: 30_000, sessions: [session({ status: CANARY })] }],
        ['a name that is not a string', { intervalMs: 30_000, sessions: [session({ name: { CANARY } })] }],
        ['an unknown blockedOn', { intervalMs: 30_000, sessions: [session({ status: 'blocked', blockedOn: CANARY })] }],
        ['a blockedOn on a session that is not blocked', { intervalMs: 30_000, sessions: [session({ blockedOn: 'usage-limit', name: CANARY })] }],
        ['a lastActiveAt with an offset, not UTC', { intervalMs: 30_000, sessions: [session({ lastActiveAt: '2026-10-29T13:10:15+02:00', name: CANARY })] }],
        ['a running that is no object', { intervalMs: 30_000, sessions: [session({ running: CANARY })] }],
        ['a running with an unknown field', { intervalMs: 30_000, sessions: [session({ running: { agents: 1, commands: 0, names: CANARY } })] }],
        ['a running count that is no whole number of 0 or more', { intervalMs: 30_000, sessions: [session({ running: { agents: -1, commands: 0 }, name: CANARY })] }],
        ['a repeated id', { intervalMs: 30_000, sessions: [session({ name: CANARY }), session({ pid: 4343 })] }],
        ['an interval under a second', { intervalMs: 999, sessions: [] }],
        ['too many sessions', { intervalMs: 30_000, sessions: Array.from({ length: MAX_SESSIONS + 1 }, (_, i) => session({ id: `s${i}`, name: CANARY })) }],
      ];
      for (const [what, body] of rows) {
        let err;
        try {
          list.replace(body);
        } catch (e) {
          err = e;
        }
        assert.ok(err, `${what}: refused`);
        assert.equal(err.status, 400, `${what}: a 400`);
        assert.ok(!err.message.includes(CANARY), `${what}: the refusal echoes no value: ${err.message}`);
        assert.deepEqual(list.entries().map(e => e.id), [session().id], `${what}: the list is as it was`);
      }
    } finally {
      list.close();
    }
  });

  await check('a name or reason past its cap is cut to it, not refused; a blocked job with no process is listed', () => {
    const { list } = rig();
    try {
      list.replace({
        intervalMs: 30_000,
        sessions: [
          session({ name: 'x'.repeat(MAX_NAME_CHARS + 50) }),
          session({ id: 'job-session', pid: null, procStart: null, kind: 'bg', jobId: 'bc01dc2a', status: 'blocked', reason: 'usage limit until 15:00' }),
        ],
      });
      const [tab, job] = list.entries();
      assert.equal(tab.name, 'x'.repeat(MAX_NAME_CHARS));
      assert.equal(job.pid, null);
    } finally {
      list.close();
    }
  });

  await check('a pid resolves a session only together with its process start, and only when one session matches', () => {
    const { list } = rig();
    try {
      list.replace({
        intervalMs: 30_000,
        sessions: [session(), session({ id: 'other', pid: 5151, procStart: '2026-10-29T09:00:00Z' })],
      });
      assert.equal(list.matchId(4242, '2026-10-29T11:10:15.000Z'), session().id, 'the same instant, written with milliseconds');
      assert.equal(list.matchId(4242, '2026-10-29T11:10:15.400Z'), session().id, 'a start read to the millisecond matches one sent in whole seconds');
      assert.equal(list.matchId(4242, '2026-10-29T11:10:16Z'), null, 'a reused pid starts at another time');
      assert.equal(list.matchId(5151, '2026-10-29T11:10:15Z'), null);
    } finally {
      list.close();
    }
  });

  await check('a tab reads working when busy or idle with agents or commands of its own running, waiting with your turn when idle, needs-you with its reason when blocked whatever still runs, and its command is its name\'s leading /word', () => {
    const tabs = deriveTabs({
      sessions: [
        session({ id: 'busy', status: 'busy', name: 'fix the flaky test' }),
        session({ id: 'idle', status: 'idle', name: '  /house:pr open it' }),
        session({ id: 'blocked', pid: null, procStart: null, kind: 'bg', jobId: 'bc01dc2a', status: 'blocked', reason: 'need you at browser', name: null, running: { agents: 1, commands: 0 } }),
        session({ id: 'busy-reason', status: 'busy', reason: 'stale' }),
        session({ id: 'agents', status: 'idle', running: { agents: 2, commands: 0 } }),
      ],
    });
    assert.deepEqual(tabs.map(t => t.running), [null, null, null, null, { agents: 2, commands: 0 }]);
    assert.deepEqual(tabs.map(t => [t.id, t.state, t.yourTurn, t.reason, t.command, t.folder]), [
      ['busy', 'working', false, null, null, 'repo-a'],
      ['idle', 'waiting', true, null, '/house:pr', 'repo-a'],
      ['blocked', 'needs-you', false, 'need you at browser', null, 'repo-a'],
      ['busy-reason', 'working', false, null, '/grill', 'repo-a'],
      ['agents', 'working', false, null, '/grill', 'repo-a'],
    ]);
  });

  await check('an open round on a board a tab posted puts it in needs-you, linked by its id, or by pid and process start when the board recorded no id or an id no listed session has', () => {
    const byId = session({ id: 'by-id', pid: 1001, procStart: '2026-10-29T10:00:00Z' });
    const byPid = session({ id: 'by-pid', pid: 1002, procStart: '2026-10-29T10:00:00Z' });
    const reused = session({ id: 'reused', pid: 1003, procStart: '2026-10-29T11:30:00Z' });
    const answered = session({ id: 'answered', pid: 1004, procStart: '2026-10-29T10:00:00Z' });
    const resumed = session({ id: 'resumed-new', pid: 1005, procStart: '2026-10-29T10:00:00Z' });
    const idBoard = questionBoard({ pid: 9999, procStart: '2026-10-29T08:00:00Z', id: 'by-id' });
    const pidBoard = questionBoard({ pid: 1002, procStart: '2026-10-29T10:00:00.000Z', id: null });
    const byIdToo = questionBoard({ pid: 1004, procStart: '2026-10-29T10:00:00Z', id: 'by-id' });
    // Resumed in place: the same process now lists under a new id.
    const resumedBoard = questionBoard({ pid: 1005, procStart: '2026-10-29T10:00:00Z', id: 'resumed-old' });
    const tabs = deriveTabs({
      sessions: [byId, byPid, reused, answered, resumed],
      boards: [
        idBoard,
        pidBoard,
        resumedBoard,
        // pid 1003 under its earlier process: the reused pid inherits nothing.
        questionBoard({ pid: 1003, procStart: '2026-10-29T07:00:00Z', id: null }),
        // pid 1004's process, but recorded under another listed session's id: that session's.
        byIdToo,
        questionBoard({ pid: 1004, procStart: '2026-10-29T10:00:00Z', id: 'answered' }, { sent: true }),
      ].map(boardLink),
    });
    assert.deepEqual(tabs.map(t => [t.id, t.state, t.rounds]), [
      ['by-id', 'needs-you', [{ board: idBoard.id, round: 1 }, { board: byIdToo.id, round: 1 }]],
      ['by-pid', 'needs-you', [{ board: pidBoard.id, round: 1 }]],
      ['reused', 'waiting', []],
      ['answered', 'waiting', []],
      ['resumed-new', 'needs-you', [{ board: resumedBoard.id, round: 1 }]],
    ]);
  });

  await check('a session is on the PM by its newest round on a board and by one a hand-over reopened, never by an older question it has asked past', () => {
    const tab = session({ id: 'asks-on', pid: 1101 });
    for (const [what, statuses, reopened, want] of [
      ['two older questions left open', ['open', 'open', 'open'], [], ['needs-you', [3]]],
      ['the newest one answered', ['open', 'open', 'sent'], [], ['waiting', []]],
      ['an older one reopened', ['open', 'open', 'open'], [1], ['needs-you', [1, 3]]],
    ]) {
      const board = questionBoard({ pid: 1101, procStart: tab.procStart, id: 'asks-on' });
      for (const title of ['again', 'once more']) addRound(board, { title, blocks: [{ kind: 'question', prompt: 'Go now?', widget: 'single', options: [{ label: 'Yes' }] }] });
      board.rounds.forEach((r, i) => Object.assign(r, { status: statuses[i], ...(reopened.includes(r.n) ? { reopenedAt: r.postedAt } : {}) }));
      const [{ state, rounds }] = deriveTabs({ sessions: [tab], boards: [boardLink(board)] });
      assert.deepEqual([state, rounds.map(r => r.round)], want, what);
    }
  });

  await check('a session a mission holds or held is no tab: its bound id or pid, the id or pid its last launch ended, a job id that is the bound id\'s first 8 characters, or a poster of a mission\'s board; a hand-started work\'s session is its one card the same way, by its id or, listed under a new id after a /clear, by its process', () => {
    const bound = 'bc01dc2a-1111-4000-8000-000000000000';
    const reservedStart = '2026-10-29T10:30:00Z';
    // A launch reserves a session with no pid or id; until its first beat binds them, the
    // board it posts names its mission and its process.
    const reservedBoard = questionBoard({ pid: 3003, procStart: reservedStart, id: null }, { mission: 'D' });
    const handBoard = questionBoard({ pid: 4004, procStart: '2026-10-29T09:00:00Z', id: 'hand-tab' });
    const tabs = deriveTabs({
      sessions: [
        session({ id: bound, pid: 1 }),
        session({ id: 'job-of-bound', pid: 7, kind: 'bg', jobId: 'bc01dc2a' }),
        session({ id: 'ended-one', pid: 8 }),
        session({ id: 'cleared-anew', pid: 1 }),
        session({ id: 'ended-pid-anew', pid: 2 }),
        session({ id: 'reserved-one', pid: 3003, procStart: reservedStart }),
        session({ id: 'hand-tab', pid: 4004, procStart: '2026-10-29T09:00:00Z', jobId: 'ffff0000' }),
        session({ id: 'hand-started-by-id', pid: 4005, procStart: '2026-10-29T09:00:00Z' }),
        session({ id: 'hand-started-cleared', pid: 4006, procStart: '2026-10-29T09:00:00Z' }),
      ],
      missions: [
        { key: 'A', session: { pid: 1, id: bound } },
        { key: 'B', session: { startedAt: '2026-10-29T10:00:00Z', ended: { pid: 2, id: 'ended-one' } } },
        { key: 'C', session: null },
        { key: 'D', session: { startedAt: reservedStart, seenAt: reservedStart } },
        { key: 'HAND_A', handStarted: true, state: 'waiting', steps: [openStep], session: { id: 'hand-started-by-id', pid: 4005, procStart: '2026-10-29T09:00:00Z', startedAt: reservedStart, seenAt: reservedStart } },
        { key: 'HAND_B', handStarted: true, state: 'waiting', steps: [openStep], session: { id: 'before-clear', pid: 4006, procStart: '2026-10-29T09:00:00Z', startedAt: reservedStart, seenAt: reservedStart } },
      ],
      boards: [reservedBoard, handBoard].map(boardLink),
    });
    assert.deepEqual(tabs.map(t => [t.id, t.rounds]), [['hand-tab', [{ board: handBoard.id, round: 1 }]]]);
  });

  await check('a hand-started work with no step left, a merge step by its PR\'s fact alone, holds its session no longer: it is a tab\'s card again, and that work\'s one card again once a step of it is open', () => {
    const start = '2026-10-29T09:00:00Z';
    const sessions = [session({ id: 'done-tab', pid: 4101, procStart: start }), session({ id: 'merged-tab', pid: 4102, procStart: start })];
    const hand = (key, id, pid, steps, prFacts = []) => ({ key, handStarted: true, state: 'waiting', steps, prFacts, session: { id, pid, procStart: start, startedAt: start, seenAt: start } });
    const merge = { id: 'm', label: 'Merge', kind: 'merge', holder: 'you', state: 'to-come', pr: 'service#12' };
    const fact = state => [{ repo: 'service', number: 12, state, head: 'abc', checkedAt: start }];
    const tabsOf = missions => deriveTabs({ sessions, missions }).map(t => t.id);
    assert.deepEqual(tabsOf([hand('DONE', 'done-tab', 4101, [{ ...openStep, state: 'done' }]), hand('MERGED', 'merged-tab', 4102, [merge], fact('merged'))]), ['done-tab', 'merged-tab']);
    assert.deepEqual(tabsOf([hand('DONE', 'done-tab', 4101, [{ ...openStep, state: 'done' }, openStep]), hand('MERGED', 'merged-tab', 4102, [merge], fact('open'))]), []);
  });

  await check('a session that joined a mission and left it is a tab again, though a board it posted while bound still belongs to the mission', () => {
    const leftStart = '2026-10-29T09:30:00Z';
    const boundBoard = questionBoard({ pid: 5005, procStart: leftStart, id: 'left-tab' }, { mission: 'E' });
    const tabs = deriveTabs({
      sessions: [session({ id: 'left-tab', pid: 5005, procStart: leftStart }), session({ id: 'joined-tab', pid: 6006 })],
      missions: [
        { key: 'E', session: { ended: { pid: 5005, id: 'left-tab' }, leftAt: '2026-10-29T11:00:00Z' } },
        { key: 'F', session: { id: 'joined-tab', pid: 6006, procStart: leftStart, startedAt: leftStart, seenAt: leftStart } },
      ],
      boards: [boundBoard].map(boardLink),
    });
    assert.deepEqual(tabs.map(t => [t.id, t.rounds]), [['left-tab', []]], 'the joined tab is its mission\'s card, and the mission\'s round stays on that card');
  });

  await check('a blocked job with no process whose every tied mission is released or held by another session is no card; tied to one still its own, untied, or with its process alive it keeps its needs-you card (ADR 147)', () => {
    const at = '2026-10-29T11:00:00Z';
    const blocked = (id, fields = {}) => session({ id, pid: null, procStart: null, kind: 'bg', jobId: id.slice(0, 8), status: 'blocked', reason: 'need you', ...fields });
    const left = (ended, state = 'released') => ({ key: `M-${ended.id}`, state, session: { ended, leftAt: at } });
    const tabs = deriveTabs({
      sessions: [
        blocked('a0000001-left-released'),
        blocked('a0000002-other-id', { jobId: 'a0000002' }),
        blocked('a0000003-bound-released'),
        blocked('a0000004-taken-over'),
        blocked('b0000001-left-open'),
        blocked('b0000002-untied'),
        blocked('b0000003-live', { pid: 5400, procStart: '2026-10-29T10:00:00Z' }),
        blocked('b0000005-two-ties'),
        session({ id: 'b0000004-tab-left', pid: 5600, status: 'idle' }),
      ],
      missions: [
        left({ pid: 5100, id: 'a0000001-left-released' }),
        // Tied by its job id alone: the first 8 characters of the id the record holds.
        left({ id: 'a0000002-record-id' }),
        { key: 'BOUND', state: 'released', session: { id: 'a0000003-bound-released', pid: 5200, startedAt: at, seenAt: at } },
        { key: 'HELD', state: 'working', session: { id: 'another', pid: 5300, startedAt: at, seenAt: at, ended: { id: 'a0000004-taken-over' } } },
        left({ id: 'b0000001-left-open' }, 'waiting'),
        left({ pid: 5400, id: 'b0000003-live' }),
        left({ pid: 5600, id: 'b0000004-tab-left' }),
        // Tied to a released mission and left on an open one nobody holds: still that one's ask.
        left({ id: 'b0000005-two-ties' }),
        { ...left({ id: 'b0000005-two-ties' }, 'waiting'), key: 'OPEN-TWO-TIES' },
      ],
    });
    assert.deepEqual(tabs.map(t => [t.id, t.state]), [
      ['b0000001-left-open', 'needs-you'],
      ['b0000002-untied', 'needs-you'],
      ['b0000003-live', 'needs-you'],
      ['b0000005-two-ties', 'needs-you'],
      ['b0000004-tab-left', 'waiting'],
    ]);
  });

  await check('a blocked job with no process is no card once it has been still 24 hours, whatever it is blocked on or tied to, its open question handed on alone; one whose watcher sends no last activity has its day from the snapshot that first listed it; within its day it reads ended, or needs you when it is blocked on what the PM clears or tied to an open mission; with its process alive it stays', () => {
    const at = ms => new Date(ms).toISOString();
    const recent = at(T0 - ENDED_TAB_MS + 60_000);
    const job = (id, fields = {}) => session({ id, pid: null, procStart: null, kind: 'bg', jobId: id.slice(0, 8), status: 'blocked', reason: 'awaiting your yes', lastActiveAt: recent, ...fields });
    const asking = questionBoard({ pid: null, procStart: null, id: 'd0000001-ended' });
    const held = questionBoard({ pid: null, procStart: null, id: 'd0000008-question' });
    const { list, clock } = rig();
    const snapshot = {
      intervalMs: 30_000,
      sessions: [
        job('d0000001-ended'),
        job('d0000002-a-day-quiet', { lastActiveAt: at(T0 - ENDED_TAB_MS) }),
        job('d0000003-usage-limit', { blockedOn: 'usage-limit', lastActiveAt: at(T0 - 2 * ENDED_TAB_MS) }),
        job('d0000004-sign-in', { blockedOn: 'browser-sign-in' }),
        job('d0000005-tied-open'),
        job('d0000006-live', { pid: 5800, procStart: '2026-10-29T10:00:00Z', lastActiveAt: at(T0 - 2 * ENDED_TAB_MS) }),
        job('d0000007-older-watcher', { lastActiveAt: undefined }),
        job('d0000008-question', { blockedOn: 'question', lastActiveAt: at(T0 - 2 * ENDED_TAB_MS) }),
        job('d0000009-limit-today', { blockedOn: 'usage-limit' }),
        job('d0000010-question-today', { blockedOn: 'question' }),
        job('e0000001-tied-still', { lastActiveAt: at(T0 - ENDED_TAB_MS) }),
      ],
    };
    list.replace(snapshot);
    const left = id => ({ key: `OPEN-${id}`, state: 'waiting', session: { ended: { id }, leftAt: recent } });
    const stillAsks = [];
    const derive = more => deriveTabs({ now: clock.t, sessions: list.entries(), missions: ['d0000005-tied-open', 'e0000001-tied-still'].map(left), boards: [asking, held].map(boardLink), ...more });
    const tabs = derive({ stillAsks });
    assert.deepEqual(tabs.map(t => [t.id, t.state, t.leavesAt]), [
      ['d0000001-ended', 'ended', at(T0 + 60_000)],
      ['d0000004-sign-in', 'needs-you', null],
      ['d0000005-tied-open', 'needs-you', null],
      ['d0000006-live', 'needs-you', null],
      ['d0000007-older-watcher', 'needs-you', null],
      ['d0000009-limit-today', 'needs-you', null],
      ['d0000010-question-today', 'needs-you', null],
    ]);
    assert.deepEqual(stillAsks, [{ board: held.id, round: 1 }], 'the question of a job that is no card');
    assert.deepEqual(tabs.map(t => [t.id, t.blockedOn, t.lastActiveAt]).filter(([, on]) => on), [
      ['d0000004-sign-in', 'browser-sign-in', recent],
      ['d0000009-limit-today', 'usage-limit', recent],
      ['d0000010-question-today', 'question', recent],
    ]);
    for (const [t, want] of [[T0 + ENDED_TAB_MS - 1, ['d0000006-live', 'd0000007-older-watcher']], [T0 + ENDED_TAB_MS, ['d0000006-live']]]) {
      clock.t = t;
      list.replace(snapshot);
      assert.deepEqual(derive().map(tab => tab.id), want, 'listed for a day');
    }
    list.close();
    assert.deepEqual(tabs[0].rounds, [{ board: asking.id, round: 1 }], 'an ended job keeps its round\'s link, and still never needs you');
  });

  await check('a launch\'s bare reservation is no other session: a mission holding only one has moved on from no one, the job it resumes moved on from once another id binds or the mission is released (ADR 147)', () => {
    const at = '2026-10-29T11:00:00Z';
    const job = 'c0000001-resumed';
    // `mission-launch --resume <id>` reserves the mission before the resumed session binds.
    const reserved = { key: 'RESUMING', state: 'working', session: { startedAt: at, seenAt: at, ended: { id: job } } };
    const bound = id => ({ ...reserved, session: { ...reserved.session, id, pid: 5700 } });
    assert.deepEqual(sessionsMovedOn(reserved), [], 'the reservation holds the job for its resume');
    assert.deepEqual(sessionsMovedOn(bound(job)), [], 'the job resumed under its own id is still the mission\'s');
    assert.deepEqual(sessionsMovedOn(bound('another')), [job], 'another id bound: the job is left behind');
    assert.deepEqual(sessionsMovedOn({ ...reserved, state: 'released' }), [job], 'released: the job is left behind');
  });
}

runMain('sessions', main);
