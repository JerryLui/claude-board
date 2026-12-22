// What the home views' top bar says beside its switch (src/indexpage.mjs's renderTopBar): its
// two counts, and on Flow the lines under it. onPm answers the daemon; activeCount, barStats
// and barNotices are self-contained, read by the server and, from their source in
// indexScript, by the page.

import { hangsLeft } from './mission-facts.mjs';

/** Everything only the PM can move, one entry each, off `overview` (src/missions.mjs's
 * missionsOverview with its `tabs`) and `rounds`, the store's waiting rounds, each `{ boardId,
 * round, mission }` (src/server.mjs's createWaitingRows). The bar counts these entries and
 * Flow's On you draws them, one each:
 *
 *  - `mission`: a mission that reads needs-you;
 *  - `rejoin`: a mission whose session needs `/mission` again;
 *  - `hang`: a mission with a hung call left for the PM, one entry whatever their number,
 *    `hang` being the newest;
 *  - `session`: a session no mission launched, stopped at what the PM clears. One stopped at
 *    a round it posted, or at a question while such a round waits, is that round's entry;
 *  - `question`: a waiting round no mission's entry stands for, with the `session` that asked
 *    when it is listed: one a job asked that has been still too long to be a card
 *    (`overview.stillAsks`), one on a board outside any mission, or on a released or deleted
 *    mission's, where an agent still waits on the answer. A retired mission's asks nothing
 *    (ADR 147). */
export function onPm(overview, rounds = []) {
  const entries = [];
  const missions = overview.missions || [];
  for (const mission of missions) {
    if (mission.view === 'needs-you') entries.push({ kind: 'mission', mission });
    if (mission.retired || mission.view === 'released') continue;
    if (mission.rejoin) entries.push({ kind: 'rejoin', mission });
    const [hang] = hangsLeft(mission);
    if (hang) entries.push({ kind: 'hang', mission, hang });
  }
  const loose = new Map();
  const ask = (board, round, session = null) => {
    const at = `${board}#${round}`;
    if (!loose.has(at)) loose.set(at, { kind: 'question', board, round, session });
  };
  for (const session of overview.tabs || []) {
    if (session.state !== 'needs-you') continue;
    if (!session.rounds.length || (session.blockedOn && session.blockedOn !== 'question')) entries.push({ kind: 'session', session });
    for (const r of session.rounds) ask(r.board, r.round, session);
  }
  for (const r of overview.stillAsks || []) ask(r.board, r.round);
  const spokenFor = new Set([...(overview.retired || []), ...missions.filter(m => m.view !== 'released').map(m => m.key)]);
  for (const r of rounds) if (!spokenFor.has(r.mission)) ask(r.boardId, r.round);
  return [...entries, ...loose.values()];
}

/** The missions an agent works on now: reading working, with a live session holding them. */
export function activeCount(overview) {
  return (overview.missions || []).filter(m => m.view === 'working' && m.live).length;
}

/** The bar's counts off `{ onYou, active }`, or nothing when they could not be read. */
export function barStats(counts) {
  if (!counts) return '';
  return '<span class="bar-stat' + (counts.onYou ? ' is-on-you' : '') + '" data-stat="onYou"><b>' + counts.onYou + '</b> ' + (counts.onYou === 1 ? 'needs you' : 'need you') + '</span>'
    + '<span class="bar-stat" data-stat="active"><b>' + counts.active + '</b> active</span>';
}

/** Flow's lines under the bar: merges paused, while the spin-down flag is on (src/spin-down.mjs), and sessions unseen, once a watcher that has posted in this daemon's
 * life goes quiet. A board that never had a watcher says nothing. */
export function barNotices(overview) {
  var data = overview || {};
  var html = '';
  if (data.spinDown && data.spinDown.on) {
    var since = String(data.spinDown.at || 'unknown').replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/"/g, '&quot;');
    html += '<p class="bar-notice" data-notice="paused" role="status" title="Since ' + since + '"><b>Merges are paused.</b> No merge, deploy or release step runs until you lift it.</p>';
  }
  if (data.watcher && data.watcher.up === false && data.watcher.lastAt) {
    html += '<p class="bar-notice" data-notice="unseen" role="status"><b>The board cannot see which sessions run.</b> Sessions you started by hand show again once the session watcher reports.</p>';
  }
  return html;
}
