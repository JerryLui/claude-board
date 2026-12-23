// A Send answered as the daemon answers it, with the second the page waits after one held in
// the check's hands: what the checks of a Send's way back share.

import { applySubmit } from '../src/board.mjs';
import { buildSubmittedPushPayload } from '../src/server.mjs';

/** The daemon's 200 to a Send of `round` on `board`, carrying the 'submitted' push the
 * page asks for with `stages: 'held'`. */
export function sentAnswer(board, round, action = 'send') {
  const after = structuredClone(board);
  applySubmit(after, { action, answers: [], comments: [] }, round);
  return { ok: true, status: 200, json: async () => ({ ok: true, board: board.id, round, submitted: buildSubmittedPushPayload(after, round) }) };
}

/** Runs `fn(clock)` with `fetch` answering `respond(call)` and every timer of half a second
 * or more held until `clock.elapse(ms)` passes its delay; shorter timers run as ever. */
export async function withSendClock(respond, fn) {
  const real = { fetch: globalThis.fetch, setTimeout: globalThis.setTimeout };
  const posts = [];
  const held = [];
  let now = 0;
  globalThis.fetch = async (url, opts) => {
    const call = { url, method: opts && opts.method, body: opts && opts.body ? JSON.parse(opts.body) : null };
    if (call.method === 'POST') posts.push(call);
    return respond(call);
  };
  globalThis.setTimeout = (cb, ms, ...rest) => {
    if ((Number(ms) || 0) < 500) return real.setTimeout(cb, ms, ...rest);
    held.push({ cb, at: now + Number(ms) });
    return 0;
  };
  const clock = {
    posts,
    elapse(ms) {
      now += ms;
      for (const t of held.splice(0).sort((a, b) => a.at - b.at)) {
        if (t.at <= now) t.cb(); else held.push(t);
      }
    },
  };
  try {
    return await fn(clock);
  } finally {
    globalThis.fetch = real.fetch;
    globalThis.setTimeout = real.setTimeout;
  }
}
