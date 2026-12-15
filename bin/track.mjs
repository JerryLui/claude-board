#!/usr/bin/env node
// A work's track from the command line: the one surface a session sets and moves its steps
// through, with no tool added to any session (PROTOCOL.md "The missions routes").
//
//   node bin/track.mjs set <key> <steps.json | ->     the whole track, from a file or stdin:
//                                                     a JSON array of steps, or { steps }
//   node bin/track.mjs step <key> <step id> done|now|waiting [--open <url>] [reason...]
//                                                     `--open` the https link the PM clicks
//                                                     while the step waits on them
//   node bin/track.mjs show <key>                     the full list
//
//     0    the daemon took it: prints its answer on one line, `{ key, track }` for set and
//          step, `{ key, track, steps }` for show
//     2    the daemon refused it: prints its fault, the step and field it names, on stderr
//     3    the board did not answer: prints `board down`
//     64   usage, or a steps file that does not read as JSON
//
// Port and credential as the answer watch's: `daemonPort()` and the local secret
// (src/secret.mjs). A write names its caller as `session: { id?, under }`, `id` the
// session's own (`CLAUDE_CODE_SESSION_ID`) when set and `under` the processes it runs under.

import { readFileSync } from 'node:fs';
import { daemonPort } from '../src/secret.mjs';
import { daemonRequest } from '../src/daemon-request.mjs';
import { runningUnder } from '../src/proc-start.mjs';
import { SAFE_MISSION_KEY } from '../src/store.mjs';
import { SAFE_STEP_ID, STEP_MOVES } from '../src/missions.mjs';

const USAGE = [
  'usage: node bin/track.mjs set <key> <steps.json | ->',
  '       node bin/track.mjs step <key> <step id> done|now|waiting [--open <url>] [reason...]',
  '       node bin/track.mjs show <key>',
].join('\n');

class UsageError extends Error {}

/** The request `argv` asks for, `{ method, path, body? }`, or a `UsageError`. */
function parseArgs(argv) {
  const [verb, key, ...rest] = argv;
  if (!SAFE_MISSION_KEY.test(key ?? '')) throw new UsageError(verb ? 'the second argument must be a work key' : 'no command');
  const at = `/api/mission/${key}`;
  if (verb === 'show' && rest.length === 0) return { method: 'GET', path: `${at}?steps=1` };
  if (verb === 'set' && rest.length === 1) return { method: 'POST', path: `${at}/track`, body: { steps: readSteps(rest[0]) } };
  if (verb === 'step' && rest.length >= 2) {
    const [id, state, ...words] = rest;
    if (!SAFE_STEP_ID.test(id)) throw new UsageError(`${id} is not a step id`);
    if (!STEP_MOVES.includes(state)) throw new UsageError(`a step moves to ${STEP_MOVES.join(', ')}`);
    const open = words[0] === '--open' ? words.splice(0, 2)[1] : undefined;
    if (rest[2] === '--open' && open === undefined) throw new UsageError('--open needs its url');
    if (words.includes('--open')) throw new UsageError('--open comes once, right after the state');
    const reason = words.join(' ');
    return { method: 'POST', path: `${at}/step/${id}`, body: { state, ...(open !== undefined ? { open } : {}), ...(reason ? { reason } : {}) } };
  }
  throw new UsageError(verb ? `${verb} takes other arguments` : 'no command');
}

/** The steps in `source`, a file or `-` for stdin: a JSON array, or an object's `steps`. */
function readSteps(source) {
  let parsed;
  try {
    parsed = JSON.parse(readFileSync(source === '-' ? 0 : source, 'utf8'));
  } catch (err) {
    throw new UsageError(`${source === '-' ? 'stdin' : source} does not read as JSON: ${err.message}`);
  }
  return Array.isArray(parsed) ? parsed : parsed?.steps;
}

/** `request` with its caller named in the body, as a write names it. */
function withCaller(request) {
  if (request.body === undefined) return request;
  const id = process.env.CLAUDE_CODE_SESSION_ID;
  return { ...request, body: { ...request.body, session: { ...(id ? { id } : {}), under: runningUnder() } } };
}

async function main() {
  let request;
  try {
    request = parseArgs(process.argv.slice(2));
  } catch (err) {
    if (!(err instanceof UsageError)) throw err;
    process.stderr.write(`track: ${err.message}\n${USAGE}\n`);
    return 64;
  }
  let answer;
  try {
    answer = await daemonRequest(daemonPort(), withCaller(request));
  } catch (err) {
    process.stderr.write(`track: ${err.message}\n`);
    process.stdout.write('board down\n');
    return 3;
  }
  const { status, json } = answer;
  if (status !== 200) {
    process.stderr.write(`track: refused (${status}): ${json?.error ?? 'no reason given'}\n`);
    return 2;
  }
  const out = request.method === 'GET' ? { key: json.key, track: json.track, steps: json.steps } : json;
  process.stdout.write(`${JSON.stringify(out)}\n`);
  return 0;
}

main().then(
  code => { process.exitCode = code; },
  err => {
    process.stderr.write(`track: ${err.stack || err.message}\n`);
    process.exitCode = 1;
  },
);
