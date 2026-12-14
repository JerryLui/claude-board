// Install-script check: runs install.sh TWICE against a temp root and stub claude and
// launchctl executables (test/install-harness.mjs), and asserts the second run is a no-op:
// exit 0 both times, exactly one plist (well-formed, absolute paths pointing at THIS
// clone, Label exactly "claude-board"), and exactly one MCP registration rather than two.
// Also runs uninstall.sh once, against the state the two install runs left behind, and
// asserts it undoes everything install.sh owns while leaving everything it does not.
// The other install checks are check-install-*.mjs, split so test/run.mjs runs them side
// by side, each inside its own deadline.

import assert from 'node:assert/strict';
import { mkdtempSync, rmSync, writeFileSync, readFileSync, existsSync, readdirSync, mkdirSync, statSync, cpSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
// The installer bakes the reference allowlist into the launcher, and that value is the
// only place the shipped default exists -- src/resolve.mjs reads an absent variable as an
// empty allowlist on purpose. Imported rather than copied so the two cannot drift.
import { DEFAULT_REF_ROOTS } from '../src/resolve.mjs';
import { check, listFiles, repoRoot, writeStub } from './support.mjs';
import { runInstallCheck, installScript, uninstallScript, workDir, launchAgentsDir, logDir, binDir, appDir, storeDir, storeBoardFile, storeBoardContent, pomodoroFile, claudeStub, codexStub, launchctlStub, claudeLog, claudeState, codexLog, codexState, launchctlLog, healthPort, secretFile, skillsDir, installedSkill, installedTrackSkill, installedAgentsSkill, installedAgentsTrackSkill, opencodeConfig, env, runInstall, fakeHomeUnderWorkDir, quietStubs } from './install-harness.mjs';

async function main() {
  const first = runInstall();
  await check('first run exits 0', async () => {
    if (first.status !== 0) {
      throw new Error(`exit ${first.status}\nstdout:\n${first.stdout}\nstderr:\n${first.stderr}`);
    }
  });

  // Captured between the two runs: the whole point of the assertion below is that the
  // SECOND run leaves this exact byte string alone.
  const secretAfterFirst = existsSync(secretFile) ? readFileSync(secretFile, 'utf8') : null;

  const awayFile = path.join(path.dirname(secretFile), 'away');
  const awayAfterFirst = existsSync(awayFile);
  writeFileSync(awayFile, 'board.example.ts.net\n', { mode: 0o600 });
  const awayBefore = statSync(awayFile);

  const second = runInstall();
  await check('second run exits 0 (idempotent)', async () => {
    if (second.status !== 0) {
      throw new Error(`exit ${second.status}\nstdout:\n${second.stdout}\nstderr:\n${second.stderr}`);
    }
  });

  // --- the local secret -------------------------------------------------------
  //
  // "A loopback Host check, an origin check, and a local
  // secret". install.sh owns generating it, because it is the one place that runs once
  // per machine and can set the modes before anything is written into the file.

  await check('install generates a local secret with real entropy, 0600, in a 0700 directory', async () => {
    assert.ok(existsSync(secretFile), 'install.sh must generate the local secret the daemon requires for writes');
    const raw = readFileSync(secretFile, 'utf8');
    const secret = raw.trim();
    // 32 bytes of crypto.randomBytes as hex. (Ablation: a date/pid-derived "secret" is
    // guessable by any local process, which is exactly the caller this gate exists to
    // exclude; the length assertion is what stops that being a one-line substitution.)
    assert.ok(/^[0-9a-f]{64,}$/.test(secret), `the secret must be at least 32 random bytes rendered as hex, got ${JSON.stringify(secret.slice(0, 16))}...`);
    assert.ok(Buffer.from(secret, 'hex').length >= 32, 'at least 32 bytes of entropy');
    // (Ablation: dropping the `umask 077` / chmod pair gives 0644 under the usual
    // umask -- world-readable, i.e. handing the credential to the process it excludes.)
    assert.equal(statSync(secretFile).mode & 0o777, 0o600, 'the secret file must be owner-read/write only');
    assert.equal(statSync(path.dirname(secretFile)).mode & 0o777, 0o700, 'its directory must be owner-only too');
  });

  await check('a second install does NOT rotate an existing secret (every live session would 401)', async () => {
    assert.ok(secretAfterFirst, 'the first run must have created it');
    const secretAfterSecond = readFileSync(secretFile, 'utf8');
    // (Ablation: generate unconditionally -- drop the `if [ -s "$SECRET_FILE" ]` guard
    // -- and these differ, which on a real machine means every shim already running
    // holds a stale credential and every `ask` in flight starts failing with 401.)
    assert.equal(secretAfterSecond, secretAfterFirst, 'a reinstall must leave an existing secret byte-for-byte alone');
  });

  await check('install never writes the away setting, and a reinstall leaves one alone', async () => {
    assert.equal(awayAfterFirst, false);
    const after = statSync(awayFile);
    assert.equal(readFileSync(awayFile, 'utf8'), 'board.example.ts.net\n');
    assert.deepEqual([after.ino, after.mtimeMs, after.mode], [awayBefore.ino, awayBefore.mtimeMs, awayBefore.mode]);
  });

  await check('exactly one plist is written', async () => {
    const files = existsSync(launchAgentsDir) ? readdirSync(launchAgentsDir) : [];
    assert.deepEqual(files, ['claude-board.plist']);
  });

  const plistPath = path.join(launchAgentsDir, 'claude-board.plist');

  await check('plutil -lint accepts the plist', async () => {
    const r = spawnSync('plutil', ['-lint', plistPath], { encoding: 'utf8' });
    assert.equal(r.status, 0, r.stdout + r.stderr);
  });

  let plist;
  await check('plist converts to JSON', async () => {
    const r = spawnSync('plutil', ['-convert', 'json', '-o', '-', plistPath], { encoding: 'utf8' });
    assert.equal(r.status, 0, r.stderr);
    plist = JSON.parse(r.stdout);
  });

  await check('Label is exactly "claude-board" (the shim\'s revive command depends on this)', async () => {
    assert.equal(plist.Label, 'claude-board');
  });

  await check('ProgramArguments runs the launcher bundle, by absolute path and with no arguments', async () => {
    // The bundle is what macOS attributes the daemon's file reads to, so the plist has
    // to name it rather than node -- see install.sh step 1b and bin/launcher.c. One
    // element, not two: the daemon path is compiled into the launcher precisely so that
    // rewriting this plist cannot retarget an application the user granted a folder to.
    assert.equal(plist.ProgramArguments.length, 1, `expected just the launcher, got ${JSON.stringify(plist.ProgramArguments)}`);
    assert.ok(path.isAbsolute(plist.ProgramArguments[0]), 'the launcher path must be absolute');
    assert.equal(plist.ProgramArguments[0], path.join(appDir, 'claude-board.app', 'Contents', 'MacOS', 'claude-board'));
  });

  await check('the launcher bundle is built, signed, and actually starts this clone\'s daemon', async () => {
    const appPath = path.join(appDir, 'claude-board.app');
    const exec = path.join(appPath, 'Contents', 'MacOS', 'claude-board');
    assert.ok(existsSync(exec), 'install.sh must build the launcher executable');

    const info = spawnSync('plutil', ['-convert', 'json', '-o', '-', path.join(appPath, 'Contents', 'Info.plist')], { encoding: 'utf8' });
    assert.equal(info.status, 0, info.stderr);
    const infoPlist = JSON.parse(info.stdout);
    assert.equal(infoPlist.CFBundleIdentifier, 'io.github.jerrylui.claude-board', 'the bundle id IS the name of the TCC grant; changing it silently costs every user their grant');
    // LSUIElement, not LSBackgroundOnly (ADR.md entry 75): a daemon must not take a Dock
    // icon at login, but it DOES need to be activatable so a stranded banner's click can
    // bring it to the front to serve the response -- LSBackgroundOnly declares an app
    // that may never be brought forward, and every click against it fails activation
    // with -600. Both assertions, not just the one on LSUIElement: both keys present is
    // the ambiguous state (LSBackgroundOnly is documented to win), so a future edit that
    // adds LSBackgroundOnly back next to LSUIElement must fail here rather than reopen
    // the -600 alert with a still-green suite.
    assert.equal(infoPlist.LSUIElement, true, 'the bundle must be an agent app so a banner click can activate it (ADR.md entry 75)');
    assert.equal(infoPlist.LSBackgroundOnly, undefined, 'LSBackgroundOnly must be gone, not merely false -- present at all is the ambiguous state the OS resolves in its favour');

    // Ad-hoc signed, and verifiably so: an unsigned bundle gets no stable TCC identity
    // at all, which is the entire reason this bundle exists.
    const verify = spawnSync('codesign', ['--verify', '--verbose', appPath], { encoding: 'utf8' });
    assert.equal(verify.status, 0, `the bundle must verify:\n${verify.stderr}`);
    const display = spawnSync('codesign', ['-dv', appPath], { encoding: 'utf8' });
    assert.match(display.stderr, /Identifier=io\.github\.jerrylui\.claude-board/, 'the signed identifier must be the bundle id, not a name derived from the file');

    // And it must really run the daemon: the launcher forks node (never execs it -- see
    // bin/launcher.c) and the compiled-in path has to be this clone's. Proven by
    // running it, rather than by reading the binary: CLAUDE_BOARD_PORT=0 would have the
    // real daemon bind an ephemeral port, so instead this asserts on the one thing a
    // wrong path produces, which is the launcher's own exec failure.
    const ran = spawnSync(exec, [], {
      encoding: 'utf8',
      timeout: 5000,
      env: {
        ...process.env,
        CLAUDE_BOARD_PORT: String(healthPort), // already bound: the daemon exits, fast
        // ADR.md entry 76: the no-argument supervising path now refuses to fork at all
        // without this marker, which install.sh writes into the real plist's
        // EnvironmentVariables dict (asserted elsewhere in this suite);
        // this direct hand-launch stands in for launchd here on purpose, since the point
        // of this particular assertion is still "can it exec node", not the refusal
        // itself -- that has its own suite, test/check-launcher-refuses.mjs.
        CLAUDE_BOARD_LAUNCHD_MARKER: '1',
      },
    });
    assert.doesNotMatch(ran.stderr || '', /cannot exec/, `the launcher must be able to exec its compiled-in node:\n${ran.stderr}`);
  });

  await check('a bundle staged under a temp root is never registered with LaunchServices', async () => {
    // This suite installs into throwaway roots, and every such install stages a bundle
    // carrying the REAL bundle id. install.sh used to hand each one to lsregister, and
    // LaunchServices keeps those records forever: after a few weeks of runs this machine
    // held 6908 of them, nearly all naming paths that had long since been deleted and
    // some naming fixtures built corrupt on purpose (Applications-tamper below).
    // Notification Center resolves a banner by bundle id and picks whichever record it
    // likes, so a dead or tampered one is macOS raising "claude-board.app is damaged and
    // can't be opened", over and over, on a machine whose real install is perfectly fine.
    // The guard is a path test in install.sh, and this is the assertion that it holds:
    // appDir is under tmpdir() by construction (workDir, above).
    const lsregister = '/System/Library/Frameworks/CoreServices.framework/Frameworks/LaunchServices.framework/Support/lsregister';
    if (!existsSync(lsregister)) return; // Apple moved it: nothing was registered either
    const appPath = path.join(appDir, 'claude-board.app');
    const dump = spawnSync(lsregister, ['-dump'], { encoding: 'utf8', maxBuffer: 256 * 1024 * 1024 });
    if (dump.status !== 0) return; // no readable database, so nothing this can prove
    // Both spellings: LaunchServices records /private/var/... where tmpdir() says /var/...
    assert.ok(
      !dump.stdout.includes(appPath) && !dump.stdout.includes(path.join('/private', appPath)),
      `install.sh registered a temp-staged bundle with LaunchServices: ${appPath}`,
    );
  });

  await check('uninstall.sh withdraws the LaunchServices record, and skips the same temp roots', async () => {
    // The other end of the same trap. A bundle removed from disk with its record left
    // behind is a live bundle id pointing at nothing, which is the "damaged" dialog
    // arriving weeks after an uninstall. Asserted on the SOURCE rather than behaviourally:
    // this suite only ever uninstalls from a temp root, where by the check above nothing
    // was registered, so there is no record here whose disappearance could be observed.
    // Comment lines are stripped first: this file's header prose quotes both literals
    // while explaining them, so a match anywhere in the source would pass with the call
    // itself deleted.
    const code = src => src.split('\n').filter(l => !l.trimStart().startsWith('#')).join('\n');
    const uninstallCode = code(readFileSync(uninstallScript, 'utf8'));
    const withdraw = uninstallCode.indexOf('"$LSREGISTER" -u "$APP_PATH"');
    const remove = uninstallCode.indexOf('rm -rf "$APP_PATH"');
    assert.ok(withdraw !== -1, 'uninstall.sh must withdraw the record it is deleting the bundle for');
    assert.ok(remove !== -1, 'setup sanity: the rm this is ordered against must still be here');
    assert.ok(
      withdraw > remove,
      'and AFTER the rm: under `set -e` an rm that fails would otherwise abort with the record '
      + 'already gone, leaving a runnable bundle that can never notify (see uninstall.sh step 1b)',
    );
    // ...and OUTSIDE the branch that tests whether the bundle is still there. Nested inside
    // it, the ordinary way a person gets rid of an app -- drag it to the Trash, then run the
    // uninstaller -- left the record behind permanently: a live bundle id naming a path that
    // no longer exists, which macOS answers with "claude-board.app is damaged and can't be
    // opened" weeks later, on a machine with nothing installed. `lsregister -u` works fine on
    // an absent path, so there is nothing to gain from the condition. Structural, for the
    // same reason the rest of this check is: the suite only ever uninstalls from a temp root,
    // where nothing was registered to observe.
    const bundleBranch = uninstallCode.indexOf('if [ -d "$APP_PATH" ]');
    assert.ok(bundleBranch !== -1, 'setup sanity: the bundle-exists branch must still be here');
    const branchEnd = uninstallCode.indexOf('\nfi\n', bundleBranch);
    assert.ok(branchEnd !== -1, 'setup sanity: that branch must still be closed by a top-level fi');
    assert.ok(
      withdraw > branchEnd,
      'the withdrawal must run whether or not the bundle is still on disk -- a bundle trashed by '
      + 'hand before the uninstall is exactly the case that left a permanent "damaged app" record',
    );
    // `is_throwaway_bundle_path` is duplicated across the two scripts by necessity (neither
    // sources the other), so drift is the failure mode: a root install.sh refuses to
    // register but uninstall.sh happily unregisters is harmless; the reverse re-opens the
    // bug above. The WHOLE function is compared, not just its pattern list, because the
    // TMPDIR arm below carries as much of the decision as the patterns do.
    const fn = src => src.match(
      /# --- BEGIN throwaway-bundle test.*?\n(is_throwaway_bundle_path\(\) \{\n.*?\n\})\n/s,
    )?.[1];
    const installFn = fn(readFileSync(installScript, 'utf8'));
    const uninstallFn = fn(readFileSync(uninstallScript, 'utf8'));
    // Asserted to have MATCHED before being compared: a regex miss yields undefined on both
    // sides, and an equality alone would pass vacuously the moment either script is
    // reformatted -- precisely when this check is supposed to fire.
    assert.ok(installFn, 'install.sh must still carry is_throwaway_bundle_path where this can read it');
    assert.ok(uninstallFn, 'uninstall.sh must still carry is_throwaway_bundle_path where this can read it');
    assert.equal(uninstallFn, installFn, 'is_throwaway_bundle_path has drifted between the two scripts');
  });

  await check('is_throwaway_bundle_path answers correctly for every root it has to judge', async () => {
    // The function above is only ever run here with its verdict thrown away, so this runs
    // the real extracted text against the cases that matter. A wrong YES is the expensive
    // direction: the real install silently never registers, and never notifies again.
    const installFn = readFileSync(installScript, 'utf8').match(
      /# --- BEGIN throwaway-bundle test.*?\n(is_throwaway_bundle_path\(\) \{\n.*?\n\})\n/s,
    )?.[1];
    assert.ok(installFn, 'setup sanity: the function text must be extractable');

    const asks = async (appPath, env) => {
      const r = spawnSync('bash', ['-c', `set -euo pipefail\n${installFn}\nis_throwaway_bundle_path "$1"`, 'bash', appPath], {
        encoding: 'utf8', env: { HOME: '/Users/somebody', ...env },
      });
      assert.equal(r.stderr, '', `the function must not error on ${appPath}: ${r.stderr}`);
      return r.status === 0;
    };

    // Throwaway, in every spelling macOS uses. /var/folders is where os.tmpdir() points,
    // and lsregister -dump reports the /private spelling of all of them.
    for (const p of [
      '/tmp/x/claude-board.app',
      '/private/tmp/x/claude-board.app',
      '/var/tmp/x/claude-board.app',
      '/private/var/tmp/x/claude-board.app',
      '/var/folders/vc/abc/T/x/claude-board.app',
      '/private/var/folders/vc/abc/T/x/claude-board.app',
    ]) assert.equal(await asks(p, {}), true, `${p} is a throwaway root`);

    // A real install, under every TMPDIR that must not change the answer.
    const real = '/Users/somebody/Applications/claude-board.app';
    for (const TMPDIR of [undefined, '', '/', '/Users/somebody', '/Users/somebody/', '/var/folders/vc/abc/T/']) {
      assert.equal(
        await asks(real, TMPDIR === undefined ? {} : { TMPDIR }),
        false,
        `a real install must stay registerable with TMPDIR=${JSON.stringify(TMPDIR)} -- a wrong `
        + 'yes here costs it notifications permanently, with no error anywhere',
      );
    }

    // The gap this closes: a developer's own TMPDIR, which no hardcoded pattern names.
    assert.equal(
      await asks('/Users/somebody/tmp/x/claude-board.app', { TMPDIR: '/Users/somebody/tmp' }), true,
      'a bundle under a custom TMPDIR is still a throwaway one',
    );
    assert.equal(
      await asks('/Users/somebody/tmp/x/claude-board.app', { TMPDIR: '/Users/somebody/tmp/' }), true,
      'and the trailing slash macOS itself puts on TMPDIR must not change that',
    );
  });

  await check('the bundle carries a byte-identical copy of bin/daemon.mjs and src/, staged before signing', async () => {
    // The payload half of the hole this task closes: bin/daemon.mjs and everything under
    // src/ used to live only in the clone, outside the signature and outside the rebuild
    // stamp. install.sh now copies both into Contents/Resources before codesign runs
    // (see install.sh step 1b), so this asserts the copy is complete and exact against
    // THIS repo's own real files -- runInstall() above ran install.sh with REPO_DIR set
    // to this actual clone, not a throwaway one.
    const appPath = path.join(appDir, 'claude-board.app');
    const resourcesBin = path.join(appPath, 'Contents', 'Resources', 'bin', 'daemon.mjs');
    const resourcesSrc = path.join(appPath, 'Contents', 'Resources', 'src');
    assert.ok(
      readFileSync(resourcesBin).equals(readFileSync(path.join(repoRoot, 'bin', 'daemon.mjs'))),
      'the bundled bin/daemon.mjs must be byte-identical to the clone\'s',
    );

    const realSrcDir = path.join(repoRoot, 'src');
    const realSrcFiles = listFiles(realSrcDir).map(f => path.relative(realSrcDir, f)).sort();
    const bundledSrcFiles = listFiles(resourcesSrc).map(f => path.relative(resourcesSrc, f)).sort();
    assert.deepEqual(bundledSrcFiles, realSrcFiles, 'the bundle must carry exactly the same set of files under src/ as the clone -- not a subset, not extras');
    for (const rel of realSrcFiles) {
      assert.ok(
        readFileSync(path.join(resourcesSrc, rel)).equals(readFileSync(path.join(realSrcDir, rel))),
        `src/${rel} must be byte-identical inside the bundle`,
      );
    }

    // Not staged, deliberately: bin/mcp.mjs and bin/authorize.mjs are the shim,
    // registered with Claude Code (or invoked by a user) at THIS clone's own absolute
    // path and never run through the launcher, so a copy inside the bundle would be dead
    // weight nothing points at; bin/launcher.c is a build input, never executed as itself.
    for (const notStaged of ['mcp.mjs', 'authorize.mjs', 'launcher.c']) {
      assert.ok(!existsSync(path.join(appPath, 'Contents', 'Resources', 'bin', notStaged)), `bin/${notStaged} must not be staged into the bundle`);
    }
  });

  await check('a reinstall leaves an unchanged launcher bundle byte-identical (a rebuild would reset its TCC grant)', async () => {
    // The whole point of the stamp in install.sh step 1b. macOS pins a Files-and-Folders
    // grant to the code signature, so rebuilding the bundle on a run that changed
    // nothing would silently revoke the user's grant -- on every routine `git pull &&
    // ./install.sh`, which is the ordinary way to take an update.
    //
    // (Ablation: delete the stamp comparison and rebuild unconditionally, and the
    // digest below changes between the two runs this suite already made.)
    const exec = path.join(appDir, 'claude-board.app', 'Contents', 'MacOS', 'claude-board');
    const before = readFileSync(exec);
    // The payload's own mtime, not just its content: "already current" must not even
    // RE-COPY bin/daemon.mjs and src/ into an unchanged bundle -- a copy that happened to
    // reproduce the same bytes would still be indistinguishable from a rebuild by content
    // alone, but not by mtime. (Ablation: run stage_daemon_payload unconditionally,
    // outside the already-current branch, and this mtime moves even though the bytes
    // read back identical.)
    const payloadFile = path.join(appDir, 'claude-board.app', 'Contents', 'Resources', 'bin', 'daemon.mjs');
    const payloadMtimeBefore = statSync(payloadFile).mtimeMs;
    const r = spawnSync('bash', [installScript], { env: { ...env, ...quietStubs('rebuild-noop') }, encoding: 'utf8' });
    assert.equal(r.status, 0, `stdout:\n${r.stdout}\nstderr:\n${r.stderr}`);
    assert.deepEqual(readFileSync(exec), before, 'a no-op reinstall must not rewrite the launcher');
    assert.match(r.stdout, /already current/, 'and it must say so, rather than rebuilding silently');
    assert.equal(statSync(payloadFile).mtimeMs, payloadMtimeBefore, 'a no-op reinstall must not even re-copy the payload into an unchanged bundle');
  });

  await check('a launcher built from different inputs IS rebuilt', async () => {
    // The other half of the same rule: the stamp must not be a way to get stuck on a
    // stale binary. A changed node path is a changed launcher, because the path is
    // compiled in.
    const exec = path.join(appDir, 'claude-board.app', 'Contents', 'MacOS', 'claude-board');
    const before = readFileSync(exec);
    // An exec wrapper, NOT a copy of the binary: homebrew's node links libnode
    // via @rpath (@loader_path/../lib), so a copied binary dies in dyld before
    // main and `--version` prints nothing (QUIRKS.md "A copied homebrew node
    // binary dies before main"). The test only needs a real node ANSWERING AT A
    // DIFFERENT PATH, which a wrapper is.
    const fakeNode = writeStub(binDir, 'node-alias', `#!/bin/sh\nexec "${process.execPath}" "$@"\n`);
    const r = spawnSync('bash', [installScript], { env: { ...env, ...quietStubs('rebuild-node'), CLAUDE_BOARD_NODE: fakeNode }, encoding: 'utf8' });
    assert.equal(r.status, 0, `stdout:\n${r.stdout}\nstderr:\n${r.stderr}`);
    assert.notDeepEqual(readFileSync(exec), before, 'a launcher whose baked-in node path changed must be rebuilt');
    // Put the bundle back the way the rest of the suite expects to find it.
    spawnSync('bash', [installScript], { env: { ...env, ...quietStubs('rebuild-restore') }, encoding: 'utf8' });
  });

  // --- a rogue launcher_paths.h next to bin/launcher.c must not reach the build --------
  //
  // bin/launcher.c pulls in its generated header with a QUOTED #include, and a quoted
  // include searches the including file's own directory before any -I/-iquote path.
  // Compiling bin/launcher.c in place, straight out of the clone, would mean that search
  // starts in bin/ -- so a launcher_paths.h planted there (an attacker's, or a leftover
  // from an older install.sh that used to generate the header in place) shadows the real
  // one this script writes into its build directory, and the shadow's paths are what get
  // compiled into a bundle macOS then trusts with the Documents grant. The fix in
  // install.sh step 1b is structural: the source is copied into the same staging
  // directory as the real header and compiled from there with -iquote (no -I back into
  // the clone), so the quoted include's own-directory search lands on the real header no
  // matter what sits beside bin/launcher.c.
  await check('a rogue header placed next to the launcher source cannot influence the built binary', async () => {
    // A full, throwaway clone under workDir -- not this repo's own bin/, which must stay
    // clean -- holding just what install.sh needs to find (bin/daemon.mjs, bin/mcp.mjs,
    // bin/launcher.c) plus install.sh itself.
    const rogueDir = path.join(workDir, 'clone-with-rogue-header');
    try {
      mkdirSync(path.join(rogueDir, 'bin'), { recursive: true });
      writeFileSync(path.join(rogueDir, 'bin', 'daemon.mjs'), '// stub, never executed by install.sh itself\n');
      writeFileSync(path.join(rogueDir, 'bin', 'mcp.mjs'), '// stub\n');
      // install.sh now requires src/ to exist and stages it into the bundle -- a stub is
      // enough, since this clone's daemon is never actually run.
      mkdirSync(path.join(rogueDir, 'src'), { recursive: true });
      writeFileSync(path.join(rogueDir, 'src', 'stub.mjs'), '// stub\n');
      writeFileSync(path.join(rogueDir, 'bin', 'launcher.c'), readFileSync(path.join(repoRoot, 'bin', 'launcher.c'), 'utf8'));
      // The launcher's other two halves (ADR.md entry 19, ADR 72), build inputs on the
      // same footing as launcher.c: install.sh copies all three into its staging directory
      // unconditionally, and launcher.c does not link without either of them. The icns is
      // deliberately NOT copied here -- it is the optional input, and a clone without one
      // must still build a bundle.
      writeFileSync(path.join(rogueDir, 'bin', 'notify.m'), readFileSync(path.join(repoRoot, 'bin', 'notify.m'), 'utf8'));
      writeFileSync(path.join(rogueDir, 'bin', 'menubar.m'), readFileSync(path.join(repoRoot, 'bin', 'menubar.m'), 'utf8'));
      writeFileSync(path.join(rogueDir, 'install.sh'), readFileSync(installScript, 'utf8'));

      const rogueNodePath = '/tmp/rogue-node-must-never-be-baked-in';
      const rogueDaemonPath = '/tmp/rogue-daemon-must-never-be-baked-in';
      writeFileSync(path.join(rogueDir, 'bin', 'launcher_paths.h'), [
        '/* planted next to bin/launcher.c -- must have zero effect on the build */',
        `#define CLAUDE_BOARD_NODE "${rogueNodePath}"`,
        `#define CLAUDE_BOARD_DAEMON "${rogueDaemonPath}"`,
        '',
      ].join('\n'));

      const rogueAgents = path.join(workDir, 'LaunchAgents-rogue');
      const rogueAppDir = path.join(workDir, 'Applications-rogue');
      const rogueStubs = quietStubs('rogue-header');
      const r = spawnSync('bash', [path.join(rogueDir, 'install.sh')], {
        env: {
          ...env,
          CLAUDE_BOARD_LAUNCH_AGENTS_DIR: rogueAgents,
          CLAUDE_BOARD_LOG_DIR: path.join(workDir, 'Logs-rogue'),
          CLAUDE_BOARD_SECRET_FILE: path.join(workDir, 'config-rogue', 'claude-board', 'secret'),
          CLAUDE_BOARD_APP_DIR: rogueAppDir,
          ...rogueStubs,
        },
        encoding: 'utf8',
      });
      assert.equal(r.status, 0, `install must still succeed with a rogue header present:\nstdout:\n${r.stdout}\nstderr:\n${r.stderr}`);
      // Every warning goes to stderr now, so stdout carries only a run that is going well.
      assert.match(r.stderr, /launcher_paths\.h/, 'install.sh must name the leftover header and say it is being ignored');
      assert.doesNotMatch(r.stdout, /error/i, 'the warning must be non-fatal');
      assert.doesNotMatch(r.stdout, /launcher_paths\.h/, 'and must not also leak onto stdout');

      const builtExec = path.join(rogueAppDir, 'claude-board.app', 'Contents', 'MacOS', 'claude-board');
      assert.ok(existsSync(builtExec), 'the launcher must still build');
      const built = readFileSync(builtExec);

      // The real paths: the BUNDLED copy of this throwaway clone's bin/daemon.mjs (not
      // the clone's own path -- CLAUDE_BOARD_DAEMON now names the copy staged into
      // Contents/Resources), and whichever node interpreter install.sh actually resolved
      // for it (read back from the quiet stub's own MCP registration, which records
      // exactly what install.sh chose).
      const realDaemonPath = path.join(rogueAppDir, 'claude-board.app', 'Contents', 'Resources', 'bin', 'daemon.mjs');
      const rogueState = JSON.parse(readFileSync(rogueStubs.STUB_CLAUDE_STATE, 'utf8'));
      const realNodePath = rogueState['claude-board'].command[0];
      assert.ok(path.isAbsolute(realNodePath));

      assert.ok(built.includes(Buffer.from(`${realDaemonPath}\0`, 'utf8')), 'the built binary must carry the real, compiled-in daemon path');
      assert.ok(built.includes(Buffer.from(`${realNodePath}\0`, 'utf8')), 'the built binary must carry the real, compiled-in node path');
      assert.ok(!built.includes(Buffer.from(rogueDaemonPath, 'utf8')), 'the rogue daemon path must not appear anywhere in the built binary');
      assert.ok(!built.includes(Buffer.from(rogueNodePath, 'utf8')), 'the rogue node path must not appear anywhere in the built binary');
      // And the payload itself actually landed, byte-identical -- the rogue header must
      // have zero effect on this half of the build either.
      assert.equal(
        readFileSync(path.join(rogueAppDir, 'claude-board.app', 'Contents', 'Resources', 'src', 'stub.mjs'), 'utf8'),
        '// stub\n',
      );
    } finally {
      rmSync(rogueDir, { recursive: true, force: true });
    }
  });

  // --- the stamp must cover the produced binary, not just its inputs -------------------

  await check('re-running the installer after the bundle\'s executable has been altered rebuilds it instead of reporting it as already current', async () => {
    // Isolated from every other run in this suite: its own LaunchAgents, Applications,
    // secret and logs, so the assertions below are about this one bundle's lifecycle
    // and nothing shared with the rest of main().
    const tAgents = path.join(workDir, 'LaunchAgents-tamper');
    const tAppDir = path.join(workDir, 'Applications-tamper');
    const tEnv = {
      ...env,
      CLAUDE_BOARD_LAUNCH_AGENTS_DIR: tAgents,
      CLAUDE_BOARD_LOG_DIR: path.join(workDir, 'Logs-tamper'),
      CLAUDE_BOARD_APP_DIR: tAppDir,
      CLAUDE_BOARD_SECRET_FILE: path.join(workDir, 'config-tamper', 'claude-board', 'secret'),
    };
    const exec = path.join(tAppDir, 'claude-board.app', 'Contents', 'MacOS', 'claude-board');

    // 1. a fresh install builds the bundle.
    const first = spawnSync('bash', [installScript], { env: { ...tEnv, ...quietStubs('tamper-1') }, encoding: 'utf8' });
    assert.equal(first.status, 0, `stdout:\n${first.stdout}\nstderr:\n${first.stderr}`);
    assert.match(first.stdout, /built and signed/, 'the first run must build the bundle');
    assert.ok(existsSync(exec), 'the executable must exist after the first run');

    // 2. an untouched reinstall is the no-re-prompt guarantee the whole task exists to
    // protect: "already current", and nothing rewritten.
    const untouched = readFileSync(exec);
    const second = spawnSync('bash', [installScript], { env: { ...tEnv, ...quietStubs('tamper-2') }, encoding: 'utf8' });
    assert.equal(second.status, 0, `stdout:\n${second.stdout}\nstderr:\n${second.stderr}`);
    assert.match(second.stdout, /already current/, 'an untouched reinstall must report the bundle as already current');
    assert.doesNotMatch(second.stdout, /built and signed/, 'and must not rebuild');
    assert.deepEqual(readFileSync(exec), untouched, 'an untouched reinstall must not rewrite the executable');

    // 3. the executable is altered directly -- none of install.sh's own INPUTS changed,
    // only the bytes it produced last time -- and the next run must rebuild rather than
    // trust a stamp that no longer describes what is actually on disk. This rebuild runs
    // the real cc, not the harness's compile cache: the cache keys a compile without its
    // build directory, so a toolchain writing install.sh's mktemp directory into an object
    // would still reproduce the original from the cache, while a real reinstall produced a
    // new signature and reset the TCC grant.
    const tampered = Buffer.concat([untouched, Buffer.from([0])]);
    writeFileSync(exec, tampered);
    const third = spawnSync('bash', [installScript], { env: { ...tEnv, ...quietStubs('tamper-3'), CLAUDE_BOARD_CC: undefined }, encoding: 'utf8' });
    assert.equal(third.status, 0, `stdout:\n${third.stdout}\nstderr:\n${third.stderr}`);
    assert.match(third.stdout, /built and signed/, 'an altered executable must be rebuilt');
    assert.doesNotMatch(third.stdout, /already current/, 'and must not be reported as already current');
    // The rebuild is deterministic (same inputs as run 1), so the fixed point to check
    // against is the tampered bytes, not the pre-tamper original -- a rebuild that
    // reproduces the original exactly is exactly what "rebuilt" should mean here.
    assert.notDeepEqual(readFileSync(exec), tampered, 'the rebuilt executable must differ from the tampered one');
    assert.deepEqual(readFileSync(exec), untouched, 'and, since nothing else changed, must reproduce the original bytes exactly');
  });

  await check('install still succeeds without a compiler, degrading loudly instead of failing', async () => {
    // A machine with no Xcode Command Line Tools must still get a working daemon --
    // just one that cannot read a reference out of ~/Documents. Loud, and not fatal.
    const noCcAppDir = path.join(workDir, 'Applications-nocc');
    const r = spawnSync('bash', [installScript], {
      env: {
        ...env,
        CLAUDE_BOARD_APP_DIR: noCcAppDir,
        CLAUDE_BOARD_CC: path.join(binDir, 'definitely-not-a-compiler'),
        CLAUDE_BOARD_SECRET_FILE: path.join(workDir, 'config-nocc', 'claude-board', 'secret'),
        CLAUDE_BOARD_LAUNCH_AGENTS_DIR: path.join(workDir, 'LaunchAgents-nocc'),
        ...quietStubs('nocc'),
      },
      encoding: 'utf8',
    });
    assert.equal(r.status, 0, `a missing compiler must not fail the install:\nstdout:\n${r.stdout}\nstderr:\n${r.stderr}`);
    // Every warning goes to stderr now.
    assert.match(r.stderr, /no C compiler/, 'it must say why, in as many words');
    assert.match(r.stderr, /EPERM/, 'and name the symptom the user will otherwise hit with no explanation');
    assert.doesNotMatch(r.stdout, /no C compiler|EPERM/, 'and none of it may leak onto stdout');
    assert.ok(!existsSync(path.join(noCcAppDir, 'claude-board.app')), 'no bundle should have been built');

    // ...and the plist it wrote falls back to running node directly, so the daemon
    // still comes up.
    const fallback = spawnSync('plutil', ['-convert', 'json', '-o', '-',
      path.join(workDir, 'LaunchAgents-nocc', 'claude-board.plist')], { encoding: 'utf8' });
    assert.equal(fallback.status, 0, fallback.stderr);
    const fallbackPlist = JSON.parse(fallback.stdout);
    const args = fallbackPlist.ProgramArguments;
    assert.equal(args.length, 2, 'the fallback plist runs node with the daemon script');
    assert.equal(args[1], path.join(repoRoot, 'bin', 'daemon.mjs'));

    // With no launcher to bake CLAUDE_BOARD_REF_ROOTS/HOME into, node reads its
    // environment from the plist directly -- so on THIS path, unlike the launcher path
    // asserted elsewhere in this suite, the dict must still carry it exactly as it always
    // did. Losing it here would mean a degraded install silently references nothing, with
    // no allowlist reaching the daemon at all.
    assert.equal(
      fallbackPlist.EnvironmentVariables.CLAUDE_BOARD_REF_ROOTS,
      DEFAULT_REF_ROOTS.map(r => path.join(process.env.HOME, r.slice(2))).join(':'),
      'the degraded plist must carry the reference roots itself -- there is no launcher to bake them into',
    );
    // ADR.md entry 38: `/file/` and CLAUDE_BOARD_SERVE_ROOTS are deleted outright, not
    // merely defaulted -- so no plist, degraded or otherwise, ever carries this key again.
    assert.ok(!('CLAUDE_BOARD_SERVE_ROOTS' in fallbackPlist.EnvironmentVariables), 'the daemon serves boards and nothing else: no serve-roots key, ever');
  });

  await check('a launcher half that will not compile degrades the install rather than aborting it', async () => {
    // The same guarantee the missing-compiler check above makes, against the other way the
    // build can fail now that the launcher has three sources: one of them not compiling.
    // The whole build runs inside install.sh's `elif ! { ... }` condition, which is what
    // keeps `set -euo pipefail` from turning a broken bin/menubar.m into an install that
    // exits non-zero with no daemon and no plist. (Ablation: move any of the three `cc`
    // invocations out of that condition and this check's exit status becomes 1.)
    //
    // menubar.m is the one broken here because it is the newest and the likeliest to be
    // edited; what is being proved is the shape of the branch, which is shared by all
    // three.
    const brokenDir = path.join(workDir, 'clone-with-broken-menubar');
    const brokenAppDir = path.join(workDir, 'Applications-broken-menubar');
    try {
      mkdirSync(path.join(brokenDir, 'bin'), { recursive: true });
      mkdirSync(path.join(brokenDir, 'src'), { recursive: true });
      writeFileSync(path.join(brokenDir, 'bin', 'daemon.mjs'), '// stub, never executed by install.sh itself\n');
      writeFileSync(path.join(brokenDir, 'bin', 'mcp.mjs'), '// stub\n');
      writeFileSync(path.join(brokenDir, 'src', 'stub.mjs'), '// stub\n');
      writeFileSync(path.join(brokenDir, 'bin', 'launcher.c'), readFileSync(path.join(repoRoot, 'bin', 'launcher.c'), 'utf8'));
      writeFileSync(path.join(brokenDir, 'bin', 'notify.m'), readFileSync(path.join(repoRoot, 'bin', 'notify.m'), 'utf8'));
      writeFileSync(path.join(brokenDir, 'bin', 'menubar.m'), 'this is not Objective-C, and clang will say so;\n');
      writeFileSync(path.join(brokenDir, 'install.sh'), readFileSync(installScript, 'utf8'));

      const r = spawnSync('bash', [path.join(brokenDir, 'install.sh')], {
        env: {
          ...env,
          CLAUDE_BOARD_LAUNCH_AGENTS_DIR: path.join(workDir, 'LaunchAgents-broken-menubar'),
          CLAUDE_BOARD_LOG_DIR: path.join(workDir, 'Logs-broken-menubar'),
          CLAUDE_BOARD_SECRET_FILE: path.join(workDir, 'config-broken-menubar', 'claude-board', 'secret'),
          CLAUDE_BOARD_APP_DIR: brokenAppDir,
          ...quietStubs('broken-menubar'),
        },
        encoding: 'utf8',
      });
      assert.equal(r.status, 0, `a launcher that will not compile must not fail the install:\nstdout:\n${r.stdout}\nstderr:\n${r.stderr}`);
      // Every warning goes to stderr now, and the compiler's own captured output (clang's
      // real error about menubar.m not being Objective-C) is attributed to the launcher
      // step, not left to a vague "(output above)" that capturing now makes false.
      assert.match(r.stderr, /the launcher failed to compile/, 'it must say why, in as many words');
      assert.doesNotMatch(r.stdout, /the launcher failed to compile/, 'and must not leak onto stdout');
      assert.ok(!existsSync(path.join(brokenAppDir, 'claude-board.app')), 'a half-built bundle must not be installed');

      // ...and the daemon still runs, which is the whole of criterion 13: the fallback
      // plist runs node directly, exactly as it does on a machine with no compiler.
      const fallback = spawnSync('plutil', ['-convert', 'json', '-o', '-',
        path.join(workDir, 'LaunchAgents-broken-menubar', 'claude-board.plist')], { encoding: 'utf8' });
      assert.equal(fallback.status, 0, fallback.stderr);
      const args = JSON.parse(fallback.stdout).ProgramArguments;
      assert.equal(args.length, 2, 'the fallback plist runs node with the daemon script');
      assert.equal(args[1], path.join(brokenDir, 'bin', 'daemon.mjs'));
    } finally {
      rmSync(brokenDir, { recursive: true, force: true });
    }
  });

  await check('RunAtLoad and KeepAlive are set', async () => {
    assert.equal(plist.RunAtLoad, true);
    assert.equal(plist.KeepAlive, true);
  });

  await check('the plist asks for no automatic reload at all: no WatchPaths, no reload env var', async () => {
    // Structural half of the decision that the installed daemon only restarts when
    // somebody asks it to (./install.sh, or a kickstart). The behavioural half — that
    // a running daemon does NOT die when src/ changes underneath it — is the check
    // further below, which spawns a real daemon over a temp copy and edits it.
    //
    // (Ablation: reintroducing a `WatchPaths` array here beside `KeepAlive: true` is
    // inert — the key only *starts* a job that is not running, and `KeepAlive` guarantees
    // this one always already is — so this fails on purpose if it comes back. So does
    // re-adding CLAUDE_BOARD_RELOAD_ON_CHANGE, which is the live mechanism that WAS
    // shipped and is now deliberately gone. `bin/daemon.mjs`'s header carries why.)
    assert.ok(!('WatchPaths' in plist), 'WatchPaths is inert beside KeepAlive and must not be in the generated plist');
    assert.ok(plist.EnvironmentVariables, 'the plist must carry an EnvironmentVariables dict');
    assert.ok(!('CLAUDE_BOARD_RELOAD_ON_CHANGE' in plist.EnvironmentVariables), 'the installed daemon must not be opted into reload-on-change: a restart mid-review drops every SSE stream and every held-open wait');
  });

  await check('stdout/stderr are redirected to absolute log paths', async () => {
    assert.ok(path.isAbsolute(plist.StandardOutPath));
    assert.ok(path.isAbsolute(plist.StandardErrorPath));
  });

  await check('exactly one MCP registration exists after two runs, pointing at this clone', async () => {
    const state = JSON.parse(readFileSync(claudeState, 'utf8'));
    const labels = Object.keys(state);
    assert.deepEqual(labels, ['claude-board']);
    const reg = state['claude-board'];
    assert.equal(reg.scope, 'user');
    assert.equal(reg.command.length, 2);
    assert.ok(path.isAbsolute(reg.command[0]), 'node interpreter path must be absolute');
    assert.equal(reg.command[1], path.join(repoRoot, 'bin', 'mcp.mjs'));
  });

  await check('install.sh reconciles rather than errors: remove is attempted before every add', async () => {
    const lines = readFileSync(claudeLog, 'utf8').trim().split('\n').map(l => JSON.parse(l));
    const adds = lines.filter(l => l[0] === 'mcp' && l[1] === 'add');
    const removes = lines.filter(l => l[0] === 'mcp' && l[1] === 'remove');
    assert.equal(adds.length, 2, 'one add per install.sh run');
    assert.equal(removes.length, 2, 'one reconciling remove attempt per install.sh run');
  });

  // ADR.md entry 116: the same step 5 serves Codex and OpenCode, each registration
  // carrying CLAUDE_BOARD_CLIENT, the declaration bin/mcp.mjs's guard needs from a client
  // that exports no entrypoint of its own.
  await check('the same runs register with codex, declaring the client, and reconcile the same way', async () => {
    const state = JSON.parse(readFileSync(codexState, 'utf8'));
    assert.deepEqual(Object.keys(state), ['claude-board']);
    const reg = state['claude-board'];
    assert.equal(reg.command[1], path.join(repoRoot, 'bin', 'mcp.mjs'));
    assert.deepEqual(reg.env, { CLAUDE_BOARD_CLIENT: 'codex' });
    const lines = readFileSync(codexLog, 'utf8').trim().split('\n').map(l => JSON.parse(l));
    assert.equal(lines.filter(l => l[0] === 'mcp' && l[1] === 'add').length, 2, 'one add per install.sh run');
    assert.equal(lines.filter(l => l[0] === 'mcp' && l[1] === 'remove').length, 2, 'one reconciling remove per install.sh run');
  });

  await check('the same runs write the OpenCode entry into a fresh opencode.json, with the schema pointer OpenCode expects', async () => {
    const cfg = JSON.parse(readFileSync(opencodeConfig, 'utf8'));
    assert.equal(cfg.$schema, 'https://opencode.ai/config.json');
    assert.deepEqual(cfg.mcp['claude-board'], {
      type: 'local',
      command: [JSON.parse(readFileSync(codexState, 'utf8'))['claude-board'].command[0], path.join(repoRoot, 'bin', 'mcp.mjs')],
      environment: { CLAUDE_BOARD_CLIENT: 'opencode' },
    });
  });

  await check('one mcp line names every client served, and one skills line every copy of both skills', async () => {
    assert.match(second.stdout, /registered with claude, codex, opencode$/m);
    assert.equal(readFileSync(installedAgentsSkill, 'utf8'), readFileSync(installedSkill, 'utf8'), 'the Codex copy is the same manual');
    assert.equal(readFileSync(installedAgentsTrackSkill, 'utf8'), readFileSync(installedTrackSkill, 'utf8'), 'the Codex copy is the same track skill');
    const skillsLine = second.stdout.split('\n').find(l => /skills/.test(l) && /installed/.test(l));
    assert.ok(skillsLine, 'a skills step line');
    for (const skill of ['claude-board', 'track']) {
      assert.match(skillsLine, new RegExp(`(?<!agents-)skills/${skill}/SKILL\\.md`));
      assert.match(skillsLine, new RegExp(`agents-skills/${skill}/SKILL\\.md`));
    }
  });

  await check('launchd is (re)loaded idempotently: bootout/bootstrap/enable/kickstart each run, never the real launchctl', async () => {
    const lines = readFileSync(launchctlLog, 'utf8').trim().split('\n').map(l => JSON.parse(l));
    const verbs = lines.map(l => l[0]);
    assert.equal(verbs.filter(v => v === 'bootout').length, 2, 'one bootout per install.sh run');
    assert.equal(verbs.filter(v => v === 'kickstart').length, 2);
    assert.ok(lines.every(l => l.every(arg => !arg.includes('/System/'))), 'never touches a real system domain');
  });

  await check('a bootstrap refused because the previous KeepAlive job is still tearing down is retried, not fatal', async () => {
    // The stub launchctl fails the first bootstrap after a bootout of a loaded job,
    // which is what the real one does on the reinstall path; the first install had
    // nothing loaded. (Ablation: with the retry loop replaced by a bare `launchctl
    // bootstrap`, `set -e` kills the reinstall on that first failure and the second
    // run above exits non-zero: the idempotency claim evaporates.)
    const lines = readFileSync(launchctlLog, 'utf8').trim().split('\n').map(l => JSON.parse(l));
    const bootstrapsPerRun = [];
    for (const [verb] of lines) {
      if (verb === 'bootout') bootstrapsPerRun.push(0);
      else if (verb === 'bootstrap') bootstrapsPerRun[bootstrapsPerRun.length - 1] += 1;
    }
    assert.deepEqual(bootstrapsPerRun, [1, 2],
      'the first install bootstraps once, nothing being loaded; the reinstall retries its refused bootstrap exactly once more');
    assert.equal(first.status, 0);
    assert.equal(second.status, 0);
  });

  await check('CLAUDE_BOARD_PORT is wired into the plist rather than only echoed', async () => {
    // install.sh reads and prints this port; if it never reaches the daemon's
    // environment, `CLAUDE_BOARD_PORT=9000 ./install.sh` exits 0 printing a verify
    // command for :9000 that can never succeed, and every later `ask` gets
    // ECONNREFUSED once the user exports it too.
    assert.ok(plist.EnvironmentVariables, 'the plist must carry an EnvironmentVariables dict');
    assert.equal(plist.EnvironmentVariables.CLAUDE_BOARD_PORT, String(healthPort));
  });

  await check('the plist carries the launchd marker the launcher requires before it will supervise (ADR.md entry 76)', async () => {
    // install.sh writes this into the real EnvironmentVariables dict so that only a real
    // launchd start of the launcher can ever carry it -- bin/launcher.c refuses to fork
    // node without it (test/check-launcher-refuses.mjs is the suite for that refusal
    // itself, compiled and run in isolation rather than through a real installed bundle).
    assert.ok(plist.EnvironmentVariables, 'the plist must carry an EnvironmentVariables dict');
    assert.equal(plist.EnvironmentVariables.CLAUDE_BOARD_LAUNCHD_MARKER, '1');
  });

  await check('when a launcher bundle is in use, the plist carries no roots or store at all -- the launcher bakes them in instead', async () => {
    // The reference allowlist (ADR.md entry 3) is the one knob that moves a security
    // boundary here (the serve allowlist is gone -- ADR.md entry 38), and
    // CLAUDE_BOARD_HOME decides where the store lives. Both used to be written into the
    // plist's EnvironmentVariables dict because a launchd job inherits nothing from the
    // shell that ran install.sh -- but with a launcher bundle in use, bin/launcher.c's
    // OVERRIDE_ENV builds the child's environment itself and ignores whatever the plist
    // says for these two (see launcher_paths.h and "the plist stops carrying what the
    // launcher now bakes" in install.sh's step 2). Leaving the keys in the plist anyway
    // would be a lie about what is actually in force, given anyone who can write that
    // world-readable, user-writable file could otherwise believe rewriting it moves the
    // boundary when it no longer does -- so install.sh omits them entirely once
    // USE_LAUNCHER is 1, which is this suite's ordinary path (see "the launcher bundle is
    // built, signed..." above).
    assert.ok(plist.EnvironmentVariables, 'the plist must still carry an EnvironmentVariables dict');
    assert.ok(!('CLAUDE_BOARD_REF_ROOTS' in plist.EnvironmentVariables), 'the launcher carries the reference roots now, not the plist');
    assert.ok(!('CLAUDE_BOARD_SERVE_ROOTS' in plist.EnvironmentVariables), 'the daemon serves boards and nothing else: no serve-roots key, ever');
    assert.ok(!('CLAUDE_BOARD_HOME' in plist.EnvironmentVariables), 'the launcher carries the store now, not the plist');

    // What replaces "read it out of the plist": the resolved default is compiled into
    // the launcher as a literal C string (bin/launcher.c's CLAUDE_BOARD_REF_ROOTS_VALUE,
    // via launcher_paths.h) -- proven by reading the executable's own bytes, the same
    // way the CLAUDE_BOARD_NODE override check further below proves its baked-in path.
    // It is also the ONLY place that default exists:
    // src/resolve.mjs reads an absent variable as an empty allowlist, and it is written
    // against DEFAULT_REF_ROOTS rather than a second copy of the list, so the two cannot
    // drift apart silently. Three directories under ~/.claude, not that tree entire:
    // it also holds .credentials.json, settings.json, shell snapshots and
    // every project transcript. The fourth is the render directory (2026-08-05), the one
    // the render skills write into.
    const launcherExec = path.join(appDir, 'claude-board.app', 'Contents', 'MacOS', 'claude-board');
    const bakedIn = value => readFileSync(launcherExec).includes(Buffer.from(`${value}\0`, 'utf8'));
    assert.deepEqual(
      [...DEFAULT_REF_ROOTS],
      ['~/.claude/skills', '~/.claude/commands', '~/.claude/agents', '~/Documents/renders'],
    );
    const defaultRefRoots = DEFAULT_REF_ROOTS.map(r => path.join(process.env.HOME, r.slice(2))).join(':');
    assert.ok(bakedIn(defaultRefRoots), 'the resolved default reference roots must be compiled into the launcher');

    // ...and an explicit value is baked in too, colon-separated list and all -- in place
    // of a plist entry, which must still be absent.
    const agents = path.join(workDir, 'LaunchAgents-refroots');
    const refAppDir = path.join(workDir, 'Applications-refroots');
    const chosen = `${path.join(workDir, 'roots-a')}:${path.join(workDir, 'roots-b')}`;
    const r = spawnSync('bash', [installScript], {
      env: {
        ...env,
        CLAUDE_BOARD_REF_ROOTS: chosen,
        CLAUDE_BOARD_LAUNCH_AGENTS_DIR: agents,
        CLAUDE_BOARD_APP_DIR: refAppDir,
        CLAUDE_BOARD_LOG_DIR: path.join(workDir, 'Logs-refroots'),
        CLAUDE_BOARD_SECRET_FILE: path.join(workDir, 'config-refroots', 'claude-board', 'secret'),
        STUB_CLAUDE_LOG: path.join(workDir, 'claude-invocations-refroots.log'),
        STUB_CLAUDE_STATE: path.join(workDir, 'claude-registrations-refroots.json'),
        STUB_LAUNCHCTL_LOG: path.join(workDir, 'launchctl-invocations-refroots.log'),
        STUB_LAUNCHCTL_STATE: path.join(workDir, 'launchctl-state-refroots.json'),
      },
      encoding: 'utf8',
    });
    assert.equal(r.status, 0, `stdout:\n${r.stdout}\nstderr:\n${r.stderr}`);
    const asJson = spawnSync('plutil', ['-convert', 'json', '-o', '-', path.join(agents, 'claude-board.plist')], { encoding: 'utf8' });
    assert.equal(asJson.status, 0, asJson.stderr);
    assert.ok(!('CLAUDE_BOARD_REF_ROOTS' in JSON.parse(asJson.stdout).EnvironmentVariables), 'an explicit value must not land in the plist either');
    const chosenLauncherExec = path.join(refAppDir, 'claude-board.app', 'Contents', 'MacOS', 'claude-board');
    assert.ok(readFileSync(chosenLauncherExec).includes(Buffer.from(`${chosen}\0`, 'utf8')), 'the chosen roots must be compiled into the launcher instead');
  });


  await check('the log directory is owner-only (it carries whatever the daemon prints about boards)', async () => {
    assert.equal(statSync(logDir).mode & 0o777, 0o700);
  });

  // ADR.md entry 5: install.sh no longer installs `/grill` or any other
  // command file -- that whole step, and the hash-comparison guard that decided
  // whether to overwrite a user's edited copy, is gone. What used to be asserted here
  // (a fresh install writes the shipped file, an unmodified copy is updated when the
  // shipped copy changes, a user edit is never clobbered) had no mechanism left to test
  // it against, so it went with the step rather than surviving as dead assertions.

  await check("install.sh no longer ships a command file (ADR.md entry 5): no GRILL_SRC/COMMAND_FILE machinery remains", async () => {
    const installSrc = readFileSync(installScript, 'utf8');
    assert.doesNotMatch(installSrc, /GRILL_SRC/, 'install.sh must not resolve a commands/grill.md source path');
    assert.doesNotMatch(installSrc, /COMMAND_FILE/, 'install.sh must not resolve a command-file install target');
    assert.doesNotMatch(installSrc, /commands\/grill\.md/, 'install.sh must not reference commands/grill.md at all');
  });

  // --- the interpreter baked into the plist ------------------------------------
  //
  // `command -v node` on a machine using a
  // version manager resolves to a versioned directory (~/.nvm/versions/node/vX/bin),
  // and the next upgrade deletes it. launchd then points at a path that no longer
  // exists, which surfaces as "daemon is not reachable" in every session, with
  // nothing naming the cause. install.sh prefers a stable interpreter and says so.

  // ADR.md entry 11: the manual is the one file install.sh puts under ~/.claude, and it
  // is repo-owned rather than user-owned -- which is exactly what entry 5 refused for
  // `/grill`. The distinction the two checks below bind: this file is a copy, kept
  // byte-identical to the clone's, and an edit to the copy is overwritten rather than
  // detected and preserved. No hash record, no did-they-edit-it branch -- the machinery
  // entry 5 deleted stays deleted, and prose that quietly stops matching the shim is the
  // failure this step exists to prevent.
  await check('install copies the board manual into the skills directory, byte-identical to the clone\'s', async () => {
    assert.ok(existsSync(installedSkill), `install.sh must write ${installedSkill}`);
    const shipped = readFileSync(path.join(repoRoot, 'skills', 'claude-board', 'SKILL.md'), 'utf8');
    assert.equal(readFileSync(installedSkill, 'utf8'), shipped, 'the installed manual must be a byte-for-byte copy of the clone\'s');
  });

  // ADR.md entry 166: a session runs the track command from the skill's text alone, so the
  // copy names it as this Mac runs it, the pinned node and this clone's bin/track.mjs.
  await check('install writes the track skill with this Mac\'s track command in place of every @TRACK@, and the command it names runs', async () => {
    assert.ok(existsSync(installedTrackSkill), `install.sh must write ${installedTrackSkill}`);
    const installed = readFileSync(installedTrackSkill, 'utf8');
    const shipped = readFileSync(path.join(repoRoot, 'skills', 'track', 'SKILL.md'), 'utf8');
    const cmd = installed.match(/`(.+) show <key>`/)?.[1];
    assert.ok(cmd, 'the installed skill names its show command');
    assert.ok(cmd.includes(path.join(repoRoot, 'bin', 'track.mjs')), `the command is this clone's bin/track.mjs: ${cmd}`);
    assert.equal(installed, shipped.replaceAll('@TRACK@', cmd), 'the copy is the clone\'s with every @TRACK@ written in, and nothing else changed');
    const r = spawnSync('sh', ['-c', cmd], { encoding: 'utf8' });
    assert.equal(r.status, 64, `the named command must run on this Mac and answer its usage:\n${r.stderr}`);
    assert.match(r.stderr, /^usage: node bin\/track\.mjs set <key>/m);
  });

  await check('install.sh and uninstall.sh tell an installed skill copy by the same test, byte for byte: what the install writes the uninstall takes back', async () => {
    const block = src => src.match(/\n(# --- BEGIN installed-skill test .*?\n# --- END installed-skill test ---)\n/s)?.[1];
    const installBlock = block(readFileSync(installScript, 'utf8'));
    const uninstallBlock = block(readFileSync(uninstallScript, 'utf8'));
    assert.ok(installBlock && installBlock.includes('is_installed_skill()'), 'install.sh must still carry the installed-skill test where this can read it');
    assert.ok(uninstallBlock && uninstallBlock.includes('is_installed_skill()'), 'uninstall.sh must still carry the installed-skill test where this can read it');
    assert.equal(uninstallBlock, installBlock, 'the installed-skill test has drifted between the two scripts');
  });

  // The marker line is what makes a copy the install's (ADR.md entry 166), so an edit that
  // keeps it is still overwritten; the manual's older marker, from installs before
  // 2026-10-06, must upgrade the same way.
  await check('a reinstall overwrites an edited copy of the manual that carries its marker, the current one or the older one', async () => {
    const shipped = readFileSync(path.join(repoRoot, 'skills', 'claude-board', 'SKILL.md'), 'utf8');
    for (const marker of [
      "<!-- Copied by install.sh from the clone's skills/claude-board/SKILL.md; edit it there. -->",
      "<!-- Installed by claude-board's install.sh from skills/claude-board/SKILL.md in the clone.\n     Edits here are overwritten by the next install; change it in the clone instead. -->",
    ]) {
      writeFileSync(installedSkill, `---\nname: claude-board\n---\n\n${marker}\n\n# drifted\n`);
      const r = spawnSync('bash', [installScript], { env: { ...env, ...quietStubs('skill-overwrite') }, encoding: 'utf8' });
      assert.equal(r.status, 0, `stdout:\n${r.stdout}\nstderr:\n${r.stderr}`);
      assert.equal(readFileSync(installedSkill, 'utf8'), shipped, `an edited copy carrying ${marker.split('\n')[0]} must be replaced by the clone's`);
    }
  });

  // ADR.md entry 166: a personal skill that happens to share a shipped skill's name is the user's file,
  // not a copy of ours; the install leaves it in every destination, says so, and succeeds.
  await check('a personal skill named track, with no marker, is left byte for byte by the install in each destination, which warns and succeeds; a marked copy there is overwritten', async () => {
    const skills = path.join(workDir, 'skills-personal-track');
    const agentsSkills = path.join(workDir, 'agents-skills-personal-track');
    const targets = [path.join(skills, 'track', 'SKILL.md'), path.join(agentsSkills, 'track', 'SKILL.md')];
    const run = () => spawnSync('bash', [installScript], {
      env: { ...env, ...quietStubs('personal-track'), CLAUDE_BOARD_SKILLS_DIR: skills, CLAUDE_BOARD_AGENTS_SKILLS_DIR: agentsSkills },
      encoding: 'utf8',
    });
    const personal = '---\nname: track\ndescription: my own running log\n---\n\n# track\n\nLog the miles.\n';
    for (const target of targets) {
      mkdirSync(path.dirname(target), { recursive: true });
      writeFileSync(target, personal);
    }
    const r = run();
    assert.equal(r.status, 0, `a personal skill must not fail the install:\nstdout:\n${r.stdout}\nstderr:\n${r.stderr}`);
    for (const target of targets) {
      assert.equal(readFileSync(target, 'utf8'), personal, `${target} must be left byte for byte`);
      const shown = path.relative(workDir, target);
      assert.match(r.stderr, new RegExp(`skills.*${shown.replaceAll('.', '\\.')} alone`), `the install must warn naming ${target}:\n${r.stderr}`);
    }
    assert.match(r.stderr, /move it away and run \.\/install\.sh again/, 'and say what to do');
    assert.ok(existsSync(path.join(skills, 'claude-board', 'SKILL.md')), 'the manual beside it still installs');

    const ours = readFileSync(installedTrackSkill, 'utf8');
    for (const target of targets) {
      writeFileSync(target, "<!-- Copied by install.sh from the clone's skills/track/SKILL.md, an older copy. -->\n");
    }
    const again = run();
    assert.equal(again.status, 0, `stdout:\n${again.stdout}\nstderr:\n${again.stderr}`);
    for (const target of targets) {
      assert.equal(readFileSync(target, 'utf8'), ours, `the marked copy at ${target} must be overwritten with this install's`);
    }
  });

  await check('a missing manual warns without failing the install', async () => {
    // The daemon and the registration are the install. A clone with no skills/ directory
    // (an old checkout, a partial copy) must still produce a working board.
    const emptyClone = path.join(workDir, 'clone-without-skill');
    mkdirSync(emptyClone, { recursive: true });
    for (const entry of ['bin', 'src', 'package.json']) {
      cpSync(path.join(repoRoot, entry), path.join(emptyClone, entry), { recursive: true });
    }
    cpSync(installScript, path.join(emptyClone, 'install.sh'));
    const r = spawnSync('bash', [path.join(emptyClone, 'install.sh')], {
      env: { ...env, ...quietStubs('skill-missing'), CLAUDE_BOARD_SKILLS_DIR: path.join(workDir, 'skills-missing') },
      encoding: 'utf8',
    });
    assert.equal(r.status, 0, `a clone with no manual must still install:\nstdout:\n${r.stdout}\nstderr:\n${r.stderr}`);
    // Styled as a warned "skills" step now rather than a literal "warning:" line -- the
    // glyph and colour carry that now, so this checks the step is warned and named, not
    // the word itself.
    assert.match(r.stderr, /skills.*skills\/claude-board\/SKILL\.md is missing/s, 'a missing manual must be announced, not silent');
    assert.match(r.stderr, /skills.*skills\/track\/SKILL\.md is missing/s, 'and so must a missing track skill');
  });


  // --- uninstall ----------------------------------
  //
  // Runs against the SAME workDir/env the two install() runs at the top of this file
  // used, deliberately last: the launchd job, the plist, the MCP registration and the
  // still-unmodified command file they installed all still exist at this point, so
  // "removes what install put there" is checked against real state rather than a
  // freshly-faked one. Nothing above this point re-reads claudeLog/claudeState/
  // launchctlLog/launchctlState for counting, so appending more invocations here is safe.

  // Dropped beside the manual before uninstall runs, so the assertion below can tell
  // "removed the file we wrote" from "removed the directory it happened to sit in".
  const neighbourSkillFile = path.join(skillsDir, 'claude-board', 'notes.md');
  const neighbourSkillContent = 'mine, not the installer\'s\n';
  mkdirSync(path.dirname(neighbourSkillFile), { recursive: true });
  writeFileSync(neighbourSkillFile, neighbourSkillContent);

  const uninstallResult = spawnSync('bash', [uninstallScript], { env, encoding: 'utf8' });

  await check('uninstall exits 0', async () => {
    assert.equal(uninstallResult.status, 0, `stdout:\n${uninstallResult.stdout}\nstderr:\n${uninstallResult.stderr}`);
  });

  await check('uninstall removes the plist', async () => {
    assert.ok(!existsSync(plistPath), 'the plist must be gone after uninstall');
  });

  await check('uninstall removes the launcher bundle and its build record', async () => {
    // install.sh authored this bundle outright, so unlike the store, the secret and the
    // logs it is uninstall's to take away -- leaving a signed launchd binary in
    // ~/Applications pointing at a daemon that is gone is the kind of leftover
    // uninstall exists to prevent.
    assert.ok(!existsSync(path.join(appDir, 'claude-board.app')), 'the launcher bundle must be gone after uninstall');
    assert.ok(!existsSync(path.join(path.dirname(secretFile), 'launcher.stamp')), 'the stamp recording what it was built from must go with it');
    // The TCC entry it may have left in System Settings cannot be removed by any
    // script, so the one honest thing to do is say so.
    assert.match(uninstallResult.stdout, /Privacy & Security/, 'uninstall must tell the user about the settings entry it cannot remove');
  });

  await check('uninstall removes the skills it installed, and only those', async () => {
    // Symmetric with the launcher bundle above: what install.sh authored at that path,
    // uninstall takes back. The directory itself is not this repo's, so a neighbour file
    // must survive -- and does, because the rmdir is the non-forcing kind.
    assert.ok(!existsSync(installedSkill), 'the installed manual must be gone after uninstall');
    assert.ok(!existsSync(path.dirname(installedTrackSkill)), 'the installed track skill and its emptied folder must be gone after uninstall');
    assert.ok(existsSync(neighbourSkillFile), 'a file the user put beside it must survive');
    assert.equal(readFileSync(neighbourSkillFile, 'utf8'), neighbourSkillContent, 'and be untouched');
  });

  await check('uninstall removes the MCP registration', async () => {
    const state = existsSync(claudeState) ? JSON.parse(readFileSync(claudeState, 'utf8')) : {};
    assert.ok(!('claude-board' in state), 'the MCP registration must be removed');
  });

  await check('uninstall removes the codex registration, the OpenCode entry and the Codex copy of the manual', async () => {
    const state = existsSync(codexState) ? JSON.parse(readFileSync(codexState, 'utf8')) : {};
    assert.ok(!('claude-board' in state), 'the codex registration must be removed');
    const cfg = JSON.parse(readFileSync(opencodeConfig, 'utf8'));
    assert.ok(!cfg.mcp || !('claude-board' in cfg.mcp), 'the OpenCode entry must be removed');
    assert.equal(cfg.$schema, 'https://opencode.ai/config.json', 'and the file, which is OpenCode\'s, stays');
    assert.ok(!existsSync(installedAgentsSkill), 'the ~/.agents/skills copy must be gone');
    assert.ok(!existsSync(installedAgentsTrackSkill), 'and so must its copy of the track skill');
    assert.match(uninstallResult.stdout, /removed from claude, codex, opencode$/m, `one mcp line naming every client:\n${uninstallResult.stdout}`);
  });

  await check('uninstall leaves the store untouched -- directory and contents survive', async () => {
    // This is the brief's OTHER headline assertion, alongside the modified-file
    // refusal above. (Ablation: an uninstall.sh that `rm -rf`s CLAUDE_BOARD_HOME "to
    // clean up after itself" makes both of these fail -- and per the brief, an
    // uninstall that silently destroys a review archive is a far worse bug than one
    // that leaves too much.)
    assert.ok(existsSync(storeDir), 'the store directory must still exist after uninstall');
    assert.ok(existsSync(storeBoardFile), 'a board file in the store must survive uninstall');
    assert.equal(readFileSync(storeBoardFile, 'utf8'), storeBoardContent, 'the store content must be byte-for-byte untouched');
  });

  await check('uninstall removes pomodoro.json by exact name and nothing else in the store (ADR.md entry 8)', async () => {
    // The other half of the same brief, pointed the other way: pomodoro.json is
    // configuration this repo authored, not review history, so it is the ONE file in
    // the store uninstall.sh is supposed to take back. (Ablation: reverting the step
    // 2b block in uninstall.sh leaves this file behind and fails the first assertion;
    // reverting it to `rm -rf "$STORE_DIR"` instead would fail the store-survival
    // check just above, which is the point of testing both directions.)
    assert.ok(!existsSync(pomodoroFile), 'pomodoro.json must be gone after uninstall');
    // And the removal must have been surgical -- the board file one directory over,
    // asserted again here rather than trusted from the check above, so this check
    // alone still catches a regression that deletes the whole store to get rid of
    // pomodoro.json.
    assert.ok(existsSync(storeBoardFile), 'removing pomodoro.json must not take boards/ with it');
    assert.equal(readFileSync(storeBoardFile, 'utf8'), storeBoardContent, 'and must not modify what it did not remove');
  });

  await check('uninstall names what it deliberately left behind: the store, the secret and the logs, by path', async () => {
    assert.ok(uninstallResult.stdout.includes(storeDir), 'must name the store path');
    assert.ok(uninstallResult.stdout.includes(secretFile), 'must name the secret path');
    assert.ok(uninstallResult.stdout.includes(logDir), 'must name the logs path');
    // The carry-forward records are choices, not residue, so they survive -- and a record
    // that survives unnamed is the residue this summary exists to prevent. The port joined
    // them when it became a carried choice of its own.
    for (const record of ['ref_roots', 'port']) {
      const p = path.join(path.dirname(secretFile), record);
      assert.ok(existsSync(p), `setup sanity: install.sh must have written ${record}`);
      assert.ok(uninstallResult.stdout.includes(p), `must name the ${record} record it left in place`);
    }
    assert.ok(existsSync(awayFile), 'the away setting stays as the secret does');
    assert.ok(uninstallResult.stdout.includes(awayFile), 'and is named');
    assert.ok(uninstallResult.stdout.includes('tailscale serve --https=443 off'), 'with how to turn off the forwarder that outlives the board');
  });

  await check('uninstall prints through the same checklist vocabulary as install, and the keep-list still prints in full', async () => {
    // The install side of this criterion is proven where install.sh's own step lines are
    // asserted; this is uninstall's half. Each step this script performs must print
    // through the shared fence -- a ticked, two-space-indented, glyph-then-padded-name
    // line -- rather than falling back to a bare `==>` line the way every step used to.
    // `cleanup` (the stale serve_roots record) is deliberately excluded: this run's
    // fixture never plants that record, so the step is silent by design (see the
    // dedicated checks above for that case both ways).
    for (const step of ['job', 'plist', 'launcher', 'mcp', 'pomodoro', 'skills']) {
      assert.match(
        uninstallResult.stdout,
        new RegExp(`^  \\u2713  ${step}\\b`, 'm'),
        `the ${step} step must print through the shared checklist vocabulary (a ticked line), not a bare ==> line`,
      );
    }
    // The "left in place on purpose" list is the one thing the spec says must NOT
    // collapse the way the rest of the transcript does: full heading, every path, the
    // per-record loop, and both closing paragraphs, all still present.
    assert.match(uninstallResult.stdout, /left in place on purpose:/, 'the keep-list heading must survive');
    assert.ok(uninstallResult.stdout.includes(storeDir), 'the store path must still be named in full');
    assert.ok(uninstallResult.stdout.includes(secretFile), 'the secret path must still be named in full');
    assert.ok(uninstallResult.stdout.includes(logDir), 'the logs path must still be named in full');
    assert.match(uninstallResult.stdout, /Privacy & Security/, 'the Privacy & Security paragraph must survive');
    assert.match(uninstallResult.stdout, /SessionStart hook snippet/, 'the settings.json paragraph must survive');
  });

  await check('uninstall resolves a custom store from the board_home record rather than the default path', async () => {
    // #26: uninstall.sh read CLAUDE_BOARD_HOME from the environment only, so a machine
    // installed with a custom store -- recorded by install.sh precisely so a later run in a
    // clean shell can find it -- got its pomodoro.json left behind AND was told the DEFAULT
    // directory was "your review history", pointing the reader at a folder that is not theirs.
    const home = fakeHomeUnderWorkDir('uninstall-custom-store-');
    const secretDir = path.join(home, 'config', 'claude-board');
    mkdirSync(secretDir, { recursive: true, mode: 0o700 });
    const customStore = path.join(home, 'Elsewhere', 'boards');
    mkdirSync(path.join(customStore, 'boards'), { recursive: true });
    const keeper = path.join(customStore, 'boards', 'keep.json');
    const keeperContent = JSON.stringify({ id: 'keep', title: 'review history that must survive' });
    writeFileSync(keeper, keeperContent);
    const pomodoro = path.join(customStore, 'pomodoro.json');
    writeFileSync(pomodoro, JSON.stringify({ deadline: 1, cycles: 0 }));
    writeFileSync(path.join(secretDir, 'board_home'), customStore);

    const uEnv = {
      ...env,
      ...quietStubs('uninstall-custom-store'),
      HOME: home,
      CLAUDE_BOARD_LAUNCH_AGENTS_DIR: path.join(home, 'LaunchAgents'),
      CLAUDE_BOARD_LOG_DIR: path.join(home, 'Logs'),
      CLAUDE_BOARD_APP_DIR: path.join(home, 'Applications'),
      CLAUDE_BOARD_SKILLS_DIR: path.join(home, 'skills'),
      CLAUDE_BOARD_SECRET_FILE: path.join(secretDir, 'secret'),
    };
    // The whole point: the shell running the uninstall never says where the store is.
    delete uEnv.CLAUDE_BOARD_HOME;

    const r = spawnSync('bash', [uninstallScript], { env: uEnv, encoding: 'utf8' });
    assert.equal(r.status, 0, `stdout:\n${r.stdout}\nstderr:\n${r.stderr}`);
    assert.ok(!existsSync(pomodoro), 'the timer document in the CUSTOM store must be removed');
    assert.ok(existsSync(keeper), 'and the review history beside it must survive');
    assert.equal(readFileSync(keeper, 'utf8'), keeperContent, 'byte for byte');
    assert.ok(r.stdout.includes(customStore), 'the summary must name the store the user actually has');
    assert.ok(
      !r.stdout.includes(path.join(home, 'Library', 'Application Support', 'claude-board')),
      'and must not name the default one it does not use',
    );
  });

  // ADR.md entry 166: only a copy carrying the install's marker is the uninstall's to take back.
  await check('uninstall leaves a personal skill named track in each destination, says so, and removes the marked copies beside it', async () => {
    const home = fakeHomeUnderWorkDir('uninstall-personal-track-');
    const skills = path.join(home, 'skills');
    const agentsSkills = path.join(home, 'agents-skills');
    const personal = '---\nname: track\ndescription: my own running log\n---\n\n# track\n\nLog the miles.\n';
    const personalFiles = [path.join(skills, 'track', 'SKILL.md'), path.join(agentsSkills, 'track', 'SKILL.md')];
    const marked = {
      [path.join(skills, 'claude-board', 'SKILL.md')]: readFileSync(path.join(repoRoot, 'skills', 'claude-board', 'SKILL.md'), 'utf8'),
      [path.join(agentsSkills, 'claude-board', 'SKILL.md')]: "<!-- Installed by claude-board's install.sh from skills/claude-board/SKILL.md in the clone.\n     Edits here are overwritten by the next install; change it in the clone instead. -->\n",
    };
    for (const [file, content] of [...personalFiles.map(f => [f, personal]), ...Object.entries(marked)]) {
      mkdirSync(path.dirname(file), { recursive: true });
      writeFileSync(file, content);
    }
    const r = spawnSync('bash', [uninstallScript], {
      env: {
        ...env,
        ...quietStubs('uninstall-personal-track'),
        HOME: home,
        CLAUDE_BOARD_LAUNCH_AGENTS_DIR: path.join(home, 'LaunchAgents'),
        CLAUDE_BOARD_LOG_DIR: path.join(home, 'Logs'),
        CLAUDE_BOARD_APP_DIR: path.join(home, 'Applications'),
        CLAUDE_BOARD_HOME: path.join(home, 'Store'),
        CLAUDE_BOARD_SECRET_FILE: path.join(home, 'config', 'claude-board', 'secret'),
        CLAUDE_BOARD_CHECKOUT_DIR: path.join(home, 'checkout'),
        CLAUDE_BOARD_SKILLS_DIR: skills,
        CLAUDE_BOARD_AGENTS_SKILLS_DIR: agentsSkills,
      },
      encoding: 'utf8',
    });
    assert.equal(r.status, 0, `stdout:\n${r.stdout}\nstderr:\n${r.stderr}`);
    for (const file of personalFiles) {
      assert.equal(readFileSync(file, 'utf8'), personal, `${file} must be left byte for byte`);
      assert.match(r.stdout, new RegExp(`skills.*left alone: not ours.*${file.replaceAll('.', '\\.')}`), `the uninstall must name ${file} as left:\n${r.stdout}`);
    }
    for (const file of Object.keys(marked)) {
      assert.ok(!existsSync(path.dirname(file)), `the marked copy ${file} and its emptied folder must be gone`);
    }
  });

  // ADR.md entry 5: install.sh no longer installs `/grill` or any other
  // command file, so uninstall.sh has nothing of its own to take back at
  // ~/.claude/commands -- deleting anything there now would mean destroying a file the
  // user owns, not one this repo put there. The old checks here (an unmodified command
  // file is removed, an edited one survives with its hash record, an orphaned hash
  // record is cleaned up) all tested the hash-comparison guard that shipped that
  // deletion; with the guard gone, what is left to prove is that uninstall.sh's own source
  // has no code path that could reach the old file. Read from the source, not run: the
  // commands-dir seam went with the step, so the old target is the real
  // ~/.claude/commands/grill.md, which no run of this suite may aim at.

  await check("uninstall.sh's own source carries no command-file removal machinery and names no commands/grill.md path", async () => {
    const uninstallSrc = readFileSync(uninstallScript, 'utf8');
    assert.doesNotMatch(uninstallSrc, /GRILL_SRC/, 'uninstall.sh must not reference a commands/grill.md source path');
    assert.doesNotMatch(uninstallSrc, /COMMAND_FILE/, 'uninstall.sh must not reference an installed command-file target');
    assert.doesNotMatch(uninstallSrc, /grill\.sha256/, 'uninstall.sh must not reference the retired hash record');
    assert.doesNotMatch(uninstallSrc, /commands\/grill\.md/, 'uninstall.sh must not name the file install.sh used to manage at all');
  });

  await check('uninstall is safe to run twice', async () => {
    const second = spawnSync('bash', [uninstallScript], { env, encoding: 'utf8' });
    assert.equal(second.status, 0, `a second uninstall must not fail\nstdout:\n${second.stdout}\nstderr:\n${second.stderr}`);
    // pomodoro.json is already gone from the run above -- the second run must say so
    // rather than erroring on a missing file, the same "already absent" idempotency
    // every other removal in uninstall.sh gets. Re-laid-out under the checklist: the
    // path now sits in its own dimmed column rather than glued onto the result text
    // with "at", so the two are asserted separately instead of as one contiguous phrase.
    assert.match(second.stdout, /no pomodoro state/, 'a second uninstall must report the timer file as already absent, not silently skip it');
    assert.ok(second.stdout.includes(pomodoroFile), 'and must still name the file it found absent');
    assert.doesNotMatch(second.stdout, /removed .*pomodoro\.json/, 'and must not claim to have removed it again');
  });

  await check('uninstall is safe to run on a machine with nothing installed', async () => {
    const freshWorkDir = mkdtempSync(path.join(tmpdir(), 'claude-board-uninstall-fresh-'));
    try {
      const freshEnv = {
        ...process.env,
        CLAUDE_BOARD_SECRET_FILE: path.join(freshWorkDir, 'config', 'claude-board', 'secret'),
        CLAUDE_BOARD_LAUNCH_AGENTS_DIR: path.join(freshWorkDir, 'LaunchAgents'),
        CLAUDE_BOARD_LOG_DIR: path.join(freshWorkDir, 'Logs'),
        // The seam this env object was missing, and the damage was not hypothetical:
        // uninstall.sh defaults APP_DIR to $HOME/Applications and `rm -rf`s the bundle
        // it finds there, so THIS check -- "safe to run on a machine with nothing
        // installed" -- deleted the real ~/Applications/claude-board.app of whoever ran
        // the suite. Their daemon then died with launchd's "Missing executable" (exit
        // 78, and a `kickstart` that hangs rather than saying why), and the TCC grant
        // pinned to that bundle's signature went with it. Observed on this machine
        // 2026-08-01. Every other seam was already here; this one is the only one that
        // reaches outside the temp dir when omitted, because it is the only one whose
        // fallback is a path the developer actually uses.
        CLAUDE_BOARD_APP_DIR: path.join(freshWorkDir, 'Applications'),
        // The second seam with that property: uninstall.sh defaults SKILLS_DIR to
        // $HOME/.claude/skills and removes the manual it finds there, so omitting this
        // deletes the real one. It did, on the first suite run after step 6 shipped.
        CLAUDE_BOARD_SKILLS_DIR: path.join(freshWorkDir, 'skills'),
        // The third: step 2e's default is the real plugin checkout under
        // ~/Library/Application Support, marker-gated but still not this suite's to
        // touch (audit 2026-08-12, the same seam class as the two above).
        CLAUDE_BOARD_CHECKOUT_DIR: path.join(freshWorkDir, 'checkout'),
        CLAUDE_BOARD_HOME: path.join(freshWorkDir, 'Store'),
        CLAUDE_BOARD_MCP_CMD: claudeStub, // still stubbed -- never touches the real `claude`
        // The fourth and fifth, added with the clients themselves (ADR.md entry 116):
        // `codex mcp remove` on the real CLI, and the real ~/.config/opencode/opencode.json
        // and ~/.agents/skills, all of which this script reaches for by default.
        CLAUDE_BOARD_CODEX_CMD: codexStub,
        CLAUDE_BOARD_OPENCODE_CONFIG_DIR: path.join(freshWorkDir, 'opencode'),
        CLAUDE_BOARD_AGENTS_SKILLS_DIR: path.join(freshWorkDir, 'agents-skills'),
        CLAUDE_BOARD_LAUNCHCTL_CMD: launchctlStub,
        STUB_CLAUDE_LOG: path.join(freshWorkDir, 'claude-invocations.log'),
        STUB_CLAUDE_STATE: path.join(freshWorkDir, 'claude-registrations.json'),
        STUB_CODEX_LOG: path.join(freshWorkDir, 'codex-invocations.log'),
        STUB_CODEX_STATE: path.join(freshWorkDir, 'codex-registrations.json'),
        STUB_LAUNCHCTL_LOG: path.join(freshWorkDir, 'launchctl-invocations.log'),
        STUB_LAUNCHCTL_STATE: path.join(freshWorkDir, 'launchctl-state.json'),
      };
      const r = spawnSync('bash', [uninstallScript], { env: freshEnv, encoding: 'utf8' });
      // (Ablation: an uninstall.sh that lets a failing `launchctl bootout`/`claude mcp
      // remove` propagate under `set -e` -- rather than branching on their exit code --
      // fails this on a machine that has never seen install.sh.)
      assert.equal(r.status, 0, `uninstall on a machine with nothing installed must still exit 0\nstdout:\n${r.stdout}\nstderr:\n${r.stderr}`);
      assert.ok(r.stdout.includes('tailscale serve --https=443 off'), 'an away turned off while Tailscale could not be asked leaves no setting, so the forwarder is named without one');
    } finally {
      rmSync(freshWorkDir, { recursive: true, force: true });
    }
  });
}

runInstallCheck('install', main);
