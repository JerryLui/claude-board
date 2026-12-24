// The Chrome/CDP harness every real-browser check (test/browser-check-*.mjs) shares.
// The branch's own bin/daemon.mjs on a scratch port and a scratch store, headless
// Chrome over the DevTools Protocol with Node's native WebSocket (zero npm
// dependencies), and a `--proxy-server` witness for the checks that assert what left
// the machine. A fix for a CDP trap lands here once.
//
// Not a check, and no browser check is on test/run.mjs's explicit list: that suite
// has to pass on a machine with no Chrome installed. Each browser check stays
// runnable alone, by hand.
//
// Where the copies this replaced had drifted, the drift that changes what a passing
// run does is a parameter (`withChrome`'s `proxyPort` and `hideScrollbars`,
// `guardRun`'s `deadlineMs`, `evalIn`'s `awaitPromise` and `gesture`); the drift
// that changed only how a broken run ends (a timeout on a DevTools reply, a SIGKILL
// after a Chrome that will not quit) took the stricter copy.

import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import {
  mkdtempSync, rmSync, readFileSync, writeFileSync, copyFileSync, existsSync, mkdirSync, chmodSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import http from 'node:http';
import net from 'node:net';
import { randomBytes } from 'node:crypto';
import { abandonOpenRounds, addRound, applySubmit, createBoard } from '../src/board.mjs';
import { SECRET_HEADER, SESSION_COOKIE } from '../src/secret.mjs';
import { assetsNamedBy } from '../src/assets.mjs';
import { chromePath } from './chrome-path.mjs';
import { check, freePort, repoRoot, sleep, waitFor, withTimeout } from './support.mjs';

export const CHROME = chromePath();

/** Exits 1 with a pointer at the override when there is no Chrome to drive. */
export function requireChrome(label) {
  if (existsSync(CHROME)) return;
  console.error(`${label}: no Chrome at ${CHROME} (set CLAUDE_BOARD_CHROME_BIN to override).`);
  process.exit(1);
}

// ---------------------------------------------------------------------------
// Every child a check starts through this file dies with it, on every exit path:
// the normal finally blocks, a thrown error, Ctrl-C, and the whole-run watchdog.
const children = new Set();
const scratchDirs = new Set();
function killAll() {
  for (const c of children) { try { c.kill('SIGKILL'); } catch {} }
  for (const d of scratchDirs) { try { rmSync(d, { recursive: true, force: true }); } catch {} }
}

/** Kills every child and removes every scratch dir on exit and on SIGINT/SIGTERM,
 * and, given `deadlineMs`, ends the whole run with a failure once it has run that
 * long, so a hung Chrome or daemon is a red run and not a stuck one. */
export function guardRun(label, { deadlineMs = null } = {}) {
  process.on('exit', killAll);
  for (const sig of ['SIGINT', 'SIGTERM']) process.on(sig, () => { killAll(); process.exit(130); });
  if (deadlineMs == null) return;
  const watchdog = setTimeout(() => {
    console.error(`${label}: the whole run passed ${deadlineMs}ms; killing Chrome and the daemon`);
    process.exit(1);
  }, deadlineMs);
  watchdog.unref();
}

/** A fresh temp dir, removed on exit if nothing removed it first. */
export function scratchDir(prefix) {
  const d = mkdtempSync(path.join(tmpdir(), prefix));
  scratchDirs.add(d);
  return d;
}

/** One row through test/support.mjs's `check`, plus a `note(line)` handed to `fn`:
 * each note prints under the row's own line as `  # <line>`, pass or fail. A row
 * that measures a real browser reads numbers worth seeing beside a pass too. */
export async function row(name, fn) {
  const notes = [];
  await check(name, () => fn(line => notes.push(line)));
  for (const line of notes) console.log(`  # ${line}`);
}

// ---------------------------------------------------------------------------
// Headless Chrome over CDP. QUIRKS.md "The worktree hook refuses Chrome launched
// from the shell": it is spawned from node, never from a quoted shell path.
//
// Scrollbars follow the Mac's "Show scroll bars" setting (QUIRKS.md "Headless Chrome's
// scrollbars follow the Mac's Show scroll bars setting"), so a check that measures a
// bar picks one: `hideScrollbars` zeroes every bar; `classicScrollbars` draws classic
// 15px ones whatever the setting; with neither, the setting decides. `proxyPort`
// routes every request through the witness below and adds the flags that quiet the
// background traffic it would otherwise record.
//
// `classicScrollbars` is `-AppleShowScrollBars Always`, which macOS reads off any app's
// command line as a defaults override, in this Chrome only. Headless Chrome opens every
// bare argument as a page and refuses two, so `Always` replaces `about:blank` as the one
// it opens, and runs from the profile dir, where an empty file of that name makes the
// page a local file, not a lookup of the host `always`.
function launchChrome({ tag, proxyPort = null, hideScrollbars = false, classicScrollbars = false, manyWindows = false }) {
  if (hideScrollbars && classicScrollbars) throw new Error('withChrome: hideScrollbars and classicScrollbars contradict');
  const profile = scratchDir(`${tag}-profile-`);
  if (classicScrollbars) writeFileSync(path.join(profile, 'Always'), '');
  const chrome = spawn(CHROME, [
    '--headless=new', '--disable-gpu', '--use-mock-keychain',
    ...(hideScrollbars ? ['--hide-scrollbars'] : []),
    ...(manyWindows ? ['--disable-backgrounding-occluded-windows', '--disable-renderer-backgrounding', '--disable-background-timer-throttling'] : []),
    '--remote-debugging-port=0',
    `--user-data-dir=${profile}`, '--window-size=1280,900',
    ...(proxyPort == null ? [] : [`--proxy-server=127.0.0.1:${proxyPort}`]),
    '--disable-background-networking', '--disable-sync', '--disable-default-apps',
    '--disable-component-update', '--no-first-run', '--no-default-browser-check',
    ...(proxyPort == null ? [] : [
      '--disable-domain-reliability',
      '--disable-features=OptimizationHints,MediaRouter,AutofillServerCommunication,NetworkTimeServiceQuerying',
    ]),
    ...(classicScrollbars ? ['-AppleShowScrollBars', 'Always'] : ['about:blank']),
  ], { stdio: 'ignore', cwd: classicScrollbars ? profile : undefined });
  children.add(chrome);
  let chromeFailed = null;
  chrome.on('error', err => { chromeFailed = err; });

  async function endpoint() {
    const portFile = path.join(profile, 'DevToolsActivePort');
    const deadline = Date.now() + 15000;
    for (;;) {
      try {
        const [livePort, wsPath] = readFileSync(portFile, 'utf8').split('\n');
        if (livePort && wsPath) return `ws://127.0.0.1:${livePort.trim()}${wsPath.trim()}`;
      } catch { /* not written yet */ }
      if (chromeFailed) throw new Error(`could not start ${CHROME}: ${chromeFailed.message}`);
      if (chrome.exitCode !== null) throw new Error(`chrome exited with ${chrome.exitCode}`);
      if (Date.now() >= deadline) throw new Error('chrome never came up');
      await sleep(100);
    }
  }

  async function cleanup() {
    const exited = chrome.exitCode !== null || chrome.signalCode !== null
      ? Promise.resolve()
      : new Promise(res => chrome.once('exit', res));
    chrome.kill();
    await Promise.race([exited, sleep(5000)]);
    if (chrome.exitCode === null && chrome.signalCode === null) chrome.kill('SIGKILL');
    children.delete(chrome);
    rmSync(profile, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
    scratchDirs.delete(profile);
  }

  return { endpoint, cleanup };
}

function connectDevtools(ws) {
  let nextId = 0;
  const pending = new Map();
  const listeners = new Set();
  const failAll = reason => {
    for (const { reject } of pending.values()) reject(new Error(reason));
    pending.clear();
  };
  ws.addEventListener('close', () => failAll('devtools socket closed before the reply arrived'));
  ws.addEventListener('error', () => failAll('devtools socket errored'));
  ws.addEventListener('message', ev => {
    const msg = JSON.parse(ev.data);
    if (msg.id != null && pending.has(msg.id)) {
      const { resolve, reject } = pending.get(msg.id);
      pending.delete(msg.id);
      msg.error ? reject(new Error(JSON.stringify(msg.error))) : resolve(msg.result);
    } else if (msg.method) {
      for (const l of listeners) l(msg);
    }
  });
  const send = (method, params = {}, sessionId) => withTimeout(new Promise((resolve, reject) => {
    const id = ++nextId;
    pending.set(id, { resolve, reject });
    ws.send(JSON.stringify({ id, method, params, sessionId }));
  }), 15000, `devtools ${method} never answered`);
  const onEvent = fn => { listeners.add(fn); return () => listeners.delete(fn); };
  return { send, onEvent };
}

/** Runs `fn({ send, onEvent })` against one Chrome process started for it, torn
 * down afterward however `fn` ends. `send(method, params, sessionId)` answers a
 * DevTools command (15s, then it rejects); `onEvent(listener)` hears every event
 * and hands back its own unsubscribe. `tag` names the profile's temp dir; `manyWindows` keeps
 * windows under one another (`openTab`'s `apart`) drawing at full speed. */
export async function withChrome({ tag, proxyPort = null, hideScrollbars = false, classicScrollbars = false, manyWindows = false }, fn) {
  const chrome = launchChrome({ tag, proxyPort, hideScrollbars, classicScrollbars, manyWindows });
  let ws;
  try {
    ws = new WebSocket(await chrome.endpoint());
    await withTimeout(new Promise((resolve, reject) => {
      ws.addEventListener('open', resolve, { once: true });
      ws.addEventListener('error', () => reject(new Error('devtools websocket failed to open')), { once: true });
    }), 10000, 'devtools websocket never opened');
    return await fn(connectDevtools(ws));
  } finally {
    if (ws) { try { ws.close(); } catch {} }
    await chrome.cleanup();
  }
}

/** Evaluates `expression` in one target's execution context and answers its value.
 * `awaitPromise` waits on a promise the expression returns; `gesture` runs it under
 * user activation, as a click would (a media element's play() asks for one). */
export async function evalIn(send, sessionId, expression, { awaitPromise = false, gesture = false } = {}) {
  const params = { expression, returnByValue: true };
  if (awaitPromise) params.awaitPromise = true;
  if (gesture) params.userGesture = true;
  const { result, exceptionDetails } = await send('Runtime.evaluate', params, sessionId);
  if (exceptionDetails) throw new Error(`eval threw: ${exceptionDetails.exception?.description || exceptionDetails.text}`);
  return result.value;
}

/** Puts the live board's session cookie in the profile's jar before a navigation:
 * every read route past `/api/health` needs `cb_session`, and a check has no
 * reviewer's browser to hand it one through the single-use `/auth/:token` handoff.
 * `cookie` is `sessionToken(daemon.secret)`, derived from the scratch daemon's own
 * secret (src/secret.mjs), so minting it here is the credential model applied by a
 * caller that already holds the one secret that makes it valid, not a way round it.
 * `sp(method, params)` sends to the page's own session. */
export async function setSessionCookie(sp, cookie) {
  await sp('Network.enable');
  await sp('Network.setCookie', {
    name: SESSION_COOKIE, value: cookie, domain: '127.0.0.1', path: '/', httpOnly: true, sameSite: 'Strict',
  });
}

// ---------------------------------------------------------------------------
// Daemon: the branch's own bin/daemon.mjs, scratch port, scratch store, and an
// osascript stub first on PATH (QUIRKS.md "Any check that boots a daemon will raise
// real banners"). test/support.mjs's `freePort` picks the port: QUIRKS.md
// "`CLAUDE_BOARD_PORT=0` silently becomes 7391". `env` adds to the daemon's environment
// (a short `CLAUDE_BOARD_TIMEOUT_MS`, say). `root` is the code it runs, this branch's unless
// named; a `home` handed in is a store the caller keeps, so `stop` leaves it.
export async function startScratchDaemon(tag, { env = {}, root = repoRoot, home: kept = null } = {}) {
  const home = kept || scratchDir(`${tag}-home-`);
  const secretFile = path.join(home, 'secret');
  const secret = randomBytes(32).toString('hex');
  writeFileSync(secretFile, `${secret}\n`, { mode: 0o600 });
  const stubDir = path.join(home, 'stub-bin');
  mkdirSync(stubDir, { recursive: true });
  writeFileSync(path.join(stubDir, 'osascript'), '#!/bin/sh\nexit 0\n');
  chmodSync(path.join(stubDir, 'osascript'), 0o755);
  const wantPort = await freePort();

  const child = spawn(process.execPath, [path.join(root, 'bin', 'daemon.mjs')], {
    env: {
      ...process.env,
      PATH: `${stubDir}:${process.env.PATH}`,
      CLAUDE_BOARD_HOME: home,
      CLAUDE_BOARD_SECRET_FILE: secretFile,
      CLAUDE_BOARD_PORT: String(wantPort),
      CLAUDE_BOARD_STRANDED_GRACE_MS: String(24 * 60 * 60 * 1000),
      ...env,
    },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  children.add(child);
  let out = '';
  child.stdout.on('data', c => { out += c; });
  child.stderr.on('data', c => { out += c; });

  async function port() {
    const deadline = Date.now() + 15000;
    for (;;) {
      const m = /claude-board daemon listening on 127\.0\.0\.1:(\d+)/.exec(out);
      if (m) return Number(m[1]);
      if (child.exitCode !== null) throw new Error(`daemon exited early (${child.exitCode}):\n${out}`);
      if (Date.now() >= deadline) throw new Error(`daemon never reported its port:\n${out}`);
      await sleep(100);
    }
  }

  async function stop() {
    if (child.exitCode === null) {
      child.kill('SIGTERM');
      await Promise.race([new Promise(res => child.once('exit', res)), sleep(3000)]);
      if (child.exitCode === null) child.kill('SIGKILL');
    }
    children.delete(child);
    if (kept) return;
    rmSync(home, { recursive: true, force: true });
    scratchDirs.delete(home);
  }

  return { home, secret, port, stop };
}

export function postJson(urlStr, body, secret) {
  return withTimeout(new Promise((resolve, reject) => {
    const u = new URL(urlStr);
    const data = JSON.stringify(body);
    const req = http.request({
      hostname: u.hostname, port: u.port, path: u.pathname, method: 'POST',
      headers: { 'content-type': 'application/json', 'content-length': Buffer.byteLength(data), [SECRET_HEADER]: secret },
    }, res => {
      const chunks = [];
      res.on('data', c => chunks.push(c));
      res.on('end', () => {
        const text = Buffer.concat(chunks).toString('utf8');
        if (res.statusCode >= 400) return reject(new Error(`daemon responded ${res.statusCode}: ${text}`));
        try { resolve(JSON.parse(text)); } catch (err) { reject(new Error(`invalid JSON: ${err.message}`)); }
      });
    });
    req.on('error', reject);
    req.end(data);
  }), 10000, 'POST /api/board never answered');
}

/** GET `urlStr` with the daemon secret and answer its JSON body; a 4xx or 5xx rejects, as
 * `postJson` does. */
export function getJson(urlStr, secret) {
  const u = new URL(urlStr);
  return withTimeout(new Promise((resolve, reject) => {
    http.get({ hostname: u.hostname, port: u.port, path: u.pathname + u.search, headers: { [SECRET_HEADER]: secret } }, res => {
      const chunks = [];
      res.on('data', c => chunks.push(c));
      res.on('end', () => {
        const text = Buffer.concat(chunks).toString('utf8');
        if (res.statusCode >= 400) return reject(new Error(`daemon responded ${res.statusCode}: ${text}`));
        try { resolve(JSON.parse(text)); } catch (err) { reject(new Error(`invalid JSON: ${err.message}`)); }
      });
    }).on('error', reject);
  }), 10000, `GET ${u.pathname} never answered`);
}

// Run in a tab before any of its own scripts, so the tab can say when it is quiet: loaded,
// fonts in, every EventSource it opened has opened, no fetch and no response body read in
// flight, and its finite animations done. A home view's timer and counts land one fetch
// after load, and an EventSource 'open' starts another round of them; a body read starts
// in the microtask after its fetch settles, so a check made a task later sees one or the
// other in flight until the page has painted what came back. Everything `quiet()` reads pokes
// when it ends: a weight first drawn after load starts another load of fonts, which a promise
// taken before it does not wait for. `window.__cbQuiet()` answers
// a promise for the next quiet moment; `window.__cbNet.requests` lists `METHOD path` for
// every fetch the page made.
const QUIET_SCRIPT = `(function () {
  var t = { fetches: 0, bodies: 0, sources: [], waiters: [], requests: [] };
  window.__cbNet = t;
  function poke() { setTimeout(settle, 0); }
  function quiet() {
    return document.readyState === 'complete' && document.fonts.status === 'loaded'
      && t.fetches === 0 && t.bodies === 0 && t.sources.every(function (s) { return s.opened; });
  }
  function settle() {
    if (!t.waiters.length || !quiet()) return;
    var running = document.getAnimations().filter(function (a) {
      return a.playState === 'running' && a.effect && a.effect.getComputedTiming().endTime !== Infinity;
    });
    Promise.all(running.map(function (a) { return a.finished.catch(function () {}); })).then(function () {
      requestAnimationFrame(function () {
        setTimeout(function () {
          if (!quiet()) return;
          var w = t.waiters;
          t.waiters = [];
          w.forEach(function (f) { f(); });
        }, 0);
      });
    });
  }
  var realFetch = window.fetch;
  window.fetch = function (input, init) {
    var u = new URL(typeof input === 'string' ? input : input.url, location.href);
    t.requests.push(((init && init.method) || (input && input.method) || 'GET').toUpperCase() + ' ' + u.pathname);
    t.fetches++;
    return realFetch.apply(this, arguments).finally(function () { t.fetches--; poke(); });
  };
  ['json', 'text', 'blob', 'arrayBuffer'].forEach(function (m) {
    var read = Response.prototype[m];
    Response.prototype[m] = function () {
      t.bodies++;
      return read.apply(this, arguments).finally(function () { t.bodies--; poke(); });
    };
  });
  var RealSource = window.EventSource;
  if (RealSource) {
    var Source = function (u, o) {
      var es = new RealSource(u, o);
      var entry = { opened: false };
      t.sources.push(entry);
      es.addEventListener('open', function () { entry.opened = true; poke(); });
      return es;
    };
    Source.prototype = RealSource.prototype;
    ['CONNECTING', 'OPEN', 'CLOSED'].forEach(function (k) { Source[k] = RealSource[k]; });
    window.EventSource = Source;
  }
  window.addEventListener('load', poke);
  document.fonts.ready.then(poke);
  document.fonts.addEventListener('loadingdone', poke);
  window.__cbQuiet = function () { return new Promise(function (r) { t.waiters.push(r); settle(); }); };
})();`;

/** Opens `url` in a fresh tab at `width` x `height` under `theme` ('light' or 'dark'), with
 * the session cookie `cookie`, runs `prepare(sp)` if given (a network condition or a
 * request interception the tab must load under), waits for load and then for the tab to go quiet (see
 * QUIET_SCRIPT), and reads `expr`. Answers the tab's own `sp(method, params)`,
 * `evalPage(expr)`, `inMocks(expr)` (what it reads in each of the page's mocks), `quiet()` (the next quiet moment), `until(expr, what)` (the first truthy
 * value of `expr`, re-read on every DOM change and every 100 ms) and `close()`, `targetId` (for
 * `Target.activateTarget`: every tab opens in the one window, the newest in front, unless
 * `apart` gives it a window of its own, so that several draw at once), `sessionId`, and
 * `measured`, what `expr` read once quiet. The tab is closed if it never loads or never goes quiet. */
export async function openTab(send, onEvent, url, cookie, { width, height, theme, expr, prepare = null, apart = false }) {
  const { targetId } = await send('Target.createTarget', { url: 'about:blank', ...(apart ? { newWindow: true } : {}) });
  const { sessionId } = await send('Target.attachToTarget', { targetId, flatten: true });
  const sp = (method, params) => send(method, params, sessionId);
  const evalPage = e => sp('Runtime.evaluate', { expression: e, returnByValue: true }).then(r => {
    if (r.exceptionDetails) throw new Error(`page eval threw: ${r.exceptionDetails.exception?.description || r.exceptionDetails.text}`);
    return r.result.value;
  });
  // A promise the page never keeps ends as a command never answered, so it says what was waited for.
  const evalAwait = (e, what) => sp('Runtime.evaluate', { expression: e, awaitPromise: true, returnByValue: true }).then(r => {
    if (r.exceptionDetails) throw new Error(`${what}: ${r.exceptionDetails.exception?.description || r.exceptionDetails.text}`);
    return r.result.value;
  }, err => { throw new Error(`${what}: ${err.message}`); });
  const quiet = () => evalAwait('window.__cbQuiet()', `the tab never went quiet: ${url}`);
  // Re-read until truthy: on every DOM change, and on a timer for what changes no DOM (a flag a
  // load event sets). The 15s a devtools command may take bounds it.
  const until = (e, what) => evalAwait(`new Promise(function (resolve) {
    function read() { return (${e}); }
    var first = read();
    if (first) return resolve(first);
    function again() {
      var v = read();
      if (v) { obs.disconnect(); clearInterval(timer); resolve(v); }
    }
    var obs = new MutationObserver(again), timer = setInterval(again, 100);
    obs.observe(document, { subtree: true, childList: true, attributes: true, characterData: true });
  })`, `${what} never happened`);
  // The page's sandboxed frames, each in a process and a session of its own, attached to when first asked.
  let mocks = null;
  const inMocks = async e => {
    if (!mocks) {
      mocks = new Set();
      onEvent(msg => {
        if (msg.sessionId !== sessionId) return;
        if (msg.method === 'Target.attachedToTarget') mocks.add(msg.params.sessionId);
        if (msg.method === 'Target.detachedFromTarget') mocks.delete(msg.params.sessionId);
      });
      await sp('Target.setAutoAttach', { autoAttach: true, waitForDebuggerOnStart: false, flatten: true });
    }
    // One that goes while it is asked answers nothing.
    return Promise.all([...mocks].map(id => evalIn(send, id, e).catch(() => null)));
  };
  const close = () => send('Target.closeTarget', { targetId });
  try {
    const loadFired = new Promise(resolve => {
      const off = onEvent(msg => {
        if (msg.method === 'Page.loadEventFired' && msg.sessionId === sessionId) { off(); resolve(); }
      });
    });
    await sp('Page.enable');
    await sp('Runtime.enable');
    await sp('Emulation.setDeviceMetricsOverride', { width, height, deviceScaleFactor: 1, mobile: false });
    await sp('Emulation.setEmulatedMedia', { features: [{ name: 'prefers-color-scheme', value: theme }] });
    await setSessionCookie(sp, cookie);
    await sp('Page.addScriptToEvaluateOnNewDocument', { source: QUIET_SCRIPT });
    if (prepare) await prepare(sp, sessionId);
    await sp('Page.navigate', { url });
    await withTimeout(loadFired, 20000, `page never fired load: ${url}`);
    await quiet();
    return { sp, evalPage, inMocks, quiet, until, close, targetId, sessionId, measured: await evalPage(expr) };
  } catch (err) {
    await close();
    throw err;
  }
}

/** `openTab`, closed again once `expr` holds still: answers only what it read. */
export async function measureTab(send, onEvent, url, cookie, opts) {
  const tab = await openTab(send, onEvent, url, cookie, opts);
  await tab.close();
  return tab.measured;
}

/** `openTab` on a touch screen taking `touchPoints` fingers, 390x844 unless `width` and
 * `height` say otherwise: the phone every board page and home view answers on. */
export function openPhone(send, onEvent, url, cookie, { theme = 'dark', expr = '1', width = 390, height = 844, touchPoints = 1, apart = false, prepare = null } = {}) {
  return openTab(send, onEvent, url, cookie, {
    width, height, theme, expr, apart,
    prepare: async (sp, sessionId) => {
      await sp('Emulation.setDeviceMetricsOverride', { width, height, deviceScaleFactor: 2, mobile: true });
      await sp('Emulation.setTouchEmulationEnabled', { enabled: true, maxTouchPoints: touchPoints });
      if (prepare) await prepare(sp, sessionId);
    },
  });
}

/** A page expression: the class name of every fixed or sticky element drawn in the
 * window's top 60px. */
export const FIXED_TOP_EXPR = `[].slice.call(document.querySelectorAll('body *')).filter(function (el) {
    var cs = getComputedStyle(el);
    if (cs.position !== 'fixed' && cs.position !== 'sticky') return false;
    var r = el.getBoundingClientRect();
    return r.top < 60 && r.height > 0 && r.width > 0 && el.checkVisibility({ checkVisibilityCSS: true });
  }).map(function (el) { return el.className; })`;

// Each key by its DOM key code, then the character it types. None carries the Mac's own key
// code: macOS sounds its alert, headless or not, for a key with one that no page takes
// (Escape, Enter), and one with a code and no character opens chrome://help (QUIRKS.md "A
// synthetic key with no character opens chrome://help").
const KEYS = {
  Enter: [13, '\r'], Tab: [9, '\t'], Escape: [27],
  ArrowDown: [40], ArrowUp: [38], ArrowLeft: [37], ArrowRight: [39], Home: [36], End: [35],
  t: [84],
};

/** Presses `key` (a name in KEYS) on whatever has the tab `tab`'s focus, as a keyboard
 * does. Enter is its key-down alone: the page may already be navigating away by its key-up.
 * `quick` sends the key-up without waiting for the key-down's answer. */
export async function pressKey(tab, key, quick = false) {
  const [code, text] = KEYS[key];
  const down = { key, code: key, windowsVirtualKeyCode: code, ...(text ? { text, unmodifiedText: text } : {}) };
  if (key === 'Enter') { await tab.sp('Input.dispatchKeyEvent', { type: 'keyDown', ...down }); return; }
  const pressed = tab.sp('Input.dispatchKeyEvent', { type: 'rawKeyDown', ...down });
  if (!quick) await pressed;
  await Promise.all([pressed, tab.sp('Input.dispatchKeyEvent', { type: 'keyUp', ...down })]);
}

/** A board of `count` question rounds titled `title`, each sent but those in `waiting`,
 * left open: round `n` titled `roundTitle(n)`, holding `blocks(n)`. */
export function manyRounds(count, { title, waiting = [], roundTitle, blocks }) {
  const board = createBoard({ title, blocks: blocks(1) });
  for (let n = 2; n <= count; n++) {
    if (waiting.includes(n - 1)) abandonOpenRounds(board);
    else applySubmit(board, { action: 'send', answers: [], comments: [] }, n - 1);
    addRound(board, { title: roundTitle(n), blocks: blocks(n) });
  }
  return board;
}

/** The boxes of the graph drawn in the first `sel` whose words, as they are drawn, stand wider
 * or taller or lower than the room the engine measured for them, `null` until it is drawn. */
export const unfitBoxes = sel => `(function () {
  var svg = document.querySelector(${JSON.stringify(sel)} + ' svg');
  if (!svg) return null;
  var scale = svg.getBoundingClientRect().width / svg.viewBox.baseVal.width;
  var nodes = [].slice.call(svg.querySelectorAll('.node'));
  return { nodes: nodes.length, unfit: nodes.map(function (n) {
    var room = n.querySelector('foreignObject').getBoundingClientRect(), words = n.querySelector('foreignObject div').getBoundingClientRect();
    var size = function (r) { return Math.round(r.width / scale) + 'x' + Math.round(r.height / scale); };
    return Math.abs(words.height - room.height) > 1.5 * scale || words.width > room.width + 1.5 * scale ? n.textContent.trim() + ': ' + size(words) + ' in ' + size(room) : null;
  }).filter(Boolean) };
})()`;

/** The box a press on `el` lands in, run in the page: its own, grown by an absolutely placed
 * `::before` that is drawn and takes the pointer (QUIRKS.md, "An invisible hit area is no part
 * of the element's box"), less what the nearest box around it that clips cuts off. Spliced into
 * a page expression by its source. */
export function hitBox(el) {
  var r = el.getBoundingClientRect(), b = getComputedStyle(el, '::before');
  if (b.content === 'none' || b.position !== 'absolute' || b.display === 'none' || b.pointerEvents === 'none') return { width: r.width, height: r.height };
  var out = function (side) { return Math.max(0, -(parseFloat(b[side]) || 0)); };
  var moved = new DOMMatrix(b.transform === 'none' ? '' : b.transform);
  var to = { left: r.left - out('left') + moved.e, top: r.top - out('top') + moved.f, right: r.right + out('right') + moved.e, bottom: r.bottom + out('bottom') + moved.f };
  for (var up = el.parentElement; up; up = up.parentElement) {
    if (!/hidden|clip/.test(getComputedStyle(up).overflowX)) continue;
    var c = up.getBoundingClientRect();
    to = { left: Math.max(to.left, c.left), top: Math.max(to.top, c.top), right: Math.min(to.right, c.right), bottom: Math.min(to.bottom, c.bottom) };
    break;
  }
  return { width: Math.max(r.width, to.right - to.left), height: Math.max(r.height, to.bottom - to.top) };
}

/** What a finger trips on in the phone tab `tab` as it stands: every visible control under
 * 44px either way or past the window's edge, every field whose text is under the 16px iOS
 * zooms in on, what spills out of the window in no scroller of its own (a box that only clips
 * is no scroller; text it ends in an ellipsis is exempt, a control is not), and every control
 * of the round (a tall one, taller than the room between the bars, aside) that the header,
 * the send bar or the round switcher still covers once scrolled to the middle. `saw` is
 * which of the `expected` selectors it measured. Two kinds of target are exempt, WCAG
 * 2.5.8's own exceptions: a link inside a sentence (its size is the line's), and a node of
 * a drawing (its size is the drawing's; the lens enlarges it). A mission card's link
 * counts as the card its box covers, a checkbox as its label, and a control with an
 * absolutely placed `::before` past its edges (a phone's PR chip, a linked stop) as the
 * hit area that draws. */
export async function phoneFaults(tab, expected = []) {
  await tab.quiet();
  return tab.evalPage(`(function (expected) {
    var root = document.documentElement, width = 390;
    var CONTROLS = 'a[href], button, input:not([type=hidden]), select, textarea, summary, [role=button], [role=radio], [role=checkbox], [role=switch], [tabindex="0"]';
    root.style.scrollBehavior = 'auto';
    function visible(el) { return el.getClientRects().length > 0 && el.checkVisibility({ checkVisibilityCSS: true }) && !el.closest('svg'); }
    function name(el) {
      var cls = typeof el.className === 'string' ? el.className.trim().split(/\\s+/).filter(Boolean).join('.') : '';
      return el.tagName.toLowerCase() + (el.id ? '#' + el.id : '') + (cls ? '.' + cls : '') + ' "' + (el.getAttribute('aria-label') || el.textContent || el.getAttribute('placeholder') || '').trim().replace(/\\s+/g, ' ').slice(0, 30) + '"';
    }
    function contained(el) {
      var control = el.closest(CONTROLS);
      for (var p = el.parentElement; p && p !== document.body; p = p.parentElement) {
        var style = getComputedStyle(p);
        if (style.overflowX === 'auto' || style.overflowX === 'scroll') return true;
        if (style.overflowX === 'visible') continue;
        if (style.textOverflow === 'ellipsis' && !(control && p.contains(control))) return true;
        var clip = p.getBoundingClientRect(), r = el.getBoundingClientRect();
        if (r.right > clip.right + 0.5 || r.left < clip.left - 0.5) return false;
      }
      return false;
    }
    var controls = [].slice.call(document.querySelectorAll(CONTROLS))
      .filter(function (el) { return visible(el) && !el.matches('.md-content a, .question-prompt a, .opt-desc a, .comment-item a'); });
    var modal = document.querySelector('dialog[open]');
    if (modal) controls = controls.filter(function (el) { return modal.contains(el); });
    var out = { count: controls.length, small: [], zooms: [], spill: [], covered: [],
      saw: expected.filter(function (sel) { return controls.some(function (el) { return el.matches(sel); }); }),
      scrollW: root.scrollWidth, innerW: innerWidth };
    ${hitBox.toString()}
    controls.forEach(function (el) {
      var box = (el.matches('.mission-link') && el.closest('.mission-card')) || (el.matches('input[type=checkbox]') && el.closest('label')) || el;
      var r = hitBox(box);
      if (r.width < 43.95 || r.height < 43.95) out.small.push(name(el) + ' ' + r.width.toFixed(1) + 'x' + r.height.toFixed(1));
      if (el.matches('input:not([type=checkbox]), select, textarea') && parseFloat(getComputedStyle(el).fontSize) < 16) out.zooms.push(name(el) + ' ' + getComputedStyle(el).fontSize);
    });
    [].slice.call(document.querySelectorAll('body *')).forEach(function (el) {
      if (!visible(el)) return;
      var r = el.getBoundingClientRect();
      if (r.width > 1 && (r.right > width + 0.5 || r.left < -0.5) && !contained(el)) out.spill.push(name(el) + ' ' + Math.round(r.left) + ' to ' + Math.round(r.right));
    });
    if (!modal) controls.filter(function (el) { return el.closest('.round-current'); }).forEach(function (el) {
      el.scrollIntoView({ block: 'center' });
      var r = el.getBoundingClientRect();
      if (r.height > 400) return;
      var chrome = null;
      for (var i = 0; i <= 4 && !chrome; i++) for (var j = 0; j <= 4 && !chrome; j++) {
        var hit = document.elementFromPoint(r.left + 1 + (r.width - 2) * i / 4, r.top + 1 + (r.height - 2) * j / 4);
        chrome = hit && !hit.closest('.round-current') && hit.closest('.send-bar, .board-head');
      }
      if (chrome) out.covered.push(name(el) + ' under ' + chrome.className);
    });
    scrollTo(0, 0);
    return out;
  })(${JSON.stringify(expected)})`);
}

/** Every fault `phoneFaults` can find is absent, and every `expected` control was measured. */
export function assertPhone(faults, expected) {
  assert.deepEqual([...expected].filter(sel => !faults.saw.includes(sel)), [], 'setup: these controls are on the page');
  assert.deepEqual([faults.scrollW, faults.innerW], [390, 390], 'the page scrolls sideways');
  assert.deepEqual(faults.small, [], 'controls under 44px');
  assert.deepEqual(faults.spill, [], 'past the window, in no scroller');
  assert.deepEqual(faults.zooms, [], 'fields under 16px');
  assert.deepEqual(faults.covered, [], 'controls a bar covers');
}

/** One real left click at the point `at` (`{ x, y }`) of `tab`'s window: the
 * move, press and release a mouse sends, hit-tested by the browser. `tab` is
 * `openTab`'s answer. */
export async function clickAt(tab, at) {
  await tab.sp('Input.dispatchMouseEvent', { type: 'mouseMoved', x: at.x, y: at.y });
  await tab.sp('Input.dispatchMouseEvent', { type: 'mousePressed', x: at.x, y: at.y, button: 'left', clickCount: 1 });
  await tab.sp('Input.dispatchMouseEvent', { type: 'mouseReleased', x: at.x, y: at.y, button: 'left', clickCount: 1 });
}

/** One press, with `finger` by touch, that the mock under the point `at` of the window hears. Just
 * after a scroll the browser still sends the pointer to what stood there before (QUIRKS.md, "A press
 * just after a scroll goes to what stood there before"), so the mouse goes there until that very mock
 * hears it, and only then is the press made. */
export async function pressMock(tab, at, { finger = false } = {}) {
  const name = `press ${++presses}`;
  await tab.inMocks(`if (!window.__pointer) {
    window.__pointer = {};
    addEventListener('message', function (ev) { if (ev.data && ev.data.pressed) window.__pointer.name = ev.data.pressed; });
    addEventListener('pointermove', function () { window.__pointer.over = window.__pointer.name; }, true);
  }`);
  const stands = await tab.evalPage(`(function () { var el = document.elementFromPoint(${at.x}, ${at.y}); if (el && el.contentWindow) el.contentWindow.postMessage({ pressed: ${JSON.stringify(name)} }, '*'); return el && (el.contentWindow ? 'a mock' : el.className || el.nodeName); })()`);
  assert.equal(stands, 'a mock', `setup: what stands at ${JSON.stringify(at)}`);
  await waitFor(async () => {
    await tab.sp('Input.dispatchMouseEvent', { type: 'mouseMoved', x: at.x, y: at.y });
    return waitFor(async () => (await tab.inMocks(`!!window.__pointer && window.__pointer.over === ${JSON.stringify(name)}`)).includes(true), { timeoutMs: 100, intervalMs: 5 });
  }, { what: `the mock at ${JSON.stringify(at)} to hear the pointer` });
  if (!finger) { await clickAt(tab, at); return; }
  await tab.sp('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [{ x: at.x, y: at.y }] });
  await tab.sp('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
}
let presses = 0;

/** Waits until every mock on the page of `tab` stands at the height its own content asks for, and
 * goes back to the top. One under the window says none until it is scrolled to, and one shorter
 * than the frame's first 320px shrinks a moment later, and each moves what is under it. */
export async function mocksAtHeight(tab) {
  const count = await tab.evalPage(`document.querySelectorAll('.html-stage').length`);
  for (let i = 0; i < count; i++) {
    const frame = `document.querySelectorAll('.html-stage')[${i}]`;
    await tab.evalPage(`${frame}.scrollIntoView({ block: 'center', behavior: 'instant' })`);
    // One that asks for just the height it has is given none.
    await tab.until(`${frame}.style.height || ${frame}.__cbStageContentH === ${frame}.clientHeight`, `mock ${i + 1} at its height`);
  }
  await tab.evalPage(`scrollTo({ top: 0, behavior: 'instant' })`);
  await tab.quiet();
}

/** The page plus every sibling it names, copied out of the scratch store's pages/
 * into a plain temp dir: the file set a reviewer has when they open an archived
 * board from Finder, with no daemon behind it. */
export function copyArchive(pagesDir, boardId, tag) {
  const dest = scratchDir(`${tag}-archive-`);
  const pageBytes = readFileSync(path.join(pagesDir, `${boardId}.html`), 'utf8');
  const siblings = assetsNamedBy(pageBytes);
  copyFileSync(path.join(pagesDir, `${boardId}.html`), path.join(dest, `${boardId}.html`));
  for (const name of siblings) copyFileSync(path.join(pagesDir, name), path.join(dest, name));
  return { dest, pageUrl: `file://${path.join(dest, `${boardId}.html`)}`, pageBytes, siblings };
}

// ---------------------------------------------------------------------------
// The network witness. A per-target DevTools Protocol Network.enable races a
// brand-new OOPIF's own first resource load and loses (QUIRKS.md "CDP
// `Network.enable` misses a brand-new OOPIF's first bytes"): a sandboxed
// opaque-origin srcdoc iframe is its own Chrome TARGET, and a tag at the very front
// of its srcdoc dispatches before an async attach-then-enable chain can land, even
// with waitForDebuggerOnStart. `Network.requestWillBeSent` for that request never
// arrives on any session, on any Chrome build tried.
//
// A forward proxy sidesteps the race: Chrome's `--proxy-server` applies at the
// network-service level, for every renderer process and every frame regardless of
// OOPIF boundaries or CDP session timing, so a request this proxy never sees is a
// request that never left the machine, not one the harness failed to observe in
// time. An OOPIF srcdoc's own `<script src>` to an external host does show up here,
// first byte and all.
//
// 127.0.0.1 traffic (a live board's own daemon) is forwarded for real, because
// Chrome does not always route loopback through a configured proxy (it bypasses it
// on this machine) but a version that did would need this to still work. Anything
// else is recorded and refused: the host it would have reached does not exist.
export function createWitnessProxy() {
  const seen = [];
  const record = (kind, hostname, port, url) => seen.push({ kind, hostname, port, url, phase: currentPhase });
  let currentPhase = 'setup';

  // Chrome tears the raw socket down (ECONNRESET) the instant it reads a refusal,
  // on both paths below: a 502 body it has no use for, or a deliberately closed
  // CONNECT tunnel. Every socket this proxy touches therefore needs its own
  // 'error' listener: an 'error' event with nobody listening is fatal, not logged.
  const swallow = socket => socket && socket.on('error', () => {});

  const server = http.createServer((req, res) => {
    swallow(req.socket);
    swallow(res.socket);
    let target;
    try { target = new URL(req.url); } catch { res.writeHead(400).end(); return; }
    record('http', target.hostname, target.port || '80', req.url);
    if (target.hostname !== '127.0.0.1' && target.hostname !== 'localhost') {
      try { res.writeHead(502, { 'content-type': 'text/plain' }).end('witness proxy refuses non-loopback hosts'); } catch {}
      return;
    }
    const upstream = http.request({
      hostname: target.hostname, port: target.port || 80, path: target.pathname + target.search,
      method: req.method, headers: req.headers,
    }, upstreamRes => {
      swallow(upstreamRes.socket);
      try { res.writeHead(upstreamRes.statusCode, upstreamRes.headers); } catch {}
      upstreamRes.pipe(res);
    });
    upstream.on('error', () => { try { res.writeHead(502).end(); } catch {} });
    req.pipe(upstream);
  });
  server.on('clientError', (err, socket) => { swallow(socket); try { socket.destroy(); } catch {} });

  server.on('connect', (req, clientSocket, head) => {
    swallow(clientSocket);
    const [hostname, portStr] = req.url.split(':');
    record('connect', hostname, portStr || '443', req.url);
    if (hostname !== '127.0.0.1' && hostname !== 'localhost') {
      try { clientSocket.end('HTTP/1.1 502 Bad Gateway\r\n\r\n'); } catch {}
      return;
    }
    const upstream = net.connect(Number(portStr) || 443, hostname, () => {
      try {
        clientSocket.write('HTTP/1.1 200 Connection Established\r\n\r\n');
        upstream.write(head);
        upstream.pipe(clientSocket);
        clientSocket.pipe(upstream);
      } catch {}
    });
    swallow(upstream);
    upstream.on('error', () => clientSocket.destroy());
  });

  return {
    seen,
    setPhase(name) { currentPhase = name; },
    async listen() {
      await new Promise(res => server.listen(0, '127.0.0.1', res));
      return server.address().port;
    },
    close() { return new Promise(res => server.close(res)); },
  };
}

// Chrome's own background chatter (safe browsing, component update pings,
// captive-portal probes) survives every `--disable-*` flag tried on this machine.
// Named explicitly rather than matched loosely, so a genuinely new host still fails
// a check instead of slipping through a vague wildcard, and so this list is the one
// place that changes if Chrome's own traffic does.
const CHROME_INFRA_SUFFIXES = ['.google.com', '.googleapis.com', '.gstatic.com', '.googleusercontent.com'];
export function isChromeInfra(hostname) {
  return CHROME_INFRA_SUFFIXES.some(suffix => hostname === suffix.slice(1) || hostname.endsWith(suffix));
}
