// Install check: the health gate, the port carried forward, and the guards on the values
// the launcher bakes in.

import assert from 'node:assert/strict';
import { rmSync, writeFileSync, readFileSync, existsSync, mkdirSync } from 'node:fs';
import path from 'node:path';
import { spawnSync, spawn } from 'node:child_process';
// The port install.sh falls back to when nothing else names one: the number lives in two
// files that must not drift, so it is imported rather than copied.
import { DEFAULT_PORT } from '../src/handoff.mjs';
import { check, freePort, repoRoot, waitForHealthy } from './support.mjs';
import { runInstallCheck, installScript, workDir, binDir, healthStub, healthProc, env, runInstall, fakeHomeUnderWorkDir, quietStubs, preflightRun } from './install-harness.mjs';

async function main() {
  // The cases below that run on the shared env reinstall over this, as they did over the
  // install the first install check makes, so each finds the bundle, secret and
  // registrations already in place.
  const baseline = runInstall();
  await check('a baseline install over this file\'s own temp root exits 0', async () => {
    assert.equal(baseline.status, 0, `stdout:\n${baseline.stdout}\nstderr:\n${baseline.stderr}`);
  });

  // --- the health gate: a proxy must not hide the daemon, a stranger must not pass for it ---

  await check('a proxy in the environment does not hide the local daemon, and the steps after the gate still run', async () => {
    // #11, the most expensive installer bug there was: on a corporate or VPN Mac,
    // ALL_PROXY/*_proxy with no loopback exemption made curl ask the proxy for 127.0.0.1.
    // The daemon was up and healthy; the probe simply never reached it, so install.sh
    // declared it dead and exited BEFORE the MCP registration and the manual -- a
    // genuinely broken install on a machine where nothing was wrong. The proxy address
    // here is a closed port, which is exactly what a wrong proxy behaves like.
    const root = path.join(workDir, 'proxy-run');
    const registrations = path.join(root, 'claude-registrations.json');
    const skills = path.join(root, 'skills');
    const dead = 'http://127.0.0.1:1/';
    const r = spawnSync('bash', [installScript], {
      env: {
        ...env,
        ALL_PROXY: dead, all_proxy: dead, HTTP_PROXY: dead, http_proxy: dead, HTTPS_PROXY: dead, https_proxy: dead,
        CLAUDE_BOARD_LAUNCH_AGENTS_DIR: path.join(root, 'LaunchAgents'),
        CLAUDE_BOARD_LOG_DIR: path.join(root, 'Logs'),
        CLAUDE_BOARD_SKILLS_DIR: skills,
        STUB_CLAUDE_LOG: path.join(workDir, 'claude-invocations-proxy.log'),
        STUB_CLAUDE_STATE: registrations,
        STUB_LAUNCHCTL_LOG: path.join(workDir, 'launchctl-invocations-proxy.log'),
        STUB_LAUNCHCTL_STATE: path.join(workDir, 'launchctl-state-proxy.json'),
      },
      encoding: 'utf8',
    });
    // (Ablation: drop --noproxy from the probe and this exits 1 with "it is NOT running".)
    assert.equal(r.status, 0, `an install behind a proxy must succeed:\nstdout:\n${r.stdout}\nstderr:\n${r.stderr}`);
    // The two steps that come AFTER the gate, which are what the bug actually cost:
    assert.ok(
      JSON.parse(readFileSync(registrations, 'utf8'))['claude-board'],
      'the MCP registration must have run -- it is the step the failed gate used to skip',
    );
    assert.ok(existsSync(path.join(skills, 'claude-board', 'SKILL.md')), 'and the manual must have been copied');
    // ...and the command the reader is told to verify with must work in the shell they are
    // standing in, which the plain one does not.
    assert.match(r.stdout, /curl -s --noproxy/, 'the printed verify command must be the proxy-proof one');
  });

  await check('the health gate refuses a listener that is not the daemon this install just set up', async () => {
    // #29: the gate accepted anything that answered /api/health, so a hand-run
    // `node bin/daemon.mjs` -- or a daemon from another clone still holding the port --
    // made a launchd job that CANNOT bind (and is being throttled into a restart loop)
    // report "installed and running". This stub answers exactly like a healthy daemon
    // whose program path is somewhere else, which is what that hand-run node is.
    const foreignStub = path.join(binDir, 'foreign-health-stub.mjs');
    writeFileSync(foreignStub, `import http from 'node:http';
import crypto from 'node:crypto';
const other = crypto.createHash('sha256').update('/somewhere/else/bin/daemon.mjs', 'utf8').digest('hex');
http.createServer((req, res) => {
  if (req.url === '/api/health') {
    res.writeHead(200, { 'content-type': 'application/json' });
    res.end(JSON.stringify({ ok: true, version: 'stub', daemon: other }));
    return;
  }
  res.writeHead(404);
  res.end();
}).listen(Number(process.argv[2]), '127.0.0.1');
`);
    const foreignPort = await freePort();
    const foreign = spawn(process.execPath, [foreignStub, String(foreignPort)], { stdio: 'ignore' });
    try {
      assert.ok(await waitForHealthy(foreignPort, 5000), 'setup: the foreign listener must be answering');
      const root = path.join(workDir, 'foreign-run');
      const registrations = path.join(root, 'claude-registrations.json');
      const r = spawnSync('bash', [installScript], {
        env: {
          ...env,
          CLAUDE_BOARD_PORT: String(foreignPort),
          CLAUDE_BOARD_HEALTH_TRIES: '4',
          CLAUDE_BOARD_LAUNCH_AGENTS_DIR: path.join(root, 'LaunchAgents'),
          CLAUDE_BOARD_LOG_DIR: path.join(root, 'Logs'),
          CLAUDE_BOARD_SKILLS_DIR: path.join(root, 'skills'),
          STUB_CLAUDE_LOG: path.join(workDir, 'claude-invocations-foreign.log'),
          STUB_CLAUDE_STATE: registrations,
          STUB_LAUNCHCTL_LOG: path.join(workDir, 'launchctl-invocations-foreign.log'),
          STUB_LAUNCHCTL_STATE: path.join(workDir, 'launchctl-state-foreign.json'),
        },
        encoding: 'utf8',
      });
      assert.notEqual(r.status, 0, 'a stranger on the port must fail the install');
      assert.match(r.stderr, /not the daemon\s+this install just set up/, 'and the message must say which problem this is');
      assert.doesNotMatch(r.stdout, /installed and running/);
      assert.ok(!existsSync(registrations), 'a failed install must not have rewritten the MCP registration');
    } finally {
      foreign.kill();
    }
  });

  await check('the health gate refuses a right-digest daemon that is not the launchd job', async () => {
    // The digest's one gap: a hand-run `node bin/daemon.mjs` beside a degraded install
    // is the same program at the same path, so its digest matches. Only the pid tells
    // them apart -- health names the answerer's, `launchctl print` names the job's, and
    // here they are made to disagree while the digest is exactly right.
    const root = path.join(workDir, 'samepath-run');
    const registrations = path.join(root, 'claude-registrations.json');
    const r = spawnSync('bash', [installScript], {
      env: {
        ...env,
        CLAUDE_BOARD_HEALTH_TRIES: '4',
        CLAUDE_BOARD_LAUNCH_AGENTS_DIR: path.join(root, 'LaunchAgents'),
        CLAUDE_BOARD_LOG_DIR: path.join(root, 'Logs'),
        CLAUDE_BOARD_SKILLS_DIR: path.join(root, 'skills'),
        STUB_CLAUDE_LOG: path.join(workDir, 'claude-invocations-samepath.log'),
        STUB_CLAUDE_STATE: registrations,
        STUB_LAUNCHCTL_LOG: path.join(workDir, 'launchctl-invocations-samepath.log'),
        STUB_LAUNCHCTL_STATE: path.join(workDir, 'launchctl-state-samepath.json'),
        STUB_LAUNCHCTL_PRINT_PID: String(healthProc.pid + 1),
      },
      encoding: 'utf8',
    });
    assert.notEqual(r.status, 0, 'a right-digest wrong-pid listener must fail the install');
    assert.match(r.stderr, /not the daemon\s+this install just set up/, 'and be named as the foreign-listener problem');
    assert.ok(!existsSync(registrations), 'a failed install must not have rewritten the MCP registration');
  });

  await check('the health gate accepts the daemon the launchd job forked, not just the job itself', async () => {
    // The launcher path's actual shape, and the one an equality gate got wrong: the bundle
    // stub forks node instead of exec'ing it (bin/launcher.c, so the daemon keeps the
    // bundle's TCC identity), so launchd's pid is the stub's and health answers with the
    // child's -- never equal. Every launcher install hung at the health probe until the
    // budget ran out, then blamed a foreign listener. Here the job pid is this check
    // process, which is exactly what forked the health stub, so the answerer descends from
    // the job without being it.
    const root = path.join(workDir, 'forked-run');
    const registrations = path.join(root, 'claude-registrations.json');
    const r = spawnSync('bash', [installScript], {
      env: {
        ...env,
        CLAUDE_BOARD_HEALTH_TRIES: '8',
        CLAUDE_BOARD_LAUNCH_AGENTS_DIR: path.join(root, 'LaunchAgents'),
        CLAUDE_BOARD_LOG_DIR: path.join(root, 'Logs'),
        CLAUDE_BOARD_SKILLS_DIR: path.join(root, 'skills'),
        STUB_CLAUDE_LOG: path.join(workDir, 'claude-invocations-forked.log'),
        STUB_CLAUDE_STATE: registrations,
        STUB_LAUNCHCTL_LOG: path.join(workDir, 'launchctl-invocations-forked.log'),
        STUB_LAUNCHCTL_STATE: path.join(workDir, 'launchctl-state-forked.json'),
        STUB_LAUNCHCTL_PRINT_PID: String(process.pid),
      },
      encoding: 'utf8',
    });
    assert.equal(r.status, 0, `a daemon forked by the launchd job must pass the gate\n${r.stdout}\n${r.stderr}`);
    assert.doesNotMatch(r.stderr, /not the daemon/, 'and must not be mistaken for a foreign listener');
  });

  await check('a reinstall whose daemon is refused a read under ~/Documents fails its health verdict with the steps to grant it again', async () => {
    // A rebuilt bundle is a new code signature, which macOS can hold to a Documents
    // refusal while /api/health answers: a release passed its health check with every
    // board reference under ~/Documents failing EPERM. Here the daemon answers health as
    // this install's job and refuses the read. Removing the read from install.sh turns
    // this red at the exit status.
    const refusedPort = await freePort();
    const refused = spawn(process.execPath, [healthStub, String(refusedPort), workDir, repoRoot, 'EPERM'], { stdio: 'ignore' });
    try {
      assert.ok(await waitForHealthy(refusedPort, 5000), 'setup: the refusing daemon must be answering health');
      const root = path.join(workDir, 'documents-refused-run');
      const registrations = path.join(root, 'claude-registrations.json');
      const r = spawnSync('bash', [installScript], {
        env: {
          ...env,
          ...quietStubs('documents-refused'),
          CLAUDE_BOARD_PORT: String(refusedPort),
          CLAUDE_BOARD_LAUNCH_AGENTS_DIR: path.join(root, 'LaunchAgents'),
          CLAUDE_BOARD_LOG_DIR: path.join(root, 'Logs'),
          CLAUDE_BOARD_SKILLS_DIR: path.join(root, 'skills'),
          STUB_CLAUDE_STATE: registrations,
          STUB_LAUNCHCTL_PRINT_PID: String(refused.pid),
        },
        encoding: 'utf8',
      });
      assert.equal(r.status, 1, `a refused read must fail the install\nstdout:\n${r.stdout}\nstderr:\n${r.stderr}`);
      assert.match(r.stderr, /✗ {2}health {5}responding, but ~\/Documents refused \(EPERM\)/, 'the health step must name the refusal');
      const steps = [
        'tccutil reset SystemPolicyDocumentsFolder io.github.jerrylui.claude-board',
        'launchctl kickstart -k gui/$(id -u)/claude-board',
        'then the next post referencing a ~/Documents file prompts (re-running ./install.sh is one): click Allow',
      ];
      const at = steps.map(step => r.stderr.indexOf(step));
      assert.ok(at.every(i => i >= 0), `every step to grant it again must be printed:\n${r.stderr}`);
      assert.deepEqual([...at].sort((a, b) => a - b), at, 'and in the order they are run');
      assert.doesNotMatch(r.stdout, /● {2}claude-board installed and running\n/, 'no clean pass on health alone');
      assert.match(r.stdout, /claude-board installed and running, but ~\/Documents refused \(EPERM\)/);
      assert.ok(JSON.parse(readFileSync(registrations, 'utf8'))['claude-board'], 'the board is up for everything else, so the client is still registered');
    } finally {
      refused.kill();
    }
  });

  await check('a read under ~/Documents that times out or fails to reach the daemon fails the install saying so, without the steps for a refused grant', async () => {
    for (const [answer, says, next] of [
      ['HANG', 'a read under ~/Documents timed out after 2s', 'answer it, then re-run ./install.sh'],
      ['BROKEN', 'could not ask for a read under ~/Documents', 'the daemon did not answer the read (curl exit 22); re-run ./install.sh'],
    ]) {
      const stubPort = await freePort();
      const stub = spawn(process.execPath, [healthStub, String(stubPort), workDir, repoRoot, answer], { stdio: 'ignore' });
      try {
        assert.ok(await waitForHealthy(stubPort, 5000), 'setup: the daemon must be answering health');
        const root = path.join(workDir, `documents-${answer.toLowerCase()}-run`);
        const r = spawnSync('bash', [installScript], {
          env: {
            ...env,
            ...quietStubs(`documents-${answer.toLowerCase()}`),
            CLAUDE_BOARD_PORT: String(stubPort),
            CLAUDE_BOARD_DOCUMENTS_PROBE_SECONDS: '2',
            CLAUDE_BOARD_LAUNCH_AGENTS_DIR: path.join(root, 'LaunchAgents'),
            CLAUDE_BOARD_LOG_DIR: path.join(root, 'Logs'),
            CLAUDE_BOARD_SKILLS_DIR: path.join(root, 'skills'),
            STUB_CLAUDE_STATE: path.join(root, 'claude-registrations.json'),
            STUB_LAUNCHCTL_PRINT_PID: String(stub.pid),
          },
          encoding: 'utf8',
        });
        assert.equal(r.status, 1, `${answer}: the install must fail\nstdout:\n${r.stdout}\nstderr:\n${r.stderr}`);
        assert.ok(r.stderr.includes(`health     responding, but ${says}\n`), `${answer}: the health step says what happened, and nothing after it:\n${r.stderr}`);
        assert.ok(r.stderr.includes(next), `${answer}: and what to do next:\n${r.stderr}`);
        assert.doesNotMatch(r.stderr, /tccutil|loses its grant/, `${answer}: no grant was refused, so no steps to grant it again`);
        assert.ok(r.stdout.includes(`claude-board installed and running, but ${says}`), r.stdout);
      } finally {
        stub.kill();
      }
    }
  });

  // --- carry-forward: the port is a choice, like the roots and the store ------------

  await check('a custom CLAUDE_BOARD_PORT survives a reinstall that never mentions it', async () => {
    // #27: the port had no record, so `git pull && ./install.sh` from a clean shell reverted
    // a custom port to the default -- whereupon the running daemon still held the custom one,
    // the new job tried a port it could not have, and KeepAlive throttled the restart loop
    // with nothing on screen naming the cause.
    const root = path.join(workDir, 'port-carry');
    const secretDir = path.join(root, 'config', 'claude-board');
    const record = path.join(secretDir, 'port');
    const agents = path.join(root, 'LaunchAgents');
    const plist = path.join(agents, 'claude-board.plist');
    const portOf = () => {
      const asJson = spawnSync('plutil', ['-convert', 'json', '-o', '-', plist], { encoding: 'utf8' });
      assert.equal(asJson.status, 0, asJson.stderr);
      return JSON.parse(asJson.stdout).EnvironmentVariables.CLAUDE_BOARD_PORT;
    };
    const customPort = await freePort();
    // The gate is real, so the custom port needs a daemon of its own answering on it.
    const stub = spawn(process.execPath, [healthStub, String(customPort), workDir, repoRoot], { stdio: 'ignore' });
    try {
      assert.ok(await waitForHealthy(customPort, 5000), 'setup: the custom-port stub must be answering');
      const base = {
        ...env,
        ...quietStubs('port-carry'),
        CLAUDE_BOARD_LAUNCH_AGENTS_DIR: agents,
        CLAUDE_BOARD_LOG_DIR: path.join(root, 'Logs'),
        CLAUDE_BOARD_SKILLS_DIR: path.join(root, 'skills'),
        CLAUDE_BOARD_SECRET_FILE: path.join(secretDir, 'secret'),
        // The pid gate compares against the custom-port stub, not the main one.
        STUB_LAUNCHCTL_PRINT_PID: String(stub.pid),
      };

      const chosen = spawnSync('bash', [installScript], {
        env: { ...base, CLAUDE_BOARD_PORT: String(customPort) }, encoding: 'utf8',
      });
      assert.equal(chosen.status, 0, `stdout:\n${chosen.stdout}\nstderr:\n${chosen.stderr}`);
      assert.equal(portOf(), String(customPort), 'the chosen port must reach the plist');
      assert.equal(readFileSync(record, 'utf8'), String(customPort), 'and be recorded for the next run');

      // The reinstall: a clean shell, no variable, exactly `git pull && ./install.sh`.
      const carriedEnv = { ...base };
      delete carriedEnv.CLAUDE_BOARD_PORT;
      const carried = spawnSync('bash', [installScript], { env: carriedEnv, encoding: 'utf8' });
      assert.equal(carried.status, 0, `stdout:\n${carried.stdout}\nstderr:\n${carried.stderr}`);
      assert.equal(portOf(), String(customPort), 'a reinstall must not revert a custom port to the default');
      // The condensed header does not carry a port-provenance line by default -- only the
      // port itself, which cbs_header always shows because the verify command needs it.
      // --verbose restores the full header, provenance included, so the "never silently"
      // claim is checked there instead of on the bounded default run.
      const carriedVerbose = spawnSync('bash', [installScript, '--verbose'], { env: carriedEnv, encoding: 'utf8' });
      assert.equal(carriedVerbose.status, 0, `stdout:\n${carriedVerbose.stdout}\nstderr:\n${carriedVerbose.stderr}`);
      assert.match(carriedVerbose.stdout, /carried forward from/, 'and --verbose must say where the port came from, never silently');

      // And the one-time migration, for a machine whose plist predates the record: delete
      // the record, leave the plist, and the port still survives -- the same fallback
      // REF_ROOTS and CLAUDE_BOARD_HOME have.
      rmSync(record);
      const migrated = spawnSync('bash', [installScript], { env: carriedEnv, encoding: 'utf8' });
      assert.equal(migrated.status, 0, `stdout:\n${migrated.stdout}\nstderr:\n${migrated.stderr}`);
      assert.equal(portOf(), String(customPort), 'an install predating the record must migrate its port out of the plist');
      assert.equal(readFileSync(record, 'utf8'), String(customPort), 'and write the record so this happens once');
    } finally {
      stub.kill();
    }
  });

  await check("install.sh's default port is src/handoff.mjs's, not a number of its own", async () => {
    const declared = readFileSync(installScript, 'utf8').match(/^DEFAULT_PORT=(\d+)$/m);
    assert.ok(declared, 'install.sh must still declare DEFAULT_PORT as a plain assignment');
    assert.equal(Number(declared[1]), DEFAULT_PORT, 'the installer and the shim must agree on the default port');
  });

  // --- guards on the values that get baked in --------------------------------------

  await check('an empty CLAUDE_BOARD_HOME is refused, and a zero-byte record left by an older run heals itself', async () => {
    // #41: an empty variable used to bake CLAUDE_BOARD_STORE_DIR "" into the signed
    // launcher AND leave a zero-byte carry-forward record, which every later reinstall read
    // back and honoured -- a sticky wrong answer from a single stray `CLAUDE_BOARD_HOME=`.
    const { root, env: e } = preflightRun('empty-home', { CLAUDE_BOARD_HOME: '' });
    const r = spawnSync('bash', [installScript], { env: e, encoding: 'utf8' });
    assert.notEqual(r.status, 0, 'an empty store path must be refused, not baked');
    assert.match(r.stderr, /CLAUDE_BOARD_HOME is set but empty/);
    assert.ok(!existsSync(root), 'and refused before anything is written');

    // The other half: a machine that already carries the zero-byte record must recover on
    // its own, rather than needing the file deleted by hand.
    const home = fakeHomeUnderWorkDir('empty-record-');
    const secretDir = path.join(home, 'config', 'claude-board');
    mkdirSync(secretDir, { recursive: true, mode: 0o700 });
    const record = path.join(secretDir, 'board_home');
    writeFileSync(record, '');
    const healEnv = {
      ...env,
      ...quietStubs('empty-record'),
      HOME: home,
      CLAUDE_BOARD_LAUNCH_AGENTS_DIR: path.join(home, 'LaunchAgents'),
      CLAUDE_BOARD_LOG_DIR: path.join(home, 'Logs'),
      CLAUDE_BOARD_APP_DIR: path.join(home, 'Applications'),
      CLAUDE_BOARD_SKILLS_DIR: path.join(home, 'skills'),
      CLAUDE_BOARD_SECRET_FILE: path.join(secretDir, 'secret'),
    };
    delete healEnv.CLAUDE_BOARD_HOME;
    const healed = spawnSync('bash', [installScript], { env: healEnv, encoding: 'utf8' });
    assert.equal(healed.status, 0, `stdout:\n${healed.stdout}\nstderr:\n${healed.stderr}`);
    assert.ok(!existsSync(record), 'a zero-byte store record must be taken away, not read back forever');
    // The condensed header prints only a value that differs from its built-in default, so
    // a healed, default store earns no line at all -- the old assertion pinned the exact
    // default-store line this change deletes on purpose.
    assert.doesNotMatch(healed.stdout, /store:/, 'and the run must resolve the default store silently, with no header line for it');
  });

  await check('a newline in any value the launcher bakes degrades the install instead of compiling it in', async () => {
    // #40: the guard covered the interpreter and daemon paths only, so a newline in $HOME,
    // the store or the reference roots reached the generated C header -- where it ends the
    // string literal early. Both cases below are values a launcher #define carries.
    for (const [label, extra] of [
      ['reference roots', { CLAUDE_BOARD_REF_ROOTS: `${workDir}/roots-a\n${workDir}/roots-b` }],
      ['the store', { CLAUDE_BOARD_HOME: `${workDir}/store-a\nstore-b` }],
    ]) {
      const root = path.join(workDir, `newline-${label.replace(/[^a-z]+/gi, '-')}`);
      const appDirHere = path.join(root, 'Applications');
      const r = spawnSync('bash', [installScript], {
        env: {
          ...env,
          ...quietStubs(`newline-${label.replace(/[^a-z]+/gi, '-')}`),
          CLAUDE_BOARD_LAUNCH_AGENTS_DIR: path.join(root, 'LaunchAgents'),
          CLAUDE_BOARD_LOG_DIR: path.join(root, 'Logs'),
          CLAUDE_BOARD_APP_DIR: appDirHere,
          CLAUDE_BOARD_SKILLS_DIR: path.join(root, 'skills'),
          CLAUDE_BOARD_SECRET_FILE: path.join(root, 'config', 'claude-board', 'secret'),
          ...extra,
        },
        encoding: 'utf8',
      });
      assert.equal(r.status, 0, `${label}: the install must degrade, not fail:\nstdout:\n${r.stdout}\nstderr:\n${r.stderr}`);
      // Named by the guard rather than discovered by the compiler: without the guard this
      // still degrades, but only after a wasted build and with "failed to compile" on
      // screen, which points the reader at their toolchain instead of at their value.
      // Every warning goes to stderr now.
      assert.match(r.stderr, /contains a newline/, `${label}: the newline must be named as the reason`);
      assert.ok(!existsSync(path.join(appDirHere, 'claude-board.app')), `${label}: no bundle may be built from it`);
    }
  });
}

runInstallCheck('install health', main);
