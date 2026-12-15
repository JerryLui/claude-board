// One store for the four track views (the Missions card, a round's page, the track page and the
// Flow tab), seeded through the daemon's own routes: every stop reading on every view, a wait on
// another work's step, a done step that waited on one, a wait on a released work's step, a
// broken link, a free-text wait two works share, a work all done, a trackless work in Needs
// you, PR chips naming repos too long for a card or a done step's row, a hand-started work parked with
// a wait and no reason on its current step, a 14-step track long enough that the card's
// folded bar and its Flow line drop stops into their "+N", with a wait into that fold and one
// out of it, a step waiting by its GitHub link while its round is owed, a later step waiting by a
// link elsewhere, an agent's step on a work owing a round, the PM's next step under a busy
// session, an idle one and a launch queued, and the timer on. Test support for
// test/browser-check-missions.mjs, not a check.

import { deadPid } from './support.mjs';

export const TRACK_KEYS = {
  you: 'CAPACITY_PREVIEWS',
  agent: 'SQL_FILES',
  held: 'SEARCH_MOVE',
  clock: 'TEST_CLEANUP',
  broken: 'ROLES',
  allDone: 'LEDGER_SCHEMA',
  trackless: 'MAIL_TEMPLATES',
  hand: 'LOCAL_CLEANUP',
  long: 'DATA_MIGRATION',
  released: 'OLD_SEARCH',
  preparing: 'SEARCH_TUNING',
  idle: 'PDF_EXPORT',
  queued: 'AUDIT_LOG',
};

// The links the PM's waiting steps give, one on GitHub and one elsewhere.
const STEP_LINKS = { github: 'https://github.com/o/service/pull/90', other: 'https://console.example.com/billing' };

// The free text two works wait on, spelled differently by each.
export const SHARED_WAIT = 'The database move';

// Repo names of 30 characters and more, whose PR chips are wider than a card.
export const LONG_REPO = 'sample-region-move-infrastructure';
const LONG_TRACKLESS_REPO = 'sample-mail-template-rendering-kit';

const K = TRACK_KEYS;
const DAY = 24 * 60 * 60 * 1000;
const st = (id, label, kind, holder, more = {}) => ({ id, label, kind, holder, ...more });
const done = (id, label, kind, daysAgo) => st(id, label, kind, 'agent', { state: 'done', doneAt: new Date(Date.now() - daysAgo * DAY).toISOString() });

const PAGE = '<style>.doc{font:14px system-ui}</style><div class="doc"><h1>Preview copies</h1><p>The capacity plan, drawn.</p></div>';
const ROUNDS = [
  [{ kind: 'markdown', text: 'The core landing is merged and deployed.' }],
  [{ kind: 'html', html: PAGE }],
  [{ kind: 'markdown', text: 'The sweep fix is the one merge left before production.' },
    { kind: 'question', prompt: 'A. Merge service #90, the sweep fix?', widget: 'single', options: [{ label: 'Merge' }, { label: 'Hold' }] }],
];

/** Fills a scratch daemon's empty store; `post(route, body)` posts with its secret. Answers
 * `{ tracked, untracked, agent }`: the ids of two boards of the same three rounds (an ordinary
 * one, a full-page one, one asking), the first linked to the `you` work, the second to no work,
 * and of the board asking on the `agent` work. */
export async function seedTrackFixture(post) {
  await post('/api/pomodoro/settings', { enabled: true });

  await post(`/api/mission/${K.agent}`, { title: 'Numbered SQL files before each deploy', state: 'working', phase: 'landing',
    summary: 'The files are numbered; the production copy remains.', prs: [{ repo: 'service', number: 101, url: 'https://github.com/o/service/pull/101' }] });
  await post(`/api/mission/${K.agent}/track`, { steps: [
    done('a1', 'Numbering rule merged', 'merge', 13), done('a2', 'Files renamed', 'script', 12), done('a3', 'Checks green', 'check', 11),
    done('a4', 'Deployed to test', 'deploy', 10), done('a5', 'Applied on test', 'apply', 9), done('a6', 'Merged to main', 'merge', 8),
    done('a7', 'Deployed to production', 'deploy', 7), done('a8', 'Alert channel renamed', 'click', 6),
    st('memory', 'Memory fix for the production copy', 'script', 'agent', { state: 'now', reason: 'building it on a copy of the production database, then it waits for your access window on Thursday' }),
    st('access', 'Access window', 'click', 'you'),
    st('ledger', 'Ledger copy', 'script', 'agent', { pr: 'https://github.com/o/service/pull/101' }),
  ] });

  await post(`/api/mission/${K.you}`, { title: 'Preview copies and the capacity plan', state: 'working', phase: 'landing',
    summary: 'The core landing is merged and deployed; the sweep fix and the production applies remain.',
    waitingOn: 'the review depth on service #90', next: 'merge #90, then the slow-query log on production',
    prs: [{ repo: 'service', number: 71, url: 'https://github.com/o/service/pull/71' }, { repo: 'service', number: 90, url: 'https://github.com/o/service/pull/90' }] });
  const boards = {};
  for (const [name, mission] of [['tracked', K.you], ['untracked', undefined]]) {
    const first = await post('/api/board', { title: 'Capacity previews: landing brief', ...(mission ? { mission } : {}), blocks: ROUNDS[0] });
    for (const blocks of ROUNDS.slice(1)) await post('/api/board', { boardId: first.boardId, ...(mission ? { mission } : {}), blocks });
    boards[name] = first.boardId;
  }
  await post(`/api/mission/${K.you}/track`, { steps: [
    done('p1', 'Workspace decision merged', 'merge', 13), done('p2', 'Test database moved to the new region', 'apply', 12),
    done('p3', 'Infra: logins, alerts, backups', 'apply', 11), done('p4', 'Infra: query log to the new region', 'apply', 10),
    done('p5', 'Service: preview copies merged', 'merge', 9), done('p6', 'Deployed to test, then production', 'deploy', 8),
    done('p7', 'Alert channel renamed', 'click', 7), done('p8', 'One-time script path proved on test', 'script', 6),
    st('sweep', 'Merge the sweep fix', 'merge', 'you', { state: 'waiting', reason: 'pick the review depth', pr: 'https://github.com/o/service/pull/90', open: STEP_LINKS.github }),
    st('slowlog', 'Slow-query log on production', 'apply', 'you', { reason: 'your yes on the infra PR' }),
    st('script', 'One-time script path on production', 'script', 'agent'),
    st('wave', 'Service wave on the new database', 'deploy', 'other', { waitsOn: SHARED_WAIT }),
    st('cleanup', 'Delete the old test instance', 'check', 'clock', { waitsOn: 'date:2099-01-05', reason: 'a week after its last connection' }),
  ] });

  // Released with a step still open, which a step of the held work waits on.
  await post(`/api/mission/${K.released}`, { title: 'Old search index', state: 'working', phase: 'landing' });
  await post(`/api/mission/${K.released}/track`, { steps: [done('o1', 'Index frozen', 'script', 14), st('o2', 'Reindex the archive', 'script', 'agent')] });
  await post(`/api/mission/${K.released}`, { state: 'released' });

  await post(`/api/mission/${K.held}`, { title: 'Everything moves to the new region', state: 'working', phase: 'direct',
    prs: [11, 12].map(number => ({ repo: LONG_REPO, number, url: `https://github.com/o/${LONG_REPO}/pull/${number}` })) });
  await post(`/api/mission/${K.held}/track`, { steps: [
    { ...done('h1', 'Region decision merged', 'merge', 12), pr: `${LONG_REPO}#11` }, done('h2', 'Buckets copied', 'script', 11), done('h3', 'Checks green', 'check', 10),
    done('h4', 'Deployed to test', 'deploy', 9), { ...done('h5', 'Files moved', 'script', 8), waitsOn: `step:${K.agent}/a1` },
    st('search', 'Search index moves to the new cloud region with its replicas', 'deploy', 'other', { waitsOn: `step:${K.agent}/ledger`, pr: `${LONG_REPO}#12` }),
    st('stage2', 'Stage two of the move', 'deploy', 'agent', { waitsOn: `step:${K.released}/o2` }),
    st('close', 'Close the old region', 'check', 'you'),
  ] });
  // Its done merge step reads done by its PR's fact.
  await post(`/api/mission/${K.held}/facts`, { prs: [{ repo: LONG_REPO, number: 11, state: 'merged', head: 'abc', checkedAt: new Date(Date.now() - 12 * DAY).toISOString() }] });

  await post(`/api/mission/${K.clock}`, { title: 'Old test instance cleanup', state: 'waiting', phase: 'landing' });
  await post(`/api/mission/${K.clock}/track`, { steps: [
    done('c1', 'Instance drained', 'script', 5),
    st('wait', 'Location check', 'check', 'clock', { waitsOn: 'date:2099-01-01', reason: 'after 18:00 today' }),
    st('drop', 'Drop the instance', 'script', 'agent', { waitsOn: SHARED_WAIT.toLowerCase() }),
    st('confirm', 'Confirm the bill', 'click', 'you', { state: 'waiting', reason: 'approve it in the console', open: STEP_LINKS.other }),
  ] });

  await post(`/api/mission/${K.broken}`, { title: 'Roles and permissions', state: 'working', phase: 'landing' });
  await post(`/api/mission/${K.broken}/track`, { steps: [
    done('r1', 'Build', 'script', 4), done('r2', 'Review', 'check', 3),
    st('rerun', 'Rerun the ledger', 'script', 'other', { waitsOn: `step:${K.agent}/nope` }),
    st('merge', 'Merge roles', 'merge', 'agent'),
    st('deploy', 'Deploy roles', 'deploy', 'agent', { waitsOn: `step:${K.long}/t12` }),
  ] });

  await post(`/api/mission/${K.allDone}`, { title: 'Usage ledger schema', state: 'working', phase: 'landing' });
  await post(`/api/mission/${K.allDone}/track`, { steps: [
    done('l1', 'Schema merged', 'merge', 8), done('l2', 'Schema deployed', 'deploy', 7), done('l3', 'Ledger checked', 'check', 6),
  ] });

  const KINDS = ['script', 'check', 'deploy', 'apply', 'merge', 'click'];
  await post(`/api/mission/${K.long}`, { title: 'Data migration, table by table', state: 'working', phase: 'direct' });
  await post(`/api/mission/${K.long}/track`, { steps: Array.from({ length: 14 }, (_, i) => (i < 2
    ? done(`t${i + 1}`, `Table ${i + 1} copied`, 'script', 3 - i)
    : st(`t${i + 1}`, `Table ${i + 1} copied`, KINDS[i % KINDS.length], i === 2 ? 'agent' : 'other',
      i === 2 ? { state: 'now' } : i === 13 ? { waitsOn: `step:${K.agent}/ledger` } : {}))) });

  await post(`/api/mission/${K.trackless}`, { title: 'Mail templates', state: 'working', phase: 'grill',
    waitingOn: 'round 2 of the grill', next: 'write the footer copy', summary: 'Grilling the template copy.',
    prs: [{ repo: 'client', number: 7, url: 'https://github.com/o/client/pull/7' },
      { repo: LONG_TRACKLESS_REPO, number: 8, url: `https://github.com/o/${LONG_TRACKLESS_REPO}/pull/8` }] });
  await post('/api/board', { title: 'Mail templates: grill', mission: K.trackless, blocks: [
    { kind: 'question', prompt: 'B. Keep the footer?', widget: 'single', options: [{ label: 'Keep' }, { label: 'Drop' }] },
  ] });

  // A tab the watcher lists, whose process has ended, sets a track: a hand-started work, parked.
  const entry = { id: 'hand-tab', pid: await deadPid(), procStart: '2026-12-14T08:00:00Z', kind: 'interactive', jobId: null,
    cwd: '/Users/pm/work', login: null, name: null, status: 'idle', reason: null };
  await post('/api/sessions', { intervalMs: 600000, sessions: [entry] });
  await post(`/api/mission/${K.hand}/track`, { session: { id: entry.id }, steps: [
    done('x1', 'Old worktrees removed', 'script', 2),
    st('x2', 'Prune the branches', 'script', 'you', { state: 'waiting', waitsOn: 'the release window' }),
  ] });
  await post(`/api/mission/${K.hand}`, { title: 'Local cleanup' });

  // A round owed on the agent's work, whose next step is the agent's.
  boards.agent = (await post('/api/board', { title: 'Numbered SQL files: the production copy', mission: K.agent, blocks: [
    { kind: 'question', prompt: 'C. Copy production on Thursday?', widget: 'single', options: [{ label: 'Thursday' }, { label: 'Later' }] },
  ] })).boardId;

  // The PM's next step under a session the watcher lists busy, one it lists idle, and a launch queued.
  const mine = (id, label) => [st(id, label, 'click', 'you', { reason: 'nothing asked yet' }), st(`${id}-after`, 'Ship it', 'deploy', 'agent')];
  const sessions = [];
  for (const [key, title, status] of [[K.preparing, 'Search tuning', 'busy'], [K.idle, 'PDF export', 'idle']]) {
    await post(`/api/mission/${key}`, { title, state: 'working', phase: 'direct' });
    await post(`/api/mission/${key}/session`, { pid: process.pid, id: `sess-${key}` });
    await post(`/api/mission/${key}/track`, { steps: mine('weights', `Approve the ${title.toLowerCase()}`) });
    sessions.push({ id: `sess-${key}`, pid: process.pid, procStart: '2026-12-14T08:00:00Z', kind: 'bg', jobId: null, cwd: '/Users/pm/work', login: null, name: null, status, reason: null });
  }
  await post(`/api/mission/${K.queued}`, { title: 'Audit log', state: 'queued', phase: 'direct' });
  await post(`/api/mission/${K.queued}/track`, { steps: mine('brief', 'Read the audit brief') });
  await post('/api/sessions', { intervalMs: 600000, sessions });

  return boards;
}
