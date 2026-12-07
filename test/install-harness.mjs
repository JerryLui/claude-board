// The fixture every install check shares: stub claude/codex/opencode/launchctl/cc
// executables, a health stub, and an env that redirects everything install.sh and
// uninstall.sh would touch outside the repo into a temp dir via the testing-seam env
// vars both scripts accept (see their header comments). Each check file that imports it
// gets its own temp dir, health stub and compile cache, since test/run.mjs runs them side
// by side and relies on no two check files sharing a path.
//
// Never touches the real ~/Library/LaunchAgents, ~/Library/Logs,
// ~/Library/Application Support/claude-board, or Claude MCP config, and never calls
// the real `launchctl`. No browser, no network.

import assert from 'node:assert/strict';
import { mkdtempSync, rmSync, writeFileSync, readFileSync, existsSync, readdirSync, mkdirSync, cpSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { spawnSync, spawn } from 'node:child_process';
import { check, freePort, repoRoot, runMain, sleep, waitForHealthy, writeStub } from './support.mjs';

// Printed at the end: test/run.mjs's per-check deadline (180s unless
// CLAUDE_BOARD_CHECK_TIMEOUT_MS says otherwise) applies to each install check.
export const startedAt = Date.now();

export const installScript = path.join(repoRoot, 'install.sh');
export const uninstallScript = path.join(repoRoot, 'uninstall.sh');

// The stubs install.sh calls are sh and awk rather than node: it calls launchctl six
// times a run and the client CLIs four, the check runs install.sh some sixty times, and
// a node start costs about 60ms where sh and awk cost about 5. They are written with
// String.raw, so the awk and sh escapes reach the files as written: no backtick may
// appear in them, and no dollar-brace but the two below. LC_ALL=C on every awk: awk
// refuses a byte that is not UTF-8 under a UTF-8 locale, and a path in a check may
// carry one (node read it as U+FFFD, and a JSON reader of these files still does).
//
// q() quotes one string as JSON; ARGV_JSON prints the stub's argv as a JSON array.
export const AWK_QUOTE = String.raw`function q(s) {
  gsub(/\\/, "\\\\", s); gsub(/"/, "\\\"", s)
  gsub(/\n/, "\\n", s); gsub(/\r/, "\\r", s); gsub(/\t/, "\\t", s)
  return "\"" s "\""
}`;
export const ARGV_JSON = String.raw`LC_ALL=C awk '${AWK_QUOTE}
BEGIN { out = "["; for (i = 1; i < ARGC; i++) out = out (i > 1 ? "," : "") q(ARGV[i]); print out "]" }' "$@"`;

export const STUB_CLAUDE = String.raw`#!/bin/sh
# Test stub standing in for the real 'claude' CLI. Records every invocation and
# simulates just enough of 'mcp add'/'mcp remove --scope user' to prove install.sh
# reconciles rather than duplicates: a JSON object keyed by server label, written
# one label to a line so this script can edit it.
${ARGV_JSON} >> "$STUB_CLAUDE_LOG"
state="$STUB_CLAUDE_STATE"

# Exit 0 when label $1 is registered.
has() {
  [ -f "$state" ] && LC_ALL=C awk -v key="  \"$1\": " 'index($0, key) == 1 { found = 1 } END { exit !found }' "$state"
}
# Every entry but label $1's, one to a line, without the separating comma.
others() {
  [ -f "$state" ] || return 0
  LC_ALL=C awk -v key="  \"$1\": " 'index($0, "  \"") == 1 && index($0, key) != 1 { sub(/,$/, ""); print }' "$state"
}
# The entries on stdin, written as the state object.
save() {
  LC_ALL=C awk 'BEGIN { print "{" } NR > 1 { print prev "," } { prev = $0 } END { if (NR) print prev; print "}" }' > "$state"
}

case "$1 $2" in
  'mcp get')
    # 'codex mcp get NAME': exit 1 when absent, which is what uninstall.sh asks, since
    # the real 'codex mcp remove' exits 0 either way.
    if has "$3"; then exit 0; fi
    exit 1 ;;
  'mcp remove')
    has "$3" || exit 1 # nothing to remove, like the real CLI
    rest="$(others "$3")"
    if [ -n "$rest" ]; then printf '%s\n' "$rest"; fi | save
    exit 0 ;;
  'mcp add')
    # The scope after --scope, null without one; the command after --; and
    # 'codex mcp add'/'claude mcp add' --env KEY=VALUE before the --, repeatable, the
    # value everything after the key's first '='.
    entry="$(LC_ALL=C awk '${AWK_QUOTE}
BEGIN {
  n = ARGC - 1
  dash = 0; for (i = 1; i <= n; i++) if (ARGV[i] == "--") { dash = i; break }
  scope = "null"; for (i = 1; i <= n; i++) if (ARGV[i] == "--scope") { if (i < n) scope = q(ARGV[i + 1]); break }
  cmd = ""; if (dash) for (i = dash + 1; i <= n; i++) cmd = cmd (i > dash + 1 ? "," : "") q(ARGV[i])
  ne = 0
  for (i = 1; i < dash; i++) if (ARGV[i] == "--env") {
    kv = ARGV[i + 1]; p = index(kv, "=")
    k = p ? substr(kv, 1, p - 1) : kv; v = p ? substr(kv, p + 1) : ""
    if (!(k in val)) key[++ne] = k
    val[k] = v
  }
  env = ""; for (j = 1; j <= ne; j++) env = env (j > 1 ? "," : "") q(key[j]) ":" q(val[key[j]])
  printf "  %s: {\"scope\":%s,\"command\":[%s],\"env\":{%s}}\n", q(ARGV[3]), scope, cmd, env
}' "$@")"
    rest="$(others "$3")"
    { if [ -n "$rest" ]; then printf '%s\n' "$rest"; fi; printf '%s\n' "$entry"; } | save
    exit 0 ;;
esac
exit 1
`;
// The same stub standing in for `codex`: its `mcp add NAME --env K=V -- CMD...` and
// `mcp remove NAME` are the claude CLI's minus --scope, so one template serves both,
// keyed to its own log and state files.
export const STUB_CODEX = STUB_CLAUDE.replaceAll('STUB_CLAUDE_', 'STUB_CODEX_').replace("the real 'claude' CLI", "the real 'codex' CLI");

export const STUB_LAUNCHCTL = String.raw`#!/bin/sh
# Test stub standing in for the real launchctl. Records every invocation and
# never touches the real launchd session. This is the "skip or stub anything
# that would genuinely load a launchd job" seam.
#
# It does NOT always succeed, because the real thing does not: 'bootout' of a
# loaded job returns as soon as the job is asked to stop, and a 'bootstrap'
# landing while a KeepAlive job is still tearing down is refused (EBUSY, "service
# already loaded"). A stub that always exits 0 turns the idempotency proof into an
# artifact: the reinstall path it certifies is the one path that fails on a real
# machine. So the first bootstrap after a bootout of a loaded job fails, exactly
# once. A bootout with nothing loaded, a first install's, stops nothing, so the
# bootstrap after it lands, as on a real machine, and that install skips the
# retry's half-second sleep.
${ARGV_JSON} >> "$STUB_LAUNCHCTL_LOG"
state="$(cat "$STUB_LAUNCHCTL_STATE" 2>/dev/null)"
case "$1" in
  bootout)
    if [ "$state" = loaded ]; then printf 'tearing-down' > "$STUB_LAUNCHCTL_STATE"; fi
    exit 0 ;;
  bootstrap)
    if [ "$state" = tearing-down ]; then
      printf 'stopped' > "$STUB_LAUNCHCTL_STATE"
      echo 'Bootstrap failed: 37: Operation already in progress' >&2
      exit 37
    fi
    printf 'loaded' > "$STUB_LAUNCHCTL_STATE"
    exit 0 ;;
  # The pid gate asks launchd which process it supervises; this stub starts nothing,
  # so the answer is whatever pid the check says the "supervised" daemon has.
  print)
    if [ -n "$STUB_LAUNCHCTL_PRINT_PID" ]; then printf '\tpid = %s\n' "$STUB_LAUNCHCTL_PRINT_PID"; fi
    exit 0 ;;
esac
exit 0
`;

// Stands in for cc through install.sh's CLAUDE_BOARD_CC seam, so the launcher's two
// Objective-C halves are compiled once and every case's bundle links the same objects.
// Those two compiles parse AppKit and were half the check's compiler time, repeated by
// some thirty-five bundle builds with identical inputs. A compile is served from the
// cache only when its arguments and source bytes match one already made and the source
// has no quoted include, the one kind that reads a file of ours beside it; anything
// else, launcher.c and every link among them, runs the real cc. A broken source is a
// new key, so a compile failure still reaches install.sh as one.
export const STUB_CC_CACHE = String.raw`#!/bin/sh
out=''; src=''; prev=''; compile=0
for a in "$@"; do
  if [ "$prev" = -o ]; then out="$a"; fi
  case "$a" in -c) compile=1 ;; *.m|*.c) src="$a" ;; esac
  prev="$a"
done
if [ "$compile" -ne 1 ] || [ -z "$out" ] || [ ! -f "$src" ] \
   || /usr/bin/grep -Eq '^[[:space:]]*#[[:space:]]*(include|import)[[:space:]]*"' "$src"; then
  exec cc "$@"
fi
key="$(for a in "$@"; do [ "$a" = "$out" ] || [ "$a" = "$src" ] || printf '%s\n' "$a"; done | /sbin/md5 -q)-$(/sbin/md5 -q "$src")"
hit="$STUB_CC_CACHE/$key.o"
if [ -f "$hit" ]; then printf '%s\n' "$key" >> "$STUB_CC_CACHE/hits"; exec /bin/cp "$hit" "$out"; fi
cc "$@" || exit
/bin/mkdir -p "$STUB_CC_CACHE" && /bin/cp "$out" "$hit.$$" && /bin/mv "$hit.$$" "$hit"
`;

export const workDir = mkdtempSync(path.join(tmpdir(), 'claude-board-install-check-'));
export const launchAgentsDir = path.join(workDir, 'LaunchAgents');
export const logDir = path.join(workDir, 'Logs');
export const binDir = path.join(workDir, 'bin');
// Where install.sh builds the launcher bundle. A seam like every other one here, and
// load-bearing for the same reason: without it these runs would build, sign and delete
// a real ~/Applications/claude-board.app on the machine running the suite -- and the
// uninstall check below would remove the developer's own working launcher along with
// the TCC grant attached to it.
export const appDir = path.join(workDir, 'Applications');
mkdirSync(binDir, { recursive: true });

// The store: install.sh/uninstall.sh never write to it, but uninstall.sh has to
// REPORT its path, and the whole point is that uninstall must never
// touch it. Pre-populated with a fake board so "the store survives uninstall" is a
// claim about real bytes on disk, not just a directory existing.
export const storeDir = path.join(workDir, 'Store');
mkdirSync(path.join(storeDir, 'boards'), { recursive: true });
export const storeBoardFile = path.join(storeDir, 'boards', 'fake-board.json');
export const storeBoardContent = JSON.stringify({ id: 'fake-board', title: 'a board that must survive uninstall' });
writeFileSync(storeBoardFile, storeBoardContent);

// The pomodoro document (ADR.md entry 8): the ONE file inside the store
// uninstall.sh IS meant to remove, by exact name. Pre-populated with real bytes for
// the same reason storeBoardFile is -- "gone after uninstall" has to be a claim about
// a real file that really existed, not an absent-either-way accident.
export const pomodoroFile = path.join(storeDir, 'pomodoro.json');
writeFileSync(pomodoroFile, JSON.stringify({ deadline: 1234567890, cycles: 2, workMinutes: 25 }));

export const claudeStub = writeStub(binDir, 'claude-stub.sh', STUB_CLAUDE);
export const codexStub = writeStub(binDir, 'codex-stub.sh', STUB_CODEX);
// install.sh only asks whether \`opencode\` is on PATH (its registration is a config file,
// not a command), so the stub standing in for it is an executable that is never run.
export const opencodeStub = writeStub(binDir, 'opencode-stub.sh', '#!/bin/sh\nexit 0\n');
export const launchctlStub = writeStub(binDir, 'launchctl-stub.sh', STUB_LAUNCHCTL);
export const ccStub = writeStub(binDir, 'cc-cache-stub.sh', STUB_CC_CACHE);

export const claudeLog = path.join(workDir, 'claude-invocations.log');
export const claudeState = path.join(workDir, 'claude-registrations.json');
export const codexLog = path.join(workDir, 'codex-invocations.log');
export const codexState = path.join(workDir, 'codex-registrations.json');
export const launchctlLog = path.join(workDir, 'launchctl-invocations.log');
export const launchctlState = path.join(workDir, 'launchctl-state.json');

// install.sh refuses to report success until the daemon answers /api/health, so the
// check has to stand something up on the port it will poll. Not the real daemon (the
// stub launchctl deliberately starts nothing) — just enough of the endpoint to prove
// the gate passes when something IS listening, and, on a closed port, that it fails.
//
// In its own process, not this one: every install run below is a spawnSync, which
// blocks this event loop for its whole duration, so an in-process listener would
// accept nothing exactly while the script is polling it.
//
// It also has to say WHICH daemon it is. install.sh's health gate no longer accepts "something
// answered on the port": the answer must carry a digest of the program path of the daemon that
// run just pointed launchd at (src/server.mjs's DAEMON_ID), or a hand-run node makes a
// throttle-looping install report success. One stub stands in for every install this suite
// performs -- a different CLAUDE_BOARD_APP_DIR per check, plus the degraded ones that run a
// clone's own bin/daemon.mjs -- so it answers with every identity it could legitimately be,
// rescanned per request because those bundles and clones appear as the suite goes. A real daemon
// reports exactly one; the direction that matters (a listener that is NOT the installed daemon
// must fail the install) has its own check below, on its own port and its own stub.
export const healthStub = path.join(binDir, 'health-stub.mjs');
writeFileSync(healthStub, `import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';

const workDir = process.argv[3];
const repoRoot = process.argv[4];
const sha = s => crypto.createHash('sha256').update(s, 'utf8').digest('hex');

/** Every bin/daemon.mjs under the scanned roots, as install.sh would name it: the copy
 * staged inside a built bundle (Contents/Resources/bin/daemon.mjs) and the clone's own. */
function daemonPaths(dir, depth, out) {
  if (depth > 8) return out;
  let entries = [];
  try { entries = fs.readdirSync(dir, { withFileTypes: true }); } catch { return out; }
  for (const entry of entries) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) daemonPaths(full, depth + 1, out);
    else if (entry.isFile() && entry.name === 'daemon.mjs' && path.basename(dir) === 'bin') out.push(full);
  }
  return out;
}

http.createServer((req, res) => {
  if (req.url === '/api/health') {
    // The temp tree only: this repo's own bin/daemon.mjs is named directly rather than
    // walked to, so no request ever pays for a walk of the whole clone.
    const identities = [sha(path.join(repoRoot, 'bin', 'daemon.mjs'))];
    for (const p of daemonPaths(workDir, 0, [])) identities.push(sha(p));
    res.writeHead(200, { 'content-type': 'application/json' });
    res.end(JSON.stringify({ ok: true, version: 'stub', daemon: identities, pid: process.pid }));
    return;
  }
  // The read under ~/Documents install.sh asks for after health. Credentialed like the
  // daemon's own route: a run that stopped sending the secret gets the 401 the daemon
  // would give. Granted unless argv names the error code the read is refused with, or
  // HANG (a read held, as a pending prompt holds it) or BROKEN (a 500).
  if (req.url === '/api/probe/documents') {
    if (!/^[0-9a-f]{64}$/.test(String(req.headers['x-claude-board-secret'] || ''))) {
      res.writeHead(401);
      res.end();
      return;
    }
    const refusedWith = process.argv[5];
    if (refusedWith === 'HANG') return;
    if (refusedWith === 'BROKEN') {
      res.writeHead(500);
      res.end();
      return;
    }
    res.writeHead(200, { 'content-type': 'application/json' });
    res.end(JSON.stringify(refusedWith ? { ok: false, code: refusedWith } : { ok: true }));
    return;
  }
  res.writeHead(404);
  res.end();
}).listen(Number(process.argv[2]), '127.0.0.1');
`);

// Bind an ephemeral port, note it, release it — then hand that port to the stub.
export const healthPort = await freePort();
export const healthProc = spawn(process.execPath, [healthStub, String(healthPort), workDir, repoRoot], { stdio: 'ignore' });
// Wait until it is actually answering, so no install run below races its startup.
for (let i = 0; i < 50; i++) {
  if (spawnSync('curl', ['-fsS', '--max-time', '1', `http://127.0.0.1:${healthPort}/api/health`]).status === 0) break;
  await sleep(100);
}

// The local secret install.sh generates, redirected into this temp dir. Load-bearing:
// without this seam every run below would create (and, if the idempotency guarantee
// ever broke, rotate) the REAL ~/.config/claude-board/secret on this machine.
export const secretFile = path.join(workDir, 'config', 'claude-board', 'secret');

// install.sh step 6 copies the board's manual into a personal skills directory. Seamed
// for the same reason the secret above is: without it, every run of this suite would
// write into the real ~/.claude/skills on the developer's machine.
export const skillsDir = path.join(workDir, 'skills');
export const installedSkill = path.join(skillsDir, 'claude-board', 'SKILL.md');
// The two other client surfaces step 5 and step 6 write, seamed for the same reason:
// the Codex copy of the manual (~/.agents/skills) and OpenCode's global config file.
export const agentsSkillsDir = path.join(workDir, 'agents-skills');
export const installedAgentsSkill = path.join(agentsSkillsDir, 'claude-board', 'SKILL.md');
export const opencodeDir = path.join(workDir, 'opencode');
export const opencodeConfig = path.join(opencodeDir, 'opencode.json');

export const env = {
  ...process.env,
  CLAUDE_BOARD_SKILLS_DIR: skillsDir,
  CLAUDE_BOARD_AGENTS_SKILLS_DIR: agentsSkillsDir,
  CLAUDE_BOARD_OPENCODE_CONFIG_DIR: opencodeDir,
  CLAUDE_BOARD_CODEX_CMD: codexStub,
  CLAUDE_BOARD_OPENCODE_CMD: opencodeStub,
  STUB_CODEX_LOG: codexLog,
  STUB_CODEX_STATE: codexState,
  // Both scripts default this to a real path under ~/Library and delete what they
  // find there (marker-gated); the suite's runs stay inside workDir.
  CLAUDE_BOARD_CHECKOUT_DIR: path.join(workDir, 'checkout'),
  CLAUDE_BOARD_SECRET_FILE: secretFile,
  CLAUDE_BOARD_LAUNCH_AGENTS_DIR: launchAgentsDir,
  CLAUDE_BOARD_LOG_DIR: logDir,
  CLAUDE_BOARD_APP_DIR: appDir,
  CLAUDE_BOARD_HOME: storeDir,
  CLAUDE_BOARD_MCP_CMD: claudeStub,
  CLAUDE_BOARD_LAUNCHCTL_CMD: launchctlStub,
  CLAUDE_BOARD_CC: ccStub,
  STUB_CC_CACHE: path.join(workDir, 'cc-cache'),
  CLAUDE_BOARD_PORT: String(healthPort),
  STUB_CLAUDE_LOG: claudeLog,
  STUB_CLAUDE_STATE: claudeState,
  STUB_LAUNCHCTL_LOG: launchctlLog,
  STUB_LAUNCHCTL_STATE: launchctlState,
  // What `launchctl print` reports as the job's pid: the health stub's own, so the
  // gate's descends-from-the-job check holds for every run that doesn't deliberately
  // break it.
  STUB_LAUNCHCTL_PRINT_PID: String(healthProc.pid),
};
// Never inherit this check process's own reference allowlist: the plist assertion
// below is about install.sh's resolved DEFAULT, and a developer who exports
// CLAUDE_BOARD_REF_ROOTS in their shell would otherwise fail a check about it.
delete env.CLAUDE_BOARD_REF_ROOTS;

export function runInstall() {
  return spawnSync('bash', [installScript], { env, encoding: 'utf8' });
}

/** A throwaway $HOME for a check that needs install.sh to resolve every default somewhere
 * else. UNDER workDir rather than straight under tmpdir(), because the health stub above
 * answers with the identity of every daemon it can find below workDir -- and install.sh's
 * gate now requires the answer to name the daemon THIS run just installed, which for these
 * checks lives at $fakeHome/Applications/claude-board.app/.../bin/daemon.mjs. Removed by
 * its own check either way, and by workDir's teardown if that ever fails. */
export function fakeHomeUnderWorkDir(prefix) {
  return mkdtempSync(path.join(workDir, prefix));
}

/** Stub log/state paths of a check's own, for an install run that exists to prove
 * something else entirely. The reconciliation checks below count `mcp add` and `bootout`
 * invocations in the SHARED logs and assert exactly one per install run, so any extra
 * run sharing those files turns a real guarantee into an arithmetic accident. */
export function quietStubs(tag) {
  return {
    STUB_CLAUDE_LOG: path.join(workDir, `claude-invocations-${tag}.log`),
    STUB_CLAUDE_STATE: path.join(workDir, `claude-registrations-${tag}.json`),
    STUB_CODEX_LOG: path.join(workDir, `codex-invocations-${tag}.log`),
    STUB_CODEX_STATE: path.join(workDir, `codex-registrations-${tag}.json`),
    // The OpenCode config and the Codex manual copy are registrations too: a run
    // sharing them with the main install would overwrite the entry it asserts on.
    CLAUDE_BOARD_OPENCODE_CONFIG_DIR: path.join(workDir, `opencode-${tag}`),
    CLAUDE_BOARD_AGENTS_SKILLS_DIR: path.join(workDir, `agents-skills-${tag}`),
    STUB_LAUNCHCTL_LOG: path.join(workDir, `launchctl-invocations-${tag}.log`),
    STUB_LAUNCHCTL_STATE: path.join(workDir, `launchctl-state-${tag}.json`),
  };
}

/** No client CLI on the machine at all: the preflight refusal, and the way a check
 * that wants install.sh to abort before writing anything gets there. */
export const NO_CLIENTS = {
  CLAUDE_BOARD_MCP_CMD: 'claude-board-no-such-cli',
  CLAUDE_BOARD_CODEX_CMD: 'claude-board-no-such-cli',
  CLAUDE_BOARD_OPENCODE_CMD: 'claude-board-no-such-cli',
};

// --- a source edit must not restart the daemon --------------------------------
//
// This section used to prove the opposite: a daemon spawned with
// CLAUDE_BOARD_RELOAD_ON_CHANGE=1 watching src/ and exiting on a change there. That
// mechanism is gone (see the check below and bin/daemon.mjs), and what is proved here
// now is that a real bin/daemon.mjs stays up when its own source changes underneath it,
// even with the old env var set.
//
// Runs against a TEMP COPY of src/ and bin/, never this repo's own tree -- touching a
// tracked file to prove anything about a watcher would be a side effect on the actual
// worktree, and "revert it afterwards" is one uncaught exception away from leaving a
// dirty tree behind. bin/daemon.mjs only imports from '../src/*.mjs' and nothing outside
// that pair (checked: no src/*.mjs file reads anything by a path outside src/ except
// server.mjs's own-version read of package.json, which is wrapped in try/catch and
// defaults to '0.0.0' when absent), so the copy is a fully working daemon on its own.

/** Resolves `true` if `child` exits within `deadlineMs`, `false` if it is still
 * running (left running either way -- the caller kills it). Never rejects: a check
 * that hangs here is the one thing test/run.mjs's process-group kill exists to catch,
 * but this file should not depend on that backstop when a plain timeout does the job.
 *
 * Waits for 'close', not 'exit': 'exit' fires as soon as the process is gone but does
 * not guarantee its stdio has finished delivering, and every caller reads accumulated
 * stderr the instant this resolves to assert on the daemon's own log line. 'close'
 * is the event node documents as waiting for the stdio streams too. */
export function waitForExit(child, deadlineMs) {
  return new Promise(resolve => {
    let done = false;
    const timer = setTimeout(() => {
      if (done) return;
      done = true;
      resolve(false);
    }, deadlineMs);
    timer.unref();
    child.once('close', () => {
      if (done) return;
      done = true;
      clearTimeout(timer);
      resolve(true);
    });
  });
}

/** A fresh temp copy of src/ + bin/, and a fresh bin/daemon.mjs spawned from it on its
 * own ephemeral port, CLAUDE_BOARD_HOME and CLAUDE_BOARD_SECRET_FILE -- isolated from
 * every other check in this suite and from the real repo tree. Resolves once
 * /api/health answers; throws (after cleaning up) if it never does. */
export async function spawnSourceEditDaemon() {
  // Everything from here down is wrapped so ANY failure -- a full disk on cpSync, a
  // port race in freePort(), spawn() itself throwing -- still removes rWorkDir and
  // kills whatever child made it as far as spawning, rather than leaking either. The
  // alternative (only cleaning up the "never got healthy" case) misses exactly the
  // failures that are least expected, which is the shape of leak that turns into a
  // pile of /tmp/claude-board-srcedit-* directories nobody notices until disk pressure.
  const rWorkDir = mkdtempSync(path.join(tmpdir(), 'claude-board-srcedit-'));
  let child;
  try {
    cpSync(path.join(repoRoot, 'src'), path.join(rWorkDir, 'src'), { recursive: true });
    cpSync(path.join(repoRoot, 'bin'), path.join(rWorkDir, 'bin'), { recursive: true });
    const daemonCopy = path.join(rWorkDir, 'bin', 'daemon.mjs');
    const home = path.join(rWorkDir, 'home');
    mkdirSync(home, { recursive: true });
    const rSecretFile = path.join(rWorkDir, 'secret');
    writeFileSync(rSecretFile, 'f'.repeat(64), { mode: 0o600 });
    const port = await freePort();

    const rEnv = {
      ...process.env,
      CLAUDE_BOARD_HOME: home,
      CLAUDE_BOARD_SECRET_FILE: rSecretFile,
      CLAUDE_BOARD_PORT: String(port),
    };
    // Set, not deleted: the point of the check this feeds is that the variable the
    // daemon once honoured is inert now, wherever it survives -- a stale plist, a
    // developer's exported shell env.
    rEnv.CLAUDE_BOARD_RELOAD_ON_CHANGE = '1';

    child = spawn(process.execPath, [daemonCopy], { env: rEnv, stdio: ['ignore', 'pipe', 'pipe'] });
    let out = '';
    let err = '';
    child.stdout.on('data', c => { out += c.toString(); });
    child.stderr.on('data', c => { err += c.toString(); });

    const healthy = await waitForHealthy(port, 8000);
    if (!healthy) {
      throw new Error(`source-edit-check daemon never answered /api/health\nstdout:\n${out}\nstderr:\n${err}`);
    }

    return {
      child,
      srcFile: path.join(rWorkDir, 'src', 'store.mjs'),
      stderr: () => err,
      cleanup() {
        try { child.kill('SIGKILL'); } catch { /* already gone */ }
        rmSync(rWorkDir, { recursive: true, force: true });
      },
    };
  } catch (caught) {
    if (child) { try { child.kill('SIGKILL'); } catch { /* already gone */ } }
    rmSync(rWorkDir, { recursive: true, force: true });
    throw caught;
  }
}

/** Spawn a real `bin/daemon.mjs` with whatever extra environment the caller passes
 * (typically CLAUDE_BOARD_REF_ROOTS) and nothing else from this process.
 * Used to prove that src/resolve.mjs actually enforces a given roots value against a
 * real running daemon and a real HTTP request -- independent of HOW that value reaches
 * the daemon at runtime. On the degraded (no-launcher) path that delivery mechanism is
 * still the plist directly; with a launcher bundle in use it is bin/launcher.c's
 * compiled-in OVERRIDE_ENV instead (install.sh no longer writes these into the plist at
 * all -- see "the plist stops carrying what the launcher now bakes"), and THAT half of
 * the chain -- the launcher actually delivering the right value and nothing else -- is
 * proven separately, in full isolation, by test/check-launcher-env.mjs.
 *
 * Only three things are added on top of the caller's env, and each for a reason that is
 * not about the value under test: PATH (launchd/the launcher supplies one), the
 * store/secret testing seams (so this never touches the real ~/Library/Application
 * Support or the real secret), and a free port (the plist's port belongs to this suite's
 * health stub, which is already bound).
 *
 * Resolves once /api/health answers, with the secret the caller needs to speak to it. */
export async function spawnDaemonWithEnv(extraEnv) {
  const dWork = mkdtempSync(path.join(tmpdir(), 'claude-board-envcheck-'));
  let child;
  try {
    const home = path.join(dWork, 'home');
    mkdirSync(home, { recursive: true });
    const dSecretFile = path.join(dWork, 'secret');
    const secret = 'b'.repeat(64);
    writeFileSync(dSecretFile, secret, { mode: 0o600 });
    const port = await freePort();

    const dEnv = {
      ...extraEnv,
      PATH: process.env.PATH,
      CLAUDE_BOARD_HOME: home,
      CLAUDE_BOARD_SECRET_FILE: dSecretFile,
      CLAUDE_BOARD_PORT: String(port),
    };

    child = spawn(process.execPath, [path.join(repoRoot, 'bin', 'daemon.mjs')], {
      env: dEnv, stdio: ['ignore', 'pipe', 'pipe'],
    });
    let err = '';
    child.stderr.on('data', c => { err += c.toString(); });

    if (!await waitForHealthy(port, 8000)) {
      throw new Error(`env-check daemon never answered /api/health\nstderr:\n${err}`);
    }
    return {
      port,
      secret,
      // The daemon's own store, so a caller can assert what a refused post did NOT
      // write -- no board document, no page -- rather than only what came back over
      // HTTP.
      home,
      cleanup() {
        try { child.kill('SIGKILL'); } catch { /* already gone */ }
        rmSync(dWork, { recursive: true, force: true });
      },
    };
  } catch (caught) {
    if (child) { try { child.kill('SIGKILL'); } catch { /* already gone */ } }
    rmSync(dWork, { recursive: true, force: true });
    throw caught;
  }
}

// What this machine's OWN installation looks like before a single script runs, so the
// last check in main() can prove the suite left it alone. A seam that is merely
// DOCUMENTED is not a seam that holds: one env object below forgot
// CLAUDE_BOARD_APP_DIR, uninstall.sh fell back to $HOME/Applications, and running the
// check suite deleted the developer's own launcher bundle — taking their daemon
// (launchd: "Missing executable", exit 78) and the TCC grant pinned to that bundle's
// signature with it. Nothing in the suite failed; it reported all green. The guard is
// deliberately about the real paths rather than about any one env object, so the NEXT
// spawn that forgets a seam is caught by the same assertion, whichever seam it forgets.
export const REAL_PATHS = [
  path.join(process.env.HOME || '/nonexistent', 'Applications', 'claude-board.app'),
  path.join(process.env.HOME || '/nonexistent', 'Library', 'LaunchAgents', 'claude-board.plist'),
  path.join(process.env.HOME || '/nonexistent', '.config', 'claude-board', 'secret'),
  // Added with install.sh step 6, and immediately earned: the first run of the suite
  // after that step landed deleted this developer's real manual, because the
  // "nothing installed" uninstall below was spawned without CLAUDE_BOARD_SKILLS_DIR and
  // fell back to ~/.claude/skills. Exactly the APP_DIR incident of 2026-08-01, one seam
  // later. A new seam belongs on this list the moment it exists, not after it bites.
  path.join(process.env.HOME || '/nonexistent', '.claude', 'skills', 'claude-board', 'SKILL.md'),
];
export const realPathsBefore = REAL_PATHS.map(p => existsSync(p));


/** Env for a run expected to be refused, with every path install.sh could write under
 * one root of its own, and that root's path for the after-the-fact assertion. */
export function preflightRun(tag, extra) {
  const root = path.join(workDir, `preflight-${tag}`);
  return {
    root,
    env: {
      ...env,
      ...quietStubs(`preflight-${tag}`),
      CLAUDE_BOARD_LAUNCH_AGENTS_DIR: path.join(root, 'LaunchAgents'),
      CLAUDE_BOARD_LOG_DIR: path.join(root, 'Logs'),
      CLAUDE_BOARD_APP_DIR: path.join(root, 'Applications'),
      CLAUDE_BOARD_SKILLS_DIR: path.join(root, 'skills'),
      CLAUDE_BOARD_SECRET_FILE: path.join(root, 'config', 'claude-board', 'secret'),
      CLAUDE_BOARD_HOME: path.join(root, 'Store'),
      ...extra,
    },
  };
}

/** Runs `main` as one check file, then the two checks every install check ends on. */
export function runInstallCheck(label, main) {
  runMain(label, async () => {
    await main();
    await check('every launcher bundle this check built linked one compile of each Objective-C half', async () => {
      const cacheDir = env.STUB_CC_CACHE;
      const objects = existsSync(cacheDir) ? readdirSync(cacheDir).filter(f => f.endsWith('.o')) : [];
      assert.equal(objects.length, 2, `notify.m and menubar.m compiled once each, got ${objects.length}: install.sh's compile arguments or the cc seam changed`);
      const hits = readFileSync(path.join(cacheDir, 'hits'), 'utf8').trim().split('\n');
      assert.ok(hits.length >= 2, `a later bundle reuses both objects, got ${hits.length} reuses`);
    });

    // Last, so it sees the state every check above left behind. See REAL_PATHS.
    await check('the suite left this machine\'s own installation exactly as it found it', async () => {
      REAL_PATHS.forEach((p, i) => {
        assert.equal(existsSync(p), realPathsBefore[i],
          `${p} ${realPathsBefore[i] ? 'existed before this suite ran and must still exist' : 'did not exist before this suite ran and must not have been created'} -- a spawn of install.sh or uninstall.sh above is missing a testing-seam env var and reached the real machine`);
      });
    });
  }, {
    cleanup: () => {
      healthProc.kill();
      rmSync(workDir, { recursive: true, force: true });
      console.log(`# ${path.basename(process.argv[1], '.mjs')} ran ${Math.round((Date.now() - startedAt) / 1000)}s`);
    },
  });
}
