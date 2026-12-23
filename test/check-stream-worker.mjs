// The browser half of the shared stream (ADR 144) between a tab and its worker: a tab keeps
// a worker that answers it, and opens a fresh one once its worker has ended, which Chrome
// does not tell the tab (a crash, or End process in Chrome's Task Manager). Left on the dead
// port, every tab of that browser heard no push again: a round sent from one of them stayed
// open, dotted and counting down in all of them, the sending tab included.
//
// Driven for real: `openSharedStream` as the pages splice it, and `STREAM_WORKER_SOURCE` as
// the daemon serves it, on a stand-in SharedWorker that starts the worker source once per
// URL and name and can end it, its ports delivering nothing once it has. The daemon half
// is test/check-shared-stream.mjs's; Chrome ending a real worker, and failing to load one
// whose script is gone, is test/browser-check-answered-tabs.mjs's.

import assert from 'node:assert/strict';
import { rmSync } from 'node:fs';
import http from 'node:http';
import { openSharedStream, STREAM_WORKER_SOURCE, STREAM_WORKER_URL } from '../src/stream-worker.mjs';
import { boardVersionOf } from '../src/browser-stream.mjs';
import { startServer } from '../src/server.mjs';
import { SECRET_HEADER } from '../src/secret.mjs';
import { readBoard } from '../src/store.mjs';
import { ui } from '../src/ui.mjs';
import { parseHTML } from './dom-stand-in.mjs';
import { check, finish, postBoard, secretFetch, secretHome, waitFor } from './support.mjs';

const settle = async () => {
  for (let i = 0; i < 3; i++) await new Promise(resolve => setImmediate(resolve));
};

/** A port pair between a tab and `worker`: a message is delivered a microtask later, and
 * never once the worker has ended or either end has closed. */
function portPair(worker) {
  const end = () => ({
    onmessage: null,
    closed: false,
    peer: null,
    start() {},
    close() { this.closed = true; },
    postMessage(data) {
      const to = this.peer;
      if (this.closed || to.closed || worker.ended) return;
      const copy = structuredClone(data);
      queueMicrotask(() => { if (!worker.ended && !to.closed && to.onmessage) to.onmessage({ data: copy }); });
    },
  });
  const tabEnd = end();
  const workerEnd = end();
  tabEnd.peer = workerEnd;
  workerEnd.peer = tabEnd;
  return { tabEnd, workerEnd };
}

/** One browser's SharedWorkers: `new SharedWorker(url, { name })` connects to the running
 * worker of that URL and name, else starts the worker source afresh, or, once the check
 * sets `gone` (a daemon update took the script's URL away), fires 'error' at the
 * SharedWorker a moment later and starts nothing, as Chrome does on a 404, or with `gone`
 * 'silent' fires nothing, as Chrome does with some of them. Each worker's
 * EventSource is a stand-in the check opens (`openStream`), its fetch answers every
 * `watch` with a new Watcher id, and the board's version where the check sets `version`,
 * a function, sending first the `watcher` frame naming the tab down the stream, as the
 * daemon does, and `posts` lists the routes it posted to. `connects`
 * counts the tab's `new SharedWorker` calls. */
function browser() {
  const running = new Map();
  const started = [];
  const b = { SharedWorker, started, gone: false, connects: 0, version: null };
  function start() {
    const worker = { ended: false, sources: [], hellos: [], posts: [], self: { navigator: {} } };
    class Source {
      constructor(url) { this.url = url; this.readyState = 1; worker.sources.push(this); }
      close() {}
    }
    let watchers = 0;
    const fetch = (url, opts) => {
      worker.posts.push(url.split('/').at(-1));
      if (!url.endsWith('/watch')) return Promise.resolve({ ok: true, json: async () => ({ unknown: [] }) });
      const id = `w${started.length}-${++watchers}`;
      const version = b.version ? { version: b.version() } : {};
      const frame = { to: id, event: 'watcher', data: { id, tab: JSON.parse(opts.body).tab, ...version } };
      queueMicrotask(() => worker.sources.at(-1).onmessage({ data: JSON.stringify(frame) }));
      return Promise.resolve({ ok: true, json: async () => ({ watcher: id, ...version }) });
    };
    new Function('self', 'EventSource', 'fetch', 'setInterval', 'setTimeout', STREAM_WORKER_SOURCE)(
      worker.self, Source, fetch, () => 0, () => 0,
    );
    worker.openStream = id => worker.sources.at(-1).onmessage({ data: JSON.stringify({ to: null, event: 'stream', data: { id } }) });
    started.push(worker);
    return worker;
  }
  function SharedWorker(url, opts) {
    b.connects++;
    const key = `${url}|${opts && opts.name}`;
    let worker = running.get(key);
    if ((!worker || worker.ended) && b.gone) {
      const errorListeners = [];
      this.addEventListener = (name, fn) => { if (name === 'error') errorListeners.push(fn); };
      this.onerror = null;
      this.port = portPair({ ended: true }).tabEnd;
      if (b.gone !== 'silent') setImmediate(() => {
        const ev = { type: 'error' };
        if (this.onerror) this.onerror(ev);
        errorListeners.forEach(fn => fn(ev));
      });
      return;
    }
    if (!worker || worker.ended) {
      worker = start();
      running.set(key, worker);
    }
    const { tabEnd, workerEnd } = portPair(worker);
    worker.self.onconnect({ ports: [workerEnd] });
    // Records each hello this worker hears, ahead of the worker's own handling of it.
    const handle = workerEnd.onmessage;
    workerEnd.onmessage = ev => {
      if (ev.data && ev.data.type === 'hello') worker.hellos.push(ev.data.tab);
      handle(ev);
    };
    this.port = tabEnd;
    this.addEventListener = () => {};
  }
  return b;
}

class NoEventSource {
  constructor(url) { throw new Error(`the tab fell back to its own EventSource on ${url}`); }
}

/** The stream a tab opens of its own, as `EventSource`: `opened` lists each one's URL, and
 * `emit(name)` hands the last one's listeners an event. */
function ownStreams() {
  const opened = [];
  class OwnSource {
    constructor(url) { this.listeners = {}; opened.push(url); OwnSource.last = this; }
    addEventListener(name, fn) { (this.listeners[name] = this.listeners[name] || []).push(fn); }
  }
  return { EventSource: OwnSource, opened, emit: name => (OwnSource.last.listeners[name] || []).forEach(fn => fn({ data: '{}' })) };
}

/** A board tab of `board` in `b`, through the page's own `openSharedStream`: its beats
 * (`beat()`) and its timers (`runTimers()`) run when the check says, and `show()` and
 * `hide()` change what `document.visibilityState` says. `heard` lists every 'open' and
 * 'watcher' it is handed. `EventSource` is what a stream of its own would be. */
function tab(b, board, EventSource = NoEventSource) {
  const beats = [];
  const timers = [];
  const docListeners = {};
  const doc = {
    visibilityState: 'visible',
    addEventListener(name, fn) { (docListeners[name] = docListeners[name] || []).push(fn); },
  };
  const win = { SharedWorker: b.SharedWorker, navigator: {}, document: doc, addEventListener() {} };
  const open = new Function('window', 'EventSource', 'setInterval', 'setTimeout', `return (${openSharedStream.toString()});`)(
    win, EventSource, fn => { beats.push(fn); return beats.length; }, fn => { timers.push(fn); return timers.length; },
  );
  const stream = open({ worker: STREAM_WORKER_URL, fallback: `/api/board/${board}/events?stages=held`, board, held: true });
  const heard = [];
  for (const name of ['open', 'watcher']) stream.addEventListener(name, () => heard.push(name));
  const visibility = state => {
    doc.visibilityState = state;
    for (const fn of docListeners.visibilitychange || []) fn();
  };
  return {
    heard,
    beat: () => beats.forEach(fn => fn()),
    runTimers: () => timers.splice(0).forEach(fn => fn()),
    hide: () => visibility('hidden'),
    show: () => visibility('visible'),
  };
}

/** A tab of a fresh browser, registered on its worker's stream and told so. */
async function registeredTab(EventSource) {
  const b = browser();
  const t = tab(b, 'b_board', EventSource);
  await settle();
  b.started[0].openStream('stream-1');
  await settle();
  assert.deepEqual(t.heard, ['open', 'watcher'], 'setup: the tab was never registered on its worker');
  return { b, t };
}

await check('a tab beating a live worker, and shown again beside it, keeps it: no second worker, no second open', async () => {
  const { b, t } = await registeredTab();
  for (let i = 0; i < 3; i++) {
    t.beat();
    await settle();
  }
  t.hide();
  t.show();
  await settle();
  t.runTimers();
  t.beat();
  await settle();
  assert.equal(b.started.length, 1, `a live worker was replaced: ${b.started.length} workers started`);
  assert.deepEqual(t.heard, ['open', 'watcher']);
});

await check('a tab hidden long enough for Chrome to beat it once a minute, shown again, its overdue beat running before the worker answers the beat it said on showing, keeps its worker: no unwatch, no second open', async () => {
  const { b, t } = await registeredTab();
  t.hide();
  for (let i = 0; i < 3; i++) {
    t.beat();
    await settle();
  }
  t.show();
  t.beat();
  await settle();
  t.runTimers();
  t.beat();
  await settle();
  assert.equal(b.started.length, 1, `a live worker was replaced: ${b.started.length} workers started`);
  assert.deepEqual(b.started[0].posts.filter(route => route !== 'beat'), ['watch'], 'the worker dropped the tab and registered it again, so the daemon saw it leave and come back');
  assert.deepEqual(t.heard, ['open', 'watcher']);
});

await check('a tab whose worker ended opens a fresh one at its second beat, says hello there, and hears open and watcher again to re-read the board', async () => {
  const { b, t } = await registeredTab();
  b.started[0].ended = true;
  t.beat();
  await settle();
  t.beat();
  await settle();
  assert.equal(b.started.length, 2, 'the tab stayed on its ended worker');
  assert.equal(b.started[1].hellos.length, 1, 'the tab never said hello to the fresh worker');
  b.started[1].openStream('stream-2');
  await settle();
  t.runTimers();
  assert.deepEqual(t.heard, ['open', 'watcher', 'open', 'watcher']);
});

await check('a tab shown again finds its ended worker without waiting for its next beat', async () => {
  const { b, t } = await registeredTab();
  t.hide();
  b.started[0].ended = true;
  t.show();
  await settle();
  t.runTimers();
  await settle();
  assert.equal(b.started.length, 2, 'the tab shown again stayed on its ended worker');
  b.started[1].openStream('stream-2');
  await settle();
  assert.deepEqual(t.heard, ['open', 'watcher', 'open', 'watcher']);
});

for (const [gone, how] of [['said', 'the browser says so'], ['silent', 'the browser says nothing']]) await check(`a tab whose worker ended after a daemon update took its script away, and ${how}, opens a stream of its own, hears open and watcher there to re-read the board, and stops asking for the script`, async () => {
  const own = ownStreams();
  const { b, t } = await registeredTab(own.EventSource);
  b.gone = gone;
  b.started[0].ended = true;
  t.beat();
  await settle();
  t.beat();
  await settle();
  if (gone === 'silent') t.runTimers();
  assert.deepEqual(own.opened, ['/api/board/b_board/events?stages=held'], 'the tab never opened a stream of its own');
  own.emit('open');
  own.emit('watcher');
  assert.deepEqual(t.heard, ['open', 'watcher', 'open', 'watcher']);
  const connects = b.connects;
  for (let i = 0; i < 3; i++) {
    t.beat();
    await settle();
  }
  t.hide();
  t.show();
  t.runTimers();
  await settle();
  assert.equal(b.connects, connects, 'the tab on its own stream still asks for the worker script that is gone');
  assert.equal(own.opened.length, 1);
});

await check('a tab registering again on a fresh port to the same worker, its first watch still unanswered, hears one watcher there, and the Watcher the first watch made is let go', async () => {
  const b = browser();
  const hello = { type: 'hello', tab: 'tabone', board: 'b_board', held: true, lock: null };
  const first = new b.SharedWorker(STREAM_WORKER_URL, { name: 'claude-board-stream' });
  b.started[0].openStream('stream-1');
  const second = new b.SharedWorker(STREAM_WORKER_URL, { name: 'claude-board-stream' });
  const heard = [];
  second.port.onmessage = ev => { if (ev.data.type === 'event') heard.push(ev.data.event); };
  first.port.postMessage(hello);
  second.port.postMessage(hello);
  await settle();
  assert.deepEqual(heard, ['open', 'watcher'], 'the fresh port heard the first registration\'s watcher as well as its own');
  assert.deepEqual(b.started[0].posts, ['watch', 'watch', 'unwatch'], 'the first registration\'s Watcher stayed on the daemon');
});

await check('a daemon-wide missions event reaches a board tab beside the tabs with no board, so a round\'s page reads its outline again; every other daemon-wide event reaches only the tabs with no board', async () => {
  const b = browser();
  const heard = { board: [], index: [] };
  for (const [name, board] of [['board', 'b_board'], ['index', null]]) {
    const port = new b.SharedWorker(STREAM_WORKER_URL, { name: 'claude-board-stream' }).port;
    port.onmessage = ev => { if (ev.data.type === 'event' && ev.data.event !== 'open' && ev.data.event !== 'watcher') heard[name].push([ev.data.event, ev.data.data]); };
    port.postMessage({ type: 'hello', tab: `tab-${name}`, board, held: !!board, lock: null });
  }
  b.started[0].openStream('stream-1');
  await settle();
  for (const [event, data] of [['missions', { key: 'WORK', now: 1 }], ['waiting', { total: 2, now: 1 }], ['pomodoro', { now: 1 }]]) {
    b.started[0].sources.at(-1).onmessage({ data: JSON.stringify({ to: null, event, data }) });
  }
  await settle();
  assert.deepEqual(heard, {
    board: [['missions', '{"key":"WORK","now":1}']],
    index: [['missions', '{"key":"WORK","now":1}'], ['waiting', '{"total":2,"now":1}'], ['pomodoro', '{"now":1}']],
  });
});

// A board tab's catch-up on each connect of its stream: the real page script in the DOM
// stand-in, on the same stand-in worker, its pages served by a real daemon, and each read
// it makes of the board counted.

const { home, secret } = secretHome('claude-board-stream-worker-');
const daemonFetch = secretFetch(secret);
const { server, port } = await startServer({ home, port: 0 });
const base = `http://127.0.0.1:${port}`;
const realFetch = globalThis.fetch;
const realParser = globalThis.DOMParser;

/** The page of `boardId` as the daemon serves it, running the real page script in a tab of
 * `b`, the worker answering each `watch` with the board's version as the daemon does; with
 * no `b`, in a browser with no SharedWorker, on `EventSource`. Its timers never run. */
async function boardTab(b, boardId, EventSource = NoEventSource) {
  const document = parseHTML(await (await daemonFetch(`${base}/b/${boardId}`)).text());
  const window = document.defaultView;
  if (b) {
    b.version = () => boardVersionOf(readBoard(boardId, home));
    window.SharedWorker = b.SharedWorker;
  }
  const realInterval = globalThis.setInterval;
  globalThis.setInterval = () => 0;
  try {
    new Function('document', 'window', 'location', 'EventSource', ui)(document, window, { protocol: 'http:' }, EventSource);
  } finally {
    globalThis.setInterval = realInterval;
  }
  const visibility = state => {
    document.visibilityState = state;
    document.hidden = state !== 'visible';
    document.dispatchEvent({ type: 'visibilitychange' });
  };
  return {
    document,
    leave: () => window.dispatchEvent({ type: 'pagehide', persisted: true }),
    restore: () => window.dispatchEvent({ type: 'pageshow', persisted: true }),
    hide: () => visibility('hidden'),
    show: () => visibility('visible'),
  };
}

/** A tab's stream of its own on the daemon, as `EventSource`: 'open' once the daemon answers,
 * as the browser fires it, ahead of anything the daemon sends, then each named event, in
 * order. `opened` lists each one; `heard` counts the 'watcher' events it handed on;
 * `reconnect()` drops the connection and opens another, as the browser does after a drop or
 * on a Back or Forward restore; `closeAll()` drops them all. */
function daemonStreams() {
  const opened = [];
  class DaemonSource {
    constructor(url) {
      this.url = url;
      this.listeners = {};
      this.watchers = 0;
      opened.push(this);
      this.connect();
    }
    addEventListener(name, fn) { (this.listeners[name] = this.listeners[name] || []).push(fn); }
    emit(name, data) { (this.listeners[name] || []).forEach(fn => fn({ data })); }
    connect() {
      this.req = http.get({ host: '127.0.0.1', port, path: this.url, headers: { [SECRET_HEADER]: secret } }, res => {
        this.emit('open');
        let buf = '';
        res.setEncoding('utf8');
        res.on('data', chunk => {
          buf += chunk;
          for (let i; (i = buf.indexOf('\n\n')) !== -1; buf = buf.slice(i + 2)) {
            const lines = buf.slice(0, i).split('\n');
            const name = lines.find(l => l.startsWith('event: '));
            const data = lines.find(l => l.startsWith('data: '));
            if (!name || !data) continue;
            this.emit(name.slice('event: '.length), data.slice('data: '.length));
            if (name === 'event: watcher') this.watchers++;
          }
        });
      });
      this.req.on('error', () => { /* dropped by the check */ });
    }
    reconnect() {
      this.req.destroy();
      this.connect();
    }
  }
  return { EventSource: DaemonSource, opened, closeAll: () => opened.forEach(s => s.req.destroy()) };
}

/** Runs `fn` with the page's reads routed to the daemon: `fn({ boardReads, settle })`,
 * `boardReads()` each read of the whole board the page made, `settle()` resolving once no
 * read is out and the page has done what each answer set off. */
async function withReads(boardId, fn) {
  const reads = [];
  let out = 0;
  globalThis.DOMParser = class { parseFromString(text) { return parseHTML(text); } };
  globalThis.fetch = async (url, opts) => {
    const u = String(url);
    if (!u.startsWith('/b/')) return { ok: true, status: 200, json: async () => ({ ok: true }), text: async () => '{}' };
    reads.push(u);
    out++;
    try {
      const r = await daemonFetch(`${base}${u}`, opts);
      const text = await r.text();
      return { ok: r.ok, status: r.status, text: async () => text };
    } finally {
      out--;
    }
  };
  const settle = async () => {
    for (let quiet = 0; quiet < 5;) {
      await new Promise(resolve => setTimeout(resolve, 5));
      quiet = out ? 0 : quiet + 1;
    }
  };
  const whole = new Set([`/b/${boardId}`, `/b/${boardId}?stages=held`]);
  try {
    return await fn({ boardReads: () => reads.filter(u => whole.has(u)), settle });
  } finally {
    globalThis.fetch = realFetch;
    globalThis.DOMParser = realParser;
  }
}

const roundOne = title => ({
  title,
  blocks: [
    { kind: 'markdown', text: 'ROUND-ONE' },
    { kind: 'html', html: '<p>STAGE-ONE</p>' },
    { kind: 'question', prompt: 'Ship it?', widget: 'single', options: [{ label: 'yes' }, { label: 'no' }] },
  ],
});
/** Posts a block to the open round of `boardId`, which the tab's stream never pushes. */
const postNewer = boardId => postBoard(port, secret, { boardId, blocks: [{ kind: 'markdown', text: 'NEWER-BLOCK' }] });
/** Retitles the open round of `boardId`, its blocks re-posted as they are: the board changes, no block does. */
const retitle = async boardId => {
  const board = readBoard(boardId, home);
  const open = board.rounds[board.rounds.length - 1].n;
  const blocks = board.blocks.filter(b => b.round === open)
    .map(({ id, kind, text, html, prompt, widget, options }) => ({ id, kind, text, html, prompt, widget, options }));
  const before = boardVersionOf(board);
  await postBoard(port, secret, { boardId, title: `${board.title}, retitled`, blocks });
  assert.notEqual(boardVersionOf(readBoard(boardId, home)), before, 'setup: the retitle left the board as it was');
};
const showsNewer = document => document.querySelectorAll('.round').some(r => r.textContent.includes('NEWER-BLOCK'));

try {
  await check('a board page whose stream reports, on connecting, the version the page holds reads the board no second time', async () => {
    const { boardId } = await postBoard(port, secret, roundOne('Same version'));
    await withReads(boardId, async ({ boardReads, settle }) => {
      const b = browser();
      await boardTab(b, boardId);
      await settle();
      b.started[0].openStream('stream-1');
      await settle();
      assert.deepEqual(b.started[0].posts.filter(r => r === 'watch'), ['watch'], 'setup: the tab was never registered on its worker');
      assert.deepEqual(boardReads(), [], 'the page read the board it already holds');
    });
  });

  await check('a board page whose stream reports a version other than the one it holds reads the board once and shows the newer state', async () => {
    const { boardId } = await postBoard(port, secret, roundOne('Newer version'));
    await withReads(boardId, async ({ boardReads, settle }) => {
      const b = browser();
      const { document } = await boardTab(b, boardId);
      await postNewer(boardId);
      await settle();
      assert.equal(showsNewer(document), false, 'setup: the page already shows the newer block');
      b.started[0].openStream('stream-1');
      await settle();
      assert.equal(boardReads().length, 1, `the page read the board ${boardReads().length} times`);
      assert.ok(showsNewer(document), 'the page does not show the block its read brought in');
    });
  });

  await check('a Back or Forward restore whose stream reports the version the page holds reads the board no second time', async () => {
    const { boardId } = await postBoard(port, secret, roundOne('Restored, same version'));
    await withReads(boardId, async ({ boardReads, settle }) => {
      const b = browser();
      const t = await boardTab(b, boardId);
      b.started[0].openStream('stream-1');
      await settle();
      t.leave();
      await settle();
      t.restore();
      await settle();
      assert.deepEqual(b.started[0].posts.filter(r => r !== 'beat'), ['watch', 'unwatch', 'watch'], 'setup: the restore did not register the tab again');
      assert.deepEqual(boardReads(), [], 'the restored page read the board it already holds');
    });
  });

  await check('a Back or Forward restore whose stream reports a version other than the one the page holds reads the board once and shows the newer state', async () => {
    const { boardId } = await postBoard(port, secret, roundOne('Restored, newer version'));
    await withReads(boardId, async ({ boardReads, settle }) => {
      const b = browser();
      const t = await boardTab(b, boardId);
      b.started[0].openStream('stream-1');
      await settle();
      assert.deepEqual(boardReads(), [], 'setup: the page read the board on its first connect');
      t.leave();
      await settle();
      await postNewer(boardId);
      t.restore();
      await settle();
      assert.equal(boardReads().length, 1, `the restored page read the board ${boardReads().length} times`);
      assert.ok(showsNewer(t.document), 'the restored page does not show the block its read brought in');
    });
  });

  await check('a board page whose shared stream reconnects reads the board again when the board changed meanwhile, and shows the newer state', async () => {
    const { boardId } = await postBoard(port, secret, roundOne('Reconnected, newer version'));
    await withReads(boardId, async ({ boardReads, settle }) => {
      const b = browser();
      const { document } = await boardTab(b, boardId);
      b.started[0].openStream('stream-1');
      await settle();
      assert.deepEqual(boardReads(), [], 'setup: the page read the board on its first connect');
      await postNewer(boardId);
      b.started[0].openStream('stream-2');
      await settle();
      assert.equal(boardReads().length, 1, `the page read the board ${boardReads().length} times`);
      assert.ok(showsNewer(document), 'the page does not show the block its read brought in');
    });
  });

  await check('a board page whose catch-up found no block changed, the round only retitled, holds the board it read: its next reconnect reports that version and reads nothing', async () => {
    const { boardId } = await postBoard(port, secret, roundOne('Retitled'));
    await withReads(boardId, async ({ boardReads, settle }) => {
      const b = browser();
      await boardTab(b, boardId);
      b.started[0].openStream('stream-1');
      await settle();
      assert.deepEqual(boardReads(), [], 'setup: the page read the board on its first connect');
      await retitle(boardId);
      b.started[0].openStream('stream-2');
      await settle();
      assert.equal(boardReads().length, 1, `the catch-up read the board ${boardReads().length} times`);
      b.started[0].openStream('stream-3');
      await settle();
      assert.equal(boardReads().length, 1, 'the reconnect after the catch-up read the board again');
    });
  });

  // Chrome restoring a page from its back/forward cache fires both 'visibilitychange'
  // (the tab beats) and a persisted 'pageshow' (it says hello), the beat first, after the
  // 'pagehide' that left had said bye.
  const leaveAndRestore = async (t, settle, whileAway) => {
    t.leave();
    t.hide();
    await settle();
    await whileAway();
    t.show();
    t.restore();
    await settle();
  };

  await check('a Back or Forward restore heard as both a beat and a hello registers the tab once and, its stream reporting the version the page holds, reads the board no second time', async () => {
    const { boardId } = await postBoard(port, secret, roundOne('Beat and hello, same version'));
    await withReads(boardId, async ({ boardReads, settle }) => {
      const b = browser();
      const t = await boardTab(b, boardId);
      b.started[0].openStream('stream-1');
      await settle();
      await leaveAndRestore(t, settle, async () => {});
      assert.deepEqual(boardReads(), [], 'the restored page read the board it already holds');
      assert.deepEqual(b.started[0].posts.filter(r => r !== 'beat'), ['watch', 'unwatch', 'watch'], 'the restore registered the tab other than once');
    });
  });

  await check('a Back or Forward restore heard as both a beat and a hello registers the tab once and, its stream reporting another version, reads the board once and shows the newer state', async () => {
    const { boardId } = await postBoard(port, secret, roundOne('Beat and hello, newer version'));
    await withReads(boardId, async ({ boardReads, settle }) => {
      const b = browser();
      const t = await boardTab(b, boardId);
      b.started[0].openStream('stream-1');
      await settle();
      assert.deepEqual(boardReads(), [], 'setup: the page read the board on its first connect');
      await leaveAndRestore(t, settle, () => postNewer(boardId));
      assert.equal(boardReads().length, 1, `the restored page read the board ${boardReads().length} times`);
      assert.ok(showsNewer(t.document), 'the restored page does not show the block its read brought in');
      assert.deepEqual(b.started[0].posts.filter(r => r !== 'beat'), ['watch', 'unwatch', 'watch'], 'the restore registered the tab other than once');
    });
  });

  // A tab with no SharedWorker (Chrome on Android, a worker script gone after an update)
  // holds a stream of its own, whose 'open' the browser fires before the daemon has said
  // anything: the version comes on the daemon's first frame, 'watcher'.

  /** A tab of `boardId` on a stream of its own, its first connect heard. */
  const fallbackTab = async (streams, boardId) => {
    const t = await boardTab(null, boardId, streams.EventSource);
    assert.equal(streams.opened.length, 1, 'setup: the tab opened no stream of its own');
    assert.equal(streams.opened[0].url, `/api/board/${boardId}/events?stages=held`);
    await waitFor(() => streams.opened[0].watchers === 1, { what: 'the stream\'s watcher frame' });
    return t;
  };
  /** The tab's stream reconnecting, and its watcher frame heard. */
  const reconnected = async source => {
    const heard = source.watchers;
    source.reconnect();
    await waitFor(() => source.watchers > heard, { what: 'the reconnected stream\'s watcher frame' });
  };

  await check('a board page on a stream of its own whose daemon reports, on connecting, the version the page holds reads the board no second time', async () => {
    const { boardId } = await postBoard(port, secret, roundOne('Own stream, same version'));
    const streams = daemonStreams();
    try {
      await withReads(boardId, async ({ boardReads, settle }) => {
        await fallbackTab(streams, boardId);
        await settle();
        assert.deepEqual(boardReads(), [], 'the page read the board it already holds');
      });
    } finally {
      streams.closeAll();
    }
  });

  await check('a board page on a stream of its own whose daemon reports a version other than the one it holds reads the board once and shows the newer state', async () => {
    const { boardId } = await postBoard(port, secret, roundOne('Own stream, newer version'));
    const streams = daemonStreams();
    try {
      await withReads(boardId, async ({ boardReads, settle }) => {
        const { document } = await fallbackTab(streams, boardId);
        await settle();
        await postNewer(boardId);
        await reconnected(streams.opened[0]);
        await settle();
        assert.equal(boardReads().length, 1, `the page read the board ${boardReads().length} times`);
        assert.ok(showsNewer(document), 'the page does not show the block its read brought in');
      });
    } finally {
      streams.closeAll();
    }
  });

  await check('a Back or Forward restore on a stream of its own whose daemon reports the version the page holds reads the board no second time', async () => {
    const { boardId } = await postBoard(port, secret, roundOne('Own stream restored, same version'));
    const streams = daemonStreams();
    try {
      await withReads(boardId, async ({ boardReads, settle }) => {
        const t = await fallbackTab(streams, boardId);
        await settle();
        t.leave();
        t.restore();
        await reconnected(streams.opened[0]);
        await settle();
        assert.deepEqual(boardReads(), [], 'the restored page read the board it already holds');
      });
    } finally {
      streams.closeAll();
    }
  });

  await check('a Back or Forward restore on a stream of its own whose daemon reports a version other than the one the page holds reads the board once and shows the newer state', async () => {
    const { boardId } = await postBoard(port, secret, roundOne('Own stream restored, newer version'));
    const streams = daemonStreams();
    try {
      await withReads(boardId, async ({ boardReads, settle }) => {
        const t = await fallbackTab(streams, boardId);
        await settle();
        assert.deepEqual(boardReads(), [], 'setup: the page read the board on its first connect');
        t.leave();
        await postNewer(boardId);
        t.restore();
        await reconnected(streams.opened[0]);
        await settle();
        assert.equal(boardReads().length, 1, `the restored page read the board ${boardReads().length} times`);
        assert.ok(showsNewer(t.document), 'the restored page does not show the block its read brought in');
      });
    } finally {
      streams.closeAll();
    }
  });

  await check('a push that throws partway, after the page took on its board, has the next connect read the board though the daemon reports the version the page holds, and the page shows what the push carried', async () => {
    const { boardId } = await postBoard(port, secret, roundOne('A push that threw'));
    const streams = daemonStreams();
    try {
      await withReads(boardId, async ({ boardReads, settle }) => {
        const { document } = await fallbackTab(streams, boardId);
        await settle();
        const query = document.querySelector.bind(document);
        let thrown = 0;
        document.querySelector = sel => {
          if (sel === '.round[data-round="1"]' && !thrown++) throw new Error('a push that throws partway');
          return query(sel);
        };
        await postNewer(boardId);
        await waitFor(() => thrown, { what: 'the amend push' });
        await settle();
        assert.equal(showsNewer(document), false, 'setup: the push drew its block');
        await reconnected(streams.opened[0]);
        await settle();
        assert.equal(boardReads().length, 1, `the page read the board ${boardReads().length} times`);
        assert.ok(showsNewer(document), 'the page does not show the block the push carried');
        await reconnected(streams.opened[0]);
        await settle();
        assert.equal(boardReads().length, 1, 'a connect after the repair, reporting the version the page holds, read the board again');
      });
    } finally {
      streams.closeAll();
    }
  });
} finally {
  await new Promise(resolve => server.close(resolve));
  rmSync(home, { recursive: true, force: true });
}

finish('check-stream-worker');
