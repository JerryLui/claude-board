// The two home views and their one top bar: Flow at `/` and `/flow`, the board's home page, and
// the boards list at `/boards`, each under the bar src/indexpage.mjs's renderTopBar draws.
// Markup level, against the pages a real daemon serves on an ephemeral port: the bar is
// the same bytes on every view apart from which side of its switch is on, it counts what is on
// the PM and the missions an agent works on, the boards list keeps its filter, and an old
// `/?q=` link lands on the boards list with its query. Where the bar sits and how wide the list
// runs is layout, which test/browser-check-topbar.mjs measures in a real Chrome (QUIRKS.md "The
// DOM stand-in's ceilings"); test/check-index-live.mjs holds the counts and lines live.
//
// One board here waits on an answer, which is the stranded rule's shape: the PATH stub
// and the grace keep any banner off the screen, as in every daemon-booting check.

import assert from 'node:assert/strict';
import { mkdirSync, rmSync } from 'node:fs';
import path from 'node:path';
import { SECRET_HEADER } from '../src/secret.mjs';
import { startServer } from '../src/server.mjs';
import { renderBoardPage } from '../src/render.mjs';
import { createBoard } from '../src/board.mjs';
import { parseHTML } from './dom-stand-in.mjs';
import { check, deadPid, runMain, secretHome, writeStub, writeHeaders, rawRequest, projectFor, postBoard } from './support.mjs';

const { home: workDir, secret: SECRET } = secretHome('claude-board-topbar-', { secret: 'e'.repeat(64), setHome: false });
const home = path.join(workDir, 'store');
mkdirSync(home, { recursive: true });
process.env.CLAUDE_BOARD_HOME = home;
process.env.CLAUDE_BOARD_STRANDED_GRACE_MS = String(24 * 60 * 60 * 1000);
const stubDir = path.join(workDir, 'bin');
writeStub(stubDir, 'osascript', '#!/bin/sh\nexit 0\n');
process.env.PATH = `${stubDir}:${process.env.PATH}`;

const QUESTION = prompt => ({ kind: 'question', prompt, widget: 'single', options: [{ label: 'Yes' }] });
const NOTE = text => ({ kind: 'markdown', text });
const BAR = /<header class="board-head">[\s\S]*?<\/header>/;

async function get(port, pathName) {
  return rawRequest(port, 'GET', pathName, { headers: { [SECRET_HEADER]: SECRET } });
}

/** The bar's markup with the active tab's two marks taken off, so what is left is
 * everything that has to be the same on every view. */
function barWithoutActive(html) {
  const bar = html.match(BAR);
  assert.ok(bar, 'setup: the page carries the top bar');
  return bar[0].replace(/ class="view-tab on"/, ' class="view-tab"').replace(/ aria-current="page"/, '');
}

const tabs = doc => doc.querySelectorAll('a.view-tab').map(a => ({
  label: a.textContent,
  href: a.getAttribute('href'),
  on: a.getAttribute('class') === 'view-tab on',
  current: a.getAttribute('aria-current'),
}));

async function main() {
  const { server, port } = await startServer({ home, port: 0 });
  try {
    await postBoard(port, SECRET, { title: 'Alpha session', blocks: [NOTE('A')], cwd: projectFor(workDir, 'alpha') });
    await postBoard(port, SECRET, { title: 'Beta session', blocks: [NOTE('B')], cwd: projectFor(workDir, 'beta') });

    await check('/ and /flow both open Flow, one page to the byte', async () => {
      const [root, flow] = [await get(port, '/'), await get(port, '/flow')];
      assert.deepEqual([root.status, flow.status], [200, 200]);
      const doc = parseHTML(root.body);
      assert.ok(doc.querySelector('main#flow-view section#flow'), 'Flow is what / serves');
      assert.equal(doc.querySelector('p.empty-state').textContent, 'No missions yet. Work a session records as a mission shows up here.');
      assert.equal(flow.body, root.body);
    });

    await check('Flow and Boards serve the same top bar, apart from which side of the switch is on', async () => {
      const pages = { flow: await get(port, '/'), boards: await get(port, '/boards') };
      assert.equal(barWithoutActive(pages.boards.body), barWithoutActive(pages.flow.body));
      for (const [view, page] of Object.entries(pages)) {
        assert.equal(page.status, 200, view);
        assert.deepEqual(tabs(parseHTML(page.body)), [
          { label: 'Flow', href: '/', on: view === 'flow', current: view === 'flow' ? 'page' : null },
          { label: 'Boards', href: '/boards', on: view === 'boards', current: view === 'boards' ? 'page' : null },
        ], view);
      }
    });

    await check('the bar is the board page\'s own header: its shell, mark, title, timer, Comment and theme', async () => {
      const doc = parseHTML((await get(port, '/boards')).body);
      const boardDoc = parseHTML(renderBoardPage(createBoard({ title: 'A board', blocks: [{ kind: 'html', html: '<p>x</p>' }] })));
      const bar = doc.querySelector('div.board-shell header.board-head');
      assert.ok(bar, 'the bar sits in the board page\'s own shell');
      assert.equal(bar.querySelector('h1').textContent, 'claude-board');
      assert.equal(bar.querySelector('a.back-to-index').getAttribute('href'), '/');
      assert.equal(bar.querySelector('a.back-to-index').innerHTML, boardDoc.querySelector('a.back-to-index').innerHTML,
        'the board head\'s own mark, at its size');
      const actions = bar.querySelector('div.board-head-actions');
      assert.deepEqual(actions.children.map(el => el.getAttribute('id')), ['pomodoro-widget', 'comment-mode-toggle', 'theme-toggle']);
      assert.equal(actions.querySelector('button#theme-toggle').outerHTML, boardDoc.querySelector('button#theme-toggle').outerHTML);
    });

    await check('Comment sits in the bar disabled on both views, where nothing waits on a comment (ADR 46, 98)', async () => {
      for (const p of ['/', '/boards']) {
        const toggle = parseHTML((await get(port, p)).body).querySelector('button#comment-mode-toggle');
        assert.ok(toggle, `${p}: the Comment control is in the bar`);
        assert.equal(toggle.getAttribute('disabled'), '', `${p}: and is off`);
        assert.equal(toggle.getAttribute('title'), 'Nothing here is waiting on a comment');
      }
      const board = parseHTML(renderBoardPage(createBoard({ title: 'B', blocks: [{ kind: 'html', html: '<p>x</p>' }] })));
      assert.equal(board.querySelector('button#comment-mode-toggle').getAttribute('disabled'), null,
        'a board page\'s Comment is untouched');
    });

    await check('the bar counts what only the PM can move and the missions an agent works on now, the numbers GET /api/waiting answers', async () => {
      const write = async (route, body) => {
        const r = await rawRequest(port, 'POST', route, { headers: writeHeaders(SECRET), body: JSON.stringify(body) });
        assert.equal(r.status, 200, `setup: ${route} answered ${r.status}: ${r.body}`);
      };
      const mission = async (key, fields, session = null) => {
        await write(`/api/mission/${key}`, { title: key, phase: 'direct', state: 'working', ...fields });
        if (session) await write(`/api/mission/${key}/session`, session);
      };
      const counts = async () => {
        const { onYou, active } = JSON.parse((await get(port, '/api/waiting')).body);
        for (const p of ['/', '/boards']) {
          const stats = parseHTML((await get(port, p)).body).querySelectorAll('div.bar-stats span.bar-stat');
          assert.deepEqual(stats.map(el => [el.textContent, el.classList.contains('is-on-you')]),
            [[onYou === 1 ? '1 needs you' : `${onYou} need you`, onYou > 0], [`${active} active`, false]], p);
        }
        return [onYou, active];
      };
      const start = '2026-12-01T08:00:00Z';
      const session = (id, fields = {}) => ({ id, pid: null, procStart: null, kind: 'bg', jobId: id.slice(0, 8), cwd: '/Users/pm/work/repo-a', login: null, name: id, status: 'blocked', reason: null, ...fields });
      const hung = outcome => ({ agent: 'Build it', at: new Date().toISOString(), outcome });
      const here = { pid: process.pid, procStart: start };
      let sessions = [];
      const list = async more => { sessions = [...sessions, more]; await write('/api/sessions', { intervalMs: 600_000, sessions }); };

      assert.deepEqual(await counts(), [0, 0]);
      const steps = [
        ['a mission a live session works on is active', () => mission('WORKS', {}, { pid: process.pid, id: 'sess-works' }), [0, 1]],
        ['one stored waiting is not, until agents of its session run', () => mission('WORKS', { state: 'waiting' }), [0, 0]],
        ['then it is, its session\'s own turn over', () => list(session('sess-works', { pid: process.pid, procStart: start, status: 'idle', running: { agents: 2, commands: 0 } })), [0, 1]],
        ['one whose session is gone, or that no session holds, is not', async () => { await mission('GONE', {}, { pid: await deadPid() }); await mission('HELD_BY_NONE'); }, [0, 1]],
        ['a question on a board outside any mission', () => postBoard(port, SECRET, { title: 'Gamma session', blocks: [QUESTION('G?')], cwd: projectFor(workDir, 'gamma'), wait: true }), [1, 1]],
        ['a mission that waits on the PM, no longer active', () => postBoard(port, SECRET, { title: 'Works asks', mission: 'WORKS', blocks: [QUESTION('Which?')], wait: true }), [2, 0]],
        ['a session stopped at a sign-in', () => list(session('e0000001-sign-in', { blockedOn: 'browser-sign-in' })), [3, 0]],
        ['a session with a question on a board, once for the two', async () => {
          await list(session('tab-asks', { ...here, kind: 'interactive', jobId: null, status: 'idle' }));
          await postBoard(port, SECRET, { title: 'Tab asks', blocks: [QUESTION('Tab?')], session: here, wait: true });
        }, [4, 0]],
        ['an idle session, and one at work, are not on the PM', () => list(session('tab-idle', { pid: 50001, procStart: start, kind: 'interactive', jobId: null, status: 'busy' })), [4, 0]],
        ['a hung call left for the PM, one entry a mission, none for a call an agent recovered or moved on from', async () => {
          await mission('HUNG', { state: 'waiting', hangs: [hung('reported'), hung('reported')] });
          await mission('RECOVERED', { state: 'waiting', hangs: [hung('resumed')] });
          await mission('MOVED_ON', { state: 'waiting', hangs: [hung('reported'), hung('replaced')] });
        }, [5, 0]],
        ['a released mission asks nothing', () => mission('HUNG', { state: 'released' }), [4, 0]],
      ];
      for (const [what, act, want] of steps) {
        await act();
        assert.deepEqual(await counts(), want, what);
      }
    });

    await check('a mission whose session needs /mission again is on the PM', async () => {
      const onYou = async () => JSON.parse((await get(port, '/api/waiting')).body).onYou;
      const write = (route, body) => rawRequest(port, 'POST', route, { headers: writeHeaders(SECRET), body: JSON.stringify(body) });
      assert.equal((await write('/api/sessions', { intervalMs: 600_000, sessions: [] })).status, 200);
      const before = await onYou();
      const procStart = '2026-12-02T08:00:00Z';
      assert.equal((await write('/api/mission/CLEARED/join', { id: 'before-clear', pid: process.pid, procStart, phase: 'direct' })).status, 200);
      assert.equal((await write('/api/sessions', { intervalMs: 600_000, sessions: [{ id: 'after-clear', pid: process.pid, procStart, kind: 'interactive', jobId: null,
        cwd: '/Users/pm/work/repo-a', login: null, name: null, status: 'idle', reason: null }] })).status, 200);
      assert.ok(JSON.parse((await get(port, '/api/mission/CLEARED')).body).rejoin, 'setup: the watcher lists the session under a new id');
      assert.equal(await onYou(), before + 1);
    });

    await check('the Boards view keeps the search: the box submits to /boards and the list holds only what matches', async () => {
      const doc = parseHTML((await get(port, '/boards?q=beta')).body);
      const form = doc.querySelector('form.search-form');
      assert.equal(form.getAttribute('action'), '/boards');
      assert.equal(form.getAttribute('method'), 'get');
      assert.equal(form.querySelector('input.search-input').getAttribute('value'), 'beta');
      assert.equal(doc.querySelector('div.thread-list').getAttribute('data-query'), 'beta');
      assert.deepEqual(doc.querySelectorAll('div.thread-title').map(t => t.textContent.trim()), ['Beta session']);
      const all = parseHTML((await get(port, '/boards')).body).querySelectorAll('div.thread-title').map(t => t.textContent.trim());
      assert.deepEqual(all.sort(), ['Alpha session', 'Beta session', 'Gamma session', 'Tab asks'], 'every board outside a mission');
    });

    await check('an old /?q= link lands on the Boards view with its query', async () => {
      for (const [from, to] of [['/?q=beta', '/boards?q=beta'], ['/?q=two%20words', '/boards?q=two%20words'], ['/?q=', '/boards?q=']]) {
        const r = await get(port, from);
        assert.equal(r.status, 302, from);
        assert.equal(r.headers.location, to, from);
      }
      assert.equal((await get(port, '/')).status, 200, 'no q: Flow');
    });

    await check('Flow and a mission\'s front page serve one bar, the timer\'s controls included, a front page on Flow\'s side of the switch', async () => {
      const write = async (route, body) => {
        const r = await rawRequest(port, 'POST', route, { headers: writeHeaders(SECRET), body: JSON.stringify(body) });
        assert.equal(r.status, 200, `setup: ${route} answered ${r.status}: ${r.body}`);
      };
      await write('/api/pomodoro/settings', { enabled: true });
      await write('/api/mission/BAR_WORK', { title: 'One bar', state: 'working', phase: 'direct' });
      await write('/api/mission/BAR_WORK/track', { steps: [{ id: 'ship', label: 'Ship it', kind: 'deploy', holder: 'agent', state: 'now' }] });
      const bars = {};
      for (const [view, href] of [['flow', '/'], ['front', '/track/BAR_WORK/front']]) {
        const page = await get(port, href);
        assert.equal(page.status, 200, href);
        // A front page has the outline beside it, and so its button.
        bars[view] = page.body.match(BAR)[0].replace(/\s*<button type="button" class="outline-open"[\s\S]*?<\/button>/, '');
        assert.ok(parseHTML(page.body).querySelector('header.board-head button#pomodoro-toggle'), `${view}: the timer's controls are in the bar`);
      }
      assert.equal(bars.front, bars.flow);
    });
  } finally {
    server.close();
    server.closeIdleConnections?.();
    server.closeAllConnections?.();
  }
}

runMain('topbar', main, { cleanup: () => rmSync(workDir, { recursive: true, force: true }) });
