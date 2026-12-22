// What a reviewer has made on a board and not sent yet, kept in the browser so a reload,
// a closed tab or a visit to another board loses none of it. The picks, notes, defers,
// queued comments and the comment still being typed go to `localStorage`, one key per
// field; the bytes of pasted pictures, megabytes each, go to IndexedDB, and the fields
// name them by id. PROTOCOL.md "Unsent answers (the browser's own copy)" is the contract.
//
// One key per field, written only when that field changes, is what lets two tabs on one
// board share the store: the later change to a field wins and no tab ever writes back a
// field it did not touch.
//
// Every read and write may fail (storage off, a private window, a full disk), and none
// may break the page: what cannot be kept lives in the tab alone.

/** A round's drafts go this many days after its last change. */
export const DRAFT_DAYS = 30;
/** The most characters of drafts kept across every board, the oldest rounds of other
 * boards going first. A browser gives one origin about five million. */
export const DRAFT_CHARS = 2_000_000;
/** The most bytes of pasted pictures kept across every board, trimmed the same way. */
export const DRAFT_IMAGE_BYTES = 200 * 1024 * 1024;

/** The browser's copy of one board's drafts. `board()` answers the tab's board as it
 * stands. `opts`: `version` (src/stream-worker.mjs's boardVersion), `carry`
 * (src/anchor.mjs's carryPendingToStripShots), `landed()`, a pasted picture's bytes are
 * kept, and the three limits above as `days`, `chars` and `imageBytes`.
 *
 * Spliced into the client script by `.toString()`, so it closes over nothing but
 * `window`. An answer is kept with a print of the question it answers, and dropped once
 * the question reads differently, as an amend drops it from an open tab: the print leaves
 * out nested blocks, as src/patch.mjs's ownContent does. */
export function openDrafts(board, opts) {
  // Each queued comment as this tab last wrote or read it, by id: `{ key, json, text }`, `json`
  // what it would write now and `text` what the store held.
  var keptComments = {};
  // What this tab holds of each field but a comment, by key: `{ block, of, images }`, as kept
  // or brought back; and the ids of the pictures it knows the browser has the bytes of.
  var held = {};
  var pictures = {};
  var prints = new WeakMap();

  function keyOf(round, kind, id) { return ['cb-draft', board().id, round, kind, id].join(':'); }

  function roundOf(key) { return Number(key.split(':')[2]); }

  function isBlock(v) { return !!v && typeof v === 'object' && !!v.id && !!v.kind; }

  function blockAt(id) {
    var found = null;
    function walk(node, top) {
      if (found || !node || typeof node !== 'object') return;
      if (isBlock(node) && node.id === id) { found = { block: node, top: top, round: top.round }; return; }
      Object.keys(node).forEach(function (k) { walk(node[k], top); });
    }
    (board().blocks || []).forEach(function (b) { walk(b, b); });
    return found;
  }

  function roundIs(n, sent) {
    return (board().rounds || []).some(function (r) { return r.n === n && (r.status === 'sent') === sent; });
  }
  function roundOpen(n) { return roundIs(n, false); }

  function printOf(block) {
    if (!prints.has(block)) {
      prints.set(block, opts.version(JSON.stringify(block, function (k, v) {
        if (k === 'context') return undefined;
        return k && isBlock(v) ? v.id : v;
      })));
    }
    return prints.get(block);
  }

  /** Every field kept, or with `own` this board's alone. A push asks for its own: the
   * others may hold millions of characters. */
  function fields(own) {
    var out = [];
    var under = own ? 'cb-draft:' + board().id + ':' : 'cb-draft:';
    try {
      var s = window.localStorage;
      for (var i = 0; i < s.length; i++) {
        var key = s.key(i);
        if (!key || key.indexOf(under) !== 0) continue;
        var m = /^cb-draft:([^:]+):([0-9]+):([a-z]+):(.+)$/.exec(key);
        if (!m) continue;
        var text = s.getItem(key) || '';
        var f = null;
        try { f = JSON.parse(text); } catch (e) { /* unreadable: dated 0, so it expires */ }
        f = f && typeof f === 'object' ? f : {};
        out.push({
          key: key, board: m[1], round: Number(m[2]), kind: m[3], id: m[4],
          at: f.at || 0, of: f.of, v: f.v, images: f.images || [], chars: key.length + text.length,
        });
      }
    } catch (e) { return []; }
    return out;
  }

  function remove(key) {
    try { window.localStorage.removeItem(key); } catch (e) { /* storage off */ }
  }

  function roundsOldestFirst() {
    var by = {};
    fields().forEach(function (f) {
      var name = f.board + ':' + f.round;
      var r = by[name] || (by[name] = { board: f.board, at: 0, chars: 0, bytes: 0, keys: [] });
      r.at = Math.max(r.at, f.at);
      r.chars += f.chars;
      f.images.forEach(function (img) { r.bytes += img.size || 0; });
      r.keys.push(f.key);
    });
    return Object.keys(by).map(function (name) { return by[name]; }).sort(function (a, b) { return a.at - b.at; });
  }

  /** What the store holds under `key`, null where there is nothing. */
  function stored(key) {
    try { return window.localStorage.getItem(key); } catch (e) { return null; }
  }

  /** Writes a field, or takes away what the store still has of it where there is no room: the
   * older words brought back would read as the last ones. */
  function put(key, field) {
    var text = JSON.stringify(field);
    if (text.length > opts.chars) return remove(key);
    for (;;) {
      try { window.localStorage.setItem(key, text); return; } catch (e) {
        var oldest = roundsOldestFirst().filter(function (r) { return r.board !== board().id; })[0];
        if (!oldest) return remove(key);
        oldest.keys.forEach(remove);
        // A store that will not let go of a key would be asked for it for ever.
        if (fields().some(function (f) { return f.key === oldest.keys[0]; })) return remove(key);
      }
    }
  }

  function inImages(mode, act) {
    return new Promise(function (resolve, reject) {
      var opening = window.indexedDB.open('cb-drafts', 1);
      opening.onupgradeneeded = function () { opening.result.createObjectStore('images', { keyPath: 'id' }); };
      opening.onerror = function () { reject(opening.error); };
      opening.onsuccess = function () {
        var db = opening.result;
        function fail(e) { db.close(); reject(e); }
        try {
          var tx = db.transaction('images', mode);
          var asked = act(tx.objectStore('images'));
          tx.oncomplete = function () { db.close(); resolve(asked); };
          tx.onabort = function () { fail(tx.error); };
        } catch (e) { fail(e); }
      };
    });
  }

  function hold(key, block, of, value, images) {
    if (!value || value.length === 0) delete held[key];
    else held[key] = { block: block, of: of, images: images || [] };
  }

  function putImages(list) {
    if (!list.length) return;
    inImages('readwrite', function (store) {
      list.forEach(function (img) { store.put({ id: img.id, name: img.name, size: img.size, data: img.data }); });
    }).then(function () {
      list.forEach(function (img) { pictures[img.id] = true; });
      opts.landed();
    }).catch(function () { /* kept in the tab alone */ });
  }

  function refsOf(list) {
    return (list || []).map(function (img) { return { id: img.id, name: img.name, size: img.size }; });
  }

  // A picture still being read back counts as the comment's own: a comment rewritten
  // before it lands would otherwise be kept without it.
  function commentImages(c) { return (c.waiting || []).concat(refsOf(c.images)); }

  // Each of a strip's screens takes a new id when the strip is posted again, so a comment
  // on one is kept with the strip's titles, by which opts.carry finds its screen.
  function commentField(c, top) {
    var v = { id: c.id, blockId: c.blockId, anchor: c.anchor, text: c.text, under: top.id };
    if (c.lostScreen) v.lostScreen = c.lostScreen;
    else if (top.kind === 'strip') {
      v.strip = { id: top.id, kind: 'strip', shots: (top.shots || []).map(function (s) {
        return { title: s.title, after: s.after && { id: s.after.id }, before: s.before && { id: s.before.id } };
      }) };
    }
    return { v: v, images: commentImages(c) };
  }

  /** The block a queued comment is kept under: its own, or the strip its screen left. */
  function homeOf(c) { return blockAt(c.lostScreen ? c.lostScreen.strip : c.blockId); }

  /** What this tab would write of a queued comment now, null where its block is gone. */
  function jsonOf(c) {
    var home = homeOf(c);
    return home && JSON.stringify(commentField(c, home.top));
  }

  /** Whether the board already holds queued comment `c` as sent, by another tab that
   * brought back the same one: a sent comment carries no queue id, so it is known by what
   * it says, where, and being sent after `c` was made (its id is its time, src/ui.mjs). */
  function delivered(c) {
    var a = c.anchor || {};
    return (board().comments || []).some(function (s) {
      var b = s.anchor || {};
      return s.blockId === c.blockId && s.text === c.text && a.kind === b.kind
        && (a.ref || '') === (b.ref || '') && (a.time == null ? null : a.time) === (b.time == null ? null : b.time)
        && (s.images || []).length === commentImages(c).length && Date.parse(s.createdAt) >= Math.floor(c.id / 1000);
    });
  }

  /** Drops what can no longer be sent as it was made: every field of a round that went
   * out, and an answer or an open comment box whose block changed or left the board. */
  function settle() {
    fields(true).forEach(function (f) {
      if (roundIs(f.round, true)) return remove(f.key);
      // A round this tab has not heard of yet is another tab's to settle.
      if (f.kind === 'comment' || !roundOpen(f.round)) return;
      var home = blockAt(f.kind === 'images' ? f.id.split(':')[1] : f.id);
      if (!home || (f.kind !== 'images' && f.of !== printOf(home.block))) remove(f.key);
    });
  }

  /** Drops the rounds past their days, then the oldest of other boards past the limits;
   * whether any went. */
  function trim() {
    var chars = 0, bytes = 0, went = false;
    var oldest = Date.now() - opts.days * 86400000;
    var live = roundsOldestFirst().filter(function (r) {
      if (r.at < oldest) { r.keys.forEach(remove); went = true; return false; }
      chars += r.chars;
      bytes += r.bytes;
      return true;
    });
    live.forEach(function (r) {
      var frees = chars > opts.chars || (bytes > opts.imageBytes && r.bytes > 0);
      if (r.board === board().id || !frees) return;
      r.keys.forEach(remove);
      chars -= r.chars;
      bytes -= r.bytes;
      went = true;
    });
    return went;
  }

  /** Deletes every stored picture no field of any board names. */
  function sweep() {
    inImages('readwrite', function (store) {
      var keys = store.getAllKeys();
      keys.onsuccess = function () {
        var named = {};
        fields().forEach(function (f) { f.images.forEach(function (img) { named[img.id] = true; }); });
        keys.result.forEach(function (id) { if (!named[id]) store.delete(id); });
      };
    }).catch(function () { /* no store, nothing to sweep */ });
  }

  return {
    /** Keeps a question's `pick`, `note` or `defer`, or a block's open comment box
     * (`form`), as it now stands; null drops it. */
    keep: function (kind, id, value) {
      var home = blockAt(id);
      if (!home) return;
      var key = keyOf(home.round, kind, id);
      hold(key, id, printOf(home.block), value);
      if (value == null) remove(key);
      else if (roundOpen(home.round)) put(key, { at: Date.now(), of: printOf(home.block), v: value });
    },

    /** Keeps the pictures on one composer ('note:<id>', 'answer:<id>', 'comment:<id>'), and the
     * names of those of it that have not come back (`waiting`). */
    keepImages: function (composer, list, waiting) {
      var home = blockAt(composer.split(':')[1]);
      if (!home) return;
      var key = keyOf(home.round, 'images', composer);
      var refs = (waiting || []).concat(refsOf(list));
      hold(key, composer.split(':')[1], null, refs, list);
      if (!refs.length) return remove(key);
      if (!roundOpen(home.round)) return;
      // The field first: sweep() deletes a picture no field names.
      put(key, { at: Date.now(), images: refs });
      putImages(list);
    },

    /** Keeps the queue as it now stands, writing only the comments this tab changed. Each is
     * marked with the top-level block it sits in (`under`), which outlives an amend that takes
     * its own block away: such a comment stays as it was last written. */
    keepComments: function (list) {
      var queued = {};
      list.forEach(function (c) {
        queued[c.id] = true;
        if (c.elsewhere) return;
        var home = homeOf(c);
        if (!home || !roundOpen(home.round)) return;
        c.under = home.top.id;
        var field = commentField(c, home.top);
        var json = JSON.stringify(field);
        if (keptComments[c.id] && keptComments[c.id].json === json) return;
        var key = keyOf(home.round, 'comment', c.id);
        var was = stored(key) !== null;
        put(key, Object.assign({ at: Date.now() }, field));
        // No room for the new words: a tab that brought the old ones back hears they are old.
        if (was && stored(key) === null) put(key, { at: Date.now(), reworded: true });
        keptComments[c.id] = { key: key, json: json, text: stored(key) };
        putImages(c.images || []);
      });
      Object.keys(keptComments).forEach(function (id) {
        if (queued[id]) return;
        var key = keptComments[id].key;
        // Said rather than removed, or a tab that brought the same comment back would send it:
        // a key that is only missing was sent, or made room for something else.
        if (roundOpen(roundOf(key))) put(key, { at: Date.now(), gone: true });
        else remove(key);
        delete keptComments[id];
      });
    },

    /** The queue `list` as the other tabs of this board have left it: a comment one of them
     * reworded since this tab read it reads as it does there, `waiting` naming the pictures
     * whose bytes this tab lacks, and one deleted there is gone. One reworded there in words
     * the store had no room for is `elsewhere`: they stand in that tab alone, and these are
     * old. `list` itself when no tab changed any. */
    fromOtherTabs: function (list) {
      var changed = false;
      var now = [];
      list.forEach(function (c) {
        var kept = keptComments[c.id];
        var text = kept ? stored(kept.key) : null;
        if (text === null || text === kept.text) { now.push(c); return; }
        var f = JSON.parse(text);
        changed = true;
        if (f.gone) { delete keptComments[c.id]; return; }
        if (!f.v) {
          keptComments[c.id] = { key: kept.key, json: kept.json, text: text };
          now.push(Object.assign({}, c, { elsewhere: true }));
          return;
        }
        var here = {};
        (c.images || []).forEach(function (img) { here[img.id] = img; });
        var next = Object.assign({}, c, { anchor: f.v.anchor, text: f.v.text, waiting: undefined, elsewhere: undefined });
        next.images = f.images.map(function (ref) { return here[ref.id]; }).filter(Boolean);
        var lacking = f.images.filter(function (ref) { return !here[ref.id]; });
        if (lacking.length) next.waiting = lacking;
        // As this tab would write it, so it does not write back what it just read.
        keptComments[c.id] = { key: kept.key, json: jsonOf(next), text: text };
        now.push(next);
      });
      return changed ? now : list;
    },

    settle: settle,

    /** Whether the board holds block `id`, at any depth: the daemon drops a comment on none. */
    holds: function (id) { return !!blockAt(id); },

    /** What would be lost with this tab, null when nothing would: `{ comments }`, those of the
     * queue `list` the store does not hold, none where it is a pick, a note, an open comment
     * box or a picture. Read off the store itself: another tab may have made room by them. */
    alone: function (list) {
      function stands(key, images) {
        return stored(key) !== null && images.every(function (img) { return pictures[img.id]; });
      }
      var comments = list.filter(function (c) {
        var kept = keptComments[c.id];
        // A comment whose one picture is lost has nothing more to lose, nor has one in old words.
        return !c.elsewhere && (c.text || (c.images || []).length > 0)
          && !(kept && roundOpen(roundOf(kept.key)) && stands(kept.key, c.images || []) && !JSON.parse(stored(kept.key)).reworded);
      });
      var fields = Object.keys(held).some(function (key) {
        var home = blockAt(held[key].block);
        // One of a round sent, or of a question that reads differently now, is no one's to send.
        return home && roundOpen(home.round) && (!held[key].of || held[key].of === printOf(home.block))
          && !stands(key, held[key].images);
      });
      return comments.length || fields ? { comments: comments } : null;
    },

    /** `list` without what went out: a comment the board holds as sent, and the old words of
     * one another tab reworded, once their round is sent. */
    undelivered: function (list) {
      return list.filter(function (c) {
        return !delivered(c) && !(c.elsewhere && roundIs(roundOf(keptComments[c.id].key), true));
      });
    },

    /** Puts what is kept for this board into `state` (`selections`, `notes`, `deferred`,
     * `forms`), and answers the queued comments and the composers' pictures, whose bytes
     * readImages brings. */
    restore: function (state) {
      trim();
      settle();
      var comments = [];
      var images = [];
      fields(true).forEach(function (f) {
        if (f.kind === 'pick') state.selections[f.id] = f.v;
        if (f.kind === 'note') state.notes[f.id] = f.v;
        if (f.kind === 'defer') state.deferred[f.id] = f.v;
        if (f.kind === 'form') state.forms[f.id] = f.v;
        if (f.kind === 'images') images.push({ key: f.id, refs: f.images });
        if (f.kind !== 'comment') hold(f.key, f.kind === 'images' ? f.id.split(':')[1] : f.id, f.of, f.kind === 'images' || f.v);
        if (f.kind !== 'comment' || !f.v) return;
        var c = Object.assign({}, f.v, { images: [] });
        if (f.images.length) c.waiting = f.images;
        if (c.strip) c = opts.carry([c], { blocks: [c.strip] }, board())[0];
        delete c.strip;
        if (delivered(c)) return remove(f.key);
        keptComments[c.id] = { key: f.key, json: jsonOf(c), text: stored(f.key) };
        comments.push(c);
      });
      comments.sort(function (a, b) { return a.id - b.id; });
      return { comments: comments, images: images };
    },

    /** The kept pictures under `ids`, by id; one no longer there is absent. Rejects when
     * the store cannot be read, or has not answered in three seconds: a Send waits on it. */
    readImages: function (ids) {
      return new Promise(function (resolve, reject) {
        var timer = setTimeout(function () { reject(new Error('the picture store did not answer')); }, 3000);
        if (timer && typeof timer.unref === 'function') timer.unref();
        inImages('readonly', function (store) {
          return ids.map(function (id) { return store.get(id); });
        }).then(function (asked) {
          var found = {};
          asked.forEach(function (r) { if (r.result) { found[r.result.id] = r.result; pictures[r.result.id] = true; } });
          resolve(found);
        }, reject).then(function () { clearTimeout(timer); });
      });
    },

    sweep: sweep,

    /** What a page that is no board does for the store: trims it, pictures too. */
    tidy: function () { if (trim()) sweep(); },
  };
}

/** The whole script of a home page: what is past its days goes though no board is opened. The
 * limits wait for a board page, which never trims the board it shows: a Send lands on a home
 * page, and would lose there what waits on the board it left. */
export const tidyDraftsScript = `(${openDrafts.toString()})(function () { return {}; }, { days: ${DRAFT_DAYS}, chars: Infinity, imageBytes: Infinity }).tidy();`;
