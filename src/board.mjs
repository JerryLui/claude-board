// The model: id minting, block normalisation, round bookkeeping, and packet
// assembly. See PROTOCOL.md "Board document", "Identifiers", "Packet".

import { createHash, randomBytes } from 'node:crypto';
import { mdToHtmlAndAnchors } from './markdown.mjs';
import { checkDiagram, MERMAID_MAX_TEXT } from './mermaid-parse.mjs';
import { resolveRef, langForPath, resolveBoardCwd, refCapFor, MAX_REF_BYTES, MAX_HTML_BYTES } from './resolve.mjs';
import { partShown } from './stage-marks.mjs';
import { resolveAtRoot, sectionRootFrom, resolveMermaidAnchorAtRoot, htmlBodyRootFrom, runsScript, videoSecond } from './anchor.mjs';
// Circular with render.mjs (which imports resolveComment from here): safe because
// neither module calls the other at module-evaluation time, only from inside a
// function body invoked later (renderBlock here, resolveComment there) — see
// resolveComment's own comment below for why resolving a page-scoped `dom` anchor
// needs to re-render the block it names. `highlightFenceHtml` is injected into
// markdown.mjs's mdToHtmlAndAnchors below rather than imported there directly, for
// the same reason: markdown.mjs is upstream of render.mjs through this exact
// circular edge, so a markdown.mjs -> render.mjs import would close a SECOND cycle
// (ADR.md entry 65 -- one tokenizer, not two).
import { renderBlock, highlightFenceHtml } from './render.mjs';
// badge.mjs is pure and imports nothing, so this edge is safe in both directions
// (render.mjs and ui.mjs also import it -- see its own header comment).
// `questionBlocks` itself moved to badge.mjs (so
// its "question block anywhere in the round" walk could be shared by
// roundIsAwaited's legacy fallback there too) and is re-exported below so every
// existing `from './board.mjs'` import keeps working unchanged.
import { isPageRound, questionBlocks } from './badge.mjs';
import { STATUS_TONES } from './card-status.mjs';
import { DEFAULT_WAIT_TIMEOUT_MS } from './handoff.mjs';
import { sessionMatches } from './missions.mjs';
import { storedImages, decodeThumb } from './images.mjs';
import { PAGE_NAMES } from './round-name.mjs';
export { questionBlocks };

// Kind letter for block id minting (`q1`, `d3`, `m2`, ...): kind letter + ordinal
// within the board, stable once minted. `m` is reserved for mermaid per PROTOCOL's
// worked example, so markdown uses `d` (document) to avoid the collision. Added here
// additively since PROTOCOL only worked the question/mermaid examples.
export const KIND_LETTER = {
  question: 'q',
  markdown: 'd',
  mermaid: 'm',
  code: 'c',
  html: 'h',
  compare: 'x',
  strip: 's',
};

export const WIDGETS = ['single', 'multi', 'text', 'rank', 'choose-between-rendered-variants'];

/** What a `single` question's yes does when its mission's card offers it as a button
 * (Fire or Merge): the yes is option 0, and a card click answers the round with it. */
export const QUESTION_ACTIONS = ['fire', 'merge'];

/** `{ page }` when `blocks` name the round they are posted in, else nothing. The name rides
 * on a block because a shim passes a block's fields on as it got them, one from before the
 * name included; it is the round's, so no stored block keeps it. */
function pageNamedBy(blocks) {
  const names = [...new Set((blocks || []).map(b => b?.page).filter(page => page != null))];
  const unknown = names.find(name => !PAGE_NAMES.includes(name));
  if (unknown !== undefined) throw new Error(`unknown page: ${JSON.stringify(unknown)} (expected one of ${PAGE_NAMES.join(', ')})`);
  if (names.length > 1) throw new Error(`one post names its round once: its blocks carry page ${names.map(n => `'${n}'`).join(' and ')}`);
  return names.length ? { page: names[0] } : {};
}

function hex(n) {
  return randomBytes(n).toString('hex');
}

/** Board ids are 16 bytes, not 4: at 4 a local process enumerates the space in seconds.
 * Reads are gated now, so the width is defence in depth rather than the whole defence,
 * and it stays that way — an id still travels in redirect targets and in whatever a
 * reviewer pastes into a chat. Thread ids stay short: a thread is a label in the index,
 * nothing is authorised by knowing one. */
export function mintBoardId() {
  return `b_${hex(16)}`;
}

/** How many times a thread id is re-rolled against `taken` before the width itself
 * gives way. Any store that refuses this many draws in a row is not a store the 32-bit
 * space fits any more, and looping forever inside a request handler is the one outcome
 * that must not happen. */
const THREAD_MINT_TRIES = 32;

/** A thread id no board in `taken` already carries.
 *
 * The width is unchanged and deliberately short -- a thread is a label, nothing is
 * authorised by knowing one -- but "short" stopped being free once thread ids became
 * ROUTING keys: `drainUndeliveredComments` (src/server.mjs) carries an undelivered
 * comment to the next packet of the same THREAD across every board in the store, and
 * `boundCwdForThread` answers "which project directory is this thread bound to" the
 * same way. Two unrelated sessions drawing one 32-bit id (a birthday collision at a few
 * thousand threads, on a store that only ever grows) therefore stopped being a cosmetic
 * clash in the index and became a cross-project content leak in one direction and a
 * permanently lost comment in the other.
 *
 * `taken` is a set of the thread ids already in the store (`has`, nothing else), so a
 * collision is refused at mint time rather than made unlikely: the caller that can see
 * the store passes one, and everything else -- every test, every legacy call -- mints
 * exactly as it always did. The escape hatch after THREAD_MINT_TRIES refusals widens the
 * draw instead of throwing, because failing the post would cost the reviewer a question
 * they actually asked, and a wider id is legal everywhere a narrow one is (nothing
 * parses a thread id; the index and the drain both compare whole strings). */
export function mintThreadId(taken = null) {
  for (let i = 0; i < THREAD_MINT_TRIES; i++) {
    const id = `th_${hex(4)}`;
    if (!taken || !taken.has(id)) return id;
  }
  return `th_${hex(16)}`;
}

function sha256(text) {
  return createHash('sha256').update(text, 'utf8').digest('hex');
}

/** Mint the next id for `kind`, mutating `counters` (a plain object of letter ->
 * count) so ids stay stable and ordinal within the board across normalisation
 * calls, including nested question context blocks. */
function nextBlockId(kind, counters) {
  const letter = KIND_LETTER[kind];
  if (!letter) throw new Error(`unknown block kind: ${kind}`);
  counters[letter] = (counters[letter] || 0) + 1;
  return `${letter}${counters[letter]}`;
}

// Every minted id matches this shape (kind letter + digits). A caller-supplied
// `raw.id` is only legitimate for the amendRound "replace this exact block"
// path; rejecting anything else here, at mint time, closes it as an
// injection vector everywhere an id later gets spliced into a DOM selector or
// used to look up a block (src/ui.mjs) rather than leaving each call site to
// re-derive the same guard.
const BLOCK_ID_RE = /^([a-z]+)(\d+)$/;

/** Digits allowed in a block id's ordinal. Nine keeps every ordinal a safe integer
 * with room to spare; see resolveBlockId for what an unbounded one does to the mint
 * loop. No real board approaches four digits. */
const MAX_ID_ORDINAL_DIGITS = 9;

/** The uniqueness ledger one normalisation pass (one createBoard/addRound/amendRound
 * call) mints against. `taken` maps every id ALREADY on the board to the round it
 * belongs to; `replaceable` is the subset a caller-supplied id is allowed to name
 * (the top-level blocks of the round being amended, and nothing else); `minted`
 * accumulates the ids this pass has handed out, so two blocks in the same post can
 * never both claim one. `openRound` is only used to phrase the rejection. */
function emptyIdLedger() {
  // `refusals` is not about ids, and rides here anyway: it is the one object threaded
  // through the WHOLE pass (top-level blocks, a question's context, a compare side, a
  // variant option), which is exactly the reach a post-wide refusal needs. Every
  // failed reference or diagram appends its message; `normalizePost` below turns a
  // non-empty list into one throw, so the agent gets every repair in the post at once
  // rather than one per re-post (ADR.md entries 112 and 117).
  // `diagrams` is the post's whole diagram allowance, filled in by `normalizePost` and
  // spent by `recordDiagramRefusal` below. Null here on purpose: a ledger nobody made
  // for a post -- the default of the exported one-block `normalizeBlock`, which a
  // renderer or a check calls on its own -- parses no diagrams at all, which is what
  // that path did before the door existed. `html` is the post's html allowance on the
  // same terms (`spendHtmlAllowance`): null bounds nothing past each block's own cap.
  // `images` collects each strip thumb the pass decodes (name -> bytes): createBoard,
  // addRound and amendRound take the caller's Map as `images`, to write beside the board.
  return { taken: new Map(), replaceable: new Set(), minted: new Set(), openRound: null, refusals: [], diagrams: null, html: null, questions: 0, images: new Map() };
}

/** Resolve a block's id: the caller's `raw.id` when present, well-formed and
 * unclaimed (the amend "replace this exact block" path), else the next minted id
 * for `kind`.
 *
 * Throws on a malformed `raw.id` rather than minting around it or accepting it
 * verbatim -- a hand-crafted id is exactly the string that would otherwise reach
 * a CSS attribute selector unescaped in src/ui.mjs.
 *
 * Throws on a DUPLICATE `raw.id` too, and raises `counters` to the accepted ordinal so
 * the next mint cannot land on it either. Ids are the board's only join key, and
 * `board.answers` is keyed by block id: two question blocks sharing one collapse to a
 * single answer entry, and the packet then reports the reviewer's answer to the *first*
 * question against the *second* question's prompt. A duplicate is a wrong answer, not a
 * cosmetic clash. */
function resolveBlockId(raw, kind, counters, ids, topLevel = true) {
  if (raw.id != null) {
    const m = typeof raw.id === 'string' ? BLOCK_ID_RE.exec(raw.id) : null;
    if (!m) throw new Error(`invalid block id: ${JSON.stringify(raw.id)}`);
    // The ordinal has to stay a safe integer. `BLOCK_ID_RE` accepts `\d+` of
    // any length, and past 2^53 `counters[letter] + 1` is a no-op -- `nextBlockId`
    // then returns the same string forever and the re-mint loop below never
    // terminates. A 21-digit ordinal also round-trips through `parseInt` as `1e+21`,
    // which is minted as a literal `q1e+21`: an id that fails BLOCK_ID_RE, is stored
    // anyway, and breaks every `querySelector` built from it.
    if (m[2].length > MAX_ID_ORDINAL_DIGITS) {
      throw new Error(`invalid block id: ${JSON.stringify(raw.id)} has an implausible ordinal`);
    }
    // The id's kind letter must be THIS kind's letter. `counters` is keyed
    // by kind letter while the ordinal is read off the id string, so accepting
    // `{ kind: 'markdown', id: 'q2' }` left the `q` counter untouched: a later
    // question then minted `q2`, collided with the markdown block, and replaced it
    // -- the markdown vanished from the board and every comment anchored to it
    // silently re-pointed at a question.
    if (m[1] !== KIND_LETTER[kind]) {
      throw new Error(`invalid block id: ${JSON.stringify(raw.id)} does not start with the '${KIND_LETTER[kind]}' letter a ${kind} block uses`);
    }
    const id = raw.id;
    if (ids.minted.has(id)) {
      throw new Error(`duplicate block id ${id}: two blocks in this post claim it`);
    }
    // `replaceable` holds the open round's TOP-LEVEL ids, so only a top-level block
    // may claim one -- where the CLAIMING block sits matters as much as where the id's
    // existing owner sits. `amendRound` splices on top-level ids only, so a nested
    // claimant would be appended rather than substituted, leaving two live blocks
    // sharing one id and one `answers` entry answering both prompts.
    if (ids.taken.has(id) && !(topLevel && ids.replaceable.has(id))) {
      const owner = ids.taken.get(id);
      throw new Error(ids.openRound != null && owner !== ids.openRound
        ? `cannot amend: id ${id} belongs to round ${owner}, not the open round ${ids.openRound}`
        : `cannot amend: id ${id} is already taken by a block nested inside another block; only a top-level block can be replaced`);
    }
    ids.minted.add(id);
    // Keep the ordinal counter ahead of every accepted caller id, or the very next
    // mint for that kind letter re-issues this exact id.
    counters[m[1]] = Math.max(counters[m[1]] || 0, parseInt(m[2], 10));
    return id;
  }
  let id = nextBlockId(kind, counters);
  while (ids.taken.has(id) || ids.minted.has(id)) id = nextBlockId(kind, counters);
  ids.minted.add(id);
  return id;
}

/** Record one reference that did not resolve on the pass's ledger, and hand back the
 * block fields a failed reference has always produced (empty content, the sha of that
 * empty content, the reason on `error`). Both halves in one place because they must not
 * drift: a block minted with an `error` the ledger never saw is a broken reference the
 * post would go on to store. */
function refuse(message, ids, fields) {
  if (ids) ids.refusals.push(message);
  return { ...fields, error: message };
}

const DIAGRAM_HELP = 'fix the source and post again; a fence you cannot fix goes up by value with its language changed so it renders as code';
const REFERENCED_FENCE_HELP = 'fix the file, or post the section by value with the fence marked as code';

/** Name the nearest container that tells the caller where a nested diagram sits. The
 * normalized block keeps no such field: this label exists only while one post is walked. */
function diagramPositionSuffix(position) {
  if (!position) return '';
  if (position.kind === 'question') {
    if (position.slot === 'today') return ` in \`today\` of question ${position.questionId}`;
    return ` in ${position.slot} ${position.index} of question ${position.questionId}`;
  }
  if (position.kind === 'compare') {
    return ` on ${position.side} side of compare block ${position.compareId}`;
  }
  if (position.kind === 'strip') {
    return ` as the ${position.side} of shot ${position.shot} of strip block ${position.stripId}`;
  }
  return '';
}

// One post's whole diagram allowance, in characters of diagram text, and the least a
// single diagram can cost against it. The engine's own 50,000-character limit bounds ONE
// diagram; it bounds nothing about a post, which may carry as many as it likes --
// `readJsonBody` admits 25 MB, and every parse runs on the daemon's single thread while
// nothing else does: no health check, no other board, no open stream. Same shape as
// src/markdown.mjs's fence-highlight budget, for the same reason: a cap per call is not
// a cap per document, and a cap per diagram is not a cap per post.
//
// The allowance is exactly what the engine would accept in a single diagram, so the
// first diagram of any post is affordable whenever it is parseable at all. Past the
// engine's limit there is nothing to afford: that refusal comes off a length test with
// no parse behind it, so it is taken before the budget is consulted and spends none of
// it (see `recordDiagramRefusal`). The floor exists because cost is not proportional to
// length -- a two-line fence still pays the engine's fixed per-parse cost -- so a wall
// of them would otherwise ride in free on a character count.
//
// Measured with the vendored engine on Node 22 (M-series Mac). Per parse: 2.7 ms for a
// two-line flowchart; the dearest shape per character is a class diagram at 0.097 ms
// (290 ms at 3,000 characters, 4.3 s at the engine's ceiling). At these two numbers a
// post cannot force more than 100 parses or 50,000 characters, whichever comes first:
// 4.6 s for 300 class diagrams of 500 characters, 4.3 s for four at the ceiling, 0.30 s
// for a 512 KiB markdown block of 13,797 tiny fences (35 to 58 s before this) and 0.36 s
// for ten such blocks in one post. That is the "few seconds on a pathological diagram"
// ADR.md entry 117 accepted for one diagram, now the bound on a whole post.
const MAX_POST_DIAGRAM_CHARS = 50_000;
const MIN_DIAGRAM_COST = 500;

/** Put a parser refusal on the same post-wide ledger as a failed reference, if the post
 * can still afford to look. The walk continues so one rejected post tells the caller
 * about every repair it needs. */
function recordDiagramRefusal(text, source, location, fence, ids) {
  // Empty text is not a diagram, there is nothing to parse: an empty `mermaid` block
  // posted by value is a shape the render checks rely on (ADR.md entry 28), and a
  // reference that failed to resolve leaves `text` empty too -- its own refusal is
  // already on the ledger by the time this runs, and the walk still has to finish.
  if (!text || !text.trim()) return;
  // No budget, no parsing: this ledger was not made for a post (see `emptyIdLedger`).
  // The budget, not the caller's arguments, is what switches diagram checking on, so a
  // nesting site that forgets to say WHERE its block sits loses the position out of the
  // message and nothing else -- it cannot quietly stop the block being checked.
  const budget = ids.diagrams;
  if (!budget) return;
  // Past the engine's own text limit the refusal is free: `checkDiagram` returns it from
  // a length test, no parse behind it, so it neither needs the budget nor spends any. It
  // has to skip the affordability test too, or the one diagram the engine is certain to
  // reject becomes the one the door waves through -- and, worse, the diagram that ends
  // the budget for every block after it, for work nobody did.
  if (text.length <= MERMAID_MAX_TEXT) {
    const cost = Math.max(text.length, MIN_DIAGRAM_COST);
    if (cost > budget.remaining) {
      // Out of allowance: the rest of this post goes unchecked, and the page draws
      // whatever the door stopped looking at -- exactly what it did before this rule
      // existed. Refusing the post instead would refuse posts that used to land, for a
      // budget the caller cannot see. Logged through the same `console.error` the
      // engine's own fail-open path uses (see `checkDiagram`), once per post rather than
      // once per skipped diagram, and naming what the post could not pay for: the
      // allowance may still have characters left, just fewer than this diagram costs.
      const left = budget.remaining;
      budget.remaining = 0;
      if (!budget.spent) {
        budget.spent = true;
        console.error(`Diagram budget of ${MAX_POST_DIAGRAM_CHARS.toLocaleString('en-US')} characters ran out at ${location}, which costs ${cost.toLocaleString('en-US')} with ${left.toLocaleString('en-US')} left; the rest of this post's diagrams go unchecked`);
      }
      return;
    }
    budget.remaining -= cost;
  }
  const failure = checkDiagram(text);
  if (!failure) return;
  const carriesLine = failure.line != null
    && new RegExp(`\\bline\\s+${failure.line}\\b`, 'i').test(failure.message);
  const detail = failure.line != null && !carriesLine
    ? `${failure.message} (line ${failure.line})`
    : failure.message;
  const file = source?.path != null ? ` from referenced file ${source.path}` : '';
  const help = fence && source ? REFERENCED_FENCE_HELP : DIAGRAM_HELP;
  const parserLine = detail.replace(/[.:]$/, '');
  ids.refusals.push(`${location}${file} does not parse. ${parserLine}. Way out: ${help}`);
}

/** Normalise every block of ONE post, or refuse the post whole (ADR.md entries 112 and 117).
 *
 * A failed reference or diagram used to land as a red note or error graphic on the
 * reviewer's page while the post returned 200, so the reviewer saw the breakage and the
 * agent, which gets no blocks back, only a packet after submit, never did. Now the post
 * is refused before anything is stored, broadcast or rendered, with one message per
 * failure: the whole walk runs first (`ids.refusals` collects from top-level blocks, a
 * question's `context`, a compare side and a variant option alike) so a round with three
 * repairs costs one re-post rather than three.
 *
 * Thrown, not returned, because every caller here already ends a bad post that way (an
 * unknown widget, a duplicate id, an over-cap payload) and src/server.mjs turns the throw
 * into the 400 the shim reports to the agent verbatim. */
function normalizePost(blocks, round, counters, cwd, ids) {
  // ONE allowance for the whole post, opened here and spent by every diagram the walk
  // below reaches, at any depth (ADR.md entry 117). This is also what tells the walk it
  // is normalising a post at all, so a `mermaid` block or a ```mermaid fence anywhere in
  // the tree is parsed whether or not its container remembered to name its position.
  ids.diagrams = { remaining: MAX_POST_DIAGRAM_CHARS, spent: false };
  // The post's html allowance, spent by every html stage at any depth
  // (`spendHtmlAllowance`): the stages in one post share the post limit, however they
  // arrived.
  ids.html = { remaining: MAX_HTML_BYTES, spent: false };
  const normalized = (blocks || []).map(b => normalizeBlock(b, round, counters, cwd, ids));
  if (ids.refusals.length) throw new Error(ids.refusals.join('\n'));
  return normalized;
}

/** Resolve a content block's text: by reference when `raw.source` is a Ref (read
 * once, sliced, sha'd — see src/resolve.mjs), by value from `raw.text` otherwise.
 *
 * A resolve failure is RECORDED, not thrown: the message goes on the pass's ledger
 * (`ids.refusals`) and the block is minted with `{ text: '', sha, error }` so the walk
 * finishes and every OTHER broken reference in the same post is found too. The throw is
 * `normalizePost`'s, once, after the walk. Minting the block anyway is not a fallback
 * path -- nothing this pass produces is ever stored once a refusal is on the ledger --
 * it is what keeps the message list complete.
 *
 * `ids` is optional so a caller normalising one block on its own (never the daemon: see
 * `normalizePost`) keeps the pre-ADR-112 shape, a block carrying its own `error`, which
 * is also what an already-stored board holds and what src/render.mjs renders.
 *
 * The cap, on the file by reference and on `raw.text` by value, is src/resolve.mjs's
 * `refCapFor` of `raw.kind`, the kind `normalizeBlock` dispatched on. */
function resolveContent(raw, cwd, ids = null) {
  const cap = refCapFor(raw.kind);
  if (raw.source) {
    const result = resolveRef(raw.source, { cwd, maxBytes: cap });
    if (result.error) return refuse(result.error, ids, { text: '', sha: sha256('') });
    // `startLine` (1-based) rides along so a code block's gutter can show the file's
    // OWN line numbers for a `section:` slice too, not just a `lines:` range -- only
    // src/resolve.mjs knows where a named section actually starts. Carried as a
    // normalised block field rather than back onto `source`, because `source` is
    // stored verbatim from the request and a caller could forge it there.
    return { text: result.text, sha: result.sha, startLine: result.startLine };
  }
  const text = byValueText(raw.text ?? '', 'text', cap);
  return { text, sha: sha256(text) };
}

/** Bound a by-value `text`/`html` payload the same way src/resolve.mjs bounds a file
 * read: its stat/size cap covers content read from disk, and by-value content arrives
 * straight off the wire into exactly the same single-threaded, inline-on-the-request
 * scanners (markdown block parsing, src/anchor.mjs's html tree, and every re-render and
 * packet build afterwards). Loud (a 400 naming the field and the cap) rather than
 * truncated: silently dropping half a block's content would be a paraphrase, the one
 * thing content-by-reference exists to prevent.
 *
 * `cap` is `MAX_REF_BYTES` for every field but a block's own content (`text`, or an html
 * stage's `html`), which gets src/resolve.mjs's `refCapFor` of its kind (ADR 121). */
function byValueText(value, field, cap = MAX_REF_BYTES) {
  const text = typeof value === 'string' ? value : String(value ?? '');
  if (Buffer.byteLength(text, 'utf8') > cap) {
    // Not "use a source reference instead": a reference
    // does not raise this cap for any kind. src/resolve.mjs's resolveRef checks the
    // whole file's size from fstat BEFORE any slicing, against the same cap per kind, so
    // a reference to content this size is refused exactly as this by-value payload is --
    // there is no remedy here, only a smaller payload.
    throw new Error(`block ${field} is over the ${cap}-byte cap; a source reference to content this size would be refused the same way`);
  }
  return text;
}

/** Spend `html`'s bytes from the post's html allowance (`ids.html`, opened by
 * `normalizePost`), refusing the post once its stages together pass `MAX_HTML_BYTES`.
 * By value the body limit already holds a post's html under it; a reference is the way
 * past it -- a three-line post naming ten 20 MB files would otherwise store 200 MB, and
 * every later read, render and push of that board would pay for all of it (ADR 121). */
function spendHtmlAllowance(html, id, ids) {
  if (!ids?.html) return null;
  ids.html.remaining -= Buffer.byteLength(html, 'utf8');
  if (ids.html.remaining >= 0 || ids.html.spent) return null;
  ids.html.spent = true;
  return refuse(`html block ${id} takes this post's html past the ${MAX_HTML_BYTES}-byte cap, which every html stage in one post shares; split the stages across posts`, ids, { html: '', sha: sha256('') });
}

/** Normalise one content block (markdown/mermaid/code/html/compare) or question
 * block into its stored shape, minting an id and, for markdown, rendering html +
 * anchors. Content is resolved once here: by reference (`raw.source`, a Ref) through
 * src/resolve.mjs, or by value (`raw.text`) when there is no source. `cwd` is the board's project directory, against which a relative Ref
 * resolves. `ids` is the pass's id ledger (see `emptyIdLedger`); it is threaded
 * through the recursion so a nested context/compare block competes for ids with every
 * other block in the same post, not just its siblings.
 *
 * The last argument is where this block SITS, not what it may do: `topLevel` scopes the
 * ids it competes for, and `position` names the container a diagram refusal has to point
 * at (`diagramPositionSuffix`). It is an object rather than the two trailing booleans it
 * grew out of because a nesting site that drops it should lose a label and nothing more
 * -- whether diagrams are parsed at all is the ledger's `diagrams` budget to say, which
 * every recursion site already threads because ids depend on it. */
export function normalizeBlock(raw, round, counters, cwd = null, ids = emptyIdLedger(), placement = {}) {
  const block = normalizeBlockContent(raw, round, counters, cwd, ids, placement);
  return { ...block, ...normalizeCardFields(raw, block.id, placement.position ?? null, ids) };
}

/** The kind's own fields of one block, everything `normalizeBlock` stores but the card
 * fields every kind shares (`normalizeCardFields`). */
function normalizeBlockContent(raw, round, counters, cwd, ids, { topLevel = true, position = null } = {}) {
  if (!raw || typeof raw !== 'object' || !raw.kind) {
    throw new Error('block requires a kind');
  }
  const base = { round };
  switch (raw.kind) {
    case 'markdown': {
      const id = resolveBlockId(raw, 'markdown', counters, ids, topLevel);
      const { text, sha, error } = resolveContent(raw, cwd, ids);
      // The render hands back the fences it drew (src/markdown.mjs), so the door judges
      // exactly what the page will draw off the same lex. A reference that failed to
      // resolve has its own refusal on the ledger already and no text to parse.
      const { html, anchors, mermaidFences } = mdToHtmlAndAnchors(text, { highlight: highlightFenceHtml });
      if (!error) {
        const suffix = diagramPositionSuffix(position);
        for (const fence of mermaidFences) {
          recordDiagramRefusal(
            fence.text,
            raw.source ?? null,
            `mermaid fence ${fence.ordinal} in markdown block ${id}${suffix}`,
            true,
            ids,
          );
        }
      }
      return {
        ...base,
        id,
        kind: 'markdown',
        source: raw.source ?? null,
        text,
        sha,
        html,
        anchors,
        ...(error ? { error } : {}),
      };
    }
    case 'mermaid': {
      const id = resolveBlockId(raw, 'mermaid', counters, ids, topLevel);
      const { text, sha, error } = resolveContent(raw, cwd, ids);
      if (!error) {
        recordDiagramRefusal(
          text,
          raw.source ?? null,
          `mermaid block ${id}${diagramPositionSuffix(position)}`,
          false,
          ids,
        );
      }
      return {
        ...base,
        id,
        kind: 'mermaid',
        source: raw.source ?? null,
        text,
        sha,
        ...(error ? { error } : {}),
      };
    }
    case 'code': {
      const id = resolveBlockId(raw, 'code', counters, ids, topLevel);
      const { text, sha, error, startLine } = resolveContent(raw, cwd, ids);
      const lang = raw.lang ?? (raw.source ? langForPath(raw.source.path) : '');
      return {
        ...base,
        id,
        kind: 'code',
        source: raw.source ?? null,
        text,
        sha,
        lang,
        ...(Number.isInteger(startLine) ? { startLine } : {}),
        ...(error ? { error } : {}),
      };
    }
    case 'html': {
      const id = resolveBlockId(raw, 'html', counters, ids, topLevel);
      // Path-only: the other referenced kinds slice
      // because text stays text under a knife, but cutting markup at a line or a
      // section yields unclosed tags and orphaned <style>/<script> -- a broken stage,
      // not a smaller one. Refused on the same terms as a reference that fails to
      // resolve (it IS one: a reference this module will not read), so the post carrying
      // it is refused whole rather than silently ignoring the parameter or slicing
      // markup that only breaks.
      if (raw.source && (raw.source.lines || raw.source.section)) {
        return {
          ...base,
          id,
          kind: 'html',
          source: raw.source,
          // `refuse` supplies the same empty-content shape resolveContent does -- empty
          // html, the sha OF that empty content, the reason on `error` -- which this
          // branch used to spell out by hand because it happens before resolveContent
          // runs. It is what an already-stored board carrying this failure holds.
          ...refuse(
            'html source refuses lines/section: slicing markup yields unclosed tags and orphaned styles, not a valid fragment -- reference the whole file',
            ids,
            { html: '', sha: sha256('') },
          ),
        };
      }
      if (raw.source) {
        // Routed through the exact same resolveContent -> resolveRef path every other
        // referenced kind uses: same confinement, same sha snapshot, same never-throws
        // error shape. The whole-file cap is `refCapFor('html')`, the post limit, not
        // the 512 KiB every other kind keeps (ADR 121). `html` (not
        // `text`) is the field every consumer of an html block already reads
        // (render.mjs's renderHtmlBlock, src/anchor.mjs's htmlBodyRootFrom) -- renamed
        // here so a referenced file reaches the stage through the identical field a
        // by-value mock always used.
        const { text, sha, error } = resolveContent(raw, cwd, ids);
        const overspent = error ? null : spendHtmlAllowance(text, id, ids);
        if (overspent) return { ...base, id, kind: 'html', source: raw.source, ...overspent };
        return {
          ...base,
          id,
          kind: 'html',
          source: raw.source,
          html: text,
          sha,
          ...(error ? { error } : {}),
        };
      }
      // `source: null` and a sha even by value, exactly as markdown/mermaid/code do
      // through resolveContent: PROTOCOL.md's block table states one shape per kind,
      // not one per way the content arrived, and a consumer that reads `sha` off a
      // block should not have to know which branch minted it. This branch cannot just
      // call resolveContent, because that reads `raw.text` and an html block's
      // by-value field is `raw.html`.
      const html = byValueText(raw.html ?? '', 'html', refCapFor('html'));
      const overspent = spendHtmlAllowance(html, id, ids);
      if (overspent) return { ...base, id, kind: 'html', source: null, ...overspent };
      return { ...base, id, kind: 'html', source: null, html, sha: sha256(html) };
    }
    case 'compare': {
      const id = resolveBlockId(raw, 'compare', counters, ids, topLevel);
      return {
        ...base,
        id,
        kind: 'compare',
        left: normalizeCompareSide(raw.left, round, counters, cwd, ids, { kind: 'compare', compareId: id, side: 'left' }),
        right: normalizeCompareSide(raw.right, round, counters, cwd, ids, { kind: 'compare', compareId: id, side: 'right' }),
      };
    }
    case 'strip': {
      if (!topLevel) throw new Error('a strip block goes at the top level of a round, not inside another block');
      const id = resolveBlockId(raw, 'strip', counters, ids, topLevel);
      const where = `strip block ${id}`;
      if (raw.title === undefined || raw.title === null) throw new Error(`${where}: needs a \`title\``);
      if (!Array.isArray(raw.shots) || raw.shots.length === 0) {
        throw new Error(`${where}: \`shots\` must be a non-empty array of { title, summary?, thumb?, after, before? }, not ${typeName(raw.shots)}`);
      }
      if (raw.shots.length > MAX_STRIP_SHOTS) {
        throw new Error(`${where}: ${raw.shots.length} shots, over the ${MAX_STRIP_SHOTS}-shot cap`);
      }
      return {
        ...base,
        id,
        kind: 'strip',
        shots: raw.shots.map((shot, index) => normalizeStripShot(shot, index + 1, id, round, counters, cwd, ids)),
      };
    }
    case 'question': {
      const id = resolveBlockId(raw, 'question', counters, ids, topLevel);
      const questionPlace = ids.questions += 1;
      // An unrecognised widget is a rejection, not a silent fallback to 'single': a
      // widget name one word off the spec ('freetext' for 'text') renders a question
      // with no cards and no textarea, which Send then reports back as `unanswered` --
      // the agent tells someone "the reviewer left it blank" about a question they were
      // never given a control for. Same reasoning for a choice widget with zero options.
      // A 400 naming the widget is recoverable; a silently unanswerable question is not.
      if (raw.widget != null && !WIDGETS.includes(raw.widget)) {
        throw new Error(`unknown widget: ${JSON.stringify(raw.widget)} (expected one of ${WIDGETS.join(', ')})`);
      }
      const widget = raw.widget ?? 'single';
      // A card button stands for option 0, so only a one-pick question can carry one.
      if (raw.action != null) {
        if (!QUESTION_ACTIONS.includes(raw.action)) {
          throw new Error(`unknown question action: ${JSON.stringify(raw.action)} (expected one of ${QUESTION_ACTIONS.join(', ')})`);
        }
        if (widget !== 'single') throw new Error(`question action '${raw.action}' needs widget 'single', not '${widget}'`);
      }
      const context = Array.isArray(raw.context)
        ? raw.context.map((c, index) => normalizeBlock(c, round, counters, cwd, ids, {
          topLevel: false,
          position: { kind: 'question', questionId: id, slot: 'context', index: index + 1 },
        }))
        : [];
      if (widget !== 'text' && Array.isArray(raw.options)) refuseBlankOptionLabel(raw.options, questionPlace);
      // choose-between-rendered-variants is the one widget whose
      // options are not a { preview } string: each option's `block` is a real
      // content block, normalized the SAME way normalizeCompareSide (below)
      // normalizes a compare side's own `block` -- same normalizeBlock/
      // resolveBlockId path, same shared `ids` ledger threaded through, so an
      // option's block mints a real, unique id and competes for ids with
      // every other block in the same post (findBlock/questionBlocks/
      // countersFromBoard/idLedgerFromBoard all walk `options[].block` below,
      // the same way they already walk a compare side's `block`). Null-
      // tolerant like a compare side, not required -- renderVariantOption
      // (src/render.mjs) shows the same "no content" fallback a compare side
      // with no block does. Every other widget keeps the old string-preview
      // shape unchanged.
      // `label`/`description`/`preview`/`prompt` go through byValueText for the same
      // reason `text` and `html` do: they were bounded only by the 25MB body
      // limit, and `preview` additionally feeds a URL sniff in src/render.mjs whose
      // cost is quadratic in its length -- a 400KB preview measured ~46s per render,
      // paid again on every read because the board persists first.
      const options = Array.isArray(raw.options)
        ? raw.options.map((o, index) => widget === 'choose-between-rendered-variants'
          ? {
            label: byValueText(o.label, 'option label'),
            description: byValueText(o.description ?? '', 'option description'),
            block: o.block ? normalizeBlock(o.block, round, counters, cwd, ids, {
              topLevel: false,
              position: { kind: 'question', questionId: id, slot: 'option', index: index + 1 },
            }) : null,
          }
          : { label: byValueText(o?.label ?? '', 'option label'), description: byValueText(o?.description ?? '', 'option description'), preview: o?.preview == null ? null : byValueText(o.preview, 'option preview') })
        : [];
      if (widget !== 'text' && options.length === 0) {
        throw new Error(`question widget '${widget}' requires at least one option`);
      }
      const today = raw.today === undefined || raw.today === null ? null : htmlBlockOf(raw.today, `question ${id}: \`today\``, round, counters, cwd, ids, { kind: 'question', questionId: id, slot: 'today' });
      // ADR.md entry 111: the one or two sentences a caller writes ahead of the
      // options had no home but `context`, which lays out BESIDE the options
      // rather than ahead of them. `explainer` is that home -- markdown by
      // value, bounded through byValueText exactly like `prompt`, and rendered
      // to HTML here (src/render.mjs cannot reach src/markdown.mjs without
      // closing a second import cycle) the same way a by-value markdown block
      // is. Source AND html are both stored, mirroring a markdown block's own
      // text/html pair, so the packet and the archive keep what the caller
      // actually wrote. Both fields are absent, not empty, on a question with no
      // explainer: an optional field that always exists would rewrite every
      // stored board's JSON for nothing.
      const explainer = byValueText(raw.explainer ?? '', 'explainer');
      // The explainer is markdown through the same renderer, so a ```mermaid fence in it
      // draws a diagram on the page like any other -- and is parsed at the door like any
      // other (ADR.md entry 117), off this render's own fence list. It is by value only,
      // so there is no referenced file to name and no resolve error to skip.
      const explainerHtml = explainer ? cardMarkdownHtml(explainer, 'explainer', `question ${id}${diagramPositionSuffix(position)}`, ids) : '';
      return {
        ...base,
        id,
        kind: 'question',
        prompt: byValueText(raw.prompt ?? '', 'prompt'),
        ...(explainer ? { explainer, explainerHtml } : {}),
        context,
        widget,
        options,
        ...(today ? { today } : {}),
        ...(raw.action != null ? { action: raw.action } : {}),
      };
    }
    default:
      throw new Error(`unknown block kind: ${raw.kind}`);
  }
}

// The card fields every block kind shares, the shared card look's optional parts:
// a title line, a status chip at the card's right edge, a short summary under the
// title and a folded details body. Lengths are characters (code points) after trim.
const MAX_CARD_TITLE_CHARS = 200;
const MAX_STATUS_LABEL_CHARS = 40;
const MAX_CARD_SUMMARY_CHARS = 600;
const MAX_DETAILS_LABEL_CHARS = 60;
// A question's prompt is its title line, its answer state its chip and its explainer the
// prose under the prompt, so those three fields would give one card two of each.
const QUESTION_REFUSED_CARD_FIELDS = ['title', 'status', 'summary'];

/** Validate and store the card fields one raw block carries, or throw the 400 naming the
 * field. Returns only the fields the caller sent: each is absent, never empty, when not
 * sent (a null counts as not sent), so a board posted without them stores exactly what it
 * stored before they existed. `summary` and `details` are markdown by value, kept as sent
 * beside their rendered `summaryHtml`/`detailsHtml`, the same source/markup pair a
 * question's `explainer` keeps, and a ```mermaid fence in either is judged at the door like
 * any other. */
function normalizeCardFields(raw, id, position, ids) {
  const where = `${raw.kind} block ${id}${diagramPositionSuffix(position)}`;
  const sent = name => raw[name] !== undefined && raw[name] !== null;
  if (raw.kind === 'question') {
    const refused = QUESTION_REFUSED_CARD_FIELDS.filter(sent);
    if (refused.length) {
      throw new Error(`${where}: a question takes no ${refused.map(f => `\`${f}\``).join(', ')}; its prompt is its title, its answer state its chip and its explainer its summary`);
    }
  }
  const fields = {};
  if (sent('title')) fields.title = cardPlainText(raw.title, 'title', MAX_CARD_TITLE_CHARS, where);
  if (sent('status')) fields.status = cardStatus(raw.status, where);
  if (sent('summary')) {
    const summary = cardPlainText(raw.summary, 'summary', MAX_CARD_SUMMARY_CHARS, where);
    fields.summary = summary;
    fields.summaryHtml = cardMarkdownHtml(summary, 'summary', where, ids);
  }
  if (sent('details')) {
    if (typeof raw.details !== 'string') throw new Error(`${where}: \`details\` must be a string of markdown, not ${typeName(raw.details)}`);
    const details = byValueText(raw.details, 'details');
    if (!details.trim()) throw new Error(`${where}: \`details\` is empty; leave it out instead`);
    fields.details = details;
    fields.detailsHtml = cardMarkdownHtml(details, 'details', where, ids);
  }
  if (sent('detailsLabel')) {
    if (!fields.details) throw new Error(`${where}: \`detailsLabel\` names the details fold, so it needs \`details\` beside it`);
    fields.detailsLabel = cardPlainText(raw.detailsLabel, 'detailsLabel', MAX_DETAILS_LABEL_CHARS, where);
  }
  return fields;
}

function typeName(value) {
  return Array.isArray(value) ? 'an array' : value === null ? 'null' : `a ${typeof value}`;
}

/** One card string, trimmed and bounded: a 400 naming `field` for a non-string, an empty
 * one or one past `max` characters. */
function cardPlainText(value, field, max, where) {
  if (typeof value !== 'string') throw new Error(`${where}: \`${field}\` must be a string, not ${typeName(value)}`);
  const text = value.trim();
  const chars = [...text].length;
  if (chars === 0) throw new Error(`${where}: \`${field}\` is empty; leave it out instead`);
  if (chars > max) throw new Error(`${where}: \`${field}\` is ${chars} characters, over its ${max}-character cap`);
  return text;
}

function cardStatus(value, where) {
  if (!value || typeof value !== 'object' || Array.isArray(value)) {
    throw new Error(`${where}: \`status\` must be an object { label, tone }, not ${typeName(value)}`);
  }
  const label = cardPlainText(value.label, 'status.label', MAX_STATUS_LABEL_CHARS, where);
  if (!STATUS_TONES.includes(value.tone)) {
    throw new Error(`${where}: \`status.tone\` must be one of ${STATUS_TONES.map(t => `'${t}'`).join(', ')}, not ${JSON.stringify(value.tone) ?? 'undefined'}`);
  }
  return { label, tone: value.tone };
}

function cardMarkdownHtml(text, field, where, ids) {
  const { html, mermaidFences } = mdToHtmlAndAnchors(text, { highlight: highlightFenceHtml });
  for (const fence of mermaidFences) {
    recordDiagramRefusal(fence.text, null, `mermaid fence ${fence.ordinal} in ${field} of ${where}`, true, ids);
  }
  return html;
}

function refuseBlankOptionLabel(options, questionPlace) {
  const blankIndex = options.findIndex(o => typeof o?.label !== 'string' || !o.label.trim());
  if (blankIndex === -1) return;
  throw new Error(`option ${blankIndex + 1} of question ${questionPlace} has no label; every option is an object whose \`label\` is text that is not blank`);
}

const MAX_STRIP_SHOTS = 60;

/** The html block a field takes that holds no other kind: a strip's screens, a question's
 * `today`. Its `kind` may be left out. `field` names it in a refusal. */
function htmlBlockOf(raw, field, round, counters, cwd, ids, position) {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw) || (raw.kind !== undefined && raw.kind !== 'html')) {
    throw new Error(`${field} must be an html block { kind: 'html', source | html }, not ${raw && typeof raw === 'object' && !Array.isArray(raw) ? `a ${JSON.stringify(raw.kind)} block` : typeName(raw)}`);
  }
  return normalizeBlock({ ...raw, kind: 'html' }, round, counters, cwd, ids, { topLevel: false, position });
}

function normalizeStripShot(shot, n, stripId, round, counters, cwd, ids) {
  const where = `shot ${n} of strip block ${stripId}`;
  if (!shot || typeof shot !== 'object' || Array.isArray(shot)) {
    throw new Error(`${where}: must be an object { title, summary?, thumb?, after, before? }, not ${typeName(shot)}`);
  }
  const out = { title: cardPlainText(shot.title, 'title', MAX_CARD_TITLE_CHARS, where) };
  if (shot.summary !== undefined && shot.summary !== null) {
    out.summary = cardPlainText(shot.summary, 'summary', MAX_CARD_SUMMARY_CHARS, where);
    out.summaryHtml = cardMarkdownHtml(out.summary, 'summary', where, ids);
  }
  if (shot.thumb !== undefined && shot.thumb !== null) {
    const thumb = decodeThumb(shot.thumb);
    if (thumb.fault) throw new Error(`${where}: \`thumb\` ${thumb.fault}`);
    ids.images.set(thumb.name, thumb.bytes);
    out.thumb = thumb.name;
  }
  if (shot.after === undefined || shot.after === null) throw new Error(`${where}: needs \`after\`, an html block`);
  const side = (raw, name) => {
    return htmlBlockOf(raw, `${where}: \`${name}\``, round, counters, cwd, ids, { kind: 'strip', stripId, shot: n, side: name });
  };
  out.after = side(shot.after, 'after');
  out.before = shot.before === undefined || shot.before === null ? null : side(shot.before, 'before');
  return out;
}

function stripShotBlocks(strip) {
  return (strip.shots || []).flatMap(s => [s.after, s.before]).filter(Boolean);
}

function normalizeCompareSide(side, round, counters, cwd, ids, position) {
  if (!side) return { label: '', block: null };
  return {
    // `byValueText` like every sibling label on the board (an option's label and
    // description, twelve lines up): this one was the single by-value string on a posted
    // block that reached the store unbounded and uncoerced, so the only ceiling on a
    // compare side's label was `readJsonBody`'s 25 MB -- persisted, re-rendered on every
    // read, and handed to a client that renders it as a heading.
    label: byValueText(side.label ?? '', 'compare side label'),
    block: side.block ? normalizeBlock(side.block, round, counters, cwd, ids, { topLevel: false, position }) : null,
  };
}

/** Count existing kind-letter ids already present on the board so a follow-up round
 * mints ids that continue the sequence rather than restarting it. */
function countersFromBoard(board) {
  const counters = {};
  const visit = blk => {
    const letter = KIND_LETTER[blk.kind];
    if (letter) {
      const m = /^[a-z]+(\d+)$/.exec(blk.id);
      const n = m ? parseInt(m[1], 10) : 0;
      counters[letter] = Math.max(counters[letter] || 0, n);
    }
    if (blk.kind === 'question') {
      (blk.context || []).forEach(visit);
      // choose-between-rendered-variants: an option's nested block
      // mints an id too, and has to keep the same kind-letter counter ahead of
      // it as a context block or a compare side's block already does -- see
      // this widget's own comment in normalizeBlock above.
      (blk.options || []).forEach(o => { if (o.block) visit(o.block); });
      if (blk.today) visit(blk.today);
    }
    if (blk.kind === 'compare') {
      if (blk.left?.block) visit(blk.left.block);
      if (blk.right?.block) visit(blk.right.block);
    }
    if (blk.kind === 'strip') stripShotBlocks(blk).forEach(visit);
  };
  for (const b of board.blocks) visit(b);
  return counters;
}

/** Build the id ledger for a pass over an existing board: every id anywhere on the
 * board (top-level, nested in a question's context, nested in a compare side) mapped
 * to the round it belongs to, plus the set a caller-supplied id may legitimately
 * replace. That set is deliberately only the TOP-LEVEL blocks of `replaceRound`,
 * because replacement itself only ever happens at top level (`amendRound` splices
 * `board.blocks`) -- letting a nested id through would append a second block with an
 * existing id rather than replace anything. `replaceRound: null` (addRound) makes
 * every existing id untouchable. */
function idLedgerFromBoard(board, replaceRound = null) {
  const ledger = emptyIdLedger();
  ledger.openRound = replaceRound;
  const visit = blk => {
    if (!blk) return;
    ledger.taken.set(blk.id, blk.round);
    if (blk.kind === 'question') {
      (blk.context || []).forEach(visit);
      // choose-between-rendered-variants: without this, an option's
      // nested block id would be absent from `ledger.taken` and a subsequent
      // addRound/amendRound could mint a duplicate against it -- exactly the
      // silent-id-collision failure mode resolveBlockId's own comment warns
      // about, just reached through a path this function used to miss.
      (blk.options || []).forEach(o => visit(o.block));
      visit(blk.today);
    }
    if (blk.kind === 'compare') {
      visit(blk.left?.block);
      visit(blk.right?.block);
    }
    if (blk.kind === 'strip') stripShotBlocks(blk).forEach(visit);
  };
  for (const b of board.blocks) {
    visit(b);
    if (replaceRound != null && b.round === replaceRound) ledger.replaceable.add(b.id);
  }
  return ledger;
}

/** Bind a board's project directory, once.
 *
 * `cwd` is the root every content reference is confined to (src/resolve.mjs), so it is
 * the single value that decides what a board can read. It is bound HERE, at thread
 * creation, and nowhere else: `addRound`/`amendRound` refuse a `cwd` outright, so a
 * later post cannot silently retarget a board the reviewer already has open. When the
 * caller names an existing thread, `threadCwd` is that thread's already-bound directory
 * and the request may only agree with it, never move it.
 *
 * What this achieves, and the shape of the hole it leaves. It makes the read AUDITABLE
 * (the board records the canonical directory its content came from), STABLE (a live
 * board cannot be retargeted mid-thread — a reviewer approves a diff, a later round
 * quietly re-points the same board elsewhere), and BOUNDED (`/` and `$HOME` are refused,
 * so a bad value costs one project rather than the disk). It does NOT make the choice
 * unforgeable: any local process reaching the loopback port can still POST a NEW board
 * naming a `cwd` it picked and read that directory back off the served page. Closing
 * that needs the daemon to tell the session's own shim from any other local caller, a
 * credential "no tokens, no login" currently forbids — a spec question, deliberately not
 * answered here with an invented token. */
function bindBoardCwd(requested, threadCwd) {
  const resolved = resolveBoardCwd(requested);
  if (resolved.error) throw new Error(resolved.error);
  if (threadCwd == null) return resolved.path;
  if (resolved.path != null && resolved.path !== threadCwd) {
    throw new Error(`cannot retarget thread: its project directory is bound to ${threadCwd}, not ${resolved.path}`);
  }
  return threadCwd;
}

/** A round pushed into a LIVE board may not carry a `cwd` at all. The board's project
 * directory is bound once, at thread creation; a later round that could move it would
 * mean the reviewer's open tab silently starts reading somewhere else between rounds,
 * with the earlier rounds still on screen vouching for the board. Refused loudly (a
 * 400) rather than ignored quietly, so a caller that thinks it is setting `cwd` finds
 * out that it is not. Passing the SAME value the board already has is accepted -- that
 * is agreement, not a retarget. */
function assertCwdNotRetargeted(cwd, board) {
  if (cwd === undefined || cwd === null) return;
  const resolved = resolveBoardCwd(cwd);
  if (resolved.error) throw new Error(resolved.error);
  if (resolved.path !== board.cwd) {
    throw new Error(`cannot change the project directory of a live board: it is bound to ${board.cwd ?? '(none)'}`);
  }
}

/** The folder a round pushed into `board` reads its file references from. A board one
 * conversation posts to keeps the folder it was bound to (`assertCwdNotRetargeted`). A
 * mission's board is shared by every session the mission binds, each working in a folder
 * of its own (a `/direct` run in a worktree), so a round posted there by a session bound
 * to that mission (`ownFolder`) reads from the folder its post names, the board's when it
 * names none. */
export function roundFolder(board, cwd, ownFolder) {
  if (!ownFolder) {
    assertCwdNotRetargeted(cwd, board);
    return board.cwd ?? null;
  }
  if (cwd === undefined || cwd === null) return board.cwd ?? null;
  const resolved = resolveBoardCwd(cwd);
  if (resolved.error) throw new Error(resolved.error);
  return resolved.path ?? board.cwd ?? null;
}

/** The folder round `round` of `board` read its file references from: its own, on a
 * round that records one, else the board's. */
export function folderOfRound(board, round) {
  return (round && round.cwd) || board.cwd || null;
}

/** Whether session `ref` (`{ pid, procStart, id? }`, as a post names it) posted `round`.
 * A round records the session that posted it; a round from before rounds did is the
 * board's first poster's (`board.session`). Either side naming no session answers true,
 * so a board no session ever posted to, and a post naming none, keep the one-conversation
 * board they always had. */
export function roundOwnedBy(board, round, ref) {
  const owner = posterOf(board, round);
  if (!owner || !ref) return true;
  return sessionMatches(owner, ref);
}

/** Whether `round` of `board` records session `ref` as its poster: `roundOwnedBy`, with a
 * side naming no session answering false. */
export function roundPostedBy(board, round, ref) {
  return sessionMatches(posterOf(board, round), ref);
}

/** The session that posted `round` of `board`, null when none is recorded. */
const posterOf = (board, round) => (round && round.session) || (board && board.session) || null;

/** Whether a round being minted is *awaited* (CONTEXT.md), and the absolute instant
 * its wait dies if it is: `{ awaited, awaitDeadline }`. Two ways in, matching the
 * glossary exactly -- a round carrying a question always is (ADR.md entry 42's
 * question rounds always blocked, unchanged here), and a page board (one `html`
 * block, ADR.md entry 33) is only when the caller declared `wait: true` on this
 * call (ADR.md entry 45). Every other shape -- content-only, more than one block,
 * no question -- stays exactly what it is today: posted and never waited on,
 * `wait: true` or not, because CONTEXT.md's Awaited entry names only these two
 * routes in and this ticket does not invent a third.
 *
 * `wait: true` on a round that already asks something is IGNORED, not refused --
 * the `||` below is what implements that, and it is a decision, not a fallout.
 * Such a round is already awaited by construction, so the flag asks for the
 * state it is already in: there is nothing to refuse and nothing to add, and a
 * refusal would fail a call whose only sin is saying out loud what the round
 * already does. Pinned by test/check-page-board.mjs, on both call sites below,
 * deadline included.
 *
 * `blocks` here is THIS round's own normalized blocks only (never the whole
 * board's), which is what both callers below already have in hand and what makes
 * `isPageRound` and `questionBlocks({ blocks })` correct without a `round` filter. */
function mintAwait(blocks, round, wait, postedAt, awaitTimeoutMs, movingDeadline) {
  const awaited = questionBlocks({ blocks }).some(q => q.round === round)
    || (Boolean(wait) && isPageRound(blocks));
  return {
    awaited,
    awaitDeadline: awaited ? new Date(Date.parse(postedAt) + awaitTimeoutMs).toISOString() : null,
    // ADR 145: the poster follows the stored deadline, so the reviewer's activity may move
    // it. Stamped only on an awaited round and only when declared, so a round from a shim
    // that does not follow it keeps the shape and the fixed deadline it always had.
    ...(awaited && movingDeadline === true ? { movingDeadline: true } : {}),
  };
}

/** A session as a round records it: `{ pid, procStart, id }`, each null when unknown. */
const sessionStamp = s => ({ pid: s.pid ?? null, procStart: s.procStart ?? null, id: s.id ?? null });

/** What a round records of who posted it and from where (ADR 150): the posting session,
 * `{ pid, procStart, id }`, and the folder its file references read from. Stamped only on
 * a round a session posted; `folder` only when it is the board's own on round 1 or the
 * round's differs from the board's, so a one-conversation board keeps its stored shape
 * but for `session`. */
function roundStamp(session, folder, boardFolder) {
  if (!session) return {};
  return {
    session: sessionStamp(session),
    ...(folder && folder !== boardFolder ? { cwd: folder } : {}),
  };
}

/** Create a new board (round 1) from posted args: `{ title, blocks, cwd, thread, wait, movingDeadline, mission }`.
 * `threadCwd` (additive) is the project directory already bound to `thread`, when the
 * caller is starting a second board in a thread that exists; the request may agree with
 * it but never change it. `wait` is round 1's own declared-awaited flag (ADR.md entry
 * 45); see `mintAwait` above for the two ways a round becomes awaited.
 *
 * `takenThreads` is the set of thread ids the store already holds, when the caller is in
 * a position to know (src/server.mjs walks the store once on this path anyway, for
 * `threadCwd`). It only ever narrows what `mintThreadId` may draw -- see its own comment
 * for why a collision is a routing fault rather than a cosmetic one -- and is irrelevant
 * when the caller names the thread. */
export function createBoard({ title, blocks, cwd = null, thread = null, threadCwd = null, wait = false, awaitTimeoutMs = DEFAULT_WAIT_TIMEOUT_MS, movingDeadline = false, takenThreads = null, mission = null, session = null, images = new Map() }) {
  const now = new Date().toISOString();
  const boundCwd = bindBoardCwd(cwd, threadCwd);
  const counters = {};
  const ids = { ...emptyIdLedger(), images };
  const normalized = normalizePost(blocks, 1, counters, boundCwd, ids);
  const page = pageNamedBy(blocks);
  const awaitFields = mintAwait(normalized, 1, wait, now, awaitTimeoutMs, movingDeadline);
  return {
    id: mintBoardId(),
    thread: thread || mintThreadId(takenThreads),
    title: title || '',
    cwd: boundCwd,
    createdAt: now,
    updatedAt: now,
    state: 'open',
    // `title` is stored on the round as well as on the board: every later round
    // carries its own (see addRound), and round 1's would otherwise be the only one
    // the page label and the outline could not name.
    rounds: [{ n: 1, postedAt: now, status: 'open', sentAt: null, title: title || '', ...page, ...awaitFields, ...roundStamp(session, boundCwd) }],
    blocks: normalized,
    answers: {},
    comments: [],
    // The mission this board belongs to (src/missions.mjs), written only when the post
    // names one, so a board posted without one keeps the stored shape it always had.
    ...(mission ? { mission } : {}),
  };
}

/** Append a new round of blocks into an existing (live) board. Returns the new round
 * number. Mutates `board` in place; caller persists it.
 *
 * A caller-supplied id that already exists anywhere on the board is rejected here
 * exactly as `amendRound` rejects a cross-round one: a new round can only
 * ever ADD blocks, so an incoming id naming an existing block is either a mistake or
 * a Send racing an amend, and appending a second block under that id would silently
 * destroy the original round's answer (`board.answers` is keyed by id) and its
 * history-rail entry. Nothing on the board is mutated before the throw. */
export function addRound(board, { blocks, cwd, title, wait = false, awaitTimeoutMs = DEFAULT_WAIT_TIMEOUT_MS, movingDeadline = false, session = null, ownFolder = false, images = new Map() }) {
  const folder = roundFolder(board, cwd, ownFolder);
  const now = new Date().toISOString();
  const n = board.rounds.length + 1;
  const counters = countersFromBoard(board);
  const ids = idLedgerFromBoard(board, null);
  ids.openRound = n;
  ids.images = images;
  const normalized = normalizePost(blocks, n, counters, folder, ids);
  const page = pageNamedBy(blocks);
  const awaitFields = mintAwait(normalized, n, wait, now, awaitTimeoutMs, movingDeadline);
  // Per-round title, stored rather than dropped. `ask` requires a non-empty title on
  // every call and commands/grill.md tells the agent to make it the branch name, so a
  // thread that ran five rounds across five branches used to render five identical
  // "Round N" headings with the FIRST round's title as the only label on the page.
  // Falls back to the board title so a caller that omits it still gets a labelled
  // round rather than a bare number.
  board.rounds.push({ n, postedAt: now, status: 'open', sentAt: null, title: title || board.title || '', ...page, ...awaitFields, ...roundStamp(session, folder, board.cwd) });
  board.blocks.push(...normalized);
  board.state = 'open';
  board.updatedAt = now;
  return n;
}

/** Push blocks into the round that is CURRENTLY OPEN without minting a new round
 * number: a block whose incoming raw carries an id already on the board replaces
 * that block in place, everything else is appended to the same round. Returns the round number amended and the ids
 * of exactly the blocks this call added or replaced -- not the round's full
 * history -- so the caller (src/server.mjs) can push only that delta over SSE
 * rather than re-sending blocks the reviewer has already seen and may be mid-edit
 * on. Mutates `board` in place; caller persists it. Throws if no round is open
 * (use `addRound` instead once the open round has been sent). */
export function amendRound(board, { blocks, cwd, title, ownFolder = false, images = new Map() }) {
  // The LATEST open round, not the first one. A board can hold two open rounds
  // at once now: an artifact round is never sendable (ADR.md entry 35), so it
  // stays `open` for good, and the question round posted after it is open too.
  // `find` took the earliest, which is the artifact's -- so a later amend
  // normalised its blocks into the ARTIFACT's round, appending a question to the
  // page the reviewer is reading and never touching the round the caller meant.
  // "The round currently being assembled" has always meant the newest one; this
  // only stops the two readings diverging now that they can.
  const openRound = [...board.rounds].reverse().find(r => r.status === 'open');
  if (!openRound) throw new Error('no open round to amend');
  // An amend is the round's own session asking again, from the folder it posted from: the
  // round's folder never moves, whoever's board it is on.
  const folder = folderOfRound(board, openRound);
  if (roundFolder(board, cwd, ownFolder) !== folder && cwd != null) {
    throw new Error(`cannot change the project directory of an open round: it reads from ${folder ?? '(none)'}`);
  }
  const counters = countersFromBoard(board);
  // The id ledger decides, during normalisation and before anything is mutated,
  // which caller-supplied ids may be accepted: only the open round's top-level
  // blocks. An id naming a block minted in a DIFFERENT round -- almost always an
  // already-sent one -- is rejected there. Silently "replacing" it would move a
  // sent answer into the open round, re-enable its (now disabled) controls, and
  // leave that block's own round -- a page the reviewer can still flip back to --
  // rendering as if the question had never been asked. That is not an amend, it is corruption of a round that
  // already went out.
  const ids = idLedgerFromBoard(board, openRound.n);
  ids.images = images;
  const normalized = normalizePost(blocks, openRound.n, counters, folder, ids);
  const page = pageNamedBy(blocks);
  const blockIds = [];
  for (const nb of normalized) {
    const idx = board.blocks.findIndex(b => b.id === nb.id);
    blockIds.push(nb.id);
    if (idx !== -1) board.blocks[idx] = nb; else board.blocks.push(nb);
  }
  // Applied here, after normalisation: everything above can still throw (an id
  // belonging to an already-sent round), and this function's contract is that a
  // rejected amend leaves the board exactly as it was. An amend that names no title
  // leaves the existing one alone rather than blanking a label the reviewer is
  // already looking at, and one that names no page keeps the round's.
  if (title) openRound.title = title;
  Object.assign(openRound, page);
  board.updatedAt = new Date().toISOString();
  return { round: openRound.n, blockIds };
}

/** Close every round still open on `board`, because the conversation that was posting
 * to it declared a boundary and walked away (ADR 69). Returns the round numbers closed;
 * mutates `board` in place, caller persists it.
 *
 * `status: 'abandoned'` is a THIRD closed state, final for the conversation that left it
 * (a mission's hand-over may reopen the round, ADR 151), and inventing one is the point. Until
 * now exactly two things ended an awaited round, and neither is honest here:
 *
 *  - `applySubmit` above marks it `sent` with an `action` of `'submitted'`/`'discuss'`.
 *    That records that a human answered. Nobody did — the reviewer walked away and the
 *    agent cleared its context — so a fabricated submit with an empty answer array would
 *    put a lie in the durable board document and surface it as an answered round in the
 *    index, the badge and the archive for good.
 *  - `closeLapsedAwaitedRounds` (src/badge.mjs) clears `awaited` and deliberately leaves
 *    `status: 'open'` forever. That is a lapse, not a close: the round would go on
 *    advertising itself as open on a board nothing will ever post to again.
 *
 * So the round is closed and labelled as neither: not answered, not lapsed, abandoned.
 * Every reader that asks "is anybody still waiting on this round" already asks
 * `status === 'open'` (`roundIsAwaitedOpen` and `closeLapsedAwaitedRounds` in
 * src/badge.mjs, `amendRound` above, the `requestId` dedupe in src/server.mjs,
 * `openAwaitedRounds` in src/indexpage.mjs), so all of them drop an abandoned round with
 * no code of their own — including the stranded rule, which is the load-bearing one: a
 * round nobody is listening for is exactly what its Banner exists to announce, and
 * `waitingRounds` must stop finding this one.
 *
 * What that question is NOT is "may this round still be answered". ADR 114: a round
 * nobody sent still takes a Send, abandoned included, so `handleSubmit` (src/server.mjs)
 * and the browser's own send bar (`hasOpenRound` in src/render.mjs, `openRoundNumber` in
 * src/ui.mjs) ask `status !== 'sent'` instead. Abandoning ends the WAIT and the
 * conversation, not the answer: the late answer is stored here and collected by `read`
 * (ADR 115).
 *
 * `awaited: false` is set here rather than left for a clock, because the wait did not
 * lapse — it was abandoned, now. `awaitDeadline` is left exactly as minted, the same way
 * a lapse leaves it: it is the record of the wait this round was born with, and nothing
 * is served by rewriting history to claim the deadline fell earlier than it did.
 * `sentAt` stays null for the same reason; `abandonedAt` is the stamp beside it that says
 * when this actually happened, since `updatedAt` is board-wide and gets overwritten.
 *
 * No `action` is recorded. `action` is the reviewer's own choice and `buildPacket` reads
 * it straight into the packet's `status`, so writing one here would invent a packet
 * status no caller knows.
 *
 * Two narrowings (ADR 151). `keepReopened` spares a round a hand-over reopened
 * (`handOverRounds`): a `fresh` post closes what its session's last conversation asked, and
 * such a round is the mission's question, asked again of the session. `only` closes that one
 * round, when a hand-over reopened it, and stamps it `declined`: its session does not want it,
 * and no hand-over reopens it. A round never reopened is not closed by number. */
export function abandonOpenRounds(board, { session = null, except = null, only = null, keepReopened = false } = {}) {
  const now = new Date().toISOString();
  const closed = [];
  for (const r of (board && board.rounds) || []) {
    if (r.status !== 'open') continue;
    // A mission's board is shared (ADR 150): a session's boundary closes only the rounds it
    // posted, and never the round its own post just opened. A close naming no session there
    // (a shim from before it named one) closes only rounds no session posted.
    if (r.n === except || (only !== null && (r.n !== only || !r.reopenedAt))) continue;
    if (keepReopened && r.reopenedAt) continue;
    if (session ? !roundOwnedBy(board, r, session) : board.mission && posterOf(board, r)) continue;
    r.status = 'abandoned';
    r.abandonedAt = now;
    r.awaited = false;
    if (only !== null) r.declined = true;
    closed.push(r.n);
  }
  if (closed.length) board.updatedAt = now;
  return closed;
}

/** A hand-over (ADR 150, 151): the rounds session `giver` left unanswered on `board` become
 * session `taker`'s, the one now holding the mission, so its packets carry their answers.
 * Each keeps `handedFrom`, the giver's id. One that asks for an answer (it was minted with a
 * deadline, or a question in it) is reopened in place, whether the giver's boundary closed it, its wait lapsed
 * or it still waited: `open` and awaited again, its deadline `awaitTimeoutMs` from `now`,
 * `reopenedAt` stamped and `abandonedAt` dropped. Nothing else of the round moves. A sent
 * round, one its session closed by number (`declined`) and a closed one that asked nothing
 * stay as they are, and so does a round recorded under the taker's own id, the taker's
 * already though its process names the giver too. Returns `{ handed, reopened }`, the round
 * numbers of each; mutates `board`, caller persists it. */
export function handOverRounds(board, giver, taker, { now = Date.now(), awaitTimeoutMs = DEFAULT_WAIT_TIMEOUT_MS } = {}) {
  const handed = [];
  const reopened = [];
  const at = new Date(now).toISOString();
  const questions = board ? questionBlocks(board) : [];
  for (const r of (board && board.rounds) || []) {
    // Only rounds recorded as the giver's own (`round.session`): one no session posted is no
    // one's to hand, even once a later poster has given the board a session. A round from
    // before rounds recorded their poster stays where it is, as no takeover moved one then.
    if (r.status === 'sent' || r.declined || !sessionMatches(r.session, giver)) continue;
    // A giver back in its own process under a new id (a /clear) is named by that process:
    // the round it asked, or was handed, under the id it takes with is not handed to itself.
    if (taker.id != null && r.session.id === taker.id) continue;
    const asks = r.awaitDeadline != null || questions.some(q => q.round === r.n);
    if (r.status !== 'open' && !asks) continue;
    const from = (r.session && r.session.id) || giver.id || null;
    r.session = sessionStamp(taker);
    if (from) r.handedFrom = from;
    handed.push(r.n);
    if (!asks) continue;
    r.status = 'open';
    delete r.abandonedAt;
    r.awaited = true;
    r.awaitDeadline = new Date(now + awaitTimeoutMs).toISOString();
    r.reopenedAt = at;
    reopened.push(r.n);
  }
  if (handed.length) board.updatedAt = at;
  return { handed, reopened };
}

/** Every block of round `n`, top-level and nested alike, in stored order. The same tree
 * `findBlock` below walks (a question's `context`, a variant option's `block`, a compare
 * side's `block`), collected rather than searched. */
function roundBlocks(board, n) {
  const out = [];
  const visit = b => {
    if (!b) return;
    out.push(b);
    if (b.kind === 'question') {
      for (const c of b.context || []) visit(c);
      for (const o of b.options || []) visit(o.block);
      visit(b.today);
    }
    if (b.kind === 'compare') {
      visit(b.left?.block);
      visit(b.right?.block);
    }
    if (b.kind === 'strip') stripShotBlocks(b).forEach(visit);
  };
  for (const b of board.blocks) if (b.round === n) visit(b);
  return out;
}

/** Has any content this round holds BY REFERENCE stopped matching the file it was read
 * from? Re-resolves each referencing block against the board's own project directory and
 * compares the sha it snapshotted at post time.
 *
 * This is what makes the `requestId` dedupe (src/server.mjs) an identity over resolved
 * CONTENT rather than over the request body. `requestId` is a hash of the raw blocks
 * (bin/mcp.mjs), and a raw block names a file by PATH: the loop the manual actually
 * prescribes -- post an artifact, regenerate the file it references, re-issue the
 * identical `ask` -- sends a byte-identical body, so a body-keyed dedupe answered it as
 * a retry and the reviewer went on looking at v1 while the agent believed v2 had landed.
 * The bytes on disk are the one part of that request that did change, and this is what
 * sees it.
 *
 * By-value content needs no equivalent: it travels IN the body, so changing it changes
 * `requestId` and the dedupe never fires in the first place.
 *
 * Called only on a candidate retry, never on the ordinary post path -- it re-reads every
 * referenced file, which is the same read the post itself would do (and bounded by the
 * same cap, src/resolve.mjs's `refCapFor` of the block's kind: a stage file over 512 KiB
 * read under the smaller cap would read as drifted on every retry), so a retry pays one
 * extra pass and nothing else does.
 *
 * An html block whose `source` carries `lines`/`section` is skipped: `normalizeBlock`
 * refuses that shape outright and stores `sha256('')` for it, a value no file will ever
 * match, so re-resolving it would report drift on every single retry forever. */
export function roundContentDrifted(board, n) {
  for (const block of roundBlocks(board, n)) {
    const source = block.source;
    if (!source) continue;
    if (block.kind === 'html' && (source.lines || source.section)) continue;
    const result = resolveRef(source, { cwd: folderOfRound(board, board.rounds.find(r => r.n === n)), maxBytes: refCapFor(block.kind) });
    const sha = result.error ? sha256('') : result.sha;
    if (sha !== block.sha) return true;
  }
  return false;
}

/** Find a block by id anywhere in the tree: top-level, or nested arbitrarily deep
 * inside a question's `context` or a compare block's `left`/`right` sides — both
 * of which can themselves hold another question/compare/etc (normalizeBlock
 * recurses when minting, so a compare nested inside a question's context, or a
 * compare-inside-compare, is a structurally valid board; findBlock has to be able
 * to reach it too, or a comment anchored to an element inside one always reports
 * lost even though it's live). */
export function findBlock(board, blockId) {
  const search = b => {
    if (!b) return null;
    if (b.id === blockId) return b;
    if (b.kind === 'question') {
      for (const c of b.context || []) {
        const hit = search(c);
        if (hit) return hit;
      }
      // choose-between-rendered-variants: an option's nested block
      // is exactly as findable as a context block above -- a comment can
      // anchor to it (renderVariantOption, src/render.mjs, renders it through
      // the same renderBlock dispatch a context block or a compare side's
      // block already gets), so it has to resolve here too.
      for (const o of b.options || []) {
        const hit = search(o.block);
        if (hit) return hit;
      }
      const today = search(b.today);
      if (today) return today;
    }
    if (b.kind === 'compare') {
      const hit = search(b.left?.block) || search(b.right?.block);
      if (hit) return hit;
    }
    if (b.kind === 'strip') {
      for (const side of stripShotBlocks(b)) {
        const hit = search(side);
        if (hit) return hit;
      }
    }
    return null;
  };
  for (const b of board.blocks) {
    const hit = search(b);
    if (hit) return hit;
  }
  return null;
}

// Every shape a stored `anchor` is allowed to take (PROTOCOL.md "Answers,
// comments, anchors"). Anything else degrades to a whole-block comment rather
// than being stored verbatim -- see sanitizeAnchor below.
// ADR.md entry 28 deleted the `md` kind (a markdown heading or top-level list
// item) along with the affordance that minted it: only `html` and `mermaid` are
// commentable now, and neither ever produced one. A stored `md` anchor arriving
// from an older client degrades to a whole-block comment, the same as any other
// unrecognised kind.
const ANCHOR_KINDS = new Set(['block', 'dom', 'mermaid']);

/** Ceiling on every stored anchor string. `extractHint` caps a hint at 80 and
 * `composeHint` adds a short frame around it; a node id or a step chain is tens of
 * bytes. 1024 cannot truncate anything the client legitimately mints, and bounds the
 * quadratic scan in mermaidRefResolves. */
const MAX_ANCHOR_FIELD = 1024;

/** Reduce an untrusted, client-supplied `anchor` to one of the shapes
 * src/anchor.mjs actually knows how to resolve, dropping anything else rather
 * than persisting it verbatim. `applySubmit` used to store `anchor`
 * exactly as posted, with no kind/shape check at all -- a forged
 * `{kind:'dom', ref:'1', hint:'...'}` was indistinguishable from a real one,
 * and a non-string `ref`/`hint` would have made every later `String(...)`
 * coercion downstream paper over garbage instead of the submit being rejected
 * at the door. An unrecognised `kind`, or a `dom`/`mermaid` anchor
 * missing the one field every resolver requires (`ref`), degrades to a plain
 * `{ kind: 'block' }` -- always resolvable, same fallback `applySubmit`
 * already used for a wholly absent anchor. */
function sanitizeAnchor(anchor) {
  if (!anchor || typeof anchor !== 'object') return { kind: 'block' };
  const kind = ANCHOR_KINDS.has(anchor.kind) ? anchor.kind : 'block';
  if (kind === 'block') return { kind: 'block' };
  if (typeof anchor.ref !== 'string' || !anchor.ref) return { kind: 'block' };
  // Length is part of the shape. Nothing bounded these, and
  // `mermaidRefResolves` costs (len(text) - len(ref)) * len(ref): one stored comment
  // carrying a 256KiB `ref` against a 512KiB mermaid block measured ~23s per
  // renderBoardPage, per SSE resolve and per buildPacket -- for the life of the
  // board, since comments are append-only and there is no in-product way to remove
  // one. A real node id, step chain or hint is tens of bytes.
  if (anchor.ref.length > MAX_ANCHOR_FIELD) return { kind: 'block' };
  const out = { kind, ref: anchor.ref };
  if (typeof anchor.hint === 'string') out.hint = anchor.hint.slice(0, MAX_ANCHOR_FIELD);
  // Dropped rather than truncated: a shortened step chain is still a WELL-FORMED
  // chain, so it would resolve confidently against the wrong element. Absent is
  // honest -- resolveMermaidAnchorAtRoot just falls through to the id scan.
  if (kind === 'mermaid' && typeof anchor.domRef === 'string' && anchor.domRef.length <= MAX_ANCHOR_FIELD) out.domRef = anchor.domRef;
  // A video comment's second: kept on a `dom` anchor only as videoSecond accepts it
  // (a whole number 0..86400, floored), dropped otherwise and never coerced from a
  // string. The hint already reads "<identity> at m:ss"; this is the number beside it.
  const second = kind === 'dom' ? videoSecond(anchor.time) : null;
  if (second !== null) out.time = second;
  return out;
}

/** What is kept beside a comment on a part of the mock `block` that its script draws, as the page
 * said it, `{ sha, name }`: the mock it was written on, which has to be the one stored now, and
 * the part's name as the reader saw it. Null for anything else, and for a mock with no script:
 * there a part its html does not hold is a forged one, or of a mock since changed. */
function sanitizeDrawn(drawn, block, blockCache) {
  if (block.kind !== 'html' || !drawn || typeof drawn !== 'object') return null;
  if (typeof drawn.sha !== 'string' || drawn.sha !== block.sha || typeof drawn.name !== 'string') return null;
  const name = drawn.name.replace(/\s+/g, ' ').trim().slice(0, MAX_ANCHOR_FIELD);
  return name && stageRunsScript(blockCache, block) ? { sha: drawn.sha, name } : null;
}

/** The closed set of answer statuses, and the only way one enters the store.
 *
 * `status` carries the whole decision on its own: PROTOCOL.md pins that a caller reads
 * it and never infers from `choice`, because a `deferred` answer may well have a choice
 * the reviewer picked and then declined to commit to. A field that load-bearing cannot
 * also be a free-text passthrough — an unrecognised value used to round-trip verbatim
 * into the packet, so `{status: 'answered', choice: null}` from a stale tab or a script
 * reported a decision the reviewer never made. Anything outside
 * the set falls back to the same inference used when `status` is absent entirely, which
 * is the conservative reading rather than a silent accept. */
const ANSWER_STATUSES = new Set(['answered', 'unanswered', 'deferred']);

function normalizeStatus(a) {
  if (typeof a.status === 'string' && ANSWER_STATUSES.has(a.status)) return a.status;
  return a.choice != null ? 'answered' : 'unanswered';
}

/** Per-submit ceilings on the two arrays a submit can repeat without limit.
 *
 * `byValueText` bounds one string; neither of these loops bounded how MANY strings, so
 * the only ceiling on a submit was `readJsonBody`'s 25 MB body -- and a comment is
 * append-only with no in-product removal, so one such request left a permanently
 * degraded board document behind (measured by the audit: a 19.6 MB body persisted a
 * 156 MB board, after which every read of it -- the index, `GET /api/waiting`, each
 * `/wait` poll -- re-parsed those 156 MB synchronously on the daemon's one thread).
 *
 * The numbers are "far past anything a human does on one page, nowhere near a
 * denial-of-service": a reviewer leaving 500 pins on one artifact is not a reviewer,
 * and a widget whose ranking runs past 200 options is not a question. Refused loudly
 * (a 400 naming the array and the cap), never truncated, for exactly the reason
 * `byValueText` states: silently keeping half of what the reviewer wrote is a
 * paraphrase of their answer. */
export const MAX_SUBMIT_COMMENTS = 500;
export const MAX_ANSWER_CHOICES = 200;

/** Apply a submit request to the board in place: merge answers (synthesising an
 * explicit `unanswered` entry for every question block never answered), append
 * comments, mark the round sent, and set board.state. Returns nothing; caller
 * persists `board`.
 *
 * An answer is only merged if its id names a question block OF THE ROUND BEING
 * SUBMITTED. The submit body is untrusted: a forged POST could otherwise
 * write `board.answers['ghost9']`, and `buildPacket` hands the agent whatever
 * `board.answers` holds. Answers for a question the reviewer was never shown, for a
 * markdown block, or for an already-sent round's question (which would rewrite a
 * settled answer from a later round's Send) are all dropped silently rather than
 * stored -- there is nothing for the reviewer to fix, and a request that carries one
 * is not a request the human made. */
export function applySubmit(board, { action, answers, comments, relayed }, round) {
  const now = new Date().toISOString();

  // Both length gates run BEFORE anything is merged, so an over-cap submit changes
  // nothing at all: this function mutates `board` in place and the caller persists
  // whatever comes back, so a throw halfway through would leave a partly-applied
  // answer set on the board it was refusing.
  if (Array.isArray(comments) && comments.length > MAX_SUBMIT_COMMENTS) {
    throw new Error(`submit carries ${comments.length} comments, over the ${MAX_SUBMIT_COMMENTS}-comment cap for one send`);
  }
  for (const a of answers || []) {
    if (a && Array.isArray(a.choice) && a.choice.length > MAX_ANSWER_CHOICES) {
      throw new Error(`answer ${a.id} carries ${a.choice.length} choices, over the ${MAX_ANSWER_CHOICES}-choice cap`);
    }
  }

  const allQuestions = questionBlocks(board);
  const answerable = new Set(allQuestions.filter(b => b.round === round).map(b => b.id));

  for (const a of answers || []) {
    if (!a || !a.id) continue;
    if (!answerable.has(a.id)) continue;
    // Coerce at the trust boundary, not at each read site. `note` and `choice` came
    // straight off the wire untyped, and one submit carrying `note: 12345` wedged
    // src/store.mjs's searchBoards -- which calls .toLowerCase() on it -- for the WHOLE
    // store, permanently: every archive search 500s, the healthy boards' hits included,
    // and the only repair in the product is a prune old enough to reach the poisoned
    // board -- which takes every board of that age with it (src/store.mjs pruneStore).
    board.answers[a.id] = {
      id: a.id,
      status: normalizeStatus(a),
      choice: Array.isArray(a.choice)
        ? a.choice.map(c => byValueText(c ?? '', 'answer choice'))
        : (a.choice == null ? null : byValueText(a.choice, 'answer choice')),
      note: byValueText(a.note ?? '', 'answer note'),
      // Names only (src/images.mjs): the daemon has already turned the wire's data URLs
      // into the names it stores the bytes under.
      ...storedImages(a.images),
    };
  }

  // unanswered is explicit, never a default silently dropped: every question block
  // on the board gets an answer entry IN THE STORED JSON, even if the reviewer never
  // touched it -- nested questions included. The archive is what criteria 4 and 14
  // rest on, and it has to be able to distinguish "the reviewer left this blank"
  // from "this round was never submitted"; buildPacket's own fallback cannot, since
  // it invents the same shape for a board that was never sent at all.
  // Scoped to the round being submitted, like `answerable` above. Board-wide, this
  // loop backfilled `unanswered` entries for questions belonging to a round that is
  // still OPEN -- reachable now that two rounds can be open at once (ADR.md entry 45)
  // and a submit may name either. Harmless at every reader traced (the later real
  // submit overwrites cleanly, and `rounds[n].status` keeps the distinction this
  // loop's own comment is about), but "the reviewer left this blank" is a statement
  // about a round that has been sent, and writing it for a round nobody has answered
  // yet is a claim the board has no business making.
  for (const b of allQuestions) {
    if (answerable.has(b.id) && !board.answers[b.id]) {
      board.answers[b.id] = { id: b.id, status: 'unanswered', choice: null, note: '' };
    }
  }

  const blockCache = new Map();
  for (const c of comments || []) {
    // A comment may be an image with no words; one with neither is nothing.
    const images = storedImages(c && c.images);
    if (!c || (!c.text && !images.images)) continue;
    // A comment naming no real block is never a request the reviewer made
    // -- same reasoning as the answer-merge guard above, and the
    // same lookup resolveComment will need at packet-assembly time anyway.
    const targetBlock = c.blockId ? findBlock(board, c.blockId) : null;
    if (!targetBlock) continue;
    const comment = {
      n: board.comments.length + 1,
      blockId: c.blockId,
      anchor: sanitizeAnchor(c.anchor),
      // Coerced and bounded at the trust boundary exactly like `choice` and `note`
      // twelve lines up, whose own comment names this: comment text was the one
      // reviewer-authored string stored RAW. Unbounded it is what actually persists a
      // 156 MB board (see MAX_SUBMIT_COMMENTS above); uncoerced, an object or a number
      // reaches the agent as a `text` that is not a string, against PROTOCOL.md's
      // packet contract, and every downstream `String(...)` papers over it instead of
      // the submit being refused at the door.
      text: byValueText(c.text || '', 'comment text'),
      ...images,
      createdAt: now,
      round,
      // The block's OWN kind at the moment this anchor was minted:
      // resolveComment's `dom` branch picks resolveDomAnchor vs.
      // resolveDomAnchorInSection by the block's CURRENT kind, which is only
      // safe as long as the kind hasn't drifted since mint time. `amendRound`
      // can replace a block in place at the same id with a different kind, at
      // which point a stale iframe-relative `dom` ref would otherwise get
      // resolved against the new, differently-shaped section and could
      // coincidentally match. Recorded once, here, rather than re-derived,
      // since mint time is the only moment "what kind was this anchor minted
      // against" is actually known.
      mintBlockKind: targetBlock.kind,
    };
    if (comment.anchor.kind === 'dom' && c.drawn) {
      // Kept only where the stored mock does not name the part as the reader saw it.
      const { lost, part } = resolveComment(board, comment, blockCache);
      const drawn = lost === undefined && (part || comment.anchor.hint) === c.drawn.name ? null : sanitizeDrawn(c.drawn, targetBlock, blockCache);
      if (drawn) comment.drawn = drawn;
    }
    board.comments.push(comment);
  }

  const r = board.rounds.find(r => r.n === round);
  if (r) {
    r.status = 'sent';
    r.sentAt = now;
    // Recorded on the round, not just board-wide. `board.state` is reset to
    // 'open' by addRound, so a concurrent `ask` landing inside the waiter's 120ms
    // poll erased 'discuss' before buildPacket read it -- the blocked call then
    // reported "Board submitted." and the agent never got the stop instruction.
    // The round's own outcome cannot be overwritten by a later round.
    r.action = action === 'discuss' ? 'discuss' : 'submitted';
    // A round answered by the Master Chief on the PM's typed words, not by a Send on this
    // board (`POST /api/board/:id/relay`): the words as relayed, and when, so every packet
    // and read of the round says who answered it.
    if (relayed) r.relayed = { words: relayed.words, at: now };
  }
  board.state = action === 'discuss' ? 'discuss' : 'submitted';
  board.updatedAt = now;
}

// resolveComment's page-scoped `dom` branch (below) needs to re-render the exact
// block the anchor names, purely to walk its structure — never to show its own
// comment thread, which would make resolution depend on how many comments the
// block already has. An empty, shared map is enough: renderBlock's own content
// (everything resolveDomAnchorInSection walks) never depends on commentsByBlock,
// only its trailing comment-area markup does — see src/render.mjs's per-block
// renderers, where the comment area is always the LAST children of the section,
// after its own fixed-shape kicker/content/pin-layer, so a differing comment count
// there can never shift the index of anything resolveDomAnchorInSection resolves
// against. Module-level so every resolveComment call reuses the same empty Map
// rather than allocating one per comment.
const NO_COMMENTS = new Map();

/** The human-readable label a lost anchor reports: the stored hint when the anchor
 * carries one (a `dom` anchor's `hint`, e.g. "Send button in After stage"), else the ref (a `mermaid` anchor's ref is already a
 * human-legible node id), else `fallback`. Never undefined, so a malformed or
 * hand-edited anchor still names *something*. */
function lostLabel(anchor, fallback) {
  return anchor?.hint || anchor?.ref || fallback;
}

// resolveComment's `dom` (non-html) and `mermaid` branches
// both re-render the anchored block (renderBlock) and re-parse the result
// (parseHtmlTree, inside resolveDomAnchorInSection/resolveMermaidAnchor) to walk
// its structure. Every OTHER call site resolves every comment on the board in one
// pass -- renderBoardPage, resolveBoardComments (src/server.mjs, every SSE push
// and every archive write) and buildPacket below -- and every comment anchored to
// the SAME block resolves against the exact same rendered section, since nothing
// about a block changes between two comments in one pass. Measured before this
// cache existed: a 3.3 MB markdown block, 0 comments -> 5ms; 300 comments ->
// 2186ms, entirely re-render + re-parse work repeated 300 times over unchanging
// content. `blockCache` makes that render+parse happen at most once per block per
// pass: keyed by block id, holding whichever of the two roots below a comment on
// that block turns out to need, computed lazily (a board with only html-stage
// `dom` anchors never needs `sectionRoot` at all, and vice versa).
function sectionRootForBlock(blockCache, block, board) {
  let entry = blockCache.get(block.id);
  if (!entry) { entry = {}; blockCache.set(block.id, entry); }
  if (!('sectionRoot' in entry)) {
    // An html stage's markup reaches its section only inside the iframe's escaped
    // `srcdoc`, one attribute value the tree never looks into, so the section's tree is
    // the same whatever the stage carries. Rendering it from an empty stage spares the
    // escape of up to 25 MB of markup, 0.6 s a pass on dense markup (ADR 121).
    // A comment on a question's own element is from before questions took none, and its ref
    // was counted in the question as a round's flow draws it, which a block of no round is.
    const shell = block.kind === 'html' ? { ...block, html: '' } : block.kind === 'question' ? { ...block, round: undefined } : block;
    entry.sectionRoot = sectionRootFrom(renderBlock(shell, board, NO_COMMENTS, false));
  }
  return entry.sectionRoot;
}

function stageRootForBlock(blockCache, block) {
  let entry = blockCache.get(block.id);
  if (!entry) { entry = {}; blockCache.set(block.id, entry); }
  if (!('stageRoot' in entry)) {
    // htmlBodyRootFrom, not a bare parseHtmlTree: the cache exists
    // to parse/hoist once per block per pass, so it is exactly the place a
    // cached-but-unhoisted root would silently undo C2's fix for every
    // comment after the first on the same html-stage block.
    entry.stageRoot = htmlBodyRootFrom(block.html);
  }
  return entry.stageRoot;
}

function stageRunsScript(blockCache, block) {
  let entry = blockCache.get(block.id);
  if (!entry) { entry = {}; blockCache.set(block.id, entry); }
  if (!('runsScript' in entry)) entry.runsScript = runsScript(block.html);
  return entry.runsScript;
}

function stripShotOf(board, blockId) {
  for (const b of board.blocks) {
    if (b.kind !== 'strip') continue;
    const index = (b.shots || []).findIndex(s => s.after?.id === blockId || s.before?.id === blockId);
    if (index === -1) continue;
    const shot = b.shots[index];
    return { shot: { strip: b.id, n: index + 1, title: shot.title, side: shot.after?.id === blockId ? 'after' : 'before' } };
  }
  return {};
}

/** Resolve one stored comment against the board's current blocks. One rule per anchor
 * kind, each reducing to src/anchor.mjs:
 *
 *  - `dom` on an html stage: `ref` must address an element in that block's snapshotted
 *    markup AND that element's own identity must back the stored `hint`
 *    (resolveDomAnchor) — both, never just the hint appearing somewhere in the block.
 *    A `time` beside them must name a `<video>` (resolveAtRoot, src/anchor.mjs). A comment
 *    stored with `drawn` (sanitizeDrawn) is on a part the mock's script draws, and found while
 *    the block's `sha` is still that one; once the mock changed, the check above decides.
 *  - `dom` on any other kind: the same check against the block RE-RENDERED from its own
 *    stored content (src/render.mjs's `renderBlock`, exported for exactly this), rooted
 *    at the block's own section rather than a synthetic document root, and matching the
 *    element's identity rather than the full "identity in context" hint — see
 *    resolveDomAnchorInSection's own comment for why.
 *  - `mermaid`: resolveMermaidAnchorAtRoot, which makes that same section-rooted attempt
 *    FIRST against `domRef`/`hint` and falls back to the node id (`ref`) still appearing
 *    in the block's snapshotted diagram source. An anchor stored before that fallback
 *    existed carries no `domRef`/`hint` and resolves exactly as it always did, since the
 *    generic attempt returns false immediately for an absent ref.
 *  - `block`: always resolved, if the block is still there.
 *
 * An anchor that no longer resolves reports WHAT it lost rather than vanishing, and
 * `lost` always names *something* (lostLabel above), so a malformed or hand-edited
 * anchor still says what it lost instead of dropping the field.
 *
 * A found `dom` anchor whose hint names a section of its stage gains `part`, the short name
 * the page draws (src/stage-marks.mjs's partShown), or the one stored in `drawn`. `anchor` stays as stored.
 *
 * `blockCache` is optional and private to this module: every external caller keeps
 * calling `resolveComment(board, comment)` with an unchanged signature and unchanged
 * per-call cost. `resolveComments` below passes one, shared across a whole board's
 * comments, for the hot paths that resolve them all in a single pass. */
export function resolveComment(board, comment, blockCache = new Map()) {
  const block = findBlock(board, comment.blockId);
  const out = {
    n: comment.n,
    blockId: comment.blockId,
    blockKind: block ? block.kind : null,
    anchor: comment.anchor,
    text: comment.text,
    // Stored names; a packet turns them into absolute paths (src/server.mjs
    // `withImagePaths`), the page into `<boardId>/<name>` (src/render.mjs).
    ...(comment.images ? { images: comment.images } : {}),
    // `round` and `createdAt` are carried through, not dropped: without
    // them nothing downstream can tell a comment left this round from one settled
    // five rounds ago, which is how round 6's packet ended up re-delivering rounds
    // 1-5 as if they were fresh signal.
    round: comment.round ?? null,
    createdAt: comment.createdAt ?? null,
    ...stripShotOf(board, comment.blockId),
    resolved: true,
  };
  if (!block) {
    out.resolved = false;
    out.lost = lostLabel(comment.anchor, comment.blockId ?? '(unknown)');
    return out;
  }
  const anchorKind = comment.anchor?.kind;
  // ADR.md entry 28: there is no `md` branch any more. A stored `md` anchor from an
  // archived board falls through every branch below and stays `resolved`, exactly
  // like the whole-block comment on a `question` entry 28 already left unsupported --
  // the block it names renders no comment list at all now, so there is nothing for
  // a verdict to decorate.
  if (anchorKind === 'dom') {
    // `mintBlockKind` (applySubmit, above) is the block's own kind at
    // the moment this anchor was minted -- undefined for a comment stored
    // before this field existed, which resolves exactly as it always did
    // (backward compatible). When it IS known and no longer matches the
    // block's CURRENT kind, `amendRound` replaced this block in place with a
    // different kind (test/check-pure.mjs:340 constructs exactly that): the
    // stored ref was built against the OLD kind's root (an iframe body for
    // `html`, a page section for anything else) and has no business being
    // walked against the NEW one, even if the two trees happen to overlap
    // enough for some index to coincidentally resolve. Reported lost, the same
    // as any other anchor that no longer addresses what it once did -- never
    // attempted, unlike the plain html/non-html ternary below on its own,
    // mirroring the guard the `mermaid` branch already has (`block.kind ===
    // 'mermaid' &&`).
    const kindDrifted = comment.mintBlockKind != null && comment.mintBlockKind !== block.kind;
    // An 'html' block has TWO client-
    // side roots but this branch used to assume only one. `.html-stage` (the
    // iframe) is chrome (ANCHOR_CHROME_SELECTOR) and its OWN content is
    // reached only through the stage's own script (src/render.mjs's
    // `stageAgentScript`), which mints a ref rooted at the stage document's
    // own `document.body` -- the common case,
    // tried first. But `.stage-wrap` (the div wrapping the iframe) is NOT
    // chrome, so a click on ITS own boundary (padding around the iframe,
    // never landing inside the sandboxed document) is caught by the generic
    // page-scoped listener instead, which mints a ref rooted at the block's
    // own SECTION via the same `anchorRootFor`/`buildSteps` path every other
    // block kind uses. One block kind, two client-side minting paths, so the
    // resolver tries both roots rather than assuming block kind alone decides
    // it -- same "generic first, more specific second" shape as
    // resolveMermaidAnchor's domRef-then-node-id fallback, not a new pattern.
    // ASSUMPTION FLAGGED: this reconciles against today's
    // client-side minting (`anchorRootFor` finds the SECTION for anything
    // inside an html block that is not `.html-stage`/chrome). If a future
    // postMessage rewrite changes what root an in-stage click mints against,
    // this fallback needs to change to match, in the same direction.
    const { ref, hint, time } = comment.anchor;
    const titled = !!block.title;
    const drawn = block.kind === 'html' && comment.drawn && comment.drawn.sha === block.sha ? comment.drawn.name : null;
    const found = !!drawn || !kindDrifted && (block.kind === 'html'
      ? resolveAtRoot(stageRootForBlock(blockCache, block), ref, hint, time)
        || resolveAtRoot(sectionRootForBlock(blockCache, block, board), ref, hint, time, titled)
      : resolveAtRoot(sectionRootForBlock(blockCache, block, board), ref, hint, time, titled));
    if (!found) {
      out.resolved = false;
      out.lost = lostLabel(comment.anchor, '(unknown)');
    } else if (block.kind === 'html') {
      const part = drawn || partShown(block, stageRootForBlock(blockCache, block), comment.anchor);
      if (part) out.part = part;
    }
  } else if (anchorKind === 'mermaid') {
    const found = block.kind === 'mermaid'
      && resolveMermaidAnchorAtRoot(sectionRootForBlock(blockCache, block, board), block.text, comment.anchor);
    if (!found) {
      out.resolved = false;
      out.lost = lostLabel(comment.anchor, '(unknown)');
    }
  }
  return out;
}

/** Resolve every one of `comments` against `board` in one pass, sharing a single
 * per-block render+parse cache across all of them — the
 * batch counterpart to calling `resolveComment` in a `.map`, which is what every
 * hot call site (`renderBoardPage`, `resolveBoardComments`, `buildPacket` below)
 * used to do and is now updated to call this instead. Behaviourally identical to
 * `comments.map(c => resolveComment(board, c))`: same per-comment result, same
 * order, just without re-rendering and re-parsing an unchanged block once per
 * comment anchored to it. */
export function resolveComments(board, comments) {
  const blockCache = new Map();
  return (comments || []).map(c => resolveComment(board, c, blockCache));
}

/** Strip `resolved` off a batch of already-`resolveComment`d comments (ADR 99: "the
 * packet says `lost`, not `resolved`"). A comment field named `resolved` reads as
 * review state to every packet consumer, and the boolean is redundant beside `lost`
 * -- false exactly when `lost` is present. Scoped to the packet only: `resolveComment`'s
 * own shape is unchanged and every OTHER consumer of it (the rendered page, the
 * SSE-pushed client board -- src/render.mjs, src/server.mjs's `resolveBoardComments`)
 * keeps branching on `.resolved`, so this is called at the packet's two assembly
 * points (`buildPacket` below, and server.mjs's `buildPacketWithUndelivered` for the
 * comments it carries forward from an earlier board) and nowhere else. */
export function dropResolved(comments) {
  return comments.map(({ resolved, ...rest }) => rest);
}

/** `roundAnswers` is one round's answer entries in the exact shape a packet carries
 * them: every question block whose `round` is this one -- nested in another question's
 * `context` or in a compare side included -- paired with what the reviewer did with it,
 * falling back to an explicit `unanswered` for a round nobody has submitted yet.
 *
 * Extracted from the assembly below rather than inlined there because it now has a
 * SECOND caller: `drainUndeliveredAnswers` (src/server.mjs, ADR.md entry 107) resolves
 * an owed round's answers against that round's own board, and a hand-copied second
 * version of this mapping is exactly the drift ADR 35's own history warns about -- two
 * definitions of "what an answer entry looks like" would diverge at the first field
 * either one gains. One definition, two call sites. */
export function roundAnswers(board, round) {
  return questionBlocks(board)
    .filter(b => b.round === round)
    .map(b => {
      const a = board.answers[b.id] || { status: 'unanswered', choice: null, note: '' };
      return { id: b.id, round: b.round, prompt: b.prompt, widget: b.widget, status: a.status, choice: a.choice, note: a.note, ...(a.images ? { images: a.images } : {}) };
    });
}

/** Assemble the packet the `ask` tool (eventually) returns, and what /wait resolves
 * with: names the board, the round, each question's status/choice/note, and every
 * comment with the anchor it attached to. See PROTOCOL.md "Packet".
 *
 * Scoped to `round`: the packet answers the round that was just sent, not
 * the thread's whole history. It used to map every question block and every comment
 * ever stored, so round 6's packet redelivered rounds 1-5 -- the agent re-addressed
 * settled feedback and re-reported old `unanswered`/`deferred` entries as fresh
 * signal, each round louder than the last. Every entry additionally carries its own
 * `round` (PROTOCOL.md "Packet"), so a caller that genuinely wants the history can
 * read `board.answers`/`board.comments` and still tell the rounds apart.
 *
 * Two exceptions ride ON TOP of this, both assembled by `buildPacketWithUndelivered`
 * (src/server.mjs) after this function has run and neither visible here: an undelivered
 * comment (ADR.md entry 35) and, since ADR.md entry 107, the answers of a submitted
 * round no packet ever carried. Both append to the arrays this builds and both are told
 * apart by the `round` every entry already has. */
export function buildPacket(board, round, url) {
  const answers = roundAnswers(board, round);
  const comments = dropResolved(resolveComments(board, board.comments.filter(c => (c.round ?? round) === round)));
  // The round's own recorded outcome wins over the board-wide state, which a later
  // round resets to 'open'. Falls back to board.state for rounds sent before
  // `action` was recorded, and for a round that has not been sent at all.
  const sentRound = board.rounds.find(r => r.n === round);
  return {
    board: board.id,
    thread: board.thread,
    title: board.title,
    round,
    status: sentRound?.action ?? board.state,
    answers,
    comments,
    url,
    ...(sentRound?.relayed ? { relayed: sentRound.relayed } : {}),
  };
}

// --- fields the daemon keeps on the board but never shows a client -------------
//
// The stranded rule (src/stranded.mjs's createStrandedWatch) records on
// the board itself the banner it currently has standing for it, because the thing that
// record defends against is a daemon RESTART and an in-memory one is empty in exactly
// that case. One field holding one record rather than three parallel ones that must be
// written, cleared and stripped together:
//
//   board.strandedBanner = { at, until, round, rounds, returned, pid } | null
//
//   at        when the banner went up, an ISO stamp like `sentAt`/`postedAt` beside it.
//             Also what bounds src/stranded.mjs's `pid`: a process that started before this
//             did is not the one this record names, whatever it is called.
//   until     when the process serving the banner will exit and withdraw it -- the round's
//             own deadline, or the launcher's hard ceiling, whichever comes first. Used for
//             ONE thing: deciding whether `pid` is still worth signalling. Deliberately NOT
//             a term in whether the record SUPPRESSES -- a banner that has expired off the
//             screen still counts as this board's one announcement.
//   round     the highest round the reviewer has been told about: THE MARK, permanent for
//             the life of that round (ADR.md entry 74). A round at or below it is never
//             announced again, whatever happens to it, but one a hand-over reopened that
//             `rounds` does not list.
//   rounds    every round a banner has named, in round order (ADR.md entry 151): what tells
//             a reopened round that has had its banner from one that never did. Absent on a
//             record written before this field existed, where the mark alone decides.
//   returned  whether the reviewer has genuinely returned to this board since. False from
//             the moment a banner is raised, and only a Watcher reporting its tab focused
//             sets it true -- not a round ending, not the banner expiring, not a restart.
//             While it is false the board announces nothing further at all. Absent on a
//             record written before this field existed, which reads as false.
//   pid       the process serving that banner's click, so a daemon that did not spawn it
//             can still withdraw it after an unclean restart. Null on the osascript
//             fallback, which has no process that outlives its post, and cleared when the
//             banner it named is withdrawn.
//
// Declared HERE rather than in src/server.mjs because `stripDaemonOnly` below is what
// strips it and src/render.mjs calls that; render.mjs cannot import from the server,
// which imports it.
export const STRANDED_BANNER = 'strandedBanner';

// The second one, and the same reasoning end to end:
//
//   board.suppressed = true | false
//
// Whether this board's auto-open was Suppressed when it was created -- some board, any
// board, any project, already had a Watcher, so no tab was opened and the Banner announces
// it instead (ADR.md entry 91). Set on the call that mints the board and never re-decided
// by a later one: a Watcher arriving afterwards does not retrospectively suppress an open
// that already happened.
//
// SPENDABLE, though, and that is the one thing about it worth reading twice. It does not
// record history ("this board was once Suppressed"); it records a debt ("nothing has told
// the reviewer this board exists yet"). The stranded rule pays that debt off the moment a
// Watcher reports the board focused, because a board the reviewer is looking at needs no
// banner announcing it -- src/stranded.mjs's `spendSuppressed`, which is also the only
// writer of this field outside board creation.
//
// Durable rather than held in the daemon's memory because it is not the shim's answer
// that needs it -- that is read off the POST response and spent immediately -- but the
// stranded rule's, which reads it back to decide that a Suppressed board's first round is
// Stranded with nothing Awaited (ADR.md entry 92). That rule runs from timer callbacks
// and from SSE close handlers minutes after the post, and it already reads the board
// document for everything else it knows.
export const SUPPRESSED = 'suppressed';

// The third one, ADR.md entry 107's delivery ledger:
//
//   board.answersDelivered = [n…]        // round numbers, ascending
//
// Which of THIS board's rounds have had their answers carried out by a packet. A round
// is added the moment a packet naming it actually leaves (`drainUndeliveredAnswers`,
// src/server.mjs), never when it is submitted and never when it is minted, because the
// fact worth recording is delivery and nothing else -- ADR 35's own history is the
// argument: keying its comments on `awaited`, a mint-time flag standing in for "a packet
// carried these", lost a reviewer's comment permanently.
//
// A round that times out is NOT recorded by the timeout packet, and that is the whole
// point rather than an oversight: at that instant the round is still `open` and has no
// submitted answers for a packet to carry, so nothing was delivered. When the reviewer
// submits it late (ADR.md entry 50 leaves a lapsed round open, so a late submit lands),
// the answers exist, no packet has carried them, and the next packet on the thread takes
// them.
//
// Board-level rather than a field on each round, unlike everything else about a round's
// lifecycle, for one concrete reason: `renderBoardPage` (src/render.mjs) spreads
// `board.rounds` into the page verbatim, while this ledger is written by `commit` on a
// response's `finish` with no re-render beside it. A per-round flag would therefore make
// the served page disagree with `pages/<id>.html` on disk on every wait that resolves.
// (A comment's own `delivered` mark escapes that only because `resolveComment` above
// rebuilds each comment from a fixed field list, dropping it before it can reach the
// page.) So it goes here, beside the other two, and `stripDaemonOnly` below is what keeps
// it off every client payload.
//
// ABSENT is not the same as EMPTY, and the difference is the whole migration story. A
// board written before this rule shipped carries no key at all, and reading that as
// "nothing has been delivered yet" would hand the thread's entire answered history to its
// next packet on the first wait after an upgrade -- precisely the "round 6 redelivers
// rounds 1-5" damage the packet is round-scoped to prevent. So the first commit that
// touches a board with no ledger ADOPTS whatever it has already sent as delivered and
// writes the key, and only what happens after that is ever owed. The board is minted
// without the field rather than with an empty one deliberately: `createBoard` above is
// what `examples/sample-board.mjs` builds its committed fixture through, and a field
// seeded there would be a stored-shape change for a fact only the daemon has an opinion
// about.
export const ANSWERS_DELIVERED = 'answersDelivered';

/** A shallow copy of `board` with those records removed, for anything a client sees.
 *
 * Not a nicety. The daemon writes the marker with `writeBoard` and does NOT re-render
 * the page (that would mean re-rendering a possibly multi-megabyte page board from a
 * timer callback), so if the marker reached the rendered payload, `pages/:id.html` on
 * disk would fall short of what `GET /b/:id` renders fresh -- breaking the invariant
 * test/check-http.mjs pins byte-for-byte (the pages/ file on disk equals a full
 * renderBoardPage() of the stored JSON, ADR 164), which is what makes an archived
 * board openable from Finder with no daemon at all. Keeping
 * these out of the payload keeps the rendered bytes a pure function of the board's
 * REVIEWER-facing state, which is the property that invariant is really about. */
export function stripDaemonOnly(board) {
  const { [STRANDED_BANNER]: _banner, [SUPPRESSED]: _suppressed, [ANSWERS_DELIVERED]: _delivered, ...rest } = board;
  return rest;
}
