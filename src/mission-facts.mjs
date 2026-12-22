// A work's facts worded the same wherever a page draws them: a PR as a chip with its GitHub
// state's mark, a hung call, a gone session, one that needs `/mission` again and the orders not
// yet passed on as one line each, a session no mission launched, an age. makeMissionFacts is
// self-contained ES5 so its source travels into the page script whole (`missionFactsScript`,
// after `HANG_OUTCOMES` and src/track-bar.mjs's kit, whose `esc` it takes), as that kit does.

/** What a mission's state (its view's `view`) is called on its outline, its front page and its
 * line in Boards. */
export const STATE_WORDS = {
  'needs-you': 'Waits on you', working: 'Agent is on it', waiting: 'Waiting', queued: 'Queued', parked: 'Parked', stalled: 'Stalled', released: 'Finished',
};

export function makeMissionFacts(outcomes, esc) {
  // A PR's state is the view's, from GitHub at its head commit; 'checking' (no fact yet)
  // takes the open ring, and one closed without merging the struck one.
  var PR_MARKS = { green: '✓', merged: '✓', red: '✕', open: '○', draft: '○', closed: '⊘' };

  function age(iso, nowMs) {
    var then = Date.parse(iso);
    if (!isFinite(then)) return '';
    var minutes = Math.floor(Math.max(0, nowMs - then) / 60000);
    if (minutes < 1) return 'now';
    if (minutes < 60) return minutes + ' min';
    var hours = Math.floor(minutes / 60);
    if (hours < 24) return hours + ' h';
    return Math.floor(hours / 24) + ' d';
  }

  function hangLine(hang, nowMs) {
    return 'Hung: ' + hang.agent + ', ' + agoOf(hang.at, nowMs, 'never') + ', ' + outcomes[hang.outcome];
  }

  function prChip(pr) {
    var name = pr.repo + ' #' + pr.number;
    // Only a web address becomes a link: the url is whatever the writing agent sent.
    var tag = /^https?:\/\//i.test(String(pr.url)) ? 'a' : 'span';
    return '<' + tag + ' class="mission-pr" data-state="' + esc(pr.state) + '"' + (tag === 'a' ? ' href="' + esc(pr.url) + '"' : '')
      + ' title="' + esc(name + ': ' + pr.state) + '">'
      + '<i aria-hidden="true">' + (PR_MARKS[pr.state] || '○') + '</i><span>' + esc(pr.repo) + '</span> #' + esc(pr.number) + '</' + tag + '>';
  }

  function stepPrChip(key, prs) {
    var held = (prs || []).filter(function (pr) { return pr.repo + '#' + pr.number === key; })[0];
    var at = String(key).lastIndexOf('#');
    return prChip(held || { repo: String(key).slice(0, at), number: String(key).slice(at + 1), state: 'checking' });
  }

  function agoOf(iso, nowMs, never) {
    var ago = age(iso, nowMs);
    return ago === 'now' ? 'just now' : ago ? ago + ' ago' : never;
  }

  // `gone` and `rejoin` as src/missions.mjs's missionView answers them.
  function goneLine(gone, nowMs) {
    return 'Session gone, last seen ' + agoOf(gone.lastSeenAt, nowMs, 'never');
  }

  function rejoinLine(rejoin, nowMs) {
    var since = age(rejoin.since, nowMs);
    return 'Session needs /mission again, ' + (since === 'now' || !since ? 'just now' : 'for ' + since);
  }

  // The orders still on their way to a mission's session, a line each, and whether a stop is
  // among them, while no second one is offered. `sent` is a stop this page posted that the
  // daemon's answer does not hold yet (src/mission-acts.mjs).
  function orderLines(list, live, sent) {
    var lines = [];
    var stop = sent ? {} : null;
    var comments = 0;
    var pm = null;
    (Array.isArray(list) ? list : []).forEach(function (o) {
      if (o.kind === 'stop') stop = o;
      else if (o.kind === 'comment' && !o.relayedAt) comments += 1;
      else if (o.kind === 'pm') pm = o;
    });
    if (stop && live) {
      lines.push(stop.relayedAt
        ? 'Stop relayed: the session finishes its step, writes its Handoff and ends'
        : 'Stop asked: waiting for the Master Chief to relay it');
    }
    if (comments) lines.push(comments === 1 ? 'Comment waiting for the Master Chief' : comments + ' comments waiting for the Master Chief');
    if (pm && live) lines.push(pm.ackedAt ? 'PM’s order seen' : 'PM’s order sent, not seen yet');
    return { lines: lines, stopPending: !!(stop && live) };
  }

  // A session no mission launched (src/sessions.mjs's deriveTabs): its title, its login as a
  // word ('~/.claude-work' reads 'work'), its folder, the first round it has waiting, and
  // what stopped it or how long ago it ended.
  function sessionFacts(t, nowMs) {
    var base = String(t.login || '').replace(/\/+$/, '').split('/').pop().replace(/^\./, '');
    var round = (t.rounds || [])[0];
    var ended = t.state === 'ended';
    return {
      title: t.name || t.command || (t.kind === 'bg' && t.jobId ? 'Background job ' + t.jobId : 'Session ' + String(t.id).slice(0, 8)),
      login: base.replace(/^claude-(?=.)/, ''),
      folder: t.folder || '',
      href: round ? '/b/' + encodeURIComponent(round.board) + '#round:' + round.round : '',
      stopped: t.reason ? (ended ? 'Last blocked: ' : 'Blocked: ') + t.reason : '',
      ended: ended ? 'Ended ' + agoOf(t.lastActiveAt, nowMs, 'never') + ' · leaves in ' + Math.max(1, Math.ceil((Date.parse(t.leavesAt) - nowMs) / 3600000)) + ' h' : '',
    };
  }

  // Where the answer a mission asks for is given: the round opening it goes to
  // (`pages.opens`), else the one it waits on, at its Fire or Merge question (`actions`) when
  // it holds one; '' with neither.
  function askHref(m) {
    var at = (m.pages && m.pages.opens) || m.waiting;
    if (!at) return '';
    var act = (m.actions || []).filter(function (a) { return a.board === at.board && a.round === at.round; })[0];
    return '/b/' + at.board + (act ? '#question:' + act.round + ':' + act.question : '#round:' + at.round);
  }

  return { age: age, hangLine: hangLine, prChip: prChip, stepPrChip: stepPrChip, goneLine: goneLine, rejoinLine: rejoinLine,
    orderLines: orderLines, sessionFacts: sessionFacts, askHref: askHref };
}

/** The hung calls of `mission` left for the PM that their agent has not moved on from, newest
 * first: a call reported, with no later one of the same agent. */
export function hangsLeft(mission) {
  const last = new Map();
  for (const h of mission.hangs || []) {
    const held = last.get(h.agent);
    if (!held || Date.parse(h.at) >= Date.parse(held.at)) last.set(h.agent, h);
  }
  return [...last.values()].filter(h => h.outcome === 'reported').sort((a, b) => Date.parse(b.at) - Date.parse(a.at));
}

export const missionFactsScript = 'var missionFacts = (' + makeMissionFacts.toString() + ')(HANG_OUTCOMES, trackStops.esc);';
