
(function () {
  // THE ID RULE FOR THIS WHOLE FILE, stated here once: every id lookup is
  // tag/type-qualified, never a bare getElementById or a bare '#id' selector.
  // Board content is markdown snapshotted from arbitrary files (src/markdown.mjs's
  // threat-model comment), and a heading or top-level list item mints an id of its
  // own through slugify -- '## Board data' becomes a second id="board-data", and a
  // composed id like 'comment-form-q1' is exactly as mintable. Only render.mjs's
  // OWN element ever carries the matching tag (<script>, <form>, <div>, <button>,
  // <nav>, <span>): a heading is always <h1>-<h6> and a list item always <li>, so
  // the qualifier removes the collision, and the tree-order dependence it used to
  // rest on, entirely. test/check-archive-ids.mjs pins both halves -- a real board
  // whose markdown mints every one of these ids as a heading, and a static sweep
  // of all three client scripts that fails the moment a bare lookup comes back.
  //
  // This lookup is the loudest case: a bare id lookup for 'board-data' returned
  // the heading, JSON.parse threw on its text, and the whole client IIFE died
  // before body.readonly was ever applied -- a file:// archive then rendered as if
  // it were a live, writable board.
  var dataEl = document.querySelector('script#board-data[type="application/json"]');
  if (!dataEl) return;
  var board = JSON.parse(dataEl.textContent);
  var boardId = board.id;
  var readonly = (location.protocol === 'file:');
  if (readonly) document.body.classList.add('readonly');

  // The Home mark goes to Boards when this browser had it open last (HOME_STORAGE_KEY in
  // src/ui.mjs), else to Flow at '/'.
  try {
    if (window.localStorage.getItem('cb-home') === '/boards') {
      var homeLink = document.querySelector('a.back-to-index');
      if (homeLink) homeLink.setAttribute('href', '/boards');
    }
  } catch (e) { /* storage off: the mark keeps '/' */ }

  // Marks the innermost element under the cursor for the page's OWN generic
  // anchor gesture (the delegated document-level listener further down), so the
  // click-to-anchor gesture is visible before it is used. An html stage's
  // element-level hover lives in a SEPARATE
  // document -- its own class, of the same name by convention but declared and
  // applied entirely inside the injected agent script src/render.mjs's
  // 'stageAgentScript' carries, never here; see that file's design comment for
  // why the two are independent (this page's stylesheet deliberately does not
  // reach into the stage's document -- QUIRKS.md "Two stylesheets, one
  // palette").
  var STAGE_HOVER_CLASS = 'cb-anchor-hover';

  var pendingComments = [];
  // A stable per-entry id, never reused, so a queued comment can be
  // addressed for edit/delete even when several on the same block share one
  // anchor (a whole-block comment carries no ref at all -- see
  // removePendingComment's own comment, src/anchor.mjs). Never sent to the
  // server, which numbers a comment itself. Counted up from the clock, since a queued comment
  // outlives its tab (src/drafts.mjs) and two tabs on one board share a store:
  // no two loads may mint the same id, and an id tells when its comment was made.
  var nextPendingId = Date.now() * 1000 + Math.floor(Math.random() * 1000);
  var selections = {};   // qid -> string (single/text) | string[] (multi/rank)
  var notes = {};
  var deferred = {};     // qid -> bool, the per-question defer affordance
  // Images pasted or dropped on a composer and not sent yet, keyed as its
  // '.thumb-row' is ('note:<qid>', 'answer:<qid>', 'comment:<blockId>'), each
  // { id, name, size, data } with 'data' the data: URL a submit carries. A queued
  // comment takes its form's list with it ('images' on its pendingComments entry).
  var draftImages = {};
  // blockId -> the open comment box on it that holds something not added yet, as
  // keepCommentForm reads it off the form.
  var formDrafts = {};

  // Comment mode: off by default, so every ordinary
  // widget handler below runs exactly as it always has. Declared here, at the very
  // top alongside the other page-lifetime state, because it is read from inside
  // wireRoot's per-widget handlers (guarding single/multi/rank/defer against
  // mutating an answer while the reviewer is mid-anchor-click) as well as from the
  // generic anchor hover/click listeners further down -- both need one shared,
  // page-lifetime flag, never a per-wire-pass local.
  var commentMode = false;

  // Which html-stage <iframe>s have a stage-side agent that confirmed 'ready'
  // (see the design comment above src/render.mjs's 'stageAgentScript'). A stage
  // clears its own in-progress hover locally the moment it hears
  // 'commentMode: false' over postMessage ('stageAgentScript''s own 'mode'
  // handler) -- with 'allow-same-origin' dropped the parent cannot reach
  // 'contentDocument'/'contentWindow.document' to do it from here.
  //
  // A WeakSet, not a plain array: it only ever answers "is this specific,
  // still-referenced frame one I've heard from" ('isWiredStage',
  // 'markStageWired' below), and membership is never enumerated. Every caller
  // that needs to ACT on "every wired stage" derives its candidate list fresh
  // from the live DOM ('qsa('.html-stage', document)') and filters through
  // 'isWiredStage', so a frame an amend has already replaced -- or a placeholder
  // document nothing will ever click again -- is simply absent from that list
  // and costs nothing, with no cleanup pass of its own.
  var wiredStageFrames = typeof WeakSet === 'function' ? new WeakSet() : null;
  function isWiredStage(frame) { return !!wiredStageFrames && wiredStageFrames.has(frame); }
  function markStageWired(frame) { if (wiredStageFrames) wiredStageFrames.add(frame); }

  // A theme switch redraws every mermaid diagram in
  // place -- wireMermaidBlock (below) runs again against whatever fresh <svg>
  // that redraw leaves behind, so the pin layer repositions and (still
  // node-id-anchored) pins survive. Its click listener must NOT be
  // re-attached on that second pass, or a reader cycling the theme control
  // several times ends up with several stacked handlers minting several
  // comments per click -- the exact 'every resize would stack another click
  // handler' hazard refreshPins' own comment already names for html stages,
  // from a different trigger. Same WeakSet shape as wiredStageFrames just
  // above, for the same reason: membership only ever answers 'has this exact
  // <pre> already gotten its listener', never enumerated.
  var mermaidWiredBlocks = typeof WeakSet === 'function' ? new WeakSet() : null;
  function isMermaidBlockWired(preEl) { return !!mermaidWiredBlocks && mermaidWiredBlocks.has(preEl); }
  function markMermaidBlockWired(preEl) { if (mermaidWiredBlocks) mermaidWiredBlocks.add(preEl); }

  // Each pre.mermaid's ORIGINAL diagram source, stashed the first time
  // renderMermaidBlocks (below) runs it: mermaid.run() overwrites the node's
  // own content with the rendered SVG and marks it processed, so a second run
  // against the same node is a no-op unless the source goes back in first --
  // and once the SVG is in, the source is gone from the DOM; it cannot be
  // re-derived from the rendered markup afterwards. A WeakMap, not a data
  // attribute: nothing else in this file re-serialises a block's own content
  // into its markup a second time, and the source can be arbitrarily long.
  var mermaidSourceByBlock = typeof WeakMap === 'function' ? new WeakMap() : null;

  // Pure diff between two board JSON snapshots (added/changed block ids, rounds
  // that just became sent) -- unit-tested directly in test/check-pure.mjs via
  // src/patch.mjs. This is the EXACT same function, spliced in verbatim by
  // Function.prototype.toString() at build time (see src/ui.mjs), not a hand copy,
  // so the tested behaviour and this browser copy can never drift apart.
  var computeBoardPatch = function computeBoardPatch(prevBoard, nextBoard) {
  /** Every block in display order, nested ones included: a question's `context`
   * blocks and both sides of a compare block are blocks with their own ids and
   * their own rendered widgets/comment forms. */
  function flattenBlocks(blocks, out) {
    (blocks || []).forEach(function (b) {
      if (!b || typeof b !== 'object') return;
      out.push(b);
      if (b.context) flattenBlocks(b.context, out);
      if (b.left && b.left.block) flattenBlocks([b.left.block], out);
      if (b.right && b.right.block) flattenBlocks([b.right.block], out);
      // choose-between-rendered-variants: an option's own `block`
      // is a nested block with its own id, its own rendered widget and its own
      // comment form, exactly like a compare side's -- walked here for the
      // same reason the two lines above are, or an amend that replaced only an
      // option's block would report nothing changed and the reviewer's stale
      // field state against the OLD option content would ride along.
      if (b.options) flattenBlocks(b.options.map(function (o) { return o.block; }).filter(Boolean), out);
      if (b.shots) b.shots.forEach(function (s) { if (s) flattenBlocks([s.after, s.before].filter(Boolean), out); });
    });
    return out;
  }

  /** A block's own content, WITHOUT its nested children: comparing whole subtrees
   * would report a compare/question block as changed merely because something
   * nested inside it changed, and the client would then clear field state for a
   * block that did not actually change. Each nested block is compared on its own
   * account instead, under its own id. The two `label`s are pulled up because
   * they belong to the compare block itself, not to either nested block.
   * `options` (choose-between-rendered-variants) is handled the same way: each
   * option's own `block` is dropped from the comparison (compared separately,
   * under its own id, by the flattened walk above) and replaced with just the
   * nested block's id, so the SET of options / which block each one points at
   * is still compared, without re-comparing either option's entire nested
   * content a second time. */
  function ownContent(block) {
    var copy = {};
    Object.keys(block).forEach(function (k) {
      if (k === 'context' || k === 'left' || k === 'right' || k === 'options' || k === 'shots') return;
      copy[k] = block[k];
    });
    if (block.shots) {
      copy.shots = block.shots.map(function (s) {
        return { title: s.title, summary: s.summary, afterId: s.after ? s.after.id : null, beforeId: s.before ? s.before.id : null };
      });
    }
    if (block.left) copy.leftLabel = block.left.label;
    if (block.right) copy.rightLabel = block.right.label;
    if (block.options) {
      copy.options = block.options.map(function (o) {
        return { label: o.label, description: o.description, preview: o.preview, blockId: o.block ? o.block.id : null };
      });
    }
    return copy;
  }

  var prevBlocksById = {};
  flattenBlocks(prevBoard.blocks, []).forEach(function (b) { prevBlocksById[b.id] = b; });

  var addedBlockIds = [];
  var changedBlockIds = [];
  flattenBlocks(nextBoard.blocks, []).forEach(function (b) {
    var prev = prevBlocksById[b.id];
    if (!prev) {
      addedBlockIds.push(b.id);
    } else if (JSON.stringify(ownContent(prev)) !== JSON.stringify(ownContent(b))) {
      changedBlockIds.push(b.id);
    }
  });

  var prevRoundsByN = {};
  (prevBoard.rounds || []).forEach(function (r) { prevRoundsByN[r.n] = r; });

  var roundsNewlyOpen = [];
  var roundsNowSent = [];
  (nextBoard.rounds || []).forEach(function (r) {
    var prev = prevRoundsByN[r.n];
    if (!prev) {
      roundsNewlyOpen.push(r.n);
    } else if (prev.status !== 'sent' && r.status === 'sent') {
      roundsNowSent.push(r.n);
    }
  });

  return {
    addedBlockIds: addedBlockIds,
    changedBlockIds: changedBlockIds,
    roundsNewlyOpen: roundsNewlyOpen,
    roundsNowSent: roundsNowSent,
  };
};

  // The hint rule, spliced in the same way and for the same
  // reason: the exact function test/check-comment-mode.mjs's hint checks run
  // against IS src/anchor.mjs's composeHint, not a second, hand-written copy of
  // its logic. Gathering the DOM inputs this takes (buildHint, below) stays here, same
  // split as buildSteps being parity-bound while "which element did the click
  // land on" is not.
  var composeHint = function composeHint(text, tagName, insideCompare, compareLabel, blockKind) {
  var ROLE_WORD = { button: 'button', a: 'link', img: 'image', input: 'field', textarea: 'field', select: 'menu' };
  var BLOCK_NOUN = { html: 'stage', mermaid: 'diagram', code: 'reference', question: 'question', compare: 'comparison', markdown: 'block' };
  var tag = String(tagName || '').toLowerCase();
  // `tag`/`blockKind` come from the mock's own markup and the caller's
  // block kind respectively -- both attacker/author-influenced strings. An
  // unguarded `ROLE_WORD[tag]` walks the prototype chain for a tag like
  // 'constructor', returning `Object` (the constructor FUNCTION, not a role
  // word), which `JSON.stringify` then silently drops when the anchor is
  // persisted. `hasOwnProperty` closes that off the same way `decodeEntities`
  // below already guards its own `NAMED_ENTITIES` lookup.
  var role = Object.prototype.hasOwnProperty.call(ROLE_WORD, tag) ? ROLE_WORD[tag] : undefined;
  var context = insideCompare
    ? (String(compareLabel || '') + ' ' + (Object.prototype.hasOwnProperty.call(BLOCK_NOUN, blockKind) ? BLOCK_NOUN[blockKind] : 'block')).replace(/\s+/g, ' ').trim()
    : '';
  // The role word ("... button") is appended ONLY alongside real context --
  // without something to disambiguate against, an element's own text is already
  // unambiguous on its own block, and suppressing the role word there is what
  // keeps the plain html-stage hint ('Send', not 'Send button')
  // unchanged outside a compare.
  var identity = text ? (context && role ? text + ' ' + role : text) : (role || tag);
  // Coerced to a string so this function can never return anything else --
  // every input above is now guarded, but the return stays defensive
  // rather than relying on that staying true forever.
  return String(context ? identity + ' in ' + context : identity);
};

  // The two pure functions called out
  // for extraction, spliced in the same way and for the same reason as
  // composeHint just above -- src/anchor.mjs is the module test/check-pure.mjs
  // imports and checks directly, and this is the exact same code, not a
  // second hand-written copy that could silently drift. See that module's own
  // comment for the full design (why 'id', not 'blockId'+'anchor', identifies
  // a queued comment for removal; why a sent comment can never match).
  var findPendingCommentForAnchor = function findPendingCommentForAnchor(pendingComments, blockId, anchor) {
  // A video comment's second is part of its target: another second on the same
  // video is a different anchor, never a duplicate of this one.
  function sameTarget(a, b) {
    if (!a || !b) return false;
    return a.kind === b.kind && (a.ref || '') === (b.ref || '')
      && (a.time == null ? null : a.time) === (b.time == null ? null : b.time);
  }
  var list = pendingComments || [];
  for (var i = 0; i < list.length; i++) {
    var c = list[i];
    if (c && c.blockId === blockId && sameTarget(c.anchor, anchor)) return c;
  }
  return undefined;
};
  var removePendingComment = function removePendingComment(pendingComments, id) {
  var list = pendingComments || [];
  var out = [];
  for (var i = 0; i < list.length; i++) {
    if (list[i] && list[i].id === id) continue;
    out.push(list[i]);
  }
  return out;
};
  var carryPendingToStripShots = function carryPendingToStripShots(pendingComments, prevBoard, nextBoard) {
  function screens(board) {
    var out = { byId: Object.create(null), titled: Object.create(null) };
    ((board && board.blocks) || []).forEach(function (b) {
      if (!b || b.kind !== 'strip') return;
      var titled = out.titled[b.id] = Object.create(null);
      (b.shots || []).forEach(function (shot) {
        if (!shot) return;
        var same = titled[shot.title] || (titled[shot.title] = []);
        ['after', 'before'].forEach(function (side) {
          if (shot[side]) out.byId[shot[side].id] = { strip: b.id, title: shot.title, at: same.length, side: side };
        });
        same.push(shot);
      });
    });
    return out;
  }
  var was = screens(prevBoard);
  var now = screens(nextBoard);
  return (pendingComments || []).map(function (c) {
    var from = c && !now.byId[c.blockId] ? was.byId[c.blockId] : null;
    if (!from) return c;
    var before = was.titled[from.strip][from.title];
    var after = (now.titled[from.strip] && now.titled[from.strip][from.title]) || [];
    var block = after.length === before.length ? after[from.at][from.side] : null;
    if (block) return Object.assign({}, c, { blockId: block.id });
    return Object.assign({}, c, { lostScreen: { strip: from.strip, title: from.title, side: from.side } });
  });
};

  // A video comment's second and its label suffix, spliced the same way: the
  // rule the stage, this page and the server's anchor sanitizer agree on.
  var videoSecond = function videoSecond(value) {
  if (typeof value !== 'number' || !Number.isFinite(value) || value < 0 || value > 86400) return null;
  return Math.floor(value);
};
  var videoTimeSuffix = function videoTimeSuffix(second) {
  var s = Math.floor(second);
  var h = Math.floor(s / 3600);
  var m = Math.floor((s % 3600) / 60);
  var sec = s % 60;
  function two(n) { return (n < 10 ? '0' : '') + n; }
  return ' at ' + (h ? h + ':' + two(m) : String(m)) + ':' + two(sec);
};

  // Two pure round facts from src/badge.mjs, spliced the same way: the
  // pager names a round with the SAME function src/render.mjs printed that
  // round's own label with, and it asks whether the page it is flipping to is a
  // full-viewport artifact with the SAME function that decided how the server
  // rendered it. Both are the "one implementation, embedded not copied" rule --
  // a hand-written twin here would be free to disagree with the markup on
  // screen, and nothing would catch it.
  var roundNumberLabel = function roundNumberLabel(n) {
  return 'Round ' + n;
};
  var roundPageLabel = function roundPageLabel(n, title) {
  return title ? roundNumberLabel(n) + ' · ' + title : roundNumberLabel(n);
};
  var foldRounds = function foldRounds({ rounds, current, owed }) {
  var at = rounds.indexOf(current);
  var items = [];
  var run = [];
  rounds.forEach(function (n, i) {
    var kept = i === 0 || i === rounds.length - 1 || Math.abs(i - at) <= 2 || owed.indexOf(n) !== -1;
    if (!kept) { run.push(n); return; }
    if (run.length === 1) items.push(run[0]);
    else if (run.length) items.push('gap');
    run = [];
    items.push(n);
  });
  return items;
};
  var PAGER_GAP_LABEL = "Show all rounds";
  var roundCountLabel = function roundCountLabel(n, total) {
  return n + ' / ' + total;
};
  var roundCountName = function roundCountName(n, total, waits) {
  return roundNumberLabel(n) + ' of ' + total + (waits ? ', another round waits for an answer' : '') + '. ' + PAGER_GAP_LABEL;
};
  var isPageRound = function isPageRound(blocks) {
  return blocks.length === 1 && blocks[0].kind === 'html' && !blocks[0].error;
};
  // ADR 98: whether the round on screen has anything the comment-mode toggle
  // could ever anchor to -- spliced the same way, so refreshPager's own
  // round-uncommentable toggle (below, this file) and src/render.mjs's
  // first-paint decision can never disagree about which rounds qualify.
  var roundHasCommentable = function roundHasCommentable(blocks) {
  function visit(b) {
    if (!b) return false;
    if (b.kind === 'html' || b.kind === 'mermaid') return true;
    if (b.kind === 'question') {
      return (b.context || []).some(visit) || (b.options || []).some(o => visit(o.block));
    }
    if (b.kind === 'compare') {
      return visit(b.left && b.left.block) || visit(b.right && b.right.block);
    }
    if (b.kind === 'strip') {
      return (b.shots || []).some(s => s && (visit(s.after) || visit(s.before)));
    }
    return false;
  }
  return blocks.some(visit);
};

  // Same technique a third time: whether a round is *awaited* (CONTEXT.md
  // "Awaited") is what markPendingRound below gates the tab mark on, and what
  // the banner's own click target (oldestAwaitedRoundNumber) reads to find the
  // oldest one still waiting -- the exact same
  // predicate src/indexpage.mjs's badge count and src/server.mjs's
  // drainUndeliveredComments read, spliced in rather than hand-copied so a legacy
  // round (minted before ADR.md entry 45, carrying neither an awaited flag nor an
  // awaitDeadline at all) falls back to the identical shape-based inference on
  // every side instead of three that could quietly disagree. questionBlocks is
  // roundIsAwaited's own dependency (its legacy fallback), spliced for the same
  // reason, not because anything else here calls it directly.
  var questionBlocks = function questionBlocks(board) {
  const out = [];
  const visit = b => {
    if (!b) return;
    if (b.kind === 'question') {
      out.push(b);
      (b.context || []).forEach(visit);
      // choose-between-rendered-variants: an option's own block can
      // itself be a nested question (the same generality context/compare
      // already allow), so its answer has to reach applySubmit's answerable
      // set and buildPacket the same way a context/compare-nested question's
      // does.
      (b.options || []).forEach(o => visit(o && o.block));
    }
    if (b.kind === 'compare') {
      visit(b.left?.block);
      visit(b.right?.block);
    }
  };
  for (const b of board.blocks) visit(b);
  return out;
};
  var roundIsAwaited = function roundIsAwaited(board, r) {
  if (!r) return false;
  if (typeof r.awaited === 'boolean') return r.awaited;
  return questionBlocks(board).some(q => q.round === r.n);
};

  // The waiting signal, spliced the same way and in
  // dependency order (each one calls only a name already assigned above it --
  // 'var' hoisting makes the DECLARATION order irrelevant, but the ASSIGNMENT
  // still has to run top to bottom before any of these is ever CALLED, which it
  // does, since every line here runs synchronously at IIFE start). Real
  // functions, not a hand-written twin: badge.mjs's own header comment is what
  // explains why only THIS file may ever call roundIsCurrentlyAwaited/
  // roundCountdownText/pageBoardPillMeta/roundDeadlineMoves with a real clock --
  // src/render.mjs never does, so a rendered page stays a pure function of its
  // board JSON.
  var ROUND_COUNTDOWN_TITLE = "Time left before this round's wait ends";
  var PILL_READONLY_TITLE = "No agent is listening on this page -- commenting is off.";
  var ROUND_OPEN_UNAWAITED_TITLE = "No agent is waiting live right now -- comments and answers sent here are saved and reach the next agent that reads the board.";
  var PILL_SUBMITTED_TITLE = "This round was submitted -- the answer already went out.";
  var PAGE_SEND_EXPIRED_LABEL = "Saved for the next agent";
  var PAGE_SEND_EXPIRED_TITLE = "This round ended. Comments left here are stored and reach the next agent that reads the board.";
  var roundIsAwaitedOpen = function roundIsAwaitedOpen(round) {
  return !!round && round.status === 'open' && round.awaited === true;
};
  var roundIsCurrentlyAwaited = function roundIsCurrentlyAwaited(round, nowMs) {
  return roundIsAwaitedOpen(round) && !!round.awaitDeadline && Date.parse(round.awaitDeadline) > nowMs;
};
  var roundCountdownText = function roundCountdownText(round, nowMs) {
  if (!roundIsCurrentlyAwaited(round, nowMs)) return null;
  const minutes = Math.ceil((Date.parse(round.awaitDeadline) - nowMs) / 60000);
  return minutes + 'm left';
};
  var pageBoardPillMeta = function pageBoardPillMeta(round, nowMs, fullpage = true, sendable = false) {
  const countdown = roundCountdownText(round, nowMs);
  if (countdown) return { text: countdown, title: ROUND_COUNTDOWN_TITLE };
  if (!fullpage && round && round.status === 'sent') return { text: 'submitted', title: PILL_SUBMITTED_TITLE };
  // Asked as "not sent", not "still open": ADR 114 -- an ORDINARY board's
  // abandoned round keeps its live widgets and a working Send exactly like a
  // lapsed one, so telling the reviewer "commenting is off" above a live Send
  // button is the same false statement on both.
  const unsent = !fullpage && !!round && round.status !== 'sent';
  return {
    text: unsent && sendable ? 'open' : 'read-only',
    title: unsent ? ROUND_OPEN_UNAWAITED_TITLE : PILL_READONLY_TITLE,
  };
};
  // ADR 145: the same gate the daemon's activity route applies, spliced here
  // rather than hand-copied so the page and the route can never quietly
  // disagree about which rounds take an activity report.
  var roundDeadlineMoves = function roundDeadlineMoves(round, nowMs) {
  return roundIsCurrentlyAwaited(round, nowMs) && round.movingDeadline === true;
};

  // Everything above but comment mode is kept in the browser as it is made, so a
  // reload, a closed tab or a visit to another board brings it back.
  var boardVersion = function boardVersion(text) {
  var h1 = 0xdeadbeef ^ text.length;
  var h2 = 0x41c6ce57 ^ text.length;
  for (var i = 0; i < text.length; i++) {
    var c = text.charCodeAt(i);
    h1 = Math.imul(h1 ^ c, 2654435761);
    h2 = Math.imul(h2 ^ c, 1597334677);
  }
  h1 = Math.imul(h1 ^ (h1 >>> 16), 2246822507) ^ Math.imul(h2 ^ (h2 >>> 13), 3266489909);
  h2 = Math.imul(h2 ^ (h2 >>> 16), 2246822507) ^ Math.imul(h1 ^ (h1 >>> 13), 3266489909);
  var hex = function (n) { return ('0000000' + (n >>> 0).toString(16)).slice(-8); };
  return text.length.toString(36) + '-' + hex(h2) + hex(h1);
};
  var openDrafts = function openDrafts(board, opts) {
  var keptComments = {};
  var prints = new WeakMap();

  function keyOf(round, kind, id) { return ['cb-draft', board().id, round, kind, id].join(':'); }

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

  function fields() {
    var out = [];
    try {
      var s = window.localStorage;
      for (var i = 0; i < s.length; i++) {
        var key = s.key(i);
        var m = /^cb-draft:([^:]+):([0-9]+):([a-z]+):(.+)$/.exec(key || '');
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

  function mine() {
    return fields().filter(function (f) { return f.board === board().id; });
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

  function put(key, field) {
    var text = JSON.stringify(field);
    if (text.length > opts.chars) return;
    for (;;) {
      try { window.localStorage.setItem(key, text); return; } catch (e) {
        var oldest = roundsOldestFirst().filter(function (r) { return r.board !== board().id; })[0];
        if (!oldest) return;
        oldest.keys.forEach(remove);
        // A store that will not let go of a key would be asked for it for ever.
        if (fields().some(function (f) { return f.key === oldest.keys[0]; })) return;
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

  function putImages(list) {
    if (!list.length) return;
    inImages('readwrite', function (store) {
      list.forEach(function (img) { store.put({ id: img.id, name: img.name, size: img.size, data: img.data }); });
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
    var v = { id: c.id, blockId: c.blockId, anchor: c.anchor, text: c.text };
    if (c.lostScreen) v.lostScreen = c.lostScreen;
    else if (top.kind === 'strip') {
      v.strip = { id: top.id, kind: 'strip', shots: (top.shots || []).map(function (s) {
        return { title: s.title, after: s.after && { id: s.after.id }, before: s.before && { id: s.before.id } };
      }) };
    }
    return { v: v, images: commentImages(c) };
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
    mine().forEach(function (f) {
      if (roundIs(f.round, true)) return remove(f.key);
      // A round this tab has not heard of yet is another tab's to settle.
      if (f.kind === 'comment' || !roundOpen(f.round)) return;
      var home = blockAt(f.kind === 'images' ? f.id.split(':')[1] : f.id);
      if (!home || (f.kind !== 'images' && f.of !== printOf(home.block))) remove(f.key);
    });
  }

  function trim() {
    var chars = 0, bytes = 0;
    var oldest = Date.now() - opts.days * 86400000;
    var live = roundsOldestFirst().filter(function (r) {
      if (r.at < oldest) { r.keys.forEach(remove); return false; }
      chars += r.chars;
      bytes += r.bytes;
      return true;
    });
    live.forEach(function (r) {
      if (r.board === board().id || (chars <= opts.chars && bytes <= opts.imageBytes)) return;
      r.keys.forEach(remove);
      chars -= r.chars;
      bytes -= r.bytes;
    });
  }

  return {
    /** Keeps a question's `pick`, `note` or `defer`, or a block's open comment box
     * (`form`), as it now stands; null drops it. */
    keep: function (kind, id, value) {
      var home = blockAt(id);
      if (!home) return;
      var key = keyOf(home.round, kind, id);
      if (value == null) remove(key);
      else if (roundOpen(home.round)) put(key, { at: Date.now(), of: printOf(home.block), v: value });
    },

    /** Keeps the pictures on one composer ('note:<id>', 'answer:<id>', 'comment:<id>'). */
    keepImages: function (composer, list) {
      var home = blockAt(composer.split(':')[1]);
      if (!home) return;
      var key = keyOf(home.round, 'images', composer);
      if (!list.length) return remove(key);
      if (!roundOpen(home.round)) return;
      // The field first: sweep() deletes a picture no field names.
      put(key, { at: Date.now(), images: refsOf(list) });
      putImages(list);
    },

    /** Keeps the queue as it now stands, writing only the comments this tab changed. */
    keepComments: function (list) {
      var queued = {};
      list.forEach(function (c) {
        queued[c.id] = true;
        var home = blockAt(c.lostScreen ? c.lostScreen.strip : c.blockId);
        if (!home || !roundOpen(home.round)) return;
        var field = commentField(c, home.top);
        var json = JSON.stringify(field);
        if (keptComments[c.id] && keptComments[c.id].json === json) return;
        var key = keyOf(home.round, 'comment', c.id);
        keptComments[c.id] = { key: key, json: json };
        put(key, Object.assign({ at: Date.now() }, field));
        putImages(c.images || []);
      });
      Object.keys(keptComments).forEach(function (id) {
        if (queued[id]) return;
        remove(keptComments[id].key);
        delete keptComments[id];
      });
    },

    settle: settle,

    undelivered: function (list) { return list.filter(function (c) { return !delivered(c); }); },

    /** Puts what is kept for this board into `state` (`selections`, `notes`, `deferred`,
     * `forms`), and answers the queued comments and the composers' pictures, whose bytes
     * readImages brings. */
    restore: function (state) {
      trim();
      settle();
      var comments = [];
      var images = [];
      mine().forEach(function (f) {
        if (f.kind === 'pick') state.selections[f.id] = f.v;
        if (f.kind === 'note') state.notes[f.id] = f.v;
        if (f.kind === 'defer') state.deferred[f.id] = f.v;
        if (f.kind === 'form') state.forms[f.id] = f.v;
        if (f.kind === 'images') images.push({ key: f.id, refs: f.images });
        if (f.kind !== 'comment' || !f.v) return;
        var c = Object.assign({}, f.v, { images: [] });
        if (f.images.length) c.waiting = f.images;
        if (c.strip) c = opts.carry([c], { blocks: [c.strip] }, board())[0];
        delete c.strip;
        var home = blockAt(c.lostScreen ? c.lostScreen.strip : c.blockId);
        if (!home || delivered(c)) return remove(f.key);
        keptComments[c.id] = { key: f.key, json: JSON.stringify(commentField(c, home.top)) };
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
          asked.forEach(function (r) { if (r.result) found[r.result.id] = r.result; });
          resolve(found);
        }, reject).then(function () { clearTimeout(timer); });
      });
    },

    /** Deletes every stored picture no field of any board names. */
    sweep: function () {
      inImages('readwrite', function (store) {
        var keys = store.getAllKeys();
        keys.onsuccess = function () {
          var named = {};
          fields().forEach(function (f) { f.images.forEach(function (img) { named[img.id] = true; }); });
          keys.result.forEach(function (id) { if (!named[id]) store.delete(id); });
        };
      }).catch(function () { /* no store, nothing to sweep */ });
    },
  };
};
  var drafts = openDrafts(function () { return board; }, {
    version: boardVersion, carry: carryPendingToStripShots,
    days: 30, chars: 2000000, imageBytes: 209715200,
  });

  function seedAnswers(blockIds, boardData) {
    blockIds.forEach(function (id) {
      var a = (boardData.answers || {})[id];
      if (!a) return;
      if (a.choice != null) selections[id] = a.choice;
      if (a.note) notes[id] = a.note;
      if (a.status === 'deferred') deferred[id] = true;
    });
  }

  seedAnswers(Object.keys(board.answers || {}), board);
  // Ahead of wireRoot, which paints an answer, a note or an open comment box from
  // these same variables on every push.
  var keptImages = [];
  if (!readonly) {
    var kept = drafts.restore({ selections: selections, notes: notes, deferred: deferred, forms: formDrafts });
    pendingComments = kept.comments;
    keptImages = kept.images;
  }

  function qsa(sel, root) { return Array.prototype.slice.call((root || document).querySelectorAll(sel)); }

  /** The controls that stay live when everything else on a round is disabled:
   * the Pull-out on a stage or diagram (ADR.md entry 120), the fold's Show
   * more, and a stage's Show full height bar (ADR.md entry 119). Read by both
   * the readonly pass below and the sent-round pass (markRoundHistory), so a
   * new read-only affordance is one edit, not two that drift apart silently. */
  function staysLive(el) {
    return !!(el.classList && (el.classList.contains('pull-out') || el.classList.contains('fold-toggle')))
      || isStageFoldToggle(el) || isCornerControl(el) || isStripControl(el) || isCopyControl(el);
  }
  function isCopyControl(el) {
    return !!(el.classList && el.classList.contains('copy-btn'));
  }
  function isStripControl(el) {
    return !!(el.classList && (el.classList.contains('strip-step') || el.classList.contains('strip-jump')));
  }
  // A line of its own rather than a third term above, so a sibling control
  // joining the carve-out does not have to rewrite this one.
  function isStageFoldToggle(el) {
    return !!(el.classList && el.classList.contains('stage-fold-toggle'));
  }
  function isCornerControl(el) {
    return !!(el.classList && (el.classList.contains('corner-more-btn') || el.classList.contains('corner-id')));
  }

  // Read-only mode is enforced at the element level, not just by guarding the
  // mutation handlers below: pointer-events:none (src/styles.mjs) stops clicks, but
  // a real <textarea>/<button> still accepts keyboard input and native HTML5 drag
  // unless actually disabled. Belt and suspenders — every input-capable element is
  // hard-disabled here, on top of every handler's own readonly guard.
  //
  // Two deliberate exceptions, both read-only affordances: the fold's Show more
  // control, and the Pull-out on every stage and diagram (ADR.md entry 120).
  // The fold is a reading convenience over content the archive already
  // carries in its own bytes -- disabling it would leave a reader looking at a
  // fade with no way past it, which is strictly worse than not folding at all.
  // As for the lens: 'The lens is view-only under body.readonly. Pan and zoom work in a
  // standalone archive (pure JS, no network, consistent with the archive's
  // guarantee); the comment gesture inside it is gated exactly like every other
  // comment gesture' -- so the control that OPENS it has to stay live, while the
  // gesture INSIDE it stays gated by the same 'readonly || !commentMode' guard
  // every other anchor-minting handler carries. Skipped by class here rather
  // than re-enabled afterwards, so there is never a frame in which it is
  // disabled. (The round badge is the counter-example this is written
  // against: it became a <button>, this loop disabled it, and nobody noticed
  // until review.)
  if (readonly) {
    qsa('textarea, input, button').forEach(function (el) {
      if (staysLive(el)) return;
      el.disabled = true;
    });
    qsa('.rank-list li[draggable]').forEach(function (li) { li.removeAttribute('draggable'); });
    // (src/theme.mjs): the theme control is the one exception -- an
    // archive reader is exactly who needs it. Re-enabled right after the
    // blanket disable above rather than excluded from that selector, so the
    // selector stays one blanket rule (test/check-archive.mjs's readonly checks
    // prove what it reaches, the page board's comment field included) and this
    // reads as the carve-out it is.
    var themeToggleBtn = document.querySelector('button#theme-toggle');
    if (themeToggleBtn) themeToggleBtn.disabled = false;
    // Back-to-top is the second exception, for the same reason and by the same
    // carve-out (ADR.md entry 40): an archived page board is still a page a
    // reader scrolls, and a control that appears the moment they do and then
    // does nothing is worse than none. Unlike the theme control this one needs
    // no matching CSS carve-out -- no body.readonly rule ever hid it (QUIRKS.md
    // "Readonly is locked twice": check BOTH gates, and here only one exists).
    var backToTopEl = document.querySelector('button#back-to-top');
    if (backToTopEl) backToTopEl.disabled = false;
  }

  // Opens (and fills in) blockId's comment-form for a given anchor. Shared by the
  // .comment-btn handler and the html-stage / mermaid element-click handlers
  // (below), so exactly one place decides what "commenting on:" reads. Declared
  // above wireRoot alongside the other anchor helpers: it only ever reads/writes
  // form state already in the document, so (unlike everything wireRoot itself
  // does) it never needs re-scoping per wire pass.
  //
  // anchorDomRef is the generic page-scoped step-path a diagram-node click ALSO
  // mints, alongside its node-id anchorRef -- see src/anchor.mjs's "design"
  // comment for why a mermaid anchor carries both. Non-empty only for anchorKind
  // 'mermaid'; every other caller omits it, harmless since the submit handler
  // below only reads it for that one kind.
  //
  // editing is the existing pendingComments entry this same anchor already
  // matched (findPendingCommentForAnchor), found by the caller and never
  // re-derived here. When present the form is stamped with that entry's own id
  // and prefilled with its text, so THIS form's submit handler replaces the entry
  // rather than queuing a duplicate. Every caller with no such entry omits it,
  // which is what clears a stale edit-target left over from the last anchor this
  // same per-block form happened to be opened for.
  //
  // The lookups here follow this file's tag-qualified id rule (stated once, at
  // the board-data lookup above). Two of them are worth naming: 'comment-list-'
  // is a <div>, not a <ul>, checked against src/render.mjs rather than assumed;
  // and the qualifier survives the diagram lens, since lensAdopt MOVES the real
  // div#comment-target-/form#comment-form- into a <dialog> appended to
  // document.body -- both stay in THIS document, so a document-rooted qualified
  // selector still finds exactly one of each while the lens is open (what it
  // leaves behind is a <span class="lens-slot">, which carries no id at all).
  function openCommentForm(blockId, anchorKind, anchorRef, anchorHint, anchorDomRef, editing, anchorTime) {
    var form = document.querySelector('form#comment-form-' + blockId);
    if (!form) return;
    aimCommentForm(form, document.querySelector('div#comment-target-' + blockId), {
      kind: anchorKind, ref: anchorRef, hint: anchorHint, domRef: anchorDomRef, time: anchorTime, editing: editing && editing.id,
    });
    var input = form.querySelector('input[type=text]');
    if (input) {
      // A DRAFT IN PROGRESS IS NEVER SILENTLY THROWN AWAY. Comment mode makes
      // EVERY click on EVERY block element open this form, so an unconditional
      // write here would let one stray click halfway through writing a remark
      // wipe what had been typed, with no undo and nothing to say it happened.
      // The field is therefore only ever written when there is something to
      // write:
      //   - an 'editing' target -- reopening a queued comment shows that
      //     comment's own text; the reviewer clicked an element they know
      //     already carries one.
      //   - an empty (or whitespace-only) field, where there is nothing to lose.
      // A non-empty draft otherwise travels to the newly-clicked anchor
      // untouched. Deliberate rather than a compromise: the 'commenting on:'
      // label directly above the field is rewritten in the same call and names
      // the new target, so the reviewer can see where the text will land --
      // visible reattachment, and reversible (the delete control), rather than
      // invisible destruction.
      if (editing) input.value = editing.text;
      else if (!String(input.value || '').trim()) input.value = '';
      // Its images follow the same rule: an edit shows the entry's own, and any
      // other open keeps whatever the draft already holds.
      if (editing) setDraftImages('comment:' + blockId, (editing.images || []).slice());
      keepCommentForm(form);
      input.focus();
    }
  }

  /** Opens 'form' on the anchor 'at' ({ kind, ref, hint, domRef, time, editing }) and
   * says so in 'target', the line above it. */
  function aimCommentForm(form, target, at) {
    form.setAttribute('data-anchor-kind', at.kind);
    form.setAttribute('data-anchor-ref', at.ref || '');
    form.setAttribute('data-anchor-label', at.hint || '');
    form.setAttribute('data-anchor-domref', at.domRef || '');
    // A video comment's second (handleStageClick), cleared on every other
    // open so it never rides along to an anchor that is not that video's.
    if (typeof at.time === 'number') form.setAttribute('data-anchor-time', String(at.time));
    else form.removeAttribute('data-anchor-time');
    if (at.editing) form.setAttribute('data-editing-id', String(at.editing));
    else form.removeAttribute('data-editing-id');
    if (target) {
      target.textContent = at.kind === 'block' ? 'commenting on: whole block' : 'commenting on: ' + (at.hint || at.ref);
      target.classList.add('open');
    }
    form.classList.add('open');
  }

  /** Keeps 'form' while it is open and holds text or a picture Add has not queued, and
   * drops it once it does not. */
  function keepCommentForm(form) {
    var id = form.getAttribute('data-block-id');
    var input = form.querySelector('input[type=text]');
    var text = input ? String(input.value || '') : '';
    var time = form.getAttribute('data-anchor-time');
    if (form.classList.contains('open') && (text.trim() || draftImages['comment:' + id])) {
      formDrafts[id] = {
        kind: form.getAttribute('data-anchor-kind') || 'block',
        ref: form.getAttribute('data-anchor-ref') || '',
        hint: form.getAttribute('data-anchor-label') || '',
        domRef: form.getAttribute('data-anchor-domref') || '',
        time: time ? Number(time) : null,
        editing: Number(form.getAttribute('data-editing-id')) || null,
        text: text,
      };
    } else delete formDrafts[id];
    drafts.keep('form', id, formDrafts[id]);
  }

  // Every SENT comment whose anchor STILL RESOLVES against the board as it
  // stands right now. src/board.mjs's resolveComment has already made that
  // call server-side and stamped its verdict on every embedded comment; this
  // is where that verdict is honoured rather than ignored.
  //
  // The distinction is load-bearing, not bookkeeping: an
  // amend that replaces a block leaves the comments anchored into its old
  // content 'resolved: false' with a 'lost' label -- their refs name nothing
  // on the page any more. A LIVE element that happens to sit at the same
  // index path in the NEW content is an unrelated element, and treating it as
  // sent would de-affordance it permanently, with no comment on it and no way
  // for the reviewer to find out why clicking it does nothing.
  // src/render.mjs's stageAgentScript delegates exactly this judgement to
  // here, in its own words: the parent is "the side that actually holds
  // board.comments and can tell a resolved sent comment from a stale ref this
  // document has no way to distinguish on its own".
  //
  // 'resolved !== false' rather than plain truthiness: every path through
  // resolveComment sets the field, but a board.comments entry embedded by an
  // older server build carries no such field at all, and must keep counting
  // as sent rather than silently becoming invisible here.
  function liveSentComments() {
    return (board.comments || []).filter(function (c) { return c && c.resolved !== false; });
  }

  // Does blockId+anchor already carry a
  // SENT comment -- board.comments, never pendingComments. Reuses
  // findPendingCommentForAnchor's own kind+ref match rule against a different
  // array rather than a second copy of it (see that function's own comment,
  // src/anchor.mjs): its name says what it's FOR, not that its match rule is
  // exclusive to the pending queue. Every one of the anchor-minting
  // click/hover handlers below calls this before treating an element as a
  // comment target at all -- a sent comment's element is not prefilled, not
  // editable, and not even hoverable as a target: it is simply no longer one.
  // Kind-agnostic on purpose: it matches on whatever kind+ref it is handed, so
  // the generic 'dom' click, the diagram node and the stage all ask it the same
  // question about their own anchor shape.
  function isSentAnchor(blockId, anchor) {
    return !!findPendingCommentForAnchor(liveSentComments(), blockId, anchor);
  }

  // (html-stage half): the dom refs
  // already carrying a SENT comment on blockId, in the ref-only shape the
  // stage's own postMessage 'mode' message carries (below) -- the parent is
  // what holds board.comments, and the stage's isolation (no
  // allow-same-origin, so contentDocument is unreachable) means it has no way
  // to learn this on its own. Only 'dom'-kind anchors: an html-stage's own
  // ref shape is always 'dom' (see handleStageClick), so a 'block' comment on
  // the same block is simply not this stage's concern.
  //
  // Sourced from liveSentComments(), not board.comments raw: a ref whose
  // comment no longer resolves is a STALE index path, and shipping it to the
  // stage de-affordances whatever unrelated element now happens to sit at that
  // path -- see liveSentComments' own comment, and src/render.mjs's
  // stageAgentScript, which names this side as the one that has to make that
  // call.
  function sentDomRefsForBlock(blockId) {
    // A timed anchor is one second of a video, not the video: another second
    // is still open to comment (findPendingCommentForAnchor), so its ref is
    // not de-affordanced. Its second travels in sentVideoSecondsForBlock's
    // list instead.
    return liveSentComments()
      .filter(function (c) { return c.blockId === blockId && c.anchor && c.anchor.kind === 'dom' && c.anchor.time == null; })
      .map(function (c) { return c.anchor.ref; });
  }

  // The seconds of blockId's videos already carrying a SENT comment, as the
  // '{ ref, time }' pairs the stage's 'mode' message carries as 'sentTimes':
  // the stage marks a video sent only while it shows one of them, so a click
  // this page would drop at isSentAnchor reads as already commented first.
  function sentVideoSecondsForBlock(blockId) {
    return liveSentComments()
      .filter(function (c) { return c.blockId === blockId && c.anchor && c.anchor.kind === 'dom' && typeof c.anchor.time === 'number'; })
      .map(function (c) { return { ref: c.anchor.ref, time: c.anchor.time }; });
  }

  // The 'dom'-anchored comments on blockId that currently need a pin -- the
  // server-verdict ones plus whatever is still queued (commentsWithPending,
  // below), the full set a pin layer asks its stage about. One helper, two
  // call sites: requestStagePositions asks about exactly this list, and
  // handleStageScroll's re-ask gate skips blocks whose list is empty. Kept as
  // one function rather than two inline copies of the predicate, so a change
  // to what counts as pinnable cannot drift between the ask and its gate.
  function domPinCommentsFor(blockId) {
    return commentsWithPending().filter(function (c) {
      return c.blockId === blockId && c.anchor && c.anchor.kind === 'dom';
    });
  }

  // --- element-level anchoring -------------------------------------------------
  //
  // Click an element inside an html stage, or a node inside a rendered mermaid
  // diagram, to anchor a comment to it. The path/hint/node-id logic below mirrors
  // src/anchor.mjs exactly (that module is what test/check-pure.mjs exercises
  // without a browser); this copy is a thin DOM adapter over it, duplicated
  // because the served page is a single self-contained file with no import graph
  // at runtime (see the file-level comment above and the standalone-archive
  // guarantee).
  //
  // Declared here, above wireRoot: wireMermaidBlock is called from
  // renderMermaidBlocks (root-scoped, further down) and needs these in scope,
  // and is not itself a "wire this root" loop, so it does not belong nested
  // inside wireRoot's own body. An html/mermaid block can arrive in ANY round,
  // including one pushed over SSE long after hydrate, and it has to be just as
  // clickable as one that was on the page at load: every actual wiring loop below
  // is scoped to root rather than document, which is what keeps a push from
  // re-wiring (and double-registering listeners on) a block that arrived earlier
  // -- exactly how multi-select and Defer once went silently dead.

  // The three functions below are the ones that MINT an anchor at click time
  // (extractHint the hint, buildSteps the raw path, stepsToPath its serialised
  // form); src/anchor.mjs's copies are what RESOLVE that same anchor server-side,
  // at packet-assembly time and every re-render. If the two ever drift apart --
  // different index base, different whitespace handling, a different truncation
  // length -- every anchor this copy mints resolves as lost server-side, silently:
  // no existing check would notice, since each copy was only ever tested against
  // itself. test/check-pure.mjs extracts these three by the start/end markers
  // below (same technique as visualize's check.mjs: split on the markers, eval
  // with new Function) and asserts they agree with src/anchor.mjs across a
  // battery of inputs -- keep the markers in place if this code moves.

  /* anchor-parity:extractHint start */
  function extractHint(text) {
    var collapsed = String(text == null ? '' : text).replace(/\s+/g, ' ').trim();
    var max = 80;
    if (collapsed.length <= max) return collapsed;
    return collapsed.slice(0, max - 1).replace(/\s+$/, '') + '…';
  }
  /* anchor-parity:extractHint end */

  /* anchor-parity:stepsToPath start */
  function stepsToPath(steps) { return (steps || []).join('.'); }
  /* anchor-parity:stepsToPath end */

  function pathToSteps(path) {
    if (!path) return [];
    return String(path).split('.').map(function (s) { return parseInt(s, 10); })
      .filter(function (n) { return isFinite(n) && n > 0; });
  }

  /* anchor-parity:buildSteps start */
  function buildSteps(root, el) {
    var steps = [];
    var node = el;
    while (node && node !== root) {
      var parent = node.parentElement;
      if (!parent) return null;
      var idx = Array.prototype.indexOf.call(parent.children, node);
      if (idx === -1) return null;
      steps.unshift(idx + 1);
      node = parent;
    }
    if (node !== root) return null;
    return steps;
  }
  /* anchor-parity:buildSteps end */

  function resolveSteps(root, steps) {
    var node = root;
    for (var i = 0; i < steps.length; i++) {
      var kids = node && node.children;
      var child = kids ? kids[steps[i] - 1] : undefined;
      if (!child) return null;
      node = child;
    }
    return node;
  }

  // Spliced in verbatim, same discipline as computeBoardPatch/composeHint above and
  // for a reason this function proved the hard way: it used to be a HAND COPY of
  // src/anchor.mjs's, and the copy was anchored at '^flowchart-'. Real mermaid 11
  // prefixes node ids with the diagram's svg id, so the copy matched nothing and
  // the diagram gesture was dead in every browser while check-pure.mjs happily
  // exercised the module version against ids mermaid never emits.
  var parseMermaidDomId = function parseMermaidDomId(domId) {
  const m = /(?:^|-)flowchart-(.+)-\d+$/.exec(String(domId ?? ''));
  return m ? m[1] : null;
};

  // The selector that must agree with the parser above, from the same source of
  // truth (src/anchor.mjs) -- the click walk-up below, the pin-candidate scan in
  // renderMermaidPins and the hover/cursor rules in src/styles.mjs all use it.
  var MERMAID_NODE_SELECTOR = "[id*=\"-flowchart-\"], [id^=\"flowchart-\"]";

  // --- hint derivation ---------------------------------------------------------
  //
  // Gather the DOM inputs, then hand them to the embedded composeHint (declared
  // near the top of this script) for the actual composition rule. This function
  // is ONLY the DOM-touching half -- finding a
  // compare-side ancestor and its label, finding the containing block's own kind
  // -- closest()/querySelector() have no meaning against the plain-object trees
  // src/anchor.mjs's own tests build, which is why THAT half stays here rather
  // than in the pure module (same split as buildSteps being parity-bound while
  // "which element did the click land on" is not).
  //
  // containerEl is the OUTER-document element that stands in for this content's
  // container -- the block section itself for page-scoped content, or the iframe
  // element for the html-stage case (its contentDocument has no reach back out to
  // the compare-side wrapping it, but the iframe element itself, sitting in the
  // outer document, does). el is the actual clicked element (in whichever document
  // it lives in) -- only its own text/tag is read, never walked upward, so
  // containerEl and el are free to be in different documents.
  function buildHint(containerEl, el) {
    var side = containerEl.closest ? containerEl.closest('.compare-side') : null;
    var insideCompare = !!side;
    var compareLabel = '';
    if (side) {
      var labelEl = side.querySelector('.compare-label');
      compareLabel = labelEl ? String(labelEl.textContent || '').replace(/\s+/g, ' ').trim() : '';
    }
    var withKind = containerEl.closest ? containerEl.closest('[data-block-kind]') : null;
    var blockKind = withKind ? withKind.getAttribute('data-block-kind') : '';
    return composeHint(extractHint(el.textContent), el.tagName, insideCompare, compareLabel, blockKind);
  }

  // html stage: the iframe carries no 'allow-same-origin' (src/render.mjs), so
  // its browsing context is genuinely cross-origin from this page and
  // 'contentDocument'/'contentWindow.document' are unreachable here.
  // Element-level click-to-comment instead runs over a 'postMessage' protocol
  // with the stage's OWN agent script (injected into every html block's 'srcdoc'
  // by src/render.mjs's 'stageAgentScript'); PROTOCOL.md "Stage postMessage
  // channel" carries the message tables, the origin/identity reasoning on both
  // sides and the shape-validation rule, and this file's listener below is the
  // parent half of that same design. Pins
  // for comments already on the board render regardless of readonly, so an
  // archived board still shows them (the stage answers a 'locate' request the
  // moment it announces itself 'ready', unconditionally); only the
  // click/hover gesture is gated, by never sending 'mode' with 'commentMode:
  // true' at all while 'readonly' (setCommentMode, below).

  // A lost/unpositionable pin still has to go SOMEWHERE visible: stack them with a
  // small offset per layer rather than piling every one on the exact same pixel
  // (each .pin-layer gets its own counter via a WeakMap, so blocks don't
  // interfere). resetStackedOffset is called right beside each innerHTML reset
  // (renderDomPins/renderMermaidPins, below) because the counter has to reflect
  // only the pins in the pass currently being drawn -- one that lived for the
  // page's lifetime would walk a re-rendered layer further from its own top-left
  // on every resize, queued comment and push.
  var stackedPinCount = typeof WeakMap === 'function' ? new WeakMap() : null;
  function resetStackedOffset(layer) {
    if (stackedPinCount) stackedPinCount.delete(layer);
  }
  function nextStackedOffset(layer) {
    if (!stackedPinCount) return 0;
    var n = (stackedPinCount.get(layer) || 0);
    stackedPinCount.set(layer, n + 1);
    return n;
  }

  /** Place one numbered pin for comment c into layer. resolvedStyle (true/false)
   * always comes from the server's resolveComment verdict embedded in
   * board.comments -- never re-derived here -- so the pin and the block's comment
   * list can't disagree about whether the anchor still resolves. position (an
   * explicit {left,top} in layer-relative px, or null) is purely about where to
   * draw it; a failed/unavailable position lookup still renders the pin, just
   * stacked at a fallback offset.
   *
   * c.pending marks a comment that is queued locally but not yet sent (see
   * commentsWithPending below): it gets a pin immediately -- the whole point of
   * batching a dozen comments before one Send is that each one lands visibly as
   * you make it -- drawn hollow so it can never be mistaken for one the server has
   * already numbered. */
  function placePin(layer, c, resolvedStyle, position) {
    var pin = document.createElement('div');
    pin.className = 'anchor-pin' + (resolvedStyle ? '' : ' pin-lost') + (c.pending ? ' pin-pending' : '');
    pin.textContent = String(c.n);
    pin.title = (c.pending ? 'unsent · ' : '') +
      (resolvedStyle ? (c.anchor.hint || c.anchor.ref || '') : ('lost: ' + (c.lost || c.anchor.ref || '')));
    if (position) {
      pin.style.left = position.left + 'px';
      pin.style.top = position.top + 'px';
    } else {
      var offset = nextStackedOffset(layer);
      pin.style.left = (10 + (offset % 6) * 22) + 'px';
      pin.style.top = (10 + Math.floor(offset / 6) * 22) + 'px';
    }
    layer.appendChild(pin);
  }

  /** The next comment number the server would mint, derived from the numbers it
   * has already minted rather than from a local counter, so a provisional pin
   * continues the one visible sequence (PROTOCOL.md Identifiers: "Comments are
   * numbered 1..n across the whole board -- that number is what appears in the
   * pin"). */
  function nextCommentNumber() {
    var max = 0;
    (board.comments || []).forEach(function (c) { if (typeof c.n === 'number' && c.n > max) max = c.n; });
    return max + 1;
  }

  /** Every comment that should currently carry a pin: the server-persisted ones
   * exactly as embedded (resolved/lost verdict included, never re-derived here),
   * followed by the still-unsent queue, each given a provisional number and
   * flagged 'pending'. Reconciliation after Send needs no bookkeeping: the queue
   * is emptied and the pins re-rendered from board.comments alone, so a comment
   * can never be pinned twice -- once provisionally and once for real. */
  function commentsWithPending() {
    var base = nextCommentNumber();
    return (board.comments || []).concat(pendingComments.map(function (c, i) {
      return { blockId: c.blockId, anchor: c.anchor, text: c.text, resolved: true, n: base + i, pending: true };
    }));
  }

  /** The short label shown next to a pending entry's number -- exactly
   * src/render.mjs's anchorTag rule for an anchor that is always resolved (a
   * comment that is merely queued has nothing to have gone lost yet),
   * duplicated here for the same reason buildHint/extractHint are duplicated
   * rather than imported: the served page has no import graph at runtime (see
   * this file's header comment). */
  function pendingAnchorTag(anchor) {
    var kind = anchor && anchor.kind;
    if (kind === 'dom') return anchor.hint || anchor.ref;
    if (kind === 'mermaid') return anchor.hint || anchor.ref;
    return 'block';
  }

  /** Build one queued comment's '.comment-item.comment-pending' list entry,
   * numbered 'n' -- it carries a delete
   * control ('.comment-delete') a SENT comment's server-rendered entry
   * (src/render.mjs's commentArea) never emits, and 'data-pending-id' names
   * exactly which pendingComments entry it is, for the delete listener
   * below. */
  function renderPendingCommentItem(entry, n) {
    var item = document.createElement('div');
    item.className = 'comment-item comment-pending';
    item.setAttribute('data-anchor-kind', entry.anchor.kind);
    if (entry.anchor.ref) item.setAttribute('data-anchor-ref', entry.anchor.ref);
    item.setAttribute('data-block-id', entry.blockId);
    item.setAttribute('data-pending-id', String(entry.id));
    var label = document.createElement('span');
    var lost = entry.lostScreen;
    label.className = 'comment-anchor' + (lost ? ' comment-lost' : '');
    label.textContent = '#' + n + ' · ' + (lost
      ? 'lost: screen ' + lost.title + (lost.side === 'before' ? ' (before)' : '')
      : pendingAnchorTag(entry.anchor));
    item.appendChild(label);
    item.appendChild(document.createTextNode(entry.text));
    // Its images, small and without a remove: deleting the comment is the way
    // to take one back.
    if (entry.images && entry.images.length) {
      var thumbs = document.createElement('div');
      thumbs.className = 'thumb-row';
      entry.images.forEach(function (img) { thumbs.appendChild(thumbEl(img, -1)); });
      item.appendChild(thumbs);
    }
    var del = document.createElement('button');
    del.type = 'button';
    del.className = 'comment-delete';
    del.setAttribute('aria-label', 'Delete this comment');
    del.textContent = '×';
    item.appendChild(del);
    return item;
  }

  /** Re-render every still-queued comment's list entry, EVERYWHERE on the page
   * -- never just the one block a comment was added to or removed from.
   * The renumbering is the reason: a provisional number is never
   * stored on a pendingComments entry, it is 'nextCommentNumber() + index'
   * (commentsWithPending above), one continuous sequence across the WHOLE
   * board (PROTOCOL.md "Identifiers"), so deleting the middle of three queued
   * comments shifts the number of every one that comes after it in
   * pendingComments -- including one queued on a DIFFERENT block. Called
   * after every push, edit and delete; a server-rendered (SENT) '.comment-item'
   * is never touched here. */
  function refreshPendingCommentItems() {
    // '.remove()' rather than 'removeChild': this codebase's own DOM stand-in
    // (test/dom-stand-in.mjs) implements 'replaceWith' (already relied on
    // elsewhere in this file) but not every ChildNode method, and
    // 'replaceWith()' with zero replacement nodes is the standard, real-DOM
    // way to remove an element from its parent -- same technique, no new
    // surface for the stand-in to be missing.
    qsa('.comment-item.comment-pending', document).forEach(function (el) { el.replaceWith(); });
    qsa('.strip-lost', document).forEach(function (el) { el.replaceWith(); });
    var base = nextCommentNumber();
    pendingComments.forEach(function (entry, i) {
      var list = entry.lostScreen ? stripLostList(entry.lostScreen.strip) : document.querySelector('div#comment-list-' + entry.blockId);
      if (list) list.appendChild(renderPendingCommentItem(entry, base + i));
    });
    refreshStrips();
    drafts.keepComments(pendingComments);
  }

  /** The list at the foot of strip 'id' holding its comments whose screen left it on an
   * update (carryPendingToStripShots): a strip has no comment list of its own. */
  function stripLostList(id) {
    var strip = findBlockEl(document, id);
    if (!strip) return null;
    var list = strip.querySelector('.strip-lost');
    if (list) return list;
    list = document.createElement('div');
    list.className = 'comment-list strip-lost';
    strip.appendChild(list);
    return list;
  }

  /** Page-scoped 'dom' pins for one block section. ADR.md entry 28 narrowed what
   * can reach here: a code block's own <pre> used to be full of anchorable lines,
   * so this function carried a whole clipping regime (resize the layer to the
   * pre's box, nudge a pin half its width off the clip edge, re-run on the pre's
   * internal scroll) to keep a pin on a line scrolled out of view from being drawn
   * somewhere else in the section. 'code' is not commentable at all now, and
   * neither is 'markdown', so all of that is gone with them -- the only sections
   * that still carry a direct-child pin-layer are 'mermaid' and a failed 'html'
   * block, neither of which scrolls internally. */
  function renderDomPins(blockId, stageRoot, layer) {
    layer.innerHTML = '';
    resetStackedOffset(layer);
    // A 'dom' ref is a chain of child indices, and a context item is the one
    // root whose children this page and the server's own resolver do not agree
    // on: 'resolveComment' walks the block RE-RENDERED through renderBlock -- a
    // full card, kicker first -- while the live item is the kickerless
    // '.context-item' (ADR.md entry 110 dropped that kicker for every context
    // item, not just a stage-carrying question's). Every stored index on a
    // context item is therefore re-based by one against the tree standing here,
    // so walking it can only land the pin on whatever element the shifted chain
    // now happens to hit -- the comment button, for a diagram whose ref named
    // its stage. Dropped rather than trusted: the pin stacks in the item's own
    // layer, which is what a lost anchor already does. A comment on a diagram
    // NODE is unaffected -- it is a 'mermaid' anchor carrying the node's own
    // id, and mermaidHostFor lands it from that id.
    var rebased = stageRoot && stageRoot.classList && stageRoot.classList.contains('context-item');
    commentsWithPending().forEach(function (c) {
      if (c.blockId !== blockId || !c.anchor || c.anchor.kind !== 'dom') return;
      var steps = rebased ? [] : pathToSteps(c.anchor.ref);
      var el = steps.length && stageRoot ? resolveSteps(stageRoot, steps) : null;
      var position = null;
      if (el && el.getBoundingClientRect && stageRoot.getBoundingClientRect) {
        var originBox = stageRoot.getBoundingClientRect();
        var elBox = el.getBoundingClientRect();
        position = { left: elBox.left - originBox.left, top: elBox.top - originBox.top };
      }
      placePin(layer, c, !!c.resolved, position);
    });
  }

  // --- html-stage postMessage protocol -----------------------------
  //
  // The parent's half of the channel PROTOCOL.md "Stage postMessage channel"
  // documents. Three responsibilities: find which live '.html-stage' frame a
  // message actually came from (never trust an id the message itself claims),
  // validate its shape before touching any field, and act on every message type
  // the stage sends -- the listener below (window.addEventListener 'message', at
  // the end of this section) is the exhaustive list; read it there rather than
  // restating a count here.

  var STAGE_CB = 'cb-stage';
  var nextLocateId = 1;
  var pendingLocates = {}; // requestId -> { layer: pin-layer element, comments: [...] }
  // The tallest a stage stands in place before it folds (ADR.md entry 119), and
  // the clip point for a variant option's stage, which never folds
  // (applyStageHeight, below). Hand-kept in step with src/styles.mjs's
  // '.choice-variant .html-stage' 'max-height' -- neither file can read a value
  // out of the other (QUIRKS.md "Two stylesheets, one palette"). The CSS
  // max-height is a backstop only: THIS clamp is what actually stops a hostile
  // report, since it runs before the value ever touches the frame's inline style.
  var STAGE_HEIGHT_CAP = 600;
  // The two numbers that stop a stage holding the wheel hostage
  // (forwardStageWheel). TRAVEL_CAP bounds how much hidden content the page
  // will ever believe in: reported height feeds scroll travel through this
  // clamp, so even a stage that honors every forwarded notch in its reports
  // runs out of believed travel -- fifty capped frames of mock is past any
  // legitimate variant. WHEEL_SLACK is how far the stage's reported position
  // may lag the pixels the page has actually forwarded before the page takes
  // the wheel back: wide enough for the one-message report lag (and a
  // two-notch lag in PAGES mode, one notch = the cap), narrow enough that a
  // frozen or under-honoring report releases within a dozen ordinary notches.
  // Together they bound total capture at TRAVEL_CAP + WHEEL_SLACK pixels no
  // matter what the stage reports.
  var STAGE_TRAVEL_CAP = 30000;
  var STAGE_WHEEL_SLACK = 2 * STAGE_HEIGHT_CAP;
  // The placeholder every stage holds until its first height report, and the
  // line a stage only goes below on two matching reports (applyStageHeight). A
  // stage that sizes itself from the viewport rather than from its own content
  // can report whatever sliver of chrome happened to be visible -- a few pixels
  // of label, nothing else -- so one report under this line is not believed on
  // its own. 320 matches '.html-stage''s own starting height (src/styles.mjs),
  // the same "two independent places, kept in sync by convention" shape as
  // STAGE_HEIGHT_CAP above.
  var STAGE_HEIGHT_FLOOR = 320;
  // The hard floor under that line: no report, however often repeated, takes a
  // stage below this, so a sliver that does match itself still leaves a box
  // with room to show what it is.
  var STAGE_HEIGHT_MIN = 120;
  // The frame's own border, top and bottom ('.html-stage', src/styles.mjs:
  // 1px each side, and '* { box-sizing: border-box; }' counts it inside the
  // height). A box sized to the reported height alone would show the mock
  // two pixels short and give a fitted stage the stray inner scrollbar
  // fitting exists to remove.
  var STAGE_FRAME_EDGE = 2;
  // How far under the cap a folded stage's content has to fall before it
  // unfolds. Folding happens the moment content passes the cap; without this
  // band a mock breathing a few pixels either side of it (a loader, an
  // animation) would put the Show full height bar in and out on every frame.
  var STAGE_FOLD_SLACK = 32;
  // The phone breakpoint, held in step with src/styles.mjs's own.
  var narrowWindow = window.matchMedia ? window.matchMedia('(max-width: 560px)') : null;
  // How long a smaller height has to hold before a stage shrinks to it. Growth
  // applies at once (content must never sit behind a scrollbar it does not
  // need); a shrink waits, so a mock whose height keeps moving does not jump
  // everything under it on every change.
  var STAGE_SETTLE_MS = 300;
  // How far into the artifact counts as fully "reading it" (ADR.md entry 40) --
  // the offset at which the header has finished condensing and the back-to-top
  // control has finished appearing. A RAMP, not a threshold: the condense is a
  // 0-to-1 progress across this distance (refreshStageChrome, below), so there
  // is no boundary for a reader to rest on and flicker. That flicker is exactly
  // what the old 24px threshold did, and why a wider dead zone was not the fix:
  // a dead zone moves the boundary, it does not remove it.
  //
  // 140px is a bit over one scroll notch, so an accidental nudge barely stains
  // the header while a deliberate read completes it. Shared, unchanged, by
  // refreshDocumentScrollChrome: the same "one
  // notch is a nudge, past it is a read" fact holds for a reader scrolling an
  // ordinary board's own document, not just a page board's stage.
  var STAGE_SCROLL_CONDENSE_PX = 140;

  /** Post one message to 'frame''s stage agent. Wrapped in try/catch: a frame
   * mid-teardown (an amend that replaced this block) can leave 'contentWindow'
   * momentarily null/inaccessible, and a failed post here must never take the
   * rest of the page down with it. ''*'' as the target origin is correct, not
   * lazy: 'frame.contentWindow' is a direct object reference to the exact
   * window this call means to reach (never resolved by name/origin), so there
   * is no ambiguity ''*'' could paper over the way it would for, say,
   * 'window.open'-found windows -- see the receiving side's own origin check
   * (this file's message listener, below) for why replying to an untrusted
   * caller costs nothing sensitive either way (comment-mode state and a
   * geometry request, never a secret). */
  function postToStage(frame, msg) {
    try {
      if (!frame.contentWindow) return;
      var out = { cb: STAGE_CB };
      for (var k in msg) if (Object.prototype.hasOwnProperty.call(msg, k)) out[k] = msg[k];
      frame.contentWindow.postMessage(out, '*');
    } catch (e) { /* frame gone or inaccessible; nothing to tell it */ }
  }

  /** The theme actually in force right now, as a concrete 'light' or 'dark'.
   *
   * src/theme.mjs's control has THREE states and the third one is an ABSENT
   * attribute meaning System, which is not a thing a stage can be told: a
   * sandboxed srcdoc frame could run its own '(prefers-color-scheme)' query,
   * but then it would need its own listener for OS flips AND still have to be
   * told about an explicit override, i.e. two sources of truth for one fact.
   * Resolving here instead leaves exactly one: this page already hears every OS
   * flip (src/theme.mjs's own matchMedia listener fires THEME_CHANGE_EVENT while
   * System is in force) and every click, and both end at the same broadcast
   * below. Works offline and from file:// too -- a media query is local, so an
   * archive opened from Finder with the network off still paints its artifact.
   *
   * The precedence mirrors src/styles.mjs exactly: the plain ':root' block is
   * DARK, and light only ever wins under an explicit override or an OS that
   * asks for it -- hence 'light only if the media says so', never
   * '(prefers-color-scheme: dark)' with a light default. */
  function activeTheme() {
    var attr = document.documentElement && document.documentElement.getAttribute('data-theme');
    if (attr === 'light' || attr === 'dark') return attr;
    if (!window.matchMedia) return 'dark';
    try {
      return window.matchMedia('(prefers-color-scheme: light)').matches ? 'light' : 'dark';
    } catch (e) {
      return 'dark';
    }
  }

  /** Is the click-to-anchor gesture even
   * on offer for 'section' (a '.html-block')? 'true' for every stage that is
   * NOT a page board's own -- ADR.md entry 28's rule stays kind-based
   * everywhere else, unchanged by this ticket -- and for a page board's stage
   * only while its own round is genuinely awaited right now (status open,
   * 'awaited === true', and short of its deadline: 'roundIsCurrentlyAwaited',
   * the one function on this whole page that reads the wall clock for this
   * purpose). 'false' covers a page board that was never awaited at all (AC
   * 8), one whose round has since been sent, and one whose wait died while
   * this very tab sat open (AC 12) -- three different histories, one gate,
   * since all three mean the same thing to a reviewer holding the mouse:
   * nobody is listening any more. Read straight off 'board.rounds' rather
   * than off any DOM state, so it can never disagree with what
   * renderPageCommentPanel (src/render.mjs) or refreshAwaitDisplay (below)
   * decided about the very same round. */
  function pageRoundCommentsAllowed(section) {
    var roundSection = section && section.closest('.round');
    var n = roundSection ? parseInt(roundSection.getAttribute('data-round'), 10) : NaN;
    if (!isFinite(n)) return true;
    if (!isPageRound(blocksOfRound(n))) return true;
    return roundIsCurrentlyAwaited(roundEntry(n), Date.now());
  }
  /** Tell every wired stage the CURRENT comment mode, the CURRENT sent-refs for
   * its own block, and the CURRENT theme (the theme rides the
   * message that already carries comment mode rather than minting a type of its
   * own; the stage tolerates each field being absent, the widening convention
   * 'sentRefs' set). One function so a mode change and a theme change can never
   * send differently-shaped messages, and so a stage is never left holding a
   * stale value of the field the other caller happened not to care about.
   *
   * Iterates frames still live in THIS document, filtered through isWiredStage
   * -- a frame that was only ever the about:blank placeholder, or one an amend
   * already replaced, is simply absent from the query and never touched. */
  function broadcastStageMode() {
    qsa('.html-stage', document).forEach(function (frame) {
      if (!isWiredStage(frame)) return;
      var section = frame.closest('.html-block');
      var blockId = section && section.getAttribute('data-block-id');
      postToStage(frame, {
        type: 'mode',
        commentMode: commentMode && pageRoundCommentsAllowed(section),
        sentRefs: blockId ? sentDomRefsForBlock(blockId) : [],
        sentTimes: blockId ? sentVideoSecondsForBlock(blockId) : [],
        theme: activeTheme(),
      });
    });
  }

  /** The '.html-stage' frame whose live 'contentWindow' is 'win', or null.
   * Re-derived from the live DOM on every message rather than cached by an id
   * the message could lie about -- this IS the identity check src/render.mjs's
   * design comment describes ("verify the message came from the frame you
   * think it did, not merely from some frame"): 'event.source' is a value only
   * the browser itself can set, so finding a frame whose OWN 'contentWindow'
   * (read fresh, right now) equals it is the actual proof, not an assertion
   * about it. */
  function findStageFrame(win) {
    var frames = qsa('.html-stage', document);
    for (var i = 0; i < frames.length; i++) {
      var f = frames[i];
      var w = null;
      try { w = f.contentWindow; } catch (e) { /* cross-origin access never throws for contentWindow itself, but stay defensive */ }
      if (w === win) return f;
    }
    return null;
  }

  /** Ask 'frame''s stage for the current position of every 'dom'-anchored
   * comment on 'blockId' (server-verdict comments plus whatever is still
   * queued -- domPinCommentsFor, the same helper the scroll-driven re-ask
   * gate below uses). The response ('positions', handled below) draws the
   * pins; this function only ever decides WHICH refs to ask about and
   * remembers what a response should draw once it lands. */
  function requestStagePositions(frame, blockId, layer) {
    var comments = domPinCommentsFor(blockId);
    var requestId = 'loc' + (nextLocateId++);
    // The layer's own "latest outstanding request" marker: a 'positions' reply
    // for a SUPERSEDED request (e.g. a resize fired again before the first
    // reply arrived) is ignored rather than clobbering a layer that has since
    // moved on -- see the 'positions' branch below.
    // Free whatever this layer was still waiting on. A reply for a superseded
    // request is discarded below anyway, so keeping its entry buys nothing --
    // and a stage is agent-authored input that can post 'ready' as often as it
    // likes, each one landing here. Dropping the old entry bounds this table at
    // one row per pin-layer instead of one per message the page ever received.
    if (layer.__cbLocateId) delete pendingLocates[layer.__cbLocateId];
    layer.__cbLocateId = requestId;
    pendingLocates[requestId] = { layer: layer, comments: comments };
    postToStage(frame, { type: 'locate', requestId: requestId, refs: comments.map(function (c) { return c.anchor.ref; }) });
  }

  /** A '{left, top}' this page is willing to draw a pin at: both fields
   * present and finite. The stage is attacker-controlled content -- never
   * trust a position object's shape, and never let a non-finite value (NaN,
   * Infinity, a string) reach 'pin.style.left'. */
  function isUsablePosition(pos) {
    return !!pos && typeof pos === 'object'
      && Number.isFinite(pos.left) && Number.isFinite(pos.top);
  }

  function handleStageReady(frame, section, blockId, layer) {
    markStageWired(frame);
    // A stage that arrives after the reviewer already turned comment mode on
    // (a fresh round pushed over SSE, say) needs to be told the CURRENT state,
    // not just future toggles -- setCommentMode only ever broadcasts to frames
    // isWiredStage already recognises at the moment it runs. sentRefs travels
    // in the same message: a stage
    // that has just announced itself needs to know which of ITS OWN elements
    // are already off-limits before its first hover, same as it needs to know
    // whether comment mode is even on.
    // theme travels in the same message for the same reason:
    // a stage that has just announced itself has to be painted in the reader's
    // theme before its first frame is looked at, not at the next toggle.
    //
    // Gated exactly like broadcastStageMode
    // (pageRoundCommentsAllowed, above) -- a stage that announces itself for
    // the FIRST time is otherwise the one path that never went through that
    // function at all, and would hand a non-awaited (or since-expired) page
    // round's stage 'commentMode: true' straight from the global toggle with
    // no gate in the way.
    postToStage(frame, { type: 'mode', commentMode: commentMode && pageRoundCommentsAllowed(section), sentRefs: sentDomRefsForBlock(blockId), sentTimes: sentVideoSecondsForBlock(blockId), theme: activeTheme() });
    // A stage that has just announced itself is
    // exactly the moment its own padding is still whatever its markup alone
    // gave it -- the first (and often only) chance to top it up before the
    // reader ever sees it unpadded. reportStageBand re-derives the CURRENT
    // frame itself, so this is a correct no-op on a frame that isn't it.
    reportStageBand();
    frame.__cbStageWhole = false;
    tellStageFit(frame);
    if (layer) requestStagePositions(frame, blockId, layer);
  }

  function handleStageClick(data, section, blockId) {
    if (readonly || !commentMode) return;
    // broadcastStageMode already tells a
    // gated stage 'commentMode: false', which stops the hover/click gesture at
    // its source -- this is the second, independent gate (QUIRKS.md "Readonly
    // is locked twice"), for a click message that beat that broadcast across
    // the postMessage round trip, or one from a stage this tab never told at
    // all (a resync that skipped straight to an already-expired round).
    if (!pageRoundCommentsAllowed(section)) return;
    if (typeof data.ref !== 'string' || !data.ref) return;
    var text = typeof data.text === 'string' ? data.text : '';
    var tag = typeof data.tag === 'string' ? data.tag : '';
    // A video's second, only on a click naming a video and only as
    // videoSecond accepts it: a forged string, NaN or out-of-range value is
    // dropped, never coerced, and the anchor is then an ordinary one.
    var time = tag.toLowerCase() === 'video' ? videoSecond(data.time) : null;
    var anchor = { kind: 'dom', ref: data.ref };
    if (time !== null) anchor.time = time;
    if (isSentAnchor(blockId, anchor)) return;
    // A stage message is ATTACKER-CONTROLLED input, not a user gesture: the
    // sandboxed document runs agent-supplied script in the same document as
    // the agent-supplied markup, so a 'click' with any ref it likes can be
    // posted at any moment, with no reviewer involved at all. Two consequences
    // are handled right here, before anything downstream treats this ref as
    // something the reviewer pointed at:
    //
    // 1. It must never INTERRUPT composition. If this block's form is already
    //    open with text in it, the reviewer is mid-sentence; a forged (or even
    //    an honest, mistimed) message that reopened the form would wipe what
    //    they had typed. Dropped outright instead -- the stage gets no way to
    //    make the parent throw away reviewer input.
    // 2. It must never SELECT AN EDIT TARGET. See the openCommentForm call
    //    below for the whole of that reasoning.
    var openForm = document.querySelector('form#comment-form-' + blockId);
    var openInput = openForm && openForm.querySelector('input[type=text]');
    if (openForm && openForm.classList.contains('open') && openInput && String(openInput.value || '').trim()) return;
    // buildHint(section, {textContent, tagName}): section (the OUTER-document
    // .html-block) is what supplies context ("After stage") if this stage
    // happens to sit inside a compare side -- the plain object stands in for
    // the clicked element (buildHint only ever reads .textContent/.tagName off
    // it, never walks upward from it), since the actual element lives in a
    // document this page can no longer reach; the stage sent its raw
    // text/tag instead, exactly what buildHint would have read directly
    // beforehand. Outside a compare, this is byte-identical to
    // plain extractHint(el.textContent) -- see src/anchor.mjs's design
    // comment.
    var hint = buildHint(section, { textContent: text, tagName: tag });
    // The label names the second too ("Criterion 2 clip at 0:07"), beside the
    // anchor's own 'time'.
    if (time !== null) hint += videoTimeSuffix(time);
    // No 'editing' argument, deliberately, and unlike every OTHER caller of
    // openCommentForm on this page. The
    // second-click-edits behaviour is driven by matching a queued comment
    // against the anchor of the thing that was clicked -- and on this one path
    // the anchor is a string the stage chose, not something this document
    // observed. Handing it to findPendingCommentForAnchor would let a stage
    // pick WHICH of the reviewer's queued comments the next submit REPLACES:
    // post a click naming the ref of the queued comment that criticises this
    // block, and the reviewer's next remark silently overwrites it instead of
    // joining it. That is an agent deleting review feedback about its own
    // work, through a channel whose whole design assumption is that nothing it
    // says is trusted.
    //
    // Forging the ANCHOR of a new comment was always possible here and is not
    // what changed: a stage owns its own document and can always lie about
    // which of its elements was clicked. Destroying a comment that already
    // exists is a different thing entirely, and is what this refuses. The cost
    // is that a genuine second click on the same stage element queues a second
    // comment rather than reopening the first -- the previous behaviour, and
    // recoverable (the delete control), which is the direction to
    // fail in. Passing no editing target also CLEARS any stale
    // data-editing-id left on the form by an earlier, trusted gesture, so a
    // stage message can never inherit one either.
    openCommentForm(blockId, 'dom', anchor.ref, hint, '', null, time);
  }

  // --- stage height: fit, fold, open (ADR.md entry 119) ---------------------
  //
  // A stage outside a page board takes its reported content height, from
  // STAGE_HEIGHT_MIN up to STAGE_HEIGHT_CAP. Past the cap it FOLDS: the box
  // stays at the cap, the mock scrolls inside its own frame, and the block
  // carries '.stage-folded', which shows the Show full height bar under the
  // frame ('.stage-fold', src/render.mjs's stageFoldBar). The bar OPENS it in
  // place ('.stage-opened') to a one-time snapshot of the reported height,
  // capped at STAGE_TRAVEL_CAP, and Show less folds it back to the cap. A
  // variant option's stage clips at the cap instead and never folds: a click on
  // its card picks it (entry 22). The state lives on the stage's own
  // '.html-block' element -- a top-level section or a question's
  // '.context-item' -- because that is what the bar sits in. Beside it, in
  // any of those states, the block carries '.stage-scrolls' while the mock is
  // taller than the box (markStageScrolls).
  //
  // Every field below is an expando on the frame element, so a frame an amend
  // or a push replaces takes its whole state with it.
  //   __cbStageContentH  the latest report, capped at STAGE_TRAVEL_CAP
  //   __cbStageMatched   that report repeated the one before it
  //   __cbStageBox       the box height last applied (absent: the CSS 320px)
  //   __cbStageOpenBox   the snapshot an opened stage holds (0: not taken)
  //   __cbStageView      the frame's own height the latest report was measured at
  //   __cbStageViewHold  the box a strip's viewer moved to, the report and view
  //                      that moved it, and the edge later reports are fitted
  //                      with while the box stands there (holdStageEcho)
  //   __cbStageQueued    an animation frame is already booked to apply
  //   __cbStageShrinkTo / __cbStageShrinkTimer / __cbStageShrinkDue
  //                      a smaller box waiting out STAGE_SETTLE_MS
  //   __cbStagePinsQueued  a pin re-ask is booked after a new box
  //   __cbStageWhole     the stage was last told it is drawn whole (tellStageFit)

  /** A page board's stage is a constant full-window box (ADR.md entry 33;
   * QUIRKS.md "The stage is a constant 100vh box"), so no report is ever
   * applied to it. Decided by the frame's own round, not by 'body.page-board':
   * that class follows whichever round is on screen, and an inline height left
   * on a page round's frame while another round was showing would beat the
   * stylesheet's 100vh the moment the reader flipped back to it. */
  function isPageStage(frame) {
    var round = frame.closest('.round');
    var n = round ? Number(round.getAttribute('data-round')) : NaN;
    return isFinite(n) && isPageRound(blocksOfRound(n));
  }

  /** 'frame''s stage reporting its own content height -- the parent cannot
   * measure this itself (src/render.mjs's design comment on why
   * 'contentDocument' is unreachable), so the stage measures and reports, the
   * same shape as 'hover'/'positions'. Height is STAGE-AUTHORED input like
   * every other field on this channel, never evidence a human acted:
   * shape-checked ('Number.isFinite', positive -- a non-finite, negative or
   * zero report is dropped outright, same as every other malformed field on
   * this channel) and capped at STAGE_TRAVEL_CAP here, then clamped again by
   * applyStageHeight before anything touches 'frame.style.height', so no
   * report can grow a stage without limit or push the page's chrome off
   * screen. 'frame' is already the DOM-walk-identified frame
   * ('findStageFrame(ev.source)' in the listener below), never an id the
   * message claims for itself.
   *
   * Nothing is applied here: the report is recorded and one animation frame
   * is booked to act on the latest one, so a stage posting many reports a
   * frame (an animation, a loader, or a hostile flood) moves its box at most
   * once a frame. */
  function handleStageHeight(data, frame) {
    if (!Number.isFinite(data.height) || data.height <= 0) return;
    var h = Math.min(data.height, STAGE_TRAVEL_CAP);
    // Kept beside the box, not derived later from it: this is the mock's OWN
    // content height, and the difference between it and the cap is exactly how
    // much of the mock the cap is hiding -- the number forwardStageWheel
    // (below) and an open both read. A page board's stage keeps it too, for
    // Download round's full-height copy, and applies nothing.
    frame.__cbStageMatched = h === frame.__cbStageContentH;
    frame.__cbStageContentH = h;
    frame.__cbStageView = Number.isFinite(data.view) ? data.view : 0;
    if (isPageStage(frame)) return;
    scheduleStageHeight(frame);
  }

  /** Book one animation frame to apply 'frame''s latest report; a frame
   * already booked absorbs every report that arrives before it runs. With no
   * requestAnimationFrame at all (an old browser, or the DOM stand-in) the
   * report applies straight away. */
  function scheduleStageHeight(frame) {
    if (frame.__cbStageQueued) return;
    if (typeof requestAnimationFrame !== 'function') { applyStageHeight(frame); return; }
    frame.__cbStageQueued = true;
    requestAnimationFrame(function () {
      frame.__cbStageQueued = false;
      applyStageHeight(frame);
    });
  }

  function clearStageShrink(frame) {
    if (frame.__cbStageShrinkTimer) clearTimeout(frame.__cbStageShrinkTimer);
    frame.__cbStageShrinkTimer = 0;
    frame.__cbStageShrinkTo = 0;
    frame.__cbStageShrinkDue = false;
  }

  /** The fold state, in one place: the block's class, the bar's label, and
   * aria-expanded, which is the same fact for a screen reader. 'state' is
   * 'folded', 'opened', or null for a stage that fits. */
  function setStageFoldState(block, state) {
    block.classList.toggle('stage-folded', state === 'folded');
    block.classList.toggle('stage-opened', state === 'opened');
    var btn = block.querySelector('.stage-fold-toggle');
    if (!btn) return;
    btn.setAttribute('aria-expanded', state === 'opened' ? 'true' : 'false');
    btn.textContent = state === 'opened' ? 'Show less' : 'Show full height';
  }

  /** The one place a stage's box is written, and so the one place its pins
   * are asked for again after it moves (relocateStagePins), and where the
   * block is marked again for the new box (markStageScrolls). 'state' is
   * setStageFoldState's. */
  function setStageBox(frame, block, box, state) {
    frame.__cbStageBox = box;
    frame.style.height = box + 'px';
    setStageFoldState(block, state);
    markStageScrolls(frame, block);
    relocateStagePins(frame);
  }

  /** Mark 'frame''s block '.stage-scrolls' for exactly as long as the frame
   * scrolls inside: its mock is taller than its box, which is to say the
   * latest report and the frame's own border come to more than the box. It
   * is what moves the Pull-out clear of the frame's own scrollbar
   * ('.stage-scrolls .pull-out', src/styles.mjs).
   *
   * No fold state says this, which is why the mark is its own class. A
   * folded stage whose mock has shrunk into STAGE_FOLD_SLACK has nothing left
   * to scroll. A variant option clipped at the cap scrolls and never folds.
   * An opened stage scrolls once its mock outgrows the snapshot it opened to
   * (a late image, an expanded section, a mock sized in viewport units), and
   * from the start when it stands at STAGE_TRAVEL_CAP over a taller mock.
   *
   * Two things decide it and each changes in one place, so it is read again
   * in both: a new box in setStageBox, a new report in applyStageHeight,
   * which is what reaches the reports that move no box. Until a box is
   * written the frame stands at the stylesheet's own height,
   * STAGE_HEIGHT_FLOOR. A page board's stage never gets here:
   * handleStageHeight applies none of its reports.
   *
   * Every change to the fold state or this mark lands here, so the stage
   * hears here whether it is drawn whole (tellStageFit); the narrowing of the
   * window is the one change to that which does not. */
  function markStageScrolls(frame, block) {
    var box = frame.__cbStageBox || STAGE_HEIGHT_FLOOR;
    block.classList.toggle('stage-scrolls', frame.__cbStageContentH + STAGE_FRAME_EDGE > box);
    tellStageFit(frame);
  }

  /** Ask 'frame''s stage again where its pinned elements are, once the box
   * setStageBox just wrote has been laid out. A mock lays out against its own
   * frame, so a new box moves a centred dialog or a footer docked to the
   * bottom with no scroll and no window resize to re-ask on, and the pins
   * drawn over them would stay where the old box put them -- every applied
   * height change and every fold toggle lands here.
   *
   * Two animation frames, the stage's own reportHeightAfterLayout idiom: a
   * box written from a click is laid out at the end of the next frame, and a
   * stage running in a process of its own learns its new size only after
   * that layout, so an ask posted at once can be answered from the old box.
   * One ask booked per frame however many boxes land before it, so a stage
   * driving its own height cannot turn that into a flood, and none at all
   * for a stage with no pin on it, the common case; with no
   * requestAnimationFrame (an old browser, or the DOM stand-in) it asks
   * straight away. */
  function relocateStagePins(frame) {
    if (frame.__cbStagePinsQueued || !stagePinsToPlace(frame)) return;
    function ask() {
      frame.__cbStagePinsQueued = false;
      var pins = stagePinsToPlace(frame);
      if (pins) requestStagePositions(frame, pins.blockId, pins.layer);
    }
    if (typeof requestAnimationFrame !== 'function') { ask(); return; }
    frame.__cbStagePinsQueued = true;
    requestAnimationFrame(function () { requestAnimationFrame(ask); });
  }

  /** 'frame''s block id and pin layer when it has a pin there to place, or
   * null: gated as handleStageScroll's re-ask is -- a frame still on the page
   * that has announced 'ready', a layer, and a 'dom' comment to pin. Read
   * again when the ask runs, since a push or a Send can change any of them
   * in between. */
  function stagePinsToPlace(frame) {
    var block = frame.closest('.html-block');
    var blockId = block && block.getAttribute('data-block-id');
    var layer = block && block.querySelector('.pin-layer');
    if (!blockId || !layer || !isWiredStage(frame) || !domPinCommentsFor(blockId).length) return null;
    return { blockId: blockId, layer: layer };
  }

  /** Act on 'frame''s latest report: fit, fold or clip, under the rules
   * ADR.md entry 119 sets.
   *   - The box shows the whole report plus the frame's own border
   *     (STAGE_FRAME_EDGE), never less than STAGE_HEIGHT_MIN.
   *   - Under STAGE_HEIGHT_FLOOR only on a report that matched the one before
   *     it: a single sliver holds the box where it is (or at the floor, if it
   *     stood taller).
   *   - Past STAGE_HEIGHT_CAP it folds at the cap (a variant option clips
   *     there and never folds), and a folded stage stays folded until its
   *     content falls STAGE_FOLD_SLACK under the cap.
   *   - Growth applies at once; a shrink waits until the smaller box has held
   *     for STAGE_SETTLE_MS, and any growth in between cancels it.
   *   - An opened stage keeps its snapshot whatever it reports: a mock sized
   *     in viewport units grows with its own frame, so following it would
   *     never stop. A stage already marked opened with no snapshot yet (the
   *     server marks one holding a comment, src/render.mjs's
   *     stageRendersOpened) takes its first report past the cap as the
   *     snapshot. A report under the cap drops the mark, and the stage fits
   *     like any other, only when it matched the one before it, the same
   *     distrust STAGE_HEIGHT_FLOOR applies: a first report is often a sliver
   *     measured mid-build (a mock whose script is still building it, an
   *     image still loading), and the real height arriving after it would
   *     fold the stage over the comment the mark was there to keep in view.
   *   - A strip's screen in the viewer never folds, fits up to
   *     STAGE_TRAVEL_CAP and keeps the opened mark it carries. Each move of
   *     its box is held against its own echo, the box standing still while
   *     the mock answers it (judgeStageEdge).
   *   - Whatever box those rules leave, the block is marked '.stage-scrolls'
   *     while the report is taller than it (markStageScrolls). */
  function applyStageHeight(frame) {
    var block = frame.closest('.html-block');
    if (!block || !(frame.__cbStageContentH > 0)) return;
    fitStageBox(frame, block);
    // The new report against the box the rules left. Most reports move no box
    // (an opened stage holding its snapshot first among them); one that does
    // was marked where its box was written, in setStageBox. Marked after the
    // box, never before it: against the old box a growing mock would be told
    // it scrolls, then told it fits, a moment apart.
    markStageScrolls(frame, block);
  }

  function fitStageBox(frame, block) {
    var reported = frame.__cbStageContentH;
    var want = reported + judgeStageEdge(frame);
    var whole = !!frame.closest('.strip-shot');
    var opened = block.classList.contains('stage-opened');
    if (whole) frame.__cbStageOpenBox = 0;
    if (opened && !whole) {
      if (frame.__cbStageOpenBox) return;
      if (want > STAGE_HEIGHT_CAP) {
        frame.__cbStageOpenBox = stageOpenBox(want);
        setStageBox(frame, block, frame.__cbStageOpenBox, 'opened');
        return;
      }
      if (!frame.__cbStageMatched) return;
      setStageFoldState(block, null);
    }
    var current = frame.__cbStageBox || STAGE_HEIGHT_FLOOR;
    var cap = whole ? STAGE_TRAVEL_CAP : STAGE_HEIGHT_CAP;
    var folds = !whole && !frame.closest('.choice-variant');
    var folded = block.classList.contains('stage-folded');
    // The fold state the block carries now. A box is written when the height
    // or this changes, so a stage reporting the same height again writes
    // nothing. Whether the frame scrolls inside is no part of it: that mark
    // follows the report with no box written (markStageScrolls).
    var held = folded ? 'folded' : block.classList.contains('stage-opened') ? 'opened' : null;
    var target, state = whole && held === 'opened' ? 'opened' : null;
    if (want > cap || (folded && want > cap - STAGE_FOLD_SLACK)) {
      target = cap;
      if (folds) state = 'folded';
    } else {
      target = Math.max(STAGE_HEIGHT_MIN, want);
      if (target < STAGE_HEIGHT_FLOOR && !frame.__cbStageMatched) {
        target = Math.max(target, Math.min(current, STAGE_HEIGHT_FLOOR));
      }
    }
    if (target >= current) {
      clearStageShrink(frame);
      if (whole && target > current) holdStageEcho(frame, target, reported, want - reported);
      if (target !== current || state !== held) setStageBox(frame, block, target, state);
      return;
    }
    if (frame.__cbStageShrinkDue && frame.__cbStageShrinkTo === target) {
      clearStageShrink(frame);
      if (whole) holdStageEcho(frame, target, reported, want - reported);
      setStageBox(frame, block, target, state);
      return;
    }
    if (frame.__cbStageShrinkTo === target) return;
    clearStageShrink(frame);
    frame.__cbStageShrinkTo = target;
    frame.__cbStageShrinkTimer = setTimeout(function () {
      if (frame.__cbStageShrinkTo !== target) return;
      frame.__cbStageShrinkTimer = 0;
      frame.__cbStageShrinkDue = true;
      scheduleStageHeight(frame);
    }, STAGE_SETTLE_MS);
  }

  /** A mock sized in viewport units grows with the box it is given, so in
   * the viewer, which fits the box to every report, it would grow without
   * end. Its tell is the first report measured at the new box: it moved by
   * exactly what the frame moved by. That report is its echo, and from then
   * on every report is fitted with the edge the echo left (the box less the
   * echo) until the box moves again: the echo and its repeats move nothing,
   * and anything else moves the box by its difference from the echo, a
   * sideways scrollbar coming and going included, so a change undone puts
   * the box back where it stood. A first report that did not move with the
   * frame is a mock sized by its content, fitted whole again.
   *
   * Which report was measured at the new box is the stage's word
   * ('view', its window's height), since a stage often has no new size to
   * report and a stale one can still arrive after the box moved. So the
   * stage is asked until one comes from the new box (askStageEcho). A box
   * moved by anything else (a fold, a stacked open) ends the hold: a report
   * there is fitted whole. */
  function holdStageEcho(frame, box, reported, edge) {
    var hold = { box: box, reported: reported, view: frame.__cbStageView, waiting: true, edge: edge };
    frame.__cbStageViewHold = hold;
    askStageEcho(frame, hold);
  }

  function judgeStageEdge(frame) {
    var hold = frame.__cbStageViewHold;
    if (!hold || hold.box !== frame.__cbStageBox) return STAGE_FRAME_EDGE;
    var reported = frame.__cbStageContentH;
    var view = frame.__cbStageView;
    if (hold.waiting && view !== hold.view) {
      hold.waiting = false;
      hold.edge = reported - hold.reported === view - hold.view ? hold.box - reported : STAGE_FRAME_EDGE;
    }
    return hold.edge;
  }

  function askStageEcho(frame, hold) {
    if (typeof requestAnimationFrame !== 'function') return;
    var tries = 0;
    (function ask() {
      if (frame.__cbStageViewHold !== hold || !hold.waiting || tries++ >= 10) return;
      postToStage(frame, { type: 'height' });
      setTimeout(ask, 30);
    })();
  }

  /** The Show full height bar: open a folded stage in place to a snapshot of
   * its reported height, or fold an opened one back to the cap. Show less
   * keeps the folded stage in view (keepFoldedStageInView), then books a
   * fresh look at the latest report, so a mock that shrank while it stood
   * open unfolds the ordinary way, after the settle delay. */
  function toggleStageFold(block) {
    var frame = block.querySelector('.html-stage');
    if (!frame || frame.closest('.choice-variant')) return;
    clearStageShrink(frame);
    if (block.classList.contains('stage-opened')) {
      frame.__cbStageOpenBox = 0;
      setStageBox(frame, block, STAGE_HEIGHT_CAP, 'folded');
      keepFoldedStageInView(frame);
      scheduleStageHeight(frame);
      return;
    }
    var reported = frame.__cbStageContentH;
    if (!(reported > 0)) return;
    frame.__cbStageOpenBox = stageOpenBox(reported + judgeStageEdge(frame));
    setStageBox(frame, block, frame.__cbStageOpenBox, 'opened');
  }

  /** After Show less, keep the folded stage in view, the bar the reader just
   * pressed first. They pressed it at the foot of a tall stage and the box
   * above it just lost everything over the cap: left alone, the frame ends
   * above the window, or with its top under the sticky header, and they are
   * reading whatever followed it. So the board moves, once and one way, by
   * two rules, the first one winning:
   *
   *   1. The bar stays in sight: its bottom never ends under the board's
   *      bottom chrome (boardFloor). It still holds the reader's focus and is
   *      the one control that undoes what they just did.
   *   2. The folded frame's top comes down to the page's own '--head-clear'
   *      when the fold left it above that, under the header or over the
   *      window's top edge.
   *
   * A window that shows the frame and its bar together gets rule 2 whole. A
   * shorter one (a small laptop, a phone, or the questions-left pill taking
   * its row) cannot have both: the board stops with the bar's bottom on the
   * chrome's top edge and the frame's top stays above the clearance by the
   * shortfall, under the header. That is the trade-off: the frame's first
   * rows are a short scroll away, a bar drawn under the send bar is not
   * there to press. A bar the chrome already covers under a clear top brings
   * the board up to that same edge. A top already clear with its bar in
   * sight leaves the board still. Scrolling to the bar itself instead stops
   * it at the window's top edge, under the header, the whole frame above it.
   *
   * Both boxes are measured after setStageBox wrote the folded box, so a
   * board the shorter page pulled up from its end is read where it now
   * stands. The frame's top is rounded so it lands at the clearance or just
   * under it, the bar's bottom so it lands at the chrome's edge or just above
   * (scrollBoardSo). No 'behavior' is passed: the page's own scroll-behavior
   * decides, smooth unless the reader asked for reduced motion. */
  function keepFoldedStageInView(frame) {
    if (typeof window.scrollTo !== 'function') return;
    var box = frame.getBoundingClientRect();
    if (!box || !(box.height > 0)) return;
    var clear = headClear();
    // How far down the window the frame's top has to come to clear the header.
    var down = Math.max(0, clear - box.top);
    var block = frame.closest('.html-block');
    var bar = block && block.querySelector('.stage-fold-toggle');
    var pressed = bar && bar.getBoundingClientRect();
    if (pressed && pressed.height > 0) {
      // ...and how far the bar under it can come with it before the bottom
      // chrome is drawn over it. Under zero: it is covered where it stands.
      var floor = boardFloor();
      var room = floor - pressed.bottom;
      if (room < down) {
        if (room !== 0) scrollBoardSo(pressed.bottom, floor, null, true);
        return;
      }
    }
    if (down > 0) scrollBoardSo(box.top, clear);
  }

  /** How far down the window the board's page is in plain sight: the top edge
   * of the highest bottom chrome drawn over it, or the window's own bottom
   * edge with none. Each box is measured where it stands, never a copied
   * height: the sticky send bar, the questions-left pill floating above it,
   * and the round pager's dock, fixed at the bottom centre. One the page is
   * not showing has no box and does not count (a sent round and an archive
   * hide the send bar, and the pill inside it).
   *
   * The pill is the exception to "showing". It comes and goes with the
   * round's closing rail (setupSendBarDock), and the board move this floor is
   * measured for can push that rail out of the window and bring the pill back
   * over whatever was just placed there. So its place counts whenever the
   * round has a question left, shown or not: a hidden one is shown for the
   * length of this one measurement and put back, with no paint in between,
   * and updateQuestionsLeftPill stays the only thing that decides it. A round
   * with nothing left never shows it, so it never counts there. Not counted:
   * the Notice, which floats in the pill's place for five seconds and goes. */
  function boardFloor() {
    var floor = typeof window.innerHeight === 'number' ? window.innerHeight : Infinity;
    var pill = document.querySelector('.questions-left-pill');
    var lift = !!pill && !pill.classList.contains('visible') && outstandingBlocks().length > 0;
    if (lift) pill.classList.add('visible');
    qsa('.send-bar, .questions-left-pill, .round-pager-dock', document).forEach(function (el) {
      var box = el.getBoundingClientRect();
      if (box && box.height > 0 && box.top < floor) floor = box.top;
    });
    if (lift) pill.classList.remove('visible');
    return floor;
  }

  /** The page's own clearance under its sticky header: '--head-clear', the
   * token every scroll-to on this page lands by. Read off the root's computed
   * style, since the phone header lowers it; with no computed style to read,
   * the token's own default. */
  function headClear() {
    var clear = NaN;
    try {
      if (typeof window.getComputedStyle === 'function') {
        clear = parseFloat(window.getComputedStyle(document.documentElement).getPropertyValue('--head-clear'));
      }
    } catch (e) { /* no computed style: the token's own default below */ }
    return isFinite(clear) ? clear : 88;
  }

  /** One board scroll: the point of the page now 'at' px down the window
   * comes to stand 'to' px down it. The board's offset is a whole pixel
   * (Chrome stops on them), so the point can land a fraction of one off, and
   * which side is the caller's to say. Rounded down, the default, it lands at
   * 'to' or just under it, never above: a target brought to '--head-clear' is
   * never a fraction under the header. 'noLower' rounds up instead, so it
   * lands at 'to' or just above: a bar brought to the bottom chrome's edge is
   * never a fraction under it. 'behavior' is passed on when given; without
   * one the page's own scroll-behavior decides. */
  function scrollBoardSo(at, to, behavior, noLower) {
    var scrolled = typeof window.pageYOffset === 'number' ? window.pageYOffset
      : (document.documentElement && document.documentElement.scrollTop) || 0;
    var offset = scrolled + at - to;
    var move = { top: Math.max(0, noLower ? Math.ceil(offset) : Math.floor(offset)) };
    if (behavior) move.behavior = behavior;
    window.scrollTo(move);
  }

  /** The box an open takes: the box the report wants (the report and the
   * frame's border, or the edge a held echo left), capped at
   * STAGE_TRAVEL_CAP, and never under the cap it opens from -- a stage
   * folded inside the slack band opens to where it already stands, not
   * smaller. */
  function stageOpenBox(want) {
    return Math.max(STAGE_HEIGHT_CAP, Math.min(want, STAGE_TRAVEL_CAP));
  }

  /** One wheel notch in pixels, whatever unit the event reports it in. Chrome
   * sends pixels (deltaMode 0) and is what this board is driven in, but a
   * browser that reports LINES (1) or PAGES (2) -- an archive opened in
   * Firefox, say -- would otherwise move a mock three pixels a notch, which
   * reads as a broken card rather than as a unit mismatch. 16px is an ordinary
   * line box; a page is one frameful, which is what the cap already is. */
  function wheelPixels(ev) {
    if (ev.deltaMode === 1) return ev.deltaY * 16;
    if (ev.deltaMode === 2) return ev.deltaY * STAGE_HEIGHT_CAP;
    return ev.deltaY;
  }

  /** A wheel turned over a variant option's card, forwarded to the clipped
   * stage under it (src/render.mjs's 'scrollBy'). Everything a mock taller than
   * STAGE_HEIGHT_CAP hides is otherwise unreachable in place: the frame is
   * 'pointer-events: none' (ADR.md entry 78) so the wheel never reaches the
   * mock's own document, and the parent cannot scroll an opaque-origin document
   * itself. Forwarding the NOTCH rather than relaxing that rule is the whole
   * point -- no pointer event reaches the stage, so this adds no path from a
   * stage to its own selection; the lens (the Pull-out) stays the place
   * a stage becomes genuinely live.
   *
   * Returns nothing; the caller is the listener, and the only side effects are
   * the message and, when the notch is consumed, preventDefault.
   *
   * ponytail: the wheel is the only gesture wired. A reader with no wheel --
   * touch, or keyboard alone -- reads a clipped mock through the Pull-out,
   * which is in the tab order and opens the same artifact live and
   * full-screen. The upgrade path, if that stops being enough, is the
   * parent-drawn scrollbar this deliberately does not build: a thumb sized
   * from the height the stage already reports, dragged in the parent document,
   * writing the same message. */
  function forwardStageWheel(card, ev) {
    var frame = card.querySelector('.html-stage');
    if (!frame || !isWiredStage(frame)) return;
    // A trackpad pinch arrives as a wheel event with ctrlKey set (the lens
    // handler documents the same fact). It is a zoom gesture, not a scroll,
    // and it is never the stage's -- same rule in both wheel handlers.
    if (ev.ctrlKey) return;
    // How far this mock can still travel: what it reported as its own content
    // height, less the frame the cap clipped it to. Zero or less means nothing
    // is hidden -- the ordinary case, and it must stay the cheap one: the page
    // keeps the gesture untouched. The report passes through STAGE_TRAVEL_CAP
    // because it is the stage's own claim: uncapped, an absurd height is an
    // unbounded license to consume notches.
    var travel = Math.min(frame.__cbStageContentH || 0, STAGE_TRAVEL_CAP) - STAGE_HEIGHT_CAP;
    if (travel <= 0) return;
    var delta = wheelPixels(ev);
    if (typeof delta !== 'number' || !isFinite(delta) || delta === 0) return;
    // CHAINING, not trapping: at either end of the mock the notch goes back to
    // the page, so a reader scrolling past a variant is never held by it.
    // 'top' is the stage's own last report (handleStageScroll) and can be one
    // message behind mid-gesture -- worth exactly one forwarded notch that the
    // stage's own browser then clamps, against a page that would otherwise
    // stick under the cursor.
    var top = typeof frame.__cbStageTop === 'number' ? frame.__cbStageTop : 0;
    if (delta < 0 && top <= 0) return;
    if (delta > 0 && top >= travel) return;
    // The end checks above trust the stage's report; this one does not. 'fwd'
    // is the page's own ledger of net pixels already forwarded, and a notch is
    // consumed only while the reported position tracks it within
    // STAGE_WHEEL_SLACK. A stage whose report freezes (or advances less than
    // the pixels it was given) drifts past the slack and the wheel is the
    // page's again, in whichever direction the report stopped honoring; an
    // honest stage never drifts, because its browser scrolls by exactly what
    // was forwarded and reports where it landed.
    // ponytail: a stage that scrolls ITSELF far from the ledger (script-driven
    // autoscroll, no notches forwarded) forfeits the in-place wheel for the
    // return direction -- the ledger only moves on forwarded notches, so the
    // gap never closes. The upgrade path is wall-clock-rate-limited ledger
    // convergence toward reports; message-rate-limited would just hand the
    // stage the pen back.
    var fwd = frame.__cbStageFwd || 0;
    if (delta > 0 && fwd - top > STAGE_WHEEL_SLACK) return;
    if (delta < 0 && top - fwd > STAGE_WHEEL_SLACK) return;
    ev.preventDefault();
    frame.__cbStageFwd = Math.max(0, Math.min(travel, fwd + delta));
    postToStage(frame, { type: 'scrollBy', delta: delta });
  }

  function handleStagePositions(data) {
    // hasOwnProperty, not a bare lookup: 'requestId' is a string the stage
    // chooses, and a stage naming 'toString' (or 'constructor') would otherwise
    // walk the prototype chain, sail past the !pending guard below with a
    // function, and throw an uncaught TypeError out of the message listener --
    // the same shape src/anchor.mjs already guards on its own lookups.
    var pending = Object.prototype.hasOwnProperty.call(pendingLocates, data.requestId)
      ? pendingLocates[data.requestId] : null;
    if (!pending) return;
    delete pendingLocates[data.requestId];
    var layer = pending.layer;
    if (layer.__cbLocateId !== data.requestId) return; // superseded by a later request
    layer.innerHTML = '';
    resetStackedOffset(layer);
    pending.comments.forEach(function (c) {
      var raw = Object.prototype.hasOwnProperty.call(data.positions, c.anchor.ref) ? data.positions[c.anchor.ref] : null;
      placePin(layer, c, !!c.resolved, isUsablePosition(raw) ? raw : null);
    });
  }

  /** A page board's stage saying where it has been scrolled to (ADR.md entry
   * 40). The gesture happens inside an opaque-origin frame this document cannot
   * read and no IntersectionObserver here can see -- on a page board the
   * document does not scroll at all -- so this report is the only signal there
   * is, which is why entry 40 makes it a message and this file shape-checks it
   * like every other one (the caller has already established 'top' is a finite
   * number before we get here).
   *
   * All this does is RECORD, against the frame that sent it: the report is a
   * fact about one stage, and which stage it came from is the whole of what
   * makes it actionable or not. Rounds are pages in ONE document, hidden with
   * display:none (src/styles.mjs), so EVERY round's stage is mounted, running
   * and reporting at all times -- a stage on a page nobody has opened (and a
   * stage is agent-authored, assumed hostile by stageAgentScript's own design
   * comment) must not decide the chrome of the page that IS on screen. Storing
   * per frame and deciding from the current page's own record is what makes
   * that structural rather than a guard someone can drop: there is no path from
   * this data to the chrome that does not go through refreshStageChrome's
   * '.round-current' lookup.
   *
   * And the record is not bookkeeping. A frame keeps its inner scroll offset
   * across a display:none flip and fires NO event on the way back (measured in
   * Chrome 152; QUIRKS.md), so a reviewer who flips away from a half-read
   * artifact and returns is back where they left off with nothing to re-report
   * it -- the recorded top is the only thing refreshStageChrome can re-derive
   * from on the return flip.
   *
   * Since pins follow their elements (the stage answers 'locate' in frame
   * viewport coordinates), a scroll report is also the moment to re-ask THIS
   * frame's own block for positions, so a pin already drawn moves with its
   * element instead of sitting where it was minted. The re-ask is gated the
   * same way every other position ask is: the frame has to be wired (a stage
   * that never announced 'ready' can never answer) and a layer has to exist,
   * and it is skipped outright when the block has no 'dom' comment to pin --
   * requestStagePositions would otherwise send an empty-refs 'locate' on every
   * report of the hottest gesture this board has, a ping-pong that can change
   * nothing. No timer anywhere: the one-outstanding-request-per-layer guard
   * inside requestStagePositions bounds the STACKING of in-flight asks (one
   * unanswered locate per layer), not the rate of wipe/rebuild passes a
   * hostile stage could drive -- and the hostile self-trigger is not new in
   * kind, a stage could already drive re-asks by re-posting 'ready', which
   * lands in the same request path. A superseded reply is discarded when it
   * lands. */
  function handleStageScroll(data, frame, blockId, layer) {
    frame.__cbStageTop = data.top;
    refreshStageChrome();
    if (!blockId || !layer || !isWiredStage(frame)) return;
    if (!domPinCommentsFor(blockId).length) return;
    requestStagePositions(frame, blockId, layer);
  }

  /** Shared by refreshStageChrome and refreshDocumentScrollChrome (below): both
   * derive the identical 0-to-1 figure from a different offset, and this is the
   * one place that turns it into what the stylesheet reads.
   *
   * It is also the present -> absent edge of 'stage-scrolled', which is the only
   * moment reportStageBand can be trusted to re-measure the header from.
   * reportStageBand skips the header's box entirely while 'stage-scrolled' is
   * present (the condense genuinely shrinks it, src/styles.mjs, and reporting
   * THAT would pull the artifact's padding out from under the reader mid-scroll
   * -- ADR.md entry 40's whole reason for an overlay over a header that pushes),
   * and nothing else ever re-enters that measurement on the way back down: a
   * resize taken while scrolled changes the header's REST height with nobody
   * re-checking it, and the class clearing on its own is not an event anything
   * observes. Measured: 76px at rest, resize while still scrolled so the rest
   * height becomes 100px, scroll back to the top -- the stage stayed padded for
   * the stale 76px, 24px of the artifact's own first element under the header,
   * for the rest of the session. 'p<=0' is checked against whether the class WAS
   * set a moment ago, not against its own value, so an ordinary re-render at rest
   * does not re-post on every call. No recursion: reportStageBand only ever reads
   * '.board-head''s current box and posts a message. */
  function applyStageProgress(p) {
    // Three decimals, not the raw float: the value lands in a style attribute
    // that the comment/anchor code reads back, and '0.6100000000000001' is a
    // diff nobody wants to see. Below a thousandth is under a tenth of a pixel
    // of pill travel.
    document.body.style.setProperty('--stage-p', p.toFixed(3));
    var wasScrolled = document.body.classList.contains('stage-scrolled');
    document.body.classList.toggle('stage-scrolled', p > 0);
    if (wasScrolled && p <= 0) reportStageBand();
  }

  /** ADR.md entry 40's chrome, derived from the CURRENT page's own stage rather
   * than remembered as state: called on a report and on every flip, so the one
   * answer is computed the same way whichever of the two moved, and a report
   * from any other page's stage can only ever change a number nothing here reads.
   *
   * Still gated on the page-board layout, and that gate is load-bearing rather
   * than defensive: stageAgentScript is the SAME script in every stage, so an
   * ordinary board's stage reports its own internal scrolling too, and acting on
   * that would condense a header floating over nothing and float a back-to-top
   * control over a page that has its own scrollbar.
   *
   * One number, three consumers -- '--stage-p' on <body> is the 0-to-1 condense
   * progress the stylesheet does all of its arithmetic on, 'stage-scrolled' is
   * that same progress asked "off zero?", and '.visible' flips the back-to-top
   * control's 'display'. All three are derived here from the one offset, so
   * they cannot disagree about how far into the artifact the reviewer is.
   *
   * The two booleans survive the move to a continuous progress only because
   * 'display' has no interpolable midpoint and something has to flip it; every
   * part of the look is on '--stage-p'. They flip at the first pixel rather
   * than at a threshold, and the control is fully transparent there
   * (src/styles.mjs), so nothing appears until the fade actually starts. */
  function refreshStageChrome() {
    // ADR.md entry 40: an ordinary board's own
    // header condenses off this DOCUMENT's scroll instead
    // (refreshDocumentScrollChrome, below). Returning here rather than
    // forcing '--stage-p' to 0 is what keeps the two writers from fighting --
    // stageAgentScript is the SAME script in every stage, so an ordinary
    // board's own embedded artifact still posts scroll reports on this
    // channel, and one arriving after the reader has scrolled the document
    // itself must not stomp the value that scroll set.
    if (!document.body.classList.contains('page-board')) return;
    var frame = document.querySelector('.round-current .html-stage');
    var top = frame && typeof frame.__cbStageTop === 'number' ? frame.__cbStageTop : 0;
    var p = Math.min(1, Math.max(0, top / STAGE_SCROLL_CONDENSE_PX));
    applyStageProgress(p);
    if (backToTopBtn) backToTopBtn.classList.toggle('visible', p > 0);
  }

  /** ADR.md entry 59: the board clears its own chrome band, the artifact
   * does not. This measures the two bands the board's own floating chrome
   * occupies on a page board -- the header at rest, and the round pager dock
   * plus its own clearance -- and hands them to the CURRENT round's stage over
   * the same postMessage channel every other stage fact travels on
   * (stageAgentScript's 'band' handler tops its own padding up to whichever is
   * larger, never adds the two, which is what keeps criterion 2 true without
   * this file or that script ever touching a single artifact).
   *
   * Re-derives the current frame itself rather than trusting a caller's own
   * reference, so a call from handleStageReady (which runs once per frame that
   * announces itself, including a round that is not the current one) can never
   * address the wrong stage.
   *
   * The top band is measured only while the header is genuinely at rest
   * ('stage-scrolled' absent). ADR.md entry 40's own condense changes
   * '.board-head''s rendered height as a side effect of scrolling
   * (padding-block eases with --stage-p), and reporting THAT would shrink the
   * artifact's own clearance mid-scroll -- exactly the reflow entry 40 chose an
   * overlay to prevent. The last band measured at rest is kept in a closure
   * variable and resent on every later call, including ones a mid-scroll
   * resize fires.
   *
   * The bottom band is the dock's own clearance (--space-4 + the dock's real
   * measured height + --space-3, the same arithmetic '.page-comments''s
   * 'bottom' offset already uses, src/styles.mjs) PLUS the comment rail's own
   * height on top of it, when the rail is actually carrying chrome. The dock
   * term alone is only "clear of the dock" -- '.page-comments' floats ABOVE
   * that offset and is 'position: fixed' with a 'max-height' that can run to
   * nearly the full viewport (the rail is named
   * separately from the dock precisely because it is not bounded by the
   * dock's own size), so an artifact's last element sits under the rail
   * whenever the rail holds a form, a comment or the send bar --
   * '.page-comments:has(...)' is the same three-selector test this mirrors in
   * JS, since 'querySelector' is what a stand-in without ':has()' support can
   * still answer. A rail with none of the three contributes nothing: it is
   * either not rendered at all (no page round, ADR.md entry 45) or rendered
   * empty (a page round that is not awaited and has no comments on record),
   * and an empty '.page-comments' reserves no chrome of its own.
   *
   * Re-observed on every call rather than wired once at boot: the rail's own
   * height changes as comments are queued or the compose form opens, with no
   * resize, scroll or round flip in the picture, so its ResizeObserver has to
   * be re-pointed at whichever round's rail is current right now -- the same
   * reasoning 'frame'/'head'/'dock' above are re-derived fresh on every call,
   * not cached from the first one. */
  var lastTopBand = 0;
  var bandRailObserver = null;
  var bandObservedRail = null;
  function railHasChrome(rail) {
    return !!(rail && rail.querySelector
      && rail.querySelector('.comment-form.open, .comment-item, .page-send-bar'));
  }
  function reportStageBand() {
    var pageBoard = document.body.classList.contains('page-board');
    var frame = pageBoard ? document.querySelector('.round-current .html-stage') : null;
    if (!pageBoard || !frame) {
      // A round that WAS current and rail-observed can flip away to an
      // ordinary one (or a page round with no stage at all, structurally
      // impossible today but not a case worth trusting) -- detach here rather
      // than leaving the observer attached to a departed round's rail for the
      // rest of the tab. Harmless in practice (the callback re-gates on
      // page-board/frame and no-ops), but nothing else ever clears it.
      if (bandObservedRail && bandRailObserver) {
        bandRailObserver.unobserve(bandObservedRail);
        bandObservedRail = null;
      }
      return;
    }
    var head = document.querySelector('.board-head');
    if (head && head.getBoundingClientRect && !document.body.classList.contains('stage-scrolled')) {
      lastTopBand = head.getBoundingClientRect().height;
    }
    var bottom = 0;
    var dock = document.querySelector('.round-pager-dock');
    if (dock && dock.getBoundingClientRect) {
      var cs = typeof getComputedStyle === 'function' ? getComputedStyle(document.documentElement) : null;
      var space4 = cs ? parseFloat(cs.getPropertyValue('--space-4')) : NaN;
      var space3 = cs ? parseFloat(cs.getPropertyValue('--space-3')) : NaN;
      bottom = dock.getBoundingClientRect().height
        + (isFinite(space4) ? space4 : 16)
        + (isFinite(space3) ? space3 : 12);
    }
    var rail = document.querySelector('.round-current .page-comments');
    if (rail && rail.getBoundingClientRect && railHasChrome(rail)) {
      bottom += rail.getBoundingClientRect().height;
    }
    if (typeof ResizeObserver === 'function') {
      if (!bandRailObserver) bandRailObserver = new ResizeObserver(reportStageBand);
      if (rail !== bandObservedRail) {
        if (bandObservedRail) bandRailObserver.unobserve(bandObservedRail);
        if (rail) bandRailObserver.observe(rail);
        bandObservedRail = rail;
      }
    }
    postToStage(frame, { type: 'band', top: lastTopBand, bottom: bottom });
  }

  /** ADR.md entry 40: an ordinary board's own
   * sticky header condenses on THIS document's scroll, off the identical
   * '--stage-p' the stylesheet ramps every page-board rule on -- just
   * written from a plain scroll offset instead of a stage's postMessage'd
   * one, since an ordinary board scrolls itself rather than a fixed-height
   * stage frame. Gated dynamically (checked on every scroll, not just once at
   * setup), so a page board that turns into an ordinary one in place (a round
   * arriving, applyRoundPush) picks this up with no extra wiring -- the exact
   * counterpart of refreshStageChrome's own gate above, for the reverse
   * direction. */
  function refreshDocumentScrollChrome() {
    if (document.body.classList.contains('page-board')) return;
    var top = typeof window.pageYOffset === 'number' ? window.pageYOffset
      : (document.documentElement && typeof document.documentElement.scrollTop === 'number'
        ? document.documentElement.scrollTop : 0);
    applyStageProgress(Math.min(1, Math.max(0, top / STAGE_SCROLL_CONDENSE_PX)));
    // Unlike refreshStageChrome, always forced off rather than derived from
    // 'p': back-to-top is a page-board affordance only (there is no fixed
    // 100vh frame here for it to scroll, ADR.md entry 40 -- this ticket
    // condenses the header, not the frame it floats over). Needed for
    // goToRound's own call through refreshCondenseChrome above: without this,
    // flipping FROM a condensed page board TO an ordinary one left the
    // control visible and offering to scroll a stage that is no longer on
    // screen -- refreshStageChrome's own early return (above) is what stops
    // it from being cleared any other way once this document is the one
    // driving the chrome.
    if (backToTopBtn) backToTopBtn.classList.remove('visible');
  }
  window.addEventListener('scroll', refreshDocumentScrollChrome, { passive: true });
  // Explicit initial call, the same reasoning measurePillHalf's own comment
  // below gives: a reader who reloads mid-scroll, or arrives via a '#anchor'
  // link already partway down the page, must not wait for the NEXT scroll
  // event to see a condensed header that already matches where they are.
  refreshDocumentScrollChrome();

  /** The one caller (goToRound, below) that cannot know in advance which of
   * the two condense mechanisms owns the page it is about to land on: a flip
   * can go either way, page board to ordinary or back, and ADR.md entry 40's
   * "the chrome belongs to the page that earned it" has to be true the
   * instant the flip completes, not only after the next scroll or stage
   * report arrives. handleStageScroll and the window 'scroll' listener each
   * already know which mechanism they are (a stage message only ever means
   * one, a document scroll only ever means the other), so they call their own
   * function directly and never need this. */
  function refreshCondenseChrome() {
    if (document.body.classList.contains('page-board')) refreshStageChrome();
    else refreshDocumentScrollChrome();
  }

  /** The pill's own half-width, handed to the stylesheet so its centred band is
   * exactly as wide as the controls that survive the condense. Measured rather
   * than hardcoded because one of those controls resizes at runtime: the
   * read-only slot (ADR.md entry 46) appears, goes, and swaps its own text
   * between a countdown ('38m left') and a state word such as 'read-only'.
   *
   * Read off the two survivors' own widths, never off the header's -- the
   * header is full-bleed at every progress by design, so its width says
   * nothing about the pill's. Includes the flex gap between them and the
   * pill's inner padding, since the band has to hold all of it.
   *
   * ponytail: a ResizeObserver on the actions row, rather than a re-measure
   * wired into every place a label can change. It costs one observer and
   * cannot be forgotten by the next control someone adds to the header. */
  function measurePillHalf() {
    var head = document.querySelector('header.board-head');
    // '.back-to-index', not a child combinator on '.board-head-title': the
    // test DOM stand-in supports only the selector subset this file uses, and
    // '>' is not in it (test/dom-stand-in.mjs).
    var brand = head && head.querySelector('.back-to-index');
    var actions = head && head.querySelector('.board-head-actions');
    if (!brand || !actions) return;
    // Layout measurement is the one thing the test DOM stand-in cannot fake
    // (it has no getComputedStyle and no box model), and faking it would prove
    // nothing anyway. Skipping leaves the stylesheet's --pill-half default,
    // which is a slightly-off pill rather than a broken one -- so this is the
    // same graceful floor as the ResizeObserver detection at the call site.
    if (typeof getComputedStyle !== 'function') return;
    // The gap is read at whatever progress the header is at, which is correct:
    // it is the same interpolated value the controls are actually sitting on.
    // The inner padding is the TOKEN, not a computed padding -- the header's
    // own padding-inline already carries the centring inset at p>0, so reading
    // it back would fold the answer into its own input.
    var gap = parseFloat(getComputedStyle(head).columnGap) || 0;
    var pad = parseFloat(getComputedStyle(document.body).getPropertyValue('--space-3')) || 0;
    var half = (brand.offsetWidth + gap + actions.offsetWidth) / 2 + pad;
    document.body.style.setProperty('--pill-half', half.toFixed(1) + 'px');
  }

  // Measure once now, and again whenever the controls that make up the pill
  // change size (the read-only slot comes, goes, and relabels). The initial
  // call is explicit rather than left to the observer's
  // own first delivery -- measured in Chrome 152, observing an element that is
  // already laid out and never resized again delivers NOTHING, so an
  // observe-only wiring left --pill-half unset for the whole session and the
  // pill sat at the stylesheet's rough default.
  //
  // Feature-detected, and harmless without: --pill-half has a default in
  // src/styles.mjs, so the floor is a slightly-off pill rather than a broken
  // one.
  (function () {
    var actions = document.querySelector('header.board-head .board-head-actions');
    if (!actions) return;
    measurePillHalf();
    if (typeof ResizeObserver === 'function') new ResizeObserver(measurePillHalf).observe(actions);
  }());

  // How far an ordinary board's condensed wash
  // (body:not(.page-board) .board-head::after, src/styles.mjs) reaches to go
  // full-bleed: '--doc-w', kept by measureDocWidth inside trackDocWidth, the one
  // measurement the home views run too (its own comment, src/ui.mjs).
  // A page board's own full-bleed header never needed it: body.page-board sets
  // 'overflow: hidden', no scrollbar at all.
  var trackDocWidth = function trackDocWidth() {
  function measureDocWidth() {
    if (!document.body || !document.documentElement) return;
    var value = document.documentElement.clientWidth + 'px';
    if (document.body.style.getPropertyValue('--doc-w') !== value) document.body.style.setProperty('--doc-w', value);
  }
  if (typeof window === 'undefined' || !window || typeof window.addEventListener !== 'function') return;
  measureDocWidth();
  window.addEventListener('resize', measureDocWidth);
  window.addEventListener('load', measureDocWidth);
  if (typeof ResizeObserver === 'function' && document.documentElement) {
    new ResizeObserver(measureDocWidth).observe(document.documentElement);
  }
};
  trackDocWidth();

  var copyText = function copyText(text, host, done) {
  var clip = typeof navigator !== 'undefined' && navigator.clipboard;
  if (clip && clip.writeText) {
    clip.writeText(text).then(function () { done(true); }, function () { done(false); });
    return;
  }
  var focused = document.activeElement;
  var field = document.createElement('textarea');
  field.value = text;
  field.setAttribute('readonly', '');
  field.style.position = 'fixed';
  field.style.opacity = '0';
  host.appendChild(field);
  field.select();
  var ok = false;
  try { ok = !!document.execCommand('copy'); } catch (e) { ok = false; }
  field.remove();
  if (focused && focused.focus) focused.focus({ preventScroll: true });
  done(ok);
};
  var wireCopyButtons = function wireCopyButtons() {
  document.addEventListener('click', function (ev) {
    var btn = ev.target && ev.target.closest ? ev.target.closest('.copy-btn') : null;
    var box = btn && btn.closest('.code-copy');
    var code = box && box.querySelector('code');
    if (!code) return;
    copyText(code.textContent, box, function (ok) {
      btn.setAttribute('data-copied', ok ? 'yes' : 'no');
      btn.setAttribute('aria-label', ok ? 'Copied' : 'Could not copy');
      btn.setAttribute('title', ok ? 'Copied' : 'Could not copy: select the text instead');
      clearTimeout(btn.__cbCopied);
      btn.__cbCopied = setTimeout(function () {
        btn.removeAttribute('data-copied');
        btn.setAttribute('aria-label', 'Copy this code');
        btn.setAttribute('title', 'Copy');
      }, 1500);
    });
  });
};
  wireCopyButtons();

  var wireCornerMenu = function wireCornerMenu(onOpen) {
  var btn = document.querySelector('button.corner-more-btn');
  var menu = document.querySelector('div.corner-menu');
  if (!btn || !menu) return;
  function displayed(el) {
    return typeof getComputedStyle !== 'function' || getComputedStyle(el).display !== 'none';
  }
  function items() {
    return [].slice.call(menu.querySelectorAll('.corner-item')).filter(function (el) {
      return !el.hidden && !el.disabled && displayed(el);
    });
  }
  function sync() {
    [].slice.call(menu.querySelectorAll('.corner-item[data-proxy]')).forEach(function (item) {
      var target = document.querySelector(item.getAttribute('data-proxy'));
      item.hidden = !target || !displayed(target);
      if (!target) return;
      item.disabled = !!target.disabled;
      if (item.getAttribute('role') === 'menuitemcheckbox') {
        item.setAttribute('aria-checked', target.getAttribute('aria-pressed') === 'true' ? 'true' : 'false');
      }
      if (item.hasAttribute('data-mirror')) {
        var label = item.querySelector('.corner-item-label');
        if (label) label.textContent = target.getAttribute('aria-label') || target.textContent;
        var from = target.querySelector('svg'), to = item.querySelector('svg');
        if (from && to) to.replaceWith(from.cloneNode(true));
      }
    });
  }
  function setOpen(open, focus) {
    if (open) sync();
    if (open && onOpen) onOpen();
    menu.hidden = !open;
    btn.setAttribute('aria-expanded', open ? 'true' : 'false');
    if (open && focus) {
      var list = items();
      var to = focus === 'last' ? list[list.length - 1] : list[0];
      if (to) to.focus();
    } else if (!open && focus) btn.focus();
  }
  function copied(item) {
    var label = item.querySelector('.corner-item-label');
    if (!label) return;
    var was = label.getAttribute('data-label') || label.textContent;
    label.setAttribute('data-label', was);
    label.textContent = 'Copied';
    setTimeout(function () { label.textContent = was; }, 1200);
  }
  btn.addEventListener('click', function () { setOpen(menu.hidden, menu.hidden ? 'first' : null); });
  btn.addEventListener('keydown', function (ev) {
    if (ev.key !== 'ArrowDown' && ev.key !== 'ArrowUp') return;
    ev.preventDefault();
    setOpen(true, ev.key === 'ArrowUp' ? 'last' : 'first');
  });
  menu.addEventListener('keydown', function (ev) {
    if (ev.key === 'Escape') { ev.preventDefault(); ev.stopPropagation(); setOpen(false, true); return; }
    var list = items();
    var at = list.indexOf(document.activeElement);
    var to = ev.key === 'ArrowDown' ? at + 1 : ev.key === 'ArrowUp' ? at - 1 : ev.key === 'Home' ? 0 : ev.key === 'End' ? list.length - 1 : null;
    if (to == null || !list.length) return;
    ev.preventDefault();
    list[(to + list.length) % list.length].focus();
  });
  menu.addEventListener('click', function (ev) {
    var item = ev.target && ev.target.closest ? ev.target.closest('.corner-item') : null;
    if (!item || item.disabled) return;
    var proxy = item.getAttribute('data-proxy');
    var target = proxy && document.querySelector(proxy);
    if (target) { target.click(); sync(); }
    // Refused, the id stays readable in the item.
    if (item.hasAttribute('data-copy')) copyText(item.getAttribute('data-copy'), menu, function (ok) { if (ok) copied(item); });
    if (!item.hasAttribute('data-keep-open')) setOpen(false, true);
  });
  menu.parentElement.addEventListener('focusout', function (ev) {
    var next = ev.relatedTarget;
    if (!menu.hidden && next && next.closest && !next.closest('.corner-more')) setOpen(false, null);
  });
  document.addEventListener('pointerdown', function (ev) {
    if (menu.hidden || (ev.target && ev.target.closest && ev.target.closest('.corner-more'))) return;
    setOpen(false, null);
  });
};
  wireCornerMenu();

  /** How wide a scrollbar is inside a stage's frame, written to
   * '--stage-scrollbar-w' for the Pull-out, which moves in by it on a stage
   * that scrolls inside its frame ('.stage-scrolls .pull-out', src/styles.mjs).
   * A classic scrollbar takes its width out of the frame's right edge, exactly
   * where the control sits; an overlay one (the macOS default) takes none and
   * measures 0, which leaves the control where it was.
   *
   * The frame's own scrollbar is out of reach (a sandboxed stage is another
   * origin), but a scrollbar's width is one number for the whole browser, so a
   * probe box here stands for it. The box sits in a SHADOW ROOT, because this
   * page restyles its own scrollbars ('::-webkit-scrollbar', 11px wide,
   * src/styles.mjs) and a stage's document does not: measured in Chrome 154, a
   * probe in the page itself reads 11px beside a frame drawing 15px, and the
   * same probe in a shadow root reads the frame's 15px. A page's rules stop at
   * a shadow root, so the box inside it draws the native scrollbar a frame
   * does. What a mock does to its OWN scrollbar (a thin one, a hidden one) the
   * page cannot know; the control clears the native width regardless.
   *
   * Measured again on every resize and on nothing else, so a width that
   * changes while the page is open (the system
   * going from overlay to classic scrollbars when a mouse is plugged in) is
   * picked up at the next resize, not at once. With no shadow roots nothing
   * is written, and the stylesheet's own fallback, 0, holds. */
  function measureStageScrollbar() {
    var host = document.createElement('div');
    if (typeof host.attachShadow !== 'function') return;
    var box = document.createElement('div');
    host.style.cssText = 'position:absolute;top:-9999px;left:-9999px;width:100px;height:100px;visibility:hidden;pointer-events:none;';
    box.style.cssText = 'width:100px;height:100px;overflow:scroll;';
    host.attachShadow({ mode: 'closed' }).appendChild(box);
    document.body.appendChild(host);
    var width = box.offsetWidth - box.clientWidth;
    // 'replaceWith()' with no node removes this one, the way
    // refreshPendingCommentItems takes a node out of the page.
    host.replaceWith();
    // Nearly every resize measures the width it measured last: written only
    // when it has changed.
    var value = (width > 0 ? width : 0) + 'px';
    if (document.body.style.getPropertyValue('--stage-scrollbar-w') !== value) document.body.style.setProperty('--stage-scrollbar-w', value);
  }
  measureStageScrollbar();
  window.addEventListener('resize', measureStageScrollbar);

  var backToTopBtn = document.querySelector('button#back-to-top');
  if (backToTopBtn) {
    backToTopBtn.addEventListener('click', function () {
      // The parent cannot scroll a cross-origin frame's document, so this is a
      // request, not an action: the same 'scroll' type the stage reports with,
      // read the other way round ("put yourself at this offset"). Scoped to the
      // CURRENT page: every round's stage is mounted in this one document at all
      // times (display:none, not removed), so an unscoped broadcast would also
      // reset the reader's position inside artifacts on pages they are not
      // looking at -- and 'a page board has exactly one stage' stopped being a
      // fact about the document the moment rounds became pages (ADR.md entry 42).
      qsa('.round-current .html-stage', document).forEach(function (frame) {
        if (isWiredStage(frame)) postToStage(frame, { type: 'scroll', top: 0 });
      });
    });
  }

  // --- an outbound stage link: the one outbound path a stage has (ADR 113) ---
  //
  // A stage cannot open the tab itself: the sandbox is 'allow-scripts' alone,
  // so 'allow-popups' is not on it and a 'target=_blank' inside the frame does
  // nothing at all. What it can do is ASK, over the same channel every other
  // stage fact travels on ('link'), and this page opens what it asks for at
  // once. The address is neither shown nor confirmed first, by decision:
  // Chrome's own hover bubble already names a link's target, and the artifacts
  // this board shows are the ones its own agent authored. SECURITY.md carries
  // the risk that comes with that, PROTOCOL.md the message shape.
  //
  // Opened from HERE rather than from the frame, and not stopped as a popup:
  // the reviewer's click inside a child frame gives the whole frame tree its
  // user activation, the ancestor document included, so this call is still
  // inside the gesture a popup blocker looks for.
  //
  // 'noopener' is what stops the opened page reaching back through
  // 'window.opener' into a board page that holds every answer on this board.
  // Such an open hands back null by definition, so there is nothing to read
  // off it and nothing here reads it.

  /** The address this page is willing to open, normalized, or null.
   * Everything here is stage-authored input:
   *   - a string, non-empty, and no longer than an address a real link carries;
   *   - PARSED, never pattern-matched: 'new URL' is what a browser would do
   *     with it, and its output is what is opened. A URL this parser refuses
   *     (or an environment with no parser at all) leaves 'null'.
   *   - http/https only. The stage already drops every other scheme before
   *     posting; this side does not take its word for it. */
  function stageLinkAddress(raw) {
    if (typeof raw !== 'string' || !raw || raw.length > 4096) return null;
    var url;
    try { url = new URL(raw); } catch (e) { return null; }
    if (url.protocol !== 'http:' && url.protocol !== 'https:') return null;
    return url.href;
  }

  /** A stage asking the board to open an address. A refused one changes
   * nothing at all -- nothing opens, nothing navigates, no trace. */
  function handleStageLink(data) {
    var url = stageLinkAddress(data.url);
    if (!url) return;
    window.open(url, '_blank', 'noopener');
  }

  /** An in-page anchor clicked inside a stage that has nothing of its own to
   * scroll -- one that fits its content, or one opened by Show full height
   * (ADR 119) -- so the BOARD scrolls to the target instead, landing it under
   * the sticky header by the page's own '--head-clear', the clearance every
   * other scroll-to on this page uses. The stage decides which case it is in
   * from its own geometry (stageAgentScript's frameScrollBoxes).
   *
   * A stage that does scroll (a folded one, or an app shell's inner pane)
   * scrolls itself first and then says where the target landed, with
   * 'scrolled: true'. That is the frame's own top off a page board, which the
   * reader may have scrolled above the window or under the sticky header. A
   * frame that cannot scroll that far (a target near its document's end)
   * leaves the target lower down, which may be past the window's bottom edge.
   * The board leaves a target still when it landed in the visible band, from
   * '--head-clear' under the window top to the same clearance above its
   * bottom: room for the target's first lines, and for the sticky send bar
   * drawn over an open round's bottom edge. Outside that band the board moves
   * once, bringing the target to '--head-clear'.
   *
   * 'top' is where the target sits in the frame's own viewport, and is
   * stage-authored like every field on this channel: a finite number or
   * nothing happens, then clamped to the frame's own box, so a stage can only
   * ever bring a point inside itself to the top of the window, never send the
   * board somewhere else. 'scrolled' is absent or exactly true. The board's
   * offset is rounded down, so the target lands at least '--head-clear' under
   * the window top, never a fraction under the header. A page board's stage
   * is never acted on: it fills the window and the page under it does not
   * scroll (ADR 33). */
  function handleStageAnchor(data, frame) {
    if (typeof data.top !== 'number' || !isFinite(data.top)) return;
    if (data.scrolled !== undefined && data.scrolled !== true) return;
    if (isPageStage(frame) || typeof window.scrollTo !== 'function') return;
    var box = frame.getBoundingClientRect();
    if (!box || !(box.height > 0)) return;
    var inside = Math.min(Math.max(data.top, 0), box.height);
    var edge = typeof frame.clientTop === 'number' ? frame.clientTop : 0;
    var clear = headClear() + stripBarHeight(frame);
    var at = box.top + edge + inside;
    var low = typeof window.innerHeight === 'number' ? window.innerHeight - clear : Infinity;
    if (data.scrolled === true && at >= clear && at <= low) return;
    scrollBoardSo(at, clear, 'smooth');
  }

  // One listener for every stage on the page, registered once (never inside
  // wireRoot: a stage's 'ready' can arrive at any time after this page loads,
  // regardless of whether it was here at hydrate or arrived over an SSE push
  // long afterward -- there is no "wire this root's stages" step left to run
  // at all, since nothing here reaches into a frame until IT speaks first).
  window.addEventListener('message', function (ev) {
    // Origin, then identity, then shape -- see PROTOCOL.md "Origin validation"
    // for why "null" is the correct and complete check
    // for an opaque-origin srcdoc frame's reported origin, and why re-deriving
    // the sending frame from the live DOM (rather than trusting anything the
    // message claims about itself) is what "the frame we think it is" means.
    if (ev.origin !== 'null') return;
    var data = ev.data;
    if (!data || typeof data !== 'object' || data.cb !== STAGE_CB || typeof data.type !== 'string') return;
    var frame = findStageFrame(ev.source);
    if (!frame) return;
    var section = frame.closest('.html-block');
    if (!section) return;
    var blockId = section.getAttribute('data-block-id');
    var layer = section.querySelector('.pin-layer');

    // A stage announcing itself is a fresh document, with no view open yet.
    if (data.type === 'ready') { section.classList.remove('stage-modal'); handleStageReady(frame, section, blockId, layer); return; }
    if (data.type === 'click') { handleStageClick(data, section, blockId); return; }
    if (data.type === 'link') {
      // A link the reviewer clicked inside the frame (ADR 113). It arrives
      // here only from a genuine stage -- origin, then 'event.source'
      // re-derived from the live DOM, exactly like every other type on this
      // channel -- and handleStageLink then decides whether the address
      // itself is one this page will open at all. One with no 'url' is an
      // in-page anchor, which the board may have to scroll to
      // (handleStageAnchor).
      if (data.url !== undefined) handleStageLink(data);
      else handleStageAnchor(data, frame);
      return;
    }
    if (data.type === 'positions') {
      if (typeof data.requestId !== 'string' || !data.positions || typeof data.positions !== 'object') return;
      handleStagePositions(data);
      return;
    }
    if (data.type === 'hover') {
      // Validated, and otherwise a no-op: the stage already applies its own
      // outline locally (see stageAgentScript's own comment), so there is
      // nothing on THIS side that currently needs to react to a hover in
      // progress. Kept as a real, shape-checked branch anyway -- the protocol
      // is designed to carry it ("so the parent CAN show the hint"), and a
      // malformed 'hover' message is exactly the kind of hostile input this
      // listener has to be provably inert against, same as every other type.
      if (data.ref !== null && typeof data.ref !== 'string') return;
      if (data.text != null && typeof data.text !== 'string') return;
      return;
    }
    if (data.type === 'height') { handleStageHeight(data, frame); return; }
    if (data.type === 'mermaid') {
      // A stage asking this page to draw its diagrams -- the archive half of
      // stage mermaid delivery (src/render.mjs's stage prelude), where the frame
      // cannot load the engine sibling itself. Everything in 'data' is hostile
      // input; handleStageMermaid validates it and replies to THIS frame only,
      // never to anything the message claims about itself.
      handleStageMermaid(data, frame);
      return;
    }
    if (data.type === 'scroll') {
      // Shape-checked before anything reads it, exactly like every other type on
      // this channel: a stage is agent-authored input, and 'top' is a number
      // that decides a class -- a string, NaN or Infinity here would compare
      // false against the threshold and silently pin the header expanded, which
      // reads as a broken feature rather than as rejected input.
      if (typeof data.top !== 'number' || !isFinite(data.top)) return;
      handleStageScroll(data, frame, blockId, layer);
      return;
    }
    if (data.type === 'modal') {
      // The stage's own full-size view (a modal dialog) opening or closing.
      // The class on the stage's block is all this sets: the stylesheet takes
      // the top strip off a page board while the round on screen holds one.
      // Stage-authored like every field here: anything but a real boolean is
      // dropped.
      if (typeof data.open !== 'boolean') return;
      section.classList.toggle('stage-modal', data.open);
      return;
    }
  });

  // mermaid: wired from renderMermaidBlocks below once mermaid has either rendered
  // (svg present) or given up (svg null, CDN unreachable/offline) -- pins render
  // either way, using the server's resolved/lost verdict, so an offline archive
  // review still shows which anchors are lost instead of showing nothing at all.
  // renderMermaidBlocks is itself already root-scoped (so a push only
  // ever (re-)renders the mermaid nodes IT inserted) and is invoked with the
  // pushed subtree in exactly the same places wireRoot is, so wireMermaidBlock
  // needs no additional root-scoping of its own here.

  // section is the OUTER-document '.mermaid-block' section a
  // domRef's steps are rooted at -- the same element buildHint's containerEl
  // argument means for every other page-scoped case. Optional (a caller with no
  // live section, or an anchor with no domRef, just skips straight to the
  // id-attribute scan below): position-finding degrades, resolved/lost styling
  // never does (see src/anchor.mjs's "design" comment).
  //
  // The live element a stored 'mermaid' anchor points at, or null -- factored out
  // of renderMermaidPins (below) so the LENS's own pin layer (renderLensPins)
  // answers the same question through the same
  // precedence instead of a second, drifting copy of it. Every lookup here is
  // scoped to the 'svg'/'section' it is handed and NEVER to 'document': the lens
  // clones the rendered SVG, and a clone carries duplicate element ids, so a
  // document-wide id lookup would be ambiguous between the two copies the moment
  // the lens is open (the spec's own named trap).
  function mermaidHostFor(anchor, svg, section) {
    if (!svg || !anchor) return null;
    // The domRef is resolved against the LIVE rendered SVG (something only the
    // client, not resolveComment's server-side verdict, can ever do -- see
    // src/anchor.mjs's "design" comment), and trusted only if the element it
    // lands on ALSO carries the stored node id in its own generated id: a cheap
    // cross-check against mermaid's internal SVG structure having shifted since
    // mint time, which would otherwise silently position the pin on the wrong
    // node.
    if (anchor.domRef && section) {
      var steps = pathToSteps(anchor.domRef);
      var viaSteps = steps.length ? resolveSteps(section, steps) : null;
      if (viaSteps && viaSteps.getAttribute && parseMermaidDomId(viaSteps.getAttribute('id')) === anchor.ref) {
        return viaSteps;
      }
    }
    // Iterate and compare via parseMermaidDomId rather than interpolating the
    // stored ref into a CSS attribute-selector string: a crafted ref could
    // otherwise break out of the selector.
    var candidates = svg.querySelectorAll(MERMAID_NODE_SELECTOR);
    for (var i = 0; i < candidates.length; i++) {
      if (parseMermaidDomId(candidates[i].getAttribute('id')) === anchor.ref) return candidates[i];
    }
    return null;
  }

  function renderMermaidPins(blockId, svg, layer, section) {
    layer.innerHTML = '';
    resetStackedOffset(layer);
    commentsWithPending().forEach(function (c) {
      if (c.blockId !== blockId || !c.anchor || c.anchor.kind !== 'mermaid') return;
      var host = mermaidHostFor(c.anchor, svg, section);
      var position = null;
      if (host && host.getBoundingClientRect && layer.getBoundingClientRect) {
        var wrapBox = layer.getBoundingClientRect();
        var hostBox = host.getBoundingClientRect();
        position = { left: hostBox.left - wrapBox.left + hostBox.width / 2, top: hostBox.top - wrapBox.top + hostBox.height / 2 };
      }
      placePin(layer, c, !!c.resolved, position);
    });
  }

  // "A mermaid node can be commented on
  // from inside the lens, and that comment is the SAME comment as one minted
  // inline -- same anchor". That is a property of there being exactly ONE minting
  // path, not of two paths happening to agree, so this is it: both the inline
  // gesture (wireMermaidBlock below) and the lens's own click handler
  // (wireLensStage, further down) call this and nothing else.
  //
  // 'section' and 'host' are always the INLINE ones. The lens hands in the
  // counterpart it mirrored out of its clone (mirrorMermaidNode), never a cloned
  // element: a domRef built against the lens canvas would name a step-path that
  // exists nowhere in the block's own server-re-rendered section, so
  // resolveMermaidAnchorAtRoot (src/anchor.mjs) would fall through to the
  // node-id half on every lens-minted comment and renderMermaidPins would
  // position it by the id scan alone -- a silent downgrade, invisible in any
  // check that only asks which ref won.
  //
  // Returns false when the node is not a comment target at all (it
  // already carries a SENT comment), so a caller can tell "did nothing" from
  // "opened a form" without re-deriving that.
  function mintMermaidComment(section, blockId, host, ref) {
    var anchor = { kind: 'mermaid', ref: ref };
    if (isSentAnchor(blockId, anchor)) return false;
    // The SAME generic domRef + hint every other element-level click mints
    // (buildSteps/buildHint, declared above) -- the node id stays the fallback
    // ref, not the model (src/anchor.mjs's "design" comment). A failure to build
    // steps (host somehow not reachable from section) still mints the anchor with
    // an empty domRef rather than aborting: the node id alone is enough to
    // comment.
    var steps = host ? buildSteps(section, host) : null;
    var domRef = (steps && steps.length) ? stepsToPath(steps) : '';
    var hint = host ? buildHint(section, host) : '';
    openCommentForm(blockId, 'mermaid', ref, hint, domRef, findPendingCommentForAnchor(pendingComments, blockId, anchor));
    return true;
  }

  function wireMermaidBlock(preEl, svg) {
    var section = preEl.closest('.mermaid-block');
    if (!section) return;
    var blockId = section.getAttribute('data-block-id');
    var layer = section.querySelector('.pin-layer');
    if (layer) renderMermaidPins(blockId, svg || null, layer, section);
    // Before the readonly/no-svg return below, deliberately: the lens is
    // view-only under body.readonly, not absent, so
    // its Pull-out has to be wired in an archive too. It removes ITSELF
    // when there is no rendered SVG to show.
    wireDiagramPullOut(section, blockId, svg || null);
    if (readonly || !svg) return; // nothing live to click without a rendered diagram
    // Stamp every node that already
    // carries a SENT comment so the comment-mode hover/cursor rules
    // (src/styles.mjs's .cb-anchor-sent) can de-affordance it -- computed once,
    // here, from board.comments. A node's sent status can only change via a
    // real Send, which always replaces this whole section (and re-wires it
    // fresh via renderMermaidBlocks) rather than mutating it in place, so this
    // never goes stale under an unchanged, already-wired section.
    // liveSentComments(), not board.comments raw -- same reasoning as
    // sentDomRefsForBlock's: a node id whose comment no longer resolves is
    // stale, and a redrawn diagram that reuses that id for a different node
    // must not inherit the de-affordance.
    var sentRefs = liveSentComments()
      .filter(function (c) { return c.blockId === blockId && c.anchor && c.anchor.kind === 'mermaid'; })
      .map(function (c) { return c.anchor.ref; });
    if (sentRefs.length) {
      qsa(MERMAID_NODE_SELECTOR, svg).forEach(function (node) {
        var nid = parseMermaidDomId(node.getAttribute('id'));
        if (nid && sentRefs.indexOf(nid) !== -1) node.classList.add('cb-anchor-sent');
      });
    }
    // A theme switch calls this again for the SAME preEl (a fresh
    // <svg> inside it, not a fresh <pre>), purely to refresh the pins above --
    // the click listener itself must attach exactly once per element, ever,
    // or repeated switches stack repeated handlers (mermaidWiredBlocks, above).
    if (isMermaidBlockWired(preEl)) return;
    markMermaidBlockWired(preEl);
    preEl.addEventListener('click', function (ev) {
      // One gesture, toggle-gated everywhere: a diagram node is no longer a standing
      // exception either -- with comment mode off this is a no-op, exactly like
      // the generic page listener and the html stage above.
      if (readonly || !commentMode) return;
      var target = ev.target;
      var host = target && target.closest ? target.closest(MERMAID_NODE_SELECTOR) : null;
      if (!host) return;
      var ref = parseMermaidDomId(host.getAttribute('id'));
      if (!ref) return;
      mintMermaidComment(section, blockId, host, ref);
    });
  }

  // --- the diagram lens -----------------------------
  //
  // "A mermaid block carries a Pull-out (ADR.md entry 120) that opens the
  // diagram in a full-viewport lens: drag pans, scroll zooms, with fit and 1:1
  // controls." "A mermaid node can be commented on from inside the
  // lens, and that comment is the same comment as one minted inline -- same
  // anchor, and its pin appears on the inline diagram after Send."
  //
  // Modelled on /explain's lens (~/.claude/skills/explain/template.html), as the
  // spec's Decision directs, and differing from it in the three places that
  // matter here:
  //
  //   1. It is opened by the explicit .pull-out ONLY, never by clicking the
  //      diagram. /explain has no other meaning for a diagram click; this page
  //      does (comment on this node), and the spec is explicit that "the click
  //      gesture on a diagram keeps its current meaning in both modes".
  //   2. It is COMMENTABLE, through mintMermaidComment above -- the same
  //      function the inline gesture calls, so "the same comment"
  //      is structural.
  //   3. The block's own comment <form> is MOVED in here while it is open rather
  //      than duplicated (lensAdopt below). A showModal()'d <dialog> makes the
  //      rest of the document inert, so a form left behind it could be opened
  //      and never typed into -- and a second form would be a second submit
  //      handler, i.e. exactly the "second parallel kind of comment" this
  //      exists to avoid.
  //
  // THE CLONED-ID TRAP, which the spec names rather than leaving to be
  // discovered: /explain's lensOpen clones the SVG, and a clone carries
  // duplicate element ids -- with the lens open, every mermaid node id exists
  // TWICE in this document. So nothing in here ever resolves an id against
  // 'document'. Node identity crosses between the two copies structurally
  // instead, through mirrorMermaidNode below (index path out of one root,
  // resolved into the other, then cross-checked on the id), and the two id
  // lookups that do happen -- ev.target.closest(MERMAID_NODE_SELECTOR) and
  // mermaidHostFor's scan -- are each scoped to a root that is unambiguously one
  // copy or the other. This is the same class of bug as QUIRKS.md's "Real
  // mermaid node ids are prefixed", which killed the whole diagram gesture once
  // while a 380-line dedicated check stayed green.

  // The view math is pure and lives in src/lens.mjs, spliced in verbatim by
  // .toString() (same discipline as computeBoardPatch/composeHint/roundNumberLabel):
  // "the point under the cursor stays under the cursor" and "fit centres the
  // whole diagram" are arithmetic invariants a check can hold this to, and are
  // otherwise the kind of thing verified by eye and wrong by a half-pixel
  // forever. Anything they need is declared inside their own bodies -- the
  // embedded copies are function sources, so a module-level helper would not
  // exist here.
  var lensZoomAt = function lensZoomAt(view, px, py, factor, min, max) {
  var s = Math.min(max, Math.max(min, view.s * factor));
  var k = s / view.s;
  return { x: px - k * (px - view.x), y: py - k * (py - view.y), s: s };
};
  var lensFit = function lensFit(sw, sh, w, h, min, max) {
  var lo = min == null ? 0 : min;
  var hi = Math.min(max == null ? 1 : max, 1);
  var s = Math.min(Math.max(Math.min(sw / w, sh / h), lo), hi);
  return { x: (sw - w * s) / 2, y: (sh - h * s) / 2, s: s };
};
  var lensOneToOne = function lensOneToOne(sw, sh, w, h) {
  return { x: (sw - w) / 2, y: (sh - h) / 2, s: 1 };
};

  var LENS_MIN_SCALE = 0.1;
  var LENS_MAX_SCALE = 8;

  // { x, y, s } -- what 'translate(x, y) scale(s)' on .lens-canvas means, with
  // that element's transform-origin pinned to its own top-left (src/styles.mjs).
  var lensView = { x: 0, y: 0, s: 1 };
  // Built lazily on the first open and reused for every diagram afterwards:
  // one <dialog>, whose listeners are registered exactly once. A per-block lens
  // would re-register pan/zoom handlers on every open, which is the same
  // stacked-listener failure every wiring loop in this file is scoped to avoid.
  var lens = null;
  // Set while a drag is actually moving the canvas, read by the lens's click
  // handler: a pan that ends over a node still fires a click, and "I dragged the
  // diagram" must never queue a comment. Reset on the next pointerdown.
  var lensDragMoved = false;

  /** The counterpart of 'node' in the other copy of the same diagram: its index
   * path out of 'fromRoot', resolved into 'toRoot'. cloneNode(true) preserves
   * element order exactly, so the path is the same in both -- and the result is
   * accepted only if it carries the SAME generated id, which is the cross-check
   * that turns "the two trees disagree" (the inline SVG re-rendered while the
   * lens was open, say) into null rather than into a comment silently anchored
   * on the wrong node. Structural, deliberately: an id lookup is exactly what is
   * ambiguous here. */
  function mirrorMermaidNode(fromRoot, toRoot, node) {
    if (!fromRoot || !toRoot || !node || !node.getAttribute) return null;
    var steps = buildSteps(fromRoot, node);
    var twin = steps ? resolveSteps(toRoot, steps) : null;
    if (!twin || !twin.getAttribute) return null;
    return twin.getAttribute('id') === node.getAttribute('id') ? twin : null;
  }

  function lensButton(action, label) {
    var b = document.createElement('button');
    b.type = 'button';
    b.className = 'lens-btn';
    b.setAttribute('data-lens', action);
    b.textContent = label;
    return b;
  }

  function buildLens() {
    if (lens) return lens;
    var dlg = document.createElement('dialog');
    dlg.className = 'diagram-lens';
    dlg.setAttribute('aria-label', 'Diagram lens');

    var bar = document.createElement('div');
    bar.className = 'lens-bar';
    var title = document.createElement('span');
    title.className = 'lens-title';
    title.textContent = 'Diagram lens';
    var hint = document.createElement('span');
    hint.className = 'lens-hint';
    var pct = document.createElement('span');
    pct.className = 'lens-pct';
    pct.textContent = '100%';
    bar.appendChild(title);
    bar.appendChild(hint);
    bar.appendChild(pct);
    bar.appendChild(lensButton('fit', 'fit'));
    bar.appendChild(lensButton('one', '1:1'));
    bar.appendChild(lensButton('download', 'download'));
    bar.appendChild(lensButton('close', 'close'));

    var formHost = document.createElement('div');
    formHost.className = 'lens-form-host';

    var stage = document.createElement('div');
    stage.className = 'lens-stage';
    var canvas = document.createElement('div');
    canvas.className = 'lens-canvas';
    // "Pins in the lens live inside the zoom
    // transform, counter-scaled": the pin layer is a child of the CANVAS, not of
    // the stage, so panning and zooming move every pin for free -- no pointer-move
    // recomputation, which is the scroll-tracking cost just avoided on
    // code blocks. Each pin then gets scale(1/s) of its own (lensScalePins) so it
    // stays 20px on screen instead of being buried under itself at high zoom.
    var layer = document.createElement('div');
    layer.className = 'pin-layer';
    canvas.appendChild(layer);
    stage.appendChild(canvas);

    dlg.appendChild(bar);
    dlg.appendChild(formHost);
    dlg.appendChild(stage);
    document.body.appendChild(dlg);

    lens = { dlg: dlg, bar: bar, hint: hint, pct: pct, formHost: formHost, stage: stage,
      canvas: canvas, layer: layer, slots: [], open: false,
      blockId: null, section: null, svg: null, clone: null, size: { w: 1, h: 1 } };
    wireLensChrome();
    wireLensStage();
    return lens;
  }

  function lensStageRect() {
    return (lens && lens.stage.getBoundingClientRect)
      ? lens.stage.getBoundingClientRect()
      : { left: 0, top: 0, width: 0, height: 0 };
  }

  /** Push lensView at the DOM: one transform on the canvas, the readout, and the
   * per-pin counter-scale. Never re-derives a pin POSITION -- those are canvas-
   * local and a pan/zoom does not change them, which is the whole point of the
   * pins living inside the transform. */
  function lensApply() {
    if (!lens) return;
    lens.canvas.style.transform = 'translate(' + lensView.x + 'px, ' + lensView.y + 'px) scale(' + lensView.s + ')';
    lens.pct.textContent = Math.round(lensView.s * 100) + '%';
    lensScalePins();
  }

  function lensScalePins() {
    if (!lens) return;
    var k = 1 / (lensView.s || 1);
    qsa('.anchor-pin', lens.layer).forEach(function (pin) {
      // translate(-50%, -50%) FIRST, then scale: the composite still lands the
      // pin's own centre exactly on (left, top) whatever k is, so a pin does not
      // creep off its node as the zoom changes.
      pin.style.transform = 'translate(-50%, -50%) scale(' + k + ')';
    });
  }

  function lensDoFit() {
    if (!lens) return;
    var r = lensStageRect();
    // Clamped into the same band the wheel is clamped into (see lensFit's own
    // comment, src/lens.mjs): a diagram tall enough to fit BELOW the floor
    // otherwise makes the first wheel-out zoom in.
    lensView = lensFit(r.width, r.height, lens.size.w, lens.size.h, LENS_MIN_SCALE, LENS_MAX_SCALE);
    lensApply();
  }

  function lensDoOneToOne() {
    if (!lens) return;
    var r = lensStageRect();
    lensView = lensOneToOne(r.width, r.height, lens.size.w, lens.size.h);
    lensApply();
  }

  /** Positioning half: the same comments the inline diagram pins,
   * pinned again on the clone. The HOST lookup runs against the INLINE svg
   * (mermaidHostFor, so the domRef-first precedence is the one already checked)
   * and is then mirrored into the clone -- rather than scanning the clone by id,
   * which is precisely the ambiguous lookup this whole section avoids.
   * Positions are canvas-local, so they are divided back out of the live scale;
   * placePin's resolved/lost/pending styling is untouched and still comes from
   * the server's verdict, exactly as inline. */
  function renderLensPins() {
    if (!lens || !lens.open) return;
    lens.layer.innerHTML = '';
    resetStackedOffset(lens.layer);
    var s = lensView.s || 1;
    var canvasBox = lens.canvas.getBoundingClientRect ? lens.canvas.getBoundingClientRect() : null;
    commentsWithPending().forEach(function (c) {
      if (c.blockId !== lens.blockId || !c.anchor || c.anchor.kind !== 'mermaid') return;
      var inlineHost = mermaidHostFor(c.anchor, lens.svg, lens.section);
      var host = inlineHost ? mirrorMermaidNode(lens.svg, lens.clone, inlineHost) : null;
      var position = null;
      if (host && host.getBoundingClientRect && canvasBox) {
        var b = host.getBoundingClientRect();
        position = {
          left: (b.left - canvasBox.left) / s + (b.width / s) / 2,
          top: (b.top - canvasBox.top) / s + (b.height / s) / 2,
        };
      }
      placePin(lens.layer, c, !!c.resolved, position);
    });
    lensScalePins();
  }

  function lensUpdateHint() {
    if (!lens || !lens.hint) return;
    lens.hint.textContent = (commentMode && !readonly)
      ? 'drag pans · scroll zooms · click a node to comment on it'
      : 'drag pans · scroll zooms';
  }

  /** Move 'el' into the lens, leaving a placeholder where it was so it can be put
   * back exactly where it came from. Used for the block's own comment form and
   * its "commenting on:" label -- see this section's design comment for why they
   * are moved rather than copied. Listeners survive a move, which is the whole
   * reason this works: the form that submits from inside the lens is the same
   * element, with the same submit handler, as the one that submits inline. */
  function lensAdopt(el) {
    if (!lens || !el) return;
    var slot = document.createElement('span');
    slot.className = 'lens-slot';
    el.replaceWith(slot);
    lens.slots.push({ slot: slot, el: el });
    lens.formHost.appendChild(el);
  }

  function lensReturnAdopted() {
    if (!lens) return;
    lens.slots.forEach(function (s) {
      // Detach from the lens explicitly before re-inserting: a real DOM insert
      // would move the node for us, but this file's DOM stand-in appends without
      // unlinking, and a form present in two childNodes lists at once is a bug
      // that would only ever show up in a check.
      if (s.el.replaceWith) s.el.replaceWith();
      s.slot.replaceWith(s.el);
    });
    lens.slots = [];
  }

  function lensOpen(section, blockId, svg) {
    if (!svg || !svg.cloneNode) return;
    var l = buildLens();
    // Already open: refuse rather than re-enter. A modal <dialog> makes the rest
    // of the document inert, so no second Pull-out is reachable while one
    // is open -- and showModal() on an already-open dialog throws, while the
    // close it would need first fires its 'close' event on a LATER task, so
    // "close then reopen" here would tear the new lens down a tick after
    // building it.
    if (l.open) return;
    // Natural size: the viewBox if mermaid emitted one (its own coordinate
    // space, independent of however wide the block happens to be right now),
    // falling back to the rendered box.
    var vb = svg.viewBox && svg.viewBox.baseVal;
    var box = svg.getBoundingClientRect ? svg.getBoundingClientRect() : null;
    var w = (vb && vb.width) || (box && box.width) || 800;
    var h = (vb && vb.height) || (box && box.height) || 600;
    var clone = svg.cloneNode(true);
    clone.setAttribute('width', w);
    clone.setAttribute('height', h);
    if (clone.style) clone.style.maxWidth = 'none';

    l.canvas.innerHTML = '';
    l.canvas.appendChild(clone);
    l.canvas.appendChild(l.layer);
    l.canvas.style.width = w + 'px';
    l.canvas.style.height = h + 'px';

    l.blockId = blockId;
    l.section = section;
    l.svg = svg;
    l.clone = clone;
    l.size = { w: w, h: h };
    l.open = true;
    // Under readonly there is no comment gesture to host a form for, and every
    // input on the page is hard-disabled anyway -- so nothing is moved, and the
    // archive's lens is exactly what the spec asks for: pan and zoom, nothing else.
    if (!readonly) {
      lensAdopt(document.querySelector('div#comment-target-' + blockId));
      lensAdopt(document.querySelector('form#comment-form-' + blockId));
    }
    if (l.dlg.showModal) l.dlg.showModal();
    else l.dlg.setAttribute('open', ''); // no <dialog> support (this repo's DOM stand-in)
    lensUpdateHint();
    lensDoFit();
    renderLensPins();
  }

  /** A theme change re-renders every inline diagram (runMermaidRedrawPass,
   * further down), and mermaid does that by REPLACING each 'pre.mermaid''s svg
   * with a brand-new element drawn in the new palette. The lens holds a
   * cloneNode(true) of the OLD one, so without this an already-open lens goes on
   * showing a dark diagram inside light chrome (or the reverse) until it is
   * closed and reopened.
   *
   * Reachable WITHOUT the theme control: a modal dialog makes the rest of the
   * document inert, so the control itself cannot be clicked while the lens is
   * open -- but src/theme.mjs dispatches the same event on a live OS
   * light/dark switch while System is in force (its own matchMedia listener),
   * which is exactly the reader who leaves a diagram open at sunset.
   *
   * Re-clones from the fresh svg and keeps the reviewer's current pan and zoom:
   * the source text is identical across a redraw, so the layout is identical
   * too and only the colours moved -- resetting the view here would throw away
   * a position the reviewer had panned to for a change they did not ask for.
   * The pins have to be redrawn regardless, since renderLensPins measures them
   * off the clone that was just replaced. wireDiagramPullOut already re-reads
   * the live svg on click, so a lens opened AFTER a redraw was never affected;
   * this is only ever about one already open. */
  function lensRetheme() {
    if (!lens || !lens.open || !lens.section) return;
    var fresh = lens.section.querySelector('pre.mermaid svg');
    if (!fresh || fresh === lens.svg || !fresh.cloneNode) return;
    var vb = fresh.viewBox && fresh.viewBox.baseVal;
    var box = fresh.getBoundingClientRect ? fresh.getBoundingClientRect() : null;
    var w = (vb && vb.width) || (box && box.width) || lens.size.w;
    var h = (vb && vb.height) || (box && box.height) || lens.size.h;
    var clone = fresh.cloneNode(true);
    clone.setAttribute('width', w);
    clone.setAttribute('height', h);
    if (clone.style) clone.style.maxWidth = 'none';
    lens.canvas.innerHTML = '';
    lens.canvas.appendChild(clone);
    lens.canvas.appendChild(lens.layer);
    lens.canvas.style.width = w + 'px';
    lens.canvas.style.height = h + 'px';
    lens.svg = fresh;
    lens.clone = clone;
    lens.size = { w: w, h: h };
    lensApply();
    renderLensPins();
  }

  /** Undo everything lensOpen did. Reached both ways a modal dialog can close --
   * the close button (lensClose -> dlg.close() -> the 'close' event) and Esc,
   * which the browser handles itself and which would otherwise strand the
   * block's comment form inside a hidden dialog. */
  function lensTeardown() {
    if (!lens || !lens.open) return;
    lens.open = false;
    lensReturnAdopted();
    lens.dlg.removeAttribute('open');
    lens.canvas.innerHTML = '';
    lens.canvas.appendChild(lens.layer);
    lens.layer.innerHTML = '';
    lens.blockId = null;
    lens.section = null;
    lens.svg = null;
    lens.clone = null;
  }

  function lensClose() {
    if (!lens || !lens.open) return;
    // close() first, teardown second, and never the other way round: removing the
    // 'open' attribute by hand hides a modal dialog without taking it out of the
    // top layer, leaving the whole page inert behind an invisible sheet. The
    // 'close' event this fires lands on a later task and finds lensTeardown
    // already done (it is idempotent), which is also what makes the Esc path --
    // where the browser closes the dialog and only then tells us -- work.
    if (lens.dlg.close) lens.dlg.close();
    lensTeardown();
  }

  function wireLensChrome() {
    var l = lens;
    l.dlg.addEventListener('close', function () { lensTeardown(); });
    qsa('.lens-btn', l.bar).forEach(function (b) {
      b.addEventListener('click', function () {
        var act = b.getAttribute('data-lens');
        if (act === 'close') { lensClose(); return; }
        if (act === 'download') {
          lensDownload(b, l.section, l.svg && l.svg.closest && l.svg.closest('pre.mermaid'), 'diagram', l.blockId);
          return;
        }
        if (act === 'one') lensDoOneToOne();
        else lensDoFit();
      });
    });
  }

  function wireLensStage() {
    var l = lens;
    var stage = l.stage;

    stage.addEventListener('wheel', function (ev) {
      if (!lens.open) return;
      // Non-passive on purpose: without preventDefault the page behind the
      // dialog scrolls instead of the diagram zooming.
      if (ev.preventDefault) ev.preventDefault();
      // A trackpad pinch arrives as a wheel event with ctrlKey set, an order of
      // magnitude coarser per notch than an ordinary scroll.
      zoomAtClient(ev.clientX, ev.clientY, Math.pow(2, -ev.deltaY * (ev.ctrlKey ? 0.01 : 0.0022)));
      lensApply();
    }, { passive: false });

    var lastPressTouch = false;
    stage.addEventListener('dblclick', function (ev) {
      // A touch double-tap is zoomed on its second pointerup, below; the
      // dblclick a browser may add after it would zoom a second time.
      if (!lens.open || lastPressTouch) return;
      zoomAtClient(ev.clientX, ev.clientY, 2);
      lensApply();
    });

    // Pointer capture is taken only once a press has become a PAN, never on the
    // press itself -- the whole difference between this lens being commentable
    // and not. With capture active the browser retargets everything that follows
    // (pointerup, mouseup and the resulting CLICK) at the capture element, so the
    // click handler below sees '.lens-stage' as its target instead of the diagram
    // node the pointer was over, 'closest(MERMAID_NODE_SELECTOR)' finds nothing,
    // and clicking a node in the lens silently does nothing. A DOM stand-in
    // cannot see that (there is no pointer capture there), which is this repo's
    // recorded failure pattern -- QUIRKS.md "Real mermaid node ids are prefixed",
    // the same gesture, dead in every browser under a green suite.
    //
    // TWO points are tracked per press, and the difference is the whole of
    // whether the 3px threshold below means anything:
    //
    //   ox/oy  the PRESS ORIGIN. Never reassigned for the life of the press.
    //          The threshold is measured from here, so it asks the only question
    //          worth asking -- 'has the pointer travelled more than 3px since the
    //          button went down'.
    //   x/y    the LAST MOVE. Reassigned every event, because each frame's pan is
    //          the delta since the previous frame.
    //
    // Measured from the last move instead, a 120px pan dispatched as 60 moves of
    // 2px -- an ordinary slow trackpad drag -- never crosses the threshold at
    // all: lensDragMoved stays false, the capture is never taken, and releasing
    // over a node opens the comment form on whatever the pan merely dragged PAST.
    // Invisible to a structural check, so test/check-mermaid-anchor.mjs
    // dispatches exactly that sequence.
    var drag = null;
    var touches = {};
    var pinch = null;
    var lastTap = null;
    function touchPoints() {
      return Object.keys(touches).map(function (k) { return touches[k]; });
    }
    function pinchOf(pts) {
      return { x: (pts[0].x + pts[1].x) / 2, y: (pts[0].y + pts[1].y) / 2,
        d: Math.max(1, Math.hypot(pts[0].x - pts[1].x, pts[0].y - pts[1].y)) };
    }
    function startDrag(id, x, y) {
      drag = { ox: x, oy: y, x: x, y: y, id: id, captured: false };
    }
    function zoomAtClient(x, y, factor) {
      var r = lensStageRect();
      lensView = lensZoomAt(lensView, x - r.left, y - r.top, factor, LENS_MIN_SCALE, LENS_MAX_SCALE);
    }
    stage.addEventListener('pointerdown', function (ev) {
      if (!lens.open || ev.button) return;
      lastPressTouch = ev.pointerType === 'touch';
      if (lastPressTouch && ev.isPrimary) { touches = {}; pinch = null; }
      if (lastPressTouch) touches[ev.pointerId] = { id: ev.pointerId, x: ev.clientX, y: ev.clientY };
      var pts = touchPoints();
      if (lastPressTouch && pts.length >= 2) {
        pinch = pinchOf(pts);
        drag = null;
        lastTap = null;
        lensDragMoved = true;
        stage.classList.add('lens-dragging');
        return;
      }
      startDrag(ev.pointerId, ev.clientX, ev.clientY);
      lensDragMoved = false;
    });
    stage.addEventListener('pointermove', function (ev) {
      if (touches[ev.pointerId]) {
        touches[ev.pointerId].x = ev.clientX;
        touches[ev.pointerId].y = ev.clientY;
      }
      if (pinch) {
        var next = pinchOf(touchPoints());
        zoomAtClient(pinch.x, pinch.y, next.d / pinch.d);
        lensView = { x: lensView.x + next.x - pinch.x, y: lensView.y + next.y - pinch.y, s: lensView.s };
        pinch = next;
        lensApply();
        return;
      }
      if (!drag || ev.pointerId !== drag.id) return;
      // A few pixels of jitter between press and release is a click, not a pan:
      // only past that does this become a drag at all -- suppressing the comment
      // gesture below, taking the pointer capture, and showing the grabbing
      // cursor. Measured from the press origin, never from the last move.
      if (!lensDragMoved && (Math.abs(ev.clientX - drag.ox) > 3 || Math.abs(ev.clientY - drag.oy) > 3)) {
        lensDragMoved = true;
        stage.classList.add('lens-dragging');
        if (!drag.captured && stage.setPointerCapture && drag.id != null) {
          try { stage.setPointerCapture(drag.id); } catch (err) { /* no capture available: the pan still works, it just ends at the stage edge */ }
          drag.captured = true;
        }
      }
      lensView = { x: lensView.x + (ev.clientX - drag.x), y: lensView.y + (ev.clientY - drag.y), s: lensView.s };
      drag.x = ev.clientX;
      drag.y = ev.clientY;
      lensApply();
    });
    ['pointerup', 'pointercancel'].forEach(function (type) {
      stage.addEventListener(type, function (ev) {
        var wasTouch = !!touches[ev.pointerId];
        delete touches[ev.pointerId];
        var rest = touchPoints();
        if (pinch) {
          if (rest.length >= 2) { pinch = pinchOf(rest); return; }
          pinch = null;
          if (rest.length === 1) { startDrag(rest[0].id, rest[0].x, rest[0].y); return; }
        }
        if (wasTouch && type === 'pointerup' && !lensDragMoved && lens.open) {
          var now = Date.now();
          if (lastTap && now - lastTap.t < 400 && Math.abs(ev.clientX - lastTap.x) < 24 && Math.abs(ev.clientY - lastTap.y) < 24) {
            zoomAtClient(ev.clientX, ev.clientY, 2);
            lensApply();
            lastTap = null;
          } else {
            lastTap = { t: now, x: ev.clientX, y: ev.clientY };
          }
        }
        drag = null;
        stage.classList.remove('lens-dragging');
      });
    });

    // The comment gesture, gated exactly like every other one --
    // 'readonly || !commentMode', the same guard wireMermaidBlock's own listener
    // and the generic page listener carry.
    stage.addEventListener('click', function (ev) {
      if (!lens.open || readonly || !commentMode) return;
      if (lensDragMoved) return; // that was a pan that happened to end on a node
      var host = ev.target && ev.target.closest ? ev.target.closest(MERMAID_NODE_SELECTOR) : null;
      if (!host || !lens.clone || !lens.section) return;
      var ref = parseMermaidDomId(host.getAttribute('id'));
      if (!ref) return;
      // 'host' is a CLONED node. Everything downstream needs the inline one, and
      // it is found structurally rather than by id -- see this section's design
      // comment on the cloned-id trap.
      var inlineHost = mirrorMermaidNode(lens.clone, lens.svg, host);
      mintMermaidComment(lens.section, lens.blockId, inlineHost, ref);
    });
  }

  /** A diagram's Pull-out (ADR.md entry 120). The button is server-rendered
   * (src/render.mjs's pullOut) in the frame's corner so it exists in a
   * standalone archive's own bytes; this only binds it, and removes it outright
   * when mermaid left no SVG behind (engine missing, invalid chart) rather than
   * leaving a control that opens an empty lens. */
  function wireDiagramPullOut(section, blockId, svg) {
    var btn = section.querySelector('.pull-out');
    if (!btn) return;
    if (!svg) { btn.replaceWith(); return; }
    if (btn.__cbPullOutWired) return;
    btn.__cbPullOutWired = true;
    btn.addEventListener('click', function (ev) {
      if (ev && ev.preventDefault) ev.preventDefault();
      // Re-read the live SVG rather than trusting the one captured at wire time:
      // a re-render (a theme change, an amended block) replaces it.
      var live = section.querySelector('pre.mermaid svg') || svg;
      lensOpen(section, blockId, live);
    });
  }

  // --- the html-stage lens --------------------
  //
  // "Every html stage carries a Pull-out that opens the stage in the
  // lens" (ADR.md entry 120), and "inside the lens the stage receives real pointer input: a mock
  // with its own scrollable content can be scrolled there".
  //
  // It BORROWS THE DIAGRAM LENS'S CHROME, NOT ITS VIEW MATHS (the spec's Out of
  // Scope says so in as many words): same full-viewport <dialog>, same
  // '.lens-bar' / '.lens-title' / '.lens-btn' vocabulary, built once and reused.
  // But its contents are a LIVE BROWSING CONTEXT, not a cloned SVG on a pannable
  // canvas -- an iframe scrolls, zooms and lays itself out on its own, so
  // lensZoomAt/lensFit/lensOneToOne and the whole clone-and-transform path above
  // have nothing to do here. A second <dialog> rather than a mode flag on the
  // first: they share no state, only styling, and folding two unrelated stages
  // into one element is how the diagram lens's pan/zoom listeners would end up
  // firing over an iframe.
  //
  // THE FRAME IS A SECOND MOUNT OF THE SAME SRCDOC, AND DELIBERATELY NOT A
  // '.html-stage'. findStageFrame (above) identifies a message's sender by
  // walking qsa('.html-stage', document) and comparing event.source to each
  // frame's contentWindow, and that walk carries an ASSUMPTION rather than just a
  // lookup: every mounted '.html-stage' is exactly one block's inline stage, so
  // the frame it finds names the block ('.html-block' ancestor), the pin layer to
  // draw into and the sentRefs to send. A second frame wearing that class for the
  // same block makes the claim false -- 'ready' would re-run handleStageReady for
  // an already-wired block, and the two frames' 'positions' replies would race
  // for one pin layer (which keeps only the latest requestId, so the loser's pins
  // vanish). So the lens frame carries '.stage-lens-frame' and never
  // '.html-stage': findStageFrame returns null for it and its messages are
  // dropped at the identity check, before any shape validation -- a strictly
  // SMALLER surface than the inline stage has, which is the direction to fail in
  // for a frame whose whole content is agent-authored. What it costs is
  // element-level commenting inside the lens copy: its 'ready' is never answered,
  // and the one message it is ever sent carries the theme with comment mode off
  // (tellStageLensTheme, below). The inline stage is unchanged, and for a variant
  // option the spec had already given that up to the inertness rule.
  //
  // A COPY, NOT THE INLINE FRAME MOVED IN (which is what lensAdopt does for the
  // block's comment form). Re-parenting an <iframe> destroys and recreates its
  // browsing context, so "move it in, move it back" is two reloads of the mock --
  // and while it sat in the dialog it would be outside its own '.html-block', so
  // findStageFrame would match it while the closest('.html-block') lookup right
  // after returned null: every message from the block's own stage silently
  // dropped for as long as the lens was open.
  //
  // POINTER-EVENTS, i.e. why this costs nothing at the trust boundary.
  // '.choice-variant .html-stage { pointer-events: none; }' (src/styles.mjs) is a
  // security rule, not a style choice (the spec's Decisions pin it verbatim).
  // Nothing here relaxes it: the lens frame is neither inside a '.choice-variant'
  // card nor a '.html-stage', so the rule simply does not address it. "The lens is
  // where a stage becomes live" (ADR 22) is implemented by mounting a second copy
  // somewhere the rule was never about, never by weakening the rule.
  //
  // THE SANDBOX IS COPIED, NEVER RE-SPELLED. The attribute is read off the inline
  // frame and set on the copy before it is attached, so the two are sandboxed
  // identically by construction and there is no moment in which agent script
  // could run under a weaker one. A lens frame that gained 'allow-same-origin'
  // would re-open that chain wholesale (test/check-stage-isolation.mjs's header),
  // so a frame with no sandbox attribute at all is refused outright rather than
  // mounted: fail closed, because the failure this guards is total.
  //
  // THE PICK CONTROL lives in the bar, in the '.lens-actions' slot between the
  // title and close. See stageLensPick below for why that address is the security
  // property and not a layout preference.
  var stageLens = null;

  function buildStageLens() {
    if (stageLens) return stageLens;
    var dlg = document.createElement('dialog');
    dlg.className = 'stage-lens';
    dlg.setAttribute('aria-label', 'Stage lens');

    var bar = document.createElement('div');
    bar.className = 'lens-bar';
    var title = document.createElement('span');
    title.className = 'lens-title';
    title.textContent = 'Stage lens';
    // The pick control's slot, filled per open (stageLensPick) rather than
    // built once: which control belongs here is a fact about the stage being
    // opened, not about the lens, and "a lens opened from a
    // standalone stage carries no such control" is exactly the case where it
    // has to be empty. Emptied on teardown too, so a stale control can never
    // outlive the option it named.
    var actions = document.createElement('span');
    actions.className = 'lens-actions';
    bar.appendChild(title);
    bar.appendChild(actions);
    bar.appendChild(lensButton('download', 'download'));
    // The dialog opens with its focus on close, as it did while close was the
    // bar's first control: Enter straight after a Pull-out still closes it.
    var close = lensButton('close', 'close');
    close.setAttribute('autofocus', '');
    bar.appendChild(close);

    var body = document.createElement('div');
    body.className = 'stage-lens-body';

    dlg.appendChild(bar);
    dlg.appendChild(body);
    document.body.appendChild(dlg);

    stageLens = { dlg: dlg, bar: bar, actions: actions, body: body, frame: null,
      blockId: null, section: null, card: null, opener: null, open: false };
    wireStageLensChrome();
    return stageLens;
  }

  /** Tell the lens's copy of a stage the board's theme, and nothing else.
   *
   * The copy is not a wired stage (this section's design comment): its 'ready'
   * is never answered and broadcastStageMode never reaches it. Left untold it
   * carries no 'data-theme' at all, so a mock that keys its palette on that
   * attribute falls back to its own 'prefers-color-scheme' query, and that reads
   * light inside every stage frame (src/styles.mjs declares both frames
   * 'color-scheme: light'). On a dark board such a mock drew dark in its block
   * and light in the lens.
   *
   * It rides the 'mode' message a wired stage already hears, with comment mode
   * off and no sent refs whatever the board's own state is: the lens is
   * view-only, and the copy's agent reports no gesture while it believes comment
   * mode is off. Parent to frame only. Nothing here makes the copy a sender this
   * page listens to: findStageFrame still returns null for it.
   *
   * Called when the copy's document has loaded (stageLensOpen) and on every
   * theme change while the lens is open. */
  function tellStageLensTheme() {
    var l = stageLens;
    if (!l || !l.open || !l.frame) return;
    postToStage(l.frame, { type: 'mode', commentMode: false, sentRefs: [], theme: activeTheme() });
  }

  var STAGE_LOADING_NOTE = 'This stage is still loading. Open it full size once it shows.';
  var STAGE_UNLOADED_NOTE = 'This stage did not load. Press again to retry, or reload the page.';

  /** A Pull-out pressed on a held frame (fillHeldStages) has no stage to copy yet:
   * the frame waits for a fill, or one failed. The press starts a fill, or joins the
   * one out, and the control and a note beside it say why nothing opened. A fill
   * that lands the stage takes the note away and gives the control back what it
   * said (fillHeldStages); one that settles with the frame still held has both
   * say the stage did not load. */
  function pullOutHeldStage(frame) {
    var settled = fillHeldStages();
    sayOnHeldStage(frame, STAGE_LOADING_NOTE);
    settled.then(function () {
      if (frame.hasAttribute('data-held')) sayOnHeldStage(frame, STAGE_UNLOADED_NOTE, true);
    });
  }

  /** What the Pull-out in a held frame's corner says: 'note' as the control's
   * label and in a note beside it, on screen, or with no note what the control
   * said before either. Both are found from the frame each time, never kept from
   * the press: a push that keeps the frame puts its own control in the corner
   * (wireStagePullOut). The note sits in the board's document beside the
   * control, over the frame's corner and never inside it, and a screen reader
   * skips it, since the control's own label already says the same words.
   * 'failed' marks the note for a fill that did not load the stage, which ends
   * the wait the note's spinner stands for. */
  function sayOnHeldStage(frame, note, failed) {
    var wrap = frame.closest && frame.closest('.stage-wrap');
    if (!wrap) return;
    var control = wrap.querySelector('.pull-out');
    var shown = wrap.querySelector('.pull-out-note');
    var was = control && control.__cbPullOutLabel;
    if (control && !was && note) was = control.__cbPullOutLabel = { title: control.getAttribute('title'), label: control.getAttribute('aria-label') };
    function put(name, value) {
      if (value == null) control.removeAttribute(name); else control.setAttribute(name, value);
    }
    if (was) {
      put('title', note || was.title);
      put('aria-label', note || was.label);
    }
    if (!note) { if (shown) shown.replaceWith(); return; }
    if (!shown) {
      shown = document.createElement('span');
      shown.className = 'pull-out-note';
      shown.setAttribute('aria-hidden', 'true');
      wrap.appendChild(shown);
    }
    shown.classList.toggle('pull-out-note-failed', !!failed);
    shown.textContent = note;
  }

  /** What the note beside a held frame's Pull-out says (sayOnHeldStage), as
   * '{ text, failed }', or null when no note shows. */
  function heldStageNote(frame) {
    var wrap = frame.closest && frame.closest('.stage-wrap');
    var shown = wrap && wrap.querySelector('.pull-out-note');
    return shown ? { text: shown.textContent, failed: shown.classList.contains('pull-out-note-failed') } : null;
  }

  /** Mount 'section''s stage in the lens. 'opener' is the control that asked for
   * it, kept so this can hand focus back to it -- passed in rather than
   * read off document.activeElement, since whether a click focuses a button at
   * all is browser-dependent (Safari does not) and the answer must not be. */
  function stageLensOpen(section, blockId, opener) {
    var inline = section.querySelector('iframe.html-stage');
    if (!inline || !inline.getAttribute) return;
    if (inline.hasAttribute('data-held')) { pullOutHeldStage(inline); return; }
    var srcdoc = inline.getAttribute('srcdoc');
    var sandbox = inline.getAttribute('sandbox');
    // Fail closed on both: with no srcdoc there is nothing to show, and with no
    // sandbox attribute the copy would be a same-origin frame running
    // agent-authored script -- see this section's design comment.
    if (srcdoc == null || !sandbox) return;
    var l = buildStageLens();
    if (l.open) return; // already open: refuse rather than re-enter (lensOpen's own reasoning)
    var frame = document.createElement('iframe');
    frame.className = 'stage-lens-frame';
    // Named for a screen reader the same way the inline stage is named by its
    // block kicker; an unlabelled frame is announced as "frame" and nothing else.
    frame.setAttribute('title', 'Expanded stage');
    frame.setAttribute('sandbox', sandbox);
    frame.setAttribute('srcdoc', srcdoc);
    // The copy is told the theme once its document has loaded: the stage agent
    // is an inline script, so it has run and is listening by the time 'load'
    // fires, where a post made any earlier lands in the empty document the
    // frame starts with. On every load, not the first only: a mock that reloads
    // itself starts again from a document nobody has told. A frame from an
    // earlier open whose load lands late is no longer the lens's and is told
    // nothing.
    frame.addEventListener('load', function () {
      if (l.frame === frame) tellStageLensTheme();
    });
    l.body.innerHTML = '';
    l.body.appendChild(frame);
    l.frame = frame;
    l.blockId = blockId;
    l.section = section;
    l.opener = opener || null;
    l.open = true;
    stageLensPick(section);
    if (l.dlg.showModal) l.dlg.showModal();
    else l.dlg.setAttribute('open', ''); // no <dialog> support (this repo's DOM stand-in)
  }

  /** The control that picks the option this lens was opened from. Built per open
   * and dropped on teardown -- never once, at build time -- because WHICH option
   * it names is a fact about this open, and "a lens opened from a standalone
   * stage carries no such control" is the case where the answer is "none at all".
   *
   * WHY THE BAR IS THE SECURITY PROPERTY, not a layout preference (the terms ADR
   * 22 was accepted on): the control is an ordinary <button> in the PARENT
   * document, a flex sibling of the '.stage-lens-body' that holds the frame --
   * never inside the frame, never overlapping it. Four attacks, each stopped
   * structurally rather than by a guard:
   *
   *   - PRESSING IT. A click inside a cross-origin frame is delivered in that
   *     frame's own document and does not cross the boundary.
   *   - REACHING IT THROUGH THE DOM. 'sandbox="allow-scripts"' with no
   *     'allow-same-origin' gives the frame an opaque origin, so
   *     'window.parent.document' is unreachable from inside it -- the property
   *     test/check-stage-isolation.mjs exists to pin.
   *   - FORGING A MESSAGE. There is no message type on the stage channel that
   *     records a pick (src/render.mjs's stage-channel comment: there is
   *     deliberately no 'select' message), and this lens's frame is not even in
   *     the '.html-stage' walk the listener identifies senders with, so nothing
   *     it posts is dispatched at all.
   *   - COVERING IT. A frame paints only inside its own box, and nothing in the
   *     lens's own CSS takes the body or the frame out of flow (no position, no
   *     z-index -- src/styles.mjs).
   *
   * What remains, accepted rather than solved (ADR 22's Consequences): a mock can
   * draw CONVINCING FAKE CHROME inside its own box. Pressing that does nothing --
   * which is the point -- but nothing here can stop it being drawn. The real
   * control's fixed home in the bar, above and outside the frame, is the whole of
   * the mitigation.
   *
   * The label is agent-authored board content and lands via 'textContent': no
   * parse, so no markup in a label can ever become an element in this document.
   *
   * THREE STATES WHERE A PICK IS REFUSED, each of them 'selectVariant''s own
   * guard mirrored into the chrome so the control never reads as live while being
   * inert. readonly (a standalone file: archive): no control at all, since there
   * is no answer to record there -- the diagram lens sets the same precedent by
   * hosting no comment form. A historical round ('aria-disabled' on the card):
   * rendered, disabled, so it says present-but-unavailable where an absent
   * control would read as a missing feature. Comment mode on: rendered, disabled,
   * for the same reason the card itself stands down. Decided once, at open -- a
   * modal dialog makes the rest of the page inert, so the toggle cannot be
   * reached while the lens is up and the state cannot change under it. */
  function stageLensPick(section) {
    var l = stageLens;
    l.actions.innerHTML = '';
    l.card = null;
    var card = section.closest ? section.closest('.choice-variant') : null;
    if (!card || readonly) return;
    l.card = card;
    var pick = document.createElement('button');
    pick.type = 'button';
    pick.className = 'lens-btn lens-pick';
    pick.textContent = 'Pick ' + (card.getAttribute('data-choice') || 'this option');
    if (commentMode || card.getAttribute('aria-disabled') === 'true') pick.disabled = true;
    pick.addEventListener('click', function () {
      // The stand-in does not model a browser refusing to fire a click on a
      // disabled button (test/check-archive.mjs's own note on that), and this
      // handler must not be the one place that difference matters -- so the
      // disabled state is re-read here rather than trusted to the platform.
      if (pick.disabled) return;
      // selectVariant re-applies all three guards above on its own -- this
      // control is a caller, never an authority -- so a pick it refuses records
      // nothing and simply closes the lens.
      if (l.card) selectVariant(l.card);
      stageLensClose();
    });
    l.actions.appendChild(pick);
  }

  /** Undo everything stageLensOpen did, and hand focus back to the control that
   * opened it. Idempotent for exactly the reason lensTeardown is:
   * it is reached from this page's own Esc/backdrop handling AND from the
   * dialog's native 'close' event, which lands on a later task. Dropping the
   * frame is what ends the copy's browsing context -- the mock's script, timers
   * and all -- so a closed lens is not a hidden one still running. */
  function stageLensTeardown() {
    if (!stageLens || !stageLens.open) return;
    stageLens.open = false;
    stageLens.dlg.removeAttribute('open');
    stageLens.body.innerHTML = '';
    // The pick control named ONE option, and its listener holds that card. The
    // next open clears this slot again before filling it (stageLensPick), so
    // correctness does not rest on this line alone -- what it adds is that a
    // CLOSED lens holds neither a control nor a reference to a card an SSE
    // re-render may already have replaced.
    stageLens.actions.innerHTML = '';
    stageLens.card = null;
    stageLens.frame = null;
    stageLens.blockId = null;
    stageLens.section = null;
    var opener = stageLens.opener;
    stageLens.opener = null;
    if (opener && opener.focus) opener.focus();
  }

  function stageLensClose() {
    if (!stageLens || !stageLens.open) return;
    // close() first, teardown second -- removing the 'open' attribute by hand
    // hides a modal dialog without taking it out of the top layer, leaving the
    // page inert behind an invisible sheet (lensClose's own comment).
    if (stageLens.dlg.close) stageLens.dlg.close();
    stageLensTeardown();
  }

  function wireStageLensChrome() {
    var l = stageLens;
    l.dlg.addEventListener('close', function () { stageLensTeardown(); });
    qsa('.lens-btn', l.bar).forEach(function (b) {
      b.addEventListener('click', function () {
        if (b.getAttribute('data-lens') === 'close') stageLensClose();
        if (b.getAttribute('data-lens') === 'download') {
          lensDownload(b, l.section, l.section && l.section.querySelector('.stage-wrap'), 'mock', l.blockId);
        }
      });
    });
    // Esc. A real browser closes a modal <dialog> on Esc by itself
    // and tells us afterwards through 'close' -- but only when the key event
    // lands in THIS document, and this lens is the one page surface that can hold
    // focus inside a cross-origin frame, where the parent sees no key event at
    // all. Handling it here as well is therefore not belt-and-braces, and it is
    // also the only version of this that any check without a browser can drive
    // (the DOM stand-in has no dialog semantics whatsoever). Registered on
    // 'document' rather than on the dialog so a press with focus anywhere in the
    // parent document counts; harmless when the lens is shut, since every path
    // out of here is guarded on 'open'.
    document.addEventListener('keydown', function (ev) {
      if (!stageLens || !stageLens.open) return;
      if (ev.key !== 'Escape' && ev.key !== 'Esc') return;
      stageLensClose();
    });
    // Backdrop. Two targets, because "the backdrop" is two
    // different elements depending on how the dialog ends up sized: the dialog
    // itself is what a real browser reports for a click on the ::backdrop area,
    // and the padded surround around the frame is what a reviewer actually aims
    // at while the dialog fills the viewport. Anything else -- the bar, its
    // controls, the frame -- keeps its own meaning, and a click INSIDE the stage
    // never reaches this document at all (it belongs to the frame's own).
    l.dlg.addEventListener('click', function (ev) {
      if (!stageLens.open) return;
      if (ev.target !== l.dlg && ev.target !== l.body) return;
      stageLensClose();
    });
  }

  /** Binding half of a stage's Pull-out: the control itself is server-rendered
   * in the frame's corner (src/render.mjs's pullOut) so a standalone file:
   * archive carries it in its own bytes, and src/ui.mjs's readonly pass skips it
   * by class -- both reasons hold for a stage exactly as they do for a diagram.
   * 'section' is the '.html-block' the stage sits in, a top-level section or a
   * context item alike, and holds no other block's stage, so its one '.pull-out'
   * is this stage's. Guarded against a second binding the same way
   * wireDiagramPullOut is: wireRoot re-runs on every SSE push, over roots that
   * may already have been wired. */
  function wireStagePullOut(section) {
    var btn = section.querySelector('.pull-out');
    if (!btn || btn.__cbPullOutWired) return;
    btn.__cbPullOutWired = true;
    btn.addEventListener('click', function (ev) {
      if (ev && ev.preventDefault) ev.preventDefault();
      // The block the control sits in NOW, not the one it was wired in: a push that
      // keeps this stage's frame puts the push's control into the live block and
      // drops the block it came in (swapKeepingStages).
      var block = btn.closest('.html-block') || section;
      stageLensOpen(block, block.getAttribute('data-block-id'), btn);
    });
  }

  /** Keeps every page round's own send
   * control and hint honest as pendingComments changes -- called from
   * refreshPins (queue/edit/delete, a submit landing, a resize -- see that
   * function's own comment for why this belongs beside
   * refreshPendingCommentItems rather than at each call site individually),
   * document-wide for the identical reason: a comment queued while looking at
   * ONE page must never leave some OTHER page's already-rendered label and
   * hint stale for when the reviewer flips back to it. 'commentsWithPending'
   * is the exact same count 'renderPageCommentPanel' (src/render.mjs) reads
   * at first paint, from a different source (board.comments vs board.comments
   * PLUS the live queue) -- the two can disagree the instant a comment is
   * queued, which is precisely why this exists. */
  function updatePageSendControls() {
    qsa('.page-send-bar', document).forEach(function (bar) {
      // A frozen panel's control is no longer a count of what is queued: it has
      // been relabelled to say where those comments went (refreshAwaitDisplay
      // below), and no repaint lifts that freeze. This function runs from
      // refreshPins, which the flush's OWN submit calls the moment it resolves --
      // so the last thing a reviewer saw as their comments left was this
      // overwriting that label with a dead "Nothing to add", on a disabled
      // button, exactly where they had been told to look.
      if (bar.closest && bar.closest('.page-comments.expired')) return;
      var n = parseInt(bar.getAttribute('data-round'), 10);
      if (!isFinite(n)) return;
      var blocks = blocksOfRound(n);
      if (!blocks.length) return;
      var blockId = blocks[0].id;
      var count = commentsWithPending().filter(function (c) { return c.blockId === blockId; }).length;
      var sendBtn4 = bar.querySelector('.page-send-btn');
      if (sendBtn4 && !(sendArmed && sendArmed.btn === sendBtn4)) sendBtn4.textContent = count === 0 ? 'Nothing to add' : ('Send ' + count + ' comment' + (count === 1 ? '' : 's'));
      var panel = bar.closest('.page-comments');
      var hint = panel && panel.querySelector('.page-comment-hint');
      if (hint) hint.style.display = count === 0 ? '' : 'none';
    });
  }

  /** Re-render (and reposition) every pin layer under 'root' from the current
   * commentsWithPending(). Repositioning ONLY -- it must never re-run the
   * click-listener wiring (that stays one-time per stage document, since the
   * stage's own agent script attaches its listeners exactly once, when it
   * first runs -- see src/render.mjs's stageAgentScript), or every resize and
   * every queued comment would stack another click handler inside the same
   * iframe/diagram. Called on resize, the moment a comment is queued (so its
   * provisional pin appears without waiting for Send) and again once a submit
   * lands (so the provisional pins give way to the server's). For an
   * html-stage, "re-render" means asking that stage for fresh positions
   * (async, over postMessage) rather than reading them directly;
   * only stages isWiredStage recognises (i.e. that have answered 'ready' at
   * least once) are asked, since one that never will can never answer
   * anyway.
   *
   * The queued comments' LIST entries are rebuilt here too,
   * rather than at each of this function's call sites. A pin and a list entry
   * are two renderings of one array, and they were drifting: every push path
   * (applyRoundPush, applySubmittedPush, applyResync) and the post-Send handler
   * called refreshPins alone, so an amend that replaced a block left the queued
   * comment's hollow pin drawn on the new markup with no list entry beside it --
   * no anchor tag, no text, and no delete control,
   * while the comment itself stayed in pendingComments and went out on the next
   * Send. Folding the two together is what stops a future call site
   * reintroducing that by remembering one and forgetting the other; it is
   * document-wide regardless of 'root' on purpose, since provisional numbering
   * spans the whole board (refreshPendingCommentItems' own comment). */
  function refreshPins(root) {
    refreshPendingCommentItems();
    updatePageSendControls();
    qsa('.html-stage', root).forEach(function (frame) {
      if (!isWiredStage(frame)) return;
      var section = frame.closest('.html-block');
      var blockId = section && section.getAttribute('data-block-id');
      var layer = section && section.querySelector('.pin-layer');
      if (blockId && layer) requestStagePositions(frame, blockId, layer);
    });
    qsa('.mermaid-block', root).forEach(function (section) {
      var layer = section.querySelector('.pin-layer');
      var svg = section.querySelector('svg');
      if (layer) renderMermaidPins(section.getAttribute('data-block-id'), svg || null, layer, section);
    });
    wirePageDomPins(root);
    // Same trap as the pins: wireRoot ran on a DETACHED push subtree, where the
    // valve measures nothing and keeps the server's marking, so a paragraph the
    // valve had already unfolded on this page comes back folded after a Send.
    // Re-measured here, attached, like unlockCodeCapForDrag above.
    dropSettledFolds(root);
    // The lens's own pin layer is not under any 'root' -- the dialog is a direct
    // child of <body> -- so it needs its own line here rather than being found by
    // the loops above. This is what makes a comment queued from INSIDE the lens
    // get its hollow pin there immediately, exactly as one queued inline does.
    renderLensPins();
  }

  /** "Can be dragged taller": measured
   * in real Chrome (not assumed -- resize interacts
   * with max-height in ways worth checking), CSS max-height clamps the rendered
   * box PERMANENTLY, including against the explicit inline height the browser's
   * own resize: vertical drag sets -- a capped <pre> is undraggable for as long
   * as max-height stays in effect, full stop, regardless of specificity or
   * origin. So the cap src/styles.mjs applies (max-height: 480px) is exactly
   * right for the FIRST paint (a short block's natural
   * height never reaches it, so nothing here ever touches one), but a genuinely
   * capped block needs that ceiling converted to a plain, breakable height once,
   * so the reviewer's drag actually moves it. Reads the already-rendered box (no
   * line-counting, no guessing at font metrics) and is a no-op the moment it
   * runs a second time, since the inline height it sets no longer leaves
   * anything for max-height to clamp. */
  function unlockCodeCapForDrag(pre) {
    if (pre.__cbCapUnlocked) return;
    // wireRoot runs against a DETACHED subtree on every push path
    // -- applyRoundPush wires 'wrap'/'frag' before appending, applySubmittedPush
    // wires 'replacement' before the swap, both deliberately (see their own
    // comments on why listeners are attached pre-attach) -- and a detached <pre>
    // reports clientHeight and scrollHeight of 0. Setting the marker first meant
    // the 'scrollHeight > clientHeight' test below was decided as 0 > 0, false,
    // on a permanently-remembered flag: every code block that arrived over SSE
    // was undraggable for the life of the page, and the post-attach
    // refreshPins() that exists precisely to redo detached work found the
    // marker already set and did nothing. Bailing WITHOUT marking leaves the
    // block for that same post-attach pass to measure properly.
    if (!pre.clientHeight) return;
    pre.__cbCapUnlocked = true;
    if (pre.scrollHeight > pre.clientHeight) {
      var height = pre.getBoundingClientRect().height;
      pre.style.maxHeight = 'none';
      pre.style.height = height + 'px';
    }
  }

  /** Page-scoped dom pins: every block whose content lives in this
   * document, not an iframe/svg -- see directChildPinLayer below for why this is a
   * shallow, direct-children-only lookup rather than qsa('.pin-layer', section).
   * Called both from refreshPins (resize / a comment just queued / submitted) and
   * once at wire time from wireRoot itself (below) -- unlike the html-stage/
   * mermaid cases, there is no async 'load'/render event to hang the FIRST paint
   * of an already-persisted comment's pin off of, so wireRoot has to do it
   * directly or a board reopened with existing element-level comments would show
   * no pins at all until the next resize. */
  function wirePageDomPins(root) {
    qsa('[data-block-id]', root).forEach(function (section) {
      var layer = directChildPinLayer(section);
      if (layer) renderDomPins(section.getAttribute('data-block-id'), section, layer);
      // A code block carries no pin-layer at all any more (ADR.md entry 28), so
      // nothing here is about pins -- but the cap-unlock still has
      // to run on every <pre> this pass sees, and this is the pass that already
      // walks every section on every push/resize.
      if (section.classList && section.classList.contains('code-block')) {
        var pre = section.querySelector('pre');
        if (pre) unlockCodeCapForDrag(pre);
      }
    });
  }

  // The direct-child .pin-layer of a block section, or null -- deliberately NOT
  // section.querySelector('.pin-layer'), which searches every descendant: a
  // question block's .question-context can hold a fully nested block (a compare
  // side, another question) with its OWN pin-layer, and a deep search from the
  // OUTER section could find the INNER one instead of its own (or find none, for
  // html/mermaid blocks, whose pin-layer is nested inside .stage-wrap on purpose
  // -- see src/render.mjs's pageDomPinLayer). Walking .children (never
  // .childNodes) stops at exactly this section's own layer or nothing.
  function directChildPinLayer(section) {
    var kids = section.children || [];
    for (var i = 0; i < kids.length; i++) {
      if (kids[i].classList && kids[i].classList.contains('pin-layer')) return kids[i];
    }
    return null;
  }

  // --- comment mode -------------------------------------------------------------
  //
  // A visible toggle gates one generic, page-wide hover/click gesture over
  // everything the board renders that is NOT already its own special case (the
  // html stage's and mermaid's own element click handlers, above). Those are not
  // exempt from the toggle -- 'one gesture, toggle-gated everywhere' put an
  // 'if (readonly || !commentMode) return;' guard on both, same as this listener.
  // They stay SEPARATE listeners because each already mints the more specific
  // anchor shape its surface needs: a mermaid anchor tied to the clicked node id,
  // or a dom anchor rooted at the iframe's OWN document via buildSteps(doc.body,
  // el) rather than this page's. Letting this generic listener ALSO fire on the
  // same click would either double-mint a second, conflicting anchor for a
  // mermaid node click (wireMermaidBlock's listener lives in this same document,
  // on pre.mermaid, so the click genuinely bubbles here too) or mint a nonsense
  // page-scoped anchor against the iframe element's own boundary (a click on its
  // border/padding is the one part of an html stage this document's listeners CAN
  // see -- content inside the sandboxed document never bubbles out to here at
  // all). ANCHOR_CHROME_SELECTOR below is what keeps both out of this listener's
  // reach.
  //
  // Off by default (commentMode, declared at the top of this script): every
  // ordinary widget handler in wireRoot below carries its own
  // "if (commentMode) return;" guard, so turning this ON stands those handlers
  // down and a click anchors instead of mutating an answer.

  var modeToggleBtn = document.querySelector('button#comment-mode-toggle');

  function setCommentMode(on) {
    commentMode = !!on && !readonly;
    if (modeToggleBtn) {
      // The label is the static word 'Comment' (see
      // src/render.mjs's commentModeToggle) -- on/off is carried by .active
      // and aria-pressed alone, so there is no label text to rewrite here.
      modeToggleBtn.classList.toggle('active', commentMode);
      modeToggleBtn.setAttribute('aria-pressed', commentMode ? 'true' : 'false');
    }
    document.body.classList.toggle('comment-mode', commentMode);
    if (!commentMode) clearAnchorHover();
    // The lens rides the same body class for its own
    // node hover/cursor affordance (src/styles.mjs's .lens-canvas rules), so the
    // only thing it needs told directly is what its hint line should now say.
    lensUpdateHint();
    // Every wired html stage is told the CURRENT state on every toggle, on or
    // off: a stage's own hover/click lives in a separate document that a
    // page-level 'body.comment-mode' class cannot reach into (QUIRKS.md "Two
    // stylesheets, one palette"), so each stage clears its own in-progress hover
    // locally the moment it hears 'commentMode: false' (stageAgentScript's own
    // 'mode' handler). sentRefs and the theme ride the same
    // message -- the moment mode turns on is exactly when the stage's hover
    // starts mattering, so it needs the current sent-list right then rather than
    // whatever it last happened to hear. One shared broadcast rather than a loop
    // here and a second, drifting one on the theme change: whichever fact moved,
    // a stage is told all of them, and neither caller can ship a
    // differently-shaped message.
    broadcastStageMode();
  }

  if (modeToggleBtn) {
    modeToggleBtn.addEventListener('click', function () {
      if (readonly) return;
      setCommentMode(!commentMode);
    });
  }

  // Chrome that is never an anchor target even while comment mode is on: the
  // comment infrastructure itself (a click there keeps its own, existing
  // meaning), the pins, the mode toggle, the round's own heading, a compare
  // side's label and a variant option's caption (structural chrome naming the
  // thing, not authored content -- without the caption exclusion a click on it
  // falls through to the enclosing QUESTION block, the nearest [data-block-id]
  // above it, since .variant-card carries none of its own), and pre.mermaid /
  // .html-stage. Those last two are NOT exempt from the toggle (see the comment
  // mode section above); each simply has its own listener, gated the same way,
  // that mints a more specific anchor for its surface. Excluding them here is
  // what stops this listener double-anchoring the same click.
  //
  // .stage-wrap is the part of an html OR mermaid stage outside the iframe/svg it
  // wraps -- its own border/padding, never any authored content. A click landing
  // there otherwise finds the block's own [data-block-id] section as its
  // anchorRootFor root and mints a page-scoped 'dom' ref against THAT section.
  // For a mermaid block that ref resolves correctly (resolveDomAnchorInSection
  // walks the SAME document the block re-renders into); for an html block it does
  // not, since the server's 'resolveComment' resolves EVERY 'dom' anchor on an
  // html-kind block through 'resolveDomAnchor', which roots against the IFRAME's
  // own document. A ref built from one tree and resolved against a different one
  // can coincidentally resolve to an unrelated element inside the mock rather
  // than reporting lost -- the exact false-positive resolution this whole design
  // exists to rule out. Excluding '.stage-wrap' outright was weighed against a
  // wire-format 'root' discriminator that would need coordinating mid-flight, for
  // a gesture -- anchoring a stage's own blank padding -- nothing needs. It does
  // NOT change what a click INSIDE either stage mints.
  //
  // .diagram-lens: the lens dialog is a direct child of <body>, so nothing inside
  // it has a [data-block-id] ancestor -- EXCEPT the block's own comment form,
  // moved into the lens while it is open, which does. Excluding the lens outright
  // keeps the generic gesture out of it entirely (hover marking included) and
  // leaves the lens's own listener, which mints the specific mermaid anchor its
  // surface needs, as the only thing that answers a click in there.
  // .page-comments is the page board's floating comment rail (renderPageCommentPanel,
  // src/render.mjs) -- the comment infrastructure itself, exactly like .comment-form
  // and .comment-list above, and listed for both reasons this list exists. It is
  // NOT outside .blocks the way the header and the ordinary send bar are: the
  // panel is nested inside the artifact's own block, so anchorRootFor finds that
  // block for anything in it. Two defects followed from the omission. Its own
  // hint line ("Click anywhere on the page to leave a comment.") is chrome this
  // page drew, not authored content, but a click on it minted a page-scoped dom
  // anchor against the html block -- which the server resolves through the
  // IFRAME's document (resolveComment, src/server.mjs), where that hint does not
  // exist -- so the reviewer was told they had commented on something that was
  // gone the moment they commented on it. And its Send/Discuss controls have
  // their own delegated listener below, which carries no comment-mode guard: with
  // the Tray unlisted, one press in comment mode both submitted the round AND
  // opened a compose form over the artifact.
  // .card-head is a card's title row: its title, a stage's or a diagram's
  // comment button and the status chip, all drawn by this page around the
  // content, so a click on or beside any of them mints nothing. .card-summary
  // and .card-details are the card's own line and fold, about the card rather
  // than part of the stage or diagram a comment anchors to.
  // .context-tools is the comment button's group on a context item (ADR.md
  // entry 110), listed for the same reason as .card-head.
  // .fold-toggle is the Show more control under a folded prose item (ADR.md
  // entry 110), listed for the same reason: it is a control this page drew, not
  // authored content, and it sits directly in the item rather than inside a
  // '.context-tools' group that is already listed here.
  // .pull-out is the Pull-out in a stage's or diagram's corner (ADR.md entry
  // 120), a control this page drew over the frame. It sits inside '.stage-wrap'
  // today, which is listed already; it is named in its own right so a click on
  // it mints nothing wherever the frame's markup puts it.
  // .stage-fold is the Show full height bar under a stage (ADR.md entry 119):
  // the whole bar, not just its button, so a click beside the pill mints
  // nothing either. It sits in an html block, whose 'dom' anchors resolve
  // through the iframe's document, where nothing of the bar exists.
  var ANCHOR_CHROME_SELECTOR = '.card-head, .card-summary, .card-details, .context-tools, .fold-toggle, .copy-btn, .pull-out, .comment-btn, .comment-form, .comment-target, '
    + '.comment-list, .page-comments, .pin-layer, .anchor-pin, .mode-toggle, .compare-label, .variant-label, .round-label, '
    + 'pre.mermaid, .html-stage, .stage-wrap, .diagram-lens'
    + ', .stage-fold';

  function isAnchorChrome(el) {
    return !!(el.closest && el.closest(ANCHOR_CHROME_SELECTOR));
  }

  // The nearest block section a click/hover target lives in -- the root a page-
  // scoped dom anchor's path is measured from (DESIGN.md, "### Entry 28 -- element
  // anchoring").
  // Self-inclusive, matching real closest(); returns null for anything outside
  // .blocks entirely (the header, the mode toggle, the send bar), which is what
  // keeps this gesture from ever reaching page chrome without an explicit
  // exclusion list for each of them.
  function anchorRootFor(el) {
    return el.closest ? el.closest('[data-block-id]') : null;
  }

  // ADR.md entry 28 ("Only the rendered kinds can be commented on", 2026-08-06,
  // superseding the comment half of 26 and narrowing 6): the comment button and
  // the click-to-anchor gesture belong to 'html' and 'mermaid' and to nothing
  // else. This started life as a DENY list of the two wrapper kinds (question,
  // compare); entry 28 inverts it, because the rule is now drawn on kind rather
  // than on what a kind happens to wrap -- 'markdown' and 'code' are content and
  // still carry no affordance, so naming what IS anchorable is the only spelling
  // that stays true.
  //
  // A kind check on the ROOT the click/hover actually landed on, not a
  // chrome-selector addition, because a chrome selector can only exclude specific
  // elements *within* a section; it can't stop the section itself from being a
  // valid anchorRootFor result.
  //
  // Position is not part of the rule, and this is where that is true rather than
  // merely stated: anchorRootFor's closest('[data-block-id]') finds the NEAREST
  // section, so a block nested one level in -- a question's context entry, a
  // compare side's content -- is judged on its OWN data-block-kind, before the
  // wrapper is ever reached. An html stage or a mermaid diagram is therefore
  // exactly as anchorable inside a context or a compare side as it is at the top
  // level, and a markdown or code block is exactly as inert.
  var ANCHORABLE_BLOCK_KINDS = { html: true, mermaid: true };
  function isNonAnchorableRoot(root) {
    return !(root && ANCHORABLE_BLOCK_KINDS[root.getAttribute('data-block-kind')]);
  }

  var anchorHovered = null;
  function clearAnchorHover() {
    if (anchorHovered && anchorHovered.classList) {
      anchorHovered.classList.remove(STAGE_HOVER_CLASS);
      anchorHovered.classList.remove('cb-anchor-sent');
    }
    anchorHovered = null;
  }

  document.addEventListener('mouseover', function (ev) {
    if (!commentMode) return;
    var el = ev.target;
    clearAnchorHover();
    if (!el || el.nodeType !== 1 || isAnchorChrome(el)) return;
    var root = anchorRootFor(el);
    if (!root || el === root || isNonAnchorableRoot(root)) return;
    anchorHovered = el;
    // '.cb-anchor-sent' de-affordances (no outline, cursor: not-allowed --
    // src/styles.mjs) instead of the ordinary "you can anchor here" outline.
    var steps = buildSteps(root, el);
    var blockId = root.getAttribute('data-block-id');
    var sent = steps && steps.length && isSentAnchor(blockId, { kind: 'dom', ref: stepsToPath(steps) });
    el.classList.add(sent ? 'cb-anchor-sent' : STAGE_HOVER_CLASS);
  });
  document.addEventListener('mouseout', function () { if (commentMode) clearAnchorHover(); });

  document.addEventListener('click', function (ev) {
    if (!commentMode || readonly) return;
    var el = ev.target;
    if (!el || el.nodeType !== 1 || isAnchorChrome(el)) return;
    var root = anchorRootFor(el);
    if (!root || el === root || isNonAnchorableRoot(root)) return;
    var steps = buildSteps(root, el);
    if (!steps || !steps.length) return;
    // Stops an <a href> from navigating, a submit-shaped element from submitting,
    // etc. -- comment mode means clicks anchor, full stop, while it's on.
    ev.preventDefault();
    var blockId = root.getAttribute('data-block-id');
    var anchor = { kind: 'dom', ref: stepsToPath(steps) };
    if (isSentAnchor(blockId, anchor)) { clearAnchorHover(); return; }
    clearAnchorHover();
    openCommentForm(blockId, 'dom', anchor.ref, buildHint(root, el), '', findPendingCommentForAnchor(pendingComments, blockId, anchor));
  });

  // --- the Notice: raised by a blocked gesture, never by the mode turning on --
  //
  // Comment mode's own cues -- the toggle, the pointer cursor, the hover
  // outline -- attach only to blocks that can take a comment; an option card,
  // a rank row and the Defer button get none of them, so the gesture a
  // reviewer actually tries (picking an answer, reordering a rank list,
  // deferring a question) is silently swallowed by exactly the guards above
  // and below, and reads as broken. This is the fix: a single transient
  // message, minted by the blocked gesture itself, gone on its own after 5s
  // if nobody dismisses it first (ADR.md entry 96 has the full account of
  // what that rules out). One Notice, whichever gesture raised it -- the
  // wording never names the gesture, only the state that blocked it.

  var NOTICE_LOCKED_TEXT = 'Comment mode is on, answers locked.';
  var NOTICE_LOCKED_MS = 5000;
  var lockedNoticeTimer = null;

  // Built once, eagerly, right here at hydrate -- present in the document
  // (empty, 'visibility: hidden', which excludes it from the accessibility
  // tree exactly as if it were absent) long before any click could ever
  // populate it. role="alert" content set in the SAME tick as the element's
  // OWN insertion is the classic case a screen reader skips on a first
  // appearance -- a live region a screen reader already knows about, whose
  // content and visibility change LATER, is the one shape every appearance
  // shares, first included, so there is exactly one announcement pattern to
  // reason about rather than a special-cased first time.
  var lockedNoticeEl = document.createElement('div');
  lockedNoticeEl.className = 'notice';
  lockedNoticeEl.setAttribute('role', 'alert');
  var lockedNoticeMsgEl = document.createElement('span');
  lockedNoticeMsgEl.className = 'notice-msg';
  lockedNoticeEl.appendChild(lockedNoticeMsgEl);
  var lockedNoticeX = document.createElement('button');
  lockedNoticeX.type = 'button';
  lockedNoticeX.className = 'notice-x';
  lockedNoticeX.setAttribute('aria-label', 'Dismiss');
  lockedNoticeX.textContent = '×';
  // The x is the only control here -- deliberately no second way to turn
  // commenting off from a message that is gone in 5s either way.
  lockedNoticeX.addEventListener('click', dismissLockedNotice);
  lockedNoticeEl.appendChild(lockedNoticeX);
  var lockedNoticeBarEl = document.createElement('span');
  lockedNoticeBarEl.className = 'notice-bar';
  lockedNoticeEl.appendChild(lockedNoticeBarEl);
  // The questions-left pill floats in this EXACT spot too (both centered
  // above the send bar, same idiom) -- '.notice-open' on this shared host
  // couples the pill's own visibility to the Notice's, below, so the pill
  // yields for as long as the Notice is up instead of the two overlapping.
  var lockedNoticeHostEl = document.querySelector('.send-bar') || document.body;
  lockedNoticeHostEl.appendChild(lockedNoticeEl);

  function dismissLockedNotice() {
    if (lockedNoticeTimer) { clearTimeout(lockedNoticeTimer); lockedNoticeTimer = null; }
    lockedNoticeEl.classList.remove('visible');
    lockedNoticeHostEl.classList.remove('notice-open');
  }

  /** Show the one Notice this page ever has. A second blocked click while it
   * is already up must reset its 5s and mint nothing new -- exactly what
   * re-running this against an already-'.visible' element does: the timer
   * restarts, nothing is rebuilt or re-announced. */
  function raiseLockedNotice() {
    var wasUp = lockedNoticeEl.classList.contains('visible');
    if (!wasUp) {
      // A screen reader announces role="alert" off a genuine content change
      // to an already-known live region -- setting the text (even to the
      // same string) on every fresh appearance is what makes a LATER
      // blocked click, long after an earlier Notice faded, get announced
      // too, not just the very first one on the page.
      lockedNoticeMsgEl.textContent = NOTICE_LOCKED_TEXT;
      lockedNoticeEl.classList.add('visible');
      lockedNoticeHostEl.classList.add('notice-open');
    }
    // The accent bar counts ITS OWN 5s down, restarted every time the
    // dismiss timer is (QUIRKS.md doesn't cover this one: forcing a reflow
    // between clearing and re-adding the class is the ordinary way to
    // replay a CSS animation, and reading a layout property the DOM
    // stand-in doesn't model is a harmless no-op there).
    lockedNoticeBarEl.classList.remove('notice-bar-run');
    void lockedNoticeBarEl.offsetWidth;
    lockedNoticeBarEl.classList.add('notice-bar-run');
    if (lockedNoticeTimer) clearTimeout(lockedNoticeTimer);
    lockedNoticeTimer = setTimeout(dismissLockedNotice, NOTICE_LOCKED_MS);
  }

  /** Select 'card''s option, deselecting every sibling under the same question.
   * 'aria-disabled' is this div's equivalent of a real <button>'s 'disabled'
   * attribute (src/render.mjs sets it once the block's round is historical) --
   * there is no native disabled state for a plain div to enforce on its own,
   * so every entry point checks for it here rather than relying on the
   * browser to refuse the click/keydown the way it would for an actual
   * disabled button.
   *
   * Declared HERE, at the client script's outer scope, rather than beside the
   * '.choice-variant' wiring loop inside wireRoot where it reads like it
   * belongs -- the lens pick control is a second caller,
   * and it is built from stageLensOpen, which wireRoot's locals are invisible
   * from. QUIRKS.md ("A function declared inside wireRoot is invisible from a
   * page-scoped listener, and the failure is silent") records the last time
   * this exact helper was on the wrong side of that line: the call threw a
   * ReferenceError that unwound into a postMessage try/catch several frames
   * away and vanished, with the plain-click path still working perfectly. Its
   * closing line -- "the next feature that shares a helper between wireRoot
   * and a page-scoped listener will [demonstrate it]" -- is this feature.
   *
   * There is still exactly ONE path that records a variant pick. The lens's
   * control calls this function; it does not maintain a second notion of what
   * is selected, and every guard above applies to it identically. */
  function selectVariant(card) {
    if (readonly || commentMode || card.getAttribute('aria-disabled') === 'true') {
      // Only comment mode earns the Notice -- an aria-disabled card (a
      // historical round's own option) is inert for an unrelated reason, and
      // telling the reviewer "commenting is on" there would misname why.
      if (commentMode && !readonly && card.getAttribute('aria-disabled') !== 'true') raiseLockedNotice();
      return;
    }
    var qid = card.getAttribute('data-question-id');
    var choice = card.getAttribute('data-choice');
    selections[qid] = choice;
    qsa('.choice-variant[data-question-id="' + qid + '"]').forEach(function (c) {
      c.classList.toggle('selected', c === card);
    });
    drafts.keep('pick', qid, choice);
    updateQuestionsLeftPill();
    reportActivity(card);
  }

  // --- the fold: a long prose item is clipped with a Show more control ---------
  //
  // The SERVER decides which item folds, from a count of the item's markdown
  // source (src/render.mjs's FOLD_CAP), and renders the control itself -- so a
  // standalone file:// archive carries it in its own bytes and this file only
  // has to open and close it. Nothing here measures anything to decide the
  // fold; the one measurement below is the safety valve, not the trigger.
  //
  // Declared at the client script's outer scope rather than inside wireRoot,
  // because the two listeners below are page-scoped (QUIRKS.md: "A
  // function declared inside wireRoot is invisible from a page-scoped
  // listener, and the failure is silent").

  /** The folded state, in one place: the class the clip and the fade hang off,
   * the control's label, and aria-expanded, which is the same fact stated for
   * a screen reader. 'item' is whatever element wraps the prose -- a
   * '.context-item', a '.markdown-block' section, or a '.question-head' -- and
   * carries exactly one '.fold-body' and one '.fold-toggle'. */
  function setFoldState(item, folded) {
    item.classList.toggle('folded', folded);
    var btn = item.querySelector('.fold-toggle');
    if (!btn) return;
    btn.setAttribute('aria-expanded', folded ? 'false' : 'true');
    btn.textContent = folded ? 'Show the rest' : 'Show less';
  }

  /** Drop the fold on an item that does not actually overflow its clip, so a
   * fade never paints over fully visible text. The server's count is a source
   * count, deliberately generous (under-firing is what the reviewer sees); this
   * is where a generous mark that turned out not to be needed is taken back.
   *
   * Guarded on a real measurement EXISTING, not just on the comparison: a
   * clientHeight of 0 means "this node has no box", never "this node is empty"
   * -- true of a detached subtree (wireRoot runs against one on every push
   * path), of a round page that is display:none, and of the DOM stand-in, which
   * models no layout at all (QUIRKS.md). Without the guard every one of those
   * would read 0 <= 0 as "fits" and silently unfold the whole board. With it,
   * the server's marking stands wherever there is nothing to measure, and the
   * drop only ever fires on a laid-out item that genuinely fits. */
  function dropSettledFolds(root) {
    qsa('.folded', root).forEach(function (item) {
      var body = item.querySelector('.fold-body');
      if (!body || !body.clientHeight) return;
      if (body.scrollHeight > body.clientHeight) return;
      setFoldState(item, false);
      var btn = item.querySelector('.fold-toggle');
      if (btn) btn.replaceWith();
    });
  }

  // --- the strip's viewer: one screen at a time, its controls over it. The screen on show and the screens opened are this tab's,
  // kept by the strip's block id so a push that redraws the strip keeps them. ---

  var stripViews = {};

  function stripView(strip) {
    var id = strip.getAttribute('data-block-id');
    if (!stripViews[id]) stripViews[id] = { at: 0, seen: {} };
    return stripViews[id];
  }

  /** Tell a live stage whether the board draws it whole, so it raises no
   * vertical scrollbar of its own there (src/render.mjs applyWhole), once
   * each time the answer changes: a new document starts with its own. */
  function tellStageFit(frame) {
    if (!isWiredStage(frame)) return;
    var whole = stageDrawnWhole(frame);
    if (whole === !!frame.__cbStageWhole) return;
    frame.__cbStageWhole = whole;
    postToStage(frame, { type: 'fit', whole: whole });
  }

  /** Drawn whole: a strip's screen, which the viewer fits at any height, or a
   * stage whose box shows all of its latest report, fitted or opened. A folded
   * stage, one clipped at
   * the cap or opened short of its mock, and a page board's full-window
   * stage, scroll inside and keep their own scrollbar. */
  function stageDrawnWhole(frame) {
    if (frame.closest('.strip-shot')) return true;
    var block = frame.closest('.html-block');
    if (!block || !(frame.__cbStageContentH > 0) || isPageStage(frame)) return false;
    return !block.classList.contains('stage-folded') && !block.classList.contains('stage-scrolls');
  }

  function commentCountsByBlock() {
    var counts = {};
    commentsWithPending().forEach(function (c) { counts[c.blockId] = (counts[c.blockId] || 0) + 1; });
    return counts;
  }

  function stripCommentCount(shot, counts) {
    return qsa('.html-block', shot).reduce(function (n, el) { return n + (counts[el.getAttribute('data-block-id')] || 0); }, 0);
  }

  function markStripViewing(strip) {
    strip.classList.add('strip-viewing');
    strip.setAttribute('tabindex', '-1');
  }

  function drawStrip(strip, counts) {
    var shots = qsa('.strip-shot', strip);
    if (!shots.length) return;
    var view = stripView(strip);
    view.at = Math.min(view.at, shots.length - 1);
    view.seen[view.at] = true;
    shots.forEach(function (shot, i) { shot.classList.toggle('strip-shot-current', i === view.at); });
    var at = strip.querySelector('.strip-at');
    if (at) at.textContent = (view.at + 1) + ' of ' + shots.length;
    qsa('.strip-jump', strip).forEach(function (jump, i) {
      var seen = !!view.seen[i];
      var notes = shots[i] ? stripCommentCount(shots[i], counts) : 0;
      if (i === view.at) jump.setAttribute('aria-current', 'true'); else jump.removeAttribute('aria-current');
      var tick = jump.querySelector('.strip-jump-seen');
      if (tick) { if (seen) tick.removeAttribute('hidden'); else tick.setAttribute('hidden', ''); }
      var count = jump.querySelector('.strip-jump-notes');
      if (count) {
        count.textContent = notes ? String(notes) : '';
        if (notes) count.removeAttribute('hidden'); else count.setAttribute('hidden', '');
      }
      jump.setAttribute('aria-label', 'Screen ' + (i + 1) + ': ' + (jump.getAttribute('title') || '')
        + (seen ? ', opened' : '') + (notes ? ', ' + notes + (notes === 1 ? ' comment' : ' comments') : ''));
    });
  }

  function refreshStrips() {
    var counts = commentCountsByBlock();
    qsa('.strip-viewing').forEach(function (strip) { drawStrip(strip, counts); });
  }

  function showStripShot(strip, at) {
    var count = qsa('.strip-shot', strip).length;
    if (!count) return;
    stripView(strip).at = (at + count) % count;
    drawStrip(strip, commentCountsByBlock());
    showStripJump(strip);
    showStripTop(strip);
  }

  /** A screen reached from far down a taller one opens on its own top, under the
   * controls: left where it stood, the window would show what follows the strip. */
  function showStripTop(strip) {
    var row = strip.querySelector('.strip-row');
    if (!row || typeof window.scrollTo !== 'function') return;
    var clear = headClear() + stripBarHeight(strip);
    var top = row.getBoundingClientRect().top;
    if (top < clear) scrollBoardSo(top, clear, 'instant');
  }

  /** How much of the window under the header a strip's stuck controls take from
   * what is inside that strip; 0 for anything outside one. */
  function stripBarHeight(el) {
    var strip = el.closest('.strip-viewing');
    var bar = strip && strip.querySelector('.strip-bar');
    var box = bar && bar.getBoundingClientRect();
    return box && box.height > 0 ? box.height : 0;
  }

  function stripJumpsScroll(block) {
    var row = block.querySelector('.strip-jumps');
    return row ? row.scrollLeft : 0;
  }

  /** A push makes the strip over with a fresh jump row, scrolled to its start: it
   * takes back the old row's scroll, then scrolls on just far enough to show the
   * current screen's entry. Only the row scrolls, never the page. */
  function keepStripJumpInView(block, scrollLeft) {
    var row = block.querySelector('.strip-jumps');
    if (!row) return;
    row.scrollLeft = scrollLeft;
    showStripJump(block);
  }

  function showStripJump(strip) {
    var row = strip.querySelector('.strip-jumps');
    var jumps = row ? qsa('.strip-jump', row) : [];
    var jump = jumps[Math.min(stripView(strip).at, jumps.length - 1)];
    if (!jump) return;
    var r = row.getBoundingClientRect();
    var j = jump.getBoundingClientRect();
    if (j.left < r.left) row.scrollLeft += j.left - r.left;
    else if (j.right > r.right) row.scrollLeft += j.right - r.right;
  }

  function stripViewerAt(el) {
    var strip = el && el.closest ? el.closest('.strip-viewing') : null;
    return strip || null;
  }

  document.addEventListener('click', function (ev) {
    var btn = ev.target && ev.target.closest ? ev.target.closest('.strip-step, .strip-jump') : null;
    var strip = btn && btn.closest('.strip-viewing');
    if (!strip) return;
    if (btn.classList.contains('strip-step')) showStripShot(strip, stripView(strip).at + Number(btn.getAttribute('data-strip-step')));
    else showStripShot(strip, Number(btn.getAttribute('data-shot')) - 1);
  });

  // --- wiring, factored so it can run once at hydrate (root = document) and again
  // on just a freshly-inserted subtree after an SSE push (see applyRoundPush below)
  // -- an already-wired, already-filled-in element is never touched twice. ---------

  function wireRoot(root) {

  qsa('.strip-block', root).forEach(markStripViewing);

  qsa('.choice-single', root).forEach(function (btn) {
    var qid = btn.getAttribute('data-question-id');
    var choice = btn.getAttribute('data-choice');
    if (selections[qid] === choice) btn.classList.add('selected');
    btn.addEventListener('click', function () {
      // commentMode: the generic click-to-anchor listener (below) owns
      // this click instead -- see its own comment for why every ordinary widget
      // handler stands down rather than firing alongside it. The Notice is
      // what tells the reviewer why (raised by this exact blocked click,
      // never by the toggle turning on) -- readonly stays silent, since a
      // historical option is a native disabled <button> there and this
      // handler never runs for a real click on one at all.
      if (readonly || commentMode) {
        if (commentMode && !readonly) raiseLockedNotice();
        return;
      }
      selections[qid] = choice;
      qsa('.choice-single[data-question-id="' + qid + '"]').forEach(function (b) {
        b.classList.toggle('selected', b === btn);
      });
      drafts.keep('pick', qid, choice);
      updateQuestionsLeftPill();
      reportActivity(btn);
    });
  });

  qsa('.choice-multi', root).forEach(function (btn) {
    var qid = btn.getAttribute('data-question-id');
    var choice = btn.getAttribute('data-choice');
    if (!Array.isArray(selections[qid])) selections[qid] = [];
    if (selections[qid].indexOf(choice) !== -1) btn.classList.add('selected');
    btn.addEventListener('click', function () {
      // Same guard, same Notice -- see the .choice-single wiring just above.
      if (readonly || commentMode) {
        if (commentMode && !readonly) raiseLockedNotice();
        return;
      }
      var arr = Array.isArray(selections[qid]) ? selections[qid].slice() : [];
      var idx = arr.indexOf(choice);
      if (idx === -1) arr.push(choice); else arr.splice(idx, 1);
      selections[qid] = arr;
      btn.classList.toggle('selected', idx === -1);
      drafts.keep('pick', qid, arr);
      updateQuestionsLeftPill();
      reportActivity(btn);
    });
  });

  // --- choose-between-rendered-variants: each option is a fully rendered content
  // block (src/render.mjs's renderVariantOption), so the selectable unit is a
  // plain, focusable '.choice-variant' div (role="button") rather than a real
  // <button> -- an 'html' option's iframe cannot legally nest inside one. Wired
  // by hand for the click + keyboard contract a real <button> gives for free.
  // Answer shape is otherwise identical to '.choice-single' (one label, read
  // generically by currentAnswer's default branch below), which is why there is
  // no separate case there.
  //
  // No stage-message path feeds this, deliberately: a stage message is
  // STAGE-AUTHORED input (the mock's own script can dispatch a click on
  // itself with no reviewer involved, and separately can forge the message
  // directly, since origin/identity validation only prove SOME live stage
  // sent it, never that a human did), and letting it pick an answer is the
  // agent handing itself the answer to its own question -- see src/render.mjs's
  // stage-channel comment on why there is deliberately no 'select' message. An
  // 'html' option's iframe is instead rendered 'pointer-events: none' inside
  // a '.choice-variant' card (src/styles.mjs), so a real click over the mock
  // can never reach the iframe at all -- it lands on THIS card, in the parent
  // document, exactly like a click on the option's label already does.

  qsa('.choice-variant', root).forEach(function (card) {
    var qid = card.getAttribute('data-question-id');
    var choice = card.getAttribute('data-choice');
    if (selections[qid] === choice) card.classList.add('selected');
    card.addEventListener('click', function (ev) {
      // A click landing on interactive chrome nested inside this option's OWN
      // rendered block (its comment button/form, a nested defer button, an
      // inline markdown anchor button, an existing comment-list entry, ...)
      // keeps its own meaning -- selecting the variant is this card's own
      // affordance, not a replacement for the content's.
      if (ev.target !== card && ev.target.closest
        && ev.target.closest('button, textarea, input, a, summary, .comment-form, .comment-item')) return;
      selectVariant(card);
    });
    card.addEventListener('keydown', function (ev) {
      if (ev.target !== card) return; // a nested focusable's own key handling owns this
      // The MODIFIED chord belongs to board traversal (the document-level
      // Cmd+Enter listener at the bottom of this script), never to picking a
      // variant. Without this, a focused card turned one 'advance to the next
      // question' chord into two acts: this listener recorded a pick, and the
      // document listener then advanced off it -- so the reviewer committed an
      // answer they never chose, on whichever card happened to hold focus.
      // Plain Enter/Space stay this card's own affordance.
      if (ev.metaKey || ev.ctrlKey) return;
      if (ev.key !== 'Enter' && ev.key !== ' ' && ev.key !== 'Spacebar') return;
      ev.preventDefault();
      selectVariant(card);
    });
    // A clipped mock scrolls under the wheel, in place -- see forwardStageWheel
    // for why the notch travels as a message and what stays untouched.
    // Non-passive deliberately: consuming the notch is the whole mechanism, and
    // a passive listener cannot preventDefault. It consumes one only while the
    // mock genuinely has somewhere left to go, so the page's own scrolling is
    // unaffected everywhere else.
    card.addEventListener('wheel', function (ev) { forwardStageWheel(card, ev); }, { passive: false });
  });

  qsa('textarea[data-answer-for]', root).forEach(function (ta) {
    var qid = ta.getAttribute('data-answer-for');
    if (typeof selections[qid] === 'string') ta.value = selections[qid];
    ta.addEventListener('input', function () {
      if (readonly) return;
      selections[qid] = ta.value;
      drafts.keep('pick', qid, ta.value);
      updateQuestionsLeftPill();
      reportActivity(ta);
    });
  });

  // Native HTML5 drag and drop, beside an up and a down button per row. The drag
  // gesture itself can't be asserted without a browser; what matters for the node
  // checks is that the answer ends up as the ordered array of option labels, read
  // from DOM order after a drop or a press.

  function rankOrder(list) {
    return qsa('li', list).map(function (li) { return li.getAttribute('data-choice'); });
  }

  function renumberRankList(list) {
    qsa('li', list).forEach(function (li, i, items) {
      var idx = li.querySelector('.rank-index');
      if (idx) idx.textContent = String(i + 1);
      rankMoveBtn(li, 'up').disabled = i === 0;
      rankMoveBtn(li, 'down').disabled = i === items.length - 1;
    });
  }

  function rankMoveBtn(li, direction) {
    return li.querySelector('.rank-move[data-move="' + direction + '"]');
  }

  function settleRank(list) {
    var qid = list.getAttribute('data-question-id');
    selections[qid] = rankOrder(list);
    drafts.keep('pick', qid, selections[qid]);
    renumberRankList(list);
    updateQuestionsLeftPill();
    reportActivity(list);
  }

  /** Puts the rows in the order the reviewer left them in, where the list was drawn in
   * another: a reload and a push both draw the options' own. */
  function orderRank(list, order) {
    var items = qsa('li', list);
    var shown = rankOrder(list);
    if (order.length !== shown.length || order.every(function (choice, i) { return choice === shown[i]; })) return;
    if (!order.every(function (choice) { return shown.indexOf(choice) !== -1; })) return;
    order.forEach(function (choice) { list.insertBefore(items[shown.indexOf(choice)], null); });
    renumberRankList(list);
  }

  // The neighbour is what moves past the pressed row: a row taken out of the
  // document and put back loses the focus inside it.
  function moveRankRow(list, li, direction) {
    var items = qsa('li', list);
    var i = items.indexOf(li);
    if (direction === 'up') {
      if (i === 0) return;
      list.insertBefore(items[i - 1], items[i + 1] || null);
    } else {
      if (i === items.length - 1) return;
      list.insertBefore(items[i + 1], li);
    }
    settleRank(list);
    var pressed = rankMoveBtn(li, direction);
    (pressed.disabled ? rankMoveBtn(li, direction === 'up' ? 'down' : 'up') : pressed).focus();
  }

  qsa('.rank-list', root).forEach(function (list) {
    var qid = list.getAttribute('data-question-id');
    if (Array.isArray(selections[qid])) orderRank(list, selections[qid]);
    else selections[qid] = rankOrder(list);
    var dragging = null;
    list.addEventListener('dragstart', function (ev) {
      if (readonly || commentMode || ev.target.tagName !== 'LI') {
        // Same guard, same Notice -- see the .choice-single wiring above.
        if (commentMode && !readonly && ev.target.tagName === 'LI') raiseLockedNotice();
        return;
      }
      dragging = ev.target;
      dragging.classList.add('dragging');
    });
    list.addEventListener('dragend', function () {
      if (readonly || !dragging) return;
      dragging.classList.remove('dragging');
      dragging = null;
      settleRank(list);
    });
    qsa('.rank-move', list).forEach(function (btn) {
      btn.addEventListener('click', function () {
        // Same guard, same Notice -- see the .choice-single wiring above.
        if (readonly || commentMode) {
          if (commentMode && !readonly) raiseLockedNotice();
          return;
        }
        moveRankRow(list, btn.closest('li'), btn.getAttribute('data-move'));
      });
    });
    list.addEventListener('dragover', function (ev) {
      if (readonly || !dragging) return;
      ev.preventDefault();
      var closest = { offset: -Infinity, el: null };
      qsa('li:not(.dragging)', list).forEach(function (li) {
        var box = li.getBoundingClientRect();
        var offset = ev.clientY - box.top - box.height / 2;
        if (offset < 0 && offset > closest.offset) closest = { offset: offset, el: li };
      });
      if (closest.el == null) list.appendChild(dragging); else list.insertBefore(dragging, closest.el);
    });
  });

  // A composer re-rendered by a push shows the images its draft still holds, as
  // the note loop below refills its text.
  qsa('div.thumb-row[data-images-for]', root).forEach(paintThumbRow);

  qsa('textarea[data-note-for]', root).forEach(function (ta) {
    var qid = ta.getAttribute('data-note-for');
    if (notes[qid]) ta.value = notes[qid];
    ta.addEventListener('input', function () {
      if (readonly) return;
      notes[qid] = ta.value;
      drafts.keep('note', qid, ta.value);
      reportActivity(ta);
    });
  });

  qsa('.btn-defer', root).forEach(function (btn) {
    var qid = btn.getAttribute('data-defer-for');
    // Re-apply the live flag to the freshly-rendered button, exactly as the
    // single/multi/note loops above re-apply theirs. Without this, an amend that
    // re-rendered the question showed an UNdeferred button while deferred[qid]
    // stayed set -- so the reviewer saw a question they had not deferred, and
    // Send reported it deferred anyway.
    btn.classList.toggle('active', !!deferred[qid]);
    btn.addEventListener('click', function () {
      // Same guard, same Notice -- see the .choice-single wiring above.
      if (readonly || commentMode) {
        if (commentMode && !readonly) raiseLockedNotice();
        return;
      }
      deferred[qid] = !deferred[qid];
      btn.classList.toggle('active', !!deferred[qid]);
      drafts.keep('defer', qid, deferred[qid]);
      updateQuestionsLeftPill();
      reportActivity(btn);
    });
  });

  // A block-level comment and an element-level click inside an html stage or a
  // mermaid diagram both target the one shared comment-form for their block, via
  // openCommentForm (declared above wireRoot, alongside the other anchor helpers
  // it is shared with).

  // src/render.mjs's commentButton emits exactly one shape now: the whole-block
  // "Add comment" affordance, on the two kinds ADR.md entry 28 leaves commentable.
  // The inline 'md' variant (a button injected after a markdown heading or list
  // item) went with the anchor kind behind it, and with it the editing/sent rules
  // added for that one button -- a whole-block comment is
  // deliberately additive, never an edit, since this codebase's own design lets
  // several separate remarks share one block anchor (removePendingComment's
  // comment, src/anchor.mjs, is keyed by entry id precisely for that).
  qsa('.comment-btn', root).forEach(function (btn) {
    var blockId = btn.getAttribute('data-block-id');
    btn.addEventListener('click', function () {
      if (readonly) return;
      openCommentForm(blockId, 'block', '', '', '', null);
    });
  });

  qsa('.comment-form', root).forEach(function (form) {
    var field = form.querySelector('input[type=text]');
    var draft = formDrafts[form.getAttribute('data-block-id')];
    if (draft && field && !field.disabled) {
      var queued = pendingComments.some(function (c) { return c.id === draft.editing; });
      field.value = draft.text;
      aimCommentForm(form, qsa('.comment-target', root).find(function (el) {
        return el.id === 'comment-target-' + form.getAttribute('data-block-id');
      }), Object.assign({}, draft, { editing: queued ? draft.editing : null }));
    }
    if (field) field.addEventListener('input', function () { if (!readonly) keepCommentForm(form); });
    form.addEventListener('submit', function addComment(ev) {
      if (ev) ev.preventDefault();
      if (readonly) return;
      var input = form.querySelector('input[type=text]');
      var text = (input.value || '').trim();
      var blockId = form.getAttribute('data-block-id');
      if (afterImageReads('comment:' + blockId, function () { addComment(null); })) return;
      // An image says something on its own: a comment needs words or an image.
      if (!text && !draftImages['comment:' + blockId]) return;
      var anchorKind = form.getAttribute('data-anchor-kind') || 'block';
      var anchorRef = form.getAttribute('data-anchor-ref') || '';
      var anchorLabel = form.getAttribute('data-anchor-label') || '';
      // A diagram node's anchor carries the generic domRef/hint
      // alongside its node-id ref -- see src/anchor.mjs's "design"
      // comment for why. Read regardless of anchorKind (harmless: only the
      // 'mermaid' branch below uses it), same as every other attribute here.
      var anchorDomRef = form.getAttribute('data-anchor-domref') || '';
      var anchor = anchorKind === 'dom' ? { kind: 'dom', ref: anchorRef, hint: anchorLabel }
        : anchorKind === 'mermaid' ? { kind: 'mermaid', ref: anchorRef, domRef: anchorDomRef, hint: anchorLabel }
        : { kind: 'block' };
      // A video comment's second, written by openCommentForm and present only
      // on a 'dom' anchor minted by a click on a video.
      var anchorTimeAttr = form.getAttribute('data-anchor-time');
      var anchorTime = anchorTimeAttr ? videoSecond(Number(anchorTimeAttr)) : null;
      if (anchorKind === 'dom' && anchorTime !== null) anchor.time = anchorTime;
      // A form reopened on an anchor that
      // already has a comment queued (openCommentForm's 'editing' argument
      // stamped data-editing-id when it did) REPLACES that entry's anchor/text
      // in place rather than pushing a second, independent one. Keyed by the
      // entry's own stable id (removePendingComment's own reasoning,
      // src/anchor.mjs), never by re-matching the anchor here -- the anchor a
      // submit reads off the form is exactly the one the reopen already
      // matched, and matching again would go wrong the moment two queued
      // comments ever shared an anchor (legal for a whole-block comment).
      var editingId = form.getAttribute('data-editing-id');
      var editing = editingId ? pendingComments.find(function (c) { return String(c.id) === editingId; }) : null;
      // The images on the form go with the comment, an edit's included: the form
      // was refilled with the entry's own when it reopened (openCommentForm).
      var images = takeDraftImages('comment:' + blockId);
      if (editing) {
        editing.anchor = anchor;
        editing.text = text;
        editing.images = images;
      } else {
        pendingComments.push({ id: nextPendingId++, blockId: blockId, anchor: anchor, text: text, images: images });
      }
      reportActivity(form);
      // The whole layer is re-rendered rather than one pin appended, so the
      // provisional numbers stay consistent as more comments queue up behind this
      // one; refreshPins rebuilds the list entries the same way, so editing in
      // place cannot also leave a stray second entry for the same queue item.
      refreshPins(document);
      // Chat-style order (the Tray, CONTEXT.md): the list is meant to follow the
      // newest entry, same as an ordinary chat input -- with the list capped at
      // three items (src/styles.mjs), the 4th queued comment already overflows,
      // and with no
      // scroll the reviewer types, the input clears, and the new entry lands
      // below the fold with nothing on screen to say so. '.comment-list-wrap'
      // is the ONE element that actually scrolls ('overflow-y: auto') --
      // '.comment-list' itself only grows -- and only the Tray ever has one at
      // all (an ordinary block's own commentArea renders no wrap), so this is
      // a no-op everywhere else. 'scrollTop = scrollHeight' is the plain
      // no-animation floor, same idiom 'back-to-top' (elsewhere in this file)
      // already uses for the identical reason (QUIRKS.md: 'scrollTo' can be a
      // silent no-op the stand-in and a real browser alike would never catch
      // through a 'try/catch').
      var queuedList = document.querySelector('div#comment-list-' + blockId);
      var queuedWrap = queuedList && queuedList.closest && queuedList.closest('.comment-list-wrap');
      if (queuedWrap) queuedWrap.scrollTop = queuedWrap.scrollHeight;
      input.value = '';
      form.removeAttribute('data-editing-id');
      form.classList.remove('open');
      keepCommentForm(form);
      var targetEl = document.querySelector('div#comment-target-' + blockId);
      if (targetEl) targetEl.classList.remove('open');
    });
  });

  // --- element-level anchoring inside an html stage ---------------
  //
  // Nothing to wire here, on purpose: previously, this loop reached into
  // every '.html-stage' frame under 'root' the moment its (real or placeholder)
  // 'contentDocument' became reachable, keyed on document identity to survive
  // the about:blank-then-real-srcdoc swap (see git history for that guard's own
  // reasoning). 'allow-same-origin' is dropped now, so 'contentDocument' is not
  // reachable AT ALL from here any more -- and does not need to be: the stage's
  // OWN agent script (injected by src/render.mjs) posts 'ready' the moment it
  // has attached its own listeners, and this file's single, page-level
  // 'window.addEventListener('message', ...)' (declared once, well above
  // wireRoot -- see its own comment) reacts to that regardless of which root a
  // stage arrived under or when. So a push that inserts a fresh html block needs
  // no anchoring-specific step here at all; wireMermaidBlock below still does,
  // since a mermaid diagram renders into THIS document and has no navigation
  // event of its own to announce readiness with.

  // Bind the Pull-out on every html stage under
  // this root. Unlike the anchoring wiring above there IS something to do here --
  // the control sits in the frame's corner in THIS document, outside the iframe,
  // so it needs no message from the stage to become bindable.
  qsa('.html-block', root).forEach(function (section) { wireStagePullOut(section); });

  wirePageDomPins(root);

  // Last, so it measures a root the rest of this pass has finished with. A no-op
  // on a detached push subtree (see its own comment) -- the fold a push brings in
  // simply keeps the server's marking, which is the conservative half of the
  // valve rather than a second code path.
  dropSettledFolds(root);

  } // end wireRoot

  wireRoot(document);
  refreshStrips();

  // The fold's two gestures, both delegated from the document: a control can
  // arrive at any time (a round pushed over SSE, a round re-rendered by a
  // submit), and one page-scoped listener covers every one of them without a
  // second wiring pass per root.
  //
  // Live in readonly and on a sent round alike, deliberately and by the same
  // reasoning the Pull-out is (the disable loops carve both out
  // by class): a settled round is precisely where someone re-reads the context,
  // and an archive reader is exactly who cannot ask for the rest of the text any
  // other way. Live in comment mode too -- the reviewer may need to read what
  // the clip hides before they can comment on it -- which is why '.fold-toggle'
  // is listed in ANCHOR_CHROME_SELECTOR above: the control is chrome this page
  // drew, so the generic click-to-anchor gesture must mint nothing on it, the
  // same carve-out '.card-head' and '.context-tools' get.
  document.addEventListener('click', function (ev) {
    var btn = ev.target && ev.target.closest && ev.target.closest('.fold-toggle');
    if (!btn) return;
    var item = btn.parentElement;
    if (item) setFoldState(item, !item.classList.contains('folded'));
  });

  // A stage's Show full height bar (ADR.md entry 119; toggleStageFold above),
  // delegated for the same reason and live in the same places: readonly, a
  // sent round and comment mode alike, since opening a mock to read it records
  // nothing. '.stage-fold' is in ANCHOR_CHROME_SELECTOR, so in comment mode the
  // click opens the stage and mints no anchor.
  document.addEventListener('click', function (ev) {
    var btn = ev.target && ev.target.closest && ev.target.closest('.stage-fold-toggle');
    if (!btn) return;
    var block = btn.closest('.html-block');
    if (block) toggleStageFold(block);
  });

  // --- Download round: a round saved as one HTML file, sent or not, and one
  // mock or diagram saved alone from its Pull-out ---------------------------
  //
  // Two kinds of file (ADR.md entry 154; src/round-export.mjs holds the pure
  // half of both). A question round's, and one diagram's, is made here from the
  // round as drawn, so a diagram is already SVG and the file carries no engine.
  // The copy is the round's own markup with every control and pin taken out, its
  // answers written as text, its images inlined as data: URLs and its stages
  // script-free: each mock is its srcdoc with every script removed, in a frame
  // sandboxed with no allow-scripts, as tall as the stage last reported itself.
  // The file's own policy admits no script at all. Its diagrams are drawn again
  // in the light palette, since a file is printed.
  //
  // A mock saved alone, from its Pull-out or as the one mock of a round drawn
  // full page, is the mock's own page instead (downloadMock): its source as its
  // stage holds it, its scripts kept, under a policy that admits no file on the
  // reader's disk, with the diagram library's text written in where the mock
  // draws a diagram.
  var EXPORT_CSS = "\nbody.round-export { min-height: 0; padding: 40px 24px; background: var(--bg); -webkit-print-color-adjust: exact; print-color-adjust: exact; }\nbody.round-export::before { display: none; }\n.export-doc { max-width: 1065px; margin: 0 auto; }\n.export-head { padding-bottom: 20px; border-bottom: 1px solid var(--hairline-2); margin-bottom: 28px; }\n.export-from { font-size: 11px; font-weight: 600; letter-spacing: 0.1em; text-transform: uppercase; color: var(--muted); margin-bottom: 10px; }\n.export-title { font-size: 22px; font-weight: 650; margin: 0 0 6px; letter-spacing: -0.01em; }\n.export-meta { font-size: 13px; color: var(--muted); display: flex; gap: 14px; flex-wrap: wrap; }\n.export-meta b { color: var(--ink-2); font-weight: 600; }\n.export-section { font-size: 15px; font-weight: 650; margin: 36px 0 14px; display: flex; align-items: center; gap: 10px; break-after: avoid; }\n.export-section::after { content: \"\"; flex: 1; height: 1px; background: var(--hairline-2); }\n.export-decisions { width: 100%; border-collapse: separate; border-spacing: 0; table-layout: fixed; font-size: 13px;\n  background: var(--panel); border: 1px solid var(--hairline); border-radius: var(--r-card); overflow: hidden; }\n.export-decisions th, .export-decisions td { text-align: left; vertical-align: top; padding: 12px 16px; border-bottom: 1px solid var(--hairline); overflow-wrap: anywhere; }\n.export-decisions tr:last-child td { border-bottom: none; }\n.export-decisions th { background: var(--panel-2); font-size: 11px; font-weight: 600; letter-spacing: 0.06em; text-transform: uppercase; color: var(--muted); }\n.export-decisions th:first-child { width: 40%; }\n.export-q { color: var(--ink-2); }\n.export-pick { font-weight: 650; color: var(--ink); white-space: pre-wrap; }\n.export-note { color: var(--muted); font-style: italic; white-space: pre-wrap; }\n.export-empty { color: var(--muted); }\n.export-round { gap: 16px; }\n.export-round .round-history .block, .export-round .block { background: var(--panel); }\n.export-round .folded > .fold-body { max-height: none; overflow: visible; -webkit-mask-image: none; mask-image: none; }\n.export-round .card-choice { cursor: default; opacity: 1; }\n.export-round .opt-check { display: none; }\n.export-round .card-choice.selected, .export-round .variant-card.selected { border-color: var(--good); background: var(--good-soft); box-shadow: inset 3px 0 0 var(--good); }\n.export-round .card-choice.selected .opt-label::before, .export-round .variant-card.selected .opt-label::before { content: \"\\2713  \"; color: var(--good); }\n.export-unsent-note { margin: 0 0 24px; padding: 10px 14px; font-size: 13.5px; color: var(--ink); background: var(--panel-2);\n  border: 1.5px solid var(--ink-2); border-radius: var(--r-md); }\n.export-unsent .card-choice.selected, .export-unsent .variant-card.selected { border: 1px dashed var(--ink-2); background: var(--panel-2); box-shadow: none; }\n.export-unsent .card-choice.selected .opt-label::before, .export-unsent .variant-card.selected .opt-label::before { color: var(--ink-2); }\n.export-unsent .card-choice.selected .opt-label::after, .export-unsent .variant-card.selected .opt-label::after { content: \" \\00b7  picked, unsent\"; white-space: pre;\n  font-weight: 500; color: var(--muted); }\n.export-unsent .answer-status[data-status] { background: var(--panel-2); color: var(--muted); }\n.export-unsent .answer-status[data-status]::after { content: \", unsent\"; }\n.export-round .export-text { white-space: pre-wrap; font-size: 13px; color: var(--ink); background: var(--panel-2); border: 1px solid var(--hairline);\n  border-radius: var(--r-md); padding: 12px 14px; }\n.export-round .export-note-box { font-size: 12.5px; color: var(--ink-2); background: var(--accent-soft); border: 1px solid var(--hairline);\n  border-radius: var(--r-sm); padding: 8px 12px; white-space: pre-wrap; }\n.export-round .export-note-tag { display: block; font-weight: 650; font-size: 10.5px; letter-spacing: 0.06em; text-transform: uppercase; color: var(--muted); margin-bottom: 3px; }\n.export-round .html-stage { max-height: none; }\n.export-round .export-missing { color: var(--muted); font-style: italic; font-size: 12.5px; }\n.export-round .comment-list { display: block; }\n@media print {\n  body.round-export { padding: 0; background: #fff; }\n  .export-unsent-note { break-after: avoid; }\n  .export-round .block { box-shadow: none; }\n  .export-round .block, .export-round .question-block, .export-round .card-choice, .export-round .variant-card,\n  .export-round .stage-wrap, .export-round pre.mermaid, .export-round .comment-item, .export-decisions tr,\n  .export-round p, .export-round li, .export-round tr, .export-round .export-text, .export-round .export-note-box { break-inside: avoid; }\n  .export-round .card-head, .export-round .question-prompt { break-after: avoid; }\n  .export-round pre.mermaid svg { max-height: 960px; }\n  .export-round pre:not(.mermaid) { height: auto !important; max-height: none; overflow: visible; white-space: pre-wrap; overflow-wrap: anywhere; }\n  .export-round .stage-wrap { container-type: inline-size; }\n  .export-round .export-frame { break-inside: avoid; }\n  @supports (width: 1cqw) and (rotate: atan2(1px, 1px)) {\n    .export-round .export-fit { --export-fit: min(var(--export-scale), tan(atan2(100cqw, var(--export-w))));\n      height: calc(var(--export-h) * var(--export-fit)); overflow: hidden; }\n    .export-round .export-fit > iframe.html-stage { width: var(--export-w); max-width: none;\n      transform: scale(var(--export-fit)); transform-origin: 0 0; }\n  }\n}\n";
  var EXPORT_MERMAID_VARS = {"darkMode":false,"background":"transparent","fontFamily":"Inter, -apple-system, BlinkMacSystemFont, system-ui, sans-serif","fontSize":"13px","primaryColor":"#f5f6fb","primaryTextColor":"#171c2a","primaryBorderColor":"#3251c9","secondaryColor":"#e2e6f0","tertiaryColor":"#ffffff","lineColor":"#515c76","textColor":"#3c4459","mainBkg":"#f5f6fb","nodeBorder":"#3251c9","clusterBkg":"rgba(50, 81, 201, 0.06)","clusterBorder":"rgba(0, 0, 0, 0.18)","edgeLabelBackground":"#ffffff"};
  var decisionRows = function decisionRows(questions, answers) {
  return (questions || []).map(function (q) {
    var a = (answers && answers[q.id]) || null;
    var pick;
    if (!a || a.status === 'unanswered') pick = 'No answer';
    else if (a.status === 'deferred') pick = 'Deferred';
    else if (Array.isArray(a.choice)) {
      pick = q.widget === 'rank'
        ? a.choice.map(function (label, i) { return (i + 1) + '. ' + label; }).join(', ')
        : a.choice.join(', ');
    } else pick = typeof a.choice === 'string' && a.choice ? a.choice : 'No answer';
    return { question: String(q.prompt || ''), pick: pick, note: a && typeof a.note === 'string' ? a.note : '' };
  });
};
  var exportDate = function exportDate(iso) {
  var d = new Date(iso);
  if (!iso || isNaN(d.getTime())) return '';
  var pad = function (n) { return (n < 10 ? '0' : '') + n; };
  return d.getFullYear() + '-' + pad(d.getMonth() + 1) + '-' + pad(d.getDate());
};
  var exportFileName = function exportFileName(title, n, part) {
  var slug = String(title || '').toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 60).replace(/-+$/, '');
  var tail = String(part || '').toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '');
  return (slug || 'board') + '-round-' + n + (tail ? '-' + tail : '') + '.html';
};
  var exportDocument = function exportDocument(o) {
  var esc = function (s) {
    return String(s == null ? '' : s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
  };
  var roundName = 'Round ' + o.roundN;
  var subtitle = o.roundTitle && o.roundTitle !== o.title ? ' · ' + esc(o.roundTitle) : '';
  var rows = (o.rows || []).map(function (r) {
    return '<tr><td class="export-q">' + esc(r.question) + '</td><td class="export-pick">' + esc(r.pick)
      + '</td><td class="export-note">' + esc(r.note) + '</td></tr>';
  }).join('');
  var draft = !!o.unsent && !o.only && !!rows;
  var decisions = rows
    ? '<table class="export-decisions"><thead><tr><th>Question</th><th>' + (draft ? 'Pick, unsent' : 'Pick') + '</th><th>Note</th></tr></thead><tbody>' + rows + '</tbody></table>'
    : '<p class="export-empty">This round asked no questions.</p>';
  var sent = o.only ? '<span>' + esc(o.only) + '</span>'
    : draft ? '<span><b>Not sent</b></span>'
    : o.sentDate ? '<span>Sent <b>' + esc(o.sentDate) + '</b></span>' : '';
  var body = o.only ? ''
    : '<h2 class="export-section">' + (draft ? 'Picks so far, not sent' : 'Decisions') + '</h2>\n' + decisions + '\n'
      + '<h2 class="export-section">Round content</h2>\n';
  return '<!DOCTYPE html>\n<html lang="en" data-theme="light">\n<head>\n<meta charset="utf-8">\n'
    + '<meta http-equiv="Content-Security-Policy" content="default-src \'none\'; style-src \'unsafe-inline\'; img-src data:; font-src data:; media-src data:">\n'
    + '<meta name="viewport" content="width=device-width, initial-scale=1">\n'
    + '<title>' + esc(o.title) + ', ' + roundName + (o.only ? ', ' + esc(o.only).toLowerCase() : '') + '</title>\n'
    + '<style>\n' + String(o.css || '').replace(/</g, '\\3c ') + '\n</style>\n'
    + '<style>\n' + o.exportCss + '\n</style>\n</head>\n'
    + '<body class="round-export">\n<main class="export-doc">\n'
    + (draft ? '<p class="export-unsent-note"><b>Not sent:</b> these picks are a draft, not a decision.</p>\n' : '')
    + '<header class="export-head"><div class="export-from">From claude-board</div><h1 class="export-title">' + esc(o.title) + '</h1>'
    + '<div class="export-meta"><span><b>' + roundName + '</b>' + subtitle + '</span>' + sent + '</div></header>\n'
    + body
    + '<section class="round round-current export-round' + (draft ? ' export-unsent' : '') + '">\n' + o.contentHtml + '\n</section>\n'
    + '</main>\n</body>\n</html>\n';
};
  var PRINT_PAGE_H = 960;
  var printScale = function printScale(height) {
  return height > PRINT_PAGE_H ? PRINT_PAGE_H / height : 1;
};
  var stageOwnSource = function stageOwnSource(srcdoc, marginReset) {
  var text = String(srcdoc == null ? '' : srcdoc);
  var open = '<' + 'script', close = '</' + 'script>';
  if (text.slice(0, marginReset.length) !== marginReset) return null;
  var from = marginReset.length, at = from, engine = null;
  function takes(s) {
    if (text.slice(at, at + s.length) !== s) return false;
    at += s.length;
    return true;
  }
  if (takes(open + ' src="')) {
    var name = (/^mermaid-[0-9a-f]{16}\.js/.exec(text.slice(at, at + 27)) || [''])[0];
    at += name.length;
    if (name && takes('">' + close + open + ">(function () {\n  var CB = 'cb-stage', pending")) {
      var end = text.indexOf(close, at);
      if (end < 0) return null;
      engine = name;
      from = end + close.length;
    } else if (name) {
      return null;
    }
  }
  var to = text.lastIndexOf(open + ">(function () {\n  var CB = 'cb-stage';\n");
  if (to < from) return null;
  return { html: text.slice(from, to), engine: engine };
};
  var mockDocument = function mockDocument(html, engineSource, marginReset) {
  if (engineSource && /<\/?script/i.test(engineSource)) throw new Error('the diagram library holds a script tag and cannot be written into a file');
  return '<!DOCTYPE html>\n<meta charset="utf-8">\n'
    + '<meta http-equiv="Content-Security-Policy" content="default-src \'unsafe-inline\' https: data: blob:">\n'
    + marginReset + '\n'
    + (engineSource ? '<' + 'script>' + engineSource + '</' + 'script>\n' : '')
    + String(html == null ? '' : html);
};
  var STAGE_MARGIN_RESET = "<style>html,body{margin:0;padding:0}</style>";
  // Everything in a round that is a control or a pin rather than what the round
  // said. The round's chip line goes too: the file's own head names the round.
  var EXPORT_DROP = '.round-chips, .round-end, .comment-btn, .comment-form, .comment-target, .pin-layer, '
    + '.pull-out, .stage-fold, .fold-toggle, .btn-defer, .rank-grip, .rank-moves, .question-picks, .note-head, '
    + '.paste-hint, .thumb-remove, .strip-bar, .copy-btn, '
    + 'script, noscript, source, object, embed, base, meta';
  var nextExportDiagramId = 0;

  // The page's stylesheet as text. A sheet the page may not read back (a
  // file: archive's sibling, where the control is hidden) gives nothing.
  function pageCssText() {
    return [].slice.call(document.styleSheets).map(function (sheet) {
      try { return [].slice.call(sheet.cssRules).map(function (r) { return r.cssText; }).join('\n'); } catch (e) { return ''; }
    }).join('\n');
  }

  // No inline handler and no javascript: URL survives into the file.
  function stripActiveAttributes(root) {
    qsa('*', root).forEach(function (el) {
      [].slice.call(el.attributes).forEach(function (a) {
        if (/^on/i.test(a.name) || /^\s*javascript:/i.test(a.value)) el.removeAttribute(a.name);
      });
    });
  }

  // A stage's srcdoc with every script, and everything else that acts, taken out.
  function scriptFreeHtml(html) {
    var doc = new DOMParser().parseFromString(html, 'text/html');
    qsa('script, noscript, object, embed, base, meta[http-equiv]', doc).forEach(function (el) { el.remove(); });
    stripActiveAttributes(doc);
    return '<!DOCTYPE html>' + doc.documentElement.outerHTML;
  }

  // 'orig' as drawn on the page, copied into 'copy' as a data: URL of its pixels.
  // An image the page may not read back (one off another host, which the page's
  // policy does not even load) is named in its place, so the file asks nothing
  // of the network.
  // A lazy image the reader never scrolled to is loaded first.
  async function inlineImage(orig, copy) {
    copy.removeAttribute('srcset');
    copy.removeAttribute('loading');
    if (!orig.complete || !orig.naturalWidth) {
      orig.loading = 'eager';
      try { await orig.decode(); } catch (e) { /* broken or refused: named below */ }
    }
    var src = orig.currentSrc || orig.getAttribute('src') || '';
    var data = /^data:/i.test(src) ? src : null;
    if (!data && orig.complete && orig.naturalWidth) {
      try {
        var canvas = document.createElement('canvas');
        canvas.width = orig.naturalWidth;
        canvas.height = orig.naturalHeight;
        canvas.getContext('2d').drawImage(orig, 0, 0);
        data = canvas.toDataURL('image/png');
      } catch (e) { data = null; }
    }
    if (data) { copy.setAttribute('src', data); return; }
    var note = document.createElement('span');
    note.className = 'export-missing';
    note.textContent = 'Image not included' + (orig.alt ? ': ' + orig.alt : '');
    copy.replaceWith(note);
  }

  // Each diagram's source drawn again in the light palette, through the one
  // queue every mermaid pass shares; null where a diagram cannot be, which
  // keeps the copy of what the page drew.
  function exportDiagramSvgs(nodes) {
    return queueMermaidTask(async function () {
      var out = nodes.map(function () { return null; });
      var sources = nodes.map(function (n) { return mermaidSourceByBlock && mermaidSourceByBlock.has(n) ? mermaidSourceByBlock.get(n) : null; });
      if (!sources.some(Boolean)) return out;
      try {
        var engine = await ensureMermaidEngine();
        engine.initialize({ startOnLoad: false, theme: 'base', themeVariables: EXPORT_MERMAID_VARS });
        for (var i = 0; i < sources.length; i++) {
          if (!sources[i]) continue;
          try { out[i] = (await engine.render('cb-export-diagram-' + (nextExportDiagramId++), sources[i])).svg; } catch (e) { out[i] = null; }
        }
      } catch (e) { /* no engine: the copies of what the page drew stay */ }
      return out;
    });
  }

  // The round's markup, made into the file's content. With 'only', an element
  // inside 'section', the content is that element's copy alone.
  async function exportRoundContent(section, only) {
    if (only) only.setAttribute('data-export-only', '');
    var copy = section.cloneNode(true);
    if (only) only.removeAttribute('data-export-only');
    // Paired by position before anything in the copy moves.
    var pairs = function (sel) {
      var a = qsa(sel, section), b = qsa(sel, copy);
      return a.map(function (el, i) { return [el, b[i]]; }).filter(function (p) { return p[1]; });
    };
    var images = pairs('img');
    var frames = pairs('iframe');
    var diagrams = pairs('pre.mermaid');
    var fields = pairs('textarea');

    fields.forEach(function (p) {
      var value = p[0].value || '';
      var inNote = !!p[1].closest('.note-field');
      if (inNote && !value.trim()) { p[1].remove(); return; }
      var box = document.createElement('div');
      box.className = inNote ? 'export-note-box' : 'export-text';
      if (inNote) {
        var tag = document.createElement('span');
        tag.className = 'export-note-tag';
        tag.textContent = 'Note';
        box.appendChild(tag);
      }
      box.appendChild(document.createTextNode(value || (inNote ? '' : 'No answer')));
      p[1].replaceWith(box);
    });

    frames.forEach(function (p) {
      var srcdoc = p[0].getAttribute('srcdoc');
      if (srcdoc == null) {
        var missing = document.createElement('p');
        missing.className = 'export-missing';
        missing.textContent = 'This mock was not loaded on the page, so the file does not carry it.';
        p[1].replaceWith(missing);
        return;
      }
      var reported = p[0].__cbStageContentH;
      var height = Math.ceil(reported > 0 ? reported + STAGE_FRAME_EDGE : (p[0].getBoundingClientRect().height || 320));
      var width = Math.round(p[0].getBoundingClientRect().width) || 0;
      var frame = document.createElement('iframe');
      frame.className = 'html-stage';
      frame.setAttribute('sandbox', '');
      frame.setAttribute('title', 'Mock');
      frame.setAttribute('srcdoc', scriptFreeHtml(srcdoc));
      frame.style.height = height + 'px';
      // A mock taller than a printed page prints at the board's width, so it lays
      // out as it was drawn, scaled into one page (EXPORT_CSS's print half). Any
      // other prints as the file shows it.
      var holder = document.createElement('div');
      holder.className = 'export-frame';
      holder.appendChild(frame);
      var scale = printScale(height);
      if (width && scale < 1) {
        holder.classList.add('export-fit');
        holder.style.setProperty('--export-w', width + 'px');
        holder.style.setProperty('--export-h', height + 'px');
        holder.style.setProperty('--export-scale', String(scale));
      }
      p[1].replaceWith(holder);
    });

    var svgs = await exportDiagramSvgs(diagrams.map(function (p) { return p[0]; }));
    diagrams.forEach(function (p, i) {
      if (svgs[i]) p[1].innerHTML = svgs[i];
      p[1].removeAttribute('style');
    });

    await Promise.all(images.map(function (p) { return inlineImage(p[0], p[1]); }));

    qsa(EXPORT_DROP, copy).forEach(function (el) { el.remove(); });
    // Buttons become plain boxes: an option is a record here, not a control.
    qsa('button', copy).forEach(function (btn) {
      var box = document.createElement('div');
      box.className = btn.className;
      while (btn.firstChild) box.appendChild(btn.firstChild);
      btn.replaceWith(box);
    });
    qsa('details', copy).forEach(function (d) { d.setAttribute('open', ''); });
    qsa('.folded, .stage-folded, .stage-opened, .stage-scrolls, .strip-viewing, .strip-before-measuring', copy).forEach(function (el) {
      el.classList.remove('folded', 'stage-folded', 'stage-opened', 'stage-scrolls', 'strip-viewing', 'strip-measuring', 'strip-before-measuring');
    });
    qsa('.note-field', copy).forEach(function (field) {
      if (!field.textContent.trim() && !field.querySelector('img')) field.remove();
    });
    qsa('[draggable], [tabindex], [aria-disabled]', copy).forEach(function (el) {
      el.removeAttribute('draggable');
      el.removeAttribute('tabindex');
      el.removeAttribute('aria-disabled');
    });
    stripActiveAttributes(copy);
    if (!only) return copy.innerHTML;
    var one = copy.querySelector('[data-export-only]');
    one.removeAttribute('data-export-only');
    return one.outerHTML;
  }

  // 'html' handed to the browser to save as 'name'. A round's file holds no
  // script and is a page for a minute. 'ownPage' is a mock's own file, which
  // runs scripts: its blob is typed as plain bytes, so a browser sent to the
  // blob's address saves it and never draws it at the board's origin, where
  // its script would act as the reader; the name still makes the file a page.
  // It lives a few seconds, enough for the save to begin, and is not dropped
  // at the click, which has cancelled the save in Safari.
  function saveHtmlFile(name, html, ownPage) {
    var url = URL.createObjectURL(new Blob([html], { type: ownPage ? 'application/octet-stream' : 'text/html;charset=utf-8' }));
    var a = document.createElement('a');
    a.href = url;
    a.download = name;
    // Never put in the page: its click would reach the page's own listeners.
    a.click();
    setTimeout(function () { URL.revokeObjectURL(url); }, ownPage ? 4000 : 60000);
  }

  // A stage the reader never scrolled to has reported no height: the browser
  // lays out no frame it does not show. Each is asked for one, and asked
  // again while it has not answered, since a frame just shown can measure
  // before its new size reaches it and answer nothing; one that never does
  // keeps the box it has.
  async function askStageHeights(section) {
    var unheard = function (frame) { return !(frame.__cbStageContentH > 0); };
    var asked = qsa('iframe.html-stage', section).filter(unheard);
    for (var i = 0; i < 10 && asked.some(unheard); i++) {
      asked.filter(unheard).forEach(function (frame) { postToStage(frame, { type: 'height' }); });
      await new Promise(function (done) { setTimeout(done, 30); });
    }
  }

  // A round not yet sent has no stored answer: its picks so far are this tab's
  // own, read as a Send would post them.
  function picksSoFar(questions) {
    var answers = {};
    questions.forEach(function (q) {
      var result = currentAnswer(q.id, q.widget);
      answers[q.id] = { status: answerStatus(q.id, result), choice: result.choice, note: notes[q.id] || '' };
    });
    return answers;
  }

  var MOCK_UNLOADED_NOTE = 'This mock did not load, so nothing was saved. Press again to retry, or reload the page.';
  var MOCK_UNREAD_NOTE = 'This page is older than the board that sent this mock, so nothing was saved. Reload the page, then press again.';
  var LIBRARY_UNREAD_NOTE = 'The board could not hand over the diagram library, so nothing was saved. Press again to retry.';
  var SAVE_FAILED_NOTE = 'Nothing was saved. Press again to retry, or reload the page.';

  // A save that cannot be made, with the words the reader is shown for it
  // (saveBehind).
  function saveFailure(note, why) {
    var e = new Error(why);
    e.cbNote = note;
    return e;
  }

  // One mock saved as its own page, named 'name': the source the board holds in
  // 'frame', the mock's stage, less what the board wrote around it. Where the
  // board lent that stage the diagram library, the library's text is read from
  // the board's own copy beside the page, under the name the stage itself
  // carries, and written into the file, so the saved page draws its diagrams
  // with no connection. There is no second-best file: a stage this tab does not
  // hold, a stage it holds and cannot read, or a library the board does not
  // hand over, saves nothing and says so (saveBehind). A stage that cannot be
  // read is one a newer build of the board wrote for a tab left open across
  // its upgrade (stageOwnSource), which a reload mends. Neither does a file:
  // archive save, which reads nothing.
  async function downloadMock(frame, name) {
    if (readonly) return;
    var srcdoc = frame ? frame.getAttribute('srcdoc') : null;
    if (!srcdoc) throw saveFailure(MOCK_UNLOADED_NOTE, 'this mock is not loaded on the page');
    var own = stageOwnSource(srcdoc, STAGE_MARGIN_RESET);
    if (!own) throw saveFailure(MOCK_UNREAD_NOTE, 'this page cannot tell this mock from what the board wrote around it');
    var engine = null;
    if (own.engine) {
      try {
        var res = await fetch(own.engine);
        if (!res.ok) throw new Error('status ' + res.status);
        engine = await res.text();
      } catch (e) {
        throw saveFailure(LIBRARY_UNREAD_NOTE, 'the diagram library could not be read: ' + (e && e.message));
      }
    }
    saveHtmlFile(name, mockDocument(own.html, engine, STAGE_MARGIN_RESET), true);
  }

  // A round drawn full page is one mock: its file is that mock's own page. A
  // stage the round holds empty (a push sent it held, or the page was served
  // with this round off screen and its fill is out or failed) is read first, as
  // a Pull-out pressed on it does (pullOutHeldStage); one still held after that
  // saves nothing, or says in the round's file that it was not loaded. A strip's
  // viewer hides every screen but one, and a hidden stage has no width to
  // report or print at, so its screens are laid out unseen while the file is
  // made ('.strip-measuring'). A Before the reader left closed lays nothing
  // out either, so it is opened unseen for as long ('.strip-before-measuring'),
  // and closed again after unless the reader opened it meanwhile, which takes
  // the mark off it.
  async function downloadRound(section) {
    var n = Number(section.getAttribute('data-round'));
    if (section.querySelector('iframe.html-stage[data-held]')) await fillHeldStages();
    if (isPageRound(blocksOfRound(n))) {
      await downloadMock(section.querySelector('iframe.html-stage'), exportFileName(board.title, n));
      return;
    }
    var strips = qsa('.strip-viewing', section);
    var closed = qsa('details.strip-before:not([open])', section);
    strips.forEach(function (strip) { strip.classList.add('strip-measuring'); });
    closed.forEach(function (before) { before.classList.add('strip-before-measuring'); before.open = true; });
    try {
      await saveRoundFile(section, n);
    } finally {
      strips.forEach(function (strip) { strip.classList.remove('strip-measuring'); });
      closed.forEach(function (before) {
        if (!before.classList.contains('strip-before-measuring')) return;
        before.open = false;
        before.classList.remove('strip-before-measuring');
      });
    }
  }

  async function saveRoundFile(section, n) {
    await askStageHeights(section);
    var round = (board.rounds || []).find(function (r) { return r.n === n; }) || {};
    var questions = questionBlocks({ blocks: (board.blocks || []).filter(function (b) { return b.round === n; }) });
    var unsent = section.getAttribute('data-round-status') !== 'sent';
    var html = exportDocument({
      title: board.title || '',
      roundN: n,
      roundTitle: round.title || '',
      unsent: unsent,
      sentDate: exportDate(round.sentAt),
      rows: decisionRows(questions, unsent ? picksSoFar(questions) : board.answers || {}),
      css: pageCssText(),
      exportCss: EXPORT_CSS,
      contentHtml: await exportRoundContent(section),
    });
    saveHtmlFile(exportFileName(board.title, n), html);
  }

  // One mock or diagram saved alone: 'only' is its holder inside 'block', the
  // block its Pull-out was opened from, and 'kind' says which it is. A mock is
  // saved as its own page, a diagram as the picture the page drew.
  async function downloadArtifact(block, only, kind, blockId) {
    var section = block.closest('.round');
    var n = Number(section && section.getAttribute('data-round'));
    if (kind === 'mock') {
      await downloadMock(only.querySelector('iframe.html-stage'), exportFileName(board.title, n, kind + '-' + blockId));
      return;
    }
    var round = (board.rounds || []).find(function (r) { return r.n === n; }) || {};
    var html = exportDocument({
      title: board.title || '',
      roundN: n,
      roundTitle: round.title || '',
      only: 'One diagram',
      css: pageCssText(),
      exportCss: EXPORT_CSS,
      contentHtml: await exportRoundContent(block, only),
    });
    saveHtmlFile(exportFileName(board.title, n, kind + '-' + blockId), html);
  }

  // What a Download that saved nothing says, on the control itself: 'note' as
  // the control's label and in a note under it, on screen, or with no note what
  // the control said before (sayOnHeldStage's way, for a Pull-out). The note
  // takes no pointer and a screen reader skips it, since the control's own
  // label says the same words. It goes at the control's next press, when the
  // lens the control sits in closes, and for the top strip's control when the
  // reader flips to another round (goToRound).
  function sayByDownload(btn, note) {
    var shown = btn.querySelector('.download-note');
    var was = btn.__cbDownloadLabel;
    function put(name, value) {
      if (value == null) btn.removeAttribute(name); else btn.setAttribute(name, value);
    }
    if (!note) {
      if (shown) shown.replaceWith();
      if (was) { put('title', was.title); put('aria-label', was.label); btn.__cbDownloadLabel = null; }
      return;
    }
    if (!was) btn.__cbDownloadLabel = { title: btn.getAttribute('title'), label: btn.getAttribute('aria-label') };
    put('title', note);
    put('aria-label', note);
    if (!shown) {
      shown = document.createElement('span');
      shown.className = 'download-note';
      shown.setAttribute('aria-hidden', 'true');
      btn.appendChild(shown);
    }
    shown.textContent = note;
    var lens = btn.closest('dialog');
    if (lens && !btn.__cbDownloadClears) {
      btn.__cbDownloadClears = true;
      lens.addEventListener('close', function () { sayByDownload(btn, null); });
    }
  }

  // 'btn' is off while its file is made, so a second press saves no second one.
  // A save that fails leaves the control live again and saying so.
  function saveBehind(btn, saving) {
    btn.disabled = true;
    sayByDownload(btn, null);
    saving.then(function () { btn.disabled = false; }, function (e) {
      if (window.console) console.error('Download failed', e);
      btn.disabled = false;
      sayByDownload(btn, (e && e.cbNote) || SAVE_FAILED_NOTE);
    });
  }

  // Pull-out's Download, in either lens's bar.
  function lensDownload(btn, block, only, kind, blockId) {
    if (readonly || btn.disabled || !block || !only) return;
    saveBehind(btn, downloadArtifact(block, only, kind, blockId));
  }

  // Delegated, so a round that arrives over a push needs no wiring. The top
  // strip's control saves the round in view.
  document.addEventListener('click', function (ev) {
    var btn = ev.target && ev.target.closest && ev.target.closest('button.round-download');
    if (!btn || readonly || btn.disabled) return;
    var section = btn.closest('.round') || document.querySelector('.round.round-current');
    if (!section) return;
    saveBehind(btn, downloadRound(section));
  });

  // A Before opened unseen to be measured still looks closed, so a click on it
  // asks to open it: it stays open, is shown at once, and is left open when
  // the measure ends (downloadRound).
  document.addEventListener('click', function (ev) {
    var summary = ev.target && ev.target.closest ? ev.target.closest('summary') : null;
    var before = summary && summary.parentElement;
    if (!before || !before.classList.contains('strip-before-measuring')) return;
    ev.preventDefault();
    before.classList.remove('strip-before-measuring');
  });

  // Keyboard focus reaching into the clipped part opens the fold: a Tab that
  // lands on a link below the fade would otherwise leave the reviewer's focus
  // on something they cannot see, in a box that does not scroll to reveal it. Opening is the only honest answer -- the fold is a reading
  // convenience, and focus means someone is past it.
  document.addEventListener('focusin', function (ev) {
    var body = ev.target && ev.target.closest && ev.target.closest('.fold-body');
    if (!body) return;
    var item = body.parentElement;
    if (item && item.classList.contains('folded')) setFoldState(item, false);
  });

  // (ADR.md entry 28: the "click a comment's list entry to highlight the heading
  // it is about" gesture lived here, and went with the 'md' anchor kind it was
  // the reading half of -- an element-level comment on a stage or a diagram
  // already carries a numbered pin drawn ON the thing it is about, so there is
  // nothing left for a second, list-side highlight to point at.)

  // Deleting a queued (unsent) comment is delegated from the document: a pending
  // entry can appear at any time after hydrate (queued locally, or -- reopened
  // and re-edited -- rebuilt by refreshPendingCommentItems), so there is no
  // single wireRoot pass that could wire a "delete" button once and for all. A
  // SENT comment's server-rendered entry never carries a '.comment-delete' at
  // all, so this can never reach one.

  document.addEventListener('click', function (ev) {
    var btn = ev.target && ev.target.closest ? ev.target.closest('.comment-delete') : null;
    if (!btn || readonly) return;
    ev.preventDefault();
    var item = btn.closest('.comment-item');
    if (!item) return;
    var id = Number(item.getAttribute('data-pending-id'));
    pendingComments = removePendingComment(pendingComments, id);
    refreshPins(document);
    // A form still open, reopened on the entry just deleted
    // instead of resubmitted: close it rather than leaving stale prefilled
    // text that would otherwise queue right back as a brand-new comment.
    var openForm = document.querySelector('.comment-form[data-editing-id="' + id + '"]');
    if (openForm) {
      openForm.removeAttribute('data-editing-id');
      openForm.classList.remove('open');
      var input = openForm.querySelector('input[type=text]');
      if (input) input.value = '';
      var openBlockId = openForm.getAttribute('data-block-id');
      setDraftImages('comment:' + openBlockId, []);
      var openTarget = document.querySelector('div#comment-target-' + openBlockId);
      if (openTarget) openTarget.classList.remove('open');
    }
  });

  // --- images pasted or dropped on a note, a text answer or a comment ------
  //
  // A composer that takes images carries a '.thumb-row' keyed as draftImages is
  // (src/render.mjs's imageTray; none on a sent round). Paste and drop are
  // delegated from the document, so a round pushed later takes them with no
  // wiring pass. Each image is held as the data: URL a submit carries, under the
  // daemon's own limits, checked here first so a refusal costs nothing typed:
  // one image at most IMAGE_MAX_BYTES, as it lands; a Send's images together at
  // most SEND_IMAGES_MAX_BYTES, at Send. Both are spliced in from
  // src/post-limit.mjs, the same module the daemon's own src/images.mjs checks
  // against, so the page and the daemon can never disagree on the number, and
  // so is megabytes, which names a limit the way the daemon's refusal does.
  var MB = 1024 * 1024;
  var IMAGE_MAX_BYTES = 10485760;
  var SEND_IMAGES_MAX_BYTES = 20971520;
  var IMAGE_TYPES = { 'image/png': 'png', 'image/jpeg': 'jpg', 'image/gif': 'gif', 'image/webp': 'webp' };
  var KEPT_LINE = ' Nothing was sent; your answers are kept.';
  var pastedCount = 0;

  var megabytes = function megabytes(bytes) {
  return String(Math.round(bytes / (1024 * 1024) * 10) / 10) + ' MB';
};
  function sizeLabel(bytes) {
    return bytes >= MB ? megabytes(bytes) : String(Math.max(1, Math.round(bytes / 1024))) + ' KB';
  }

  function thumbRowFor(key) {
    return document.querySelector('div.thumb-row[data-images-for="' + key + '"]');
  }

  /** One thumbnail: the image, its name and size, and, for 'index' 0 or more, the
   * remove control that drops draftImages entry 'index' of its row's key. */
  function thumbEl(img, index) {
    var thumb = document.createElement('div');
    thumb.className = 'thumb';
    var pic = document.createElement('img');
    pic.className = 'thumb-img';
    pic.setAttribute('src', img.data);
    pic.setAttribute('alt', img.name);
    thumb.appendChild(pic);
    var cap = document.createElement('div');
    cap.className = 'thumb-cap';
    cap.textContent = img.name + ', ' + sizeLabel(img.size);
    thumb.appendChild(cap);
    if (index >= 0) {
      var remove = document.createElement('button');
      remove.type = 'button';
      remove.className = 'thumb-remove';
      remove.setAttribute('data-image-index', String(index));
      remove.setAttribute('aria-label', 'Remove ' + img.name);
      remove.textContent = '×';
      thumb.appendChild(remove);
    }
    return thumb;
  }

  function paintThumbRow(row) {
    var list = draftImages[row.getAttribute('data-images-for')] || [];
    row.innerHTML = '';
    list.forEach(function (img, i) { row.appendChild(thumbEl(img, i)); });
  }

  function showDraftImages(key, list) {
    if (list.length) draftImages[key] = list; else delete draftImages[key];
    var row = thumbRowFor(key);
    if (row) paintThumbRow(row);
  }

  function setDraftImages(key, list) {
    showDraftImages(key, list);
    drafts.keepImages(key, list);
    var form = key.indexOf('comment:') === 0 && document.querySelector('form#comment-form-' + key.slice(8));
    if (form) keepCommentForm(form);
  }

  /** The key's images, handed over and cleared from its row. */
  function takeDraftImages(key) {
    var list = draftImages[key] || [];
    setDraftImages(key, []);
    clearImageRefusal(key);
    return list;
  }

  /** An answer's images: its text answer's, then its note's. */
  function answerImages(qid) {
    return (draftImages['answer:' + qid] || []).concat(draftImages['note:' + qid] || []);
  }

  /** The draftImages keys a submit of 'answers' carries. */
  function answeredImageKeys(answers) {
    var keys = [];
    answers.forEach(function (a) {
      ['answer:' + a.id, 'note:' + a.id].forEach(function (key) { if (draftImages[key]) keys.push(key); });
    });
    return keys;
  }

  /** What a Send of the images under 'keys' and on 'comments' is told when they
   * add up past SEND_IMAGES_MAX_BYTES; '' when they do not. */
  function sendImagesRefusal(keys, comments) {
    var total = 0;
    keys.forEach(function (key) { (draftImages[key] || []).forEach(function (img) { total += img.size; }); });
    comments.forEach(function (c) { (c.images || []).forEach(function (img) { total += img.size; }); });
    if (total <= SEND_IMAGES_MAX_BYTES) return '';
    return 'The images in this Send add up to ' + megabytes(total) + '; the limit is '
      + megabytes(SEND_IMAGES_MAX_BYTES) + ' per Send.' + KEPT_LINE;
  }

  /** Queued comments as a submit carries them: an 'images' list of data: URLs,
   * the key absent when there are none. */
  function wireComments(list) {
    return list.map(function (c) {
      var out = { blockId: c.blockId, anchor: c.anchor, text: c.text };
      if (c.images && c.images.length) out.images = c.images.map(function (img) { return img.data; });
      return out;
    });
  }

  function clearImageRefusal(key) {
    var row = thumbRowFor(key);
    var old = row && row.parentElement && row.parentElement.querySelector('p.image-refusal[data-refusal-for="' + key + '"]');
    if (old) old.replaceWith();
  }

  /** Says 'text' under the composer 'key' names, in place of what it said before. */
  function showImageRefusal(key, text) {
    clearImageRefusal(key);
    var row = thumbRowFor(key);
    if (!row || !row.parentElement) return;
    var p = document.createElement('p');
    p.className = 'image-refusal';
    p.setAttribute('role', 'alert');
    p.setAttribute('data-refusal-for', key);
    p.textContent = text;
    row.parentElement.appendChild(p);
  }

  /** The composer key an event's target sits in, or null: a note, a text answer
   * or a comment form, whose field is live (not readonly, not a sent round). */
  function imageKeyAt(target) {
    if (readonly || !target || !target.closest) return null;
    var host = target.closest('.note-field, textarea[data-answer-for], .comment-form');
    if (!host) return null;
    var field = host.tagName === 'TEXTAREA' ? host
      : host.querySelector('textarea[data-note-for], input[type=text]');
    if (!field || field.disabled) return null;
    var key = field.getAttribute('data-answer-for') ? 'answer:' + field.getAttribute('data-answer-for')
      : field.getAttribute('data-note-for') ? 'note:' + field.getAttribute('data-note-for')
      : 'comment:' + host.getAttribute('data-block-id');
    return thumbRowFor(key) ? key : null;
  }

  function readDataUrl(file) {
    return new Promise(function (resolve, reject) {
      var reader = new FileReader();
      reader.onload = function () { resolve(reader.result); };
      reader.onerror = function () { reject(reader.error); };
      reader.readAsDataURL(file);
    });
  }

  // Images still being read, and what waits on them: a Send, or a comment's
  // Add, pressed while a pasted image is read is held until it lands, so the
  // image goes with it. Keyed, so a second press while held still sends once;
  // Send and Discuss share a key, and the first of the two pressed is the one
  // held (heldWayOut, heldPageWayOut).
  var imageReads = 0;
  var afterReads = {};
  var readingImages = {};
  // A page round's way out held the same way, by round number: submitBoard's
  // heldWayOut for the awaited page's own two buttons. Up here because the page's
  // first repaint may send a lapsed round's kept queue (flushPendingOnExpiry).
  var heldPageWayOut = {};
  function afterImageReads(key, fn) {
    if (!imageReads) return false;
    afterReads[key] = fn;
    return true;
  }
  function imageReadDone() {
    if (--imageReads) return;
    var waiting = afterReads;
    afterReads = {};
    // Each on its own: one that throws must not keep the next from running, since
    // a held Send or Discuss hands its buttons back only inside its own.
    Object.keys(waiting).forEach(function (k) {
      try { waiting[k](); } catch (e) { if (window.console) console.error('A press held for an image failed', e); }
    });
  }

  /** The image files in a clipboard or a drop, in order. */
  function imageFiles(transfer) {
    var files = transfer && transfer.files ? Array.prototype.slice.call(transfer.files) : [];
    return files.filter(function (f) { return f && /^image\//.test(f.type || ''); });
  }

  /** Adds 'files' to the key's row, refusing one of a type the board does not take
   * or over IMAGE_MAX_BYTES with a line naming why, and one that cannot be read
   * with a line naming the file; the rest still land. */
  function addImages(key, files, pasted, from) {
    var refusal = '';
    var taken = files.filter(function (f) {
      if (!IMAGE_TYPES[f.type]) {
        refusal = refusal || 'Only PNG, JPEG, GIF or WebP images can be attached.';
        return false;
      }
      if (f.size > IMAGE_MAX_BYTES) {
        refusal = refusal || 'This image is ' + megabytes(f.size) + '; the limit is ' + megabytes(IMAGE_MAX_BYTES) + '.';
        return false;
      }
      return true;
    });
    if (refusal) showImageRefusal(key, refusal + KEPT_LINE); else clearImageRefusal(key);
    if (!taken.length) return;
    var unread = [];
    imageReads++;
    readingImages[key] = (readingImages[key] || 0) + taken.length;
    function settled() {
      readingImages[key] -= taken.length;
      if (!readingImages[key]) delete readingImages[key];
      imageReadDone();
    }
    Promise.all(taken.map(function (f) {
      return readDataUrl(f).then(function (data) {
        var name = pasted || !f.name ? 'pasted-' + (++pastedCount) + '.' + IMAGE_TYPES[f.type] : f.name;
        return { id: Date.now().toString(36) + '-' + Math.random().toString(36).slice(2), name: name, size: f.size, data: data };
      }, function () {
        unread.push(f.name || 'A pasted image');
        return null;
      });
    })).then(function (imgs) {
      setDraftImages(key, (draftImages[key] || []).concat(imgs.filter(Boolean)));
      if (unread.length) showImageRefusal(key, (refusal ? refusal + ' ' : '') + unread.join(', ') + ' could not be loaded.' + KEPT_LINE);
      reportActivity(from);
    }).then(settled, settled);
  }

  document.addEventListener('paste', function (ev) {
    var key = imageKeyAt(ev.target);
    var files = key ? imageFiles(ev.clipboardData) : [];
    if (!files.length) return;
    ev.preventDefault();
    addImages(key, files, true, ev.target);
  });

  // A file dropped anywhere else on the page is swallowed rather than opened:
  // the browser would otherwise leave the board for the file, and take every
  // unsent answer with it.
  function carriesFiles(ev) {
    var types = ev.dataTransfer && ev.dataTransfer.types;
    return !!types && Array.prototype.indexOf.call(types, 'Files') !== -1;
  }
  document.addEventListener('dragover', function (ev) {
    if (carriesFiles(ev)) ev.preventDefault();
  });
  document.addEventListener('drop', function (ev) {
    if (!carriesFiles(ev) && !(ev.dataTransfer && ev.dataTransfer.files && ev.dataTransfer.files.length)) return;
    ev.preventDefault();
    var key = imageKeyAt(ev.target);
    var files = key ? imageFiles(ev.dataTransfer) : [];
    if (files.length) addImages(key, files, false, ev.target);
  });

  document.addEventListener('click', function (ev) {
    var btn = ev.target && ev.target.closest ? ev.target.closest('.thumb-remove') : null;
    if (!btn || readonly || btn.disabled) return;
    var row = btn.closest('.thumb-row');
    var key = row && row.getAttribute('data-images-for');
    if (!key) return;
    var list = (draftImages[key] || []).slice();
    list.splice(Number(btn.getAttribute('data-image-index')), 1);
    setDraftImages(key, list);
    clearImageRefusal(key);
  });

  /** Brings back the pictures the browser kept (src/drafts.mjs), each to its composer or
   * its queued comment. They are read after the page is drawn, so a Send or an Add
   * pressed first waits for them as it does for one still being pasted. */
  function loadKeptImages() {
    var ids = [];
    function ask(refs) { refs.forEach(function (ref) { ids.push(ref.id); }); }
    keptImages.forEach(function (row) { ask(row.refs); });
    pendingComments.forEach(function (c) { ask(c.waiting || []); });
    if (!ids.length) { drafts.sweep(); return; }
    function sayLost(n) {
      if (n) sayInSendBar(currentRound, n + (n === 1 ? ' pasted image' : ' pasted images') + ' could not be brought back.');
    }
    imageReads++;
    drafts.readImages(ids).then(function (found) {
      function back(refs) { return refs.map(function (ref) { return found[ref.id]; }).filter(Boolean); }
      keptImages.forEach(function (row) {
        var here = draftImages[row.key] || [];
        var list = back(row.refs);
        // Written again only where it differs from what is kept already.
        if (here.length || list.length < row.refs.length) setDraftImages(row.key, list.concat(here));
        else showDraftImages(row.key, list);
      });
      pendingComments.forEach(function (c) {
        if (!c.waiting) return;
        c.images = back(c.waiting).concat(c.images || []);
        delete c.waiting;
      });
      pendingComments = pendingComments.filter(function (c) { return c.text || c.images.length; });
      refreshPins(document);
      sayLost(ids.filter(function (id) { return !found[id]; }).length);
      drafts.sweep();
    }, function () { sayLost(ids.length); }).then(imageReadDone, imageReadDone);
  }
  if (!readonly) loadKeptImages();

  // --- mermaid: client-side, from the daemon's own vendored copy -----------

  // The real MERMAID_TOKEN_MAP module constant above, spliced in by value
  // (JSON.stringify, same discipline as MERMAID_NODE_SELECTOR above) so this
  // is never a second, hand-typed copy that can silently drift from the one
  // test/check-mermaid-theme.mjs actually checks against src/styles.mjs's
  // palettes.
  var MERMAID_TOKEN_MAP = {"primaryColor":"--panel-2","primaryTextColor":"--ink","primaryBorderColor":"--accent","secondaryColor":"--panel-3","tertiaryColor":"--panel","lineColor":"--muted","textColor":"--ink-2","mainBkg":"--panel-2","nodeBorder":"--accent","clusterBkg":"--accent-glow","clusterBorder":"--hairline-2","edgeLabelBackground":"--panel"};
  // The vendored engine's own bare sibling filename (src/vendor/mermaid/index.mjs),
  // spliced in the same way -- this is what loadMermaidEngine() below fetches, and
  // it resolves identically served (relative to '/b/<id>') and opened from Finder
  // (relative to the archive's own folder), exactly like the page's other two
  // siblings (ADR 70).
  var MERMAID_ASSET = "mermaid-18327bef70d96fb5.js";

  // Resolved the SAME way src/styles.mjs's own selectors resolve :root's
  // tokens: an explicit data-theme attribute wins outright; absent that, the
  // live OS preference decides. This has to match the CSS exactly, not just
  // approximate it -- it is what mermaid's own 'darkMode' flag (which chooses
  // its light/dark chart internals independently of themeVariables) keys off.
  function isDarkThemeActive() {
    var attr = document.documentElement.getAttribute('data-theme');
    if (attr === 'dark') return true;
    if (attr === 'light') return false;
    return !!(window.matchMedia && window.matchMedia('(prefers-color-scheme: dark)').matches);
  }

  // The actual cascade result, read fresh every call -- automatically correct
  // for System mode, an explicit override, or any future selector change in
  // src/styles.mjs, with no second place left to keep in sync (see
  // MERMAID_TOKEN_MAP's own comment).
  //
  // A renamed/removed token (MERMAID_TOKEN_MAP naming a
  // custom property src/styles.mjs no longer defines) resolves to '' here,
  // and mermaid's own colour library throws on '' -- unrecoverably, if that
  // throw happens inside initialize() after a destructive restore has
  // already wiped every diagram's source. So this function itself is the
  // validation gate: ANY unresolved mapped token fails the WHOLE call
  // (returns null) rather than handing back a partial palette. Callers below
  // treat null as "not safe to draw with right now" and choose, deliberately,
  // to leave whatever is already on screen alone rather than destroy it for
  // a redraw that cannot succeed -- see runMermaidRedrawPass's own comment
  // for why that reads better than silently defaulting the one bad variable.
  function mermaidThemeVariables() {
    var computed = window.getComputedStyle(document.documentElement);
    var vars = {
      darkMode: isDarkThemeActive(),
      background: 'transparent',
      fontFamily: 'Inter, -apple-system, BlinkMacSystemFont, system-ui, sans-serif',
      fontSize: '13px',
    };
    for (var key in MERMAID_TOKEN_MAP) {
      if (!Object.prototype.hasOwnProperty.call(MERMAID_TOKEN_MAP, key)) continue;
      var value = computed.getPropertyValue(MERMAID_TOKEN_MAP[key]).trim();
      if (!value) return null;
      vars[key] = value;
    }
    return vars;
  }

  // Every mermaid pass below -- the very first render, a later SSE push's render
  // of newly-inserted nodes, or a theme-triggered redraw -- is queued onto this
  // ONE module-scoped promise chain instead of running the moment it is called.
  // Real mermaid 11 claims a node's data-processed flag and does innerHTML = ''
  // before its own first internal per-node await, so two passes that are merely
  // STARTED (not SETTLED) can write to the SAME node in the same tick, and the
  // newer one ends up parsing the older one's rendered SVG as if it were diagram
  // source ("Maximum text size in diagram exceeded" / "Syntax error in text",
  // permanently, since nothing redraws it again until the NEXT theme change).
  // Queuing makes "started" and "settled" the same event for every caller here:
  // a pass's body does not begin running until every previously queued pass has
  // fully resolved.
  var mermaidQueue = Promise.resolve();
  function queueMermaidTask(fn) {
    var result = mermaidQueue.then(fn, fn);
    // Never let one task's own bug wedge the chain for every task queued
    // after it -- each fn below already narrows its OWN real failures
    // internally (an engine that failed to load, an unresolved theme token);
    // anything reaching here would be a bug in this file, not mermaid's, and
    // the chain has to keep moving regardless.
    mermaidQueue = result.then(function () {}, function () {});
    return result;
  }

  // The other half, "coalesce redundant redraws": three theme clicks with
  // no settling between them must not run three full redraw passes just
  // because queuing (above) stops them from corrupting each other. Each
  // redrawMermaidForTheme call captures the counter's value BEFORE queuing;
  // the queued task then checks it again once its turn actually comes up --
  // if a NEWER redraw was requested in the meantime, running this one now
  // would only draw a palette the very next queued task immediately
  // overwrites, so it is skipped entirely (the DOM is never touched), and
  // only the LAST requested redraw still matches and actually runs.
  var mermaidRedrawGeneration = 0;

  var mermaidMod = null;
  // A DOM element carrying an id or name of "mermaid" becomes 'window.mermaid'
  // for free -- the platform's own named-property exposure on Window -- so
  // truthiness alone cannot tell that apart from a genuinely loaded engine
  // (the "window.mermaid clobber"). Checked by SHAPE instead, against the
  // engine's own real API: 'run'/'initialize' both callable. mermaidMod is
  // cached forever once set (the 'if (!mermaidMod)' guard below), so accepting
  // a clobbering element here would not just misfire once -- it would poison
  // every render and every future theme redraw for the rest of the page's
  // life, permanently, on an element that has nothing to do with mermaid.
  function looksLikeMermaidEngine(candidate) {
    return !!candidate && typeof candidate.run === 'function' && typeof candidate.initialize === 'function';
  }
  // Load the vendored engine (src/vendor/mermaid/) as a CLASSIC script --
  // never 'import()', and never 'type="module"'. Two independent reasons, both
  // load-bearing: mermaid.min.js is upstream's own classic-script build (a
  // top-level 'var' that only reaches globalThis under classic-script
  // scoping -- an ES module's top-level 'var' stays module-scoped, so
  // 'import()'ing it hands back nothing); and separately, a module fetch is
  // CORS-gated regardless of same-origin-ness, so Chrome refuses one outright
  // over 'file:' -- verified against real Chrome, both ways -- which is
  // exactly the surface a Finder-opened board with a diagram has to keep
  // working on with the network off. A dynamically inserted script element
  // uses the same classic subresource-loading path this page's own two static
  // tags already rely on (ADR 70), just triggered at runtime instead of being
  // on every page, so a board with no diagram never pays for it.
  function loadMermaidEngine() {
    return new Promise(function (resolve, reject) {
      var el = document.createElement('script');
      el.addEventListener('load', function () { resolve(); });
      el.addEventListener('error', function () { reject(new Error('mermaid engine failed to load')); });
      el.setAttribute('src', MERMAID_ASSET);
      document.head.appendChild(el);
    });
  }
  /** The one guarded path to a live engine, shared by this page's own diagrams
   * and by the stage render service below. Throws rather than returning a
   * half-usable value, so every caller degrades the same honest way: the raw
   * source fallback, never a wiped figure and never mermaidMod cached as
   * something useless forever.
   *
   * Never trust a pre-set window.mermaid by truthiness -- only accept it if it
   * already has the real shape (a test's own mock, chiefly; a clobbering DOM
   * element never does), otherwise load the vendored copy for real. A load that
   * still doesn't leave the right shape behind throws here for the same
   * reason. */
  async function ensureMermaidEngine() {
    if (mermaidMod) return mermaidMod;
    if (!looksLikeMermaidEngine(window.mermaid)) await loadMermaidEngine();
    if (!looksLikeMermaidEngine(window.mermaid)) throw new Error('mermaid engine did not load in the expected shape');
    mermaidMod = window.mermaid;
    return mermaidMod;
  }
  /** A diagram is drawn only while its round is the page on screen. Rounds
   * are pages and a page that is not current is display:none (goToRound), and
   * mermaid measures its labels inside the very node it draws into, so a
   * diagram drawn under display:none measures every label at zero and comes
   * out blank -- 'data-processed' set, nothing left to retry, and the flip that
   * finally shows the round shows an empty card (the harness board of
   * 2026-09-10: five figures on round 1, all blank once round 2 existed).
   * Left as raw source instead, a hidden diagram is drawn by the flip that
   * shows it (goToRound calls renderMermaidBlocks on the arriving section).
   * A node outside any round section is always drawable. */
  function mermaidNodeOnScreen(n) {
    var round = n.closest ? n.closest('.round') : null;
    return !round || round.classList.contains('round-current');
  }
  async function runMermaidRenderPass(root) {
    // Undrawn nodes on the page on screen, and only those: a flip re-scans a
    // section that may already be drawn (goToRound), and an engine initialize
    // for nothing to draw is a palette write nobody asked for.
    var nodes = qsa('pre.mermaid', root).filter(function (n) {
      return mermaidNodeOnScreen(n) && n.getAttribute('data-processed') !== 'true';
    });
    if (!nodes.length) return;
    // Stash each node's raw diagram source before mermaid ever
    // touches it -- mermaid.run() replaces a node's own content with its
    // rendered SVG, so this is the only point at which the original text is
    // still there to read. runMermaidRedrawPass (below) restores it on every
    // theme switch, since a re-run needs real source to parse, not the SVG
    // (or worse, nothing) left behind by the last render.
    nodes.forEach(function (n) {
      if (mermaidSourceByBlock && !mermaidSourceByBlock.has(n)) mermaidSourceByBlock.set(n, n.textContent);
    });
    try {
      // A clobber, or a load that silently fails to attach, degrades exactly
      // like an engine that was never reachable at all -- ensureMermaidEngine
      // throws and the catch below takes it to the source fallback.
      await ensureMermaidEngine();
      // Initialize before EVERY run(), not once ever, on
      // whatever mermaidMod already is -- gating this behind "only the first
      // time the engine loads" is exactly how a round that arrives long
      // after the reader switched theme (with no live diagram in between to
      // trigger a redraw) used to get drawn in a palette nobody chose.
      // Mermaid's 'base' theme is the only one that takes themeVariables, so
      // the diagram is drawn from the same tokens as everything around it.
      var vars = mermaidThemeVariables();
      // An unresolved token must not reach initialize -- funnel it
      // through the SAME catch as a load/shape failure below, so it degrades
      // the same honest way: the source fallback, never a wiped diagram.
      if (!vars) throw new Error('mermaid theme token unresolved');
      mermaidMod.initialize({ startOnLoad: false, theme: 'base', themeVariables: vars });
      await mermaidMod.run({ nodes: nodes, suppressErrors: true });
    } catch (e) { /* engine unavailable (never loaded, wrong shape, or a bad chart), or an unresolved theme token: fall through to the source fallback below */ }
    nodes.forEach(function (n) {
      var svg = n.querySelector('svg');
      if (svg) { wireMermaidBlock(n, svg); return; }
      // 'no svg' here is supposed to mean mermaid genuinely
      // could not draw this node (engine unavailable, or -- under
      // suppressErrors -- mermaid's own error graphic, which IS an <svg> and
      // so already took the branch above). 'data-processed' already true
      // with STILL no svg only happens if some OTHER pass claimed this node
      // and has not finished writing it yet -- impossible now that every
      // pass is serialized through queueMermaidTask above, but kept as an
      // explicit guard rather than an assumption resting entirely on that:
      // never destroy (replaceWith) a node something else is mid-write on.
      // This is the exact site that used to replaceWith() a diagram that HAD
      // rendered out to a '.missing' fallback, permanently invisible to
      // qsa('pre.mermaid', document) forever after.
      if (n.getAttribute('data-processed') === 'true') return;
      var wrap = document.createElement('div');
      wrap.innerHTML = '<p class="missing">mermaid engine unavailable or chart invalid — raw source:</p>' + "<div class=\"code-copy\"><pre><code></code></pre><button type=\"button\" class=\"copy-btn\" aria-label=\"Copy this code\" title=\"Copy\"></button></div>";
      wrap.querySelector('code').textContent = n.textContent;
      n.replaceWith(wrap);
      // still wire pins (lost-styled, since there's no live SVG to position
      // against) so an engine-unavailable view names what it can't show,
      // rather than rendering nothing for mermaid comments at all. wireMermaidBlock
      // no-ops safely if wrap isn't inside a .mermaid-block section.
      wireMermaidBlock(wrap, null);
    });
  }
  function renderMermaidBlocks(root) {
    return queueMermaidTask(function () { return runMermaidRenderPass(root); });
  }
  renderMermaidBlocks(document);

  // --- mermaid: the render service an html stage asks for -------------------
  //
  // A stage is sandboxed at an opaque origin, and Chrome refuses a 'file:'
  // subresource to such a context at the local-resource level, CSP-independent
  // -- so on the archive surface a stage cannot load the engine sibling itself,
  // however the page spells the reference. The stage's prelude (src/render.mjs)
  // therefore installs a facade that posts its diagram sources here instead, and
  // this page -- which CAN load the engine on either surface, and already does
  // for its own blocks -- draws them and posts the SVG back.
  //
  // This is a TRUST BOUNDARY, and the hostile input is the whole message. The
  // listener above has already established the two things no payload can claim:
  // the origin is opaque ('null') and event.source is the live contentWindow of
  // a '.html-stage' frame currently mounted in THIS document, re-derived from
  // the DOM. What is left is this file's job: every field shape-checked, every
  // count and length capped, the reply sent to the re-derived frame only, and
  // the stage's own config forwarded through an allowlist that can never reach
  // 'securityLevel'.
  //
  // Bounds, all of them deliberate rather than generous. A batch past
  // MERMAID_STAGE_BATCH would spend this page's main thread on a stage's behalf
  // for as long as the stage likes; a source past MERMAID_STAGE_SOURCE is past
  // anything mermaid itself will parse (its own maxTextSize default is 50000).
  // An over-cap entry is answered with null rather than dropped, so a reply's
  // indices always line up with the request's and a rejected diagram degrades to
  // its own raw source instead of silently taking a neighbour's SVG.
  var MERMAID_STAGE_BATCH = 32;
  var MERMAID_STAGE_SOURCE = 50000;
  var MERMAID_STAGE_ID_MAX = 64;
  // How many batches ONE stage may have waiting on the shared mermaid chain at
  // once. The per-batch caps above bound a single request; without this a stage
  // could post in a loop and queue unbounded work, starving this page's own
  // diagrams behind it for as long as it liked. Counted PER FRAME, on the frame
  // element itself (the '__cbLocateId' idiom above), and never globally: a board
  // carrying six diagram-bearing stages is the board author's own doing and its
  // work has to happen regardless, so one shared budget would refuse legitimate
  // stages the moment enough of them loaded together. What this bounds is what
  // one stage can do, which is the thing that is actually attacker-chosen. Four
  // is well past any honest artifact -- one batch per render pass, one more per
  // theme flip -- and counts what is OUTSTANDING, never what was ever asked for.
  var MERMAID_STAGE_QUEUE = 4;
  // The only mermaid config keys a stage may influence, and the list is this
  // short on purpose. 'securityLevel' is absent and must stay absent: it is what
  // keeps mermaid's own sanitizer on, and a stage that could set it to 'loose'
  // would get arbitrary markup rendered into the SVG this page hands back.
  // 'startOnLoad' is fixed by this file, never taken. What is left is
  // presentation only -- an artifact computes themeVariables from its OWN
  // palette so the diagram matches the page it sits on, which is the entire
  // reason the config travels at all. Top-level 'fontFamily'/'fontSize' are
  // deliberately NOT here: mermaid copies a top-level fontFamily into
  // themeVariables itself, so the pair already reaches everything an artifact
  // actually sends, and every key on this list is one more that has to be
  // reasoned about the next time board-level theming changes.
  var MERMAID_STAGE_CONFIG_KEYS = ['theme', 'themeVariables'];
  // Mermaid's own built-in theme names. An unknown one is dropped rather than
  // passed through: mermaid indexes its theme table by this string.
  var MERMAID_STAGE_THEMES = ['base', 'default', 'dark', 'forest', 'neutral', 'null'];
  var nextStageDiagramId = 1;

  /** A short presentational scalar -- what every value inside a forwarded
   * themeVariables is allowed to be. Bounded because these end up inside the
   * generated SVG's own <style>. */
  function isStageConfigScalar(v) {
    return (typeof v === 'string' && v.length <= 120) || typeof v === 'boolean' || (typeof v === 'number' && isFinite(v));
  }

  /** The stage's config, reduced to what this page is willing to hand mermaid.
   * Returns a fresh object every time -- never the received one, which is a
   * live reference into attacker-controlled data. */
  function sanitizeStageMermaidConfig(raw) {
    var out = {};
    if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return out;
    for (var i = 0; i < MERMAID_STAGE_CONFIG_KEYS.length; i++) {
      var key = MERMAID_STAGE_CONFIG_KEYS[i];
      if (!Object.prototype.hasOwnProperty.call(raw, key)) continue;
      var value = raw[key];
      if (key === 'theme') {
        if (MERMAID_STAGE_THEMES.indexOf(value) !== -1) out.theme = value;
        continue;
      }
      if (key === 'themeVariables') {
        if (!value || typeof value !== 'object' || Array.isArray(value)) continue;
        var vars = {};
        var n = 0;
        for (var name in value) {
          if (!Object.prototype.hasOwnProperty.call(value, name)) continue;
          if (++n > 64) break;
          if (!/^[A-Za-z][A-Za-z0-9_]{0,39}$/.test(name)) continue;
          if (!isStageConfigScalar(value[name])) continue;
          vars[name] = value[name];
        }
        out.themeVariables = vars;
        continue;
      }
      if (isStageConfigScalar(value)) out[key] = value;
    }
    return out;
  }

  /** Draw one stage's batch and answer it. Queued onto the SAME chain as this
   * page's own passes (queueMermaidTask): mermaid is a singleton with global
   * config, so a stage batch running inside a board-level run() would draw one
   * of them in the other's palette, or worse, hand a half-written node back.
   *
   * The reply always goes out, even when nothing could be drawn. A stage that is
   * never answered leaves its figures claimed and waiting; answered with nulls
   * it releases them and the raw source stays on screen, which is the same
   * degradation this file's own blocks take.
   *
   * Config bleed is closed at the source rather than by restoring afterwards:
   * mermaid's initialize() resets its site config from its own defaults on every
   * call, and runMermaidRenderPass/runMermaidRedrawPass both initialize before
   * every run, so the next board-level pass cannot inherit anything a stage set
   * here. That is what keeps board-level theming pinned to this page's tokens. */
  function handleStageMermaid(data, frame) {
    if (typeof data.requestId !== 'string' || !data.requestId || data.requestId.length > MERMAID_STAGE_ID_MAX) return;
    if (!Array.isArray(data.sources) || !data.sources.length || data.sources.length > MERMAID_STAGE_BATCH) return;
    var requestId = data.requestId;
    // A RESEND of a batch already in flight. The stage's facade repeats every
    // request until it is answered, because this listener belongs to a DEFERRED
    // script and may not have existed when the stage first sent (src/render.mjs's
    // stageMermaidPrelude says why), so duplicates are normal traffic and not an
    // attack. Dropped outright, never queued and never refused: queueing would
    // draw the same figures twice, and a refusal reply would race the real one
    // and latch failure onto figures that were about to be drawn. Bounded by the
    // ceiling below -- an id lands here only while its batch is queued, and at
    // most MERMAID_STAGE_QUEUE batches are. Null-prototype so a requestId of
    // '__proto__' or 'constructor' is an ordinary key rather than a truthy hit
    // on Object.prototype.
    if (!frame.__cbMermaidInFlight) frame.__cbMermaidInFlight = Object.create(null);
    if (frame.__cbMermaidInFlight[requestId]) return;
    var svgs = data.sources.map(function () { return null; });
    // Refused past the ceiling -- but ANSWERED, like every other outcome here. A
    // stage that is simply ignored keeps the 'data-processed' claim its facade
    // took before posting, so its figures are never drawn and never retried;
    // answered with nulls, it releases them and shows its own raw source, which
    // is the honest degradation and leaves the next pass free to succeed.
    if ((frame.__cbMermaidQueued || 0) >= MERMAID_STAGE_QUEUE) {
      postToStage(frame, { type: 'diagrams', requestId: requestId, svgs: svgs });
      return;
    }
    var sources = data.sources.map(function (s) {
      return typeof s === 'string' && s && s.length <= MERMAID_STAGE_SOURCE ? s : null;
    });
    var config = sanitizeStageMermaidConfig(data.config);
    frame.__cbMermaidQueued = (frame.__cbMermaidQueued || 0) + 1;
    frame.__cbMermaidInFlight[requestId] = true;
    queueMermaidTask(async function () {
      frame.__cbMermaidQueued--;
      try {
        var engine = await ensureMermaidEngine();
        // Only keys the stage actually sent are carried over: mermaid deep-assigns
        // this object onto its own defaults, so writing an absent key as
        // 'undefined' would clear a default rather than leave it alone.
        config.startOnLoad = false;
        if (!config.theme) config.theme = 'base';
        // Written even when empty, so every batch states its whole palette
        // rather than leaving the previous one's in place by omission.
        if (!config.themeVariables) config.themeVariables = {};
        engine.initialize(config);
        for (var i = 0; i < sources.length; i++) {
          if (sources[i] === null) continue;
          try {
            // The id is minted HERE and is never derived from anything the stage
            // sent: mermaid interpolates it into the generated SVG's own
            // markup and ids.
            var out = await engine.render('cb-stage-diagram-' + (nextStageDiagramId++), sources[i]);
            var svg = typeof out === 'string' ? out : (out && typeof out.svg === 'string' ? out.svg : null);
            if (svg) svgs[i] = svg;
          } catch (e) { /* one unparseable diagram must not cost the batch its other figures */ }
        }
      } catch (e) { /* engine unavailable or wrong shape: every figure stays raw source */ }
      // Released only once the answer is actually out: while this id is in
      // flight every resend of it is dropped above, and the stage stops
      // resending the moment this reply lands.
      delete frame.__cbMermaidInFlight[requestId];
      postToStage(frame, { type: 'diagrams', requestId: requestId, svgs: svgs });
    });
  }

  // Re-run every diagram already on the page against whatever the
  // NEW active theme's variables are. mermaid.run() silently no-ops on a
  // <pre> it has already marked processed -- its rendered SVG replaced the
  // original source text, so there is nothing left for a second run to read
  // -- which is why runMermaidRenderPass (above) stashes each block's raw
  // source the first time it runs one. Restoring that text and clearing the
  // marker is what makes a second run possible at all; wireMermaidBlock then
  // re-associates the block with whatever <svg> comes out of it (a NEW
  // element, carrying a NEW generated svg id -- see
  // MERMAID_NODE_SELECTOR/parseMermaidDomId's own comments in src/anchor.mjs
  // for why that's fine: a pin's anchor keys on the source-declared node id,
  // recovered from the generated id, never the generated id itself) without
  // stacking a second click listener (isMermaidBlockWired, above).
  async function runMermaidRedrawPass() {
    if (!mermaidMod) return; // engine never loaded -- nothing live to redraw
    var nodes = qsa('pre.mermaid', document);
    if (!nodes.length) return;
    // Validate BEFORE the destructive restore below -- an unresolved
    // token means this redraw cannot succeed, so the chosen degradation is
    // to abort here and leave every diagram exactly as it is (still themed
    // to the OLD palette) rather than wipe every <pre> back to raw source
    // for a redraw with nothing able to draw it back. The alternative
    // (skip only the one bad variable and let mermaid default it) would
    // silently draw every FUTURE diagram with one wrong colour forever;
    // aborting instead keeps the failure visible as "the diagram didn't
    // retheme" rather than invisible as "one shape is the wrong colour".
    var vars = mermaidThemeVariables();
    if (!vars) return;
    // Only nodes this pass could RESTORE may be handed to run(). An unstashed
    // node is one that appeared after the queue snapshot -- applyRoundPush
    // attaches a new round's <pre class="mermaid"> synchronously, so a redraw
    // already queued when a round lands sees it here with no stash. Rendering it
    // anyway lets the render pass that follows stash its RENDERED SVG TEXT as if
    // it were diagram source, and the next theme switch restores that text into
    // something mermaid cannot parse -- permanently an error graphic, since no
    // later switch recovers it. The render pass owns first-render for those nodes
    // and will stash them correctly; leaving them alone here is what lets it.
    var restorable = [];
    nodes.forEach(function (n) {
      var original = mermaidSourceByBlock && mermaidSourceByBlock.has(n) ? mermaidSourceByBlock.get(n) : null;
      if (original == null) return; // never successfully rendered -- nothing to restore
      n.textContent = original;
      n.removeAttribute('data-processed');
      // A hidden round's diagram is put back to source and left there: drawn
      // under display:none it would come out blank (mermaidNodeOnScreen), so
      // the flip that shows it draws it, in whatever theme is live by then.
      if (mermaidNodeOnScreen(n)) restorable.push(n);
    });
    if (!restorable.length) return;
    try {
      // Initialize moved INSIDE the try (it used to sit
      // outside it, AFTER the destructive restore above, so a throw here
      // was an unhandled rejection with every diagram already wiped) --
      // belt-and-suspenders alongside the validation above, not a
      // replacement for it.
      mermaidMod.initialize({ startOnLoad: false, theme: 'base', themeVariables: vars });
      await mermaidMod.run({ nodes: restorable, suppressErrors: true });
    } catch (e) { /* a redraw failure leaves the just-restored source in place; the next redraw retries from there */ }
    restorable.forEach(function (n) {
      var svg = n.querySelector('svg');
      if (svg) wireMermaidBlock(n, svg);
    });
    // An OPEN lens is showing a clone of an svg that no longer exists -- and it
    // has to happen after the wireMermaidBlock loop above, not before, so the
    // clone picks up the .cb-anchor-sent stamps that loop puts back on the
    // fresh nodes (inside the lens). See lensRetheme.
    lensRetheme();
  }
  function redrawMermaidForTheme() {
    var myGeneration = ++mermaidRedrawGeneration;
    return queueMermaidTask(function () {
      // Superseded by a newer redraw request before this one's own turn
      // in the queue arrived -- skip it entirely (never touch the DOM), see
      // mermaidRedrawGeneration's own comment above.
      if (myGeneration !== mermaidRedrawGeneration) return;
      return runMermaidRedrawPass();
    });
  }

  // src/theme.mjs's boot script dispatches this on window after EVERY theme
  // state change -- a click on the control, or (that file's own matchMedia
  // listener) a live OS preference change while System is in force. One
  // signal, one handler: this file never has to know which of those two
  // triggered it, only that the active palette may have just changed under an
  // already-rendered diagram.
  //
  // A second job rides the same signal: an html stage is a
  // separate document that no stylesheet of ours reaches (QUIRKS.md "Two
  // stylesheets, one palette"), so the board's one theme control has to PUSH
  // the new value in. Same broadcast handleStageReady and setCommentMode use,
  // so the stage hears one shape from all three; activeTheme resolves the
  // control's three states down to the two a stage can act on. This is what
  // makes the artifact carry no theme control of its own: there is exactly one
  // on the page, and it paints both documents.
  //
  // An open stage lens holds a second copy of one stage that the broadcast
  // does not walk, so it is told separately (tellStageLensTheme): a no-op
  // while no stage lens is open.
  window.addEventListener('cb-theme-change', function () {
    redrawMermaidForTheme();
    broadcastStageMode();
    tellStageLensTheme();
  });

  // Cheap, partial mitigation for pin drift: reposition every pin on a window
  // resize. Does not track an iframe's own internal scroll or its resize-drag
  // handle -- a known, accepted gap rather than full continuous tracking.
  // Resizing the viewport is what makes the header
  // wrap its title differently and change height, so this is also where the band
  // gets re-measured and re-sent.
  window.addEventListener('resize', function () { refreshPins(document); reportStageBand(); });

  // --- the two ways out: Send, and Discuss in chat -----------------------------
  //
  // "Two ways out, plus a wall clock": beside Send the
  // board carries Discuss in chat, which returns the blocked ask() call
  // immediately with whatever is filled in right now and a status telling the
  // agent to stop posting boards. Both buttons post the SAME body to the SAME
  // route, differing only in 'action' (PROTOCOL.md "HTTP surface":
  // POST /api/board/:id/submit { action: 'send'|'discuss', answers, comments }),
  // so Discuss can never collect less than Send would: partial answers are the
  // point, not a degraded second path that drops the note you just typed.
  //
  // Every widget's current value is read generically off data-widget: status is
  // computed here rather than trusted from a prior render, so a question the
  // reviewer left blank comes back explicitly 'unanswered' (never defaulted,
  // never silently dropped), and defer overrides whatever status the widget
  // itself would imply. The one exception is rank, which has no blank state to
  // leave -- see its own branch below.
  // Only the page on screen is collected, and only while its round is unsent:
  // a sent round's blocks are already recorded and their controls are disabled
  // server-side (see src/render.mjs renderRoundSection), so Send can never
  // silently rewrite an answer that already went out. Another open page keeps
  // what was typed on it, and its pager dot, and sends from its own page: the
  // daemon stores only the answers of the round a submit names (applySubmit,
  // src/board.mjs), so collecting it here would post answers that are dropped.

  function currentAnswer(qid, widget) {
    var raw = selections[qid];
    if (widget === 'multi') {
      var arr = Array.isArray(raw) ? raw : [];
      return { choice: arr.length ? arr : null, answered: arr.length > 0 };
    }
    if (widget === 'text') {
      var t = typeof raw === 'string' ? raw.trim() : '';
      return { choice: t ? raw : null, answered: t.length > 0 };
    }
    if (widget === 'rank') {
      // The one widget with no blank state: a rank list always SHOWS an order,
      // seeded into selections at wire time from the order rendered (see the
      // '.rank-list' wiring), so what is on screen IS the answer from the moment
      // it renders, drag or no drag -- a reviewer who agrees with the
      // recommended order has answered it, and Defer is the only way to leave it
      // open. Accepted trade-off: a rank nobody read sends that order back.
      var order = Array.isArray(raw) ? raw : [];
      return { choice: order.length ? order : null, answered: order.length > 0 };
    }
    // single, and choose-between-rendered-variants: both are one label picked
    // by clicking a card, so both share this same branch -- see
    // renderVariantChoice/renderSingleChoice (src/render.mjs), which write the
    // identical answer shape for either widget.
    return { choice: raw != null ? raw : null, answered: raw != null };
  }

  // A collision here is SILENT, unlike the board-data one at the top of this
  // script: the handler binds to a '## Send btn' heading instead of the button,
  // and Send just never fires.
  var sendBtn = document.querySelector('button#send-btn');
  var discussBtn = document.querySelector('button#discuss-btn');
  var sendStatus = document.querySelector('span#send-status');
  var sendBar = document.querySelector('div.send-bar');
  var questionsLeftPill = document.querySelector('button#questions-left-pill');

  /** The question-blocks Send covers, in round order: the page on screen's,
   * while its round is unsent ('.round-open', which an abandoned round carries
   * too, ADR 114); none on a sent page. The one set collectAnswers, the send
   * guard, the pill and the Cmd+Enter traversal all walk. */
  function pageQuestionBlocks() {
    var section = roundSectionEl(currentRound);
    if (!section || !section.classList.contains('round-open')) return [];
    return qsa('.question-block', section);
  }

  /** Where one question's answer stands: 'deferred', 'answered' or 'unanswered'.
   * The one rule the posted answers and the chips both read. */
  function answerStatus(qid, result) {
    return deferred[qid] ? 'deferred' : (result.answered ? 'answered' : 'unanswered');
  }

  /** Collect the page on screen's answers exactly as they stand right now. Shared
   * verbatim by both actions -- Discuss reads the identical surface Send does, so
   * "whatever is filled in" means the same thing either way. */
  function collectAnswers() {
    var answers = [];
    pageQuestionBlocks().forEach(function (qb) {
      var qid = qb.getAttribute('data-block-id');
      var result = currentAnswer(qid, qb.getAttribute('data-widget'));
      var answer = {
        id: qid,
        status: answerStatus(qid, result),
        choice: result.choice,
        note: notes[qid] || '',
      };
      var images = answerImages(qid);
      if (images.length) answer.images = images.map(function (img) { return img.data; });
      answers.push(answer);
    });
    return answers;
  }

  /** The page on screen's question-blocks that still carry no status, in round
   * order -- the completeness rule (a 'deferred' question is
   * complete; only 'unanswered' is outstanding), read straight off
   * collectAnswers rather than re-derived, so the send guard below can never
   * disagree with what a submit itself would post. Empty once every question
   * has been answered or deferred. */
  function outstandingBlocks() {
    var blocks = pageQuestionBlocks();
    var answers = collectAnswers();
    var outstanding = [];
    answers.forEach(function (a, i) {
      if (a.status === 'unanswered') outstanding.push(blocks[i]);
    });
    return outstanding;
  }

  /** Best-known answer to "is the round's own closing rail on screen right now" --
   * written ONLY by setupSendBarDock's own IntersectionObserver callback, below,
   * the exact signal that already docks the send bar (one IntersectionObserver
   * on the closing rail drives both, so the two can never disagree and no
   * scroll handler is introduced). Defaults to false -- "the rail is not on screen" -- matching
   * setupSendBarDock's own pre-report default (no '.docked' class until an
   * intersection actually arrives) and its "no IntersectionObserver at all"
   * fallback (the bar stays permanently floating): both are exactly the state
   * this pill assumes too until told otherwise. */
  var railIntersecting = false;

  /** The pill's own count and label, reusing outstandingBlocks -- the send guard's
   * own single source of truth for what is still outstanding (the
   * count "reaches zero exactly when the send guard would no longer arm" for a
   * question; these two can never disagree, because they read the identical
   * function). Called
   * from every place an answer can change (below) and from setupSendBarDock's
   * callback whenever the rail's on-screen state changes -- the union of the two
   * is "the count or its visibility might now be different". Visible only at a
   * nonzero count AND the rail off screen (never at zero, and gone
   * the moment the rail is on screen); text is the button's own accessible name,
   * so no separate aria-label is needed. */
  function updateQuestionsLeftPill() {
    refreshAnswerChips();
    if (!questionsLeftPill) return;
    var count = outstandingBlocks().length;
    questionsLeftPill.textContent = count + (count === 1 ? ' question left' : ' questions left');
    questionsLeftPill.classList.toggle('visible', count > 0 && !railIntersecting);
  }

  /** Each open question's chip, in its card head, says where the answer stands
   * as the reviewer answers: Answered, Deferred, or nothing yet. The same status
   * collectAnswers would post, read the same way. A question's own chip is the
   * first in its section, ahead of any question nested in its context. */
  var ANSWER_CHIP_LABEL = {"answered":"Answered","deferred":"Deferred","unanswered":""};
  function refreshAnswerChips() {
    qsa('.round-open .question-block').forEach(function (qb) {
      var chip = qsa('.answer-status', qb)[0];
      if (!chip) return;
      var qid = qb.getAttribute('data-block-id');
      var status = answerStatus(qid, currentAnswer(qid, qb.getAttribute('data-widget')));
      chip.setAttribute('data-status', status);
      chip.textContent = ANSWER_CHIP_LABEL[status];
    });
  }

  /** The latest round nobody has sent: where arrival from the index lands and
   * whose countdown the send bar shows. Send itself names the page on screen
   * (currentPageSendable, below).
   *
   * Asked as status !== 'sent', which is the identical question the server's own
   * unsentRounds filter asks (handleSubmit, src/server.mjs) -- the two must agree or
   * this page offers a Send the daemon refuses, or hides one it would have taken. ADR
   * 114: an 'abandoned' round (closed by a conversation that declared a boundary and
   * walked away) is answerable exactly like a lapsed one, and taking Send away from the
   * reviewer already mid-answer is what lost nine answers on 2026-09-09. Identical for
   * every board written before that state existed: they carry only 'open' or 'sent'. */
  function openRoundNumber() {
    var n = null;
    (board.rounds || []).forEach(function (r) { if (r.status !== 'sent') n = r.n; });
    return n;
  }

  // --- rounds are the board's pages -------------------------------------------
  //
  // ADR.md entry 42: a thread keeps its single board and its rounds become that
  // board's pages -- edge chevrons to flip, a pill at the bottom numbering them
  // (full name on hover) and dotting the one that still owes an answer, landing
  // on the newest. Exactly
  // one '.round' section carries 'round-current' and the stylesheet displays
  // only that one, so "which round am I on" is EXPLICIT STATE here, written in
  // one place, rather than a scroll position measured against the header.
  //
  // There is no round-band IntersectionObserver any more: N used to be "the
  // topmost round crossing the sticky header line", measured over a 96px band
  // under the header, and every part of that assumed rounds stack down one
  // scrolling document. A round that fills the viewport does not stack under the
  // round before it -- there is no round before it on screen at all -- so the
  // band has nothing to measure, and the observer is deleted rather than left
  // running against a layout it can no longer describe.
  //
  // Everything that names a round now reads currentRound: the pager's own
  // current entry and its dot, the chevrons' disabled ends, whether <body> is
  // laid out as a page board, whether <body> is a sent page, and whether the
  // send bar may be used at all. refreshPager is the single place that writes
  // them all, and goToRound is the single place that moves currentRound, so
  // they cannot drift out of step with each other.
  var sendBarDockObserver = null;

  /** The page rendered current by the server (renderBoardPage puts the board on
   * its NEWEST round), read back off the document rather than recomputed, so
   * hydrate never disagrees with what was painted. The board.rounds fallback is
   * for a document with no round sections at all. */
  var currentRound = (function () {
    var painted = document.querySelector('.round-current');
    var n = painted ? parseInt(painted.getAttribute('data-round'), 10) : NaN;
    if (isFinite(n)) return n;
    var rounds = board.rounds || [];
    return rounds.length ? rounds[rounds.length - 1].n : 1;
  })();

  /** True while a submit is in flight, so a page flip mid-submit cannot hand the
   * Send button back (setSendBarEnabled is otherwise driven purely by which page
   * you are on). submitBoard owns both edges of this. */
  var submitInFlight = false;

  /** Can Send answer the page on screen? The newest unsent page always (whatever
   * it asks), and an older unsent page only while it asks something: an agent
   * waits on the newest round alone (waitForRound, src/server.mjs), so a Send or
   * a Discuss closing an older page that asks nothing reaches nobody. Unsent is
   * the question the daemon's own submit guard asks of the round a submit names
   * (handleSubmit, src/server.mjs, ADR 45). */
  function currentPageSendable() {
    var entry = roundEntry(currentRound);
    if (!entry || entry.status === 'sent') return false;
    return currentRound === openRoundNumber() || roundOwesAnswer(entry);
  }

  function roundSectionEl(n) {
    return document.querySelector('.round[data-round="' + n + '"]');
  }

  function roundEntry(n) {
    var found = null;
    (board.rounds || []).forEach(function (r) { if (r.n === n) found = r; });
    return found;
  }

  function blocksOfRound(n) {
    return (board.blocks || []).filter(function (b) { return b.round === n; });
  }

  /** Does this round still owe an answer? Not sent AND actually asking something
   * -- the same rule the index badge counts by, which is what
   * keeps the dot off a page-board round: nothing ever sends one, so it is open
   * forever and would otherwise sit there accusing the reviewer of stalling. A round
   * left 'abandoned' by a boundary declaration still owes one (ADR 114 -- it can
   * still be answered); only a sent round is settled. Its twin is roundOwesAnswer
   * in src/render.mjs, asked the same way. */
  function roundOwesAnswer(r) {
    if (!r || r.status === 'sent') return false;
    return (board.blocks || []).some(function (b) { return b.round === r.n && b.kind === 'question'; });
  }

  /** Repaint every place a
   * round's countdown or read-only state shows, from 'board.rounds' and this
   * reader's own clock -- '#round-meta' (the page board's own pill/meta slot,
   * for whichever round is CURRENT) and '#round-countdown' (the ordinary send
   * bar's, for whichever round is OPEN, page board or not). Called from
   * refreshPager (every flip and every push), from a periodic tick (so a round
   * left open on screen counts down and can revert on its own, with nobody
   * touching anything), and the instant an 'awaitExpired' SSE push says a
   * round's wait just died (below) -- never later than a real signal saying it
   * happened, which is what AC 12 asks for.
   *
   * Also the one place that ever CORRECTS the render-time decision
   * 'renderPageCommentPanel' (src/render.mjs) made about whether a page round's
   * compose/send surface is live: that function reads only 'roundIsAwaitedOpen'
   * (no clock, so the page stays a pure function of its JSON at render time --
   * see badge.mjs's own header comment), so an open, awaited round whose
   * deadline has ALREADY passed at the moment this runs still rendered the live
   * surface. '.expired' is what downgrades it here, client-side, the moment
   * 'roundIsCurrentlyAwaited' stops agreeing with 'roundIsAwaitedOpen' for the
   * same round -- one-directional here (no repaint lifts it; a round a
   * hand-over reopened is thawed by its resync, adoptReopenedRounds), and it
   * never touches anything already in '.comment-list'
   * ("comments already left stay on screen", AC 12). Locked twice, same
   * discipline as 'body.readonly' (QUIRKS.md): the class hides the surface in
   * CSS, and the disabled sweep just below stops a control that only LOOKS
   * gone from still working. */
  function refreshAwaitDisplay() {
    var now = Date.now();
    // Read once, used by both the uncommentable class below and the pill/meta
    // title just after it -- both need to know whether the round on screen is
    // a page board's or an ordinary one's.
    var fullpage = isPageRound(blocksOfRound(currentRound));
    var cur = roundEntry(currentRound);
    // ADR.md entry 46's half that outlives the first paint (src/render.mjs's own
    // 'pageUncommentable' is the render-time half): the comment-mode toggle has
    // to go on a page board that was never awaited AND on one whose wait dies
    // while the reviewer is reading it -- so this asks the clock, which is why it
    // lives here rather than in refreshPager (which calls this on every flip
    // anyway, so the class is correct on both routes).
    document.body.classList.toggle('page-uncommentable',
      fullpage && !roundIsCurrentlyAwaited(cur, now));
    var meta = document.querySelector('span#round-meta');
    if (meta) {
      // 'fullpage' is what tells pageBoardPillMeta which of PILL_READONLY_TITLE
      // / ROUND_OPEN_UNAWAITED_TITLE is true under 'read-only' or 'open' -- see
      // that function's own comment (src/badge.mjs): a page board's status
      // never leaves 'open' even once its wait dies, so the round object alone
      // cannot make this call.
      var m = pageBoardPillMeta(cur, now, fullpage, !readonly && currentPageSendable());
      meta.textContent = m.text;
      meta.title = m.title;
      var lineLabel = document.querySelector('span.head-round-label');
      var lineState = document.querySelector('span.head-round-state');
      if (lineLabel) lineLabel.textContent = roundPageLabel(currentRound, (cur && cur.title) || '');
      if (lineState) lineState.textContent = m.text;
    }
    var pillCount = document.querySelector('button#round-pill-count');
    if (pillCount) {
      var rounds = board.rounds || [];
      var waits = rounds.some(function (r) { return r.n !== currentRound && roundWaits(r, now); });
      pillCount.setAttribute('aria-label', roundCountName(currentRound, rounds.length, waits));
      pillCount.classList.toggle('round-pill-count-owed', waits);
    }
    var cd = document.querySelector('span#round-countdown');
    if (cd) {
      // The newest unsent page's wait, shown only on that page: Send answers the
      // page on screen, and an older page's wait is never the one an agent holds.
      var text = currentRound === openRoundNumber() ? roundCountdownText(cur, now) : null;
      cd.textContent = text || '';
      cd.title = text ? ROUND_COUNTDOWN_TITLE : '';
      cd.classList.toggle('visible', !!text);
    }
    qsa('.page-comments', document).forEach(function (panel) {
      if (panel.classList.contains('expired')) return;
      var section = panel.closest('.round');
      var n = section ? parseInt(section.getAttribute('data-round'), 10) : NaN;
      if (!isFinite(n)) return;
      var round = roundEntry(n);
      // The second way a page round's compose surface stops being live, and the
      // one nothing here used to notice: the conversation that owned this board
      // declared a boundary and 'abandonOpenRounds' (src/board.mjs) closed the
      // round out from under this tab. That is not a clock fact -- the deadline
      // can still be an hour away -- so the two branches are asked separately,
      // and the abandoned one is asked off 'status' alone. A round that went
      // 'sent' is deliberately not here: its whole section is replaced by the
      // server's own historical markup on the 'submitted' push.
      var abandoned = !!round && round.status === 'abandoned';
      if (abandoned || (roundIsAwaitedOpen(round) && !roundIsCurrentlyAwaited(round, now))) {
        // Last exit before the freeze. The Send control is the only thing that ever
        // moves 'pendingComments' to the board, so freezing it with the queue still
        // in it would leave a reviewer's typed comments on screen looking saved,
        // with no way out of this browser. Flushed
        // first, frozen second -- the payload is captured synchronously inside
        // submitPageRound, so the disable sweep below cannot race it.
        //
        // Both closes flush, ADR 114: an abandoned round takes a Send exactly like
        // a lapsed one, so the queue this tab is holding has somewhere to go on
        // either path and the reviewer keeps what they typed. The abandoned branch
        // used to skip the flush and say so on the control instead, back when the
        // daemon answered that submit 409.
        flushPendingOnExpiry(n);
        panel.classList.add('expired');
        qsa('input, button', panel).forEach(function (el) { el.disabled = true; });
        // Frozen, but not mute: the control stays on screen saying where the
        // comments went (badge.mjs's own comment on this label). Set after the
        // disable sweep so it cannot be re-enabled by it.
        var expiredSend = panel.querySelector('.page-send-btn');
        if (expiredSend) {
          expiredSend.textContent = PAGE_SEND_EXPIRED_LABEL;
          expiredSend.title = PAGE_SEND_EXPIRED_TITLE;
        }
      }
    });
    // A page round that just expired must stop offering its click-to-anchor
    // gesture too, even mid-hover -- broadcastStageMode re-tells every wired
    // stage its current allowance the same way any other mode change does.
    broadcastStageMode();
  }

  /** Repaint every control that names a round, from currentRound and 'board'.
   * Called on every flip AND after every push that changes what the rounds are
   * (a new one arriving, an earlier one going sent), so the pager, the body's
   * layout classes and the send bar are always one consistent statement about
   * the same page.
   *
   * Entries are created once and updated in place, never rebuilt wholesale:
   * rounds are only ever appended (src/board.mjs never removes one), and a
   * rebuild would drop keyboard focus out of the control the reviewer is
   * tabbing through.
   *
   * The explicit 'disabled = false' is the pager's carve-out from the read-only
   * hydrate pass at the top of this file, which hard-disables every button on
   * the page: an archive's rounds are pages too, and flipping between them is
   * navigation, not editing (the same carve-out .pull-out and #theme-toggle
   * already have, made here rather than there because this function has to write
   * these buttons' disabled state anyway). */
  function refreshPager() {
    var rounds = board.rounds || [];
    var nav = pagerNav();
    if (nav) {
      rounds.forEach(function (r) {
        var btn = nav.querySelector('.round-page[data-round="' + r.n + '"]');
        if (!btn) {
          btn = document.createElement('button');
          btn.setAttribute('type', 'button');
          btn.setAttribute('data-round', String(r.n));
          nav.appendChild(btn);
        }
        btn.className = 'round-page'
          + (r.n === currentRound ? ' round-page-current' : '')
          + (roundOwesAnswer(r) ? ' round-page-owed' : '');
        // Numeral on the face, full name as the accessible name and the hover
        // title -- the same split roundPagerMarkup renders at first paint (see
        // roundNumberLabel).
        var full = roundPageLabel(r.n, r.title || '');
        btn.textContent = String(r.n);
        btn.setAttribute('title', full);
        btn.setAttribute('aria-label', full);
        if (r.n === currentRound) btn.setAttribute('aria-current', 'page');
        else btn.removeAttribute('aria-current');
        btn.disabled = false;
      });
    }
    var caption = document.querySelector('div#round-pager-caption');
    if (caption) {
      var cur = null;
      rounds.forEach(function (r) { if (r.n === currentRound) cur = r; });
      caption.textContent = roundPageLabel(currentRound, (cur && cur.title) || '');
    }
    var rns = rounds.map(function (r) { return r.n; });
    var first = rns.length ? rns[0] : 1;
    var last = rns.length ? rns[rns.length - 1] : 1;
    // Disabled at the ends, never hidden: a control that disappears at round 1
    // is a control the reviewer has to find again at round 2.
    qsa('button[data-step]').forEach(function (btn) {
      btn.disabled = Number(btn.getAttribute('data-step')) < 0 ? currentRound <= first : currentRound >= last;
    });
    var pillCount = document.querySelector('button#round-pill-count');
    if (pillCount) {
      pillCount.textContent = roundCountLabel(currentRound, rounds.length);
      pillCount.disabled = false;
    }

    // The layout follows the PAGE, not the board (entry 42: "a page-board round
    // is one page, filling the viewport; a question round is another"). This is
    // what lets one thread hold both -- the artifact keeps the full-viewport
    // page it was rendered as, and flipping to the question round puts the
    // ordinary column back with no reload.
    document.body.classList.toggle('page-board', isPageRound(blocksOfRound(currentRound)));

    // ADR 98: the comment-mode toggle follows the page it's ON, not the board --
    // a thread can hold a Commentable round next to an all-question one, and
    // flipping between them has to re-decide the toggle exactly like it
    // re-decides 'page-board' just above. src/render.mjs makes the identical
    // call at first paint (from the round initially in view), off the same
    // roundHasCommentable; this is what keeps it correct after every flip too.
    var roundUncommentable = !roundHasCommentable(blocksOfRound(currentRound));
    document.body.classList.toggle('round-uncommentable', roundUncommentable);
    // QUIRKS.md "readonly is locked twice", applied to this gate too: hiding
    // the CONTROL (the CSS rule above) is only half the lock. A reviewer who
    // turned comment mode on before flipping here would otherwise keep
    // commentMode true with no visible toggle left to turn it back off --
    // every ordinary answer gesture on the arriving round would go on raising
    // the "answers locked" Notice at them for good, which is ADR 98's own
    // Context, reached by a flip rather than a first paint. setCommentMode(false)
    // is the JS half: it turns the STATE off, not merely the control that
    // would have. Reachable from every refreshPager caller, including the SSE
    // catch-up/push paths, not only goToRound.
    if (roundUncommentable && commentMode) setCommentMode(false);

    // "A page already sent is read-only" -- the guarantee the deleted history
    // rail carried. The stylesheet's body.sent-page rules are the visible half;
    // the send bar is the half no round-scoped mechanism can reach, since its
    // buttons live outside every round section (the same gap that once let a
    // double click submit an already-sent round twice -- see setSendBarEnabled).
    var entry = roundEntry(currentRound);
    var sentPage = !!entry && entry.status === 'sent';
    document.body.classList.toggle('sent-page', sentPage);
    // ADR 101, and the same second half roundUncommentable takes just above:
    // the stylesheet hides the toggle on a sent round, and hiding the CONTROL
    // is only ever half the lock. A reviewer who had comment mode on when the
    // round went out -- their own Send, or another tab's, both of which land
    // here via goToRound -- would otherwise be left with the mode still true,
    // a crosshair over an exchange that has already gone, and no visible
    // toggle to turn it back off. Turning the STATE off is the JS half.
    if (sentPage && commentMode) setCommentMode(false);
    if (!submitInFlight) setSendBarEnabled(currentPageSendable());

    refreshAwaitDisplay();
    fitPager();
  }

  var pagerOpen = false;

  function pagerNav() {
    return document.querySelector('nav#round-pager');
  }

  function pagerEntry(nav, n) {
    return nav.querySelector('.round-page[data-round="' + n + '"]');
  }

  function showPagerItems(nav, items) {
    qsa('.round-gap', nav).forEach(function (gap) { gap.replaceWith(); });
    qsa('.round-page', nav).forEach(function (btn) {
      var at = items.indexOf(parseInt(btn.getAttribute('data-round'), 10));
      if (at === -1) { btn.setAttribute('hidden', ''); return; }
      btn.removeAttribute('hidden');
      if (items[at - 1] !== 'gap') return;
      var gap = document.createElement('button');
      gap.setAttribute('type', 'button');
      gap.className = 'round-gap';
      gap.textContent = '…';
      gap.setAttribute('title', PAGER_GAP_LABEL);
      gap.setAttribute('aria-label', PAGER_GAP_LABEL);
      nav.insertBefore(gap, btn);
    });
  }

  /** The row wraps rather than overflows, so it fits while its last entry is on
   * its first one's line. */
  function pagerOnOneLine(nav) {
    var shown = qsa('.round-page', nav).filter(function (btn) { return !btn.hasAttribute('hidden'); });
    return shown.length < 2 || !(shown[shown.length - 1].offsetTop > shown[0].offsetTop);
  }

  /** Fold the pager to what its row can hold, measured on the page as it is now:
   * every number while they fit, or while the reviewer has them open. */
  function fitPager() {
    var nav = pagerNav();
    if (!nav) return;
    var active = document.activeElement;
    var focused = active && active.closest && active.closest('nav#round-pager') ? active : null;
    var narrow = !!(narrowWindow && narrowWindow.matches);
    var lede = nav.querySelector('.round-pager-lede');
    if (lede && narrow) lede.setAttribute('hidden', '');
    else if (lede) lede.removeAttribute('hidden');

    var rounds = board.rounds || [];
    var numbers = rounds.map(function (r) { return r.n; });
    showPagerItems(nav, numbers);
    if (narrow || pagerOnOneLine(nav)) pagerOpen = false;
    else if (!pagerOpen) {
      showPagerItems(nav, foldRounds({
        rounds: numbers,
        current: currentRound,
        owed: rounds.filter(roundOwesAnswer).map(function (r) { return r.n; }),
      }));
    }

    var current = pagerEntry(nav, currentRound);
    if (focused && (!focused.parentElement || focused.hasAttribute('hidden'))) {
      var heir = (focused.classList.contains('round-gap') && nav.querySelector('.round-gap')) || current;
      if (heir) heir.focus({ preventScroll: true });
    }
    if (current) {
      var row = nav.getBoundingClientRect();
      var box = current.getBoundingClientRect();
      if (box.top < row.top) nav.scrollTop -= row.top - box.top;
      else if (box.bottom > row.bottom) nav.scrollTop += box.bottom - row.bottom;
    }
    liftSendBar();
  }

  function setPillListOpen(open) {
    var dock = document.querySelector('div.round-pager-dock');
    var count = document.querySelector('button#round-pill-count');
    if (!dock || !count) return;
    dock.classList.toggle('round-pager-open', open);
    count.setAttribute('aria-expanded', open ? 'true' : 'false');
    if (!open) return;
    fitPager();
    var current = pagerEntry(pagerNav(), currentRound);
    if (current) current.focus({ preventScroll: true });
  }

  function pillListOpen() {
    var dock = document.querySelector('div.round-pager-dock');
    return !!dock && dock.classList.contains('round-pager-open');
  }

  function openPager() {
    var nav = pagerNav();
    var revealed = qsa('.round-page', nav).filter(function (btn) { return btn.hasAttribute('hidden'); })[0];
    pagerOpen = true;
    fitPager();
    if (revealed) revealed.focus({ preventScroll: true });
  }

  /** Where the dock reaches across to Send or Discuss, the bar holds them above it.
   * Sideways only, which lifting them does not change. */
  function liftSendBar() {
    var dock = document.querySelector('div.round-pager-dock');
    if (readonly || !sendBar || !dock) return;
    var reach = dock.getBoundingClientRect();
    var lifted = qsa('.btn-discuss, .btn-send', sendBar).some(function (btn) {
      var box = btn.getBoundingClientRect();
      return box.width > 0 && box.left < reach.right && reach.left < box.right;
    });
    if (lifted === sendBar.classList.contains('lifted')) return;
    sendBar.classList.toggle('lifted', lifted);
    redockSendBar();
  }

  /** Flip to round 'n'. The one writer of currentRound.
   *
   * Refuses a round with no section on the page rather than blanking the board:
   * a push that threw partway leaves a 'board' naming a round its DOM has never
   * held, and the next catch-up repairs that (drawnBoard).
   *
   * The pins are recomputed because a hidden page is a page with no layout: a
   * stage inside display:none reports a zero-sized box, so a pin drawn while it
   * was hidden is drawn in the wrong place. Same call the resize handler and
   * every push already make, for the same reason.
   *
   * scrollIntoView rather than a bare scroll-to-top: an ordinary round can be
   * taller than the viewport, so arriving at a new page still scrolled halfway
   * down the last one is the one thing that would make a flip feel broken.
   * '.round' carries scroll-margin-top: var(--head-clear), so the arriving page
   * clears the sticky header. Guarded on the method existing at all
   * (test/dom-stand-in.mjs records the call rather than performing it). */
  function goToRound(n, scroll) {
    var section = roundSectionEl(n);
    if (!section) return;
    // An armed Send rang a question on the page being left; armed on the
    // arriving page it would send that page with no check at all.
    var flipped = n !== currentRound;
    if (flipped && sendArmed) disarmSend();
    // What the top strip's and the ⋯ menu's Download said of the round being left (sayByDownload).
    if (flipped) qsa('.head-download, .round-download.corner-item').forEach(function (btn) { sayByDownload(btn, null); });
    currentRound = n;
    qsa('.round').forEach(function (s) { s.classList.toggle('round-current', s === section); });
    // The arriving page's diagrams are drawn now, not at load: a diagram drawn
    // while its round was the hidden page is blank (mermaidNodeOnScreen), so
    // the render pass left them as source until this flip. Queued, so it runs
    // after this flip has settled and skips anything already drawn.
    renderMermaidBlocks(section);
    // The arriving page's stages, held when the page was served (ADR 164), are read now,
    // in one read with any others still held on it.
    if (flipped) fillHeldStages();
    refreshPager();
    // ADR.md entry 40's chrome belongs to the page that earned it, so it is
    // re-derived here from whatever the page flipped TO last reported -- after
    // refreshPager, which is what puts (or takes) 'page-board' on <body>.
    //
    // Derived, never cleared, and that is the whole fix for the return flip: an
    // arriving page whose stage was left scrolled halfway down comes back at that
    // same offset (a display:none frame keeps its inner scroll and fires no event
    // on re-show -- QUIRKS.md), so a clear-on-flip left the reviewer mid-artifact
    // with an expanded header over the top of it and no way back up until they
    // happened to scroll again. Reading the record instead makes the flip in and
    // the flip out the same computation.
    //
    // Derived here on the flip and NOT in refreshPager: that function is a
    // repaint, called on hydrate and on an SSE catch-up as well as from here, and
    // an earlier version that cleared there wiped the condensed header out from
    // under a reviewer who was still scrolled into the artifact and had not
    // flipped anywhere.
    //
    // refreshCondenseChrome, not refreshStageChrome directly: a flip can land
    // on either board type, and refreshStageChrome
    // alone now only ever answers for a page board -- it deliberately leaves an
    // ordinary board's own '--stage-p' untouched (see its own comment) so a
    // stray stage message cannot fight the document-scroll-driven value. Landing
    // on an ordinary board therefore needs refreshDocumentScrollChrome called
    // instead, or the header would keep whatever condense state the PREVIOUS
    // (page-board) page had earned, floating a pill over a column that has
    // nothing to do with it.
    refreshCondenseChrome();
    // The band belongs to the page just flipped TO, same reasoning as
    // refreshCondenseChrome just above: a page board arriving here needs its
    // stage topped up, and a round that isn't one is simply ignored by
    // reportStageBand's own page-board gate.
    reportStageBand();
    // The arriving page's end is watched from here, unseen until it reports.
    if (flipped) { railIntersecting = false; setupSendBarDock(); }
    updateQuestionsLeftPill();
    refreshPins(document);
    if (scroll !== false && section.scrollIntoView) section.scrollIntoView({ block: 'start' });
  }

  /** One step either way, clamped at both ends. Shared by the chevrons and the
   * arrow keys, so a step means the same thing however it was asked for. */
  function stepRound(delta) {
    var rns = (board.rounds || []).map(function (r) { return r.n; });
    var i = rns.indexOf(currentRound);
    if (i === -1) return;
    var target = rns[i + delta];
    if (target == null) return;
    goToRound(target);
  }

  /** The send bar drops its blur scrim and docks flush
   * the instant the page on screen's own end scrolls into view (.round-end --
   * every unsent question page carries one, see renderRoundSection's own
   * comment, so the current page's is observed, re-chosen on every flip), and
   * floats over content the rest of the time. An IntersectionObserver on the rail itself, and now
   * the only one on the page: the round badge's own band observer went with the
   * layout it measured (see "rounds are the board's pages" above). This one is
   * untouched by that, because it asks about the round you are ON, which is
   * exactly the round a page shows -- no scroll handler, and the default
   * root/rootMargin/threshold are already what "on screen" means here.
   *
   * Guarded twice, belt and suspenders (QUIRKS.md "Readonly is locked twice"):
   * '.send-bar' is already 'display: none' under body.readonly,
   * but bailing here too means an archive never even constructs the observer.
   * Also guarded on IntersectionObserver existing at all -- test/dom-stand-in.mjs
   * has none (QUIRKS.md "The stand-in has no layout"), and a browser too old to
   * have it should still show a working, permanently-floating send bar rather
   * than throw.
   *
   * Re-run wherever the round set changes: the set of '.round-end'
   * elements on the page changes exactly when the set of '.round' sections
   * does -- a round arriving over SSE adds one, a round collapsing into history
   * (markRoundHistory) removes one. No '.round-end' at all (every round sent,
   * nothing left to reach) leaves the bar in its ordinary floating state.
   *
   * This is also the pill's own
   * signal now: one IntersectionObserver on the closing rail drives both, so
   * the two can never disagree and no scroll handler is introduced. railIntersecting
   * (above) is written ONLY here, and updateQuestionsLeftPill is called on every
   * branch that changes what it should read -- never a second, independent
   * observer, which is the whole point. */
  function setupSendBarDock() {
    if (readonly) return;
    if (!sendBar) return;
    if (typeof IntersectionObserver !== 'function') return;
    if (sendBarDockObserver) sendBarDockObserver.disconnect();
    var page = roundSectionEl(currentRound);
    var rail = page ? page.querySelector('.round-end') : null;
    if (!rail) { sendBar.classList.remove('docked'); railIntersecting = false; updateQuestionsLeftPill(); return; }
    // The viewport's bottom strip is not free space: '.send-bar' is sticky at
    // 'bottom: 0' and drawn over it, so a default-margin observer flips
    // 'docked' the instant the rail's first pixel enters the viewport -- while
    // that pixel is still BEHIND the bar. That window (the bar's own height,
    // measured in Chrome at ~77px) used to be covered by the docked bar's top
    // hairline; it was removed on the grounds that the rail is
    // already a line two rows above, which is only true once the rail has
    // cleared the bar. Shrinking the observer's root by the bar's height is
    // what makes that premise true: 'docked' now means "the rail is on
    // screen AND above the bar", and until then the bar keeps its gradient
    // scrim, which is the treatment for content still running on underneath.
    // Measured at observe time rather than hardcoded, for the same reason
    // '--round-pager-dock-h' is measured: the bar grows a row on narrow
    // windows (the 560px breakpoint near the end of src/styles.mjs).
    var barHeight = sendBarDockHeight = Math.round(sendBar.getBoundingClientRect().height);
    sendBarDockObserver = new IntersectionObserver(function (entries) {
      var entry = entries[0];
      var intersecting = !!entry && entry.isIntersecting;
      sendBar.classList.toggle('docked', intersecting);
      railIntersecting = intersecting;
      updateQuestionsLeftPill();
    }, { rootMargin: '0px 0px -' + barHeight + 'px 0px' });
    sendBarDockObserver.observe(rail);
  }

  var sendBarDockHeight = 0;

  /** The dock's margin is the bar's height, so it is taken again when that changes. */
  function redockSendBar() {
    if (!sendBarDockObserver) return;
    if (Math.round(sendBar.getBoundingClientRect().height) !== sendBarDockHeight) setupSendBarDock();
  }

  /** '.page-comments' (a page board's Tray) has to clear
   * '.round-pager-dock', the round pager's fixed bottom-centre box. A
   * ResizeObserver on the dock is the mechanism that survives: it measures the
   * dock's REAL box, independent of where either element sits in the tree, and
   * writes it to '--round-pager-dock-h' (src/styles.mjs's '.page-comments'),
   * which recomputes its 'bottom' every time the property changes -- CSS custom
   * properties are live, so no second call is needed to push the new value into
   * layout. Observed rather than measured once at load, so a change to the dock's
   * own font size, padding or row count carries with it.
   *
   * A number typed into the stylesheet cannot do this: the dock's height changes
   * with its own content ('2379f12' grew it from one row to two and broke exactly
   * that kind of number). CSS anchor positioning ('anchor()') was tried and
   * reverted -- it requires the anchor to precede the positioned element in DOM
   * order, which the dock does not (it renders after '.blocks', and
   * '.page-comments' is nested inside a block within '.blocks'), and it hit a
   * second, separate containing-block failure even after that was worked around:
   * confirmed wrong in a real browser (computed 'bottom: auto'), a class of
   * failure this repo's DOM stand-in cannot see at all (QUIRKS.md "The stand-in
   * has no layout" -- no ResizeObserver either, hence the guard below). */
  function setupPagerDockHeightTracking() {
    var dock = document.querySelector('div.round-pager-dock');
    if (!dock) return;
    // Both writers report the same box. 'contentRect' is the CONTENT box and
    // this measurement is the BORDER box; they agree only while the dock has no
    // padding or border, which is exactly the assumption the comment below
    // refuses to make about its own future ("a future change to the dock's own
    // font size, padding or row count"). A zero is never written: a dock that
    // measures 0 at hydrate (display:none on a board that has not painted it
    // yet) would otherwise replace the stylesheet's 84px fallback with nothing,
    // and on the no-ResizeObserver path nothing would ever correct it.
    function write(h) {
      if (!(h > 0)) return;
      document.documentElement.style.setProperty('--round-pager-dock-h', h + 'px');
    }
    // Measured once here, and only THEN observed -- the same correction
    // measurePillHalf's own wiring carries, for the identical reason: measured in
    // Chrome, a ResizeObserver on an element already laid out and never resized
    // again delivers nothing at all. Without this explicit first measure, a board
    // whose dock loads at its final size (most of them) leaves the property unset
    // for the whole session, and every rule that reads it -- '.page-comments''s
    // clearance and the sent round's own bottom reservation, both in
    // src/styles.mjs -- silently runs on its 84px fallback instead of the real
    // 63.4px. Not a crash: a too-large fallback over-reserves rather than
    // overlapping, so it reads as slightly loose spacing.
    // reportStageBand reads the dock's own box again rather than this property
    // (the stand-in's getComputedStyle cannot see a runtime
    // .style.setProperty write, only a static stylesheet, so the bottom band is
    // measured straight off the element every time, same as write() does here),
    // and is called alongside write() so the two never drift apart on which dock
    // height is current.
    write(dock.getBoundingClientRect().height);
    reportStageBand();
    if (typeof ResizeObserver !== 'function') return;
    // The entry is deliberately unread: its 'contentRect' is the content box,
    // and write() wants the border box on both paths (see its comment). The
    // observer here is a trigger, not a source of the measurement.
    var ro = new ResizeObserver(function () {
      write(dock.getBoundingClientRect().height);
      reportStageBand();
      liftSendBar();
      redockSendBar();
    });
    ro.observe(dock);
    if (sendBar) qsa('.btn-discuss, .btn-send', sendBar).forEach(function (btn) { ro.observe(btn); });
  }

  setupSendBarDock();
  setupPagerDockHeightTracking();
  // The page is already painted on the right round (renderBoardPage), so this
  // only brings the CONTROLS up to it -- no flip, no scroll. It is also what
  // re-enables the pager in a read-only archive, after the blanket disable pass
  // at the top of this file (see refreshPager's own comment), and (via
  // refreshAwaitDisplay) fills in the real countdown figure this page's own
  // first paint deliberately left for the client to compute (badge.mjs's
  // header comment on why -- no 'Date.now()' at render time).
  refreshPager();
  // The pill's first paint is the open round's whole question count
  // (openRoundQuestionCount, src/render.mjs): "nothing is answered yet
  // server-side while a round is open" held for every widget until a rank list
  // became answered by the order it shows, which no stored answer records. So
  // the client's own count -- the one collectAnswers computes, the same one the
  // guard reads -- takes over here at hydrate, exactly as the countdown figure
  // above does, and the two can never report different totals.
  updateQuestionsLeftPill();
  if (pendingComments.length) refreshPins(document);
  // AC 5: an awaited page round opens with comment mode ON, so the reviewer
  // never has to find the toggle first -- the hint inside the empty
  // Tray (renderPageCommentPanel, src/render.mjs) is what teaches the
  // click-to-comment gesture instead, since the toggle itself is no longer
  // what reveals it here. 'roundIsCurrentlyAwaited', not merely
  // 'roundIsAwaitedOpen': an already-expired round has nothing to teach the
  // gesture FOR (AC 12 turns it read-only before the reviewer can act on it
  // either way), so this only ever fires for a round that genuinely still has
  // time on the clock. Once only, here at hydrate -- flipping to a DIFFERENT
  // awaited page round later does not re-force the toggle, so a reviewer who
  // deliberately turned it off keeps it off (ADR.md entry 40's own "the mode
  // is switched mid-read, not suspended by the scroll" already makes this the
  // reviewer's own control from here on).
  if (isPageRound(blocksOfRound(currentRound)) && roundIsCurrentlyAwaited(roundEntry(currentRound), Date.now())) {
    setCommentMode(true);
  }
  // A round left open on screen
  // has to count down and can revert to read-only entirely on its own, with
  // nobody touching anything -- the periodic half of refreshAwaitDisplay,
  // beside the flip-triggered call in refreshPager and the 'awaitExpired' SSE
  // nudge below. Skipped in a read-only archive: there is no live board for
  // any of this to change. 'unref'd, same discipline as
  // src/pomodoro.mjs's own timer and src/server.mjs's SSE heartbeat -- a
  // lingering interval must never be the reason an in-process check's node
  // process fails to exit on its own (a real browser has no 'unref', so the
  // guard is a no-op there and the interval just runs).
  if (!readonly) {
    var awaitTickTimer = setInterval(refreshAwaitDisplay, 20000);
    if (awaitTickTimer && typeof awaitTickTimer.unref === 'function') awaitTickTimer.unref();
  }

  // The three round controls, all wired to the same two functions. The pill is
  // delegated at the <nav> rather than per entry, so an entry created later by
  // refreshPager (a round arriving over SSE) is live the moment it exists,
  // with no second wiring pass and no chance of a double-registered listener.
  qsa('button[data-step]').forEach(function (btn) {
    btn.addEventListener('click', function () { stepRound(Number(btn.getAttribute('data-step'))); });
  });
  var roundPagerNav = pagerNav();
  if (roundPagerNav) {
    roundPagerNav.addEventListener('click', function (ev) {
      if (!ev.target || !ev.target.closest) return;
      if (ev.target.closest('.round-gap')) { openPager(); return; }
      var btn = ev.target.closest('.round-page');
      if (!btn) return;
      pagerOpen = false;
      var picked = pillListOpen();
      setPillListOpen(false);
      var n = parseInt(btn.getAttribute('data-round'), 10);
      if (isFinite(n)) goToRound(n);
      if (picked) roundPillCountBtn.focus({ preventScroll: true });
    });
  }
  var roundPillCountBtn = document.querySelector('button#round-pill-count');
  if (roundPillCountBtn) {
    roundPillCountBtn.addEventListener('click', function () { setPillListOpen(!pillListOpen()); });
    document.addEventListener('click', function (ev) {
      if (!pillListOpen() || (ev.target && ev.target.closest && ev.target.closest('.round-pager-dock'))) return;
      setPillListOpen(false);
    });
    document.addEventListener('keydown', function (ev) {
      if (ev.key !== 'Escape' || !pillListOpen()) return;
      setPillListOpen(false);
      roundPillCountBtn.focus({ preventScroll: true });
    });
  }
  window.addEventListener('resize', fitPager);
  if (document.fonts && document.fonts.ready) document.fonts.ready.then(fitPager);

  /** Go to the round that still needs an answer -- now a page flip, not a
   * scroll (ADR.md entry 42). Inert exactly when that page is already the one
   * showing, and inert when nothing is open at all (every round already sent,
   * nothing left to go to).
   *
   * Shared by arrival from the index (below) -- the banner's own click target
   * is a DIFFERENT function, jumpToStrandedRound (further below), because it
   * wants a different round (criterion 12: the oldest still awaited, not the
   * latest unsent one this one names). Both exist for the same reason: each is
   * the reviewer saying "take me to the thing that needs an answer", just
   * naming a different "thing". One implementation per meaning, so neither can
   * drift into disagreeing with itself about where that is -- and this one
   * routes through goToRound, so it cannot drift from the pager either.
   *
   * ADR.md entry 42: the header's own round badge used to be a third caller,
   * deferring to this same function on click rather than navigating on its
   * own -- the badge is gone, and this function stays
   * exactly as it was for its remaining caller. */
  function jumpToOpenRound() {
    var target = openRoundNumber();
    if (target == null || target === currentRound) return;
    goToRound(target);
  }

  // Arriving from the index, whose live rows link to '#open-round'
  // (src/indexpage.mjs): land on the round that still needs an answer rather
  // than on round 1 of a thread the reviewer has already answered most of. A
  // sentinel resolved here, not a native fragment jump to a per-round id --
  // markdown blocks are snapshotted from arbitrary files and their headings mint
  // ids on this very page (test/check-archive-ids.mjs), so no id this page emits
  // for its own structure is safe to navigate by. Inert when nothing is open, and
  // inert when the open round is ALREADY the page showing (jumpToOpenRound's own
  // guard) -- which since a board opens on its newest round is now the ordinary
  // case, the open round usually being the newest. Read defensively: location is
  // whatever scope the script runs in supplies, and a hash-less stand-in
  // (test/dom-stand-in.mjs) must not throw here.
  //
  // Deferred past 'load' and one frame, NOT run inline here, which is where this
  // first shipped and did nothing at all: a module script runs before the
  // document finishes loading, and the browser's own post-load scroll
  // positioning for the navigation then overwrites whatever the page scrolled
  // itself to. Verified in Chrome against a three-round board -- inline, the page
  // sat at the top with the badge still reading "round 1 of 3"; the identical
  // scrollIntoView issued after load lands on round 3 every time. The frame is
  // what keeps the smooth scroll (src/styles.mjs: html { scroll-behavior:
  // smooth }) from being started and immediately cancelled by that same
  // positioning pass. Both fallbacks matter for the DOM stand-in, which has
  // neither requestAnimationFrame nor a load event: there, the jump simply
  // happens straight away.
  function afterPaint(fn) {
    if (typeof requestAnimationFrame === 'function') requestAnimationFrame(fn);
    else fn();
  }

  /** The scaffold every fragment sentinel below shares: jump runs once the page has
   * loaded when it opens on the sentinel (opensOn() true), at once when it already has,
   * and, with onHashchange, on every 'hashchange' for a tab already open on this board. */
  function onFragmentSentinel(opensOn, jump, onHashchange) {
    if (opensOn()) {
      if (document.readyState === 'complete') jump();
      else window.addEventListener('load', jump);
    }
    if (onHashchange) window.addEventListener('hashchange', jump);
  }

  function jumpToOpenRoundAfterPaint() {
    afterPaint(jumpToOpenRound);
  }
  onFragmentSentinel(function () { return !!location && location.hash === '#open-round'; }, jumpToOpenRoundAfterPaint, false);

  /** The banner's own click target -- by design it resolves to the oldest
   * round still waiting at the moment it is clicked. Deliberately NOT openRoundNumber() -- that names the LATEST
   * unsent round, which is right for '#open-round' (arriving from the index)
   * and for what this page can still submit, but wrong here: a lapsed round
   * must never outrank an older one still genuinely awaited, and 'sent' vs
   * 'not sent' is not the same question as 'awaited' at all (a page round can
   * be unsent and still not awaited, ADR.md entry 35). Walks ascending
   * board.rounds and returns the FIRST match, so it is the oldest by
   * construction, reading roundIsAwaited -- the same predicate markPendingRound
   * gates the tab mark on -- off the live 'board' SSE keeps current, so a
   * click landing on a tab that has been open and pushing to in the
   * background resolves against whatever is awaited right now, not whatever
   * was awaited when the banner first fired. */
  function oldestAwaitedRoundNumber() {
    var rounds = board.rounds || [];
    var now = Date.now();
    for (var i = 0; i < rounds.length; i++) {
      // roundIsCurrentlyAwaited, NOT roundIsAwaited: the bare flag is write-once
      // in the only direction that matters here, because applySubmit
      // (src/board.mjs) stamps 'status: sent' on an answered round and leaves
      // 'awaited: true' standing. Reading the flag alone therefore resolved this
      // click to the first round the reviewer had ALREADY ANSWERED, on every
      // board past its first exchange -- which is every board this feature is
      // for. This is the same predicate the countdown and the send surface read
      // (roundIsAwaitedOpen plus a live deadline), so the page cannot disagree
      // with itself about which round is waiting; and it is what the daemon's own
      // waitingRounds (src/badge.mjs) asks, so the click lands on the round the
      // banner was raised about rather than on some earlier one.
      if (roundIsCurrentlyAwaited(rounds[i], now)) return rounds[i].n;
    }
    return null;
  }

  function jumpToStrandedRound() {
    var target = oldestAwaitedRoundNumber();
    if (target == null || target === currentRound) return;
    goToRound(target);
  }

  // '#stranded-round': the daemon's banner click, distinct from '#open-round'
  // (src/indexpage.mjs's live rows, above) so that sentinel's own "latest
  // unsent round" meaning is untouched -- src/notify.mjs and bin/notify.m
  // compose the URL this reads.
  //
  // Checked from four edges, not just 'load' the way '#open-round' is: the
  // commonest stranded shape is a hidden-but-CONNECTED tab, so the click is a
  // same-document fragment change on a tab that is already open -- no 'load'
  // fires at all, only 'hashchange'. And a second click landing while the tab
  // is still sitting at this exact hash from an earlier one is not even a
  // navigation the browser reports -- revealing an already-frontmost-URL tab
  // is silent, hash unchanged, no 'hashchange' either -- so this also rides
  // 'visibilitychange' and 'focus', below, the two edges that mean the
  // reviewer just arrived (not 'blur', which means the opposite).
  // The hash is consumed (cleared, no navigation) the instant it is read, so
  // an ordinary LATER refocus -- the reviewer having since navigated on their
  // own -- can never re-trigger the jump and steal it back; and because it is
  // cleared, a genuine follow-up click reusing the same literal hash value is
  // once again a real change from the browser's point of view, so it is
  // detected the same way the first one was.
  function onStrandedRound() {
    return !!location && location.hash === '#stranded-round';
  }
  function maybeJumpToStrandedRound() {
    if (!onStrandedRound()) return;
    if (window.history && typeof window.history.replaceState === 'function') {
      window.history.replaceState(null, '', location.pathname + location.search);
    } else {
      location.hash = '';
    }
    afterPaint(jumpToStrandedRound);
  }
  onFragmentSentinel(onStrandedRound, maybeJumpToStrandedRound, true);

  // '#question:<round>:<question id>': a mission card's Merge (src/indexpage.mjs, ADR
  // 142) opens the landing brief at its merge question rather than answering it, and
  // '#round:<round>' opens the round waiting on the PM, which a later round of its board
  // may sit past. A sentinel resolved here for the reason '#open-round' is: no id this
  // page emits is safe to navigate by, and no heading slug holds a colon. The round is
  // flipped to, without its own scroll for a question, whose top is then put on screen
  // and given the focus, the questions-left pill's landing. Run after load and one
  // frame, as '#open-round' is, and on 'hashchange' for a tab already on this board.
  // Inert on a round or question this page does not hold.
  function fragmentQuestion() {
    var m = location && /^#(?:round:([0-9]+)|question:([0-9]+):([a-z]+[0-9]+))$/.exec(location.hash || '');
    return m ? { round: Number(m[1] || m[2]), id: m[3] } : null;
  }
  function jumpToFragmentQuestion() {
    var target = fragmentQuestion();
    var section = target && roundSectionEl(target.round);
    if (!section) return;
    if (!target.id) {
      if (target.round !== currentRound) goToRound(target.round);
      return;
    }
    var block = section.querySelector('.question-block[data-block-id="' + target.id + '"]');
    if (!block) return;
    if (target.round !== currentRound) goToRound(target.round, false);
    goToQuestion(block);
  }
  onFragmentSentinel(fragmentQuestion, function () { afterPaint(jumpToFragmentQuestion); }, true);

  /** Enable/disable BOTH send-bar buttons together. They live in .send-bar,
   * outside any round section, so markRoundHistory (which disables everything
   * inside the round it collapses) never reaches them -- that is precisely how a
   * plain double-click used to submit an already-sent round a second time,
   * duplicating its comments and their pin numbers. Never re-enables anything in
   * readonly mode, where every control is hard-disabled at hydrate.
   *
   * And never on a PAGE-BOARD page (ADR.md entry 35: a rendered page is a thing
   * you read, not a form you submit). The stylesheet hides the whole bar there
   * ('body.page-board .send-bar'), which is why the markup keeps it at all -- a
   * comment queued on the artifact rides the next round's submit, and that round
   * is a page next door, not a reload -- but hiding a control is not disabling
   * one, and the two mechanisms are exactly as independent here as QUIRKS.md
   * ("Readonly is locked twice") records them being for body.readonly. Left to
   * CSS alone, the document-level Cmd/Ctrl+Enter handler (which gates on this
   * button's own 'disabled' and nothing else) reached a hidden but perfectly
   * live Send: one chord closed the artifact's round and flushed every queued
   * comment into a submit no agent was waiting on. Fixed HERE rather than in
   * that handler because "a page board is not sendable" is a property of the
   * page, so every route to Send -- the chord, a forced press on the hidden
   * button, a future control that calls submitBoard -- has to meet it, not just
   * the one route the defect was found through.
   *
   * Narrow on purpose: it is the PAGE that refuses, not the board. A thread
   * whose first round is an artifact and whose second asks something has one
   * page of each (entry 42), and refreshPager calls this on every flip, so
   * flipping to the question page hands Send straight back. */
  function setSendBarEnabled(on) {
    if (readonly) return;
    if (on && isPageRound(blocksOfRound(currentRound))) on = false;
    if (sendBtn) sendBtn.disabled = !on || heldWayOut === 'discuss';
    if (discussBtn) discussBtn.disabled = !on || heldWayOut === 'send';
  }

  /** The way out ('send' or 'discuss') pressed while pasted images were still being
   * read, held until they land; null when none is. The first press is the one that
   * goes: the other button is off until the images have loaded, and a press that
   * reaches submitBoard anyway is dropped. */
  var heldWayOut = null;

  /** The queued comments a Send from page 'n' posts. The daemon files every comment
   * a submit carries under the round it names, and an agent hears only that round's
   * (buildPacket, src/board.mjs), so a comment goes out with its own page's Send.
   * A page that asks nothing has no Send of its own, so its comments ride the newest
   * unsent page's. Every other comment stays queued for its own page, and one whose
   * screen left its strip stays queued until deleted: the daemon drops a comment naming
   * no block, so Send holds it back and says so (heldBackText). */
  function commentsSentFrom(n) {
    var newest = n === openRoundNumber();
    return pendingComments.filter(function (c) {
      if (c.lostScreen) return false;
      var round = roundOfBlockEl(c.blockId);
      return round === n || (newest && !roundOwesAnswer(roundEntry(round)));
    });
  }

  /** The round a block sits in, read off the page section holding it, so a block
   * nested in a question's option or a comparison side answers too; null when no
   * section on the page holds it. */
  function roundOfBlockEl(id) {
    var el = findBlockEl(document, id);
    var section = el && el.closest('.round');
    var n = section ? parseInt(section.getAttribute('data-round'), 10) : NaN;
    return isFinite(n) ? n : null;
  }

  /** One submit path, one fetch, parameterised by action ('send' | 'discuss') --
   * never two divergent copies of the body-building code. Both buttons go
   * disabled for the duration and STAY disabled once the round has gone out; only
   * a genuine failure (or a new round arriving over SSE) re-enables them.
   *
   * The page-board refusal is repeated here, one line, rather than trusted to
   * the disabled button setSendBarEnabled leaves behind: this is the only
   * function that posts, so a route that reaches it without going through the
   * button's state at all -- a forced press on a disabled control, a future
   * caller, a push path that re-enables the bar before refreshPager corrects it
   * -- still cannot send an artifact's round. Both gates stay independently
   * checked (test/check-page-board.mjs asserts the button IS disabled as well as
   * that nothing posts), so neither can quietly carry the other. */
  function submitBoard(action) {
    if (readonly) return;
    if (isPageRound(blocksOfRound(currentRound))) return;
    if (heldWayOut) return;
    if (afterImageReads('send', function () {
      heldWayOut = null;
      setSendBarEnabled(currentPageSendable());
      submitBoard(action);
    })) {
      heldWayOut = action;
      var other = action === 'discuss' ? sendBtn : discussBtn;
      if (other) other.disabled = true;
      return;
    }
    var answers = collectAnswers();
    var comments = commentsSentFrom(currentRound);
    var sentImageKeys = answeredImageKeys(answers);
    // Refused here, before anything leaves the page, and everything typed stays
    // where it is: the daemon refuses the same Send whole.
    var tooMuch = sendImagesRefusal(sentImageKeys, comments);
    if (tooMuch) {
      if (sendStatus) sendStatus.textContent = tooMuch;
      return;
    }
    setSendBarEnabled(false);
    // Held until the response lands, so that flipping to another page and back
    // mid-flight cannot hand the button back (refreshPager enables the bar
    // purely from which page you are on, and would otherwise re-arm a submit
    // that is already in the air).
    submitInFlight = true;
    var round = currentRound;
    if (sendStatus) sendStatus.textContent = action === 'discuss' ? 'Handing over to chat...' : 'Sending...';
    fetch('/api/board/' + boardId + '/submit', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ action: action, round: round, answers: answers, comments: wireComments(comments), stages: 'held' }),
    }).then(function (r) {
      // 409 is not an error: it means this round was already sent (a second tab,
      // or a double click that beat the disable). The right response is the same
      // as a success -- stop offering to send it again -- not a red error the
      // reviewer will try to clear by clicking Send once more.
      if (r.status === 409) return { alreadySent: true };
      if (!r.ok) throw new Error('submit failed: ' + r.status);
      return r.json();
    }).then(function (result) {
      submitInFlight = false;
      if (result && result.alreadySent) {
        // A 409 stored NOTHING (src/board.mjs refuses the submit outright), so
        // every queued comment is still unsent and is KEPT here, pins and list
        // entries untouched, with the reviewer told they still have them: the
        // browser drops its copy of a round once it is sent, so emptying the
        // queue on a refusal would destroy every one of them with no undo.
        //
        // The send bar stays disabled, which is the same call the success path
        // makes and for the same reason: this round is out, and re-enabling
        // would only offer a button whose next press earns another 409. What
        // actually re-enables it is a NEW round arriving -- applyRoundPush's
        // own setSendBarEnabled(openRoundNumber() !== null) -- which is exactly
        // the moment the preserved queue becomes sendable again. The tab's
        // pending mark is left alone too: it counts rounds not yet read, which
        // a refused submit says nothing about.
        if (sendStatus) {
          sendStatus.textContent = pendingComments.length
            ? 'Already sent by another tab — nothing was submitted. Your '
              + pendingComments.length + ' queued comment(s) are still here and will go with the next round.'
            : 'Already sent.';
        }
        var entry = roundEntry(round);
        if (entry && entry.status !== 'sent') {
          entry.status = 'sent';
          sentElsewhere[round] = true;
        }
        refreshPager();
        return;
      }
      // What went out leaves the queue first, then the pin layers re-render: those
      // pins now come from board.comments, so the provisional ones are replaced
      // rather than joined by the server-numbered copies of the same comments.
      // A comment that stayed behind keeps its provisional pin.
      pendingComments = pendingComments.filter(function (c) { return comments.indexOf(c) === -1; });
      sentImageKeys.forEach(function (key) { setDraftImages(key, []); });
      applyOwnSend(result);
      refreshPins(document);
      clearPendingMark();
      if (sendStatus) {
        sendStatus.textContent = sentText(action) + heldBackText();
      }
      moveOnAfter(round);
      // Deliberately NOT re-enabled here: the round is out.
    }).catch(function (err) {
      submitInFlight = false;
      if (sendStatus) sendStatus.textContent = 'Error: ' + err.message;
      // Nothing went out, so the page on screen gets its Send back for a retry --
      // unless a flip mid-flight left a page Send cannot answer on screen.
      setSendBarEnabled(currentPageSendable());
    });
  }

  /** The tab that sent closes its round from its own Send's answer: 'stages: held' in
   * the body asks the daemon to answer with the 'submitted' push this tab's stream
   * carries, which a browser whose stream worker ended never delivers (ADR 144), so
   * without it the sending tab showed its round open until the worker came back, two
   * beats on. Applied only while this tab still has the round unsent: whatever told it
   * otherwise (the push, a catch-up) came after the Send, so its board is the newer.
   * An answer carrying no round (a daemon from before) leaves the push to close it. */
  function applyOwnSend(result) {
    var sent = result && result.submitted;
    if (!sent || !sent.board || typeof sent.round !== 'number') return;
    var round = roundEntry(sent.round);
    if (round && round.status === 'sent') return;
    applySubmittedPush(sent);
  }

  var MOVE_ON_MS = 1000;

  /** ADR 160: where the page goes once the PM's own Send or Discuss of round 'sent'
   * went out. The oldest other round that waits takes the page; with none, the page
   * goes where the Home mark goes, unless a queued comment is still unsent. */
  function moveOnAfter(sent) {
    if (readonly) return;
    setTimeout(function () {
      if (currentRound !== sent) return;
      var now = Date.now();
      var next = null;
      (board.rounds || []).forEach(function (r) {
        if (next === null && r.n !== sent && roundWaits(r, now)) next = r.n;
      });
      if (next !== null) {
        if (sendStatus) sendStatus.textContent = '';
        goToRound(next);
        sayInSendBar(next, roundNumberLabel(next) + ' still waits');
        return;
      }
      if (pendingComments.length) return;
      var home = document.querySelector('a.back-to-index');
      location.href = (home && home.getAttribute('href')) || '/';
    }, MOVE_ON_MS);
  }

  function sentText(action) {
    return action === 'discuss' ? 'Handed over to chat.' : 'Sent.';
  }

  function heldBackText() {
    var held = pendingComments.filter(function (c) { return c.lostScreen; }).length;
    if (!held) return '';
    return held === 1
      ? ' 1 comment was not sent, as its screen left the strip: it is still listed there.'
      : ' ' + held + ' comments were not sent, as their screens left the strip: they are still listed there.';
  }

  /** ADR 160's waiting round, asked by move-on and the pill's dot alike. */
  function roundWaits(r, now) {
    if (!r || r.status === 'sent') return false;
    return roundOwesAnswer(r) || roundIsCurrentlyAwaited(r, now) || commentsSentFrom(r.n).length > 0 || holdsUnaddedComment(r.n);
  }

  function holdsUnaddedComment(n) {
    return unaddedDrafts(n).forms.length > 0;
  }

  /** Round n's comment boxes holding what Add never queued: typed text, a pasted
   * image, one still being read counted apart as loading, or an edit of a queued comment that differs from it. An Add held for an
   * image still being read was pressed, so its box holds nothing unadded, and an edit
   * emptied loses nothing, the comment going as queued. Send
   * rebuilds the round it sends, emptying every one of them. */
  function unaddedDrafts(n) {
    var drafts = { forms: [], comments: 0, images: 0, loading: 0 };
    qsa('.comment-form', document).forEach(function (form) {
      var id = form.getAttribute('data-block-id');
      if (roundOfBlockEl(id) !== n || afterReads['comment:' + id]) return;
      var input = form.querySelector('input[type=text]');
      var text = input ? String(input.value || '').trim() : '';
      var images = draftImages['comment:' + id] || [];
      var reading = readingImages['comment:' + id] || 0;
      var editingId = form.getAttribute('data-editing-id');
      var editing = editingId ? pendingComments.find(function (c) { return String(c.id) === editingId; }) : null;
      if (!text && !images.length && !reading) return;
      if (editing) {
        if (text === editing.text && sameImages(images, editing.images || []) && !reading) return;
        drafts.comments++;
      } else {
        if (text) drafts.comments++;
        drafts.images += images.length;
        drafts.loading += reading;
      }
      drafts.forms.push(form);
    });
    return drafts;
  }

  function sameImages(a, b) {
    return a.length === b.length && a.every(function (img, i) { return img.data === b[i].data; });
  }

  function sayInSendBar(n, text) {
    var section = roundSectionEl(n);
    var bar = section && isPageRound(blocksOfRound(n)) ? section.querySelector('.page-send-bar') : null;
    if (!bar) {
      if (sendStatus) sendStatus.textContent = text;
      return;
    }
    var say = bar.querySelector('.send-status');
    if (!say) {
      say = document.createElement('span');
      say.className = 'send-status';
      bar.insertBefore(say, bar.firstChild);
    }
    say.textContent = text;
  }

  if (sendBtn) {
    sendBtn.addEventListener('click', function () {
      if (readonly) return;
      pressWayOut(sendBtn, currentRound, 'send');
    });
  }
  if (discussBtn) {
    discussBtn.addEventListener('click', function () {
      if (readonly) return;
      pressWayOut(discussBtn, currentRound, 'discuss');
    });
  }

  /** The queue's last chance to leave the tab, called on the transition into
   * '.expired' and nowhere else. A no-op unless this round actually holds
   * queued comments, so an expiring page nobody wrote on stays a pure display
   * change and posts nothing. The submit itself is the ordinary one: it stores
   * the comments and closes the round, and because the round is no longer
   * awaited by then, 'drainUndeliveredComments' (src/server.mjs) is what carries
   * them to the next agent that asks -- AC 12's "ride the thread's next packet",
   * now that a lapsed round stops swallowing its own comments.
   *
   * A tab closed before the deadline keeps its queue in the browser (src/drafts.mjs),
   * and the next open of the page, finding the wait over, comes through here. */
  function flushPendingOnExpiry(roundN) {
    var blocks = blocksOfRound(roundN);
    if (!isPageRound(blocks)) return;
    var id = blocks[0].id;
    if (!pendingComments.some(function (c) { return c.blockId === id; })) return;
    submitPageRound(roundN, 'send');
  }

  /** Turns off the button beside the page round's held 'action', or with 'held'
   * false hands it back, unless the round has closed meanwhile (sent, or frozen at
   * its deadline). */
  function setPageWayOutHeld(roundN, action, held) {
    var section = roundSectionEl(roundN);
    var other = section && section.querySelector(action === 'discuss' ? '.page-send-btn' : '.page-discuss-btn');
    if (!other) return;
    var round = roundEntry(roundN);
    var closed = !round || round.status === 'sent' || !!section.querySelector('.page-comments.expired');
    if (held) other.disabled = true;
    else if (!closed) other.disabled = false;
  }

  /** The awaited page's own Send/Discuss --
   * submitBoard's analogue for a page round, deliberately never sharing that
   * function's path. submitBoard refuses outright on a page round (ADR.md
   * entry 35: "a page board is not sendable" through the ordinary send bar)
   * and names the page on screen -- wrong for the expiry flush above, which
   * fires for a round whatever page is showing. 'roundN' is read off the
   * button's own 'data-round' (baked in at render time by renderPageCommentPanel,
   * src/render.mjs), never derived from which page happens to be current.
   *
   * Comments are filtered to THIS round's own block before posting:
   * 'pendingComments' is one flat, board-wide queue, and bundling every
   * pending comment into every submit would misfile a comment left on a
   * DIFFERENT open round under this one's number the moment two rounds are
   * genuinely open at once (submitBoard filters the same way, through
   * commentsSentFrom). A page round carries exactly one block, so "this round's own
   * comments" and "this block's own comments" are the same set -- whatever is
   * left over stays queued, exactly the AC 12 promise ("comments already left
   * stay on screen and ride the thread's next packet") for a comment on some
   * OTHER round that has not gone out yet either. */
  function submitPageRound(roundN, action, pressed) {
    if (readonly) return;
    var round = roundEntry(roundN);
    // Not sent, the same question openRoundNumber and the daemon's own submit guard
    // ask (ADR 114): an abandoned round still stores what this posts, and the freeze
    // above routes its flush straight through here.
    if (!round || round.status === 'sent') return;
    var blocks = blocksOfRound(roundN);
    if (!isPageRound(blocks)) return;
    if (heldPageWayOut[roundN]) return;
    if (afterImageReads('page:' + roundN, function () {
      delete heldPageWayOut[roundN];
      setPageWayOutHeld(roundN, action, false);
      submitPageRound(roundN, action, pressed);
    })) {
      heldPageWayOut[roundN] = action;
      setPageWayOutHeld(roundN, action, true);
      return;
    }
    var blockId = blocks[0].id;
    var mine = pendingComments.filter(function (c) { return c.blockId === blockId; });
    var tooMuch = sendImagesRefusal([], mine);
    if (tooMuch) {
      showImageRefusal('comment:' + blockId, tooMuch);
      return;
    }
    var section = roundSectionEl(roundN);
    var pageSendBtn = section && section.querySelector('.page-send-btn');
    var pageDiscussBtn = section && section.querySelector('.page-discuss-btn');
    // Disabled the instant the click lands, before the round trip even starts
    // -- the same reason submitBoard's own setSendBarEnabled(false) runs
    // before its fetch, so a double click (or a click during a slow network)
    // can never fire this twice.
    if (pageSendBtn) pageSendBtn.disabled = true;
    if (pageDiscussBtn) pageDiscussBtn.disabled = true;
    fetch('/api/board/' + boardId + '/submit', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ action: action, round: roundN, answers: [], comments: wireComments(mine), stages: 'held' }),
    }).then(function (r) {
      // 409: already sent, by another tab or a double click that beat the
      // disable above -- not an error, and the live 'submitted' push (already
      // on its way, or this thread's next resync) is what settles the
      // surface, exactly submitBoard's own reasoning for the identical case.
      if (r.status === 409) return { alreadySent: true };
      if (!r.ok) throw new Error('submit failed: ' + r.status);
      return r.json();
    }).then(function (result) {
      if (result && result.alreadySent) return;
      pendingComments = pendingComments.filter(function (c) { return c.blockId !== blockId; });
      applyOwnSend(result);
      refreshPins(document);
      clearPendingMark();
      if (!pressed) return;
      sayInSendBar(roundN, sentText(action));
      moveOnAfter(roundN);
    }).catch(function () {
      // Nothing went out -- hand the controls back so the reviewer can retry,
      // the same recovery submitBoard's own catch performs. Except on a panel
      // that has since frozen (the flush-on-expiry path above): there the round
      // is over, retrying is not on offer, and re-enabling would leave a control
      // that CSS has already hidden still live to a keyboard -- exactly the
      // "locked twice" rule QUIRKS.md states for every other read-only surface.
      var frozen = section && section.querySelector('.page-comments.expired');
      if (frozen) return;
      if (pageSendBtn) pageSendBtn.disabled = false;
      if (pageDiscussBtn) pageDiscussBtn.disabled = false;
    });
  }

  // Delegated at the document, the same idiom the round pager's own nav uses
  // (and for the same reason): a page round's send control can arrive well
  // after hydrate (a fresh awaited page round pushed over SSE), and delegation
  // means it is live the instant it exists, with no second wiring pass and no
  // chance of a double-registered listener.
  document.addEventListener('click', function (ev) {
    if (readonly || !ev.target || !ev.target.closest) return;
    var sendBtn3 = ev.target.closest('.page-send-btn');
    if (sendBtn3) {
      var n1 = parseInt(sendBtn3.getAttribute('data-round'), 10);
      if (isFinite(n1)) pressWayOut(sendBtn3, n1, 'send');
      return;
    }
    var discussBtn3 = ev.target.closest('.page-discuss-btn');
    if (discussBtn3) {
      var n2 = parseInt(discussBtn3.getAttribute('data-round'), 10);
      if (isFinite(n2)) pressWayOut(discussBtn3, n2, 'discuss');
    }
  });

  // --- Cmd+Enter board traversal, and the Send guard --------------------------
  //
  // A single document-level keydown listener is the whole keyboard path through
  // a board -- there was none before this. Plain Enter is deliberately left
  // alone everywhere: both textareas on a board (the answer box for a 'text'
  // widget, and every question's note field) legitimately take newlines, so
  // only the modified chord (meta or ctrl -- no platform detection, that exact
  // test on every platform) is ever intercepted.
  //
  // Arriving at Send -- on the button itself, on the last question, or on a
  // round with no question blocks at all -- is pressWayOut on Send, as a
  // mouse click on Send is: nothing owed sends on that press, no relabel, no
  // second press; anything owed arms with the click guard's own treatment --
  // scroll, ring, label, Escape, all identical to a click. Escape disarms without sending. Discuss has no keyboard path at all:
  // it ends board posting for the whole session and is irreversible, so it
  // stays mouse-only by design.
  //
  // Advance always targets the NEXT question's note field, never "the next
  // unanswered one" -- a key that jumps a different distance depending on
  // invisible state is worse than a predictable one.
  //
  // sendArmed is the one armed state every way out shares (pressWayOut below):
  // it names the button armed, so a second press of that button goes and any
  // other press asks for its own round. There used to be a second, keyboard-only
  // arm (armSend, "you're done, confirm") that fired unconditionally on arrival
  // regardless of what was outstanding -- deleted along with its label:
  // arriving at Send now always means what a click on Send means.

  var sendArmed = null;
  var flaggedBlock = null;

  /** Every way out of a round -- Send, Discuss, a page round's own two, by click or
   * Cmd+Enter -- comes through here. A press of the button the guard has armed is
   * the confirmation and goes whatever is still owed; any other press disarms
   * first and asks anew for the round that button submits. */
  function pressWayOut(btn, n, action) {
    var confirmed = !!sendArmed && sendArmed.btn === btn;
    disarmSend();
    if (!confirmed && armSendGuardIfOwed(btn, n)) return;
    if (btn === sendBtn || btn === discussBtn) submitBoard(action);
    else submitPageRound(n, action, true);
  }

  /** Arms 'btn' instead of letting it go while round n has a comment box holding
   * what was never added, or, for Send alone, a question unanswered (a 'deferred'
   * one is complete, the rule collectAnswers posts by; Discuss takes partial
   * answers by design): false when nothing is owed and the press may go. */
  function armSendGuardIfOwed(btn, n) {
    var outstanding = btn === sendBtn ? outstandingBlocks() : [];
    var drafts = unaddedDrafts(n);
    if (!outstanding.length && !drafts.forms.length) return false;
    armSendGuard(btn, n, outstanding, drafts);
    return true;
  }

  /** Rings the first outstanding question, or with none brings the first unadded
   * comment box on screen, and relabels the pressed button naming everything going
   * would leave behind. */
  function armSendGuard(btn, n, outstanding, drafts) {
    var target = outstanding[0] || drafts.forms[0];
    if (outstanding.length) {
      flaggedBlock = outstanding[0];
      flaggedBlock.classList.add('flagged');
    }
    if (target.scrollIntoView) target.scrollIntoView({ block: 'center' });
    var asked = sendGuardLabel(outstanding.length, drafts) + (btn === sendBtn || btn.classList.contains('page-send-btn') ? ' — send anyway?' : ' — discuss anyway?');
    sendArmed = { btn: btn, round: n, label: btn.textContent, asked: asked };
    btn.classList.add('warn');
    btn.textContent = asked;
    btn.focus();
    sayInSendBar(n, outstanding.length ? 'jumped to the first unanswered' : 'jumped to the comment not added');
  }

  function sendGuardLabel(questions, drafts) {
    var parts = [];
    if (questions) parts.push(questions + (questions === 1 ? ' question unanswered' : ' questions unanswered'));
    var lost = [];
    if (drafts.comments) lost.push(drafts.comments + (drafts.comments === 1 ? ' comment' : ' comments'));
    if (drafts.images) lost.push(drafts.images + (drafts.images === 1 ? ' image' : ' images'));
    if (lost.length) parts.push(lost.join(' and ') + ' not added');
    if (drafts.loading) parts.push(drafts.loading + (drafts.loading === 1 ? ' image' : ' images') + ' still loading');
    return parts.join(', ');
  }

  function disarmSend() {
    var armed = sendArmed;
    sendArmed = null;
    if (flaggedBlock) {
      flaggedBlock.classList.remove('flagged');
      flaggedBlock = null;
    }
    if (!armed) return;
    armed.btn.classList.remove('warn');
    if (armed.btn.textContent === armed.asked) armed.btn.textContent = armed.label;
    sayInSendBar(armed.round, '');
    updatePageSendControls();
  }

  /** Focus a question block's note field and bring it on screen -- the same
   * guarded scrollIntoView shape goToRound above already uses, so a DOM
   * stand-in with no scrollIntoView at all still runs this without throwing. */
  function focusNoteField(block) {
    var el = block && block.querySelector ? block.querySelector('[data-note-for]') : null;
    if (!el) return;
    el.focus();
    if (el.scrollIntoView) el.scrollIntoView({ block: 'center' });
  }

  /** Put a question block's own TOP on screen and move focus there -- the
   * pill's landing, deliberately not focusNoteField. A note field sits at the
   * END of its question, so focusing it scrolls the reviewer PAST the very
   * question they asked to be taken to: a block with a long context column puts
   * that field most of a screen below the question's first line, and the pill
   * then reads as "jump to the comment box". The block's own top is the thing
   * the reviewer was promised, and .question-block's scroll-margin-top clears
   * the sticky header so 'start' does not park it behind the chrome.
   *
   * tabindex is set here rather than in the rendered markup because this is the
   * only path that focuses a block: '-1' keeps it out of the Tab order while
   * making it a legal script-focus target (the ordinary skip-link shape), so
   * keyboard and screen-reader users continue from the question instead of from
   * the pill they left. focus takes preventScroll so the browser's own
   * bring-focus-on-screen cannot undo the alignment scrollIntoView just asked
   * for -- both guarded the same way focusNoteField's scrollIntoView is, so a
   * DOM stand-in missing either method still runs this without throwing. */
  function goToQuestion(block) {
    if (!block) return;
    block.setAttribute('tabindex', '-1');
    if (block.scrollIntoView) block.scrollIntoView({ block: 'start' });
    if (block.focus) block.focus({ preventScroll: true });
  }

  /** The pill's click target is
   * the send guard's target, not a second notion of 'next question' -- the exact
   * same outstandingBlocks()[0] armSendGuard flags, but landed on the way
   * goToQuestion above describes rather than armSendGuard's own scroll-and-ring:
   * the pill leaves the guard alone entirely (never touches sendArmed, the
   * 'warn' class or send-status), it only moves the reviewer there. Gated on
   * commentMode like every other action-taking control wireRoot wires -- see the
   * single/multi/defer handlers above -- so a click meant to anchor a comment can
   * never also be read as "go answer this". */
  if (questionsLeftPill) {
    questionsLeftPill.addEventListener('click', function () {
      if (readonly || commentMode) return;
      var outstanding = outstandingBlocks();
      if (!outstanding.length) return;
      goToQuestion(outstanding[0]);
    });
  }

  document.addEventListener('keydown', function (ev) {
    // Flip a page with the arrow keys -- the chevrons' keyboard twin (ADR.md
    // entry 42). Nothing else on this page handles an arrow key, so this
    // collides with nothing; what it DOES need is the guard nothing here has
    // needed before, since every other document-level key this file handles is
    // either Escape or modified. An unmodified ArrowLeft in a textarea is the
    // caret moving, not a page flip, so a key landing in a field is left alone
    // -- read off the target's own tag rather than a selector, so no DOM
    // stand-in's selector engine is in the path of a correctness guard.
    // Modified arrows are the platform's (browser back/forward, word-wise
    // motion, extend-selection) and are never intercepted.
    if (ev.key === 'ArrowLeft' || ev.key === 'ArrowRight') {
      if (ev.metaKey || ev.ctrlKey || ev.altKey || ev.shiftKey) return;
      var focused = ev.target;
      var tag = focused && focused.tagName ? String(focused.tagName).toUpperCase() : '';
      if (tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT') return;
      if (focused && focused.isContentEditable) return;
      // An open lens is a modal reading of ONE block, and a flip underneath it
      // swaps the page that block belongs to while the reviewer is still looking
      // at it. showModal() does not stop a key bubbling to the document -- this
      // file already relies on that for the lens's own Escape handler ("a press
      // with focus anywhere in the parent document counts"), and showModal puts
      // focus on the lens's close <button>, which sails straight through the tag
      // guard above. Refuse rather than close: the arrow key is the reviewer
      // reading, not the reviewer leaving, and no flip path closes a lens.
      if ((lens && lens.open) || (stageLens && stageLens.open)) return;
      var strip = stripViewerAt(focused);
      if (strip) {
        ev.preventDefault();
        showStripShot(strip, stripView(strip).at + (ev.key === 'ArrowLeft' ? -1 : 1));
        return;
      }
      stepRound(ev.key === 'ArrowLeft' ? -1 : 1);
      return;
    }
    if (ev.key === 'Escape') {
      if (sendArmed) disarmSend();
      return; // not swallowed -- Escape has no other job on this page yet, but nothing here owns it either
    }
    if (ev.key !== 'Enter') return;
    if (!ev.metaKey && !ev.ctrlKey) return; // plain Enter is never intercepted, anywhere
    if (readonly) return; // no keyboard path at all in a read-only file:// archive
    // One guard covers two cases: no send button, or it disabled -- which is
    // true both when no round is open (the send bar starts disabled there)
    // and mid-submit (submitBoard's first act is setSendBarEnabled(false), so
    // a second chord mid-flight cannot double-send).
    if (!sendBtn || sendBtn.disabled) return;
    var target = ev.target;
    // Discuss is mouse-only by design -- it ends board posting for the whole
    // session and is irreversible, so no keyboard path may reach it.
    //
    // preventDefault is what actually enforces that, and returning bare here
    // was a real hole: #discuss-btn is a genuine
    // <button>, and a browser's default action for Enter on a focused button
    // is to ACTIVATE it -- held modifiers do not suppress that the way they
    // change an <a href>'s behaviour. So a bare return handed the chord
    // straight back to the platform, which fired the button's own click
    // listener and posted submitBoard('discuss'): the exact irreversible
    // keyboard path this guard exists to forbid. The DOM stand-in cannot see
    // this (it does not model native activation at all -- see its own header),
    // so test/check-enter.mjs pins the guard's defaultPrevented instead.
    if (target && target.closest && target.closest('button#discuss-btn')) {
      ev.preventDefault();
      return;
    }

    if (sendArmed && sendArmed.btn === sendBtn) {
      ev.preventDefault();
      pressWayOut(sendBtn, currentRound, 'send');
      return;
    }

    ev.preventDefault(); // every branch below either arrives at Send or moves focus -- never leave the chord to the textarea
    var blocks = pageQuestionBlocks(); // the exact set, exact order, collectAnswers itself walks
    var arrived = (target && target.closest && target.closest('button#send-btn')) || blocks.length === 0;
    if (!arrived) {
      var current = target && target.closest ? target.closest('.question-block') : null;
      var idx = current ? blocks.indexOf(current) : -1;
      if (idx === -1) {
        focusNoteField(blocks[0]);
        return;
      }
      if (idx !== blocks.length - 1) {
        focusNoteField(blocks[idx + 1]);
        return;
      }
      // The last question falls through to the same "arrived at Send" rule.
    }
    pressWayOut(sendBtn, currentRound, 'send');
  });

  // --- "Open once, then badge" ------------
  //
  // The tab is opened exactly once, for a thread's first board; every later round
  // arrives over SSE into that same tab, so the page itself has to be what tells
  // the reviewer something new landed. A page-side mark that never steals focus
  // (the whole reason the tab is not reopened): the page's own amber tile
  // carrying a bold ink numeral for how many rounds are owed, drawn onto a
  // data-URI favicon. The notification that used to fire alongside it, for a
  // hidden or unfocused tab, is gone -- the daemon raises that banner now
  // (ADR.md entry 58), reading the same visibility/focus edges via the attended
  // report just below, so the favicon stays the tab's own silent glance.
  // The title used to carry a "(n) " prefix too; it doesn't any more -- a numeral
  // already sitting in the tab mark makes that case weaker, not stronger, so
  // document.title is just left alone.
  //
  // Every part degrades silently and never blocks: no canvas, a throw from it
  // leaves the round pushed and the page working, just unmarked. All of it is
  // inert in readonly mode -- there is no SSE connection there to push a round
  // in the first place, and every entry point below returns early on 'readonly'
  // anyway, so the standalone file:// archive never draws a mark.

  var pendingRounds = 0;
  var faviconLink = null;
  var baseFavicon = null;

  /** Draw the pending mark as a data URI: the SAME amber tile the page's own
   * unmarked mark uses (src/styles.mjs's MARK_SHAPES -- same fill, same rx 9
   * corner), carrying a bold ink numeral. No state paints a second tile colour;
   * ink mass, not a colour swap, is what peripheral vision reads at 16px in a
   * tab that is by definition unfocused. Canvas, not a file: PROTOCOL.md's
   * zero-dependency / single-self-contained-file rule means no new asset can
   * ship beside the page. Canvas TEXT, not another SVG data URI, is deliberate --
   * SVG favicons resolve fonts inconsistently, and a missing family there would
   * silently drop the digit and leave a blank amber tile reading as idle, the
   * worst failure this mark could have. Returns null on any canvas or font
   * failure, and the caller (setFaviconBadge) just leaves the tab's existing
   * mark alone rather than risk that blank tile. Both colours are interpolated
   * from src/styles.mjs's dark palette so the tile and its numeral can't drift
   * from the page's own mark (they had: this used to paint a hardcoded blue that
   * was two palette edits behind --accent).
   *
   * Sizes are optical, not linear: one digit sets 22px; two digits step down to
   * 18px rather than scaling proportionally, because the pair reads as one mass
   * and only its height matters; the 9+ overflow (any count past 99 -- a real
   * board rarely passes three open rounds, so an honest two-digit count like 12
   * is worth keeping rather than flattening early) drops to 17px. 22 on a 32px
   * tile is deliberately oversized -- the digit has to survive the downsample to
   * 16px, where its stem lands on roughly 1.5 device pixels at 1x. See ADR.md
   * entry 30, which replaced the inverted tile with this numeral. */
  function drawFavicon(n) {
    try {
      var canvas = document.createElement('canvas');
      canvas.width = 32;
      canvas.height = 32;
      var ctx = canvas.getContext && canvas.getContext('2d');
      if (!ctx) return null;
      ctx.fillStyle = '#e5b04d';
      ctx.beginPath();
      ctx.roundRect(0, 0, 32, 32, 9);
      ctx.fill();
      var label = n > 99 ? '9+' : String(n);
      var size = n > 99 ? 17 : (n >= 10 ? 18 : 22);
      ctx.fillStyle = '#0a1020';
      ctx.font = 'bold ' + size + 'px system-ui, sans-serif';
      ctx.textAlign = 'center';
      ctx.textBaseline = 'middle';
      ctx.fillText(label, 16, 16.8);
      return canvas.toDataURL('image/png');
    } catch (e) { return null; }
  }

  /** Show (pending truthy) or hide (falsy) the tab's pending-count favicon mark.
   * Hiding puts back the page's own mark (faviconLink, src/styles.mjs) rather
   * than clearing the href, which would leave the tab blank once every round is
   * answered; the <link> is still created here if the document somehow carries
   * none, so this degrades to the old behaviour instead of throwing. */
  function setFaviconBadge(pending) {
    try {
      if (!faviconLink) {
        faviconLink = document.querySelector('link[rel="icon"]');
        if (!faviconLink) {
          faviconLink = document.createElement('link');
          faviconLink.setAttribute('rel', 'icon');
          document.head.appendChild(faviconLink);
        }
        baseFavicon = faviconLink.getAttribute('href');
      }
      if (!pending) {
        if (baseFavicon) faviconLink.setAttribute('href', baseFavicon);
        else faviconLink.removeAttribute('href');
        return;
      }
      var href = drawFavicon(pending);
      if (href) faviconLink.setAttribute('href', href);
    } catch (e) { /* no favicon mark; the daemon's banner still covers a hidden tab */ }
  }

  /** The tab mark (AC 9) gates on whether round n is awaited, i.e. whether the
   * ask() call that posted it is still genuinely blocked on it (CONTEXT.md
   * "Awaited"). A fire-and-forget artifact round (no wait) is not: nobody is
   * listening for a submit that will never come, so marking it pending would be
   * a lie the UI has no business telling. 'board' is read directly off the
   * closure rather than passed in: applyRoundPush (this function's only caller)
   * has already reassigned it to the post-push board by the time this runs, so
   * n's own round record -- awaited flag included -- is right there. */
  function markPendingRound(n) {
    if (readonly) return;
    var r = (board.rounds || []).filter(function (x) { return x.n === n; })[0];
    if (!roundIsAwaited(board, r)) return;
    pendingRounds++;
    setFaviconBadge(pendingRounds);
  }

  function clearPendingMark() {
    if (!pendingRounds) return;
    pendingRounds = 0;
    setFaviconBadge(0);
  }

  // --- Attended report: does the daemon know this tab is being looked at? -----
  //
  // CONTEXT.md "Watcher"/"Attended", ADR.md entry 58: the daemon is the one
  // notifier now, and it can only tell a buried tab from a genuinely absent
  // reviewer if the tab itself says which. 'attendedWatcherId' is the id the SSE
  // stream hands this connection in its own 'watcher' event (below, where 'es' is
  // created) -- nothing is reported before it arrives, since a report naming no
  // watcher has nothing to update. Fed from the SAME visibility/focus listeners
  // the favicon badge already uses, just below, PLUS 'blur' (which the favicon
  // mark has no use for -- losing focus while still visible never means "come
  // back and look", so clearPendingMark stays off it).
  //
  // 'blur' is the product's main scenario, not a latency gap: a board left open
  // on one screen while the reviewer works in another window is neither hidden
  // nor unfocused-via-visibilitychange, so with only visibilitychange/focus this
  // tab reports 'attended: true' once, at open, and never again for the rest of
  // the wait -- the daemon reads that stale true as "someone is looking" and
  // raises nothing. The OS handing focus to another app is exactly the edge
  // visibilitychange/focus cannot see on their own (document.hidden stays false,
  // and 'focus' only fires on REGAINING it).
  var attendedWatcherId = null;
  // Bumped by every reportAttended() call -- a fresh DOM edge or a fresh watcher
  // id (a reconnect) alike -- so a POST or a pending retry from an EARLIER call
  // can tell it has been superseded before it acts. A single timer handle cannot
  // do this: more than one POST can be in flight at once (a reviewer alt-tabbing
  // across the board fires focus, blur, focus, blur within a couple hundred
  // milliseconds), and each fires its own reportAttended() before any earlier one
  // has rejected, so there is nothing yet to clear. A shared, monotonically
  // increasing epoch lets EVERY stale chain recognise itself as stale, not just
  // the one a lone handle happened to be tracking.
  //
  // Also sent on the wire as 'seq' (below): HTTP does not guarantee the second
  // POST sent lands second, and a focus->true racing past a blur->false leaves
  // the daemon holding 'true' with nobody looking, silent for the rest of the
  // wait. Never reset on reconnect -- a fresh watcherId starts a fresh, seq-less
  // record on the daemon side, so a counter that only ever grows keeps every
  // report this tab EVER sends ordered against itself with no reset to
  // coordinate with the server.
  var attendedEpoch = 0;
  // When this TAB last had focus, in its own clock, and 0 if it never has. Sent
  // alongside every report as 'sinceFocusMs' so the daemon's two-minute look-away
  // window (ADR.md entry 73) survives an SSE reconnect.
  //
  // Without it the window is lost exactly where it is needed most. The daemon's
  // record of when a tab last had focus lives in the SSE hub, per Watcher, and a
  // reconnect mints a FRESH Watcher that has never reported focus -- so a buried
  // tab's first report after one is 'attended: false' against no prior focus at
  // all, the window reads as zero, and the bare grace is armed. That is the
  // ordinary install.sh update: reviewer looks at a board, switches to the
  // terminal, the daemon restarts under them, EventSource reconnects, and fifteen
  // seconds later a banner fires for a round they were looking at half a minute
  // ago -- the precise defect entry 73 exists to remove.
  //
  // Stamped from the TAB's own state, never from the mere fact of connecting: a
  // tab that has never been looked at sends nothing and gets no window, because
  // "connected implies recently focused" is the reading entry 73 refuses.
  var attendedLastFocusAt = 0;
  // What the LAST report said about this tab, and the only reason the stamp above can be
  // correct. Reports are edge-driven, so a tab focused for ten minutes sends nothing in
  // between: stamping only when a report says 'attended: true' pins the stamp to the
  // moment focus was GAINED, and the blur report -- which takes the false branch and
  // stamps nothing at all -- then claims focus was lost ten minutes ago. Anyone who reads
  // a board for longer than the daemon's window and then buries the tab would hand the
  // next reconnect a window that was already spent, which is criterion 7's defect
  // surviving untouched for exactly the reviewer this product is for.
  //
  // So the tab stamps when it HAD focus before this report or HAS it now -- the mirror of
  // the daemon's own rule for the Watchers it can observe itself (src/server.mjs's
  // setAttended, 'watcher.attended === true || attended'). A blur then reads ~0, which is
  // the truth: the tab had focus right up to this instant.
  var attendedWasFocused = false;

  function isTabAttended() {
    return !document.hidden && (typeof document.hasFocus !== 'function' || document.hasFocus());
  }

  // Doubles from 2s, capped at the SSE heartbeat interval (15s default --
  // PROTOCOL.md, src/server.mjs's DEFAULT_SSE_HEARTBEAT_MS; not imported here,
  // this being the standalone client script, so the two are kept in step by
  // hand rather than by reference) -- the connection is already paying for a
  // wakeup at that cadence, so retrying any faster once failures are settled
  // buys nothing. Three doublings (2s, 4s, 8s) clear the ceiling, then every
  // attempt after holds there for as long as the daemon stays unreachable.
  var ATTENDED_RETRY_CEILING_MS = 15000;
  function nextAttendedRetryDelay(attempt) {
    return Math.min(2000 * Math.pow(2, attempt), ATTENDED_RETRY_CEILING_MS);
  }

  /** Sends one attended report, and -- only on failure -- arms a retry.
   * UNBOUNDED in attempts, deliberately: a tab that is visible and focused
   * produces no further visibility/focus/blur edge to retry it on its own (the
   * reviewer is already looking and has no reason to touch it), so a fixed
   * retry count just moves the mute hole from "one dropped POST" to "three or
   * however many" -- worse during exactly the daemon-restart storm where
   * failures cluster, since the daemon no longer counts a Watcher that has
   * never successfully reported at all. Idle the instant a report lands
   * (nothing schedules anything on success): only a FAILED report may ever
   * leave a timer armed, so an attended tab that is reporting fine costs
   * nothing beyond the edges it already rides. */
  function reportAttended() {
    if (readonly || !attendedWatcherId) return;
    attendedEpoch++;
    sendAttended(attendedEpoch, 0);
  }

  function sendAttended(epoch, attempt) {
    // Guards the SEND, not just the retry: a stale timer firing after a
    // fresher call already reported is a no-op outright, rather than an
    // extra (merely redundant, since the body always reads isTabAttended()
    // live) POST the daemon has to receive and this connection has to pay
    // for. Always true on attempt 0 -- reportAttended just bumped the epoch
    // to this exact value the line before calling here -- so this only ever
    // turns AWAY a retry, never the report that armed it.
    if (readonly || epoch !== attendedEpoch) return;
    var watcher = attendedWatcherId;
    // Read ONCE and reused for both fields below: reading isTabAttended() twice
    // could report 'attended: false' with a sinceFocusMs of 0 (or the reverse) if
    // focus moved between the two calls, which is the one combination that lies.
    var attended = isTabAttended();
    if (attended || attendedWasFocused) attendedLastFocusAt = Date.now();
    attendedWasFocused = attended;
    // 'seq' is THIS call's own epoch, captured as the function's argument --
    // never the live attendedEpoch read fresh at send time, which a retry
    // would otherwise report as newer than the (possibly stale) attended
    // value it is actually carrying.
    //
    // 'sinceFocusMs' is computed at SEND time rather than captured with the
    // epoch, for the opposite reason: it describes how long ago focus was lost
    // as of the moment this POST leaves, so a retry that fires eight seconds
    // later must carry eight seconds more.
    //
    // Sent ONLY when this tab does not have focus right now, and only when it
    // has had focus at some point. A report that says 'attended: true' already
    // says the stronger thing, and a tab that has never been looked at has
    // nothing to tell -- an absent field is "I do not know", which is not the
    // same claim as zero, and zero is what would hand a never-focused tab a
    // full window it has not earned.
    var report = { watcher: watcher, attended: attended, seq: epoch };
    if (!attended && attendedLastFocusAt) report.sinceFocusMs = Math.max(0, Date.now() - attendedLastFocusAt);
    fetch('/api/board/' + boardId + '/attended', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(report),
    }).then(function (r) {
      // A rejected response (401 mid-secret-rotation, 5xx, anything not 2xx)
      // resolves this promise -- only a network failure rejects it on its own --
      // so without this the daemon recording nothing reads to the page as
      // indistinguishable from success, and nothing here would ever retry.
      // Thrown INTO the catch below so a bad response takes the exact same
      // unbounded-with-backoff path a dropped one already does; the argument
      // for why that path must be unbounded (this function's own header
      // comment) applies to a rejected report every bit as much as a lost one.
      if (!r.ok) throw new Error('attended report rejected: ' + r.status);
    }).catch(function () {
      // Superseded -- a fresher reportAttended() call (a later edge, or a
      // reconnect's fresh watcher id) already bumped attendedEpoch past the
      // one THIS chain was minted under -- must never arm its own retry on
      // top of whatever the fresher call is already doing. readonly can in
      // principle flip too (the archive never sets attendedWatcherId in the
      // first place, so this is belt only).
      if (readonly || epoch !== attendedEpoch) return;
      setTimeout(function () { sendAttended(epoch, attempt + 1); }, nextAttendedRetryDelay(attempt));
    });
  }

  // Coming back to the tab is the acknowledgement: the mark clears the moment the
  // document becomes visible/focused again, so a stale numeral never outlives
  // the rounds it counted. The attended report rides the same edges PLUS 'blur', which has nothing
  // to say to the favicon or the banner's click sentinel (losing focus while
  // still visible is not "come back and look", nor is it an arrival) but
  // everything to say to the daemon (see attendedWatcherId's own comment above
  // for why). The banner's own click sentinel, maybeJumpToStrandedRound, rides
  // visibilitychange and focus only -- the two edges that mean "arriving", not
  // blur, which means the opposite.
  document.addEventListener('visibilitychange', function () { if (!document.hidden) clearPendingMark(); reportAttended(); maybeJumpToStrandedRound(); });
  window.addEventListener('focus', function () { clearPendingMark(); reportAttended(); maybeJumpToStrandedRound(); });
  window.addEventListener('blur', function () { reportAttended(); });

  // --- Activity report: the reviewer's work on a round restarts its wait -------
  //
  // ADR 145: a round posted by a shim that follows the moving deadline carries
  // 'movingDeadline', and on such a round each pick, typed answer or note, and
  // saved comment tells the daemon, which moves 'awaitDeadline' to a full wait
  // from now. Only what the reviewer does ON the round counts, never focus,
  // visibility or scroll: a focused tab left on a screen overnight would hold
  // the session's wait for good, so none of the listeners above reports here.
  //
  // At most one report per round every ACTIVITY_GAP_MS: the first change sends
  // at once, and a change inside the window books one report at its end, which
  // carries every later change in it too (the daemon reads no payload but the
  // round). The route refuses a report under ACTIVITY_MIN_MS after the last it
  // took, the daemon's own value spliced in here (src/activity.mjs), so a
  // daemon run with a longer one never refuses the report that carries a
  // burst's last change; the margin is for a report that reaches the daemon
  // faster than the one before it. A failed or refused report is dropped, not
  // retried: the next change reports again.
  var ACTIVITY_MIN_MS = 5000;
  var ACTIVITY_GAP_MS = ACTIVITY_MIN_MS + 250;
  var activitySentAt = {};
  var activityBooked = {};

  /** The round 'el' sits in, else the page on screen. */
  function activityRound(el) {
    var section = el && el.closest ? el.closest('.round') : null;
    var n = section ? parseInt(section.getAttribute('data-round'), 10) : NaN;
    return isFinite(n) ? n : currentRound;
  }

  /** roundDeadlineMoves (badge.mjs, ADR 145), the same gate the daemon's
   * activity route applies: open, awaited, short of its deadline, and posted
   * to follow the moving deadline. A round posted by an older shim keeps its
   * fixed wait, so its page never reports. */
  function roundTakesActivity(n) {
    return roundDeadlineMoves(roundEntry(n), Date.now());
  }

  function reportActivity(el) {
    if (readonly) return;
    var n = activityRound(el);
    if (!roundTakesActivity(n) || activityBooked[n]) return;
    var wait = (activitySentAt[n] || 0) + ACTIVITY_GAP_MS - Date.now();
    if (wait <= 0) {
      sendActivity(n);
      return;
    }
    activityBooked[n] = true;
    var timer = setTimeout(function () {
      activityBooked[n] = false;
      if (roundTakesActivity(n)) sendActivity(n);
    }, wait);
    if (timer && typeof timer.unref === 'function') timer.unref();
  }

  function sendActivity(n) {
    activitySentAt[n] = Date.now();
    fetch('/api/board/' + boardId + '/activity', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ round: n }),
    }).then(function (r) {
      return r.ok ? r.json() : null;
    }).then(function (result) {
      // The reporting tab takes the new deadline off its own answer, so its
      // countdown moves even when the 'deadline' event is slow or lost.
      if (result) applyDeadline(result.round, result.awaitDeadline);
    }).catch(function () { /* dropped: the next change reports again */ });
  }

  /** Takes a moved deadline into this tab's copy of the board and repaints the
   * countdown from it. Forward only: a deadline moves later on every report,
   * so an earlier one is an answer or an event overtaken by a newer one. */
  function applyDeadline(n, deadline) {
    var r = roundEntry(n);
    var at = typeof deadline === 'string' ? Date.parse(deadline) : NaN;
    if (!r || !isFinite(at)) return;
    if (r.awaitDeadline && Date.parse(r.awaitDeadline) >= at) return;
    r.awaitDeadline = deadline;
    refreshAwaitDisplay();
  }

  // --- SSE: a follow-up round pushes into this already-open tab ---------------
  //
  // "Open once, then badge" / "Always on under launchd":
  // the daemon can restart mid-review -- on a crash, a kickstart, or an install
  // taking an update -- so the page
  // must reconnect rather than lose the thread. EventSource does that natively
  // (automatic retry on drop); since nothing can mutate the board while the daemon
  // is down, a bare reconnect is enough to catch back up — no resync fetch needed.
  // Guarded exactly like every other daemon-only capability: never opened in
  // read-only (file://) mode, so the standalone archive stays network-free.

  function markRoundHistory(n) {
    var section = document.querySelector('.round[data-round="' + n + '"]');
    if (!section) return;
    section.classList.remove('round-open');
    section.classList.add('round-history');
    section.setAttribute('data-round-status', 'sent');
    var label = section.querySelector('.round-label');
    if (label && label.textContent.indexOf('sent') === -1) label.textContent = label.textContent + ' · sent';
    // renderRoundSection only ever emits .round-end
    // for an open round -- a round arriving pre-rendered as historical (a fresh
    // load, or a server-rendered replacement over SSE) never carries one in the
    // first place. This is the one path where a round goes historical WITHOUT a
    // fresh render (an SSE 'round' push's roundsNowSent, or applySubmittedPush's
    // own no-html fallback): the rail this same section rendered while it was
    // still open has to come back out here too, or the live transition leaves a
    // "5 questions" marker sitting inside a round nothing can act on any more --
    // server markup and this live transition would disagree about which rounds
    // ever carry one (QUIRKS.md "the stylesheet and the markup are checked
    // against each other" -- the same discipline, applied here by hand instead
    // of by a check). The caller (applyRoundPush/applySubmittedPush) re-runs
    // setupSendBarDock right after, so a dock observer never ends up watching a
    // node this just removed.
    // .replaceWith() with no arguments is a real, spec-accurate way to remove a
    // node (an empty replacement set means "just take it out"), already
    // implemented by test/dom-stand-in.mjs's Element for the mermaid-fallback
    // path -- no new stand-in surface needed for this.
    var rail = section.querySelector('.round-end');
    if (rail) rail.replaceWith();
    // The Pull-out and the fold's Show more control are exempt ('staysLive'),
    // exactly as they are in the readonly
    // pass at the top of this file, and for the same reason ("the lens is
    // view-only under body.readonly ... pan and zoom work"). A round collapsing
    // into history makes its ANSWERS immutable; it does not make its stages and
    // diagrams unreadable or its long context unreadable, and a settled round is
    // precisely where someone re-reads one.
    // So is the round's Download round: a sent round is still saved.
    qsa('textarea, input, button', section).forEach(function (el) {
      if (staysLive(el) || el.classList.contains('round-download')) return;
      el.disabled = true;
    });
    // Mirror renderRoundSection's server-side markup exactly (draggable="false"
    // on a historical rank item), not just "inputs disabled": disabling the
    // li tag's own controls does nothing to its native HTML5 drag capability,
    // which lives on the draggable attribute of the list item itself.
    qsa('.rank-list li[draggable]', section).forEach(function (li) { li.removeAttribute('draggable'); });
  }

  /** Find a block element by id without splicing the (potentially caller-chosen,
   * though src/board.mjs now rejects a malformed one at mint time) id into a CSS
   * attribute-selector string -- an id containing a double-quote would otherwise
   * throw, or with ] or , could match an unrelated block entirely. */
  function findBlockEl(root, id) {
    return qsa('.block', root).find(function (el) { return el.getAttribute('data-block-id') === id; }) || null;
  }

  function clearFieldState(blockIds) {
    blockIds.forEach(function (id) {
      delete selections[id];
      delete notes[id];
      delete deferred[id];
      delete formDrafts[id];
    });
    // Every caller has taken the pushed board first, so this reads what it changed
    // and which rounds it sent.
    drafts.settle();
  }

  // Close the diagram lens before any of the three
  // paths below start replacing sections. The lens holds a CLONE of a diagram
  // that is about to stop existing, and -- until it is closed -- the block's own
  // comment form, moved in there and due back at a placeholder in markup this is
  // about to throw away. Closing first returns the form while its slot is still
  // in the document; leaving it open would strand it inside a dialog and leave
  // two elements sharing one id the moment the replacement rendered its own.
  // Counts the live pushes this tab has applied. Read by resync() alone, which
  // captures it before its fetch and drops the answer if it moved -- see that
  // function's own comment for the reversion this closes.
  var pushGeneration = 0;
  // The same guard for the catch-ups themselves: how many have been ISSUED, and
  // the issue number of the newest one to have come back. Two counters rather
  // than one, because "a fresher sibling already landed" is a different question
  // from "how many are outstanding" -- see resync() below.
  var resyncIssued = 0;
  var resyncNewest = 0;
  // The rounds whose 'submitted' payload this tab has applied (applySubmittedPush).
  var submittedApplied = {};
  // The board as this tab last drew it whole, kept when a push throws partway (takePush):
  // the push has already taken 'board' to the daemon's copy, so a connect reporting that
  // version says nothing of what the page never drew. The next catch-up diffs from here
  // whatever version the connect reports; null while every push has landed.
  var drawnBoard = null;
  // The rounds this tab marked sent from its Send's 409, whose record it has not seen.
  var sentElsewhere = {};
  // Those of them the board 'fresh' reads sent: this tab's own copy already read sent, so no
  // patch against it reports them as newly sent.
  function roundsSentElsewhere(fresh) {
    return (fresh.rounds || []).filter(function (r) {
      return sentElsewhere[r.n] && !submittedApplied[r.n] && r.status === 'sent';
    }).map(function (r) { return r.n; });
  }

  // --- a push leaves a stage it does not change alone (ADR 122) -----------------
  //
  // A stage's frame holds its mock's whole running state, in a document this page
  // cannot reach: a paused video's second, a scrolled pane, a form half filled in.
  // A frame that is replaced, or taken out of the document and put back, loads
  // again and loses all of it, and a Send's push replaces the whole round it went
  // out from. So markup a push brings in keeps the live frame wherever it names, in
  // the same place, a stage this tab already holds: the same 'data-sha'
  // (src/render.mjs's stageFrame, keyed on the block's stored sha, not its id, which
  // an amend re-mints for a block nested in the one it re-posts). The push's markup
  // goes in around the frame, which never leaves the document. A push that changes
  // a stage names a new sha, and its frame goes in as it came.
  //
  // The daemon sends such a frame empty, marked 'data-held' (src/render.mjs's
  // holdStages), so a push re-sends no stage a tab already holds; it does so only
  // to a tab whose event stream says this script can fill one ('?stages=held',
  // src/server.mjs's handleEvents). A held frame that finds no live frame to stand
  // for it, in a tab that missed what it holds, is filled from the page
  // (fillHeldStages).

  // A stage block's classes that describe its frame's box rather than the
  // server's markup (applyStageHeight): a kept frame keeps the box it had, so its
  // block keeps these whatever the push's markup says.
  var STAGE_BOX_CLASSES = ['stage-folded', 'stage-opened', 'stage-scrolls'];

  /** The live frames under 'live' that can stand for frames in 'next', and the
   * element under 'live' that stands for each element on the way down to them. A
   * frame in 'next' takes the first live frame not yet taken that names the same
   * non-empty 'data-sha' and sits in the same place: the two paths down to them
   * name the same tags at every step and agree with every path already taken,
   * since graftAround walks both trees in step. Kept elements must also stand in
   * the order their counterparts do, since graftAround moves none of them; a push
   * that reorders stages keeps none. */
  function keptStages(live, next) {
    var none = { frames: [], nextNodes: [], liveNodes: [] };
    var kept = { frames: [], nextNodes: [], liveNodes: [] };
    if (live.tagName !== next.tagName) return none;
    var liveFrames = qsa('iframe.html-stage', live);
    qsa('iframe.html-stage', next).forEach(function (frame) {
      var sha = frame.getAttribute('data-sha');
      if (!sha) return;
      for (var k = 0; k < liveFrames.length; k++) {
        if (liveFrames[k].getAttribute('data-sha') !== sha || kept.frames.indexOf(liveFrames[k]) !== -1) continue;
        if (stepTogether(liveFrames[k], live, frame, next, kept)) { kept.frames.push(liveFrames[k]); return; }
      }
    });
    return keptInOrder(kept) ? kept : none;
  }

  /** Walks from 'liveFrame' up to 'live' and from 'frame' up to 'next' in step; when
   * every step names the same tag and agrees with the steps 'kept' already holds
   * (one live element per element of 'next', and back), records the steps and
   * answers true. */
  function stepTogether(liveFrame, live, frame, next, kept) {
    var a = liveFrame, b = frame, liveSteps = [], nextSteps = [];
    while (a && b && a !== live && b !== next && a.tagName === b.tagName) {
      liveSteps.push(a);
      nextSteps.push(b);
      a = a.parentElement;
      b = b.parentElement;
    }
    if (a !== live || b !== next) return false;
    for (var i = 0; i < nextSteps.length; i++) {
      var at = kept.nextNodes.indexOf(nextSteps[i]);
      if (at !== -1 ? kept.liveNodes[at] !== liveSteps[i] : kept.liveNodes.indexOf(liveSteps[i]) !== -1) return false;
    }
    nextSteps.forEach(function (n, j) {
      if (kept.nextNodes.indexOf(n) !== -1) return;
      kept.nextNodes.push(n);
      kept.liveNodes.push(liveSteps[j]);
    });
    return true;
  }

  /** True when any two kept siblings stand in the order their counterparts in the
   * push's markup do. */
  function keptInOrder(kept) {
    function at(n) { return Array.prototype.indexOf.call(n.parentElement.childNodes, n); }
    for (var i = 0; i < kept.nextNodes.length; i++) {
      for (var j = i + 1; j < kept.nextNodes.length; j++) {
        if (kept.nextNodes[i].parentElement !== kept.nextNodes[j].parentElement) continue;
        if ((at(kept.nextNodes[i]) < at(kept.nextNodes[j])) !== (at(kept.liveNodes[i]) < at(kept.liveNodes[j]))) return false;
      }
    }
    return true;
  }

  /** Puts 'next' (wired, detached) where 'live' is, and answers whichever of the
   * two is in the document afterwards: 'next', by a plain swap, when it names no
   * stage 'live' can keep; 'live' otherwise, made over into 'next' around the
   * frames it keeps. */
  function swapKeepingStages(live, next) {
    if (live === next) return live;
    var kept = keptStages(live, next);
    if (!kept.frames.length) { live.replaceWith(next); return next; }
    // A note beside a kept frame's Pull-out stands until a fill lands the stage
    // (pullOutHeldStage), and the push's markup carries neither the note nor the
    // words it gave the control, so both are said again beside the control the
    // push brings.
    var notes = kept.frames.map(heldStageNote);
    graftAround(live, next, kept);
    // The bar under a kept stage arrived with the push's markup too; it is told
    // the fold its block kept.
    kept.frames.forEach(function (frame, i) {
      if (notes[i]) sayOnHeldStage(frame, notes[i].text, notes[i].failed);
      var block = frame.closest('.html-block');
      if (!block) return;
      setStageFoldState(block, block.classList.contains('stage-opened') ? 'opened'
        : block.classList.contains('stage-folded') ? 'folded' : null);
    });
    return live;
  }

  /** Makes 'live' over into 'next' without taking a kept frame out of the
   * document: 'live' takes 'next''s attributes, a kept frame's own block keeping
   * its STAGE_BOX_CLASSES; each child of 'live' that stands for none of 'next''s
   * goes; each child of 'next' that has no stand-in goes in, in its place; and a
   * child that has one is made over the same way, down to the kept frame, which
   * is left exactly as it is. Listeners on what 'live' keeps are its own from
   * when it was wired, and every listener in this script reads such an element's
   * attributes when it fires (selectVariant, wireStagePullOut). */
  function graftAround(live, next, kept) {
    var ownsKept = kept.frames.some(function (f) { return f.closest('.html-block') === live; });
    var box = ownsKept ? STAGE_BOX_CLASSES.filter(function (c) { return live.classList.contains(c); }) : [];
    live.getAttributeNames().forEach(function (name) { if (!next.hasAttribute(name)) live.removeAttribute(name); });
    next.getAttributeNames().forEach(function (name) { live.setAttribute(name, next.getAttribute(name)); });
    if (ownsKept) STAGE_BOX_CLASSES.forEach(function (c) { live.classList.toggle(c, box.indexOf(c) !== -1); });
    var kids = Array.prototype.slice.call(next.childNodes);
    var stands = kids.map(function (kid) {
      var at = kept.nextNodes.indexOf(kid);
      return at === -1 ? null : kept.liveNodes[at];
    });
    Array.prototype.slice.call(live.childNodes).forEach(function (child) {
      if (stands.indexOf(child) === -1) child.replaceWith();
    });
    kids.forEach(function (kid, i) {
      if (stands[i]) {
        if (kept.frames.indexOf(stands[i]) === -1) graftAround(stands[i], kid, kept);
        return;
      }
      var before = null;
      for (var j = i + 1; j < stands.length && !before; j++) before = stands[j];
      live.insertBefore(kid, before);
    });
  }

  /** The fill in flight, or about to go out, that a later call joins
   * (fillHeldStages): the shas it has asked for ('asked') and the promise it answers
   * ('settled'); null when there is none. */
  var stageFill = null;

  /** True when 'frame' sits in the round on screen, or in no round: the page as served
   * holds every round's stages but that one's (src/render.mjs's holdRoundsOffScreen,
   * ADR 164), and a round's are read when the pager shows it (goToRound). */
  function stageOnScreen(frame) {
    var round = frame.closest('.round[data-round]');
    return !round || round === roundSectionEl(currentRound);
  }

  /** The sha of each held frame in the round on screen, once each, but those in 'skip'. */
  function heldStageShas(skip) {
    var shas = [];
    qsa('iframe.html-stage[data-held]', document).forEach(function (frame) {
      if (!stageOnScreen(frame)) return;
      var sha = frame.getAttribute('data-sha');
      if (sha && shas.indexOf(sha) === -1 && skip.indexOf(sha) === -1) shas.push(sha);
    });
    return shas;
  }

  /** Fills each held frame in the round on screen that no live frame stood in for: the
   * page as served holds every other round's stages, a tab that missed a push holds a
   * stage older than the one a later push sends held, or none at all, and a catch-up
   * holds every stage it brings in. A held frame in a round off screen waits for the
   * pager to show its round (goToRound). It reads those stages' frames alone ('?stages=' naming their shas, src/server.mjs's
   * handleGetPage) and puts each stage into the held frames that name its sha, never
   * into a frame by its block: a push that made the frame over under another sha
   * while the read was out has put another stage there.
   *
   * One fill at a time: a call while one is out joins it, and the read goes out once
   * the work in hand is done, so a catch-up that replays several missed rounds, each
   * ending in a call, reads once, for every frame the replays left held. When a read
   * settles, the held frames it has not asked for (a push landed meanwhile) are read
   * next. A call that joins has the fill ask again for every stage still held: since
   * the fill read it, a push may have held it again where no live frame stands in
   * (keptStages keeps a frame in the same place only), or its read failed. A stage
   * asked for and not got waits for that next call (a later push, a catch-up on
   * reconnect, a Pull-out on that frame), so a read that fails is not retried in a
   * loop. Answers a promise settled once nothing more is to be read. */
  function fillHeldStages() {
    if (readonly) return Promise.resolve();
    if (stageFill) {
      var held = heldStageShas([]);
      stageFill.asked = stageFill.asked.filter(function (sha) { return held.indexOf(sha) === -1; });
      return stageFill.settled;
    }
    var fill = { asked: [], settled: null };
    function readNext() {
      var shas = heldStageShas(fill.asked);
      // Nothing left to read, so a call from here on starts a fill of its own rather
      // than joining one that reads no more.
      if (!shas.length) { done(); return null; }
      fill.asked = fill.asked.concat(shas);
      return fetch('/b/' + encodeURIComponent(boardId) + '?stages=' + shas.map(encodeURIComponent).join(',')).then(function (r) {
        if (!r.ok) throw new Error('stage fill failed: ' + r.status);
        return r.text();
      }).then(function (text) {
        // Inert, as resync's own parse below is: DOMParser runs no script.
        var doc = new DOMParser().parseFromString(text, 'text/html');
        var whole = {};
        qsa('iframe.html-stage[srcdoc]', doc).forEach(function (f) {
          var sha = f.getAttribute('data-sha');
          if (sha) whole[sha] = f.getAttribute('srcdoc');
        });
        qsa('iframe.html-stage[data-held]', document).forEach(function (frame) {
          var sha = frame.getAttribute('data-sha');
          if (!sha || !Object.prototype.hasOwnProperty.call(whole, sha)) return;
          frame.removeAttribute('data-held');
          frame.setAttribute('srcdoc', whole[sha]);
          // A Pull-out that said the stage was loading, or did not load, says
          // nothing of the kind once it is in, whichever fill brought it.
          sayOnHeldStage(frame, null);
        });
      }).catch(function () { /* the frame stays empty until the next call */ }).then(readNext);
    }
    function done() { if (stageFill === fill) stageFill = null; }
    stageFill = fill;
    fill.settled = Promise.resolve().then(readNext).then(done, done);
    return fill.settled;
  }

  /** A block in 'frag' that sits inside another of its blocks, and so arrives
   * with that block's own markup rather than on its own. */
  function nestedInFragment(el, frag) {
    for (var n = el.parentElement; n && n !== frag; n = n.parentElement) {
      if (n.classList && n.classList.contains('block')) return true;
    }
    return false;
  }

  function applyRoundPush(data) {
    pushGeneration++;
    lensClose();
    // The stage lens needs the same treatment for the same reason, and was
    // never given it: it holds a pick control bound to a card this push is
    // about to replace, so a press on it would record a choice against markup
    // nobody can see any more -- possibly naming an option this very amend
    // removed. stageLensTeardown's own comment already claims a closed lens
    // holds no such reference; this is what makes the claim true on a push.
    stageLensClose();
    // Whatever the send guard armed against is no longer what the reviewer is
    // looking at: an amend can add the very question the count was warning
    // about. Leaving it armed lets the button keep saying "1 question
    // unanswered" beside a pill that now reads two, and a press then sends
    // with no guard at all -- the two controls must never disagree.
    disarmSend();
    var patch = computeBoardPatch(board, data.board);
    pendingComments = carryPendingToStripShots(pendingComments, board, data.board);
    // Advance the closure's board to the post-push state now, BEFORE any DOM
    // work below: the pin rendering wireRoot and renderMermaidBlocks drive reads
    // board.comments to place pins on whatever they wire, including the nodes
    // this very push is about to insert -- reassigning 'board' only at the end
    // would render any pin-layer populated during this call against the board as
    // it stood BEFORE this push, one push stale. computeBoardPatch above is the
    // only thing that needed the old value.
    board = data.board;
    // A block's content genuinely changed (an amend replaced it): whatever the
    // reviewer had typed/selected against the OLD content no longer corresponds
    // to anything on screen once the new markup lands, so it is cleared here --
    // never left to silently ride along as an invisible, stale answer. A block
    // that is merely NEW, or one nothing here touched, is never in this list
    // (computeBoardPatch), so nothing else is ever cleared.
    clearFieldState(patch.changedBlockIds);
    // Then seed newly-appeared/just-replaced block ids from whatever the server
    // already has recorded for them (rare, but possible for a re-amend) -- an
    // existing, in-progress, UNCHANGED block is never in either list, so its
    // live selections/notes/deferred/touched entries are never touched here.
    // This is the mechanism that makes "filled-but-unsent fields survive the
    // push" provable rather than incidental: it is the same computeBoardPatch
    // that test/check-pure.mjs exercises directly against plain board JSON, no
    // DOM involved.
    seedAnswers(patch.addedBlockIds.concat(patch.changedBlockIds), data.board);

    // Nothing has to un-page anything here any more: a round is a page of its
    // own (ADR.md entry 42), so the artifact keeps the full-viewport page it was
    // rendered as and the arriving round is simply another page beside it. The
    // page-board class, entry 40's condensed chrome and the sent-page lock all
    // follow whichever page is current, and refreshPager (called by goToRound
    // below) is the one place that writes them.
    //
    // The send bar was only ever CSS-hidden on a page board, never dropped (see
    // renderBoardPage), so a comment the reviewer queued on the artifact rides
    // this new round's submit exactly as ADR.md entry 35 describes, instead of
    // being stranded on a page with no way out.
    //
    // Which page the reviewer should be left on once this push has landed,
    // decided BEFORE the DOM changes (ADR.md entry 42). A round arriving is
    // what the reviewer at the front of the board is waiting for, so they are
    // carried to it; a reviewer who has deliberately flipped back to an earlier
    // page is not yanked off it -- the tab mark and the pager's own dot are how
    // they learn a new one exists. "At the front" is "on what was, until this
    // push, the newest page", which covers the ordinary case exactly: the board
    // opened on its newest round, and the round this push is about to send is
    // that same one. Read off the DOM rather than off 'board', which was
    // advanced to the post-push state above: the pages on screen are what "the
    // reviewer is at the front" is a statement about.
    var pagesBefore = qsa('.round');
    var newestBefore = pagesBefore.length
      ? parseInt(pagesBefore[pagesBefore.length - 1].getAttribute('data-round'), 10)
      : null;
    var followTheRound = data.mode === 'new-round' && currentRound === newestBefore;

    if (data.mode === 'new-round') {
      var container = document.querySelector('div#blocks');
      if (container) {
        var wrap = document.createElement('div');
        wrap.innerHTML = data.html;
        // Wire BEFORE moving into the live document: qsa/addEventListener works
        // identically on a detached subtree and the listeners survive the move,
        // which is what keeps wireRoot's own scope limited to exactly the nodes
        // this push added -- never re-wiring (and thereby double-registering
        // listeners on) every block already in #blocks.
        wireRoot(wrap);
        var nodes = Array.prototype.slice.call(wrap.childNodes);
        nodes.forEach(function (node) { container.appendChild(node); });
        // Mermaid needs real layout (getBBox etc.), so it only runs once the
        // nodes are attached -- and only scanned within each node THIS push
        // inserted, never the whole #blocks container, so an already-rendered
        // diagram from an earlier round is never re-scanned.
        nodes.forEach(function (node) { if (node.querySelectorAll) renderMermaidBlocks(node); });
        // The section arrives carrying 'round-current' whenever it is the
        // board's newest round -- renderRoundSection derives that from the same
        // board both sides hold, which is what keeps a pushed fragment
        // byte-identical to the one a reload would render. Whether the reviewer
        // is actually MOVED to it is this client's call, not the server's, and
        // the goToRound below makes exactly one section current either way.
      }
    } else if (data.mode === 'amend') {
      var roundSection = document.querySelector('.round[data-round="' + data.round + '"]');
      if (roundSection) {
        var frag = document.createElement('div');
        frag.innerHTML = data.html;
        // Same ordering fix as above, scoped to just the amended blocks: wiring
        // frag here can never reach the round's other, untouched blocks, since
        // they were never inside this detached fragment.
        wireRoot(frag);
        var blockEls = qsa('.block', frag);
        // An amend legitimately adds top-level blocks to the open round, so a
        // block with nowhere to land is inserted -- but only when the pushed
        // board actually carries it at the TOP level. A nested block (a compare
        // side, a question's context) has no place of its own in a round: its
        // markup belongs inside its owner's, so appending it here would leave
        // the owner on screen still showing the withdrawn content with an orphan
        // copy below it. Dropping it is the safe half of that trade -- the block
        // is still in 'board', so the next resync re-renders its owner properly.
        // Before the rail, not after it: .round-end closes an open round, and a
        // block appended past it renders outside the round it belongs to.
        var rail = roundSection.querySelector('.round-end');
        // What is in the document once each block has landed: a block that kept a
        // stage is its old element made over (swapKeepingStages), so the diagrams
        // to draw are looked for there, not in the fragment it came in.
        var placed = [];
        blockEls.forEach(function (blockEl) {
          // A block nested in another of this fragment's blocks (a compare side, a
          // variant option's block) lands with that block's markup, not on its own.
          if (nestedInFragment(blockEl, frag)) return;
          var id = blockEl.getAttribute('data-block-id');
          var existing = findBlockEl(roundSection, id);
          if (existing) {
            var jumpsScroll = stripJumpsScroll(existing);
            var landed = swapKeepingStages(existing, blockEl);
            keepStripJumpInView(landed, jumpsScroll);
            placed.push(landed);
            return;
          }
          var topLevel = (data.board.blocks || []).some(function (b) { return b.id === id; });
          if (!topLevel) return;
          if (rail) { roundSection.insertBefore(blockEl, rail); } else { roundSection.appendChild(blockEl); }
          placed.push(blockEl);
        });
        placed.forEach(function (el) { renderMermaidBlocks(el); });
      }
    }

    // wireRoot(wrap)/
    // wireRoot(frag) above both ran BEFORE the subtree was attached, so
    // wirePageDomPins (called from inside wireRoot) computed every page-scoped
    // pin's position from a detached node -- getBoundingClientRect walks
    // parentElement up to wherever the chain actually ends, so a detached
    // wrap/frag gives a DIFFERENT (not just zero) box than the same element once
    // attached, and every pin it drew landed off-position. The html-stage/
    // mermaid cases already self-correct (their pins are (re)computed from
    // 'load'/mermaid.run, both of which only fire post-attach), but nothing
    // re-ran wirePageDomPins for the page-scoped case -- so it is done here,
    // now that the subtree is actually in the live document, same as the
    // 'resize' handler and submitBoard().then already do.
    refreshPins(document);

    patch.roundsNowSent.concat(roundsSentElsewhere(data.board)).forEach(markRoundHistory);
    // Re-observe AFTER markRoundHistory: a round this push just collapsed into
    // history had its .round-end stripped above, and the round this push just
    // inserted (if any) carries its own, server-rendered -- setupSendBarDock has
    // to look at the document as it stands now, not as it stood before either
    // change landed.
    setupSendBarDock();
    // The pill's COUNT (unlike the dock/rail half, which only resyncs once the
    // observer above actually reports) is a plain count over the document as it
    // now stands, so it is refreshed here rather than waiting on that async
    // report -- a round collapsing into history or a fresh one arriving both
    // change what outstandingBlocks() sees.
    updateQuestionsLeftPill();

    // The pages this push changed: a fresh one exists, an earlier one has gone
    // sent, and both the pager's entries and the badge's M are stale until this
    // runs. goToRound when the reviewer was at the front (see followTheRound
    // above) -- which also lands the page-board/sent-page layout classes and the
    // send bar on the round that just arrived; refreshPager alone otherwise, so
    // a reviewer reading an earlier page keeps it and only sees the new entry
    // appear, dotted, in the pill. Either way exactly one section is current,
    // whatever 'round-current' the pushed markup happened to carry.
    // Either way this goes through goToRound, and that is not a tidiness
    // preference: the arriving section carries the server's own 'round-current'
    // whenever it is the newest round, so a branch that only refreshed the
    // controls would leave TWO sections current and two pages on screen at once.
    // Restating the page (no scroll) is what takes the class back off it.
    if (followTheRound) goToRound(data.round);
    else goToRound(currentRound, false);

    // The round is in the DOM; now mark the TAB, since this push is the whole
    // reason the tab was not reopened and focus not stolen ("Open
    // once, then badge and notify"). Last, and after every early-return above, so
    // a push that failed to render is never counted as one waiting to be read.
    markPendingRound(data.round);
    // Rider fix, unrelated to the timer: submitBoard's "Sent."/"Handed over to
    // chat." (or the 409 "Already sent." text) belongs to the round that just
    // went out, not the one that just arrived -- left alone, it would sit next
    // to the freshly re-enabled send bar until the reviewer submitted again.
    if (sendStatus && openRoundNumber() !== null) sendStatus.textContent = '';
    fillHeldStages();
  }

  function applySubmittedPush(data) {
    // A round is sent once (the daemon's 409), so its sent record is applied once: from
    // this tab's own Send's answer (applyOwnSend) or its stream's push, whichever lands
    // first, the two built from the one board.
    if (submittedApplied[data.round]) return;
    submittedApplied[data.round] = true;
    pushGeneration++; // see applyRoundPush above, and resync below
    lensClose(); // see applyRoundPush above
    stageLensClose();
    disarmSend();
    var section = document.querySelector('.round[data-round="' + data.round + '"]');
    var replacedIds = section ? qsa('.block', section).map(function (el) { return el.getAttribute('data-block-id'); }) : [];
    // Advance board before any DOM work -- same reasoning as applyRoundPush
    // above: wireRoot's element-level anchoring reads board.comments
    // to place pins on whatever it wires, including the just-submitted section
    // this call is about to swap in.
    board = data.board;
    // BEFORE any wiring, not after it. The round is now sent: nothing in it is
    // worth preserving as "in progress" any more, however this client happened to
    // have it filled in. Both sources are used deliberately -- board.blocks is the
    // TOP level only, so a question nested in a compare block or in another
    // question's context appears solely in replacedIds, harvested from the DOM
    // subtree actually being replaced.
    //
    // The ORDER is the whole point, and it was wrong: wireRoot re-applies this
    // tab's live selections/notes/deferred onto whatever markup it wires (see its
    // per-widget loops), so clearing afterwards emptied the variables while
    // leaving their contents painted on screen. The section it paints them onto is
    // the server's own render of what was ACTUALLY submitted -- by whichever tab
    // pressed Send -- so a second tab repainted its private, unsent draft note and
    // its own unsent selections into the immutable record of someone else's
    // answer. Both halves matter: a reviewer's unsent draft is not for the record,
    // and the record must show what went out.
    var roundBlockIds = (data.board.blocks || []).filter(function (b) { return b.round === data.round; }).map(function (b) { return b.id; });
    clearFieldState(roundBlockIds.concat(replacedIds));
    // Two tabs bring back the same queued comment, and only one of them sent it.
    pendingComments = drafts.undelivered(pendingComments);
    if (data.html) {
      var wrap = document.createElement('div');
      wrap.innerHTML = data.html;
      var replacement = wrap.firstElementChild;
      if (replacement) {
        wireRoot(replacement);
        // The round's stages are the one thing the swap keeps: a Send changes no
        // block, so each frame goes out held and the live one stays where it is
        // (swapKeepingStages), the round made over around it.
        if (section) { replacement = swapKeepingStages(section, replacement); } else {
          // This client's DOM never had the round at all (e.g. it missed an
          // earlier 'round' push while disconnected): insert it now rather than
          // silently having no record of it, so a straggler still ends up
          // showing the round it missed as history, not a gap.
          var container = document.querySelector('div#blocks');
          if (container) container.appendChild(replacement);
        }
        renderMermaidBlocks(replacement);
      }
    } else if (section) {
      // Defensive fallback only -- src/server.mjs always sends html on a
      // 'submitted' event. Without it, disable what's already on screen rather
      // than leave the round looking editable; this can leave a NON-submitting
      // tab showing its own unrelated in-progress state as if it were what was
      // sent, which is exactly why the fragment path above is preferred.
      markRoundHistory(data.round);
    }
    // The section this push replaced may have been the page on screen, and the
    // replacement is a DIFFERENT element carrying whatever 'round-current' the
    // server's own render decided (renderRoundSection marks the newest round).
    // Re-asserting the reviewer's page over it is what keeps the document
    // showing what it showed a moment ago -- and re-runs the sent-page lock, so
    // a reviewer sitting on the round that just went out has it turn read-only
    // under them rather than staying an editable copy of a sent answer. Not a
    // flip, so no scroll: this is the same page, restated.
    goToRound(currentRound, false);
    // Same reasoning as applyRoundPush's own call: the just-submitted round's
    // .round-end is gone (its replacement markup is historical, never carries
    // one -- and the markRoundHistory fallback branch above strips it too), so
    // the dock observer has to re-read the document rather than keep watching a
    // node that may no longer be attached.
    setupSendBarDock();
    updateQuestionsLeftPill();
    // Same fix as applyRoundPush above -- wireRoot(replacement) ran against
    // a detached node, so any page-scoped pin it drew is positioned wrong now
    // that the section is actually attached. Recompute once, here, after attach.
    refreshPins(document);
    // Sent means sent: the send bar stays disabled until a new round arrives, so
    // a second click (or a second tab) can never re-submit a round that went
    // out. goToRound above has already said exactly this (the bar is live only
    // on an unsent round's own page); this is the same call kept explicit,
    // because "a sent round is never submittable twice" is not a fact that
    // should depend on the pager's internals.
    setSendBarEnabled(currentPageSendable());
    fillHeldStages();
  }

  // --- resync: catch up on whatever landed while this client was not listening --
  //
  // EventSource reconnects on its own, but the stream carries no replay: anything
  // broadcast between the drop and the reconnect is gone for good, and the server
  // emits no id: lines for a Last-Event-ID replay to work from. That window is
  // not hypothetical — a sleeping laptop, a tab restored from the index while the
  // agent is mid-amend, a page served a moment before the round it is about to
  // miss. The failure is silent and expensive: the reviewer sends what they can
  // see, and the question they never saw comes back 'unanswered' to the very agent
  // that just added it.
  //
  // So every time the subscription opens — the first time included — the current
  // board is re-read and diffed against the local copy with the same
  // computeBoardPatch every push uses. A first connection with nothing missed
  // diffs to nothing and does nothing at all; only a real gap touches the DOM.
  //
  // The board is re-read from the page route rather than a JSON endpoint of its
  // own because that page already inlines exactly the payload this needs
  // ('#board-data', resolveComment already run over it) AND the server-rendered
  // markup for every round — so the catch-up reuses the same fragments a live
  // push would have carried, instead of the client inventing its own markup. It
  // reads that page with every stage held, as a push sends a stage the tab holds.
  /** The rounds this snapshot says closed WITHOUT being sent -- the one board
   * change computeBoardPatch cannot report, and the reason applyResync's own
   * early return could not be trusted alone.
   *
   * 'abandonOpenRounds' (src/board.mjs) moves a round to 'abandoned' when the
   * conversation that owned this board declares a boundary and walks away. No
   * block changes, and 'sent' is the only status transition the patch reports, so
   * that close diffs to NOTHING: the resync returned early and this tab kept a
   * board whose round still said 'open'. Everything downstream then read that
   * stale copy and lied in step -- the countdown ticked against a deadline nobody
   * was waiting on, and a page board's compose panel stayed live with its queued
   * comments unflushed. (The ordinary send bar is deliberately NOT in that list
   * since ADR 114: an abandoned round is still submittable, so a live Send over
   * one is the truth, not the stale copy.)
   *
   * Asked here rather than inside computeBoardPatch: that function is spliced
   * verbatim from src/patch.mjs and its 'roundsNowSent' is read by
   * markRoundHistory, which must NOT fire for a round that was never sent. */
  function roundsClosedUnsent(fresh) {
    var closed = [];
    (fresh.rounds || []).forEach(function (r) {
      var prev = null;
      (board.rounds || []).forEach(function (p) { if (p.n === r.n) prev = p; });
      if (prev && prev.status === 'open' && r.status !== 'open' && r.status !== 'sent') closed.push(r.n);
    });
    return closed;
  }

  /** Take on a snapshot in which a round closed unsent, and restate the surfaces
   * that were describing it as live. refreshPager is the whole repaint: the
   * countdown, the send bar and (through refreshAwaitDisplay) the page panel's
   * freeze are all written from 'board' alone, which is the only thing this
   * changed. */
  function adoptClosedRounds(fresh) {
    // Nothing is said to the reviewer of an ordinary board here any more. This used
    // to write "Comments queued here were never sent" beside the dead Send button,
    // which ADR 114 turned into a lie: the queue rides the Send that is still live,
    // and the pill's own hover text (ROUND_OPEN_UNAWAITED_TITLE) is where the promise
    // now lives. A page board, whose panel really does freeze, flushes its queue
    // instead (refreshAwaitDisplay, called through refreshPager below).
    board = fresh;
    refreshPager();
    refreshPins(document);
  }

  /** Take on each round this snapshot says a hand-over reopened (ADR 151): awaited
   * again in the snapshot, by this tab's clock too, where this tab holds it closed
   * unsent, lapsed, or as a page panel frozen. As silent in the patch as the close
   * above, since no block changes. Only the round's own entry is taken, so the
   * replays in applyResync still diff this tab's blocks against the snapshot's, and
   * nothing the reviewer picked or typed is touched.
   *
   * The one way out of a page panel's freeze (refreshAwaitDisplay): both locks
   * come off together, the class and the disabled sweep, and refreshPins puts the
   * Send control back to counting what is queued. A page round this tab drew
   * already closed has no composer or Send to hand back, so its panel is the
   * snapshot's. refreshPager's repaint hands back the countdown. */
  function adoptReopenedRounds(fresh, doc) {
    var now = Date.now();
    var reopened = false;
    (board.rounds || []).forEach(function (prev, i) {
      var r = null;
      (fresh.rounds || []).forEach(function (f) { if (f.n === prev.n) r = f; });
      if (!r || prev.status === 'sent' || !roundIsCurrentlyAwaited(r, now)) return;
      var panelOf = '.round[data-round="' + prev.n + '"] .page-comments';
      var panel = document.querySelector(panelOf);
      var frozen = !!panel && panel.classList.contains('expired');
      // Already waiting here: at most its deadline moved, which applyDeadline took.
      if (roundIsAwaitedOpen(prev) && !frozen) return;
      board.rounds[i] = r;
      reopened = true;
      if (frozen) {
        panel.classList.remove('expired');
        qsa('input, button', panel).forEach(function (el) { el.disabled = false; });
        var thawedSend = panel.querySelector('.page-send-btn');
        if (thawedSend) thawedSend.title = '';
        return;
      }
      var drawn = doc.querySelector(panelOf);
      if (!panel || !drawn || panel.querySelector('.page-send-bar')) return;
      // Through markup, as a push's fragment goes in (applySubmittedPush).
      var wrap = document.createElement('div');
      wrap.innerHTML = drawn.outerHTML;
      var live = wrap.firstElementChild;
      if (!live) return;
      wireRoot(live);
      panel.replaceWith(live);
    });
    if (!reopened) return;
    refreshPager();
    refreshPins(document);
  }

  function applyResync(fresh, doc) {
    var patch = computeBoardPatch(board, fresh);
    // Before adoptClosedRounds takes the board to the snapshot, which would
    // leave the replays' carry comparing the board with itself.
    pendingComments = carryPendingToStripShots(pendingComments, board, fresh);
    // A deadline moved while this tab's stream was down (ADR 145): the snapshot
    // is the only place this tab hears of it, and a patch that changes no block
    // returns below without ever taking the fresh rounds.
    (fresh.rounds || []).forEach(function (r) { applyDeadline(r.n, r.awaitDeadline); });
    // Ahead of the patch's own early return (that return is what swallowed this)
    // and after computeBoardPatch has read the OLD board -- see the two functions
    // just above.
    adoptReopenedRounds(fresh, doc);
    if (roundsClosedUnsent(fresh).length) adoptClosedRounds(fresh);
    var nowSent = patch.roundsNowSent.concat(roundsSentElsewhere(fresh));
    // Nothing to draw, but the board read is the tab's from here: one that kept its
    // own copy would differ from the daemon's version on every later connect.
    if (!patch.addedBlockIds.length && !patch.changedBlockIds.length && !nowSent.length) { board = fresh; return; }
    lensClose(); // see applyRoundPush above -- after the no-op early return, not before
    stageLensClose();

    var roundOf = {};
    (fresh.blocks || []).forEach(function (b) { roundOf[b.id] = b.round; });

    // computeBoardPatch reports the FLATTENED tree (a compare side, a question's
    // context, a variant option -- see src/patch.mjs's "NESTED BLOCKS COUNT"),
    // but the round renders top-level blocks only: a nested block's markup lives
    // INSIDE its owner's, and the live path never sends it on its own
    // (src/server.mjs's buildRoundPushPayload is handed amendRound's top-level
    // ids). Mapping each touched id back to the top-level block that carries it
    // is what keeps the catch-up path saying the same thing the live one does.
    // Without it, an amended compare side came back as its own fragment: the
    // amend below could not find it in the round, appended it at round level,
    // and left the comparison on screen still showing the withdrawn content.
    // It also fixes the case where the ONLY change is nested -- roundOf has no
    // entry for a nested id, so no round was collected and the whole resync
    // fell through to the status-only branch, advancing 'board' without ever
    // re-rendering what changed.
    var ownerOf = {};
    (function walkOwners(blocks, owner) {
      (blocks || []).forEach(function (b) {
        if (!b || typeof b !== 'object') return;
        var top = owner || b.id;
        ownerOf[b.id] = top;
        if (b.context) walkOwners(b.context, top);
        if (b.left && b.left.block) walkOwners([b.left.block], top);
        if (b.right && b.right.block) walkOwners([b.right.block], top);
        if (b.options) walkOwners(b.options.map(function (o) { return o.block; }).filter(Boolean), top);
        if (b.shots) b.shots.forEach(function (s) { if (s) walkOwners([s.after, s.before].filter(Boolean), top); });
      });
    })(fresh.blocks, null);

    var touchedIds = [];
    patch.addedBlockIds.concat(patch.changedBlockIds).forEach(function (id) {
      var top = ownerOf[id] || id;
      if (touchedIds.indexOf(top) === -1) touchedIds.push(top);
    });
    var rounds = [];
    touchedIds.forEach(function (id) {
      var n = roundOf[id];
      if (n != null && rounds.indexOf(n) === -1) rounds.push(n);
    });
    rounds.sort(function (a, b) { return a - b; });

    if (!rounds.length) {
      // Only status to catch up on -- a round went sent, or closed unsent
      // (roundsClosedUnsent above), while we were away.
      board = fresh;
      clearFieldState(patch.changedBlockIds);
      applySentRounds(nowSent, fresh, doc);
      // The pager states everything this branch changed -- the badge, the dot
      // on a round that no longer owes an answer, and the send bar, which a
      // round going sent while this client was away must take away even though
      // the reviewer never left the page it was on.
      refreshPager();
      refreshPins(document);
      return;
    }

    // Replayed as the pushes that were missed, through the same applyRoundPush
    // the live path uses -- one code path for "arrived live" and "arrived late",
    // so a client that reconnects mid-thread ends up indistinguishable from one
    // that was there the whole time (PROTOCOL.md "SSE events").
    rounds.forEach(function (n) {
      var freshSection = doc.querySelector('.round[data-round="' + n + '"]');
      if (!freshSection) return;
      var localSection = document.querySelector('.round[data-round="' + n + '"]');
      if (!localSection) {
        applyRoundPush({ round: n, mode: 'new-round', board: fresh, html: freshSection.outerHTML });
        return;
      }
      var html = '';
      touchedIds.forEach(function (id) {
        if (roundOf[id] !== n) return;
        var el = findBlockEl(freshSection, id);
        if (el) html += el.outerHTML;
      });
      if (html) applyRoundPush({ round: n, mode: 'amend', board: fresh, html: html });
    });
    // After the replays: each diffs this tab's board against the snapshot, which
    // takes the board to it, so a sent round applied first would leave them nothing
    // to diff. The replay marks such a round history; this swaps in its record.
    applySentRounds(nowSent, fresh, doc);
    refreshPins(document);
  }

  /** The rounds a snapshot says went sent while this tab was not listening, taken on
   * as the 'submitted' push it missed would have brought each (applySubmittedPush):
   * the page's render of a round is the markup that push carries, from the same
   * board, its stages held alike, so the record shows the answers that went out
   * rather than this tab's own fields. Once per round, whichever of the three
   * (this, the push, this tab's own Send's answer) comes first. */
  function applySentRounds(sent, fresh, doc) {
    sent.forEach(function (n) {
      var freshSection = doc.querySelector('.round[data-round="' + n + '"]');
      if (freshSection) applySubmittedPush({ round: n, board: fresh, html: freshSection.outerHTML });
      else markRoundHistory(n);
    });
  }

  /** The linked work's track bar as a read of the daemon drew it, 'fresh' (null where it
   * drew none), read when 'stamp' (trackReads) was: this page's replaced by it, added above
   * the rounds when the work gained a track, removed when the read draws none. A read issued
   * before the bar now shown leaves it. */
  function applyRoundTrack(fresh, stamp) {
    if (stamp < trackShown) return;
    trackShown = stamp;
    var shown = document.querySelector('div.round-track');
    if (!fresh) {
      if (shown) shown.replaceWith();
      return;
    }
    var copy = fresh.cloneNode(true);
    if (shown) shown.replaceWith(copy);
    else {
      var rounds = document.querySelector('div#blocks');
      if (rounds) rounds.parentElement.insertBefore(copy, rounds);
    }
  }

  // How many reads of the track bar this tab has issued, a catch-up's included, and the
  // stamp of the one it shows: the two paths answer out of order, and a bar read earlier
  // never replaces one read later.
  var trackReads = 0;
  var trackShown = 0;
  var trackInFlight = false;
  var trackPending = false;

  /** Reads the linked work's track bar alone (src/server.mjs's handleGetPage, '?track')
   * and draws it (applyRoundTrack): on each 'missions' event for this board's work or the
   * session watcher, and on a connect that skips the catch-up, so a send, a step that moves
   * and a session that starts or stops working each redraw it without a reload, missed or
   * not. One read at a time; an event while one is out reads
   * once more after it. */
  function refreshRoundTrack() {
    if (readonly) return;
    if (trackInFlight) { trackPending = true; return; }
    trackInFlight = true;
    var stamp = ++trackReads;
    fetch('/b/' + encodeURIComponent(boardId) + '?track').then(function (r) {
      if (!r.ok) throw new Error('track read failed: ' + r.status);
      return r.text();
    }).then(function (text) {
      var wrap = document.createElement('div');
      wrap.innerHTML = text;
      applyRoundTrack(wrap.querySelector('div.round-track'), stamp);
    }).catch(function () {
      // The bar stays as drawn; the next event or connect reads it again.
    }).then(function () {
      trackInFlight = false;
      if (!trackPending) return;
      trackPending = false;
      refreshRoundTrack();
    });
  }

  /** A 'missions' event's 'key' touches this page's bar: on a board linked to a work, that
   * work's key or null (the session watcher or a tab card); on a board linked to none yet,
   * any key, which a hand-started work's first track write may link. */
  function touchesRoundTrack(data) {
    var key = data && typeof data.key === 'string' ? data.key : null;
    return board.mission ? key === null || key === board.mission : key !== null;
  }

  function resync() {
    if (readonly) return;
    // The snapshot about to be fetched describes the board as it is NOW; by the
    // time it lands, a live push may have described it as it is later. Which of
    // the two the DOM ends up showing was decided by nothing at all: computeBoardPatch
    // is a symmetric diff, so an older snapshot arriving after a newer push
    // reports the push's own block as "changed" just as convincingly, re-renders
    // it from the stale markup, and clearFieldState wipes what the reviewer typed
    // into it in between -- the amend goes backwards on screen and the answer to
    // it is gone. Cheap to rule out: remember which push this fetch was issued
    // after and drop the answer if that is no longer the newest, since a push
    // carries the WHOLE board (data.board) rather than a delta, so nothing the
    // dropped snapshot knew is lost by trusting the push instead. The next
    // reconnect resyncs again anyway.
    var generation = pushGeneration;
    // Two catch-ups can now be in the air at once -- the 'awaitExpired' handler
    // below re-reads the board on every nudge, and abandoning a board sends one
    // per round it closes -- and the push counter cannot separate two SIBLINGS:
    // neither of them is a push, so both still match it and the older one applies
    // its staler snapshot over the fresher one that already landed, which is the
    // same reversion this guard exists to stop. So each fetch is also stamped with
    // its own place in issue order and compared against the newest that has
    // arrived: the OLDER of two answering out of order is what drops, rather than
    // whichever happens to land second (dropping by arrival would throw away the
    // FRESHER snapshot whenever the older one answered first).
    var issued = ++resyncIssued;
    var trackStamp = ++trackReads;
    // With every stage held (src/server.mjs's handleGetPage): this tab holds its
    // stages already, so reading them again would load the page twice. A stage the
    // catch-up brings in that this tab does not hold is filled by fillHeldStages,
    // and so is one a fill left empty before the stream dropped.
    fetch('/b/' + encodeURIComponent(boardId) + '?stages=held').then(function (r) {
      if (!r.ok) throw new Error('resync failed: ' + r.status);
      return r.text();
    }).then(function (text) {
      if (pushGeneration !== generation) return;
      if (issued < resyncNewest) return;
      resyncNewest = issued;
      // DOMParser does not run scripts or fetch subresources, so parsing the
      // served page here is inert -- it is read purely as a data envelope.
      // Tag/type-qualified for the same reason as the hydrate-time lookup at
      // the top of this script -- this document is parsed straight from
      // response bytes, so a '## Board data' heading could satisfy a bare id
      // lookup here too.
      var doc = new DOMParser().parseFromString(text, 'text/html');
      var node = doc.querySelector('script#board-data[type="application/json"]');
      if (!node) return;
      var fresh = JSON.parse(node.textContent);
      applyRoundTrack(doc.querySelector('div.round-track'), trackStamp);
      if (drawnBoard) board = drawnBoard;
      applyResync(fresh, doc);
      drawnBoard = null;
      // The catch-up replays what it missed through the push paths, and each counts
      // itself a push; none is a live one, so a fresher catch-up in the air still lands.
      pushGeneration = generation;
      // On every path through it, the ones that change nothing included: a fill that
      // failed before the stream dropped is tried again on its reconnect.
      fillHeldStages();
    }).catch(function () {
      // A failed catch-up must never break the page: the live subscription is
      // still open, and the next reconnect tries again.
    });
  }

  if (!readonly && typeof EventSource !== 'undefined') {
    // Through the browser's one shared stream (src/stream-worker.mjs, ADR 144), else a
    // stream of its own. 'held': this script fills a held stage frame (fillHeldStages),
    // so the daemon may send one; a tab still running a script from before that gets
    // every stage whole (src/server.mjs's handleEvents).
    var openSharedStream = function openSharedStream(opts) {
  // Read off window, never as bare globals: a check's stand-in window then decides, not
  // whatever the node process running it exposes (QUIRKS.md, the new Function harness).
  var Shared = window.SharedWorker;
  if (!opts.worker || typeof Shared !== 'function') return new EventSource(opts.fallback);
  var listeners = {};
  var port = null;
  // The stream of its own a tab opens once its worker's script will not load.
  var own = null;
  // Hellos and beats said on this port, and the worker's answers heard on it: the worker
  // answers each, in order, so `answered` past n means the n-th one was answered.
  var said = 0;
  var answered = 0;
  // `said` as the last beat left it: one of those still unanswered at the next beat is a
  // full interval old. One said since, the beat a tab says on showing again, is not.
  var due = 0;
  function connect() {
    var worker;
    try {
      worker = new Shared(opts.worker, { name: 'claude-board-stream' });
    } catch (e) {
      return false;
    }
    var mine = worker.port;
    port = mine;
    said = 0;
    answered = 0;
    due = 0;
    // Fired when the script fails to load: a 404 once a daemon update renamed it, which a
    // fresh worker of the same URL would only hit again. A worker that ran and ended says
    // nothing; the beats find that one.
    worker.addEventListener('error', function () {
      if (port === mine && !answered) ownStream();
    });
    mine.onmessage = function (ev) {
      var m = ev.data;
      if (!m) return;
      if (m.type === 'ack') { answered++; return; }
      if (m.type !== 'event') return;
      (listeners[m.event] || []).forEach(function (fn) {
        try { fn({ data: m.data }); } catch (e) { /* one listener's throw never silences the rest */ }
      });
    };
    mine.start();
    return true;
  }
  function ownStream() {
    if (own) return;
    try { port.close(); } catch (e) { /* already gone */ }
    own = new EventSource(opts.fallback);
    for (var name in listeners) listeners[name].forEach(function (fn) { own.addEventListener(name, fn); });
  }
  if (!connect()) return new EventSource(opts.fallback);
  var tab = Math.random().toString(36).slice(2) + Date.now().toString(36);
  var lockName = 'claude-board-tab-' + tab;
  var locks = window.navigator && window.navigator.locks;
  var hasLocks = !!locks && typeof locks.request === 'function';
  function say(type) {
    if (own) return;
    if (type === 'hello' || type === 'beat') said++;
    port.postMessage({ type: type, tab: tab, board: opts.board || null, held: !!opts.held, lock: hasLocks ? lockName : null });
  }
  function hello() { say('hello'); }
  // The same URL and name start a fresh worker once the old one is gone, and its hello
  // registers this tab there: the tab hears 'open' and re-reads what it missed. A worker
  // that was only slow is the same worker again, and takes the tab back.
  function reopen() {
    try { port.close(); } catch (e) { /* already gone */ }
    if (connect()) hello();
    else ownStream();
  }
  // The worker waits on this lock to learn the tab is gone, so the tab holds it before it
  // says hello: a worker asking first would be granted it and drop the tab at once.
  if (hasLocks) {
    locks.request(lockName, function () {
      hello();
      return new Promise(function () {});
    });
  } else {
    hello();
  }
  // A worker answers within a moment, so a hello or beat said by the last beat and still
  // unanswered at this one means the worker is gone. The test is that old message's, not
  // any: Chrome runs a hidden tab's overdue beat the moment it shows again, before the
  // answer to the beat said on showing has landed, and a live worker taken for gone drops
  // the tab and registers it again, its Watcher leaving the board and coming back.
  setInterval(function () {
    if (own) return;
    if (answered < due) reopen();
    else say('beat');
    due = said;
  }, 5000);
  // A tab shown again asks at once rather than at its next beat, which Chrome runs once a
  // minute in a tab hidden for five, and gives that beat two seconds.
  var doc = window.document;
  if (doc && typeof doc.addEventListener === 'function') {
    doc.addEventListener('visibilitychange', function () {
      if (own || doc.visibilityState !== 'visible') return;
      say('beat');
      var asked = port;
      var mark = said;
      setTimeout(function () { if (!own && port === asked && answered < mark) reopen(); }, 2000);
    });
  }
  window.addEventListener('pagehide', function () { if (!own) port.postMessage({ type: 'bye', tab: tab }); });
  window.addEventListener('pageshow', function (ev) { if (ev.persisted) hello(); });
  return {
    addEventListener: function (name, fn) {
      (listeners[name] = listeners[name] || []).push(fn);
      if (own) own.addEventListener(name, fn);
    },
  };
};
    var es = openSharedStream({
      worker: "/api/stream/worker-a7812f83e6159290.js",
      fallback: '/api/board/' + boardId + '/events?stages=held',
      board: boardId,
      held: true,
    });
    // Sent first, ahead of anything else, on the first connection AND on every
    // reconnect, through the worker or on a stream of the tab's own alike (src/
    // server.mjs's handleEvents, PROTOCOL.md "SSE events"): exactly the moments this
    // client may have missed something. Reporting immediately on receipt covers both
    // the initial load (a tab opened straight into the background never fires
    // visibilitychange/focus on its own) and every reconnect (a fresh watcherId
    // needs its own first report, since the daemon holds no history for it). Its
    // version is the board's as the Watcher joined, and a tab whose own copy hashes
    // the same missed nothing: a load or a Back/Forward restore reads the board once,
    // not twice. One with no version, from a daemon before it, catches up, and so does
    // a tab a push threw partway on (drawnBoard), whose copy matches what it never drew.
    // A board linked to a work still reads its track bar alone on a connect that skips the
    // catch-up: the daemon replays no 'missions' event the tab missed while it was away.
    es.addEventListener('watcher', function (ev) {
      var joined = null;
      try { joined = JSON.parse(ev.data); } catch (e) { /* malformed: catch up; the next reconnect reports */ }
      if (joined) { attendedWatcherId = joined.id; reportAttended(); }
      if (!drawnBoard && joined && typeof joined.version === 'string' && joined.version === boardVersion(JSON.stringify(board))) {
        fillHeldStages();
        if (board.mission) refreshRoundTrack();
      } else resync();
    });
    // A daemon-wide event a board tab hears (src/stream-worker.mjs's BOARD_TAB_DAEMON_EVENTS):
    // a work changed, so the bar is read again when it may be this board's.
    es.addEventListener('missions', function (ev) {
      var data = null;
      try { data = JSON.parse(ev.data); } catch (e) { /* unreadable: no key, so a board linked to a work reads its bar again and an unlinked one does not */ }
      if (touchesRoundTrack(data)) refreshRoundTrack();
    });
    // A push that cannot be read or throws partway never breaks the page: the board as
    // drawn before it is kept for the next catch-up (drawnBoard), and a 'submitted' push
    // left unapplied is applied again by it.
    function takePush(apply, ev) {
      var before = board;
      var data = null;
      try {
        data = JSON.parse(ev.data);
        apply(data);
      } catch (e) {
        if (!drawnBoard) drawnBoard = before;
        if (apply === applySubmittedPush && data) delete submittedApplied[data.round];
      }
    }
    es.addEventListener('round', function (ev) { takePush(applyRoundPush, ev); });
    es.addEventListener('submitted', function (ev) { takePush(applySubmittedPush, ev); });
    // AC 12: "when a wait dies while the page is open, the page is told over
    // SSE". src/server.mjs's handleWait broadcasts this the instant its own
    // /wait call times out, which is genuinely earlier than the periodic tick
    // above would otherwise catch it. The repaint is unconditional and needs no
    // payload -- for a wait that simply ran out, every fact it states
    // (board.rounds' own status/awaited/awaitDeadline, and this reader's own
    // clock) is already known locally -- so a malformed or absent 'data' still
    // repaints.
    //
    // The re-read beside it is for the OTHER sender of this same event:
    // handleAbandon broadcasts it for every round it closes (ADR 69, a
    // conversation declaring a boundary), and that is a fact no local repaint can
    // reach. Nothing in the payload distinguishes the two, and this tab's own copy
    // of the board still says 'open' either way, so the board is re-read rather
    // than guessed at -- one path for both, since a re-read on a wait that merely
    // lapsed diffs to nothing and applyResync returns without touching the DOM.
    es.addEventListener('awaitExpired', function () { refreshAwaitDisplay(); resync(); });
    // ADR 145: a report from any tab of this board moved a round's deadline. A
    // hand-over's reopen (ADR 151) comes marked 'reopened': the round's status
    // moved too, which only a re-read of the board carries.
    es.addEventListener('deadline', function (ev) {
      try {
        var moved = JSON.parse(ev.data);
        applyDeadline(moved.round, moved.awaitDeadline);
        if (moved.reopened) resync();
      } catch (e) { /* malformed; the next resync carries the deadline */ }
    });
  }
})();
