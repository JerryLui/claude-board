// The daemon's own code — bin/daemon.mjs and everything under src/ — used to live only
// in the clone: outside the signed bundle and outside the rebuild stamp, so anything that
// could write the clone owned the TCC grant with no recompile and no re-sign (SECURITY.md
// "Known limits of that"). install.sh now stages a copy of both into
// claude-board.app/Contents/Resources before codesign runs, and folds a deterministic
// digest of that copy into the rebuild stamp. This file proves the three acceptance
// criteria the task brief states verbatim, behaviourally rather than only structurally:
//
//   - editing the daemon's source in the clone and restarting the service does not
//     change what runs under the granted identity (proven by actually running the
//     compiled launcher and reading what it serves, before and after a reinstall);
//   - a reinstall that changed nothing is not rebuilt, so an already-granted user is not
//     re-prompted (test/check-install.mjs already covers the general case; this file adds
//     the payload-specific direction: editing the clone DOES force a rebuild);
//   - the payload digest itself is deterministic — independent of mtime and of the order
//     the filesystem happens to hand files back in.
//
// Everything here runs against a THROWAWAY CLONE built fresh under one mkdtempSync
// workDir, with $HOME itself pointed at a fake directory for the duration of every
// install.sh run and every launcher invocation — never this repo's own tree, and never
// the real ~/Applications, ~/Library/LaunchAgents or ~/.config/claude-board. See
// test/install-harness.mjs's REAL_PATHS guard and its own header comment for why that
// discipline matters; this file follows the same rule without duplicating the guard,
// since it never touches a real path in the first place (HOME itself is fake, and every
// default install.sh would otherwise resolve — LaunchAgents, Applications, skills, the
// secret, the store — derives from HOME).
//
// Skips gracefully if no C compiler is available, the same non-fatal degradation
// test/check-launcher-env.mjs and install.sh itself use.

import assert from 'node:assert/strict';
import {
  mkdtempSync, rmSync, writeFileSync, readFileSync, existsSync, mkdirSync,
  cpSync, utimesSync, chmodSync, readdirSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { spawnSync, spawn } from 'node:child_process';
import { CC, STUB_CC_CACHE, check, freePort, haveCc, repoRoot, runMain, skipFile, waitForHealthy, writeStub } from './support.mjs';

const installScript = path.join(repoRoot, 'install.sh');

if (!haveCc()) skipFile('install-payload', `check-install-payload.mjs: no C compiler ('${CC}') found`);

const workDir = mkdtempSync(path.join(tmpdir(), 'claude-board-install-payload-'));
// Every install.sh run and every launcher invocation below sees THIS as $HOME, so every
// default install.sh would otherwise resolve against the real one — LaunchAgents,
// Applications, ~/.claude/skills, ~/.config/claude-board/secret, the store — lands here
// instead. Overriding HOME alone (rather than each individual CLAUDE_BOARD_* directory
// seam) is deliberate: the launcher's own baked-in HOME override (bin/launcher.c,
// OVERRIDE_ENV) is fixed at BUILD time from install.sh's own $HOME, and never takes
// CLAUDE_BOARD_SECRET_FILE or CLAUDE_BOARD_HOME from a later env at all — so the only way
// to get a running launcher whose secret and store resolve somewhere this suite can reach
// (rather than colliding with, or reading, whatever the real machine has) is to control
// $HOME itself when install.sh runs.
const fakeHome = path.join(workDir, 'home');
mkdirSync(fakeHome, { recursive: true });

const binDir = path.join(workDir, 'stub-bin');
mkdirSync(binDir, { recursive: true });

const STUB_CLAUDE = `#!/usr/bin/env node
import fs from 'node:fs';
const args = process.argv.slice(2);
fs.appendFileSync(process.env.STUB_CLAUDE_LOG, JSON.stringify(args) + '\\n');
process.exit(0);
`;
const STUB_LAUNCHCTL = `#!/usr/bin/env node
import fs from 'node:fs';
const args = process.argv.slice(2);
fs.appendFileSync(process.env.STUB_LAUNCHCTL_LOG, JSON.stringify(args) + '\\n');
// The pid gate's launchd side: report the health stub's pid as the supervised job's.
if (args[0] === 'print' && process.env.STUB_LAUNCHCTL_PRINT_PID) {
  process.stdout.write('\\tpid = ' + process.env.STUB_LAUNCHCTL_PRINT_PID + '\\n');
}
process.exit(0);
`;
// The keychain: prints STUB_SECURITY_LIST, or fails where that is unset. Like the real one,
// -v hides a certificate macOS does not trust.
const STUB_SECURITY = `#!/bin/sh
[ -n "\${STUB_SECURITY_LIST+set}" ] || { echo 'security: the keychain could not be read' >&2; exit 1; }
case " $* " in *' -v '*) echo '     0 valid identities found' ;; *) printf '%s\\n' "$STUB_SECURITY_LIST" ;; esac
`;
// codesign: a certificate's hash is logged and signed ad-hoc in its place, since no key
// stands behind it. STUB_CODESIGN_MODE makes that signing, and nothing else, fail or hang.
// Asked for the requirement of an app last signed so, it answers as measured on macOS 27.2.
const STUB_CODESIGN = `#!/bin/sh
last="$(cat "$STUB_CODESIGN_LOG.last" 2>/dev/null)"
if [ "$1 $2" = '-d -r-' ] && [ -n "$last" ] && [ "$last" != - ]; then
  echo "designated => identifier \\"io.github.jerrylui.claude-board\\" and certificate leaf = H\\"$last\\""
  exit 0
fi
if [ "$1 $2" = '--force --sign' ] && [ "$3" != - ]; then
  case "$STUB_CODESIGN_MODE" in
    fail) echo 'errSecInternalComponent' >&2; exit 1 ;;
    hang) exec sleep 60 ;;
  esac
  printf '%s %s %s %s %s\\n' "$1" "$2" "$3" "$4" "$5" >> "$STUB_CODESIGN_LOG"
  printf '%s' "$3" > "$STUB_CODESIGN_LOG.last"
  shift 3
  exec codesign --force --sign - "$@"
fi
if [ "$1 $2" = '--force --sign' ]; then printf '%s' - > "$STUB_CODESIGN_LOG.last"; fi
exec codesign "$@"
`;
const claudeStub = writeStub(binDir, 'claude-stub.mjs', STUB_CLAUDE);
const securityStub = writeStub(binDir, 'security-stub.sh', STUB_SECURITY);
const codesignStub = writeStub(binDir, 'codesign-stub.sh', STUB_CODESIGN);
const launchctlStub = writeStub(binDir, 'launchctl-stub.mjs', STUB_LAUNCHCTL);
const ccStub = writeStub(binDir, 'cc-cache-stub.sh', STUB_CC_CACHE);
const ccCache = path.join(workDir, 'cc-cache');
mkdirSync(ccCache);

// install.sh refuses to report success until the daemon answers /api/health (and
// /api/probe/documents after it), and launchctl is stubbed (starts nothing) -- so this
// stands in for it, exactly like test/install-harness.mjs's own healthStub.
//
// The gate checks WHICH daemon answered, not just that one did (src/server.mjs's DAEMON_ID,
// a digest of the daemon's own program path), so the stub has to name the identity every
// install.sh run below is expecting: the daemon staged inside the bundle it just built, and
// -- for a run that degraded -- the clone's own. Both are fixed paths here, since this file
// installs from exactly one clone into exactly one fake HOME.
const healthStub = path.join(binDir, 'health-stub.mjs');
writeFileSync(healthStub, `import http from 'node:http';
import crypto from 'node:crypto';
const identities = process.argv.slice(3).map(p => crypto.createHash('sha256').update(p, 'utf8').digest('hex'));
http.createServer((req, res) => {
  if (req.url === '/api/health') { res.writeHead(200, { 'content-type': 'application/json' }); res.end(JSON.stringify({ ok: true, daemon: identities, pid: process.pid })); return; }
  // The read under ~/Documents install.sh asks for after health, granted here.
  if (req.url === '/api/probe/documents') { res.writeHead(200, { 'content-type': 'application/json' }); res.end(JSON.stringify({ ok: true })); return; }
  res.writeHead(404); res.end();
}).listen(Number(process.argv[2]), '127.0.0.1');
`);

const installHealthPort = await freePort();
const healthProc = spawn(process.execPath, [
  healthStub, String(installHealthPort),
  // The two paths install.sh can point launchd at from here, spelled exactly as it spells
  // them: the bundle's staged copy (the normal path) and the clone's own (if a run ever
  // degrades). Written out rather than derived from the constants below, which are declared
  // after this spawn.
  path.join(fakeHome, 'Applications', 'claude-board.app', 'Contents', 'Resources', 'bin', 'daemon.mjs'),
  path.join(workDir, 'clone', 'bin', 'daemon.mjs'),
], { stdio: 'ignore' });
if (!await waitForHealthy(installHealthPort, 5000)) {
  throw new Error('install-time health stub never came up');
}

// --- a throwaway clone, never this repo's own tree -----------------------------------
const cloneDir = path.join(workDir, 'clone');
cpSync(path.join(repoRoot, 'bin'), path.join(cloneDir, 'bin'), { recursive: true });
cpSync(path.join(repoRoot, 'src'), path.join(cloneDir, 'src'), { recursive: true });
writeFileSync(path.join(cloneDir, 'install.sh'), readFileSync(installScript));
chmodSync(path.join(cloneDir, 'install.sh'), 0o755);

const claudeLog = path.join(workDir, 'claude-invocations.log');
const launchctlLog = path.join(workDir, 'launchctl-invocations.log');
const codesignLog = path.join(workDir, 'codesign-invocations.log');

const installEnv = {
  ...process.env,
  HOME: fakeHome,
  CLAUDE_BOARD_MCP_CMD: claudeStub,
  CLAUDE_BOARD_LAUNCHCTL_CMD: launchctlStub,
  CLAUDE_BOARD_SECURITY: securityStub,
  CLAUDE_BOARD_CODESIGN: codesignStub,
  CLAUDE_BOARD_CC: ccStub,
  STUB_CC_CACHE: ccCache,
  STUB_SECURITY_LIST: '     0 valid identities found',
  STUB_CODESIGN_LOG: codesignLog,
  CLAUDE_BOARD_PORT: String(installHealthPort),
  STUB_CLAUDE_LOG: claudeLog,
  STUB_LAUNCHCTL_LOG: launchctlLog,
  STUB_LAUNCHCTL_PRINT_PID: String(healthProc.pid),
};
delete installEnv.CLAUDE_BOARD_REF_ROOTS;
delete installEnv.CLAUDE_BOARD_HOME;

function runInstall(extraEnv) {
  return spawnSync('bash', [path.join(cloneDir, 'install.sh')], { env: { ...installEnv, ...extraEnv }, encoding: 'utf8' });
}

const appPath = path.join(fakeHome, 'Applications', 'claude-board.app');
const execPath = path.join(appPath, 'Contents', 'MacOS', 'claude-board');
const resourcesBin = path.join(appPath, 'Contents', 'Resources', 'bin', 'daemon.mjs');

/** Run the ALREADY-BUILT launcher directly (never bin/daemon.mjs) on a free port,
 * wait for /api/health, and return a handle to talk to it. HOME is not passed here on
 * purpose -- the launcher's own HOME override is fixed at BUILD time (baked into the
 * binary from install.sh's own $HOME), so nothing this function passes can move it, and
 * that fixed HOME is what makes the secret install.sh generated the store it resolved
 * findable by this same running process. */
async function runBundledLauncher() {
  const port = await freePort();
  const child = spawn(execPath, [], {
    env: {
      PATH: process.env.PATH,
      CLAUDE_BOARD_PORT: String(port),
      // ADR.md entry 76: the no-argument supervising path this helper exercises now
      // refuses to fork without this marker, which install.sh writes into the real
      // plist's EnvironmentVariables dict. This direct hand-launch
      // stands in for launchd on purpose -- this suite is about the payload the launcher
      // serves, not about the refusal itself (test/check-launcher-refuses.mjs).
      CLAUDE_BOARD_LAUNCHD_MARKER: '1',
    },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  let out = '';
  let err = '';
  child.stdout.on('data', c => { out += c.toString(); });
  child.stderr.on('data', c => { err += c.toString(); });
  const healthy = await waitForHealthy(port, 8000);
  if (!healthy) {
    try { child.kill('SIGKILL'); } catch { /* already gone */ }
    throw new Error(`bundled launcher never answered /api/health\nstdout:\n${out}\nstderr:\n${err}`);
  }
  return {
    port,
    pid: child.pid,
    cleanup() {
      // Graceful first: the launcher forwards SIGTERM to BOTH children it forked
      // (bin/launcher.c -- node, and the `--menubar` item since ADR.md entry 72), and
      // they exit within bin/daemon.mjs's default 2s shutdown grace. A backstop SIGKILL
      // after that catches anything that doesn't -- fired without waiting for it, since
      // every port this suite uses afterward is a fresh ephemeral one rather than a
      // reused fixed port.
      //
      // The stray sweep is why this is not just two kills. Both children inherit the
      // `pipe` stdio opened for the launcher above, so one that outlives its parent holds
      // this check's stdout open and the process never exits -- and there are two of them
      // to outlive it now, where the shape below was written when there was one. Enumerate
      // the launcher's children BEFORE killing it, since a reaped parent leaves nothing to
      // enumerate from, then kill the strays and destroy the streams.
      let strays = [];
      try {
        strays = spawnSync('pgrep', ['-P', String(child.pid)], { encoding: 'utf8' })
          .stdout.split('\n').map(s => Number(s.trim())).filter(Boolean);
      } catch { /* pgrep absent or no children: the kills below are still correct */ }
      try { child.kill('SIGTERM'); } catch { /* already gone */ }
      const backstop = setTimeout(() => {
        for (const pid of strays) { try { process.kill(pid, 'SIGKILL'); } catch { /* already gone */ } }
        try { child.kill('SIGKILL'); } catch { /* already gone */ }
        try { child.stdout.destroy(); child.stderr.destroy(); } catch { /* already closed */ }
      }, 3000);
      backstop.unref();
    },
  };
}

async function main() {
  const first = runInstall();
  await check('a throwaway clone installs: "built and signed" on the first run', async () => {
    assert.equal(first.status, 0, `stdout:\n${first.stdout}\nstderr:\n${first.stderr}`);
    assert.match(first.stdout, /built and signed/, first.stdout);
    assert.ok(existsSync(execPath), 'the launcher executable must exist');
  });

  // That the staged copy is complete and byte-identical is check-install.mjs's check, on
  // this repo's own src/ after a fresh and a no-op install; this clone is a copy of the
  // same tree, so what this file owns is what that copy then does.
  await check('the compiled-in daemon path is INSIDE the bundle, not the clone -- and CLAUDE_BOARD_REPO_ROOT names the clone', async () => {
    const launcher = readFileSync(execPath);
    assert.ok(
      launcher.includes(Buffer.from(`${resourcesBin}\0`, 'utf8')),
      'CLAUDE_BOARD_DAEMON must be the path inside Contents/Resources',
    );
    assert.ok(
      !launcher.includes(Buffer.from(`${path.join(cloneDir, 'bin', 'daemon.mjs')}\0`, 'utf8')),
      'the clone\'s own bin/daemon.mjs path must not be what is compiled in as CLAUDE_BOARD_DAEMON',
    );
    assert.ok(
      launcher.includes(Buffer.from(`${cloneDir}\0`, 'utf8')),
      'CLAUDE_BOARD_REPO_ROOT must carry the clone path -- src/handoff.mjs recoveryCommand() needs it to name bin/authorize.mjs correctly (see below)',
    );
  });

  await check('the INSTALLED bundle, run the way launchd runs it, forks the status item beside the daemon', async () => {
    // The closest this suite gets to a login: a real bundle, built and signed by
    // install.sh, exec'd with no arguments at all -- which is exactly the invocation the
    // plist makes, and the plist already carries RunAtLoad. What a login would add is the
    // launchd session, and nothing in bin/launcher.c's fork path reads it.
    // test/check-launcher-menubar.mjs owns the supervision behaviour; this one owns the
    // claim that a real INSTALL produces it, which no compile-it-yourself check can make.
    const d = await runBundledLauncher();
    try {
      const listed = spawnSync('pgrep', ['-P', String(d.pid)], { encoding: 'utf8' });
      const kids = (listed.stdout || '').split('\n').map(s => s.trim()).filter(Boolean)
        .map(pid => (spawnSync('ps', ['-o', 'args=', '-p', pid], { encoding: 'utf8' }).stdout || '').trim());
      // `ps -o args=` reports what a process was EXEC'd with, so this also says the item
      // is the bundle's own executable re-run -- not a fork that stayed in the launcher's
      // image, which is what CoreFoundation and the ObjC runtime refuse to be used from.
      assert.ok(kids.includes(`${execPath} --menubar`), `no --menubar child of the installed bundle; children were: ${JSON.stringify(kids)}`);
      assert.equal(kids.length, 2, `the bundle must run exactly the daemon and the item: ${JSON.stringify(kids)}`);
    } finally {
      d.cleanup();
    }
  });

  await check('the installed daemon reports the identity install.sh computes for it — the premise the health gate rests on', async () => {
    // The gate compares a digest install.sh builds from the path it just pointed launchd at
    // against one src/server.mjs builds from its own process.argv[1]. If those two ever stop
    // agreeing, EVERY install fails at the gate on a daemon that came up perfectly — so this
    // asserts the agreement against a real signed bundle and a really running daemon, with
    // the installer's OWN function doing the installer's half rather than a re-implementation
    // of it here.
    const fn = readFileSync(installScript, 'utf8').match(/^sha256_string\(\) \{\n[\s\S]*?^\}$/m);
    assert.ok(fn, 'install.sh must still define sha256_string as a top-level function');
    const probeDir = path.join(workDir, 'identity-probe');
    mkdirSync(probeDir, { recursive: true });
    const probe = path.join(probeDir, 'probe.sh');
    writeFileSync(probe, [
      'set -euo pipefail',
      `NODE_BIN="${process.execPath}"`,
      fn[0],
      'sha256_string "$1"',
      '',
    ].join('\n'));
    const computed = spawnSync('bash', [probe, resourcesBin], { encoding: 'utf8' });
    assert.equal(computed.status, 0, `sha256_string must not fail:\n${computed.stdout}\n${computed.stderr}`);
    const expected = computed.stdout.trim();
    assert.equal(expected.length, 64, 'a sha256 hex digest');

    const d = await runBundledLauncher();
    try {
      const body = await (await fetch(`http://127.0.0.1:${d.port}/api/health`)).json();
      assert.equal(
        body.daemon, expected,
        'the running daemon must answer with the identity install.sh expects for the path it installed',
      );
    } finally {
      d.cleanup();
    }
  });

  // --- an edit to the clone does not change what runs ----------------------------------

  const cloneServerPath = path.join(cloneDir, 'src', 'server.mjs');
  const originalServerText = readFileSync(cloneServerPath, 'utf8');
  const NEEDLE = 'return sendJson(res, 200, { ok: true, version: PKG_VERSION, daemon: DAEMON_ID, pid: process.pid });';
  const REPLACEMENT = "return sendJson(res, 200, { ok: true, version: PKG_VERSION, daemon: DAEMON_ID, pid: process.pid, marker: 'edited-clone-marker' });";
  await check('sanity: the health-response marker edit actually matches the real source text', async () => {
    assert.ok(originalServerText.includes(NEEDLE), 'src/server.mjs must still contain the exact health-response line this check edits');
  });
  writeFileSync(cloneServerPath, originalServerText.replace(NEEDLE, REPLACEMENT));

  await check('editing the clone\'s source does not change what the already-built bundle serves', async () => {
    // The launcher on disk right now was built from the PRE-EDIT clone. Running it
    // proves the acceptance criterion directly: a real compiled launcher, actually
    // exec'd, actually answering HTTP with the old code -- not an inference from file
    // timestamps.
    const d = await runBundledLauncher();
    try {
      const res = await fetch(`http://127.0.0.1:${d.port}/api/health`);
      const body = await res.json();
      assert.ok(!('marker' in body), `the running daemon must still be serving the pre-edit code, got: ${JSON.stringify(body)}`);
    } finally {
      d.cleanup();
    }
  });

  // --- the other direction: the edit DOES force a rebuild ------------------------------

  const second = runInstall();
  await check('the same clone edit makes the next install rebuild rather than report "already current"', async () => {
    assert.equal(second.status, 0, `stdout:\n${second.stdout}\nstderr:\n${second.stderr}`);
    assert.match(second.stdout, /built and signed/, 'an edited payload must be rebuilt');
    assert.doesNotMatch(second.stdout, /already current/, 'and must not be reported as unchanged');
  });

  await check('the rebuilt bundle serves the edited clone code', async () => {
    const d = await runBundledLauncher();
    try {
      const res = await fetch(`http://127.0.0.1:${d.port}/api/health`);
      const body = await res.json();
      assert.equal(body.marker, 'edited-clone-marker', `the rebuilt daemon must serve the new code, got: ${JSON.stringify(body)}`);
    } finally {
      d.cleanup();
    }
  });

  // --- the fix this task's own regression risk was: recoveryCommand() must still name
  // the CLONE's bin/authorize.mjs, not a path inside the bundle it cannot reach ---------

  await check('the "not authorized" refusal names the clone\'s bin/authorize.mjs, not a path inside the bundle', async () => {
    const d = await runBundledLauncher();
    try {
      const expectedCommand = `node ${path.join(cloneDir, 'bin', 'authorize.mjs')}`;

      // The JSON body -- an API/curl caller, one that already holds a terminal on this
      // machine -- still carries the fully pasteable, absolute command, and it must
      // resolve against the CLONE's repoRoot (CLAUDE_BOARD_REPO_ROOT), never a path
      // inside the bundle's Contents/Resources, which does not carry bin/authorize.mjs
      // at all (src/handoff.mjs's own comment on why).
      const api = await fetch(`http://127.0.0.1:${d.port}/`, {}); // no secret, no Accept: text/html
      assert.equal(api.status, 401);
      const recover = (await api.json()).recover;
      assert.ok(recover.includes(expectedCommand), `the JSON refusal must print the clone's recovery command; got: ${recover}`);
      assert.ok(!recover.includes('Contents/Resources'), 'the recovery command must not point inside the bundle');

      // The rendered HTML page -- a browser tab, unauthenticated and possibly
      // cross-origin-shaped -- gets the security fix for the refusal-page low: no path
      // at all, neither the clone's nor the bundle's.
      const page = await fetch(`http://127.0.0.1:${d.port}/`, { headers: { accept: 'text/html' } });
      assert.equal(page.status, 401);
      const html = await page.text();
      assert.ok(html.includes('node bin/authorize.mjs'), 'the refusal page must still name the fix, in its relative form');
      assert.ok(!html.includes(cloneDir), 'the refusal page must not print the absolute clone path');
      assert.ok(!html.includes('Contents/Resources'), 'nor a path inside the bundle');
    } finally {
      d.cleanup();
    }
  });

  await check('the launcher stamp covers bin/menubar.m: editing it, and nothing else, forces a rebuild', async () => {
    // A source left out of install.sh's LAUNCHER_STAMP is a source whose edits never
    // rebuild the bundle -- silently, on every later `git pull && ./install.sh` -- and the
    // reader's only symptom is a status item that stays whatever it was. The stamp exists
    // because the OPPOSITE mistake is expensive too: a needless rebuild re-signs the
    // bundle and silently revokes the Documents grant pinned to the old signature. So both
    // directions are asserted here, in order: unchanged is "already current", and the one
    // edit is a rebuild.
    const noop = runInstall();
    assert.equal(noop.status, 0, `stdout:\n${noop.stdout}\nstderr:\n${noop.stderr}`);
    assert.match(noop.stdout, /already current/, 'nothing changed since the last run, so nothing may be rebuilt');

    const menubarInClone = path.join(cloneDir, 'bin', 'menubar.m');
    // A comment, so the edited source still compiles: what is under test is whether the
    // stamp NOTICES the file, not what happens when it will not build (that is
    // test/check-install.mjs's degraded-compile check).
    writeFileSync(menubarInClone, `${readFileSync(menubarInClone, 'utf8')}\n/* an edit the stamp has to notice */\n`);

    const after = runInstall();
    assert.equal(after.status, 0, `stdout:\n${after.stdout}\nstderr:\n${after.stderr}`);
    assert.match(after.stdout, /built and signed/, 'an edited bin/menubar.m must force a rebuild');
    assert.doesNotMatch(after.stdout, /already current/, 'and must not be reported as unchanged');
  });

  // --- the signing certificate (ADR.md entry 188) ----------------------------------------

  const CERT = 'A1F2EEFF0B5A356477EAC4F0091A14ECC5B1D305';
  const OTHER_CERT = '0B5A356477EAC4F0091A14ECC5B1D305A1F2EEFF';
  // What `security find-identity -p codesigning` prints, measured on macOS 27.2: a
  // self-signed certificate is listed once, as untrusted; one marked trusted, twice.
  const untrusted = (hash, name = 'claude-board-sign') => `  1) ${hash} "${name}" (CSSMERR_TP_NOT_TRUSTED)`;
  const identities = (...lines) => ['', 'Policy: Code Signing', '  Matching identities', ...lines, `     ${lines.length} identities found`, '', '  Valid identities only', '     0 valid identities found'].join('\n');
  const withCert = { STUB_SECURITY_LIST: identities(untrusted(OTHER_CERT, 'claude-board-sign-old'), untrusted(CERT)) };
  const withTrustedCert = { STUB_SECURITY_LIST: ['  Matching identities', `  1) ${CERT} "claude-board-sign"`, '  Valid identities only', `  1) ${CERT} "claude-board-sign"`].join('\n') };

  // Every string install.sh hashes reaches node as its last argument, so a node that logs
  // that argument shows what the stamp is made of. The path is compiled into the launcher,
  // so every install below runs through it.
  const nodeLog = path.join(workDir, 'node-last-args.log');
  const loggingNode = writeStub(binDir, 'node-logging', `#!/bin/sh\nfor last; do :; done\nprintf '%s\\n' "$last" >> '${nodeLog}'\nexec '${process.execPath}' "$@"\n`);
  const stampInput = () => readFileSync(nodeLog, 'utf8').split('\n').filter(l => l.includes('|io.github.jerrylui.claude-board|')).at(-1);
  const signings = () => (existsSync(codesignLog) ? readFileSync(codesignLog, 'utf8').split('\n').filter(Boolean) : []);
  const install = extra => runInstall({ CLAUDE_BOARD_NODE: loggingNode, ...extra });
  const SIGNED_AS = `--force --sign ${CERT} --identifier io.github.jerrylui.claude-board`;

  await check('without a certificate the bundle is signed ad-hoc and its stamp is made of the same eight parts as before one was possible', async () => {
    const r = install();
    assert.equal(r.status, 0, `stdout:\n${r.stdout}\nstderr:\n${r.stderr}`);
    assert.match(r.stdout, /built and signed/);
    // A ninth part, an empty one included, rebuilds the app on every Mac without a
    // certificate and costs each its grant.
    assert.match(stampInput(), /^(?:[0-9a-f]{64}\|){6}io\.github\.jerrylui\.claude-board\|[0-9a-f]{64}$/);
    assert.deepEqual(signings(), [], 'nothing may be signed with a certificate the keychain does not hold');
    assert.doesNotMatch(r.stderr, /no longer lists/, 'an app that never had the certificate has not lost it');
  });

  await check('the same code with the certificate added is signed again, with it, once', async () => {
    const added = install(withCert);
    assert.equal(added.status, 0, `stdout:\n${added.stdout}\nstderr:\n${added.stderr}`);
    assert.match(added.stdout, /built and signed/);
    assert.deepEqual(signings(), [SIGNED_AS]);
    // Marking the certificate trusted lists it twice, and changes nothing about the app.
    const again = install(withTrustedCert);
    assert.equal(again.status, 0, `stdout:\n${again.stdout}\nstderr:\n${again.stderr}`);
    assert.match(again.stdout, /already current/);
    assert.deepEqual(signings(), [SIGNED_AS]);
  });

  const editClone = marker => writeFileSync(cloneServerPath, `${readFileSync(cloneServerPath, 'utf8')}\n// ${marker}\n`);

  await check('different code under the certificate is signed with the same certificate and identifier, which is what macOS ties the grant to', async () => {
    editClone('another payload');
    const r = install(withCert);
    assert.equal(r.status, 0, `stdout:\n${r.stdout}\nstderr:\n${r.stderr}`);
    assert.match(r.stdout, /built and signed/);
    assert.deepEqual(signings(), [SIGNED_AS, SIGNED_AS]);
  });

  // Everything a stopped install must leave alone: the app, its plist, the stamp, what
  // launchd was asked to do, the choices the next install carries forward, and the plugin
  // checkout the clients may still be registered at. null is a file that is not there.
  const configDir = path.join(fakeHome, '.config', 'claude-board');
  const pluginCheckout = path.join(workDir, 'plugin-checkout');
  const installedState = () => {
    const files = readdirSync(appPath, { recursive: true, withFileTypes: true })
      .filter(e => e.isFile()).map(e => path.join(e.parentPath, e.name)).sort();
    return [
      ...files,
      path.join(fakeHome, 'Library', 'LaunchAgents', 'claude-board.plist'),
      ...['launcher.stamp', 'port', 'ref_roots', 'board_home', 'checkout'].map(f => path.join(configDir, f)),
      path.join(pluginCheckout, '.claude-board-checkout'),
      launchctlLog,
    ].map(f => [f, existsSync(f) ? readFileSync(f, 'base64') : null]);
  };
  writeStub(pluginCheckout, '.claude-board-checkout', '');
  writeFileSync(path.join(configDir, 'checkout'), pluginCheckout);
  const newChoices = {
    CLAUDE_BOARD_PORT: String(await freePort()),
    CLAUDE_BOARD_REF_ROOTS: path.join(workDir, 'other-roots'),
    CLAUDE_BOARD_HOME: path.join(workDir, 'other-store'),
  };
  editClone('a payload the installs below cannot sign');
  for (const [what, extra, cause] of [
    ['codesign refuses the certificate', { ...withCert, STUB_CODESIGN_MODE: 'fail' }, /failed to sign\n\s+errSecInternalComponent/],
    ['codesign waits at a prompt nobody answers', { ...withCert, STUB_CODESIGN_MODE: 'hang', CLAUDE_BOARD_SIGN_LIMIT: '1' }, /failed to sign\n\s+codesign got no answer within 1 seconds/],
    ['there is a certificate but no compiler', { ...withCert, CLAUDE_BOARD_CC: path.join(binDir, 'no-such-compiler') }, /no C compiler\n/],
    ['the keychain cannot be read', { STUB_SECURITY_LIST: undefined }, /could not look for the certificate[^\n]*\n\s+security: the keychain could not be read/],
    ['two certificates carry the name', { STUB_SECURITY_LIST: identities(untrusted(CERT), untrusted(OTHER_CERT)) }, /more than one certificate named claude-board-sign/],
  ]) {
    await check(`when ${what}, the install stops with the cause and leaves the app, its plist, its job, the saved choices and the plugin checkout as they were`, async () => {
      const before = installedState();
      const r = install({ ...newChoices, ...extra });
      assert.equal(r.status, 1, `stdout:\n${r.stdout}\nstderr:\n${r.stderr}`);
      assert.match(r.stderr, cause);
      assert.deepEqual(installedState(), before);
    });
  }

  await check('when the keychain no longer lists the certificate the app is signed with, the install signs it ad-hoc and warns that macOS will ask again', async () => {
    const r = install();
    assert.equal(r.status, 0, `stdout:\n${r.stdout}\nstderr:\n${r.stderr}`);
    assert.match(r.stdout, /built and signed/);
    assert.match(r.stderr, /!  launcher   signed ad-hoc now: the keychain no longer lists claude-board-sign\n\s+macOS asks for ~\/Documents again/);
    assert.deepEqual(signings(), [SIGNED_AS, SIGNED_AS]);
  });

  // --- the payload digest itself: deterministic, independent of mtime and walk order ---

  await check('payload_digest (install.sh) is deterministic across mtime and directory-walk order', async () => {
    const src = readFileSync(installScript, 'utf8');
    const fn = src.match(/^payload_digest\(\) \{\n[\s\S]*?^\}$/m);
    assert.ok(fn, 'install.sh must still define payload_digest as a top-level function');

    const probeDir = path.join(workDir, 'digest-probe');
    mkdirSync(probeDir, { recursive: true });
    const probe = path.join(probeDir, 'probe.sh');
    writeFileSync(probe, [
      'set -euo pipefail',
      `NODE_BIN="${process.execPath}"`,
      fn[0],
      'payload_digest "$1"',
      '',
    ].join('\n'));

    function buildTree(root, order, mtimeBase) {
      mkdirSync(path.join(root, 'bin'), { recursive: true });
      mkdirSync(path.join(root, 'src', 'nested'), { recursive: true });
      const files = {
        [path.join(root, 'bin', 'daemon.mjs')]: '// daemon\n',
        [path.join(root, 'src', 'a.mjs')]: '// a\n',
        [path.join(root, 'src', 'nested', 'b.mjs')]: '// b\n',
      };
      // Written in the caller-supplied order (reversed between the two trees below), and
      // each given a DIFFERENT mtime -- both are exactly what payload_digest must not
      // depend on for two trees carrying identical content to produce the same digest.
      order.forEach((f, i) => {
        writeFileSync(f, files[f]);
        const t = new Date(mtimeBase + i * 60_000);
        utimesSync(f, t, t);
      });
    }

    const treeA = path.join(workDir, 'digest-tree-a');
    const treeB = path.join(workDir, 'digest-tree-b');
    const treeC = path.join(workDir, 'digest-tree-c'); // one byte different, for a sanity check
    const filesInCreationOrder = root => [
      path.join(root, 'bin', 'daemon.mjs'),
      path.join(root, 'src', 'a.mjs'),
      path.join(root, 'src', 'nested', 'b.mjs'),
    ];
    buildTree(treeA, filesInCreationOrder(treeA), Date.now() - 100_000_000);
    buildTree(treeB, [...filesInCreationOrder(treeB)].reverse(), Date.now() - 5_000_000); // different order, different mtimes
    buildTree(treeC, filesInCreationOrder(treeC), Date.now() - 100_000_000);
    writeFileSync(path.join(treeC, 'src', 'a.mjs'), '// a (different)\n'); // one real content change

    const digestOf = root => {
      const r = spawnSync('bash', [probe, root], { encoding: 'utf8' });
      assert.equal(r.status, 0, `payload_digest must not fail:\n${r.stdout}\n${r.stderr}`);
      return r.stdout.trim();
    };

    const digestA = digestOf(treeA);
    const digestB = digestOf(treeB);
    const digestC = digestOf(treeC);
    assert.equal(digestA.length, 64, 'a sha256 hex digest');
    assert.equal(digestA, digestB, 'identical content in a different directory-walk order and with different mtimes must produce the same digest');
    assert.notEqual(digestA, digestC, 'sanity: a real content difference must change the digest');
  });
}

runMain('install-payload', main, {
  cleanup: () => {
    healthProc.kill();
    // Withdraw the LaunchServices record this file's own runs create, before the path it
    // names is deleted a line below. install.sh refuses to REGISTER a bundle under a
    // throwaway root (is_throwaway_bundle_path, and test/check-install.mjs asserts it) —
    // but macOS registers one itself the moment a process inside it becomes an
    // NSApplication, and since ADR 72 the launcher's --menubar child does exactly that
    // once its daemon answers. This file is the one place in the suite where that daemon
    // really does answer from a temp root, so this is the one place that has to take the
    // record back. Left behind it is permanent, shares the real bundle id, and names a
    // path that is about to stop existing — which is the "claude-board.app is damaged and
    // can't be opened" dialog arriving weeks later (QUIRKS.md, "`lsregister` records are
    // permanent"). Best-effort by design: a machine where Apple has moved lsregister has
    // no record to withdraw either.
    //
    // AFTER the rm, and in BOTH spellings, both borrowed from code that already learned
    // this the hard way. After, for uninstall.sh's own reason for withdrawing after its
    // rm: while the bundle is still on disk, any LaunchServices rescan in the window
    // re-registers exactly the record being removed, and `-u` works fine on a path that
    // no longer exists. Both spellings, because LaunchServices records `/private/var/...`
    // where `tmpdir()` says `/var/...` — the same two test/check-install.mjs's own
    // assertion searches for, and a withdrawal naming only one of them silently does
    // nothing at all. Measured: naming only the `/var/...` spelling left the record in
    // place.
    const lsregister = '/System/Library/Frameworks/CoreServices.framework/Frameworks/LaunchServices.framework/Support/lsregister';
    const registeredApp = path.join(fakeHome, 'Applications', 'claude-board.app');
    rmSync(workDir, { recursive: true, force: true });
    if (existsSync(lsregister)) {
      for (const spelling of [registeredApp, path.join('/private', registeredApp)]) {
        spawnSync(lsregister, ['-u', spelling], { timeout: 30_000 });
      }
    }
  },
});
