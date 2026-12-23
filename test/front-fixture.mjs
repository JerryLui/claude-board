// Missions for the front page, seeded through the daemon's own routes: one that holds every
// part of it, one parked with nothing, a grill at its go page and a hand-started one.
// Test support for test/browser-check-front-page.mjs, not a check.

const HOUR = 3600_000;
const ago = ms => new Date(Date.now() - ms).toISOString();
const step = (id, label, kind, holder, more = {}) => ({ id, label, kind, holder, ...more });
const graph = (label, source) => `<div class="hood"><h2>Under the hood</h2><p>What the stage says beside its graph.</p><figure class="graph" aria-label="${label}"><pre class="mermaid">${source}</pre></figure></div>`;
const FLOW = `flowchart TB
  A[A reader asks for a loan] --> B{Is it on the shelf?}
  B -->|yes| C[Lent for 14 days]:::changed
  B -->|no| D[Put on the waiting list]:::new
  D --> E{Back in time?}
  E -->|no| F[Say when to come back]:::stop
  E -->|yes| C
  C --> G[The night run counts the shelf]`;

export const FRONT = { full: 'SHELVES', bare: 'LABELS', signing: 'CATALOGUE', hand: 'ATTIC' };

/** Fills a scratch daemon's store; `post(route, body)` posts with its secret. Answers the id
 * of the full mission's board. */
export async function seedFront(post) {
  await post('/api/mission/BINDING', { title: 'New binding for the old shelf', phase: 'landing', state: 'working' });
  await post('/api/mission/BINDING/track', { steps: [step('glue', 'Glue delivered', 'check', 'clock')] });
  await post('/api/mission/SHELVES', {
    title: 'A loan is never lost between two shelves', phase: 'landing', state: 'working',
    summary: 'A book that comes back to the wrong shelf is found the same night, and the next reader in line is told.',
    waitingOn: 'your pick between two names for the waiting list', next: 'merge the night run, then one command from you',
    prs: [31, 32, 33].map((number, i) => ({ repo: ['library', 'night-run', 'a-repository-with-quite-a-long-name'][i], number, url: `https://github.com/o/r/pull/${number}` })),
    hangs: [{ agent: 'Check the night run', at: ago(2 * HOUR), outcome: 'reported' }],
  });
  await post('/api/mission/SHELVES/facts', { prs: [
    { repo: 'library', number: 31, state: 'merged', head: 'a'.repeat(40), checkedAt: ago(0) }, { repo: 'night-run', number: 32, state: 'red', head: 'b'.repeat(40), checkedAt: ago(0) }] });
  await post('/api/mission/SHELVES/session', { pid: process.pid, id: 'front-fixture' });
  await post('/api/mission/SHELVES/track', { steps: [
    step('decide', 'Decision merged', 'merge', 'agent', { state: 'done', doneAt: ago(30 * HOUR) }),
    step('library', 'Library merged', 'merge', 'agent', { state: 'done', doneAt: ago(26 * HOUR) }),
    step('prepare', 'The night run is prepared', 'script', 'agent', { state: 'now', reason: 'on a copy of the shelf list', pr: 'night-run#32' }),
    step('run', 'One command, one click', 'click', 'you', { state: 'waiting', open: 'https://console.example.com/shelves' }),
    step('bind', 'The old shelf is bound', 'check', 'other', { waitsOn: 'step:BINDING/glue' }),
    step('release', 'Yes to the release', 'deploy', 'you'),
    step('watch', 'Watch one night', 'check', 'clock', { waitsOn: 'date:2099-01-05' }),
    step('close', 'Close the old list', 'check', 'agent', { waitsOn: 'step:NOBODY/x' }),
  ] });
  const session = pid => ({ session: { pid, procStart: '2026-01-01T10:00:00Z' } });
  const { boardId } = await post('/api/board', { title: 'Shelves: ready to build', mission: 'SHELVES', ...session(81001), blocks: [
    { kind: 'markdown', text: 'The story.' }, { kind: 'html', html: graph('How a loan works. The shelf is read first.', FLOW.replace(/>/g, '&gt;')) }] });
  await post('/api/board', { boardId, title: 'Shelves: landing brief', mission: 'SHELVES', ...session(81001), blocks: [{ kind: 'markdown', text: 'Built.' }] });
  await post('/api/board', { boardId, title: 'Shelves: landing brief 2', mission: 'SHELVES', ...session(81001), blocks: [{ kind: 'markdown', text: 'Two things changed.' }] });
  await post('/api/board', { boardId, title: 'Two names for the waiting list', mission: 'SHELVES', ...session(81002), blocks: [
    { kind: 'question', prompt: 'Which name?', widget: 'single', options: [{ label: 'In line' }, { label: 'Waiting' }] }] });
  await post('/api/mission/SHELVES/order', { kind: 'comment', text: 'Keep the old name if in doubt.' });

  await post('/api/mission/LABELS', { title: 'Labels', phase: 'direct', state: 'parked', next: 'resume at the third shelf' });
  await post('/api/mission/CATALOGUE', { title: 'The catalogue is read out loud', phase: 'grill', state: 'needs-you', summary: 'For readers who cannot see it.' });
  await post('/api/board', { title: 'Catalogue: ready to build', mission: 'CATALOGUE', blocks: [
    { kind: 'question', prompt: 'Start the build?', widget: 'single', action: 'fire', options: [{ label: 'Start' }, { label: 'Hold' }] }] });
  await post('/api/sessions', { intervalMs: 600_000, sessions: [{ id: 'front-attic', pid: process.ppid, procStart: '2026-01-01T10:00:00Z', kind: 'interactive', jobId: null,
    cwd: '/Users/reader/attic', login: null, name: null, status: 'busy', reason: null }] });
  await post('/api/mission/ATTIC/track', { steps: [step('sort', 'Sort the boxes', 'script', 'agent', { state: 'now' }), step('throw', 'Throw the doubles', 'click', 'you')], session: { id: 'front-attic' } });
  return boardId;
}
