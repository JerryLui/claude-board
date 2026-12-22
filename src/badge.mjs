// Pure, DOM-free facts about a round, so they are checkable with no browser
// (test/check-pure.mjs) AND shared by the two sides that must agree about them:
// src/render.mjs renders them server-side, src/ui.mjs embeds each one's literal
// source via `.toString()` and runs the same code in the tab. This module is the
// one place either can import from -- src/ui.mjs cannot import src/render.mjs
// (render.mjs imports the client script, so the edge would be circular).
// See PROTOCOL.md "Board document" for `rounds`.
//
// ADR.md entry 42: the header used to carry a `round N of M` badge (`badgeLabel`,
// deleted from here) whose click routed through the same `jumpToOpenRound`
// (src/ui.mjs) the pager's own chevrons already did -- three doors onto one
// mechanism, and a round named twice (the pager dock's caption is now the only
// place a round is named at all). `roundNumberLabel` below is what survives.

// "Round N", the half of a round's name that is only ever the number. The pager
// used to print the whole label below on every entry, title and all, and a
// five-round thread turned it into five ellipsed stubs -- "Round 1 ·...",
// "Round 2 · Pag...", "Round 3 · Pa..." -- naming nothing while costing the
// width of a name, and the truncation also ate the '.round-page-owed' dot that
// marks the round still owing an answer (the ::after sits past the clipped
// text). Titles are agent-supplied and `ask` requires one on every call, so
// their length is not something a control holding every round can assume
// anything about. The pager's entries are bare numerals now, under a caption
// naming the round the reviewer is actually on; every entry still carries its
// full label as its accessible name and its hover title.
export function roundNumberLabel(n) {
  return 'Round ' + n;
}

// A round's own full name: the label src/render.mjs prints at the top of an
// ordinary round, where there is a line's worth of room for it, the pager's
// caption for the current round, and every pager entry's accessible name and
// hover title (ADR.md entry 42 -- "a pill at the bottom naming the rounds").
// Built on roundNumberLabel above so the number the pager shows and the number
// the heading opens with are one string, not two that could drift.
// Embedded into the client script by `.toString()`, same discipline as every
// other export here (see this file's own header comment), since the pager is
// rebuilt live whenever a round arrives or is sent.
export function roundPageLabel(n, title) {
  return title ? roundNumberLabel(n) + ' · ' + title : roundNumberLabel(n);
}

export const PAGER_GAP_LABEL = 'Show all rounds';

/** The pager's entries when the full row does not fit: the round numbers to show,
 * in order, with 'gap' where a run of them is hidden. A run of one shows its number,
 * which is never wider than the gap's button. Spliced into the client script by
 * `.toString()`, so it names nothing outside itself. */
export function foldRounds({ rounds, current, owed }) {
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
}

export function roundCountLabel(n, total) {
  return n + ' / ' + total;
}

export function roundCountName(n, total, waits) {
  return roundNumberLabel(n) + ' of ' + total + (waits ? ', another round waits for an answer' : '') + '. ' + PAGER_GAP_LABEL;
}

// Is this list of blocks a PAGE -- one rendered artifact filling the viewport,
// rather than a stage in a column? ADR.md entry 33: inferred from shape, never
// declared, so nothing enters the protocol. Entry 42 made it a question about a
// ROUND rather than about a whole board: a thread keeps its single board, so the
// artifact round stays a full-viewport page for good and the question round that
// follows it is an ordinary page next door. src/render.mjs asks it of a round's
// blocks when it renders, and re-exports it as isPageBoard for a whole board;
// src/ui.mjs asks it of the same blocks again on every flip, to decide whether
// the page now on screen is laid out as a page board.
//
// A block whose reference failed to resolve is excluded deliberately: there is
// no stage to fill anything with, only the red "could not resolve" card, and a
// page board's chrome would render that error alone across the viewport.
//
// `round`, when given, is the blocks' round record: one its post named a go page or a
// landing is drawn as one page on the board's own background, however few blocks it has.
export function isPageRound(blocks, round) {
  return !(round && round.page) && blocks.length === 1 && blocks[0].kind === 'html' && !blocks[0].error;
}

// Does this round hold a Commentable block -- 'html' or 'mermaid', WHEREVER it
// appears (CONTEXT.md "Commentable"): top-level, nested inside a question's
// `context`, an option's own `block` (choose-between-rendered-variants), or
// either side of a `compare` -- the same tree `findBlock`/`roundBlocks`
// (src/board.mjs) walk. ADR 98 (widens entry 46): a round with none is a round
// where the comment-mode toggle has nothing to anchor, so the toggle itself
// renders only when this is true. An errored html/mermaid block still counts
// -- it still carries the comment control, just aimed at its own
// '.resolve-error' note instead of live content (test/check-comment-mode.mjs's
// KIND_CASES table drives exactly that gesture), unlike isPageRound above,
// whose error exclusion is about a DIFFERENT question (is there a stage to
// fill the viewport with).
//
// Blocks-for-a-round in, same convention as isPageRound: src/render.mjs
// filters board.blocks by round once and hands the slice to whichever of
// these needs it; src/ui.mjs's blocksOfRound does the identical filter for
// the client-side re-check on every flip.
export function roundHasCommentable(blocks) {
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
}

// Every question block on the board, in display order, INCLUDING those nested in a
// question's `context` array or a compare block's sides.
//
// src/board.mjs's `findBlock` recurses through exactly these nestings, and
// src/render.mjs renders a nested question as a fully live widget that src/ui.mjs
// collects on Send -- but the packet and the unanswered synthesis used to walk
// top-level `board.blocks` only. The reviewer answered the question, the
// answer was persisted to `board.answers`, and the agent was never told: for a tool
// whose whole job is carrying answers back, a silently dropped answer is the worst
// thing it can do. One traversal, used by everything that asks "which questions are
// on this board".
//
// Moved here from src/board.mjs (still re-exported from there, so every existing
// `from './board.mjs'` import keeps working) so `roundIsAwaited` below -- which
// needs this same walk for its legacy fallback -- can be pure and imported by both
// server.mjs/indexpage.mjs AND spliced by `.toString()` into the client script
// (src/ui.mjs), exactly like isPageRound above already is. Reversing the
// board.mjs -> badge.mjs edge back the other way (badge.mjs -> board.mjs) would be
// circular: board.mjs already imports isPageRound from here.
export function questionBlocks(board) {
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
}

// Is round `r` of `board` *awaited* -- is the `ask` call that posted it still
// blocked on it, so a submit reaches an agent that is listening (CONTEXT.md
// "Awaited")? A round carrying a question always is; a page board is only when
// the call said `wait: true` (ADR.md entry 45). This is the ONE property behind
// three surfaces that must never drift apart: sendability (src/server.mjs
// handleSubmit), the index badge and tab mark (src/indexpage.mjs
// openAwaitedRounds), and the arrival notification (src/ui.mjs markPendingRound).
//
// `r.awaited` (stamped at mint time by `mintAwait`, src/board.mjs, and cleared
// again by `closeLapsedAwaitedRounds` below the moment its deadline passes) is
// the source of truth for any round minted after ADR.md entry 45 landed -- read
// directly, no re-derivation. A round minted BEFORE that carries neither
// `awaited` nor `awaitDeadline` at all (`undefined`, not `false`): for exactly
// those legacy rounds this falls back to the OLD shape-based inference a page
// board's awaited-ness used to be inferred from -- a question block anywhere in
// the round -- so a board already on disk keeps behaving exactly as it always
// did rather than every one of its open question rounds silently dropping out of
// the badge, the tab mark and the notification the moment this code shipped.
//
// Shared rather than reimplemented per call site (src/server.mjs's
// drainUndeliveredComments used to keep its own copy) -- two definitions of "is
// this round awaited" is exactly the kind of drift CONTEXT.md's "Awaited" entry
// exists to prevent.
export function roundIsAwaited(board, r) {
  if (!r) return false;
  if (typeof r.awaited === 'boolean') return r.awaited;
  return questionBlocks(board).some(q => q.round === r.n);
}

/** A round still waiting on the PM: open (neither sent nor abandoned) and one that asks for
 * an answer, by a question in it or by a wait it was minted with. A round that only shows
 * something stays open for good and asks nothing. A tab card reads needs-you by the same
 * rule (src/sessions.mjs). */
export function roundWantsAnswer(round, questions) {
  if (round.status !== 'open') return false;
  if (round.awaitDeadline) return true;
  return questions.some(q => q.round === round.n);
}

// The other half of the flag above: `mintAwait` (src/board.mjs) stamps
// `awaited: true` when the round is born, and THIS is what unstamps it when the
// wait it describes dies of its own deadline. Without it `awaited` was write-once
// -- the property CONTEXT.md's "Awaited" entry defines for three surfaces at once
// stayed true forever, so a round nobody was listening to any more still counted
// in the index badge, still swallowed its comments before the drain could carry
// them (drainUndeliveredComments, src/server.mjs), and still answered a repeat
// post as a resumable round against a deadline that had already lapsed.
//
// `awaitDeadline` is deliberately LEFT in place: it is the record of when the
// wait died, it is what the lapse test below reads, and it is what lets the
// dedupe in src/server.mjs refuse to resume a round whose time is up. Only the
// live flag moves.
//
// Called from `readBoard` (src/store.mjs), the one choke point every reader of a
// stored board goes through, so no surface has to remember to ask a clock: a
// board read after its wait died is already telling the truth about itself. A
// sweep on read rather than a write on read -- the flip persists the next time
// anything writes the board, and until then every in-memory reader agrees.
// ponytail: O(rounds) per board read, which is a handful of entries; if a thread
// ever grows rounds by the thousand, hoist this behind a "latest round only"
// check, since an older round's deadline has necessarily lapsed already.
export function closeLapsedAwaitedRounds(board, nowMs = Date.now()) {
  let closed = 0;
  for (const r of (board && board.rounds) || []) {
    // `=== true` only, matching roundIsAwaitedOpen: a legacy round carries no
    // `awaited` key at all and has no deadline to lapse, so it is never touched.
    if (r.awaited === true && r.status === 'open' && r.awaitDeadline
      && Date.parse(r.awaitDeadline) <= nowMs) {
      r.awaited = false;
      closed += 1;
    }
  }
  return closed;
}

// Has this round's wait already died -- is there a deadline on it that the clock
// has passed? True whether or not `closeLapsedAwaitedRounds` has swept it yet,
// and true for the rest of the round's life, which is what the `requestId`
// dedupe (src/server.mjs) needs: the round it is about to resume must be one an
// agent can still be handed back, and a lapsed one never is again.
export function roundWaitLapsed(round, nowMs = Date.now()) {
  return !!round && !!round.awaitDeadline && Date.parse(round.awaitDeadline) <= nowMs;
}

// --- the waiting signal (ADR.md entries 45-47) ---
//
// Two different questions, two different functions, deliberately never folded
// into one. `roundIsAwaitedOpen` below is a fact about the STORED board alone --
// `status`/`awaited`, nothing else -- so it is safe for src/render.mjs to call
// at render time: same board, same answer, forever (this file's own "pure,
// DOM-free facts" contract, and what keeps a page's rendered markup a
// deterministic function of its JSON -- examples/sample-board.html and
// test/check-sample-board.mjs pin exact bytes, which a render-time `Date.now()`
// would silently break). `roundIsCurrentlyAwaited` ADDS the one fact that is
// NOT stored anywhere -- has the deadline itself already passed -- which is why
// it takes `nowMs` and why only src/ui.mjs ever calls it: the actual "38m left"
// figure, and the live downgrade to read-only the moment a wait dies (AC 12),
// are both client-only computations, following the exact precedent
// src/pomodoro-widget.mjs's own header comment sets for the identical problem
// ("No countdown text is ever rendered server-side"). `nowMs` is threaded
// through rather than read from `Date.now()` internally so the SAME code
// (spliced into the client script via `.toString()`, same discipline as every
// other export here) produces the same answer under a check's fixed clock as
// it does in a real tab.

// Is this round open AND was it minted awaited (`=== true`, never merely
// truthy -- a legacy round carries neither key at all, `undefined`, and that
// must read as not awaited)? A sent/timed-out/archived round is never this
// (AC 11's "no countdown" side), regardless of what `awaitDeadline` still says
// -- ticket 01's own contract is that the deadline survives a send unchanged,
// so gating on its mere presence would show a countdown on a round that is
// long since closed.
export function roundIsAwaitedOpen(round) {
  return !!round && round.status === 'open' && round.awaited === true;
}

// The rounds on one board that are still waiting for an answer, in stored order.
// ONE spelling of that question in the product, read by two unrelated callers: the
// stranded rule (src/stranded.mjs), whose subject is a board with something waiting
// on it and nobody looking, and `GET /api/waiting` (src/server.mjs), which is the
// same question asked across the store for a client that wants to list them.
//
// It sits beside roundIsAwaitedOpen rather than in either caller because that
// predicate is the load-bearing part: "waiting" means the round has an OPEN WAIT.
// Not "unanswered" -- a round nobody ever waited on is settled the moment it is
// posted and would otherwise sit in the list for days. Not "stranded" either, which
// is this plus an absent reviewer, and would make anything built on the list a
// second view of the banner rather than an independent one. And the third state it
// does not have to test for is the lapsed wait: `readBoard` (src/store.mjs) runs
// closeLapsedAwaitedRounds on every read, so a round whose deadline has passed
// arrives carrying `awaited: false` and drops out with no clock of its own -- which
// is why this stays a pure, `now`-free filter.
export function waitingRounds(board) {
  return ((board && board.rounds) || []).filter(roundIsAwaitedOpen);
}

// Everything roundIsAwaitedOpen asks, PLUS the one fact only a wall clock can
// answer: has `awaitDeadline` already passed. This is what actually decides
// whether a countdown may show right now (AC 6, AC 11) and whether the awaited
// page's compose/send surface is still live (AC 4, AC 5, AC 12) -- client-side
// only, per this section's own header comment.
export function roundIsCurrentlyAwaited(round, nowMs) {
  return roundIsAwaitedOpen(round) && !!round.awaitDeadline && Date.parse(round.awaitDeadline) > nowMs;
}

// May the reviewer's activity move this round's deadline right now (ADR 145)? Only a
// round minted for a poster that follows the stored deadline (`movingDeadline`, stamped
// by `mintAwait` in src/board.mjs), and only while its wait is still live: activity never
// brings back a lapsed, sent or abandoned round (a hand-over alone reopens one, ADR 151).
// The daemon's activity route moves on this
// answer; a page asks the same question before it reports.
export function roundDeadlineMoves(round, nowMs) {
  return roundIsCurrentlyAwaited(round, nowMs) && round.movingDeadline === true;
}

// "38m left" -- always minutes, always rounded up, never zero while the gate
// above still holds (a round that just crossed the deadline stops being
// "currently awaited" at all, rather than ever printing "0m left"). `null`
// covers every other state, which is what lets a caller treat "no string" as
// "render nothing" without re-deriving the gate itself.
export function roundCountdownText(round, nowMs) {
  if (!roundIsCurrentlyAwaited(round, nowMs)) return null;
  const minutes = Math.ceil((Date.parse(round.awaitDeadline) - nowMs) / 60000);
  return minutes + 'm left';
}

// The hover title explaining the countdown (AC 6) -- one string, shared by the
// page-board pill and the ordinary send bar, so the two surfaces can never say
// something different about the same figure.
export const ROUND_COUNTDOWN_TITLE = "Time left before this round's wait ends";

// The page board pill's own fallback title (ADR.md entries 46, 40) -- read by
// this file's own pageBoardPillMeta alone, which src/render.mjs's first paint
// and src/ui.mjs's repaint both call, so the two routes to the same word never
// explain it two different ways. True on a page board
// specifically: entries 45/46 turn its WHOLE compose/send surface off the
// moment it stops being awaited, so "commenting is off" is not an
// exaggeration there -- src/styles.mjs hides that board type's ordinary
// '.send-bar' outright, leaving nothing else to send with.
export const PILL_READONLY_TITLE = 'No agent is listening on this page -- commenting is off.';

// The title of an unsent round on an ORDINARY board, under `open` and
// `read-only` alike (a PM follow-up, once ADR.md entry 40 put the state label
// on every board, not just a page board's, src/styles.mjs:464):
// PILL_READONLY_TITLE's "commenting is off" is simply false on that surface. `roundIsAwaited` (CONTEXT.md "Awaited") is about
// whether an `ask` call is still blocked waiting on this exact round -- a
// plain `ask` with no `wait: true` is never awaited, but its round is `open`
// the whole time, its ordinary send bar stays enabled throughout
// (src/ui.mjs's setSendBarEnabled reads `openRoundNumber`/`status`, never
// `awaited`), and a comment left there is drained to whichever agent asks
// next exactly like any other undelivered one (`drainUndeliveredComments`,
// src/server.mjs). This title is for any round nobody is waiting on that has
// not been sent -- never-Awaited, Lapsed, or Abandoned (CONTEXT.md), three
// states a reader is deliberately told nothing apart, because on this surface
// they behave identically: the widgets are live and Send still stores (ADR
// 114). A Submitted round (`status === 'sent'`) never reaches it: ADR 89 gives
// that state its own word and its own title, PILL_SUBMITTED_TITLE just below,
// so this one no longer has to cover it too.
//
// "reads the board", not "asks": since ADR 115 an answer left here is
// collectable by any conversation through the `read` tool, which is the only
// thing that makes the promise true for an ABANDONED round -- no thread will
// ever wait on that board again, so "the next agent that asks" would have been
// a promise nothing could keep.
export const ROUND_OPEN_UNAWAITED_TITLE =
  'No agent is waiting live right now -- comments and answers sent here are saved and reach the next agent that reads the board.';

// The pill's title once the round in view was actually Submitted (CONTEXT.md
// "Submitted" -- the store's `status === 'sent'`). ADR 89: a reviewer who just
// sent their answers is told their answer landed, not only what they can no
// longer do here, which is what the two titles above both say instead. Only
// reached on an ordinary board (see `pageBoardPillMeta`'s own `!fullpage`
// gate below): a page board is held off `submitted` at the pill itself,
// deliberately, not merely by ADR.md entry 44 keeping Send off its browser
// surface -- that entry is a guarantee about what the BROWSER offers, not
// about what `status` a round can be handed to this function carrying, and
// `applySubmit` does not itself refuse a page round (two checks in this repo
// drive one to `sent` directly), so the gate has to hold even there.
export const PILL_SUBMITTED_TITLE = 'This round was submitted -- the answer already went out.';

// What the page board's own Send control says once its round's wait has died
// under the reviewer (AC 12). The control freezes rather than vanishing, and it
// carries this instead of "Send": the reviewer's queued comments were flushed to
// the board on their way into the freeze (src/ui.mjs's refreshAwaitDisplay), so
// they are stored, and the drain (drainUndeliveredComments, src/server.mjs)
// hands them to the next agent that reads the board -- which is a promise worth
// making in the one place the reviewer is already looking. A frozen control that
// just disappeared said nothing, and the reviewer had no way to tell a comment
// that was safe from one that was lost.
//
// "reads the board", and no mention of a next round, for the same reason
// ROUND_OPEN_UNAWAITED_TITLE above says it: this control freezes on BOTH closes
// (ADR 114), and on the abandoned one the conversation that owned this board
// declared a boundary, so 'session.thread' is null (declareBoundary,
// src/board.mjs) and no round and no thread on this board will ever ask again.
// What does reach an agent there is the `read` tool (ADR 115), which any
// conversation can point at this board's URL -- true on the lapsed branch too,
// where the comments additionally ride the thread's next packet.
export const PAGE_SEND_EXPIRED_LABEL = 'Saved for the next agent';
export const PAGE_SEND_EXPIRED_TITLE =
  'This round ended. Comments left here are stored and reach the next agent that reads the board.';

// The header's own pill/meta slot (ADR.md entry 40, "the pill may hold a
// label alone", on every board's condensed header, not only a page board's):
// the countdown while someone is actually waiting, the word `submitted` the
// moment an ORDINARY board's round in view actually was (ADR 89), the word
// `open` on an ordinary board's unsent round whose Send works (ADR 156), or
// the bare word `read-only` for every other round nobody waits on: an ordinary board's
// unsent round whose Send is off, and every closed page-board round -- never
// awaited at all (AC 8), its wait lapsed, or sent, all three deliberately
// indistinguishable from each other. src/ui.mjs repaints the slot from this
// with the reader's clock; src/render.mjs's first paint calls it too, for a
// round that is not awaited alone, where no clock is read -- the live figure
// is filled in at hydrate, before the reader can act on it.
//
// `sendable` (default `false`: a caller that cannot say keeps `read-only`) is
// the caller's own answer to "does Send work on this round, here": src/ui.mjs
// passes what its send bar goes by (currentPageSendable) and never in an
// archive, src/render.mjs what its first-paint send bar goes by
// (hasOpenRound). It moves the word alone, never the title, and only where
// this function already knows the round is an ordinary board's and unsent.
//
// `fullpage` (default `true`, matching every caller before this parameter
// existed -- src/render.mjs's own page-board-era callers, and this file's own
// original name) is what tells BOTH closed branches apart, not just the
// read-only one: a page board's `status` never leaves `open` merely because
// its wait dies (ADR.md entry 44, "a page board is never sent"), so
// `round.status` alone cannot tell the two read-only surfaces apart -- only
// the caller, which already knows whether it is rendering a page board or an
// ordinary one, can. And criterion 12 holds the same page board off
// `submitted` too, on purpose: ADR.md entry 44 is a browser-level guarantee
// (Send never renders there), not a guarantee about what `status` a round can
// be handed to this function carrying -- `applySubmit` does not itself refuse
// a page round, so without this gate a caller that reached `sent` some other
// way would see the pill claim an outcome the page-board surface as a whole
// says never happens.
export function pageBoardPillMeta(round, nowMs, fullpage = true, sendable = false) {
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
}

/** What a question's answer chip reads, by answer status: the chip at the right
 * edge of its card head. Unanswered reads nothing and the stylesheet hides it.
 * src/render.mjs draws it from the stored answer, src/ui.mjs rewrites it as the
 * reviewer answers. */
export const ANSWER_CHIP_LABEL = Object.freeze({ answered: 'Answered', deferred: 'Deferred', unanswered: '' });
