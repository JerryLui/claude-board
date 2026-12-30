// Board JSON -> complete HTML page, as a pure function of the JSON. The page
// inlines its own copy of the board JSON in a script tag (boardForClient: every
// html stage left out, since the page carries each stage once, in its frame):
// served through the daemon it hydrates and subscribes over SSE (see
// renderRoundSection and src/server.mjs); opened from Finder it hydrates from the
// embedded copy and renders read-only (src/ui.mjs decides based on
// `location.protocol`).
//
// The board JSON is the only payload still inlined. The client script and the stylesheet
// are REFERENCED, by the bare content-addressed sibling filenames src/assets.mjs names
// (ADR 70) -- roughly 430KB a page that used to be written out again for every board. The
// reference stays a pure function of the JSON, because the names are hashes of payloads
// fixed at import: the pages/ file and a fresh render are still the same bytes, and the
// page the daemon serves differs from them only by the stages it holds outside the round
// on screen (holdRoundsOffScreen). It also keeps the page openable from Finder, as long as its folder travels with
// it -- see src/assets.mjs for why the reference has exactly that one form, and why the
// script tag is a deferred CLASSIC script rather than a module.
//
// Blocks are grouped into per-round <section class="round">s (renderRoundSection):
// a sent round renders as history, still fully readable, its widgets disabled; the
// open round renders live. src/server.mjs reuses renderRoundSection and renderBlock
// directly to render the fragment for an SSE push, so a full page load and a live
// push of the same round are byte-identical, but for a stage the tab already holds,
// whose frame the push sends empty (holdStages).
//
// All four answer widgets (single, multi, text, rank), all five context kinds
// (markdown, code, mermaid, html, compare), and comments anchored at block and at
// element level (dom path + hint, mermaid node id) render here. Only `html` and
// `mermaid` carry a comment affordance at all (ADR.md entry 28) -- `markdown`,
// `code`, `question` and `compare` render no comment button, form, list or pin
// layer, so a stored comment on one of those simply has nowhere to render.
// Every comment is run through resolveComment (src/board.mjs),
// via resolveComments' shared per-block cache, exactly once per render
// -- see groupCommentsByBlock and renderBoardPage below
// -- and that single resolved/lost verdict feeds both the server-rendered
// per-block comment list AND whatever gets embedded for the client to hydrate
// from (the full page's `#board-data`, or an SSE push's payload -- see
// src/server.mjs), so the pin src/ui.mjs draws and the comment list beside it can
// never disagree about whether an anchor still resolves.

import { createHash } from 'node:crypto';
import { palettes, faviconLink, markSvg, COPY_MASK, COPIED_MASK } from './styles.mjs';
import { SCRIPT_ASSET, STYLE_ASSET } from './assets.mjs';
import { STATUS_TONES } from './card-status.mjs';
import { ROUND_DOWNLOAD_BUTTON, HEAD_DOWNLOAD_BUTTON, MENU_DOWNLOAD_BUTTON, STAGE_MARGIN_RESET } from './round-export.mjs';
import { MAX_IMAGE_BYTES, megabytes } from './post-limit.mjs';
import { IMAGE_NAME } from './images.mjs';
import { themeBootScript, themeToggle } from './theme.mjs';
import { withCopyButtons, COPY_SCRIPT } from './copy.mjs';
import { ASK_STEPS, asksOnPages, leadCount, leadFoot, leadRole, leadRow, leadText, leadTop, picturesOf, questionLayout } from './question-page.mjs';
import { ringForAMoment } from './picture-link.mjs';
import { boardPages, OUTLINE_BUTTON, outlineBootScript, outlineMarkup, outlineModel, outlineShell, namedMark } from './outline.mjs';
import { resolveComments, stripDaemonOnly } from './board.mjs';
import { buildSteps, stepsToPath, pathToSteps, resolveSteps, sectionAt, pairHeadings, partWords, saidWords, videoIdentity, videoSecond } from './anchor.mjs';
import { commentStops } from './comment-stops.mjs';
import { watchEdges } from './fading-edges.mjs';
import { graphDrawing, graphNodeAt, graphNodeText, GRAPH_NODE, isKitPicture, kitStyle, kitClient, GRAPH_SPACING, STAGE_KEYS } from './kit.mjs';
import { SHOW_BUTTON, SHOW_ICON } from './show.mjs';
import { nameOfRound, PAGE_NAMES } from './round-name.mjs';
import { ROUND_BACK_ICON, ROUNDS_ICON, roundsBar, roundsListMarkup, roundsListModel } from './rounds-list.mjs';
import { stageHeadings, stageMarks } from './stage-marks.mjs';
import { grammarFor, Prism } from './vendor/prism/index.mjs';
import { MERMAID_ASSET } from './vendor/mermaid/index.mjs';
import {
  roundNumberLabel, roundPageLabel, pageName, isPageRound, roundHasCommentable,
  roundIsAwaitedOpen, pageBoardPillMeta,
  ANSWER_CHIP_LABEL,
} from './badge.mjs';

/** Content-Security-Policy for every board page, both as the HTTP response
 * header src/server.mjs sends on every live request AND as the `<meta http-equiv>` renderBoardPage now
 * emits below. One string, not two independently-maintained policies: this is
 * the module both sides import it from, since src/server.mjs already imports
 * `renderBoardPage` itself from here (the reverse import would be circular).
 * The header is what protects a LIVE request; the meta tag is what protects an
 * archived board opened straight from disk with no daemon and no HTTP response
 * at all to carry a header on. `frame-ancestors` and `form-action` are silently
 * ignored when a policy is delivered via `<meta>` (a browser platform
 * limitation, not a mistake here) — `default-src`/`script-src`/`style-src`/
 * `img-src`/`connect-src`/`base-uri` are all still honoured, which is
 * the half that actually constrains a mock's own script: with
 * `allow-same-origin` dropped (see renderHtmlBlock's own design comment) the
 * stage can no longer forge same-origin fetches at all, but an archived page's
 * `#board-data` (the reviewer's own answers and comments) is worth defending in
 * depth even so — this closes an exploit (a mock's
 * script, same-origin with a `file://` parent, self-navigating to an external
 * URL with no CSP to stop it). Scoped to what the page genuinely uses: its own
 * inline `<script>` (the theme boot script, so `'unsafe-inline'` is load-bearing,
 * not laziness), the content-addressed siblings a page names (`'self'`, ADR 70),
 * and same-origin fetch/EventSource — nothing else can load, no external host is
 * named anywhere in this policy, no form can post anywhere, no `<base>` can
 * re-point a relative URL.
 *
 * `'self'` is what admits every sibling — script, stylesheet, and mermaid's vendored
 * engine alike — and it does so on BOTH surfaces: served, the origin is the daemon's;
 * opened from Finder, Chrome's origin for a `file:` document is `file://` and a sibling
 * `file:` URL matches it. Verified against real Chrome rather than assumed — a `file:`
 * page under this exact meta policy loads every sibling. Deliberately NOT widened to a
 * bare `file:` scheme source, which would also work but would hand an archived board's
 * untrusted `html` stage (it inherits this policy through its `srcdoc`) the ability to
 * pull any script off the reader's disk.
 *
 * mermaid used to need its own allowance here — `script-src`/`font-src` both named
 * `cdn.jsdelivr.net/npm/mermaid@<version>/`, a version-pinned prefix (the only pin a
 * dynamic `import()` can carry, since it cannot ship an SRI hash) that still let a
 * compromised jsdelivr serve any file under that one version. Vendored now (a
 * digest-pinned file under src/vendor/mermaid/, loaded the same content-addressed,
 * same-origin way as the other two siblings — see src/ui.mjs), that CDN allowance is
 * gone outright rather than re-pinned: no clause in this policy names an external host
 * at all. `font-src` keeps exactly `data:` — narrowed, not dropped: the CDN fetch it
 * used to admit is gone, but an `html` stage renders at an opaque origin and inherits
 * this policy through its `srcdoc` (see above), and the manual
 * (skills/claude-board/SKILL.md) tells artifact authors to inline every font as a
 * `data:` URI for exactly that reason. Without this clause `default-src 'none'` leaves
 * a `data:` font with no source at all.
 *
 * `media-src` is `data:` and `blob:` and nothing else, so an `html` stage can carry a
 * `<video controls>` that plays, pauses and scrubs on a live board and on an archive
 * opened from disk. A clip arrives inside the stage like every other stage asset: a
 * `data:` URI in its markup, or a `blob:` URL its own script builds from inlined bytes.
 * The daemon serves no media, so there is no `'self'` here (nothing same-origin to
 * fetch, and over `file://` it would name the reader's disk), no `file:` (the sandboxed
 * stage is an opaque origin that Chrome never grants a `file:` subresource anyway), and
 * no host: a stage `<video>` pointed at the network loads nothing. Without this clause
 * `default-src 'none'` refuses every video, inlined or not. */
const CSP_CLAUSES = [
  "default-src 'none'",
  "script-src 'self' 'unsafe-inline'",
  "style-src 'self' 'unsafe-inline'",
  "img-src 'self' data: blob:",
  "font-src data:",
  "media-src data: blob:",
  "connect-src 'self'",
  "frame-ancestors 'none'",
  "base-uri 'none'",
];

export const CSP = [...CSP_CLAUSES, "form-action 'none'"].join('; ');

/** The index page's policy: the board `CSP` above with the one clause the index
 * genuinely needs relaxed. The index is the daemon's own chrome, and its archive
 * search is a plain `<form method="get" action="/">` round trip (see
 * src/indexpage.mjs) — under `form-action 'none'` the browser blocks the
 * submission outright and the search box is dead, which is exactly what it did
 * until this split existed. `'self'` allows that one same-origin GET and nothing
 * else: no cross-origin post, and every state-changing route is a POST behind the
 * origin check and the local secret regardless. This does NOT apply to board
 * pages, whose `html` stages are untrusted content and keep `'none'`. */
export const INDEX_CSP = [...CSP_CLAUSES, "form-action 'self'"].join('; ');

function escHtml(s) {
  return String(s ?? '').replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
}

function escAttr(s) {
  return escHtml(s).replace(/"/g, '&quot;');
}

/** JSON.stringify, with `<` escaped so a `</script>` inside board content can't
 * terminate the inlining script tag early. */
function safeJson(value) {
  return JSON.stringify(value).replace(/</g, '\\u003c');
}

/** The comment glyph, as inline SVG rather than an emoji: an emoji renders at the
 * mercy of the platform's font (colour, weight and baseline all differ across
 * macOS/Windows/Linux, and it ignores `currentColor`, so it stayed loud while the
 * button around it went quiet). Inlined, not linked, like everything else the
 * standalone archive needs.
 *
 * The mocks' own Comment button and the comment-mode toggle both wear it. */
export const COMMENT_ICON = '<svg viewBox="0 0 24 24" width="12" height="12" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M21 15a2 2 0 0 1-2 2H7l-4 4V5a2 2 0 0 1 2-2h14a2 2 0 0 1 2 2z"/></svg>';

/** The Pull-out's glyph (ADR.md entry 120): two arrowheads pointing out of
 * opposite corners, the standard "open this full size" mark and distinct from
 * the comment glyph above. Inline SVG for the same reason every other icon here
 * is -- the standalone archive has no network to fetch anything from. */
const PULL_OUT_ICON = '<svg viewBox="0 0 24 24" width="14" height="14" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M14 4h6v6"/><path d="M10 20H4v-6"/><path d="M20 4l-7 7"/><path d="M4 20l7-7"/></svg>';

/** The comment-mode toggle in the header. See "The gesture is an explicit comment mode"
 * (DESIGN.md): it is visible chrome, not a held modifier or a hover-only affordance, since it
 * makes the gesture discoverable. src/ui.mjs reads its
 * id and toggles `.active` on it, `aria-pressed`, and `comment-mode` on `body`;
 * its own click never anchors anything (excluded from the click-to-anchor
 * gesture by class, same as the comment infrastructure it sits beside).
 *
 * src/styles.mjs shows it on a go page, a landing and a page that is one mock alone; on any
 * other round each mock has a button of its own for the same mode (commentButton).
 *
 * The label is the static word `Comment`, never
 * `Comment mode: on`/`off` -- on/off is carried by `.active` and `aria-pressed`
 * alone, so src/ui.mjs's setCommentMode never has to rewrite it.
 *
 * `inert` is the home views' shape (src/indexpage.mjs's renderTopBar): the same
 * control, disabled, where nothing on screen is waiting on a comment (ADR 46, 98).
 * Disabled rather than hidden there, because the top bar has to hold one box across
 * its two tabs, and a control that came and went would move every one beside it. A
 * board page never passes it, so its bytes are as they were. */
export function commentModeToggle({ inert = false } = {}) {
  const off = inert ? ' disabled title="Nothing here is waiting on a comment"' : '';
  return `<button type="button" id="comment-mode-toggle" class="mode-toggle" aria-pressed="false"${off}>${COMMENT_ICON}<span class="mode-toggle-label">Comment</span></button>`;
}

const MORE_ICON = '<svg viewBox="0 0 24 24" width="20" height="20" fill="currentColor" aria-hidden="true"><circle cx="5" cy="12" r="2"/><circle cx="12" cy="12" r="2"/><circle cx="19" cy="12" r="2"/></svg>';

/** One item of the phone header's ⋯ menu (cornerMenu). `proxy` is a
 * tag-qualified selector of a control elsewhere on the page: the item clicks it,
 * shows only while it is displayed, and with `checkbox` mirrors its
 * aria-pressed, with `mirror` its name and glyph, a selector there naming the part of it
 * whose words to take. `copy` copies that text and
 * shows it beside `label`. `keepOpen` leaves the menu open after it. */
export function cornerItem({ label, icon = '', proxy = null, checkbox = false, mirror = false, copy = null, keepOpen = false }) {
  const role = checkbox ? 'menuitemcheckbox" aria-checked="false' : 'menuitem';
  const attrs = (proxy ? ` data-proxy="${escAttr(proxy)}"` : '') + (mirror ? ` data-mirror${mirror === true ? '' : `="${escAttr(mirror)}"`}` : '')
    + (copy != null ? ` data-copy="${escAttr(copy)}"` : '') + (keepOpen || copy != null ? ' data-keep-open' : '');
  const value = copy != null ? `<span class="corner-id-value">${escHtml(copy)}</span>` : '';
  return `<button type="button" role="${role}" class="corner-item${copy != null ? ' corner-id' : ''}"${attrs}>${icon}<span class="corner-item-label">${escHtml(label)}</span>${value ? ' ' + value : ''}</button>`;
}

export const BLANK_ICON = '<svg aria-hidden="true"></svg>';

export function commentAndThemeItems() {
  return [
    cornerItem({ label: 'Comment', icon: COMMENT_ICON, proxy: 'button#comment-mode-toggle', checkbox: true }),
    cornerItem({ label: 'Theme', proxy: 'button#theme-toggle', mirror: true, keepOpen: true, icon: BLANK_ICON }),
  ];
}

/** The ⋯ button and its menu, at the right end of the header's one row at 560px
 * wide and under (src/styles.mjs), the header's mark, '.back-to-index', at the
 * left one. Wider, a named page alone has them, last in its header. `items` is markup, each a
 * cornerItem or another role="menuitem" button; null draws a separator.
 * src/ui.mjs's wireCornerMenu wires it. */
export function cornerMenu(items) {
  const body = items.map(item => item == null ? '<div class="corner-sep" role="separator"></div>' : item).join('');
  return `<div class="corner-more"><button type="button" class="corner-more-btn" aria-haspopup="menu" aria-expanded="false" aria-controls="corner-menu" aria-label="More" title="More">${MORE_ICON}</button><div class="corner-menu" id="corner-menu" role="menu" aria-label="More" hidden>${body}</div></div>`;
}

/** The Pull-out (ADR.md entry 120): the one way to full size, and on a strip's
 * screen into the strip's full size (src/full-size.mjs), for a stage
 * and for a diagram alike, wherever the block sits -- top level, a compare
 * side, a question's context, a rendered-variant option. It sits in the
 * top-right corner of the frame itself (the '.stage-wrap' around the iframe or
 * the diagram, src/styles.mjs) rather than in a label row, so a context item,
 * which has no kicker, carries it exactly as a top-level block does.
 *
 * Explicit, and never the artifact itself: a click on a diagram node or inside
 * a stage keeps its own meaning (comment on it, with comment mode on; nothing,
 * with it off), so full size needs a control of its own.
 *
 * Rendered server-side rather than injected by src/ui.mjs so it is in the
 * standalone archive's own bytes, where full size is still expected to open
 * (view-only under 'body.readonly', not absent). That is also why src/ui.mjs's
 * readonly and sent-round passes, which hard-disable every other button on the
 * page, skip this one by class ('staysLive').
 *
 * Inside a variant option's card it is a real <button>, and the card's own
 * click handler stands down for any nested button, so pressing it opens
 * full size and never picks the option.
 *
 * Not emitted where there is nothing to open: a page board (the stage already
 * fills the window) and a block whose reference failed (no stage, no diagram).
 * src/ui.mjs's 'wireDiagramPullOut' removes it again from a diagram mermaid
 * never drew: a control that opens nothing is worse than no control.
 *
 * 'what' names the thing being opened in the accessible name and is this
 * file's own word, never board content. */
function pullOut(blockId, what) {
  return `<button type="button" class="pull-out" data-pull-out-for="${escAttr(blockId)}" aria-label="Open this ${what} full size" title="Open full size">${PULL_OUT_ICON}</button>`;
}

/** The button that turns comment mode on and off from the bar over a mock or a diagram
 * (`html` and `mermaid`, the two kinds that take comments). `blockId` is null in a bar over
 * several, a strip's or a question's pictures, where src/ui.mjs reads which is in view.
 * '' on a board `coveredElsewhere` marked. */
function commentButton(blockId, board, hidden = false) {
  if (board.commentsElsewhere) return '';
  return `<button type="button" class="comment-btn"${blockId ? ` data-block-id="${escAttr(blockId)}"` : ''} aria-pressed="false"${hidden ? ' hidden' : ''}>${COMMENT_ICON}<span>Comment</span></button>`;
}

/** `board` as handed on to blocks whose Comment button stands somewhere else: in the header on
 * a go page or a landing, in the bar of a strip over its screens. */
const coveredElsewhere = board => ({ ...board, commentsElsewhere: true });

// --- the titled card -----------------------------------------------------------
//
// Every block opens in one look, and is a card unless it holds a picture ("one box
// round a picture", below): a head row holding the title and, at the
// card's own right edge, the status chip; then an optional short summary, the
// content, and the folds. No block names its own type: the MARKDOWN, HTML STAGE,
// COMPARE, MERMAID and question-kind captions this replaced said nothing the card
// itself does not show.
//
// The title is the block's `title`, a question's prompt, else a markdown block's
// opening heading (lifted out of the body, so it is not said twice), else none.
// The chip is the block's `status`, or a question's answer state. A stage or a
// diagram also carries its Comment button in the head, before the chip, unless the
// header or a bar over several has it (coveredElsewhere), and on
// a compare side its head opens with the side's label. The
// head, the summary and the details fold are chrome to the comment gesture
// (src/ui.mjs's ANCHOR_CHROME_SELECTOR, src/anchor.mjs's CHROME_CLASSES), and
// a comment stored against the old captioned markup resolves through
// src/anchor.mjs's legacy view of the section.

/** The `status` chip, or '' when the block carries none. A tone outside the four
 * is drawn neutral rather than refused: the board stores what was validated at
 * post time, and a render never throws on a stored board. */
function statusChip(status) {
  if (!status || typeof status.label !== 'string' || !status.label.trim()) return '';
  const tone = STATUS_TONES.includes(status.tone) ? status.tone : 'neutral';
  return `<span class="card-status" data-tone="${tone}">${escHtml(status.label)}</span>`;
}

function cardTitle(text) {
  return typeof text === 'string' && text.trim() ? `<h3 class="card-title">${escHtml(text)}</h3>` : '';
}

/** The head row: title first, then the tools, then the chip, which is always
 * last so it sits at the card's right edge. Absent when there is nothing to put
 * in it, so an untitled markdown card starts with its text. */
function cardHead(titleHtml, tools = '', chip = '') {
  if (!titleHtml && !tools && !chip) return '';
  return `<div class="card-head">${titleHtml}${tools}${chip}</div>`;
}

/** The head row and summary of a block whose title is only its own `title`: every
 * kind but markdown, which may lift its opening heading (titleParts), and a
 * question, whose prompt is its title. `lead` goes ahead of the title: a compare
 * side's label (renderCompareSide). */
function blockCardHead(block, tools = '', lead = '') {
  return cardHead(lead + cardTitle(block.title), tools, statusChip(block.status)) + cardSummary(block);
}

function cardSummary(block) {
  return block.summaryHtml ? `<div class="card-summary md-content">${withCopyButtons(block.summaryHtml)}</div>` : '';
}

/** `details`, closed, under the content. A native disclosure, so it opens in a
 * read-only archive and on a sent round with no script and no carve-out. */
function cardDetails(block) {
  if (!block.detailsHtml) return '';
  const label = typeof block.detailsLabel === 'string' && block.detailsLabel.trim() ? block.detailsLabel : 'Details';
  return `<details class="card-details"><summary>${escHtml(label)}</summary><div class="md-content">${withCopyButtons(block.detailsHtml)}</div></details>`;
}

/** A markdown body's opening heading, lifted out to be the card's title:
 * `{ heading, rest }`, or null when the body does not open with one. The heading
 * element moves whole, its `id` included, so a link to it still lands; it gains
 * the title's class. src/markdown.mjs writes a heading as `<hN>` or
 * `<hN id="...">` with escaped inline content, so the first `</hN>` closes it. */
function liftOpeningHeading(html) {
  const src = String(html ?? '');
  const open = /^\s*<h([1-6])[\s>]/.exec(src);
  if (!open) return null;
  const close = `</h${open[1]}>`;
  const end = src.indexOf(close);
  if (end === -1) return null;
  const start = open.index + open[0].indexOf('<');
  const heading = src.slice(start, end + close.length).replace(/^<h([1-6])/, '<h$1 class="card-title"');
  return { heading, rest: src.slice(end + close.length) };
}

/** A block's title and the body left once its title is lifted. Only a markdown
 * block lifts anything, and only when it carries no `title` of its own. */
function titleParts(block) {
  if (block.title) return { titleHtml: cardTitle(block.title), lifted: null };
  const lifted = block.kind === 'markdown' && !block.error ? liftOpeningHeading(block.html) : null;
  return { titleHtml: lifted ? lifted.heading : '', lifted };
}

/** What a comment is on, as the lists say it: the part's name, else its hint, else its path or
 * node id, `block` as a whole, or `lost: <what it lost>` once resolveComment (src/board.mjs) no
 * longer finds it. */
function anchorTag(c, lost, block) {
  if (lost) return `lost: ${c.lost}`;
  const kind = c.anchor && c.anchor.kind;
  if (kind === 'dom') return c.part || c.anchor.hint || c.anchor.ref;
  if (kind === 'mermaid') return c.anchor.hint || c.anchor.ref;
  return block.kind === 'mermaid' ? 'The whole diagram' : 'The whole mock';
}

/** The `<div class="comment-item">` list, shared by `commentArea` below and the
 * page board's own Tray (`renderPageCommentPanel`): one rendering of a block's
 * stored comments, so the two surfaces can never disagree about how a comment's
 * anchor tag or lost/resolved styling is drawn. */
/** The images a sent answer or comment carries, drawn read-only. Each `src` is
 * `<boardId>/<name>`, relative to the page, so it resolves to `GET /b/<boardId>/<name>`
 * served and to `pages/<boardId>/<name>` opened from Finder (src/store.mjs). Never lazy:
 * a round's download (src/ui.mjs) reads every drawn image, scrolled to or not. */
function sentImagesHtml(boardId, names) {
  if (!boardId || !Array.isArray(names) || !names.length) return '';
  return `<div class="sent-images">${names.map((n, i) => `<img src="${escAttr(`${boardId}/${n}`)}" alt="Pasted image ${i + 1}">`).join('')}</div>`;
}

function commentItemsHtml(block, commentsByBlock) {
  const blockId = block.id;
  const comments = commentsByBlock.get(blockId) || [];
  return comments.map(c => {
    const lost = !c.resolved;
    const tag = anchorTag(c, lost, block);
    // Which comment a list entry is and what it is on, as data attributes, so nothing
    // downstream has to re-derive it from the rendered text: a press on it opens it.
    const kind = (c.anchor && c.anchor.kind) || 'block';
    const ref = (c.anchor && c.anchor.ref) || '';
    return `<div class="comment-item" data-anchor-kind="${escAttr(kind)}"${ref ? ` data-anchor-ref="${escAttr(ref)}"` : ''} data-block-id="${escAttr(blockId)}" data-comment-n="${escAttr(String(c.n))}"><span class="comment-anchor${lost ? ' comment-lost' : ''}">#${c.n} · ${escHtml(tag)}</span>${escHtml(c.text)}${sentImagesHtml(commentsByBlock.boardId, c.images)}</div>`;
  }).join('');
}

/** `historical` disables the comment form itself (not the existing comment list,
 * which stays visible either way) once the block's round has been sent — see
 * renderQuestionBlock's doc comment for why: a sent round's whole surface,
 * comments included, renders inert rather than staying a second place to add to
 * an exchange that already went out. */
function commentArea(block, commentsByBlock, historical) {
  const blockId = block.id;
  const items = commentItemsHtml(block, commentsByBlock);
  return `
    ${commentFormHtml(blockId, historical)}
    <div class="comment-list" id="comment-list-${escAttr(blockId)}">${items}</div>`;
}

/** One block's comment box (src/comment-box.mjs shows it beside what it is about): what that
 * is, which src/ui.mjs writes, the text field, the images pasted or dropped on it, and its
 * buttons. */
function commentFormHtml(blockId, historical) {
  const off = historical ? ' disabled' : '';
  const name = `comment-on-${escAttr(blockId)}`;
  return `<form class="comment-form" id="comment-form-${escAttr(blockId)}" data-block-id="${escAttr(blockId)}" data-anchor-kind="block" role="group" aria-labelledby="${name}">
      <p class="comment-on" id="${name}" aria-live="polite"></p>
      <input type="text" placeholder="Write your comment" aria-label="Your comment"${off}>
      ${imageTray(`comment:${blockId}`, historical, true)}
      <div class="comment-acts">
        <button type="button" class="comment-bigger"${off}>Bigger part</button>
        <button type="button" class="comment-remove" hidden${off}>Delete</button>
        <button type="button" class="comment-cancel"${off}>Cancel</button>
        <button type="submit"${off}>Add</button>
      </div>
    </form>`;
}

/** Under a composer that takes images: the row src/ui.mjs draws each pasted or dropped
 * image's thumbnail in, keyed by `key` ('note:<id>', 'answer:<id>' or 'comment:<id>'),
 * and, with `hint`, the line saying so. Nothing on a sent round: what it sent is the
 * round's own record. */
function imageTray(key, historical, hint) {
  if (historical) return '';
  const hintHtml = hint ? `<p class="paste-hint">${PASTE_HINT}</p>` : '';
  return `<div class="thumb-row" data-images-for="${escAttr(key)}"></div>${hintHtml}`;
}

const PASTE_HINT = `Paste or drop images, up to ${megabytes(MAX_IMAGE_BYTES)} each`;

/** The generic element-level pin overlay for a block whose content lives in the
 * board's OWN document (as opposed to html/mermaid's stage-scoped one inside
 * `.stage-wrap` -- see DESIGN.md, "### Entry 28 — element anchoring", for the two
 * roots). A
 * direct child of the `.block` section itself, `inset: 0` over the whole section
 * (the same `.pin-layer`/`.anchor-pin` rules already used for the stage case,
 * reused as-is -- `.block` is already `position: relative`), so a pin's position
 * is correct regardless of where inside the section the anchored element sits.
 * src/ui.mjs finds it by walking `section.children` directly, never by a deep
 * `querySelector` -- a nested block (a compare side, a question's context) has
 * its own section and its own pin-layer, and a deep search from the OUTER
 * section could otherwise find the INNER one instead. */
function pageDomPinLayer(blockId) {
  return `<div class="pin-layer" data-block-id="${escAttr(blockId)}"></div>`;
}

/** A stage (an html iframe, a mermaid `<pre>`), the absolutely-positioned pin
 * layer over it and its Pull-out in the corner, inside the `position: relative`
 * wrapper the three need to line up. renderMermaidBlock and renderHtmlBlock
 * write this same shape inline, each in its own section's indentation; this
 * exists for renderContextItem, which needs the identical structure for a stage
 * rendered as prose under a question's prompt. Left as a third spelling rather
 * than folded into those two, because both of theirs sit inside larger template
 * literals whose exact emitted text a handful of checks match on. */
function stageWrap(blockId, inner, what) {
  return `<div class="stage-wrap">
    ${inner}
    <div class="pin-layer" data-block-id="${escAttr(blockId)}"></div>
    ${pullOut(blockId, what)}
  </div>`;
}

/** The Show full height bar under an html stage (ADR.md entry 119). Emitted for
 * every stage outside a page board, top-level and in a question's context
 * alike, and hidden until src/ui.mjs folds the stage: '.stage-folded' on the
 * stage's own '.html-block' shows it, '.stage-opened' keeps it up labelled Show
 * less (applyStageHeight and toggleStageFold there). Server-rendered, so an
 * archive carries the control in its own bytes; never 'disabled', since opening
 * a mock to read it is not an answer and stays live on a sent round and in an
 * archive. A variant option's stage gets none (renderHtmlBlock's `folds`): it
 * clips at the cap instead of folding, because a click on its card picks it.
 * `opened` renders it already reading Show less, for a stage
 * stageRendersOpened marks. */
function stageFoldBar(opened = false) {
  return `<div class="stage-fold"><button type="button" class="stage-fold-toggle" aria-expanded="${opened}">${opened ? 'Show less' : 'Show full height'}</button></div>`;
}

/** A stage holding a comment renders opened (ADR.md entry 119): '.stage-opened'
 * on its '.html-block' and its bar reading Show less, straight from the server.
 * The browser cannot make this call itself: whether a stage folds at all is
 * known only from the stage's own height report, and a board opened in a
 * background tab gets none until the tab is shown (QUIRKS.md "A sandboxed
 * srcdoc frame's own script runs before its first layout"). Opened, a comment's
 * pin sits on its element wherever in the mock that is, never under a fold the
 * reader has to find and open first.
 *
 * Every stored comment counts, whatever its anchor: an anchor always names the
 * block and only optionally an element in it (CONTEXT.md, Anchor), so a
 * whole-block comment holds the stage as surely as one on an element, and an
 * element comment whose element has since gone is still a comment on this
 * mock. Stored means sent: a comment the reviewer has only queued lives in the
 * page alone until Send, and the round a Send pushes back is re-rendered here.
 * src/ui.mjs's applyStageHeight takes the mark from there: the first report
 * past the cap becomes the opened box, and two matching reports under it drop
 * the mark and the stage fits like any other.
 *
 * `folds` is false in a variant option's card, whose stage clips at the cap and
 * never folds, so never opens either. */
function stageRendersOpened(block, commentsByBlock, folds) {
  return folds && (commentsByBlock.get(block.id) || []).length > 0;
}

/** The fold's trigger (ADR.md entry 110), counted on the item's MARKDOWN SOURCE
 * -- lines and characters -- and never on measured pixels. The server has no
 * layout, and neither does the DOM stand-in the checks read a rendered page
 * with, so a pixel-measured fold would be assertable only in a real browser.
 * The visible clip is about a dozen rendered lines ('.folded > .fold-body',
 * src/styles.mjs); these two numbers are its source-side stand-ins:
 *
 *   - `lines`: 12 NON-BLANK source lines. A heading, a list item or a short
 *     paragraph is one source line and one rendered line, so for structured
 *     prose (a referenced spec section, the common case) this count matches the
 *     clip almost directly. Blank lines are skipped because in markdown they
 *     are the paragraph separator rather than content: counting them would fold
 *     an airy six-paragraph note that renders well inside the clip.
 *   - `chars`: 900. One long paragraph is ONE source line and still overruns the
 *     clip, so the line count alone under-fires on a wall of prose. 900 is about
 *     a dozen rendered lines at the ~70-character measure of the half-column
 *     panel a question's context sits in -- the narrowest surface a fold lands
 *     on, so it is the one the cap is set against.
 *
 * Either count over the cap marks the item. The pair is deliberately generous:
 * over-firing is cheap and self-correcting (src/ui.mjs drops the fold at load
 * when the body does not actually overflow the clip, so a fade never paints over
 * fully visible text), while under-firing is the failure the reviewer sees. */
export const FOLD_CAP = { lines: 12, chars: 900 };

/** What a NOT-folded item splices in at each of the fold's four seams: nothing,
 * four times over. Named so the seams read the same whether the item folds or
 * not, and so a caller that has no source to count (a failed reference, a kind
 * that never folds) has something to pass. */
const NO_FOLD = { itemClass: '', bodyClass: '', bodyId: '', control: '' };

/** The fold, in the four pieces a caller splices into its own markup: the state
 * class for the ITEM (the element that already wraps the prose -- there is no
 * new wrapper), the class and the id for the BODY that gets clipped, and the
 * control under it. Prose only: every caller is a `markdown` item or a
 * question's `explainer`, never a `code` excerpt (which keeps its own scroll
 * box), a diagram or a mock (unreadable cut in half).
 *
 * Server-rendered, so a standalone `file:` archive carries the control in its
 * own bytes rather than having the client mint it -- the same rule every other
 * control on the page follows.
 *
 * `aria-controls` names the body, so the id has to exist in the markup; minted
 * off the block's own id exactly as `note-`/`comment-list-` are, and escaped
 * the same way. */
function foldParts(source, idSeed) {
  const text = String(source ?? '');
  // The char half first, and the line walk stops at the cap: this runs for every
  // markdown block in the thread on every GET, over sources up to the 512 KiB cap.
  let over = text.length > FOLD_CAP.chars;
  if (!over) {
    let lines = 0;
    for (const line of text.split('\n')) if (line.trim() && ++lines > FOLD_CAP.lines) { over = true; break; }
  }
  if (!over) return NO_FOLD;
  const bodyId = escAttr(`fold-${idSeed}`);
  return {
    itemClass: ' folded',
    bodyClass: ' fold-body',
    bodyId: ` id="${bodyId}"`,
    control: `<button type="button" class="fold-toggle" aria-expanded="false" aria-controls="${bodyId}">Show the rest</button>`,
  };
}

/** No commentButton/commentArea/pageDomPinLayer here (ADR.md entry 28, "Only the
 * rendered kinds can be commented on"): the reviewer comments on rendered output,
 * never on prose, so `markdown` carries neither the button nor the click-to-anchor
 * gesture, wherever it appears — including nested in a question's context or a
 * compare side. Same shape entry 28 already gave `question`/`compare`; an archived
 * board carrying a stored comment on this block simply renders without it, since
 * there is no list here to render it into. `block.anchors` and the heading/list-item
 * `id` attributes stay (they are stored state, and the ids are what
 * test/check-archive-ids.mjs's collision guard is about) — what is gone is the
 * `md` COMMENT anchor kind that used to point at them. `dressed` is what the body, its
 * lifted heading gone, is drawn as. */
function renderMarkdownBlock(block, folds = true, dressed = html => html) {
  const { titleHtml, lifted } = titleParts(block);
  const head = cardHead(titleHtml, '', statusChip(block.status));
  if (block.error) {
    return `
<section class="block markdown-block" data-block-id="${escAttr(block.id)}" data-block-kind="markdown">
  ${head}${cardSummary(block)}
  <p class="resolve-error">Could not resolve: ${escHtml(block.error)}</p>
  ${cardDetails(block)}
</section>`;
  }
  // Top-level prose folds at the same cap as prose in a question's context, with
  // no exception for a round that is one lone document (ADR.md entry 110): one
  // rule, and the reader clicks Show the rest once. The section itself is the
  // item -- '.md-content' is the body that gets clipped, and the control sits
  // under it inside the same card.
  const fold = folds ? foldParts(block.text, block.id) : NO_FOLD;
  return `
<section class="block markdown-block${fold.itemClass}" data-block-id="${escAttr(block.id)}" data-block-kind="markdown">
  ${head}${cardSummary(block)}
  <div class="md-content${fold.bodyClass}"${fold.bodyId}>${withCopyButtons(dressed(lifted ? lifted.rest : block.html))}</div>${fold.control}
  ${cardDetails(block)}
</section>`;
}

// Each widget renders the options/answer surface only; the note field, defer
// button and status line are shared chrome in renderQuestionBlock below. Every
// widget sets data-question-id / data-choice (or data-answer-for) so src/ui.mjs can
// read the current value generically without per-widget branching at Send time.

/** `opt.preview` is a plain string: an image when it looks like an image URL, else a
 * snippet beside its copy button. */
function renderOptionImage(opt) {
  const image = opt.preview ? previewImage(opt.preview) : null;
  return image ? `<img class="opt-preview" src="${escAttr(image)}" alt="">` : '';
}

/** An option's snippet, under the option and never in it: a copy button cannot sit inside
 * the option's own button. */
function renderOptionCode(opt) {
  return opt.preview && !previewImage(opt.preview) ? `<div class="opt-code code-block">${snippet(opt.preview)}</div>` : '';
}

const snippet = text => withCopyButtons(`<pre><code>${escHtml(text)}</code></pre>`);

/** The image URL a preview is, or null for a snippet. What is emitted is the string that
 * was vetted, not the raw one -- same discipline as stripUrlControls in src/markdown.mjs. */
function previewImage(preview) {
  const trimmed = String(preview ?? '').trim();
  // Parsed, not pattern-matched, and not by accident: an extension sniff written
  // as a regex (`^https?://\S+\.(png|...)(\?\S*)?$`) backtracks quadratically on a
  // crafted `.png?`-repeated string -- ~46s at 400KB, re-paid on every read, since
  // the board is persisted after the render. URL parsing is linear and answers the
  // same question.
  try {
    const u = new URL(trimmed);
    if ((u.protocol === 'http:' || u.protocol === 'https:') && /\.(png|jpe?g|gif|webp|svg)$/i.test(u.pathname)) return trimmed;
  } catch { /* not a URL: a snippet */ }
  return null;
}

function renderOptionBody(opt, previews = true) {
  return `<span class="opt-main">
      <span class="opt-label">${escHtml(opt.label)}</span>
      ${opt.description ? `<span class="opt-desc">${escHtml(opt.description)}</span>` : ''}
    </span>${previews ? renderOptionImage(opt) : ''}`;
}

/** Single-choice: cards for every option, all visible at once (the whole point
 * versus the terminal tool — no scrolling one option at a time). `historical` is
 * true once the round this block belongs to has been sent: the choice already made
 * stays visible (see PROTOCOL.md "Board document" — answers are keyed at board
 * level, so a sent round's blocks still carry their answer) but the control is
 * rendered `disabled` so it can never be nudged into changing a decision that was
 * already sent, nor accidentally re-included by a later Send. */
function renderSingleChoice(block, answer, historical, previews) {
  const selected = answer && typeof answer.choice === 'string' ? answer.choice : null;
  const cards = block.options.map(opt => {
    const isSel = selected === opt.label;
    return `<button type="button" class="card-choice choice-single${isSel ? ' selected' : ''}" data-question-id="${escAttr(block.id)}" data-choice="${escAttr(opt.label)}"${historical ? ' disabled' : ''}>
      ${renderOptionBody(opt, previews)}
    </button>${previews ? renderOptionCode(opt) : ''}`;
  }).join('');
  return `<div class="options">${cards}</div>`;
}

/** Multi-select: same cards, toggled independently; choice is the array of selected
 * labels (order not meaningful — see rank for ordering). */
function renderMultiChoice(block, answer, historical, previews) {
  const selected = answer && Array.isArray(answer.choice) ? answer.choice : [];
  const cards = block.options.map(opt => {
    const isSel = selected.includes(opt.label);
    return `<button type="button" class="card-choice choice-multi${isSel ? ' selected' : ''}" data-question-id="${escAttr(block.id)}" data-choice="${escAttr(opt.label)}"${historical ? ' disabled' : ''}>
      <span class="opt-check" aria-hidden="true"></span>
      ${renderOptionBody(opt, previews)}
    </button>${previews ? renderOptionCode(opt) : ''}`;
  }).join('');
  return `<div class="options">${cards}</div>`;
}

/** Free text: a comfortable writing surface, not a cramped input — this is the
 * capability the terminal tool lacks entirely. */
function renderTextWidget(block, answer, historical) {
  const value = answer && typeof answer.choice === 'string' ? answer.choice : '';
  return `<textarea class="answer-textarea" data-answer-for="${escAttr(block.id)}" rows="8" placeholder="Write your answer…"${historical ? ' disabled' : ''}>${escHtml(value)}</textarea>${imageTray(`answer:${block.id}`, historical, false)}`;
}

function rankMoveButton(direction, label, disabled) {
  const points = direction === 'up' ? '6 15 12 9 18 15' : '6 9 12 15 18 9';
  return `<button type="button" class="rank-move" data-move="${direction}" aria-label="${escAttr(`Move ${label} ${direction}`)}"${disabled ? ' disabled' : ''}><svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><polyline points="${points}"/></svg></button>`;
}

/** Ranking: every option, in the stored order if there is a prior answer, else
 * options order. The answer is the ordered array of option labels; the moves (the
 * up and down buttons, and the drag, whose gesture no node check drives) live in
 * src/ui.mjs. */
function renderRankWidget(block, answer, historical, previews) {
  const hasOrder = answer && Array.isArray(answer.choice) && answer.choice.length;
  const order = hasOrder ? answer.choice : block.options.map(o => o.label);
  const byLabel = new Map(block.options.map(o => [o.label, o]));
  const items = order.map((label, i) => {
    const opt = byLabel.get(label) || { label };
    return `<li draggable="${historical ? 'false' : 'true'}" data-choice="${escAttr(label)}">
      <span class="rank-index">${i + 1}</span>
      <span class="rank-grip" aria-hidden="true"><svg viewBox="0 0 24 24" width="12" height="12" fill="currentColor"><circle cx="9" cy="6" r="1.6"/><circle cx="15" cy="6" r="1.6"/><circle cx="9" cy="12" r="1.6"/><circle cx="15" cy="12" r="1.6"/><circle cx="9" cy="18" r="1.6"/><circle cx="15" cy="18" r="1.6"/></svg></span>
      ${renderOptionBody(opt, previews)}
      <span class="rank-moves">${rankMoveButton('up', label, historical || i === 0)}${rankMoveButton('down', label, historical || i === order.length - 1)}</span>${previews ? renderOptionCode(opt) : ''}
    </li>`;
  }).join('');
  return `<ul class="rank-list" data-question-id="${escAttr(block.id)}">${items}</ul>`;
}

/** choose-between-rendered-variants: each option carries a nested,
 * fully rendered content block instead of the plain string `preview` every
 * other widget's option has (renderOptionBody/renderOptionPreview above are
 * for those; this widget bypasses both). The reviewer picks by clicking the
 * option's own card, which cannot be a `<button>` the way every other
 * card-choice widget's is: an option's block can be `html`, a sandboxed
 * iframe (renderHtmlBlock below), and interactive content nested inside a
 * `<button>` is invalid HTML the browser will not let the reviewer click
 * through to. So the selectable unit is a plain, focusable `<div
 * role="button">`, wired by hand in src/ui.mjs for the same click + keyboard
 * contract a real `<button>` gives for free -- see that file's own comment on
 * `.choice-variant` for the keyboard half and the guard against stealing a
 * click meant for a control inside the card, its Pull-out or its comment box.
 *
 * An `html` option's iframe is rendered `pointer-events: none` inside a
 * `.choice-variant` card (src/styles.mjs) -- deliberately, not an oversight:
 * see ADR.md entry 78 for why the stage must never be able to influence its own
 * selection. The option's block is untrusted, agent-authored content, same as
 * any other block on the page; unlike everywhere else that content renders,
 * here a click deciding WHICH option gets picked is a decision only the
 * reviewer may make. So a real click over the mock's visible content can
 * never reach the iframe at all -- it lands on the card in the parent
 * document instead, the same as a click on the option's label or border
 * already does. So a part of an `html` option takes its comment at full size, where
 * the frame is live. A diagram in an option, which has no iframe, picks on a click too, in
 * comment mode as out of it: its nodes take a comment at full size.
 *
 * `historical` renders the card `aria-disabled="true"` and out of the tab
 * order (`tabindex="-1"`) -- the div equivalent of every other widget's
 * `disabled` attribute, since a plain `<div>` has no native disabled state a
 * browser enforces on its own the way `<button disabled>` does; src/ui.mjs's
 * click/keydown handlers both check for it before acting. The picked
 * option's `.selected` class is driven by `answer.choice` exactly like every
 * other widget, so it stays visible once the round is sent (PROTOCOL.md
 * "Board document" -- answers are keyed at board level).
 *
 * The nested block renders through the exact same `renderBlock` dispatch a
 * compare side or a question's own `context` block already goes through --
 * its own id (src/board.mjs's normalizeBlock, competing for ids in the same
 * shared ledger a compare side's `block` does), its own comment list, box and
 * pin-layer, all for free. That is a deliberate choice, not an oversight: an
 * option's block is exactly as commentable AT BLOCK LEVEL as a compare side's
 * block already is (src/board.mjs's findBlock/questionBlocks walk
 * `options[].block` the same way they walk `left`/`right`), rather than this
 * one widget inventing a suppressed, comment-free rendering path of its own.
 *
 * An `html`-kind option carries the modifier class
 * `variant-card--stage` (src/styles.mjs: `grid-column: 1 / -1`), which is what
 * takes it out of `.options-variants`' three-column grid and onto its own full-
 * width row -- three columns leaves an `html` mock's own text unreadably small,
 * which is the whole problem this widget existed to fix and previously didn't.
 * Every other block kind (markdown/code/mermaid/compare) keeps the plain grid
 * untouched, on the same reasoning `renderHtmlBlock`'s own header comment gives
 * for why only `html` needed the sandboxed-iframe treatment in the first place:
 * they render inline, at whatever width the grid already gives them, with no
 * unreadable-at-a-third-width problem to solve.
 *
 * The one thing the dispatch is told: its stages do not fold (`folds` false),
 * since a stage in a card clips at the cap and a click on the card picks it
 * (ADR.md entry 119) -- so a comment on one renders it clipped, never opened. */
function renderVariantOption(opt, isSelected, board, commentsByBlock, historical, questionId) {
  const body = opt.block
    ? renderBlock(opt.block, board, commentsByBlock, historical, false, false)
    : '<p class="unsupported-widget">no content</p>';
  const stageModifier = opt.block && opt.block.kind === 'html' ? ' variant-card--stage' : '';
  const unboxed = holdsStage(opt.block) ? ' data-unboxed' : '';
  return `<div class="variant-card choice-variant${stageModifier}${isSelected ? ' selected' : ''}" role="button" tabindex="${historical ? '-1' : '0'}"${historical ? ' aria-disabled="true"' : ''}${unboxed} data-question-id="${escAttr(questionId)}" data-choice="${escAttr(opt.label)}">
    <div class="variant-label">
      <span class="opt-label">${escHtml(opt.label)}</span>
      ${opt.description ? `<span class="opt-desc">${escHtml(opt.description)}</span>` : ''}
    </div>
    ${body}
  </div>`;
}

function renderVariantChoice(block, answer, historical, board, commentsByBlock) {
  const selected = answer && typeof answer.choice === 'string' ? answer.choice : null;
  const cards = block.options
    .map(opt => renderVariantOption(opt, selected === opt.label, board, commentsByBlock, historical, block.id))
    .join('');
  return `<div class="options options-variants">${cards}</div>`;
}

function renderWidget(block, answer, historical, board, commentsByBlock, previews) {
  switch (block.widget) {
    case 'single': return renderSingleChoice(block, answer, historical, previews);
    case 'multi': return renderMultiChoice(block, answer, historical, previews);
    case 'text': return renderTextWidget(block, answer, historical);
    case 'rank': return renderRankWidget(block, answer, historical, previews);
    case 'choose-between-rendered-variants': return renderVariantChoice(block, answer, historical, board, commentsByBlock);
    // Unreachable through createBoard/addRound/amendRound: src/board.mjs's
    // normalizeBlock rejects any `widget` not in WIDGETS before a block is ever
    // minted, so every block renderWidget ever sees already named
    // one of the five cases above. This used to be `default: return
    // renderSingleChoice(...)` -- permissive, so a SIXTH WIDGETS entry added
    // without a matching case here would render silently as an empty list of
    // single-choice cards, indistinguishable from a data bug rather than a
    // renderer gap. Thrown instead, matching board.mjs's own "a 400 naming the
    // widget is recoverable; a silent fallback is not" reasoning -- loud, at
    // the one place that can name which widget's case is missing.
    default: throw new Error(`renderWidget: no render case for widget ${JSON.stringify(block.widget)}`);
  }
}

// --- one box round a picture ----------------------------------------------------
//
// A picture stands in one drawn box, the one nearest it. An embedded page brings its own,
// the hairline on its frame, so nothing round it draws another; a diagram, an image and an
// option's preview have none, so the first card or panel round them is it. `html` and
// `strip` blocks are always unboxed, by their class; anything else that would be a second
// box is marked `data-unboxed` here, and src/styles.mjs takes its look off.

/** A page drawn in its own frame, here or on a compare side. */
function holdsStage(block) {
  if (!block) return false;
  if (block.kind === 'compare') return [block.left, block.right].some(side => holdsStage(side && side.block));
  return block.kind === 'html' && !block.error;
}

const PICTURE_IN_PROSE = /<img |<pre class="mermaid">/;

/** Anything a reader looks at as a picture: a framed page, a diagram, an image. */
function holdsPicture(block) {
  if (!block || block.error) return false;
  switch (block.kind) {
    case 'html': case 'mermaid': return true;
    case 'markdown': return PICTURE_IN_PROSE.test(block.html || '');
    case 'compare': return [block.left, block.right].some(side => holdsPicture(side && side.block));
    case 'question': return (block.context || []).some(holdsPicture) || !!block.today
      || (block.options || []).some(opt => holdsPicture(opt && opt.block) || !!previewImage(opt && opt.preview));
    default: return false;
  }
}

/** True when a block IS a rendered stage, or wraps one -- an `html` block
 * itself, or a `compare` whose left or right side nests one. ADR.md entry 26:
 * "the full-width rule keys on the presence of a rendered stage, not on the
 * widget kind." Recurses into `compare` only -- context's other four kinds
 * (markdown, code, mermaid) never carry a stage of their own. */
function blockCarriesStage(block) {
  if (!block) return false;
  if (block.kind === 'html') return true;
  if (block.kind === 'compare') {
    return blockCarriesStage(block.left && block.left.block) || blockCarriesStage(block.right && block.right.block);
  }
  return false;
}

/** True when a question's own options or its context carry a rendered stage
 * anywhere -- the single condition renderQuestionBlock keys both the
 * full-width layout and the context-as-prose rendering on (ADR.md entry 26).
 * Only `choose-between-rendered-variants` ever nests a block inside an
 * option; every other widget's options are plain label/description pairs. */
function questionCarriesStage(block) {
  const inContext = (block.context || []).some(blockCarriesStage);
  const inOptions = block.widget === 'choose-between-rendered-variants'
    && (block.options || []).some(opt => blockCarriesStage(opt && opt.block));
  return inContext || inOptions || !!block.today;
}

/** A context block's bare content, with none of `.block`'s card chrome --
 * ADR.md entry 26, widened by entry 110 from "the question that carries a
 * stage" to EVERY question: a question's context is ONE panel of prose, items
 * in posted order, "no card, no kicker" -- no `.block` border/background, no
 * `.block-kicker`, and no per-item kind label ("MARKDOWN", "MERMAID"), which
 * was card chrome rather than information.
 * Reuses `.md-content`'s own prose styling for markdown and
 * `.mermaid-block`'s borderless-`<pre>` rule for mermaid, so no new CSS is
 * needed for either. `data-block-id`/`data-block-kind` ride on the wrapper
 * (renderContextItem below), which is both a stable "which block is this" hook
 * and the attribute src/ui.mjs's kind check reads.
 *
 * Entry 26 also said "no comment control", and entry 28 SUPERSEDES that half:
 * the comment rule is drawn on kind and never on position, so an `html` stage
 * or a `mermaid` diagram is exactly as commentable here as at the top level.
 * That affordance is added by renderContextItem below rather than here, because
 * it is chrome ABOUT the content rather than part of it -- and it is none of the
 * three things entry 26 actually removed (a card, a border, a kicker), so both
 * rules hold at once. `markdown` and `code` keep no affordance, here or
 * anywhere.
 *
 * `opened` is an html stage's stageRendersOpened answer, decided by
 * renderContextItem below, which needs the same answer for the item's own
 * class. */
function renderContextInner(block, board, commentsByBlock, historical, fold = NO_FOLD, opened = false, body = block.html, inPane = false) {
  switch (block.kind) {
    case 'markdown':
      // The one kind that folds here (ADR.md entry 110, prose only): `fold` is
      // decided by renderContextItem, which needs the same answer for the
      // item's own state class and for the control under this body. `body` is
      // the markdown with its opening heading lifted into the item's head.
      return block.error ? resolveErrorNote(block) : `<div class="md-content${fold.bodyClass}"${fold.bodyId}>${withCopyButtons(body)}</div>`;
    case 'code': {
      // The panel drops the CARD, never the excerpt's provenance (ADR.md entry
      // 110). So a code item renders through the code block's OWN body --
      // `codeBody`: the line gutter at the file's real line numbers, the
      // server-side highlighting, and `.code-block pre`'s 480px scroll box (the
      // wrapper wears `.code-block` for it, renderContextItem below) -- rather
      // than through the plain `<pre><code>` prose path this used to take, which
      // dropped all three. The source label follows the same rule: it is the one
      // thing that tells a quoted file from a pasted snippet, so it survives the
      // dropped kicker as a caption UNDER the excerpt. A by-value snippet has no
      // source and so carries no caption, exactly like a markdown item.
      if (block.error) return resolveErrorNote(block);
      const label = sourceLabel(block.source);
      return `${codeBody(block)}${label ? `<div class="context-caption">${escHtml(label)}</div>` : ''}`;
    }
    case 'mermaid':
      return block.error ? resolveErrorNote(block) : stageWrap(block.id, `<pre class="mermaid">${escHtml(block.text)}</pre>`, 'diagram');
    case 'html':
      return block.error ? resolveErrorNote(block)
        : stageWrap(block.id, stageFrame(block), 'stage') + (inPane ? '' : stageFoldBar(opened));
    case 'compare':
      return `<div class="compare-grid">${renderContextCompareSide(block.left, board, commentsByBlock, historical)}${renderContextCompareSide(block.right, board, commentsByBlock, historical)}</div>`;
    default:
      // Anything this switch has no prose form for -- a `question` above all -- renders
      // as its full block rather than as nothing. Returning '' here meant a question
      // nested in a stage-carrying question's `context` produced an EMPTY context-item:
      // no prompt, no widget, nothing on screen. questionBlocks still walked it, so
      // applySubmit backfilled `unanswered` and the packet told the agent the reviewer
      // left blank a question they were never shown -- the same outcome src/board.mjs
      // refuses an unknown widget for. Worse, bin/mcp.mjs counts it as a question and
      // blocks the ask on /wait, so the call sat for the full wall-clock cap on something
      // the page could not draw. The identical block under a stage-free question always
      // rendered fine; only this fork dropped it.
      return renderBlock(block, board, commentsByBlock, historical);
  }
}

function renderContextCompareSide(side, board, commentsByBlock, historical) {
  const label = side && side.label ? side.label : '';
  const body = side && side.block
    ? renderContextItem(side.block, board, commentsByBlock, historical)
    : '<p class="unsupported-widget">no content</p>';
  return `<div class="compare-side">
    <div class="compare-label">${escHtml(label)}</div>
    ${body}
  </div>`;
}

/** One context entry: its bare content, plus -- for the two kinds ADR.md entry
 * 28 leaves commentable -- the same comment affordance that kind carries at the
 * top level. The wrapper takes the kind's own `.html-block`/`.mermaid-block`
 * class as well, because every lookup in src/ui.mjs that finds a stage's pin
 * layer, its block id or its diagram source walks up to one of those two class
 * names (`frame.closest('.html-block')`, `preEl.closest('.mermaid-block')`,
 * `qsa('.mermaid-block', root)`); neither class carries any card styling of its
 * own -- that comes from `.block`, which is exactly what a context item does not
 * get -- so wearing it costs nothing visual and is what makes the affordance
 * genuinely work rather than merely render.
 *
 * `pageDomPinLayer` rides along on those two kinds for the same reason
 * renderMermaidBlock emits one: a failed reference renders a
 * `.resolve-error` note, which is not chrome and IS anchorable, so a click there
 * must have a layer to draw its pin into rather than resolving to a comment with
 * no pin anywhere on the page. That layer is `inset: 0` over its nearest
 * POSITIONED ancestor, so `.context-item` is a positioning root of its own
 * (src/styles.mjs): without that the layer sizes to the whole question card and
 * every pin on a context item lands somewhere else on the card.
 *
 * A commentable item's Comment button stands in its head row, over the picture, as a
 * top-level one's does. The way to full size is not there: a context stage or diagram
 * carries its Pull-out in its own frame's corner
 * (stageWrap), the same place a top-level one does (ADR.md entry 120), and
 * src/ui.mjs finds it from the `.html-block`/`.mermaid-block` class the wrapper
 * already wears, so it needs no wiring of its own.
 *
 * `inPane` is a picture beside its question (src/question-page.mjs), whose pane is as tall
 * as the window allows and scrolls: nothing in it folds, a stage fills it, and the one
 * Comment button is in the pane's own bar. */
function renderContextItem(block, board, commentsByBlock, historical, inPane = false) {
  const commentable = block.kind === 'html' || block.kind === 'mermaid';
  // `code` wears `.code-block` for the same reason `html`/`mermaid` wear theirs:
  // the class, not `.block`, is what carries the gutter/scroll-box styling
  // `codeBody`'s markup needs (and what src/ui.mjs's unlockCodeCapForDrag keys
  // its resize-past-the-cap pass on). None of the three carries card styling.
  const kindClass = block.kind === 'html' ? ' html-block'
    : block.kind === 'mermaid' ? ' mermaid-block'
    : block.kind === 'code' ? ' code-block' : '';
  // Mirrors what the two kinds do at top level. `mermaid` renders inline in THIS
  // document, so its page layer is where a `dom` anchor on the block's own chrome
  // belongs and renderMermaidBlock emits one unconditionally. A healthy `html`
  // stage's anchors all live inside the frame and are drawn in the layer stageWrap
  // already emits, so renderHtmlBlock emits a page layer only on the error path --
  // emitting one unconditionally here would give a context-nested stage TWO
  // layers, and wirePageDomPins would find the second and draw every stage-scoped
  // comment a second time, at a fabricated position, from refs that cannot resolve
  // outside the frame.
  const pinLayer = block.kind === 'mermaid' || block.error ? pageDomPinLayer(block.id) : '';
  const comments = commentable
    ? `${pinLayer}${commentArea(block, commentsByBlock, historical)}`
    : '';
  // The fold is per item and PROSE ONLY (ADR.md entry 110): a `markdown` item
  // that reads long is clipped with a Show more control, and no other kind ever
  // is -- `code` keeps its own 480px scroll box and the fold never stacks on it,
  // a diagram or a mock cut in half is unreadable, and a failed reference's note
  // is two lines. A markdown block on a compare side reaches this same line
  // (renderContextCompareSide calls back into here), so it folds too, which is
  // the prose-only rule holding rather than a second decision.
  const fold = block.kind === 'markdown' && !block.error && !inPane ? foldParts(block.text, block.id) : NO_FOLD;
  // A stage, which is not that fold: ADR.md entry 119's Show full height, and a
  // stage holding a comment renders opened (stageRendersOpened). The class goes
  // on this item, the stage's own '.html-block'; the bar renderContextInner draws.
  const opened = block.kind === 'html' && !block.error && !inPane && stageRendersOpened(block, commentsByBlock, true);
  // The same titled head a top-level card wears, on the nested scale
  // (src/styles.mjs), and only when there is something to put in it: an
  // untitled text stays bare prose in the panel.
  const { titleHtml, lifted } = titleParts(block);
  const head = cardHead(titleHtml, commentable && !inPane ? commentButton(block.id, board) : '', statusChip(block.status)) + cardSummary(block);
  const inner = renderContextInner(block, board, commentsByBlock, historical, fold, opened, lifted ? lifted.rest : block.html, inPane);
  return `<div class="context-item${kindClass}${opened ? ' stage-opened' : ''}${fold.itemClass}" data-block-id="${escAttr(block.id)}" data-block-kind="${escAttr(block.kind)}">${head}${inner}${fold.control}${cardDetails(block)}${comments}</div>`;
}

/** No commentButton/commentArea/pageDomPinLayer here (ADR "Commenting is
 * confined to content blocks", 2026-08-01): `question` is a card around a
 * widget, not content of its own -- a comment anchored to the whole card
 * names no item the agent can act on, and says strictly less than the `note`
 * field on the same card already says.
 *
 * EVERY context item now goes through renderContextItem (ADR.md entry 110):
 * one panel of prose, no per-item card and no kind label, whichever shape the
 * question takes. Only PLACEMENT still forks on whether the question carries a
 * rendered stage anywhere in its options or its own context
 * (`questionCarriesStage`, ADR.md entry 26), and that fork is a WRAPPER
 * CLASS, not a second way of rendering an item:
 *
 *   - stage-free: the items sit in a `.question-context` panel beside
 *     `.question-main`, the two columns of the ordinary layout.
 *   - stage-carrying: the items sit in `.question-context-prose` inside
 *     `.question-main`, full width under the head row, and the section emits
 *     NO `.question-context` at all -- which is what lets the pre-existing
 *     `.question-block:not(:has(.question-context))` rule carry the
 *     full-width layout with no modifier class of its own.
 *
 * Entry 110 kept those two wrappers apart rather than unifying them for
 * exactly that reason: a single wrapper class would put a rendered-variants
 * question back at half width, which is the failure entry 26 fixed.
 *
 * The head row (`.question-head`) is the card head (the prompt as the title, the
 * answer chip at the right edge), the plain-words picks line for a widget that
 * takes several, and the optional `explainer` (ADR.md entry 111), spanning the card's full grid row so the
 * options and the context panel start UNDER them rather than beside the
 * prompt. The note field, its Defer button on the label's row, is a child of
 * the `section` for the same reason: both answer FOR the question rather than
 * for either column, so they take their own full-width rows (the stylesheet
 * spans them `1 / -1`). Keeping the note inside `.question-main` cost it half the card's
 * width for no reason -- a two-column question got a note box as narrow as
 * its options while the context panel sat beside empty space. */
function renderQuestionBlock(block, board, commentsByBlock, historical) {
  const answer = board.answers[block.id];
  const status = answer ? answer.status : 'unanswered';
  const isDeferred = !!(answer && answer.status === 'deferred');
  const asked = asksInPage(block, board);
  // A picture beside the question is no part of the option it belongs to, so a click in it,
  // or by it, picks nothing, and an option that is a mock is an ordinary button (ADR 78).
  const widgetHtml = asked && block.widget === 'choose-between-rendered-variants'
    ? renderSingleChoice(block, answer, historical, false)
    : renderWidget(block, answer, historical, board, commentsByBlock, !asked);
  const contextItems = [...(block.context || []), ...(block.today ? [{ ...block.today, title: 'Today' }] : [])];
  const stagey = questionCarriesStage(block);
  const items = contextItems.map(c => renderContextItem(c, board, commentsByBlock, historical)).join('');
  const proseContextHtml = stagey && contextItems.length ? `<div class="question-context-prose">${items}</div>` : '';
  // A question asked inside another's context keeps its own box round its picture.
  const panelUnboxed = contextItems.some(c => c.kind === 'question' && holdsPicture(c)) ? ' data-unboxed' : '';
  const panelContextHtml = !stagey && contextItems.length ? `<div class="question-context"${panelUnboxed}>${items}</div>` : '';
  // Rendered to HTML at post time by src/board.mjs (`explainerHtml`), the same
  // way a by-value markdown block is: render.mjs cannot reach src/markdown.mjs
  // without closing a second import cycle. Absent on a question that carries no
  // explainer, which then renders with the prompt alone on the head row.
  //
  // It folds at the same cap as any other prose, as a backstop (ADR.md entry
  // 110): the manual asks for one to three sentences, and this is what keeps a
  // caller who writes ten from pushing the options off the screen. The state
  // class rides on '.question-head' because that is the element the explainer
  // already sits in -- the explainer is the head row's own prose, and giving it
  // a wrapper of its own would be a second element for nothing. Only the
  // explainer is ever a '.fold-body', so the clip never reaches the prompt
  // and the chip on that row, as it never reaches a folded markdown card's
  // title.
  const explainerFold = block.explainerHtml ? foldParts(block.explainer, `${block.id}-explainer`) : NO_FOLD;
  const explainerHtml = block.explainerHtml
    ? `<div class="question-explainer md-content${explainerFold.bodyClass}"${explainerFold.bodyId}>${withCopyButtons(block.explainerHtml)}</div>${explainerFold.control}`
    : '';
  const picks = PICKS_LINE[block.widget] ? `<p class="question-picks">${PICKS_LINE[block.widget]}</p>` : '';
  const head = `<div class="question-head${explainerFold.itemClass}">
    <div class="card-head"><p class="question-prompt card-title">${escHtml(block.prompt)}</p>${answerChip(status)}</div>
    ${picks}
    ${explainerHtml}
  </div>`;
  const note = `<div class="note-field">
    <div class="note-head">
      <label for="note-${escAttr(block.id)}">Note</label>
      <button type="button" class="btn-defer${isDeferred ? ' active' : ''}" data-defer-for="${escAttr(block.id)}"${historical ? ' disabled' : ''}>Defer</button>
    </div>
    <textarea id="note-${escAttr(block.id)}" data-note-for="${escAttr(block.id)}" placeholder="Optional note"${historical ? ' disabled' : ''}>${escHtml(answer ? answer.note : '')}</textarea>
    ${sentImagesHtml(board.id, answer && answer.images)}
    ${imageTray(`note:${block.id}`, historical, true)}
  </div>`;
  if (asked) {
    const pictures = picturesOf(block).map(p => ({ ...p, html: renderPicture(p, board, commentsByBlock, historical),
      commentable: p.block?.kind === 'html' || p.block?.kind === 'mermaid',
      framed: holdsStage(p.block) || (p.block?.kind === 'question' && questionCarriesStage(p.block)) }));
    return `
<section class="block question-block ask-question${pictures.length ? ' has-pictures' : ''}${asked.first ? ' is-asked' : ''}${block.prompt.length > LONG_PROMPT_CHARS ? ' is-long' : ''}" data-block-id="${escAttr(block.id)}" data-block-kind="question" data-widget="${escAttr(block.widget)}">
  ${questionLayout({ head, answer: `<div class="question-main">${widgetHtml}</div>
    ${note}
    ${cardDetails(block)}`, pictures, comment: hidden => commentButton(null, board, hidden), choice: answer && answer.choice, last: asked.last, sendable: !historical })}
</section>`;
  }
  // From 1440px a question takes the options-and-context halves (ADR 138) unless
  // its options are rendered variants or its context carries a stage.
  const split = block.widget !== 'choose-between-rendered-variants' && !proseContextHtml ? ' question-split' : '';
  return `
<section class="block question-block${split}" data-block-id="${escAttr(block.id)}" data-block-kind="question" data-widget="${escAttr(block.widget)}"${holdsPicture(block) ? ' data-unboxed' : ''}>
  ${head}
  <div class="question-main">
    ${proseContextHtml}
    ${widgetHtml}
  </div>
  ${panelContextHtml}
  ${note}
  ${cardDetails(block)}
</section>`;
}

/** Whether `block` is one a round that asks shows before its questions (src/question-page.mjs),
 * as `{ first }`, `first` true for the one that part opens on; null for any other. */
function leadsQuestions(block, board) {
  if (block.kind === 'question' || block.round === undefined) return null;
  const round = (board.rounds || []).find(r => r.n === block.round);
  const together = (board.blocks || []).filter(b => b.round === block.round);
  if (!together.some(b => b.id === block.id) || !asksOnPages(round, together)) return null;
  return { first: together.find(b => b.kind !== 'question').id === block.id };
}

/** A block read before the questions, drawn as its `leadRole` says and folded nowhere but in a
 * closed row that names it. */
function renderLeadBlock(block, board, commentsByBlock, historical, folds, first) {
  const role = leadRole(block, first);
  const as = html => html.replace('<section class="block ', `<section class="block lead-part ${role} `);
  if (role === 'lead-row') {
    const { titleHtml, lifted } = titleParts(block);
    const bare = { ...block, round: undefined, title: undefined, status: undefined, html: lifted ? lifted.rest : block.html };
    const drawn = block.kind === 'code' ? renderCodeBlock(bare) : renderMarkdownBlock(bare, false);
    return as(leadRow(drawn, titleHtml || cardTitle(String(block.source?.path).split('/').pop()), leadCount(block), statusChip(block.status)));
  }
  if (block.kind === 'markdown') return as(renderMarkdownBlock(block, false, html => leadText(html, { opening: role === 'lead-open', decided: role === 'lead-decided' })));
  return as(renderBlock({ ...block, round: undefined }, board, commentsByBlock, historical, false, folds));
}

/** Past this many characters a prompt on a page of its own is set smaller. */
const LONG_PROMPT_CHARS = 110;

/** Whether `block` is a question a round shows on a page of its own (src/question-page.mjs),
 * as `{ first, last }`, `first` true for the one such a round opens on; null for any other. A
 * question inside another block stays part of it. */
function asksInPage(block, board) {
  const round = board.rounds.find(r => r.n === block.round);
  const together = board.blocks.filter(b => b.round === block.round);
  if (!together.some(b => b.id === block.id) || !asksOnPages(round, together)) return null;
  return { first: together[0].id === block.id, last: together.filter(b => b.kind === 'question').at(-1).id === block.id };
}

/** One of a question's pictures (src/question-page.mjs's `picturesOf`), drawn for the pane
 * beside it. */
function renderPicture({ block, preview, name, about }, board, commentsByBlock, historical) {
  if (!block) {
    const image = previewImage(preview);
    return image
      ? `<img class="ask-image" src="${escAttr(image)}" alt="${escAttr(name)}">`
      : `<div class="code-block">${snippet(preview)}</div>`;
  }
  const compared = about ? cardSummary(about) + cardDetails(about) : '';
  return compared + renderContextItem(block, board, commentsByBlock, historical, true);
}

/** The plain-words line under a prompt whose widget takes more than one pick.
 * A single pick and free text need none: one choice is what a list of options
 * already says. */
const PICKS_LINE = {
  multi: 'Pick as many as apply.',
  rank: 'Drag or use the arrows to put them in order, most important first.',
};

function answerChip(status) {
  const known = Object.prototype.hasOwnProperty.call(ANSWER_CHIP_LABEL, status) ? status : 'unanswered';
  return `<span class="card-status answer-status" data-status="${known}">${ANSWER_CHIP_LABEL[known]}</span>`;
}

function resolveErrorNote(block) {
  return block.error ? `<p class="resolve-error">Could not resolve: ${escHtml(block.error)}</p>` : '';
}

/** Mermaid stays client-side from its CDN exactly as /visualize does today —
 * "the daemon renders markdown; the page renders mermaid" — the
 * daemon only emits the raw diagram source in a `pre.mermaid`, and src/ui.mjs finds
 * and renders every such node in the page. The stage-scoped `pin-layer` nested in
 * `.stage-wrap` is an empty, absolutely positioned sibling that src/ui.mjs
 * populates once mermaid has rendered: it is where numbered pins for `mermaid`
 * anchors (a diagram node) land, never written to here since it depends on the
 * client-rendered SVG's node positions.
 *
 * That stage-scoped layer is NOT a direct child of this `.block` section (it is
 * nested one level deeper, inside `.stage-wrap`), so `directChildPinLayer`
 * (src/ui.mjs) never finds it and `wirePageDomPins` skips this section entirely.
 * A generic page-scoped `dom` anchor can still land here: on
 * `.stage-wrap`'s own padding (not itself excluded from the click gesture), or on
 * the `.resolve-error` note when the diagram source failed to resolve, since
 * neither is chrome and both sit inside a section the reviewer can see. The
 * second, direct-child `pageDomPinLayer` below is where THOSE anchors draw their
 * pin — a second, independent layer coexisting with the stage-scoped one, never
 * populated by the same code path (renderDomPins filters `kind === 'dom'`,
 * renderMermaidPins filters `kind === 'mermaid'`).
 *
 * `sideLabel`: a compare side's label, which this diagram's head row then
 * opens with (renderCompareSide). */
function renderMermaidBlock(block, board, commentsByBlock, historical, sideLabel = '') {
  const body = block.error ? resolveErrorNote(block) : `
  <div class="stage-wrap">
    <pre class="mermaid">${escHtml(block.text)}</pre>
    <div class="pin-layer" data-block-id="${escAttr(block.id)}"></div>
    ${pullOut(block.id, 'diagram')}
  </div>`;
  return `
<section class="block mermaid-block" data-block-id="${escAttr(block.id)}" data-block-kind="mermaid">
  ${blockCardHead(block, commentButton(block.id, board), sideLabel)}
  ${body}
  ${pageDomPinLayer(block.id)}
  ${cardDetails(block)}
  ${commentArea(block, commentsByBlock, historical)}
</section>`;
}

function sourceLabel(source) {
  if (!source) return '';
  let label = source.path;
  if (source.section) label += `#${source.section}`;
  // Integers only, same trust boundary as gutterStart's (see its comment): `source`
  // is the caller's bytes verbatim, and a ref carrying BOTH a section and a `lines`
  // never had the range validated by src/resolve.mjs -- nor applied. Escaping alone
  // kept this inert but left the kicker claiming a line range that was never sliced.
  if (source.lines && Number.isInteger(source.lines[0]) && Number.isInteger(source.lines[1])) {
    label += `:${source.lines[0]}-${source.lines[1]}`;
  }
  return label;
}

// Syntax highlighting (ADR.md entry 62-63) runs
// server-side at POST time (renderCodeBlock is called from board.mjs's render
// path exactly like every other block), so the served page carries only the emitted
// `tok-*` spans, never the Prism engine itself, and highlighting emits classes and
// NEVER an inline colour -- that is the whole trick that lets the theme toggle
// re-colour an already-rendered block, archived boards included, for free (AC 6):
// the class names are fixed, and it is the stylesheet's `.tok-keyword { color:
// var(--code-keyword) }` that changes meaning when `data-theme` flips, not anything
// this module writes per block.
//
// Prism's own token vocabulary is much larger than the six-hue palette ADR 63
// commits to (keyword, string, function, number, comment, base) -- `boolean`,
// `builtin`, `regex`, `class-name`, `tag`, `property`, `operator`, `punctuation`
// and a few dozen more all come out of the vendored grammars. TOKEN_CLASS below is
// the one place that collapses Prism's types onto our five *coloured* classes
// (anything absent from this table falls through with no class at all, and
// inherits `.code-block pre code`'s own `--code-base` -- the sixth hue, the
// default/plain colour, needs no class of its own for exactly that reason).
// Naming the classes here, as plain string literals, is also what satisfies
// test/check-pure.mjs's orphan-class scan honestly (QUIRKS.md "the stylesheet and
// the markup are checked against each other"): that scan only reads six files for
// "a class the stylesheet rules on is a class something emits", and none of them is
// a vendored grammar file, so a class minted only inside src/vendor/prism/ could
// never satisfy it truthfully.
const TOKEN_CLASS = {
  keyword: 'tok-keyword', builtin: 'tok-keyword', boolean: 'tok-keyword', important: 'tok-keyword',
  string: 'tok-string', char: 'tok-string', 'template-string': 'tok-string', 'attr-value': 'tok-string', regex: 'tok-string',
  function: 'tok-function', 'function-variable': 'tok-function', method: 'tok-function',
  number: 'tok-number',
  comment: 'tok-comment', prolog: 'tok-comment', doctype: 'tok-comment', cdata: 'tok-comment',
  // ADR.md entry 64: the vendored 'diff' grammar's own
  // token vocabulary (coord/deleted-sign/inserted-sign/unchanged/line/prefix, see
  // src/vendor/prism/components/prism-diff.cjs) shares NONE of the names above --
  // that is what makes "a diff row never carries a six-hue tok-* class" true by
  // construction rather than by convention: nothing here maps a diff token onto
  // tok-keyword/tok-string/tok-function/tok-number/tok-comment, so flattenTokens
  // below can never produce one for diff text. 'coord' (a '---'/'+++' file header or
  // an '@@ ... @@' hunk header) is the one diff token type given a class at all --
  // 'diff-meta', never a 'tok-' name, styled `color: var(--muted); font-style:
  // italic` (src/styles.mjs) -- ADR 64's "comments go --muted italic" read onto a
  // diff's own structural lines, which are the closest thing a diff has to a
  // comment: present, but not a line either file actually contains.
  coord: 'diff-meta',
};

/** A Prism token's own `type` is only half of how a grammar names its colour: the
 * other half is `alias`, which upstream's own CSS themes treat exactly like a type
 * (Prism emits `class="token <type> <alias...>"` and every theme rule matches on
 * either). Both have to be consulted, or a grammar that names its colours entirely
 * through aliases highlights nothing at all.
 *
 * `markdown` is that grammar, and was the measured symptom: NOT ONE of its own
 * top-level type names (`title`, `bold`, `italic`, `list`, `url`, `code-snippet`,
 * `blockquote`) appears in TOKEN_CLASS, while `title` carries `alias: 'important'`
 * and `code-snippet` carries `alias: ['code', 'keyword']` -- both of which do. So a
 * `lang: 'markdown'` block emitted zero `tok-*` spans and was indistinguishable from
 * the no-grammar fallback, against AC 1's promise for any lang with a vendored
 * grammar (AC 2 required markdown to have one).
 *
 * `alias` is a string OR an array of strings, both forms present in the vendored
 * source -- hence the normalising loop rather than a single lookup. `type` still
 * wins when it is itself in the table: an alias is the grammar's secondary name for
 * a token, and the primary one is the more specific answer where both exist.
 *
 * This deliberately cannot resurrect a six-hue class on a diff row (ADR 64): the
 * diff grammar's aliases are `deleted`/`inserted`/`unchanged`/`diff`/`bold`, none of
 * which is in TOKEN_CLASS either, so "a diff row never carries a tok-* class" stays
 * true by construction across this widening. */
function tokenClass(t) {
  const own = TOKEN_CLASS[t.type];
  if (own) return own;
  const aliases = Array.isArray(t.alias) ? t.alias : (t.alias ? [t.alias] : []);
  for (const a of aliases) {
    if (TOKEN_CLASS[a]) return TOKEN_CLASS[a];
  }
  return undefined;
}

/** Walk a Prism.tokenize() result -- a flat array of plain strings and `Token`
 * objects whose own `.content` is either a string or a further array of the same
 * shape (nested grammars: a `${...}` interpolation inside a template string, a
 * regex's own sub-highlighting, ...) -- into a flat sequence of `[text, class]`
 * leaf pairs, in source order. `cls` threads the nearest COLOURED ancestor down
 * to any uncoloured descendant (an inner token type absent from TOKEN_CLASS keeps
 * reading as whatever coloured token it sits inside, rather than snapping back to
 * plain base the moment nesting starts) and is overridden the instant a nested
 * token's own type (or alias -- see tokenClass above) IS in the table.
 *
 * Concatenating every leaf's text back together, in order, reproduces the input
 * text byte for byte -- Prism's own contract for what tokenize() returns -- which
 * is what lets highlightRows below rebuild exact per-line text out of a token tree
 * that has no idea where the line breaks are. */
function flattenTokens(tokens, cls, out) {
  for (const t of tokens) {
    if (typeof t === 'string') {
      if (t) out.push([t, cls]);
      continue;
    }
    const c = tokenClass(t) || cls;
    if (Array.isArray(t.content)) flattenTokens(t.content, c, out);
    else if (typeof t.content === 'string') { if (t.content) out.push([t.content, c]); }
    else flattenTokens([t.content], c, out);
  }
}

/** The size above which a code block is rendered plain instead of tokenized.
 *
 * An earlier decision set no size cutoff on highlighting at all, backed by a
 * measurement that Prism tokenizes 512 KB -- the most a code block can carry
 * (MAX_REF_BYTES) -- in 15 ms. That measurement is real and reproduces here (512KB
 * of this repo's own source: 20 ms). It is also measured on BENIGN input, and the
 * decision does not survive an adversarial one. Prism's grammars are ordinary
 * backtracking regexes, and several are quadratic on content that merely fails to
 * terminate:
 *
 *     typescript/tsx/jsx/javascript, `'/' + 'a'.repeat(n)`   -- an unterminated
 *       regex literal, i.e. any truncated or minified .js:
 *       4KB 73ms · 8KB 286ms · 16KB 1178ms · 32KB 3.2s · 64KB 12.7s
 *     css, `'@media ('.repeat(n)`:      16KB 144ms · 64KB 2.2s · 128KB 9.0s
 *     markup/html, `'<a b="'.repeat(n)`: 16KB 96ms · 64KB 1.5s · 128KB 6.1s
 *
 * A clean 4x per doubling in every case. MAX_REF_BYTES is 512 KiB, so the
 * unbounded worst case was minutes: a single 256 KiB block measured 256.9 SECONDS
 * through renderBoardPage. And the cost is not paid once at post time -- nothing
 * caches the highlighted markup, so it is re-paid on every renderBoardPage, every
 * SSE fragment (src/server.mjs) and every anchored-comment resolve (src/board.mjs's
 * sectionRoot pass), on a single-threaded daemon where that stops health, every
 * other board and every open stream. Same hazard class as the "persistent" one
 * test/check-pure.mjs's N2 section already pins for the markdown path -- which is
 * exactly why src/markdown.mjs overrides marked's own quadratic tokenizers; the
 * Prism path simply had neither a bound nor an N2 check.
 *
 * 8192 chosen from the table above, not from taste: it is the largest power of two
 * whose WORST measured adversarial cost (286 ms, typescript) stays in the same
 * order as a slow request rather than a hang, where the next step up is 1.2 s and
 * the one after 3.2 s -- each of them repeated on every render of that board. What
 * the cutoff costs is bounded and visible: a block over ~8 KB renders through the
 * plain-escaped branch highlightRows already has for an unvendored lang (AC 1),
 * keeping its gutter, its diff fill and its exact bytes -- it just loses colour.
 * Compared against length, not byte length, because the regex engine's work scales
 * with UTF-16 code units.
 *
 * Ceiling worth naming: this bounds the request thread by giving up a feature, not
 * by making the tokenizer linear. The upgrade path, if large blocks ever need
 * colour, is to move tokenization off the request thread (a worker, or a cache
 * keyed on the block's existing `sha`) -- at which point the cutoff can rise or go. */
const MAX_HIGHLIGHT_CHARS = 8192;

/** Split one code block's text into one HTML string per physical line -- no
 * `grammar` (AC 1's fallback: `lang` absent, or present but not vendored --
 * grammarFor never throws, just returns undefined) renders every line plain and
 * escaped, exactly as today; a real grammar wraps each recognised run in a
 * `tok-*` span per TOKEN_CLASS above.
 *
 * The row split happens on the ALREADY-ESCAPED HTML, not on the raw token
 * stream, specifically so a token that spans a line break (a block comment, a
 * multi-line template string) gets closed at the end of one row's span and
 * reopened at the start of the next, rather than emitting one span whose
 * innerHTML contains a literal newline -- renderCodeBlock below wraps each
 * returned row in its OWN `<span class="code-row">`, and a highlighting span
 * that straddled that boundary would leave broken, unbalanced markup (a `</span>`
 * belonging to one row's wrapper closing a `<span class="tok-comment">` opened in
 * the row before it). Splitting per leaf run before any wrapping happens keeps
 * every span self-contained within the one row it is ever wrapped inside. */
/** Does this text and grammar actually reach Prism, or take the plain fallback?
 * Over MAX_HIGHLIGHT_CHARS (see its comment for the measurements) a block takes
 * the same branch a missing grammar takes: same code path, same output shape, so
 * the gutter, the diff fill and copy fidelity are unaffected either way. Named
 * rather than inlined because highlightFenceHtml below has to answer the same
 * question to decide whether a fence costs anything, and two spellings of "is
 * this tokenized" is how the answer drifts. */
const willTokenize = (text, grammar) => Boolean(grammar && text && text.length <= MAX_HIGHLIGHT_CHARS);

function highlightRows(text, grammar) {
  const leaves = [];
  if (willTokenize(text, grammar)) flattenTokens(Prism.tokenize(text, grammar), undefined, leaves);
  else leaves.push([text, undefined]);

  const rows = [];
  let buf = '';
  for (const [leafText, cls] of leaves) {
    const parts = leafText.split('\n');
    for (let i = 0; i < parts.length; i++) {
      // A page's parser turns a raw carriage return into a newline, so a file that ends its
      // lines on both would be copied without it.
      const part = escHtml(parts[i]).replace(/\r/g, '&#13;');
      if (parts[i]) buf += cls ? `<span class="${cls}">${part}</span>` : part;
      if (i < parts.length - 1) { rows.push(buf); buf = ''; }
    }
  }
  rows.push(buf);
  return rows;
}

/** A file plus a line range or section, resolved once at post time (see
 * src/resolve.mjs), highlighted (AC 1) and numbered (AC 7) with the file's own
 * real line numbers.
 *
 * No commentButton/commentArea/pageDomPinLayer, same as renderMarkdownBlock above
 * (ADR.md entry 28) -- highlighting and the gutter are the only things this ticket
 * changes; the block still carries no comment affordance of its own.
 *
 * The gutter (AC 7, AC 8) is a `data-line` attribute per row plus a stylesheet
 * `::before { content: attr(data-line) }` (src/styles.mjs's `.code-row`), never a
 * `<span>` of literal digit characters: generated content is not selectable and
 * never lands in a copy, which a sibling text node would. Each row is its own
 * `<span class="code-row">` -- real newline characters sit BETWEEN them, exactly
 * where they sat in the original text, never inside one -- so selecting and
 * copying the whole block yields the original bytes back (AC 8): no line-number
 * digits (they were never text nodes), no injected newlines (none were added,
 * only the ones already in `block.text`), and no diff signs (this block never
 * emits any -- ticket 05's diff half owns that).
 *
 * Line numbering (the non-diff half of AC 7; ticket 05 owns numbering a diff
 * row's new/old line) is decided by gutterStart below, which also owns the trust
 * boundary in front of it: a block resolved from an explicit `source.lines: [from,
 * to]` range starts counting at `from` -- src/resolve.mjs's sliceLines already
 * hands back exactly `to - from + 1` lines with no extra trailing blank one added,
 * so every row here gets its own real gutter number with no ambiguity, a
 * genuinely blank last line of the range included. A block that carries a
 * `startLine` (the section case) starts there. Anything else -- a whole-file
 * reference, a by-value block, a range whose `from` is not an integer -- starts at
 * line 1 and drops one
 * trailing empty row -- the artifact of the file's own trailing newline, the same
 * single-pop convention src/resolve.mjs's fileLines already uses to decide a
 * file's line COUNT -- while still emitting that trailing newline byte itself
 * (just outside any row's span, uncounted, exactly as a text editor shows no
 * phantom blank line number after a file's final newline either). */
function renderCodeBlock(block) {
  // The provenance (the language and the file it was cut from) is a caption
  // under the excerpt, as it is for a code item in a question's context: it
  // says where the code came from, never what kind of block this is.
  const source = [block.lang, sourceLabel(block.source)].filter(Boolean).map(escHtml).join(' · ');
  const body = block.error ? resolveErrorNote(block) : codeBody(block);
  return `
<section class="block code-block" data-block-id="${escAttr(block.id)}" data-block-kind="code">
  ${blockCardHead(block)}
  ${body}${source ? `<div class="context-caption">${source}</div>` : ''}
  ${cardDetails(block)}
</section>`;
}

/** The seam (ADR.md entry 65) hooks markdown into: given a fenced
 * block's raw text and its `lang` string, tokenize it through the exact same
 * highlightRows/TOKEN_CLASS a `kind: 'code'` block's body uses and return the
 * fence's whole `<pre><code>...</code></pre>` markup -- NEVER wrapped in a gutter
 * span that carries a `data-line` number, unlike codeBody below. A markdown fence
 * carries no `source.lines`, so there is no "file's real line number" AC 7
 * promises a `kind: 'code'` block; inventing a fake 1-based count for it would
 * misrepresent that promise rather than extend it (see src/markdown.mjs's
 * renderCode for the fuller argument). Dropping the gutter also keeps copy
 * fidelity trivial here the same way AC 8 keeps it for a real code block: nothing
 * but the original bytes, `tok-*` span tags, and (diff only, see below) a
 * fill-only row wrapper ever lands inside `<code>`.
 *
 * Ticket 05 widened this for `lang: 'diff'` only: a fenced diff still has no
 * `source.lines` and therefore still gets no gutter, but the add/remove FILL
 * (ADR 64) needs nothing but the diff's own hunk headers -- classifyDiffLines
 * reads those out of `text` directly, no `source.lines` involved -- so a fenced
 * diff reuses the exact same diffCodeBody row-wrapping this function's `kind:
 * 'code'` sibling (codeBody, below) uses, just with `gutter: false`: no
 * `data-line` attribute, no reserved gutter column (`.diff-flat`,
 * src/styles.mjs), but the same `.diff-add`/`.diff-del` fill class on the same
 * row. Every OTHER language is untouched -- still the bare `tok-*`-classed join,
 * inside `<code>`, exactly as before this ticket.
 *
 * A small language label (spec contract edit, 2026-08-09: a reader had no way to
 * tell a bare fence was JSON short of reading its contents, and the standalone
 * `kind: 'code'` block already names its language in the kicker) is the one piece
 * of chrome this widens the fence to carry, and only when `lang` names a grammar
 * this build actually vendored -- `grammarFor(lang)` truthy, the SAME test
 * highlightRows already makes to decide whether to tokenize at all, so "gets a
 * label" and "gets colour" are the same condition by construction, not two rules
 * that could drift. No lang, or a lang with no vendored grammar (an unrecognised
 * fence tag, or one whose name doesn't match a SUPPORTED_LANGUAGES entry
 * case-for-case -- grammarFor does no normalising, same as highlightRows), gets no
 * label and no wrapper at all: the return value is exactly `<pre><code>...` as it
 * has always been for those two cases, byte for byte.
 *
 * The label is generated content, not a text node: `<pre><code>` is left
 * completely alone (the block chrome rule -- "never inside `<code>`" -- forbids
 * touching it) and instead an outer `<div class="fence-lang" data-lang="...">`
 * wraps the whole `<pre>`, with `src/styles.mjs`'s `.fence-lang::before { content:
 * attr(data-lang) }` painting the name -- same technique AC 7's gutter already
 * uses for its line numbers (QUIRKS.md), and for the same reason: `content:` text
 * is never a selectable/copyable DOM node, so wrapping a fence in this div cannot
 * change what `<code>`'s own textContent is, which is what AC 8's copy-fidelity
 * promise actually rests on. The label sits on the WRAPPER rather than directly on
 * `<pre>` itself specifically because `.md-content pre` is `overflow-x: auto`
 * (long lines scroll, per spec, Out of Scope) -- an absolutely-positioned
 * pseudo-element whose containing block IS the scrolling element scrolls out of
 * view with it; one level up, on a plain non-scrolling wrapper, it stays
 * pinned in the corner regardless of how far the code beneath it has scrolled.
 * `data-lang` carries `lang` through escAttr: it is the fence's own info string,
 * caller-supplied file content, landing in a double-quoted HTML attribute.
 *
 * src/markdown.mjs cannot import this directly -- src/board.mjs already imports
 * both `renderBlock` from here and `mdToHtmlAndAnchors` from there (see board.mjs's
 * own comment on that existing circular edge), so a markdown.mjs -> render.mjs
 * import would close a second cycle through board.mjs. board.mjs is the one place
 * already sitting above both modules, so it is the one that wires this function
 * into mdToHtmlAndAnchors as a plain argument -- dependency injection standing in
 * for an import edge neither module can carry. That makes board.mjs the only
 * caller, and TOKEN_CLASS/highlightRows/flattenTokens above the only
 * tokenize-and-wrap implementation in the tree: a `kind: 'code'` block and a fence
 * inside markdown both bottom out here. */
export function highlightFenceHtml(text, lang, budget = null) {
  // `budget` is src/markdown.mjs's per-document allowance (MAX_DOC_HIGHLIGHT_CHARS
  // there), a `{ remaining }` counter this function spends. MAX_HIGHLIGHT_CHARS
  // bounds ONE call, which bounds nothing when a document holds a hundred
  // just-under-cap fences and each one is its own call, so the caller counts across
  // the whole document and hands the counter down.
  //
  // The counter is spent HERE, not by the caller, because only this side knows
  // whether the fence costs anything: a fence with no info string, or one naming a
  // language this build never vendored, does no tokenizer work at all. Charging
  // those bought nothing and silently stripped the colour off the next fence that
  // could have used the budget -- an 8 KB ```cobol dump paying for a ```javascript
  // fence's highlighting. Declining tokenization (out of budget) takes the same
  // branch an unvendored language takes -- rows, gutter, diff fill and bytes all
  // unchanged, colour dropped -- but keeps the language LABEL, which names a fact
  // about the fence that is still true.
  const grammar = grammarFor(lang);
  const affordable = !budget || text.length <= budget.remaining;
  const tokenize = affordable && willTokenize(text, grammar);
  if (tokenize && budget) budget.remaining -= text.length;
  const rows = highlightRows(text, tokenize ? grammar : undefined);
  const body = lang === 'diff' ? diffCodeBody(rows, classifyDiffLines(text), { gutter: false }) : rows.join('\n');
  const pre = `<pre><code>${body}</code></pre>`;
  if (!lang || !grammar) return pre;
  return `<div class="fence-lang" data-lang="${escAttr(lang)}">${pre}</div>`;
}

/** AC 7's diff half: a diff row's gutter number is never `block.source.lines` arithmetic
 * (that describes a byte range of the .diff FILE ITSELF, if the reference sliced
 * one -- meaningless as a line number in either file the diff *describes*). It
 * comes from walking the diff's own `@@ -oldStart,oldCount +newStart,newCount @@`
 * hunk headers, which is what this function does, independently of highlightRows /
 * Prism's own tokenization above (Prism's diff grammar groups same-prefix lines
 * into one token spanning several physical lines and has no idea what a hunk header
 * even means -- it just recognises 'coord' as *a* line shape. Line numbering needs
 * the actual arithmetic, not a token type, so it is done here, once, on the raw
 * text, in lockstep with `text.split('\n')` -- the exact same split highlightRows
 * performs internally, so index i here and row i there always describe the same
 * physical line).
 *
 * Returns one `{ kind, line }` per physical line of `text`: 'meta' with a null
 * line for a hunk header, a file header ('---'/'+++'/'diff --git'/'index ...') or
 * anything outside a hunk; 'add' numbered in the NEW file (AC 7); 'del' numbered
 * in the OLD file, which is AC 7's "falling back to the old number" -- a removed
 * row has no new-file line at all; 'context' numbered in the new file too, the one
 * convention chosen since this renderer has a single gutter column.
 *
 * WHAT COUNTS AS A HEADER is decided by hunk state, never by the line's own first
 * bytes, and that is the whole correctness argument here. A row's '+'/'-' prefix is
 * prepended to the FILE'S OWN BYTES, so a removed line whose content starts with
 * '--' arrives as '---...' and an added line starting with '++' arrives as '+++...'
 * -- indistinguishable, by spelling, from a file header. Testing the spelling first
 * (which this did) misread both as headers and set BOTH counters to null, so every
 * following row in the hunk silently lost its gutter number AND its diff-add/
 * diff-del tint. Trivially reachable: a '---' horizontal rule or YAML front matter
 * in any .md, a '--' comment in any .sql.
 *
 * So the hunk header's own declared counts are consumed instead: '@@ -a,b +c,d @@'
 * promises exactly `b` old-file lines and `d` new-file lines (a missing count is 1,
 * git's own default), a '-' row spends one old, a '+' row spends one new, a context
 * row spends one of each, and the hunk ENDS the moment both are spent. Inside a
 * hunk every row is content, header-shaped or not; outside one every row is 'meta',
 * which covers the preamble, '---'/'+++'/'diff --git'/'index', and equally the
 * extended headers nothing here enumerates (old mode/new mode/similarity index/
 * rename from-to/Binary files differ) -- they are meta because they are outside a
 * hunk, not because they were listed. Leaving hunk state at exhaustion is also what
 * keeps a PLAIN (non-git) multi-file diff correct: it has no 'diff --git' line to
 * fall back on, so its second file's '---'/'+++' pair can only be recognised as
 * headers by the first file's hunk already being finished.
 *
 * A '\' line ('\ No newline at end of file') is meta before any of that: it is a
 * line of neither file -- git's note ABOUT the preceding line -- so it takes no
 * gutter number and spends nothing. Treated as context it would take a number of
 * its own and advance both counters, pushing every row after it in the hunk off by
 * one (canonically: the '+three!' of a last-line edit rendering as line 4 of a
 * three-line file).
 *
 * A malformed diff still degrades rather than throwing: counts that overstate the
 * body leave the hunk open to the end of the text (today's behaviour), and a text
 * with no '@@' at all never enters a hunk, so every row reads 'meta' and no line
 * number is ever invented. */
function classifyDiffLines(text) {
  const HUNK = /^@@ -(\d+)(?:,(\d+))? \+(\d+)(?:,(\d+))? @@/;
  const out = [];
  let oldLine = 0;
  let newLine = 0;
  let oldLeft = 0;
  let newLeft = 0;
  let inHunk = false;
  for (const line of text.split('\n')) {
    if (line.startsWith('\\')) {
      out.push({ kind: 'meta', line: null }); // '\ No newline at end of file'
      continue;
    }
    // Checked ahead of the in-hunk branch so a truncated hunk (declared counts
    // larger than the body actually delivered) still resyncs at the next real
    // header. A hunk header can only be confused with content at column 0, and a
    // diff row's own prefix always occupies that column -- ' @@ ...', '+@@ ...' and
    // '-@@ ...' all fail this pattern -- so nothing inside a hunk can match it.
    const hunk = HUNK.exec(line);
    if (hunk) {
      oldLine = Number(hunk[1]);
      newLine = Number(hunk[3]);
      oldLeft = hunk[2] === undefined ? 1 : Number(hunk[2]);
      newLeft = hunk[4] === undefined ? 1 : Number(hunk[4]);
      inHunk = oldLeft > 0 || newLeft > 0; // '@@ -0,0 +1,3 @@' (a new file) has an empty old side
      out.push({ kind: 'meta', line: null });
      continue;
    }
    if (!inHunk) {
      out.push({ kind: 'meta', line: null }); // preamble, file/extended headers, between hunks
      continue;
    }
    if (line.startsWith('+')) { out.push({ kind: 'add', line: newLine }); newLine += 1; newLeft -= 1; }
    else if (line.startsWith('-')) { out.push({ kind: 'del', line: oldLine }); oldLine += 1; oldLeft -= 1; }
    else { out.push({ kind: 'context', line: newLine }); newLine += 1; oldLine += 1; newLeft -= 1; oldLeft -= 1; }
    if (oldLeft <= 0 && newLeft <= 0) inHunk = false;
  }
  return out;
}

/** Ticket 05's diff half of AC 7/8, built ON highlightRows/codeBody rather than
 * beside them: `rows` (the highlighted, per-line HTML) and `info` (the structural
 * kind/line-number per physical line, from classifyDiffLines above) are two
 * independent passes over the SAME `text.split('\n')`, so they line up index for
 * index -- row i's markup and info[i]'s classification always describe the same
 * physical line.
 *
 * `diff-add`/`diff-del` on `.code-row` are the ONLY colour this adds -- an
 * α-0.12 `--good`/`--critical` fill (ADR 64), never a `tok-*` class, which
 * TOKEN_CLASS's own diff entries (see above) make impossible by construction, not
 * merely by not calling this function for that. A 'meta'/'context' row gets no
 * fill class at all.
 *
 * `gutter` is the one thing that differs between this function's two callers.
 * codeBody (below, a `kind: 'code'` diff block) passes the default `true`: it has
 * real `source.lines`-adjacent hunk-header numbers to give (AC 7), so every row
 * carries `.code-row`'s full reserved-gutter-column treatment, blank cell and all
 * on a header row. highlightFenceHtml (above, a markdown diff fence) passes
 * `false`: a fence has no `source.lines` and never did (ADR 65), so it gets the
 * FILL (needs only the diff's own hunk headers, nothing file-position-shaped) but
 * not the gutter -- no `data-line` attribute, and `.diff-flat` (src/styles.mjs)
 * strips the reserved gutter column's padding so a fenced diff's rows sit flush
 * left like every other fence, rather than indented for a column that would never
 * show anything. One row-wrapping function, one shared shape, a boolean is the
 * whole difference -- not a second implementation. */
function diffCodeBody(rows, info, { gutter = true } = {}) {
  return rows.map((row, i) => {
    const { kind, line } = info[i] || { kind: 'meta', line: null };
    const classes = ['code-row'];
    if (!gutter) classes.push('diff-flat');
    if (kind === 'add') classes.push('diff-add');
    else if (kind === 'del') classes.push('diff-del');
    // A header/hunk row (AC 7's "not a source line") gets no `data-line` attribute
    // at all, rather than an empty one -- `attr(data-line)` on a missing attribute
    // already renders as '' (a blank gutter cell), so this is the same visible
    // result with no attribute noise on a header row's markup. A fence (gutter:
    // false) never gets one either, regardless of `line` -- it has no gutter
    // column to fill in the first place.
    const dataLine = gutter && line != null ? ` data-line="${line}"` : '';
    return `<span class="${classes.join(' ')}"${dataLine}>${row}</span>`;
  }).join('\n');
}

/** The gutter's first line number, and the trust boundary in front of it.
 *
 * `block.source` is stored VERBATIM by src/board.mjs (`source: raw.source ?? null`),
 * so everything on it is caller-supplied bytes, not a validated shape -- and
 * src/resolve.mjs only validates `lines` in the `else if (ref.lines)` arm of an
 * if/else whose first arm is `ref.section`. A reference carrying BOTH selectors
 * therefore resolves through the section branch with `lines` never checked and no
 * `error` set at all: the block looks perfectly healthy, and `source.lines[0]`
 * arrives here as whatever the caller wrote. It used to be interpolated straight
 * into `data-line="..."` -- the one value in that template that was not escaped,
 * where every sibling goes through escAttr/escHtml -- which put live markup on the
 * page out of an attribute, once per row.
 *
 * Hence Number.isInteger, not just escaping. Escaping alone leaves an inert but
 * nonsense gutter rendered through `::before { content: attr(data-line) }`;
 * validating alone leaves the next caller that reaches this attribute exposed. A
 * value that is not an integer is not a line number, so the block is simply not an
 * explicitly-ranged one and numbers from 1 like any whole-file block.
 *
 * `block.startLine` is the section case (a block resolved by `section` has
 * `source.section` and no `source.lines`, so it used to take the "starts at line 1"
 * branch and number a section beginning at file line 6 as though it began at 1 -- a
 * reviewer citing a gutter number was five off). It is read off the BLOCK rather
 * than off `block.source` deliberately: src/board.mjs builds a code block from an
 * explicit field list, so a normalised block field cannot be forged by a caller the
 * way anything under `source` can. src/resolve.mjs reports it on every successful
 * resolution (`sliceSection` returns `startLine`, 1-based, and `resolveRef` passes it
 * on) and src/board.mjs copies it onto the block; a caller of renderBlock may also
 * supply one directly, and the same integer check guards it either way. */
function gutterStart(block) {
  const ranged = block.source && Array.isArray(block.source.lines) && Number.isInteger(block.source.lines[0]);
  if (ranged) return { start: block.source.lines[0], hasExplicitRange: true };
  if (Number.isInteger(block.startLine)) return { start: block.startLine, hasExplicitRange: false };
  return { start: 1, hasExplicitRange: false };
}

function codeBody(block) {
  const text = String(block.text ?? '');
  const rows = highlightRows(text, grammarFor(block.lang));
  const isDiff = block.lang === 'diff';
  const info = isDiff ? classifyDiffLines(text) : null;

  // `hasExplicitRange` stays tied to `source.lines` alone: it is src/resolve.mjs's
  // sliceLines specifically that hands back exactly `to - from + 1` lines with no
  // trailing blank added, which is what makes suppressing the trailing-newline pop
  // correct there. A section slice has no such guarantee, so it keeps the ordinary
  // single-pop convention along with every whole-file and by-value block.
  const { start: startLine, hasExplicitRange } = gutterStart(block);
  let trailingNewline = false;
  if (!hasExplicitRange && rows.length > 1 && rows[rows.length - 1] === '') {
    rows.pop();
    if (info) info.pop();
    trailingNewline = true;
  }

  let numbered;
  if (isDiff) {
    numbered = diffCodeBody(rows, info);
  } else {
    numbered = rows.map((row, i) => `<span class="code-row" data-line="${escAttr(startLine + i)}">${row}</span>`).join('\n');
  }

  // 'code-diff' (AC 5): overrides '.code-block pre code's own --code-base default
  // by specificity alone (src/styles.mjs) -- syntax colour "drops to --code-ink"
  // for a diff block specifically, never for an ordinary highlighted one.
  const codeClass = isDiff ? ' class="code-diff"' : '';
  return withCopyButtons(`<pre><code${codeClass}>${numbered}${trailingNewline ? '\n' : ''}</code></pre>`);
}

// --- the stage postMessage channel ------------------------------------
//
// The message tables, origin/identity rules and shape-validation rules are in
// PROTOCOL.md, "Stage postMessage channel". src/ui.mjs holds the parent half of
// this channel; STAGE_SCRIPT below is the stage half.
//
// The two rules to know before editing either side:
//
//   - The frame carries `sandbox="allow-scripts"` and NOT `allow-same-origin`,
//     so its origin is opaque and the parent cannot reach into it at all. Adding
//     `allow-same-origin` back to a `srcdoc` frame keeps the embedder's origin,
//     which would let agent-supplied `block.html` run first-party at the
//     daemon's origin, read the parent document, and answer another agent's
//     blocked `ask()`. test/check-stage-isolation.mjs proves it stays opaque.
//   - Every message is stage-authored input. Both sides validate identity
//     (`event.source`, which the browser stamps and no script can forge) and
//     then every field's type, before acting.
//
// And one decision that reads as a gap: there is deliberately NO 'select'
// message. A message that could pick an option is the agent answering its own
// question, and it cannot be guarded, only removed -- any stage's script can
// forge one directly on this channel's fixed public marker. An option's stage
// is instead `pointer-events: none` inside a '.choice-variant' card, so a real
// click lands on the card in the parent document. ADR.md entry 78 carries the two
// attack paths in full.

/** The stage's hover-highlight color -- a literal hex, deliberately NOT a CSS
 * custom property. This srcdoc document is sandboxed and its stylesheet
 * (ensureHoverStyle, below) is the one this file's header comment and
 * QUIRKS.md ("Two stylesheets, one palette") describe as never reachable from
 * the page's own tokens -- but a custom property is exactly the mechanism
 * that WOULD reach through that isolation regardless: custom properties
 * inherit, so any ancestor in agent-authored HTML that itself declares
 * `--accent` (its own brand color, or deliberately) wins over a `:root`
 * rule in this same document, with no specificity contest -- `!important`
 * on `outline` protects the `outline` declaration, not the `var()` it
 * substitutes. Measured in real Chrome: a
 * block under `style="--accent: transparent"` rendered the hover outline
 * `rgba(0, 0, 0, 0)` -- invisible -- and this outline is the ONLY
 * per-element targeting feedback the stage gives, so a reviewer could be led
 * to anchor a comment to an element they never saw highlighted. A literal is
 * the one value untrusted content in the same document cannot override.
 * This file's stage stylesheet is
 * exempt from the "no raw literal outside a token block" rule for exactly
 * this reason -- see test/check-pure.mjs, which asserts the isolation
 * property this comment describes (no custom property at all) rather than
 * merely "some hex is present".
 *
 * Pinned to --accent's LIGHT value, which is not a typo and not the palette
 * this file's document belongs to. The stage renders on `--stage-bg`, and
 * that token is now TWO values (src/styles.mjs): a neutral artboard per
 * palette, '#c3c6cd' dark and '#e6e8ee' light, since a mock owns its own
 * background and this surface is only what shows through one that paints
 * none. So the old justification for one literal ("the stage is white in both
 * palettes, so this outline is theme-independent") is gone -- what replaces it
 * is arithmetic, not a premise: both artboards are light neutrals (they have
 * to be: the stage's frame is `color-scheme: light` in both themes, so a srcdoc
 * that paints no background renders the UA's light-scheme ink on them, black
 * text and the #0000ee link blue, whatever the board's theme), and one mid-blue
 * clears the 3:1 WCAG floor for non-text UI on both.
 * The light accent measures 3.89:1 on the dark palette's artboard and 5.43:1
 * on the light one; the DARK accent measures 1.52:1 and 2.13:1, i.e. the same
 * colour that used to sit at 2.61:1 on white is still the wrong one, and now
 * fails on both surfaces rather than on one. Two hexes plumbed through the
 * parent's 'mode' postMessage would also work and remains
 * open; one literal that clears the bar on both is less machinery, and the
 * surfaces were chosen far enough apart in luminance to leave it room.
 * test/check-pure.mjs asserts the premise (the two --stage-bg values differ,
 * per palette), the requirement (contrast >= 3:1 against EACH of them) and the
 * drift guard (equality with --accent's light value) separately, so a palette
 * change that breaks any one of the three fails on the one it broke. */
export const STAGE_ACCENT_HEX = '#3251c9';

/** The stage-side half of the postMessage protocol above, inlined into every
 * html block's `srcdoc` (see renderHtmlBlock below), alongside whatever the
 * mock itself supplies. `buildSteps`/`stepsToPath`/`pathToSteps`/`resolveSteps`
 * are embedded via `.toString()` -- the exact same binding technique
 * src/ui.mjs already uses for `composeHint` (see that file's own comment on
 * why: dependency-free pure functions can be spliced in verbatim rather than
 * hand-copied a second time, which is what "single-source discipline"
 * requires here). Placed AFTER the mock's own
 * markup in the `srcdoc` string (renderHtmlBlock, below) rather than before
 * it: every listener here is attached to `document.body` itself (delegation),
 * which needs `document.body` to already exist and works regardless of
 * whether the mock's own content was added before or after this script runs --
 * see test/dom-stand-in.mjs's `runInlineScripts` for why this placement
 * matters for a real browser, not just this stand-in.
 *
 * `page` is what the stage's round was named, or null: a named round's stage carries the
 * kit's own script inside this one (src/kit.mjs's kitClient), and no other stage does. */
// Exported so test/check-pure.mjs and test/check-stage-isolation.mjs
// can inspect and execute this exact string -- the same reason `ui` is exported
// from src/ui.mjs. Behavioural checks (test/check-click.mjs and friends) already
// run it for real, inside a rendered board's srcdoc, through test/dom-stand-in.mjs;
// this export is what lets a check assert STRUCTURAL properties of the one real
// copy (e.g. "the hover style is injected lazily, gated on comment mode actually
// turning on") without parsing it back out of a rendered page's escaped HTML
// attribute.

export function stageAgentScript(page = null) {
  return `<script>(function () {
  var CB = 'cb-stage';
  var HOVER_CLASS = 'cb-anchor-hover';
  // Applied instead of HOVER_CLASS to
  // an element whose own ref is already in 'sentRefs' below -- the stage-side
  // half of the same de-affordance src/ui.mjs applies page-side via its own
  // .cb-anchor-sent (same class name, by the convention QUIRKS.md "Two
  // stylesheets, one palette" already documents for HOVER_CLASS -- two
  // separate documents, one name).
  var SENT_CLASS = 'cb-anchor-sent';
  var answered = false;
  var commentMode = false;
  var hovered = null;
  var styleInjected = false;
  // The dom refs (this block's own, index-chain form -- stepsToPath's output)
  // that already carry a SENT comment, as told by the parent's 'mode' message
  // below. The stage cannot know this on its own: 'sent' is a fact about
  // board.comments, which lives only in the parent document (the stage's
  // isolation -- this document never sees the board JSON at all).
  var sentRefs = [];
  // What of a graph carries a sent comment, as '{ ref, text }': the words of a node, or none
  // for the whole of it. Every node of a graph shares its 'ref', which is in no 'sentRefs'.
  var sentNodes = [];
  // The seconds of this block's videos that already carry a SENT comment, as
  // '{ ref, time }' pairs from the same 'mode' message. A video comment's
  // second is part of its anchor (src/anchor.mjs's findPendingCommentForAnchor),
  // so a video is marked sent only while it shows one of these seconds; a timed
  // ref is never in 'sentRefs', or the whole video would read as done.
  var sentTimes = [];
  // The videos whose native controls comment mode took away (holdVideoControls
  // below), to give back when it ends.
  var heldControls = [];
  // The MutationObserver that takes the controls a video gains while comment
  // mode is on, or null while it is off.
  var controlsWatch = null;
  // The ref of 'hovered', kept so a video's second moving under a resting
  // pointer can re-mark it without walking the tree again.
  var hoveredRef = null;
  var hoveredHit = null;
  // The board's own top chrome band, as last reported by the parent's 'band'
  // message (applyBand below). Kept because an in-page anchor has to land
  // BELOW that band rather than under it (scrollToAnchor) -- one measurement,
  // taken once by the side that can see its own chrome, used for both the
  // padding and the anchor offset, so the two can never disagree.
  var bandTop = 0;

  var buildSteps = ${buildSteps.toString()};
  var stepsToPath = ${stepsToPath.toString()};
  var ringForAMoment = ${ringForAMoment.toString()};
  var pathToSteps = ${pathToSteps.toString()};
  var resolveSteps = ${resolveSteps.toString()};
  var videoIdentity = ${videoIdentity.toString()};
  var videoSecond = ${videoSecond.toString()};
  var sectionAt = ${sectionAt.toString()};
  var pairHeadings = ${pairHeadings.toString()};
  var partWords = ${partWords.toString()};
  var saidWords = ${saidWords.toString()};
  var GRAPH_NODE = ${JSON.stringify(GRAPH_NODE)};
  var graphNodeAt = ${graphNodeAt.toString()};
  var graphNodeText = ${graphNodeText.toString()};

  var kit = null;
  // The source of each diagram the library drew over, by its element (stageMermaidPrelude).
  var sources = window.__cbSources || new WeakMap();
  function isDiagram(el) {
    var first = sources.has(el) && el.firstElementChild;
    return (!!first && first.tagName.toLowerCase() === 'svg') || (!!el.matches && el.matches('pre.mermaid'));
  }
  /** An element and its words as the page was sent, whatever the kit or the diagram library has
   * since put in it: a comment's path and hint are read back against the stored html. What is
   * drawn in a diagram stands for the diagram's own element. */
  function sentNode(el) {
    if (kit) return el ? kit.node(el) : el;
    var out = el;
    for (var n = el; n && n !== document.body; n = n.parentElement) if (isDiagram(n)) out = n;
    return out;
  }
  function sentText(el) {
    if (kit) return kit.text(el);
    if (sources.has(el)) return sources.get(el);
    if (el.nodeType === 3) return el.textContent;
    if (el.nodeType !== 1) return '';
    return el.querySelector('[data-processed]') ? [].map.call(el.childNodes, sentText).join('') : el.textContent;
  }
  /** What partWords reads of this page, as it was sent (sentText). */
  function wordsIn(n) {
    if (n.nodeType === 3) return n.textContent;
    if (n.nodeType !== 1 || /^(script|style|template|noscript)$/i.test(n.tagName) || (kit && kit.made(n))) return null;
    return (kit ? kit.draws(n) : sources.has(n)) ? [sentText(n)] : n.childNodes;
  }
  /** For a diagram's own element, the words of the node 'hit' stands in, '' off every node; null
   * for any other element. */
  function graph(el, hit) {
    return (kit ? kit.draws(el) : !!el.matches && el.matches('.mermaid')) ? graphNodeText(el, hit) : null;
  }
  /** Whether 'text', a node's words as a comment keeps them, cut short with an ellipsis where
   * they are long, are those of the node reading 'words'. */
  function saysNode(words, text) {
    return words === text || (text.slice(-1) === '…' && words.indexOf(text.slice(0, -1)) === 0);
  }
  /** The node of the graph 'el' that says 'text', or null. */
  function nodeOf(el, text) {
    if (!el || graph(el, el) === null) return null;
    return [].filter.call(el.querySelectorAll(GRAPH_NODE), function (n) { return saysNode(graph(el, n), text); })[0] || null;
  }
  /** In the heading of a kit row, where a press opens the row and comments on nothing. */
  function inRowHeading(el) {
    var heading = kit && el && el.closest ? el.closest('summary') : null;
    return !!heading && heading.parentElement.classList.contains('row');
  }
  function stepsTo(el) { return kit ? kit.steps(el) : buildSteps(document.body, el); }

  function post(msg) {
    try {
      var out = { cb: CB };
      for (var k in msg) if (Object.prototype.hasOwnProperty.call(msg, k)) out[k] = msg[k];
      window.parent.postMessage(out, '*');
    } catch (e) { /* no parent reachable -- nothing to anchor to */ }
  }

  /** Top-up, not add (ADR.md entry 59): 'top'/'bottom' are the
   * board's OWN chrome bands, never simply written -- padding-top/-bottom
   * become the LARGER of this document's own CURRENT cascade padding and
   * whatever the board just reported, so an artifact that already cleared the
   * band on its own keeps its own number untouched and one that
   * pads nothing gets exactly the band. Padding only, on
   * 'document.body' itself -- no background, colour or border is ever set
   * here.
   *
   * "Own" is read FRESH on every call, never cached from the first one --
   * clear this document's own previous inline write before measuring, so the
   * read reflects the artifact's live stylesheet cascade rather than an
   * earlier call's own number. A once-only baseline (this function's first
   * cut) gets this wrong in both directions the moment the artifact's own
   * padding is RESPONSIVE (a media query, say: 12px narrow, 64px past
   * 900px) -- a baseline captured narrow stays 12 forever even once the
   * reader widens past 900px and the artifact's own CSS asks for 64
   * (silently under-cleared), and a
   * baseline captured wide pins the artifact at 64px on a phone width where
   * its own CSS asks for 12 (over-cleared, permanently, for the rest of the
   * session). Clearing before every read is what keeps the artifact's own
   * responsive rules authoritative instead of frozen at whatever they were on
   * first contact -- and it defeats compounding the same way the once-only
   * capture did, since each call starts from the artifact's own true cascade
   * value, never from a previous 'band' call's inline write.
   *
   * getComputedStyle is feature-detected exactly like every other real-layout
   * read in this repo (QUIRKS.md "The stand-in has no layout"): unsupported or
   * unreadable leaves the reading at 0, which is the same answer a genuinely
   * unpadded artifact would give.
   *
   * ponytail: this pads 'document.body' unconditionally, which is correct for
   * a document that scrolls as a whole (the shape SKILL.md's own "a top
   * padding on its own body" convention already assumed, and the common
   * case). It is wrong for the artifact shape this file's own design comment
   * records above ("The thing that scrolls a rendered artifact is often not
   * its document" -- a fixed sidebar beside a 'height: 100vh' pane, measured
   * in Chrome 151): there, body padding pushes the 100vh pane down by exactly
   * the padding amount, its own bottom falls out of the frame, and the
   * artifact gains a body scrollbar it never had while the fixed sidebar
   * stays put -- worse than unpadded. The ceiling is not lifted here: a
   * static "does the document currently scroll" check
   * ('document.scrollingElement.scrollHeight <= clientHeight') cannot tell
   * that shape apart from an ordinary SHORT artifact that fits one screen and
   * still needs the top clearance -- both read true before any band is ever
   * applied, and wrongly skipping the far more common short-artifact case
   * would trade a rare regression for a common one (criterion 1 failing on
   * exactly the simplest artifacts). The real upgrade path is a signal this
   * function does not have yet -- an artifact that opts itself out, or a
   * shape test sturdier than a single geometry snapshot -- not a guess from
   * one number. */
  // A frame the board draws whole has nothing to scroll down to, yet a
  // classic scrollbar raised while its box was still short stays up after
  // the box grows: Chrome keeps a bar the content would overflow without,
  // and a picture scaled to the frame's width is that content, so the
  // stage reports the picture at the narrower width and draws it beside an
  // empty bar. Told it is drawn whole, the stage raises no vertical bar at
  // all, and measures and draws at its full width. A sideways bar is left
  // alone. The mock's own inline value is put back when it is not whole. A
  // switch that moved the bar reports again; one that moved nothing has
  // nothing new to report.
  var ownOverflowY = null;
  function applyWhole(whole) {
    var root = document.documentElement;
    if (!root) return;
    var width = root.clientWidth;
    if (whole && ownOverflowY === null) {
      ownOverflowY = root.style.overflowY;
      root.style.overflowY = 'hidden';
    } else if (!whole && ownOverflowY !== null) {
      root.style.overflowY = ownOverflowY;
      ownOverflowY = null;
    } else {
      return;
    }
    if (root.clientWidth !== width) reportHeightAfterLayout();
  }

  function applyBand(top, bottom) {
    bandTop = top;
    if (!document.body) return;
    document.body.style.paddingTop = '';
    document.body.style.paddingBottom = '';
    var ownTop = 0;
    var ownBottom = 0;
    try {
      if (typeof getComputedStyle === 'function') {
        var cs = getComputedStyle(document.body);
        var parsedTop = parseFloat(cs.getPropertyValue('padding-top'));
        var parsedBottom = parseFloat(cs.getPropertyValue('padding-bottom'));
        if (isFinite(parsedTop)) ownTop = parsedTop;
        if (isFinite(parsedBottom)) ownBottom = parsedBottom;
      }
    } catch (e) { /* no computed style reachable -- treat the artifact as padding nothing */ }
    document.body.style.paddingTop = Math.max(ownTop, top) + 'px';
    document.body.style.paddingBottom = Math.max(ownBottom, bottom) + 'px';
  }

  // Discoverability CSS, applied inside THIS document only -- see QUIRKS.md
  // "Two stylesheets, one palette": the outer page's tokens deliberately do
  // not reach in here (isolation is the point), so this injected stylesheet
  // is a literal hex (STAGE_ACCENT_HEX's own comment, above, explains why a
  // custom property would defeat that isolation rather than merely being
  // redundant with it, and why it tracks --accent's LIGHT value: the stage's
  // artboard is a light neutral in BOTH palettes -- two different ones -- and
  // this one hex clears 3:1 on each). Injected
  // LAZILY (only once comment mode has
  // genuinely turned on at least once) rather than unconditionally at script
  // start -- a read-only archive never sends 'mode' with commentMode true at
  // all, so its stage document never gains this stylesheet, matching this
  // ticket's unchanged behavioural contract (test/check-archive.mjs: "no
  // hover stylesheet is even injected" in a read-only archive).
  function ensureHoverStyle() {
    if (styleInjected) return;
    styleInjected = true;
    try {
      var style = document.createElement('style');
      // A SENT_CLASS rule alongside the
      // ordinary hover one. The hover rule's colour is STAGE_ACCENT_HEX, kept in
      // step with src/styles.mjs by hand (QUIRKS.md "Two stylesheets, one
      // palette") because this stylesheet cannot reach the page's tokens -- one
      // value for both palettes, since it clears 3:1 on either artboard; the
      // SENT_CLASS rule needs no colour of its own, only a cursor, so it adds
      // nothing new to keep in step. No outline at all (not even 'none' -- there
      // is simply no rule adding one), so an already-sent element reads as inert
      // rather than as a differently-styled target.
      style.textContent = '.' + HOVER_CLASS + ' { outline: 2px solid ${STAGE_ACCENT_HEX} !important; outline-offset: 2px; cursor: pointer !important; } '
        + '[tabindex]:focus-visible { outline: 2px solid ${STAGE_ACCENT_HEX}; outline-offset: 2px; } '
        + '.' + SENT_CLASS + ' { cursor: not-allowed !important; } '
        + 'body { cursor: default; }';
      (document.head || document.body).appendChild(style);
    } catch (e) { /* no hover highlight; the click below still anchors */ }
  }

  function clearHover() {
    if (hovered && hovered.classList) {
      hovered.classList.remove(HOVER_CLASS);
      hovered.classList.remove(SENT_CLASS);
    }
    hovered = null;
    hoveredRef = null;
    hoveredHit = null;
  }

  function isVideo(el) {
    return !!el && el.nodeType === 1 && String(el.tagName).toLowerCase() === 'video';
  }

  /** Whether a click on 'el' (at 'ref') would name an anchor that already
   * carries a sent comment: the anchor src/ui.mjs's handleStageClick builds
   * from this click, matched the way its isSentAnchor matches it. A video
   * showing a second is that second's anchor; anything else, or a video
   * showing no valid second, is its bare ref. */
  function isSentTarget(el, ref, hit) {
    if (ref === null) return false;
    var node = graph(el, hit);
    if (node !== null) return sentNodes.some(function (s) { return s.ref === ref && saysNode(node, s.text); });
    var second = isVideo(el) ? videoSecond(el.currentTime) : null;
    if (second === null) return sentRefs.indexOf(ref) !== -1;
    for (var i = 0; i < sentTimes.length; i++) {
      if (sentTimes[i].ref === ref && sentTimes[i].time === second) return true;
    }
    return false;
  }

  function markHovered() {
    if (!hovered || !hovered.classList) return;
    var sent = isSentTarget(hovered, hoveredRef, hoveredHit);
    hovered.classList.remove(sent ? HOVER_CLASS : SENT_CLASS);
    hovered.classList.add(sent ? SENT_CLASS : HOVER_CLASS);
  }

  document.body.addEventListener('mouseover', function (ev) {
    if (!commentMode) return;
    var el = sentNode(ev.target);
    clearHover();
    if (!el || el.nodeType !== 1 || !el.classList || inRowHeading(el) || isEmptySpot(el, ev.target)) return;
    hovered = el;
    hoveredHit = ev.target;
    var steps = stepsTo(el);
    var ref = (steps && steps.length) ? stepsToPath(steps) : null;
    hoveredRef = ref;
    // The VISIBILITY half only: an element whose own ref already carries a SENT
    // comment is de-affordanced (SENT_CLASS) rather than marked as an ordinary
    // target (HOVER_CLASS), while the click handler below still posts 'click'
    // unconditionally. "Clicking it does nothing" is enforced on the other side
    // of the channel (src/ui.mjs's handleStageClick calls isSentAnchor before
    // ever opening a form), which is the side that holds board.comments and can
    // tell a resolved sent comment from a stale ref this document has no way to
    // distinguish on its own.
    markHovered();
    post({ type: 'hover', ref: ref, tag: el.tagName, text: sentText(el) });
  });
  // A hovered video's second moves under a resting pointer when it plays
  // (autoplay or the stage's script), and whether that second is already sent
  // moves with it. The browser fires 'timeupdate' as it moves; it does not
  // bubble, so this listens in the capture phase.
  document.addEventListener('timeupdate', function (ev) {
    if (commentMode && hovered && ev.target === hovered) markHovered();
  }, true);
  document.body.addEventListener('mouseout', function () {
    clearHover();
    post({ type: 'hover', ref: null, tag: null, text: null });
  });

  // --- links: the board handles them, this frame never navigates (ADR 113) ---

  /** The '<a href>' a click landed on or inside, or null. 'closest', not
   * 'ev.target' itself: a click on the '<code>' inside a link is a click on
   * the link as far as the browser's own default action is concerned, and
   * this has to see exactly what that default would have followed. */
  function linkTarget(el) {
    if (!el || el.nodeType !== 1 || typeof el.closest !== 'function') return null;
    return el.closest('a[href]');
  }

  /** The element a fragment names, looked up by attribute rather than by
   * 'getElementById' or a '#id' selector. The rule test/check-archive-ids.mjs
   * enforces on every client script is "never look an id up bare, qualify it
   * with the tag src/render.mjs emits" -- and here there is no tag to qualify
   * with, since a fragment may legitimately name any element in an artifact
   * nobody in this repo wrote. The attribute form is the same lookup with the
   * same tree-order answer a browser's own fragment navigation would give,
   * without reintroducing the shape that rule exists to keep out.
   *
   * ponytail: an id carrying a double quote is refused rather than escaped, so
   * an anchor naming one never scrolls at all. The escape would have to be
   * spelled inside this script's own template literal, where a backslash is
   * not a backslash, and a fragment naming nothing simply scrolls nothing. The
   * upgrade path, if an artifact ever ships such an id, is to find the target
   * by walking this document's elements and comparing 'id' as a plain string,
   * which needs no selector escaping anywhere. */
  function elementWithId(id) {
    if (id.indexOf('"') !== -1) return null;
    try { return document.querySelector('[id="' + id + '"]'); } catch (e) { return null; }
  }

  /** An in-page anchor: put the target where the reviewer can read it, with no
   * navigation of any kind.
   *
   * WHICH element scrolls is not knowable up front: an app-shell artifact
   * scrolls an inner pane and its document never moves (onScroll's own comment
   * below), and the 'scroller' this script remembers is only known once
   * something has already scrolled, while a table-of-contents link is exactly
   * the click that comes first. So the boxes are found from this document's
   * own geometry at the click (frameScrollBoxes, below), innermost first, and
   * each is moved by its OWN 'scrollTo' (scrollBoxTo).
   *
   * Never 'scrollIntoView'. Measured in Chrome 154
   * (test/browser-check-stage-fold.mjs): a frame's scroll-into-view does not
   * stop at the frame. It carries on into the board, through the opaque-origin
   * boundary, and scrolls the board until the frame's top meets the window's:
   * a second scroll the reader did not ask for, which leaves the target under
   * the board's sticky header. A box's own 'scrollTo' moves that box and
   * nothing past it.
   *
   * On a page board the board's header floats OVER the top of this frame
   * (ADR 59), so a target aligned to a box's top edge would land under it.
   * Each box puts the target 'bandTop' below its visible top: the band the
   * parent last reported, never a number invented here.
   *
   * A fragment naming nothing ('#', '#top', a stale id) scrolls nothing. The
   * click is cancelled either way, so it can never reach the blocked page.
   *
   * A frame with nothing of its own to scroll hands the move to the board
   * instead: a stage that fits its content, or one opened by Show full height,
   * shows the whole document, so the only thing that can bring its target into
   * view is the BOARD scrolling (ADR 119). This document cannot see the board,
   * so it says where the target sits in its own viewport ('link' with 'top' and
   * no 'url') and src/ui.mjs's handleStageAnchor decides how far the board
   * moves. It does not also scroll itself: there is nothing here to move.
   *
   * A frame that does scroll still tells the board where the target ended up
   * ('top' as above, plus 'scrolled: true'). Off a page board no band reaches
   * this frame, so the target lands at the frame's own top, and the reader may
   * have scrolled that top above the window or under the board's sticky
   * header. A target near the document's end stops lower, where this frame's
   * scroll runs out, which may be past the window's bottom edge. This document
   * cannot see either edge of the window. The board can: it stays still when
   * the target landed in its visible band, from '--head-clear' under the
   * window top to '--head-clear' above the window bottom (window.innerHeight
   * less '--head-clear'), and otherwise moves once, bringing the target to
   * '--head-clear' under the top. The frame's move and the board's add up to
   * one, and neither box scrolls twice. */
  function scrollToAnchor(id) {
    if (!id) return;
    var el = elementWithId(id);
    if (!el) {
      // A percent-encoded fragment ('#%C3%B6versikt') names an id stored
      // decoded, which is how a browser matches one too.
      try { el = elementWithId(decodeURIComponent(id)); } catch (e) { /* malformed escape: no such target */ }
    }
    if (!el) return;
    if (kit && reveal(el)) onceGrown(function () { bringToTop(el, 'smooth'); });
    else bringToTop(el, 'smooth');
  }

  function bringToTop(el, behavior, picture) {
    if (typeof el.getBoundingClientRect !== 'function') return;
    var box = el.getBoundingClientRect();
    if (!box || !isFinite(box.top)) return;
    var boxes = frameScrollBoxes(el);
    var answer = picture === undefined ? {} : { picture: picture };
    if (!boxes.length) { post(Object.assign({ type: 'link', top: box.top }, answer)); return; }
    // An inner pane first brings the target to its own top, then each box
    // around it takes it the rest of the way, by what is left after the moves
    // before it: the walk the browser's own scroll-into-view makes, stopped at
    // this frame's edge.
    post(Object.assign({ type: 'link', top: bringTo(boxes, box.top, behavior), scrolled: true }, answer));
  }

  /** Scrolls 'boxes', innermost first, so a point 'top' down this frame's viewport comes to
   * the top, and returns how far down it is left. */
  function bringTo(boxes, top, behavior) {
    var moved = 0;
    for (var i = 0; i < boxes.length; i++) moved += scrollBoxTo(boxes[i], top - moved, behavior);
    return top - moved;
  }

  /** Opens what 'el' is folded into, and answers whether anything was closed. */
  function reveal(el) {
    if (kit) return kit.reveal(el).length > 0;
    for (var up = el.parentElement; up; up = up.parentElement) if (up.tagName === 'DETAILS') up.open = true;
    return false;
  }

  /** Runs 'then' once the board has given this frame the height it asks for now, or has not. */
  function onceGrown(then) {
    var late = setTimeout(grown, 400);
    function grown() {
      clearTimeout(late);
      window.removeEventListener('resize', grown);
      then();
    }
    window.addEventListener('resize', grown);
    reportHeight();
  }

  /** The element a press on its name asks for: whatever it is folded into opened, then the
   * walk an in-page anchor takes, at once, since the board may ask again as things settle. */
  function showPicture(ref, ring, id) {
    var el = resolveRef(ref);
    if (!el) return;
    reveal(el);
    if (ring) ringForAMoment(el, '-3px');
    bringToTop(el, 'instant', id);
  }

  /** The boxes inside this frame that can scroll vertically toward 'el',
   * innermost first, empty when none can. Asked of this document's own
   * geometry rather than told by the board, because only this side can see an
   * app-shell's inner pane: a mock whose '100vh' main pane scrolls on its own
   * fits its frame exactly and still has somewhere to go.
   *
   * Each ancestor of 'el' that holds more than it shows AND is a scroll box
   * ('overflow-y' anything but visible or clip): a box whose content simply
   * spills out visibly has nowhere to scroll it. Then the frame's own viewport
   * (the scrolling element), when the document reaches past the frame's
   * height: a folded stage, a page board, and a stage whose growth has not
   * landed yet. 1px of slack each, since a box fitted to a rounded-up
   * measurement can still read a pixel over. Without a computed style (the DOM
   * stand-in has none for an inner element) no ancestor counts, the same answer
   * as an artifact with no inner pane. */
  function frameScrollBoxes(el) {
    var boxes = [];
    var root = document.scrollingElement || document.documentElement;
    for (var a = el.parentElement; a && a !== document.documentElement; a = a.parentElement) {
      if (a !== root && scrollsInside(a)) boxes.push(a);
    }
    if (root && root.scrollHeight - root.clientHeight > 1) boxes.push(root);
    return boxes;
  }

  function scrollsInside(el) {
    if (typeof getComputedStyle !== 'function' || !(el.scrollHeight - el.clientHeight > 1)) return false;
    var oy = '';
    try { oy = getComputedStyle(el).getPropertyValue('overflow-y'); } catch (e) { /* unreadable: not a scroll box */ }
    return oy === 'auto' || oy === 'scroll' || oy === 'hidden' || oy === 'overlay';
  }

  /** Scroll 'box' so a point 'top' down this frame's viewport lands 'bandTop'
   * below the box's visible top, as far as the box can scroll, and return how
   * far it moves. The viewport's visible top is 0; any other box's is its
   * border edge plus its top border. Only the vertical offset is written, so a
   * wide mock keeps its sideways scroll. Rounded down to a whole pixel, so the
   * target never sits a fraction above 'bandTop', and so what this returns is
   * where the browser actually stops. Feature-detected with 'scrollTop' as the
   * floor, the same shape as scrollTo below. */
  function scrollBoxTo(box, top, behavior) {
    var root = document.scrollingElement || document.documentElement;
    var visibleTop = 0;
    if (box !== root) visibleTop = box.getBoundingClientRect().top + (box.clientTop || 0);
    var from = box.scrollTop || 0;
    var max = Math.max(0, box.scrollHeight - box.clientHeight);
    var to = Math.floor(Math.min(max, Math.max(0, from + top - visibleTop - bandTop)));
    if (typeof box.scrollTo === 'function') {
      try {
        box.scrollTo({ top: to, behavior: behavior });
        return to - from;
      } catch (e) { /* no options form: the floor below */ }
    }
    box.scrollTop = to;
    return to - from;
  }

  /** A link the reviewer clicked with comment mode off. Two outcomes and no
   * third: an in-page anchor scrolls to its target (this document, or the
   * board when this frame has nothing to scroll), an http/https address is
   * handed to the board page -- which opens it in a new tab, at once, on the
   * click that asked for it. Every other scheme
   * ('javascript:', 'file:', 'data:', a relative path) is dropped in silence:
   * nothing is shown and nothing is navigated.
   *
   * Read off getAttribute, never the resolved '.href' property. This
   * document's base URL is the BOARD's address, so '#s1' resolves to
   * 'http://127.0.0.1:PORT/b/<id>#s1' and '.href' reports it as an ordinary
   * http link -- the in-page case would post the board's own URL to the
   * parent instead of scrolling. The raw attribute is the one place the
   * author's own intent survives. A protocol-relative '//host/x' therefore
   * reads as a relative path here and opens nothing, which is the safe
   * direction to be wrong in. */
  function followLink(link) {
    var href = link.getAttribute('href');
    if (typeof href !== 'string') return;
    href = href.trim();
    if (href.charAt(0) === '#') { scrollToAnchor(href.slice(1)); return; }
    var scheme = href.slice(0, 8).toLowerCase();
    if (scheme.indexOf('http://') !== 0 && scheme.indexOf('https://') !== 0) return;
    // The parent re-validates and re-parses this before it opens anything --
    // it never takes a stage's word for what it just sent (src/ui.mjs's
    // stageLinkAddress).
    post({ type: 'link', url: href });
  }

  // In comment mode a press on a video comments on the second it shows, so
  // the video carries no native controls while the mode is on: a press on them
  // would seek or play it and never reach this document. Measured in headless
  // Chrome 154 and 155 with a CDP press on the timeline, which
  // test/browser-check-video.mjs repeats: the video seeked, and no
  // pointerdown, mousedown or click reached even a capture listener on this
  // document, so nothing here could cancel it. Without the controls the press
  // lands on the video itself and the click listener below takes it. A video
  // the stage's own script gives controls while the mode is on (it adds a
  // '<video controls>', or a player puts 'controls' back) loses them in the
  // microtask after, before any press can land: a MutationObserver, connected
  // only while the mode is on, reads an attribute change or an added element
  // and nothing else. Only the videos taken get controls back when it ends.
  function takeVideoControls() {
    var videos = document.querySelectorAll('video[controls]');
    for (var i = 0; i < videos.length; i++) {
      if (heldControls.indexOf(videos[i]) === -1) heldControls.push(videos[i]);
      videos[i].removeAttribute('controls');
    }
  }

  function onControlsMutation(records) {
    for (var i = 0; i < records.length; i++) {
      var r = records[i];
      var gained = r.type === 'attributes'
        ? isVideo(r.target) && r.target.hasAttribute('controls')
        : Array.prototype.some.call(r.addedNodes, function (n) { return n.nodeType === 1; });
      if (gained) { takeVideoControls(); return; }
    }
  }

  function holdVideoControls(on) {
    if (on) {
      takeVideoControls();
      if (!controlsWatch && typeof MutationObserver === 'function') {
        controlsWatch = new MutationObserver(onControlsMutation);
        controlsWatch.observe(document, { subtree: true, childList: true, attributes: true, attributeFilter: ['controls'] });
      }
      return;
    }
    if (controlsWatch) { controlsWatch.disconnect(); controlsWatch = null; }
    for (var j = 0; j < heldControls.length; j++) heldControls[j].setAttribute('controls', '');
    heldControls = [];
  }

  /** What a press here would comment on: each thing drawn, and each element with words of its own. */
  var setCommentStops = (${commentStops.toString()})(function () {
    return [].filter.call(document.body.querySelectorAll('*'), function (el) {
      var box = el.getBoundingClientRect ? el.getBoundingClientRect() : { width: 0, height: 0 };
      if (/^(SCRIPT|STYLE|TEMPLATE|NOSCRIPT)$/.test(el.tagName) || box.width < 3 || box.height < 3 || inRowHeading(el)) return false;
      // The words of an SVG are its 'text'. The drawing library measures them in a bare 'svg'
      // of its own at the page's end, which is no part of the page.
      if (el.tagName === 'tspan' || (el.ownerSVGElement && !el.ownerSVGElement.attributes.length)) return false;
      return /^(IMG|VIDEO|CANVAS|svg|text)$/.test(el.tagName) || [].some.call(el.childNodes, function (n) { return n.nodeType === 3 && n.data.trim(); });
    });
  });

  // A page that scrolls in its frame and shows no control has nothing for the Tab key to land on,
  // and the arrow keys scroll only what has the focus. One it holds and does not show, in a part
  // another Show step stands alone without, is none. Asked again as the page is laid out
  // (heightObserver, below): a frame may load before it has a size, and no 'resize' always
  // follows. A stop that stands is left alone, since taking it away takes the focus with it.
  var scrollStop = false;
  function keepScrollStop() {
    var root = document.documentElement;
    if (root.hasAttribute('tabindex') && !scrollStop) return;
    var wants = root.scrollHeight > window.innerHeight + 1
      && ![].some.call(document.querySelectorAll('a[href], button, input, select, textarea, summary, [tabindex]:not(html), video[controls]'), function (el) {
        return !el.checkVisibility || el.checkVisibility({ visibilityProperty: true });
      });
    if (wants === scrollStop) return;
    scrollStop = wants;
    if (wants) root.setAttribute('tabindex', '0');
    else root.removeAttribute('tabindex');
  }
  window.addEventListener('load', keepScrollStop);
  window.addEventListener('resize', keepScrollStop);

  /** Whether 'el' stands for the whole mock: the page around the content, or an element about
   * as large as the whole document, an inner pane's length counted as the document's. A video
   * never does, however large: a comment on one carries its second. */
  function isWhole(el) {
    var root = document.documentElement;
    if (el === document.body || el === root) return true;
    if (isVideo(el)) return false;
    var tall = root.scrollHeight;
    for (var a = el.parentElement; a && a !== root; a = a.parentElement) if (scrollsInside(a)) tall = Math.max(tall, a.scrollHeight);
    var box = el.getBoundingClientRect();
    var height = scrollsInside(el) ? Math.max(box.height, el.scrollHeight) : box.height;
    var all = root.scrollWidth * tall;
    return all > 0 && Math.min(box.width, root.scrollWidth) * height >= all * WHOLE_SHARE;
  }
  var WHOLE_SHARE = 0.9;
  /** Whether a press on 'hit', in 'el', is on no part. A graph may fill the mock and the press
   * still be on one node of it. */
  function isEmptySpot(el, hit) { return isWhole(el) && !graph(el, hit); }

  // The words of the headings in the page the board stored ('mode').
  var storedHeadings = [];
  /** Which stored heading each of 'live', this page's, is: a script may have added some. */
  function headingNumbers(live) {
    return pairHeadings(live.map(function (h) { return partWords(h, wordsIn, 120); }), storedHeadings);
  }

  /** 'el' and what it is in, the nearest first. */
  function wayOut(el) {
    var way = [];
    for (var n = el; n && n !== document.body; n = n.parentElement) way.push(n);
    return way;
  }

  function rank(heading) { return Number(heading.tagName.charAt(1)); }

  /** What the board is told of 'el', or of the whole mock for null: its path, words and place,
   * and which heading stands before it or in it, by its number among the stored ones. A heading
   * the page's script made has none: a part under it is in the stored section around it when
   * its rank is lower than that section's, else in none. 'words' are what a name draws for
   * it (saidWords). A graph's words are those of its node
   * 'hit' stands in, or none, and 'node' where that stands. */
  function told(type, el, hit) {
    var out = { type: type, ref: null, tag: '', text: '', words: '', heading: -1, holds: -1, whole: !el };
    if (!el) return out;
    var heads = headings().filter(stepsTo), numbers = headingNumbers(heads);
    var steps = stepsTo(el), section = sectionAt(steps, heads.map(stepsTo)), box = el.getBoundingClientRect();
    out.ref = stepsToPath(steps);
    out.tag = el.tagName;
    var node = graph(el, hit || el);
    out.text = node === null ? sentText(el) : node;
    out.words = node === null ? saidWords(wayOut(el), function (n) { return partWords(n, wordsIn); }, function (n, name) { return n.getAttribute(name); }) : partWords(node);
    if (section.holds !== -1) out.holds = numbers[section.holds];
    var made = section.holds !== -1 && out.holds === -1 ? rank(heads[section.holds]) : 9;
    for (var i = section.heading; i >= 0 && out.heading === -1; i--) {
      if (numbers[i] === -1) made = Math.min(made, rank(heads[i]));
      else if (rank(heads[i]) < made) out.heading = numbers[i];
      else break;
    }
    out.box = { left: box.left, top: box.top, width: box.width, height: box.height };
    if (node) {
      var at = graphNodeAt(el, hit).getBoundingClientRect();
      out.node = { left: at.left, top: at.top, width: at.width, height: at.height };
    }
    return out;
  }

  /** The nearest element around the one at 'ref' whose box is visibly larger, or null when
   * nothing short of the whole mock is. */
  var LARGER = 8;
  function around(ref) {
    var el = resolveRef(ref);
    if (!el) return null;
    var from = el.getBoundingClientRect();
    for (var up = sentNode(el.parentElement); up && !isWhole(up); up = sentNode(up.parentElement)) {
      var box = up.getBoundingClientRect();
      if (box.width - from.width >= LARGER || box.height - from.height >= LARGER) return up;
    }
    return null;
  }

  function onClick(ev) {
    // A link inside a stage never navigates this frame, whichever mode is on:
    // 'srcdoc' resolves an href against the BOARD's own address, so the
    // browser's default for '#s1' is a navigation of this frame to
    // '/b/<id>#s1' -- which the page's CSP ('default-src none', no
    // 'frame-src', inherited through srcdoc) refuses, painting Chrome's
    // blocked page over the artifact. With comment mode on no click on a part
    // comes this far (onPress).
    var link = linkTarget(ev.target);
    if (!link) return;
    ev.preventDefault();
    if (!commentMode) followLink(link);
  }

  /** What a press with comment mode on does: it picks the part under it, and nothing else. Heard
   * on the window on its way down, so the page's own listeners never hear it, nor does a script
   * draw the part anew under it, and what the browser would do by itself (tick a box, open a
   * list or a row, select a text, follow a link) is cancelled. A finger still scrolls, and the
   * frame still takes the focus, which cancelling a mouse's press would leave where it was. A
   * kit row's heading and the buttons the kit adds work as they do with the mode off. Where the
   * press is 'shared' ('mode') it picks the part and is the page's own as well, and the click a
   * label then makes on its control is no press of the reader's. */
  var shared = false, labelled = null;
  function onPress(ev) {
    if (!commentMode || inRowHeading(ev.target) || (kit && kit.control(ev.target))) return;
    if (shared) {
      if (ev.type !== 'click') return;
      if (labelled && ev.target === labelled) { labelled = null; return; }
      var control = controlOf(ev.target);
      labelled = control === ev.target ? null : control;
      // The browser makes that click before anything else runs, or never.
      if (labelled) setTimeout(function () { labelled = null; }, 0);
      pick(ev);
      return;
    }
    ev.stopImmediatePropagation();
    if (!/^(mousedown|click|dblclick|auxclick)$/.test(ev.type) || (ev.type === 'mousedown' && ev.button)) return;
    ev.preventDefault();
    if (ev.type === 'mousedown') window.focus();
    if (ev.type === 'click') pick(ev);
  }

  /** The control a press on 'el' goes to: the one its label is for, or 'el' itself. */
  function controlOf(el) {
    var label = el.closest && el.closest('label');
    return (label && label.control) || el;
  }
  /** Whether a press on 'el' leaves the reader typing in a field of the page's own. */
  function takesText(el) {
    var at = controlOf(el);
    if (at.isContentEditable) return true;
    return !!at.matches && !at.disabled && !at.readOnly
      && at.matches('textarea, select, input:not([type=button], [type=checkbox], [type=color], [type=file], [type=image], [type=radio], [type=range], [type=reset], [type=submit])');
  }

  function pick(ev) {
    var el = sentNode(ev.target);
    if (!el || el.nodeType !== 1) return;
    if (isEmptySpot(el, ev.target)) {
      clearHover();
      say(told('click', null));
      return;
    }
    var steps = stepsTo(el);
    if (!steps || !steps.length) return;
    clearHover();
    var click = told('click', el, ev.target);
    if (isVideo(el)) {
      // A video comment carries the second it was paused at, and the video's
      // own name rather than its fallback text (videoIdentity).
      click.text = videoIdentity(el.getAttribute('aria-label'), el.getAttribute('title'));
      click.words = partWords(click.text);
      var second = videoSecond(el.currentTime);
      if (second !== null) click.time = second;
    }
    say(click);
    function say(click) {
      if (shared && takesText(ev.target)) click.typing = true;
      post(click);
    }
  }
  document.body.addEventListener('click', onClick);

  /** Where the words of the first line of 'el' start and end, up to the first gap a number has room
   * in, or null for one that shows none. */
  function firstLine(el) {
    if (!document.createRange || !document.createTreeWalker) return null;
    var ROOM = 32, range = document.createRange(), texts = document.createTreeWalker(el, 4), line = null;
    while (texts.nextNode()) {
      if (!texts.currentNode.data.trim()) continue;
      range.selectNodeContents(texts.currentNode);
      var boxes = range.getClientRects();
      for (var i = 0; i < boxes.length; i++) {
        var b = boxes[i];
        if (!b.width) continue;
        if (!line) line = { left: b.left, right: b.right, bottom: b.bottom };
        else if (b.top >= line.bottom || b.left > line.right + ROOM) return { left: line.left, right: line.right };
        else line.right = Math.max(line.right, b.right);
      }
    }
    return line && { left: line.left, right: line.right };
  }

  function resolveRef(ref) {
    var steps = pathToSteps(ref);
    if (!steps.length) return null;
    return kit ? kit.at(steps) : resolveSteps(document.body, steps);
  }

  // This document is the only thing that can
  // ever know its own rendered height -- the parent cannot reach
  // 'contentDocument' at all (PROTOCOL.md "Stage postMessage channel" for why the
  // frame is opaque by design, and "Origin validation" for what each side checks
  // instead),
  // so the stage measures and reports over this same channel, the same shape
  // as 'hover'/'positions' already use, rather than the parent ever trying to
  // reach in for it. Every html stage sends this, standalone or nested inside
  // a '.choice-variant' card -- renderHtmlBlock/stageAgentScript are the same
  // function either way, and this script has no way to know which kind of
  // card it ended up in -- so src/ui.mjs is the one that decides whether a
  // report is acted on (applyStageHeight there: fit, fold or clip, ADR.md
  // entry 119).
  //
  // WHAT it measures is the whole document, not 'document.body' alone
  // (measureHeight, below), and the viewport's own horizontal scrollbar with
  // it. A mock's first heading's top margin collapses through '<body>' and
  // sits outside it, so a box sized to 'body.scrollHeight' came up that
  // margin short and showed a stray inner scrollbar -- the one thing a fitted
  // stage exists not to have. The same goes for a wide mock's sideways
  // scrollbar, which takes its height out of the frame's own viewport.
  //
  // WHEN this runs matters as much as WHAT it reads, and got it wrong on the
  // first cut: calling this synchronously (here, at script scope) measures
  // BEFORE this document has ever been through a layout pass. Measured
  // directly in real Chrome (a throwaway probe frame outside this repo,
  // QUIRKS.md's "Preview harness"): inside a sandboxed srcdoc frame with no
  // allow-same-origin, 'document.body.scrollHeight' reads 0 not only
  // synchronously but at 'DOMContentLoaded', at 'load', and even a
  // zero-delay 'setTimeout' -- there is no external subresource for 'load' to
  // wait for, so it fires before this frame ever gets a rendering
  // opportunity. See reportHeightAfterLayout, below, for where the real first
  // call comes from; this function itself stays the plain, unconditional
  // measure-and-post -- ResizeObserver (below) also calls it directly, once a
  // real layout pass has actually happened.
  //
  // A NEW height is posted twice: now, and again after one more full rendering
  // update (heightConfirm). The parent believes a height under its 320px
  // placeholder only when two reports in a row agree, so a mock that settles
  // short says so twice, while one measured mid-build -- a sliver before its
  // own script has laid it out -- is followed by a different number and moves
  // nothing.
  var heightLast = -1;
  var heightConfirmQueued = false;
  function reportHeight() {
    // One Show step alone is not this page: the board keeps the height the page has.
    if (document.documentElement.hasAttribute('data-kit-show')) return;
    // A frame the board does not lay out has no width: every word of it stands on a line of
    // its own, and a height read then is of no page anyone sees.
    if (window.innerWidth === 0) return;
    var h = measureHeight();
    post({ type: 'height', height: h, view: window.innerHeight, loaded: document.readyState === 'complete' });
    reportParts(false);
    if (h === heightLast) return;
    heightLast = h;
    heightConfirm();
  }
  function heightConfirm() {
    if (heightConfirmQueued || typeof requestAnimationFrame !== 'function') return;
    heightConfirmQueued = true;
    requestAnimationFrame(function () {
      requestAnimationFrame(function () {
        heightConfirmQueued = false;
        reportHeight();
      });
    });
  }

  // Where the page's parts ('data-part') and Show steps ('data-bit') stand in this
  // document, reported with every height report that finds one moved. Positions alone, in
  // document order: the board reads the names from the page it stored (src/stage-marks.mjs),
  // so what counts as named here is what counts there.
  // While one step is shown alone the list stands still: the rest have no place then.
  var partsLast = '';
  function marked(attr) {
    return [].filter.call(document.querySelectorAll('[' + attr + ']'), function (el) { return el.getAttribute(attr).trim(); });
  }
  // The parts of a page that marks none, for full size, and the sections a comment's part is
  // named by.
  function headings() {
    return [].filter.call(document.querySelectorAll('h1, h2, h3'), function (el) { return el.textContent.trim(); });
  }
  // From the top of what scrolls, so a place stands still while the reader moves: the page,
  // or the inner pane that was last scrolled.
  function placesOf(els) {
    var from = window.pageYOffset || 0;
    return els.map(function (el) {
      var box = el.getBoundingClientRect();
      var inner = scroller && scroller.contains(el) ? scroller.scrollTop : 0;
      return { top: Math.round(box.top + from + inner), height: Math.round(box.height) };
    });
  }
  function reportParts(again) {
    if (document.documentElement.hasAttribute('data-kit-show')) return;
    var parts = placesOf(marked('data-part')), steps = placesOf(marked('data-bit'));
    var heads = parts.length ? [] : placesOf(headings());
    var now = parts.length || steps.length || heads.length ? JSON.stringify([parts, steps, heads]) : '';
    if (!now && !partsLast) return;
    if (now === partsLast && !again) return;
    partsLast = now;
    var said = { type: 'parts', parts: parts, steps: steps };
    if (heads.length) said.headings = heads;
    post(said);
  }

  // At full size the up and down keys go from part to part, by the board's word ('part'), so
  // this document does not also move by them.
  var fullSize = false;
  function setFullSize(on) {
    if (on === fullSize) return;
    fullSize = on;
    if (on) landing = null;
    reportParts(true);
  }
  function goToPart(of, at, now) {
    if (now && strayed) return;
    strayed = false;
    var el = (of === 'parts' ? marked('data-part') : headings())[at];
    landing = now && el ? { el: el, until: performance.now() + LANDING_MS } : null;
    if (el) bringTo(frameScrollBoxes(el), el.getBoundingClientRect().top - 12, now ? 'instant' : 'smooth');
  }
  // The part full size was on its way to as the reader left it keeps the top while this frame takes
  // its old size, a moment later: Chrome puts the smooth scroll it broke off back where that stood. A
  // reader who moved on their own since the board asked for the part keeps the place they took.
  var LANDING_MS = 1000, landing = null, strayed = false;
  function keepLanded() {
    if (landing && performance.now() < landing.until) bringTo(frameScrollBoxes(landing.el), landing.el.getBoundingClientRect().top - 12, 'instant');
  }
  window.addEventListener('resize', keepLanded);
  document.addEventListener('scroll', keepLanded, true);
  ['wheel', 'touchstart', 'pointerdown', 'keydown'].forEach(function (name) {
    window.addEventListener(name, function (ev) { if (ev.key !== 'Escape') { landing = null; strayed = true; } }, { capture: true, passive: true });
  });
  // After the listeners above, which hear a press in either mode.
  ['pointerdown', 'mousedown', 'touchstart', 'pointerup', 'mouseup', 'touchend', 'click', 'dblclick', 'auxclick'].forEach(function (name) {
    window.addEventListener(name, onPress, { capture: true, passive: name.indexOf('touch') === 0 });
  });

  // A navigation key pressed while this frame holds the focus: the board's own listener
  // never hears it. Not from a field or a player, which use these keys themselves, nor
  // one the page has taken, nor an Escape that closes a dialog of its own.
  var KEYS = ${JSON.stringify(STAGE_KEYS)};
  document.addEventListener('keydown', function (ev) {
    if (ev.defaultPrevented || ev.metaKey || ev.ctrlKey || ev.altKey) return;
    var key = ev.key === 'T' ? 't' : ev.key;
    if (KEYS.indexOf(key) === -1 || (ev.shiftKey && key !== 't')) return;
    var at = ev.target;
    if (at && at.closest && at.closest('input, textarea, select, video, audio, dialog[open], [contenteditable]')) return;
    if (fullSize && (key === 'ArrowUp' || key === 'ArrowDown') && (marked('data-part').length || headings().length) > 1) ev.preventDefault();
    post({ type: 'key', key: key });
  });

  // The height a frame needs to show this whole document with no vertical
  // scrollbar. Three readings, the largest wins:
  //   - the root element's own box: the body plus every margin collapsed
  //     through it, and unlike the root's scrollHeight it can come out
  //     SHORTER than the frame, which is what lets a stage shrink to fit;
  //   - the root's scrollHeight, but only once the document overflows the
  //     viewport (until then it reads the viewport itself, never less): what
  //     reaches past the root's box, a body pinned to 'height: 100%' with
  //     content spilling out of it, say;
  //   - the body's own scrollHeight, for content spilling out of a short body
  //     while the document still fits.
  // Then the horizontal scrollbar, if the viewport has one ('innerHeight'
  // counts it, the root's 'clientHeight' does not), except for a document
  // exactly the viewport's height: one laid out from the viewport itself (a
  // 'min-height: 100vh' body), where 100vh is 'innerHeight' with the bar
  // already in it. Adding the bar there asks for a frame 15px taller, which
  // the document fills in turn, and so on up to the fold. A document of its
  // own height that happens to land on the viewport's to the pixel is read the
  // same way and keeps a bar's worth of vertical scroll, the cheaper miss.
  // Rounded up, since a fraction of a pixel short is still a scrollbar. Every
  // read is guarded: the DOM stand-in has no layout and answers 0, undefined
  // or a fixture's declared value.
  //
  // Read as the board draws it whole, with no vertical scrollbar (applyWhole):
  // beside a classic one, content scaled to the width (a picture) lays out
  // narrower and so shorter, and a box sized to that reading, an opened
  // stage's snapshot taken while it stood folded, say, would cut it off once
  // the bar goes. So a bar the document shows is lifted for the reading and
  // put back, its scroll offset with it, before anything paints.
  function measureHeight() {
    var root = document.documentElement;
    if (ownOverflowY !== null || !root || !root.style || !(window.innerWidth - root.clientWidth > 0)) return measureLaidOut();
    var x = window.scrollX;
    var y = window.scrollY;
    var own = root.style.overflowY;
    root.style.overflowY = 'hidden';
    var h = measureLaidOut();
    root.style.overflowY = own;
    if (window.scrollX !== x || window.scrollY !== y) window.scrollTo({ left: x, top: y, behavior: 'instant' });
    return h;
  }

  function measureLaidOut() {
    var root = document.documentElement;
    var body = document.body;
    var h = 0;
    if (root && root.getBoundingClientRect) {
      var box = root.getBoundingClientRect();
      if (box && isFinite(box.height)) h = box.height;
    }
    if (root && root.scrollHeight > root.clientHeight) h = Math.max(h, root.scrollHeight);
    if (body && body.scrollHeight > h) h = body.scrollHeight;
    var view = window.innerHeight;
    var bar = root ? view - root.clientHeight : 0;
    if (bar > 0 && root.clientHeight > 0 && !(Math.abs(h - view) < 1)) h += bar;
    return Math.ceil(h);
  }

  // requestAnimationFrame's callback runs as part of the SAME per-frame
  // "update the rendering" step that performs style/layout for this document
  // -- nested twice is the standard idiom for "wait until layout has
  // genuinely settled": a single rAF can still land on the frame that
  // establishes this document's first rendering opportunity, before that
  // opportunity's own layout has run, so by the time the SECOND callback
  // fires, at least one full rendering update is guaranteed complete. This is
  // the fix for the timing measured above -- 'load' doesn't tell you layout
  // happened, rAF does. Guarded exactly like ResizeObserver below (absent
  // from the DOM stand-in, QUIRKS.md "The stand-in has no layout"), and
  // requested unconditionally at script start regardless of this document's
  // current visibility: a real browser does not drop an outstanding
  // requestAnimationFrame request while its page is hidden, only slows its
  // cadence, so a stage opened into a background tab (a link opened while
  // reading something else, say) still gets a correct report the moment it
  // is actually looked at, with no separate visibilitychange plumbing
  // needed. Until either this or ResizeObserver's own first delivery lands,
  // '.html-stage''s own starting height in src/styles.mjs (320px) is what
  // every stage shows -- see that rule's own comment.
  function reportHeightAfterLayout() {
    if (typeof requestAnimationFrame !== 'function') return;
    requestAnimationFrame(function () { requestAnimationFrame(reportHeight); });
  }

  // --- scroll, the one thing the parent genuinely cannot see -----------------
  //
  // ADR.md entry 40: on a page board the DOCUMENT does not scroll at all -- the
  // artifact scrolls inside this frame -- and this frame is an opaque-origin
  // browsing context, so the parent can neither read a scrollTop from it nor
  // observe one with an IntersectionObserver of its own. That is why scroll
  // state is a thing agent-authored markup REPORTS, over the same channel
  // 'height'/'click'/'hover' already use, and therefore gets the same shape
  // check on arrival as everything else on it (src/ui.mjs's listener).
  //
  // ONE type, both directions, which is what keeps entry 40's "one more message
  // type" literally true: outbound this says "I am at this offset", inbound
  // (the handler below) it says "put me at this offset" -- the back-to-top
  // control's whole mechanism, since the parent cannot scroll this document
  // either. 'top' is a plain number in both directions and is validated as one
  // on both sides.
  //
  // A real scroll listener, deliberately: the no-scroll-handler rule
  // (src/badge.mjs) is a rule about the BOARD page, where an
  // IntersectionObserver can see everything a scroll handler could. Nothing can
  // observe this document from outside it, so the listener lives here, in the
  // one place that can see the fact. Deduplicated on the last reported value,
  // so a scroll that ends where it began posts nothing; within a gesture the
  // cadence is one message per scroll event, same as any native handler.
  //
  // WHICH ELEMENT SCROLLS IS NOT KNOWABLE UP FRONT, and assuming it is the
  // document was a real defect, measured in Chrome 151 against an app-shell
  // artifact (a fixed sidebar beside a 'height: 100vh; overflow-y: auto' pane,
  // an ordinary shape for a page designed as a page). There the document never
  // scrolls at all: 'window.scrollY' stays 0 while the frame visibly shows the
  // third section, no 'scroll' event ever reaches 'window', so no report was
  // ever sent -- the header never condensed and the back-to-top control never
  // appeared -- and an inbound request moved nothing, because 'window.scrollTo'
  // does not touch an inner pane. Read, write and listener all have to name the
  // SAME element, and none of them can name it in advance.
  //
  // So the element identifies ITSELF, by scrolling. A capture-phase listener on
  // 'document' sees a scroll of any element (a scroll event on an element does
  // not bubble, but capture still walks down to it) as well as the viewport's
  // own, and 'ev.target' IS the thing that moved. That target is remembered and
  // is thereafter what gets read and what gets written -- correct by
  // construction rather than by a heuristic scan for scrollable boxes.
  //
  // The ordering makes this airtight for the inbound direction too: back-to-top
  // is only ever VISIBLE after a report, a report only ever follows a scroll
  // event, and the scroll event is what sets 'scroller'. The control cannot be
  // clicked before the scroller is known.
  //
  // ponytail: the most recently scrolled element wins. An artifact with two
  // independent scrolling panes reports whichever the reviewer touched last,
  // which is the one they are reading; the upgrade path, if a real artifact
  // ever needs it, is to report the target's own ref alongside the offset.
  var lastScroll = null;
  var scroller = null; // null means "this document's viewport"

  function isViewportTarget(t) {
    return !t || t === document || t === window
      || t === document.documentElement || t === document.body;
  }

  function scrollTopNow() {
    if (scroller) return scroller.scrollTop;
    if (typeof window.pageYOffset === 'number') return window.pageYOffset;
    var el = document.scrollingElement || document.documentElement || document.body;
    return (el && typeof el.scrollTop === 'number') ? el.scrollTop : 0;
  }

  // Sideways too, and from one pane to another at the same height: what the board draws over the
  // page has moved then as well.
  function reportScroll() {
    var top = scrollTopNow(), left = scroller ? scroller.scrollLeft : window.pageXOffset || 0;
    if (lastScroll && lastScroll.of === scroller && lastScroll.top === top && lastScroll.left === left) return;
    lastScroll = { of: scroller, top: top, left: left };
    post({ type: 'scroll', top: top });
  }

  function onScroll(ev) {
    scroller = isViewportTarget(ev.target) ? null : ev.target;
    reportScroll();
    if (!resizing) holdPlace();
  }

  // Opened at full size and closed again, this frame takes another width, and what the reader
  // had at the top stays there. A browser holds a page's place through that by itself, but not
  // that of an inner pane whose own height changes with the frame's ('100vh'), and Safari
  // holds neither. So what stands at the top is kept at each scroll and put back two frames
  // after a resize, when a browser that does it has: then there is nothing left to move.
  var heldPlace = null;
  var resizing = false;
  function paneTop() { return scroller ? scroller.getBoundingClientRect().top : 0; }
  function holdPlace() {
    heldPlace = null;
    if (!document.elementFromPoint || scrollTopNow() <= 0) return;
    var box = (scroller || document.documentElement).getBoundingClientRect(), top = paneTop();
    [1, 24, 60].some(function (down) {
      var el = document.elementFromPoint(box.left + box.width / 2, top + down);
      if (!el || el === scroller || el === document.body || el === document.documentElement || (scroller && !scroller.contains(el))) return false;
      // What holds other elements reflows unevenly: the first of the few that does not is it.
      if (heldPlace && el.children.length) return false;
      var at = el.getBoundingClientRect();
      heldPlace = at.top >= top ? { el: el, under: at.top - top, share: 0 } : { el: el, under: 0, share: (top - at.top) / at.height };
      return !el.children.length;
    });
  }
  function putPlaceBack() {
    resizing = false;
    if (!heldPlace || !heldPlace.el.isConnected) return;
    var at = heldPlace.el.getBoundingClientRect();
    var off = at.top + heldPlace.share * at.height - heldPlace.under - paneTop();
    if (Math.abs(off) >= 1) (scroller || document.scrollingElement || document.documentElement).scrollTop += off;
    holdPlace();
  }
  window.addEventListener('resize', function () {
    if (resizing || typeof requestAnimationFrame !== 'function') return;
    resizing = true;
    requestAnimationFrame(function () { requestAnimationFrame(putPlaceBack); });
  });

  /** Put this document at 'top' -- the inbound half of the one message type.
   * Aimed at whatever last scrolled (see above), never at the viewport by
   * assumption. Feature-detected rather than try/caught into: a 'scrollTo' that
   * silently does nothing never throws, so a catch block is no guard at all
   * against the case this function exists to fix -- the catch below is only for
   * a browser that has 'scrollTo' but rejects the options object, and
   * 'scrollTop' is the floor under both. */
  function scrollTo(top) {
    var target = scroller || window;
    if (typeof target.scrollTo === 'function') {
      try {
        target.scrollTo({ top: top, left: 0, behavior: 'smooth' });
        return;
      } catch (e) { /* older two-argument signature only; fall through */ }
      target.scrollTo(0, top);
      return;
    }
    if (scroller) scroller.scrollTop = top;
  }

  /** Move this document BY 'delta' -- one wheel notch a reviewer turned over a
   * variant card, forwarded by the parent (src/ui.mjs's wheel listener).
   * A clipped option's stage is the one surface where no real wheel can ever
   * reach this document at all: the frame is 'pointer-events: none' inside a
   * '.choice-variant' card (ADR.md entry 78, unchanged by this), so the
   * gesture lands on the card in the parent -- which cannot scroll an
   * opaque-origin document either. Hence a message, aimed at whatever last
   * scrolled, exactly like scrollTo above.
   *
   * 'auto', never the 'smooth' scrollTo uses: a notch is already the reader's
   * own granularity, and a per-notch animation has the next notch arriving on
   * top of an unfinished one -- the whole gesture stutters. Same
   * feature-detection floor as scrollTo, for the same reason (a 'scrollBy'
   * that silently does nothing never throws). */
  function scrollByStep(delta) {
    var target = scroller || window;
    if (typeof target.scrollBy === 'function') {
      try {
        target.scrollBy({ top: delta, left: 0, behavior: 'auto' });
        return;
      } catch (e) { /* older two-argument signature only; fall through */ }
      target.scrollBy(0, delta);
      return;
    }
    if (scroller) { scroller.scrollTop += delta; return; }
    if (typeof target.scrollTo === 'function') target.scrollTo(0, scrollTopNow() + delta);
  }

  // The board tells this document its theme, so a rendered artifact needs no
  // theme control of its own. The parent resolves its own three-state control
  // (light / dark / the attribute's ABSENCE, meaning System) down to a concrete
  // 'light' or 'dark' before sending -- see src/ui.mjs's activeTheme -- so this
  // side never queries a media it would then have to re-query on every OS flip.
  // 'data-theme' on <html> is the same attribute src/styles.mjs keys the board's
  // own palette off, so a template that already themes itself needs no new
  // vocabulary.
  //
  // The attribute is ALL this sets. 'color-scheme' stays whatever the artifact
  // made it, which for one that sets no colour is the light scheme, in a dark
  // board too: the artboard behind this document is a light neutral in both
  // palettes, and the frame it renders in is declared 'color-scheme: light' to
  // match (src/styles.mjs's '.html-stage'). So the UA's
  // default ink here is always the light scheme's: black text, the #0000ee link
  // blue, light form controls and scrollbars. Measured in real Chrome on the
  // dark artboard (#c3c6cd): stamping the board's scheme on this root turns that
  // ink white, 1.71:1, and the link #9e9eff, 1.40:1; black reads 12.28:1 and
  // the link blue 5.50:1. An artifact that paints a dark palette of its own
  // under [data-theme="dark"] declares 'color-scheme: dark' there itself, which
  // darkens its controls and scrollbars and, where it paints no background, puts
  // the UA's dark canvas under its light ink in place of the artboard.
  function applyTheme(theme) {
    var root = document.documentElement;
    if (!root) return;
    try {
      root.setAttribute('data-theme', theme);
    } catch (e) { /* nothing to theme; the artifact keeps its own colours */ }
  }

  window.addEventListener('message', function (ev) {
    // See PROTOCOL.md "Origin validation", last bullet, for why identity and not
    // an origin string is the correct and sufficient check on this side of the
    // channel.
    if (ev.source !== window.parent) return;
    var data = ev.data;
    if (!data || typeof data !== 'object' || data.cb !== CB || typeof data.type !== 'string') return;
    if (data.type === 'mode') {
      // What was said before the board listened was heard by nobody, and is not said again of
      // itself: a height only as it changes, an open view only as it opens. A mock left at the
      // height it starts at would stay cut there, with no bar to scroll it by (applyWhole).
      if (!answered) {
        answered = true;
        if (heightLast !== -1) { heightLast = -1; reportHeight(); }
        if (modalOpen) post({ type: 'modal', open: true });
      }
      reportParts(true);
      commentMode = !!data.commentMode;
      shared = data.shared === true;
      if (Array.isArray(data.headings) && data.headings.every(function (h) { return typeof h === 'string'; })) storedHeadings = data.headings;
      // 'sentRefs' widens this message (still 'mode',
      // not a new type -- sent-ness is exactly the kind of fact that matters
      // precisely when mode changes). Shape-checked like every other field this
      // channel carries: an absent or malformed list leaves 'sentRefs'
      // whatever it already was, rather than guessing or throwing, and a
      // non-string entry is dropped rather than compared against later.
      if (Array.isArray(data.sentRefs)) {
        sentRefs = data.sentRefs.filter(function (r) { return typeof r === 'string'; });
      }
      if (Array.isArray(data.sentNodes)) {
        sentNodes = data.sentNodes.filter(function (s) { return !!s && typeof s.ref === 'string' && typeof s.text === 'string'; });
      }
      // 'sentTimes' widens it the same way, and is checked the same way: an
      // entry is kept only as a string ref beside a second videoSecond keeps
      // unchanged.
      if (Array.isArray(data.sentTimes)) {
        sentTimes = data.sentTimes.filter(function (s) {
          return !!s && typeof s.ref === 'string' && videoSecond(s.time) === s.time;
        }).map(function (s) { return { ref: s.ref, time: s.time }; });
      }
      // 'theme' widens this message the same way 'sentRefs' above already does
      // (over the channel that already carries comment mode), rather than
      // minting a type of its own: same tolerance, same
      // convention. An absent or unrecognised value leaves this document's
      // theme exactly as it was, so a stage that is never told stays on
      // whatever its own markup chose.
      if (data.theme === 'light' || data.theme === 'dark') applyTheme(data.theme);
      if (commentMode) ensureHoverStyle(); else clearHover();
      holdVideoControls(commentMode);
      setCommentStops(commentMode);
      if (kit) kit.take(data);
      return;
    }
    if (kit && (data.type === 'kit' || data.type === 'show')) { kit.take(data); keepScrollStop(); return; }
    if (data.type === 'full') { setFullSize(data.on === true); return; }
    if (data.type === 'part') {
      if (Number.isInteger(data.at)) goToPart(data.of, data.at, data.now === true);
      return;
    }
    if (data.type === 'scroll') {
      // The inbound half of the one type (see reportScroll above): the parent's
      // back-to-top control asking this document to go somewhere, since it
      // cannot scroll this document itself. Shape-checked before it reaches
      // anything -- a non-finite 'top' is exactly the kind of value that would
      // otherwise be handed to scrollTo.
      if (typeof data.top !== 'number' || !isFinite(data.top)) return;
      scrollTo(data.top);
      return;
    }
    if (data.type === 'scrollBy') {
      // Parent -> stage only, no outbound half: a wheel notch turned over a
      // clipped variant card, which is a gesture this document can never
      // receive on its own (scrollByStep's own comment above). Relative, not
      // absolute, deliberately -- the parent knows how far the reviewer just
      // turned, never where this document currently is; the offset is this
      // side's fact, and the browser clamps it at both ends for free.
      // Shape-checked the same way every other inbound number on this channel
      // is.
      if (typeof data.delta !== 'number' || !isFinite(data.delta)) return;
      scrollByStep(data.delta);
      return;
    }
    if (data.type === 'band') {
      // Parent -> stage only, no outbound half: the board telling this
      // document how tall its own chrome bands are right now (ADR 59).
      // Shape-checked the same way every other inbound number on
      // this channel is -- a non-finite or negative value never reaches
      // applyBand, which would otherwise hand it straight to a style
      // property.
      if (typeof data.top !== 'number' || !isFinite(data.top) || data.top < 0) return;
      if (typeof data.bottom !== 'number' || !isFinite(data.bottom) || data.bottom < 0) return;
      applyBand(data.top, data.bottom);
      reportModal();
      return;
    }
    if (data.type === 'fit') {
      applyWhole(data.whole === true);
      return;
    }
    if (data.type === 'height') {
      // The inbound half: the parent asking for a report now. A frame the
      // window does not show gets no animation frame and no ResizeObserver
      // delivery, so its first report has not left; a message still reaches
      // it, and measuring lays the document out, if the board gave it a width.
      reportHeight();
      return;
    }
    if (data.type === 'picture') {
      if (typeof data.ref === 'string') showPicture(data.ref, data.ring === true, data.id);
      return;
    }
    if (data.type === 'locate') {
      if (typeof data.requestId !== 'string' || !Array.isArray(data.refs)) return;
      // In this frame's viewport, which the numbers are drawn over: right whichever element
      // scrolled, and past the frame's edge, where the layer cuts it off, for one out of view.
      var positions = {};
      for (var i = 0; i < data.refs.length; i++) {
        var ref = data.refs[i];
        if (typeof ref !== 'string') continue;
        var el = resolveRef(ref);
        // In a closed row or a tab not picked, what opens it is where the comment stands.
        if (el && kit) el = kit.standing(el);
        if (el && el.getBoundingClientRect) {
          var box = el.getBoundingClientRect();
          positions[ref] = { left: box.left, top: box.top, width: box.width, height: box.height, words: firstLine(el) };
        } else {
          positions[ref] = null;
        }
      }
      // A node of a graph has no path of its own, so it is asked for by its words as well.
      var nodes = (Array.isArray(data.nodes) ? data.nodes : []).map(function (n) {
        var node = n && typeof n.ref === 'string' && typeof n.text === 'string' ? nodeOf(resolveRef(n.ref), n.text) : null;
        var at = node && node.getBoundingClientRect();
        return at && at.width ? { left: at.left, top: at.top, width: at.width, height: at.height } : null;
      });
      post({ type: 'positions', requestId: data.requestId, positions: positions, nodes: nodes });
      return;
    }
    if (data.type === 'around') {
      if (typeof data.requestId !== 'string' || typeof data.ref !== 'string') return;
      var answer = told('around', around(data.ref));
      answer.requestId = data.requestId;
      post(answer);
      return;
    }
  });

  reportHeightAfterLayout();
  // Keeps the report tracking a mock whose content changes size AFTER first
  // paint (an image loading in, a toggle revealing more copy) -- guarded
  // exactly the way src/ui.mjs's setupSendBarDock guards
  // 'IntersectionObserver' (QUIRKS.md "The stand-in has no layout"): this
  // repo's DOM stand-in defines neither this nor requestAnimationFrame, so
  // neither the first, layout-deferred report nor a later resize-driven one
  // is directly exerciseable there -- see QUIRKS.md's new entry on this
  // feature's own measurement for what that leaves untestable, and
  // test/check-pure.mjs's stubbed requestAnimationFrame for how far the
  // stand-in check goes anyway (the real entry point, not a fabricated
  // scrollHeight fed straight into reportHeight).
  // The root is observed beside the body because the root's box is what
  // measureHeight reads first: a margin collapsing through the body moves the
  // root and leaves the body's own box exactly as it was.
  if (typeof ResizeObserver === 'function') {
    var heightObserver = new ResizeObserver(function () { reportHeight(); keepScrollStop(); });
    heightObserver.observe(document.body);
    if (document.documentElement) heightObserver.observe(document.documentElement);
  }
  // Capture phase, on 'document', is what makes this one listener see BOTH the
  // viewport's own scroll and an inner pane's -- an element's scroll event does
  // not bubble, so a plain 'window' listener is blind to exactly the artifact
  // shape that broke this (see onScroll's own comment above).
  document.addEventListener('scroll', onScroll, true);
  // A full-size view the mock opens over itself: a modal dialog that runs to
  // this frame's top edge, where it keeps its own bar, and where on a page
  // board the board's top strip floats ('bandTop', which stays 0 anywhere
  // else). The parent cannot see into this document, so the stage says when
  // such a dialog reaches into that band and when the last one has left it,
  // and the board takes its strip away meanwhile (src/ui.mjs). A dialog that
  // stays clear of the band, a small one centred in the mock, reports nothing
  // and keeps the strip. showModal() and close() both move the dialog's
  // 'open' attribute, so one observer on it sees every dialog, one added
  // later too; the band and the window changing size re-ask.
  var modalOpen = false;
  function reportModal() {
    var open = false;
    try {
      var views = document.querySelectorAll('dialog:modal');
      for (var i = 0; i < views.length && !open; i++) open = views[i].getBoundingClientRect().top < bandTop;
    } catch (e) { /* no ':modal' here: nothing to report */ }
    if (open === modalOpen) return;
    modalOpen = open;
    post({ type: 'modal', open: open });
  }
  if (typeof MutationObserver === 'function') {
    new MutationObserver(reportModal).observe(document, { subtree: true, childList: true, attributes: true, attributeFilter: ['open'] });
  }
  window.addEventListener('resize', reportModal);
${page ? `  kit = (${kitClient.toString()})(marked, (${graphDrawing.toString()})(${JSON.stringify(GRAPH_SPACING)}), { build: buildSteps, resolve: resolveSteps }, ${watchEdges.toString()}, function () { if (commentMode) setCommentStops(true); }, post);
` : ''}  // The board's own script is deferred and this one is not, so the first word may find nobody
  // listening: it is said again until the board answers with the mode. Unanswered, this page would
  // take no comment, and the board would not know of a full-size view open in it.
  var askedTimes = 0, asking = 0;
  post({ type: 'ready' });
  if (!answered && typeof setInterval === 'function') {
    asking = setInterval(function () {
      if (answered || ++askedTimes > 80) { clearInterval(asking); return; }
      post({ type: 'ready' });
    }, 150);
    if (asking && typeof asking.unref === 'function') asking.unref();
  }
})();</script>`;
}

/** Prepended to every html-stage `srcdoc` (renderHtmlBlock, below) to kill the
 * UA default `body { margin: 8px }` gutter -- see that function's own comment
 * for why this is a bare leading `<style>` and not an explicit document
 * wrapper. Spelled once, in src/round-export.mjs, which takes it off a stage
 * again and heads a saved mock with it; exported from here too (same reasoning
 * as STAGE_ACCENT_HEX above) so a check can assert against this exact string
 * rather than a hand-copied guess at it. */
export { STAGE_MARGIN_RESET };

/** Does this stage's own markup carry a mermaid diagram? A TEXTUAL test on the
 * class marker, deliberately -- the stage's bytes are all this renderer has, and
 * parsing them to ask the same question would answer no better. A diagram whose
 * node is BUILT at runtime (an artifact that mints `<pre class="mermaid">` from
 * data after load) is a known false negative and an accepted one: it gets what it
 * gets today, raw source, and the cost of catching it is providing the engine to
 * every stage on the board.
 *
 * Matches the marker as a whole word inside a `class` attribute, quoted or bare,
 * so `class="mermaid"` and `class="figure mermaid"` both count while
 * `data-x="mermaid"` and `class="notmermaid"` do not. */
const STAGE_MERMAID_MARKER = /\bclass\s*=\s*(?:["'][^"']*)?\bmermaid\b/;

export function stageCarriesMermaid(html) {
  return STAGE_MERMAID_MARKER.test(String(html ?? ''));
}

/** What a diagram-bearing stage gets prepended, and the reason it is TWO tags.
 *
 * A stage is `sandbox="allow-scripts"` with no `allow-same-origin`, so it runs at
 * an opaque origin, and the two surfaces a board has to work on answer a
 * subresource request there differently. Measured in Chrome against this exact
 * shape (the page's own CSP, inherited through `srcdoc`):
 *
 *  - SERVED: the bare sibling filename resolves against the parent's base URL
 *    (`/b/<name>`, the daemon's one static route) and the inherited
 *    `script-src 'self'` admits it from the opaque origin. The engine is a
 *    classic, non-deferred script, so it is fully live before any of the stage's
 *    own scripts run -- which is the whole point: an artifact's own loader
 *    (`if (!window.mermaid) ...`) short-circuits unmodified, and its CDN fallback
 *    never starts.
 *  - `file://`: the same tag ALWAYS errors, whatever the CSP says. Only a
 *    file:-origin context may load a `file:` subresource, and an opaque origin is
 *    not one; verified with no CSP at all and with an explicit `script-src file:`.
 *    Nothing this renderer can emit opens that, so the second tag is what serves
 *    the archive surface.
 *
 * The inline prelude therefore shape-checks `window.mermaid` (the same "an
 * impostor must not pass" idiom as src/ui.mjs's `looksLikeMermaidEngine` -- a
 * corrupt or truncated engine file that still defines the name must degrade, not
 * render nothing) and, when the real engine did not arrive, installs a small
 * facade with the same API surface that renders by asking the PARENT, over the
 * stage message channel, and swaps the returned SVG in only on success. Failure
 * anywhere leaves the raw diagram source exactly where it was -- never a blanked
 * figure, the same honesty board-level mermaid already keeps.
 *
 * Exotic mermaid API use past `initialize`/`run`/`init`/`render`/`startOnLoad`
 * degrades to raw source; accepted rather than shipping the 3.4MB engine into
 * every stored page (ADR 70's weight argument), which is what this whole shape
 * exists to avoid.
 *
 * The payload below is deliberately terse -- it is stored inside an attribute of
 * every diagram-bearing stage in every written page, so its comments would be
 * paid for per stage forever (ADR 70's weight argument again). What a reader
 * needs is here instead:
 *
 *  - `shaped()` is `looksLikeMermaidEngine`'s idiom (src/ui.mjs): a DOM element
 *    carrying `id="mermaid"` becomes `window.mermaid` for free, and so does half
 *    a truncated download, so the served surface is detected by API shape and
 *    never by truthiness.
 *  - The engine appends an empty `.mermaidTooltip` to the body, absolutely
 *    positioned with no `top` or `left`, so it lands 6px past the content and is
 *    measured only while the document overflows: the frame flips between two
 *    heights for good. The rule parks it at the start; the engine's own inline
 *    `top` and `left` place a tooltip that is shown. The script adds it, because
 *    stageOwnSource (src/round-export.mjs) reads a stage's lent library as these
 *    two tags and nothing else.
 *  - The inbound check is `ev.source === window.parent`, not an origin
 *    comparison: a stage cannot know the parent's origin in advance (any port,
 *    or `file://`), and no script in any window can make `event.source` equal a
 *    different window's `window.parent`. This is the stage half of the rule
 *    PROTOCOL.md's "Origin validation" already states for this channel.
 *  - A node is claimed with `data-processed` BEFORE the round trip, the way the
 *    real engine claims one before its own first await, so two overlapping runs
 *    never draw the same figure. A node whose render failed has its claim
 *    RELEASED and its own text left untouched: the figure reads as raw source,
 *    never as nothing, and a later pass may still succeed. `settle` is the ONE
 *    place that decides that, which is why a `postMessage` that never left
 *    (an artifact config carrying something unclonable, no parent at all) goes
 *    through it too rather than leaving the figure claimed and waiting forever.
 *  - `window.__cbSources` holds each diagram's source by its element, for
 *    stageAgentScript: a comment's path and words are the stored html's, and that script
 *    comes after the mock's own, when a diagram can already be drawn. Read off the nodes
 *    first taken out of an element claimed for drawing (`data-processed`): the real engine
 *    empties one as it claims it, too early for anything that reads the element after.
 *  - `startOnLoad` fires on `load` and not on `DOMContentLoaded`, which is
 *    exactly what the real engine registers. An artifact that draws its own
 *    diagrams from an end-of-body script has already run (and already turned
 *    `startOnLoad` off through `initialize`) by the time this fires, so nothing
 *    is ever drawn twice.
 *  - EVERY REQUEST IS REPEATED UNTIL IT IS ANSWERED, and that is the one part
 *    of this payload that is not an optimisation. The parent's `message`
 *    listener belongs to its DEFERRED client script (ADR 70's `ui-<hash>.js`),
 *    which by spec cannot run until the whole board page has parsed -- while
 *    this document's own scripts run as soon as its frame exists. Nothing
 *    orders those two, so a single fire-and-forget send is simply LOST whenever
 *    this side wins, and the figure sits on raw source for the rest of the
 *    page's life with nothing to say why. Measured as an intermittent archive
 *    failure across five headless recipes before this existed
 *    (test/browser-check-mermaid-stage.mjs). A resend carries the SAME
 *    `requestId`, and src/ui.mjs drops a `requestId` already in flight for that
 *    frame, so repeating costs the parent nothing and can never draw a figure
 *    twice. `RESEND_TICKS` bounds it at twelve seconds, past any plausible
 *    parse; giving up releases every claim so the figures read as their own raw
 *    source rather than staying claimed forever.
 *
 * `stageAgentScript`'s own `ready` runs the same race and repeats itself the same way. A
 * word from the board first would not close it: that can land on the `about:blank` window a
 * `srcdoc` frame holds before its own navigation commits. */
export function stageMermaidPrelude() {
  return `<script src="${MERMAID_ASSET}"></script><script>(function () {
  var CB = 'cb-stage', pending = {}, seq = 0, config = {}, timer = null, ticks = 0;
  var RESEND_MS = 150, RESEND_TICKS = 80;
  var sources = window.__cbSources = new WeakMap();
  if (typeof MutationObserver === 'function') new MutationObserver(function (all) {
    all.forEach(function (m) {
      if (!m.removedNodes.length || m.target.nodeType !== 1 || !m.target.hasAttribute('data-processed') || sources.has(m.target)) return;
      sources.set(m.target, [].map.call(m.removedNodes, function (n) { return n.nodeType === 8 ? '' : n.textContent; }).join(''));
    });
  }).observe(document, { subtree: true, childList: true });
  function shaped(m) { return !!m && typeof m.run === 'function' && typeof m.initialize === 'function'; }
  if (shaped(window.mermaid)) {
    document.head.insertAdjacentHTML('beforeend', '<style>.mermaidTooltip{top:0;left:0}</style>');
    return;
  }
  function post(msg) {
    try { msg.cb = CB; window.parent.postMessage(msg, '*'); return true; } catch (e) { return false; }
  }
  function settle(job, svgs) {
    for (var i = 0; i < job.nodes.length; i++) {
      var svg = typeof svgs[i] === 'string' && svgs[i] ? svgs[i] : null;
      if (svg) job.nodes[i].innerHTML = svg;
      else job.nodes[i].removeAttribute('data-processed');
    }
    job.resolve(typeof svgs[0] === 'string' && svgs[0] ? svgs[0] : null);
  }
  function pump() {
    var id, live = false;
    for (id in pending) { live = true; post(pending[id].msg); }
    if (!live || ++ticks < RESEND_TICKS) { if (!live) { clearInterval(timer); timer = null; } return; }
    clearInterval(timer);
    timer = null;
    for (id in pending) { var job = pending[id]; delete pending[id]; settle(job, []); }
  }
  function ask(nodes, sources) {
    var id = 'sm' + (++seq);
    return new Promise(function (resolve) {
      var msg = { type: 'mermaid', requestId: id, sources: sources, config: config };
      var job = { nodes: nodes, resolve: resolve, msg: msg };
      pending[id] = job;
      if (!post(msg)) { delete pending[id]; settle(job, []); return; }
      if (!timer) { ticks = 0; timer = setInterval(pump, RESEND_MS); }
    });
  }
  window.addEventListener('message', function (ev) {
    if (ev.source !== window.parent) return;
    var d = ev.data;
    if (!d || typeof d !== 'object' || d.cb !== CB || d.type !== 'diagrams') return;
    var job = pending[d.requestId];
    if (!job) return;
    delete pending[d.requestId];
    settle(job, Array.isArray(d.svgs) ? d.svgs : []);
  });
  function run(opts) {
    opts = opts || {};
    var raw = opts.nodes
      ? (opts.nodes.length === undefined ? [opts.nodes] : [].slice.call(opts.nodes))
      : [].slice.call(document.querySelectorAll(opts.querySelector || '.mermaid'));
    var nodes = [], sources = [];
    for (var i = 0; i < raw.length; i++) {
      var el = raw[i];
      if (!el || !el.getAttribute || el.getAttribute('data-processed') === 'true') continue;
      var src = String(el.textContent || '').trim();
      if (!src) continue;
      el.setAttribute('data-processed', 'true');
      nodes.push(el);
      sources.push(src);
    }
    if (!nodes.length) return Promise.resolve();
    return ask(nodes, sources);
  }
  function initialize(c) {
    config = c && typeof c === 'object' ? c : {};
    if (config.startOnLoad !== undefined) api.startOnLoad = !!config.startOnLoad;
  }
  var api = {
    startOnLoad: true,
    initialize: initialize,
    run: run,
    init: function (c, nodes) {
      if (c && typeof c === 'object') initialize(c);
      return run(nodes ? { nodes: typeof nodes === 'string' ? document.querySelectorAll(nodes) : nodes } : undefined);
    },
    render: function (id, text) {
      return ask([], [String(text == null ? '' : text)]).then(function (svg) {
        if (!svg) throw new Error('the board could not draw this diagram');
        return { svg: svg, bindFunctions: function () {} };
      });
    },
    contentLoaded: function () { if (api.startOnLoad) run(); },
  };
  window.mermaid = api;
  window.addEventListener('load', function () { api.contentLoaded(); });
})();</script>`;
}

/** The `srcdoc` every html stage gets, whole-block or nested in a question's
 * context (renderContextInner, below) alike: the margin reset, the engine
 * prelude if this stage has a diagram at all, the mock's own markup, then the
 * stage-side agent script -- one construction, so the two call sites can never
 * drift apart on what a stage actually is.
 *
 * The prelude is strictly conditional and sits BEFORE the mock's own markup:
 * a stage with no diagram in it names no engine and its page's bytes are exactly
 * what they were before any of this existed, and a stage with one has the engine
 * live before its own first script. Both tags are head-only elements, so they
 * hoist out of `body` with the margin reset already there (see renderHtmlBlock's
 * own comment on that hoist) and no `dom` anchor's index chain shifts. The page kit's
 * stylesheet, in a stage given the kit alone (`page`), stands there for the same reason. */
export function buildStageSrcdoc(block, page = null) {
  const prelude = stageCarriesMermaid(block.html) ? stageMermaidPrelude() : '';
  return STAGE_MARGIN_RESET + prelude + (page ? kitStyle(page) : '') + block.html + stageAgentScript(page);
}

// --- A page carries each stage once (ADR 122) ------------------------------------
//
// A stage's content reaches the page in its frame's `srcdoc` and nowhere else. The
// page's own copy of the board (`#board-data`, and the `board` every live push
// carries) leaves the html out (boardForClient), and a push leaves out each stage
// the tab already holds (holdStages): a 24 MB stage serves a page of about 24 MB, and
// a Send re-sends no stage.

/** Marks an html block a push renders held (stageFrame). A Symbol, so nothing parsed
 * from JSON, posted or stored, can carry it: holdStages alone sets it, on a view of
 * the board built for one push. */
const HELD_STAGE = Symbol('held stage');

/** An html stage's frame. `data-sha` names its content by the block's stored `sha`
 * (src/board.mjs), and is what src/ui.mjs keys on to keep a live frame through a push
 * whose frame in the same place names the same sha: the same element, so the mock
 * keeps its state (a paused video its second). A held block's frame goes out empty
 * and marked `data-held`: the tab already holds that stage, and src/ui.mjs puts the
 * live frame in its place (or, for a tab that turns out not to hold it, fills it
 * from the page). A push, a tab's own reads of the page and the page as served are
 * rendered from a held view (src/server.mjs), the last holding every round but the one
 * on screen (holdRoundsOffScreen); the archived page carries every stage in its frame.
 *
 * A named round's stage (`page`) names the page after its sha, since the same html is
 * another document with the kit in it and without. `name` is the frame's for a screen reader. */
function stageFrame(block, page = null, name = block.title) {
  const sha = block.sha ? ` data-sha="${escAttr(page ? `${block.sha}.${page}` : block.sha)}"` : '';
  const kit = page ? ` data-kit title="${escAttr(name || (page === 'go' ? 'Go page' : 'Landing'))}"` : '';
  return block[HELD_STAGE]
    ? `<iframe class="html-stage" sandbox="allow-scripts"${kit}${sha} data-held></iframe>`
    : `<iframe class="html-stage" sandbox="allow-scripts"${kit}${sha} srcdoc="${escAttr(buildStageSrcdoc(block, page))}"></iframe>`;
}

/** `blocks` with `fn` applied to every html block, wherever it sits: top level, a
 * question's context or `today`, a compare side, a rendered-variant option (the tree
 * src/patch.mjs's flattenBlocks walks). Every block is a copy; keys keep their order,
 * so the JSON of what `fn` leaves alone is byte for byte the stored block's. */
function mapStages(blocks, fn) {
  const visit = b => {
    if (!b || typeof b !== 'object') return b;
    let out = b.kind === 'html' ? fn(b) : { ...b };
    if (Array.isArray(b.context)) out.context = b.context.map(visit);
    if (b.left && b.left.block) out.left = { ...b.left, block: visit(b.left.block) };
    if (b.right && b.right.block) out.right = { ...b.right, block: visit(b.right.block) };
    if (Array.isArray(b.options)) out.options = b.options.map(o => (o && o.block ? { ...o, block: visit(o.block) } : o));
    if (b.today) out.today = visit(b.today);
    if (Array.isArray(b.shots)) out.shots = b.shots.map(s => (s ? { ...s, after: visit(s.after), before: visit(s.before) } : s));
    return out;
  };
  return (blocks || []).map(visit);
}

/** The page's own copy of the board: what renderBoardPage inlines as `#board-data`
 * and what every live push carries as `board` (src/server.mjs), one function so a
 * push and a later reload carry the same bytes. `comments` are `resolvedComments`,
 * the shape src/ui.mjs places pins from (this file's header comment).
 *
 * Left out: `cwd`, the reader's local project path, which nothing in the page reads
 * and an archive would hand to whoever it is sent to; the stranded rule's daemon-only
 * bookkeeping (`stripDaemonOnly`, src/board.mjs, says why); and every html block's
 * `html`, which the page carries once, in the stage's frame. Nothing in src/ui.mjs
 * reads a stage's html off the board: the push diff (src/patch.mjs) sees a stage change through its `sha`, which stays. In its
 * place `marks` holds, by block id, what each stage that names parts, Show steps, figures or graphs
 * names, as stored (src/stage-marks.mjs), which the page joins to the positions the stage reports, with
 * the `headings` of each that has any: a comment's part is named by its section, and full size lists
 * them where the stage names no part. Beside the
 * blocks and never in one: a tab open across an update would read each such block as changed,
 * and draw it again over what is being typed on it.
 *
 * `stageHtml` keeps the html: the copy a page script from before ADR 122 holds, whose
 * diff sees a stage change through its html, so a copy without it would read as every
 * stage changed (src/server.mjs serves it only to such a script). */
export function boardForClient(board, resolvedComments, { stageHtml = false } = {}) {
  const { cwd: _cwd, ...client } = stripDaemonOnly({ ...board, comments: resolvedComments });
  if (!stageHtml) {
    const named = {};
    client.blocks = mapStages(client.blocks, block => {
      const { html: _html, ...stage } = block;
      const own = stageMarks(block);
      const headings = stageHeadings(block);
      const marks = headings.length ? { ...own, headings } : own;
      if (Object.values(marks).some(names => names.length)) named[block.id] = marks;
      return stage;
    });
    if (Object.keys(named).length) client.marks = named;
  }
  return client;
}

/** The sha of every html stage in `blocks`, wherever it sits. */
export function stageShas(blocks) {
  const shas = new Set();
  mapStages(blocks, b => { if (b.sha) shas.add(b.sha); return b; });
  return shas;
}

/** `blocks` as a push renders them: each html stage whose sha is in `held` renders
 * held (stageFrame), since the tab the push goes to already holds that stage. Keyed on
 * the content, not the block: an amend that re-posts a question re-mints the ids of the
 * blocks nested in it (src/board.mjs's resolveBlockId), so a stage in its context comes
 * back under a new id with the same sha. src/server.mjs passes the stages the same
 * block held before the amend it pushes, so an amend that changes a stage still
 * carries it, and one that leaves it as it was carries none. */
export function holdStages(blocks, held) {
  if (!held || !held.size) return blocks;
  return mapStages(blocks, b => (b.sha && held.has(b.sha) ? { ...b, [HELD_STAGE]: true } : b));
}

/** `board` with every html stage held, nested ones included, in each top-level block
 * `keepWhole` does not keep: the one holding behind holdAllStages and
 * holdRoundsOffScreen. `board` itself when no stage is held. */
function holdStagesWhere(board, keepWhole) {
  let held = false;
  const hold = b => {
    if (!b.sha) return b;
    held = true;
    return { ...b, [HELD_STAGE]: true };
  };
  const blocks = board.blocks.map(b => (keepWhole(b) ? b : mapStages([b], hold)[0]));
  return held ? { ...board, blocks } : board;
}

/** `board` with every html stage held: what a Send's push renders (a Send changes no
 * block), and what a tab's catch-up reads (src/server.mjs's handleGetPage), since the
 * tab already holds every stage. */
export function holdAllStages(board) {
  return holdStagesWhere(board, () => false);
}

/** The round a board page opens on: its newest (ADR 42). renderBoardPage paints it
 * current, src/ui.mjs reads it back off the page, and holdRoundsOffScreen keeps its
 * stages whole. */
export function roundInView(board) {
  return board.rounds.length ? board.rounds[board.rounds.length - 1].n : 1;
}

/** `board` with every html stage held outside the round the page opens on (roundInView):
 * the page the live route serves (src/server.mjs's handleGetPage, ADR 164). A round's
 * blocks sit at the top level of `board.blocks`, each naming its round, and a stage nested
 * in one is held with it. src/ui.mjs fills a round's held stages when it is shown
 * (fillHeldStages). */
export function holdRoundsOffScreen(board) {
  const inView = roundInView(board);
  return holdStagesWhere(board, b => b.round === inView);
}

/** The frame of each html stage in `blocks`, nested ones included, whose sha is in
 * `shas`, once per sha, each as the full page renders it: what a fill reads
 * (src/server.mjs's handleGetPage, src/ui.mjs's fillHeldStages), which takes the
 * `srcdoc` of each `iframe.html-stage` by its `data-sha` and nothing else. */
export function renderStageFrames(blocks, shas) {
  const frames = new Map();
  mapStages(blocks, b => {
    if (!b.sha) return b;
    for (const page of [null, ...PAGE_NAMES]) {
      const name = page ? `${b.sha}.${page}` : b.sha;
      if (shas.has(name) && !frames.has(name)) frames.set(name, stageFrame(b, page));
    }
    return b;
  });
  return [...frames.values()].join('\n');
}

/** The awaited page's own send control (ADR.md
 * entries 45, 46, 40). `.page-comments` (renderHtmlBlock's fullpage branch,
 * below) carries an entirely different surface depending on whether `round` is
 * *awaited* right now (CONTEXT.md), computed by `roundIsCurrentlyAwaited`
 * (src/badge.mjs) against `nowMs` -- the SAME predicate the header pill reads,
 * so the two can never disagree about whether this page can be commented on:
 *
 *   - never awaited at all, sent, timed out, or expired mid-wait (AC 8, AC 11's
 *     fallback, AC 12): no compose form, no hint, no send control -- only
 *     whatever comments are already on record for this block, rendered exactly
 *     as `commentArea` renders them for any other block. The `comment-list` div
 *     is still emitted even empty: a comment queued CLIENT-SIDE the instant
 *     before a wait died has nowhere else to keep rendering ("comments already
 *     left stay on screen", AC 12), and src/ui.mjs's refreshPins looks this id
 *     up by the same convention every block's list uses.
 *   - open and awaited, short of its deadline: the live surface -- the Tray's
 *     order (CONTEXT.md): the list first, then the comment box, which opens
 *     over the mock (the hint line while the list is empty teaches the
 *     click-to-comment gesture, since comment mode already starts ON here and
 *     the toggle itself is no longer what reveals the gesture), then the send
 *     control labelled for exactly what it will send ("Nothing to add" at
 *     zero, "Send N comments" above it, AC 4) with Discuss beside it.
 *   - sent: the same live markup as the open case, `historical` true -- the
 *     identical treatment `commentArea` already gives every other block's form
 *     once its round has gone out ("read-only like any other sent round", this
 *     ticket's own Testing section), rather than a third shape to keep in sync.
 *
 * `round` can in principle be missing (a block whose round record vanished);
 * treated as closed rather than thrown on, the same defensive default AC 8's
 * "never awaited" gets from `roundIsAwaitedOpen`'s own `!!round` guard.
 *
 * `open` here means `roundIsAwaitedOpen` (src/badge.mjs) alone -- status and
 * `awaited`, nothing else -- deliberately NOT `roundIsCurrentlyAwaited`'s
 * stricter "and the deadline hasn't passed yet": that third fact needs a wall
 * clock, and this function has to stay a pure one of the board JSON (see
 * badge.mjs's own header comment on the split). An open, awaited round whose
 * deadline already lapsed therefore still renders the LIVE surface here; the
 * live downgrade to the closed one the instant that becomes true happens
 * entirely in src/ui.mjs, before the reader can act on the stale form (AC 12). */
function renderPageCommentPanel(block, round, commentsByBlock) {
  const blockId = block.id;
  const sent = !!round && round.status === 'sent';
  const open = roundIsAwaitedOpen(round);
  if (!sent && !open) {
    return `<div class="comment-list" id="comment-list-${escAttr(blockId)}">${commentItemsHtml(block, commentsByBlock)}</div>`;
  }
  const historical = sent;
  const count = (commentsByBlock.get(blockId) || []).length;
  const label = count === 0 ? 'Nothing to add' : `Send ${count} comment${count === 1 ? '' : 's'}`;
  const showHint = open && count === 0;
  const hint = showHint
    ? `<p class="page-comment-hint">Click anywhere on the page to leave a comment.</p>`
    : '';
  // The queued list first, the send bar last (the Tray, CONTEXT.md), and the comment
  // box between them in the document alone: open, it stands beside its part of the
  // mock. `.comment-list-wrap` is what scrolls, so the send bar never does.
  return `
    <div class="comment-list-wrap"><div class="comment-list" id="comment-list-${escAttr(blockId)}">${commentItemsHtml(block, commentsByBlock)}</div></div>
    ${commentFormHtml(blockId, historical)}
    <div class="page-send-bar" data-round="${round.n}">
      ${hint}
      <button type="button" class="btn-discuss page-discuss-btn" data-round="${round.n}"${historical ? ' disabled' : ''}>Discuss in chat</button>
      <button type="button" class="btn-send page-send-btn" data-round="${round.n}"${historical ? ' disabled' : ''}>${escHtml(label)}</button>
    </div>`;
}

/** A raw HTML stage, for hand-mocked UI previews with no source file — the one
 * context kind passed by value (see PROTOCOL.md Blocks). Rendered inside a
 * sandboxed iframe so the mock's own markup/CSS/script never leaks into or
 * clashes with the board page — including its SCRIPT, not merely its CSS and
 * markup, since `allow-same-origin` was dropped (see the stage-channel comment
 * above stageAgentScript): the frame's browsing context is genuinely
 * cross-origin from the daemon's own, so `contentDocument`/
 * `contentWindow.document` are unreachable from the parent, and element-level
 * click-to-comment goes over the `stageAgentScript` postMessage channel instead.
 * `pin-layer` is an empty, absolutely positioned sibling over the iframe that
 * src/ui.mjs populates with numbered pins for `dom` anchors, positioned from
 * geometry the stage itself reports (never written to here, since that needs a
 * real, live DOM).
 *
 * `fullpage`: this stage is the whole board (ADR.md entry 33), so it renders
 * with no kicker at all and its comment surface floats over the frame instead of
 * sitting under it. What does NOT change is everything the stage gesture is
 * built on: the same `.block.html-block` section carrying the same
 * `data-block-id`, the same `.stage-wrap` > `.html-stage` + `.pin-layer`
 * nesting, and the same `srcdoc` bytes. src/ui.mjs's message listener finds a
 * stage's block by `frame.closest('.html-block')` and its pin layer by
 * `section.querySelector('.pin-layer')` — markup that dropped either would kill
 * click-to-anchor, hover and pin placement on exactly the boards this layout
 * exists for, and would do it silently (every stage message would simply be
 * dropped at that lookup).
 *
 * The kicker's comment button and the frame's Pull-out go rather than being
 * hidden, since neither holds any state: the header's own Comment switch covers
 * the page's one mock, and the Pull-out
 * opens at full size what already fills the viewport (ADR.md entry
 * 120). The send bar is the
 * opposite case and is deliberately still emitted: see renderBoardPage.
 * Nor does a page board's stage ever render opened (stageRendersOpened): it has
 * no fold to open, since it already fills the window.
 *
 * `folds` (default true) is false for a stage in a variant option's card
 * (renderVariantOption), which clips at the cap rather than folding, and so
 * carries no fold bar.
 *
 * `sideLabel`: a compare side's label, which this stage's head row then opens
 * with (renderCompareSide).
 *
 * `page`: the name this top-level stage's round was given. It is then a piece of one page,
 * drawn with no head, no Pull-out and no fold; its title names the frame.
 *
 * `picture`: `{ page, name }` of a strip's screen drawn with the kit (renderStripShot). */
function renderHtmlBlock(block, board, commentsByBlock, historical, fullpage = false, folds = true, sideLabel = '', page = null, picture = null) {
  if (page && !block.error) {
    return `
<section class="block html-block" data-block-id="${escAttr(block.id)}" data-block-kind="html">
  <div class="stage-wrap">
    ${stageFrame(block, page)}
    <div class="pin-layer" data-block-id="${escAttr(block.id)}"></div>
  </div>
  ${cardSummary(block)}${cardDetails(block)}
  ${commentArea(block, commentsByBlock, historical)}
</section>`;
  }
  const head = blockCardHead(block, commentButton(block.id, board), sideLabel);
  // A referenced source can fail to resolve (sliced
  // with lines/section, over the byte cap, or outside the confinement boundary) --
  // same block-level-error shape as renderMarkdownBlock/renderCodeBlock/
  // renderMermaidBlock, stage chrome dropped since there is nothing to stage.
  if (block.error) {
    return `
<section class="block html-block" data-block-id="${escAttr(block.id)}" data-block-kind="html">
  ${head}
  ${resolveErrorNote(block)}
  ${pageDomPinLayer(block.id)}
  ${cardDetails(block)}
  ${commentArea(block, commentsByBlock, historical)}
</section>`;
  }
  // A referenced file's resolved text lands in `block.html` exactly where a
  // hand-mocked stage's by-value text always did (src/board.mjs's normalizeBlock),
  // so the srcdoc stageFrame builds here is the SAME for both.
  //
  // STAGE_MARGIN_RESET carries no colour at all, only the margin/padding reset, so
  // html/body stay transparent and the parent-controlled `--stage-bg`
  // (`.html-stage`, src/styles.mjs) still shows through wherever the mock itself
  // paints nothing -- without the reset the UA default `body { margin: 8px }`
  // shows that background through an 8px gutter on every side of every
  // hand-authored mock.
  //
  // It is deliberately a LEADING <style> tag, not an explicit <html><head>...
  // </head><body>...</body></html> wrapper. A real browser only hoists a leading
  // run of head-only elements (HEAD_ONLY_TAGS -- style/script/meta/link/title/
  // base) out of `document.body` when the srcdoc is parsed as the bare fragment it
  // actually is (see src/anchor.mjs's own HEAD_ONLY_TAGS comment). An explicit
  // `<body>` opened before block.html's own leading `<style>` -- the ordinary case
  // for a mock that styles itself -- stops that hoist dead: once body is
  // genuinely, explicitly open, the HTML parsing algorithm inserts a subsequent
  // style/script tag as an ordinary CHILD of body instead of reopening head for
  // it, which shifts every `dom`-anchor ref index by one and breaks exactly the
  // mocks this exists to support (test/check-click.mjs's C2 check fails hard on an
  // explicit-body wrapper here). A leading `<style>` has no such cost: it is
  // itself the first element of that same head-only run, so it hoists out of body
  // alongside a mock's own leading `<style>`, in encounter order, and a <style>
  // element's rules apply wherever it ends up in the tree regardless.
  const frame = picture ? stageFrame(block, picture.page, picture.name) : stageFrame(block);
  if (fullpage) {
    const round = board.rounds.find(r => r.n === block.round);
    return `
<section class="block html-block" data-block-id="${escAttr(block.id)}" data-block-kind="html">
  <div class="stage-wrap">
    ${frame}
    <div class="pin-layer" data-block-id="${escAttr(block.id)}"></div>
  </div>
  <div class="page-comments">${renderPageCommentPanel(block, round, commentsByBlock)}</div>
</section>`;
  }
  const opened = stageRendersOpened(block, commentsByBlock, folds);
  return `
<section class="block html-block${opened ? ' stage-opened' : ''}" data-block-id="${escAttr(block.id)}" data-block-kind="html">
  ${head}
  <div class="stage-wrap">
    ${frame}
    <div class="pin-layer" data-block-id="${escAttr(block.id)}"></div>
    ${pullOut(block.id, 'stage')}
  </div>
  ${folds ? stageFoldBar(opened) : ''}
  ${cardDetails(block)}
  ${commentArea(block, commentsByBlock, historical)}
</section>`;
}

/** One side of a compare. A stage or a diagram takes the side's label into its
 * own head row, ahead of its title, Comment button and chip, so its picture
 * starts one row under the side's top, level with the other side's. The label
 * moves in rather than the head moving out: the block's section keeps the
 * children renderBlock gives it at top level, which src/board.mjs re-renders to
 * resolve a page-scoped comment's path. Any other side keeps its label above
 * its block. */
function renderCompareSide(side, board, commentsByBlock, historical, folds = true) {
  const label = `<div class="compare-label">${escHtml(side && side.label ? side.label : '')}</div>`;
  const block = side && side.block ? side.block : null;
  const body = !block ? '<p class="unsupported-widget">no content</p>'
    : block.kind === 'html' ? renderHtmlBlock(block, board, commentsByBlock, historical, false, folds, label)
    : block.kind === 'mermaid' ? renderMermaidBlock(block, board, commentsByBlock, historical, label)
    : renderBlock(block, board, commentsByBlock, historical, false, folds);
  const labelInHead = block && (block.kind === 'html' || block.kind === 'mermaid');
  return `<div class="compare-side"${holdsStage(block) ? ' data-unboxed' : ''}>
    ${labelInHead ? body : `${label}
    ${body}`}
  </div>`;
}

/** The side-by-side comparison stage inherited from /example, used whenever two
 * candidate designs exist. Each side is itself a content block (markdown/code/
 * mermaid/html), rendered by that kind's own renderer, so a side holding an
 * `html` stage or a `mermaid` diagram keeps that kind's own comment affordance
 * here exactly as it has it anywhere else -- ADR.md entry 28 draws the rule on
 * kind, never on position -- with the side's label on the same row
 * (renderCompareSide). A side holding `markdown` or `code` has none, for the
 * same reason and just as positionally.
 *
 * No commentButton/commentArea/pageDomPinLayer on the wrapper itself (ADR
 * "Commenting is confined to content blocks", 2026-08-01): `compare` is a grid
 * around two nested blocks, not content of its own. This is a narrowing from
 * the earlier design this comment used to describe -- `.compare-side`'s
 * label and a side with no content block (`renderCompareSide`'s "no content"
 * fallback) were previously anchorable via a page-scoped pin-layer on this
 * outer section; that is an accepted, documented cost now (a comparison can no
 * longer be commented on as a whole, only one side or the other), not an
 * oversight -- there is nothing left on this wrapper that could ever populate
 * a pin here, so the layer itself would be permanently empty markup.
 *
 * `folds` passes renderBlock's own through to both sides, so a comparison in a
 * variant option's card keeps its stages clipped there too. */
function renderCompareBlock(block, board, commentsByBlock, historical, folds = true) {
  return `
<section class="block compare-block" data-block-id="${escAttr(block.id)}" data-block-kind="compare"${holdsPicture(block) ? ' data-unboxed' : ''}>
  ${blockCardHead(block)}
  <div class="compare-grid">
    ${renderCompareSide(block.left, board, commentsByBlock, historical, folds)}
    ${renderCompareSide(block.right, board, commentsByBlock, historical, folds)}
  </div>
  ${cardDetails(block)}
</section>`;
}

/** `page` is the name of the strip's round, which gives the kit to a screen that is a picture
 * of the kit's own. */
function renderStripShot(shot, n, board, commentsByBlock, historical, folds, page) {
  const picture = (block, name) => (page && isKitPicture(block.html) ? { page, name } : null);
  const title = `<span class="strip-shot-title">${escHtml(shot.title)}</span>`;
  const covered = coveredElsewhere(board);
  const after = shot.after ? renderHtmlBlock(shot.after, covered, commentsByBlock, historical, false, folds, title, null, picture(shot.after, shot.title)) : '';
  const note = shot.summaryHtml
    ? `<details class="card-details strip-note"><summary>Note</summary><div class="md-content">${withCopyButtons(shot.summaryHtml)}</div></details>`
    : '';
  const before = shot.before
    ? `<details class="strip-before"><summary>Before</summary>${renderHtmlBlock(shot.before, covered, commentsByBlock, historical, false, folds, '', null, picture(shot.before, `${shot.title}, before`))}</details>`
    : '';
  return `<div class="strip-shot" role="listitem" data-shot="${n}">${after}${note}${before}</div>`;
}

function renderStripJump(shot, n, boardId) {
  const picture = typeof shot.thumb === 'string' && IMAGE_NAME.test(shot.thumb) ? `<img class="strip-jump-thumb" src="${escAttr(`${boardId}/${shot.thumb}`)}" alt="">` : '';
  return `<button type="button" class="strip-jump${picture ? '' : ' strip-jump-chip'}" data-shot="${n}" title="${escAttr(shot.title)}">${picture}<span class="strip-jump-marks"><span class="strip-jump-n">${n}</span><span class="strip-jump-seen" hidden>\u2713</span><span class="strip-jump-notes" hidden></span></span></button>`;
}

const STRIP_NAV = `<span class="strip-nav"><button type="button" class="strip-step" data-strip-step="-1" aria-label="Previous screen">\u2039</button><span class="strip-at" aria-live="polite"></span><button type="button" class="strip-step" data-strip-step="1" aria-label="Next screen">\u203A</button></span>`;

/** Whether a landing's strip stands after its merge question, among what the page keeps closed
 * (ADR 184). One before the question is a landing's from before its page had closed rows. */
function standsInRow(block, board, page) {
  if (page !== 'landing') return false;
  const own = board.blocks.filter(b => b.round === block.round);
  const asked = own.findIndex(b => b.kind === 'question' && b.action === 'merge');
  return asked !== -1 && own.findIndex(b => b.id === block.id) > asked;
}

/** The controls stand in one bar ahead of the screens, a child of what holds them, so it
 * sticks under the header for as long as any of the strip is in the window. `row` draws the
 * strip as a closed row, the kit's `row` in the board's own colours. */
function renderStripBlock(block, board, commentsByBlock, historical, folds = true, page = null, row = false) {
  const shots = block.shots || [];
  const screens = `${shots.length} ${shots.length === 1 ? 'screen' : 'screens'}`;
  const count = `<span class="strip-count">${screens}</span>`;
  const [head, foot] = row
    ? [`<details class="strip-fold"><summary><span class="strip-fold-title">${escHtml(block.title)}</span>${statusChip(block.status)}<small>${screens}</small></summary>`, '</details>']
    : [cardHead(cardTitle(block.title), count, statusChip(block.status)), ''];
  return `
<section class="block strip-block${row ? ' strip-shut' : ''}" data-block-id="${escAttr(block.id)}" data-block-kind="strip">
  ${head}${cardSummary(block)}
  <div class="strip-bar">${STRIP_NAV}<div class="strip-jumps" role="group" aria-label="Screens">${shots.map((shot, i) => renderStripJump(shot, i + 1, board.id)).join('')}</div>${commentButton(null, board)}</div>
  <div class="strip-row" role="list">${shots.map((shot, i) => renderStripShot(shot, i + 1, board, commentsByBlock, historical, folds, page)).join('')}</div>
  ${cardDetails(block)}${foot}
</section>`;
}

/** Dispatch by block kind. `historical` (default false) is true once the block's
 * round has been sent — see renderQuestionBlock for the answer widgets; every
 * other kind threads it into its own commentArea() too, so a sent round's comment
 * form goes inert along with its answers rather than staying a second, live place
 * to add to an exchange that already went out. Exported so
 * src/server.mjs can render a single block's fragment for an SSE amend push
 * without duplicating the dispatch.
 *
 * `fullpage` (default false) is the page-board layout (ADR.md entry 33), and
 * only `html` reads it — it is exactly "this stage IS the board", which no other
 * kind can ever be, since a board carrying anything else is not a page board at
 * all. Threaded rather than derived here: the shape rule is a property of the
 * BOARD (isPageBoard, below), and a block cannot see the board it sits in.
 *
 * `folds` (default true) is whether a stage rendered here can fold, and so
 * render opened (stageRendersOpened): false in a variant option's card, threaded
 * for the same reason -- a block cannot see the card it sits in.
 *
 * A top-level block of a round its post named a go page or a landing is drawn bare, with
 * no card of its own ('.block.bare', src/styles.mjs) and nothing folded: only a top-level
 * block carries its `round`, so one nested in it is drawn as it is anywhere else. */
export function renderBlock(block, board, commentsByBlock, historical = false, fullpage = false, folds = true) {
  const page = roundPageName(board, block.round);
  if (page) return renderNamedBlock(block, board, commentsByBlock, historical, page);
  const lead = leadsQuestions(block, board);
  if (lead) return renderLeadBlock(block, board, commentsByBlock, historical, folds, lead.first);
  switch (block.kind) {
    case 'markdown': return renderMarkdownBlock(block);
    case 'question': return renderQuestionBlock(block, board, commentsByBlock, historical);
    case 'mermaid': return renderMermaidBlock(block, board, commentsByBlock, historical);
    case 'code': return renderCodeBlock(block);
    case 'html': return renderHtmlBlock(block, board, commentsByBlock, historical, fullpage, folds);
    case 'compare': return renderCompareBlock(block, board, commentsByBlock, historical, folds);
    case 'strip': return renderStripBlock(block, board, commentsByBlock, historical);
    default: return '';
  }
}

/** The name round `n`'s post gave it, `'go'` or `'landing'`, or null: a round only read as
 * one from its question or title keeps the look it was posted in. */
function roundPageName(board, n) {
  const round = n === undefined ? null : (board.rounds || []).find(r => r.n === n);
  return round && PAGE_NAMES.includes(round.page) ? round.page : null;
}

function renderNamedBlock(block, wholeBoard, commentsByBlock, historical, page) {
  const board = coveredElsewhere(wholeBoard);
  const drawn = block.kind === 'markdown' ? renderMarkdownBlock(block, false)
    : block.kind === 'html' ? renderHtmlBlock(block, board, commentsByBlock, historical, false, false, '', page)
    : block.kind === 'strip' ? renderStripBlock(block, board, commentsByBlock, historical, false, page, standsInRow(block, board, page))
    : renderBlock({ ...block, round: undefined }, board, commentsByBlock, historical, false, false);
  return drawn.replace('<section class="block ', '<section class="block bare ');
}

/** Groups comments ALREADY run through resolveComment (see renderBoardPage below)
 * by the block they attach to. Exported so src/server.mjs can build the same
 * grouping when rendering an SSE fragment as renderBoardPage uses for the full
 * page -- resolving once per render, here, rather than once per call site, is
 * what keeps a pin's resolved/lost styling and its block's comment-list entry
 * from ever disagreeing about the same comment (see this file's header comment). */
export function groupCommentsByBlock(resolvedComments, boardId = null) {
  const map = new Map();
  // The board the comments are on, which a comment's images are drawn under
  // (`sentImagesHtml`); every comment in one map is from one board.
  map.boardId = boardId;
  for (const resolved of resolvedComments) {
    if (!map.has(resolved.blockId)) map.set(resolved.blockId, []);
    map.get(resolved.blockId).push(resolved);
  }
  return map;
}

/** Render one round as a self-contained `<section class="round ...">`: its blocks
 * in board order, `round-open` while it's still live and editable, `round-history`
 * once it has been sent. A sent round's answers stay fully readable (prompt,
 * choice, note all come from board.answers exactly as the open-round path reads
 * them) but every widget renders `disabled` — see renderQuestionBlock — so it is
 * never a second, stale place to edit the same question. "A board is a
 * session-scoped thread with rounds": a sent round stays readable and stops being
 * editable. ADR.md entry 42 moved that from a history rail stacked under the open
 * round to a page of its own, and a flip keeps the guarantee (src/ui.mjs's
 * goToRound puts `sent-page` on <body> when a sent page is the one showing, which
 * is what reaches the send bar — the one control no round-scoped mechanism can).
 * Exported so this is also what
 * src/server.mjs renders for an SSE push of a brand-new round — the full page and a
 * live push produce byte-identical markup for the same round, which is what makes
 * a client that reconnects mid-thread indistinguishable from one that was there the
 * whole time. */
export function renderRoundSection(board, roundN, commentsByBlock) {
  const round = board.rounds.find(r => r.n === roundN);
  // Sent is the only history: a round is editable until somebody answers it. ADR 114
  // narrows ADR 69 here -- an `abandoned` round (the conversation declared a boundary and
  // walked away, `abandonOpenRounds` in src/board.mjs) still accepts a Send and stores it,
  // so its widgets and comment forms must render LIVE, on the server too, or a reload
  // would take back what the page kept. Nine typed answers were lost to the other reading
  // on 2026-09-09. Identical for every board written before that state existed, which only
  // ever carry `open` or `sent`.
  const historical = !!(round && round.status === 'sent');
  const blocksForRound = board.blocks.filter(b => b.round === roundN);
  // Both of these are DERIVED from the board rather than passed in, and that is
  // load-bearing: src/server.mjs renders an SSE push through this same function,
  // and a parameter the two callers could disagree about is exactly how the two
  // paths stop being byte-identical (test/check-pure.mjs pins that they are).
  //
  // fullpage: a round whose blocks are one rendered artifact and nothing else is
  // a page, filling the viewport (ADR.md entry 42 -- "a page-board round is one
  // page ...; a question round is another"). Per ROUND, not per board, since a
  // thread keeps its single board: the artifact stays a full-viewport page for
  // good, and the question round that follows it is an ordinary round on the
  // next page. current: the board opens on its newest round, so that is the one
  // page rendered visible at first paint (src/styles.mjs hides the rest).
  const fullpage = isPageRound(blocksForRound, round);
  const page = roundPageName(board, roundN);
  const current = board.rounds.length > 0 && roundInView(board) === roundN;
  const blocksHtml = blocksForRound.map(b => renderBlock(b, board, commentsByBlock, historical, fullpage)).join('\n');
  // The round's own title, when it has one (src/board.mjs stores it per round). A
  // thread routinely runs several rounds across several branches, and a rail of
  // identical "Round 1/2/3" headings tells the reviewer nothing about which is which.
  // Escaped as one string with the rest of the label, so a title carrying `<` is text.
  const title = (round && round.title) || '';
  const base = roundPageLabel(roundN, title);
  const label = historical ? `${base} · sent` : base;
  // An open round has a top (.round-label above) but used
  // to render nothing at all after its last block, so running out of scroll and
  // reaching the actual end read identically. This closes it with a rail naming the
  // round and its question count -- a sent round already gets its own "· sent" label
  // and history-rail treatment (below), so the end rail is for the open round only;
  // src/ui.mjs's markRoundHistory strips it back out the moment a round goes to
  // history live, so the two never disagree about which rounds carry one (QUIRKS.md
  // "the stylesheet and the markup are checked against each other" -- same discipline
  // applied to server markup vs. its live-transition twin). Question count is a plain
  // top-level count, matching what the send bar's own arming logic (src/ui.mjs) walks
  // -- a block nested in a question's context or a compare side is not one the
  // reviewer answers, so it isn't one of "how many questions it held" either.
  const questionCount = blocksForRound.filter(b => b.kind === 'question').length;
  const endTag = `end of round ${roundN} · ${questionCount} question${questionCount === 1 ? '' : 's'}`;
  const endRail = historical || fullpage ? '' : `
  <div class="round-end"><span class="line"></span><span class="tag">${escHtml(endTag)}</span><span class="line"></span></div>`;
  // An artifact round keeps its section (data-round is how a push, an amend and
  // the outline all find a round, and the section IS the page). It never draws
  // the closing rail or its chip line, sent or not: the "Round N"
  // chip and the rail are chrome ABOUT a round, printed over a full-viewport
  // artifact, and the outline already names the round
  // for anyone who needs it -- exactly the "no card, no kicker" noise this
  // layout exists to remove. The rail carries a second meaning too (it is what
  // docks the send bar), which a page with nothing to send has no use for
  // either. Its Download round is the one in the top strip (renderBoardPage),
  // which stays drawn and live once the artifact scrolls under the header.
  //
  // The label sits in the round's chip line, whose right end holds Download round
  // (src/round-export.mjs), sent or not: a round not yet sent saves a file that
  // says so at its top. A named round has neither: both are in the corner menu.
  //
  // A named round draws its page's mark itself; one only read as a go page or a landing says
  // so here, and the header shows the mark for the round on screen (src/styles.mjs).
  const { page: read, named } = round ? nameOfRound(round, blocksForRound) : {};
  const readAs = read && !named ? ` data-read="${read}"` : '';
  const asks = asksOnPages(round, blocksForRound);
  const lead = asks && blocksForRound.some(b => b.kind !== 'question');
  const roundLabel = fullpage || page ? '' : `
  <div class="round-chips"><div class="round-label">${escHtml(label)}</div>${ROUND_DOWNLOAD_BUTTON}</div>`;
  return `
<section class="round ${historical ? 'round-history' : 'round-open'}${current ? ' round-current' : ''}${page ? ' round-named' : ''}${asks ? ' round-asks' : ''}${lead ? ' asks-lead' : ''}"${page ? ` data-page="${page}"` : readAs} data-round="${roundN}" data-round-status="${historical ? 'sent' : 'open'}">${roundLabel}${asks ? `
  ${leadTop(title || board.title)}` : ''}
  ${blocksHtml}${asks ? `
  ${leadFoot(questionCount)}` : ''}
  ${endRail}
</section>`;
}

/** Is there a round that can still be answered? Decides whether the send bar is live at
 * HYDRATE time, which nothing used to: the buttons were rendered
 * enabled unconditionally and only ever disabled by an SSE push handler, so a finished
 * board opened from the index had a live Send. Pressing it posted `round: null`, which
 * the server answers 400 — not the 409 the client special-cases — so the page showed
 * `Error: submit failed: 400` and re-enabled the buttons, forever.
 *
 * "Not sent", the same question `openRoundNumber` (src/ui.mjs) asks at hydrate and
 * `handleSubmit` (src/server.mjs) asks of the request itself: since ADR 114 an abandoned
 * round is still submittable, so a first paint that greyed Send out on one would take the
 * control away and hand it back a frame later. */
function hasOpenRound(board) {
  const latest = board.rounds[board.rounds.length - 1];
  return Boolean(latest && latest.status !== 'sent');
}

/** The questions-left pill's own count: how many of the OPEN round's
 * top-level questions are still outstanding, at
 * the moment this page is rendered. Nothing is answered yet server-side while a
 * round is open -- answers only land in the store on submit ("Send is
 * never gated") -- so at render/reload time every one of the open round's questions
 * is unanswered by construction, and this is exactly renderRoundSection's own
 * `questionCount` for that round: the same top-level count src/ui.mjs's
 * outstandingBlocks() walks once the client script takes over. src/ui.mjs recomputes
 * this live as the reviewer answers; this is only ever the FIRST-PAINT value, before
 * any client script has run -- same division of labour as initialRoundInView below.
 * A `rank` is never outstanding: the widget always shows an order and src/ui.mjs's
 * currentAnswer sends that order as the answer, so counting one here painted
 * "1 question left" over a round the reviewer could send as it stood. */
function openRoundQuestionCount(board) {
  const latest = board.rounds[board.rounds.length - 1];
  // Not sent, matching `hasOpenRound` just above and src/ui.mjs's own
  // outstandingBlocks(), which walks `.round-open .question-block` -- a class an
  // abandoned round now carries (ADR 114). Asked the other way, first paint said "0
  // questions left" and hydrate immediately corrected it to the real count.
  if (!latest || latest.status === 'sent') return 0;
  return board.blocks.filter(b => b.round === latest.n && b.kind === 'question' && b.widget !== 'rank').length;
}

/** Is this board a PAGE board — one rendered artifact filling the viewport
 * rather than a stage sitting in a column? ADR.md entry 33: inferred from the
 * board's own shape, never declared. A board whose blocks are exactly one `html`
 * block and nothing else is one; anything else — a question, a second content
 * block, a later round — is an ordinary board. Nothing enters the protocol:
 * there is no `display` field and no new kind, and every content-only `html`
 * board already in the store re-renders as a page board retroactively.
 *
 * The rule itself is `isPageRound` (src/badge.mjs), because ADR.md entry 42
 * turned it into a question about a ROUND: board-level and round-level are the
 * same question asked of two block lists, and a single-round board and its one
 * round always answer identically. Re-exported here, where the checks and every
 * renderer already look for it; the client script asks the same function again
 * on every page flip. */
export { isPageRound };

export function isPageBoard(board) {
  return isPageRound((board && board.blocks) || []);
}

/** Run in the head: marks a page whose script is not live yet, and src/ui.mjs takes the mark
 * away once they are wired. Under it no answer and no way out takes a press (src/styles.mjs), since nothing
 * would hear it. A page run with no script, or opened from disk, never carries it. */
const wakingScript = "if (location.protocol !== 'file:') document.documentElement.setAttribute('data-waking', '');";

/** Render a complete, self-contained HTML page for `board`. Pure function of the
 * board JSON: same input, same output, every time. Blocks are grouped by round
 * (renderRoundSection) rather than flattened, and each round is a PAGE of this
 * board (ADR.md entry 42): every round is rendered, exactly one carries
 * `round-current` and the stylesheet shows only that one, so a follow-up round is
 * a page flip away rather than a scroll away. Every comment is run through
 * resolveComment exactly once here (`resolvedComments`), and that single verdict
 * feeds both the server-rendered per-block comment list AND the `#board-data`
 * payload src/ui.mjs hydrates pins from — one source of truth for "does this
 * anchor still resolve", not two independently-computed ones that could disagree.
 * src/server.mjs's SSE push payloads carry the same `boardForClient`, for the
 * same reason — see "SSE events" in PROTOCOL.md.
 *
 * The send bar carries BOTH ways out of a round: `#send-btn` posts
 * `action:'send'`, `#discuss-btn` posts `action:'discuss'` with whatever is
 * filled in right now — partial answers are the point — and tells the agent to
 * talk in chat before the next round. Both live inside the one `.send-bar`, which
 * `body.readonly` hides wholesale (src/styles.mjs), so the standalone file://
 * archive has neither. `#questions-left-pill` is nested inside
 * that same `.send-bar` so it inherits the readonly hiding for free rather than
 * earning a second CSS rule, and leaves the bar's own last-child position in
 * `.board-shell` untouched; this function renders only its first-paint count and
 * label, and src/ui.mjs is what makes it live and click-navigable.
 *
 * Two further stylesheet rules hide the bar rather than this function dropping
 * its markup. `body.page-board .send-bar { display: none; }` (ADR.md entry 44):
 * for a board that never becomes awaited, or whose one page round is not the
 * newest, this bar is still the only route a queued comment has off the page — a
 * comment left there rides the next round's submit, and that round arrives over
 * SSE into THIS document as a new page, which the reviewer flips to and sends
 * from. Deleting the markup would strand both. An AWAITED page round
 * (ADR.md entry 45) gains its own second send control instead,
 * `.page-send-bar` inside `.page-comments` (renderPageCommentPanel, below), which
 * posts to its OWN round rather than "the latest unsent one" this bar always
 * means; the two kickers' controls are a third case and ARE dropped outright on a
 * page round (renderHtmlBlock). `body.sent-page .send-bar` is the other: a sent
 * round is a page you can still flip back to, and it is read-only there (ADR.md
 * entry 42), while the bar's own buttons sit OUTSIDE any round section, so
 * nothing that disables a sent round's widgets ever reaches them; src/ui.mjs's
 * goToRound disables them too.
 *
 * `#back-to-top` (ADR.md entry 40) sits BESIDE the bar rather than inside it,
 * unlike `#questions-left-pill`: it has to survive `body.readonly .send-bar {
 * display: none }`, since an archived page board is exactly the case where the
 * artifact is still scrolled and still has to be scrollable back. It goes just
 * ABOVE the bar in source order rather than after it, because `.send-bar` being
 * `.board-shell`'s own last element child is what makes the shell's zero bottom
 * padding land the bar's lower edge on the document's (test/check-round-end.mjs
 * pins exactly that). Costs nothing: the control is `position: fixed`, so it is
 * out of flow and its source position decides only tab order. Emitted on every
 * board and turned on by src/ui.mjs's `.visible` class alone.
 *
 * `stageHtml` inlines the board with each stage's html (boardForClient), for a page
 * script from before ADR 122 (src/server.mjs's handleGetPage); the page as served,
 * pushed and archived never carries it.
 *
 * `outline` is the outline's markup (src/outline.mjs's `outlineMarkup`) as the page as served
 * carries it, over every board of the linked mission (src/server.mjs's `outlineOf`), and
 * `roundsList` its list of rounds (src/rounds-list.mjs). Without an `outline` the page draws
 * both of its own rounds: the archived file, which holds no other board and no live state. */
export function renderBoardPage(board, { stageHtml = false, outline = null, roundsList = '' } = {}) {
  const resolvedComments = resolveComments(board, board.comments);
  const commentsByBlock = groupCommentsByBlock(resolvedComments, board.id);
  // The page-board layout (ADR.md entries 32 and 33) is carried two ways: down
  // into the round/block markup (no round label, no kicker -- renderRoundSection
  // decides that per round), and out onto <body> as a single class the whole
  // stylesheet keys off. One class rather than a per-element modifier because
  // what changes is the page's own geometry -- the shell stops being a capped,
  // padded column, the header stops pushing and starts floating, the frame becomes a
  // constant 100vh and the document itself stops scrolling -- and because it is
  // exactly the switch src/ui.mjs adds and drops as the reviewer flips between
  // an artifact page and a question page (goToRound).
  //
  // The board opens on its NEWEST round (ADR.md entry 42) -- rounds are pages
  // now, so "which round" is a page choice, not a scroll position: the last
  // entry of `board.rounds` (src/board.mjs never reorders or skips a round
  // number). Everything below that names a round reads this one value -- the
  // state line's first-paint label, the outline's current entry,
  // and whether <body> is laid out as a page board -- so a fresh load can never
  // paint one page and name another. src/ui.mjs's goToRound takes over from
  // here and keeps all three in step for every later flip.
  const initialRoundInView = roundInView(board);
  const roundsHtml = board.rounds.map(r => renderRoundSection(board, r.n, commentsByBlock)).join('\n');
  // The page's own copy of the board, the same bytes every live push carries
  // (boardForClient): no `cwd`, no daemon-only bookkeeping, and no stage's html,
  // which the page carries once, in the stage's frame.
  const clientBoard = boardForClient(board, resolvedComments, { stageHtml });
  // The page-board layout follows the PAGE on screen, not the board: a thread
  // whose first round was an artifact and whose second asks a question is one
  // board with one full-viewport page and one ordinary one, and flipping between
  // them is what adds and drops this class (src/ui.mjs's goToRound).
  const fullpage = isPageRound(board.blocks.filter(b => b.round === initialRoundInView), board.rounds.find(r => r.n === initialRoundInView));
  // The pill's first-paint count and label (see openRoundQuestionCount above) --
  // 'visible' only at a nonzero count, matching the docked toggle's own first-paint
  // assumption (no '.docked' class until an intersection is actually reported, i.e.
  // "the rail is off screen" is the default): the pill defaults to shown whenever
  // there is something to show, and src/ui.mjs's setupSendBarDock corrects both the
  // instant it can measure the real rail.
  const pillCount = openRoundQuestionCount(board);
  const pillLabel = `${pillCount} question${pillCount === 1 ? '' : 's'} left`;
  // The waiting signal (ADR.md entries 46, 47, 40; ADR 89, 156):
  // `#round-meta` (the header's own pill/meta slot, every board since ticket
  // 03) and `#round-countdown` (the ordinary send bar's) are both
  // first-painted from `roundIsAwaitedOpen` and `round.status` alone --
  // deterministic, no clock -- and left EMPTY when the round in question is
  // open and awaited, exactly the split badge.mjs's own header comment lays
  // out (and src/pomodoro-widget.mjs's precedent for the identical problem):
  // the actual "38m left" figure is a wall-clock fact only src/ui.mjs may
  // compute, filled in at hydrate before the reader can act. The
  // deterministic cases -- Submitted, or closed some other way (never-awaited
  // or its wait lapsed) -- need no such deferral: no clock decides them. The
  // same bytes are the archive opened from disk, where nothing can be sent:
  // the client script puts `read-only` back there once it loads.
  const initialRound = board.rounds.find(r => r.n === initialRoundInView);
  const initialRoundOpenAwaited = roundIsAwaitedOpen(initialRound);
  const roundMeta = initialRoundOpenAwaited ? { text: '', title: '' }
    : pageBoardPillMeta(initialRound, NaN, fullpage, hasOpenRound(board));
  const name = pageName(board, initialRound);
  const roundLine = label => `<span class="head-round-label">${escHtml(label)}</span><span class="head-round-state">${escHtml(roundMeta.text)}</span>`;
  // Status alone, no `fullpage` and no clock -- the identical question
  // src/ui.mjs's refreshPages asks of `roundEntry(currentRound)` to toggle
  // `sent-page`, asked here so the class is on <body> in the served bytes
  // rather than only from hydrate onwards (ADR 101). The two must agree
  // exactly: a first paint that disagreed with the first refreshPages would
  // show the send bar and the comment control for one frame and then take
  // them away.
  const initialRoundSent = !!initialRound && initialRound.status === 'sent';
  // ADR.md entry 46: a page nobody is listening to is uncommentable whatever kind
  // its one block is (CONTEXT.md "Commentable"). The entry names three things such
  // a page must not have, and the comment-mode toggle was the one still shipping:
  // the only rule hiding it was `body.readonly`, which a LIVE non-awaited page
  // board never carries, so the header still offered "Comment mode: off", still
  // flipped to "on", and still put a crosshair cursor over an artifact where every
  // click is swallowed. Deterministic here (`roundIsAwaitedOpen`, no clock, same
  // split as the pill above); src/ui.mjs's refreshPages keeps it true afterwards,
  // including the round that expires under the reviewer.
  const pageUncommentable = fullpage && !initialRoundOpenAwaited;
  // ADR 98 (widens entry 46): the comment-mode toggle shows only when the
  // round on screen holds at least one Commentable block ('html'/'mermaid',
  // wherever it appears -- roundHasCommentable, src/badge.mjs). Unlike
  // `pageUncommentable` above this is not page-board-specific -- an ORDINARY
  // round of only question/markdown/code blocks is exactly as uncommentable as
  // a never-awaited artifact -- so it is asked of every board, not gated on
  // `fullpage` first. src/ui.mjs's refreshPages re-asks the identical function
  // on every flip, the same split `pageUncommentable`/refreshAwaitDisplay
  // already uses for the awaited-ness half.
  const roundUncommentable = !roundHasCommentable(board.blocks.filter(b => b.round === initialRoundInView));
  // All three commenting-hiding facts ride the same body-class mechanism as
  // `readonly` (QUIRKS.md "Readonly is locked twice"): kept in the markup,
  // hidden structurally by src/styles.mjs rather than omitted, so a page that
  // becomes commentable again (a later round pushed, a flip to a different
  // round) never needs a second element minted for it. Built as a list rather
  // than the old fullpage-only ternary, since `roundUncommentable` and
  // `initialRoundSent` -- unlike `pageUncommentable` -- apply to an ordinary
  // board too.
  const own = outline === null ? boardPages(board) : null;
  const onScreen = { board: board.id, round: initialRoundInView };
  const initialOutline = own ? outlineMarkup(outlineModel(null, own, { title: board.title }), onScreen) : outline;
  const initialRoundsList = own ? roundsListMarkup(roundsListModel(own, { saved: true }), onScreen) : roundsList;
  const toRounds = roundsBar(initialRoundsList);
  const asking = asksOnPages(initialRound, board.blocks);
  const firstBlock = board.blocks.find(b => b.round === initialRoundInView);
  const split = asking && firstBlock.kind === 'question' && picturesOf(firstBlock).length > 0;
  const asked = board.blocks.filter(b => b.round === initialRoundInView && b.kind === 'question').length;
  const sendLabel = asking && hasOpenRound(board) ? `Send ${asked - pillCount} of ${asked}` : 'Send';
  // On a page that asks, the bar stands over the question (src/question-page.mjs), so it
  // comes before it; src/ui.mjs moves it as the reader goes between rounds.
  const sendBar = `  <div class="send-bar">
    ${ASK_STEPS}
    <button type="button" class="questions-left-pill${pillCount > 0 ? ' visible' : ''}" id="questions-left-pill"${hasOpenRound(board) ? '' : ' disabled'}>${escHtml(pillLabel)}</button>
    <span class="round-countdown${initialRoundOpenAwaited ? ' visible' : ''}" id="round-countdown" title=""></span>
    <span class="send-status" id="send-status">${hasOpenRound(board) ? '' : 'This round has been sent. Waiting for the next one.'}</span>
    <button type="button" class="btn-discuss" id="discuss-btn"${hasOpenRound(board) ? '' : ' disabled'}>Discuss in chat</button>
    <button type="button" class="btn-send" id="send-btn"${hasOpenRound(board) ? '' : ' disabled'}>${sendLabel}</button>
  </div>`;
  const bodyClasses = [
    ...(initialOutline ? ['has-outline'] : []),
    ...(initialRoundsList ? ['has-rounds'] : []),
    ...(fullpage ? ['page-board'] : []),
    ...(initialRoundSent ? ['sent-page'] : []),
    ...(pageUncommentable ? ['page-uncommentable'] : []),
    ...(roundUncommentable ? ['round-uncommentable'] : []),
    ...(asking ? ['asks-page'] : []),
    ...(split ? ['asks-split'] : []),
  ];
  const { page: initialPage, named: initialNamed } = initialRound ? nameOfRound(initialRound, board.blocks) : {};
  const bodyPage = initialPage ? ` data-round-${initialNamed ? 'page' : 'read'}="${initialPage}"` : '';
  return `<!doctype html>
<html lang="en"${asking ? ' data-outline="slim"' : ''}>
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1, viewport-fit=cover">
<meta http-equiv="Content-Security-Policy" content="${escAttr(CSP)}">
<title>${escHtml(name || 'board')}</title>
${faviconLink}
<script>${themeBootScript}</script>
<script>${outlineBootScript}</script>
<script>${wakingScript}</script>
<link rel="stylesheet" href="${STYLE_ASSET}">
</head>
<body${bodyClasses.length ? ` class="${bodyClasses.join(' ')}"` : ''}${bodyPage}>
<div class="page-frame">
${outlineShell(initialOutline)}
<div class="board-shell">
  <div class="readonly-banner">Read-only: opened from disk, without the daemon running.</div>
  <header class="board-head">
    <div class="board-head-title">
      <a class="back-to-index" href="/" aria-label="Home" title="Home">${markSvg(30)}</a>
      <div class="board-head-ident">
        ${namedMark('go')}${namedMark('landing')}
        <h1>${escHtml(name || 'Untitled board')}</h1>
        <div class="head-under">
          <div class="meta">${escHtml(board.thread)} · ${escHtml(board.id)}</div>
          <div class="head-round">${roundLine(roundNumberLabel(initialRoundInView))}</div>
          ${toRounds}
        </div>
      </div>
    </div>
    <div class="board-head-actions">
      ${OUTLINE_BUTTON}
      ${toRounds}
      ${SHOW_BUTTON}
      ${commentModeToggle()}
      ${HEAD_DOWNLOAD_BUTTON}
      ${themeToggle()}
      <span class="round-meta" id="round-meta" title="${escAttr(roundMeta.title)}">${escHtml(roundMeta.text)}</span>
    </div>
    ${cornerMenu([
      cornerItem({ label: 'Earlier rounds', icon: ROUNDS_ICON, proxy: '.board-head-actions button.rounds-open', mirror: true }),
      cornerItem({ label: 'Open question', icon: ROUND_BACK_ICON, proxy: '.board-head-actions a.rounds-back', mirror: '.rounds-back-short' }),
      cornerItem({ label: 'Show', icon: SHOW_ICON, proxy: 'button#show-open' }),
      ...commentAndThemeItems(),
      MENU_DOWNLOAD_BUTTON,
      null,
      `<div class="corner-round" role="presentation">${roundLine(roundPageLabel(initialRoundInView, (initialRound && initialRound.title) || ''))}</div>`,
      cornerItem({ label: 'Board', copy: board.id }),
      cornerItem({ label: 'Thread', copy: board.thread }),
    ])}
  </header>
  <div class="rounds-row">${toRounds}</div>
${initialRoundsList}
${asking ? sendBar : ''}
  <div class="blocks" id="blocks">
    ${roundsHtml}
  </div>
  <button type="button" class="back-to-top" id="back-to-top" aria-label="Back to top" title="Back to top">Back to top</button>
${asking ? '' : sendBar}
</div>
</div>
<script id="board-data" type="application/json">${safeJson(clientBoard)}</script>
<script defer src="${SCRIPT_ASSET}"></script>
</body>
</html>
`;
}

/** The policy of `renderRefusalPage`, in its markup and in its header: the copy script by its
 * hash, no other script, and nothing to send to or load from. */
export const REFUSAL_CSP = `default-src 'none'; script-src 'sha256-${createHash('sha256').update(COPY_SCRIPT).digest('base64')}'; style-src 'unsafe-inline'; img-src data:; form-action 'none'; frame-ancestors 'none'; base-uri 'none'`;

/** The page a browser holding no credential gets instead of a board ("the
 * refusal is a page that names the single command which restores
 * access — not a bare status code").
 *
 * A bare 401 is a correct status and a useless answer: the reader sees an empty tab and
 * has no way to tell a broken install from a cleared cookie jar. So this names the exact
 * command, selectable and pasteable — whatever `recoveryCommand` (src/handoff.mjs) the
 * caller hands in. The caller matters here: src/server.mjs's `sendCredentialRefusal`
 * deliberately passes the RELATIVE form (`recoveryCommand(undefined, { absolute: false })`),
 * never the absolute one, because this page renders to any TAB that lands on the read
 * gate — a cross-origin-shaped navigation among them — and the absolute form is a real
 * filesystem path (`/Users/<name>/...` on a stock macOS clone) this function would
 * otherwise print verbatim to a caller the gate could not verify.
 *
 * It renders NOTHING about the request, and nothing about the machine it runs on. No
 * board id, no title, no store contents, not even whether the board exists — the whole
 * point of the gate is that an unauthorized caller learns nothing behind it, and a
 * "board not found" here would leak existence to anything that could enumerate ids; no
 * absolute path or username either, for the same reason. Self-contained: inline style, and
 * one inline script, the copy button's, which its own policy (`REFUSAL_CSP`) allows by hash
 * while it allows no request at all. Without script the page reads whole, button aside. */
export function renderRefusalPage(recoveryCommand, { away = false } = {}) {
  const command = withCopyButtons(`<pre><code>${escHtml(recoveryCommand)}</code></pre>`);
  if (away) {
    return standalonePage({
      csp: REFUSAL_CSP,
      script: COPY_SCRIPT,
      title: 'claude-board — this device is not signed in',
      body: `  <h1>This device is not signed in</h1>
  <p>Open a fresh sign-in link from your Mac. A link works once, for 10 minutes. Run this in
  the claude-board folder there and open what it prints on this device:</p>
  ${command}`,
    });
  }
  return standalonePage({
    csp: REFUSAL_CSP,
    script: COPY_SCRIPT,
    title: 'claude-board — this browser is not authorized',
    body: `  <h1>This browser is not authorized</h1>
  <p>claude-board serves boards only to a browser it has handed a credential to. This
  one is holding none — a cleared cookie jar, a different browser, or a fresh profile.</p>
  <p>Run this to authorize it. It opens a tab and nothing else changes: no reinstall, no
  restart, and your boards are untouched.</p>
  ${command}
  <p class="muted">Add <code>--print</code> to get a link to paste into some other
  browser instead of opening your default one.</p>`,
  });
}

/** What a list answers a signed-in browser another page sent there. The address is text and the
 * page holds nothing to press: a double click baited on that other page would land its second
 * click here, and a link would carry it into the list, whose cards answer in one click. */
export function renderListFromElsewherePage(address) {
  return standalonePage({
    title: 'claude-board — you are signed in here',
    body: `  <h1>You are signed in here</h1>
  <p>Another page sent you here, so the list stays closed. Type this address in the address
  bar, or use your bookmark.</p>
  <pre><code>${escHtml(address)}</code></pre>`,
  });
}

export const SIGN_IN_CSP = "default-src 'none'; style-src 'unsafe-inline'; img-src data:; form-action 'self'; frame-ancestors 'none'; base-uri 'none'";

/** What an away link opens on. The form names no address, so it posts to the page's own and
 * the token is nowhere in the markup. */
export function renderSignInPage() {
  return standalonePage({
    title: 'claude-board — sign in',
    csp: SIGN_IN_CSP,
    body: `  <h1>Sign in to claude-board</h1>
  <p>This device will be able to read and answer your boards.</p>
  <form method="post"><button>Sign this device in</button></form>`,
  });
}

function standalonePage({ title, body, csp = CSP, script = '' }) {
  // The tokens these pages actually use, emitted inline from the real palettes
  // rather than hand-copied out of them. Self-containment (see above) rules out a
  // link to src/styles.mjs's stylesheet, but it does not rule out reading the same
  // data at render time -- and that is the difference between a page that cannot
  // drift and one that merely has not yet. The first version of this page WAS
  // hand-maintained, in the sense QUIRKS.md "Two stylesheets, one palette"
  // describes, and it drifted exactly as that entry predicts: six literals that
  // matched no token in either palette, so the refusal sat in front of boards it
  // did not match. The stage keeps its literal because it renders on a surface the
  // page's tokens deliberately never reach; this page renders on the page's own
  // background, so it has no such excuse.
  const tokens = ['--bg', '--ink', '--ink-2', '--panel-2', '--hairline-2', '--code-ink', '--muted', '--accent', '--accent-ink', '--critical'];
  const block = (palette) => tokens.map(t => `    ${t}: ${palette[t]};`).join('\n');
  return `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<meta http-equiv="Content-Security-Policy" content="${escAttr(csp)}">
<title>${escHtml(title)}</title>
${faviconLink}
<style>
  /* The board's saved theme is unreachable here -- it lives in localStorage,
     behind the boot script this page deliberately does not carry. The OS
     preference is therefore the only theme signal available, which is the
     right one for a standalone error page anyway: it is reached by a browser
     that, by definition, holds nothing of ours. So: two token blocks, no
     data-theme branch, and every rule below reads var() exactly like a
     board's does. */
  :root {
    color-scheme: dark;
${block(palettes.dark)}
  }
  @media (prefers-color-scheme: light) {
    :root {
      color-scheme: light;
${block(palettes.light).replace(/^/gm, '  ')}
    }
  }
  body { margin: 0; background: var(--bg); color: var(--ink-2); font: 15px/1.6 -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif; }
  main { max-width: 40rem; margin: 12vh auto; padding: 0 1.5rem; }
  h1 { font-size: 1.35rem; margin: 0 0 .75rem; color: var(--ink); }
  p { margin: 0 0 1rem; }
  pre { background: var(--panel-2); border: 1px solid var(--hairline-2); border-radius: 6px; padding: .85rem 1rem; white-space: pre-wrap; overflow-wrap: anywhere; user-select: all; }
  code { font: 13px/1.5 ui-monospace, SFMono-Regular, Menlo, monospace; color: var(--code-ink); }
  .code-copy { display: flex; gap: .5rem; margin: 0 0 1rem; }
  .code-copy pre { flex: 1 1 auto; min-width: 0; margin: 0; }
  .muted { color: var(--muted); font-size: .9rem; }
  button { min-height: 48px; padding: 0 1.5rem; border: 0; border-radius: 6px; background: var(--accent); color: var(--accent-ink); font: inherit; font-weight: 600; cursor: pointer; }
  .copy-btn { display: none; }
  .copies .copy-btn { flex: none; width: 48px; padding: 0; display: grid; place-items: center; background: var(--panel-2); color: var(--ink-2); }
  .copy-btn::before { content: ""; width: 18px; height: 18px; background: currentColor; -webkit-mask: ${COPY_MASK} center / contain no-repeat; mask: ${COPY_MASK} center / contain no-repeat; }
  .copies .copy-btn[data-copied="no"] { color: var(--critical); }
  .copy-btn[data-copied="yes"]::before { -webkit-mask-image: ${COPIED_MASK}; mask-image: ${COPIED_MASK}; }
</style>
</head>
<body>
<main>
${body}
</main>${script ? `\n<script>${script}</script>` : ''}
</body>
</html>
`;
}
