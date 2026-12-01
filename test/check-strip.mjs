import assert from 'node:assert/strict';
import { mkdtempSync, writeFileSync, realpathSync, readdirSync, existsSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { startServer } from '../src/server.mjs';
import { readBoard } from '../src/store.mjs';
import { parseHTML } from './dom-stand-in.mjs';
import { check, runMain, secretHome, secretFetch, writeHeaders, spawnShim, withTimeout, postBoard, rawRequest } from './support.mjs';

const { home, secret: SECRET } = secretHome('claude-board-strip-', { secret: 'f'.repeat(64) });
const fetch = secretFetch(SECRET);
const project = realpathSync(mkdtempSync(path.join(tmpdir(), 'claude-board-strip-project-')));
const QUESTION = { kind: 'question', prompt: 'Merge?', widget: 'single', options: [{ label: 'Merge' }, { label: 'Hold' }] };
const boardsDir = path.join(home, 'boards');
const boardCount = () => (existsSync(boardsDir) ? readdirSync(boardsDir).filter(f => f.endsWith('.json')).length : 0);

const SCREENS = {
  'list-after.html': '<button>New case list</button>',
  'list-before.html': '<button>Old case list</button>',
  'settings-after.html': '<button>New settings</button>',
  'settings-before.html': '<button>Old settings</button>',
  'chat-after.html': '<button>Case chat</button>',
};
for (const [name, html] of Object.entries(SCREENS)) writeFileSync(path.join(project, name), html);

const STRIP = {
  kind: 'strip',
  title: 'Pictures',
  shots: [
    { title: 'Case list', after: { kind: 'html', source: { path: 'list-after.html' } }, before: { kind: 'html', source: { path: 'list-before.html' } } },
    { title: 'Settings', summary: 'The **save** button moved.', after: { kind: 'html', source: { path: 'settings-after.html' } }, before: { kind: 'html', source: { path: 'settings-before.html' } } },
    { title: 'Case chat', after: { kind: 'html', source: { path: 'chat-after.html' } } },
  ],
};

let server, port, base, shim, boardId, strip;

const text = el => String(el.textContent || '').replace(/\s+/g, ' ').trim();
const srcdocOf = section => section.querySelector('iframe.html-stage').getAttribute('srcdoc');

async function main() {
  ({ server, port } = await startServer({ home, port: 0 }));
  base = `http://127.0.0.1:${port}`;
  shim = spawnShim({ CLAUDE_BOARD_HOME: home, CLAUDE_BOARD_PORT: String(port), CLAUDE_BOARD_NO_OPEN: '1', CLAUDE_CODE_ENTRYPOINT: 'cli' });

  await check('a strip block validates and renders its after shots in one row, each before behind a click and each note folded', async () => {
    ({ boardId } = await postBoard(port, SECRET, { title: 'Landing', cwd: project, blocks: [STRIP, QUESTION] }));
    strip = readBoard(boardId, home).blocks.find(b => b.kind === 'strip');
    assert.equal(strip.id, 's1');
    assert.equal(strip.title, 'Pictures');
    assert.deepEqual(strip.shots.map(s => [s.title, s.after.kind, s.after.html, s.before?.html ?? null]), [
      ['Case list', 'html', SCREENS['list-after.html'], SCREENS['list-before.html']],
      ['Settings', 'html', SCREENS['settings-after.html'], SCREENS['settings-before.html']],
      ['Case chat', 'html', SCREENS['chat-after.html'], null],
    ]);

    const page = parseHTML(await (await fetch(`${base}/b/${boardId}`)).text());
    const section = page.querySelector('section[data-block-kind="strip"]');
    assert.equal(text(section.querySelector('.card-head .card-title')), 'Pictures');
    assert.equal(text(section.querySelector('.strip-count')), '3 screens');
    const row = section.querySelector('.strip-row');
    const shots = row.children;
    assert.equal(shots.length, 3);
    shots.forEach((shot, i) => {
      assert.ok(shot.classList.contains('strip-shot'));
      const after = shot.children[0];
      assert.equal(after.getAttribute('data-block-kind'), 'html', `shot ${i + 1} opens on its after stage`);
      assert.equal(after.getAttribute('data-block-id'), strip.shots[i].after.id);
      assert.equal(text(after.querySelector('.card-head .strip-shot-title')), strip.shots[i].title);
      assert.ok(srcdocOf(after).includes(strip.shots[i].after.html));
      const before = shot.querySelector('details.strip-before');
      if (!strip.shots[i].before) {
        assert.equal(before, null, `shot ${i + 1} is a new screen, with no before`);
        return;
      }
      assert.equal(before.hasAttribute('open'), false, `shot ${i + 1}'s before waits for a click`);
      assert.equal(text(before.querySelector('summary')), 'Before');
      const beforeStage = before.querySelector('section[data-block-kind="html"]');
      assert.equal(beforeStage.getAttribute('data-block-id'), strip.shots[i].before.id);
      assert.ok(srcdocOf(beforeStage).includes(strip.shots[i].before.html));
    });
    const notes = section.querySelectorAll('details.strip-note');
    assert.equal(notes.length, 1);
    assert.equal(notes[0].hasAttribute('open'), false, 'a shot\'s note is folded');
    assert.equal(notes[0].parentElement, shots[1]);
    assert.equal(text(notes[0].querySelector('.md-content')), 'The save button moved.');
  });

  await check('a comment anchored to one shot\'s before stage is stored, drawn on that shot and returned by read naming the shot', async () => {
    const beforeId = strip.shots[1].before.id;
    const r = await fetch(`${base}/api/board/${boardId}/submit`, {
      method: 'POST',
      headers: writeHeaders(SECRET),
      body: JSON.stringify({ action: 'send', round: 1, answers: [{ id: 'q1', status: 'answered', choice: 'Hold', note: '' }], comments: [{ blockId: beforeId, anchor: { kind: 'dom', ref: '1', hint: 'Old settings' }, text: 'keep this label' }] }),
    });
    assert.equal(r.status, 200, await r.text());

    const stored = readBoard(boardId, home).comments;
    assert.deepEqual(stored.map(c => [c.blockId, c.anchor, c.text]), [[beforeId, { kind: 'dom', ref: '1', hint: 'Old settings' }, 'keep this label']]);

    const page = parseHTML(await (await fetch(`${base}/b/${boardId}`)).text());
    const shots = page.querySelector('.strip-row').children;
    const drawn = shots.map(shot => shot.querySelectorAll('.comment-item').map(item => [item.closest('section').getAttribute('data-block-id'), text(item.querySelector('.comment-anchor')), text(item).slice(text(item.querySelector('.comment-anchor')).length)]));
    assert.deepEqual(drawn, [[], [[beforeId, '#1 · Old settings', 'keep this label']], []]);

    const result = (await withTimeout(shim.request('tools/call', { name: 'read', arguments: { board: boardId } }), 8000, 'read did not answer')).result;
    assert.equal(result.isError, false, result.content[0].text);
    assert.equal(result.comments.length, 1);
    assert.deepEqual(result.comments[0].shot, { strip: 's1', n: 2, title: 'Settings', side: 'before' });
    assert.equal(result.comments[0].lost, undefined, 'the anchor still resolves on the shot\'s stage');
    assert.ok(result.content[0].text.includes(`${beforeId} (html) on shot 2 "Settings" (before) of strip s1 @`), result.content[0].text);
  });

  const after = { kind: 'html', html: '<p>after</p>' };
  const MALFORMED = [
    ['no shots', { kind: 'strip', title: 'P' }, 'strip block s2: `shots` must be a non-empty array'],
    ['an empty shots array', { kind: 'strip', title: 'P', shots: [] }, 'strip block s2: `shots` must be a non-empty array'],
    ['no title', { kind: 'strip', shots: [{ title: 'A', after }] }, 'strip block s2: needs a `title`'],
    ['a shot with no title', { kind: 'strip', title: 'P', shots: [{ after }] }, 'shot 1 of strip block s2: `title` must be a string'],
    ['a shot with no after', { kind: 'strip', title: 'P', shots: [{ title: 'A' }] }, 'shot 1 of strip block s2: needs `after`, an html block'],
    ['a markdown after', { kind: 'strip', title: 'P', shots: [{ title: 'A', after: { kind: 'markdown', text: 'x' } }] }, 'shot 1 of strip block s2: `after` must be an html block'],
    ['a string before', { kind: 'strip', title: 'P', shots: [{ title: 'A', after, before: 'old.png' }] }, 'shot 1 of strip block s2: `before` must be an html block'],
    ['a strip in a question\'s context', { ...QUESTION, context: [{ kind: 'strip', title: 'P', shots: [{ title: 'A', after }] }] }, 'a strip block goes at the top level of a round'],
    ['a before that does not resolve', { kind: 'strip', title: 'P', shots: [{ title: 'A', after, before: { kind: 'html', source: { path: 'missing.html' } } }] }, 'missing.html'],
  ];
  await check('a malformed strip is refused whole with an error naming the fault, and nothing is stored', async () => {
    const boards = boardCount();
    for (const [what, block, message] of MALFORMED) {
      const r = await rawRequest(port, 'POST', '/api/board', { headers: writeHeaders(SECRET), body: JSON.stringify({ title: what, cwd: project, blocks: [QUESTION, { kind: 'strip', title: 'Pictures', shots: [{ title: 'Ok', after }] }, block] }) });
      assert.equal(r.status, 400, `${what}: answered ${r.status}: ${r.body}`);
      assert.ok(JSON.parse(r.body).error.includes(message), `${what}: ${r.body}`);
    }
    assert.equal(boardCount(), boards);
  });
}

await runMain('check-strip', main, {
  cleanup: async () => {
    if (shim) shim.close();
    if (server) await new Promise(r => server.close(r));
    rmSync(project, { recursive: true, force: true });
  },
});
