// A work's facts drawn the same on its Missions card and its track page: a PR as a chip with
// its GitHub state's mark, a hung call as its one line, an age. makeMissionFacts is
// self-contained ES5 so its source travels into the page script whole (`missionFactsScript`,
// after `HANG_OUTCOMES` and src/track-bar.mjs's kit, whose `esc` it takes), as that kit does.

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
    var ago = age(hang.at, nowMs);
    return 'Hung: ' + hang.agent + ', ' + (ago === 'now' ? 'just now' : ago + ' ago') + ', ' + outcomes[hang.outcome];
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

  return { age: age, hangLine: hangLine, prChip: prChip, stepPrChip: stepPrChip };
}

export const missionFactsScript = 'var missionFacts = (' + makeMissionFacts.toString() + ')(HANG_OUTCOMES, trackStops.esc);';
