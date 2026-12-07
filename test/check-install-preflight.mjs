// Install check: the preflight refusals, which clients a machine has, and the node
// interpreter install.sh bakes in.

import assert from 'node:assert/strict';
import { writeFileSync, readFileSync, existsSync, mkdirSync } from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { check, repoRoot, writeStub } from './support.mjs';
import { runInstallCheck, installScript, uninstallScript, workDir, env, runInstall, NO_CLIENTS, preflightRun } from './install-harness.mjs';

async function main() {
  // The cases below that run on the shared env reinstall over this, as they did over the
  // install the first install check makes, so each finds the bundle, secret and
  // registrations already in place.
  const baseline = runInstall();
  await check('a baseline install over this file\'s own temp root exits 0', async () => {
    assert.equal(baseline.status, 0, `stdout:\n${baseline.stdout}\nstderr:\n${baseline.stderr}`);
  });

  // --- preflight: the three refusals that must cost nothing ---------------------
  //
  // A non-macOS host, a node older than package.json's engines floor, and a missing
  // `claude` CLI are the ways this machine cannot run the service at all. Each used to be
  // discovered late and under a false name -- the last of them at step 5 of 6, with the
  // plist written, a bundle signed and the daemon already running. What every check here
  // asserts alongside the exit code is that NOTHING was written: the whole per-run root
  // directory must still not exist, which is stronger than naming individual paths and
  // catches a future write that lands before the refusal.


  await check('preflight refuses a non-macOS host, naming the real cause, before writing anything', async () => {
    // `uname` is resolved through PATH, so a stub in front of it is the whole fixture --
    // no seam of its own, and the check exercises the exact line a Linux user would hit.
    const fakeUnameDir = path.join(workDir, 'fake-uname-bin');
    writeStub(fakeUnameDir, 'uname', '#!/bin/sh\necho Linux\n');

    const { root, env: e } = preflightRun('os', { PATH: `${fakeUnameDir}:${process.env.PATH}` });
    const r = spawnSync('bash', [installScript], { env: e, encoding: 'utf8' });
    assert.notEqual(r.status, 0, 'a non-Darwin kernel must fail the install');
    assert.match(r.stderr, /macOS only/, 'and say so, rather than failing later inside launchctl');
    assert.match(r.stderr, /Linux/, 'naming what the host actually reported');
    assert.ok(!existsSync(root), 'a refused install must not have written anything at all');
  });

  await check('preflight refuses a node older than the engines floor, before writing anything', async () => {
    const oldNodeDir = path.join(workDir, 'old-node-bin');
    // Answers --version as an old node and is otherwise the real interpreter: the point is
    // that the refusal happens on the VERSION, before anything executes it for real.
    const oldNode = writeStub(oldNodeDir, 'node', `#!/bin/sh\nif [ "$1" = "--version" ]; then echo "v18.20.4"; exit 0; fi\nexec ${process.execPath} "$@"\n`);

    const { root, env: e } = preflightRun('old-node', { CLAUDE_BOARD_NODE: oldNode });
    const r = spawnSync('bash', [installScript], { env: e, encoding: 'utf8' });
    assert.notEqual(r.status, 0, 'node 18 must fail the install');
    assert.match(r.stderr, /too old/, 'and the message must name the real cause');
    assert.match(r.stderr, /v18\.20\.4/, 'including the version it actually found');
    assert.ok(!existsSync(root), 'a refused install must not have written anything at all');
  });

  await check('preflight refuses a machine with no client CLI at all, before writing anything', async () => {
    const { root, env: e } = preflightRun('no-clients', NO_CLIENTS);
    const r = spawnSync('bash', [installScript], { env: e, encoding: 'utf8' });
    assert.notEqual(r.status, 0, 'no CLI to register with must fail the install');
    assert.match(r.stderr, /claude-board-no-such-cli/, 'the message must name the command it looked for');
    for (const client of ['Claude Code', 'Codex', 'OpenCode']) {
      assert.match(r.stderr, new RegExp(client), `and name ${client} as one of the clients it accepts`);
    }
    assert.ok(
      !existsSync(root),
      'this is the one that used to fail at step 5 of 6, after the plist, the bundle and the daemon were already there',
    );
  });

  // ADR.md entry 116: Claude Code is one client of three, not the gate.
  await check('a machine with codex but no claude still installs, registering with codex alone', async () => {
    const { root, env: e } = preflightRun('codex-only', {
      CLAUDE_BOARD_MCP_CMD: 'claude-board-no-such-cli',
      CLAUDE_BOARD_OPENCODE_CMD: 'claude-board-no-such-cli',
    });
    e.CLAUDE_BOARD_AGENTS_SKILLS_DIR = path.join(root, 'agents-skills');
    e.CLAUDE_BOARD_OPENCODE_CONFIG_DIR = path.join(root, 'opencode');
    const r = spawnSync('bash', [installScript], { env: e, encoding: 'utf8' });
    assert.equal(r.status, 0, `stdout:\n${r.stdout}\nstderr:\n${r.stderr}`);
    assert.match(r.stdout, /registered with codex$/m, 'the mcp line names codex and nothing else');
    const state = JSON.parse(readFileSync(e.STUB_CODEX_STATE, 'utf8'));
    assert.ok('claude-board' in state, 'codex must hold the registration');
    assert.ok(!existsSync(e.STUB_CLAUDE_STATE), 'the absent claude CLI must never have been invoked');
    assert.ok(!existsSync(path.join(root, 'opencode')), 'no OpenCode config may be written for a client that is not there');
    assert.ok(existsSync(path.join(root, 'agents-skills', 'claude-board', 'SKILL.md')), 'the Codex copy of the manual must land');
    assert.ok(existsSync(path.join(root, 'skills', 'claude-board', 'SKILL.md')), 'and so must the ~/.claude/skills copy, which OpenCode also reads');
  });

  await check('a machine with claude alone writes nothing for codex or opencode', async () => {
    const { root, env: e } = preflightRun('claude-only', {
      CLAUDE_BOARD_CODEX_CMD: 'claude-board-no-such-cli',
      CLAUDE_BOARD_OPENCODE_CMD: 'claude-board-no-such-cli',
    });
    e.CLAUDE_BOARD_AGENTS_SKILLS_DIR = path.join(root, 'agents-skills');
    e.CLAUDE_BOARD_OPENCODE_CONFIG_DIR = path.join(root, 'opencode');
    const r = spawnSync('bash', [installScript], { env: e, encoding: 'utf8' });
    assert.equal(r.status, 0, `stdout:\n${r.stdout}\nstderr:\n${r.stderr}`);
    assert.match(r.stdout, /registered with claude$/m);
    assert.ok(!existsSync(e.STUB_CODEX_STATE), 'the absent codex CLI must never have been invoked');
    assert.ok(!existsSync(path.join(root, 'opencode')));
    assert.ok(!existsSync(path.join(root, 'agents-skills')), 'no ~/.agents/skills copy without Codex to read it');
  });

  await check('the OpenCode entry merges into an existing opencode.json and survives a re-run byte for byte', async () => {
    const { root, env: e } = preflightRun('opencode-merge', {});
    e.CLAUDE_BOARD_AGENTS_SKILLS_DIR = path.join(root, 'agents-skills');
    e.CLAUDE_BOARD_OPENCODE_CONFIG_DIR = path.join(root, 'opencode');
    const file = path.join(root, 'opencode', 'opencode.json');
    mkdirSync(path.dirname(file), { recursive: true });
    writeFileSync(file, JSON.stringify({ theme: 'dark', mcp: { other: { type: 'remote', url: 'https://example.test' } } }, null, 2) + '\n');
    const first = spawnSync('bash', [installScript], { env: e, encoding: 'utf8' });
    assert.equal(first.status, 0, `stdout:\n${first.stdout}\nstderr:\n${first.stderr}`);
    const cfg = JSON.parse(readFileSync(file, 'utf8'));
    assert.equal(cfg.theme, 'dark', 'the user\'s other keys survive');
    assert.deepEqual(cfg.mcp.other, { type: 'remote', url: 'https://example.test' }, 'and so do their other servers');
    assert.equal(cfg.mcp['claude-board'].type, 'local');
    assert.equal(cfg.mcp['claude-board'].command[1], path.join(repoRoot, 'bin', 'mcp.mjs'));
    assert.deepEqual(cfg.mcp['claude-board'].environment, { CLAUDE_BOARD_CLIENT: 'opencode' }, 'the registration carries the interactivity declaration');
    const bytes = readFileSync(file, 'utf8');
    const second = spawnSync('bash', [installScript], { env: e, encoding: 'utf8' });
    assert.equal(second.status, 0);
    assert.equal(readFileSync(file, 'utf8'), bytes, 'a second run rewrites nothing');

    // And uninstall takes back exactly that key: the neighbour server and the user's
    // keys stay, and the file itself is theirs, so it stays too.
    const u = spawnSync('bash', [uninstallScript], { env: e, encoding: 'utf8' });
    assert.equal(u.status, 0, `stdout:\n${u.stdout}\nstderr:\n${u.stderr}`);
    const after = JSON.parse(readFileSync(file, 'utf8'));
    assert.ok(!('claude-board' in after.mcp), 'uninstall must remove the entry');
    assert.deepEqual(after.mcp.other, { type: 'remote', url: 'https://example.test' });
    assert.equal(after.theme, 'dark');
  });

  await check('an opencode.json that is not plain JSON fails the mcp step, names the file, and is left untouched', async () => {
    const { root, env: e } = preflightRun('opencode-jsonc', {});
    e.CLAUDE_BOARD_AGENTS_SKILLS_DIR = path.join(root, 'agents-skills');
    e.CLAUDE_BOARD_OPENCODE_CONFIG_DIR = path.join(root, 'opencode');
    const file = path.join(root, 'opencode', 'opencode.json');
    mkdirSync(path.dirname(file), { recursive: true });
    const bytes = '{\n  // a comment OpenCode tolerates and JSON.parse does not\n  "theme": "dark"\n}\n';
    writeFileSync(file, bytes);
    const r = spawnSync('bash', [installScript], { env: e, encoding: 'utf8' });
    assert.notEqual(r.status, 0, 'a config this script cannot parse must fail loudly, not be overwritten');
    assert.match(r.stderr, /opencode\.json/, 'naming the file');
    assert.match(r.stderr, /by hand/, 'and the way out');
    assert.equal(readFileSync(file, 'utf8'), bytes, 'the file is untouched');
    // The clients before it in step 5 are registered by then: the message says so.
    assert.match(r.stderr, /OpenCode has no registration/);
  });

  await check("install.sh's minimum node major is package.json's engines floor, not a number of its own", async () => {
    const declared = readFileSync(installScript, 'utf8').match(/^MIN_NODE_MAJOR=(\d+)$/m);
    assert.ok(declared, 'install.sh must still declare MIN_NODE_MAJOR as a plain assignment');
    const engines = JSON.parse(readFileSync(path.join(repoRoot, 'package.json'), 'utf8')).engines.node;
    const floor = engines.match(/(\d+)/);
    assert.ok(floor, `package.json engines.node must carry a major version: ${engines}`);
    assert.equal(declared[1], floor[1], 'the installer refuses the same node package.json says it needs');
  });

  await check("the version-manager list covers mise, nodenv and fnm's real macOS roots, and nothing stable", async () => {
    // #28: nvm/volta/asdf/n were matched, so a mise, nodenv or fnm user got their moving
    // interpreter COMPILED INTO the signed launcher with nothing on screen -- and the next
    // `node` upgrade breaks launchd exec permanently, which no plist edit can repair.
    //
    // Each case runs install.sh only as far as the preflight: the CLI is deliberately
    // missing, so the run aborts a few lines after the interpreter is resolved. That keeps
    // this to milliseconds and writes nothing, while still exercising the real detection on
    // the real path shape rather than a regex lifted out of the script.
    const cases = [
      ['mise, versioned install', path.join('.local', 'share', 'mise', 'installs', 'node', '24.4.0', 'bin')],
      ['mise, shim', path.join('.local', 'share', 'mise', 'shims')],
      ['nodenv, versioned install', path.join('.nodenv', 'versions', '22.1.0', 'bin')],
      ['nodenv, shim', path.join('.nodenv', 'shims')],
      ['fnm, macOS default root', path.join('Library', 'Application Support', 'fnm', 'node-versions', 'v24.4.0', 'installation', 'bin')],
      ['fnm, per-shell multishell path', path.join('fnm_multishells', '4321_1700000000000', 'bin')],
    ];
    for (const [label, rel] of cases) {
      const dir = path.join(workDir, 'vm', label.replace(/[^a-z]+/gi, '-'), rel);
      writeStub(dir, 'node', `#!/bin/sh\nexec ${process.execPath} "$@"\n`);

      const { root, env: e } = preflightRun(`vm-${label.replace(/[^a-z]+/gi, '-')}`, {
        PATH: `${dir}:${process.env.PATH}`,
        CLAUDE_BOARD_NODE: '',
        ...NO_CLIENTS,
      });
      const r = spawnSync('bash', [installScript], { env: e, encoding: 'utf8' });
      // Every warning goes to stderr now.
      assert.match(
        r.stderr, /version-managed/,
        `${label} must be recognised as version-managed -- either the substitution note or the warning, `
        + `never silence:\nstderr:\n${r.stderr}`,
      );
      assert.ok(!existsSync(root), `${label}: the aborted run must still have written nothing`);
    }

    // The other direction, on the same machinery: an ordinary directory is not a version
    // manager, and a false positive here would print a scary note on every stable install.
    const plainDir = path.join(workDir, 'vm-plain', 'bin');
    writeStub(plainDir, 'node', `#!/bin/sh\nexec ${process.execPath} "$@"\n`);
    const { env: plainEnv } = preflightRun('vm-plain', {
      PATH: `${plainDir}:${process.env.PATH}`,
      CLAUDE_BOARD_NODE: '',
      ...NO_CLIENTS,
    });
    const plain = spawnSync('bash', [installScript], { env: plainEnv, encoding: 'utf8' });
    assert.doesNotMatch(plain.stderr, /version-managed/, 'a plain interpreter path must not be flagged');
  });

  await check('a version-managed node on PATH is not baked into the plist when a stable one exists', async () => {
    const fakeNvm = path.join(workDir, 'home', '.nvm', 'versions', 'node', 'v0.0.0', 'bin');
    // A real interpreter under a version-managed path: install.sh executes NODE_BIN
    // (it mints the secret with it), so this has to actually run node.
    const shim = writeStub(fakeNvm, 'node', `#!/bin/sh\nexec ${process.execPath} "$@"\n`);

    const agents = path.join(workDir, 'LaunchAgents-nvm');
    const nvmAppDir = path.join(workDir, 'Applications-nvm');
    const r = spawnSync('bash', [installScript], {
      env: {
        ...env,
        PATH: `${fakeNvm}:${process.env.PATH}`,
        CLAUDE_BOARD_NODE: '',
        CLAUDE_BOARD_LAUNCH_AGENTS_DIR: agents,
        CLAUDE_BOARD_APP_DIR: nvmAppDir,
        CLAUDE_BOARD_LOG_DIR: path.join(workDir, 'Logs-nvm'),
        CLAUDE_BOARD_SECRET_FILE: path.join(workDir, 'config-nvm', 'claude-board', 'secret'),
        STUB_CLAUDE_LOG: path.join(workDir, 'claude-invocations-nvm.log'),
        STUB_CLAUDE_STATE: path.join(workDir, 'claude-registrations-nvm.json'),
        STUB_LAUNCHCTL_LOG: path.join(workDir, 'launchctl-invocations-nvm.log'),
        STUB_LAUNCHCTL_STATE: path.join(workDir, 'launchctl-state-nvm.json'),
      },
      encoding: 'utf8',
    });
    assert.equal(r.status, 0, `install must succeed with only a version-managed node on PATH\nstdout:\n${r.stdout}\nstderr:\n${r.stderr}`);

    // "Baked in" now means compiled into the launcher rather than written into the
    // plist -- the plist names the bundle, and the bundle holds the interpreter path as
    // a C string literal (bin/launcher.c). Same guarantee, one indirection further
    // along: read the bytes of the thing launchd will actually run.
    const launcher = readFileSync(path.join(nvmAppDir, 'claude-board.app', 'Contents', 'MacOS', 'claude-board'));
    const bakedIn = p => launcher.includes(Buffer.from(`${p}\0`, 'utf8'));

    const stable = ['/opt/homebrew/bin/node', '/usr/local/bin/node', '/usr/bin/node'].find(p => existsSync(p));
    // Every warning goes to stderr now.
    if (stable) {
      assert.ok(bakedIn(stable), 'a stable interpreter must win over the version-managed one');
      assert.ok(!bakedIn(shim), 'and the version-managed path must not be what the launcher runs');
      assert.match(r.stderr, /version-managed/, 'the substitution must be announced, not silent');
    } else {
      // No stable interpreter anywhere: baking the version-managed path is the only
      // option left, but it must come with the warning that says why it may break.
      assert.ok(bakedIn(shim));
      assert.match(r.stderr, /only a version-managed node/);
    }
  });

  await check('CLAUDE_BOARD_NODE overrides the interpreter, in the launcher and the registration alike', async () => {
    const agents = path.join(workDir, 'LaunchAgents-override');
    const overrideAppDir = path.join(workDir, 'Applications-override');
    const chosen = writeStub(path.join(workDir, 'home'), 'chosen-node', `#!/bin/sh\nexec ${process.execPath} "$@"\n`);
    const registrations = path.join(workDir, 'claude-registrations-override.json');

    const r = spawnSync('bash', [installScript], {
      env: {
        ...env,
        CLAUDE_BOARD_NODE: chosen,
        CLAUDE_BOARD_LAUNCH_AGENTS_DIR: agents,
        CLAUDE_BOARD_APP_DIR: overrideAppDir,
        CLAUDE_BOARD_LOG_DIR: path.join(workDir, 'Logs-override'),
        CLAUDE_BOARD_SECRET_FILE: path.join(workDir, 'config-override', 'claude-board', 'secret'),
        STUB_CLAUDE_LOG: path.join(workDir, 'claude-invocations-override.log'),
        STUB_CLAUDE_STATE: registrations,
        STUB_LAUNCHCTL_LOG: path.join(workDir, 'launchctl-invocations-override.log'),
        STUB_LAUNCHCTL_STATE: path.join(workDir, 'launchctl-state-override.json'),
      },
      encoding: 'utf8',
    });
    assert.equal(r.status, 0, `stdout:\n${r.stdout}\nstderr:\n${r.stderr}`);

    const asJson = spawnSync('plutil', ['-convert', 'json', '-o', '-', path.join(agents, 'claude-board.plist')], { encoding: 'utf8' });
    assert.equal(asJson.status, 0, asJson.stderr);
    assert.equal(JSON.parse(asJson.stdout).ProgramArguments[0],
      path.join(overrideAppDir, 'claude-board.app', 'Contents', 'MacOS', 'claude-board'),
      'the plist names the launcher; the interpreter override lands inside it');
    const launcher = readFileSync(path.join(overrideAppDir, 'claude-board.app', 'Contents', 'MacOS', 'claude-board'));
    assert.ok(launcher.includes(Buffer.from(`${chosen}\0`, 'utf8')), 'the override must be the interpreter the launcher execs');
    assert.equal(JSON.parse(readFileSync(registrations, 'utf8'))['claude-board'].command[0], chosen);
  });
}

runInstallCheck('install preflight', main);
