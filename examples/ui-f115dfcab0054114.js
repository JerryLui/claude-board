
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
  // The names of a composer's kept pictures that have not come back, keyed alike: a load could
  // not read them, or the box was opened on a queued comment still waiting for its own.
  var waitingImages = {};
  // blockId -> the open comment box on it that holds something not added yet (keepCommentForm).
  var formDrafts = {};

  // Comment mode: off by default, so every ordinary
  // widget handler below runs exactly as it always has. Declared here, at the very
  // top alongside the other page-lifetime state, because it is read from inside
  // wireRoot, which draws the state on every Comment button it wires, as well as from
  // the generic anchor hover/click listeners further down -- both need one shared,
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
      if (b.today) flattenBlocks([b.today], out);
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
      if (k === 'context' || k === 'left' || k === 'right' || k === 'options' || k === 'today' || k === 'shots') return;
      copy[k] = block[k];
    });
    if (block.shots) {
      copy.shots = block.shots.map(function (s) {
        return { title: s.title, summary: s.summary, afterId: s.after ? s.after.id : null, beforeId: s.before ? s.before.id : null };
      });
    }
    if (block.today) copy.todayId = block.today.id;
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
  var partNames = function partNames(part, headings) {
  var KIND = { button: 'button', svg: 'image', canvas: 'image', picture: 'image', video: 'video', iframe: 'frame', table: 'table', tr: 'row', li: 'row', td: 'cell', th: 'cell', ul: 'list', ol: 'list', hr: 'line' };
  function counted(i) { return Number.isInteger(i) && i >= -1 && i < headings.length; }
  var holds = counted(part.holds) && counted(part.heading) && part.holds !== -1;
  var at = holds ? part.holds : counted(part.holds) && counted(part.heading) ? part.heading : -1;
  var time = typeof part.time === 'number' ? videoTimeSuffix(part.time) : '';
  var tag = String(part.tag || '').toLowerCase();
  var role = composeHint('', tag, false, '', ''), what = role;
  if (role === tag) what = Object.prototype.hasOwnProperty.call(KIND, tag) ? KIND[tag] : 'area';
  if (at === -1) {
    var opens = part.text || role;
    return { stored: part.hint + time, shown: (part.hint.indexOf(opens) === 0 ? (part.words || what) + part.hint.slice(opens.length) : part.hint) + time };
  }
  var section = partWords(headings[at]);
  return {
    stored: part.hint + (part.wholeGraph ? ':' : '') + ' in ' + headings[at] + time,
    shown: (holds ? section : (part.words || what) + ' in ' + section) + time,
  };
};
  var partWords = function partWords(root, read, most) {
  var MOST = most || 48, WORD = /[\p{L}\p{N}\p{Sc}%‰]/u;
  var out = '', all = '', run = '', apart = false;
  function endRun() {
    var text = run, said = text.split(/\s+/).filter(Boolean);
    run = '';
    if (!text) return;
    if (all.length <= MOST) all += (all && said.length ? ' ' : '') + said.join(' ');
    if (!said.some(function (w) { return WORD.test(w); })) { apart = true; return; }
    var glued = !!out && !apart && /^[,.;:!?)\]%…]/.test(text);
    while (!glued && !WORD.test(said[0])) said.shift();
    apart = /\s$/.test(text);
    while (!WORD.test(said[said.length - 1])) { said.pop(); apart = true; }
    out += (out && !glued ? ' ' : '') + said.join(' ');
  }
  var open = [root];
  while (open.length && out.length <= MOST) {
    var node = open.pop();
    if (node === null) { endRun(); continue; }
    var got = typeof node === 'string' ? node : read(node);
    if (got === null) continue;
    if (typeof got === 'string') { run += got.slice(0, 4096); continue; }
    endRun();
    open.push(null);
    for (var i = got.length - 1; i >= 0; i--) open.push(got[i]);
  }
  endRun();
  var words = out || all;
  if (words.length <= MOST) return words;
  var at = words.lastIndexOf(' ', MOST - 1);
  words = at > MOST / 2 ? words.slice(0, at) : words.slice(0, MOST - 1).replace(/[\uD800-\uDBFF]$/, '');
  return words.replace(/[\s,;:.–—-]+$/, '') + '…';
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

  // Two pure round facts from src/badge.mjs, spliced the same way: the page
  // names a round with the SAME function src/render.mjs printed that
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
  var pageName = function pageName(board, round) {
  return (round && round.title) || board.title || '';
};
  var isPageRound = function isPageRound(blocks, round) {
  return !(round && round.page) && blocks.length === 1 && blocks[0].kind === 'html' && !blocks[0].error;
};
  // ADR 98: whether the round on screen has anything the comment-mode toggle
  // could ever anchor to -- spliced the same way, so refreshPages' own
  // round-uncommentable toggle (below, this file) and src/render.mjs's
  // first-paint decision can never disagree about which rounds qualify.
  var roundHasCommentable = function roundHasCommentable(blocks) {
  function visit(b) {
    if (!b) return false;
    if (b.kind === 'html' || b.kind === 'mermaid') return true;
    if (b.kind === 'question') {
      return (b.context || []).some(visit) || (b.options || []).some(o => visit(o.block)) || visit(b.today);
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
  var roundWantsAnswer = function roundWantsAnswer(round, questions) {
  if (round.status !== 'open') return false;
  if (round.awaitDeadline) return true;
  return questions.some(q => q.round === round.n);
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

  /** Whether what this tab holds under `key` can still be sent: not of a round sent, nor of a
   * question that reads differently now. */
  function sendable(key) {
    var home = blockAt(held[key].block);
    return !!home && roundOpen(home.round) && (!held[key].of || held[key].of === printOf(home.block));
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

  /** Drops the oldest rounds of other boards past the limits; whether any went. */
  function trim() {
    var chars = 0, bytes = 0, went = false;
    var rounds = roundsOldestFirst();
    rounds.forEach(function (r) { chars += r.chars; bytes += r.bytes; });
    rounds.forEach(function (r) {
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

    /** Whether this tab holds a pick, a note, a defer, an open comment box or a picture of round
     * `n` that can still be sent, kept by the browser or not. */
    holdsOf: function (n) {
      return Object.keys(held).some(function (key) { return roundOf(key) === n && sendable(key); });
    },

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
        return sendable(key) && !stands(key, held[key].images);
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
  };
};
  var drafts = openDrafts(function () { return board; }, {
    version: boardVersion, carry: carryPendingToStripShots, landed: function () { readRecast(); },
    chars: 2000000, imageBytes: 209715200,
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
   * the Pull-out on a stage or diagram (ADR.md entry 120), a comment's number, the fold's Show
   * more, a stage's Show full height bar (ADR.md entry 119) and the way between a
   * round's questions and their pictures. Read by both
   * the readonly pass below and the sent-round pass (markRoundHistory), so a
   * new read-only affordance is one edit, not two that drift apart silently. */
  function staysLive(el) {
    return !!(el.classList && (el.classList.contains('pull-out') || el.classList.contains('fold-toggle')))
      || isCommentReader(el) || isStageFoldToggle(el) || isCornerControl(el) || isStripControl(el) || isCopyControl(el) || isAskControl(el) || el.id === 'show-open';
  }
  // A comment's number and the Close of what it shows: a sent comment is still read.
  function isCommentReader(el) {
    return !!(el.classList && (el.classList.contains('anchor-pin') || el.classList.contains('comment-close')));
  }
  function isAskControl(el) {
    return !!(el.closest && el.closest('.ask-steps, .ask-tabs, .ask-foot'));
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
  // As for the Pull-out: full size works in a standalone archive (pure JS, no network),
  // and its comment gesture is gated by the same 'readonly || !commentMode' guard every
  // other anchor-minting handler carries. Skipped by class here rather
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

  /** Opens blockId's comment box (src/comment-box.mjs) on an anchor, and answers whether it
   * did: a box that holds something stays on what it is about, whatever is pressed. The one
   * way in, for a press in a mock, on a diagram's node or on a Comment button.
   *
   * 'at' is the anchor the comment is stored with, 'editing' the queued comment the box changes:
   * Add then replaces that entry. 'opts' is the box's own (commentBox.open): 'focus' false leaves
   * the focus where it is. */
  function openCommentForm(blockId, at, editing, opts) {
    var form = document.querySelector('form#comment-form-' + blockId);
    var input = form && form.querySelector('input[type=text]');
    if (!input) return false;
    if (form.classList.contains('open') && holdsComment(form)) {
      if (!editing || form.getAttribute('data-editing-id') !== String(editing.id)) return false;
      input.focus({ preventScroll: true });
      return true;
    }
    var key = 'comment:' + blockId;
    clearImageRefusal(key);
    input.value = editing ? editing.text : '';
    if (editing) {
      if (editing.waiting) waitingImages[key] = editing.waiting.slice();
      else delete waitingImages[key];
    }
    setEditing(form, editing && editing.id);
    commentBox.open(form, at, opts || {});
    if (editing) setDraftImages(key, (editing.images || []).slice());
    else keepCommentForm(form);
    return true;
  }

  /** Opens a new comment on the whole of block 'blockId'. */
  function openOnWhole(blockId) { return openCommentForm(blockId, { kind: 'block' }, null); }

  /** Closes the box of block 'blockId' while it holds nothing. */
  function closeEmptyBox(blockId) {
    var form = document.querySelector('form#comment-form-' + blockId);
    if (form && form.classList.contains('open') && !holdsComment(form)) commentBox.shut(form);
  }

  /** Opens comment 'c' (commentsWithPending) beside its part: a queued one in its box to be
   * changed, any other to be read. Changes nothing while the box there holds something else, and
   * answers whether it opened. */
  function openComment(c) {
    var form = document.querySelector('form#comment-form-' + c.blockId);
    var field = form && form.querySelector('input[type=text]');
    var entry = c.pending && field && !field.disabled ? pendingComments.find(function (p) { return p.id === c.id; }) : null;
    if (field && form.classList.contains('open') && holdsComment(form) && !(entry && form.getAttribute('data-editing-id') === String(entry.id))) {
      field.focus({ preventScroll: true });
      return false;
    }
    if (!entry) return showComment(c);
    return openCommentForm(entry.blockId, entry.anchor, entry);
  }

  /** Shows comment 'c' beside its part to be read: its words, its pictures and a Close. Made as
   * it opens, so a round locked before has none that is dead. */
  function showComment(c) {
    var section = drawnBlock(c.blockId);
    if (!section) return false;
    var a = c.anchor || { kind: 'block' };
    var box = document.createElement('div');
    box.className = 'comment-said open';
    box.setAttribute('data-block-id', c.blockId);
    box.setAttribute('role', 'dialog');
    box.setAttribute('aria-label', commentName(c) + (c.text ? ': ' + c.text : ''));
    function add(to, tag, cls, text) {
      var el = document.createElement(tag);
      el.className = cls;
      if (text) el.textContent = text;
      to.appendChild(el);
      return el;
    }
    add(box, 'p', 'comment-on', commentName(c) + (c.pending ? ' (not sent)' : ''));
    if (c.text) add(box, 'p', 'comment-text', c.text);
    if ((c.images || []).length) {
      var row = add(box, 'div', 'sent-images');
      c.images.forEach(function (img, i) {
        var el = add(row, 'img', '');
        el.setAttribute('src', img.data || board.id + '/' + img);
        el.setAttribute('alt', 'Pasted image ' + (i + 1));
      });
    }
    var close = add(add(box, 'div', 'comment-acts'), 'button', 'comment-close', 'Close');
    close.setAttribute('type', 'button');
    close.addEventListener('click', function () { commentBox.shut(box); });
    section.appendChild(box);
    commentBox.open(box, c.resolved ? a : { kind: 'lost' }, { said: true });
    return true;
  }

  /** What a comment on the whole of the block 'el' is on. */
  function wholeName(el) {
    return el && el.classList.contains('mermaid-block') ? 'The whole diagram' : 'The whole mock';
  }

  /** What a comment that still has its place is on, as the box, the list and its number say it. */
  function commentOn(c) {
    var a = c.anchor || {};
    if (a.kind === 'dom') return c.part || a.part || a.hint || a.ref || '';
    if (a.kind === 'mermaid') return a.hint || a.ref || '';
    return wholeName(drawnBlock(c.blockId));
  }

  function commentName(c) {
    return 'Comment ' + c.n + (c.resolved ? ' on ' + commentOn(c) : ', lost: ' + (c.lost || (c.anchor && c.anchor.ref) || ''));
  }

  /** Whether 'form' holds text or a picture, one still loading or not brought back included. */
  function holdsComment(form) {
    var key = 'comment:' + form.getAttribute('data-block-id');
    var input = form.querySelector('input[type=text]');
    return !!(input && String(input.value || '').trim()) || !!draftImages[key] || !!readingImages[key] || !!comingImages[key] || !!waitingImages[key];
  }

  /** Empties 'form', a picture still loading for it and an Add held for that included. */
  function dropComment(form) {
    var key = 'comment:' + form.getAttribute('data-block-id');
    form.querySelector('input[type=text]').value = '';
    droppedImages[key] = (droppedImages[key] || 0) + 1;
    delete afterReads[key];
    delete waitingImages[key];
    setDraftImages(key, []);
    clearImageRefusal(key);
  }

  /** The anchor a comment on 'o' is stored with, 'o' a part a stage named (readStagePart) or a
   * comment box as this version or an earlier one kept it. Its drawn name and the mock it was
   * picked in stay with it until it is sent (wireComments). */
  function anchorOf(o) {
    var kind = o.kind || (o.whole ? 'block' : 'dom');
    if (kind === 'mermaid') return { kind: kind, ref: o.ref, domRef: o.domRef || '', hint: o.hint || '' };
    if (kind !== 'dom') return { kind: 'block' };
    var at = { kind: kind, ref: o.ref, hint: o.hint || '' };
    if (typeof o.time === 'number') at.time = o.time;
    if (o.part && o.part !== o.hint) at.part = o.part;
    if (o.sha) at.sha = o.sha;
    return at;
  }

  /** Has 'form' change queued comment 'id', or write a new one where that is null. */
  function setEditing(form, id) {
    if (id) form.setAttribute('data-editing-id', String(id));
    else form.removeAttribute('data-editing-id');
    form.querySelector('button[type=submit]').textContent = id ? 'Save' : 'Add';
    if (id) form.querySelector('.comment-remove').removeAttribute('hidden');
    else form.querySelector('.comment-remove').setAttribute('hidden', '');
  }

  /** Says on 'form' the anchor 'at' it is about. 'steps' is whether Bigger part has somewhere to go. */
  function aimCommentForm(form, at, steps) {
    form.setAttribute('data-anchor-kind', at.kind);
    form.setAttribute('data-anchor-ref', at.ref || '');
    form.setAttribute('data-anchor-label', at.hint || '');
    form.setAttribute('data-anchor-domref', at.domRef || '');
    if (typeof at.time === 'number') form.setAttribute('data-anchor-time', String(at.time));
    else form.removeAttribute('data-anchor-time');
    var what = at.kind === 'block' ? wholeName(form.parentElement.closest('[data-block-id]')) : at.part || at.hint || at.ref;
    form.querySelector('.comment-on').textContent = form.hasAttribute('data-editing-id') ? 'Changing your comment on: ' + what : what;
    form.querySelector('.comment-bigger').disabled = !steps;
  }

  /** Queues what 'form' holds as a comment on 'anchor', what it was about when Add was pressed:
   * held for a picture still being read, it may find another form in its place, the one an
   * update drew with the same words. */
  function addComment(form, anchor) {
    var blockId = form.getAttribute('data-block-id'), key = 'comment:' + blockId;
    var input = form.querySelector('input[type=text]');
    var text = (input.value || '').trim();
    if (afterImageReads(key, function () {
      var now = document.querySelector('form#comment-form-' + blockId);
      addComment(now && now.classList.contains('open') && now.querySelector('input[type=text]').value === input.value ? now : form, anchor);
    })) return;
    // An image says something on its own: a comment needs words or an image.
    if (!text && !draftImages[key]) return;
    var waiting = waitingImages[key];
    delete waitingImages[key];
    // By the entry's own id, never by its anchor, which two comments may share.
    var editingId = form.getAttribute('data-editing-id');
    var editing = editingId ? pendingComments.find(function (c) { return String(c.id) === editingId; }) : null;
    var images = takeDraftImages(key);
    if (editing) {
      // A new entry, so a Send in flight with the old words does not take the new ones off the queue.
      // A picture that has not come back was never shown in the box, so nobody took it off.
      pendingComments = pendingComments.map(function (c) {
        return c === editing ? Object.assign({}, c, { anchor: anchor, text: text, images: images, waiting: waiting || c.waiting, elsewhere: undefined }) : c;
      });
    } else {
      pendingComments.push({ id: nextPendingId++, blockId: blockId, anchor: anchor, text: text, images: images, waiting: waiting });
    }
    reportActivity(form);
    refreshPins(document);
    // The one list that scrolls, the Tray's, follows its newest entry.
    var queuedList = document.querySelector('div#comment-list-' + blockId);
    var queuedWrap = queuedList && queuedList.closest && queuedList.closest('.comment-list-wrap');
    if (queuedWrap) queuedWrap.scrollTop = queuedWrap.scrollHeight;
    input.value = '';
    commentBox.shut(form);
  }

  /** Keeps 'form' while it is open and holds text or a picture Add has not queued, and
   * drops it once it does not. */
  function keepCommentForm(form) {
    var id = form.getAttribute('data-block-id');
    var input = form.querySelector('input[type=text]');
    var text = input ? String(input.value || '') : '';
    if (form.classList.contains('open') && (text.trim() || draftImages['comment:' + id])) {
      var about = commentBox.about(form) || { at: { kind: 'block' } };
      formDrafts[id] = Object.assign({}, about.at, { first: about.first, editing: Number(form.getAttribute('data-editing-id')) || null, text: text });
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
  //
  // Every node of a graph in a stage shares the graph's ref, so there the words
  // of the node count too, and an anchor asked about carries its hint. 'part' is the name it is
  // drawn under: a mock's script may since have drawn another part where a sent one stood.
  function isSentAnchor(blockId, anchor, part) {
    var at = graphOf(blockId, anchor);
    return !!findPendingCommentForAnchor(liveSentComments().filter(function (c) {
      if (part && c.part && c.part !== part) return false;
      var other = at && c.blockId === blockId && graphOf(blockId, c.anchor);
      return !at || (!!other && other.text === at.text);
    }), blockId, anchor);
  }

  /** What stage comment 'anchor' is on in a graph the board stored: '{ text, whole }', the words
   * of a node, '' for the whole graph, and the anchor of the whole. Null for any other part. */
  function graphOf(blockId, anchor) {
    var marks = anchor && anchor.kind === 'dom' ? stageMarksOf(blockId) : null;
    var graph = marks && marks.graphs.filter(function (g) { return g.ref === anchor.ref; })[0];
    if (!graph) return null;
    var hint = anchor.hint || '', name = (graph.lead || '') + graph.name;
    var said = hint.indexOf(name) === 0 ? hint.slice(name.length) : hint.indexOf(graph.name) === 0 ? hint.slice(graph.name.length) : '';
    var headings = stageHeadingsOf(blockId), heading = -1, place = '';
    headings.forEach(function (h, i) {
      var end = ' in ' + h;
      if (end.length > place.length && said.slice(-end.length) === end) { place = end; heading = i; }
    });
    var whole = partNames({ hint: graph.name, text: graph.name, words: partWords(graph.name), heading: heading, holds: -1, wholeGraph: true }, headings);
    return {
      text: said.slice(0, said.length - place.length).replace(/^: ?/, ''),
      whole: { kind: 'dom', ref: graph.ref, hint: (graph.lead || '') + whole.stored, part: whole.shown },
    };
  }

  /** What the comment box keeps of an 'anchor' on a node of such a graph, null for any other. */
  function onNode(blockId, anchor) {
    var at = graphOf(blockId, anchor);
    return at && at.text ? { node: at.text, graph: at.whole } : null;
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
      .filter(function (c) { return c.blockId === blockId && c.anchor && c.anchor.kind === 'dom' && c.anchor.time == null && !graphOf(blockId, c.anchor); })
      .map(function (c) { return c.anchor.ref; });
  }

  // What of blockId's graphs carries a SENT comment, as the '{ ref, text }' pairs the 'mode'
  // message carries as 'sentNodes': one on a node leaves the other nodes and the whole open.
  function sentNodesForBlock(blockId) {
    return liveSentComments()
      .map(function (c) { return { ref: c.anchor && c.anchor.ref, at: c.blockId === blockId ? graphOf(blockId, c.anchor) : null }; })
      .filter(function (s) { return !!s.at; })
      .map(function (s) { return { ref: s.ref, text: s.at.text }; });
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

  /** The comments on blockId that stand on a node of the page's own diagram. */
  function nodePinCommentsFor(blockId) {
    return commentsWithPending().filter(function (c) {
      return c.blockId === blockId && c.anchor && c.anchor.kind === 'mermaid';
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

  var standPins = function standPins(pins, room, taken) {
  var TALL = 20, GAP = 4, EDGE = 2, CORNER = 10, LINE = 11;
  var stood = taken.map(function (b) {
    return { left: (b.left + b.right) / 2, top: (b.top + b.bottom) / 2, width: b.right - b.left, height: b.bottom - b.top };
  });
  /** Where the row of numbers on the part of `p` puts this one, and the way to step aside from
   * there: away from the part. */
  function beside(p) {
    var mates = pins.filter(function (o) { return o.left === p.left && o.top === p.top && o.tall === p.tall; });
    var wide = mates.reduce(function (sum, o) { return sum + o.width + GAP; }, -GAP), start = p.left - wide, way = -1;
    if (room && start < EDGE) {
      var after = p.words && p.words.right + 2 * GAP;
      start = EDGE;
      if (p.words && p.words.left - wide < EDGE && after + wide <= room.width - EDGE) { start = after; way = 1; }
    }
    mates.slice(0, mates.indexOf(p)).forEach(function (o) { start += o.width + GAP; });
    return { left: start + p.width / 2, way: way };
  }
  return pins.map(function (p) {
    var half = p.width / 2, tall = TALL / 2;
    var placed = p.left !== null, line = placed && typeof p.tall === 'number';
    var level = line ? p.top + Math.min(p.tall / 2, LINE) : p.top, slack = line ? 0 : tall;
    if (room && placed && (p.left < -half || p.left > room.width + half || level < -slack || level > room.height + slack)) return null;
    var minX = room ? half + EDGE : -Infinity, maxX = room ? Math.max(minX, room.width - half - EDGE) : Infinity;
    var minY = room ? tall + EDGE : -Infinity, maxY = room ? Math.max(minY, room.height - tall - EDGE) : Infinity;
    var row = line ? beside(p) : null, x0 = line ? row.left : placed ? p.left - half + 1 : CORNER, y0 = line ? level : placed ? p.top - tall + 1 : CORNER + (p.top || 0);
    var from = { left: Math.max(minX, Math.min(x0, maxX)), top: Math.max(minY, Math.min(y0, maxY)) };
    function apart(s) { return (p.width + s.width) / 2 + GAP; }
    function inWay(x, y) {
      return stood.filter(function (s) {
        return Math.abs(x - s.left) < apart(s) - 0.01 && Math.abs(y - s.top) < (TALL + s.height) / 2 + GAP - 0.01;
      })[0];
    }
    function inRow(y) {
      var way0 = line ? row.way : 1, tries = [[from.left, way0], [from.left, -way0]];
      if (way0 === -1 && p.words) tries.splice(1, 0, [p.words.right + 2 * GAP + half, 1]);
      for (var turn = 0; turn < tries.length; turn++) {
        for (var x = tries[turn][0], way = tries[turn][1]; x >= minX && x <= maxX;) {
          var s = inWay(x, y), next = s && s.left + way * apart(s);
          // So far out that a step is lost in the rounding there is no clear spot to find.
          if (!s || next === x) return { left: x, top: y };
          x = next;
        }
      }
      return null;
    }
    var spot = null;
    for (var step = 0, low = true, high = true; !spot && (low || high); step += TALL + GAP) {
      low = from.top + step <= maxY;
      high = step > 0 && from.top - step >= minY;
      spot = (low && inRow(from.top + step)) || (high && inRow(from.top - step)) || null;
    }
    spot = spot || from;
    stood.push({ left: spot.left, top: spot.top, width: p.width, height: TALL });
    return spot;
  });
};

  /** Draws 'placed' as the numbers of 'layer', one '{ c, at }' each: 'at' is '{ left, top, tall, words }' in
   * the layer, where its part starts, how tall it is and where the words of its first line stand
   * ('{ left, right }'), 'tall' left out for a diagram's node, null for one with no place, which stands in the corner. Whether
   * a comment still has its place is the server's verdict (resolveComment), so a number and the
   * list cannot disagree. A queued one ('pending') is drawn hollow. A number already there is
   * kept, so a press on it and the focus outlive a scroll of the mock. */
  function drawPins(layer, placed, scale) {
    placed.forEach(function (p, i) {
      var c = p.c, key = pinKey(c), pin = layer.children[i];
      while (pin && pin.getAttribute('data-pin') !== key) { pin.replaceWith(); pin = layer.children[i]; }
      if (!pin) {
        pin = document.createElement('button');
        pin.setAttribute('type', 'button');
        pin.setAttribute('data-pin', key);
        layer.appendChild(pin);
      }
      pin.className = 'anchor-pin' + (c.resolved ? '' : ' pin-lost') + (c.pending ? ' pin-pending' : '');
      if (pin.textContent !== String(c.n)) pin.textContent = String(c.n);
      pin.title = (c.pending ? 'unsent · ' : '') + (c.resolved ? commentOn(c) : 'lost: ' + (c.lost || c.anchor.ref || ''));
      pin.setAttribute('aria-label', commentName(c));
      pin.__cbAt = p.at;
    });
    while (layer.children.length > placed.length) layer.children[placed.length].replaceWith();
    placePins(layer, scale);
  }

  function pinKey(c) { return c.pending ? 'queued-' + c.id : 'sent-' + c.n; }

  /** Stands the numbers of 'layer' where standPins says, one whose part is out of view off the
   * page. 'scale' is how much the layer itself is drawn larger, the lens's zoom. What takes a
   * finger's press reaches PRESS past a number (src/styles.mjs), and at the edge of the layer,
   * which cuts it off, that much further in instead. */
  var PRESS = 13;
  function placePins(layer, scale) {
    var s = scale || 1, pins = qsa('.anchor-pin', layer);
    var room = layer.clientWidth && layer.clientHeight ? { width: layer.clientWidth * s, height: layer.clientHeight * s } : null;
    var corner = room && layer.parentElement.querySelector('.pull-out');
    var over = corner ? corner.getBoundingClientRect() : null, from = over && over.width ? layer.getBoundingClientRect() : null;
    // The header floats over a page that is one mock.
    var head = document.body.classList.contains('page-board') && layer.closest('.round-current') ? lastTopBand : 0;
    var widths = pins.map(function (pin) { return Math.max(20, 12 + 7 * pin.textContent.length); });
    standPins(pins.map(function (pin, i) {
      var at = pin.__cbAt;
      return { left: at ? at.left * s : null, top: at ? at.top * s : head, tall: at && typeof at.tall === 'number' ? at.tall * s : null, words: (at && at.words) || null, width: widths[i] };
    }), room, from ? [{ left: over.left - from.left, top: over.top - from.top, right: over.right - from.left, bottom: over.bottom - from.top }] : [])
      .forEach(function (spot, i) {
        if (!spot) { pins[i].setAttribute('hidden', ''); return; }
        pins[i].removeAttribute('hidden');
        pins[i].style.left = spot.left / s + 'px';
        pins[i].style.top = spot.top / s + 'px';
        if (!room) return;
        var wide = widths[i] / 2 + PRESS, tall = 10 + PRESS;
        pins[i].style.setProperty('--press-x', Math.max(0, wide - spot.left) - Math.max(0, spot.left + wide - room.width) + 'px');
        pins[i].style.setProperty('--press-y', Math.max(0, tall - spot.top) - Math.max(0, spot.top + tall - room.height) + 'px');
      });
  }

  // The page draws a number itself, so a press on it is the reader's own, which nothing a stage
  // says is: it may open a queued comment to be changed.
  document.addEventListener('click', function (ev) {
    var pin = ev.target && ev.target.closest ? ev.target.closest('.anchor-pin') : null;
    if (!pin) return;
    var key = pinPressed(pin, ev).getAttribute('data-pin');
    var c = commentsWithPending().filter(function (o) { return pinKey(o) === key; })[0];
    if (c) openComment(c);
  });

  /** The number a press on 'pin' is for: on a phone each takes a press well past its edge
   * (src/styles.mjs), over a neighbour's too, so the nearest one has it. */
  function pinPressed(pin, ev) {
    if (!ev.detail) return pin;
    function far(el) {
      var r = el.getBoundingClientRect();
      return Math.hypot(ev.clientX - r.left - r.width / 2, ev.clientY - r.top - r.height / 2);
    }
    return qsa('.anchor-pin', pin.parentElement).reduce(function (best, el) {
      return !el.hasAttribute('hidden') && far(el) < far(best) ? el : best;
    }, pin);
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
      return { id: c.id, blockId: c.blockId, anchor: c.anchor, text: c.text, images: c.images, resolved: true, n: base + i, pending: true };
    }));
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
    label.className = 'comment-anchor' + (lost || blockTaken(entry) ? ' comment-lost' : '');
    label.textContent = '#' + n + ' · ' + (lost
      ? 'lost: screen ' + lost.title + (lost.side === 'before' ? ' (before)' : '')
      : blockTaken(entry) ? 'lost: an update took away what it was on' : commentOn(entry)
        + (entry.elsewhere ? ' · reworded in another tab' : ''));
    item.appendChild(label);
    var lostPicture = entry.waiting && !(entry.images || []).length;
    item.appendChild(document.createTextNode(entry.text || (lostPicture ? 'a picture that could not be brought back' : '')));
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
      var list = entry.lostScreen || blockTaken(entry) ? lostList(entry.lostScreen ? entry.lostScreen.strip : entry.under)
        : document.querySelector('div#comment-list-' + entry.blockId);
      if (list) list.appendChild(renderPendingCommentItem(entry, base + i));
    });
    markCommentPlaces(document);
    refreshStrips();
    drafts.keepComments(pendingComments);
  }

  /** An update took away the block queued comment 'c' was on: an amended question gives each
   * of its pictures a new id. No Send takes it, as the daemon would drop it. */
  function blockTaken(c) { return !c.lostScreen && !drafts.holds(c.blockId); }

  /** The list at the foot of top-level block 'id' holding its comments an update left nowhere
   * else to sit: those on a screen that left a strip (carryPendingToStripShots), or on a block
   * that is gone. */
  function lostList(id) {
    var block = findBlockEl(document, id);
    if (!block) return null;
    var list = block.querySelector('.strip-lost');
    if (list) return list;
    list = document.createElement('div');
    list.className = 'comment-list strip-lost';
    var foot = block.querySelector('.ask-foot');
    if (foot) foot.parentElement.insertBefore(list, foot);
    else block.appendChild(list);
    return list;
  }

  // --- an entry of a comment list opens its comment ---

  /** Makes the name on each listed comment a button that opens it. One whose place is lost opens
   * nothing. */
  function markCommentPlaces(root) {
    qsa('.comment-item', root).forEach(function (item) {
      var label = item.querySelector('.comment-anchor');
      if (!label || label.classList.contains('comment-lost')) return;
      label.setAttribute('role', 'button');
      label.setAttribute('tabindex', '0');
      label.setAttribute('title', 'Open this comment');
    });
  }
  function goToComment(ev) {
    var on = ev.target && ev.target.closest ? ev.target : null;
    var byKey = ev.type === 'keydown';
    if (!on || (byKey && ((ev.key !== 'Enter' && ev.key !== ' ') || !on.closest('.comment-anchor')))) return;
    var item = on.closest('.comment-item');
    var label = item && item.querySelector('.comment-anchor');
    if (!label || label.getAttribute('role') !== 'button' || on.closest('.comment-delete')) return;
    if (ev.metaKey || ev.ctrlKey || ev.altKey) return;
    // Its words can still be marked and copied.
    if (!byKey && window.getSelection && String(window.getSelection() || '')) return;
    ev.preventDefault();
    var id = item.getAttribute('data-pending-id'), n = item.getAttribute('data-comment-n');
    var c = commentsWithPending().filter(function (o) { return o.pending ? String(o.id) === id : String(o.n) === n; })[0];
    if (!c) return;
    // The box first: taking the focus may scroll the page to it, and the part has the last word.
    bringUp(c.blockId);
    if (openComment(c)) reachPart(c);
  }

  /** Puts block 'id' on screen where one of several shows at a time: its question and picture,
   * its strip's screen, and every closed row it sits in. */
  function bringUp(id) {
    var el = drawnBlock(id), shot = el && el.closest('.strip-shot');
    if (!el) return;
    askPage.reveal(el);
    for (var up = el.closest('details'); up; up = up.parentElement.closest('details')) up.open = true;
    if (!shot) return;
    var strip = shot.closest('.strip-block'), at = qsa('.strip-shot', strip).indexOf(shot);
    if (stripView(strip).at !== at) showStripShot(strip, at);
  }

  /** Scrolls to what comment 'c' is on: in its mock, in its strip or question, and on the page. */
  function reachPart(c) {
    var a = c.anchor || {}, section = drawnBlock(c.blockId);
    var inStage = a.kind === 'dom' && !!section.querySelector('.html-stage');
    pictures.reach(c.blockId, inStage ? a.ref : null, inStage || a.kind === 'block' ? null : function () { return partOnPage(section, a); });
  }

  /** The element of the page a comment on its own drawing is about, or null. */
  function partOnPage(section, at) {
    if (at.kind !== 'mermaid') return resolveSteps(section, pathToSteps(at.ref));
    var svg = section.querySelector('pre.mermaid svg');
    var node = mermaidHostFor(at, svg, section);
    return node && lens && lens.open && lens.section === section ? mirrorMermaidNode(svg, lens.clone, node) : node;
  }

  document.addEventListener('click', goToComment);
  document.addEventListener('keydown', goToComment);

  /** The numbers of the 'dom' comments on a block the page draws itself: a diagram, or a mock that
   * failed to draw. */
  function renderDomPins(blockId, stageRoot, layer) {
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
    drawPins(layer, domPinCommentsFor(blockId).map(function (c) {
      var steps = rebased ? [] : pathToSteps(c.anchor.ref);
      var el = steps.length && stageRoot ? resolveSteps(stageRoot, steps) : null;
      var position = null;
      if (el && el.getBoundingClientRect && stageRoot.getBoundingClientRect) {
        var originBox = stageRoot.getBoundingClientRect();
        var elBox = el.getBoundingClientRect();
        position = { left: elBox.left - originBox.left, top: elBox.top - originBox.top, tall: elBox.height };
      }
      return { c: c, at: position };
    }));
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
  // the header while a deliberate read completes it.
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
    var n = pageRoundOf(section);
    return n === null || roundIsCurrentlyAwaited(roundEntry(n), Date.now());
  }
  /** The number of the round 'section' is the one mock of, or null. */
  function pageRoundOf(section) {
    var roundSection = section && section.closest('.round');
    var n = roundSection ? parseInt(roundSection.getAttribute('data-round'), 10) : NaN;
    return isFinite(n) && isPageRound(blocksOfRound(n), roundEntry(n)) ? n : null;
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
      tellStageMode(frame, section, section && section.getAttribute('data-block-id'), false);
    });
  }
  /** Tells 'frame' the three, with 'again' also where it was told the same last: a stage answers
   * every telling with where its parts are, and refreshAwaitDisplay comes by every 20 seconds. */
  function tellStageMode(frame, section, blockId, again) {
    var mode = {
      type: 'mode',
      commentMode: commentMode && pageRoundCommentsAllowed(section),
      // A page that is one mock opens with the mode on, so there the mock keeps its presses.
      shared: pageRoundOf(section) !== null,
      sentRefs: blockId ? sentDomRefsForBlock(blockId) : [],
      sentTimes: blockId ? sentVideoSecondsForBlock(blockId) : [],
      sentNodes: blockId ? sentNodesForBlock(blockId) : [],
      headings: stageHeadingsOf(blockId),
      theme: activeTheme(),
    };
    var told = JSON.stringify(mode);
    if (!again && frame.__cbMode === told) return;
    frame.__cbMode = told;
    postToStage(frame, mode);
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
    postToStage(frame, {
      type: 'locate', requestId: requestId, refs: comments.map(function (c) { return c.anchor.ref; }),
      nodes: comments.map(function (c) { var at = graphOf(blockId, c.anchor); return at && at.text ? { ref: c.anchor.ref, text: at.text } : null; }),
    });
  }

  /** A '{left, top}' this page is willing to draw a pin at: both fields
   * present, finite and no further out than any browser lays a page out. The
   * stage is attacker-controlled content -- never
   * trust a position object's shape, and never let a non-finite value (NaN,
   * Infinity, a string) reach 'pin.style.left'. */
  var FARTHEST = 1e8;
  function isUsablePosition(pos) {
    return !!pos && typeof pos === 'object' && isPlace(pos.left) && isPlace(pos.top);
  }
  function isPlace(v) { return Number.isFinite(v) && Math.abs(v) <= FARTHEST; }

  /** Where the number of a comment stands, by what a stage answers of its part, 'node', of the
   * diagram's node it is on, first (drawPins' 'at'). */
  function pinSpot(node, part) {
    if (isUsablePosition(node)) return { left: node.left, top: node.top };
    if (!isUsablePosition(part)) return null;
    return { left: part.left, top: part.top, tall: isPlace(part.height) && part.height >= 0 ? part.height : undefined,
      words: part.words && isPlace(part.words.left) && isPlace(part.words.right) ? { left: part.words.left, right: part.words.right } : null };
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
    tellStageMode(frame, section, blockId, true);
    // A stage that has just announced itself is
    // exactly the moment its own padding is still whatever its markup alone
    // gave it -- the first (and often only) chance to top it up before the
    // reader ever sees it unpadded. reportStageBand re-derives the CURRENT
    // frame itself, so this is a correct no-op on a frame that isn't it.
    reportStageBand();
    frame.__cbStageWhole = false;
    tellStageFit(frame);
    if (frame.hasAttribute('data-kit')) postToStage(frame, { type: 'kit', faces: KIT_FACES });
    pictures.heard(frame);
    if (layer) requestStagePositions(frame, blockId, layer);
    commentBox.moved(frame);
  }

  // What a stage says of its own page: where its parts and Show steps are, joined here to
  // the names the board stored, and a navigation key pressed while it holds the focus.
  // Neither does anything here but tell the page, as a 'cb-stage-parts' or
  // 'cb-stage-key' event on the window with the frame in its detail, so what listens
  // decides, and nothing a stage says picks, sends or leaves the page. The last good
  // list stands on the frame.
  var KIT_FACES = "@font-face {\n  font-family: Inter;\n  font-style: normal;\n  font-weight: 400;\n  font-display: swap;\n  src: url(data:font/woff2;base64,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) format(\"woff2\");\n}\n@font-face {\n  font-family: Inter;\n  font-style: normal;\n  font-weight: 500;\n  font-display: swap;\n  src: url(data:font/woff2;base64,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) format(\"woff2\");\n}\n@font-face {\n  font-family: Inter;\n  font-style: normal;\n  font-weight: 600;\n  font-display: swap;\n  src: url(data:font/woff2;base64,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) format(\"woff2\");\n}\n@font-face {\n  font-family: Inter;\n  font-style: normal;\n  font-weight: 700;\n  font-display: swap;\n  src: url(data:font/woff2;base64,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) format(\"woff2\");\n}";
  var STAGE_KEYS = ["ArrowLeft","ArrowRight","ArrowUp","ArrowDown","Escape","t"];
  var joinStageMarks = function joinStageMarks(marks, message) {
  if (!marks) return null;
  function join(stored, sent) {
    if (!Array.isArray(sent) || sent.length !== stored.length) return null;
    var out = [];
    for (var i = 0; i < stored.length; i++) {
      var at = sent[i];
      if (!at || !Number.isFinite(at.top) || !Number.isFinite(at.height) || at.height < 0) return null;
      out.push({ name: stored[i].name, own: stored[i].own, hood: stored[i].hood, top: at.top, height: at.height });
    }
    return out;
  }
  var parts = join(marks.parts, message.parts);
  var steps = join(marks.steps, message.steps);
  if (!parts || !steps) return null;
  var joined = { parts: parts, steps: steps };
  if (marks.headings) joined.headings = join(marks.headings.map(function (h) { return { name: h.name, own: false, hood: false }; }), message.headings) || [];
  return joined;
};
  function stageMarksOf(blockId) { return (board.marks || {})[blockId] || null; }
  function stageHeadingsOf(blockId) { return ((stageMarksOf(blockId) || {}).headings || []).map(function (h) { return h.words; }); }
  var graphLabel = function graphLabel(name, nodeText) {
  return nodeText ? name + ': ' + nodeText : name;
};

  function handleStageParts(data, frame, blockId) {
    var joined = joinStageMarks(stageMarksOf(blockId), data);
    if (!joined) return;
    frame.__cbStageParts = joined;
    window.dispatchEvent(new CustomEvent('cb-stage-parts', { detail: { frame: frame, parts: joined.parts, steps: joined.steps } }));
  }

  // Only the frame the reader's focus is in can be the one a key was pressed in.
  function handleStageKey(data, frame) {
    if (STAGE_KEYS.indexOf(data.key) === -1 || document.activeElement !== frame) return;
    window.dispatchEvent(new CustomEvent('cb-stage-key', { detail: { frame: frame, key: data.key } }));
  }

  // A box in a frame's viewport, as a stage says it, or null.
  function usableBox(box) {
    return isUsablePosition(box) && isPlace(box.width) && isPlace(box.height) && box.width >= 0 && box.height >= 0
      ? { left: box.left, top: box.top, width: box.width, height: box.height } : null;
  }

  /** Where 'inner' stands in 'outer', as shares of it, never past it; null where either is none. */
  function insetIn(outer, inner) {
    if (!outer || !inner || !outer.width || !outer.height) return null;
    function share(v, all) { return Math.max(0, Math.min(1, v / all)); }
    var x = share(inner.left - outer.left, outer.width), y = share(inner.top - outer.top, outer.height);
    return { x: x, y: y, width: Math.min(1 - x, share(inner.width, outer.width)), height: Math.min(1 - y, share(inner.height, outer.height)) };
  }

  /** What a stage's 'click' or 'around' says of a part, checked: '{ ref, whole, box, time,
   * hint, part, sha, typing }', or null for one that names nothing. The whole mock has a null 'ref',
   * no box and no name. 'typing' is whether the press left the reader in a field of the mock's own. A graph's node shares its graph's 'ref' and 'box': 'inset' is where in it the node stands. 'hint' is stored and 'part' drawn (partNames), its section's words from the mock the
   * board stored: the stage sends a heading's number alone. 'sha' is the mock it was picked in.
   * 'box' is null where the stage says none, an old saved file's. */
  var STAGE_REF = /^[1-9][0-9]*([.][1-9][0-9]*)*$/;
  function readStagePart(data, section, blockId) {
    var typing = data.typing === true;
    if (data.whole === true) return data.ref === null ? { ref: null, whole: true, time: null, hint: '', part: '', typing: typing } : null;
    var box = usableBox(data.box);
    if (typeof data.ref !== 'string' || data.ref.length > 1024 || !STAGE_REF.test(data.ref)) return null;
    var text = extractHint(typeof data.text === 'string' ? data.text : '');
    var words = partWords(typeof data.words === 'string' ? data.words : '') || partWords(text);
    var tag = typeof data.tag === 'string' ? data.tag.slice(0, 40) : '';
    // A video's second, only on a click naming a video and only as
    // videoSecond accepts it: a forged string, NaN or out-of-range value is
    // dropped, never coerced, and the anchor is then an ordinary one.
    var time = tag.toLowerCase() === 'video' ? videoSecond(data.time) : null;
    // buildHint(section, {textContent, tagName}): section (the OUTER-document
    // .html-block) is what supplies context ("After stage") if this stage
    // happens to sit inside a compare side -- the plain object stands in for
    // the clicked element (buildHint only ever reads .textContent/.tagName off
    // it, never walks upward from it), since the actual element lives in a
    // document this page can no longer reach.
    var hint = buildHint(section, { textContent: text, tagName: tag });
    // A graph is named as the board stored it, never by its source.
    var marks = stageMarksOf(blockId);
    var graph = marks && marks.graphs.filter(function (g) { return g.ref === data.ref; })[0];
    if (graph) hint = graphLabel(graph.name, text);
    var headings = stageHeadingsOf(blockId);
    var names = partNames({
      hint: hint, tag: tag, text: graph ? hint : text, words: graph ? partWords(hint) : words, heading: data.heading, holds: data.holds, time: time, wholeGraph: !!graph && !text,
    }, headings);
    var frame = section.querySelector('.html-stage');
    var part = { ref: data.ref, whole: false, typing: typing, box: box, time: time, hint: (graph && graph.lead || '') + names.stored, part: names.shown, sha: ((frame && frame.getAttribute('data-sha')) || '').split('.')[0] };
    if (graph && text) part.inset = insetIn(box, usableBox(data.node));
    return part;
  }

  /** Asks 'frame' for the part around the one at 'ref', and hands 'then' what readStagePart makes
   * of the answer. One ask stands per frame: a later one takes its place, and no 'ref' takes it back. */
  var nextAroundId = 1;
  function askAround(frame, ref, then) {
    if (!ref) { frame.__cbAround = null; return; }
    frame.__cbAround = { id: 'around' + (nextAroundId++), ref: ref, then: then };
    postToStage(frame, { type: 'around', requestId: frame.__cbAround.id, ref: ref });
  }

  // The answer can only step outward: to the whole mock, or to an element the asked one is in.
  function handleStageAround(data, frame, section, blockId) {
    var asked = frame.__cbAround;
    if (!asked || data.requestId !== asked.id) return;
    var part = readStagePart(data, section, blockId);
    if (!part || (!part.whole && asked.ref.indexOf(part.ref + '.') !== 0)) return;
    frame.__cbAround = null;
    asked.then(part);
  }

  function handleStageClick(data, frame, section, blockId) {
    if (readonly || !commentMode) return;
    // broadcastStageMode already tells a
    // gated stage 'commentMode: false', which stops the hover/click gesture at
    // its source -- this is the second, independent gate (QUIRKS.md "Readonly
    // is locked twice"), for a click message that beat that broadcast across
    // the postMessage round trip, or one from a stage this tab never told at
    // all (a resync that skipped straight to an already-expired round).
    if (!pageRoundCommentsAllowed(section)) return;
    // No one pressed a mock that is out of sight, and a sent round's takes no comment.
    var field = document.querySelector('form#comment-form-' + blockId + ' input[type=text]');
    if (!field || field.disabled || !commentBox.sees(section)) return;
    var part = readStagePart(data, section, blockId);
    if (!part) return;
    var anchor = anchorOf(part);
    // Any number of comments may stand on the whole mock.
    if (!part.whole && isSentAnchor(blockId, anchor, part.part)) return;
    // The mock's own script can say a click at any moment, so one may only open an empty box: a box
    // that holds something stays as it is (openCommentForm), a second click on a part queues a
    // second comment, since a stage that chose the queued one to change could write over it, and
    // while a field of this page has the focus it stays there. A press gives its frame the focus
    // (src/render.mjs's onPress), so one said by a frame without it closes no other block's box.
    var on = document.activeElement, writing = !!on && !!on.closest && !!on.closest('textarea, input, select');
    openCommentForm(blockId, anchor, null, { place: part, still: on !== frame, focus: !writing && !part.typing });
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
    return isFinite(n) && isPageRound(blocksOfRound(n), roundEntry(n));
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
    frame.__cbStageLoaded = data.loaded !== false;
    if (isPageStage(frame) || frame.closest('.ask-pane')) { pictures.heard(frame); return; }
    scheduleStageHeight(frame);
    pictures.heard(frame);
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
    block.classList.toggle('stage-scrolls', frame.__cbStageContentH + stageFrameEdge(frame) > box);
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
   *   - A named round's stage (inNamedRound) and a strip's screen
   *     never fold, fit up to STAGE_TRAVEL_CAP and keep the opened mark they carry. Each move of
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

  /** A stage of a round its post named a go page or a landing is part of one page, so
   * it takes its reported height whole: no fold, no cap but STAGE_TRAVEL_CAP, which no
   * report passes, no floor and no border. A variant option's stage keeps its clip. */
  function inNamedRound(frame) {
    return !!frame.closest('.round-named') && !frame.closest('.choice-variant');
  }

  function stageFrameEdge(frame) { return inNamedRound(frame) ? 0 : STAGE_FRAME_EDGE; }

  function fitStageBox(frame, block) {
    var reported = frame.__cbStageContentH;
    var want = reported + judgeStageEdge(frame);
    var named = inNamedRound(frame);
    var whole = named || !!frame.closest('.strip-shot');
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
      target = named ? want : Math.max(STAGE_HEIGHT_MIN, want);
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
    if (!hold || hold.box !== frame.__cbStageBox) return stageFrameEdge(frame);
    var reported = frame.__cbStageContentH;
    var view = frame.__cbStageView;
    if (hold.waiting && view !== hold.view) {
      hold.waiting = false;
      hold.edge = reported - hold.reported === view - hold.view ? hold.box - reported : stageFrameEdge(frame);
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
   * height: the sticky send bar.
   * One the page is not showing has no box and does not count (a sent round and an archive
   * hide it). */
  function boardFloor() {
    var floor = typeof window.innerHeight === 'number' ? window.innerHeight : Infinity;
    // Where a round asks, the bar stands over the page and nothing is drawn at its foot.
    if (askPage.asks(roundSectionEl(currentRound))) return floor;
    qsa('.send-bar', document).forEach(function (el) {
      var box = el.getBoundingClientRect();
      if (box && box.height > 0 && box.top < floor) floor = box.top;
    });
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
   * stage to its own selection; full size (the Pull-out) stays the place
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

  function handleStagePositions(data, frame) {
    if (commentBox.positions(data, frame)) return;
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
    var nodes = Array.isArray(data.nodes) ? data.nodes : [];
    drawPins(layer, pending.comments.map(function (c, i) {
      var raw = Object.prototype.hasOwnProperty.call(data.positions, c.anchor.ref) ? data.positions[c.anchor.ref] : null;
      return { c: c, at: pinSpot(nodes[i], raw) };
    }));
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
    full.placed();
    if (!blockId || !layer || !isWiredStage(frame)) return;
    if (!domPinCommentsFor(blockId).length) return;
    requestStagePositions(frame, blockId, layer);
  }

  /** The one place that turns the condense's 0-to-1 figure into what the stylesheet
   * reads.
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
    roundsList.placed();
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
    // Any other board's header is a bar that never condenses (src/styles.mjs), so a flip
    // off an artifact puts it at rest, the back-to-top control with it.
    if (!document.body.classList.contains('page-board')) {
      applyStageProgress(0);
      if (backToTopBtn) backToTopBtn.classList.remove('visible');
      return;
    }
    var frame = document.querySelector('.round-current .html-stage');
    var top = frame && typeof frame.__cbStageTop === 'number' ? frame.__cbStageTop : 0;
    var p = Math.min(1, Math.max(0, top / STAGE_SCROLL_CONDENSE_PX));
    applyStageProgress(p);
    if (backToTopBtn) backToTopBtn.classList.toggle('visible', p > 0);
  }

  /** ADR.md entry 59: the board clears its own chrome band, the artifact
   * does not. This measures the two bands the board's own floating chrome
   * occupies on a page board -- the header at rest, and the comment rail at the
   * foot while it carries anything -- and hands them to the CURRENT round's stage over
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
   * The bottom band is the comment rail ('.page-comments'), which floats over the
   * artifact's foot at '--space-4' from the window's edge: its height, that offset and
   * '--space-3' of air, so the artifact's last element can always be scrolled clear of it.
   * A rail holding no form, comment or send bar draws nothing and takes nothing.
   *
   * The rail grows as comments are queued, with no resize, scroll or round flip, so its
   * ResizeObserver is pointed at the current round's rail on every call. */
  var lastTopBand = 0;
  var bandRailObserver = null;
  var bandObservedRail = null;
  function railHasChrome(rail) {
    return !!(rail && rail.querySelector
      && rail.querySelector('.comment-item, .page-send-bar'));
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
      var band = head.getBoundingClientRect().height;
      if (band !== lastTopBand) { lastTopBand = band; placePins(frame.closest('.html-block').querySelector('.pin-layer')); }
    }
    var bottom = 0;
    var rail = document.querySelector('.round-current .page-comments');
    if (rail && rail.getBoundingClientRect && railHasChrome(rail)) {
      var cs = typeof getComputedStyle === 'function' ? getComputedStyle(document.documentElement) : null;
      var space4 = cs ? parseFloat(cs.getPropertyValue('--space-4')) : NaN;
      var space3 = cs ? parseFloat(cs.getPropertyValue('--space-3')) : NaN;
      bottom = rail.getBoundingClientRect().height
        + (isFinite(space4) ? space4 : 16)
        + (isFinite(space3) ? space3 : 12);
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
        var words = item.getAttribute('data-mirror');
        if (label) label.textContent = words ? target.querySelector(words).textContent : target.getAttribute('aria-label') || target.textContent;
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

  /** A stage asking the board to open an address, taken only from the frame that has the focus:
   * a press anywhere on the board lets the browser open a tab for some seconds, whoever asks. A
   * refused one changes nothing at all -- nothing opens, nothing navigates, no trace. */
  function handleStageLink(data, frame) {
    var url = document.activeElement === frame ? stageLinkAddress(data.url) : null;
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
    var placing = pictures.placing(frame, data.picture);
    // An answer to a picture the reader has since left would take them back to it.
    if (data.picture !== undefined && !placing) return;
    var box = frame.getBoundingClientRect();
    if (!box || !(box.height > 0)) return;
    var inside = Math.min(Math.max(data.top, 0), box.height);
    var edge = typeof frame.clientTop === 'number' ? frame.clientTop : 0;
    var at = box.top + edge + inside;
    var over = full.on() ? frame.closest('.fs-on') : null;
    if (over) {
      // Only a strip's row scrolls there; a mock standing alone scrolls in its own frame.
      if (over.classList.contains('strip-row')) over.scrollTop += at - over.getBoundingClientRect().top - 12;
      if (placing) pictures.placed();
      return;
    }
    var clear = clearOver(frame);
    var low = typeof window.innerHeight === 'number' ? window.innerHeight - clear : Infinity;
    if (data.scrolled === true && at >= clear && at <= low) return;
    scrollBoardSo(at, clear, placing ? 'instant' : 'smooth');
    if (placing) pictures.placed();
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
    if (/^(scroll|height|parts|opened)$/.test(data.type)) commentBox.moved(frame);

    // A stage announcing itself is a fresh document, with no view open yet.
    if (data.type === 'ready') { section.classList.remove('stage-modal'); handleStageReady(frame, section, blockId, layer); return; }
    if (data.type === 'click') { handleStageClick(data, frame, section, blockId); return; }
    if (data.type === 'around') { handleStageAround(data, frame, section, blockId); return; }
    if (data.type === 'link') {
      // A link the reviewer clicked inside the frame (ADR 113). It arrives
      // here only from a genuine stage -- origin, then 'event.source'
      // re-derived from the live DOM, exactly like every other type on this
      // channel -- and handleStageLink then decides whether the address
      // itself is one this page will open at all. One with no 'url' is an
      // in-page anchor, which the board may have to scroll to
      // (handleStageAnchor).
      if (data.url !== undefined) handleStageLink(data, frame);
      else handleStageAnchor(data, frame);
      return;
    }
    if (data.type === 'positions') {
      if (typeof data.requestId !== 'string' || !data.positions || typeof data.positions !== 'object') return;
      handleStagePositions(data, frame);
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
    if (data.type === 'parts') { handleStageParts(data, frame, blockId); return; }
    if (data.type === 'opened') { relocateStagePins(frame); return; }
    if (data.type === 'key') { handleStageKey(data, frame); return; }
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
    drawPins(layer, nodePinCommentsFor(blockId).map(function (c) {
      var host = mermaidHostFor(c.anchor, svg, section);
      var position = null;
      if (host && host.getBoundingClientRect && layer.getBoundingClientRect) {
        var wrapBox = layer.getBoundingClientRect();
        var hostBox = host.getBoundingClientRect();
        position = { left: hostBox.left - wrapBox.left, top: hostBox.top - wrapBox.top };
      }
      return { c: c, at: position };
    }));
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
    openCommentForm(blockId, { kind: 'mermaid', ref: ref, domRef: domRef, hint: hint }, findPendingCommentForAnchor(pendingComments, blockId, anchor));
    return true;
  }

  /** A diagram read before the questions is drawn with its text at the page's small text or
   * larger (src/styles.mjs), so one still too wide scrolls: by the keyboard too, its pins with it. */
  function readableDiagram(preEl, svg) {
    var section = svg && preEl.closest('.lead-part');
    var box = section && svg.viewBox && svg.viewBox.baseVal;
    if (!box || !box.width) return;
    preEl.style.setProperty('--diagram-w', box.width + 'px');
    if (preEl.scrollWidth <= preEl.clientWidth + 1) {
      ['tabindex', 'role', 'aria-label'].forEach(function (name) { preEl.removeAttribute(name); });
      return;
    }
    preEl.setAttribute('tabindex', '0');
    preEl.setAttribute('role', 'group');
    preEl.setAttribute('aria-label', 'Diagram, scrolls sideways');
    var layer = section.querySelector('.pin-layer');
    if (!layer || preEl.__cbPinsScroll) return;
    preEl.__cbPinsScroll = true;
    preEl.addEventListener('scroll', function () {
      renderMermaidPins(section.getAttribute('data-block-id'), preEl.querySelector('svg'), layer, section);
    }, { passive: true });
  }

  function wireMermaidBlock(preEl, svg) {
    readableDiagram(preEl, svg);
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
    if (commentMode) setCommentStops(true);
    // A theme switch calls this again for the SAME preEl (a fresh
    // <svg> inside it, not a fresh <pre>), purely to refresh the pins above --
    // the click listener itself must attach exactly once per element, ever,
    // or repeated switches stack repeated handlers (mermaidWiredBlocks, above).
    if (isMermaidBlockWired(preEl)) return;
    markMermaidBlockWired(preEl);
    preEl.addEventListener('click', function (ev) {
      if (readonly || !commentMode || inOption(preEl)) return;
      var target = ev.target;
      var host = target && target.closest ? target.closest(MERMAID_NODE_SELECTOR) : null;
      if (!host) { openOnWhole(blockId); return; }
      var ref = parseMermaidDomId(host.getAttribute('id'));
      if (!ref) return;
      mintMermaidComment(section, blockId, host, ref);
    });
  }

  // --- the diagram lens -----------------------------
  //
  // The zoom and pan a diagram has at full size (src/full-size.mjs): drag pans, scroll
  // zooms, with fit and 1:1 in the bar. It lies over the diagram where that stands, so the
  // block's own comment form is beside it, and a node clicked in it is commented on through
  // mintMermaidComment above, the function the inline gesture calls: the same comment.
  //
  // THE CLONED-ID TRAP, which the spec names rather than leaving to be
  // discovered: lensOpen clones the SVG, and a clone carries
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
  // Built lazily on the first open and reused for every diagram afterwards,
  // its listeners registered exactly once. A per-block lens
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

  function lensButton(action, label, press) {
    var b = document.createElement('button');
    b.type = 'button';
    b.className = 'lens-btn';
    b.setAttribute('data-lens', action);
    b.textContent = label;
    b.addEventListener('click', press);
    return b;
  }

  function buildLens() {
    if (lens) return lens;
    var pct = document.createElement('span');
    pct.className = 'lens-pct';
    pct.textContent = '100%';
    pct.title = '+ and - zoom, Shift and an arrow move the diagram';
    var tools = document.createElement('span');
    tools.className = 'lens-tools';
    tools.appendChild(pct);
    tools.appendChild(lensButton('fit', 'fit', lensDoFit));
    tools.appendChild(lensButton('one', '1:1', lensDoOneToOne));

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

    lens = { tools: tools, pct: pct, stage: stage, canvas: canvas, layer: layer, open: false,
      blockId: null, section: null, svg: null, clone: null, size: { w: 1, h: 1 } };
    wireLensStage();
    return lens;
  }

  function lensStageRect() {
    return (lens && lens.stage.getBoundingClientRect)
      ? lens.stage.getBoundingClientRect()
      : { left: 0, top: 0, width: 0, height: 0 };
  }

  /** Push lensView at the DOM: one transform on the canvas, the readout, and, when
   * the zoom changed, the numbers for it. A pan moves them with the canvas, which is the
   * whole point of the pins living inside the transform. */
  function lensApply() {
    if (!lens) return;
    lens.canvas.style.transform = 'translate(' + lensView.x + 'px, ' + lensView.y + 'px) scale(' + lensView.s + ')';
    lens.pct.textContent = Math.round(lensView.s * 100) + '%';
    if (lens.pinned !== lensView.s) lensScalePins();
  }

  function lensScalePins() {
    if (!lens) return;
    var k = 1 / (lensView.s || 1);
    lens.pinned = lensView.s;
    qsa('.anchor-pin', lens.layer).forEach(function (pin) {
      // translate(-50%, -50%) FIRST, then scale: the composite still lands the
      // pin's own centre exactly on (left, top) whatever k is, so a pin does not
      // creep off its node as the zoom changes.
      pin.style.transform = 'translate(-50%, -50%) scale(' + k + ')';
    });
    placePins(lens.layer, lensView.s);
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

  /** Pans until 'node' of the drawing stands in the lens; one that does already stays. */
  function lensShow(node) {
    var r = lensStageRect(), b = node.getBoundingClientRect();
    if (b.left >= r.left && b.right <= r.right && b.top >= r.top && b.bottom <= r.bottom) return;
    lensView = { x: lensView.x + (r.left + r.right - b.left - b.right) / 2, y: lensView.y + (r.top + r.bottom - b.top - b.bottom) / 2, s: lensView.s };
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
   * a number's resolved/lost/pending styling still comes from the server's
   * verdict, exactly as inline. */
  function renderLensPins() {
    if (!lens || !lens.open) return;
    var s = lensView.s || 1;
    var canvasBox = lens.canvas.getBoundingClientRect ? lens.canvas.getBoundingClientRect() : null;
    drawPins(lens.layer, nodePinCommentsFor(lens.blockId).map(function (c) {
      var inlineHost = mermaidHostFor(c.anchor, lens.svg, lens.section);
      var host = inlineHost ? mirrorMermaidNode(lens.svg, lens.clone, inlineHost) : null;
      var position = null;
      if (host && host.getBoundingClientRect && canvasBox) {
        var b = host.getBoundingClientRect();
        position = { left: (b.left - canvasBox.left) / s, top: (b.top - canvasBox.top) / s };
      }
      return { c: c, at: position };
    }), s);
    lensScalePins();
  }

  /** Lays the diagram 'svg' of 'section' over 'over', the '.stage-wrap' it stands in. */
  function lensOpen(section, blockId, svg, over) {
    if (!svg.cloneNode) return;
    var l = buildLens();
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
    over.appendChild(l.stage);
    lensDoFit();
    renderLensPins();
    lensStops();
  }

  /** The clone's nodes as stops of the Tab key while comment mode is on: it is made with the
   * inline drawing's own, which are not on screen under it. */
  function lensStops() {
    qsa(MERMAID_NODE_SELECTOR, lens.clone).forEach(function (node) { node.removeAttribute('tabindex'); });
    if (commentMode) setCommentStops(true);
  }

  /** Puts the zoom and pan over the drawn diagram of 'block', where it stands at full size, and
   * answers their controls; with no block takes them away. Called again for the diagram they
   * are on, it leaves the reader's view alone. */
  function diagramAtFullSize(block) {
    var svg = block && block.querySelector('pre.mermaid svg');
    if (svg && lens && lens.open && lens.section === block && lens.svg === svg) return lens.tools;
    lensClose();
    if (!svg) return null;
    lensOpen(block, block.getAttribute('data-block-id'), svg, svg.closest('.stage-wrap'));
    return lens.tools;
  }

  /** A theme change re-renders every inline diagram (runMermaidRedrawPass,
   * further down), and mermaid does that by REPLACING each 'pre.mermaid''s svg
   * with a brand-new element drawn in the new palette. The lens holds a
   * cloneNode(true) of the OLD one, so without this an already-open lens goes on
   * showing a dark diagram inside light chrome (or the reverse) until it is
   * closed and reopened.
   *
   * The theme control is off the screen at full size, but src/theme.mjs
   * dispatches the same event on a live OS light/dark switch while System is
   * in force (its own matchMedia listener): the reader who leaves a diagram
   * open at sunset.
   *
   * Re-clones from the fresh svg and keeps the reviewer's current pan and zoom:
   * the source text is identical across a redraw, so the layout is identical
   * too and only the colours moved -- resetting the view here would throw away
   * a position the reviewer had panned to for a change they did not ask for.
   * The pins have to be redrawn regardless, since renderLensPins measures them
   * off the clone that was just replaced. */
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
    lensStops();
  }

  function lensClose() {
    if (!lens || !lens.open) return;
    lens.open = false;
    // Its box can come back to the page as wide as it was at full size, which no observer hears.
    queueMermaidTask(runDiagramLayoutPass);
    lens.stage.replaceWith();
    lens.tools.replaceWith();
    lens.canvas.innerHTML = '';
    lens.canvas.appendChild(lens.layer);
    lens.layer.innerHTML = '';
    lens.blockId = null;
    lens.section = null;
    lens.svg = null;
    lens.clone = null;
  }

  function wireLensStage() {
    var l = lens;
    var stage = l.stage;

    stage.addEventListener('wheel', function (ev) {
      if (!lens.open) return;
      // Non-passive on purpose: without preventDefault the page scrolls
      // instead of the diagram zooming.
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
      closeEmptyBox(lens.blockId);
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
    // The keyboard's own zoom and pan, wherever the focus is but in a field; the plain arrows
    // are full size's (src/full-size.mjs).
    var PAN = { ArrowLeft: [80, 0], ArrowRight: [-80, 0], ArrowUp: [0, 80], ArrowDown: [0, -80] };
    document.addEventListener('keydown', function (ev) {
      if (!lens.open || ev.metaKey || ev.ctrlKey || ev.altKey || (ev.target.closest && ev.target.closest('input, textarea'))) return;
      var by = ev.shiftKey && PAN[ev.key];
      var factor = ev.key === '+' || ev.key === '=' ? 1.25 : ev.key === '-' ? 0.8 : 0;
      if (!by && !factor) return;
      ev.preventDefault();
      if (by) lensView = { x: lensView.x + by[0], y: lensView.y + by[1], s: lensView.s };
      else { var r = lensStageRect(); zoomAtClient(r.left + r.width / 2, r.top + r.height / 2, factor); }
      lensApply();
    });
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
            // The first tap was half of this, and the click still to come is no comment either.
            closeEmptyBox(lens.blockId);
            lensDragMoved = true;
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
      if (lensDragMoved && ev.detail !== 0) return; // a pan that happened to end on a node; the keyboard's has no detail
      if (!ev.target || !ev.target.closest || ev.target.closest('.anchor-pin') || !lens.clone || !lens.section) return;
      var host = ev.target.closest(MERMAID_NODE_SELECTOR);
      if (!host) { openOnWhole(lens.blockId); return; }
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
   * leaving a control that opens nothing. */
  function wireDiagramPullOut(section, blockId, svg) {
    var btn = section.querySelector('.pull-out');
    if (!btn) return;
    if (!svg) { btn.replaceWith(); return; }
    if (btn.__cbPullOutWired) return;
    btn.__cbPullOutWired = true;
    btn.addEventListener('click', function (ev) {
      if (ev && ev.preventDefault) ev.preventDefault();
      full.open(section, btn);
    });
  }

  var STAGE_LOADING_NOTE = 'This stage is still loading. Open it full size once it shows.';
  var STAGE_UNLOADED_NOTE = 'This stage did not load. Press again to retry, or reload the page.';

  /** A Pull-out pressed on a held frame (fillHeldStages) has no stage to show yet:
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

  /** The option the picture 'el' draws, as the control that stands for it: its button beside
   * the picture, or, in a round that shows its questions in its flow, the card it stands in.
   * Null for a picture that is no option's own, and for a card that takes no pick. */
  function optionOfPicture(el) {
    var card = el.closest('.choice-variant');
    if (card) return readonly || card.getAttribute('aria-disabled') === 'true' ? null : card;
    var picture = el.closest('.ask-picture');
    if (!picture || !picture.hasAttribute('data-option')) return null;
    return qsa('button[data-choice]', picture.closest('.ask-question')).find(function (btn) {
      return btn.getAttribute('data-choice') === picture.getAttribute('data-option');
    }) || null;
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
      // A strip's screens are at full size together, each one the way to the next.
      var strip = block.closest('.strip-block');
      if (strip) { full.open(strip, btn, block); return; }
      var frame = block.querySelector('iframe.html-stage');
      if (frame.hasAttribute('data-held')) { pullOutHeldStage(frame); return; }
      full.open(block, btn);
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
    qsa('.html-stage', root).forEach(commentBox.moved);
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
    // The lens's own pins sit on its clone, which the loops above never reach: a
    // comment queued from inside the lens gets its hollow pin there at once.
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
  // Off by default (commentMode, declared at the top of this script). An answer
  // widget works the same with it on: none of them is part of a mock or a diagram,
  // save an option drawn as one, whose card takes the click (ANCHOR_CHROME_SELECTOR).

  var modeToggleBtn = document.querySelector('button#comment-mode-toggle');

  function drawCommentBtn(btn) { btn.setAttribute('aria-pressed', commentMode ? 'true' : 'false'); }

  /** The mock or diagram the Comment button 'btn' stands over: its own, the one in view
   * beside a question, or the screen a strip is on. */
  function blockOfCommentBtn(btn) {
    if (btn.hasAttribute('data-block-id')) return btn.closest('.html-block, .mermaid-block');
    var strip = btn.closest('.strip-block');
    var shown = strip ? qsa('.strip-shot', strip)[stripView(strip).at] : btn.closest('.ask-question').querySelector('.ask-picture.is-shown');
    return shown ? shown.querySelector('.html-block, .mermaid-block') : null;
  }

  /** A press on the Comment button of 'block'. The keyboard points at no part of it, so a press
   * from there that turns the mode on opens the comment on the whole. */
  function pressComment(byKeyboard, block) {
    setCommentMode(!commentMode);
    if (commentMode && byKeyboard && block) openOnWhole(block.getAttribute('data-block-id'));
  }

  function setCommentMode(on) {
    commentMode = !!on && !readonly;
    qsa('.comment-btn', document).forEach(drawCommentBtn);
    if (modeToggleBtn) {
      // The label is the static word 'Comment' (see
      // src/render.mjs's commentModeToggle) -- on/off is carried by .active
      // and aria-pressed alone, so there is no label text to rewrite here.
      modeToggleBtn.classList.toggle('active', commentMode);
      modeToggleBtn.setAttribute('aria-pressed', commentMode ? 'true' : 'false');
    }
    document.body.classList.toggle('comment-mode', commentMode);
    if (!commentMode) clearAnchorHover();
    setCommentStops(commentMode);
    if (full) full.draw();
    if (commentBox && !commentMode) commentBox.modeOff();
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

  /** Whether 'el' is in an option drawn as a mock or a diagram, whose card a click picks. */
  function inOption(el) { return !!el.closest('.choice-variant'); }

  /** The nodes of the page's own diagrams, an option's only at full size, where a press on one is
   * no pick; a stage keeps its own stops (src/render.mjs). */
  var setCommentStops = (function commentStops(find) {
  var made = [];
  document.addEventListener('keydown', function (ev) {
    if ((ev.key !== 'Enter' && ev.key !== ' ') || ev.metaKey || ev.ctrlKey || ev.altKey || made.indexOf(ev.target) === -1) return;
    ev.preventDefault();
    ev.target.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true }));
  });
  // Chrome brings no part of a drawing on screen when it takes the focus.
  document.addEventListener('focusin', function (ev) {
    if (ev.target.ownerSVGElement && made.indexOf(ev.target) !== -1) ev.target.scrollIntoView({ block: 'nearest', inline: 'nearest' });
  });
  return function (on) {
    made.forEach(function (el) { el.removeAttribute('tabindex'); });
    made = on ? find().filter(function (el) { return !el.hasAttribute('tabindex') && !(el.tabIndex >= 0); }) : [];
    made.forEach(function (el) { el.setAttribute('tabindex', '0'); });
  };
})(function () {
    var nodes = [];
    qsa('.mermaid-block svg', document).forEach(function (svg) { nodes = nodes.concat(qsa(MERMAID_NODE_SELECTOR, svg)); });
    return nodes.filter(function (g) { return !g.classList.contains('cb-anchor-sent') && (!inOption(g) || !!g.closest('.lens-stage')); });
  });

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
  // .fold-toggle is the Show more control under a folded prose item (ADR.md
  // entry 110), listed for the same reason: it is a control this page drew, not
  // authored content, and it sits directly in the item rather than inside a
  // group that is already listed here.
  // .pull-out is the Pull-out in a stage's or diagram's corner (ADR.md entry
  // 120), a control this page drew over the frame. It sits inside '.stage-wrap'
  // today, which is listed already; it is named in its own right so a click on
  // it mints nothing wherever the frame's markup puts it.
  // .stage-fold is the Show full height bar under a stage (ADR.md entry 119):
  // the whole bar, not just its button, so a click beside the pill mints
  // nothing either. It sits in an html block, whose 'dom' anchors resolve
  // through the iframe's document, where nothing of the bar exists.
  // .choice-variant is an option drawn as a mock: a click in it picks it, so it
  // never also comments on what it landed on.
  var ANCHOR_CHROME_SELECTOR = '.card-head, .card-summary, .card-details, .fold-toggle, .copy-btn, .pull-out, .comment-btn, .comment-form, .comment-said, '
    + '.comment-list, .page-comments, .pin-layer, .anchor-pin, .mode-toggle, .compare-label, .variant-label, .round-label, '
    + 'pre.mermaid, .html-stage, .stage-wrap'
    + ', .stage-fold, .choice-variant';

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
    openCommentForm(blockId, { kind: 'dom', ref: anchor.ref, hint: buildHint(root, el) }, findPendingCommentForAnchor(pendingComments, blockId, anchor));
  });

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
   * belongs: full size's Pick is a second caller, and wireRoot's locals are
   * invisible from it (QUIRKS.md "A function declared inside wireRoot is
   * invisible from a page-scoped listener, and the failure is silent"). There is
   * still exactly ONE path that records a variant pick. */
  function selectVariant(card) {
    if (readonly || card.getAttribute('aria-disabled') === 'true') return;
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

  /** Picks the option 'btn' stands for, on its own press or full size's. */
  function selectSingle(btn) {
    if (readonly) return;
    var qid = btn.getAttribute('data-question-id');
    var choice = btn.getAttribute('data-choice');
    selections[qid] = choice;
    qsa('.choice-single[data-question-id="' + qid + '"]').forEach(function (b) {
      b.classList.toggle('selected', b === btn);
    });
    drafts.keep('pick', qid, choice);
    updateQuestionsLeftPill();
    reportActivity(btn);
  }

  /** The same for an option of a question that takes several: picks it, or takes it back. */
  function toggleMulti(btn) {
    if (readonly) return;
    var qid = btn.getAttribute('data-question-id');
    var choice = btn.getAttribute('data-choice');
    var arr = Array.isArray(selections[qid]) ? selections[qid].slice() : [];
    var idx = arr.indexOf(choice);
    if (idx === -1) arr.push(choice); else arr.splice(idx, 1);
    selections[qid] = arr;
    btn.classList.toggle('selected', idx === -1);
    drafts.keep('pick', qid, arr);
    updateQuestionsLeftPill();
    reportActivity(btn);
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

  /** Drawn whole: a named round's stage and a strip's screen, which fit at any height, or a
   * stage whose box shows all of its latest report, fitted or opened. A folded stage, one
   * clipped at the cap or opened short of its mock, a page board's full-window stage and
   * one standing alone at full size scroll inside and keep their own scrollbar. */
  function stageDrawnWhole(frame) {
    if (frame.closest('.fs-alone')) return false;
    if (inNamedRound(frame) || frame.closest('.strip-shot')) return true;
    var block = frame.closest('.html-block');
    if (!block || !(frame.__cbStageContentH > 0) || isPageStage(frame) || frame.closest('.ask-pane')) return false;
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
    var row = stripRow(strip);
    if (row && stripView(strip).open) row.open = true;
  }

  /** The closed row a landing's strip stands in, or null for a strip drawn as itself. */
  function stripRow(strip) { return strip.querySelector('details.strip-fold'); }

  function openStripRow(strip, on) {
    var row = stripRow(strip);
    if (!row) return null;
    var was = !!row.open;
    row.open = on;
    return was;
  }

  // Not what Show and a save open for themselves, which each puts back.
  document.addEventListener('toggle', function (ev) {
    var row = ev.target;
    if (!row.classList || !row.classList.contains('strip-fold') || row.classList.contains('strip-before-measuring') || show.on()) return;
    stripView(row.closest('.strip-block')).open = row.open;
    groundStripBars();
  }, true);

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
    groundStripBars();
  }

  var STRIP_PAD = 8; // the controls' own padding, and the gap to the screen under them

  /** Where a strip's controls stick: their own padding tucked under the header. On a page that
   * asks the send bar holds the window's top, and '--head-clear' is its height there. */
  function stripTop() {
    var head = document.body.classList.contains('asks-page') ? null : document.querySelector('header.board-head');
    return head && head.offsetHeight > 0 ? head.offsetHeight - STRIP_PAD : headClear() - 6;
  }

  /** Marks each strip whose controls stand over its screen, stuck under the header. */
  function groundStripBars() {
    var strips = qsa('.strip-viewing');
    if (!strips.length) return;
    var top = stripTop() + 'px';
    if (document.body.style.getPropertyValue('--strip-top') !== top) document.body.style.setProperty('--strip-top', top);
    strips.forEach(function (strip) {
      var bar = strip.querySelector('.strip-bar');
      var row = strip.querySelector('.strip-row');
      if (!bar || !row) return;
      strip.classList.toggle('strip-over', bar.getBoundingClientRect().bottom > row.getBoundingClientRect().top);
    });
  }
  // Captured, since in Show the strip scrolls inside its own block, not the window.
  document.addEventListener('scroll', groundStripBars, { capture: true, passive: true });
  window.addEventListener('resize', groundStripBars);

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
    var clear = clearOver(strip);
    var top = row.getBoundingClientRect().top;
    if (top < clear) scrollBoardSo(top, clear, 'instant');
  }

  /** How far under the window's top 'el' has to land to be clear of the header, and inside a
   * strip of that strip's stuck controls. */
  function clearOver(el) {
    var strip = el.closest('.strip-viewing');
    var bar = strip && strip.querySelector('.strip-bar');
    var box = bar && bar.getBoundingClientRect();
    return box && box.height > 0 ? stripTop() + box.height + STRIP_PAD : headClear();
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
    var row = strip && stripRow(strip);
    return row && !row.open ? null : strip;
  }

  document.addEventListener('click', function (ev) {
    var btn = ev.target && ev.target.closest ? ev.target.closest('.strip-step, .strip-jump') : null;
    var strip = btn && btn.closest('.strip-viewing');
    if (!strip) return;
    if (btn.classList.contains('strip-step')) showStripShot(strip, stripView(strip).at + Number(btn.getAttribute('data-strip-step')));
    else showStripShot(strip, Number(btn.getAttribute('data-shot')) - 1);
  });

  var fillRow = function fillRow(row, count, at, said, draw) {
  while (row.children.length > count) row.children[row.children.length - 1].remove();
  while (row.children.length < count) {
    var made = document.createElement('button');
    made.type = 'button';
    row.appendChild(made);
  }
  for (var i = 0; i < count; i++) {
    var button = row.children[i];
    draw(button, i);
    if (i === at) button.setAttribute('aria-current', said); else button.removeAttribute('aria-current');
  }
  var on = row.children[at];
  if (!on) return;
  var r = row.getBoundingClientRect(), b = on.getBoundingClientRect();
  if (b.left < r.left) row.scrollLeft -= r.left - b.left; else if (b.right > r.right) row.scrollLeft += b.right - r.right;
  if (b.top < r.top) row.scrollTop -= r.top - b.top; else if (b.bottom > r.bottom) row.scrollTop += b.bottom - r.bottom;
};
  var holdPlace = function holdPlace(moved) {
  var HOLD_MS = 1500, held = null;
  ['wheel', 'touchstart', 'pointerdown', 'keydown'].forEach(function (name) {
    window.addEventListener(name, function (ev) { held = null; if (moved) moved(ev); }, { capture: true, passive: true });
  });
  return {
    on: function () { return !!held; },
    drop: function () { held = null; },
    hold: function (stand, longer) {
      var mine = held = {}, until = Date.now() + HOLD_MS;
      (function again() {
        if (held !== mine) return;
        stand();
        if (typeof requestAnimationFrame === 'function' && (Date.now() < until || (longer && longer()))) requestAnimationFrame(again);
      })();
    },
  };
};

  // Show (src/show.mjs): the round on screen one part at a time, where its post named it.
  var show = (function showClient(page) {
  var root = document.documentElement;
  var opener = document.querySelector('button#show-open');
  var MOST_NAMES = 7;
  var st = null, bars = null, place = page.holdPlace();

  function part(selector) { return bars.querySelector(selector); }
  function steps(hood) { return page.steps(page.blocks(), hood, page.marks); }
  function current() { return st.list[st.at]; }
  function elementOf(step) {
    var section = page.section(st.round);
    return section ? page.block(section, step.block) : null;
  }
  /** A stage's own frame: a strip's pictures may wear the kit too, and scroll with the strip. */
  function frameOf(el) { return el && el.classList.contains('html-block') ? el.querySelector('iframe[data-kit]') : null; }

  function indexOf(list, step) {
    var tests = [
      function (s) { return s.block === step.block && s.step === step.step && s.name === step.name; },
      function (s) { return s.block === step.block && s.name === step.name; },
      function (s) { return s.name === step.name; },
    ];
    for (var t = 0; t < tests.length; t++) {
      for (var i = 0; i < list.length; i++) if (tests[t](list[i])) return i;
    }
    return -1;
  }

  // What stands in the frame now is remembered by the frame itself, its content's name and the
  // step, so a push that changes nothing here leaves the reader's place in a long step alone.
  function tell(again) {
    var step = current(), frame = frameOf(elementOf(step));
    if (!frame || step.step === null) { st.told = null; return; }
    var sha = frame.getAttribute('data-sha'), was = st.told;
    if (!again && was && was.frame === frame && was.sha === sha && was.step === step.step && was.hood === st.hood) return;
    st.told = { frame: frame, sha: sha, step: step.step, hood: st.hood };
    page.post(frame, { type: 'show', step: step.step, hood: st.hood });
  }

  function screens(el) { return current().step === null && el ? page.strip.count(el) : 0; }

  // A block that is no stage scrolls here; a stage scrolls, and fades, in its own frame.
  function fadeFoot(el) {
    if (!el || frameOf(el)) return;
    if (!el.__cbFoot) el.__cbFoot = page.watchEdges(el, true);
    el.__cbFoot();
  }

  function drawBars() {
    var names = part('nav.show-names'), step = current(), el = elementOf(step);
    var count = screens(el), at = count ? page.strip.at(el) : 0;
    names.classList.toggle('show-many', st.list.length > MOST_NAMES);
    page.fillRow(names, st.list.length, st.at, 'step', function (button, i) {
      var name = st.list[i].name;
      button.textContent = name;
      button.title = name;
      button.setAttribute('aria-label', name);
      button.setAttribute('data-at', String(i));
      button.classList.toggle('show-past', i < st.at);
    });
    part('[data-show="back"]').disabled = st.at === 0 && !(count && at > 0);
    part('[data-show="next"]').disabled = st.at === st.list.length - 1 && !(count && at < count - 1);
    var hood = part('[data-show="hood"]');
    hood.hidden = !st.hood && !steps(true).some(function (s) { return s.hood; });
    hood.setAttribute('aria-pressed', st.hood ? 'true' : 'false');
    var said = (st.at + 1) + ' of ' + st.list.length + ': ' + step.name;
    if (part('p.show-said').textContent !== said) part('p.show-said').textContent = said;
  }

  // A strip that stands as a closed row is open while its step is on screen, on every draw: a
  // push draws it again as the reader left it.
  function openRow(el) {
    if (!el || current().step !== null) return;
    var was = page.strip.open(el, true), id = current().block;
    if (was !== null && !(id in st.rows)) st.rows[id] = was;
  }

  function draw() {
    var section = page.section(st.round), el = elementOf(current());
    openRow(el);
    tell(false);
    [].slice.call(section.querySelectorAll('.show-cur')).forEach(function (old) { if (old !== el) old.classList.remove('show-cur'); });
    if (el) el.classList.add('show-cur');
    fadeFoot(el);
    drawBars();
  }

  // The keys are the page's own wherever the focus is: a stage hands over the ones pressed in
  // it. The step has it so that the up and down arrows, Space and Page Down scroll a tall one.
  function focusStep() {
    var el = elementOf(current()), to = frameOf(el) || el;
    if (!to) return;
    if (to === el && !el.hasAttribute('tabindex')) el.setAttribute('tabindex', '-1');
    to.focus({ preventScroll: true });
  }

  /** `from` is where a strip is entered: 'start', 'end', or null to leave its screen. */
  function go(at, from) {
    st.at = Math.max(0, Math.min(st.list.length - 1, at));
    var el = elementOf(current()), count = screens(el);
    if (count && from) {
      var id = current().block;
      if (!(id in st.screens)) st.screens[id] = page.strip.at(el);
      page.strip.show(el, from === 'end' ? count - 1 : 0);
    }
    draw();
    if (el && current().step === null) el.scrollTop = 0;
  }

  // A screen opens on its own top, however far down the one before it stood.
  function newScreen(el) {
    el.scrollTop = 0;
    fadeFoot(el);
    drawBars();
  }

  function walk(by) {
    var el = elementOf(current()), count = screens(el);
    var next = count ? page.strip.at(el) + by : -1;
    if (count && next >= 0 && next < count) { page.strip.show(el, next); newScreen(el); return; }
    if (st.at + by < 0 || st.at + by >= st.list.length) return;
    go(st.at + by, by < 0 ? 'end' : 'start');
  }

  function toggleHood() {
    var all = steps(!st.hood), was = current(), at = -1;
    if (st.hood) {
      at = indexOf(all, was);
      if (at === -1 && st.stood) at = indexOf(all, st.stood);
      if (!all.length) return;
    } else {
      all.forEach(function (s, i) { if (s.hood && at === -1) at = i; });
      if (at === -1) return;
      st.stood = was;
    }
    st.hood = !st.hood;
    st.list = all;
    go(at, null);
  }

  function open() {
    var list = steps(false);
    if (st || !list.length) return;
    place.drop();
    st = { round: page.round(), list: list, at: 0, hood: false, stood: null, told: null, screens: {}, rows: {}, full: false,
      y: window.pageYOffset || 0, comments: page.comments.on() };
    if (st.comments) page.comments.set(false);
    bars = document.createElement('div');
    bars.className = 'show-bars';
    bars.innerHTML = page.bars;
    bars.addEventListener('click', onBars);
    document.body.appendChild(bars);
    document.body.classList.add('showing');
    go(0, 'start');
    focusStep();
    fillScreen();
  }

  function fillScreen() {
    if (typeof root.requestFullscreen !== 'function') return;
    var mine = st, asked = null;
    try { asked = root.requestFullscreen({ navigationUI: 'hide' }); } catch (e) { return; }
    if (asked && asked.then) asked.then(function () { if (st !== mine) leaveScreen(); }, function () {});
  }
  function leaveScreen() {
    if (!document.fullscreenElement || typeof document.exitFullscreen !== 'function') return;
    var left = document.exitFullscreen();
    if (left && left.catch) left.catch(function () {});
  }

  function leave() {
    var was = st, section = page.section(was.round);
    Object.keys(was.screens).forEach(function (id) {
      var el = section && page.block(section, id);
      if (el) page.strip.show(el, was.screens[id]);
    });
    Object.keys(was.rows).forEach(function (id) {
      var el = section && page.block(section, id);
      if (el) page.strip.open(el, was.rows[id]);
    });
    st = null;
    bars.remove();
    bars = null;
    document.body.classList.remove('showing');
    if (section) {
      [].slice.call(section.querySelectorAll('.show-cur')).forEach(function (el) { el.classList.remove('show-cur'); });
      [].slice.call(section.querySelectorAll('iframe[data-kit]')).forEach(function (frame) {
        page.post(frame, { type: 'show', step: null, hood: false });
        page.post(frame, { type: 'height' });
      });
    }
    if (was.comments && !document.body.classList.contains('sent-page')) page.comments.set(true);
    leaveScreen();
    page.left();
    if (page.round() !== was.round) return;
    // The page is back at once, but the window may take a second to leave the full screen and a
    // strip's screens to answer their old width: its place is held until both have.
    place.hold(function () {
      if (typeof window.scrollTo === 'function' && Math.abs((window.pageYOffset || 0) - was.y) >= 1) window.scrollTo({ top: was.y, left: 0, behavior: 'instant' });
    }, function () { return !!document.fullscreenElement; });
    if (!opener) return;
    opener.focus({ preventScroll: true });
    // On a phone the button lives in the corner menu, and the control on screen is the menu's.
    var menu = document.querySelector('button.corner-more-btn');
    if (document.activeElement !== opener && menu) menu.focus({ preventScroll: true });
  }

  function press(key) {
    if (key === 'ArrowRight') walk(1);
    else if (key === 'ArrowLeft') walk(-1);
    else if (key === 't' || key === 'T') toggleHood();
    else if (key === 'Escape') { leave(); return true; }
    else return false;
    focusStep();
    return true;
  }

  function onBars(ev) {
    var button = ev.target && ev.target.closest ? ev.target.closest('button') : null;
    if (!button || button.disabled) return;
    var act = button.getAttribute('data-show');
    if (act === 'leave') { leave(); return; }
    if (act === 'hood') toggleHood();
    else if (act) walk(act === 'back' ? -1 : 1);
    else go(Number(button.getAttribute('data-at')), 'start');
    // A press from the keyboard leaves the focus on the button it was made on.
    if (ev.detail !== 0 || button.disabled) focusStep();
  }

  function refresh() {
    var list = steps(!!st && st.hood);
    if (opener) opener.hidden = !steps(false).length;
    if (!st) return;
    if (page.round() !== st.round || !list.length) { leave(); return; }
    var at = indexOf(list, current());
    st.list = list;
    st.at = at === -1 ? Math.min(st.at, list.length - 1) : at;
    draw();
    // A push that replaced the frame took the focus with it.
    if (document.activeElement === document.body) focusStep();
  }

  if (opener) opener.addEventListener('click', open);
  window.addEventListener('cb-stage-key', function (ev) { if (st) press(ev.detail.key); });
  // A stage says where its parts are only while it shows its whole page, so one heard from
  // the frame on screen is a fresh document that has yet to be told its step.
  window.addEventListener('cb-stage-parts', function (ev) { if (st && st.told && st.told.frame === ev.detail.frame) tell(true); });
  document.addEventListener('click', function (ev) {
    if (st && ev.target && ev.target.closest && ev.target.closest('.strip-step, .strip-jump')) newScreen(elementOf(current()));
  });
  document.addEventListener('fullscreenchange', function () {
    if (!st) return;
    if (document.fullscreenElement) st.full = true;
    else if (st.full) leave();
  });

  return {
    on: function () { return !!st; },
    refresh: refresh,
    key: function (ev) {
      if (!st) return false;
      if (!ev.metaKey && !ev.ctrlKey && !ev.altKey && (!ev.shiftKey || ev.key === 'T') && press(ev.key)) ev.preventDefault();
      return true;
    },
  };
})({
    steps: function showSteps(blocks, hood, marksOf) {
  var steps = [];
  blocks.forEach(function (b) {
    if (b.kind === 'question' || b.kind === 'markdown') return;
    if (b.kind !== 'html') {
      var title = b.title || (b.kind === 'strip' ? 'The screens' : '');
      if (title) steps.push({ block: b.id, name: title, step: null, hood: false });
      return;
    }
    ((marksOf(b.id) || {}).steps || []).forEach(function (s, i) {
      if (s.own || (s.hood && !hood)) return;
      steps.push({ block: b.id, name: s.name, step: i, hood: s.hood });
    });
  });
  return steps;
},
    watchEdges: function watchEdges(box, down) {
  function look() {
    var beyond = down ? box.scrollHeight - box.clientHeight : box.scrollWidth - box.clientWidth;
    var at = down ? box.scrollTop : box.scrollLeft;
    var before = at > 1;
    var after = at < beyond - 1;
    if (beyond > 1 && (before || after)) box.setAttribute('data-more', before && after ? 'both' : before ? 'before' : 'after');
    else box.removeAttribute('data-more');
  }
  (box === document.documentElement ? document : box).addEventListener('scroll', look, { passive: true });
  if (typeof ResizeObserver === 'function') {
    var sizes = new ResizeObserver(look);
    [box].concat([].slice.call(box.children)).forEach(function (el) { sizes.observe(el); });
  }
  look();
  return look;
},
    bars: "<nav class=\"show-names\" aria-label=\"Parts of this page\"></nav>\n<div class=\"show-foot\">\n  <button type=\"button\" class=\"show-key\" data-show=\"leave\" aria-label=\"Leave Show\"><svg viewBox=\"0 0 24 24\" width=\"16\" height=\"16\" fill=\"none\" stroke=\"currentColor\" stroke-width=\"2.3\" stroke-linecap=\"round\" stroke-linejoin=\"round\" aria-hidden=\"true\"><path d=\"M6.5 6.5l11 11M17.5 6.5l-11 11\"/></svg><span class=\"show-word\">Leave</span><kbd>Esc</kbd></button>\n  <span class=\"show-steps\"><button type=\"button\" data-show=\"back\" aria-label=\"Previous\"><svg viewBox=\"0 0 24 24\" width=\"21\" height=\"21\" fill=\"none\" stroke=\"currentColor\" stroke-width=\"2.3\" stroke-linecap=\"round\" stroke-linejoin=\"round\" aria-hidden=\"true\"><path d=\"M14.5 6l-6 6 6 6\"/></svg></button><button type=\"button\" data-show=\"next\" aria-label=\"Next\"><svg viewBox=\"0 0 24 24\" width=\"21\" height=\"21\" fill=\"none\" stroke=\"currentColor\" stroke-width=\"2.3\" stroke-linecap=\"round\" stroke-linejoin=\"round\" aria-hidden=\"true\"><path d=\"M9.5 6l6 6-6 6\"/></svg></button></span>\n  <button type=\"button\" class=\"show-key\" data-show=\"hood\" aria-pressed=\"false\"><span class=\"show-word\">Under the hood</span><kbd>T</kbd></button>\n</div>\n<p class=\"show-said\" role=\"status\"></p>",
    round: function () { return currentRound; },
    blocks: function () { var r = roundEntry(currentRound); return r && r.page ? blocksOfRound(currentRound) : []; },
    marks: stageMarksOf,
    section: roundSectionEl,
    block: findBlockEl,
    post: postToStage,
    strip: {
      count: function (el) { return qsa('.strip-shot', el).length; },
      at: function (el) { return stripView(el).at; },
      show: showStripShot,
      open: openStripRow,
    },
    comments: { on: function () { return commentMode; }, set: setCommentMode },
    left: function () { outline.placed(); readRecast(); },
    fillRow: fillRow,
    holdPlace: holdPlace,
  });

  // The comment box (src/comment-box.mjs).
  var commentBox = (function commentBoxClient(page) {
  var WIDTH = 330, NARROW = 720, LEAST = 240, EDGE = 8, LIP = 5;
  var boxes = [], asks = 0, running = false;

  function idOf(form) { return form.getAttribute('data-block-id'); }
  function fieldOf(form) { return form.querySelector('input[type=text]') || form.querySelector('.comment-close'); }
  function holds(b) { return !b.said && page.holds(b.form); }
  function boxOf(form) { return boxes.filter(function (b) { return b.form === form; })[0] || null; }
  function holdsFocus(form) { var on = document.activeElement; return !!on && !!on.closest && on.closest('.comment-form, .comment-said') === form; }

  function rectOf(el) { return el.getBoundingClientRect(); }
  function cut(a, b) {
    return { left: Math.max(a.left, b.left), top: Math.max(a.top, b.top), right: Math.min(a.right, b.right), bottom: Math.min(a.bottom, b.bottom) };
  }
  function isEmpty(r) { return r.right - r.left < 1 || r.bottom - r.top < 1; }

  function groundOf(section) {
    return { section: section, wrap: section && section.querySelector('.stage-wrap'), frame: section && section.querySelector('.html-stage') };
  }
  /** The block a form stands in, read each time: a box is opened in markup an update brings, whose
   * block and frame may give way to those already on the page. */
  function ground(form) { return groundOf(form.parentElement && form.parentElement.closest('[data-block-id]')); }

  /** A block's mock: its frame's own viewport, or the box a diagram is drawn in. */
  function mockOf(on) {
    if (!on.frame) return rectOf(on.wrap || on.section);
    var r = rectOf(on.frame), x = r.left + on.frame.clientLeft, y = r.top + on.frame.clientTop;
    return { left: x, top: y, right: x + on.frame.clientWidth, bottom: y + on.frame.clientHeight };
  }

  /** Where the part stands in the window, null for the whole mock and for one that is gone. */
  function partOf(b, on, mock) {
    if (b.at.kind === 'block' || b.at.kind === 'lost') return null;
    if (!on.frame) {
      var el = page.element(on.section, b.at);
      return el ? rectOf(el) : null;
    }
    if (!b.box) return null;
    var i = b.inset || { x: 0, y: 0, width: 1, height: 1 };
    var left = mock.left + b.box.left + i.x * b.box.width, top = mock.top + b.box.top + i.y * b.box.height;
    return { left: left, top: top, right: left + i.width * b.box.width, bottom: top + i.height * b.box.height };
  }

  /** The window, less a phone's keyboard. Zoomed by the fingers, Safari's `innerHeight` is what the
   * zoom shows and a rect is still the page's own, so the root says how tall that is, or
   * Chrome's `innerHeight` where its address bar is away. */
  function windowNow() {
    var v = window.visualViewport;
    if (v && Math.abs(v.scale - 1) < 0.01) return { left: 0, top: v.offsetTop, right: document.documentElement.clientWidth, bottom: v.offsetTop + v.height };
    return { left: 0, top: 0, right: document.documentElement.clientWidth, bottom: Math.max(document.documentElement.clientHeight, window.innerHeight) };
  }

  /** What of the mock shows: less what the boxes around it cut off and what lies over the top. */
  function seenOf(on, mock, win, clear) {
    var seen = cut(mock, { left: win.left, top: Math.max(win.top, clear), right: win.right, bottom: win.bottom });
    for (var el = (on.wrap || on.section).parentElement; el && el !== document.body; el = el.parentElement) {
      var style = window.getComputedStyle(el);
      if (style.overflowX !== 'visible' || style.overflowY !== 'visible') seen = cut(seen, rectOf(el));
      if (style.position === 'fixed') break;
    }
    return seen;
  }

  /** The bar that floats over the foot of the window, which the box leaves clear where it can. */
  function footOf(b, win) {
    var foot = win.bottom;
    if (document.body.classList.contains('full-size')) return foot;
    [].forEach.call(document.querySelectorAll('.send-bar, .page-comments'), function (bar) {
      var r = bar.contains(b.form) || bar.classList.contains('send-bar') ? rectOf(bar) : null;
      if (r && !isEmpty(r) && r.top < foot && r.bottom > win.bottom - 40) foot = r.top;
    });
    return foot;
  }

  function set(el, name, value) { if (el.style[name] !== value) el.style[name] = value; }

  function drawMark(b, wrap, mock, part) {
    if (!wrap) return;
    if (!b.marks) {
      b.marks = document.createElement('div');
      b.marks.className = 'comment-marks';
      b.marks.appendChild(document.createElement('div')).className = 'comment-part';
    }
    if (b.marks.parentElement !== wrap) wrap.appendChild(b.marks);
    var over = rectOf(wrap), mark = b.marks.firstElementChild;
    set(b.marks, 'left', mock.left - over.left + 'px');
    set(b.marks, 'top', mock.top - over.top + 'px');
    set(b.marks, 'width', mock.right - mock.left + 'px');
    set(b.marks, 'height', mock.bottom - mock.top + 'px');
    var whole = b.at.kind === 'block', p = whole ? mock : part;
    set(mark, 'display', p ? '' : 'none');
    if (!p) return;
    // Its line stands clear of the part, and at the mock's own edge where the part does.
    var left = p.left >= mock.left ? Math.max(mock.left, p.left - LIP) : p.left - LIP;
    var top = p.top >= mock.top ? Math.max(mock.top, p.top - LIP) : p.top - LIP;
    var right = p.right <= mock.right ? Math.min(mock.right, p.right + LIP) : p.right + LIP;
    var bottom = p.bottom <= mock.bottom ? Math.min(mock.bottom, p.bottom + LIP) : p.bottom + LIP;
    set(mark, 'left', left - mock.left + 'px');
    set(mark, 'top', top - mock.top + 'px');
    set(mark, 'width', right - left + 'px');
    set(mark, 'height', bottom - top + 'px');
  }

  function place(b) {
    var form = b.form;
    if (typeof window.innerHeight !== 'number' || !form.getClientRects || !form.isConnected) return;
    if (form.showPopover) {
      if (!form.hasAttribute('popover')) form.setAttribute('popover', 'manual');
      if (!form.matches(':popover-open')) form.showPopover();
    }
    if (b.marks) set(b.marks, 'display', form.getClientRects().length ? '' : 'none');
    if (!form.getClientRects().length) return;
    var on = ground(form), win = windowNow(), mock = mockOf(on), clear = page.clear(on.wrap || on.section);
    var part = partOf(b, on, mock), seen = seenOf(on, mock, win, clear);
    drawMark(b, on.wrap, mock, part);
    b.away = isEmpty(seen);
    form.classList.toggle('is-away', b.away);
    if (b.away) return;
    var wide = seen.right - seen.left - 2 * EDGE, most = win.right - win.left - 2 * EDGE;
    set(form, 'width', Math.min(most, Math.max(LEAST, win.right - win.left < NARROW ? wide : Math.min(WIDTH, wide))) + 'px');
    var size = form.getBoundingClientRect();
    var room = { left: win.left + EDGE, top: Math.max(win.top, clear) + EDGE, right: win.right - EDGE, bottom: win.bottom - EDGE };
    var foot = footOf(b, win) - EDGE;
    if (foot - room.top >= size.height) room.bottom = Math.min(room.bottom, foot);
    if (room.bottom - room.top < size.height) room.top = win.top + EDGE;
    // Where a part stands is the mock's own word, so where the box fits in the mock it stays there,
    // off the page's controls over and under it, unless it would lie on the part, one that is no
    // more than half of what is seen.
    var inMock = { left: room.left, top: Math.max(room.top, seen.top), right: room.right, bottom: Math.min(room.bottom, seen.bottom) };
    if (!on.frame || inMock.bottom - inMock.top < size.height) inMock = room;
    function beside(what, within, limits) { return page.place(what, within, { width: size.width, height: size.height }, limits); }
    function covers(at, what) { return !isEmpty(cut(what, { left: at.left, top: at.top, right: at.left + size.width, bottom: at.top + size.height })); }
    var to = beside(part, seen, inMock), focused = document.activeElement;
    if (part && covers(to, cut(part, seen)) && 2 * (part.bottom - part.top) <= seen.bottom - seen.top) to = beside(part, seen, room);
    // The Tab key never goes to something left under it: it stands beside that, where there is room.
    if (focused && focused !== document.body && focused.tagName !== 'IFRAME' && !form.contains(focused) && focused.matches(':focus-visible')) {
      var held = rectOf(focused), aside = covers(to, held) ? beside(held, room, room) : to;
      if (!covers(aside, held)) to = aside;
    }
    set(form, 'left', to.left + 'px');
    set(form, 'top', to.top + 'px');
  }

  // Read each frame while one is open: the page, a strip, a mock's own box and a diagram's zoom
  // all move the part, and no one event tells of them all.
  function follow() {
    if (running || typeof requestAnimationFrame !== 'function') return;
    running = true;
    requestAnimationFrame(function step() {
      boxes.slice().forEach(function (b) { if (b.form.isConnected) place(b); else forget(b); });
      running = boxes.length > 0;
      if (running) requestAnimationFrame(step);
    });
  }

  function locate(b) {
    var frame = ground(b.form).frame;
    if (!frame || b.at.kind !== 'dom' || !page.wired(frame)) return;
    page.post(frame, { type: 'locate', requestId: b.ask, refs: [b.at.ref], nodes: b.onNode ? [{ ref: b.at.ref, text: b.onNode.node }] : [] });
  }

  function takeBack(b) {
    var frame = ground(b.form).frame;
    if (frame) page.around(frame, null);
  }

  function aim(b, at, where) {
    b.at = at;
    b.box = where && where.box || null;
    b.inset = where && where.inset || null;
    b.onNode = page.node(idOf(b.form), at);
    b.ask = 'box' + (++asks);
    takeBack(b);
    if (!b.said) page.write(b.form, at, at.kind !== 'block' || b.first.kind !== 'block');
    locate(b);
    place(b);
  }

  function open(form, at, opts) {
    var on = document.activeElement;
    // Of the same block: this form's own, or that of the form an update puts this one in place of.
    var before = boxes.filter(function (b) { return !b.said && !opts.said && idOf(b.form) === idOf(form); })[0];
    var from = before && holdsFocus(before.form) ? before.from : on === document.body ? null : on;
    boxes.slice().forEach(function (b) {
      if (b === before || b.form === form) forget(b);
      else if (!opts.still && !holds(b)) shut(b.form, true);
    });
    var b = { form: form, first: opts.first || at, marks: null, away: false, said: !!opts.said, from: from };
    boxes.push(b);
    form.classList.add('open');
    aim(b, at, opts.place);
    follow();
    var field = fieldOf(form);
    if (opts.focus !== false && field) field.focus({ preventScroll: true });
  }

  function forget(b) {
    boxes = boxes.filter(function (other) { return other !== b; });
    if (b.marks) b.marks.replaceWith();
    takeBack(b);
  }

  function shut(form, quiet) {
    var b = boxOf(form), back = !quiet && holdsFocus(form);
    if (b) forget(b);
    if (b && b.said) form.replaceWith();
    else {
      form.classList.remove('open');
      form.classList.remove('is-away');
      form.removeAttribute('data-editing-id');
      if (form.hasAttribute('popover')) form.removeAttribute('popover');
      page.keep(form);
    }
    if (!back) return;
    var to = b && b.from && (b.from.isConnected !== false ? b.from : page.again(b.from));
    if (to && to.focus) to.focus({ preventScroll: true });
    else if (document.activeElement && document.activeElement.blur) document.activeElement.blur();
  }

  function cancel(form) {
    // Shut first: an emptied form is kept as a draft of nothing only while it is open.
    shut(form);
    page.drop(form);
  }

  function bigger(form) {
    var b = boxOf(form), at = b && b.at;
    if (!b) return;
    var frame = ground(form).frame, graph = b.onNode && b.onNode.graph;
    function to(next, where) { aim(b, next, where); page.keep(form); }
    if (at.kind === 'block') { if (b.first.kind !== 'block') to(b.first); return; }
    if (graph && !page.sent(idOf(form), graph)) { to(page.anchor(Object.assign({}, graph, { sha: at.sha })), { box: b.box }); return; }
    if (!frame || at.kind !== 'dom') { to({ kind: 'block' }); return; }
    ask(at.ref);
    function ask(ref) {
      page.around(frame, ref, function (part) {
        if (!part.whole && page.sent(idOf(form), part)) ask(part.ref);
        else to(page.anchor(part), part);
      });
    }
  }

  function shows(el) {
    if (el.checkVisibility) return el.checkVisibility({ visibilityProperty: true });
    return !document.body.classList.contains('full-size') || !!el.closest('.fs-on');
  }

  return {
    open: open, shut: shut, cancel: cancel,
    about: function (form) {
      var b = boxOf(form);
      return b && { at: b.at, first: b.first !== b.at ? b.first : undefined };
    },
    sees: function (section) {
      var on = groundOf(section), el = on.wrap || section;
      return shows(el) && (typeof window.innerHeight !== 'number' || !isEmpty(seenOf(on, mockOf(on), windowNow(), page.clear(el))));
    },
    escape: function () {
      var shown = boxes.filter(function (b) { return shows(b.form); });
      var b = shown.filter(function (o) { return holdsFocus(o.form); })[0] || shown[shown.length - 1];
      if (!b) return false;
      if (!holds(b)) shut(b.form);
      return true;
    },
    modeOff: function () { boxes.slice().forEach(function (b) { if (!holds(b)) shut(b.form); }); },
    moved: function (frame) { boxes.forEach(function (b) { if (ground(b.form).frame === frame) locate(b); }); },
    positions: function (data, frame) {
      var b = boxes.filter(function (o) { return o.ask === data.requestId && ground(o.form).frame === frame; })[0];
      if (!b) return false;
      b.box = page.usable(Object.prototype.hasOwnProperty.call(data.positions, b.at.ref) ? data.positions[b.at.ref] : null);
      var node = b.onNode && Array.isArray(data.nodes) ? page.usable(data.nodes[0]) : null;
      if (node) b.inset = page.inset(b.box, node);
      place(b);
      return true;
    },
    raise: function () {
      boxes.forEach(function (b) {
        if (!b.form.hidePopover || !b.form.isConnected || !b.form.matches(':popover-open')) return;
        var on = holdsFocus(b.form) ? document.activeElement : null;
        b.form.hidePopover();
        place(b);
        if (on) on.focus({ preventScroll: true });
      });
    },
    wire: function (form) {
      var step = form.querySelector('.comment-bigger'), no = form.querySelector('.comment-cancel');
      // A press on it leaves the focus in the field, and a phone's keyboard up.
      step.addEventListener('mousedown', function (ev) { ev.preventDefault(); });
      step.addEventListener('click', function () { bigger(form); });
      no.addEventListener('click', function () { cancel(form); });
      // Reached by Tab or typed in while its mock is out of view, it comes back with the mock.
      function back() {
        var b = boxOf(form), on = ground(form);
        if (b && b.away) (on.wrap || on.section).scrollIntoView({ block: 'nearest', behavior: 'instant' });
      }
      form.addEventListener('focusin', back);
      form.addEventListener('input', back);
    },
  };
})({
    place: function placeBox(part, seen, size, room) {
  var GAP = 10, EDGE = 8, ASIDE = 14, FAR = 260;
  function within(v, low, high) { return Math.max(low, Math.min(v, high)); }
  var minX = Math.max(room.left, Math.min(seen.left + EDGE, room.right - size.width));
  var maxX = Math.max(minX, Math.min(seen.right - EDGE, room.right) - size.width);
  var minY = room.top, maxY = Math.max(minY, room.bottom - size.height);
  function at(left, top) { return { left: Math.round(within(left, minX, maxX)), top: Math.round(within(top, minY, maxY)) }; }
  var inside = at(maxX, Math.min(seen.bottom, room.bottom) - size.height - GAP);
  if (!part && seen.bottom - seen.top >= size.height + 2 * GAP) return inside;
  var p = part || seen;
  var v = { left: Math.max(p.left, seen.left), top: Math.max(p.top, seen.top), right: Math.min(p.right, seen.right), bottom: Math.min(p.bottom, seen.bottom) };
  var left = v.left + Math.max(0, Math.min(v.right - v.left, FAR)) + ASIDE;
  if (v.right < v.left || v.bottom < v.top) {
    return at(left, p.bottom < seen.top ? seen.top : p.top > seen.bottom ? seen.bottom - size.height : p.top);
  }
  if (v.bottom + GAP <= maxY) return at(left, v.bottom + GAP);
  if (v.top - GAP - size.height >= minY) return at(left, v.top - GAP - size.height);
  if (v.right + GAP <= maxX) return at(v.right + GAP, v.top);
  if (v.left - GAP - size.width >= minX) return at(v.left - GAP - size.width, v.top);
  return inside;
},
    write: aimCommentForm,
    keep: keepCommentForm,
    holds: holdsComment,
    drop: dropComment,
    element: partOnPage,
    around: askAround,
    anchor: anchorOf,
    node: onNode,
    sent: function (blockId, part) { return isSentAnchor(blockId, { kind: 'dom', ref: part.ref, hint: part.hint }, part.part); },
    post: postToStage,
    wired: isWiredStage,
    usable: usableBox,
    inset: insetIn,
    // A comment's entry in the list is drawn anew with every change to the queue.
    again: function (el) {
      var item = el.closest('.comment-item'), id = item && item.getAttribute('data-pending-id');
      return id && document.querySelector('.comment-item[data-pending-id="' + id + '"] .comment-anchor');
    },
    clear: function (el) {
      var over = full.on() && el.closest('.fs-on');
      return over ? over.getBoundingClientRect().top : clearOver(el);
    },
  });

  // Full size (src/full-size.mjs): a question's pictures, a strip's screens or a picture
  // standing alone over the window.
  var full = (function fullSizeClient(page) {
  var JUMP_MS = 900, STEERED_MS = 600, NEAR = 60, AIR = 12;
  var st = null, bars = null;
  var place = page.holdPlace(function (ev) { if (st && ev.key !== 'Escape') st.partUntil = 0; });

  function all(sel, from) { return [].slice.call(from.querySelectorAll(sel)); }
  function isStrip(host) { return host.classList.contains('strip-block'); }
  /** Whether `host` is a mock or a diagram standing alone: the one picture there is, and the box
   * that holds it. */
  function isAlone(host) { return ['html-block', 'mermaid-block'].some(function (c) { return host.classList.contains(c); }); }
  /** What is open, as the page has it now: null once an amend took it or the last of its pictures. */
  function hostNow() {
    var host = page.block(st.id);
    return host && bodyOf(host) && picturesOf(host).length ? host : null;
  }
  function bodyOf(host) { return isAlone(host) ? host : host.querySelector(isStrip(host) ? '.strip-row' : '.ask-pictures'); }
  function textOf(el) { return el ? el.textContent.replace(/\s+/g, ' ').trim() : ''; }

  /** What there is to look at, in order: `{ name, el }`. */
  function picturesOf(host) {
    if (isAlone(host)) return [{ name: textOf(host.querySelector('.card-title')) || 'Picture', el: host }];
    var strip = isStrip(host);
    return all(strip ? '.strip-shot' : '.ask-picture', bodyOf(host)).map(function (el, i) {
      return { name: textOf(el.querySelector(strip ? '.strip-shot-title' : '.ask-picture-name')) || 'Screen ' + (i + 1), el: el };
    });
  }
  function atOf(host) {
    if (isStrip(host)) return page.strip.at(host);
    var on = 0;
    picturesOf(host).forEach(function (p, i) { if (p.el.classList.contains('is-shown')) on = i; });
    return on;
  }
  function inView(host) { return picturesOf(host)[atOf(host)].el; }

  /** The block a picture is, when it is a mock or a diagram; null for text, code, an image and
   * a question. */
  function drawnIn(el) {
    if (isAlone(el)) return el;
    return el.querySelector('.question-block') ? null : el.querySelector('.html-block, .mermaid-block');
  }
  function frameOf(el) { var block = drawnIn(el); return block ? block.querySelector('iframe.html-stage') : null; }
  /** What scrolls the picture `el`, null for a mock beside a question, which scrolls itself. */
  function scrollerOf(host, el) { return isStrip(host) ? bodyOf(host) : frameOf(el) ? null : el; }

  /** The parts of the picture `el`: `{ name, top }`, `top` how far under the top of what is in
   * view each stands. A mock names its own (src/stage-marks.mjs), by its headings where it
   * marks none; any other picture has the headings of its text. */
  function partsOf(host, el) {
    var frame = frameOf(el), scroller = scrollerOf(host, el);
    if (!frame) {
      return drawnIn(el) ? [] : all('h1, h2, h3', el).filter(textOf).map(function (h) {
        return { name: textOf(h), top: h.getBoundingClientRect().top - scroller.getBoundingClientRect().top };
      });
    }
    var said = frame.__cbStageParts || { parts: [] };
    var of = said.parts.length ? 'parts' : 'headings';
    var from = scroller ? frame.getBoundingClientRect().top - scroller.getBoundingClientRect().top : -(frame.__cbStageTop || 0);
    return (said[of] || []).map(function (p, i) { return { name: p.name, top: from + p.top, seen: p.height > 0, of: of, at: i }; })
      .filter(function (p) { return p.seen; });
  }
  /** The part the reader stands in: the last one gone to, until they scroll on their own, and
   * the first at the very top, however close the second stands to it. */
  function partAt(host, el, parts) {
    if (st.part !== null && Date.now() < st.partUntil) return Math.min(st.part, parts.length - 1);
    var scroller = scrollerOf(host, el), on = 0;
    if ((scroller ? scroller.scrollTop : frameOf(el).__cbStageTop) > 0) parts.forEach(function (p, i) { if (p.top <= NEAR) on = i; });
    st.part = on;
    return on;
  }

  /** Goes to part `i`, `now` without the way there. */
  function goToPart(i, now) {
    var host = hostNow(), el = inView(host), part = partsOf(host, el)[i];
    if (!part) return;
    st.part = i;
    st.moved = true;
    st.partUntil = Date.now() + JUMP_MS;
    place.drop();
    var scroller = scrollerOf(host, el);
    if (scroller) scroller.scrollTo({ top: scroller.scrollTop + part.top - AIR, behavior: now ? 'instant' : 'smooth' });
    else page.post(frameOf(el), { type: 'part', of: part.of, at: part.at, now: !!now });
    drawParts();
  }

  /** One button per name in `row`, the one at `at` the current one. */
  function drawRow(row, names, at, attr) {
    page.fillRow(row, names.length, at, 'true', function (button, i) {
      if (button.textContent !== names[i]) button.textContent = names[i];
      button.title = names[i];
      button.setAttribute(attr, String(i));
    });
  }

  function drawParts() {
    var host = hostNow(), el = inView(host), parts = partsOf(host, el);
    var many = parts.length > 1;
    document.body.classList.toggle('fs-has-parts', many);
    drawRow(bars.querySelector('.fs-parts'), many ? parts.map(function (p) { return p.name; }) : [], many ? partAt(host, el, parts) : -1, 'data-fs-part');
  }

  function act(name) { return bars.querySelector('[data-fs="' + name + '"]'); }

  function draw() {
    var host = st && hostNow();
    if (!host) return;
    var pictures = picturesOf(host), at = atOf(host), el = pictures[at].el, block = drawnIn(el);
    var alone = isAlone(host);
    var title = alone ? '' : textOf(host.querySelector(isStrip(host) ? '.card-title' : '.question-prompt')) || 'The screens';
    act('back').querySelector('span').textContent = title || 'Back';
    act('back').setAttribute('aria-label', title ? 'Back to ' + title : 'Back');
    bars.querySelector('.fs-names').hidden = alone;
    drawRow(bars.querySelector('.fs-names'), pictures.map(function (p) { return p.name; }), at, 'data-fs-picture');
    var before = isStrip(host) && el.querySelector('.strip-before');
    act('before').hidden = !before;
    if (before) act('before').setAttribute('aria-expanded', before.open ? 'true' : 'false');
    act('comment').hidden = !block || !page.comments.can();
    act('comment').setAttribute('aria-pressed', page.comments.on() ? 'true' : 'false');
    act('download').hidden = !block || !page.download;
    var option = page.option(el), pick = act('pick');
    pick.hidden = !option || option.disabled;
    if (!pick.hidden) {
      var picked = option.classList.contains('selected');
      pick.querySelector('span').textContent = (!picked ? 'Pick ' : option.classList.contains('choice-multi') ? 'Unpick ' : 'Picked ') + option.getAttribute('data-choice');
    }
    var said = (at + 1) + ' of ' + pictures.length + ': ' + pictures[at].name;
    if (bars.querySelector('.fs-said').textContent !== said) bars.querySelector('.fs-said').textContent = said;
    drawParts();
  }

  /** Puts the picture in view on the whole window, in whatever elements the page has now. */
  function mount() {
    var host = hostNow(), body = bodyOf(host), el = inView(host), frame = frameOf(el);
    all('.fs-on', document).forEach(function (old) { if (old !== body) lower(old); });
    if (!body.classList.contains('fs-on')) {
      if (isStrip(host)) host.style.minHeight = host.getBoundingClientRect().height + 'px';
      if (isAlone(host)) keepSpot(host);
      body.classList.add('fs-on');
      body.classList.toggle('fs-alone', isAlone(host));
      body.setAttribute('popover', 'manual');
      if (body.showPopover) body.showPopover();
      body.addEventListener('scroll', placed, true);
    }
    var zoom = bars.querySelector('.fs-zoom'), block = drawnIn(el);
    var controls = page.diagram(block && block.querySelector('pre.mermaid svg') ? block : null);
    if (controls && controls.parentElement !== zoom) zoom.appendChild(controls);
    if (frame) page.post(frame, { type: 'full', on: true });
  }
  // What stands where a picture standing alone stood, so nothing under it moves: a mock that
  // slid into the window would lay itself out and say so.
  var spot = null;
  function keepSpot(host) {
    // An amend put another element where the one it stood in for was.
    if (spot) spot.remove();
    spot = document.createElement('div');
    spot.style.height = host.getBoundingClientRect().height + 'px';
    spot.style.margin = window.getComputedStyle ? window.getComputedStyle(host).margin || '' : '';
    host.parentElement.insertBefore(spot, host);
  }
  function lower(body) {
    if (spot) { spot.remove(); spot = null; }
    body.removeEventListener('scroll', placed, true);
    body.classList.remove('fs-on');
    body.classList.remove('fs-alone');
    body.removeAttribute('popover');
    if (body.parentElement) body.parentElement.style.minHeight = '';
  }

  // The keys are heard wherever the focus is: a mock hands over the ones pressed in it. The
  // picture has it, so Space and Page Down scroll it.
  function focusPicture() {
    var host = hostNow(), el = inView(host), frame = frameOf(el);
    var to = frame && page.wired(frame) ? frame : scrollerOf(host, el) || el;
    if (to !== frame && !to.hasAttribute('tabindex')) to.setAttribute('tabindex', '-1');
    to.focus({ preventScroll: true });
  }

  /** How far into the screen `el` the point `y` of the window is, 0 to 1. */
  function share(el, y) {
    var box = el.getBoundingClientRect();
    return box.height > 0 ? Math.max(0, Math.min(1, (y - box.top) / box.height)) : 0;
  }

  function see(i) {
    var host = hostNow(), pictures = picturesOf(host);
    if (i === atOf(host) || !pictures[i]) return;
    place.drop();
    st.part = null;
    if (page.download) page.download(act('download'), null);
    if (isStrip(host)) { page.strip.show(host, i); bodyOf(host).scrollTop = 0; } else page.see(host, pictures[i].el);
    mount();
    draw();
  }

  function open(host, btn, el) {
    if (st || page.blocked() || !bodyOf(host) || !picturesOf(host).length) return;
    var strip = isStrip(host), shot = inView(host);
    var share0 = strip ? share(shot, page.strip.clear(host)) : 0;
    st = { id: host.getAttribute('data-block-id'), round: page.round(), y: window.pageYOffset || 0, btn: strip ? null : btn,
      part: null, partUntil: 0, pickFrom: 0, shot: strip ? atOf(host) : 0, moved: false };
    bars = document.createElement('div');
    bars.className = 'fs-bars';
    bars.innerHTML = page.bars;
    bars.addEventListener('click', onBars);
    document.body.appendChild(bars);
    document.body.classList.add('full-size');
    document.body.classList.toggle('fs-lone', isAlone(host));
    mount();
    draw();
    focusPicture();
    page.placed(host);
    if (!strip) return;
    var body = bodyOf(host), before = el && el.closest('.strip-before');
    // A strip's screens take another height when their width changes, a moment later.
    place.hold(function () {
      body.scrollTop = before ? body.scrollTop + before.getBoundingClientRect().top - body.getBoundingClientRect().top - AIR
        : share0 * shot.getBoundingClientRect().height;
    });
  }

  function leave() {
    var was = st, host = hostNow();
    // Left on the way to a part, the picture comes back at that part and not halfway.
    if (host && st.part !== null && Date.now() < st.partUntil) goToPart(st.part, true);
    var strip = !!host && isStrip(host), shot = strip ? inView(host) : null;
    var body = host && bodyOf(host);
    var depth = strip ? share(shot, body.getBoundingClientRect().top) : 0;
    var frame = host && inView(host) ? frameOf(inView(host)) : null;
    page.diagram(null);
    st = null;
    place.drop();
    bars.remove();
    bars = null;
    document.body.classList.remove('full-size');
    document.body.classList.remove('fs-has-parts');
    document.body.classList.remove('fs-lone');
    all('.fs-on', document).forEach(lower);
    if (host) all('iframe.html-stage', body).forEach(function (f) { page.post(f, { type: 'full', on: false }); });
    if (frame) page.post(frame, { type: 'height' });
    page.left();
    if (page.round() !== was.round) return;
    if (host) page.placed(host);
    var back = strip && (was.moved || atOf(host) !== was.shot);
    place.hold(function () {
      if (typeof window.scrollTo !== 'function') return;
      var y = was.y;
      if (back) {
        var box = shot.getBoundingClientRect();
        y = (window.pageYOffset || 0) + box.top + depth * box.height - page.strip.clear(host);
      }
      if (Math.abs((window.pageYOffset || 0) - y) >= 1) window.scrollTo({ top: Math.max(0, y), left: 0, behavior: 'instant' });
    });
    var to = host && (strip ? host : host.querySelector('.ask-full, .pull-out'));
    if (to) to.focus({ preventScroll: true });
  }

  function press(key) {
    var host = hostNow(), count = picturesOf(host).length;
    if (key === 'Escape') { if (!page.escape()) leave(); return true; }
    if (key === 'ArrowLeft' || key === 'ArrowRight') {
      see((atOf(host) + (key === 'ArrowLeft' ? count - 1 : 1)) % count);
      focusPicture();
      return true;
    }
    if (key !== 'ArrowUp' && key !== 'ArrowDown') return false;
    var parts = partsOf(host, inView(host));
    if (parts.length < 2) return false;
    goToPart(Math.max(0, Math.min(parts.length - 1, (st.part || 0) + (key === 'ArrowUp' ? -1 : 1))));
    return true;
  }

  function onBars(ev) {
    var button = ev.target && ev.target.closest ? ev.target.closest('button') : null;
    if (!button || button.disabled) return;
    var host = hostNow(), el = inView(host), name = button.getAttribute('data-fs');
    if (button.hasAttribute('data-fs-picture')) see(Number(button.getAttribute('data-fs-picture')));
    else if (button.hasAttribute('data-fs-part')) goToPart(Number(button.getAttribute('data-fs-part')));
    else if (name === 'back') { leave(); return; }
    else if (name === 'pick' && Date.now() < st.pickFrom) return;
    else if (name === 'pick') { page.pick(page.option(el)); leave(); return; }
    else if (name === 'comment') page.comments.press(ev.detail === 0, drawnIn(el));
    else if (name === 'download') { if (page.download) page.download(button, drawnIn(el)); return; }
    else if (name === 'before') {
      var before = el.querySelector('.strip-before'), body = bodyOf(host);
      before.open = !before.open;
      st.moved = true;
      place.hold(function () { body.scrollTop = before.open ? body.scrollTop + before.getBoundingClientRect().top - body.getBoundingClientRect().top - AIR : 0; });
      draw();
    } else return;
    // A press from the keyboard leaves the focus on the button it was made on.
    if (ev.detail !== 0) focusPicture();
  }

  function placed(ev) {
    if (!st) return;
    if (ev && !place.on()) st.moved = true;
    drawParts();
  }

  function refresh() {
    if (!st) return;
    var host = hostNow();
    if (page.round() !== st.round || !host) { leave(); return; }
    mount();
    draw();
    // A push that replaced the picture took the focus with it.
    if (document.activeElement === document.body) focusPicture();
  }

  // A mock's own script can send a key too, as the pointer comes down on Pick: that press must
  // not pick the picture the key brought in.
  window.addEventListener('cb-stage-key', function (ev) {
    if (!st) return;
    if (ev.detail.key === 'ArrowLeft' || ev.detail.key === 'ArrowRight') st.pickFrom = Date.now() + STEERED_MS;
    press(ev.detail.key);
  });
  // Heard from a fresh document too, which has yet to be told it is at full size.
  window.addEventListener('cb-stage-parts', function (ev) {
    if (!st || frameOf(inView(hostNow())) !== ev.detail.frame) return;
    page.post(ev.detail.frame, { type: 'full', on: true });
    drawParts();
  });

  return {
    on: function () { return !!st; },
    leave: function () { if (st) leave(); },
    open: open, refresh: refresh, draw: draw, placed: placed,
    key: function (ev) {
      if (!st) return false;
      if (ev.metaKey || ev.ctrlKey || ev.altKey || ev.shiftKey) return true;
      var at = ev.target;
      var typing = at && at.closest && at.closest('input, textarea, select, [contenteditable]');
      if ((!typing || ev.key === 'Escape') && press(ev.key)) ev.preventDefault();
      return true;
    },
  };
})({
    bars: "<div class=\"fs-bar\" role=\"toolbar\" aria-label=\"Full size\">\n  <button type=\"button\" class=\"fs-back\" data-fs=\"back\" title=\"Back (Esc)\"><svg viewBox=\"0 0 24 24\" width=\"17\" height=\"17\" fill=\"none\" stroke=\"currentColor\" stroke-width=\"2.3\" stroke-linecap=\"round\" stroke-linejoin=\"round\" aria-hidden=\"true\"><path d=\"M14.5 6l-6 6 6 6\"/></svg><span></span></button>\n  <nav class=\"fs-names\" aria-label=\"Pictures\"></nav>\n  <span class=\"fs-tools\"><span class=\"fs-zoom\"></span><button type=\"button\" class=\"fs-tool\" data-fs=\"before\" aria-label=\"Before\" title=\"Before\" aria-expanded=\"false\"><svg viewBox=\"0 0 24 24\" width=\"17\" height=\"17\" fill=\"none\" stroke=\"currentColor\" stroke-width=\"2.3\" stroke-linecap=\"round\" stroke-linejoin=\"round\" aria-hidden=\"true\"><path d=\"M4.5 12a7.5 7.5 0 1 0 2.4-5.5M4.5 4v4.5H9\"/></svg><span>Before</span></button><button type=\"button\" class=\"fs-tool\" data-fs=\"comment\" aria-label=\"Comment\" title=\"Comment\" aria-pressed=\"false\"><svg viewBox=\"0 0 24 24\" width=\"17\" height=\"17\" fill=\"none\" stroke=\"currentColor\" stroke-width=\"2.3\" stroke-linecap=\"round\" stroke-linejoin=\"round\" aria-hidden=\"true\"><path d=\"M21 15a2 2 0 0 1-2 2H7l-4 4V5a2 2 0 0 1 2-2h14a2 2 0 0 1 2 2z\"/></svg><span>Comment</span></button><button type=\"button\" class=\"fs-tool\" data-fs=\"download\" aria-label=\"Download\" title=\"Download\"><svg viewBox=\"0 0 24 24\" width=\"17\" height=\"17\" fill=\"none\" stroke=\"currentColor\" stroke-width=\"2.3\" stroke-linecap=\"round\" stroke-linejoin=\"round\" aria-hidden=\"true\"><path d=\"M12 4v11M7 10.5l5 5 5-5M5 20h14\"/></svg><span>Download</span></button></span>\n  <button type=\"button\" class=\"fs-pick\" data-fs=\"pick\"><svg viewBox=\"0 0 24 24\" width=\"17\" height=\"17\" fill=\"none\" stroke=\"currentColor\" stroke-width=\"2.3\" stroke-linecap=\"round\" stroke-linejoin=\"round\" aria-hidden=\"true\"><path d=\"M5 12.5l4.5 4.5L19 7.5\"/></svg><span></span></button>\n</div>\n<nav class=\"fs-parts\" aria-label=\"Parts of this picture\"></nav>\n<p class=\"fs-said\" role=\"status\"></p>",
    round: function () { return currentRound; },
    block: function (id) { return drawnBlock(id, roundSectionEl(currentRound)); },
    blocked: function () { return show.on(); },
    escape: function () { return commentBox.escape(); },
    see: function (question, picture) { askPage.see(question, picture); },
    strip: {
      at: function (el) { return stripView(el).at; },
      show: showStripShot,
      clear: clearOver,
    },
    post: postToStage,
    wired: isWiredStage,
    diagram: diagramAtFullSize,
    comments: {
      can: function () {
        var cls = document.body.classList;
        return !readonly && !cls.contains('sent-page') && !cls.contains('round-uncommentable');
      },
      on: function () { return commentMode; },
      press: pressComment,
    },
    option: optionOfPicture,
    pick: function (btn) { if (btn.classList.contains('choice-variant')) selectVariant(btn); else if (btn.classList.contains('choice-multi')) toggleMulti(btn); else selectSingle(btn); },
    download: readonly ? null : function (btn, block) {
      if (!block) { sayByDownload(btn, null); return; }
      var diagram = block.querySelector('pre.mermaid');
      lensDownload(btn, block, diagram || block.querySelector('.stage-wrap'), diagram ? 'diagram' : 'mock', block.getAttribute('data-block-id'));
    },
    placed: function (host) {
      commentBox.raise();
      fillHeldStages();
      groundStripBars();
      qsa('.html-stage', host).forEach(tellStageFit);
      qsa('.html-stage', host).forEach(relocateStagePins);
      qsa('.mermaid-block', host).forEach(function (section) {
        var layer = section.querySelector('.pin-layer');
        if (layer) renderMermaidPins(section.getAttribute('data-block-id'), section.querySelector('pre.mermaid svg'), layer, section);
      });
    },
    left: readRecast,
    fillRow: fillRow,
    holdPlace: holdPlace,
  });

  // --- wiring, factored so it can run once at hydrate (root = document) and again
  // on just a freshly-inserted subtree after an SSE push (see applyRoundPush below)
  // -- an already-wired, already-filled-in element is never touched twice. ---------

  function wireRoot(root) {

  qsa('.strip-block', root).forEach(markStripViewing);
  markCommentPlaces(root);

  qsa('.choice-single', root).forEach(function (btn) {
    if (selections[btn.getAttribute('data-question-id')] === btn.getAttribute('data-choice')) btn.classList.add('selected');
    btn.addEventListener('click', function () { selectSingle(btn); });
  });

  qsa('.choice-multi', root).forEach(function (btn) {
    var qid = btn.getAttribute('data-question-id');
    var choice = btn.getAttribute('data-choice');
    if (!Array.isArray(selections[qid])) selections[qid] = [];
    if (selections[qid].indexOf(choice) !== -1) btn.classList.add('selected');
    btn.addEventListener('click', function () { toggleMulti(btn); });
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
      // Its picture is over the window (src/full-size.mjs), where Pick alone picks.
      if (full.on()) return;
      // A click landing on interactive chrome nested inside this option's OWN
      // rendered block (its comment button/form, a nested defer button, an
      // inline markdown anchor button, an existing comment-list entry, ...)
      // keeps its own meaning -- selecting the variant is this card's own
      // affordance, not a replacement for the content's.
      if (ev.target !== card && ev.target.closest
        && ev.target.closest('button, textarea, input, a, summary, .comment-form, .comment-said, .comment-item')) return;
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
      if (readonly || ev.target.tagName !== 'LI') return;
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
        if (readonly) return;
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
      updateQuestionsLeftPill();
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
      if (readonly) return;
      deferred[qid] = !deferred[qid];
      btn.classList.toggle('active', !!deferred[qid]);
      drafts.keep('defer', qid, deferred[qid]);
      updateQuestionsLeftPill();
      reportActivity(btn);
    });
  });

  qsa('.comment-btn', root).forEach(function (btn) {
    drawCommentBtn(btn);
    btn.addEventListener('click', function (ev) {
      if (!readonly) pressComment(ev.detail === 0, blockOfCommentBtn(btn));
    });
  });

  qsa('.comment-form', root).forEach(function (form) {
    var field = form.querySelector('input[type=text]');
    var draft = formDrafts[form.getAttribute('data-block-id')];
    if (draft && field && !field.disabled) {
      var queued = pendingComments.some(function (c) { return c.id === draft.editing; });
      field.value = draft.text;
      setEditing(form, queued ? draft.editing : null);
      commentBox.open(form, anchorOf(draft), { first: draft.first && anchorOf(draft.first), still: true, focus: false });
    }
    commentBox.wire(form);
    form.querySelector('.comment-remove').addEventListener('click', function () {
      if (!readonly) deleteQueued(Number(form.getAttribute('data-editing-id')));
    });
    if (field) field.addEventListener('input', function () { if (!readonly) keepCommentForm(form); });
    form.addEventListener('submit', function (ev) {
      if (ev) ev.preventDefault();
      if (readonly) return;
      var about = commentBox.about(form);
      addComment(form, about ? about.at : { kind: 'block' });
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
  // same carve-out '.card-head' gets.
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
  // sandboxed with no allow-scripts, as tall as the stage last reported itself,
  // its diagrams drawn in it first. A named round's stage is written into the file
  // itself, its graphs drawn every way its page draws them (kitStage). The file's
  // own policy admits no script at all. It opens in the theme the page is read in;
  // paper is light, so out of a dark page each diagram is drawn for both.
  //
  // A mock saved alone, from its Pull-out or as the one mock of a round drawn
  // full page, is the mock's own page instead (downloadMock): its source as its
  // stage holds it, its scripts kept, under a policy that admits no file on the
  // reader's disk, with the diagram library's text written in where the mock
  // draws a diagram.
  var EXPORT_CSS = "\nbody.round-export { min-height: 0; padding: 40px 24px; background: var(--bg); -webkit-print-color-adjust: exact; print-color-adjust: exact; }\nbody.round-export::before { display: none; }\n.export-doc { max-width: 1065px; margin: 0 auto; }\n.export-head { padding-bottom: 20px; border-bottom: 1px solid var(--hairline-2); margin-bottom: 28px; }\n.export-from { font-size: 11px; font-weight: 600; letter-spacing: 0.1em; text-transform: uppercase; color: var(--muted); margin-bottom: 10px; }\n.export-title { font-size: 22px; font-weight: 650; margin: 0 0 6px; letter-spacing: -0.01em; }\n.export-meta { font-size: 13px; color: var(--muted); display: flex; gap: 14px; flex-wrap: wrap; }\n.export-meta b { color: var(--ink-2); font-weight: 600; }\n.export-section { font-size: 15px; font-weight: 650; margin: 36px 0 14px; display: flex; align-items: center; gap: 10px; break-after: avoid; }\n.export-section::after { content: \"\"; flex: 1; height: 1px; background: var(--hairline-2); }\n.export-decisions { width: 100%; border-collapse: separate; border-spacing: 0; table-layout: fixed; font-size: 13px;\n  background: var(--panel); border: 1px solid var(--hairline); border-radius: var(--r-card); overflow: hidden; }\n.export-decisions th, .export-decisions td { text-align: left; vertical-align: top; padding: 12px 16px; border-bottom: 1px solid var(--hairline); overflow-wrap: anywhere; }\n.export-decisions tr:last-child td { border-bottom: none; }\n.export-decisions th { background: var(--panel-2); font-size: 11px; font-weight: 600; letter-spacing: 0.06em; text-transform: uppercase; color: var(--muted); }\n.export-decisions th:first-child { width: 40%; }\n.export-q { color: var(--ink-2); }\n.export-pick { font-weight: 650; color: var(--ink); white-space: pre-wrap; }\n.export-note { color: var(--muted); font-style: italic; white-space: pre-wrap; }\n.export-empty { color: var(--muted); }\n.export-round { gap: 16px; }\n.export-round .round-history .block, .export-round .block { background: var(--panel); }\n.export-round .folded > .fold-body { max-height: none; overflow: visible; -webkit-mask-image: none; mask-image: none; }\n.export-round .card-choice { cursor: default; opacity: 1; }\n.export-round .opt-check { display: none; }\n.export-round .card-choice.selected, .export-round .variant-card.selected { border-color: var(--good); background: var(--good-soft); box-shadow: inset 3px 0 0 var(--good); }\n.export-round .card-choice.selected .opt-label::before, .export-round .variant-card.selected .opt-label::before { content: \"\\2713  \"; color: var(--good); }\n.export-unsent-note { margin: 0 0 24px; padding: 10px 14px; font-size: 13.5px; color: var(--ink); background: var(--panel-2);\n  border: 1.5px solid var(--ink-2); border-radius: var(--r-md); }\n.export-unsent .card-choice.selected, .export-unsent .variant-card.selected { border: 1px dashed var(--ink-2); background: var(--panel-2); box-shadow: none; }\n.export-unsent .card-choice.selected .opt-label::before, .export-unsent .variant-card.selected .opt-label::before { color: var(--ink-2); }\n.export-unsent .card-choice.selected .opt-label::after, .export-unsent .variant-card.selected .opt-label::after { content: \" \\00b7  picked, unsent\"; white-space: pre;\n  font-weight: 500; color: var(--muted); }\n.export-unsent .answer-status[data-status] { background: var(--panel-2); color: var(--muted); }\n.export-unsent .answer-status[data-status]::after { content: \", unsent\"; }\n.export-round .export-text { white-space: pre-wrap; font-size: 13px; color: var(--ink); background: var(--panel-2); border: 1px solid var(--hairline);\n  border-radius: var(--r-md); padding: 12px 14px; }\n.export-round .export-note-box { font-size: 12.5px; color: var(--ink-2); background: var(--accent-soft); border: 1px solid var(--hairline);\n  border-radius: var(--r-sm); padding: 8px 12px; white-space: pre-wrap; }\n.export-round .export-note-tag { display: block; font-weight: 650; font-size: 10.5px; letter-spacing: 0.06em; text-transform: uppercase; color: var(--muted); margin-bottom: 3px; }\n.export-round .html-stage { max-height: none; }\n.export-round .export-missing { color: var(--muted); font-style: italic; font-size: 12.5px; }\n.export-round .comment-list { display: block; }\n.export-round .ask-question .options, .export-round .ask-question .rank-list, .export-round .ask-question .export-text { margin-top: var(--space-3); }\n.export-round .note-field { margin-top: var(--space-3); }\n.export-round pre:not(.mermaid) { height: auto !important; max-height: none; resize: none; }\n.on-paper { display: none; }\nbody.round-export:has(.export-named)::before { display: block; }\n.export-named { max-width: 1100px; }\n.export-named .export-head { display: flex; flex-wrap: wrap; align-items: baseline; gap: 2px 14px; margin: 0 0 8px; padding: 0 0 12px; font-size: 13px; }\n.export-named .export-from { margin: 0; }\n.export-named .export-title { margin: 0; font-size: 13px; font-weight: 600; letter-spacing: 0; color: var(--ink-2); }\n.export-round.round-named { margin-inline: 0; gap: 0; }\n.export-round.round-named .block { background: none; }\n/* a stage's own rules cannot reach this far out, so what it draws stays inside its place */\n.export-named .stage-wrap:has(> .kit-page) { contain: layout; overflow: clip; }\n@media (max-width: 620px) { body.round-export { padding: 24px 16px; } body.round-export:has(.export-named) { padding-inline: 0; } .export-named > :not(.export-round) { margin-inline: 20px; } }\n@media print {\n:root[data-theme=\"dark\"] {\n  color-scheme: light;\n  --bg: #eef1f7;\n  --bg-tint: #f7f9fc;\n  --panel: #ffffff;\n  --panel-2: #f5f6fb;\n  --panel-3: #e2e6f0;\n  --scrollbar-hover: #c9d0e2;\n  --history-bg: rgba(255, 255, 255, 0.55);\n  --stage-bg: #e6e8ee;\n  --bg-fade-0: rgba(238, 241, 247, 0);\n  --ink: #171c2a;\n  --ink-2: #3c4459;\n  --muted: #515c76;\n  --code-ink: #3a4c78;\n  --code-keyword: #7a3fd6;\n  --code-string: #1a7a3d;\n  --code-function: #0d6f96;\n  --code-number: #a15a00;\n  --code-comment: #5b6479;\n  --code-base: #3a4c78;\n  --hairline: rgba(0, 0, 0, 0.1);\n  --hairline-2: rgba(0, 0, 0, 0.18);\n  --accent: #3251c9;\n  --accent-hi: #2a46b8;\n  --accent-soft: rgba(50, 81, 201, 0.13);\n  --accent-glow: rgba(50, 81, 201, 0.06);\n  --accent-underline: rgba(50, 81, 201, 0.4);\n  --accent-select: rgba(50, 81, 201, 0.3);\n  --accent-ink: #f5f8ff;\n  --good: #007530;\n  --diff-add-fill: rgba(0, 117, 48, 0.12);\n  --good-soft: rgba(0, 117, 48, 0.08);\n  --warning: #805300;\n  --shade: rgba(4, 7, 12, 0.55);\n  --warning-soft: rgba(128, 83, 0, 0.12);\n  --warning-ink: #7a4a00;\n  --warning-border: rgba(128, 83, 0, 0.35);\n  --warning-border-strong: rgba(128, 83, 0, 0.45);\n  --warning-ring: rgba(128, 83, 0, 0.5);\n  --warning-fade: rgba(128, 83, 0, 0);\n  --go: #0b6a90;\n  --go-soft: rgba(13, 111, 150, 0.12);\n  --go-glow: rgba(13, 111, 150, 0.16);\n  --land: #6539c4;\n  --land-soft: rgba(105, 65, 198, 0.11);\n  --land-glow: rgba(105, 65, 198, 0.15);\n  --ask: #f1bb4f;\n  --ask-ink: #2b1d00;\n  --critical: #b81b1b;\n  --critical-soft: rgba(184, 27, 27, 0.08);\n  --critical-border: rgba(184, 27, 27, 0.25);\n  --diff-del-fill: rgba(184, 27, 27, 0.12);\n  --shadow-1: 0 1px 2px rgba(16, 24, 40, 0.06);\n  --shadow-2: 0 6px 20px -6px rgba(16, 24, 40, 0.12);\n  --ring: 0 0 0 3px rgba(50, 81, 201, 0.28);\n}\n  .on-screen { display: none; }\n  .on-paper { display: block; }\n  body.round-export::before, body.round-export:has(.export-named)::before { display: none; }\n  .export-round details::details-content { display: block; content-visibility: visible; height: auto; }\n  body.round-export { padding: 0; background: #fff; }\n  .export-unsent-note { break-after: avoid; }\n  .export-round .block { box-shadow: none; }\n  .export-round .block, .export-round .question-block, .export-round .card-choice, .export-round .opt-code, .export-round .variant-card,\n  .export-round .stage-wrap, .export-round pre.mermaid, .export-round .comment-item, .export-decisions tr,\n  .export-round p, .export-round li, .export-round tr, .export-round .export-text, .export-round .export-note-box { break-inside: avoid; }\n  .export-named .block:has(> .stage-wrap > .kit-page), .export-named .stage-wrap:has(> .kit-page) { break-inside: auto; }\n  .export-round .card-head, .export-round .question-prompt, .export-round .card-choice:has(+ .opt-code), .export-round .ask-picture-name { break-after: avoid; }\n  .export-round pre.mermaid svg { max-height: 960px; }\n  .export-round pre:not(.mermaid) { height: auto !important; max-height: none; overflow: visible; white-space: pre-wrap; overflow-wrap: anywhere; }\n  .export-round .stage-wrap { container-type: inline-size; }\n  .export-round .export-frame { break-inside: avoid; }\n  @supports (width: 1cqw) and (rotate: atan2(1px, 1px)) {\n    .export-round .export-fit { --export-fit: min(var(--export-scale), tan(atan2(100cqw, var(--export-w))));\n      height: calc(var(--export-h) * var(--export-fit)); overflow: hidden; }\n    .export-round .export-fit > iframe.html-stage { width: var(--export-w); max-width: none;\n      transform: scale(var(--export-fit)); transform-origin: 0 0; }\n  }\n}\n";
  var EXPORT_MERMAID_VARS = {"light":{"darkMode":false,"background":"transparent","fontFamily":"Inter, -apple-system, BlinkMacSystemFont, system-ui, sans-serif","fontSize":"13px","primaryColor":"#f5f6fb","primaryTextColor":"#171c2a","primaryBorderColor":"#3251c9","secondaryColor":"#e2e6f0","tertiaryColor":"#ffffff","lineColor":"#515c76","textColor":"#3c4459","mainBkg":"#f5f6fb","nodeBorder":"#3251c9","clusterBkg":"rgba(50, 81, 201, 0.06)","clusterBorder":"rgba(0, 0, 0, 0.18)","edgeLabelBackground":"#ffffff"},"dark":{"darkMode":true,"background":"transparent","fontFamily":"Inter, -apple-system, BlinkMacSystemFont, system-ui, sans-serif","fontSize":"13px","primaryColor":"#18202f","primaryTextColor":"#eaeef6","primaryBorderColor":"#7c9cff","secondaryColor":"#1e2839","tertiaryColor":"#131a27","lineColor":"#8690a2","textColor":"#b6bfd0","mainBkg":"#18202f","nodeBorder":"#7c9cff","clusterBkg":"rgba(124, 156, 255, 0.06)","clusterBorder":"rgba(255, 255, 255, 0.14)","edgeLabelBackground":"#131a27"}};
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
  var body = o.only || o.page ? ''
    : '<h2 class="export-section">' + (draft ? 'Picks so far, not sent' : 'Decisions') + '</h2>\n' + decisions + '\n'
      + '<h2 class="export-section">Round content</h2>\n';
  var titleTag = o.page ? 'p' : 'h1';
  return '<!DOCTYPE html>\n<html lang="en" data-theme="' + (o.theme === 'dark' ? 'dark' : 'light') + '">\n<head>\n<meta charset="utf-8">\n'
    + '<meta http-equiv="Content-Security-Policy" content="default-src \'none\'; style-src \'unsafe-inline\'; img-src data:; font-src data:; media-src data:; form-action \'none\'; base-uri \'none\'">\n'
    + '<meta name="viewport" content="width=device-width, initial-scale=1">\n'
    + '<title>' + esc(o.title) + ', ' + roundName + (o.only ? ', ' + esc(o.only).toLowerCase() : '') + '</title>\n'
    + '<style>\n' + String(o.css || '').replace(/</g, '\\3c ') + '\n</style>\n'
    + '<style>\n' + o.exportCss + '\n</style>\n</head>\n'
    + '<body class="round-export">\n<main class="export-doc' + (o.page ? ' export-named' : '') + '">\n'
    + (draft ? '<p class="export-unsent-note"><b>Not sent:</b> these picks are a draft, not a decision.</p>\n' : '')
    + '<header class="export-head"><div class="export-from">From claude-board</div><' + titleTag + ' class="export-title">' + esc(o.title) + '</' + titleTag + '>'
    + '<div class="export-meta"><span><b>' + roundName + '</b>' + subtitle + '</span>' + sent + '</div></header>\n'
    + body
    + '<section class="round round-current export-round' + (o.page ? ' round-named' : '') + (draft ? ' export-unsent' : '') + '"'
    + (o.page ? ' data-page="' + esc(o.page) + '"' : '') + '>\n' + o.contentHtml + '\n</section>\n'
    + '</main>\n</body>\n</html>\n';
};
  var PRINT_PAGE_H = 960;
  var printScale = function printScale(height) {
  return height > PRINT_PAGE_H ? PRINT_PAGE_H / height : 1;
};
  var kitPage = function kitPage(css, html) {
  return '<div class="kit-page"><template shadowrootmode="open"><style>' + css + '</style><div class="kit-body">' + html + '</div></template></div>';
};
  var kitFileStyle = function kitFileStyle(file, page, theme) {
  return ':host{display:block;color-scheme:' + theme + ';' + file.colours[theme] + ';' + file.pages[page] + '}'
    + (theme === 'dark' ? '@media print{:host{color-scheme:light;' + file.colours.light + '}}' : '')
    + '.hood{' + file.hood[page] + '}' + file.rules;
};
  var graphInFile = function graphInFile(name, svgs, ways, narrow, drawing, where) {
  var least = drawing.LEAST_TEXT / 16;
  var names = Object.keys(svgs);
  var wide = {};
  names.forEach(function (n) {
    var box = /viewBox="[-\d.]+[ ,]+[-\d.]+[ ,]+([\d.]+)/.exec(svgs[n]);
    wide[n] = box ? Math.ceil(Number(box[1])) : 0;
  });
  var on = function (shown) {
    return names.map(function (n, k) { return '.' + name + ' .kit-way-' + k + '{display:' + (n === shown ? 'block' : 'none') + '}'; }).join('');
  };
  var tried = ways.map(function (w) { return w.name; }).filter(function (n) { return names.indexOf(n) !== -1; });
  var rules = on(tried[tried.length - 1]);
  ways.slice().reverse().forEach(function (w) {
    if (w.name in svgs) rules += '@container kit-room (min-width:' + Math.ceil(wide[w.name] * (w.whole ? 1 : least)) + 'px){' + on(w.name) + '}';
  });
  if (narrow.name in svgs) rules += '@container kit-page (max-width:' + (drawing.NARROW - 0.02) + 'px){' + on(narrow.name) + '}';
  return '<div class="kit-drawn kit-room ' + name + (where ? ' ' + where : '') + '"><style>' + rules + '</style>'
    + names.map(function (n, k) { return '<div class="kit-way kit-way-' + k + '" style="--w:' + wide[n] + 'px;--least:' + least + '">' + svgs[n] + '</div>'; }).join('') + '</div>';
};
  var KIT_FILE = {"rules":"\n*{box-sizing:border-box}\n\n.kit-body{margin:0;color:var(--ink);font:16px/1.6 Inter,-apple-system,BlinkMacSystemFont,\"SF Pro Text\",system-ui,sans-serif;font-feature-settings:\"cv05\" 1,\"ss01\" 1;-webkit-font-smoothing:antialiased;text-rendering:optimizeLegibility;overflow-wrap:break-word}\nh1,h2,h3,h4,p,ol,ul,dl,dd,figure,pre{margin:0;padding:0}\nsmall{font-size:inherit}\n.spoken{position:absolute;width:1px;height:1px;overflow:hidden;clip-path:inset(50%);white-space:nowrap}\na{color:var(--accent);text-underline-offset:3px}\n:focus-visible{outline:2px solid var(--accent);outline-offset:2px;border-radius:4px}\nimg{max-width:100%;height:auto}\ncode{font:.875em/1.5 ui-monospace,\"SF Mono\",Menlo,Consolas,monospace;background:var(--tone);color:var(--ink);padding:.12em .42em;border-radius:5px;overflow-wrap:anywhere}\nh1{font-size:46px;line-height:1.08;letter-spacing:-.03em;font-weight:700;margin-top:24px;max-width:21ch;text-wrap:balance}\nh2{font-size:28px;line-height:1.2;letter-spacing:-.022em;font-weight:700}\nh3{font-size:18.5px;line-height:1.35;letter-spacing:-.012em;font-weight:600}\nh4{font-size:19px;line-height:1.35;letter-spacing:-.012em;font-weight:600}\n.sub{font-size:16px;color:var(--muted);margin-top:6px;max-width:66ch}\n.lead{font-size:20px;line-height:1.5;color:var(--ink-2);margin-top:18px;max-width:54ch;text-wrap:pretty}\n.part{padding:52px 64px}\n:is(.hero,.story,.part)+.part{padding-top:0}\n[data-bit]+[data-bit]{margin-top:58px}\n\n.hero{padding:60px 64px 52px;display:grid;grid-template-columns:minmax(0,1fr) 372px;gap:56px;align-items:center}\n.hero>:only-child{grid-column:1/-1}\n.kind{position:relative;min-height:38px;padding-left:50px;display:flex;align-items:center;gap:12px;font-size:16px;font-weight:600;color:var(--k)}\n.kind::before,.kind::after{content:\"\";position:absolute;left:0;top:0;width:38px;height:38px;border-radius:11px}\n.kind::before{background:var(--k)}\n.kind::after{background:var(--on-k);-webkit-mask:var(--i-page) center/21px no-repeat;mask:var(--i-page) center/21px no-repeat}\n.kind small{color:var(--muted);font-weight:500}\n\n.turn{display:grid;gap:10px}\n.turn>*{position:relative;padding:20px 22px 20px 82px;border-radius:18px;background:var(--band)}\n.turn>*::before,.turn>*::after{content:\"\";position:absolute;left:22px;top:20px;width:44px;height:44px;border-radius:50%}\n.turn .today::before{background:var(--critical-soft)}\n.turn .today::after{background:var(--critical);-webkit-mask:var(--i-no) center/22px no-repeat;mask:var(--i-no) center/22px no-repeat}\n.turn .after{background:var(--good-soft)}\n.turn .after::before{background:var(--good)}\n.turn .after::after{background:var(--bg);-webkit-mask:var(--i-yes) center/22px no-repeat;mask:var(--i-yes) center/22px no-repeat}\n.turn small{display:block;font-size:14px;color:var(--muted);line-height:1.3}\n.turn .after small{color:var(--ink-2)}\n.turn b{display:block;font-size:21px;font-weight:700;letter-spacing:-.02em;line-height:1.25;margin-top:1px}\n.turn p{font-size:15px;line-height:1.45;color:var(--ink-2);margin-top:5px}\n.chips{list-style:none;display:flex;gap:7px;flex-wrap:wrap;margin-top:9px}\n.chips li{font-size:14px;font-weight:600;line-height:1.5;padding:4px 11px;border-radius:8px;background:var(--k-soft);color:var(--k)}\n.turn .today .chips li{background:var(--tone);color:var(--ink-2)}\n.turn .after .chips li{background:none;box-shadow:inset 0 0 0 1.5px var(--dash);color:var(--ink)}\n.chips li.off{text-decoration:line-through}\n.turn .after .chips li.off{color:var(--ink-2)}\n\n.verdicts{list-style:none;display:grid;gap:20px}\n.verdicts li{position:relative;padding-left:60px;min-height:44px}\n.verdicts li::before,.verdicts li::after{content:\"\";position:absolute;left:0;top:0;width:44px;height:44px;border-radius:50%}\n.verdicts li::before{background:var(--tone)}\n.verdicts li::after{background:var(--ink-2);-webkit-mask:var(--i-open) center/22px no-repeat;mask:var(--i-open) center/22px no-repeat}\n.verdicts .good::before{background:var(--good)}.verdicts .good::after{background:var(--bg);-webkit-mask:var(--i-yes) center/22px no-repeat;mask:var(--i-yes) center/22px no-repeat}\n.verdicts .warn::before,.verdicts .mine::before{background:var(--fill)}\n.verdicts .warn::after{background:var(--on-fill);-webkit-mask:var(--i-warn) center/22px no-repeat;mask:var(--i-warn) center/22px no-repeat}\n.verdicts .mine::after{background:var(--on-fill);-webkit-mask:var(--i-person) center/22px no-repeat;mask:var(--i-person) center/22px no-repeat}\n.verdicts .bad::before{background:var(--critical-soft)}.verdicts .bad::after{background:var(--critical);-webkit-mask:var(--i-no) center/22px no-repeat;mask:var(--i-no) center/22px no-repeat}\n.verdicts b{display:block;font-size:20px;font-weight:700;letter-spacing:-.02em;line-height:1.25}\n.verdicts p{font-size:15px;line-height:1.45;color:var(--ink-2);margin-top:3px}\n\n.story{padding:12px 64px 60px;display:grid;grid-template-columns:repeat(2,minmax(0,1fr));gap:64px}\n.story>*{margin-top:0!important}\n.story h2{margin-bottom:12px}\n.story p{font-size:18.5px;line-height:1.6;color:var(--ink-2);text-wrap:pretty}\n.story p+p{margin-top:12px}\n.decided{list-style:none;display:grid;gap:13px;counter-reset:n}\n.decided>li{position:relative;padding-left:32px;font-size:17px;line-height:1.5;color:var(--ink-2)}\n.decided>li::before{counter-increment:n;content:counter(n);position:absolute;left:0;font-weight:700;color:var(--k);font-size:18px}\n.decided b{color:var(--ink);font-weight:600}\n\n.cards{list-style:none;display:grid;grid-template-columns:repeat(auto-fit,minmax(200px,1fr));gap:36px;margin-top:28px;counter-reset:n}\n.cards>li::before{counter-increment:n;content:counter(n);display:block;font-size:50px;line-height:1;font-weight:700;letter-spacing:-.05em;color:var(--k);margin-bottom:14px}\n.cards h3{font-size:18px;line-height:1.3}\n.cards p{font-size:15.5px;line-height:1.5;color:var(--ink-2);margin-top:4px}\n.result{position:relative;list-style:none}\n.cards p.result{padding-left:34px;margin-top:14px;color:var(--ink);font-weight:500}\n.result::before,.result::after{content:\"\";position:absolute;left:0;top:0;width:24px;height:24px;border-radius:50%}\n.result::before{background:var(--tone)}.result::after{background:var(--ink-2);-webkit-mask:var(--i-open) center/13px no-repeat;mask:var(--i-open) center/13px no-repeat}\n.result.good::before{background:var(--good-soft)}.result.good::after{background:var(--good);-webkit-mask:var(--i-yes) center/13px no-repeat;mask:var(--i-yes) center/13px no-repeat}\n.result.warn::before{background:var(--warning-soft)}.result.warn::after{background:var(--warning);-webkit-mask:var(--i-warn) center/13px no-repeat;mask:var(--i-warn) center/13px no-repeat}\n.result.bad::before{background:var(--critical-soft)}.result.bad::after{background:var(--critical);-webkit-mask:var(--i-no) center/13px no-repeat;mask:var(--i-no) center/13px no-repeat}\n.cards .proof{margin-top:16px;font:13.5px/1.7 ui-monospace,\"SF Mono\",Menlo,Consolas,monospace;color:var(--ink-2);overflow-wrap:anywhere}\n.proof b{font-weight:600;color:var(--good)}.proof i{font-style:normal;color:var(--warning)}\n\n.picks{list-style:none;display:grid;grid-template-columns:repeat(3,minmax(0,1fr));gap:32px 40px;margin-top:20px}\n.picks>li{font-size:15.5px;line-height:1.55;color:var(--ink-2)}\n.picks p{margin-top:5px}\n.picks h3{color:var(--ink)}\n.picks em{font-style:normal;font-weight:600;color:var(--muted)}\n.tag{display:inline-block;font-style:normal;font-size:14px;font-weight:600;line-height:1.5;padding:3px 11px;border-radius:999px;background:var(--tone);color:var(--ink-2)}\n.tag.good{background:var(--good-soft);color:var(--good)}.tag.warn,.picks em.tag,.decided em.tag{background:var(--warning-soft);color:var(--warning)}\n.tag.bad{background:var(--critical-soft);color:var(--critical)}.tag.k{background:var(--k-soft);color:var(--k)}\n\n.hood{--bg:#0f2440;--ink:#f2f7ff;--ink-2:#c6d5eb;--muted:#9ab1d0;--accent:#9cc4ff;--go:#7fd8f7;--on-go:#062030;--go-soft:rgba(127, 216, 247, 0.2);--land:#c5b3ff;--on-land:#1a0f3a;--land-soft:rgba(197, 179, 255, 0.2);--band:rgba(255, 255, 255, 0.07);--tone:rgba(255, 255, 255, 0.12);--raise:#2b3d57;--good:#7be8a8;--good-soft:rgba(123, 232, 168, 0.18);--warning:#ffd078;--warning-soft:rgba(255, 208, 120, 0.18);--critical:#ffa3a5;--critical-soft:rgba(255, 163, 165, 0.18);--line:rgba(160, 200, 255, 0.32);--dash:rgba(160, 200, 255, 0.4);--node:#24456d;--node-stop:#33383f;--node-line:#7ba3d4;--go-node:#17395c;--land-node:#2c3167;--graph-ground:#0f2440;color:var(--ink);background-color:var(--bg);background-image:linear-gradient(rgba(160,200,255,.05) 1px,transparent 1px),linear-gradient(90deg,rgba(160,200,255,.05) 1px,transparent 1px);background-size:28px 28px;padding:60px 64px 64px}\n.hood h2{font-size:34px}\n.hood [data-bit]>h3:first-child{font-size:22px;letter-spacing:-.016em}\n.head{display:flex;justify-content:space-between;align-items:flex-end;gap:24px;flex-wrap:wrap}\n.head>:first-child{flex:1 1 420px}\n.key{list-style:none;display:flex;gap:20px;align-items:center;flex-wrap:wrap;font-size:14px;color:var(--muted)}\n.key li{display:flex;align-items:center;gap:8px}\n.key li::before{content:\"\";width:13px;height:13px;border-radius:50%;background:var(--node)}\n.key .new::before{background:var(--k)}.key .changed::before{background:var(--k-node);box-shadow:inset 0 0 0 2px var(--k)}\n.key .stop::before{background:var(--node-stop);box-shadow:inset 0 0 0 2px var(--warning)}\n.key .removed::before{box-sizing:border-box;background:none;border:2px dashed var(--critical)}\n\n.graph{margin:38px -36px 0}\n.graph figcaption{font-size:15px;color:var(--muted);margin-bottom:14px}\nforeignObject div[style*=\"break-spaces\"]{max-width:none!important}\npre.mermaid{font:13.5px/1.65 ui-monospace,\"SF Mono\",Menlo,Consolas,monospace;color:var(--ink-2);white-space:pre-wrap;overflow-wrap:anywhere}\npre.mermaid[data-processed]:not([data-raw]){color:transparent;max-height:320px;overflow:hidden}\npre.mermaid[data-drawn]{max-height:none!important;color:inherit!important;white-space:normal;overflow:visible!important}\npre.mermaid[data-raw]{position:relative;border-radius:14px;background:var(--tone);padding:16px 54px 16px 18px}\n.kit-drawn{overflow-x:auto;overflow-y:hidden;overflow-wrap:normal}\n:is(.kit-drawn,.kit-lines)[data-more=\"before\"]{-webkit-mask-image:linear-gradient(90deg,transparent,black 36px);mask-image:linear-gradient(90deg,transparent,black 36px)}:is(.kit-drawn,.kit-lines)[data-more=\"after\"]{-webkit-mask-image:linear-gradient(90deg,black calc(100% - 36px),transparent);mask-image:linear-gradient(90deg,black calc(100% - 36px),transparent)}:is(.kit-drawn,.kit-lines)[data-more=\"both\"]{-webkit-mask-image:linear-gradient(90deg,transparent,black 36px,black calc(100% - 36px),transparent);mask-image:linear-gradient(90deg,transparent,black 36px,black calc(100% - 36px),transparent)}@media print{:is(.kit-drawn,.kit-lines){-webkit-mask-image:none!important;mask-image:none!important}}\n.kit-drawn svg{display:block;margin:0 auto;max-width:none!important;font-family:Inter,system-ui,sans-serif!important}\n.kit-drawn p{margin:0;font-size:inherit;line-height:inherit;color:inherit}\n.kit-drawn .node rect,.kit-drawn .node polygon,.kit-drawn .node path,.kit-drawn .node circle{fill:var(--node)!important;stroke:var(--node)!important;stroke-width:2px!important}\n.kit-drawn .node rect{rx:13px;ry:13px}\n.kit-drawn .node .nodeLabel,.kit-drawn .node .nodeLabel p,.kit-drawn .cluster .nodeLabel,.kit-drawn .cluster .nodeLabel p{color:var(--ink)!important}\n.kit-drawn .node.new rect,.kit-drawn .node.new polygon,.kit-drawn .node.new path,.kit-drawn .node.new circle{fill:var(--k)!important;stroke:var(--k)!important}\n.kit-drawn .node.new .nodeLabel,.kit-drawn .node.new .nodeLabel p{color:var(--on-k)!important}\n.kit-drawn .node.changed rect,.kit-drawn .node.changed polygon,.kit-drawn .node.changed path,.kit-drawn .node.changed circle{fill:var(--k-node)!important;stroke:var(--k)!important}\n.kit-drawn .node.stop rect,.kit-drawn .node.stop polygon,.kit-drawn .node.stop path,.kit-drawn .node.stop circle{fill:var(--node-stop)!important;stroke:var(--warning)!important}\n.kit-drawn .node.removed rect,.kit-drawn .node.removed polygon,.kit-drawn .node.removed path,.kit-drawn .node.removed circle{fill:var(--graph-ground)!important;stroke:var(--critical)!important;stroke-dasharray:7 5!important}\n.kit-drawn .cluster rect{fill:var(--band)!important;stroke:var(--line)!important;rx:16px;ry:16px}\n.kit-drawn .flowchart-link,.kit-drawn .edgePath path,.kit-drawn .edgePaths path,.kit-drawn .relationshipLine{stroke:var(--node-line)!important;stroke-width:2px!important;fill:none!important}\n.kit-drawn .flowchart marker path,.kit-drawn .marker.flowchart-pointEnd path,.kit-drawn .marker.flowchart-pointStart path,.kit-drawn [id*=\"flowchart\"] .arrowMarkerPath{fill:var(--node-line)!important;stroke:var(--node-line)!important}\n.kit-drawn .edgeLabel,.kit-drawn .edgeLabel p,.kit-drawn .edgeLabel span,.kit-drawn .labelBkg{background:var(--graph-ground)!important;color:var(--ink-2)!important}\n.kit-drawn foreignObject{overflow:visible}\n.kit-drawn .edgeLabel p{margin:0 -5px;padding:1px 5px!important;border-radius:7px}\n.kit-drawn .marker.er circle,.kit-drawn .marker.onlyOne path,.kit-drawn .marker[class*=\"More\"] circle,.kit-drawn .marker[class*=\"zero\"] circle{fill:var(--graph-ground)!important;stroke:var(--node-line)!important}\n.kit-drawn .edgeLabel rect{fill:var(--graph-ground)!important;opacity:1!important}\n.kit-drawn .actor{fill:var(--node)!important;stroke:var(--node)!important}\n.kit-drawn rect.actor{rx:13px;ry:13px}\n.kit-drawn text.actor,.kit-drawn text.actor tspan{fill:var(--ink)!important;font:600 16px Inter,system-ui,sans-serif!important;stroke:none!important}\n.kit-drawn .actor-man line,.kit-drawn .actor-man circle{stroke:var(--k)!important;stroke-width:2.4px!important;fill:none!important}\n.kit-drawn .actor-line{stroke:var(--node-line)!important;stroke-width:1.5px!important;stroke-dasharray:3 6;opacity:.75}\n.kit-drawn .messageText{fill:var(--ink)!important;font:500 15.5px Inter,system-ui,sans-serif!important;stroke:none!important}\n.kit-drawn .messageLine0,.kit-drawn .messageLine1{stroke:var(--k)!important;stroke-width:2px!important}\n.kit-drawn .messageLine1{stroke:var(--node-line)!important;stroke-dasharray:5 5!important}\n.points{list-style:none;display:grid;grid-template-columns:repeat(auto-fit,minmax(200px,1fr));gap:24px 30px;margin-top:30px;counter-reset:n}\n.points>li{position:relative;padding-left:42px;min-height:30px;font-size:15.5px;line-height:1.5;color:var(--ink-2)}\n.points>li::before{counter-increment:n;content:counter(n);position:absolute;left:0;top:-2px;width:30px;height:30px;border-radius:50%;background:var(--k-soft);color:var(--k);text-align:center;line-height:30px;font-weight:700;font-size:15px}\n.points b{color:var(--ink);font-weight:600}\n\n.repos{display:grid;grid-template-columns:repeat(auto-fit,minmax(240px,1fr));gap:36px 44px;margin-top:30px}\n.repos h4+p{font-size:14.5px;color:var(--muted)}\n.changes{list-style:none;margin-top:16px;display:grid;gap:13px}\n.changes>li{position:relative;padding-left:35px;min-height:24px;font-size:15.5px;line-height:1.5;color:var(--ink-2)}\n.changes>li::before,.changes>li::after{content:\"\";position:absolute;left:0;top:0;width:24px;height:24px;border-radius:7px}\n.changes>li::before{background:var(--tone)}\n.changes .new::before{background:var(--k)}.changes .new::after{background:var(--on-k);-webkit-mask:var(--i-plus) center/15px no-repeat;mask:var(--i-plus) center/15px no-repeat}\n.changes .changed::before{background:var(--k-soft)}.changes .changed::after{background:var(--k);-webkit-mask:var(--i-pen) center/14px no-repeat;mask:var(--i-pen) center/14px no-repeat}\n.changes .removed::before{box-sizing:border-box;background:none;border:2px dashed var(--critical)}.changes .removed::after{background:var(--critical);-webkit-mask:var(--i-minus) center/14px no-repeat;mask:var(--i-minus) center/14px no-repeat}\n.changes b{color:var(--ink);font-weight:600}\n.changes .tag{margin-top:6px}\n\n.prs{display:grid;gap:44px;margin-top:26px}\n.pr{display:grid;grid-template-columns:minmax(0,5fr) minmax(0,6fr);gap:44px;align-items:start}\n.pr>:only-child{grid-column:1/-1}\n.pr h4{font-size:21px;line-height:1.3;letter-spacing:-.016em}\n.pr .from{font-size:14.5px;color:var(--muted);margin-bottom:6px}\n.pr .from a{font-weight:600;margin-right:6px}\n.size{display:flex;flex-wrap:wrap;gap:6px 12px;align-items:center;font-size:14.5px;color:var(--ink-2);margin-top:10px}\n.size progress{appearance:none;-webkit-appearance:none;width:190px;max-width:100%;height:8px;border:0;border-radius:99px;overflow:hidden;background:var(--k-soft)}\n.size progress::-webkit-progress-bar{background:var(--k-soft)}\n.size progress::-webkit-progress-value{background:var(--k)}\n.size progress::-moz-progress-bar{background:var(--k)}\n\npre:not(.mermaid){position:relative;border-radius:14px;background:var(--tone);font:13.5px/1.65 ui-monospace,\"SF Mono\",Menlo,Consolas,monospace;color:var(--ink-2);overflow-wrap:normal}\n.kit-lines{padding:16px 18px;overflow-x:auto;overflow-y:hidden;overscroll-behavior-x:contain;white-space:pre}\n.kit-lines:not(:last-child){margin-right:52px}\npre code{overflow-wrap:normal}\npre code{font:inherit;background:none;color:inherit;padding:0;border-radius:0}\npre ins{text-decoration:none;color:var(--good)}pre del{text-decoration:none;color:var(--critical)}pre small{color:var(--muted)}\n.kit-copy{position:absolute;top:9px;right:9px;width:34px;height:34px;padding:0;border:0;border-radius:9px;background:var(--raise);color:var(--ink-2);cursor:pointer}\n.kit-copy::after{content:\"\";position:absolute;inset:0;background:currentColor;-webkit-mask:var(--i-copy) center/17px no-repeat;mask:var(--i-copy) center/17px no-repeat}\n.kit-copy:hover{color:var(--ink)}\n.kit-copy[data-said=\"yes\"]{color:var(--good)}.kit-copy[data-said=\"yes\"]::after{-webkit-mask:var(--i-yes) center/17px no-repeat;mask:var(--i-yes) center/17px no-repeat}\n.kit-copy[data-said=\"no\"]{color:var(--critical)}.kit-copy[data-said=\"no\"]::after{-webkit-mask:var(--i-no) center/17px no-repeat;mask:var(--i-no) center/17px no-repeat}\n\n.steps{list-style:none;display:grid;grid-template-columns:repeat(auto-fit,minmax(118px,1fr));gap:28px 16px;margin-top:32px;overflow:hidden}\n.steps>li{position:relative;padding-top:56px}\n.steps>li::before,.steps>li::after{content:\"\";position:absolute;left:0;top:0;width:44px;height:44px;border-radius:50%}\n.steps>li::before{box-shadow:inset 0 0 0 2px var(--dash)}\n.steps>li::after{background:var(--ink-2);-webkit-mask:var(--i-agent) center/20px no-repeat;mask:var(--i-agent) center/20px no-repeat}\n.steps .you::before{background:var(--fill);box-shadow:none}\n.steps .you::after{background:var(--on-fill);-webkit-mask:var(--i-person) center/20px no-repeat;mask:var(--i-person) center/20px no-repeat}\n.steps small{display:block;font-size:13.5px;font-weight:600;color:var(--muted)}\n.steps .you small{color:var(--warning)}\n.steps b{display:block;font-size:15.5px;line-height:1.35;font-weight:600;letter-spacing:-.008em;margin-top:2px}\n.steps p{font-size:14px;line-height:1.45;color:var(--muted);margin-top:4px}\n\n.todo{list-style:none;display:grid;gap:18px;margin-top:26px;counter-reset:n}\n.todo>li{position:relative;padding-left:64px;min-height:44px;display:grid;grid-template-columns:minmax(0,1fr) minmax(0,430px);gap:18px;align-items:start}\n.todo>li>:only-child{grid-column:1/-1}\n.todo>li::before{counter-increment:n;content:counter(n);position:absolute;left:0;top:0;width:44px;height:44px;border-radius:50%;background:var(--fill);color:var(--on-fill);text-align:center;line-height:44px;font-size:18px;font-weight:700}\n.todo h3{font-size:18px;padding-top:2px}\n.todo p{font-size:15.5px;color:var(--ink-2);line-height:1.5;margin-top:2px}\n.btn{justify-self:start;min-height:44px;padding:0 20px;border-radius:12px;display:inline-flex;align-items:center;gap:9px;font-size:16px;font-weight:600;background:var(--tone);color:var(--ink);text-decoration:none}\n.btn::before{content:\"\";width:18px;height:18px;background:currentColor;-webkit-mask:var(--i-out) center/18px no-repeat;mask:var(--i-out) center/18px no-repeat}\n\n.own{border-radius:22px;background:var(--warning-soft);padding:26px 30px 28px}\n.own ul{list-style:none;display:grid;gap:14px;margin-top:14px}\n.own li{display:grid;grid-template-columns:minmax(0,1fr) auto;gap:2px 22px;align-items:center}\n.own b{font-size:19px;font-weight:700;letter-spacing:-.016em;line-height:1.35}\n.own p{font-size:16px;color:var(--ink-2);line-height:1.5;grid-row:2}\n.own em{font-style:normal;font-size:15px;font-weight:600;background:var(--fill);color:var(--on-fill);border-radius:99px;padding:5px 16px;grid-row:1/3;grid-column:2}\n\n.sum{font-size:17px;color:var(--ink-2);margin-top:8px}\n.diffs{display:grid;gap:8px;margin-top:20px}\n.diffs details{border-radius:16px;background:var(--band)}\nsummary{cursor:pointer;list-style:none}\nsummary::-webkit-details-marker{display:none}\n.diffs summary{position:relative;padding:18px 58px 18px 22px;border-radius:16px;font-size:17px;line-height:1.45;font-weight:500}\n.diffs summary::after{content:\"\";position:absolute;right:22px;top:21px;width:18px;height:18px;background:var(--muted);-webkit-mask:var(--i-open) center/18px no-repeat;mask:var(--i-open) center/18px no-repeat;transition:transform .16s ease}\n.diffs [open]>summary::after{transform:rotate(90deg)}\n.sides{display:grid;grid-template-columns:repeat(2,minmax(0,1fr));gap:26px;padding:0 22px 20px}\n.sides>*{font-size:15.5px;line-height:1.5;color:var(--ink-2)}\n.sides small{display:block;font-size:13.5px;color:var(--muted)}\n\n.folds{display:flex;gap:12px;flex-wrap:wrap;align-items:flex-start}\n*+.folds{margin-top:44px}\n.fold{max-width:100%}\n.fold[open]{flex:1 0 100%}\n.fold>summary{display:inline-flex;align-items:center;gap:10px;padding:11px 18px;border-radius:12px;background:var(--band);font-size:15px;font-weight:500;line-height:1.5}\n.fold>summary::before{content:\"\";flex:none;width:16px;height:16px;background:currentColor;-webkit-mask:var(--i-open) center/16px no-repeat;mask:var(--i-open) center/16px no-repeat;transition:transform .16s ease}\n.fold[open]>summary::before{transform:rotate(90deg)}\n.fold>summary small{color:var(--muted);font-weight:400}\n.fold>:not(summary){margin:14px 2px 20px}\n\n.rows{display:grid;grid-template-columns:minmax(0,1fr);gap:8px;padding:0 64px 8px}\n.rows>h2{font-size:22px;margin:8px 0 6px}\n.row{border-radius:14px}\n.row:not(.hood){background:var(--panel)}\n.row>summary{display:flex;align-items:center;gap:12px;min-height:52px;padding:12px 20px 12px 18px;border-radius:14px;font-size:16px;font-weight:600;line-height:1.4}\n.row>summary::before{content:\"\";flex:none;width:18px;height:18px;background:var(--accent);-webkit-mask:var(--i-open) center/18px no-repeat;mask:var(--i-open) center/18px no-repeat;transition:transform .16s ease}\n.row[open]>summary::before{transform:rotate(90deg)}\n.row>summary small{flex:none;max-width:45%;margin-left:auto;text-align:right;font-size:15px;font-weight:400;color:var(--muted)}\n.row>summary:focus-visible{outline-offset:-2px;border-radius:14px}\n.row>:not(summary){margin:4px 22px 24px 48px}\n.row h2{font-size:22px}\n.row [data-bit]+[data-bit]{margin-top:36px}\n.row :is(.cards,.picks,.points,.repos,.prs,.steps,.todo){margin-top:20px}\n.row .graph{margin:20px 0 0}\n.row.hood{padding:0}\n.row.hood h2{font-size:22px}\n.row.hood>summary::before{background:var(--k)}\n\n.kit-tabs{display:flex;flex-wrap:wrap;gap:6px;margin:0 0 20px}\n.kit-tab{min-height:44px;padding:8px 16px;border:0;border-radius:11px;background:var(--tone);color:var(--ink);font:inherit;font-size:15px;font-weight:600;line-height:1.3;cursor:pointer}\n.kit-tab[aria-selected=\"true\"]{background:var(--k);color:var(--on-k)}\n.tabs>[data-tab]+[data-tab]{margin-top:36px}\n.tabs>[data-tab]::before{content:attr(data-tab);display:block;margin-bottom:14px;font-size:19px;font-weight:600;line-height:1.35}\n.tabs>.kit-tabs~[data-tab]{margin-top:0}\n.tabs>.kit-tabs~[data-tab]::before{content:none}\n\n.text{font-size:16px;line-height:1.6;color:var(--ink-2)}\n.text>*+*{margin-top:12px}\n.text h3,.text h4{color:var(--ink);margin-top:22px}\n.text ul,.text ol{padding-left:22px}\n.text li+li{margin-top:5px}\n.text b{color:var(--ink);font-weight:600}\n.scroll{overflow-x:auto}\ntable{border-collapse:collapse;font-size:15px;line-height:1.5;color:var(--ink-2)}\nth,td{text-align:left;vertical-align:top;padding:9px 22px 9px 0;border-bottom:1px solid var(--line)}\nth{font-weight:600;color:var(--muted);font-size:14px}\n\n.shot+.shot{margin-top:32px}\n.shot figcaption{display:flex;flex-wrap:wrap;align-items:center;gap:4px 10px;margin-bottom:10px;font-size:15px;line-height:1.5;color:var(--muted)}\n.shot figcaption b{color:var(--ink);font-weight:600}\n.shot .frame{position:relative;display:inline-block;max-width:100%;vertical-align:top}\n.shot :is(img,video){display:block;max-width:100%;height:auto;border:1px solid var(--line);border-radius:10px;background:var(--raise)}\n.shot.changed :is(img,video){outline:2px solid var(--accent);outline-offset:-2px}\n.shot .box,.shot .pointer{position:absolute;pointer-events:none}\n.shot .box{border:2px solid var(--accent);border-radius:4px;box-shadow:0 0 0 2px var(--bg)}\n.shot .pointer{height:10px;margin-top:-5px;background:var(--accent)}\n.shot .right{clip-path:polygon(0 50%,35% 0,35% 40%,100% 40%,100% 60%,35% 60%,35% 100%)}\n.shot .left{clip-path:polygon(100% 50%,65% 0,65% 40%,0 40%,0 60%,65% 60%,65% 100%)}\n.shot .note{margin-top:10px;font-size:14px;line-height:1.5;color:var(--muted)}\n\n\n\n\n\n\n\n\n\n\n\n\n\n\n\n\n\n\n\n\n\n\n\n\n\n\n\n@container kit-page (max-width:1040px){.part,.hero{padding-left:44px;padding-right:44px}.story{padding-left:44px;padding-right:44px;gap:44px}.hood{padding-left:44px;padding-right:44px}.rows{padding-left:44px;padding-right:44px}.graph{margin-left:-20px;margin-right:-20px}.hero{grid-template-columns:minmax(0,1fr) 320px;gap:36px}.cards{gap:24px}h1{font-size:42px}}\n@container kit-page (max-width:719.98px){\n.part{padding:36px 20px}.hero{padding:36px 20px 28px;grid-template-columns:minmax(0,1fr)}.story{padding-left:20px;padding-right:20px;grid-template-columns:minmax(0,1fr)}.hood{padding-left:20px;padding-right:20px}\n.rows{padding-left:20px;padding-right:20px}.row>summary{padding-left:14px;padding-right:14px}.row>:not(summary){margin:4px 16px 20px}.kit-tab{padding-left:13px;padding-right:13px}\n.graph{margin-left:-8px;margin-right:-8px}h1{font-size:34px}h2{font-size:24px}.hood h2{font-size:28px}.lead{font-size:18px}.verdicts{gap:14px}\n.cards,.picks,.points,.repos,.pr,.todo>li,.sides{grid-template-columns:minmax(0,1fr)}\n.cards>li{position:relative;padding-left:46px}.cards>li::before{position:absolute;left:0;top:-2px;font-size:34px}\n.pr{gap:16px}.todo>li{gap:12px}.sides{gap:12px}.picks{gap:20px}\n.steps{grid-template-columns:minmax(0,1fr);gap:20px}.steps>li{padding:0 0 0 60px;min-height:44px}\n.own{padding:20px}.own li{grid-template-columns:minmax(0,1fr)}.own p,.own em{grid-row:auto;grid-column:auto}.own em{justify-self:start;margin-top:8px}\n\n}\n@media (prefers-reduced-motion:reduce){*{transition:none!important}}\n\n.kit-body{container:kit-page/inline-size}\n.kit-room{container:kit-room/inline-size}\n.kit-way{display:none}\n@media print{.kit-lines{overflow:visible;white-space:pre-wrap;overflow-wrap:anywhere}}\n.kit-way svg{width:min(100%,var(--w))!important;min-width:calc(var(--w)*var(--least));height:auto!important}\n.kit-paper{display:none}\n@media print{.kit-screen{display:none}.kit-paper{display:block}details::details-content{display:block;content-visibility:visible;height:auto}\n.graph,.cards>li,.picks>li,.points>li,.changes>li,.pr,.steps>li,.todo>li,.own,.diffs details,.shot,tr{break-inside:avoid}.shot :is(img,video){width:auto;max-height:820px}h2,h3,h4{break-after:avoid}}","pages":{"go":"--i-go:url(\"data:image/svg+xml,%3Csvg%20xmlns%3D%22http%3A%2F%2Fwww.w3.org%2F2000%2Fsvg%22%20viewBox%3D%220%200%2024%2024%22%20fill%3D%22none%22%20stroke%3D%22%23000%22%20stroke-width%3D%222%22%20stroke-linecap%3D%22round%22%20stroke-linejoin%3D%22round%22%3E%3Cpath%20d%3D%22M5%2021V4M5%204.5c4-2.4%208%202.4%2014%200v9.5c-6%202.4-10-2.4-14%200%22%2F%3E%3C%2Fsvg%3E\");--i-landing:url(\"data:image/svg+xml,%3Csvg%20xmlns%3D%22http%3A%2F%2Fwww.w3.org%2F2000%2Fsvg%22%20viewBox%3D%220%200%2024%2024%22%20fill%3D%22none%22%20stroke%3D%22%23000%22%20stroke-width%3D%222%22%20stroke-linecap%3D%22round%22%20stroke-linejoin%3D%22round%22%3E%3Ccircle%20cx%3D%226%22%20cy%3D%225%22%20r%3D%222.5%22%2F%3E%3Ccircle%20cx%3D%226%22%20cy%3D%2219%22%20r%3D%222.5%22%2F%3E%3Ccircle%20cx%3D%2218%22%20cy%3D%2213%22%20r%3D%222.5%22%2F%3E%3Cpath%20d%3D%22M6%207.5v9M6%208c0%204%204%205%209.5%205%22%2F%3E%3C%2Fsvg%3E\");--i-no:url(\"data:image/svg+xml,%3Csvg%20xmlns%3D%22http%3A%2F%2Fwww.w3.org%2F2000%2Fsvg%22%20viewBox%3D%220%200%2024%2024%22%20fill%3D%22none%22%20stroke%3D%22%23000%22%20stroke-width%3D%222.4%22%20stroke-linecap%3D%22round%22%20stroke-linejoin%3D%22round%22%3E%3Cpath%20d%3D%22M6.5%206.5l11%2011M17.5%206.5l-11%2011%22%2F%3E%3C%2Fsvg%3E\");--i-yes:url(\"data:image/svg+xml,%3Csvg%20xmlns%3D%22http%3A%2F%2Fwww.w3.org%2F2000%2Fsvg%22%20viewBox%3D%220%200%2024%2024%22%20fill%3D%22none%22%20stroke%3D%22%23000%22%20stroke-width%3D%222.4%22%20stroke-linecap%3D%22round%22%20stroke-linejoin%3D%22round%22%3E%3Cpath%20d%3D%22M5%2012.5l4.5%204.5L19%207.5%22%2F%3E%3C%2Fsvg%3E\");--i-minus:url(\"data:image/svg+xml,%3Csvg%20xmlns%3D%22http%3A%2F%2Fwww.w3.org%2F2000%2Fsvg%22%20viewBox%3D%220%200%2024%2024%22%20fill%3D%22none%22%20stroke%3D%22%23000%22%20stroke-width%3D%222.6%22%20stroke-linecap%3D%22round%22%20stroke-linejoin%3D%22round%22%3E%3Cpath%20d%3D%22M5.5%2012h13%22%2F%3E%3C%2Fsvg%3E\");--i-plus:url(\"data:image/svg+xml,%3Csvg%20xmlns%3D%22http%3A%2F%2Fwww.w3.org%2F2000%2Fsvg%22%20viewBox%3D%220%200%2024%2024%22%20fill%3D%22none%22%20stroke%3D%22%23000%22%20stroke-width%3D%222.6%22%20stroke-linecap%3D%22round%22%20stroke-linejoin%3D%22round%22%3E%3Cpath%20d%3D%22M12%205.5v13M5.5%2012h13%22%2F%3E%3C%2Fsvg%3E\");--i-pen:url(\"data:image/svg+xml,%3Csvg%20xmlns%3D%22http%3A%2F%2Fwww.w3.org%2F2000%2Fsvg%22%20viewBox%3D%220%200%2024%2024%22%20fill%3D%22none%22%20stroke%3D%22%23000%22%20stroke-width%3D%222%22%20stroke-linecap%3D%22round%22%20stroke-linejoin%3D%22round%22%3E%3Cpath%20d%3D%22M5%2019l1-4L16.2%204.8a1.8%201.8%200%200%201%202.6%200l.4.4a1.8%201.8%200%200%201%200%202.6L9%2018l-4%201z%22%2F%3E%3C%2Fsvg%3E\");--i-person:url(\"data:image/svg+xml,%3Csvg%20xmlns%3D%22http%3A%2F%2Fwww.w3.org%2F2000%2Fsvg%22%20viewBox%3D%220%200%2024%2024%22%20fill%3D%22none%22%20stroke%3D%22%23000%22%20stroke-width%3D%222%22%20stroke-linecap%3D%22round%22%20stroke-linejoin%3D%22round%22%3E%3Ccircle%20cx%3D%2212%22%20cy%3D%228%22%20r%3D%223.6%22%2F%3E%3Cpath%20d%3D%22M5%2020c0-4%203-6.2%207-6.2s7%202.2%207%206.2%22%2F%3E%3C%2Fsvg%3E\");--i-agent:url(\"data:image/svg+xml,%3Csvg%20xmlns%3D%22http%3A%2F%2Fwww.w3.org%2F2000%2Fsvg%22%20viewBox%3D%220%200%2024%2024%22%20fill%3D%22none%22%20stroke%3D%22%23000%22%20stroke-width%3D%222%22%20stroke-linecap%3D%22round%22%20stroke-linejoin%3D%22round%22%3E%3Crect%20x%3D%224.5%22%20y%3D%228%22%20width%3D%2215%22%20height%3D%2211%22%20rx%3D%223%22%2F%3E%3Cpath%20d%3D%22M12%208V4.5M9.5%2013v1.4M14.5%2013v1.4%22%2F%3E%3C%2Fsvg%3E\");--i-warn:url(\"data:image/svg+xml,%3Csvg%20xmlns%3D%22http%3A%2F%2Fwww.w3.org%2F2000%2Fsvg%22%20viewBox%3D%220%200%2024%2024%22%20fill%3D%22none%22%20stroke%3D%22%23000%22%20stroke-width%3D%222%22%20stroke-linecap%3D%22round%22%20stroke-linejoin%3D%22round%22%3E%3Cpath%20d%3D%22M12%208v5M12%2016.4v.1%22%2F%3E%3Cpath%20d%3D%22M10.4%204.4L3%2017.2A1.9%201.9%200%200%200%204.6%2020h14.8a1.9%201.9%200%200%200%201.6-2.8L13.6%204.4a1.9%201.9%200%200%200-3.2%200z%22%2F%3E%3C%2Fsvg%3E\");--i-open:url(\"data:image/svg+xml,%3Csvg%20xmlns%3D%22http%3A%2F%2Fwww.w3.org%2F2000%2Fsvg%22%20viewBox%3D%220%200%2024%2024%22%20fill%3D%22none%22%20stroke%3D%22%23000%22%20stroke-width%3D%222%22%20stroke-linecap%3D%22round%22%20stroke-linejoin%3D%22round%22%3E%3Cpath%20d%3D%22M9.5%206l6%206-6%206%22%2F%3E%3C%2Fsvg%3E\");--i-copy:url(\"data:image/svg+xml,%3Csvg%20xmlns%3D%22http%3A%2F%2Fwww.w3.org%2F2000%2Fsvg%22%20viewBox%3D%220%200%2024%2024%22%20fill%3D%22none%22%20stroke%3D%22%23000%22%20stroke-width%3D%222%22%20stroke-linecap%3D%22round%22%20stroke-linejoin%3D%22round%22%3E%3Crect%20x%3D%228.5%22%20y%3D%228.5%22%20width%3D%2211%22%20height%3D%2211%22%20rx%3D%222.5%22%2F%3E%3Cpath%20d%3D%22M15.5%208.5V7A2.5%202.5%200%200%200%2013%204.5H7A2.5%202.5%200%200%200%204.5%207v6A2.5%202.5%200%200%200%207%2015.5h1.5%22%2F%3E%3C%2Fsvg%3E\");--i-out:url(\"data:image/svg+xml,%3Csvg%20xmlns%3D%22http%3A%2F%2Fwww.w3.org%2F2000%2Fsvg%22%20viewBox%3D%220%200%2024%2024%22%20fill%3D%22none%22%20stroke%3D%22%23000%22%20stroke-width%3D%222%22%20stroke-linecap%3D%22round%22%20stroke-linejoin%3D%22round%22%3E%3Cpath%20d%3D%22M8%2016L18%206M9.5%206H18v8.5%22%2F%3E%3C%2Fsvg%3E\");--i-page:url(\"data:image/svg+xml,%3Csvg%20xmlns%3D%22http%3A%2F%2Fwww.w3.org%2F2000%2Fsvg%22%20viewBox%3D%220%200%2024%2024%22%20fill%3D%22none%22%20stroke%3D%22%23000%22%20stroke-width%3D%222%22%20stroke-linecap%3D%22round%22%20stroke-linejoin%3D%22round%22%3E%3Cpath%20d%3D%22M5%2021V4M5%204.5c4-2.4%208%202.4%2014%200v9.5c-6%202.4-10-2.4-14%200%22%2F%3E%3C%2Fsvg%3E\");--k:var(--go);--on-k:var(--on-go);--k-soft:var(--go-soft);--k-node:var(--go-node)","landing":"--i-go:url(\"data:image/svg+xml,%3Csvg%20xmlns%3D%22http%3A%2F%2Fwww.w3.org%2F2000%2Fsvg%22%20viewBox%3D%220%200%2024%2024%22%20fill%3D%22none%22%20stroke%3D%22%23000%22%20stroke-width%3D%222%22%20stroke-linecap%3D%22round%22%20stroke-linejoin%3D%22round%22%3E%3Cpath%20d%3D%22M5%2021V4M5%204.5c4-2.4%208%202.4%2014%200v9.5c-6%202.4-10-2.4-14%200%22%2F%3E%3C%2Fsvg%3E\");--i-landing:url(\"data:image/svg+xml,%3Csvg%20xmlns%3D%22http%3A%2F%2Fwww.w3.org%2F2000%2Fsvg%22%20viewBox%3D%220%200%2024%2024%22%20fill%3D%22none%22%20stroke%3D%22%23000%22%20stroke-width%3D%222%22%20stroke-linecap%3D%22round%22%20stroke-linejoin%3D%22round%22%3E%3Ccircle%20cx%3D%226%22%20cy%3D%225%22%20r%3D%222.5%22%2F%3E%3Ccircle%20cx%3D%226%22%20cy%3D%2219%22%20r%3D%222.5%22%2F%3E%3Ccircle%20cx%3D%2218%22%20cy%3D%2213%22%20r%3D%222.5%22%2F%3E%3Cpath%20d%3D%22M6%207.5v9M6%208c0%204%204%205%209.5%205%22%2F%3E%3C%2Fsvg%3E\");--i-no:url(\"data:image/svg+xml,%3Csvg%20xmlns%3D%22http%3A%2F%2Fwww.w3.org%2F2000%2Fsvg%22%20viewBox%3D%220%200%2024%2024%22%20fill%3D%22none%22%20stroke%3D%22%23000%22%20stroke-width%3D%222.4%22%20stroke-linecap%3D%22round%22%20stroke-linejoin%3D%22round%22%3E%3Cpath%20d%3D%22M6.5%206.5l11%2011M17.5%206.5l-11%2011%22%2F%3E%3C%2Fsvg%3E\");--i-yes:url(\"data:image/svg+xml,%3Csvg%20xmlns%3D%22http%3A%2F%2Fwww.w3.org%2F2000%2Fsvg%22%20viewBox%3D%220%200%2024%2024%22%20fill%3D%22none%22%20stroke%3D%22%23000%22%20stroke-width%3D%222.4%22%20stroke-linecap%3D%22round%22%20stroke-linejoin%3D%22round%22%3E%3Cpath%20d%3D%22M5%2012.5l4.5%204.5L19%207.5%22%2F%3E%3C%2Fsvg%3E\");--i-minus:url(\"data:image/svg+xml,%3Csvg%20xmlns%3D%22http%3A%2F%2Fwww.w3.org%2F2000%2Fsvg%22%20viewBox%3D%220%200%2024%2024%22%20fill%3D%22none%22%20stroke%3D%22%23000%22%20stroke-width%3D%222.6%22%20stroke-linecap%3D%22round%22%20stroke-linejoin%3D%22round%22%3E%3Cpath%20d%3D%22M5.5%2012h13%22%2F%3E%3C%2Fsvg%3E\");--i-plus:url(\"data:image/svg+xml,%3Csvg%20xmlns%3D%22http%3A%2F%2Fwww.w3.org%2F2000%2Fsvg%22%20viewBox%3D%220%200%2024%2024%22%20fill%3D%22none%22%20stroke%3D%22%23000%22%20stroke-width%3D%222.6%22%20stroke-linecap%3D%22round%22%20stroke-linejoin%3D%22round%22%3E%3Cpath%20d%3D%22M12%205.5v13M5.5%2012h13%22%2F%3E%3C%2Fsvg%3E\");--i-pen:url(\"data:image/svg+xml,%3Csvg%20xmlns%3D%22http%3A%2F%2Fwww.w3.org%2F2000%2Fsvg%22%20viewBox%3D%220%200%2024%2024%22%20fill%3D%22none%22%20stroke%3D%22%23000%22%20stroke-width%3D%222%22%20stroke-linecap%3D%22round%22%20stroke-linejoin%3D%22round%22%3E%3Cpath%20d%3D%22M5%2019l1-4L16.2%204.8a1.8%201.8%200%200%201%202.6%200l.4.4a1.8%201.8%200%200%201%200%202.6L9%2018l-4%201z%22%2F%3E%3C%2Fsvg%3E\");--i-person:url(\"data:image/svg+xml,%3Csvg%20xmlns%3D%22http%3A%2F%2Fwww.w3.org%2F2000%2Fsvg%22%20viewBox%3D%220%200%2024%2024%22%20fill%3D%22none%22%20stroke%3D%22%23000%22%20stroke-width%3D%222%22%20stroke-linecap%3D%22round%22%20stroke-linejoin%3D%22round%22%3E%3Ccircle%20cx%3D%2212%22%20cy%3D%228%22%20r%3D%223.6%22%2F%3E%3Cpath%20d%3D%22M5%2020c0-4%203-6.2%207-6.2s7%202.2%207%206.2%22%2F%3E%3C%2Fsvg%3E\");--i-agent:url(\"data:image/svg+xml,%3Csvg%20xmlns%3D%22http%3A%2F%2Fwww.w3.org%2F2000%2Fsvg%22%20viewBox%3D%220%200%2024%2024%22%20fill%3D%22none%22%20stroke%3D%22%23000%22%20stroke-width%3D%222%22%20stroke-linecap%3D%22round%22%20stroke-linejoin%3D%22round%22%3E%3Crect%20x%3D%224.5%22%20y%3D%228%22%20width%3D%2215%22%20height%3D%2211%22%20rx%3D%223%22%2F%3E%3Cpath%20d%3D%22M12%208V4.5M9.5%2013v1.4M14.5%2013v1.4%22%2F%3E%3C%2Fsvg%3E\");--i-warn:url(\"data:image/svg+xml,%3Csvg%20xmlns%3D%22http%3A%2F%2Fwww.w3.org%2F2000%2Fsvg%22%20viewBox%3D%220%200%2024%2024%22%20fill%3D%22none%22%20stroke%3D%22%23000%22%20stroke-width%3D%222%22%20stroke-linecap%3D%22round%22%20stroke-linejoin%3D%22round%22%3E%3Cpath%20d%3D%22M12%208v5M12%2016.4v.1%22%2F%3E%3Cpath%20d%3D%22M10.4%204.4L3%2017.2A1.9%201.9%200%200%200%204.6%2020h14.8a1.9%201.9%200%200%200%201.6-2.8L13.6%204.4a1.9%201.9%200%200%200-3.2%200z%22%2F%3E%3C%2Fsvg%3E\");--i-open:url(\"data:image/svg+xml,%3Csvg%20xmlns%3D%22http%3A%2F%2Fwww.w3.org%2F2000%2Fsvg%22%20viewBox%3D%220%200%2024%2024%22%20fill%3D%22none%22%20stroke%3D%22%23000%22%20stroke-width%3D%222%22%20stroke-linecap%3D%22round%22%20stroke-linejoin%3D%22round%22%3E%3Cpath%20d%3D%22M9.5%206l6%206-6%206%22%2F%3E%3C%2Fsvg%3E\");--i-copy:url(\"data:image/svg+xml,%3Csvg%20xmlns%3D%22http%3A%2F%2Fwww.w3.org%2F2000%2Fsvg%22%20viewBox%3D%220%200%2024%2024%22%20fill%3D%22none%22%20stroke%3D%22%23000%22%20stroke-width%3D%222%22%20stroke-linecap%3D%22round%22%20stroke-linejoin%3D%22round%22%3E%3Crect%20x%3D%228.5%22%20y%3D%228.5%22%20width%3D%2211%22%20height%3D%2211%22%20rx%3D%222.5%22%2F%3E%3Cpath%20d%3D%22M15.5%208.5V7A2.5%202.5%200%200%200%2013%204.5H7A2.5%202.5%200%200%200%204.5%207v6A2.5%202.5%200%200%200%207%2015.5h1.5%22%2F%3E%3C%2Fsvg%3E\");--i-out:url(\"data:image/svg+xml,%3Csvg%20xmlns%3D%22http%3A%2F%2Fwww.w3.org%2F2000%2Fsvg%22%20viewBox%3D%220%200%2024%2024%22%20fill%3D%22none%22%20stroke%3D%22%23000%22%20stroke-width%3D%222%22%20stroke-linecap%3D%22round%22%20stroke-linejoin%3D%22round%22%3E%3Cpath%20d%3D%22M8%2016L18%206M9.5%206H18v8.5%22%2F%3E%3C%2Fsvg%3E\");--i-page:url(\"data:image/svg+xml,%3Csvg%20xmlns%3D%22http%3A%2F%2Fwww.w3.org%2F2000%2Fsvg%22%20viewBox%3D%220%200%2024%2024%22%20fill%3D%22none%22%20stroke%3D%22%23000%22%20stroke-width%3D%222%22%20stroke-linecap%3D%22round%22%20stroke-linejoin%3D%22round%22%3E%3Ccircle%20cx%3D%226%22%20cy%3D%225%22%20r%3D%222.5%22%2F%3E%3Ccircle%20cx%3D%226%22%20cy%3D%2219%22%20r%3D%222.5%22%2F%3E%3Ccircle%20cx%3D%2218%22%20cy%3D%2213%22%20r%3D%222.5%22%2F%3E%3Cpath%20d%3D%22M6%207.5v9M6%208c0%204%204%205%209.5%205%22%2F%3E%3C%2Fsvg%3E\");--k:var(--land);--on-k:var(--on-land);--k-soft:var(--land-soft);--k-node:var(--land-node)"},"hood":{"go":"--k:var(--go);--on-k:var(--on-go);--k-soft:var(--go-soft);--k-node:var(--go-node)","landing":"--k:var(--land);--on-k:var(--on-land);--k-soft:var(--land-soft);--k-node:var(--land-node)"},"colours":{"light":"--bg:#eef1f7;--panel:#ffffff;--ink:#171c2a;--ink-2:#3c4459;--muted:#515c76;--accent:#3251c9;--go:#0b6a90;--go-soft:rgba(13, 111, 150, 0.12);--land:#6539c4;--land-soft:rgba(105, 65, 198, 0.11);--on-go:#ffffff;--on-land:#ffffff;--band:#e3e8f3;--tone:#d9dfed;--raise:#ffffff;--good:#00702d;--good-soft:rgba(0, 117, 48, 0.11);--warning:#7a4f00;--warning-soft:rgba(150, 98, 0, 0.14);--critical:#b01a1a;--critical-soft:rgba(184, 27, 27, 0.09);--fill:#f1bb4f;--on-fill:#2b1d00;--line:rgba(20, 25, 39, 0.16);--dash:rgba(20, 25, 39, 0.3);--node:#d9dfed;--node-stop:#fbefd6;--node-line:#7f8fae;--go-node:#dcf0f9;--land-node:#ece5fd;--graph-ground:#eef1f7","dark":"--bg:#0a0e15;--panel:#131a27;--ink:#eaeef6;--ink-2:#b6bfd0;--muted:#8690a2;--accent:#7c9cff;--go:#62cdf2;--go-soft:rgba(98, 205, 242, 0.14);--land:#bba6ff;--land-soft:rgba(187, 166, 255, 0.15);--on-go:#062030;--on-land:#170c36;--band:#101725;--tone:#1a2335;--raise:#141c2b;--good:#5bdb90;--good-soft:rgba(86, 214, 138, 0.13);--warning:#eab856;--warning-soft:rgba(229, 176, 77, 0.15);--critical:#f58a8e;--critical-soft:rgba(240, 117, 122, 0.13);--fill:#eab856;--on-fill:#150f02;--line:rgba(255, 255, 255, 0.16);--dash:rgba(255, 255, 255, 0.32);--node:#1c263a;--node-stop:#2d281d;--node-line:#64789b;--go-node:#0f2a3a;--land-node:#241c40;--graph-ground:#0a0e15"}};
  var KIT_COLOURS = {"light":{"--bg":"#eef1f7","--panel":"#ffffff","--ink":"#171c2a","--ink-2":"#3c4459","--muted":"#515c76","--accent":"#3251c9","--go":"#0b6a90","--go-soft":"rgba(13, 111, 150, 0.12)","--land":"#6539c4","--land-soft":"rgba(105, 65, 198, 0.11)","--on-go":"#ffffff","--on-land":"#ffffff","--band":"#e3e8f3","--tone":"#d9dfed","--raise":"#ffffff","--good":"#00702d","--good-soft":"rgba(0, 117, 48, 0.11)","--warning":"#7a4f00","--warning-soft":"rgba(150, 98, 0, 0.14)","--critical":"#b01a1a","--critical-soft":"rgba(184, 27, 27, 0.09)","--fill":"#f1bb4f","--on-fill":"#2b1d00","--line":"rgba(20, 25, 39, 0.16)","--dash":"rgba(20, 25, 39, 0.3)","--node":"#d9dfed","--node-stop":"#fbefd6","--node-line":"#7f8fae","--go-node":"#dcf0f9","--land-node":"#ece5fd","--graph-ground":"#eef1f7"},"dark":{"--bg":"#0a0e15","--panel":"#131a27","--ink":"#eaeef6","--ink-2":"#b6bfd0","--muted":"#8690a2","--accent":"#7c9cff","--go":"#62cdf2","--go-soft":"rgba(98, 205, 242, 0.14)","--land":"#bba6ff","--land-soft":"rgba(187, 166, 255, 0.15)","--on-go":"#062030","--on-land":"#170c36","--band":"#101725","--tone":"#1a2335","--raise":"#141c2b","--good":"#5bdb90","--good-soft":"rgba(86, 214, 138, 0.13)","--warning":"#eab856","--warning-soft":"rgba(229, 176, 77, 0.15)","--critical":"#f58a8e","--critical-soft":"rgba(240, 117, 122, 0.13)","--fill":"#eab856","--on-fill":"#150f02","--line":"rgba(255, 255, 255, 0.16)","--dash":"rgba(255, 255, 255, 0.32)","--node":"#1c263a","--node-stop":"#2d281d","--node-line":"#64789b","--go-node":"#0f2a3a","--land-node":"#241c40","--graph-ground":"#0a0e15"},"hood":{"--bg":"#0f2440","--ink":"#f2f7ff","--ink-2":"#c6d5eb","--muted":"#9ab1d0","--accent":"#9cc4ff","--go":"#7fd8f7","--on-go":"#062030","--go-soft":"rgba(127, 216, 247, 0.2)","--land":"#c5b3ff","--on-land":"#1a0f3a","--land-soft":"rgba(197, 179, 255, 0.2)","--band":"rgba(255, 255, 255, 0.07)","--tone":"rgba(255, 255, 255, 0.12)","--raise":"#2b3d57","--good":"#7be8a8","--good-soft":"rgba(123, 232, 168, 0.18)","--warning":"#ffd078","--warning-soft":"rgba(255, 208, 120, 0.18)","--critical":"#ffa3a5","--critical-soft":"rgba(255, 163, 165, 0.18)","--line":"rgba(160, 200, 255, 0.32)","--dash":"rgba(160, 200, 255, 0.4)","--node":"#24456d","--node-stop":"#33383f","--node-line":"#7ba3d4","--go-node":"#17395c","--land-node":"#2c3167","--graph-ground":"#0f2440"}};
  var graphDraw = (function graphDrawing(spacing) {
  var FLOW = /^([ \t]*(?:flowchart|graph))(?:-elk)?(?:[ \t]+(?:LR|RL|TB|TD|BT))?(?=[ \t]*(?:;|$))/m;
  var AS_SENT = { name: 'as sent' };
  var ACROSS = { name: 'across', dir: 'LR', space: spacing.roomy, whole: true };
  var CLOSER = { name: 'closer', dir: 'LR', space: spacing.tight };
  var DOWN = { name: 'down', dir: 'TB', space: spacing.roomy };
  return {
    LEAST_TEXT: 12, NARROW: 720,
    faces: function () {
      var set = document.fonts;
      return set && set.load ? Promise.all([500, 600].map(function (w) { return set.load(w + ' 16px Inter'); })).catch(function () {}) : Promise.resolve();
    },
    ways: function (source, narrow) { return !FLOW.test(source) ? [AS_SENT] : narrow ? [DOWN] : [ACROSS, CLOSER, DOWN, CLOSER]; },
    turned: function (source, way) {
      if (!way.dir) return source;
      var out = source.replace(FLOW, '$1 ' + way.dir);
      if (!/^\s*(?:---|%%\{)/.test(out)) out = '%%{init: ' + JSON.stringify({ flowchart: way.space }) + '}%%\n' + out;
      return way.dir === 'TB' ? out.replace(/^([ \t]*direction)[ \t]+(?:LR|RL)/gm, '$1 TB') : out;
    },
    config: function (v) {
      var ink = v('--ink'), fill = v('--node'), line = v('--node-line'), ground = v('--graph-ground');
      return {
        startOnLoad: false, suppressErrorRendering: true, theme: 'base',
        themeCSS: '.nodeLabel, .edgeLabel, foreignObject div { font: 500 16px/1.35 Inter, system-ui, sans-serif !important; letter-spacing: -.008em !important }'
          + ' .new .nodeLabel, .new .nodeLabel p { font-weight: 600 !important }',
        themeVariables: {
          fontFamily: 'Inter, system-ui, sans-serif', fontSize: '16px', background: ground,
          primaryColor: fill, primaryTextColor: ink, primaryBorderColor: line, lineColor: line, textColor: ink,
          secondaryColor: v('--k-node'), secondaryTextColor: ink, secondaryBorderColor: line,
          tertiaryColor: ground, tertiaryTextColor: ink, tertiaryBorderColor: line,
          mainBkg: fill, nodeBorder: line, nodeTextColor: ink, titleColor: ink, edgeLabelBackground: ground,
          clusterBkg: ground, clusterBorder: line, noteBkgColor: v('--node-stop'), noteTextColor: ink, noteBorderColor: line,
          actorBkg: fill, actorBorder: fill, actorTextColor: ink, actorLineColor: line, signalColor: line, signalTextColor: ink,
          labelBoxBkgColor: fill, labelBoxBorderColor: line, labelTextColor: ink, loopTextColor: ink,
          attributeBackgroundColorOdd: ground, attributeBackgroundColorEven: fill,
          rowOdd: ground, rowEven: fill,
        },
      };
    },
  };
})({"roomy":{"nodeSpacing":28,"rankSpacing":26,"wrappingWidth":150,"padding":12},"tight":{"nodeSpacing":22,"rankSpacing":18,"wrappingWidth":92,"padding":8}});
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
  var EXPORT_DROP = '.round-chips, .lead-top, .round-end, .comment-btn, .comment-form, .comment-said, .comment-marks, .pin-layer, '
    + '.pull-out, .stage-fold, .fold-toggle, .btn-defer, .rank-grip, .rank-moves, .question-picks, .note-head, '
    + '.paste-hint, .thumb-remove, .strip-bar, .copy-btn, .ask-tabs, .ask-foot, '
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
  function scriptFree(html) {
    var doc = new DOMParser().parseFromString(html, 'text/html');
    qsa('script, noscript, object, embed, base, meta[http-equiv]', doc).forEach(function (el) { el.remove(); });
    stripActiveAttributes(doc);
    return doc;
  }

  // A mock as its still copy's srcdoc: each diagram whose source it holds drawn,
  // in the library's own colours, since what its script would have asked for went
  // with the script.
  async function stillHtml(srcdoc) {
    var doc = scriptFree(srcdoc);
    doc.documentElement.setAttribute('data-theme', activeTheme());
    var nodes = qsa('pre.mermaid, div.mermaid', doc);
    var svgs = await drawForFile(nodes.map(function (n) { return { source: n.textContent, config: { startOnLoad: false } }; }));
    nodes.forEach(function (n, i) { if (svgs[i]) n.innerHTML = svgs[i]; });
    return '<!DOCTYPE html>' + doc.documentElement.outerHTML;
  }

  // One stage of a round named 'page' as markup for the file: its page less what
  // the board wrote around it, under the kit's rules, each graph drawn in every
  // direction its page would try. A graph the library cannot draw stays as its
  // source, in a box, as in a stage.
  async function kitStage(srcdoc, page, theme) {
    var doc = scriptFree(srcdoc);
    qsa('style', doc).forEach(function (el, i) { if (i === 0 || el.hasAttribute('data-kit')) el.remove(); });
    qsa('a[href]', doc).forEach(function (a) {
      if (!/^https?:/i.test(a.getAttribute('href'))) return;
      a.setAttribute('target', '_blank');
      a.setAttribute('rel', 'noopener noreferrer');
    });
    qsa('pre', doc).forEach(function (pre) {
      if (!pre.classList.contains('mermaid')) pre.innerHTML = '<div class="kit-lines">' + pre.innerHTML + '</div>';
    });
    var jobs = [];
    var plans = qsa('pre.mermaid', doc).map(function (pre) {
      var source = pre.textContent;
      // The hood is one colour in both themes, and so are its graphs.
      var hood = pre.closest('.hood');
      var themes = theme === 'dark' && !hood ? ['dark', 'light'] : [theme];
      var ways = graphDraw.ways(source, false);
      var narrow = graphDraw.ways(source, true)[0];
      return { pre: pre, ways: ways, narrow: narrow, sets: themes.map(function (t, i) {
        var colours = Object.assign({}, KIT_COLOURS[t], hood ? KIT_COLOURS.hood : null);
        var config = graphDraw.config(function (name) { return colours[name === '--k-node' ? (page === 'go' ? '--go-node' : '--land-node') : name] || ''; });
        var set = { where: themes.length < 2 ? '' : i === 0 ? 'kit-screen' : 'kit-paper', jobs: {} };
        ways.concat(narrow).forEach(function (way) {
          if (!(way.name in set.jobs)) set.jobs[way.name] = jobs.push({ source: graphDraw.turned(source, way), config: config, kit: true }) - 1;
        });
        return set;
      }) };
    });
    var svgs = await drawForFile(jobs);
    plans.forEach(function (plan, g) {
      var drawn = plan.sets.map(function (set, i) {
        var own = {};
        Object.keys(set.jobs).forEach(function (name) { if (svgs[set.jobs[name]]) own[name] = svgs[set.jobs[name]]; });
        return Object.keys(own).length ? graphInFile('kit-graph-' + g + '-' + i, own, plan.ways, plan.narrow, graphDraw, set.where) : '';
      });
      if (!drawn[0]) { plan.pre.setAttribute('data-raw', ''); return; }
      plan.pre.innerHTML = drawn.join('');
      plan.pre.setAttribute('data-drawn', '');
    });
    var styles = qsa('style', doc.head).map(function (el) { return el.outerHTML; }).join('');
    return kitPage(kitFileStyle(KIT_FILE, page, theme), styles + doc.body.innerHTML);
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

  // Each of 'jobs', a diagram's 'source' under 'config', drawn through the one queue
  // every mermaid pass shares; null for one that cannot be. The library measures a
  // label in this page, under an id src/styles.mjs knows a kit page's graph by.
  function drawForFile(jobs) {
    var out = jobs.map(function () { return null; });
    if (!jobs.length) return Promise.resolve(out);
    return queueMermaidTask(async function () {
      try {
        var engine = await ensureMermaidEngine();
        if (jobs.some(function (j) { return j.kit; })) await graphDraw.faces();
        for (var i = 0; i < jobs.length; i++) {
          if (!jobs[i].source) continue;
          try {
            engine.initialize(jobs[i].config);
            out[i] = (await engine.render((jobs[i].kit ? 'cb-kit-diagram-' : 'cb-export-diagram-') + (nextExportDiagramId++), jobs[i].source)).svg;
          } catch (e) { out[i] = null; }
        }
      } catch (e) { /* no engine: a copy of what the page drew, or the source, stays */ }
      return out;
    });
  }

  // The round's markup, made into the file's content. With 'only', an element
  // inside 'section', the content is that element's copy alone.
  async function exportRoundContent(section, only) {
    var theme = activeTheme();
    var page = section.closest('.round').getAttribute('data-page');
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

    for (const p of frames) {
      var srcdoc = p[0].getAttribute('srcdoc');
      if (srcdoc == null) {
        var missing = document.createElement('p');
        missing.className = 'export-missing';
        missing.textContent = 'This mock was not loaded on the page, so the file does not carry it.';
        p[1].replaceWith(missing);
        continue;
      }
      if (page && p[0].hasAttribute('data-kit')) {
        var whole = document.createElement('div');
        whole.innerHTML = await kitStage(srcdoc, page, theme);
        p[1].replaceWith(whole.firstElementChild);
        continue;
      }
      var reported = p[0].__cbStageContentH;
      var height = Math.ceil(reported > 0 ? reported + STAGE_FRAME_EDGE : (p[0].getBoundingClientRect().height || 320));
      var width = Math.round(p[0].getBoundingClientRect().width) || 0;
      var frame = document.createElement('iframe');
      frame.className = 'html-stage';
      frame.setAttribute('sandbox', '');
      frame.setAttribute('title', 'Mock');
      frame.setAttribute('srcdoc', await stillHtml(srcdoc));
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
    }

    var themes = theme === 'dark' ? ['dark', 'light'] : ['light'];
    var svgs = await drawForFile([].concat.apply([], diagrams.map(function (p) {
      var source = mermaidSourceByBlock && mermaidSourceByBlock.has(p[0]) ? mermaidSourceByBlock.get(p[0]) : null;
      var laid = leadDrawn && leadDrawn.get(p[0]);
      if (source && laid) source = graphDraw.turned(source, laid.way);
      return themes.map(function (t) { return { source: source, config: { startOnLoad: false, theme: 'base', themeVariables: EXPORT_MERMAID_VARS[t] } }; });
    })));
    diagrams.forEach(function (p, i) {
      var drawn = svgs.slice(i * themes.length, (i + 1) * themes.length);
      if (drawn.length > 1 && drawn[0] && drawn[1]) p[1].innerHTML = '<div class="on-screen">' + drawn[0] + '</div><div class="on-paper">' + drawn[1] + '</div>';
      else if (drawn[0]) p[1].innerHTML = drawn[0];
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
    // A named round's folds stay as its page has them: a click opens one, and print opens all.
    qsa(page ? 'details.strip-before-measuring' : 'details', copy).forEach(function (d) {
      if (page) d.removeAttribute('open'); else d.setAttribute('open', '');
    });
    qsa('.folded, .stage-folded, .stage-opened, .stage-scrolls, .strip-viewing, .strip-before-measuring', copy).forEach(function (el) {
      el.classList.remove('folded', 'stage-folded', 'stage-opened', 'stage-scrolls', 'strip-viewing', 'strip-over', 'strip-measuring', 'strip-before-measuring');
    });
    qsa('.note-field', copy).forEach(function (field) {
      if (!field.textContent.trim() && !field.querySelector('img')) field.remove();
    });
    qsa('[draggable], [tabindex], [aria-disabled]', copy).forEach(function (el) {
      el.removeAttribute('draggable');
      el.removeAttribute('tabindex');
      if (el.classList.contains('comment-anchor')) { el.removeAttribute('role'); el.removeAttribute('title'); }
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
  // again while it has not answered, since a frame just shown answers nothing
  // before its new size reaches it; one that never does keeps the box it has. A
  // stage put in a moment ago can answer before its pictures are in, short by
  // all of them, so it is asked until it has loaded, or for LOAD_WAIT_MS.
  var LOAD_WAIT_MS = 5000;
  async function askStageHeights(section) {
    var unheard = function (frame) { return !(frame.__cbStageContentH > 0); };
    var loading = function (frame) { return frame.__cbStageLoaded === false; };
    var frames = qsa('iframe.html-stage', section);
    var until = Date.now() + LOAD_WAIT_MS;
    for (var i = 0; Date.now() < until; i++) {
      var asked = frames.filter(function (frame) { return loading(frame) || (i < 10 && unheard(frame)); });
      if (!asked.length) return;
      asked.forEach(function (frame) { postToStage(frame, { type: 'height' }); });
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
  // out either, nor does a strip that stands as a closed row, so each is opened unseen for as
  // long ('.strip-before-measuring'), and closed again after unless the reader opened it meanwhile, which takes
  // the mark off it.
  async function downloadRound(section) {
    var n = Number(section.getAttribute('data-round'));
    if (section.querySelector('iframe.html-stage[data-held]')) await fillHeldStages();
    if (isPageRound(blocksOfRound(n), roundEntry(n))) {
      await downloadMock(section.querySelector('iframe.html-stage'), exportFileName(board.title, n));
      return;
    }
    var strips = qsa('.strip-viewing', section);
    var closed = qsa('details.strip-before:not([open]), details.strip-fold:not([open])', section);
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
      theme: activeTheme(),
      roundN: n,
      roundTitle: round.title || '',
      page: section.getAttribute('data-page'),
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
      theme: activeTheme(),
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
  // label says the same words. It goes at the control's next press, and for the top
  // strip's control when the reader flips to another round (goToRound).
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

  // Full size's Download.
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
    deleteQueued(Number(item.getAttribute('data-pending-id')));
  });

  function deleteQueued(id) {
    pendingComments = removePendingComment(pendingComments, id);
    refreshPins(document);
    // A form still open, reopened on the entry just deleted
    // instead of resubmitted: close it rather than leaving stale prefilled
    // text that would otherwise queue right back as a brand-new comment.
    var openForm = document.querySelector('.comment-form[data-editing-id="' + id + '"]');
    if (openForm) commentBox.cancel(openForm);
  }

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
    drafts.keepImages(key, list, waitingImages[key]);
    var form = key.indexOf('comment:') === 0 && document.querySelector('form#comment-form-' + key.slice(8));
    if (form) keepCommentForm(form); else updateQuestionsLeftPill();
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

  /** Whether queued comment 'c' says anything: one that was a picture alone, which the
   * browser could not hand back, does not, and no Send takes it off the queue as sent. */
  function saysSomething(c) { return !!c.text || (c.images || []).length > 0; }

  /** Whether a Send may take queued comment 'c': it says something, and in its last words. */
  function goesOut(c) { return saysSomething(c) && !c.elsewhere; }

  /** Queued comments as a submit carries them: an 'images' list of data: URLs,
   * the key absent when there are none, and on a part of a mock 'drawn', the mock it was picked in
   * and its drawn name, which the daemon keeps for a part the mock's script draws. */
  function wireComments(list) {
    return list.map(function (c) {
      var out = { blockId: c.blockId, anchor: Object.assign({}, c.anchor), text: c.text };
      if (c.anchor.sha) out.drawn = { sha: c.anchor.sha, name: c.anchor.part || c.anchor.hint };
      delete out.anchor.part;
      delete out.anchor.sha;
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
  // held (heldWayOut, heldPageWayOut). A press that must not go once an image is lost
  // gives its 'stop', which hands its buttons back.
  var imageReads = 0;
  var afterReads = {};
  var readingImages = {};
  // The same for pictures the browser kept, and how often each composer was emptied by Cancel:
  // one still loading then is not wanted.
  var comingImages = {};
  var droppedImages = {};
  // A page round's way out held the same way, by round number: submitBoard's
  // heldWayOut for the awaited page's own two buttons. Up here because the page's
  // first repaint may send a lapsed round's kept queue (flushPendingOnExpiry).
  var heldPageWayOut = {};
  function afterImageReads(key, fn, stop) {
    if (!imageReads) return false;
    afterReads[key] = { go: fn, stop: stop };
    return true;
  }
  /** An image is lost, so a Send or Discuss held for it would go without it: the press is
   * dropped, and the next one is the reader's own answer to what they are told. */
  function stopHeldWaysOut() {
    Object.keys(afterReads).forEach(function (k) {
      var stop = afterReads[k].stop;
      if (!stop) return;
      delete afterReads[k];
      stop();
    });
  }
  function imageReadDone() {
    if (--imageReads) return;
    var waiting = afterReads;
    afterReads = {};
    // Each on its own: one that throws must not keep the next from running, since
    // a held Send or Discuss hands its buttons back only inside its own.
    Object.keys(waiting).forEach(function (k) {
      try { waiting[k].go(); } catch (e) { if (window.console) console.error('A press held for an image failed', e); }
    });
    readRecast();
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
    var unread = [], dropped = droppedImages[key];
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
      if (droppedImages[key] !== dropped) return;
      setDraftImages(key, (draftImages[key] || []).concat(imgs.filter(Boolean)));
      if (unread.length) stopHeldWaysOut();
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
   * pressed first waits for them as it does for one still being pasted. A comment keeps
   * the names of those that do not come back in 'waiting', and the next load asks again. */
  function loadKeptImages(rows, comments) {
    var ids = [];
    function ask(refs) { refs.forEach(function (ref) { ids.push(ref.id); }); }
    rows.forEach(function (row) { ask(row.refs); });
    var dropped = Object.assign({}, droppedImages);
    rows.forEach(function (row) { comingImages[row.key] = true; });
    function wanted(row) { return droppedImages[row.key] === dropped[row.key]; }
    comments.forEach(function (c) { ask(c.waiting || []); });
    if (!ids.length) { drafts.sweep(); return; }
    function sayLost(n) {
      if (!n) return;
      stopHeldWaysOut();
      sayInSendBar(currentRound, n + (n === 1 ? ' pasted image' : ' pasted images') + ' could not be brought back.');
    }
    imageReads++;
    drafts.readImages(ids).then(function (found) {
      takeFromOtherTabs(); // a comment given its pictures is written anew
      function back(refs) { return refs.map(function (ref) { return found[ref.id]; }).filter(Boolean); }
      rows.filter(wanted).forEach(function (row) {
        var here = draftImages[row.key] || [];
        var list = back(row.refs);
        // Written again only where it differs from what is kept already.
        if (here.length || list.length < row.refs.length) setDraftImages(row.key, list.concat(here));
        else showDraftImages(row.key, list);
      });
      Object.keys(waitingImages).forEach(function (key) {
        var here = draftImages[key] || [];
        var came = back(waitingImages[key]).filter(function (img) { return !here.some(function (h) { return h.id === img.id; }); });
        waitingImages[key] = waitingImages[key].filter(function (ref) { return !found[ref.id]; });
        if (!waitingImages[key].length) delete waitingImages[key];
        if (came.length) setDraftImages(key, came.concat(here));
      });
      pendingComments.forEach(function (c) {
        if (!c.waiting) return;
        c.images = back(c.waiting).concat(c.images || []);
        c.waiting = c.waiting.filter(function (ref) { return !found[ref.id]; });
        if (!c.waiting.length) delete c.waiting;
      });
      refreshPins(document);
      sayLost(ids.filter(function (id) { return !found[id]; }).length);
      drafts.sweep();
    }, function () {
      rows.filter(wanted).forEach(function (row) { waitingImages[row.key] = row.refs; });
      sayLost(ids.length);
    }).then(come, come);
    function come() {
      rows.forEach(function (row) { delete comingImages[row.key]; });
      imageReadDone();
    }
  }

  /** Takes on what the other tabs of this board did to the queued comments: each time the
   * browser tells of a change, and again at a Send, which goes in the last words whichever
   * tab they were typed in, told or not. */
  function takeFromOtherTabs() {
    var before = pendingComments;
    pendingComments = drafts.fromOtherTabs(before);
    if (pendingComments === before) return;
    var lacking = pendingComments.filter(function (c) { return c.waiting && before.indexOf(c) === -1; });
    if (lacking.length) loadKeptImages([], lacking);
    refreshPins(document);
  }
  if (!readonly) {
    loadKeptImages(keptImages, pendingComments);
    window.addEventListener('storage', function (ev) {
      if (/^cb-draft:/.test(ev.key || '')) takeFromOtherTabs();
    });
  }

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
  // How a diagram read before the questions stands, by its pre: 'svgs' it as drawn in this theme
  // by the name of each way tried, 'way' the one on screen, 'room' the width that was picked for.
  var leadDrawn = typeof WeakMap === 'function' ? new WeakMap() : null;
  var AS_SENT = { name: 'as sent' };
  var LEAD_SCALE = {"least":1.1153846153846154,"most":1.3076923076923077};

  /** 'source' drawn off screen by the engine as it is set up now; null where it cannot be. */
  async function drawnAside(source) {
    var box = document.createElement('div');
    var node = document.createElement('pre');
    box.style.cssText = 'position:fixed;left:0;top:0;width:1200px;height:0;overflow:hidden;visibility:hidden';
    node.textContent = source;
    box.appendChild(node);
    document.body.appendChild(box);
    try {
      await mermaidMod.run({ nodes: [node], suppressErrors: true });
      var svg = node.querySelector('svg');
      if (svg) svg.remove();
      return svg;
    } catch (e) { return null; } finally { box.remove(); }
  }

  /** Lays a flowchart read before the questions out as a graph of a kit page is (src/kit.mjs's
   * graphDrawing) once it has no room as it was sent: closer, then top to bottom, and where none
   * has room the narrowest scrolls. One open at full size keeps its way, the width there being the window's.
   * Runs inside a pass, on the engine set up for the page. */
  async function layDiagram(preEl, fresh) {
    var svg = leadDrawn && preEl.closest('.lead-part') && preEl.querySelector('svg');
    var source = svg && mermaidSourceByBlock.get(preEl);
    if (!source) return;
    var kept = leadDrawn.get(preEl) || { way: AS_SENT };
    leadDrawn.set(preEl, kept);
    if (fresh) kept.svgs = { 'as sent': svg };
    var held = !!preEl.closest('.fs-on');
    if (!held) kept.room = preEl.clientWidth;
    var ways = held ? [kept.way] : [AS_SENT].concat(graphDraw.ways(source, document.documentElement.clientWidth < graphDraw.NARROW));
    var way = null;
    var least = Infinity;
    for (var i = 0; i < ways.length; i++) {
      var drawn = kept.svgs[ways[i].name] || (kept.svgs[ways[i].name] = await drawnAside(graphDraw.turned(source, ways[i])));
      if (!drawn) continue;
      var view = drawn.viewBox && drawn.viewBox.baseVal;
      var width = view && view.width > 0 ? view.width : 0;
      var fits = !width || !(kept.room > 0) || width * (ways[i].whole ? LEAD_SCALE.most : LEAD_SCALE.least) <= kept.room;
      if (!fits && width >= least) continue;
      way = ways[i];
      least = width;
      if (fits) break;
    }
    if (way) {
      kept.way = way;
      if (kept.svgs[way.name] !== svg) svg.replaceWith(kept.svgs[way.name]);
    }
    if (leadRooms) leadRooms.observe(preEl);
  }

  // The width a diagram stands in moves with the window, the outline and full size.
  // One being drawn for a new theme holds no picture as its width moves, so what stands in it is
  // asked for only at the pass's own turn.
  var layingOut = false;
  var leadRooms = typeof ResizeObserver !== 'function' ? null : new ResizeObserver(function (entries) {
    if (layingOut || !entries.some(function (e) { return movedRoom(e.target); })) return;
    layingOut = true;
    queueMermaidTask(runDiagramLayoutPass);
  });
  function movedRoom(preEl) {
    var kept = leadDrawn.get(preEl);
    return !!kept && preEl.isConnected && preEl.clientWidth > 0 && preEl.clientWidth !== kept.room && !preEl.closest('.fs-on');
  }
  async function runDiagramLayoutPass() {
    layingOut = false;
    var nodes = qsa('.lead-part pre.mermaid').filter(function (n) { return movedRoom(n) && !!n.querySelector('svg'); });
    var vars = nodes.length ? mermaidThemeVariables() : null;
    if (!vars) return;
    mermaidMod.initialize({ startOnLoad: false, theme: 'base', themeVariables: vars });
    for (var i = 0; i < nodes.length; i++) {
      await layDiagram(nodes[i], false);
      wireMermaidBlock(nodes[i], nodes[i].querySelector('svg'));
    }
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
      for (var i = 0; i < nodes.length; i++) await layDiagram(nodes[i], true);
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
      for (var i = 0; i < restorable.length; i++) await layDiagram(restorable[i], true);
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
  window.addEventListener('cb-theme-change', function () {
    redrawMermaidForTheme();
    broadcastStageMode();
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
  // agent to talk in chat before the next round. Both buttons post the SAME body to the SAME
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
  // what was typed on it, and its mark in the outline, and sends from its own page: the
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
   * has been answered or deferred, and once a round's only question has its note:
   * the reader has answered it in words. */
  function outstandingBlocks() {
    var blocks = pageQuestionBlocks();
    var answers = collectAnswers();
    var outstanding = [];
    if (answers.length === 1 && (answers[0].note.trim() || answers[0].images)) return outstanding;
    answers.forEach(function (a, i) {
      if (a.status === 'unanswered') outstanding.push(blocks[i]);
    });
    return outstanding;
  }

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
    questionsLeftPill.classList.toggle('visible', count > 0);
    var total = pageQuestionBlocks().length;
    var asks = total > 0 && askPage.asks(roundSectionEl(currentRound));
    askPage.refresh();
    if (!sendBtn) return;
    if (sendArmed && sendArmed.btn === sendBtn && sendArmed.owed !== count) disarmSend();
    sendLabel = asks ? 'Send ' + (total - count) + ' of ' + total : 'Send';
    sendBtn.classList.toggle('all-answered', asks && count === 0);
    paintWaysOut();
  }

  /** Where the answer to question 'qid' stands, as '{ status, choice }': what went out on a
   * sent round, else what this tab holds. */
  function answerStands(qid, widget) {
    // Off the board, not the page: a key press asks this once per question of the round.
    var block = (board.blocks || []).find(function (b) { return b.id === qid; });
    var round = block && roundEntry(block.round);
    if (round && round.status === 'sent') {
      var sent = (board.answers || {})[qid];
      return { status: sent ? sent.status : 'unanswered', choice: sent ? sent.choice : null };
    }
    var result = currentAnswer(qid, widget);
    return { status: answerStatus(qid, result), choice: result.choice };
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
  // A thread keeps its single board and its rounds become that board's pages,
  // landing on the newest and reached from the outline (src/outline.mjs). Exactly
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
  // Everything that names a round now reads currentRound: the outline's
  // current entry, whether <body> is
  // laid out as a page board, whether <body> is a sent page, and whether the
  // send bar may be used at all. refreshPages is the single place that writes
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
  // What Send reads while it says nothing else (updateQuestionsLeftPill).
  var sendLabel = sendBtn ? sendBtn.textContent : '';
  var discussLabel = discussBtn ? discussBtn.textContent : '';
  /** What the way out pressed on a round reads in place of its name, '{ round, action, text,
   * failed }': on its way from the press itself, then gone, or not. Null until one is pressed. */
  var wayOutSays = null;
  // How many page rounds' own Sends are out (submitPageRound), which leave the send bar alone.
  var pageSubmitsOut = 0;

  // What is said of each round whose held press was over before it went, for the return to it.
  var leftUnsent = {};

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
   * still be answered); only a sent round is settled. */
  function roundOwesAnswer(r) {
    if (!r || r.status === 'sent') return false;
    return (board.blocks || []).some(function (b) { return b.round === r.n && b.kind === 'question'; });
  }

  /** Repaint every place a
   * round's countdown or read-only state shows, from 'board.rounds' and this
   * reader's own clock -- '#round-meta' (the page board's own pill/meta slot,
   * for whichever round is CURRENT) and '#round-countdown' (the ordinary send
   * bar's, for whichever round is OPEN, page board or not). Called from
   * refreshPages (every flip and every push), from a periodic tick (so a round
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
    var fullpage = isPageRound(blocksOfRound(currentRound), roundEntry(currentRound));
    var cur = roundEntry(currentRound);
    // ADR.md entry 46's half that outlives the first paint (src/render.mjs's own
    // 'pageUncommentable' is the render-time half): the comment-mode toggle has
    // to go on a page board that was never awaited AND on one whose wait dies
    // while the reviewer is reading it -- so this asks the clock, which is why it
    // lives here rather than in refreshPages (which calls this on every flip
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
      qsa('.head-round .head-round-label').forEach(function (el) { el.textContent = roundNumberLabel(currentRound); });
      qsa('.corner-round .head-round-label').forEach(function (el) { el.textContent = roundPageLabel(currentRound, (cur && cur.title) || ''); });
      qsa('span.head-round-state').forEach(function (el) { el.textContent = m.text; });
    }
    var asks = questionBlocks(board);
    outline.show(currentRound, function (n) {
      var r = roundEntry(n);
      return !!r && r.status !== 'sent'
        && (roundWantsAnswer(r, asks) || holdsUnsentComment(n));
    });
    roundsList.show(currentRound);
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
   * (a new one arriving, an earlier one going sent), so the outline, the body's
   * layout classes and the send bar are always one consistent statement about
   * the same page.
   *
   * The outline's entries are the daemon's (src/outline.mjs's outlineMarkup):
   * this marks the one on screen and what waits, and a push reads them again. */
  function refreshPages() {
    // The layout follows the PAGE, not the board (entry 42: "a page-board round
    // is one page, filling the viewport; a question round is another"). This is
    // what lets one thread hold both -- the artifact keeps the full-viewport
    // page it was rendered as, and flipping to the question round puts the
    // ordinary column back with no reload.
    document.body.classList.toggle('page-board', isPageRound(blocksOfRound(currentRound), roundEntry(currentRound)));

    var name = pageName(board, roundEntry(currentRound));
    var heading = document.querySelector('.board-head h1');
    if (heading) heading.textContent = name || 'Untitled board';
    document.title = name || 'board';

    // What the round's section says it is, said on <body> for the rules that dress the
    // board round it. A 'body:has(.round-current...)' rule would have the browser lay the
    // whole page out again at each measure Mermaid takes: seconds for a page of diagrams.
    var section = roundSectionEl(currentRound);
    ['page', 'read'].forEach(function (what) {
      var says = section && section.getAttribute('data-' + what);
      if (says) document.body.setAttribute('data-round-' + what, says);
      else document.body.removeAttribute('data-round-' + what);
    });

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
    // commentMode true with no visible control left to turn it back off, for the
    // next round with a mock to open in. setCommentMode(false)
    // is the JS half: it turns the STATE off, not merely the control that
    // would have. Reachable from every refreshPages caller, including the SSE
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
    if (!submitInFlight) {
      if (wayOutSays && wayOutSays.failed && roundIsSent(wayOutSays.round)) sayWentAfterAll(wayOutSays.round, wayOutSays.action);
      if (wayOutSays && wayOutSays.round !== currentRound && !wayOutSays.failed && !heldWayOut) wayOutSays = null;
      setSendBarEnabled(currentPageSendable());
    }

    askPage.refresh();
    var asks = askPage.asks(roundSectionEl(currentRound));
    placeSendBar(asks);
    // The question and its pictures take the width, asked for as the page opens alone: a
    // reader who widens the outline beside it keeps it wide.
    if (shrunkFor !== currentRound) outline.shrink(asks);
    shrunkFor = currentRound;

    refreshAwaitDisplay();
    show.refresh();
    full.refresh();
  }

  /** The bar stands over a round that asks and under any other, in the document as on
   * screen, so the keyboard meets it where the eye does. */
  function placeSendBar(over) {
    var blocks = document.querySelector('div#blocks');
    if (!sendBar || !blocks || sendBar.parentElement !== blocks.parentElement) return;
    var order = Array.prototype.slice.call(sendBar.parentElement.children);
    if ((order.indexOf(sendBar) < order.indexOf(blocks)) === over) return;
    sendBar.parentElement.insertBefore(sendBar, over ? blocks : null);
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
    // An address naming a round follows the page, so a reload lands on what was being read.
    if (flipped) pictures.leave();
    var named = fragmentQuestion();
    if (flipped && named && named.round !== n) writeAddress('replaceState', '#round:' + n);
    qsa('.round').forEach(function (s) { s.classList.toggle('round-current', s === section); });
    // The arriving page's diagrams are drawn now, not at load: a diagram drawn
    // while its round was the hidden page is blank (mermaidNodeOnScreen), so
    // the render pass left them as source until this flip. Queued, so it runs
    // after this flip has settled and skips anything already drawn.
    renderMermaidBlocks(section);
    // The arriving page's stages, held when the page was served (ADR 164), are read now,
    // in one read with any others still held on it.
    if (flipped) fillHeldStages();
    refreshPages();
    // ADR.md entry 40's chrome belongs to the page that earned it, so it is
    // re-derived here from whatever the page flipped TO last reported -- after
    // refreshPages, which is what puts (or takes) 'page-board' on <body>.
    //
    // Derived, never cleared, and that is the whole fix for the return flip: an
    // arriving page whose stage was left scrolled halfway down comes back at that
    // same offset (a display:none frame keeps its inner scroll and fires no event
    // on re-show -- QUIRKS.md), so a clear-on-flip left the reviewer mid-artifact
    // with an expanded header over the top of it and no way back up until they
    // happened to scroll again. Reading the record instead makes the flip in and
    // the flip out the same computation.
    //
    // Derived here on the flip and NOT in refreshPages: that function is a
    // repaint, called on hydrate and on an SSE catch-up as well as from here, and
    // an earlier version that cleared there wiped the condensed header out from
    // under a reviewer who was still scrolled into the artifact and had not
    // flipped anywhere.
    //
    refreshStageChrome();
    // The band belongs to the page just flipped TO, as the chrome above does: a page board arriving here needs its
    // stage topped up, and a round that isn't one is simply ignored by
    // reportStageBand's own page-board gate.
    reportStageBand();
    // The arriving page's end is watched from here, unseen until it reports.
    if (flipped) setupSendBarDock();
    updateQuestionsLeftPill();
    refreshPins(document);
    // On disk the read-only banner stands over the header, and is part of the page's top.
    var top = readonly || askPage.asks(section) ? document.querySelector('div.board-shell') : section;
    if (scroll !== false && top && top.scrollIntoView) top.scrollIntoView({ block: 'start' });
    if (flipped && leftUnsent[n]) {
      if (roundEntry(n).status !== 'sent') sayInSendBar(n, leftUnsent[n]);
      delete leftUnsent[n];
    }
    readRecast();
  }

  // --- a round that asks shows one question at a time (src/question-page.mjs) ---

  var shrunkFor = null;
  var askKept = null;
  try { if (!readonly) askKept = JSON.parse(window.sessionStorage.getItem('cb-ask:' + boardId)); } catch (e) { /* storage off */ }
  function keepAsk(state) {
    if (readonly) return;
    try { window.sessionStorage.setItem('cb-ask:' + boardId, JSON.stringify(state)); } catch (e) { /* storage off: a reload opens on the first */ }
  }

  var nameOfRound = function nameOfRound(round, blocks) {
  if (round.page === 'go' || round.page === 'landing') return { page: round.page, named: true };
  var actions = [];
  function visit(b) {
    if (!b) return;
    if (b.kind === 'question') {
      if (b.action) actions.push(b.action);
      (b.context || []).forEach(visit);
      (b.options || []).forEach(function (o) { visit(o && o.block); });
    }
    if (b.kind === 'compare') {
      visit(b.left && b.left.block);
      visit(b.right && b.right.block);
    }
  }
  (blocks || []).forEach(function (b) { if (b && b.round === round.n) visit(b); });
  var title = String(round.title || '').trim();
  var page = null;
  if (actions.indexOf('fire') !== -1) page = 'go';
  else if (actions.indexOf('merge') !== -1) page = 'landing';
  else if (/: (?:ready to build|building)$/i.test(title)) page = 'go';
  else if (/(?:^|\s)landing brief(?: \d+)?(?:, [^:]{1,60}| \([^()]{1,60}\))?$/i.test(title)) page = 'landing';
  return { page: page, named: false };
};
  var asksOnPages = function asksOnPages(round, blocks) {
  if (!round || nameOfRound(round, blocks).page) return false;
  return (blocks || []).some(b => b && b.round === round.n && b.kind === 'question');
};
  function toPageTop() {
    var shell = document.querySelector('div.board-shell');
    if (shell && shell.scrollIntoView) shell.scrollIntoView({ block: 'start', behavior: 'instant' });
  }

  var makeQuestionPage = function makeQuestionPage(opts) {
  var nav = document.querySelector('nav.ask-steps');
  // The step on screen of each round, `{ id, i }`: by id, else by place, since an amend that
  // names no ids mints a question a new one.
  var at = (opts.kept && opts.kept.at) || {};
  var seen = (opts.kept && opts.kept.seen) || {};

  function all(sel, from) { return Array.prototype.slice.call(from.querySelectorAll(sel)); }
  function asks(section) { return !!section && section.classList.contains('round-asks'); }
  function roundOf(section) { return section.getAttribute('data-round'); }
  function idOf(step) { return step ? step.getAttribute('data-block-id') : 'lead'; }
  function hide(el, off) { if (off) el.setAttribute('hidden', ''); else el.removeAttribute('hidden'); }
  function has(el, name) { return !!el.classList && el.classList.contains(name); }

  /** The round's steps in order: null for the blocks before the questions, when it has any,
   * then each question. */
  function stepsOf(section) {
    var blocks = Array.prototype.slice.call(section.children).filter(function (el) { return has(el, 'block'); });
    var asked = blocks.filter(function (el) { return has(el, 'ask-question'); });
    return (asked.length < blocks.length ? [null] : []).concat(asked);
  }

  function placeOf(section, steps) {
    var kept = at[roundOf(section)];
    if (!kept) return 0;
    for (var i = 0; i < steps.length; i++) if (idOf(steps[i]) === kept.id) return i;
    return Math.max(0, Math.min(kept.i, steps.length - 1));
  }

  function keep() { opts.keep({ at: at, seen: seen }); }

  function pictureShown(question) {
    var pictures = all('.ask-picture', question);
    var want = seen[idOf(question)];
    var kept = pictures.filter(function (p) { return p.getAttribute('data-picture-key') === want; })[0];
    if (kept) return kept;
    var picked = [].concat(opts.stands(idOf(question), question.getAttribute('data-widget')).choice || []);
    return pictures.filter(function (p) { return p.hasAttribute('data-option') && picked.indexOf(p.getAttribute('data-option')) !== -1; })[0] || pictures[0];
  }

  function paintPictures(question) {
    var shown = pictureShown(question);
    if (!shown) return;
    all('.ask-picture', question).forEach(function (p) { p.classList.toggle('is-shown', p === shown); });
    all('.ask-tab', question).forEach(function (tab) {
      if (tab.getAttribute('data-ask-picture') === shown.getAttribute('data-picture-key')) tab.setAttribute('aria-current', 'true');
      else tab.removeAttribute('aria-current');
    });
    var comment = question.querySelector('.ask-tabs .comment-btn');
    if (comment) hide(comment, !shown.hasAttribute('data-commentable'));
  }

  function said(stand, widget) {
    if (stand.status === 'deferred') return 'Deferred';
    if (stand.status !== 'answered') return '';
    if (widget === 'text') return 'Written';
    var picked = [].concat(stand.choice || []);
    if (widget === 'multi' && picked.length > 1) return picked.length + ' picked';
    return String(picked[0] || '');
  }

  function drawNav(steps, i) {
    if (!nav) return;
    var first = steps[0] ? 1 : 0;
    opts.fillRow(nav, steps.length, i, 'step', function (btn, k) {
      var step = steps[k];
      if (!has(btn, 'ask-step')) {
        btn.className = 'ask-step';
        btn.innerHTML = '<b></b><span></span>';
      }
      var widget = step ? step.getAttribute('data-widget') : '';
      var pick = step ? said(opts.stands(idOf(step), widget), widget) : '';
      var prompt = step ? step.querySelector('.question-prompt') : null;
      var name = step ? 'Question ' + (k + first) + (prompt ? ': ' + prompt.textContent : '') : 'What the questions are about';
      btn.setAttribute('data-ask-step', String(k));
      btn.classList.toggle('is-lead', !step);
      btn.classList.toggle('is-done', !!pick);
      btn.querySelector('b').textContent = step ? String(k + first) : 'Read first';
      btn.querySelector('span').textContent = pick;
      btn.setAttribute('title', name + (pick ? ' (' + pick + ')' : ''));
      btn.setAttribute('aria-label', name + (pick ? ', ' + pick : ''));
    });
  }

  /** Scrolls the row until the step `btn` stands whole in it; the browser leaves one that is
   * partly in sight where it is when the Tab key lands on it. */
  function inRow(btn) {
    if (!btn || !btn.getBoundingClientRect) return;
    var row = nav.getBoundingClientRect();
    var box = btn.getBoundingClientRect();
    if (box.left < row.left) nav.scrollLeft -= row.left - box.left;
    else if (box.right > row.right) nav.scrollLeft += box.right - row.right;
  }

  function paint(section) {
    var steps = stepsOf(section);
    if (!steps.length) return;
    var i = placeOf(section, steps);
    var on = steps[i];
    at[roundOf(section)] = { id: idOf(on), i: i };
    section.classList.toggle('asks-lead', !on);
    steps.forEach(function (step) {
      if (!step) return;
      step.classList.toggle('is-asked', step === on);
      paintPictures(step);
    });
    all('.ask-move[data-ask-move]', on || section).forEach(function (btn) {
      var to = i + Number(btn.getAttribute('data-ask-move'));
      btn.disabled = to < 0 || to >= steps.length;
    });
    if (on) {
      var last = i === steps.length - 1;
      hide(on.querySelector('.ask-move[data-ask-move="1"]'), last);
      hide(on.querySelector('.ask-send'), !last || !opts.sendable(section));
    }
    var to = section.querySelector('.ask-to');
    if (to) to.textContent = opts.toQuestions(steps.length - (steps[0] ? 0 : 1));
    if (section !== opts.section()) return;
    document.body.classList.toggle('asks-split', !!on && has(on, 'has-pictures'));
    drawNav(steps, i);
  }

  function refresh() {
    var section = opts.section();
    var on = asks(section);
    document.body.classList.toggle('asks-page', on);
    if (on) paint(section);
    else document.body.classList.remove('asks-split');
  }

  function goTo(section, i) {
    var steps = stepsOf(section);
    if (i < 0 || i >= steps.length) return;
    at[roundOf(section)] = { id: idOf(steps[i]), i: i };
    keep();
    paint(section);
    opts.moved(steps[i] || section);
  }

  function see(question, picture) {
    seen[idOf(question)] = picture.getAttribute('data-picture-key');
    keep();
    paintPictures(question);
  }

  function reveal(el) {
    var section = el && el.closest ? el.closest('.round') : null;
    if (!asks(section)) return;
    var step = el;
    while (step && step.parentElement !== section) step = step.parentElement;
    if (!step) return;
    all('.lead-more', step).forEach(function (row) { row.setAttribute('open', ''); });
    var steps = stepsOf(section);
    var question = steps.indexOf(step) !== -1 ? step : null;
    at[roundOf(section)] = { id: idOf(question), i: Math.max(0, steps.indexOf(question)) };
    var picture = question && el.closest('.ask-picture');
    if (picture) seen[idOf(question)] = picture.getAttribute('data-picture-key');
    keep();
    paint(section);
  }

  if (nav) nav.addEventListener('focusin', function (ev) { inRow(ev.target); });
  document.addEventListener('click', function (ev) {
    var hit = ev.target && ev.target.closest ? ev.target.closest('.ask-step, .ask-move, .ask-tab, .ask-full, [data-choice]') : null;
    if (!hit || hit.disabled) return;
    var section = has(hit, 'ask-step') ? opts.section() : hit.closest('.round');
    if (!asks(section)) return;
    if (has(hit, 'ask-step')) { goTo(section, Number(hit.getAttribute('data-ask-step'))); return; }
    if (has(hit, 'ask-send')) { opts.send(); return; }
    if (has(hit, 'ask-move')) { goTo(section, placeOf(section, stepsOf(section)) + Number(hit.getAttribute('data-ask-move'))); return; }
    var question = hit.closest('.ask-question');
    if (!question) return;
    if (has(hit, 'ask-full')) { opts.full(question, hit); return; }
    var tab = has(hit, 'ask-tab');
    var want = hit.getAttribute(tab ? 'data-ask-picture' : 'data-choice');
    var picture = all('.ask-picture', question).filter(function (p) { return p.getAttribute(tab ? 'data-picture-key' : 'data-option') === want; })[0];
    if (picture) see(question, picture);
  });

  return { refresh: refresh, reveal: reveal, see: see, asks: asks, split: function () { return document.body.classList.contains('asks-split'); } };
};
  var askPage = makeQuestionPage({
    section: function () { return roundSectionEl(currentRound); },
    stands: answerStands,
    moved: function (el) {
      if (sendArmed) disarmSend();
      if (askPage.split()) qsa('.question-head, .ask-answer', el).forEach(function (part) { part.scrollTop = 0; });
      toPageTop();
      el.setAttribute('tabindex', '-1');
      if (el.focus) el.focus({ preventScroll: true });
      // An address that names the question just left would bring a reload back to it.
      if (/^#question:/.test(location.hash)) keepPlace();
      outline.stepped();
    },
    sendable: function (section) { return !readonly && (section.classList.contains('round-open') || !!saidBy('send')); },
    send: function () { if (sendBtn && !sendBtn.disabled) pressWayOut(sendBtn, currentRound, 'send'); },
    full: function (question, btn) { full.open(question, btn); },
    kept: askKept,
    keep: keepAsk,
    fillRow: fillRow,
    toQuestions: function toQuestions(n) {
  return n === 1 ? 'To the question' : 'To the ' + n + ' questions';
},
  });

  // --- one picture, in its place (src/picture-link.mjs) ---

  var makePictureLink = function makePictureLink(opts) {
  var SETTLE_MS = 4000;
  var now = null, landings = 0;

  function heightOf(section) { return section ? section.getBoundingClientRect().height : 0; }
  function frameOf(el) { return el.querySelector('iframe.html-stage'); }
  /** The graph a text draws in place of its nth fence, or the text where that did not draw. */
  function graphIn(el, nth) { return (nth && el.querySelectorAll('pre.mermaid')[nth - 1]) || el; }

  function leave() {
    if (now && now.sizes) now.sizes.disconnect();
    now = null;
  }

  /** Where the page stands now is where it was put. */
  function placed() {
    if (!now) return;
    now.offset = window.pageYOffset;
    now.height = heightOf(opts.section());
  }

  function place() {
    var el = now && opts.find(now.block);
    if (!el || (now.until && Date.now() > now.until)) { leave(); return; }
    var node = now.node && now.node(), at = node || graphIn(el, now.graph);
    var pane = el.closest('.ask-pane');
    var told = !!now.ref && opts.tell(frameOf(el), { type: 'picture', ref: now.ref, ring: now.ring && !now.until, id: now.id });
    if (opts.over(node)) {
      // Full size holds the picture alone, and a mock in it has scrolled itself.
    } else if (pane && opts.ask.split()) {
      opts.top();
      at.scrollIntoView({ block: 'nearest', behavior: 'instant' });
    } else if (pane && !now.graph && !node) opts.scrollTo(pane);
    else if (!told) opts.scrollTo(at);
    if (node) at.scrollIntoView({ block: 'nearest', inline: 'nearest', behavior: 'instant' });
    if (!now.until && (told || !now.ref)) {
      now.until = Date.now() + SETTLE_MS;
      if (!told && now.ring && (now.graph || (!pane && !el.classList.contains('strip-block')))) opts.ring(at);
    }
    placed();
  }

  function found(block) {
    var el = opts.find(block), section = opts.section();
    return el && section && el.closest('.round') === section ? el : null;
  }

  function land(block, which) {
    leave();
    var el = found(block);
    if (!el) return false;
    opts.ask.reveal(el);
    var strip = el.classList.contains('strip-block');
    if (which && strip) opts.strip(el, which - 1);
    now = { block: block, ref: which && frameOf(el) ? opts.figure(block, which) : null, graph: which && !strip && !frameOf(el) ? which : 0, ring: true, until: 0, id: ++landings };
    if (now.graph || strip) opts.unfold(el);
    settle();
    return true;
  }

  function reach(block, ref, node) {
    leave();
    if (!found(block)) return false;
    now = { block: block, ref: ref, graph: 0, node: node, ring: false, until: 0, id: ++landings };
    settle();
    return true;
  }

  function settle() {
    var section = opts.section();
    place();
    if (now && typeof ResizeObserver === 'function') {
      now.sizes = new ResizeObserver(function () {
        if (now && now.height !== heightOf(opts.section())) place();
      });
      now.sizes.observe(section);
    }
  }

  function heard(frame) {
    if (!now || !now.ref) return;
    var el = opts.find(now.block);
    if (el && frameOf(el) === frame) place();
  }

  function placing(frame, id) {
    var el = now && now.ref && now.id === id ? opts.find(now.block) : null;
    return !!el && frameOf(el) === frame;
  }

  ['wheel', 'touchmove', 'pointerdown', 'keydown'].forEach(function (type) {
    window.addEventListener(type, leave, { capture: true, passive: true });
  });
  // A press inside a stage reaches the board as the focus leaving its window.
  window.addEventListener('blur', leave);
  // A wheel turned over a stage reaches the board as a scroll alone.
  window.addEventListener('scroll', function () {
    if (!now || !now.until || now.height !== heightOf(opts.section())) return;
    if (Math.abs(window.pageYOffset - now.offset) > 2) leave();
  }, { passive: true });

  return { land: land, reach: reach, leave: leave, heard: heard, placing: placing, placed: placed };
};
  var ringForAMoment = function ringForAMoment(el, offset) {
  if (!el || typeof el.animate !== 'function') return;
  var ring = { outline: '3px solid #4f7cf7', outlineOffset: offset };
  el.animate([ring, Object.assign({ offset: 0.6 }, ring), { outline: '3px solid transparent', outlineOffset: offset }], 2400);
};
  var pictures = makePictureLink({
    find: drawnBlock,
    section: function () { return roundSectionEl(currentRound); },
    figure: function (block, which) {
      var marks = stageMarksOf(block);
      var figure = marks && marks.figures[which - 1];
      return figure ? figure.ref : null;
    },
    ask: askPage,
    strip: showStripShot,
    unfold: function (el) {
      if (el.classList.contains('folded')) setFoldState(el, false);
      openStripRow(el, true);
    },
    tell: function (frame, message) {
      if (!isWiredStage(frame)) return false;
      postToStage(frame, message);
      return true;
    },
    top: toPageTop,
    scrollTo: function (el) {
      if (typeof window.scrollTo === 'function') scrollBoardSo(el.getBoundingClientRect().top, headClear(), 'instant');
    },
    ring: function (el) { ringForAMoment(el, '2px'); },
    over: function (node) {
      if (!full.on()) return false;
      if (node && lens && lens.open) lensShow(node);
      return true;
    },
  });

  /** The round the page's address names, or null. */
  function addressRound() {
    var m = /^#(?:round|picture):([0-9]+)/.exec(location.hash || '');
    return m ? Number(m[1]) : null;
  }

  function writeAddress(how, hash) {
    if (location.hash === hash || !window.history || typeof window.history[how] !== 'function') return;
    window.history[how](null, '', hash);
  }

  /** The entry the reader is about to leave names the round they are on, so Back finds it
   * on a board opened at no round. */
  function keepPlace() {
    if (addressRound() !== currentRound) writeAddress('replaceState', '#round:' + currentRound);
  }

  function holdsUnsent() { return imageReads > 0 || !!drafts.alone(pendingComments); }

  /** The link 'a' to a round of another board was pressed: it opens in this tab, which Back
   * then finds as it was, or in one of its own where this one would take something with it. That
   * one has this tab as its opener, so the browser copies this one's sessionStorage into it: the
   * views, the rounds left and the questions they were left on. */
  function leaveBy(a) {
    if (holdsUnsent()) {
      a.setAttribute('target', '_blank');
      a.setAttribute('rel', 'opener');
      cameFrom.keep();
      left.keep();
      return;
    }
    a.removeAttribute('target');
    a.removeAttribute('rel');
    keepPlace();
  }

  // Each round whether an amend made it a page of another kind than the one drawn: a go page's
  // Fire joined the questions, or the post named it. Its blocks alone do not redraw that.
  var recast = {};
  function noteRecast(round, blocks) {
    var section = roundSectionEl(round.n);
    recast[round.n] = !!section && (askPage.asks(section) !== asksOnPages(round, blocks)
      || section.getAttribute('data-page') !== (round.page || null));
  }

  /** Reads the page again where that is the round on screen, which its address keeps, and what is
   * typed and picked there too (src/drafts.mjs); not while this tab alone holds some of it, a
   * picture is being read or a Send is out. Show and full size are not cut short: each comes here
   * as it closes, and so does a picture once it is read and once it is kept, and a Send once it
   * is answered. */
  function readRecast() {
    if (!recast[currentRound] || show.on() || full.on() || typeof location.reload !== 'function') return;
    if (submitInFlight || pageSubmitsOut || holdsUnsent()) return;
    delete recast[currentRound];
    keepPlace();
    location.reload();
  }

  function showPicture(n, block, which) {
    if (n !== currentRound) goToRound(n, false);
    if (sendArmed) disarmSend();
    if (!pictures.land(block, which)) goToRound(n);
  }

  /** Goes to round 'n' at the reader's own press, so its Send goes back to the round they
   * pressed it on; 'picture' is a picture there to show, as its address names it. */
  function openRound(n, picture) {
    if (n !== currentRound && roundSectionEl(n)) cameFrom.opened(roundAddress(n));
    if (!picture || !roundSectionEl(n)) {
      if (n === currentRound && addressRound() !== null) writeAddress('replaceState', '#round:' + n);
      goToRound(n);
      return;
    }
    // Back brings the scroll back, not the question, so a move inside a round that asks is no
    // entry of its own.
    var stays = n === currentRound && askPage.asks(roundSectionEl(n));
    if (!stays) keepPlace();
    writeAddress(stays ? 'replaceState' : 'pushState', '#picture:' + n + ':' + picture);
    var at = picture.split(':');
    showPicture(n, at[0], Number(at[1]) || 0);
  }

  function roundAddress(n, of) { return '/b/' + encodeURIComponent(of || boardId) + '#round:' + n; }
  var cameFrom = (function keepCameFrom(key, at) {
  var MOST = 200;
  var trail = [];
  var going = null;
  var reloaded = false;
  function pathOf(address) { return String(address).split(/[?#]/)[0]; }
  function last() {
    var here = at();
    for (var i = trail.length - 1; i >= 0; i--) {
      if (trail[i].at !== here && (!trail[i].to || trail[i].to === here)) return i;
    }
    return -1;
  }
  function back() {
    var i = last();
    return i < 0 ? '/' : trail[i].at;
  }
  try {
    var kept = JSON.parse(window.sessionStorage.getItem(key)) || {};
    reloaded = pathOf(kept.at) === pathOf(at());
    trail = (kept.from || []).concat(reloaded ? [] : [{ at: kept.at }]).filter(function (view) {
      return typeof view.at === 'string' && /^\/(?!\/)/.test(view.at);
    });
  } catch (e) { /* storage off or unreadable: the tab came from no view */ }
  function keep() {
    var left = going || { at: at(), from: trail };
    going = null;
    try { window.sessionStorage.setItem(key, JSON.stringify({ at: left.at, from: left.from.slice(-MOST) })); } catch (e) { /* storage off */ }
  }
  window.addEventListener('pagehide', keep);
  return {
    opened: function (to) { trail = trail.concat([{ at: at(), to: to }]); },
    back: back,
    goBack: function () {
      var here = at();
      var to = back();
      trail = trail.slice(0, Math.max(last(), 0)).filter(function (view) { return view.at !== here && view.to !== here; });
      if (pathOf(to) !== pathOf(here)) going = { at: to, from: trail };
      return to;
    },
    returned: function (to) {
      var i = trail.map(function (view) { return view.at; }).lastIndexOf(to);
      if (i < 0) for (i = trail.length; i > 0 && /#round:[0-9]+$/.test(trail[i - 1].at); i--);
      // This page keeps its own trail where the round is on another: the browser's Back finds it so.
      if (pathOf(to) !== pathOf(at())) going = { at: to, from: trail.slice(0, i) };
      else trail = trail.slice(0, i);
    },
    keep: keep,
    reloaded: reloaded,
  };
})("cb-came-from", function () { return roundAddress(currentRound); });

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
   * nothing left to reach) leaves the bar in its ordinary floating state. */
  function setupSendBarDock() {
    if (readonly) return;
    if (!sendBar) return;
    if (typeof IntersectionObserver !== 'function') return;
    if (sendBarDockObserver) sendBarDockObserver.disconnect();
    var page = roundSectionEl(currentRound);
    var rail = page ? page.querySelector('.round-end') : null;
    if (!rail) { sendBar.classList.remove('docked'); return; }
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
    // '--doc-w' is measured: the bar grows a row on narrow
    // windows (the 560px breakpoint near the end of src/styles.mjs).
    var barHeight = sendBarDockHeight = Math.round(sendBar.getBoundingClientRect().height);
    sendBarDockObserver = new IntersectionObserver(function (entries) {
      var entry = entries[0];
      sendBar.classList.toggle('docked', !!entry && entry.isIntersecting);
    }, { rootMargin: '0px 0px -' + barHeight + 'px 0px' });
    sendBarDockObserver.observe(rail);
  }

  var sendBarDockHeight = 0;

  /** The dock's margin is the bar's height, so it is taken again when that changes. */
  function redockSendBar() {
    if (!sendBarDockObserver) return;
    if (Math.round(sendBar.getBoundingClientRect().height) !== sendBarDockHeight) setupSendBarDock();
  }

  /** Where the parts of the round on screen stand, in window coordinates, in page order: a
   * block that is no stage is one part under its title, and a stage names its own, which it
   * reports ('cb-stage-parts') once it has laid itself out. On a page that asks, a part on
   * another step than the one on screen stands nowhere: 'show' goes to its step, and opens a
   * closed row. 'go' brings any other there, what it is or sits in opened, and holds it there
   * while the page over it still moves (src/picture-link.mjs). */
  function partSpots() {
    var section = roundSectionEl(currentRound);
    var step = section && askPage.asks(section) ? (section.classList.contains('asks-lead') ? null : section.querySelector('.ask-question.is-asked')) : undefined;
    var spots = [];
    blocksOfRound(currentRound).forEach(function (b) {
      var el = section && findBlockEl(section, b.id);
      if (!el) return;
      if (step !== undefined && (el.classList.contains('ask-question') ? el : null) !== step) {
        (b.kind === 'html' ? (stageMarksOf(b.id) || { parts: [] }).parts.map(function (p) { return p.name; }) : [b.title]).forEach(function (name) {
          if (name) spots.push({ name: name, show: function () { askPage.reveal(el); } });
        });
        return;
      }
      var frame = b.kind === 'html' ? el.querySelector('iframe.html-stage') : null;
      if (frame) {
        var top = frame.getBoundingClientRect().top;
        var stored = stageMarksOf(b.id);
        (frame.__cbStageParts ? frame.__cbStageParts.parts : []).forEach(function (p, i) {
          spots.push({ name: p.name, top: top + p.top, go: function () { pictures.reach(b.id, stored.parts[i].ref); } });
        });
      } else if (b.kind !== 'html' && b.title) {
        var at = { name: b.title, top: el.getBoundingClientRect().top, go: function () {
          openStripRow(el, true);
          pictures.reach(b.id, null);
        } };
        if (el.querySelector('.lead-more:not([open])')) at.show = function () { askPage.reveal(el); };
        spots.push(at);
      }
    });
    return spots;
  }

  // False until the page has reached the round its address names, at once where it is painted on
  // it, else once loaded: one it was only painted on until then was never left.
  var addressed = fragmentQuestion();
  var roundNamed = addressed ? addressed.round
    : location && location.hash === '#open-round' ? openRoundNumber()
    : onStrandedRound() ? oldestAwaitedRoundNumber() : null;
  var landed = roundNamed === null || roundNamed === currentRound;
  var left = readonly ? null : (function keepLeft(key, opts) {
  var MOST = 20;
  var left = [];
  var going = null;

  function is(a) { return function (b) { return b.board === a.board && b.n === a.n; }; }
  function others(view) { return left.filter(function (v) { return !is(view)(v); }); }
  function here(n) { return { board: opts.board, n: n, unsent: opts.unsent(n) }; }
  function rounds() { return left.map(function (v) { return v.board === opts.board ? here(v.n) : v; }); }
  function add(view) { left = [view].concat(others(view)).slice(0, MOST); }
  function read(reloaded) {
    try {
      var kept = JSON.parse(window.sessionStorage.getItem(key)) || {};
      left = (kept.left || []).filter(function (v) { return typeof v.board === 'string' && v.n > 0; });
      if (kept.at && !reloaded) add(kept.at);
    } catch (e) { /* storage off or unreadable: what this page saw left */ }
  }

  read(opts.reloaded);
  function keep() {
    var n = going ? null : opts.at();
    var kept = { at: n === null ? null : here(n), left: going || rounds() };
    going = null;
    try { window.sessionStorage.setItem(key, JSON.stringify(kept)); } catch (e) { /* storage off */ }
  }
  window.addEventListener('pagehide', keep);
  return {
    rounds: rounds,
    leave: function (n) { add(here(n)); },
    returned: function (to, n) {
      var was = left;
      var back = left.filter(is(to))[0];
      add(here(n));
      if (back) add(back);
      if (to.board === opts.board) return;
      // This page keeps its own where the round is on another, as the views do.
      going = rounds();
      left = was;
    },
    keep: keep,
    read: function () { read(false); },
  };
})("cb-left", {
    board: boardId,
    at: function () { return landed ? currentRound : null; },
    unsent: function (n) { return drafts.holdsOf(n) || holdsUnsentComment(n); },
    reloaded: cameFrom.reloaded,
  });

  var makeRoundsList = function makeRoundsList(opts) {
  var current = null;
  var readOn = new Date().toDateString();

  function all(sel, from) { return Array.prototype.slice.call((from || document).querySelectorAll(sel)); }
  function list() { return document.querySelector('div.rounds-list'); }
  function isOpen() { var root = list(); return !!root && !root.hasAttribute('hidden'); }
  function within(el, sel) { return !!(el && el.closest && el.closest(sel)); }
  function hide(el, on) { if (on) el.setAttribute('hidden', ''); else el.removeAttribute('hidden'); }
  function same(a) {
    return function (b) { return b.getAttribute('data-board') === a.getAttribute('data-board') && b.getAttribute('data-round') === a.getAttribute('data-round'); };
  }

  /** The button on screen, or the menu it is an item of: on a phone a full-page round's header
   * has room for no other. */
  function button() {
    return all('button.rounds-open').filter(function (b) {
      return !b.getClientRects || (b.getClientRects().length > 0 && getComputedStyle(b).visibility !== 'hidden');
    })[0] || document.querySelector('button.corner-more-btn');
  }

  function waiting() {
    var root = list();
    if (!opts.left || !root || current === null) return null;
    return opts.returnTo(all('a.rounds-line', root).map(function (a) {
      var board = a.getAttribute('data-board');
      var n = Number(a.getAttribute('data-round'));
      var is = a.querySelector('.rounds-said').getAttribute('data-said');
      var sent = is === 'sent' || is === 'discussed' || (board === opts.board && opts.sent(n));
      return { board: board, n: n, owed: is === 'owed' && !sent, sent: sent, line: a };
    }), opts.left.rounds(), { board: opts.board, n: current });
  }

  function drawBack() {
    var to = waiting();
    var held = within(document.activeElement, 'a.rounds-back');
    all('a.rounds-back').forEach(function (a) {
      hide(a, !to);
      if (!to) return;
      var what = to.line.hasAttribute('data-asks') ? 'open question' : 'page that waits';
      a.setAttribute('href', to.line.getAttribute('href'));
      a.setAttribute('data-board', to.board);
      a.setAttribute('data-round', String(to.n));
      a.setAttribute('aria-label', 'Back to the ' + what);
      a.setAttribute('title', 'Back to the ' + what);
      a.querySelector('.rounds-back-whole').textContent = 'Back to the ' + what;
      a.querySelector('.rounds-back-short').textContent = what.charAt(0).toUpperCase() + what.slice(1);
    });
    if (held && !to) button().focus({ preventScroll: true });
  }

  function goBack(a, ev) {
    var to = { board: a.getAttribute('data-board'), n: Number(a.getAttribute('data-round')) };
    var here = to.board === opts.board;
    opts.left.returned(to, current);
    if (here) { ev.preventDefault(); current = to.n; }
    opts.back(to);
    if (!here) opts.leaving(a);
  }

  function mark(root) {
    all('a.rounds-line', root).forEach(function (a) {
      var here = a.getAttribute('data-board') === opts.board && Number(a.getAttribute('data-round')) === current;
      a.classList.toggle('is-current', here);
      if (here) a.setAttribute('aria-current', 'page');
      else a.removeAttribute('aria-current');
      hide(a.querySelector('.rounds-here'), !here);
    });
  }

  function drawButtons() {
    var root = list();
    var open = isOpen();
    document.body.classList.toggle('has-rounds', !!root);
    all('button.rounds-open').forEach(function (b) {
      hide(b, !root);
      b.disabled = false;
      b.setAttribute('aria-expanded', open ? 'true' : 'false');
      b.querySelector('.rounds-count').textContent = root ? root.getAttribute('data-others') : '';
    });
    drawBack();
  }

  /** Hangs the open list from its button, inside the window, under the header where the button
   * has scrolled away behind it. */
  function place() {
    if (!isOpen() || typeof getComputedStyle !== 'function') return;
    var root = list();
    var from = button();
    var at = from.getBoundingClientRect();
    var head = document.querySelector('header.board-head');
    var room = root.parentElement.getBoundingClientRect();
    var under = from.closest('.board-head-ident, .rounds-row');
    var left = under ? under.getBoundingClientRect().left : at.right - root.offsetWidth;
    var top = Math.max(at.bottom, from.closest('header') ? 0 : head.getBoundingClientRect().bottom) + 8;
    root.style.left = Math.max(room.left + 10, Math.min(left, room.right - 10 - root.offsetWidth)) + 'px';
    root.style.top = top + 'px';
    root.style.maxHeight = Math.max(120, window.innerHeight - top - 10) + 'px';
  }

  function setOpen(on, back) {
    var root = list();
    if (!root || on === isOpen()) return;
    hide(root, !on);
    drawButtons();
    if (!on) {
      if (back) button().focus({ preventScroll: true });
      return;
    }
    place();
    var line = root.querySelector('a.is-current') || root.querySelector('a.rounds-line');
    line.focus({ preventScroll: true });
    var past = line.getBoundingClientRect().bottom - root.getBoundingClientRect().bottom;
    if (past > 0) root.scrollTop += past + 8;
    // Drawn on another day, it calls the wrong one today.
    if (readOn !== new Date().toDateString()) opts.refresh();
  }

  function take(fresh) {
    readOn = new Date().toDateString();
    var old = list();
    if (!fresh) {
      if (old) old.remove();
      drawButtons();
      return;
    }
    mark(fresh);
    if (!old) {
      var row = document.querySelector('div.rounds-row');
      var kin = Array.prototype.slice.call(row.parentElement.children);
      row.parentElement.insertBefore(fresh, kin[kin.indexOf(row) + 1] || null);
      drawButtons();
      return;
    }
    var at = document.activeElement;
    var held = within(at, '.rounds-list') ? at : null;
    var scrolled = old.scrollTop;
    var edge = old.getBoundingClientRect().top;
    // Scrolled, the reader keeps the line at the top there, whatever came in over it.
    var first = scrolled > 0 ? all('a.rounds-line', old).filter(function (a) { return a.getBoundingClientRect().bottom > edge; })[0] : null;
    var stood = first && first.getBoundingClientRect().top;
    hide(fresh, !isOpen());
    old.replaceWith(fresh);
    drawButtons();
    place();
    fresh.scrollTop = scrolled;
    var still = first && all('a.rounds-line', fresh).filter(same(first))[0];
    if (still) fresh.scrollTop += still.getBoundingClientRect().top - stood;
    var heir = held && all('a.rounds-line', fresh).filter(same(held))[0];
    if (heir) heir.focus({ preventScroll: true });
  }

  document.addEventListener('click', function (ev) {
    if (within(ev.target, 'button.rounds-open')) { setOpen(!isOpen(), true); return; }
    var line = within(ev.target, 'a.rounds-line, a.rounds-back') ? ev.target.closest('a') : null;
    if (!line) return;
    setOpen(false, true);
    if (ev.metaKey || ev.ctrlKey || ev.shiftKey || ev.altKey || ev.button > 0) return;
    if (line.classList.contains('rounds-back')) { goBack(line, ev); return; }
    if (line.getAttribute('data-board') !== opts.board) { opts.leaving(line); return; }
    ev.preventDefault();
    opts.go(Number(line.getAttribute('data-round')));
  });
  // A middle press fires no click; the browser opens its tab.
  document.addEventListener('auxclick', function (ev) {
    if (ev.button === 1 && within(ev.target, 'a.rounds-line')) setOpen(false, true);
  });
  document.addEventListener('pointerdown', function (ev) {
    if (!within(ev.target, '.rounds-list, button.rounds-open')) setOpen(false, false);
  });
  // Tab out of it, and a press in the menu that opened it handing the focus back to its button.
  document.addEventListener('focusin', function (ev) {
    if (!within(ev.target, '.rounds-list, button.rounds-open, button.corner-more-btn')) setOpen(false, false);
  });
  document.addEventListener('keydown', function (ev) {
    if (ev.key !== 'Escape' || !isOpen()) return;
    ev.preventDefault();
    ev.stopPropagation();
    setOpen(false, true);
  }, true);
  // A mock's frame keeps its presses to itself; the page hears that the focus went into one.
  window.addEventListener('blur', function () {
    if (!isOpen()) return;
    setTimeout(function () {
      if (document.activeElement && document.activeElement.tagName === 'IFRAME') setOpen(false, false);
    }, 0);
  });
  document.addEventListener('scroll', place, { capture: true, passive: true });
  window.addEventListener('resize', place);
  // The browser's Back may bring the page as it was before the tab showed another.
  window.addEventListener('pageshow', function (ev) {
    if (!ev.persisted || !opts.left) return;
    opts.left.read();
    drawBack();
  });
  drawButtons();

  return {
    show: function (n) {
      if (opts.left && current !== null && n !== current && opts.landed()) opts.left.leave(current);
      current = n;
      if (list()) mark(list());
      drawBack();
    },
    take: take,
    placed: place,
  };
};
  var roundsList = makeRoundsList({
    board: boardId,
    go: openRound,
    leaving: leaveBy,
    refresh: function () { outline.refresh(); },
    sent: roundIsSent,
    left: left,
    returnTo: function roundToReturnTo(rounds, left, on) {
  function is(a) { return function (b) { return b.board === a.board && b.n === a.n; }; }
  var last = left.map(function (view) {
    var round = rounds.filter(is(view))[0];
    return round && (round.owed || (view.unsent && !round.sent)) ? round : null;
  }).filter(Boolean)[0];
  var to = last || rounds.filter(function (r) { return r.owed; }).pop();
  return to && !is(on)(to) ? to : null;
},
    landed: function () { return landed; },
    back: function (to) {
      cameFrom.returned(roundAddress(to.n, to.board));
      if (to.board === boardId) goToRound(to.n);
    },
  });

  var makeOutline = function makeOutline(opts) {
  var aside = document.querySelector('aside.outline');
  var shade = document.querySelector('div.outline-shade');
  var opener = document.querySelector('button.outline-open');
  var shrinker = aside && aside.querySelector('button.outline-shrink');
  var root = document.documentElement;
  var stored = opts.kept;
  var current = null;
  var waits = null;
  var asked = false;
  var kept = {};
  // The group holding the page on screen, open whatever is kept until it is closed there.
  var hereGroup = null;
  var hereShut = false;
  var wanted = null;
  var drawn = null;

  function all(sel, from) { return Array.prototype.slice.call((from || aside).querySelectorAll(sel)); }
  function read(key) { try { return stored ? window.localStorage.getItem(key) : null; } catch (e) { return null; } }
  // The reader's own choice alone: a page that wants the room is drawn shrunk as served.
  var slim = read(opts.keys.slim) === 'slim';
  function keep(key, value) {
    try {
      if (!stored) return;
      if (value) window.localStorage.setItem(key, value);
      else window.localStorage.removeItem(key);
    } catch (e) { /* storage off: the choice lasts as long as the page */ }
  }
  try { kept = JSON.parse(read(opts.keys.groups) || '{}') || {}; } catch (e) { kept = {}; }

  function plain(name) { return String(name).replace(/\s+/g, ' ').trim().slice(0, 120); }

  function drawSlim() {
    var on = slim || asked;
    if (on) root.setAttribute('data-outline', 'slim');
    else root.removeAttribute('data-outline');
    if (!shrinker) return;
    var says = on ? 'Widen the outline' : 'Shrink the outline';
    shrinker.setAttribute('aria-label', says);
    shrinker.setAttribute('title', says);
  }

  function groupOf(el) { return el ? el.closest('.outline-group') : null; }

  /** Marks the round on screen, what waits and which groups stand open, in `from`: the
   * outline, or markup about to become it. */
  function mark(from) {
    all('a[data-round]', from).forEach(function (a) {
      if (a.getAttribute('data-board') !== opts.board) return;
      var n = Number(a.getAttribute('data-round'));
      if (a.hasAttribute('data-picture')) return;
      var isEntry = a.classList.contains('outline-entry') || a.classList.contains('outline-entry-row');
      if (!isEntry) return;
      a.classList.toggle('is-current', n === current);
      if (n === current) a.setAttribute('aria-current', 'page');
      else a.removeAttribute('aria-current');
      if (waits) a.classList.toggle('is-waiting', waits(n));
    });
    var held = groupOf(all('a.is-current', from)[0]);
    var id = held ? held.getAttribute('data-group') : null;
    if (id !== hereGroup) { hereGroup = id; hereShut = false; }
    all('.outline-group', from).forEach(function (g) {
      var key = g.getAttribute('data-group');
      var open = key === hereGroup ? !hereShut : kept[key] === true;
      g.classList.toggle('is-open', open);
      g.classList.toggle('has-waiting', all('.is-waiting', g).length > 0);
      var fold = g.querySelector('button.outline-fold');
      if (fold) { fold.setAttribute('aria-expanded', open ? 'true' : 'false'); fold.disabled = false; }
    });
    all('button.outline-part', from).forEach(function (b) { b.disabled = false; });
    if (from === aside && opener) opener.classList.toggle('has-waiting', all('.is-waiting:not(.is-current)').length > 0);
  }

  function toggleGroup(g) {
    var key = g.getAttribute('data-group');
    var open = !g.classList.contains('is-open');
    if (key === hereGroup) hereShut = !open;
    kept[key] = open;
    keep(opts.keys.groups, JSON.stringify(kept));
    mark(aside);
    spy();
  }

  /** What scrolls: the rows between the head and the Shrink button, which stand still. */
  function rows() { return aside.querySelector('.outline-list'); }

  function inSight(el) {
    var list = el && rows();
    if (!list) return;
    var room = list.getBoundingClientRect();
    var at = el.getBoundingClientRect();
    if (at.top < room.top) list.scrollTop -= room.top - at.top + 8;
    else if (at.bottom > room.bottom) list.scrollTop += at.bottom - room.bottom + 8;
  }

  // --- the parts of the page on screen ---

  function partButtons() {
    var here = all('a.is-current')[0];
    if (!here) return [];
    var row = here.classList.contains('outline-entry-row');
    var holder = row ? groupOf(here).querySelector('.outline-kids') : here.parentElement;
    var list = holder && holder.querySelector('ul.outline-parts');
    // A brief under this one carries a list of its own, never this page's.
    return list && list.parentElement === holder ? all('button.outline-part', list) : [];
  }

  function spy() {
    var buttons = partButtons();
    if (!buttons.length) return;
    var line = opts.clear() + 52;
    var on = null;
    var spots = opts.spots().filter(function (s) { return !s.show; });
    spots.forEach(function (s) { if (s.top <= line) on = plain(s.name); });
    // Under a page's own head the first part is the one in view, though it has yet to reach the line.
    if (on === null && spots.length && spots[0].top < window.innerHeight) on = plain(spots[0].name);
    var end = window.innerHeight + window.pageYOffset >= root.scrollHeight - 4;
    if (end && window.pageYOffset > 0 && spots.length) on = plain(spots[spots.length - 1].name);
    buttons.forEach(function (b) {
      var is = plain(b.getAttribute('data-outline-part')) === on;
      b.classList.toggle('is-on', is);
      if (is) b.setAttribute('aria-current', 'true');
      else b.removeAttribute('aria-current');
    });
  }

  /** Goes to part `name`; a page still loading is gone to once it says where the part is. */
  function toPart(name) {
    function find() { return opts.spots().filter(function (s) { return plain(s.name) === name; })[0]; }
    var spot = find();
    if (spot && spot.show) { spot.show(); spy(); spot = find(); }
    wanted = spot ? null : name;
    if (spot) spot.go();
  }

  function placed() {
    if (wanted) toPart(wanted);
    spy();
  }

  function stepped() {
    wanted = null;
    spy();
  }

  // --- the drawer ---

  function drawerOpen() { return aside.classList.contains('is-drawn'); }

  function draw(on) {
    if (on === drawerOpen()) return;
    aside.classList.toggle('is-drawn', on);
    if (opener) opener.setAttribute('aria-expanded', on ? 'true' : 'false');
    Array.prototype.slice.call(aside.parentElement.children).forEach(function (el) {
      if (el === aside || el === shade) return;
      if (on) el.setAttribute('inert', '');
      else el.removeAttribute('inert');
    });
    if (on) {
      aside.setAttribute('role', 'dialog');
      aside.setAttribute('aria-modal', 'true');
      var first = all('a.is-current')[0] || all('a')[0];
      if (first) { first.focus({ preventScroll: true }); inSight(first); }
    } else {
      aside.removeAttribute('role');
      aside.removeAttribute('aria-modal');
      if (opener) opener.focus({ preventScroll: true });
    }
  }

  function shown(el) { return !el.getClientRects || el.getClientRects().length > 0; }

  // --- reading it again ---

  /** Takes on `text`, the markup as the daemon draws it now, keeping where the reader is in
   * it: the scroll, the focus and what stands open. */
  function take(text) {
    if (!aside || text === drawn) return;
    drawn = text;
    var wrap = document.createElement('div');
    wrap.innerHTML = text;
    if (opts.rounds) opts.rounds(wrap.querySelector('div.rounds-list'));
    var fresh = wrap.querySelector('nav.outline-nav');
    var old = aside.querySelector('nav.outline-nav');
    var had = document.body.classList.contains('has-outline');
    var at = document.activeElement;
    var focus = old && at && at.closest && at.closest('nav.outline-nav') === old ? focusKey(at) : null;
    var scrolled = old ? rows().scrollTop : 0;
    if (fresh) mark(fresh);
    if (old && fresh) old.replaceWith(fresh);
    else if (old) old.replaceWith();
    else if (fresh) aside.insertBefore(fresh, aside.firstChild);
    if (fresh) rows().scrollTop = scrolled;
    document.body.classList.toggle('has-outline', !!fresh);
    if (!fresh && drawerOpen()) draw(false);
    if (focus) {
      var heir = all('a, button').filter(function (el) { return focusKey(el) === focus; })[0] || all('a.is-current')[0];
      if (heir) heir.focus({ preventScroll: true });
    }
    mark(aside);
    spy();
    if (had !== !!fresh) opts.resized();
  }

  function focusKey(el) {
    var g = groupOf(el);
    return [el.className.replace(/ ?(is|has)-\w+/g, ''), g ? g.getAttribute('data-group') : '', el.getAttribute('data-board'),
      el.getAttribute('data-round'), el.getAttribute('data-picture'), el.getAttribute('data-outline-part')].join('|');
  }

  var reading = false;
  var refresh = !aside || !opts.url ? function () {} : opts.oneAtATime(function () {
    reading = true;
    return fetch(opts.url).then(function (r) {
      if (!r.ok) throw new Error('outline read failed: ' + r.status);
      return r.text();
    }).then(take).finally(function () { reading = false; });
  });

  function show(n, waiting) {
    if (!aside) return;
    var moved = n !== current;
    current = n;
    waits = waiting || null;
    if (moved) wanted = null;
    mark(aside);
    if (moved) inSight(all('a.is-current')[0]);
    spy();
  }

  function shrink(on) {
    if (asked === !!on) return;
    asked = !!on;
    var was = root.getAttribute('data-outline');
    drawSlim();
    if (was !== root.getAttribute('data-outline')) opts.resized();
  }

  if (aside) {
    drawSlim();
    [shrinker, opener].forEach(function (b) { if (b) b.disabled = false; });
    if (shrinker) shrinker.addEventListener('click', function () {
      slim = !(slim || asked);
      asked = false;
      keep(opts.keys.slim, slim ? 'slim' : null);
      drawSlim();
      opts.resized();
    });
    aside.addEventListener('click', function (ev) {
      var hit = ev.target && ev.target.closest ? ev.target.closest('button.outline-fold, button.outline-part, a[data-round]') : null;
      if (!hit) return;
      if (hit.classList.contains('outline-fold')) { toggleGroup(groupOf(hit)); return; }
      if (hit.classList.contains('outline-part')) {
        if (drawerOpen()) draw(false);
        toPart(plain(hit.getAttribute('data-outline-part')));
        return;
      }
      if (!opts.go || ev.metaKey || ev.ctrlKey || ev.shiftKey || ev.altKey || ev.button > 0) return;
      if (hit.getAttribute('data-board') !== opts.board) { opts.leaving(hit); return; }
      ev.preventDefault();
      if (drawerOpen()) draw(false);
      opts.go(Number(hit.getAttribute('data-round')), hit.getAttribute('data-picture'));
    });
    if (opener) opener.addEventListener('click', function () { draw(!drawerOpen()); });
    if (shade) shade.addEventListener('click', function () { draw(false); });
    document.addEventListener('keydown', function (ev) {
      if (!drawerOpen()) return;
      if (ev.key === 'Escape') { ev.preventDefault(); draw(false); return; }
      if (ev.key !== 'Tab') return;
      var stops = all('a, button').filter(shown);
      var at = stops.indexOf(document.activeElement);
      var out = ev.shiftKey ? at <= 0 : at === -1 || at === stops.length - 1;
      if (!out || !stops.length) return;
      ev.preventDefault();
      stops[ev.shiftKey ? stops.length - 1 : 0].focus();
    });
    var beside = window.matchMedia ? window.matchMedia('(min-width: ' + opts.beside + 'px)') : null;
    if (beside && beside.addEventListener) beside.addEventListener('change', function () { if (beside.matches) draw(false); });
    var due = false;
    var later = function () {
      if (due) return;
      due = true;
      var run = function () { due = false; spy(); };
      if (typeof requestAnimationFrame === 'function') requestAnimationFrame(run);
      else run();
    };
    window.addEventListener('scroll', later, { passive: true });
    window.addEventListener('resize', later);
  }

  // A read still out may bring what was drawn before this, so another follows it.
  function hand(text) {
    if (reading) refresh();
    take(text);
  }

  return { show: show, refresh: refresh, take: hand, shrink: shrink, placed: placed, stepped: stepped };
};
  var outline = makeOutline({
    keys: { slim: "cb-outline", groups: "cb-outline-groups" },
    beside: 1000,
    kept: !readonly,
    url: readonly ? null : '/b/' + encodeURIComponent(boardId) + '?outline',
    oneAtATime: function oneAtATime(read) {
  var out = null;
  var again = false;
  return function ask() {
    if (out) { again = true; return out; }
    out = Promise.resolve(read()).catch(function () {}).then(function () {
      out = null;
      if (!again) return null;
      again = false;
      return ask();
    });
    return out;
  };
},
    board: boardId,
    go: openRound,
    leaving: leaveBy,
    rounds: roundsList.take,
    spots: partSpots,
    clear: headClear,
    resized: function () { refreshPins(document); reportStageBand(); },
  });
  window.addEventListener('cb-stage-parts', outline.placed);

  setupSendBarDock();
  if (sendBar && typeof ResizeObserver === 'function') new ResizeObserver(redockSendBar).observe(sendBar);
  // The page is already painted on the right round (renderBoardPage), so this
  // only brings the CONTROLS up to it -- no flip, no scroll. It is also what
  // re-enables the outline in a read-only archive, after the blanket disable pass
  // at the top of this file, and (via
  // refreshAwaitDisplay) fills in the real countdown figure this page's own
  // first paint deliberately left for the client to compute (badge.mjs's
  // header comment on why -- no 'Date.now()' at render time).
  refreshPages();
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
  if (isPageRound(blocksOfRound(currentRound), roundEntry(currentRound)) && roundIsCurrentlyAwaited(roundEntry(currentRound), Date.now())) {
    setCommentMode(true);
  }
  // A round left open on screen
  // has to count down and can revert to read-only entirely on its own, with
  // nobody touching anything -- the periodic half of refreshAwaitDisplay,
  // beside the flip-triggered call in refreshPages and the 'awaitExpired' SSE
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
   * routes through goToRound, so it cannot drift from the outline either.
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
    afterPaint(function () { jumpToOpenRound(); landed = true; });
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
    afterPaint(function () { jumpToStrandedRound(); landed = true; });
  }
  onFragmentSentinel(onStrandedRound, maybeJumpToStrandedRound, true);

  // '#round:<round>': the link to the round a mission waits on (src/mission-facts.mjs, ADR 183)
  // opens its page at the top, past a later round of its board too, and
  // '#question:<round>:<question id>' opens a round at one question of it.
  // '#picture:<round>:<block>[:<which>]' shows one picture of a round
  // (src/picture-link.mjs). A sentinel resolved here for the reason '#open-round' is: no id this
  // page emits is safe to navigate by, and no heading slug holds a colon. The round is
  // flipped to, without its own scroll for a question, whose top is then put on screen
  // and given the focus, the questions-left pill's landing. Run after load and one
  // frame, as '#open-round' is, and on 'hashchange' for a tab already on this board.
  // Inert on a round this page does not hold; a question it does not hold opens its round.
  function fragmentQuestion() {
    var m = location && /^#(?:round:([0-9]+)|(question|picture):([0-9]+):([a-z]+[0-9]+)(?::([0-9]+))?)$/.exec(location.hash || '');
    return m ? { round: Number(m[1] || m[3]), id: m[4], picture: m[2] === 'picture', which: Number(m[5]) || 0 } : null;
  }
  function jumpToFragmentQuestion() {
    var target = fragmentQuestion();
    var section = target && roundSectionEl(target.round);
    if (!section) return;
    full.leave();
    if (target.picture) { showPicture(target.round, target.id, target.which); return; }
    var block = target.id && section.querySelector('.question-block[data-block-id="' + target.id + '"]');
    if (!block) {
      pictures.leave();
      if (target.round !== currentRound) goToRound(target.round);
      return;
    }
    if (target.round !== currentRound) goToRound(target.round, false);
    goToQuestion(block);
  }
  onFragmentSentinel(fragmentQuestion, function () { afterPaint(function () { jumpToFragmentQuestion(); landed = true; }); }, true);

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
   * page of each (entry 42), and refreshPages calls this on every flip, so
   * flipping to the question page hands Send straight back. */
  function setSendBarEnabled(on) {
    if (readonly) return;
    if (on && isPageRound(blocksOfRound(currentRound), roundEntry(currentRound))) on = false;
    if (sendBtn) sendBtn.disabled = !on || heldWayOut === 'discuss';
    if (discussBtn) discussBtn.disabled = !on || heldWayOut === 'send';
    paintWaysOut();
  }

  /** What 'action' reads of its own press on the round on screen, or null. */
  function saidBy(action) {
    return wayOutSays && wayOutSays.round === currentRound && wayOutSays.action === action ? wayOutSays : null;
  }

  function sayOnWayOut(round, action, text, failed) {
    wayOutSays = { round: round, action: action, text: text, failed: !!failed };
    paintWaysOut();
  }

  function sayNotSent(round, action, why) {
    if (roundIsSent(round)) { sayWentAfterAll(round, action); return; }
    sayOnWayOut(round, action, action === 'discuss' ? 'Not handed over, try again' : 'Not sent, try again', true);
    if (sendStatus) sendStatus.textContent = (round === currentRound ? '' : 'Round ' + round + ' was not sent: ') + why + '. ' + STILL_HERE;
  }

  function roundIsSent(n) {
    var round = roundEntry(n);
    return !!round && round.status === 'sent';
  }

  /** A press that seemed to fail is over once its round is sent: only the answer to it was lost,
   * or the round went from another tab or by a relay. What it said of a failure goes, and the
   * page moves on as after any Send. */
  function sayWentAfterAll(round, action) {
    var heldBack = heldBackText();
    sayOnWayOut(round, action, 'Already sent');
    if (sendStatus) sendStatus.textContent = heldBack.trim();
    moveOnAfter(round, action, heldBack);
  }

  /** Writes what Send and Discuss read, the guard's question over all else. The Send at the foot
   * of a round's last question says and does what the bar's does. The bar keeps the pressed
   * button on a round just sent ('way-out-says', src/styles.mjs), to read that it went. */
  function paintWaysOut() {
    if (!sendBtn) return;
    [[sendBtn, 'send', sendLabel], [discussBtn, 'discuss', discussLabel]].forEach(function (way) {
      var btn = way[0];
      if (!btn || (sendArmed && sendArmed.btn === btn)) return;
      var says = saidBy(way[1]);
      btn.textContent = says ? says.text : way[2];
      btn.classList.toggle('warn', !!says && says.failed);
      btn.classList.toggle('says', !!says);
    });
    var own = saidBy('send') || (sendArmed && sendArmed.btn === sendBtn);
    qsa('.ask-send').forEach(function (btn) {
      btn.disabled = sendBtn.disabled;
      btn.textContent = own ? sendBtn.textContent : 'Send';
      ['warn', 'says'].forEach(function (name) { btn.classList.toggle(name, sendBtn.classList.contains(name)); });
    });
    document.body.classList.toggle('way-out-says', !!(saidBy('send') || saidBy('discuss')));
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
   * no block, so Send holds it back and says so (heldBackText), as it does one whose block
   * an amend took away. */
  function commentsSentFrom(n) {
    var newest = n === openRoundNumber();
    return pendingComments.filter(function (c) {
      if (c.lostScreen || !goesOut(c) || blockTaken(c)) return false;
      var round = roundOfBlockEl(c.blockId);
      return round === n || (newest && !roundOwesAnswer(roundEntry(round)));
    });
  }

  /** The round a block sits in, read off the page section holding it, so a block
   * nested in a question or a comparison side answers too, a card of its own or not;
   * null when no section on the page holds it. */
  function roundOfBlockEl(id) {
    var el = drawnBlock(id);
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
   * caller, a push path that re-enables the bar before refreshPages corrects it
   * -- still cannot send an artifact's round. Both gates stay independently
   * checked (test/check-page-board.mjs asserts the button IS disabled as well as
   * that nothing posts), so neither can quietly carry the other. */
  function submitBoard(action) {
    if (readonly) return;
    if (isPageRound(blocksOfRound(currentRound), roundEntry(currentRound))) return;
    if (heldWayOut) return;
    takeFromOtherTabs();
    var discussing = action === 'discuss';
    function letGo() {
      heldWayOut = null;
      wayOutSays = null;
      setSendBarEnabled(currentPageSendable());
    }
    // The page on screen is the one sent, so a press is over once another is there.
    var pressedOn = currentRound;
    function stillThere() {
      letGo();
      if (currentRound === pressedOn) return true;
      leftUnsent[pressedOn] = 'Round ' + pressedOn + ' was not sent, as you left it while its pictures were loading.';
      sayInSendBar(currentRound, leftUnsent[pressedOn]);
      return false;
    }
    function lost() {
      if (stillThere()) sayNotSent(pressedOn, action, 'A picture could not be loaded');
    }
    if (afterImageReads('send', function () { if (stillThere()) submitBoard(action); }, lost)) {
      heldWayOut = action;
      var other = discussing ? sendBtn : discussBtn;
      if (other) other.disabled = true;
      sayOnWayOut(pressedOn, action, discussing ? 'Handing over…' : 'Sending…');
      return;
    }
    var answers = collectAnswers();
    var comments = commentsSentFrom(currentRound);
    var sentImageKeys = answeredImageKeys(answers);
    // Refused here, before anything leaves the page, and everything typed stays
    // where it is: the daemon refuses the same Send whole.
    var tooMuch = sendImagesRefusal(sentImageKeys, comments);
    if (tooMuch) {
      sayOnWayOut(currentRound, action, discussing ? 'Not handed over' : 'Not sent', true);
      if (sendStatus) sendStatus.textContent = tooMuch;
      return;
    }
    setSendBarEnabled(false);
    // Held until the response lands, so that flipping to another page and back
    // mid-flight cannot hand the button back (refreshPages enables the bar
    // purely from which page you are on, and would otherwise re-arm a submit
    // that is already in the air).
    submitInFlight = true;
    var round = currentRound;
    if (sendStatus) sendStatus.textContent = '';
    sayOnWayOut(round, action, discussing ? 'Handing over…' : 'Sending…');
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
      if (!r.ok) return refused(r);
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
        sayOnWayOut(round, action, 'Already sent');
        if (sendStatus) {
          sendStatus.textContent = pendingComments.length
            ? 'Already sent by another tab — nothing was submitted. Your '
              + pendingComments.length + ' queued comment(s) are still here and will go with the next round.'
            : '';
        }
        var entry = roundEntry(round);
        if (entry && entry.status !== 'sent') {
          entry.status = 'sent';
          sentElsewhere[round] = true;
        }
        refreshPages();
        return;
      }
      // What went out leaves the queue first, then the pin layers re-render: those
      // pins now come from board.comments, so the provisional ones are replaced
      // rather than joined by the server-numbered copies of the same comments.
      // A comment that stayed behind keeps its provisional pin.
      pendingComments = pendingComments.filter(function (c) { return comments.indexOf(c) === -1; });
      sentImageKeys.forEach(function (key) { setDraftImages(key, []); });
      var heldBack = heldBackText();
      sayOnWayOut(round, action, discussing ? 'Handed over' : 'Sent');
      applyOwnSend(result);
      refreshPins(document);
      clearPendingMark();
      if (sendStatus) sendStatus.textContent = heldBack ? sentText(action) + heldBack : '';
      moveOnAfter(round, action, heldBack);
      // Deliberately NOT re-enabled here: the round is out.
    }).catch(function (err) {
      submitInFlight = false;
      sayNotSent(round, action, whyNot(err));
      // Nothing went out, so the page on screen gets its Send back for a retry --
      // unless a flip mid-flight left a page Send cannot answer on screen.
      setSendBarEnabled(currentPageSendable());
    }).then(readRecast);
  }

  /** Ends a submit the daemon refused in the words it refused it with. */
  function refused(r) {
    return r.json().catch(function () { return null; }).then(function (body) {
      var err = new Error((body && body.error) || 'the board answered ' + r.status);
      err.refused = true;
      throw err;
    });
  }

  var STILL_HERE = 'What you picked and wrote is still here.';
  function whyNot(err) {
    return err.refused ? 'The board refused it: ' + err.message : 'The board did not answer';
  }

  /** The tab that sent closes its round from its own Send's answer: 'stages: held' in
   * the body asks the daemon to answer with the 'submitted' push this tab's stream
   * carries, which a browser whose stream worker ended never delivers (ADR 144), so
   * without it the sending tab showed its round open until the worker came back, two
   * beats on. Applied only while this tab still has the round unsent: whatever told it
   * otherwise (the push, a catch-up) came after the Send, so its board is the newer.
   * An answer carrying no round (a daemon from before) leaves the push to close it. The outline
   * and the list of rounds are read again, as on the push. */
  function applyOwnSend(result) {
    var sent = result && result.submitted;
    if (!sent || !sent.board || typeof sent.round !== 'number') return;
    var round = roundEntry(sent.round);
    if (round && round.status === 'sent') return;
    applySubmittedPush(sent);
    outline.refresh();
  }

  var MOVE_ON_MS = 1000;

  /** Where the page goes once the PM's own Send or Discuss of round 'sent' went out: the
   * view that round was opened from, or Flow where the tab came from no view of the board,
   * whatever else waits here. What is unsent stays in the browser (src/drafts.mjs), so the page
   * stays where this tab alone holds some of it, and says so. What the Send held back
   * ('heldBack') is said on the round it goes back to as well: a second is too short to read. */
  function moveOnAfter(sent, action, heldBack) {
    if (readonly) return;
    setTimeout(function () {
      if (currentRound !== sent) return;
      var back = cameFrom.back();
      var round = (board.rounds || []).find(function (r) { return roundAddress(r.n) === back; });
      var alone = round ? null : drafts.alone(pendingComments);
      if (alone) { sayInSendBar(sent, sentText(action) + heldBack + aloneText(alone.comments)); return; }
      cameFrom.goBack();
      if (!round) { location.href = back; return; }
      if (sendStatus) sendStatus.textContent = '';
      goToRound(round.n);
      if (heldBack) sayInSendBar(round.n, heldBack.trim());
    }, MOVE_ON_MS);
  }

  function wordsOf(comments) {
    return comments.map(function (c) { return c.text ? '“' + c.text + '”' : 'a picture'; }).join(', ');
  }

  /** Names the comments but those heldBackText has just named. */
  function aloneText(comments) {
    var words = wordsOf(comments.filter(function (c) { return !blockTaken(c); }));
    return ' This page stays, as it alone holds what you have not sent' + (words ? ': ' + words : '') + '.';
  }

  function sentText(action) {
    return action === 'discuss' ? 'Handed over to chat.' : 'Sent.';
  }

  /** What a Send of any round leaves queued because the daemon would drop it, or because
   * another tab alone holds its last words; '' for none. */
  function heldBackText() {
    var held = pendingComments.filter(function (c) { return c.lostScreen; }).length;
    var taken = pendingComments.filter(function (c) { return blockTaken(c) && saysSomething(c); });
    var elsewhere = pendingComments.filter(function (c) { return c.elsewhere && !blockTaken(c); }).length;
    return (!held ? '' : held === 1
      ? ' 1 comment was not sent, as its screen left the strip: it is still listed there.'
      : ' ' + held + ' comments were not sent, as their screens left the strip: they are still listed there.')
      + (!taken.length ? '' : (taken.length === 1
        ? ' 1 comment was not sent, as an update took away what it was on: '
        : ' ' + taken.length + ' comments were not sent, as an update took away what they were on: ') + wordsOf(taken) + '.')
      + (!elsewhere ? '' : elsewhere === 1
        ? ' 1 comment was not sent, as another tab holds its last words.'
        : ' ' + elsewhere + ' comments were not sent, as another tab holds their last words.');
  }

  function holdsUnaddedComment(n) {
    return unaddedDrafts(n).forms.length > 0;
  }

  function holdsUnsentComment(n) { return commentsSentFrom(n).length > 0 || holdsUnaddedComment(n); }

  /** Round n's comment boxes holding what Add never queued: typed text, a pasted
   * image, one still being read counted apart as loading, or an edit of a queued comment that differs from it. An Add held for an
   * image still being read was pressed, so its box holds nothing unadded, and an edit
   * emptied loses nothing, the comment going as queued. Send
   * rebuilds the round it sends, emptying every one of them. */
  function unaddedDrafts(n) {
    var drafts = { forms: [], comments: 0, images: 0, loading: 0 };
    qsa('.comment-form', document).forEach(function (form) {
      var id = form.getAttribute('data-block-id');
      var input = form.querySelector('input[type=text]');
      var text = input ? String(input.value || '').trim() : '';
      var images = draftImages['comment:' + id] || [];
      var reading = readingImages['comment:' + id] || 0;
      var editingId = form.getAttribute('data-editing-id');
      var editing = editingId ? pendingComments.find(function (c) { return String(c.id) === editingId; }) : null;
      if (!text && !images.length && !reading) return;
      if (roundOfBlockEl(id) !== n || afterReads['comment:' + id]) return;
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
    var bar = section && isPageRound(blocksOfRound(n), roundEntry(n)) ? section.querySelector('.page-send-bar') : null;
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
    if (!isPageRound(blocks, roundEntry(roundN))) return;
    var id = blocks[0].id;
    if (!pendingComments.some(function (c) { return c.blockId === id; })) return;
    submitPageRound(roundN, 'send');
  }

  function pageFrozen(roundN) {
    var section = roundSectionEl(roundN);
    return !!section && !!section.querySelector('.page-comments.expired');
  }

  /** Turns off the button beside the page round's held 'action', or with 'held'
   * false hands it back, unless the round has closed meanwhile (sent, or frozen at
   * its deadline). */
  function setPageWayOutHeld(roundN, action, held) {
    var section = roundSectionEl(roundN);
    var other = section && section.querySelector(action === 'discuss' ? '.page-send-btn' : '.page-discuss-btn');
    if (!other) return;
    var round = roundEntry(roundN);
    var closed = !round || round.status === 'sent' || pageFrozen(roundN);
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
   * left over, one added while the Send is out included, stays queued, exactly the AC 12 promise ("comments already left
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
    if (!isPageRound(blocks, roundEntry(roundN))) return;
    if (heldPageWayOut[roundN]) return;
    takeFromOtherTabs();
    function letGo() {
      delete heldPageWayOut[roundN];
      setPageWayOutHeld(roundN, action, false);
    }
    // Once the deadline has frozen the panel no press can follow, so what goes then goes whatever
    // is lost: its own flush, and a press it came upon, which goes on as that flush.
    function lost() {
      letGo();
      if (pageFrozen(roundN)) submitPageRound(roundN, action);
    }
    if (afterImageReads('page:' + roundN, function () { letGo(); submitPageRound(roundN, action, pressed); }, pressed ? lost : null)) {
      heldPageWayOut[roundN] = action;
      setPageWayOutHeld(roundN, action, true);
      return;
    }
    var blockId = blocks[0].id;
    var mine = pendingComments.filter(function (c) { return c.blockId === blockId && goesOut(c); });
    if (!pressed && !mine.length) return;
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
    if (pressed) sayInSendBar(roundN, action === 'discuss' ? 'Handing over…' : 'Sending…');
    pageSubmitsOut++;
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
      if (!r.ok) return refused(r);
      return r.json();
    }).then(function (result) {
      if (result && result.alreadySent) {
        if (pressed) sayInSendBar(roundN, 'Already sent.');
        return;
      }
      pendingComments = pendingComments.filter(function (c) { return mine.indexOf(c) === -1; });
      var heldBack = heldBackText();
      applyOwnSend(result);
      refreshPins(document);
      clearPendingMark();
      if (!pressed) return;
      sayInSendBar(roundN, sentText(action) + heldBack);
      moveOnAfter(roundN, action, heldBack);
    }).catch(function (err) {
      // Nothing went out -- hand the controls back so the reviewer can retry,
      // the same recovery submitBoard's own catch performs. Except on a panel
      // that has since frozen (the flush-on-expiry path above): there the round
      // is over, retrying is not on offer, and re-enabling would leave a control
      // that CSS has already hidden still live to a keyboard -- exactly the
      // "locked twice" rule QUIRKS.md states for every other read-only surface.
      if (pageFrozen(roundN)) return;
      if (pressed && roundIsSent(roundN)) {
        sayInSendBar(roundN, 'Already sent.');
        moveOnAfter(roundN, action, '');
        return;
      }
      if (pressed) sayInSendBar(roundN, 'Not sent, try again. ' + whyNot(err) + '. ' + STILL_HERE);
      if (pageSendBtn) pageSendBtn.disabled = false;
      if (pageDiscussBtn) pageDiscussBtn.disabled = false;
    }).then(function () {
      pageSubmitsOut--;
      readRecast();
    });
  }

  // Delegated at the document, the same idiom the outline uses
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
  // it hands the round over as it stands and is irreversible, so it stays
  // mouse-only by design.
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
    if (heldWayOut && (btn === sendBtn || btn === discussBtn)) return;
    var confirmed = !!sendArmed && sendArmed.btn === btn;
    disarmSend();
    if (wayOutSays && !submitInFlight) {
      wayOutSays = null;
      paintWaysOut();
    }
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
    var form = drafts.forms[0], target = outstanding[0] || form;
    if (outstanding.length) {
      flaggedBlock = outstanding[0];
      flaggedBlock.classList.add('flagged');
    }
    askPage.reveal(target);
    unfoldAround(target);
    // A box stands over the page beside its part, so the part is what is scrolled to.
    if (!outstanding.length) reachPart({ blockId: form.getAttribute('data-block-id'), anchor: (commentBox.about(form) || {}).at });
    else if (target.scrollIntoView) target.scrollIntoView({ block: 'center' });
    var asked = sendGuardLabel(outstanding.length, drafts) + (btn === sendBtn || btn.classList.contains('page-send-btn') ? ' — send anyway?' : ' — discuss anyway?');
    sendArmed = { btn: btn, round: n, label: btn.textContent, asked: asked, owed: outstanding.length };
    btn.classList.add('warn');
    btn.textContent = asked;
    paintWaysOut();
    btn.focus();
    sayInSendBar(n, outstanding.length ? 'jumped to the first unanswered' : 'jumped to the comment not added');
  }

  /** Opens every closed row 'el' stands in, and turns its strip to the screen that holds it. */
  function unfoldAround(el) {
    for (var up = el.parentElement; up; up = up.parentElement) if (up.tagName === 'DETAILS') up.open = true;
    var shot = el.closest('.strip-shot');
    var strip = shot && shot.closest('.strip-block');
    var at = strip ? qsa('.strip-shot', strip).indexOf(shot) : -1;
    if (at !== -1 && at !== stripView(strip).at) showStripShot(strip, at);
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
    paintWaysOut();
    sayInSendBar(armed.round, '');
    updatePageSendControls();
  }

  /** Focus a question block's note field and bring it on screen -- the same
   * guarded scrollIntoView shape goToRound above already uses, so a DOM
   * stand-in with no scrollIntoView at all still runs this without throwing. */
  function focusNoteField(block) {
    var el = block && block.querySelector ? block.querySelector('[data-note-for]') : null;
    if (!el) return;
    askPage.reveal(el);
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
    askPage.reveal(block);
    block.setAttribute('tabindex', '-1');
    if (block.scrollIntoView) block.scrollIntoView({ block: 'start' });
    if (block.focus) block.focus({ preventScroll: true });
  }

  /** The pill's click target is
   * the send guard's target, not a second notion of 'next question' -- the exact
   * same outstandingBlocks()[0] armSendGuard flags, but landed on the way
   * goToQuestion above describes rather than armSendGuard's own scroll-and-ring:
   * the pill leaves the guard alone entirely (never touches sendArmed, the
   * 'warn' class or send-status), it only moves the reviewer there. */
  if (questionsLeftPill) {
    questionsLeftPill.addEventListener('click', function () {
      if (readonly) return;
      var outstanding = outstandingBlocks();
      if (!outstanding.length) return;
      goToQuestion(outstanding[0]);
    });
  }

  document.addEventListener('keydown', function (ev) {
    if (show.key(ev) || full.key(ev)) return;
    // The arrow keys move a strip's screens and nothing else on the page: a round is
    // reached from the outline. A key landing in a field moves its caret, and a
    // modified arrow is the platform's (browser back and forward, word-wise motion).
    if (ev.key === 'ArrowLeft' || ev.key === 'ArrowRight') {
      if (ev.metaKey || ev.ctrlKey || ev.altKey || ev.shiftKey) return;
      var focused = ev.target;
      var tag = focused && focused.tagName ? String(focused.tagName).toUpperCase() : '';
      if (tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT') return;
      if (focused && focused.isContentEditable) return;
      var strip = stripViewerAt(focused);
      if (!strip) return;
      ev.preventDefault();
      showStripShot(strip, stripView(strip).at + (ev.key === 'ArrowLeft' ? -1 : 1));
      return;
    }
    if (ev.key === 'Escape') {
      if (sendArmed) disarmSend();
      if (!ev.isComposing) commentBox.escape();
      return;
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
    // Discuss is mouse-only by design -- it hands the round over as it
    // stands and is irreversible, so no keyboard path may reach it.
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

  // Every answer and way out is wired by now, so a press is heard whatever fails below
  // (src/render.mjs's wakingScript).
  document.documentElement.removeAttribute('data-waking');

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
  // document.title names the round on screen and no count.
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
    // pass at the top of this file. A round collapsing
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

  /** The element block 'id' is drawn in, under 'root' where given, a question's own picture
   * among them, which is no '.block'. */
  function drawnBlock(id, root) {
    return qsa('.block, .context-item', root).find(function (el) { return el.getAttribute('data-block-id') === id; }) || null;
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

  // Each of the three paths below closes the diagram lens before it replaces a section:
  // the lens holds a clone of a diagram that is about to stop existing. Full size puts it
  // over the new one (full.refresh).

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
   * ADR 164), and a round's are read when it is shown (goToRound). */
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
   * page to show its round (goToRound). It reads those stages' frames alone ('?stages=' naming their shas, src/server.mjs's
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

  /** The reader is at an unsent round that holds an answer, a note or a comment not added, or at
   * one that asks and whose agent still waits. A round arriving then takes no page. */
  function answering() {
    var round = roundEntry(currentRound);
    if (!round || round.status === 'sent') return false;
    if (askPage.asks(roundSectionEl(currentRound)) && roundIsCurrentlyAwaited(round, Date.now())) return true;
    return holdsUnaddedComment(currentRound) || pageQuestionBlocks().some(function (qb) {
      var qid = qb.getAttribute('data-block-id');
      var widget = qb.getAttribute('data-widget');
      return !!notes[qid] || (widget !== 'rank' && answerStands(qid, widget).status !== 'unanswered');
    });
  }

  function applyRoundPush(data) {
    pushGeneration++;
    lensClose();
    // Whatever the send guard armed against is no longer what the reviewer is
    // looking at: an amend can add the very question the count was warning
    // about. Leaving it armed lets the button keep saying "1 question
    // unanswered" beside a pill that now reads two, and a press then sends
    // with no guard at all -- the two controls must never disagree.
    disarmSend();
    var patch = computeBoardPatch(board, data.board);
    // First, as a comment that follows its screen is written anew, over another tab's words.
    takeFromOtherTabs();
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
    // follow whichever page is current, and refreshPages (called by goToRound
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
    // page is not yanked off it -- the tab mark and the outline's own mark are how
    // they learn a new one exists. Nor is one whose page is open in Show. "At the front" is "on what was, until this
    // push, the newest page", which covers the ordinary case exactly: the board
    // opened on its newest round, and the round this push is about to send is
    // that same one. Read off the DOM rather than off 'board', which was
    // advanced to the post-push state above: the pages on screen are what "the
    // reviewer is at the front" is a statement about.
    var pagesBefore = qsa('.round');
    var newestBefore = pagesBefore.length
      ? parseInt(pagesBefore[pagesBefore.length - 1].getAttribute('data-round'), 10)
      : null;
    var followTheRound = data.mode === 'new-round' && currentRound === newestBefore && !answering() && !show.on() && !full.on();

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
        var rail = roundSection.querySelector('.ask-lead-foot, .round-end');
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
            var row = existing.querySelector('.lead-more[open]') && blockEl.querySelector('.lead-more');
            if (row) row.setAttribute('open', '');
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
        if (roundEntry(data.round)) noteRecast(roundEntry(data.round), board.blocks);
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
    // sent, and the outline's entries are stale until this
    // runs. goToRound when the reviewer was at the front (see followTheRound
    // above) -- which also lands the page-board/sent-page layout classes and the
    // send bar on the round that just arrived; refreshPages alone otherwise, so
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
        delete recast[data.round];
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
    // should depend on what a flip does.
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
   * that were describing it as live. refreshPages is the whole repaint: the
   * countdown, the send bar and (through refreshAwaitDisplay) the page panel's
   * freeze are all written from 'board' alone, which is the only thing this
   * changed. */
  function adoptClosedRounds(fresh) {
    // Nothing is said to the reviewer of an ordinary board here any more. This used
    // to write "Comments queued here were never sent" beside the dead Send button,
    // which ADR 114 turned into a lie: the queue rides the Send that is still live,
    // and the pill's own hover text (ROUND_OPEN_UNAWAITED_TITLE) is where the promise
    // now lives. A page board, whose panel really does freeze, flushes its queue
    // instead (refreshAwaitDisplay, called through refreshPages below).
    board = fresh;
    refreshPages();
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
   * snapshot's. refreshPages's repaint hands back the countdown. */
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
      // In the document first: a comment box kept open there finds its block around it.
      panel.replaceWith(live);
      wireRoot(live);
    });
    if (!reopened) return;
    refreshPages();
    refreshPins(document);
  }

  function applyResync(fresh, doc) {
    var patch = computeBoardPatch(board, fresh);
    // Before adoptClosedRounds takes the board to the snapshot, which would
    // leave the replays' carry comparing the board with itself.
    takeFromOtherTabs(); // see applyRoundPush above
    pendingComments = carryPendingToStripShots(pendingComments, board, fresh);
    // A deadline moved while this tab's stream was down (ADR 145): the snapshot
    // is the only place this tab hears of it, and a patch that changes no block
    // returns below without ever taking the fresh rounds.
    (fresh.rounds || []).forEach(function (r) { applyDeadline(r.n, r.awaitDeadline); });
    // So does an amend that only named a round's page.
    (fresh.rounds || []).forEach(function (r) { noteRecast(r, fresh.blocks); });
    // Ahead of the patch's own early return (that return is what swallowed this)
    // and after computeBoardPatch has read the OLD board -- see the two functions
    // just above.
    adoptReopenedRounds(fresh, doc);
    if (roundsClosedUnsent(fresh).length) adoptClosedRounds(fresh);
    var nowSent = patch.roundsNowSent.concat(roundsSentElsewhere(fresh));
    // Nothing to draw, but the board read is the tab's from here: one that kept its
    // own copy would differ from the daemon's version on every later connect.
    if (!patch.addedBlockIds.length && !patch.changedBlockIds.length && !nowSent.length) { board = fresh; readRecast(); return; }
    lensClose(); // see applyRoundPush above -- after the no-op early return, not before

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
        if (b.today) walkOwners([b.today], top);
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
      // The repaint states everything this branch changed -- the mark
      // on a round that no longer owes an answer, and the send bar, which a
      // round going sent while this client was away must take away even though
      // the reviewer never left the page it was on.
      refreshPages();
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

  /** A 'missions' event's 'key' touches this page's outline: on a board linked to a
   * mission, that mission's key (any board it links changed, or its state did) or null (the
   * session watcher or a hand-started session); on a board linked to none yet, any key, which a
   * hand-started work's first track write may link. */
  function touchesOutline(data) {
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
      outline.take(['aside.outline nav.outline-nav', 'div.rounds-list'].map(function (sel) {
        var el = doc.querySelector(sel);
        return el ? el.outerHTML : '';
      }).join(''));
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
  // The stream of its own a tab opens once no worker answers it.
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
    // Goodbye first: a worker only slow to start would hold this tab as a second Watcher.
    try { port.postMessage({ type: 'bye', tab: tab }); port.close(); } catch (e) { /* already gone */ }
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
  // that was only slow is the same worker again, and takes the tab back. One that answers
  // nothing in two seconds never started.
  function reopen() {
    try { port.close(); } catch (e) { /* already gone */ }
    if (!connect()) { ownStream(); return; }
    hello();
    var asked = port;
    setTimeout(function () { if (port === asked && !answered) ownStream(); }, 2000);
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
    // A board linked to a work still reads its outline alone on a connect that skips the
    // catch-up: the daemon replays no 'missions' event the tab missed while it was away.
    es.addEventListener('watcher', function (ev) {
      var joined = null;
      try { joined = JSON.parse(ev.data); } catch (e) { /* malformed: catch up; the next reconnect reports */ }
      if (joined) { attendedWatcherId = joined.id; reportAttended(); }
      if (!drawnBoard && joined && typeof joined.version === 'string' && joined.version === boardVersion(JSON.stringify(board))) {
        fillHeldStages();
        if (board.mission) outline.refresh();
      } else resync();
    });
    // A daemon-wide event a board tab hears (src/stream-worker.mjs's BOARD_TAB_DAEMON_EVENTS):
    // a work changed, so the outline is read again when it may be this board's.
    es.addEventListener('missions', function (ev) {
      var data = null;
      try { data = JSON.parse(ev.data); } catch (e) { /* unreadable: no key, so a board linked to a work reads its bar again and an unlinked one does not */ }
      if (touchesOutline(data)) outline.refresh();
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
    es.addEventListener('round', function (ev) { takePush(applyRoundPush, ev); outline.refresh(); });
    es.addEventListener('submitted', function (ev) { takePush(applySubmittedPush, ev); outline.refresh(); });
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
