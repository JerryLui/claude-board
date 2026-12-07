// Install check: the reference roots and the store, carried forward across reinstalls
// and upgrades from older installs, and what a running daemon makes of them; then
// xml_escape's byte safety and an install whose daemon never answers.

import assert from 'node:assert/strict';
import { mkdtempSync, rmSync, writeFileSync, readFileSync, existsSync, readdirSync, mkdirSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { spawnSync, spawn } from 'node:child_process';
// The installer bakes the reference allowlist into the launcher, and that value is the
// only place the shipped default exists -- src/resolve.mjs reads an absent variable as an
// empty allowlist on purpose. Imported rather than copied so the two cannot drift.
import { DEFAULT_REF_ROOTS } from '../src/resolve.mjs';
import { check, freePort, repoRoot, waitForHealthy } from './support.mjs';
import { runInstallCheck, installScript, uninstallScript, workDir, healthPort, skillsDir, env, runInstall, fakeHomeUnderWorkDir, quietStubs } from './install-harness.mjs';

async function main() {
  // The cases below that run on the shared env reinstall over this, as they did over the
  // install the first install check makes, so each finds the bundle, secret and
  // registrations already in place.
  const baseline = runInstall();
  await check('a baseline install over this file\'s own temp root exits 0', async () => {
    assert.equal(baseline.status, 0, `stdout:\n${baseline.stdout}\nstderr:\n${baseline.stderr}`);
  });

  await check('a plist from before the record file existed is read once, as a migration, and then persisted', async () => {
    // Today's carry-forward mechanism (see the checks below) reads a record file next
    // to the secret rather than the plist, because the plist stops carrying these values
    // once a launcher bundle is in use. That would silently reset anyone who customised
    // CLAUDE_BOARD_REF_ROOTS before this change and has no record file yet -- so
    // install.sh still reads a pre-existing plist as a ONE-TIME migration, then writes
    // what it found into the record file so this branch never has to fire again.
    const agents = path.join(workDir, 'LaunchAgents-migrate');
    const migrateAppDir = path.join(workDir, 'Applications-migrate');
    const migrateSecretDir = path.join(workDir, 'config-migrate', 'claude-board');
    const migrateSecretFile = path.join(migrateSecretDir, 'secret');
    mkdirSync(agents, { recursive: true });
    mkdirSync(migrateSecretDir, { recursive: true });
    // A secret already on disk, so this run looks like the upgrade it is meant to
    // simulate rather than a fresh install, and a hand-written plist carrying a
    // customised CLAUDE_BOARD_REF_ROOTS in exactly the shape install.sh itself used to
    // write one -- with no ref_roots record file sitting beside the secret yet.
    writeFileSync(migrateSecretFile, 'c'.repeat(64), { mode: 0o600 });
    const preExisting = path.join(workDir, 'migrate-roots');
    writeFileSync(path.join(agents, 'claude-board.plist'), [
      '<?xml version="1.0" encoding="UTF-8"?>',
      '<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">',
      '<plist version="1.0">',
      '<dict>',
      '\t<key>Label</key><string>claude-board</string>',
      '\t<key>EnvironmentVariables</key>',
      '\t<dict>',
      '\t\t<key>CLAUDE_BOARD_PORT</key><string>7391</string>',
      `\t\t<key>CLAUDE_BOARD_REF_ROOTS</key><string>${preExisting}</string>`,
      '\t</dict>',
      '</dict>',
      '</plist>',
      '',
    ].join('\n'));

    const r = spawnSync('bash', [installScript], {
      env: {
        ...env,
        CLAUDE_BOARD_LAUNCH_AGENTS_DIR: agents,
        CLAUDE_BOARD_APP_DIR: migrateAppDir,
        CLAUDE_BOARD_LOG_DIR: path.join(workDir, 'Logs-migrate'),
        CLAUDE_BOARD_SECRET_FILE: migrateSecretFile,
        STUB_CLAUDE_LOG: path.join(workDir, 'claude-invocations-migrate.log'),
        STUB_CLAUDE_STATE: path.join(workDir, 'claude-registrations-migrate.json'),
        STUB_LAUNCHCTL_LOG: path.join(workDir, 'launchctl-invocations-migrate.log'),
        STUB_LAUNCHCTL_STATE: path.join(workDir, 'launchctl-state-migrate.json'),
      },
      encoding: 'utf8',
    });
    assert.equal(r.status, 0, `stdout:\n${r.stdout}\nstderr:\n${r.stderr}`);
    assert.match(r.stdout, /carried forward from .*\(migrated/, 'the migration must be announced, not silent');
    // ADR.md entry 36: a migrated plist value is carried-forward the same as a record
    // file's, so it gets the identical treatment -- widened by whichever current default
    // it is missing. `preExisting` names none of DEFAULT_REF_ROOTS, so every default is
    // appended, and the widen is announced on the same run.
    const widenedRoots = `${preExisting}:${DEFAULT_REF_ROOTS.map(r => path.join(process.env.HOME, r.slice(2))).join(':')}`;
    assert.equal(readFileSync(path.join(migrateSecretDir, 'ref_roots'), 'utf8'), widenedRoots, 'the pre-existing plist value must be persisted into the new record file, widened by the current defaults it was missing');
    assert.match(r.stdout, /widened by the current defaults/, 'the widen must be printed, not silent');
    const launcherBytes = readFileSync(path.join(migrateAppDir, 'claude-board.app', 'Contents', 'MacOS', 'claude-board'));
    assert.ok(launcherBytes.includes(Buffer.from(`${widenedRoots}\0`, 'utf8')), 'and actually baked into the launcher, not just recorded');
  });

  await check('an upgrade widens a carried-forward record by whichever current default it is missing, and leaves everything else the operator narrowed alone', async () => {
    // ADR.md entry 36. install.sh used to carry a narrowed record forward unconditionally
    // and forever, which is exactly how a record written before `~/Documents/renders`
    // joined DEFAULT_REF_ROOTS stayed short of it on every later upgrade -- every artifact
    // a page board would show failed to resolve, on a machine that installed cleanly, with
    // nothing on screen saying why. The fix: a carried-forward record is checked against
    // today's defaults on every run, and any default it is missing is added back in and
    // named on screen. Narrowing still works, but only for directories the current
    // defaults do not name -- an operator who wants a genuinely short list now has to keep
    // asserting it with CLAUDE_BOARD_REF_ROOTS rather than relying on the record's
    // inertia (SECURITY.md).
    const agents = path.join(workDir, 'LaunchAgents-upgrade');
    const upgradeAppDir = path.join(workDir, 'Applications-upgrade');
    const upgradeSecretDir = path.join(workDir, 'config-upgrade', 'claude-board');
    const upgradeEnv = {
      ...env,
      CLAUDE_BOARD_LAUNCH_AGENTS_DIR: agents,
      CLAUDE_BOARD_APP_DIR: upgradeAppDir,
      CLAUDE_BOARD_LOG_DIR: path.join(workDir, 'Logs-upgrade'),
      CLAUDE_BOARD_SECRET_FILE: path.join(upgradeSecretDir, 'secret'),
      STUB_CLAUDE_LOG: path.join(workDir, 'claude-invocations-upgrade.log'),
      STUB_CLAUDE_STATE: path.join(workDir, 'claude-registrations-upgrade.json'),
      STUB_LAUNCHCTL_LOG: path.join(workDir, 'launchctl-invocations-upgrade.log'),
      STUB_LAUNCHCTL_STATE: path.join(workDir, 'launchctl-state-upgrade.json'),
    };
    const recordFile = path.join(upgradeSecretDir, 'ref_roots');
    const rootsNow = () => readFileSync(recordFile, 'utf8');
    const launcherExec = path.join(upgradeAppDir, 'claude-board.app', 'Contents', 'MacOS', 'claude-board');
    const bakedIn = value => readFileSync(launcherExec).includes(Buffer.from(`${value}\0`, 'utf8'));
    const defaultRoots = DEFAULT_REF_ROOTS.map(r => path.join(process.env.HOME, r.slice(2)));
    const customOnly = path.join(workDir, 'roots-custom-only');

    // 1. The operator narrows to a record that names none of today's defaults -- exactly
    //    the shape a pre-`~/Documents/renders` record has, or any deliberately narrow one.
    const narrowed = spawnSync('bash', [installScript], {
      env: { ...upgradeEnv, CLAUDE_BOARD_REF_ROOTS: customOnly }, encoding: 'utf8',
    });
    assert.equal(narrowed.status, 0, `stdout:\n${narrowed.stdout}\nstderr:\n${narrowed.stderr}`);
    assert.equal(rootsNow(), customOnly, 'an explicit value must be recorded exactly as given');

    // 2. ...and a plain upgrade (no env var -- the ordinary `git pull && ./install.sh`)
    //    carries the custom directory forward AND adds back every default it is missing.
    //    It must NOT stay narrowed to just the custom directory (criterion 13).
    const upgraded = spawnSync('bash', [installScript], { env: upgradeEnv, encoding: 'utf8' });
    assert.equal(upgraded.status, 0, `stdout:\n${upgraded.stdout}\nstderr:\n${upgraded.stderr}`);
    const widenedValue = `${customOnly}:${defaultRoots.join(':')}`;
    assert.equal(rootsNow(), widenedValue, 'the custom directory must survive, and every current default must be appended');
    assert.match(upgraded.stdout, /widened by the current defaults/, 'the widen must be printed, not silent -- the print is load-bearing (ADR.md entry 36)');
    for (const dir of defaultRoots) {
      assert.ok(upgraded.stdout.includes(dir), `the printed line must name what it widened, including ${dir}`);
    }
    assert.ok(bakedIn(widenedValue), 'the widened roots must be compiled into the rebuilt launcher, not just recorded');

    // 3. ...and a SECOND plain upgrade must not widen again: the record already names
    //    every default, so there is nothing left to add and nothing to print.
    const reupgraded = spawnSync('bash', [installScript], { env: upgradeEnv, encoding: 'utf8' });
    assert.equal(reupgraded.status, 0, `stdout:\n${reupgraded.stdout}\nstderr:\n${reupgraded.stderr}`);
    assert.equal(rootsNow(), widenedValue, 'a record that already names every default must not grow further');
    assert.doesNotMatch(reupgraded.stdout, /widened by the current defaults/, 'nothing left to widen means nothing printed');

    // 4. ...while an explicit value still wins over the carried-forward one outright, with
    //    NO widening applied to it -- an operator who just set the variable meant exactly
    //    what they typed, empty included.
    const explicit = path.join(workDir, 'roots-explicit-only');
    const rewidened = spawnSync('bash', [installScript], {
      env: { ...upgradeEnv, CLAUDE_BOARD_REF_ROOTS: explicit }, encoding: 'utf8',
    });
    assert.equal(rewidened.status, 0, `stdout:\n${rewidened.stdout}\nstderr:\n${rewidened.stderr}`);
    assert.equal(rootsNow(), explicit, 'an explicit value must not be widened by the defaults');
    assert.ok(bakedIn(explicit), 'and must reach the rebuilt launcher exactly as given');

    const emptied = spawnSync('bash', [installScript], {
      env: { ...upgradeEnv, CLAUDE_BOARD_REF_ROOTS: '' }, encoding: 'utf8',
    });
    assert.equal(emptied.status, 0, `stdout:\n${emptied.stdout}\nstderr:\n${emptied.stderr}`);
    assert.equal(rootsNow(), '', 'an explicitly empty value must be honoured as empty, not widened');

    // 5. ...and whichever of the runs happened, the resolved value is on screen, and the
    //    plist itself never carries this value at all, now that a launcher bundle is in
    //    use. The boundary moving is exactly the thing that must never be silent.
    for (const r of [narrowed, upgraded, reupgraded, rewidened, emptied]) {
      assert.match(r.stdout, /reference roots:/, 'the install summary must name the resolved roots');
    }
    assert.match(upgraded.stdout, /carried forward from/, 'and say where a carried-forward value came from');
    const asJson = spawnSync('plutil', ['-convert', 'json', '-o', '-', path.join(agents, 'claude-board.plist')], { encoding: 'utf8' });
    assert.equal(asJson.status, 0, asJson.stderr);
    assert.ok(!('CLAUDE_BOARD_REF_ROOTS' in JSON.parse(asJson.stdout).EnvironmentVariables));
  });

  await check('the roots install.sh resolves and records confine a RUNNING daemon, not just its own printout', async () => {
    // The check above this one asserts the plist does NOT contain the key any more,
    // and the migration check proves the record file gets the right bytes -- both are
    // structurally the same shape as the old WatchPaths assertion: a green check sitting
    // on top of a dead mechanism, if nothing then reads that record file back and
    // enforces it. (Stated here rather than cited: the WatchPaths QUIRKS.md entry that
    // carried that phrase went when the mechanism did, and has no successor.)
    // So this one runs install.sh for real, reads back
    // exactly what it persisted into the record file (the plist no longer carries this
    // value at all -- see above), and hands THAT to a real bin/daemon.mjs, asking it to
    // resolve two references over its own gated HTTP route: one inside the configured
    // root and one outside every root.
    //
    // What this does NOT cover: bin/launcher.c actually delivering that same value at
    // runtime while filtering everything else out of a poisoned parent environment --
    // that half of the chain is proven separately, in full isolation, by
    // test/check-launcher-env.mjs, which compiles the real launcher against a stub
    // daemon rather than running the production one against a live port.
    const rootDir = path.join(workDir, 'live-root');
    const outsideDir = path.join(workDir, 'live-outside');
    const projectDir = path.join(workDir, 'live-project');
    for (const d of [rootDir, outsideDir, projectDir]) mkdirSync(d, { recursive: true });
    const allowed = path.join(rootDir, 'SKILL.md');
    const forbidden = path.join(outsideDir, 'private.md');
    writeFileSync(allowed, 'CONTENT-INSIDE-THE-CONFIGURED-ROOT\n', 'utf8');
    writeFileSync(forbidden, 'CONTENT-OUTSIDE-EVERY-ROOT\n', 'utf8');

    const agents = path.join(workDir, 'LaunchAgents-live');
    const liveSecretDir = path.join(workDir, 'config-live', 'claude-board');
    const r = spawnSync('bash', [installScript], {
      env: {
        ...env,
        CLAUDE_BOARD_REF_ROOTS: rootDir,
        CLAUDE_BOARD_LAUNCH_AGENTS_DIR: agents,
        CLAUDE_BOARD_LOG_DIR: path.join(workDir, 'Logs-live'),
        CLAUDE_BOARD_SECRET_FILE: path.join(liveSecretDir, 'secret'),
        STUB_CLAUDE_LOG: path.join(workDir, 'claude-invocations-live.log'),
        STUB_CLAUDE_STATE: path.join(workDir, 'claude-registrations-live.json'),
        STUB_LAUNCHCTL_LOG: path.join(workDir, 'launchctl-invocations-live.log'),
        STUB_LAUNCHCTL_STATE: path.join(workDir, 'launchctl-state-live.json'),
      },
      encoding: 'utf8',
    });
    assert.equal(r.status, 0, `stdout:\n${r.stdout}\nstderr:\n${r.stderr}`);

    const recordedRoots = readFileSync(path.join(liveSecretDir, 'ref_roots'), 'utf8');
    assert.equal(recordedRoots, rootDir, 'install.sh must persist exactly the roots it resolved');

    const asJson = spawnSync('plutil', ['-convert', 'json', '-o', '-', path.join(agents, 'claude-board.plist')], { encoding: 'utf8' });
    assert.equal(asJson.status, 0, asJson.stderr);
    assert.ok(!('CLAUDE_BOARD_REF_ROOTS' in JSON.parse(asJson.stdout).EnvironmentVariables), 'the plist itself must not carry this value');

    const daemon = await spawnDaemonWithEnv({ CLAUDE_BOARD_REF_ROOTS: recordedRoots });
    try {
      // TWO posts, not one: since ADR.md entry 112 a reference that does not resolve
      // refuses the whole post it rode in on, so a single post carrying the allowed and
      // the forbidden reference together would prove only that the forbidden one refused
      // both. Split, each half still proves what it always did -- the recorded root is
      // really in force, and it is the ONLY thing it widened.
      const post = blocks => fetch(`http://127.0.0.1:${daemon.port}/api/board`, {
        method: 'POST',
        headers: { 'content-type': 'application/json', 'x-claude-board-secret': daemon.secret },
        body: JSON.stringify({ title: 'recorded roots round trip', cwd: projectDir, blocks }),
      });

      const posted = await post([{ kind: 'markdown', source: { path: allowed } }]);
      const postedBody = await posted.text(); // read once: the failure message needs it too
      assert.equal(posted.status, 200, postedBody);
      const { boardId } = JSON.parse(postedBody);

      const page = await fetch(`http://127.0.0.1:${daemon.port}/b/${boardId}`, {
        headers: { 'x-claude-board-secret': daemon.secret },
      });
      assert.equal(page.status, 200);
      const html = await page.text();
      assert.ok(
        html.includes('CONTENT-INSIDE-THE-CONFIGURED-ROOT'),
        'the root install.sh resolved and recorded must be an allowlisted root in the running daemon',
      );

      const refusedPost = await post([{ kind: 'markdown', source: { path: forbidden } }]);
      const refusedBody = await refusedPost.text();
      assert.equal(refusedPost.status, 400, `a reference outside every root must refuse the post: ${refusedBody}`);
      const refusedError = JSON.parse(refusedBody).error;
      assert.ok(
        refusedError.startsWith(`refusing reference ${forbidden}: it does not resolve inside the boundary.`),
        `and say so in the boundary refusal, got: ${refusedError}`,
      );
      assert.ok(
        refusedError.includes(rootDir),
        'the refusal names the roots actually in force, which is what makes it actionable',
      );
      assert.ok(!refusedError.includes('CONTENT-OUTSIDE-EVERY-ROOT'), 'and never the content it refused to read');

      // Nothing was stored for it: the store holds exactly the one board the allowed
      // post wrote, and its page is the only page there is.
      const boards = readdirSync(path.join(daemon.home, 'boards')).filter(f => !f.includes('.tmp-')).sort();
      assert.deepEqual(boards, [`${boardId}.json`], 'the refused post must write no board document');
      // `.html` only: pages/ also holds the shared style/script assets every render
      // links to (src/assets.mjs), which have nothing to do with what was posted.
      const pages = readdirSync(path.join(daemon.home, 'pages')).filter(f => f.endsWith('.html')).sort();
      assert.deepEqual(pages, [`${boardId}.html`], 'and no page');
      // ...and the widened root is the ONLY thing it widened: the forbidden content
      // never reaches ANY page the daemon has written or serves.
      for (const f of pages) {
        assert.ok(
          !readFileSync(path.join(daemon.home, 'pages', f), 'utf8').includes('CONTENT-OUTSIDE-EVERY-ROOT'),
          `content outside every root reached ${f}`,
        );
      }
      assert.ok(
        !html.includes('CONTENT-OUTSIDE-EVERY-ROOT'),
        'and it must be the ONLY thing it widened -- a reference outside every root is still refused',
      );
    } finally {
      daemon.cleanup();
    }
  });

  await check('posting a rendered artifact from ~/Documents/renders resolves on an install upgraded from an older one', async () => {
    // ADR.md entry 36's actual consequence, end to end. A machine installed before
    // `~/Documents/renders` joined DEFAULT_REF_ROOTS carries a record naming only the
    // three `~/.claude` directories -- exactly what install.sh itself used to write. Left
    // alone, that record would silently keep missing the render directory forever, on
    // every future `git pull && ./install.sh`, and every artifact a page board tries to
    // show would come back a "cannot read" error card despite the install looking clean.
    const fakeHome = fakeHomeUnderWorkDir('claude-board-oldrecord-');
    try {
      const secretDir = path.join(fakeHome, 'config', 'claude-board');
      mkdirSync(secretDir, { recursive: true, mode: 0o700 });
      // The pre-upgrade record: an old install's three directories, missing the render
      // default entirely -- written directly, standing in for whatever an install run
      // before this change actually left on disk.
      const oldRecord = ['skills', 'commands', 'agents'].map(d => path.join(fakeHome, '.claude', d)).join(':');
      writeFileSync(path.join(secretDir, 'ref_roots'), oldRecord);

      const rendersDir = path.join(fakeHome, 'Documents', 'renders');
      mkdirSync(rendersDir, { recursive: true });
      const artifact = path.join(rendersDir, 'report.html');
      writeFileSync(artifact, 'RENDERED-ARTIFACT-FROM-RENDERS-DIR\n', 'utf8');

      const projectDir = path.join(fakeHome, 'project');
      mkdirSync(projectDir, { recursive: true });

      const hEnv = {
        ...env,
        HOME: fakeHome,
        CLAUDE_BOARD_LAUNCH_AGENTS_DIR: path.join(fakeHome, 'LaunchAgents'),
        CLAUDE_BOARD_LOG_DIR: path.join(fakeHome, 'Logs'),
        CLAUDE_BOARD_APP_DIR: path.join(fakeHome, 'Applications'),
        CLAUDE_BOARD_HOME: path.join(fakeHome, 'Store'),
        CLAUDE_BOARD_SECRET_FILE: path.join(secretDir, 'secret'),
        STUB_CLAUDE_LOG: path.join(fakeHome, 'claude-invocations.log'),
        STUB_CLAUDE_STATE: path.join(fakeHome, 'claude-registrations.json'),
        STUB_CODEX_LOG: path.join(fakeHome, 'codex-invocations.log'),
        STUB_CODEX_STATE: path.join(fakeHome, 'codex-registrations.json'),
        CLAUDE_BOARD_OPENCODE_CONFIG_DIR: path.join(fakeHome, 'opencode'),
        CLAUDE_BOARD_AGENTS_SKILLS_DIR: path.join(fakeHome, 'agents-skills'),
        STUB_LAUNCHCTL_LOG: path.join(fakeHome, 'launchctl-invocations.log'),
        STUB_LAUNCHCTL_STATE: path.join(fakeHome, 'launchctl-state.json'),
      };
      delete hEnv.CLAUDE_BOARD_REF_ROOTS; // the upgrade run must carry the record forward, not take an explicit value

      // The upgrade: no CLAUDE_BOARD_REF_ROOTS set, a pre-existing record on disk --
      // exactly `git pull && ./install.sh` on a machine installed some time ago.
      const upgraded = spawnSync('bash', [installScript], { env: hEnv, encoding: 'utf8' });
      assert.equal(upgraded.status, 0, `stdout:\n${upgraded.stdout}\nstderr:\n${upgraded.stderr}`);
      assert.match(upgraded.stdout, /widened by the current defaults/, 'the upgrade must announce widening the missing default');

      const recordedRoots = readFileSync(path.join(secretDir, 'ref_roots'), 'utf8');
      assert.ok(recordedRoots.split(':').includes(rendersDir), 'the widened record must include the render directory');

      // And the consequence found in use: a real daemon started with exactly that
      // widened, recorded value can now resolve a reference INTO the render directory,
      // which the pre-upgrade record could never have allowed.
      const daemon = await spawnDaemonWithEnv({ CLAUDE_BOARD_REF_ROOTS: recordedRoots });
      try {
        const posted = await fetch(`http://127.0.0.1:${daemon.port}/api/board`, {
          method: 'POST',
          headers: { 'content-type': 'application/json', 'x-claude-board-secret': daemon.secret },
          body: JSON.stringify({
            title: 'artifact posted after an upgrade',
            cwd: projectDir,
            blocks: [{ kind: 'markdown', source: { path: artifact } }],
          }),
        });
        const postedBody = await posted.text();
        assert.equal(posted.status, 200, postedBody);
        const { boardId } = JSON.parse(postedBody);

        const page = await fetch(`http://127.0.0.1:${daemon.port}/b/${boardId}`, {
          headers: { 'x-claude-board-secret': daemon.secret },
        });
        assert.equal(page.status, 200);
        const html = await page.text();
        assert.ok(
          html.includes('RENDERED-ARTIFACT-FROM-RENDERS-DIR'),
          'the artifact must resolve on an install upgraded from an older one, not only on a fresh install',
        );
        assert.ok(!html.includes('cannot read'), 'no unresolved-reference error card');
      } finally {
        daemon.cleanup();
      }
    } finally {
      rmSync(fakeHome, { recursive: true, force: true });
    }
  });

  await check('upgrading removes the serve-root record an older install wrote, leaving no trace of it', async () => {
    // ADR.md entry 38: `/file/`, CLAUDE_BOARD_SERVE_ROOTS and its allowlist are deleted
    // outright. A machine installed before this change has a `serve_roots` file sitting
    // next to its secret that nothing will ever read again -- install.sh's job is to take
    // it away on the very next run, the same way it already does for a BOARD_HOME record
    // nobody chose (the `rm -f` beside the ref/board-home persistence step).
    const fakeHome = fakeHomeUnderWorkDir('claude-board-serveroots-');
    try {
      const secretDir = path.join(fakeHome, 'config', 'claude-board');
      mkdirSync(secretDir, { recursive: true, mode: 0o700 });
      const staleRecord = path.join(secretDir, 'serve_roots');
      writeFileSync(staleRecord, path.join(fakeHome, 'Documents', 'renders'));
      assert.ok(existsSync(staleRecord), 'the fixture must actually plant the stale record before the real assertion');

      const hEnv = {
        ...env,
        HOME: fakeHome,
        CLAUDE_BOARD_LAUNCH_AGENTS_DIR: path.join(fakeHome, 'LaunchAgents'),
        CLAUDE_BOARD_LOG_DIR: path.join(fakeHome, 'Logs'),
        CLAUDE_BOARD_APP_DIR: path.join(fakeHome, 'Applications'),
        CLAUDE_BOARD_HOME: path.join(fakeHome, 'Store'),
        CLAUDE_BOARD_SECRET_FILE: path.join(secretDir, 'secret'),
        // Isolated from the shared top-level `env`'s skillsDir on purpose: this check
        // runs uninstall.sh, whose job includes removing the installed manual, and the
        // suite's OWN install-copies-the-manual checks depend on that shared directory
        // still holding it. Without this override, this check's uninstall run deletes it
        // out from under them.
        CLAUDE_BOARD_SKILLS_DIR: path.join(fakeHome, 'skills'),
        STUB_CLAUDE_LOG: path.join(fakeHome, 'claude-invocations.log'),
        STUB_CLAUDE_STATE: path.join(fakeHome, 'claude-registrations.json'),
        STUB_CODEX_LOG: path.join(fakeHome, 'codex-invocations.log'),
        STUB_CODEX_STATE: path.join(fakeHome, 'codex-registrations.json'),
        CLAUDE_BOARD_OPENCODE_CONFIG_DIR: path.join(fakeHome, 'opencode'),
        CLAUDE_BOARD_AGENTS_SKILLS_DIR: path.join(fakeHome, 'agents-skills'),
        STUB_LAUNCHCTL_LOG: path.join(fakeHome, 'launchctl-invocations.log'),
        STUB_LAUNCHCTL_STATE: path.join(fakeHome, 'launchctl-state.json'),
      };
      delete hEnv.CLAUDE_BOARD_REF_ROOTS;

      const upgraded = spawnSync('bash', [installScript], { env: hEnv, encoding: 'utf8' });
      assert.equal(upgraded.status, 0, `stdout:\n${upgraded.stdout}\nstderr:\n${upgraded.stderr}`);
      assert.ok(!existsSync(staleRecord), 'the upgrade must delete the stale serve-root record, not merely stop reading it');

      // And uninstall, run on the same machine afterwards, must not name a file that no
      // longer exists -- its job is only to stop claiming a record install.sh already took.
      const uninstalled = spawnSync('bash', [uninstallScript], { env: hEnv, encoding: 'utf8' });
      assert.equal(uninstalled.status, 0, `stdout:\n${uninstalled.stdout}\nstderr:\n${uninstalled.stderr}`);
      assert.ok(!uninstalled.stdout.includes('serve_roots'), 'uninstall must not name a serve-roots record: there is none left of it to name');
      assert.ok(!existsSync(staleRecord), 'and it must still not exist after uninstall');
    } finally {
      rmSync(fakeHome, { recursive: true, force: true });
    }
  });

  await check('uninstalling with no intervening install.sh still removes a stale serve-root record', async () => {
    // The check above proves the record is gone once install.sh has run -- but criterion
    // 14 says "uninstalling leaves nothing of them behind", and install.sh is not the only
    // path to an uninstall: a machine can go straight from an old install to
    // `git pull && ./uninstall.sh`, with no intervening `./install.sh` at all. Before this
    // fix, uninstall.sh's "left in place on purpose" loop named only ref_roots and
    // board_home, so a serve_roots record left by an old install was never removed and
    // never mentioned -- silent residue uninstall.sh's own header comment claims it does
    // not leave. Fixed by uninstall.sh's own step 2d, which removes the file outright
    // (it is not a preserved choice: the thing it configured, /file/, no longer exists).
    const fakeHome = mkdtempSync(path.join(tmpdir(), 'claude-board-uninstallonly-'));
    try {
      const secretDir = path.join(fakeHome, 'config', 'claude-board');
      mkdirSync(secretDir, { recursive: true, mode: 0o700 });
      const staleRecord = path.join(secretDir, 'serve_roots');
      writeFileSync(staleRecord, path.join(fakeHome, 'Documents', 'renders'));
      assert.ok(existsSync(staleRecord), 'the fixture must actually plant the stale record before the real assertion');

      // Deliberately NOT running install.sh at all here -- uninstall.sh documents itself
      // as safe to run against a machine with nothing installed, and that is exactly the
      // shape of "an old install, never reinstalled, just uninstalled" this covers.
      const uEnv = {
        ...env,
        HOME: fakeHome,
        CLAUDE_BOARD_LAUNCH_AGENTS_DIR: path.join(fakeHome, 'LaunchAgents'),
        CLAUDE_BOARD_LOG_DIR: path.join(fakeHome, 'Logs'),
        CLAUDE_BOARD_APP_DIR: path.join(fakeHome, 'Applications'),
        CLAUDE_BOARD_HOME: path.join(fakeHome, 'Store'),
        CLAUDE_BOARD_SECRET_FILE: path.join(secretDir, 'secret'),
        CLAUDE_BOARD_SKILLS_DIR: path.join(fakeHome, 'skills'),
        // Isolated the same way every other one-off run in this suite is: the shared
        // top-level claudeLog/launchctlLog back the "exactly N adds/removes" counters
        // elsewhere in this file, and this run has nothing to do with those.
        ...quietStubs('uninstallonly'),
      };
      delete uEnv.CLAUDE_BOARD_REF_ROOTS;

      const uninstalled = spawnSync('bash', [uninstallScript], { env: uEnv, encoding: 'utf8' });
      assert.equal(uninstalled.status, 0, `stdout:\n${uninstalled.stdout}\nstderr:\n${uninstalled.stderr}`);
      assert.ok(!existsSync(staleRecord), 'uninstall.sh alone, with no install.sh in between, must remove the stale serve-root record');
      assert.doesNotMatch(uninstalled.stdout, /left in place on purpose:[\s\S]*serve_roots/, 'the record must not be listed as a preserved choice');
      assert.match(uninstalled.stdout, /removed .*serve_roots/, 'and the removal must be announced, not silent');
    } finally {
      rmSync(fakeHome, { recursive: true, force: true });
    }
  });

  await check('xml_escape is byte-safe: a non-UTF-8 byte in a path or a root does not abort the install', async () => {
    // Every value install.sh splices into the plist goes through xml_escape, and a
    // filename is bytes, not text. Under a UTF-8 locale BSD sed refuses input that is
    // not valid UTF-8 with "RE error: illegal byte sequence" and exits non-zero -- and
    // under `set -euo pipefail` that failing command substitution kills the whole
    // install part-way through, having already written a log directory and possibly
    // an MCP registration. One stray byte in a clone path or a reference root is
    // enough.
    //
    // Node cannot put such a byte into a child's environment (env values are UTF-8
    // strings), so the function is lifted out of install.sh and exercised directly,
    // under an explicitly UTF-8 locale so the trap is armed. Ablation: drop the
    // LC_ALL=C from xml_escape and this exits 1 with sed's complaint on stderr.
    const src = readFileSync(installScript, 'utf8');
    const fn = src.match(/^xml_escape\(\) \{\n[\s\S]*?^\}$/m);
    assert.ok(fn, 'install.sh must still define xml_escape as a top-level function');

    const probe = path.join(workDir, 'xml-escape-probe.sh');
    writeFileSync(probe, [
      'set -euo pipefail',
      fn[0],
      "V=\"$(printf 'a\\xffb&c')\"",
      'xml_escape "$V" | od -An -tx1 | tr -d " \\n"',
      '',
    ].join('\n'), 'utf8');

    const r = spawnSync('bash', [probe], {
      encoding: 'utf8',
      env: { ...env, LANG: 'en_US.UTF-8', LC_ALL: 'en_US.UTF-8' },
    });
    assert.equal(r.status, 0, `xml_escape must not abort on a non-UTF-8 byte:\n${r.stderr}`);
    const expected = Buffer.concat([
      Buffer.from('a', 'latin1'), Buffer.from([0xff]), Buffer.from('b&amp;c', 'latin1'),
    ]).toString('hex');
    assert.equal(r.stdout.trim(), expected, 'the byte must survive untouched, with & still escaped');
  });

  await check('install refuses to report success when the daemon never answers /api/health', async () => {
    // Nothing is listening on this port: launchctl is stubbed, so "wrote a plist and
    // called launchctl" is all that happened -- which is precisely the state the old
    // script called "installed and running". (Ablation: without the health gate this
    // exits 0 and prints that line.)
    // A port the kernel just handed out and released, so nothing listens on it now.
    // `healthPort + 1` was a guess, and whatever else the suite had running could hold it:
    // install.sh then reported "something else is listening" instead of NOT running.
    const deadPort = await freePort();
    const r = spawnSync('bash', [installScript], {
      env: {
        ...env,
        CLAUDE_BOARD_PORT: String(deadPort),
        // Without this the run pays install.sh's full TCC-dialog budget -- 480 tries,
        // two minutes -- waiting for a port nothing will ever bind. What is under test
        // is that the gate fails at all, not how patient it is with a human.
        CLAUDE_BOARD_HEALTH_TRIES: '4',
        CLAUDE_BOARD_LAUNCH_AGENTS_DIR: path.join(workDir, 'LaunchAgents-nohealth'),
        CLAUDE_BOARD_LOG_DIR: path.join(workDir, 'Logs-nohealth'),
        STUB_CLAUDE_STATE: path.join(workDir, 'claude-registrations-nohealth.json'),
        STUB_CLAUDE_LOG: path.join(workDir, 'claude-invocations-nohealth.log'),
        STUB_LAUNCHCTL_LOG: path.join(workDir, 'launchctl-invocations-nohealth.log'),
        STUB_LAUNCHCTL_STATE: path.join(workDir, 'launchctl-state-nohealth.json'),
      },
      encoding: 'utf8',
    });
    assert.notEqual(r.status, 0, 'a daemon that never bound must fail the install');
    assert.match(r.stderr, /NOT running/);
    assert.doesNotMatch(r.stdout, /installed and running/);
    // ...and the MCP registration it does not own was never touched on the way out.
    assert.ok(!existsSync(path.join(workDir, 'claude-registrations-nohealth.json')), 'a failed install must not have rewritten the MCP registration');
  });
}

// --- a real daemon run with the roots under test ----------------------------------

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
async function spawnDaemonWithEnv(extraEnv) {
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

runInstallCheck('install records', main);
