// Install check: plist injection, settings.json left alone, the checklist transcript,
// the plugin origin, and the shared transcript-styling block.

import assert from 'node:assert/strict';
import { mkdtempSync, rmSync, writeFileSync, readFileSync, existsSync, readdirSync, mkdirSync, chmodSync, statSync, cpSync, symlinkSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { spawnSync, spawn } from 'node:child_process';
import { check, freePort, repoRoot, waitForHealthy, writeStub } from './support.mjs';
import { runInstallCheck, installScript, uninstallScript, workDir, binDir, env, runInstall, fakeHomeUnderWorkDir, quietStubs } from './install-harness.mjs';

async function main() {
  // The cases below that run on the shared env reinstall over this, as they did over the
  // install the first install check makes, so each finds the bundle, secret and
  // registrations already in place.
  const baseline = runInstall();
  await check('a baseline install over this file\'s own temp root exits 0', async () => {
    assert.equal(baseline.status, 0, `stdout:\n${baseline.stdout}\nstderr:\n${baseline.stderr}`);
  });

  // --- plist XML injection --------------------------------
  //
  // `&`, `<` and `>` are all legal in a macOS path and all significant in XML. A clone
  // in ~/Documents/work & play produced a plist that plutil rejects outright while
  // install.sh still exited 0 and reported the service running.

  await check('a clone path containing XML metacharacters still produces a plist launchd can parse, and install exits 0', async () => {
    const oddDir = path.join(workDir, 'clone & <play>');
    mkdirSync(path.join(oddDir, 'bin'), { recursive: true });
    writeFileSync(path.join(oddDir, 'bin', 'daemon.mjs'), '// stub\n');
    writeFileSync(path.join(oddDir, 'bin', 'mcp.mjs'), '// stub\n');
    // install.sh now requires src/ to exist (it is staged into the bundle) -- a stub is
    // enough, since nothing here actually runs this clone's daemon.
    mkdirSync(path.join(oddDir, 'src'), { recursive: true });
    writeFileSync(path.join(oddDir, 'src', 'stub.mjs'), '// stub\n');
    // The real launcher source: this clone's path is the one with `&` and `<>` in it, so
    // it is also the case that proves c_escape holds up where xml_escape does -- the
    // same bytes have to survive into a C string literal and compile.
    writeFileSync(path.join(oddDir, 'bin', 'launcher.c'), readFileSync(path.join(repoRoot, 'bin', 'launcher.c'), 'utf8'));
    // All three halves of the binary, since launcher.c calls into both of these (ADR.md
    // entry 19, ADR 72). The icns is left out on purpose here too: this clone builds a
    // bundle without one.
    writeFileSync(path.join(oddDir, 'bin', 'notify.m'), readFileSync(path.join(repoRoot, 'bin', 'notify.m'), 'utf8'));
    writeFileSync(path.join(oddDir, 'bin', 'menubar.m'), readFileSync(path.join(repoRoot, 'bin', 'menubar.m'), 'utf8'));
    writeFileSync(path.join(oddDir, 'install.sh'), readFileSync(installScript, 'utf8'));

    const oddAgents = path.join(workDir, 'LaunchAgents-odd');
    const oddLogs = path.join(workDir, 'Logs-odd');
    // Isolated CLAUDE_BOARD_SECRET_FILE, same as the LaunchAgents/Logs isolation above.
    const r = spawnSync('bash', [path.join(oddDir, 'install.sh')], {
      env: {
        ...env,
        CLAUDE_BOARD_LAUNCH_AGENTS_DIR: oddAgents,
        CLAUDE_BOARD_LOG_DIR: oddLogs,
        CLAUDE_BOARD_SECRET_FILE: path.join(workDir, 'config-odd', 'claude-board', 'secret'),
        CLAUDE_BOARD_APP_DIR: path.join(workDir, 'Applications-odd'),
      },
      encoding: 'utf8',
    });
    assert.equal(r.status, 0, `install must succeed from a path containing & and <>\nstdout:\n${r.stdout}\nstderr:\n${r.stderr}`);

    const oddPlist = path.join(oddAgents, 'claude-board.plist');
    // (Ablation: splicing the paths in unescaped makes plutil report "Encountered
    // unknown ampersand-escape sequence at line ..." and both of these fail.)
    const lint = spawnSync('plutil', ['-lint', oddPlist], { encoding: 'utf8' });
    assert.equal(lint.status, 0, `plutil must accept the generated plist: ${lint.stdout}${lint.stderr}`);

    const asJson = spawnSync('plutil', ['-convert', 'json', '-o', '-', oddPlist], { encoding: 'utf8' });
    assert.equal(asJson.status, 0, asJson.stderr);
    const oddPlistJson = JSON.parse(asJson.stdout);
    // escaped on the way in, and back to the literal path on the way out -- not mangled
    assert.equal(oddPlistJson.WorkingDirectory, oddDir);

    // The daemon path is no longer in the plist at all -- it is compiled into the
    // launcher -- so the same "survived escaping intact" claim is made against the
    // binary's bytes. This is c_escape's assertion, and the ablation is the same shape:
    // splice the path into launcher_paths.h unescaped and a clone under a path with a
    // quote or backslash in it produces a header that will not compile.
    const oddAppPath = path.join(workDir, 'Applications-odd', 'claude-board.app');
    assert.ok(existsSync(oddAppPath),
      `the launcher must build from a path with XML metacharacters in it:\n${r.stdout}`);
    const oddLauncher = readFileSync(path.join(oddAppPath, 'Contents', 'MacOS', 'claude-board'));
    // CLAUDE_BOARD_DAEMON is the path INSIDE the bundle now (the odd clone's own
    // bin/daemon.mjs is staged there, never executed from the clone directly), so that is
    // where the odd bytes have to reach unmangled.
    assert.ok(oddLauncher.includes(Buffer.from(`${path.join(oddAppPath, 'Contents', 'Resources', 'bin', 'daemon.mjs')}\0`, 'utf8')),
      'the bundled daemon path must reach the launcher intact');
    // CLAUDE_BOARD_REPO_ROOT carries the odd CLONE path itself (see src/handoff.mjs
    // repoRoot()), so this is the other half of the same c_escape claim: the clone path,
    // odd bytes and all, still has to survive into the compiled binary.
    assert.ok(oddLauncher.includes(Buffer.from(`${oddDir}\0`, 'utf8')),
      'the odd clone path must reach the launcher intact via CLAUDE_BOARD_REPO_ROOT');
    // And the payload itself: the odd clone's own stub source, copied byte-identical.
    assert.equal(
      readFileSync(path.join(oddAppPath, 'Contents', 'Resources', 'src', 'stub.mjs'), 'utf8'),
      '// stub\n',
      'the payload must be staged into the bundle even from an odd clone path',
    );
  });

  await check('install fails loudly rather than exiting 0 when the generated plist does not lint', async () => {
    const failingPlutil = writeStub(binDir, 'plutil-fail.mjs', '#!/usr/bin/env node\nprocess.exit(1);\n');
    const r = spawnSync('bash', [installScript], {
      env: {
        ...env,
        CLAUDE_BOARD_PLUTIL_CMD: failingPlutil,
        CLAUDE_BOARD_LAUNCH_AGENTS_DIR: path.join(workDir, 'LaunchAgents-lintfail'),
        CLAUDE_BOARD_LOG_DIR: path.join(workDir, 'Logs-lintfail'),
      },
      encoding: 'utf8',
    });
    // (Ablation: without the lint gate this exits 0 and tells the user the service is
    // running, while launchd has nothing loadable to load.)
    assert.notEqual(r.status, 0, 'a plist plutil rejects must fail the install');
    assert.match(r.stderr, /not valid/);
  });

  // --- a source edit does not restart the daemon: the behaviour, not the plist key ---

  await check('editing a file under src/ does NOT make a running daemon exit, with or without the old reload env var', async () => {
    // The daemon used to watch src/ and bin/ and exit on a write there, and that is
    // what this section proved. It is gone: a save should never cost a restart, which
    // drops every SSE stream and every held-open wait mid-review, and an edit landing
    // half-written could take the daemon down for real and leave launchd throttling a
    // crash loop. Updates go through ./install.sh instead.
    //
    // The old opt-in variable is set here on purpose: a leftover
    // CLAUDE_BOARD_RELOAD_ON_CHANGE=1 in somebody's shell, or in a plist installed
    // before this change, must now do nothing at all rather than quietly resurrect the
    // behaviour. (Ablation: restoring watchForReload in bin/daemon.mjs fails this.)
    const d = await spawnSourceEditDaemon();
    try {
      // A harmless content edit to the TEMP COPY -- never the real src/store.mjs --
      // shaped like an editor's atomic save landing a line.
      writeFileSync(d.srcFile, '\n// touched by check-install.mjs source-edit check\n', { flag: 'a' });
      const exited = await waitForExit(d.child, 2500);
      assert.ok(!exited, `the daemon must stay up when src/ changes underneath it\nstderr:\n${d.stderr()}`);
      assert.doesNotMatch(d.stderr(), /exiting to reload/, 'and must not log a reload exit it no longer performs');
    } finally {
      d.cleanup();
    }
  });

  // --- ~/.claude/settings.json is not this repo's file --------------
  //
  // The half provable without a running Claude Code
  // session: install.sh reads and writes nothing under ~/.claude/settings.json.
  // uninstall.sh leaves the SessionStart hook snippet INSTALL.md
  // documents for that file untouched -- this repo did not install it, so
  // uninstall.sh has no more business deleting it than it does a command file it
  // never shipped (ADR.md entry 5).
  //
  // There is no env var seam pointing either script at a fake settings.json, and
  // there deliberately is not one added here either: a seam whose only purpose is
  // to let a test redirect a file the scripts never touch would invent exactly the
  // coupling this criterion forbids. So this proves it two ways instead: a
  // source-level check that the scripts' own text never references the path except
  // in a comment or an echoed message (nothing that could open it), and a real run
  // of both scripts with $HOME itself pointed at a temp directory holding a fake
  // settings.json, asserting the file survives byte-identical.

  await check('install.sh and uninstall.sh mention settings.json only in a comment or an echo, never in a file operation', async () => {
    // (Ablation: add `rm -f "$HOME/.claude/settings.json"` or `> "$HOME/.claude/settings.json"`
    // anywhere in either script and its line fails this -- it is neither a comment
    // nor an echo statement.)
    for (const [name, file] of [['install.sh', installScript], ['uninstall.sh', uninstallScript]]) {
      const lines = readFileSync(file, 'utf8').split('\n');
      const hits = lines.filter(l => l.includes('settings.json'));
      assert.ok(hits.length > 0, `${name} should still document why it stays out of settings.json`);
      for (const line of hits) {
        const trimmed = line.trim();
        assert.ok(
          trimmed.startsWith('#') || trimmed.startsWith('echo'),
          `${name}: every mention of settings.json must be a comment or an echoed message, found: ${line}`,
        );
      }
    }
  });

  await check('a SessionStart hook in ~/.claude/settings.json survives install.sh and uninstall.sh byte-identical', async () => {
    const fakeHome = fakeHomeUnderWorkDir('claude-board-fakehome-');
    try {
      const claudeDir = path.join(fakeHome, '.claude');
      mkdirSync(claudeDir, { recursive: true });
      const settingsPath = path.join(claudeDir, 'settings.json');
      // Shaped like a real settings.json carrying a hook this repo did not add and must
      // not disturb -- an unrelated command, a matcher, ordinary indentation.
      const settingsContent = JSON.stringify({
        hooks: {
          SessionStart: [
            { matcher: '', hooks: [{ type: 'command', command: 'some-other-tool --on-session-start' }] },
          ],
        },
      }, null, 2) + '\n';
      writeFileSync(settingsPath, settingsContent);
      const before = readFileSync(settingsPath);

      // Every OTHER seam is still redirected into fresh temp paths of its own, same as
      // every other isolated run in this suite -- only HOME itself is new here, and
      // only because it is the one thing settings.json's real path is resolved from.
      const hEnv = {
        ...env,
        HOME: fakeHome,
        CLAUDE_BOARD_LAUNCH_AGENTS_DIR: path.join(fakeHome, 'LaunchAgents'),
        CLAUDE_BOARD_LOG_DIR: path.join(fakeHome, 'Logs'),
        CLAUDE_BOARD_APP_DIR: path.join(fakeHome, 'Applications'),
        CLAUDE_BOARD_HOME: path.join(fakeHome, 'Store'),
        CLAUDE_BOARD_SECRET_FILE: path.join(fakeHome, 'config', 'claude-board', 'secret'),
        STUB_CLAUDE_LOG: path.join(fakeHome, 'claude-invocations.log'),
        STUB_CLAUDE_STATE: path.join(fakeHome, 'claude-registrations.json'),
        STUB_CODEX_LOG: path.join(fakeHome, 'codex-invocations.log'),
        STUB_CODEX_STATE: path.join(fakeHome, 'codex-registrations.json'),
        CLAUDE_BOARD_OPENCODE_CONFIG_DIR: path.join(fakeHome, 'opencode'),
        CLAUDE_BOARD_AGENTS_SKILLS_DIR: path.join(fakeHome, 'agents-skills'),
        STUB_LAUNCHCTL_LOG: path.join(fakeHome, 'launchctl-invocations.log'),
        STUB_LAUNCHCTL_STATE: path.join(fakeHome, 'launchctl-state.json'),
      };

      const installRun = spawnSync('bash', [installScript], { env: hEnv, encoding: 'utf8' });
      assert.equal(installRun.status, 0, `install must succeed\nstdout:\n${installRun.stdout}\nstderr:\n${installRun.stderr}`);

      const uninstallRun = spawnSync('bash', [uninstallScript], { env: hEnv, encoding: 'utf8' });
      assert.equal(uninstallRun.status, 0, `uninstall must succeed\nstdout:\n${uninstallRun.stdout}\nstderr:\n${uninstallRun.stderr}`);

      const after = readFileSync(settingsPath);
      // (Ablation: any rewrite of settings.json -- even one that happens to preserve
      // the hook, e.g. a parse-modify-reformat round trip -- changes these bytes and
      // fails this. Byte-identical is the point: "the hook survives" is not enough.)
      assert.ok(before.equals(after), 'the settings.json bytes must be identical after install.sh and uninstall.sh both ran');
    } finally {
      rmSync(fakeHome, { recursive: true, force: true });
    }
  });


  // --- the checklist transcript: line budget, capture-on-failure, --verbose -----------

  /** Runs install.sh twice against `lineCountEnv` and returns the second (already-current)
   * run's stdout line count. Shared by the default and non-default-store cases below. */
  function alreadyCurrentLineCount(lineCountEnv) {
    const first = spawnSync('bash', [installScript], { env: lineCountEnv, encoding: 'utf8' });
    assert.equal(first.status, 0, `first run must succeed:\nstdout:\n${first.stdout}\nstderr:\n${first.stderr}`);

    // The second run is an already-current bundle: nothing about it is new, and the
    // transcript is at its shortest for whatever config this run carries.
    const second = spawnSync('bash', [installScript], { env: lineCountEnv, encoding: 'utf8' });
    assert.equal(second.status, 0, `second run must succeed:\nstdout:\n${second.stdout}\nstderr:\n${second.stderr}`);
    assert.match(second.stdout, /already current/, 'setup sanity: the second run must find the bundle already current');
    return second.stdout.replace(/\n$/, '').split('\n').length;
  }

  await check('a re-install with an already-current launcher bundle and the default config prints no more than 13 stdout lines', async () => {
    // No CLAUDE_BOARD_HOME or CLAUDE_BOARD_REF_ROOTS: the true out-of-the-box case the
    // render depicts, where every carried-forward value is still the built-in default and
    // earns no header line -- the roomiest case, and the tightest bound.
    const root = path.join(workDir, 'linecount-default-run');
    const lineCountEnv = {
      ...env,
      ...quietStubs('linecount-default'),
      CLAUDE_BOARD_LAUNCH_AGENTS_DIR: path.join(root, 'LaunchAgents'),
      CLAUDE_BOARD_LOG_DIR: path.join(root, 'Logs'),
      CLAUDE_BOARD_APP_DIR: path.join(root, 'Applications'),
      CLAUDE_BOARD_SKILLS_DIR: path.join(root, 'skills'),
      CLAUDE_BOARD_SECRET_FILE: path.join(root, 'config', 'claude-board', 'secret'),
    };
    delete lineCountEnv.CLAUDE_BOARD_HOME;
    delete lineCountEnv.CLAUDE_BOARD_REF_ROOTS;

    const lineCount = alreadyCurrentLineCount(lineCountEnv);
    assert.ok(lineCount <= 13, `expected at most 13 stdout lines on the default config, got ${lineCount}`);
  });

  await check('a re-install with an already-current launcher bundle and a non-default store prints no more than 14 stdout lines', async () => {
    // The headline claim of the whole task, and the case that actually stresses the
    // budget rather than documenting a gap in it: a machine that ever set
    // CLAUDE_BOARD_HOME carries a board_home record forever, so its store line prints on
    // every later reinstall, and this is still "a successful re-install on a machine
    // whose launcher bundle is already current". A widen on top of a custom store would
    // be 15 and is a known, deliberate exception (ADR.md entry 36 makes the widen line
    // non-negotiable) -- out of scope for this bound.
    const root = path.join(workDir, 'linecount-store-run');
    const lineCountEnv = {
      ...env,
      ...quietStubs('linecount-store'),
      CLAUDE_BOARD_LAUNCH_AGENTS_DIR: path.join(root, 'LaunchAgents'),
      CLAUDE_BOARD_LOG_DIR: path.join(root, 'Logs'),
      CLAUDE_BOARD_APP_DIR: path.join(root, 'Applications'),
      CLAUDE_BOARD_SKILLS_DIR: path.join(root, 'skills'),
      CLAUDE_BOARD_SECRET_FILE: path.join(root, 'config', 'claude-board', 'secret'),
      CLAUDE_BOARD_HOME: path.join(root, 'Store'),
    };
    delete lineCountEnv.CLAUDE_BOARD_REF_ROOTS;

    const lineCount = alreadyCurrentLineCount(lineCountEnv);
    assert.ok(lineCount <= 14, `expected at most 14 stdout lines with a non-default store, got ${lineCount}`);
  });

  await check('a failing MCP registration prints its captured output, attributed to the mcp step', async () => {
    // A stub standing in for `claude` that fails `mcp add` after printing to both of its
    // own streams -- cbs_run_captured merges them, so both must surface, and only on
    // install.sh's stderr, indented beneath the step that ran the command.
    const root = path.join(workDir, 'mcp-fail-run');
    const failingClaudeStub = writeStub(path.join(root, 'bin'), 'failing-claude.mjs', [
      '#!/usr/bin/env node',
      'const args = process.argv.slice(2);',
      "if (args[0] === 'mcp' && args[1] === 'remove') process.exit(1);",
      "if (args[0] === 'mcp' && args[1] === 'add') {",
      "  process.stdout.write('CAPTURE-MARKER-STDOUT-LINE\\n');",
      "  process.stderr.write('CAPTURE-MARKER-STDERR-LINE\\n');",
      '  process.exit(1);',
      '}',
      'process.exit(1);',
      '',
    ].join('\n'));

    const mcpFailEnv = {
      ...env,
      ...quietStubs('mcp-fail'),
      CLAUDE_BOARD_MCP_CMD: failingClaudeStub,
      CLAUDE_BOARD_LAUNCH_AGENTS_DIR: path.join(root, 'LaunchAgents'),
      CLAUDE_BOARD_LOG_DIR: path.join(root, 'Logs'),
      CLAUDE_BOARD_APP_DIR: path.join(root, 'Applications'),
      CLAUDE_BOARD_SKILLS_DIR: path.join(root, 'skills'),
      CLAUDE_BOARD_SECRET_FILE: path.join(root, 'config', 'claude-board', 'secret'),
    };
    const r = spawnSync('bash', [installScript], { env: mcpFailEnv, encoding: 'utf8' });
    assert.notEqual(r.status, 0, 'a failing MCP registration must fail the install');
    assert.match(r.stderr, /mcp add' failed/, 'the mcp step must be named as the one that failed');
    assert.match(r.stderr, /CAPTURE-MARKER-STDOUT-LINE/, "the failed command's own stdout must be captured and shown");
    assert.match(r.stderr, /CAPTURE-MARKER-STDERR-LINE/, 'and its stderr too -- cbs_run_captured merges both');
    assert.doesNotMatch(r.stdout, /CAPTURE-MARKER/, 'captured output must never reach stdout');
  });

  // --- plugin origin -------------------------------------------------------------
  // install.sh relocates a run that starts under the plugin cache root to a stable
  // checkout and re-execs from it (its "plugin origin" block says why: the cache is
  // versioned and swept on update, so nothing durable may name it). Staged under a fake
  // cache root via the CLAUDE_BOARD_PLUGIN_CACHE_ROOT seam -- the real root is under
  // $HOME/.claude, which this suite never touches.

  /** The exact entry set the relocation copies, staged at `dest`. One staged file is
   * made read-only on purpose: the relocation's `chmod -R u+w` exists for a hostile
   * source tree, and a stage with no read-only file would never exercise it. */
  function stagePluginTree(dest) {
    mkdirSync(dest, { recursive: true });
    for (const entry of ['install.sh', 'uninstall.sh', 'package.json', 'LICENSE', 'bin', 'src', 'skills']) {
      cpSync(path.join(repoRoot, entry), path.join(dest, entry), { recursive: true });
    }
    chmodSync(path.join(dest, 'skills', 'claude-board', 'SKILL.md'), 0o444);
  }

  /** Per-check roots for a run that must not share the suite-wide dirs. */
  function pluginEnv(root, tag, extra) {
    return {
      ...env,
      ...quietStubs(tag),
      CLAUDE_BOARD_LAUNCH_AGENTS_DIR: path.join(root, 'LaunchAgents'),
      CLAUDE_BOARD_LOG_DIR: path.join(root, 'Logs'),
      CLAUDE_BOARD_APP_DIR: path.join(root, 'Applications'),
      CLAUDE_BOARD_SKILLS_DIR: path.join(root, 'skills-dest'),
      CLAUDE_BOARD_SECRET_FILE: path.join(root, 'config', 'claude-board', 'secret'),
      ...extra,
    };
  }
  // Every spawn below gets a timeout: two of these checks exist to prove "refuses
  // instead of looping", and without a timeout a regression there hangs the suite
  // forever instead of failing it.
  const PLUGIN_SPAWN_OPTS = { encoding: 'utf8', timeout: 120_000 };

  await check('a plugin-origin run relocates to the checkout, twice, and nothing durable names the cache', async () => {
    const root = path.join(workDir, 'plugin-origin');
    const cacheRoot = path.join(root, 'plugins');
    const cacheCopy = path.join(cacheRoot, 'cache', 'claude-board', 'claude-board', 'deadbeef1234');
    const checkout = path.join(root, 'checkout');
    stagePluginTree(cacheCopy);
    const stubs = quietStubs('plugin-origin');
    // Trailing slash on the seam on purpose: the block normalises it, and without the
    // trim the tmp dir lands inside the old checkout and both are deleted (audit
    // 2026-08-12, reproduced).
    const runEnv = pluginEnv(root, 'plugin-origin', {
      ...stubs,
      CLAUDE_BOARD_PLUGIN_CACHE_ROOT: cacheRoot,
      CLAUDE_BOARD_CHECKOUT_DIR: `${checkout}/`,
      // The loop guard is argv-only: an exported variable must not pre-arm it and
      // refuse this perfectly legitimate first relocation (a `:-` default would).
      INSTALL_RELOCATED: '1',
    });
    const r = spawnSync('bash', [path.join(cacheCopy, 'install.sh')], { env: runEnv, ...PLUGIN_SPAWN_OPTS });
    assert.equal(r.signal, null, 'the run must finish on its own, not on the timeout');
    assert.equal(r.status, 0, `stdout:\n${r.stdout}\nstderr:\n${r.stderr}`);
    assert.match(r.stdout, /relocating/, 'the relocation must be announced, not silent');
    // The checkout is complete, marked, and owner-only -- not merely present.
    for (const f of ['install.sh', 'uninstall.sh', 'bin/daemon.mjs', 'bin/mcp.mjs', 'src/server.mjs', '.claude-board-checkout']) {
      assert.ok(existsSync(path.join(checkout, f)), `the checkout must carry ${f}`);
    }
    assert.equal(statSync(checkout).mode & 0o077, 0, 'the checkout must be owner-only');
    assert.ok(statSync(path.join(checkout, 'skills', 'claude-board', 'SKILL.md')).mode & 0o200,
      'the read-only staged file must have been made writable (chmod -R u+w)');
    assert.equal(readFileSync(path.join(root, 'config', 'claude-board', 'checkout'), 'utf8'), checkout,
      'the record beside the secret must name the real checkout');
    // Nothing durable names the cache: not the plist, not the MCP registration.
    const plistDir = path.join(root, 'LaunchAgents');
    const plists = readdirSync(plistDir).map(f => readFileSync(path.join(plistDir, f), 'utf8')).join('\n');
    assert.ok(!plists.includes(cacheCopy), 'the plist must not point into the plugin cache');
    const claudeLog = readFileSync(stubs.STUB_CLAUDE_LOG, 'utf8');
    assert.ok(!claudeLog.includes(cacheCopy), 'the MCP registration must not point into the plugin cache');
    assert.ok(claudeLog.includes(path.join(checkout, 'bin', 'mcp.mjs')),
      'the MCP registration must name the checkout shim');
    assert.ok(existsSync(path.join(root, 'skills-dest', 'claude-board', 'SKILL.md')),
      'the manual must land at its personal-skill home, plugin origin or not');
    // Second run: the headline idempotency claim holds on this path too, the swap
    // replaces the marked checkout it made, and the staging leaves no litter behind.
    const second = spawnSync('bash', [path.join(cacheCopy, 'install.sh')], { env: runEnv, ...PLUGIN_SPAWN_OPTS });
    assert.equal(second.status, 0, `second run:\nstdout:\n${second.stdout}\nstderr:\n${second.stderr}`);
    assert.ok(existsSync(path.join(checkout, 'bin', 'daemon.mjs')), 'the checkout must survive a repeat install');
    const litter = readdirSync(root).filter(n => n.startsWith('checkout.tmp.') || n.startsWith('checkout.old.'));
    assert.deepEqual(litter, [], 'a completed swap must leave no tmp or old dirs beside the checkout');
  });

  await check('the relocation refuses rather than deletes: a looping checkout, and a dir that is not ours', async () => {
    const root = path.join(workDir, 'plugin-loop');
    const cacheRoot = path.join(root, 'plugins');
    const cacheCopy = path.join(cacheRoot, 'cache', 'claude-board', 'claude-board', 'deadbeef5678');
    stagePluginTree(cacheCopy);
    // A checkout under the cache root: refused BEFORE anything is copied or deleted --
    // the reactive form of this guard cost a full destructive relocation first (audit
    // 2026-08-12, reproduced).
    const nested = path.join(cacheRoot, 'cache', 'nested-checkout');
    const r = spawnSync('bash', [path.join(cacheCopy, 'install.sh')], {
      env: pluginEnv(root, 'plugin-loop', {
        CLAUDE_BOARD_PLUGIN_CACHE_ROOT: cacheRoot,
        CLAUDE_BOARD_CHECKOUT_DIR: nested,
      }),
      ...PLUGIN_SPAWN_OPTS,
    });
    assert.equal(r.signal, null, 'the refusal must not be the timeout');
    assert.notEqual(r.status, 0, 'a checkout inside the cache root must fail the install, not loop');
    assert.match(r.stderr, /CLAUDE_BOARD_CHECKOUT_DIR/, 'and the refusal must name the override that fixes it');
    assert.ok(!existsSync(nested), 'and must refuse before staging anything at the looping path');
    // A directory at the checkout path with no marker file is not ours: refused, kept.
    const foreign = path.join(root, 'foreign-checkout');
    mkdirSync(foreign, { recursive: true });
    writeFileSync(path.join(foreign, 'precious.txt'), 'not a checkout');
    const r2 = spawnSync('bash', [path.join(cacheCopy, 'install.sh')], {
      env: pluginEnv(root, 'plugin-foreign', {
        CLAUDE_BOARD_PLUGIN_CACHE_ROOT: cacheRoot,
        CLAUDE_BOARD_CHECKOUT_DIR: foreign,
      }),
      ...PLUGIN_SPAWN_OPTS,
    });
    assert.notEqual(r2.status, 0, 'a marker-less directory at the checkout path must refuse the install');
    assert.ok(existsSync(path.join(foreign, 'precious.txt')), 'and must leave the directory exactly as it was');
  });

  await check('a clone install takes back a marked checkout, and only a marked one', async () => {
    const root = path.join(workDir, 'plugin-takeover');
    const checkout = path.join(root, 'stale-checkout');
    mkdirSync(checkout, { recursive: true });
    writeFileSync(path.join(checkout, '.claude-board-checkout'), '');
    writeFileSync(path.join(checkout, 'leftover.mjs'), '// stale plugin code');
    const runEnv = pluginEnv(root, 'plugin-takeover', { CLAUDE_BOARD_CHECKOUT_DIR: checkout });
    // Clone origin: run from the repo itself, cache-root seam untouched.
    const r = spawnSync('bash', [installScript], { env: runEnv, ...PLUGIN_SPAWN_OPTS });
    assert.equal(r.status, 0, `stdout:\n${r.stdout}\nstderr:\n${r.stderr}`);
    assert.match(r.stdout, /superseded/, 'the takeover must be announced');
    assert.ok(!existsSync(checkout), 'a clone install must take the stale checkout back');
    // The same path without the marker survives the same run untouched, silently.
    mkdirSync(checkout, { recursive: true });
    writeFileSync(path.join(checkout, 'precious.txt'), 'a real clone parked here');
    const r2 = spawnSync('bash', [installScript], { env: runEnv, ...PLUGIN_SPAWN_OPTS });
    assert.equal(r2.status, 0);
    assert.ok(existsSync(path.join(checkout, 'precious.txt')), 'a marker-less directory is never ours to delete');
  });

  await check('uninstall removes a marked checkout via its record, and refuses a marker-less one', async () => {
    const root = path.join(workDir, 'plugin-uninstall');
    const cacheRoot = path.join(root, 'plugins');
    const cacheCopy = path.join(cacheRoot, 'cache', 'claude-board', 'claude-board', 'deadbeefabcd');
    const checkout = path.join(root, 'checkout');
    stagePluginTree(cacheCopy);
    const runEnv = pluginEnv(root, 'plugin-uninstall', {
      CLAUDE_BOARD_PLUGIN_CACHE_ROOT: cacheRoot,
      CLAUDE_BOARD_CHECKOUT_DIR: checkout,
    });
    const installed = spawnSync('bash', [path.join(cacheCopy, 'install.sh')], { env: runEnv, ...PLUGIN_SPAWN_OPTS });
    assert.equal(installed.status, 0, `setup sanity:\n${installed.stdout}\n${installed.stderr}`);
    // The record, not the seam, is what a real uninstall has: drop the seam here.
    const { CLAUDE_BOARD_CHECKOUT_DIR: _dropped, ...uninstallEnv } = runEnv;
    const r = spawnSync('bash', [path.join(checkout, 'uninstall.sh')], { env: uninstallEnv, ...PLUGIN_SPAWN_OPTS });
    assert.equal(r.status, 0, `stdout:\n${r.stdout}\nstderr:\n${r.stderr}`);
    assert.ok(!existsSync(checkout), 'uninstall must remove the checkout the record names');
    assert.ok(!existsSync(path.join(root, 'config', 'claude-board', 'checkout')), 'and the record with it');
    // A marker-less dir at the checkout path is warned about and kept.
    mkdirSync(checkout, { recursive: true });
    writeFileSync(path.join(checkout, 'precious.txt'), 'not ours');
    const r2 = spawnSync('bash', [uninstallScript], {
      env: { ...uninstallEnv, CLAUDE_BOARD_CHECKOUT_DIR: checkout }, ...PLUGIN_SPAWN_OPTS,
    });
    assert.equal(r2.status, 0);
    assert.ok(existsSync(path.join(checkout, 'precious.txt')), 'a marker-less directory survives uninstall');
    assert.match(r2.stderr, /not removed/, 'and the refusal is said out loud, not silent');
  });

  await check('the plugin manifests name what exists, and bundle no MCP server and no second manual', async () => {
    // install.sh is the single registrar: the plugin delivers the tree and
    // /claude-board:install, nothing else. A plugin MCP server would rename the ask
    // tool (mcp__plugin_* prefix); a plugin copy of the manual would double-register it.
    const plugin = JSON.parse(readFileSync(path.join(repoRoot, '.claude-plugin', 'plugin.json'), 'utf8'));
    assert.equal(plugin.name, 'claude-board');
    assert.deepEqual(plugin.skills, ['./plugin-skills'], 'skills override must hide skills/ (the manual) from plugin discovery');
    assert.ok(!('mcpServers' in plugin), 'no inline plugin MCP server');
    assert.ok(!existsSync(path.join(repoRoot, '.mcp.json')), 'no .mcp.json at the plugin root');
    const skill = readFileSync(path.join(repoRoot, 'plugin-skills', 'install', 'SKILL.md'), 'utf8');
    assert.match(skill, /^name: install$/m, 'frontmatter name pins the invocation (cache dir names are version strings)');
    assert.match(skill, /^disable-model-invocation: true$/m);
    const marketplace = JSON.parse(readFileSync(path.join(repoRoot, '.claude-plugin', 'marketplace.json'), 'utf8'));
    assert.equal(marketplace.name, 'claude-board');
    assert.equal(marketplace.plugins.length, 1);
    assert.equal(marketplace.plugins[0].name, 'claude-board');
    assert.equal(marketplace.plugins[0].source, './');
  });

  await check('--verbose restores the full config header and the standing prose in full, even on a repeat run', async () => {
    const root = path.join(workDir, 'verbose-run');
    const verboseEnv = {
      ...env,
      ...quietStubs('verbose'),
      CLAUDE_BOARD_LAUNCH_AGENTS_DIR: path.join(root, 'LaunchAgents'),
      CLAUDE_BOARD_LOG_DIR: path.join(root, 'Logs'),
      CLAUDE_BOARD_APP_DIR: path.join(root, 'Applications'),
      CLAUDE_BOARD_SKILLS_DIR: path.join(root, 'skills'),
      CLAUDE_BOARD_SECRET_FILE: path.join(root, 'config', 'claude-board', 'secret'),
    };
    // First run builds the bundle (LAUNCHER_IS_NEW=1); the second is the ordinary
    // reinstall that would otherwise collapse the standing prose to the pointer line.
    const first = spawnSync('bash', [installScript], { env: verboseEnv, encoding: 'utf8' });
    assert.equal(first.status, 0, `stdout:\n${first.stdout}\nstderr:\n${first.stderr}`);

    const second = spawnSync('bash', [installScript, '--verbose'], { env: verboseEnv, encoding: 'utf8' });
    assert.equal(second.status, 0, `stdout:\n${second.stdout}\nstderr:\n${second.stderr}`);
    assert.match(second.stdout, /already current/, 'setup sanity: the second run must find the bundle already current');
    assert.match(second.stdout, /repo:/, '--verbose must restore the full config header');
    assert.match(
      second.stdout, /Privacy & Security -> Files and Folders/,
      '--verbose must restore the standing prose in full, even though this bundle is not new',
    );
    assert.doesNotMatch(
      second.stdout, /macOS file access and notifications: README/,
      'and must not also print the collapsed pointer line on top of the full prose',
    );
  });

  await check('stripping ANSI from a real, coloured install.sh run reproduces the same install\'s plain run, line for line', async () => {
    // The transcript-styling block's own suite below proves this against a synthetic
    // driver script that calls the fence's functions directly -- useful for pinning the
    // mechanism, but "the same install" is the actual claim, and this is the one check
    // that runs bash install.sh itself, twice, against the same throwaway root.
    const root = path.join(workDir, 'colour-equivalence-run');
    // The "and on stderr too" setup sanity below needs the reinstall to write SOMETHING
    // to stderr, and the only thing a healthy reinstall writes there is install.sh's
    // version-managed-node warn (:568-588, fires whenever `command -v node` matches a
    // pattern like */.nvm/*). That is true on a machine whose own node happens to be
    // nvm-managed, and false on CI's hosted toolcache node -- so make it true on every
    // machine instead of relying on the one running this check: put a node under a fake
    // .nvm path first on PATH. Either warn branch (a stable node substituted, or the
    // version-managed one kept) writes to stderr, so this doesn't need to control which
    // one fires, only that `command -v node` resolves under the fake path.
    const fakeNvmDir = path.join(workDir, 'fake-nvm', '.nvm', 'versions', 'node', 'v1', 'bin');
    mkdirSync(fakeNvmDir, { recursive: true });
    symlinkSync(process.execPath, path.join(fakeNvmDir, 'node'));
    const colourEnv = {
      ...env,
      ...quietStubs('colour-equivalence'),
      PATH: `${fakeNvmDir}:${env.PATH}`,
      // Never inherit a developer's own CLAUDE_BOARD_NODE (nvm users are told to export
      // it, install.sh:578/SECURITY.md): set, it skips version-managed detection
      // entirely (install.sh:565's NODE_BIN starts non-empty), so no warn fires and the
      // stderr setup-sanity assertion below fails for a reason unrelated to the check.
      // Same guard as the sibling node-detection checks above.
      CLAUDE_BOARD_NODE: '',
      CLAUDE_BOARD_LAUNCH_AGENTS_DIR: path.join(root, 'LaunchAgents'),
      CLAUDE_BOARD_LOG_DIR: path.join(root, 'Logs'),
      CLAUDE_BOARD_APP_DIR: path.join(root, 'Applications'),
      CLAUDE_BOARD_SKILLS_DIR: path.join(root, 'skills'),
      CLAUDE_BOARD_SECRET_FILE: path.join(root, 'config', 'claude-board', 'secret'),
    };
    // First run builds the bundle; the second (compared below) is the ordinary,
    // already-current reinstall -- warned node line included, so both streams carry
    // something to compare.
    const first = spawnSync('bash', [installScript], { env: colourEnv, encoding: 'utf8' });
    assert.equal(first.status, 0, `stdout:\n${first.stdout}\nstderr:\n${first.stderr}`);

    const plain = spawnSync('bash', [installScript], { env: colourEnv, encoding: 'utf8' });
    assert.equal(plain.status, 0, `stdout:\n${plain.stdout}\nstderr:\n${plain.stderr}`);
    const coloured = spawnSync('bash', [installScript], {
      env: { ...colourEnv, CLAUDE_BOARD_COLOR: '1' }, encoding: 'utf8',
    });
    assert.equal(coloured.status, 0, `stdout:\n${coloured.stdout}\nstderr:\n${coloured.stderr}`);

    const ansi = /\x1b\[[0-9;]*m/g;
    const strip = s => s.replace(ansi, '');
    // install.sh's one genuinely time-dependent transcript token: the degraded install's
    // health step's measured wait ("${HEALTH_ELAPSED_SECONDS}s"). This check
    // runs three SEPARATE real installs, each polling /api/health afresh, so a run
    // whose wait straddles a second boundary prints a different digit than one that
    // doesn't -- a flake unrelated to anything a line-for-line comparison exists to
    // catch. Scoped to right after "responding" so nothing else on the transcript is
    // ever touched, and the match stops short of the trailing ANSI reset, so the
    // colour wrapped around the token survives normalization intact -- load-bearing
    // for the setup-sanity assertions just below, which still need a real difference
    // to prove colour was carried.
    const normalizeTiming = s => s.replace(/(responding[^\n]*?\s+(?:\x1b\[\d+m)?)\d+s/g, '$1Ns');
    // Setup sanity first: if the coloured run carried no escapes at all, the equality
    // checks below would be proving nothing.
    assert.notEqual(normalizeTiming(coloured.stdout), normalizeTiming(plain.stdout), 'setup sanity: the coloured run must actually carry colour on stdout');
    assert.notEqual(normalizeTiming(coloured.stderr), normalizeTiming(plain.stderr), 'setup sanity: and on stderr too');
    assert.equal(normalizeTiming(strip(coloured.stdout)), normalizeTiming(plain.stdout), 'stripping ANSI from the coloured run\'s stdout must reproduce the plain run\'s, line for line');
    assert.equal(normalizeTiming(strip(coloured.stderr)), normalizeTiming(plain.stderr), 'and the same for stderr');
    assert.match(plain.stdout, /✓ {2}health {5}responding, ~\/Documents ok\n/, 'a passing ~/Documents read carries no measured wait, so its line reads the same run to run');
  });

  // --- the shared transcript-styling block (colour, step lines, header/banner/footer) ---
  //
  // install.sh and uninstall.sh each carry a byte-identical copy of this block (neither
  // sources the other, same reason and same convention as is_throwaway_bundle_path
  // above), so drift is the first thing to check for. The rest exercises the block's
  // colour mechanism directly -- a tiny driver script that extracts the block's own text
  // and calls its functions, in the same style as the is_throwaway_bundle_path checks
  // above, rather than a full install.sh run: nothing here needs a launcher, a plist or
  // a health gate, only the print vocabulary itself.

  /** Extracts the fence's contents from install.sh. Asserted non-null everywhere it is
   * used, so a regex miss fails loudly instead of quietly running an empty driver. */
  function extractCbsBlock() {
    const block = readFileSync(installScript, 'utf8').match(
      /# --- BEGIN transcript styling.*?\n([\s\S]*?)\n# --- END transcript styling ---/,
    )?.[1];
    assert.ok(block, 'setup sanity: the transcript-styling block text must be extractable from install.sh');
    return block;
  }

  // One call per documented function, covering every one of the seven palette
  // variables (CBS_STEP, CBS_BOLD, CBS_DIM, CBS_OK, CBS_WARN, CBS_ERR, CBS_RESET) at
  // least once, so a colour check against this probe's output is a claim about the
  // whole block, not one function some of them.
  const CBS_PROBE = [
    'cbs_header "claude-board" "7391"',
    'cbs_step_ok "secret" "already present"',
    'cbs_step_ok "launcher" "built and signed" "~/Applications/claude-board.app"',
    'cbs_step_warn "launcher" "no C compiler, installing without the bundle"',
    'cbs_detail "a reference into ~/Documents will fail with EPERM"',
    'cbs_step_fail "health" "never answered http://127.0.0.1:7391/api/health"',
    'cbs_detail "logs: ~/Library/Logs/claude-board/daemon.err.log"',
    'cbs_success "claude-board installed and running"',
    'cbs_footer_entry "verify" "curl -s http://127.0.0.1:7391/api/health"',
    'cbs_footer_entry "logs" "~/Library/Logs/claude-board/daemon.{out,err}.log"',
  ].join('\n');

  /** Runs CBS_PROBE against the real, extracted block text under `extraEnv`. Never
   * passes CLAUDE_BOARD_VERBOSE or a PATH -- every function CBS_PROBE calls is a bash
   * builtin (printf, case, test), so nothing here needs an external command resolved. */
  function runCbsProbe(extraEnv) {
    const driver = `set -euo pipefail\n${extractCbsBlock()}\n${CBS_PROBE}\n`;
    const r = spawnSync('bash', ['-c', driver], {
      encoding: 'utf8', env: { HOME: '/Users/somebody', ...extraEnv },
    });
    assert.equal(r.status, 0, `the probe script must exit 0\nstdout:\n${r.stdout}\nstderr:\n${r.stderr}`);
    return r;
  }

  const CBS_ANSI = /\x1b\[[0-9;]*m/g;

  await check('transcript styling: the shared block is byte-identical in install.sh and uninstall.sh', async () => {
    const fn = src => src.match(
      /# --- BEGIN transcript styling.*?\n([\s\S]*?)\n# --- END transcript styling ---/,
    )?.[1];
    const installBlock = fn(readFileSync(installScript, 'utf8'));
    const uninstallBlock = fn(readFileSync(uninstallScript, 'utf8'));
    // Asserted to have MATCHED before being compared -- see the identical reasoning on
    // is_throwaway_bundle_path above: a regex miss on both sides would otherwise pass
    // an equality check vacuously.
    assert.ok(installBlock, 'install.sh must carry the transcript-styling block where this can read it');
    assert.ok(uninstallBlock, 'uninstall.sh must carry the transcript-styling block where this can read it');
    assert.equal(uninstallBlock, installBlock, 'the transcript-styling block has drifted between the two scripts');
  });

  await check('transcript styling: colour is present when CLAUDE_BOARD_COLOR forces it on over a piped stdout', async () => {
    // spawnSync's stdio is always a pipe, so [ -t 1 ] is false here exactly as it is in
    // every other check in this file -- this is the whole point of the forcing
    // variable: without it, the coloured path would be unreachable from this suite.
    const forced1 = runCbsProbe({ CLAUDE_BOARD_COLOR: '1' });
    assert.match(forced1.stdout, CBS_ANSI, 'CLAUDE_BOARD_COLOR=1 must put ANSI escapes on stdout despite piped stdio');
    assert.match(forced1.stderr, CBS_ANSI, 'and on stderr, where the warned/failed lines land');
    const forcedAlways = runCbsProbe({ CLAUDE_BOARD_COLOR: 'always' });
    assert.match(forcedAlways.stdout, CBS_ANSI, 'CLAUDE_BOARD_COLOR=always must do the same');
  });

  await check('transcript styling: colour is absent on a plain piped run, under NO_COLOR, and under TERM=dumb', async () => {
    const piped = runCbsProbe({});
    assert.doesNotMatch(piped.stdout, CBS_ANSI, 'a plain piped run must carry no ANSI escapes on stdout');
    assert.doesNotMatch(piped.stderr, CBS_ANSI, 'or on stderr');

    // NO_COLOR set to the EMPTY string, deliberately: it is the variable being set that
    // turns colour off, not any particular value it holds.
    const noColor = runCbsProbe({ NO_COLOR: '' });
    assert.doesNotMatch(noColor.stdout, CBS_ANSI, 'NO_COLOR (even empty) must turn colour off');

    const dumb = runCbsProbe({ TERM: 'dumb' });
    assert.doesNotMatch(dumb.stdout, CBS_ANSI, 'TERM=dumb must turn colour off');
  });

  await check('transcript styling: cbs_spinner_stop erases its line with plain spaces, never an ANSI escape', async () => {
    // The spinner itself only ever starts when stdout is a real terminal ([ -t 1 ]),
    // which spawnSync's piped stdio never is -- so cbs_spinner_start can never be
    // proven to actually draw a spinner from this suite. What CAN be proven here,
    // deterministically and without a pty, is the half that used to leak an escape
    // regardless of colour: cbs_spinner_stop's own erase. CBS_SPINNER_PID is forced to
    // a real, already-reaped child's pid, so the `[ -n "$CBS_SPINNER_PID" ]` guard is
    // entered exactly as it would be after a real spinner run -- kill/wait on an
    // already-reaped pid are harmless no-ops (the function's own `|| true` covers
    // both) -- reaching the erase printf without needing a terminal at all.
    const runErase = extraEnv => {
      const driver = `set -euo pipefail\n${extractCbsBlock()}\n`
        + 'sleep 0 &\nCBS_SPINNER_PID=$!\nwait "$CBS_SPINNER_PID" 2>/dev/null || true\n'
        + 'cbs_spinner_stop\nprintf "END"\n';
      const r = spawnSync('bash', ['-c', driver], {
        encoding: 'utf8', env: { HOME: '/Users/somebody', ...extraEnv },
      });
      assert.equal(r.status, 0, `stdout:\n${r.stdout}\nstderr:\n${r.stderr}`);
      return r;
    };

    // Every env combination the erase should be indifferent to, TERM=dumb and NO_COLOR
    // included -- the fix moved the erase off ANSI entirely rather than special-casing
    // colour-off, so it must stay escape-free even when colour is forced ON.
    for (const extraEnv of [{}, { NO_COLOR: '1' }, { TERM: 'dumb' }, { CLAUDE_BOARD_COLOR: '1' }]) {
      const r = runErase(extraEnv);
      assert.doesNotMatch(
        r.stdout, /\x1b/,
        `cbs_spinner_stop must never write an ANSI escape byte (env: ${JSON.stringify(extraEnv)})`,
      );
      assert.match(
        r.stdout, /^\r {20}\rEND$/,
        `the erase must be a bare \\r, CBS_SPINNER_LINE_WIDTH plain spaces, then a second bare \\r (env: ${JSON.stringify(extraEnv)})`,
      );
    }
  });

  await check('transcript styling: the spinner is skipped outright under TERM=dumb, which cannot reposition a cursor', async () => {
    // Cannot be shown behaviourally from this suite either: cbs_spinner_start's very
    // first line already refuses under piped stdio ([ -t 1 ]), before TERM is ever
    // consulted, so a real terminal would be needed to watch the TERM=dumb branch fire
    // on its own. Checked structurally instead -- the guard has to exist in the
    // function's own source.
    const fnMatch = extractCbsBlock().match(/cbs_spinner_start\(\) \{([\s\S]*?)\n\}/);
    assert.ok(fnMatch, 'setup sanity: cbs_spinner_start must be extractable');
    assert.match(
      fnMatch[1], /\[\s*"\$\{TERM:-\}"\s*=\s*"dumb"\s*\]/,
      'cbs_spinner_start must refuse to start a spinner outright when TERM is dumb',
    );
  });

  await check('transcript styling: CLAUDE_BOARD_COLOR overrides NO_COLOR and TERM=dumb', async () => {
    // The forcing variable has to win over every OFF condition too, or a test running
    // under a CI environment that already sets NO_COLOR could never reach the coloured
    // path either.
    const r = runCbsProbe({ CLAUDE_BOARD_COLOR: '1', NO_COLOR: '1', TERM: 'dumb' });
    assert.match(r.stdout, CBS_ANSI, 'CLAUDE_BOARD_COLOR must beat NO_COLOR and TERM=dumb, not just an ordinary piped stdout');
  });

  await check('transcript styling: stripping ANSI from a coloured run reproduces the piped run line for line', async () => {
    const coloured = runCbsProbe({ CLAUDE_BOARD_COLOR: '1' });
    const plain = runCbsProbe({});
    const strip = s => s.replace(CBS_ANSI, '');
    // Setup sanity first: if the coloured run were identical to the plain one before
    // stripping, the equality checks below would be proving nothing.
    assert.notEqual(coloured.stdout, plain.stdout, 'setup sanity: the coloured run must actually carry colour');
    assert.equal(strip(coloured.stdout), plain.stdout, 'stdout must match the piped run line for line once colour is stripped');
    assert.equal(strip(coloured.stderr), plain.stderr, 'stderr must match the piped run line for line once colour is stripped');
  });

  await check('transcript styling: step, detail, header, banner and footer lines match the rendered checklist layout', async () => {
    // Pins the layer's own output against the exact bytes of the chosen rendering
    // (install-B-checklist.html), plain-run values only -- colour is proven separately
    // above. A regression here is a column width or a glyph moving under whichever of
    // the two scripts starts calling these functions for real.
    const r = runCbsProbe({});
    const stdoutLines = r.stdout.split('\n');
    assert.equal(stdoutLines[0], '  claude-board                                    port 7391');
    assert.ok(stdoutLines.includes('  ✓  secret     already present'));
    assert.ok(stdoutLines.includes('  ✓  launcher   built and signed        ~/Applications/claude-board.app'));
    assert.ok(stdoutLines.includes('  ●  claude-board installed and running'));
    assert.ok(stdoutLines.includes('     verify  curl -s http://127.0.0.1:7391/api/health'));
    assert.ok(stdoutLines.includes('     logs    ~/Library/Logs/claude-board/daemon.{out,err}.log'));

    const stderrLines = r.stderr.split('\n');
    assert.ok(stderrLines.includes('  !  launcher   no C compiler, installing without the bundle'));
    assert.ok(stderrLines.includes('        a reference into ~/Documents will fail with EPERM'));
    assert.ok(stderrLines.includes('  ✗  health     never answered http://127.0.0.1:7391/api/health'));
    assert.ok(stderrLines.includes('        logs: ~/Library/Logs/claude-board/daemon.err.log'));
  });

  await check('transcript styling: a warned or failed step and its detail lines go to stderr, never stdout', async () => {
    const r = runCbsProbe({});
    assert.doesNotMatch(r.stdout, /no C compiler/, 'a warned step must not appear on stdout');
    assert.doesNotMatch(r.stdout, /never answered/, 'a failed step must not appear on stdout');
    assert.doesNotMatch(r.stdout, /EPERM|daemon\.err\.log/, 'detail lines beneath a warned\/failed step must not appear on stdout either');
    assert.doesNotMatch(r.stderr, /already present|built and signed|installed and running/, 'and the good-path lines must never leak onto stderr');
  });
}

// --- the source-edit check's daemon, on a temp copy of src/ and bin/ ----------------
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
function waitForExit(child, deadlineMs) {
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
async function spawnSourceEditDaemon() {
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

runInstallCheck('install transcript', main);
