// A process's start, as the session watcher reads it: `TZ=UTC ps -o lstart=` in the C
// locale (a Swedish one prints `tors 29 okt.`), as an ISO-8601 UTC second.

import { execFileSync } from 'node:child_process';

const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];

/** The start of the process `pid`, or null when it runs no longer or cannot be read. */
export function processStartUtc(pid) {
  if (!Number.isInteger(pid) || pid <= 1) return null;
  let lstart;
  try {
    lstart = execFileSync('ps', ['-o', 'lstart=', '-p', String(pid)], {
      env: { ...process.env, TZ: 'UTC', LC_ALL: 'C' }, encoding: 'utf8', timeout: 2_000, stdio: ['ignore', 'pipe', 'ignore'],
    });
  } catch {
    return null;
  }
  const m = /^\w{3} (\w{3}) (\d{1,2}) (\d\d):(\d\d):(\d\d) (\d{4})$/.exec(lstart.trim().replace(/\s+/g, ' '));
  const month = m ? MONTHS.indexOf(m[1]) : -1;
  if (month < 0) return null;
  const ms = Date.UTC(Number(m[6]), month, Number(m[2]), Number(m[3]), Number(m[4]), Number(m[5]));
  return new Date(ms).toISOString().replace('.000Z', 'Z');
}

/** How far up its process tree a command names itself: a session sits a shell or two above. */
const MAX_UNDER = 8;

/** The processes this one runs under, nearest first, as `[{ pid, procStart }]`: its shell,
 * then the session that started it, and on up. Read once; a process that cannot be read ends
 * the list. bin/watch.mjs and bin/track.mjs name their caller by it. */
export function runningUnder() {
  const under = [];
  let pid = process.ppid;
  while (pid > 1 && under.length < MAX_UNDER) {
    const procStart = processStartUtc(pid);
    if (!procStart) break;
    under.push({ pid, procStart });
    try {
      pid = Number(execFileSync('ps', ['-o', 'ppid=', '-p', String(pid)], { encoding: 'utf8', timeout: 2_000, stdio: ['ignore', 'pipe', 'ignore'] }).trim());
    } catch {
      break;
    }
  }
  return under;
}

/** Two process starts name one second (`...:15Z`, `...:15.000Z` and `...:15.400Z` alike):
 * a watcher's reading and a shim's may differ in their milliseconds. Anything but two
 * strings is no match. */
export function sameStart(a, b) {
  if (typeof a !== 'string' || typeof b !== 'string') return false;
  return Math.floor(Date.parse(a) / 1000) === Math.floor(Date.parse(b) / 1000);
}

/** `ref` names the session `s`: by its id, or by its process, the same pid with the same
 * process start. A pid alone names no one: the OS reuses a dead session's pid, and only the
 * start tells the two apart. */
export function sessionMatches(s, ref) {
  if (!s || !ref) return false;
  if (s.id != null && ref.id != null && s.id === ref.id) return true;
  return s.pid != null && s.pid === ref.pid && sameStart(s.procStart, ref.procStart);
}
