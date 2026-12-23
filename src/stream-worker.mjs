// The browser half of the shared stream (ADR 144): one SharedWorker per browser holds the
// one connection to the daemon (`GET /api/stream`), and every board tab and index tab
// talks to it over a MessagePort instead of opening an EventSource of its own. Chrome
// allows six connections per host over plain HTTP, and a reviewer through an SSH tunnel
// holding six tabs used to leave the seventh page waiting for a free slot.
//
// Two functions, each spliced by `.toString()` into what runs in the browser, so neither
// may reach anything in this module's scope: `openSharedStream` into the board page's and
// the index's scripts, and `streamWorker` into the worker's own source.
//
// Presence: a tab holds a Web Lock for its life and beats the worker; the worker drops a
// tab when the lock frees (the tab is gone), on its `pagehide`, or after a long silence,
// and beats the daemon for every tab it holds. The daemon drops a Watcher whose beats stop
// (src/browser-stream.mjs), so the stranded rule still sees a closed tab at once.
//
// The worker answers every hello and beat, and a tab whose worker has stopped answering
// opens a fresh one: Chrome tells a tab nothing when its worker ends or crashes, and a tab
// left on a dead port hears no push again, a round answered elsewhere included. A worker
// whose script will not load (its URL gone with a daemon update) mostly says so, with an
// 'error', but Chrome loses some of them: a tab whose fresh worker answers nothing either
// opens a stream of its own.

import { createHash } from 'node:crypto';

/** A board's version: a 64-bit hash, prefixed by its length, of `text`, the board's client
 * copy as JSON (src/render.mjs's boardForClient, the page's `#board-data`). The daemon
 * reports it on each connect of a board tab (src/browser-stream.mjs's boardVersionOf) and
 * the tab hashes its own copy (src/ui.mjs), reading the board only when the two differ.
 * Spliced by `.toString()` into the board page's script. */
export function boardVersion(text) {
  var h1 = 0xdeadbeef ^ text.length;
  var h2 = 0x41c6ce57 ^ text.length;
  for (var i = 0; i < text.length; i++) {
    var c = text.charCodeAt(i);
    h1 = Math.imul(h1 ^ c, 2654435761);
    h2 = Math.imul(h2 ^ c, 1597334677);
  }
  h1 = Math.imul(h1 ^ (h1 >>> 16), 2246822507) ^ Math.imul(h2 ^ (h2 >>> 13), 3266489909);
  h2 = Math.imul(h2 ^ (h2 >>> 16), 2246822507) ^ Math.imul(h1 ^ (h1 >>> 13), 3266489909);
  var hex = function (n) { return ('0000000' + (n >>> 0).toString(16)).slice(-8); };
  return text.length.toString(36) + '-' + hex(h2) + hex(h1);
}

/** Opens this page's stream: through the browser's shared worker where there is one, else
 * an EventSource of its own on `opts.fallback`, as every page did before ADR 144, and as a
 * tab does once its worker is gone and a fresh one does not answer. Answers
 * an object whose `addEventListener(name, fn)` hears the same events, `fn({ data })` with
 * `data` the event's JSON text: 'open' each time the stream (re)connects (for a board tab,
 * once its Watcher exists), then the board's or the daemon's own events, a board tab's
 * first being 'watcher', `{ id, version }`, as on its own EventSource.
 *
 * `opts`: `worker` (the worker's URL), `fallback` (the stream URL without a worker),
 * `board` (the board id, or null for the daemon-wide events), `held` (the page fills a
 * held stage frame, src/ui.mjs). */
export function openSharedStream(opts) {
  // Read off window, never as bare globals: a check's stand-in window then decides, not
  // whatever the node process running it exposes (QUIRKS.md, the new Function harness).
  var Shared = window.SharedWorker;
  if (!opts.worker || typeof Shared !== 'function') return new EventSource(opts.fallback);
  var listeners = {};
  var port = null;
  // The stream of its own a tab opens once no worker answers it.
  var own = null;
  // Hellos and beats said on this port, and the worker's answers heard on it: the worker
  // answers each, in order, so `answered` past n means the n-th one was answered.
  var said = 0;
  var answered = 0;
  // `said` as the last beat left it: one of those still unanswered at the next beat is a
  // full interval old. One said since, the beat a tab says on showing again, is not.
  var due = 0;
  function connect() {
    var worker;
    try {
      worker = new Shared(opts.worker, { name: 'claude-board-stream' });
    } catch (e) {
      return false;
    }
    var mine = worker.port;
    port = mine;
    said = 0;
    answered = 0;
    due = 0;
    // Fired when the script fails to load: a 404 once a daemon update renamed it, which a
    // fresh worker of the same URL would only hit again. A worker that ran and ended says
    // nothing; the beats find that one.
    worker.addEventListener('error', function () {
      if (port === mine && !answered) ownStream();
    });
    mine.onmessage = function (ev) {
      var m = ev.data;
      if (!m) return;
      if (m.type === 'ack') { answered++; return; }
      if (m.type !== 'event') return;
      (listeners[m.event] || []).forEach(function (fn) {
        try { fn({ data: m.data }); } catch (e) { /* one listener's throw never silences the rest */ }
      });
    };
    mine.start();
    return true;
  }
  function ownStream() {
    if (own) return;
    // Goodbye first: a worker only slow to start would hold this tab as a second Watcher.
    try { port.postMessage({ type: 'bye', tab: tab }); port.close(); } catch (e) { /* already gone */ }
    own = new EventSource(opts.fallback);
    for (var name in listeners) listeners[name].forEach(function (fn) { own.addEventListener(name, fn); });
  }
  if (!connect()) return new EventSource(opts.fallback);
  var tab = Math.random().toString(36).slice(2) + Date.now().toString(36);
  var lockName = 'claude-board-tab-' + tab;
  var locks = window.navigator && window.navigator.locks;
  var hasLocks = !!locks && typeof locks.request === 'function';
  function say(type) {
    if (own) return;
    if (type === 'hello' || type === 'beat') said++;
    port.postMessage({ type: type, tab: tab, board: opts.board || null, held: !!opts.held, lock: hasLocks ? lockName : null });
  }
  function hello() { say('hello'); }
  // The same URL and name start a fresh worker once the old one is gone, and its hello
  // registers this tab there: the tab hears 'open' and re-reads what it missed. A worker
  // that was only slow is the same worker again, and takes the tab back. One that answers
  // nothing in two seconds never started.
  function reopen() {
    try { port.close(); } catch (e) { /* already gone */ }
    if (!connect()) { ownStream(); return; }
    hello();
    var asked = port;
    setTimeout(function () { if (port === asked && !answered) ownStream(); }, 2000);
  }
  // The worker waits on this lock to learn the tab is gone, so the tab holds it before it
  // says hello: a worker asking first would be granted it and drop the tab at once.
  if (hasLocks) {
    locks.request(lockName, function () {
      hello();
      return new Promise(function () {});
    });
  } else {
    hello();
  }
  // A worker answers within a moment, so a hello or beat said by the last beat and still
  // unanswered at this one means the worker is gone. The test is that old message's, not
  // any: Chrome runs a hidden tab's overdue beat the moment it shows again, before the
  // answer to the beat said on showing has landed, and a live worker taken for gone drops
  // the tab and registers it again, its Watcher leaving the board and coming back.
  setInterval(function () {
    if (own) return;
    if (answered < due) reopen();
    else say('beat');
    due = said;
  }, 5000);
  // A tab shown again asks at once rather than at its next beat, which Chrome runs once a
  // minute in a tab hidden for five, and gives that beat two seconds.
  var doc = window.document;
  if (doc && typeof doc.addEventListener === 'function') {
    doc.addEventListener('visibilitychange', function () {
      if (own || doc.visibilityState !== 'visible') return;
      say('beat');
      var asked = port;
      var mark = said;
      setTimeout(function () { if (!own && port === asked && answered < mark) reopen(); }, 2000);
    });
  }
  window.addEventListener('pagehide', function () { if (!own) port.postMessage({ type: 'bye', tab: tab }); });
  window.addEventListener('pageshow', function (ev) { if (ev.persisted) hello(); });
  return {
    addEventListener: function (name, fn) {
      (listeners[name] = listeners[name] || []).push(fn);
      if (own) own.addEventListener(name, fn);
    },
  };
}

/** The worker: one EventSource on `/api/stream` for every tab connected to it. Each frame
 * on that stream is `{ to, event, data }`: `to` null for a daemon-wide event, handed to
 * every tab with no board, and to every board tab too when it is one of `config.boardEvents`
 * (`BOARD_TAB_DAEMON_EVENTS`); else the Watcher id it is for, handed to that Watcher's tab.
 * The stream's first frame names it (`stream`), and every board tab is then registered
 * (`POST /api/stream/<id>/watch`); a reconnect is a new stream and registers them all
 * again, each tab hearing 'open' and its new 'watcher' as a reconnected EventSource did.
 *
 * `config.beatMs`: how often the worker beats the daemon; `config.tabSilenceMs`: how long a
 * tab may go without beating before it is dropped, past Chrome's once-a-minute timer
 * throttling of a tab hidden for five minutes. */
function streamWorker(config) {
  var tabs = {};
  var byWatcher = {};
  var streamId = null;
  var source = null;
  var registrations = 0;

  function send(t, event, data) {
    try { t.port.postMessage({ type: 'event', event: event, data: data === undefined ? '' : JSON.stringify(data) }); } catch (e) { /* the tab is gone; its lock or silence drops it */ }
  }

  function post(action, body) {
    return fetch('/api/stream/' + encodeURIComponent(streamId) + '/' + action, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(body),
    }).then(function (r) {
      if (!r.ok) throw new Error(action + ' answered ' + r.status);
      return r.json();
    });
  }

  function adopt(key, watcher, version) {
    var t = tabs[key];
    if (!t || t.watcher === watcher) return;
    if (t.watcher) delete byWatcher[t.watcher];
    t.watcher = watcher;
    byWatcher[watcher] = key;
    send(t, 'open');
    send(t, 'watcher', typeof version === 'string' ? { id: watcher, version: version } : { id: watcher });
  }

  function watch(key) {
    var t = tabs[key];
    if (!t || !t.board || !streamId || t.watcher || t.pending === streamId) return;
    var sid = streamId;
    t.pending = sid;
    post('watch', { tab: t.reg, board: t.board, held: t.held }).then(function (r) {
      if (streamId !== sid || !r || typeof r.watcher !== 'string') return;
      if (tabs[key] === t) adopt(key, r.watcher, r.version);
      else if (t.watcher !== r.watcher) post('unwatch', { watcher: r.watcher }).catch(function () { /* the daemon's own sweep drops it */ });
    }, function () { /* the next beat asks again */ }).then(function () {
      if (t.pending === sid) t.pending = null;
    });
  }

  function drop(key) {
    var t = tabs[key];
    if (!t) return;
    delete tabs[key];
    if (t.watcher) {
      delete byWatcher[t.watcher];
      if (streamId) post('unwatch', { watcher: t.watcher }).catch(function () { /* the daemon's own sweep drops it */ });
    }
  }

  function onFrame(ev) {
    var m;
    try { m = JSON.parse(ev.data); } catch (e) { return; }
    if (!m || typeof m.event !== 'string') return;
    var key;
    if (m.to == null && m.event === 'stream') {
      streamId = m.data && m.data.id;
      byWatcher = {};
      for (key in tabs) {
        tabs[key].watcher = null;
        tabs[key].pending = null;
        if (tabs[key].board) watch(key);
        else send(tabs[key], 'open');
      }
      return;
    }
    if (m.to == null) {
      var everyTab = config.boardEvents.indexOf(m.event) !== -1;
      for (key in tabs) if (everyTab || !tabs[key].board) send(tabs[key], m.event, m.data);
      return;
    }
    if (m.event === 'watcher') {
      for (key in tabs) if (m.data && tabs[key].reg === m.data.tab) adopt(key, m.to, m.data.version);
      return;
    }
    key = byWatcher[m.to];
    if (key && tabs[key]) send(tabs[key], m.event, m.data);
  }

  function connect() {
    source = new EventSource('/api/stream');
    source.onmessage = onFrame;
    source.onerror = function () {
      streamId = null;
      // A refused stream (a 401 once the secret rotates) is closed for good, unlike a
      // dropped one, which EventSource reopens on its own.
      if (source.readyState === 2) {
        source = null;
        setTimeout(connect, config.beatMs);
      }
    };
  }

  function register(port, m) {
    var held = tabs[m.tab];
    // A tab shown from the back/forward cache both beats and says hello, and the beat
    // registers it first: the hello is then that same showing's, not a second one.
    if (held && held.port === port) {
      held.beatAt = Date.now();
      return;
    }
    var t = { port: port, reg: m.tab + '-' + (++registrations).toString(36), board: typeof m.board === 'string' ? m.board : null, held: !!m.held, watcher: null, pending: null, beatAt: Date.now() };
    if (held) drop(m.tab);
    tabs[m.tab] = t;
    if (m.lock && self.navigator && self.navigator.locks) {
      self.navigator.locks.request(m.lock, function () { if (tabs[m.tab] === t) drop(m.tab); });
    }
    if (!t.board && streamId) send(t, 'open');
    watch(m.tab);
  }

  self.onconnect = function (e) {
    var port = e.ports[0];
    port.onmessage = function (ev) {
      var m = ev.data;
      if (!m || typeof m.tab !== 'string') return;
      // Answered first, so a tab hears its worker is alive however the rest goes.
      if (m.type === 'hello' || m.type === 'beat') port.postMessage({ type: 'ack' });
      // A beat from a tab this worker no longer holds (dropped for silence while the
      // machine slept) registers it again, so a live tab never stays dropped.
      if (m.type === 'hello' || (m.type === 'beat' && !tabs[m.tab])) {
        register(port, m);
      } else if (m.type === 'beat') {
        if (tabs[m.tab].port === port) tabs[m.tab].beatAt = Date.now();
      } else if (m.type === 'bye') {
        if (tabs[m.tab] && tabs[m.tab].port === port) drop(m.tab);
      }
    };
    port.start();
  };

  setInterval(function () {
    var now = Date.now();
    var key;
    for (key in tabs) if (now - tabs[key].beatAt > config.tabSilenceMs) drop(key);
    if (!streamId) return;
    var watchers = [];
    for (key in tabs) {
      if (tabs[key].watcher) watchers.push(tabs[key].watcher);
      else watch(key);
    }
    if (!watchers.length) return;
    var sid = streamId;
    post('beat', { watchers: watchers }).then(function (r) {
      if (streamId !== sid || !r || !Array.isArray(r.unknown)) return;
      r.unknown.forEach(function (w) {
        var k = byWatcher[w];
        if (!k || !tabs[k]) return;
        delete byWatcher[w];
        tabs[k].watcher = null;
        watch(k);
      });
    }, function () { /* the next beat tries again */ });
  }, config.beatMs);

  connect();
}

export const STREAM_WORKER_BEAT_MS = 5000;

/** The daemon-wide events a board tab hears beside its board's own, through the worker or on
 * its own stream (src/server.mjs's handleEvents): `missions`, on which a round's page reads
 * its outline again (src/ui.mjs's touchesOutline). */
export const BOARD_TAB_DAEMON_EVENTS = ['missions'];

export const STREAM_WORKER_SOURCE = `(${streamWorker.toString()})(${JSON.stringify({ beatMs: STREAM_WORKER_BEAT_MS, tabSilenceMs: 75000, boardEvents: BOARD_TAB_DAEMON_EVENTS })});\n`;

/** Named by its own bytes, so a daemon update hands new tabs a new worker while tabs still
 * on the old page keep the old one. */
export const STREAM_WORKER_FILE = `worker-${createHash('sha256').update(STREAM_WORKER_SOURCE, 'utf8').digest('hex').slice(0, 16)}.js`;

export const STREAM_WORKER_URL = `/api/stream/${STREAM_WORKER_FILE}`;
