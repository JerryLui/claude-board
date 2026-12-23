// What a page does to a mission's session: Stop, a comment, and Check again on a session that
// is gone, each a write a signed-in browser may make (src/server.mjs's MISSION_COOKIE_ACTIONS).
// makeMissionActs is self-contained ES5, so a page script carries it as `.toString()`; it draws
// nothing, and a page reads `sending`, `errors` and `stopSent` by mission key as it draws.

/** `post(url, body)` answers a fetch Response's promise, `reread()` re-reads the missions, and
 * `repaint(key)` draws the mission again from this state. Each act answers a promise of
 * whether it went through. */
export function makeMissionActs(post, reread, repaint) {
  var sending = {};
  var errors = {};
  var stopSent = {};

  // One request a mission at a time: a click while one is out is false at once. The missions
  // are read again once it lands, whatever the answer.
  function send(key, act, body, failure) {
    if (sending[key]) return Promise.resolve(false);
    sending[key] = true;
    delete errors[key];
    repaint(key);
    return post('/api/mission/' + encodeURIComponent(key) + '/' + act, body)
      .then(function (r) {
        if (!r.ok) throw new Error(failure + ' (' + r.status + ')');
        return true;
      })
      .catch(function (err) {
        errors[key] = (err && err.message) || failure;
        return false;
      })
      .then(function (ok) {
        delete sending[key];
        repaint(key);
        return Promise.resolve(reread()).then(function () { return ok; });
      });
  }

  // One stop order, however often it is pressed before the daemon's missions show it.
  function stop(key) {
    if (stopSent[key] || sending[key]) return Promise.resolve(false);
    stopSent[key] = true;
    return send(key, 'order', { kind: 'stop' }, 'Could not send the stop').then(function (ok) {
      if (!ok) {
        delete stopSent[key];
        repaint(key);
      }
      return ok;
    });
  }

  function comment(key, text) {
    if (!String(text || '').trim()) return Promise.resolve(false);
    return send(key, 'order', { kind: 'comment', text: text }, 'Could not send the comment');
  }

  function recheck(key) {
    return send(key, 'recheck', {}, 'Could not check again');
  }

  // For each read of the missions: a stop sent here is the daemon's to tell once its list
  // holds the order, or shows the session or the mission gone.
  function settle(missions) {
    Object.keys(stopSent).forEach(function (key) {
      var m = missions.filter(function (x) { return x.key === key; })[0];
      if (!m || !m.live || (m.orders || []).some(function (o) { return o.kind === 'stop'; })) delete stopSent[key];
    });
  }

  return { sending: sending, errors: errors, stopSent: stopSent, stop: stop, comment: comment, recheck: recheck, settle: settle };
}
