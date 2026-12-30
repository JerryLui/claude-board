// Page CSS for the board, exported as a string so render.mjs can inline it and the
// page stays a single self-contained file. A calm review surface: one accent,
// layered surfaces, hairline borders, and motion only where it explains a state
// change. One exception, deliberate: the code surface carries a six-hue syntax
// palette (--code-keyword/string/function/number/comment/base), because
// highlighting cannot be done in one accent -- ADR.md entry 63 states that this
// discipline stops describing that one surface, and holds everywhere else. Dark by default; a light palette (designed against the accent, not a
// mechanical inversion) takes over under `prefers-color-scheme: light` — see the
// DARK/LIGHT objects below. No external assets -- the standalone `file:` archive has to
// look identical with the network off (see src/render.mjs). The one web font, Inter, is
// therefore not fetched but inlined: its Latin woff2 files (src/vendor/inter/, OFL, its
// licence beside them) ride in this stylesheet as `data:` URLs, under the `font-src data:`
// both page policies already allow. Inter heads the `body` stack and today's system stack
// follows it, so a face that fails to load still reads like the page did before it.
//
// Everything is driven by the tokens in `:root`. Rules below reference tokens, never
// a raw hex or rgba literal, so a palette change is a one-block edit (enforced by
// test/check-pure.mjs, which fails the build if one leaks back in). Note that
// test/check-pure.mjs also asserts every class ruled on here is a class the markup
// actually emits — a rule for a class nothing renders is a failure, not dead code.

import { readFileSync } from 'node:fs';
import { MERMAID_NODE_SELECTOR } from './anchor.mjs';
import { fadingEdges } from './fading-edges.mjs';
import { LEAD_SCALE } from './question-page.mjs';
import { TRACK_CELL, TRACK_GAP } from './track-bar.mjs';
import { FULL_CSS } from './full-size.mjs';
import { SHOW_CSS } from './show.mjs';

/** The Inter weights the stylesheet carries. The rules ask for 400 to 700, 550 and 650
 * among them; CSS weight matching takes 550 to the 600 face and 650 to the 700 one, so
 * four static faces cover every weight used without a variable font's extra bytes. */
export const INTER_WEIGHTS = [400, 500, 600, 700];

/** One '@font-face' per weight, each face's woff2 inlined as a base64 'data:' URL so a
 * page served by the daemon and a saved copy opened from disk load it the same way:
 * from the stylesheet's own bytes, with no request. */
export const interFaces = INTER_WEIGHTS.map(weight => {
  const woff2 = readFileSync(new URL(`./vendor/inter/inter-latin-${weight}-normal.woff2`, import.meta.url));
  return `@font-face {
  font-family: Inter;
  font-style: normal;
  font-weight: ${weight};
  font-display: swap;
  src: url(data:font/woff2;base64,${woff2.toString('base64')}) format("woff2");
}`;
}).join('\n');

/** Scope the shared mermaid-node selector list under a prefix. The selector is two
 * alternatives (mermaid 11's prefixed ids and mermaid 10's bare ones), so it cannot
 * simply be concatenated onto a prefix — each alternative needs its own full rule.
 * Single-sourced from src/anchor.mjs so the CSS that draws the affordance and the JS
 * that handles the click can never again disagree about what a node looks like. */
const mermaidNodeRule = (prefix, suffix = '') =>
  MERMAID_NODE_SELECTOR.split(',').map(s => `${prefix}${s.trim()}${suffix}`).join(',\n');

// Both palettes are plain data: the same key set, one color value each. That is
// what makes a palette change a one-block edit
// no matter how many CSS rules end up referencing a token, and it is what lets
// test/check-contrast.mjs assert the contrast bar by importing these objects
// directly instead of regexing them back out of a CSS string. Every dark value
// below is byte-for-byte what shipped, except --muted: measured at
// 4.45:1 on --panel-2 and 4.03:1 on --panel-3 (both below the 4.5:1 bar, and
// --muted genuinely sits on both), so it moves to the minimal same-hue lift that
// clears 4.5:1 everywhere it's used.
const DARK = {
  '--bg': '#0a0e15',
  '--bg-tint': '#101726',
  '--panel': '#131a27',
  '--panel-2': '#18202f',
  '--panel-3': '#1e2839',
  '--scrollbar-hover': '#2c3852',
  '--history-bg': 'rgba(19, 26, 39, 0.55)',
  // The html stage's artboard ('.html-stage'). Neutral and
  // per-palette, and not a page surface: a mock owns its own background, so this
  // is only ever what shows through one that paints none. Two constraints decide
  // the value and they pull opposite ways:
  //   - a srcdoc that paints no background sets no color either, so it draws the
  //     UA's default ink, and both frames declare 'color-scheme: light' so that
  //     ink is the light scheme's in a dark board too: black text (12.28:1
  //     here) and the #0000ee link blue (5.50:1 here, the tighter of the two).
  //     The artboard has to stay light enough to read both, which is why the
  //     DARK palette's artboard is not dark.
  //   - the stage's hover outline (STAGE_ACCENT_HEX, src/render.mjs) is ONE
  //     literal for both palettes and has to clear 3:1 on each: 3.89:1 here.
  // Dimmed well below LIGHT's #e6e8ee, and a plain grey beside this palette's
  // blue-tinted surfaces (9.55:1 against --panel-2), so it reads as an inert
  // artboard rather than as a slab of content.
  '--stage-bg': '#c3c6cd',

  // bg at partial alpha, for the two gradient masks that fade content into --bg.
  // Plain CSS can't derive these from var(--bg) portably (no color-mix() here --
  // this page has to render identically in whatever browser opens a file:// copy
  // of it), so they're their own tokens, tracked by hand alongside --bg.
  '--bg-fade-0': 'rgba(10, 14, 21, 0)',

  '--ink': '#eaeef6',
  '--ink-2': '#b6bfd0',
  '--muted': '#8690a2',
  '--code-ink': '#cfd8ea',

  // Six-hue syntax palette (ADR.md entry 63) --
  // twelve new tokens across DARK and LIGHT, one set per theme, each clearing
  // 4.5:1 against --panel-2 (test/check-contrast.mjs): keyword 7.22:1, string
  // 9.56:1, function 8.01:1, number 6.95:1, comment 5.49:1, base 11.40:1 here.
  // Distinct from --code-ink above on purpose: --code-ink stays the
  // inline-code/markdown colour it always was, while --code-base is specifically
  // a *highlighted code block's* default (uncoloured-token) text colour --
  // src/render.mjs's TOKEN_CLASS table leaves most of Prism's own token types
  // unmapped, and everything unmapped inherits this one rather than getting a
  // span of its own. Its value happens to equal --code-ink's today (same design
  // intent, same contrast bar), but the two are free to diverge without one
  // accidentally dragging the other along.
  '--code-keyword': '#c299ff',
  '--code-string': '#7fd99a',
  '--code-function': '#59c2e8',
  '--code-number': '#e6975a',
  '--code-comment': '#8896b3',
  '--code-base': '#cfd8ea',

  // lines: alpha, so they read correctly on every surface level
  '--hairline': 'rgba(255, 255, 255, 0.075)',
  '--hairline-2': 'rgba(255, 255, 255, 0.14)',

  '--accent': '#7c9cff',
  '--accent-hi': '#a5b9ff',
  '--accent-soft': 'rgba(124, 156, 255, 0.13)',
  '--accent-glow': 'rgba(124, 156, 255, 0.06)',
  '--accent-underline': 'rgba(124, 156, 255, 0.4)',
  '--accent-select': 'rgba(124, 156, 255, 0.3)',
  '--accent-ink': '#0a1020',
  '--good': '#56d68a',
  // ADR.md entry 64: the conventional diff add/remove
  // tint, alpha 0.12 -- pre-composited over --good/--critical's own RGB triple, same
  // convention as --warning-soft/--critical-soft above, because plain CSS can't tear
  // a custom property's hex apart into rgba(var(--good), 0.12) (and this page has to
  // render identically from a file:// archive with no CSS engine to lean on for
  // that). test/check-contrast.mjs composites this OVER --panel-2 specifically (the
  // code block's own background, .code-block pre), not over --bg the way
  // resolveSurface's default alpha-surface treatment does -- dark --code-ink on this
  // fill 8.92:1, on --diff-del-fill 9.61:1.
  '--diff-add-fill': 'rgba(86, 214, 138, 0.12)',
  // A status chip's good fill (a card's good status, a question's Answered), its
  // text --good. Its own token beside --diff-add-fill, so the two can move apart:
  // light needs a paler fill than a diff row for --good text to clear 4.5:1.
  '--good-soft': 'rgba(86, 214, 138, 0.12)',
  '--warning': '#e5b04d',
  '--shade': 'rgba(4, 7, 12, 0.55)',
  '--warning-soft': 'rgba(229, 176, 77, 0.12)',
  '--warning-ink': '#f0cd8c',
  '--warning-border': 'rgba(229, 176, 77, 0.35)',
  '--warning-border-strong': 'rgba(229, 176, 77, 0.45)',
  '--warning-ring': 'rgba(229, 176, 77, 0.5)',
  '--warning-fade': 'rgba(229, 176, 77, 0)',
  // The two pages of a mission: a go page is blue, a landing violet. The page kit
  // (src/kit.mjs) reads them too, so a mark and the page it names never part.
  '--go': '#62cdf2',
  '--go-soft': 'rgba(98, 205, 242, 0.14)',
  '--go-glow': 'rgba(98, 205, 242, 0.17)',
  '--land': '#bba6ff',
  '--land-soft': 'rgba(187, 166, 255, 0.15)',
  '--land-glow': 'rgba(160, 130, 255, 0.2)',
  // The button that answers what waits on the person, a filled amber in both themes, and its text.
  '--ask': '#eab856',
  '--ask-ink': '#150f02',
  '--critical': '#f0757a',
  '--critical-soft': 'rgba(240, 117, 122, 0.08)',
  '--critical-border': 'rgba(240, 117, 122, 0.25)',
  // Diff fill's other half -- see --diff-add-fill's own comment above.
  '--diff-del-fill': 'rgba(240, 117, 122, 0.12)',

  // elevation (--shadow-3 existed pre-ticket-01 and pre-dates this feature too --
  // no rule anywhere ever referenced it. test/check-contrast.mjs's orphan-token
  // check catches exactly this shape of drift, so it's dropped here rather than
  // carried into two palettes.)
  '--shadow-1': '0 1px 2px rgba(0, 0, 0, 0.4)',
  '--shadow-2': '0 6px 20px -6px rgba(0, 0, 0, 0.55)',
  '--ring': '0 0 0 3px rgba(124, 156, 255, 0.28)',
};

// Designed against --accent's own hue (periwinkle, ~226°), not an inversion of
// DARK: inverting reliably washes out accent text and near-invisible hairlines.
// Surfaces don't mirror DARK's monotonic climb
// either -- panel/panel-2 sit at/near white (they carry cards, inputs, code
// blocks), and panel-3 is the one *deeper* than panel-2, because it is the
// hover/scrollbar-thumb/inline-code surface and there is nothing lighter than
// white left to climb to. Every value here is verified by
// test/check-contrast.mjs against every surface token it can land on, not by eye.
const LIGHT = {
  '--bg': '#eef1f7',
  '--bg-tint': '#f7f9fc',
  '--panel': '#ffffff',
  '--panel-2': '#f5f6fb',
  '--panel-3': '#e2e6f0',
  '--scrollbar-hover': '#c9d0e2',
  '--history-bg': 'rgba(255, 255, 255, 0.55)',
  // the artboard, one step BELOW --panel-2 (1.14:1) rather than at/near white,
  // so a mock that paints nothing reads as a recessed stage and not as another
  // card. Black srcdoc text 17.14:1, the #0000ee link blue 7.67:1, stage hover
  // outline 5.43:1 -- DARK's own --stage-bg comment has the full account of
  // both bars.
  '--stage-bg': '#e6e8ee',

  // must track --bg exactly (same rgb triple) or the two fade masks show a seam
  '--bg-fade-0': 'rgba(238, 241, 247, 0)',

  '--ink': '#171c2a',
  '--ink-2': '#3c4459',
  '--muted': '#515c76',
  '--code-ink': '#3a4c78',

  // Six-hue syntax palette -- see DARK's own comment for why these are new
  // tokens rather than reusing --code-ink. Each clears 4.5:1 against LIGHT's
  // --panel-2 (#f5f6fb): keyword 5.54:1, string 5.00:1, function 5.21:1, number
  // 4.89:1, comment 5.49:1, base (== --code-ink) 7.83:1.
  '--code-keyword': '#7a3fd6',
  '--code-string': '#1a7a3d',
  '--code-function': '#0d6f96',
  '--code-number': '#a15a00',
  '--code-comment': '#5b6479',
  '--code-base': '#3a4c78',

  // lines: rgba(255,255,255,…) inverted to rgba(0,0,0,…) reads far too weak at
  // DARK's alphas on a light surface, so these are relit by eye, not inverted
  '--hairline': 'rgba(0, 0, 0, 0.1)',
  '--hairline-2': 'rgba(0, 0, 0, 0.18)',

  // accent: has to clear 4.5:1 on near-white as body/link text (#7c9cff on white
  // is ~2.3:1), so it lands in the mid-blues, same hue family as DARK's. --accent-hi
  // is the hover state and moves further from the background (darker), not lighter.
  '--accent': '#3251c9',
  '--accent-hi': '#2a46b8',
  '--accent-soft': 'rgba(50, 81, 201, 0.13)',
  '--accent-glow': 'rgba(50, 81, 201, 0.06)',
  '--accent-underline': 'rgba(50, 81, 201, 0.4)',
  '--accent-select': 'rgba(50, 81, 201, 0.3)',
  '--accent-ink': '#f5f8ff',
  // good/warning/critical: the prior
  // values (#146b3f, #8a5a00, #b32432) were tuned to clear 4.5:1 against the
  // full SURFACES cross product -- a self-imposed bar, never asked
  // for, since these three are used as fills/borders at least as often as
  // text, and it is what pushed them into a desaturated dark-green/brown/brick
  // family instead of the board's amber/green/red. Retuned against the bar --
  // 4.5:1 at each one's REAL text sites
  // (test/check-contrast.mjs's TEXT_SITES, the tightest of which is each
  // color composited under its own *-soft background) -- with room to spare,
  // not sitting on the boundary: light --warning on --warning-soft measures
  // 4.96:1, light --good on --history-bg 5.54:1, light --critical on
  // --critical-soft 5.07:1. warning-soft/border/border-strong/ring/fade
  // and critical-soft/border share --warning's/--critical's own RGB triple at
  // varying alpha, same convention as DARK above; --warning-ink is untouched
  // (still clears 5.58:1 on the new --warning-soft).
  '--good': '#007530',
  // ADR.md entry 64 -- see DARK's own comment for the
  // full account. light --code-ink on this fill (composited over --panel-2)
  // 6.59:1, on --diff-del-fill 6.40:1.
  '--diff-add-fill': 'rgba(0, 117, 48, 0.12)',
  '--good-soft': 'rgba(0, 117, 48, 0.08)',
  '--warning': '#805300',
  '--shade': 'rgba(4, 7, 12, 0.55)',
  '--warning-soft': 'rgba(128, 83, 0, 0.12)',
  '--warning-ink': '#7a4a00',
  '--warning-border': 'rgba(128, 83, 0, 0.35)',
  '--warning-border-strong': 'rgba(128, 83, 0, 0.45)',
  '--warning-ring': 'rgba(128, 83, 0, 0.5)',
  '--warning-fade': 'rgba(128, 83, 0, 0)',
  '--go': '#0b6a90',
  '--go-soft': 'rgba(13, 111, 150, 0.12)',
  '--go-glow': 'rgba(13, 111, 150, 0.16)',
  '--land': '#6539c4',
  '--land-soft': 'rgba(105, 65, 198, 0.11)',
  '--land-glow': 'rgba(105, 65, 198, 0.15)',
  '--ask': '#f1bb4f',
  '--ask-ink': '#2b1d00',
  '--critical': '#b81b1b',
  '--critical-soft': 'rgba(184, 27, 27, 0.08)',
  '--critical-border': 'rgba(184, 27, 27, 0.25)',
  '--diff-del-fill': 'rgba(184, 27, 27, 0.12)',

  // elevation: much softer/tighter than DARK's heavy black shadows, or a light
  // page reads muddy
  '--shadow-1': '0 1px 2px rgba(16, 24, 40, 0.06)',
  '--shadow-2': '0 6px 20px -6px rgba(16, 24, 40, 0.12)',
  '--ring': '0 0 0 3px rgba(50, 81, 201, 0.28)',
};

// Exported so a later ticket (mermaid's themeVariables) can look the
// active theme's colors up instead of hand-maintaining a second copy of the palette.
export const palettes = { dark: DARK, light: LIGHT };

// The dark band a go page and a landing say how it is built on (src/kit.mjs), in both themes.
export const hoodPalette = {
  '--bg': '#0f2440', '--ink': '#f2f7ff', '--ink-2': '#c6d5eb', '--muted': '#9ab1d0',
  '--accent': '#9cc4ff',
  '--go': '#7fd8f7', '--on-go': '#062030', '--go-soft': 'rgba(127, 216, 247, 0.2)',
  '--land': '#c5b3ff', '--on-land': '#1a0f3a', '--land-soft': 'rgba(197, 179, 255, 0.2)',
  '--band': 'rgba(255, 255, 255, 0.07)', '--tone': 'rgba(255, 255, 255, 0.12)', '--raise': '#2b3d57',
  '--good': '#7be8a8', '--good-soft': 'rgba(123, 232, 168, 0.18)',
  '--warning': '#ffd078', '--warning-soft': 'rgba(255, 208, 120, 0.18)',
  '--critical': '#ffa3a5', '--critical-soft': 'rgba(255, 163, 165, 0.18)',
  '--line': 'rgba(160, 200, 255, 0.32)', '--dash': 'rgba(160, 200, 255, 0.4)',
  '--node': '#24456d', '--node-stop': '#33383f', '--node-line': '#7ba3d4',
  '--go-node': '#17395c', '--land-node': '#2c3167', '--graph-ground': '#0f2440',
};

// The front page's plan: a go page's band, its accent and its changed nodes that page's own.
export const planPalette = {
  ...hoodPalette, '--accent': hoodPalette['--go'], '--accent-ink': hoodPalette['--on-go'], '--node-changed': hoodPalette['--go-node'],
  '--k-node': hoodPalette['--go-node'], '--grid-line': 'rgba(160, 200, 255, 0.06)',
};

// The tab mark: a board -- two quiet rows and one emphasised row, the open
// question. Inline as a data URI, never an asset file, for the same reason the
// badge drawn over it is (PROTOCOL.md "Marking an already-open tab"): the page
// has to stay a single self-contained file, so the `file:` archive shows the
// same mark with the network off and the daemon gone.
//
// A favicon gets no CSS, so both colours are literals here rather than var()s --
// read straight off DARK so a palette edit stays a one-block edit. DARK's
// --warning in BOTH themes on purpose, and it is the one token that can be: amber
// is the only hue the palette carries at nearly the same value in either theme's
// usable range, so the mark needs no light variant to keep in sync. It must be
// named off DARK explicitly, though -- light's --warning is #805300, a brown tuned
// for contrast against text, which would turn the tile to mud. (An icon that
// followed prefers-color-scheme would vanish into whichever tab strip it matched.)
//
// Rows are 4.6/4.6/5.4, not the 3.4 this shipped with: below ~4 the two quiet bars
// merge into one after the browser's downsample to 16px, and 16px is the only size
// that matters. The open row is the only one at full opacity -- the single piece of
// hierarchy the mark carries. rx 9 rather than 8 to match the heavier bars.
//
// --warning is also how the product says "waiting on you" (.live-dot,
// .rounds-left-badge, a mission's state on Boards), but the pending badge in src/ui.mjs
// does not spend it a second way: the tile stays this same constant amber in
// every state, and ink mass is the signal instead of hue -- three hairline
// rows here already read as "some ink"; a pending round replaces them with a
// bold numeral drawn as canvas text over the same fill, "a lot more ink", the
// way peripheral vision reads a mass difference at 16px far more reliably than
// a value flip. No state ever paints a second tile colour. ADR.md records what
// that used to cost, back when it did.
const MARK_SHAPES =
  `<rect width="32" height="32" rx="9" fill="${DARK['--warning']}"/>`
  + `<rect x="7" y="6.6" width="18" height="4.6" rx="2.3" fill="${DARK['--accent-ink']}" opacity=".34"/>`
  + `<rect x="7" y="13.4" width="11" height="4.6" rx="2.3" fill="${DARK['--accent-ink']}" opacity=".34"/>`
  + `<rect x="7" y="20" width="18" height="5.4" rx="2.7" fill="${DARK['--accent-ink']}"/>`;

const FAVICON_SVG = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 32 32">${MARK_SHAPES}</svg>`;

/** The same mark sized for the page rather than the tab: the board head's home
 * control (30, the slot it now fills outright) and the index title (36). Shares
 * MARK_SHAPES with the favicon so the tab and the page can never drift. No
 * `xmlns` -- this is inlined into HTML, not a standalone document. */
export const markSvg = (size) =>
  `<svg viewBox="0 0 32 32" width="${size}" height="${size}" aria-hidden="true">${MARK_SHAPES}</svg>`;

/** The `<link rel="icon">` every page emits, href inlined. `encodeURIComponent`
 * rather than a hand-escaped string: `#` in a data URI would otherwise cut the
 * href off at the first colour. */
export const faviconLink =
  `<link rel="icon" href="data:image/svg+xml,${encodeURIComponent(FAVICON_SVG)}">`;

/** Render a palette object as one `selector { ... }` rule's custom-property
 * declarations, plus `color-scheme` so the browser's own chrome (native form
 * controls, the default scrollbar when the webkit one above doesn't apply)
 * matches too. Prior art: mermaidNodeRule above, the same "generate a CSS rule
 * from JS data" shape for a different axis (selector fan-out instead of a
 * palette swap). This is also exactly what test/check-pure.mjs's raw-literal
 * check now means by "a token block": a rule whose declarations are all custom
 * properties (plus this one `color-scheme` line). */
export const tokenBlock = (selector, palette, scheme) => `${selector} {
  color-scheme: ${scheme};
${Object.entries(palette).map(([name, value]) => `  ${name}: ${value};`).join('\n')}
}`;

// Its dots are escaped too: a check reads every dot-word in the sheet as a class.
const iconMask = shape => `url("data:image/svg+xml,${encodeURIComponent(`<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24" fill="none" stroke="#000" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">${shape}</svg>`).replace(/\./g, '%2E')}")`;
export const COPY_MASK = iconMask('<rect x="9" y="9" width="12" height="12" rx="2"/><path d="M5 15H4a2 2 0 0 1-2-2V4a2 2 0 0 1 2-2h9a2 2 0 0 1 2 2v1"/>');
export const COPIED_MASK = iconMask('<path d="M20 6 9 17l-5-5"/>');

/** The px the outline takes beside the page, wide and shrunk ('--outline-w'), in a window of
 * `beside` px and up: OUTLINE_BESIDE_PX, which src/outline.mjs, an importer of this file, holds. */
const OUTLINE_W = { wide: 282, slim: 66, beside: 1000 };

/** `rules`, `[selector, declarations]` pairs, where the header of a full-page round with the
 * list's button is under `px` wide.
 * The header has the window less what the outline takes of it. A container query on the header
 * would read its content box, which its padding narrows as it condenses, so the controls would
 * change form over a scrolled mock. */
const inHeaderUnder = (px, rules) => {
  const block = (min, max, body) => `@media (min-width: ${min}px) and (max-width: ${max - 0.02}px) {
${rules.map(([selector, declarations]) => `  ${body} ${selector} { ${declarations} }`).join('\n')}
}`;
  return [
    block(561, px, 'body.page-board.has-rounds'),
    block(OUTLINE_W.beside, px + OUTLINE_W.slim, 'body.page-board.has-rounds.has-outline'),
    block(OUTLINE_W.beside, px + OUTLINE_W.wide, ':root:not([data-outline="slim"]) body.page-board.has-rounds.has-outline'),
  ].join('\n');
};
const VISUALLY_GONE = 'position: absolute; width: 1px; height: 1px; overflow: hidden; clip-path: inset(50%);';

export const styles = `
${interFaces}

${tokenBlock(':root', DARK, 'dark')}

@media (prefers-color-scheme: light) {
${tokenBlock(':root:not([data-theme="dark"])', LIGHT, 'light')}
}

${tokenBlock(':root[data-theme="light"]', LIGHT, 'light')}

:root {
  /* non-color tokens: theme-independent, so they live in one shared block rather
     than being duplicated into both DARK and LIGHT */

  --r-sm: 6px;
  --r-md: 10px;
  /* a round page's card, and the boxes inside it (an option, the context
     panel): Linear's tighter corner, at every width */
  --r-card: 8px;
  --r-lg: 14px;
  --r-pill: 999px;

  /* spacing scale (dense end of standard: this is a working surface) */
  --space-1: 4px;
  --space-2: 8px;
  --space-3: 12px;
  --space-4: 16px;
  --space-5: 24px;
  --space-6: 32px;

  --dur: 160ms;
  --ease: cubic-bezier(0.16, 1, 0.3, 1);

  /* How far what is scrolled to has to clear the sticky .board-head. Measured in
     Chrome: the header is 81.4px at ordinary widths, so 88px leaves a small gap;
     the phone header's block lowers it. The root's scroll padding reads it, and
     so do src/ui.mjs's own scrolls, off the root. */
  --head-clear: 88px;
  /* The same at the foot, for a page with a send bar there. The root takes both as its
     scroll padding, so what a script, an anchor or the Tab key brings on screen lands
     between the two bars and never under one. */
  --foot-clear: 16px;
  /* The room a page's last button keeps under it: a phone's home indicator, and the browser's
     own bar at the foot, which comes and goes over the page. Both are 0 elsewhere. */
  --screen-end: env(safe-area-inset-bottom, 0px);
}
@supports (height: 100svh) { :root { --screen-end: calc(env(safe-area-inset-bottom, 0px) + 100lvh - 100svh); } }
:root:has(> body:not(.home-page, .readonly, .page-board, .asks-page)) { --foot-clear: 92px; }
/* a home view's bar may take two rows there: 110px */
@media (min-width: 561px) and (max-width: 999.98px) { :root:has(> body.home-page) { --head-clear: 118px; } }
/* the button of the list of rounds under the title makes the bar 92px */
@media (min-width: 561px) { :root:has(> body.has-rounds:not(.page-board, .asks-page)) { --head-clear: 100px; } }

* { box-sizing: border-box; }
html, body { margin: 0; padding: 0; }
html { scroll-behavior: smooth; scroll-padding-block: var(--head-clear) var(--foot-clear); -webkit-text-size-adjust: 100%; text-size-adjust: 100%; }
body {
  min-height: 100vh;
  background: var(--bg);
  color: var(--ink);
  font: 14px/1.6 Inter, -apple-system, BlinkMacSystemFont, "SF Pro Text", ui-sans-serif, system-ui, sans-serif;
  font-feature-settings: "cv05" 1, "ss01" 1;
  -webkit-font-smoothing: antialiased;
  text-rendering: optimizeLegibility;
}
/* one soft light source behind the content column; costs nothing and stops the
   page reading as a flat sheet of #0a0e15 */
body::before {
  content: "";
  position: fixed;
  inset: 0;
  pointer-events: none;
  z-index: 0;
  background:
    radial-gradient(900px 520px at 50% -10%, var(--bg-tint), transparent 70%),
    radial-gradient(700px 420px at 100% 0%, var(--accent-glow), transparent 65%);
}
code, pre { font-family: ui-monospace, "SF Mono", "JetBrains Mono", Menlo, Consolas, monospace; font-variant-ligatures: none; }
a { color: var(--accent); text-decoration-color: var(--accent-underline); text-underline-offset: 2px; }
a:hover { color: var(--accent-hi); }
:focus-visible { outline: 2px solid var(--accent); outline-offset: 2px; border-radius: 3px; }
button { cursor: pointer; }
button:disabled { cursor: default; }
svg { flex: none; }
::selection { background: var(--accent-select); }
::-webkit-scrollbar { width: 11px; height: 11px; }
::-webkit-scrollbar-track, ::-webkit-scrollbar-corner { background: transparent; }
::-webkit-scrollbar-thumb { background: var(--panel-3); border: 3px solid transparent; background-clip: content-box; border-radius: var(--r-pill); }
::-webkit-scrollbar-thumb:hover { background: var(--scrollbar-hover); background-clip: content-box; }
@media (prefers-reduced-motion: reduce) {
  html { scroll-behavior: auto; }
  * { transition: none !important; animation: none !important; }
}

/* No trailing bottom padding: the send bar (.send-bar, sticky and in-flow, near
   the bottom of this file) is the shell's own last child, so its bottom edge
   IS the document's bottom edge -- a reviewer scrolled to the end sees the bar's
   lower edge flush with the page's, not a band of bare background sized for
   nothing. That is the rule wherever the bar is on screen holding the floor.
   Where it is not -- a sent round, and every archive, since body.readonly hides
   the bar outright -- the last block gets its own air at the foot (below).
   Pinned by test/check-round-end.mjs, which fails if this
   padding grows a bottom value here.

   The shell is as wide as the window, up to 2560px, the widest common display
   in CSS px; its header runs that wide. From a 1440px window the cards under
   it, the board's title and its meta line sit in one 1100px column centred on
   the window (the width section near the end of this file). */
.board-shell { position: relative; z-index: 1; max-width: 2560px; margin: 0 auto; padding: 0 var(--space-5); }

/* the board's identity stays on screen: a long board scrolls for a while, and
   "which board am I in, how many rounds deep" is the first thing you lose */
.board-head {
  position: sticky; top: 0; z-index: 20;
  display: flex; align-items: center; justify-content: space-between; gap: var(--space-4);
  margin-bottom: var(--space-5); padding: var(--space-4) 0 var(--space-3);
  background: linear-gradient(to bottom, var(--bg) 62%, var(--bg-fade-0));
  backdrop-filter: blur(10px);
  /* No border-bottom, deliberately. The gradient above already is the edge: it
     fades the header's own background out to transparent so content reads as
     passing UNDER it, and a hairline drawn across the bottom of that fade
     contradicts it -- a hard line where the treatment has just said there is
     none. One or the other; the fade is the one that survives the scroll. */
}
/* Over a full-page mock the strip takes a click on its controls only. Its box spans the
   window around a pill drawn far smaller, so a click on the rest of it goes to the page
   under it. Stated by container: each child box holds controls, and one added to either
   takes clicks with no rule of its own. */
body.page-board .board-head { pointer-events: none; }
body.page-board .board-head > * { pointer-events: auto; }
.board-head-title { display: flex; align-items: center; gap: var(--space-3); min-width: 0; }
.board-head h1 { font-size: 20px; margin: 0; font-weight: 600; letter-spacing: -0.01em; }
.head-under { display: flex; align-items: center; gap: var(--space-3); min-width: 0; }
.head-under > .meta { min-width: 0; }
.head-under > .rounds-bar { margin-top: 4px; }
body.has-rounds { --over-pane: 162px; }
.board-head .meta { color: var(--muted); font-size: 11.5px; font-family: ui-monospace, "SF Mono", Menlo, monospace; margin-top: 2px; }
/* the one way back to the thread
   index. Absent under body.readonly -- a standalone file://
   archive has no daemon behind "/" to navigate to -- same idiom as
   .mode-toggle/.send-bar just above/below: kept in the markup (the archived
   file is a full render, and the live page that render with the rounds off
   screen held) and hidden structurally, not merely disabled.

   The slot holds the mark itself (markSvg, above), not an arrow in a framed
   button: it was already at favicon proportions, so brand and home became one
   control instead of two sitting side by side. That means no panel fill and no
   hairline -- a frame around the tile would read as a second, competing corner
   radius -- so hover is carried by value alone. The global :focus-visible
   outline near the top of this file still lands on it, keyboard reach unchanged. */
.back-to-index {
  flex: none; display: inline-flex; align-items: center; justify-content: center;
  width: 30px; height: 30px; padding: 0; border: 0; background: none;
  opacity: 0.88; transition: opacity var(--dur) var(--ease);
}
.back-to-index:hover { opacity: 1; }
body.readonly .back-to-index { display: none; }
.board-head-actions { flex: none; display: flex; align-items: center; gap: var(--space-3); }

/* AC 6, AC 8, AC 11: the page board's own pill/meta slot (ADR.md entry 40,
   "the pill may hold a label alone"). Sits in '.board-head-actions', which
   entry 40's condensing rule never touches (only 'h1'/'.meta' hide there), so
   ONE element renders in both the expanded header and the condensed pill with
   no second copy and no extra selector -- exactly AC 6's "in both the expanded
   header and the condensed pill". A muted figure, never a chip: entry 40
   corrects entry 40's assumption that this slot needed a real control, and a
   label alone is what the countdown and 'read-only' both are. Hidden on every
   board that is not laid out as a page board -- src/render.mjs renders it on
   every board (test/check-pure.mjs's emitter scan needs the class to appear
   somewhere), but only a page board has anywhere for it to mean anything. */
.round-meta { display: none; flex: none; font: inherit; color: var(--muted); font-size: 11.5px;
  font-weight: 550; letter-spacing: 0.02em; white-space: nowrap; }
body.page-board .round-meta { display: inline; }
/* ADR.md entry 40: an ordinary board's pill carries the same
   state label a page board's does -- the element and its text are already
   rendered/kept current for every board (src/render.mjs, src/ui.mjs's
   refreshAwaitDisplay), so this is the one CSS rule standing between it and
   showing here too. */
body:not(.page-board) .round-meta { display: inline; }

/* the comment-mode toggle: visible chrome, not a held modifier -- this IS
   discoverability. Off by default, so the page behaves exactly as before until
   the reviewer turns it on (true by construction). */
.mode-toggle { display: inline-flex; align-items: center; gap: 6px; background: var(--panel-2);
  border: 1px solid var(--hairline); color: var(--ink-2); font-size: 11.5px; font-weight: 600;
  border-radius: var(--r-pill); padding: 6px 13px;
  transition: border-color var(--dur) var(--ease), color var(--dur) var(--ease), background var(--dur) var(--ease); }
.mode-toggle:hover:not(:disabled) { border-color: var(--hairline-2); color: var(--ink); }
.mode-toggle.active { background: var(--accent-soft); border-color: var(--accent); color: var(--accent); }
/* ADR.md entry 46: a page board nobody is listening to is uncommentable, so the
   control that turns commenting on is not on offer there either. ADR 98 widens
   this with a third, independent fact: a round with nothing Commentable on it
   ('html'/'mermaid', wherever it appears) is uncommentable regardless of who's
   listening, on ANY board, not only a page one. ADR 101 widens it once more with
   a fourth: a round that has been SENT is uncommentable too, which is what
   closed entry 46's own "an ordinary content round is untouched" carve-out --
   the page board already lost its compose surface the moment it went out
   (renderPageCommentPanel, src/render.mjs), and an ordinary one went on
   offering the mode over an exchange that had already left.
   Four classes rather than one because they are four different facts -- an
   archive is read-only whatever it holds; 'page-uncommentable' is about a page
   board's round being unawaited in particular; 'round-uncommentable' is about
   the round's own CONTENT, awaited or not; 'sent-page' is about its STATUS,
   whatever it holds and whoever is listening (src/render.mjs sets all three at
   first paint, src/ui.mjs's refreshAwaitDisplay/refreshPages keep them true
   afterwards -- against the clock for the first, against every round flip for
   the other two). */
body.readonly .mode-toggle, body.page-uncommentable .mode-toggle, body.round-uncommentable .mode-toggle,
body.sent-page .mode-toggle { display: none; }
/* On any other round each mock has the mode's button in its own bar (.comment-btn). The home
   page's is a disabled stand-in (src/indexpage.mjs). */
body:not([data-round-page]):not(.page-board):not(.home-page) button#comment-mode-toggle { display: none; }

/* the theme control (src/theme.mjs): reuses .mode-toggle's chrome above rather
   than duplicating it, plus this icon-only modifier -- no visible label, so
   symmetric padding around a single glyph instead of text-plus-icon spacing. */
.mode-toggle-icon { padding: 7px; }
/* Unlike .mode-toggle, this control stays live in a read-only archive -- an
   archive reader is exactly who needs to switch theme. Same for an
   uncommentable page board, same again for a round with nothing Commentable on
   it, and same once more for a round that has been sent (ADR 101): nothing
   there is answerable or anchorable, but the theme of whatever IS on screen is
   exactly what a reader still wants to change -- a settled round is precisely
   what gets re-read -- so all four of .mode-toggle's hiding gates above are
   carved out here. An id
   selector outranks body.readonly .mode-toggle's class selector regardless of
   source order, so that rule's own wording (asserted verbatim by
   test/check-archive.mjs) never has to change to carve this control out of it.
   Tag-qualified ('button#theme-toggle', not bare '#theme-toggle') because
   '#theme-toggle' is not reserved: src/markdown.mjs's slugify turns a heading
   '## Theme toggle' into a second id="theme-toggle" on an <h2>, and board
   content is exactly the input that gets to choose its own headings. The tag
   qualifier is what the real button has and
   a markdown-minted heading never can -- see src/ui.mjs's matching
   'button#theme-toggle' lookup and its own comment on the same collision. */
body.readonly button#theme-toggle, body.page-uncommentable button#theme-toggle, body.round-uncommentable button#theme-toggle,
body.sent-page button#theme-toggle { display: inline-flex; }

.readonly-banner { display: none; background: var(--warning-soft); border: 1px solid var(--warning-border);
  color: var(--warning-ink); font-size: 12.5px; padding: 10px 14px; border-radius: var(--r-md); margin-bottom: var(--space-4); }
body.readonly .readonly-banner { display: block; }
body.readonly .send-bar { display: none; }
/* none of this work's new chrome belongs in a frozen
   archive -- the send bar it would dock is already gone on the line above, and
   the rail loses its reason to exist alongside it (nothing left to arrive at). */
body.readonly .round-end { display: none; }
body.readonly input, body.readonly textarea, body.readonly button.card-choice { pointer-events: none; opacity: 0.7; }

/* A page already sent is read-only (ADR.md entry 42) -- the guarantee the
   deleted history rail carried: flipping back to a
   sent round puts this class on <body> (src/ui.mjs's goToRound), flipping off it
   takes it away. This is the THIRD lock on a sent round, not a replacement for
   either of the two that already exist (the server renders its widgets
   disabled, and markRoundHistory disables them live) -- it is the one that
   reaches what neither of those can: the send bar, whose buttons live OUTSIDE
   every round section and would otherwise still submit the open round from a
   page that is not it. Same two-rule idiom body.readonly uses just above, for
   the same reason (QUIRKS.md "Readonly is locked twice"). */
body.sent-page:not(.way-out-says) .send-bar { display: none; }
/* until the page's script is live (src/render.mjs's wakingScript) nothing hears a press, so
   none is taken, by pointer or key; it looks as it will */
html[data-waking] :is(.send-bar, .page-send-bar, .ask-foot, .card-choice, .choice-variant, .answer-textarea, .rank-list, .note-field) { pointer-events: none; interactivity: inert; }
body.sent-page input, body.sent-page textarea, body.sent-page button.card-choice { pointer-events: none; opacity: 0.7; }
/* ADR 101: and each mock's own Comment button goes with them, as it does in an archive: hidden,
   not disabled, like the header's switch under the same class. The comment LIST is untouched:
   what was already said stays readable on a settled round -- that is most of why anyone flips
   back to one. */
body.sent-page .comment-btn, body.readonly .comment-btn { display: none; }

.blocks { display: flex; flex-direction: column; gap: var(--space-6); }

/* a round is a session-scoped batch, and a PAGE of this board (ADR.md entry 42):
   every round is rendered, exactly one carries .round-current, and only that one
   is displayed. The history rail this replaced stacked a sent round above the
   open one -- which a round that fills the viewport cannot do -- so the earlier
   pages absorb its job and the outline (below) is how you reach them.

   display:none rather than an off-screen position: nothing here is measured
   while it is hidden (the pins are recomputed on
   every flip, src/ui.mjs's goToRound), and a hidden page must not add scroll
   height to the page that IS showing. */
.round { display: none; flex-direction: column; gap: var(--space-2); }
.round.round-current { display: flex; }
/* the round's chip line: its label, and at the right end Download round
   (src/round-export.mjs), a ghost pill beside the chip */
.round-chips { display: flex; align-items: center; gap: var(--space-3); min-width: 0; }
.round-label {
  min-width: 0;
  font-size: 10.5px; font-weight: 600; letter-spacing: 0.11em; text-transform: uppercase;
  color: var(--ink-2); background: var(--panel-2);
  border: 1px solid var(--hairline); border-radius: var(--r-pill); padding: 4px 12px;
}
/* a sent page reads as settled rather than live -- the surface half of "a page
   already sent is read-only" (entry 42), alongside body.sent-page below. What
   went with the rail is its GEOMETRY (the indent, the left border, the gap that
   separated two stacked rounds); two rounds are never on screen together now, so
   there is nothing left to separate or step back from. */
.round-history .round-label { color: var(--muted); background: transparent; }
.round-download { flex: none; margin-left: auto; display: inline-flex; align-items: center; gap: 6px;
  font: inherit; font-size: 11.5px; font-weight: 600; line-height: 1.2; color: var(--ink-2); cursor: pointer;
  background: var(--panel-2); border: 1px solid var(--hairline); border-radius: var(--r-pill); padding: 6px 13px;
  transition: border-color var(--dur) var(--ease), color var(--dur) var(--ease); }
.round-download:hover:not(:disabled) { border-color: var(--hairline-2); color: var(--ink); }
.round-download:disabled { cursor: progress; opacity: 0.6; }
/* the same control among the top strip's own ('.board-head-actions'), for a
   round drawn full page, which has no chip line: there it stays in the pill
   once the artifact scrolls under the header. Any other round has its own. */
.head-download { display: none; margin-left: 0; }
body.page-board .head-download { display: inline-flex; }
/* Over a scrolled artifact it is its icon alone (ADR.md entry 152); at 560px
   and under the header never condenses. */
@media (width > 560px) {
  body.page-board.stage-scrolled .head-download { gap: 0; padding: 7px; font-size: 0; }
  body.page-board.stage-scrolled .head-download svg { width: 12px; height: 12px; }
}
/* What a Download that saved nothing says (src/ui.mjs's sayByDownload): a
   note under the control that was pressed, in the chrome of the note a held
   stage's Pull-out wears ('.pull-out-note'), with its still amber dot. It hangs
   from the control's right edge, over the mock, and takes no pointer. */
.round-download { position: relative; }
.download-note { position: absolute; top: calc(100% + 8px); right: 0; z-index: 30; width: max-content; max-width: min(340px, 70vw);
  display: flex; align-items: center; gap: 8px; padding: 5px 10px; text-align: left; white-space: normal;
  border: 1px solid var(--warning-border-strong); border-radius: var(--r-sm); background: var(--panel);
  color: var(--ink-2); box-shadow: var(--shadow-1); font-size: 12px; font-weight: 550; line-height: 16px;
  letter-spacing: 0; text-transform: none; pointer-events: none; cursor: default; }
.download-note::before { content: ""; flex: none; width: 8px; height: 8px; border-radius: 50%; background: var(--warning); }
/* a Finder-opened archive cannot read its own stylesheet back to save it */
body.readonly .round-download, body.readonly [data-fs="download"] { display: none; }
.round-history .block { background: var(--history-bg); box-shadow: none; }
.round-history .md-content, .round-history .question-prompt { opacity: 0.86; }
/* the round's own bottom -- a divider with a tag
   naming the round and its question count, so reaching it is a visible event
   rather than the absence of one (the round's top already has .round-label;
   this is the twin at the other end). Open rounds only -- see
   renderRoundSection's own comment. */
.round-end { display: flex; align-items: center; gap: var(--space-2); padding: 4px 0 var(--space-2); }
.round-end .line { flex: 1; height: 1px; background: var(--hairline-2); }
.round-end .tag {
  font-size: 9.5px; font-weight: 600; letter-spacing: 0.1em; text-transform: uppercase;
  color: var(--muted); padding: 0 var(--space-2);
}

/* A round page's card in Linear's density, at every width: 13px text, 14px by
   16px of padding, 8px corners, 8px between cards (the '.round' gap above).
   The home page draws no '.block', so none of it reaches Flow or Boards. */
.block {
  position: relative;
  font-size: 13px;
  background: var(--panel);
  border: 1px solid var(--hairline);
  border-radius: var(--r-card);
  padding: 14px var(--space-4);
  box-shadow: var(--shadow-1);
  transition: border-color var(--dur) var(--ease), box-shadow var(--dur) var(--ease);
}
.round-open .block:hover { border-color: var(--hairline-2); box-shadow: var(--shadow-2); }
/* The titled card: every block opens with this head row -- its title, then a
   stage's or a diagram's Comment button, then the status chip, always last, so
   it sits at the card's own right edge. No block names its own type. A block
   nested in a compare side, a question's context or a variant option takes the
   same head on a smaller scale (below). */
.card-head { display: flex; align-items: center; gap: var(--space-2); margin-bottom: var(--space-2); min-width: 0; }
.card-head > .card-title { flex: 1 1 auto; min-width: 0; margin: 0; color: var(--ink);
  font-size: 13px; font-weight: 600; line-height: 1.4; letter-spacing: 0; }
.card-head > :first-child:not(.card-title), .card-head > .card-title + * { margin-left: auto; }
.card-status { flex: none; align-self: flex-start; display: inline-flex; align-items: center;
  font-size: 11.5px; font-weight: 600; line-height: 1.3; white-space: nowrap;
  border-radius: var(--r-pill); padding: 3px 10px; background: var(--panel-3); color: var(--ink-2); }
.card-status[data-tone="good"], .answer-status[data-status="answered"] { background: var(--good-soft); color: var(--good); }
.card-status[data-tone="warn"], .answer-status[data-status="deferred"] { background: var(--warning-soft); color: var(--warning-ink); }
.card-status[data-tone="bad"] { background: var(--critical-soft); color: var(--critical); }
.answer-status[data-status="unanswered"] { display: none; }
.card-summary { margin: calc(-1 * var(--space-2)) 0 var(--space-3); color: var(--ink-2); }
.card-summary > :first-child { margin-top: 0; }
.card-summary > :last-child { margin-bottom: 0; }
/* The two folds read alike: "Show the rest" under long text (.fold-toggle) and
   a card's own Details (.card-details), a small disclosure line, not a button. */
.card-details { margin-top: var(--space-3); }
.card-details > summary { display: inline-flex; align-items: center; gap: 6px; cursor: pointer; list-style: none;
  font-size: 12px; font-weight: 600; color: var(--ink-2); }
.card-details > summary::-webkit-details-marker { display: none; }
.card-details > summary::before { content: "\\25B8"; color: var(--muted); }
.card-details[open] > summary::before { content: "\\25BE"; }
.card-details > summary:hover { color: var(--accent); }
.card-details > .md-content { margin-top: var(--space-2); }
.card-details > .md-content > :first-child { margin-top: 0; }
.compare-side .card-head, .context-item .card-head, .variant-card .card-head { margin-bottom: var(--space-2); }
.compare-side .card-title, .context-item .card-title, .variant-card .card-title { font-size: 12.5px; font-weight: 600; }

/* --- a named round: a go page or a landing as one page ---
   A round its post named (src/render.mjs's renderNamedBlock) draws no card, no frame and
   no fold. Its blocks follow one another on the page's own background, in one column of
   gutters, out to the window's edges until the board's own column is narrower than the
   window: the stages carry theirs inside (src/kit.mjs, the same three widths), every
   other block takes them here. One soft light at the top wears the page's colour. */
.round.round-named { gap: 0; container-type: inline-size; --page-gutter: 64px; margin-inline: calc(-1 * var(--space-5)); }
@media (min-width: 1440px) { .round.round-named { margin-inline: 0; } }
.round-named[data-page="go"] { --page: var(--go); --page-soft: var(--go-soft); }
.round-named[data-page="landing"] { --page: var(--land); --page-soft: var(--land-soft); }
.round .block.bare, .round .block.bare:hover, .round .bare .block, .round .bare .block:hover { background: none; border: 0; border-radius: 0; padding: 0; box-shadow: none; }
.block.bare .html-stage { border: 0; }
.round .bare .strip-shot, .round .bare .compare-side { background: none; border: 0; padding: 0; box-shadow: none; }
.html-stage[data-kit] { border: 0; border-radius: 0; background: none; color-scheme: inherit; }
.round-named > .bare:not(.html-block, .fs-on), .round-named .bare > .comment-list:not(:empty) { margin: 36px var(--page-gutter); }
@container (max-width: 1040px) { .round-named > .bare:not(.html-block, .fs-on), .round-named .bare > .comment-list:not(:empty) { margin-inline: 44px; } }
@container (max-width: 719.98px) { .round-named > .bare:not(.html-block, .fs-on), .round-named .bare > .comment-list:not(:empty) { margin-inline: 20px; } }
.bare > .card-head > .card-title, .bare > .question-head .card-title { font-size: 28px; line-height: 1.2; font-weight: 700; letter-spacing: -0.022em; }
.bare > .md-content, .bare > .card-summary { font-size: 16px; color: var(--ink-2); }
.bare > .card-details > summary { font-size: 15px; padding: 11px 18px; border-radius: 12px; background: var(--page-soft); color: var(--ink); }
.bare > .card-details > summary:hover { color: var(--page); }
/* a landing's strip after its merge question: the kit's closed row (src/kit.mjs's 'row'), in the
   run of rows its neighbours draw in their stages */
.round-named > .bare.strip-shut:not(.fs-on) { margin-block: 0 8px; }
.round-named > .question-block ~ .html-block > .comment-list:empty { margin: 0; }
.strip-fold { border-radius: 14px; background: var(--panel); }
.strip-fold > summary { display: flex; align-items: center; gap: 12px; min-height: 52px; padding: 12px 20px 12px 18px; border-radius: 14px; box-sizing: border-box;
  font-size: 16px; font-weight: 600; line-height: 1.4; color: var(--ink); cursor: pointer; list-style: none; }
.strip-fold > summary::-webkit-details-marker { display: none; }
.strip-fold > summary::before { content: ""; flex: none; width: 7px; height: 7px; margin: 0 6.5px 0 3px; border-right: 1.5px solid var(--accent); border-bottom: 1.5px solid var(--accent); transform: rotate(-45deg); transition: transform var(--dur) var(--ease); }
.strip-fold[open] > summary::before { transform: rotate(45deg); }
.strip-fold > summary small { flex: none; max-width: 45%; margin-left: auto; text-align: right; font-size: 15px; font-weight: 400; color: var(--muted); }
.strip-fold > summary:focus-visible { outline: 2px solid var(--accent); outline-offset: -2px; }
.strip-fold > :not(summary) { margin-inline: 22px; }
.strip-fold > :last-child { padding-bottom: 22px; }
.strip-fold .strip-bar { margin-bottom: var(--space-2); }
.strip-over .strip-fold .strip-bar { background: var(--panel); box-shadow: 0 calc(-1 * var(--space-6)) 0 var(--panel); }
.strip-fold.strip-before-measuring { position: relative; }
.strip-fold.strip-before-measuring > :not(summary) { position: absolute; left: 0; right: 0; height: 0; padding: 0; overflow: hidden; visibility: hidden; }
.strip-fold.strip-before-measuring > summary::before { transform: rotate(-45deg); }
@container (max-width: 719.98px) { .strip-fold > summary { padding-inline: 14px; } .strip-fold > :not(summary) { margin-inline: 16px; } }
.round-named .round-end .line { visibility: hidden; }
body[data-round-page]::before { position: absolute; height: 560px; }
body[data-round-page="go"]::before { background: radial-gradient(900px 460px at 14% -8%, var(--go-glow), transparent 72%); }
body[data-round-page="landing"]::before { background: radial-gradient(900px 460px at 14% -8%, var(--land-glow), transparent 72%); }

.md-content h1, .md-content h2, .md-content h3, .md-content h4 { font-weight: 650; line-height: 1.3; letter-spacing: -0.01em; margin: 1.1em 0 0.5em; }
.md-content > :first-child { margin-top: 0; }
/* a text card ends on its padding, not on its last paragraph's margin too */
.markdown-block > .md-content > :last-child { margin-bottom: 0; }
.md-content h1 { font-size: 16px; }
.md-content h2 { font-size: 14.5px; }
.md-content h3, .md-content h4 { font-size: 13px; }
.md-content p { margin: 0.65em 0; color: var(--ink-2); }
.md-content ul, .md-content ol { padding-left: 1.35em; color: var(--ink-2); }
.md-content li { margin: 0.3em 0; }
.md-content li::marker { color: var(--muted); }
.md-content strong { color: var(--ink); font-weight: 600; }
.md-content code { background: var(--panel-3); color: var(--code-ink); padding: 0.12em 0.4em; border-radius: var(--r-sm); font-size: 12.5px; }
.md-content pre { padding: 12px 14px; overflow-x: auto; font-size: 12.5px; line-height: 1.55; }
.md-content pre code { background: none; padding: 0; font-size: inherit; }

/* Code and its copy button (src/copy.mjs). The box is this wrapper's, not the '<pre>''s,
   and the button has a column of its own beside the scroller, so a long line scrolls past
   under neither the button nor the box's edge. */
.code-copy { display: flex; align-items: flex-start; margin: 1em 0; background: var(--panel-2);
  border: 1px solid var(--hairline); border-radius: var(--r-md); }
.code-copy pre { flex: 1 1 auto; min-width: 0; margin: 0; }
.code-block .code-copy { margin: 0; }
.copy-btn { flex: none; width: 28px; height: 28px; margin: 7px 7px 7px 0; padding: 0;
  display: inline-flex; align-items: center; justify-content: center;
  border: 1px solid transparent; border-radius: var(--r-sm); background: none; color: var(--muted);
  transition: border-color var(--dur) var(--ease), color var(--dur) var(--ease); }
.copy-btn:hover { border-color: var(--hairline-2); color: var(--ink); }
.copy-btn[data-copied="yes"] { color: var(--good); }
.copy-btn[data-copied="no"] { color: var(--critical); }
.copy-btn::before { content: ""; width: 14px; height: 14px; background: currentColor;
  -webkit-mask: ${COPY_MASK} center / contain no-repeat; mask: ${COPY_MASK} center / contain no-repeat; }
.copy-btn[data-copied="yes"]::before { -webkit-mask-image: ${COPIED_MASK}; mask-image: ${COPIED_MASK}; }

/* The markdown-fence language label -- src/render.mjs's highlightFenceHtml wraps a fence in this div
 * only when 'lang' names a grammar this build vendored, never for a lang-less or
 * unrecognised fence. 'position: relative' is the div's whole job: it gives the
 * '::before' below a containing block that is NOT '.md-content pre' itself, which
 * matters because that element is 'overflow-x: auto' and an absolutely
 * positioned box whose containing block scrolls right along with it --
 * this wrapper never scrolls, so the label stays pinned in the corner no matter
 * how far a long line has been dragged out of view underneath it.
 *
 * The label is 'content: attr(data-lang)', not a text node -- same technique as
 * '.code-row::before' above for the identical reason: generated content is never
 * part of the DOM a selection can walk, so this div cannot change what
 * '<pre><code>' itself contains or what copying it yields (AC 8's promise, which
 * this fence inherited unchanged from highlightFenceHtml's own contract).
 * 'user-select: none' is redundant with that, kept for the same belt-and-braces
 * reason '.code-row::before' keeps it. '--muted' on this div's own transparent
 * background reads through to '.md-content pre'/'--panel-2' beneath it, the same
 * pairing test/check-contrast.mjs already asserts at 4.5:1 for every body-text
 * token against every surface token -- no new token, no new contrast check. */
.fence-lang { position: relative; }
.fence-lang::before { content: attr(data-lang); position: absolute; top: 8px; right: 44px;
  font-size: 10px; font-weight: 600; letter-spacing: 0.08em; text-transform: uppercase;
  color: var(--muted); user-select: none; pointer-events: none; }

.md-content blockquote { margin: 0.8em 0; padding: 2px 14px; border-left: 2px solid var(--accent);
  color: var(--ink-2); background: var(--accent-soft); border-radius: 0 var(--r-sm) var(--r-sm) 0; }
.md-content blockquote p { color: inherit; }
/* The scroller emitted around every markdown table (src/markdown.mjs renderTable):
   a table's min-content width wins over 'width: 100%', so only a scrolling parent
   can keep a wide one from painting past its card and dragging the page wide.
   The table keeps its own margin; an overflow box does not collapse margins, so
   the wrapper's height carries them and the rhythm is unchanged. */
.table-scroll { overflow-x: auto; }
.md-content table { border-collapse: separate; border-spacing: 0; margin: 0.8em 0; width: 100%;
  border: 1px solid var(--hairline); border-radius: var(--r-md); overflow: hidden; }
.md-content th, .md-content td { border-bottom: 1px solid var(--hairline); padding: 7px 12px; font-size: 13px; text-align: left; }
.md-content th { background: var(--panel-2); color: var(--ink); font-weight: 600; font-size: 11.5px;
  letter-spacing: 0.05em; text-transform: uppercase; }
.md-content tr:last-child td { border-bottom: none; }
.md-content hr { border: none; border-top: 1px solid var(--hairline); margin: 1.4em 0; }

.question-block { display: grid; grid-template-columns: minmax(0, 1.1fr) minmax(0, 1fr);
  column-gap: var(--space-5); row-gap: var(--space-3); align-items: start; }
/* The head row, the note and the footer answer FOR the question, not for either
   column, so they take their own full-width rows -- a two-column question used
   to get a note box only as wide as its options while the context card beside
   it ended halfway up the card. Row spacing is the grid's own row-gap, so the
   widget's trailing margin (.options and friends carry one) is zeroed where it
   would double up against it.
   The head row is the prompt and (ADR.md entry 111) the explainer: entry 110
   put the two columns UNDER them rather than beside the prompt, so a reviewer
   reads what the question is before either column starts. A question with no
   explainer gets the same row with the prompt alone on it. */
.question-block > .question-head, .question-block > .note-field, .question-block > .card-details { grid-column: 1 / -1; }
.question-head > :last-child { margin-bottom: 0; }
.question-explainer { margin: 0 0 var(--space-3); color: var(--ink-2); }
.question-explainer > :first-child { margin-top: 0; }
.question-explainer > :last-child { margin-bottom: 0; }
.question-main > :last-child { margin-bottom: 0; }
/* ADR.md entry 26: a question carrying a rendered stage (anywhere in its
   options or its context, src/render.mjs's questionCarriesStage) never emits
   a '.question-context' card at all -- its context renders as prose inside
   '.question-main' instead (see '.question-context-prose' below). That is
   the whole full-width mechanism: this ONE selector already collapsed a
   context-free question to one column before this entry existed, and a
   stage-carrying question now qualifies the same way, with no separate
   modifier class. A stage-free question keeps a real '.question-context'
   card exactly as before and is unaffected. */
.question-block:not(:has(.question-context)) { grid-template-columns: minmax(0, 1fr); }
/* the send guard's ring around the first outstanding question once a click on
   Send has armed instead of submitted -- toggled
   client-side by src/ui.mjs's armSendGuard/disarmSend, never present in
   server-rendered markup. Overrides .block's own border/box-shadow (this
   section carries that class too); every other question keeps .block's
   plain hairline. */
.round .question-block[data-unboxed].flagged, .round .question-block.bare.flagged { outline: 3px solid var(--warning-border-strong); outline-offset: 10px; }
.question-block.flagged { border-color: var(--warning-border-strong); box-shadow: 0 0 0 3px var(--warning-soft); }
.question-main { min-width: 0; }
/* ONE panel (ADR.md entry 110), not one card per item: a single surface holding
   every context item as prose, in posted order. The items stack on the panel's
   own gap; each brings its own typography and none brings a card or a kind
   label. */
.question-context { min-width: 0; background: var(--panel-2); border: 1px solid var(--hairline);
  border-radius: var(--r-card); padding: var(--space-3) var(--space-4);
  display: flex; flex-direction: column; gap: var(--space-3); }
/* The prose counterpart to '.question-context' above, for a question that
   carries a rendered stage (ADR.md entry 26): no background, no border, no
   padding -- just vertical stacking under the head row and above the widget,
   each context item in reading order. Deliberately a SECOND class rather than
   '.question-context' with a modifier: the full-width rule above keys on the
   absence of '.question-context', so one shared wrapper class would put a
   rendered-variants question back at half width -- the exact failure entry 26
   fixed. Each item supplies its own typography ('.md-content',
   '.mermaid-block', '.code-block', '.html-stage') exactly as it would
   top-level; only '.compare-side''s own card look is stripped below, since a
   compare nested here is still "context", not a card. */
.question-context-prose { display: flex; flex-direction: column; gap: var(--space-3); margin: 0 0 var(--space-3); }
/* A context item is its own positioning root. 'pageDomPinLayer' (src/render.mjs)
   is 'inset: 0' over its nearest POSITIONED ancestor, and without this that is
   the question '.block' -- so a pin on a context diagram, or on a failed
   reference's note, would be drawn against the whole card instead of against
   the item it is about. */
.context-item { position: relative; min-width: 0; }
.context-item > .md-content > :first-child { margin-top: 0; }
.context-item > .md-content > :last-child { margin-bottom: 0; }
/* A code excerpt's source label (path and line range), demoted from the card's
   kicker to a caption under the excerpt: the provenance survives the dropped
   card, in the position a caption belongs. */
.context-caption { margin-top: 5px; font-size: 11.5px; color: var(--muted);
  font-family: ui-monospace, "SF Mono", Menlo, monospace; }
.context-item .compare-side { background: none; border: none; padding: 0; }
/* The fold (ADR.md entry 110): a prose item that reads long is clipped to about
   a dozen rendered lines and faded out, with a Show more control under it that
   opens it in place. Three items wear this, all of them prose -- a 'markdown'
   item in a question's context, a top-level 'markdown' block, and a question's
   explainer -- and the state class sits on whichever element already wraps that
   prose ('.context-item', the '.markdown-block' section, '.question-head'), so
   the fold adds a control and no wrapper. Which item folds is decided by the
   SERVER, from a count of the markdown source (src/render.mjs's FOLD_CAP);
   src/ui.mjs drops the class at load if the body turns out not to overflow.

   The fade is a MASK rather than a gradient painted in a surface colour, because
   a fold lands on three different surfaces -- '--panel-2' inside a question's
   context panel, '--panel' for a top-level block, and '--history-bg' once the
   round is sent. That last one is translucent (rgba, .55), so a gradient drawn
   to it would leave the clipped text legibly showing through its own fade. A
   mask fades the CONTENT to transparent instead and is right on all three
   surfaces at once, in one rule with no per-surface custom property to keep in
   step with '.block'/'.round-history .block' above.

   A mask reads only the ALPHA of its gradient, so the first stop means "opaque
   here" and names no colour of its own -- 'currentColor' is the opaque value
   already in scope, which is why this rule carries no literal and needs no
   token (the raw-literal rule below is satisfied for the right reason, not
   dodged). */
.folded > .fold-body { max-height: 17em; overflow: hidden;
  mask-image: linear-gradient(to bottom, currentColor calc(100% - 4.5em), transparent); }
/* The fold's control is a class of its own, and never
   '.pull-out': that class is what the readonly and sent-round disable loops
   carve out BY NAME (src/ui.mjs) and what the page-board checks count, so a
   second control wearing it would be counted as a way to full size that is
   not there. */
.fold-toggle { margin-top: 6px; }
.question-prompt { font-size: 13px; font-weight: 600; line-height: 1.4; margin: 0 0 var(--space-3); }
/* A widget that takes several picks says so, in plain words, under the prompt. */
.question-picks { margin: calc(-1 * var(--space-2)) 0 var(--space-3); font-size: 12.5px; color: var(--muted); }

.options { display: flex; flex-direction: column; gap: var(--space-2); margin-bottom: var(--space-3); }
.card-choice {
  display: block; width: 100%; min-height: 44px; text-align: left;
  background: var(--panel-2); border: 1px solid var(--hairline); color: var(--ink);
  border-radius: var(--r-card); padding: 10px 12px; font: inherit;
  transition: background var(--dur) var(--ease), border-color var(--dur) var(--ease), transform var(--dur) var(--ease);
}
.card-choice:hover:not(:disabled) { border-color: var(--hairline-2); background: var(--panel-3); }
.card-choice:active:not(:disabled) { transform: scale(0.995); }
.card-choice.selected { border-color: var(--accent); background: var(--accent-soft); box-shadow: inset 3px 0 0 var(--accent); }
.card-choice:disabled { opacity: 0.75; }
.card-choice .opt-label { font-weight: 600; font-size: 13px; }
.card-choice .opt-desc { color: var(--muted); font-size: 12px; margin-top: 2px; line-height: 1.45; }
.card-choice.selected .opt-desc { color: var(--ink-2); }

.unsupported-widget { color: var(--warning); font-size: 12.5px; font-style: italic; }
.resolve-error { color: var(--critical); font-size: 12.5px; background: var(--critical-soft);
  border: 1px solid var(--critical-border); border-radius: var(--r-sm); padding: 8px 12px; margin: 0; }

/* multi-select: same card, plus a checkbox glyph */
.opt-check { position: relative; display: inline-block; flex: none; width: 16px; height: 16px; margin-right: 10px;
  margin-top: 1px; border: 1.5px solid var(--hairline-2); border-radius: 4px; background: var(--panel);
  transition: background var(--dur) var(--ease), border-color var(--dur) var(--ease); }
.opt-check::after { content: ""; position: absolute; left: 4.5px; top: 1px; width: 4px; height: 8px;
  border: solid var(--accent-ink); border-width: 0 2px 2px 0; transform: rotate(45deg) scale(0);
  transition: transform var(--dur) var(--ease); }
.choice-multi.selected .opt-check { background: var(--accent); border-color: var(--accent); }
.choice-multi.selected .opt-check::after { transform: rotate(45deg) scale(1); }
.choice-multi { display: flex; align-items: flex-start; }
.opt-main { display: inline-flex; flex-direction: column; flex: 1; min-width: 0; }

.opt-preview { display: block; margin-top: var(--space-2); max-width: 100%; border-radius: var(--r-sm); }
/* an option's snippet, under the option it belongs to */
.opt-code { min-width: 0; }
.rank-list .opt-code { flex-basis: 100%; }
.rank-list li:has(.opt-code) { flex-wrap: wrap; }

/* choose-between-rendered-variants: each option wraps a fully
   rendered block instead of living inside a <button> -- an iframe cannot nest
   inside one. .options-variants overrides .options' single-column flex layout
   (source order after it decides the tie, same specificity) with a grid, since
   this widget's options are rendered content meant to sit side by side, not a
   list of short labels. .variant-card is the div src/ui.mjs wires by hand for
   the click + keyboard contract .card-choice gets from a real <button>;
   :focus-visible's outline (near the top of this file) already covers its
   keyboard-focus ring for free, the same way it does for every other
   focusable element here. */
.options-variants { display: grid; grid-template-columns: repeat(auto-fit, minmax(260px, 1fr)); gap: var(--space-3); }
/* an 'html'-kind option (src/render.mjs's
   renderVariantOption stamps this modifier only on that kind -- see its own
   comment) spans every auto-fit column .options-variants currently has,
   whatever that count is at the page's current width, which is what makes
   this "one per row at full width" rather than a hardcoded column count.
   Every other option kind is untouched: no modifier class, so
   .options-variants' plain grid keeps deciding their layout exactly as it
   did before this existed. */
.variant-card--stage { grid-column: 1 / -1; }
.variant-card { display: block; cursor: pointer; background: var(--panel-2); border: 1px solid var(--hairline);
  border-radius: var(--r-md); padding: var(--space-3) var(--space-4);
  transition: background var(--dur) var(--ease), border-color var(--dur) var(--ease); }
.variant-card:hover { border-color: var(--hairline-2); background: var(--panel-3); }
.variant-card.selected { border-color: var(--accent); background: var(--accent-soft); box-shadow: inset 3px 0 0 var(--accent); }
/* the div equivalent of .card-choice:disabled above -- a plain <div> has no
   native disabled state, so src/render.mjs stamps this attribute instead (see
   renderVariantOption's own comment) and this is its only visual expression.
   An attribute selector, deliberately: QUIRKS.md's "every .class-name..." is
   the escape hatch for a state with no class of its own. */
.variant-card[aria-disabled="true"] { cursor: default; opacity: 0.75; }
.variant-label { margin-bottom: var(--space-2); }
.variant-label .opt-label { font-weight: 600; font-size: 13px; }
.variant-label .opt-desc { color: var(--muted); font-size: 12px; margin-top: 2px; line-height: 1.45; display: block; }
/* the nested block renders through the same renderBlock dispatch a compare
   side's own block does, and is stripped of its own card chrome for exactly
   the same reason .compare-side .block is (below): without this, an option
   would render as a card nested inside a card. */
.variant-card .block { border: none; background: none; padding: 0; box-shadow: none; }
.variant-card .block:hover { box-shadow: none; }
/* SECURITY, not polish: an
   option's rendered block is untrusted, agent-authored content -- exactly
   like any other block on the page, EXCEPT that here a click deciding which
   option gets picked is a decision only the reviewer may make. An 'html'
   option is a sandboxed iframe that can run the agent's own script
   (renderHtmlBlock), and that script can dispatch a click on itself with no
   human involved at all -- an autoplaying demo, an animation, a mock that
   clicks its own button, all ordinary content for /example's real mockups.
   'pointer-events: none' makes the iframe unreachable by any real pointer
   input, so a genuine, trusted click over the visible mock can never land
   inside it -- it falls through to the card underneath in the parent
   document instead (the same one a click on the option's label already
   selects), which is the ONLY thing that can ever record a pick. See
   ADR.md entry 78 for the two paths this closes and why guarding a message
   instead of deleting the channel would not have been enough. */
.choice-variant .html-stage { pointer-events: none; }
/* a SEPARATE rule from the one immediately
   above rather than folded into it -- that one is a trust boundary
   and stays exactly as written, on
   its own line, byte for byte. A variant option's stage fits its content like
   every stage (the 320px placeholder and the fitting are '.html-stage''s and
   src/ui.mjs's applyStageHeight's), but past the cap it CLIPS where every
   other stage folds: no Show full height bar, since a click on its card picks
   it (ADR.md entry 119); its mock scrolls under the wheel in place
   (forwardStageWheel) and opens whole from the Pull-out in the frame's
   corner. 'max-height' is a CSS
   backstop for the cap src/ui.mjs enforces in JS (STAGE_HEIGHT_CAP) --
   hand-kept at the same value, the way QUIRKS.md's "Two stylesheets, one
   palette" already documents for this file's stage-side hex, since neither
   file can read a value out of the other; the clamp that actually matters
   against a hostile report is the one in JS, which runs before a value ever
   reaches this box's inline style. */
.choice-variant .html-stage { max-height: 600px; }

/* free text: a comfortable writing surface, not a cramped input */
.answer-textarea { width: 100%; min-height: 220px; resize: vertical; background: var(--panel-2);
  border: 1px solid var(--hairline); color: var(--ink); border-radius: var(--r-md); padding: 14px 16px;
  font: inherit; font-size: 13px; line-height: 1.65; margin-bottom: var(--space-3);
  transition: border-color var(--dur) var(--ease), box-shadow var(--dur) var(--ease); }
.answer-textarea::placeholder, .note-field textarea::placeholder, .search-input::placeholder,
.comment-form input[type=text]::placeholder { color: var(--muted); }
.answer-textarea:focus, .note-field textarea:focus, .comment-form input[type=text]:focus, .search-input:focus {
  outline: none; border-color: var(--accent); box-shadow: var(--ring); }

.rank-list { list-style: none; margin: 0 0 var(--space-3); padding: 0; display: flex; flex-direction: column; gap: var(--space-2); }
.rank-list li { display: flex; align-items: center; gap: var(--space-3); background: var(--panel-2);
  border: 1px solid var(--hairline); border-radius: var(--r-md); padding: 10px 14px; cursor: grab;
  transition: border-color var(--dur) var(--ease), background var(--dur) var(--ease); }
.rank-list li:hover { border-color: var(--hairline-2); background: var(--panel-3); }
.rank-list li:active { cursor: grabbing; }
.rank-list li.dragging { opacity: 0.45; border-style: dashed; border-color: var(--accent); }
.rank-list .rank-index { color: var(--accent); font-size: 11.5px; font-weight: 650; font-variant-numeric: tabular-nums;
  width: 20px; height: 20px; line-height: 20px; text-align: center; border-radius: var(--r-sm); background: var(--accent-soft); }
.rank-list .rank-grip { color: var(--muted); display: inline-flex; }
.rank-list .opt-main { overflow-wrap: anywhere; }
.rank-moves { flex: none; display: inline-flex; gap: var(--space-1); }
.rank-move { width: 28px; height: 28px; padding: 0; display: inline-flex; align-items: center; justify-content: center;
  border: 1px solid var(--hairline-2); border-radius: var(--r-sm); background: var(--panel); color: var(--ink-2);
  transition: border-color var(--dur) var(--ease), color var(--dur) var(--ease); }
.rank-move:hover:not(:disabled) { border-color: var(--accent); color: var(--accent); }
.rank-move:disabled { opacity: 0.4; }

.note-field { width: 100%; }
/* the note's label row carries Defer at its right end */
.note-head { display: flex; align-items: center; justify-content: space-between; gap: var(--space-3); margin-bottom: var(--space-1); }
.note-field label { display: block; font-size: 10.5px; font-weight: 600; text-transform: uppercase;
  letter-spacing: 0.1em; color: var(--muted); }
.note-field textarea { width: 100%; min-height: 56px; resize: vertical; background: var(--panel-2);
  border: 1px solid var(--hairline); color: var(--ink); border-radius: var(--r-md); padding: 9px 12px; font: inherit;
  transition: border-color var(--dur) var(--ease), box-shadow var(--dur) var(--ease); }

.btn-defer { background: transparent; border: 1px solid transparent; color: var(--ink-2);
  font-size: 11.5px; font-weight: 600; border-radius: var(--r-pill); padding: 3px 10px;
  transition: border-color var(--dur) var(--ease), color var(--dur) var(--ease), background var(--dur) var(--ease); }
.btn-defer:hover:not(:disabled) { border-color: var(--warning); color: var(--ink); }
.btn-defer.active { background: var(--warning-soft); border-color: var(--warning-ring); color: var(--warning); }


/* a mock's Comment button, in the bar over it, in the shape of Full size (.ask-full) */
.comment-btn { display: inline-flex; flex: none; align-items: center; justify-content: center; gap: 8px; min-height: 36px; padding: 0 14px;
  border: 0; border-radius: 10px; font: inherit; font-size: 14px; font-weight: 600; color: var(--ink); background: var(--panel-3); }
.comment-btn[hidden] { display: none; }
.comment-btn > svg { flex: none; width: 16px; height: 16px; }
.comment-btn:hover { background: var(--accent-soft); }
.comment-btn[aria-pressed="true"] { color: var(--accent-ink); background: var(--accent); }
.comment-btn[aria-pressed="true"]:hover { filter: brightness(1.08); }
/* the fold's Show the rest control, drawn as the same disclosure line as a
   card's Details fold (.card-details above). */
.fold-toggle { display: inline-flex; align-items: center; gap: 6px; background: transparent;
  border: none; padding: 0; color: var(--ink-2); font-size: 12px; font-weight: 600; cursor: pointer;
  transition: color var(--dur) var(--ease); }
.fold-toggle::before { content: "\\25B8"; color: var(--muted); }
.fold-toggle[aria-expanded="true"]::before { content: "\\25BE"; }
.fold-toggle:hover:not(:disabled) { color: var(--accent); }

.comment-list { margin-top: var(--space-3); display: flex; flex-direction: column; gap: var(--space-2); }
/* a sent answer's or comment's pasted images, read-only (src/render.mjs sentImagesHtml) */
.sent-images { display: flex; flex-wrap: wrap; gap: 8px; margin-top: 8px; }
.sent-images img { display: block; max-width: 100%; max-height: 360px; border: 1px solid var(--hairline-2); border-radius: var(--r-sm); background: var(--panel); }
.comment-item { position: relative; font-size: 12.5px; color: var(--ink-2); background: var(--panel-2);
  border: 1px solid var(--hairline); border-left: 2px solid var(--hairline-2);
  border-radius: var(--r-sm); padding: 8px 12px;
  transition: border-color var(--dur) var(--ease), background var(--dur) var(--ease); }
.comment-item:has(> .comment-anchor[role="button"]) { cursor: pointer; }
/* queued locally, not yet sent -- matches the hollow .pin-pending badge.
   Only a PENDING entry ever carries a delete control
   (a sent comment has none), so only it reserves gutter space
   for one. */
.comment-item.comment-pending { border-style: dashed; border-color: var(--accent); border-left-color: var(--accent); padding-right: 30px; }
.comment-item .comment-anchor { color: var(--muted); font-size: 11px; font-variant-numeric: tabular-nums; margin-right: 8px; }
.comment-item .comment-lost { color: var(--critical); }
.comment-anchor[role="button"] { cursor: pointer; }
.comment-anchor[role="button"]:hover { color: var(--accent); text-decoration: underline; text-underline-offset: 2px; }
.comment-anchor[role="button"]:focus-visible { outline: 2px solid var(--accent); outline-offset: 2px; border-radius: 3px; }
/* the "x" on a queued comment's own
   list entry -- removes that one entry, its hollow pin, and (src/ui.mjs's
   refreshPendingCommentItems) renumbers whatever queued comments are left so
   the sequence stays contiguous. */
.comment-delete { position: absolute; top: 6px; right: 6px; background: transparent; border: none;
  color: var(--muted); font-size: 15px; line-height: 1; padding: 2px 6px; border-radius: var(--r-sm);
  cursor: pointer; }
.comment-delete:hover { color: var(--critical); background: var(--panel-3); }

/* the comment box (src/comment-box.mjs, which sets its width and place): open it is over the
   whole page, in the browser's top layer, by the part it is about. .comment-said is one that
   is only read (src/ui.mjs's showComment) */
.comment-form { display: none; }
.comment-form.open, .comment-said.open { position: fixed; inset: auto; z-index: 60; display: block; box-sizing: border-box; width: 330px; max-height: calc(100dvh - 16px); margin: 0; padding: 12px; overflow-y: auto;
  color: var(--ink); background: var(--panel); border: 1px solid var(--hairline-2); border-radius: var(--r-lg); box-shadow: var(--shadow-2); }
.comment-form.is-away, .comment-said.is-away { opacity: 0; pointer-events: none; }
.comment-on { margin: 0 0 8px; font-size: 13px; font-weight: 600; line-height: 1.4; color: var(--accent); overflow-wrap: anywhere; }
.comment-text { margin: 0; font-size: 14px; line-height: 1.5; overflow-wrap: anywhere; }
.comment-form input[type=text] { box-sizing: border-box; width: 100%; min-width: 0; background: var(--panel-2); border: 1px solid var(--hairline-2);
  color: var(--ink); border-radius: var(--r-md); padding: 10px 12px; font: inherit;
  transition: border-color var(--dur) var(--ease), box-shadow var(--dur) var(--ease); }
.comment-form .thumb-row { max-height: 176px; overflow-y: auto; }
.comment-acts { display: flex; flex-wrap: wrap; gap: 6px; margin-top: 9px; }
.comment-acts button { min-height: 38px; padding: 8px 10px; border: 0; border-radius: var(--r-md); font: inherit; font-weight: 600; color: var(--ink); background: var(--panel-3); transition: filter var(--dur) var(--ease); }
.comment-acts .comment-remove, .comment-acts .comment-remove[hidden] + .comment-cancel, .comment-acts .comment-close { margin-left: auto; }
.comment-acts .comment-remove { color: var(--critical); }
.comment-acts button[type=submit] { color: var(--accent-ink); background: var(--accent); }
.comment-acts button:hover:not(:disabled) { filter: brightness(1.08); }
.comment-acts button:disabled { opacity: 0.5; cursor: default; }
/* what the open box is about, over the mock and never past it. A mock may be light or dark
   whatever the board's theme, so the line has a second one inside it, in the accent's own ink:
   one of the two is clear on either */
.comment-marks { position: absolute; z-index: 3; overflow: hidden; pointer-events: none; }
.comment-part { position: absolute; box-sizing: border-box; border: 3px solid var(--accent); border-radius: 6px; box-shadow: inset 0 0 0 2px var(--accent-ink); background: color-mix(in srgb, var(--accent) 8%, transparent); }
.html-stage:not([data-kit]) ~ .comment-marks { --accent: ${LIGHT['--accent']}; --accent-ink: ${LIGHT['--accent-ink']}; }

/* images pasted or dropped on a note, a text answer or a comment, before Send:
   src/render.mjs's imageTray, filled by src/ui.mjs. The row is empty, and takes
   no room, until an image lands. */
.thumb-row { display: flex; flex-wrap: wrap; gap: var(--space-2); }
.thumb-row:not(:empty) { margin-top: var(--space-2); }
.thumb { position: relative; width: 112px; border: 1px solid var(--hairline-2); border-radius: var(--r-sm);
  background: var(--panel); overflow: hidden; }
.thumb-img { display: block; width: 100%; height: 72px; object-fit: cover; background: var(--panel-3);
  border-bottom: 1px solid var(--hairline); }
.thumb-cap { font-size: 10px; color: var(--muted); padding: 4px 6px; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
.thumb-row .thumb-remove { position: absolute; top: 4px; right: 4px; width: 18px; height: 18px; display: inline-flex;
  align-items: center; justify-content: center; border-radius: 50%; border: none; padding: 0;
  background: var(--ink); color: var(--panel); opacity: 0.7; font-size: 11px; line-height: 1; cursor: pointer; }
.thumb-row .thumb-remove:hover:not(:disabled) { opacity: 1; filter: none; }
.comment-item .thumb-row .thumb { width: 72px; }
.comment-item .thumb-row .thumb-img { height: 48px; border-bottom: none; }
.paste-hint { margin: 6px 0 0; font-size: 11.5px; color: var(--muted); }
body.readonly .paste-hint { display: none; }
.image-refusal { margin: var(--space-2) 0 0; background: var(--critical-soft); border: 1px solid var(--critical-border);
  color: var(--critical); border-radius: var(--r-md); padding: 10px 12px; font-size: 12.5px; line-height: 1.5; }

/* mermaid: client-rendered SVG from the daemon's own vendored copy; pre.mermaid holds raw source until then */
.mermaid-block pre.mermaid { background: none; border: none; overflow-x: auto; margin: 0; }
.mermaid-block pre.mermaid svg { max-width: 100%; height: auto; }
.mermaid-block .missing { color: var(--warning); font-size: 12.5px; }

/* code: a file plus a line range or section, no syntax highlighting. A reference
 * can run to hundreds of lines and previously had
 * no height cap at all, pushing everything below it off-screen -- capped at
 * ~480px (roughly 24 lines at this font-size/line-height) with overflow: auto
 * and resize: vertical. NOT the idiom '.html-stage' once used, despite the
 * family resemblance and despite what the spec that ordered this said: that one
 * was FLOORED (min-height: 320px) and resizable, which is a different thing
 * from capped and resizable, and the difference is the whole reason the next
 * paragraph exists (a stage now fits its content and has no drag grip at all,
 * ADR.md entry 119). A min-height leaves the resize handle free to move the box
 * in both directions; a max-height does not.
 * A short block's natural height never reaches the cap, so it renders untouched
 * (max-height only ever caps, never pads a shorter box out to it) -- but a
 * genuinely long one needs one more thing THIS rule alone cannot give it:
 * max-height clamps the box even against the explicit height its own resize
 * handle sets while dragging, so a capped block would otherwise be undraggable.
 * src/ui.mjs's unlockCodeCapForDrag converts the cap to a plain height, once,
 * the moment a block is confirmed to actually be capped -- see its own comment. */
.code-block pre { padding: 12px 14px; overflow: auto; margin: 0; max-height: 480px; resize: vertical; }
/* --code-base, not --code-ink: this is specifically a highlighted code block's
 * default/uncoloured-token text colour (see DARK's own palette comment for why
 * it is a distinct token from the one .md-content's inline code still uses). */
.code-block pre code { background: none; padding: 0; font-size: 12.5px; line-height: 1.55; color: var(--code-base); }

/* ADR.md entry 63: one row per source line, each carrying its
 * own real line number in a fixed left gutter column that is never a text node --
 * a 'data-line' attribute plus a "content: attr(...)" ::before, never a <span> of
 * literal digits. Generated content is not selectable and is never included in a
 * copy, so selecting/copying a code block yields exactly 'block.text' back: no
 * line numbers, and (renderCodeBlock wraps each row in its own .code-row,
 * splitting on the real newlines already in the text rather than inserting any)
 * no injected newlines either. 'user-select: none' is redundant with that --
 * generated content was never selectable to begin with -- kept anyway as the
 * belt to the CSS's own braces.
 *
 * A row is an INLINE box, and that is load-bearing rather than incidental.
 * src/render.mjs joins the rows on the newline bytes already in the text -- that
 * is the whole mechanism behind "no injected newlines" above -- and under this
 * 'white-space: pre' every one of those newlines is a real line break in its own
 * right. Making the row 'display: block' as well means each row breaks the line AND
 * the newline between two rows forms an anonymous block that breaks it again:
 * measured in Chrome against examples/sample-board.html at a 19.38px row box
 * against a 41.77px row-top-to-row-top delta (five rows occupying 186px instead of
 * 97px), and a live selection read back over a five-line block returning 8 newlines
 * against the 4 in its text. Every gutter-numbered block rendered AND copied
 * double-spaced, next to a single-spaced markdown fence for contrast -- and AC 8 is
 * a promise about what the BROWSER copies, which is why a suite asserting
 * textContent (a different string, correct throughout) never saw it.
 *
 * The two ways out are not symmetric: dropping those separators would keep the
 * block-level row but break textContent fidelity, i.e. trade a real bug for the
 * same bug somewhere less visible. So the separators stay and the row goes inline,
 * which leaves exactly one line-break mechanism in the block. The gutter column is
 * then reserved by the ::before being an in-flow inline-block of fixed width rather
 * than an absolutely positioned box over a padding-left -- absolute positioning
 * needs the row to be a containing block, which is what forced 'position: relative'
 * (and with it the block-level display) in the first place.
 *
 * One consequence worth naming rather than discovering: the .diff-add/.diff-del
 * fill below now paints the row's inline box -- its text -- instead of the full
 * width of the <pre>'s content box. On a line wider than the block that is the more
 * honest of the two, since a block-level row is clipped at the client width and its
 * tint stopped dead at the fold with the scrolled-right remainder unfilled
 * (measured on a long added line: 3076px of scrollable width against a filled row
 * box of 992px). */
.code-row::before { content: attr(data-line); display: inline-block; width: 2.75em;
  margin-right: 0.75em; text-align: right; color: var(--muted); user-select: none; }

/* The six-hue syntax palette (ADR.md entry 63): a class per coloured token type,
 * never an inline colour, so a theme change re-colours an already-rendered block
 * with no re-post (AC 6) -- src/render.mjs's TOKEN_CLASS table is what decides
 * which of Prism's own token types earns which class. */
.tok-keyword { color: var(--code-keyword); }
.tok-string { color: var(--code-string); }
.tok-function { color: var(--code-function); }
.tok-number { color: var(--code-number); }
.tok-comment { color: var(--code-comment); font-style: italic; }

/* ADR.md entry 64: inside a diff block the six-hue
 * palette above never applies at all -- src/render.mjs's TOKEN_CLASS has no diff
 * token mapped to a tok-* name, so a diff row carries none of the rules above by
 * construction, not by overriding them here. Syntax colour instead "drops to
 * --code-ink": .code-diff (src/render.mjs's codeBody, present on <code> only for a
 * lang: 'diff' block) overrides .code-block pre code's own --code-base default by
 * specificity alone, one more class on the same selector. */
.code-block pre code.code-diff { color: var(--code-ink); }
/* A diff's own structural lines -- '---'/'+++' file headers, '@@ ... @@' hunk
 * headers -- read like a comment (present, but not a line either file contains):
 * --muted italic, per ADR 64, rather than --code-comment (the six-hue comment
 * token this block's own colour system is suppressed). Reached through
 * TOKEN_CLASS's 'coord' entry, so this applies equally to a kind: 'code' diff
 * block and a markdown 'diff' fence -- both tokenize through the same
 * highlightRows/TOKEN_CLASS path (src/render.mjs). */
.diff-meta { color: var(--muted); font-style: italic; }
/* The conventional add/remove tint, alpha 0.12 against the code block's own
 * --panel-2 (src/styles.mjs's --diff-add-fill/--diff-del-fill comments have the
 * full account of why these are their own pre-composited tokens rather than a
 * CSS-level rgba(var(--good), 0.12)). Row-level, from src/render.mjs's
 * diffCodeBody -- an added/removed row's OWN .code-row carries the fill class,
 * never a wrapper around its tok-* spans, and (per the rule above) a diff row
 * never has any tok-* spans to wrap regardless. */
.code-row.diff-add { background: var(--diff-add-fill); }
.code-row.diff-del { background: var(--diff-del-fill); }
/* A markdown diff FENCE (src/render.mjs's highlightFenceHtml, gutter: false)
 * gets the same .diff-add/.diff-del fill above but never a gutter -- it has no
 * source.lines and never did (ADR.md entry 65), so it has no real line number to
 * reserve a column for. .diff-flat suppresses the ::before number cell so a fenced
 * diff's rows sit flush left, the same as every other fenced language, instead of
 * indented for a column nothing would ever fill in. 'content: none' (not '') is
 * what does it: it stops the pseudo-element being generated at all, so its
 * inline-block width goes with it -- there is no separate padding to strip now that
 * the gutter is in flow rather than absolutely positioned over one. */
.code-row.diff-flat::before { content: none; }

/* html stage: sandboxed iframe so a hand-mocked preview never leaks into the page.
   'height: 320px' is the placeholder every stage holds until its first height
   report, and NOT an arbitrary number. Measured in real Chrome
   (src/render.mjs's stageAgentScript, "WHEN this runs" comment above
   reportHeight): a stage's first accurate report waits for its own first
   layout pass, and a board opened in a background tab gets none until the
   tab is shown, so this box is what the reader sees until then -- a lower one
   would leave a mock worse off than the fixed box stages had before they
   fitted their content. From the first report on, src/ui.mjs's
   applyStageHeight owns the height (an inline style): it fits the content
   from 120px up, and past 600px folds it, with the bar below. No drag grip
   (ADR.md entry 119): a stage the reader can drag is a stage whose height is
   no longer its content's. The 1px border counts inside the height
   ('* { box-sizing: border-box; }'), which is why src/ui.mjs adds it
   (STAGE_FRAME_EDGE) to every height it applies.

   'color-scheme: light' is the frame saying what its document stands on, and
   it holds in a dark board too. '--stage-bg' is a light neutral in both
   palettes, so a mock that sets no colour has to draw the light scheme's
   defaults on it: black text, the dark link blue, light form controls and
   scrollbars. A frame left to inherit the dark page's scheme cannot give it
   that. Measured in real Chrome: with its document told to be dark as well,
   the default ink is white on the artboard (1.71:1); with its document left
   light, the two schemes differ and the browser paints the frame an opaque
   white canvas in place of the artboard. Only a frame and a document that
   agree keep the canvas transparent. A mock that paints its own dark palette
   declares 'color-scheme: dark' on its own root (src/render.mjs's applyTheme);
   a 'prefers-color-scheme' query inside a stage follows this declaration, so
   it reads light whatever the board's theme. */
.html-stage { display: block; width: 100%; height: 320px; color-scheme: light;
  border: 1px solid var(--hairline); border-radius: var(--r-md); background: var(--stage-bg); }
/* The Show full height bar (ADR.md entry 119; src/render.mjs's stageFoldBar):
   a centred pill under a folded stage's frame, hidden while the stage fits.
   '.stage-folded'/'.stage-opened' sit on the stage's own '.html-block' and are
   written by src/ui.mjs's setStageFoldState. Its own pill rule rather than a
   share of '.fold-toggle''s: that class is what the prose fold's click handler
   keys on. The arrow is drawn here so the label src/ui.mjs swaps stays plain
   words. */
.stage-fold { display: none; justify-content: center; margin-top: 6px; }
.stage-folded .stage-fold, .stage-opened .stage-fold { display: flex; }
.stage-fold-toggle { display: inline-flex; align-items: center; gap: 6px; background: var(--panel-2);
  border: 1px solid var(--hairline); color: var(--ink-2); font: inherit; font-size: 12px; font-weight: 550;
  border-radius: var(--r-pill); padding: 3px 12px; cursor: pointer;
  transition: border-color var(--dur) var(--ease), color var(--dur) var(--ease), background var(--dur) var(--ease); }
.stage-fold-toggle:hover { border-color: var(--accent); color: var(--accent); background: var(--accent-soft); }
.stage-fold-toggle::after { content: "\\25BE"; font-size: 10px; }
.stage-fold-toggle[aria-expanded="true"]::after { content: "\\25B4"; }

/* element-level anchoring: pin-layer overlays the html-stage iframe or
 * the rendered mermaid SVG exactly, and src/ui.mjs positions numbered .anchor-pin
 * buttons inside it (src/pins.mjs) once the element they point at is resolvable in
 * the live DOM. A stage reports positions in frame viewport coordinates (PROTOCOL.md
 * 'positions'), so one of an element scrolled out of the frame is hidden until the
 * element is back, and none is ever drawn past the frame: the clip holds what a
 * stage may still say while its layer has no size. */
.stage-wrap { position: relative; }
.mermaid-block > .stage-wrap { padding-top: 36px; }
/* the lens draws the diagram again over itself: one of the two is there to be read */
.fs-on .stage-wrap:has(> .lens-stage) > :is(pre.mermaid, .pin-layer) { visibility: hidden; }
/* over the line round what the open box is about (.comment-marks) */
.pin-layer { position: absolute; z-index: 4; inset: 0; pointer-events: none; overflow: hidden; }
.anchor-pin { position: absolute; transform: translate(-50%, -50%); pointer-events: auto;
  min-width: 20px; height: 20px; padding: 0 5px; border-radius: var(--r-pill); background: var(--accent);
  color: var(--accent-ink); font-size: 11px; font-weight: 700; line-height: 20px; text-align: center;
  font-family: inherit; font-variant-numeric: tabular-nums; border: 0; box-shadow: 0 0 0 2px var(--panel), var(--shadow-1); cursor: pointer; }
.anchor-pin:hover { filter: brightness(1.08); }
.anchor-pin:focus-visible { outline: 2px solid var(--accent); outline-offset: 3px; }
.anchor-pin.pin-lost { background: var(--critical); }
/* a comment queued but not yet sent: the pin appears the moment it is queued (the
   batching is the win), drawn hollow so it never reads as an already-sent one --
   src/ui.mjs mints its number provisionally, continuing the server's sequence */
.anchor-pin.pin-pending { background: var(--panel); color: var(--accent);
  border: 1px dashed var(--accent); line-height: 18px; }

/* The Pull-out (ADR.md entry 120): the one way to full size (src/full-size.mjs), in the top-right
   corner of every stage's and diagram's frame -- the positioned '.stage-wrap'
   above, wherever that frame sits (top level, a compare side, a question's
   context, a variant option). Always visible, never revealed on hover: nothing
   on the board hides until hover, and a hover-only control does not exist on
   touch. It comes after the pin layer in the same wrapper, so it paints over a
   pin that lands under the corner.
   Hidden while comment mode is on, so the artifact's own top-right corner stays
   a comment target. One rule on the body class
   setCommentMode (src/ui.mjs) toggles, so turning the mode off brings it
   straight back with nothing to restore. */
.pull-out { position: absolute; top: 8px; right: 8px; width: 28px; height: 28px; padding: 0;
  display: inline-flex; align-items: center; justify-content: center;
  border: 1px solid var(--hairline-2); border-radius: var(--r-sm); background: var(--panel);
  color: var(--ink); box-shadow: var(--shadow-1); cursor: pointer;
  transition: border-color var(--dur) var(--ease), color var(--dur) var(--ease); }
.pull-out:hover { border-color: var(--accent); color: var(--accent); }
.pull-out:focus-visible { outline: none; border-color: var(--accent); box-shadow: var(--ring); }
/* A stage that scrolls inside its own frame draws that scrollbar down the
   frame's right edge, just inside the border, which is where the Pull-out
   sits: beside a classic scrollbar the control covered half the track and the
   top of the thumb. So where the frame scrolls, the control moves in by the
   scrollbar's own width, '--stage-scrollbar-w', which src/ui.mjs's
   measureStageScrollbar measures: 0 beside an overlay scrollbar, which takes
   no width, and 0 again (the fallback here) in a browser that cannot measure
   one. Everywhere else it stays 8px from the corner.
   A frame scrolls inside while its mock is taller than its box, and for
   exactly that long src/ui.mjs marks the stage's own block '.stage-scrolls'
   (markStageScrolls), read from the mock's reported height against the box
   and not from the fold state. So the control moves on a stage folded at the
   cap, on a variant option clipped there (it never folds), and on an opened
   stage too, once its mock has grown past the height it opened to or where it
   stands at the 30,000px limit with more mock under it. It stays in the
   corner on a stage opened to its whole mock, and on a folded one whose mock
   has shrunk into the slack that keeps it folded, with nothing left to
   scroll. */
.stage-scrolls .pull-out { right: calc(8px + var(--stage-scrollbar-w, 0px)); }
body.comment-mode .pull-out { display: none; }
/* What a Pull-out pressed on a held stage says on screen (src/ui.mjs's
   sayOnHeldStage): that the stage is still loading, or did not load, in a note
   to the control's left, in the control's own chrome. It sits over the held
   frame's corner, which has nothing in it yet, in the board's document and
   never in the frame's; it takes no pointer, so it stands between no press and
   the frame, and it goes with the Pull-out in comment mode. The ring turns
   while the stage is read; a failed read swaps it for a still amber dot, the
   words saying which. */
.pull-out-note { position: absolute; top: 8px; right: 44px; max-width: calc(100% - 60px); min-height: 28px;
  display: inline-flex; align-items: center; gap: 8px; padding: 5px 10px;
  border: 1px solid var(--hairline-2); border-radius: var(--r-sm); background: var(--panel);
  color: var(--ink-2); box-shadow: var(--shadow-1); font-size: 12px; font-weight: 550; line-height: 16px;
  pointer-events: none; }
.pull-out-note::before { content: ""; flex: none; width: 10px; height: 10px; border-radius: 50%;
  border: 2px solid var(--hairline-2); border-top-color: var(--accent); animation: cb-spin 0.9s linear infinite; }
.pull-out-note.pull-out-note-failed { border-color: var(--warning-border-strong); }
.pull-out-note.pull-out-note-failed::before { width: 8px; height: 8px; border: 0; background: var(--warning); animation: none; }
.stage-scrolls .pull-out-note { right: calc(44px + var(--stage-scrollbar-w, 0px)); }
body.comment-mode .pull-out-note { display: none; }
@keyframes cb-spin { to { transform: rotate(360deg); } }
/* The page-wide reduced-motion rule names every element, and a ring drawn by
   a pseudo-element is none: it stops here, a still ring. */
@media (prefers-reduced-motion: reduce) {
  .pull-out-note::before { animation: none; }
}

/* Both stage kinds are clickable at element level, and both read as pictures with no
   built-in cue of their own -- the Comment button over them, or the header's switch, is
   what says so. A mermaid node highlights under the cursor (the
   html stage's equivalent is injected into the iframe's own document by src/ui.mjs,
   since this stylesheet deliberately does not reach inside it). Neither applies in a
   standalone file: archive, where nothing is clickable. One gesture,
   toggle-gated everywhere -- a diagram node is no longer a standing exception either,
   so both rules below also require body.comment-mode, the same class setCommentMode
   (src/ui.mjs) toggles for every other anchoring rule. */
${mermaidNodeRule('body.comment-mode:not(.readonly) .mermaid-block svg g')} { cursor: pointer; }
${mermaidNodeRule('body.comment-mode:not(.readonly) .mermaid-block svg g', ':hover')},
${mermaidNodeRule('.mermaid-block svg g', ':focus-visible')} { outline: 2px solid var(--accent); outline-offset: 3px; }
/* a node that already carries a SENT
   comment is no longer a comment target at all while comment mode is on --
   de-affordanced (not-allowed cursor, no hover outline) rather than marked
   permanently, riding this same body.comment-mode class rather than a
   standing state.
   .cb-anchor-sent is stamped onto the live SVG node by src/ui.mjs's
   wireMermaidBlock, from board.comments -- placed after the two rules above
   so its equal-specificity override wins by source order. */
body.comment-mode:not(.readonly) .mermaid-block svg g.cb-anchor-sent { cursor: not-allowed; }
body.comment-mode:not(.readonly) .mermaid-block svg g.cb-anchor-sent:hover { outline: none; }
/* in an option drawn as a diagram a click picks the option, on a node too */
${mermaidNodeRule('body.comment-mode:not(.readonly) .choice-variant .mermaid-block svg g', ':hover')} { outline: none; }

/* --- the diagram lens: a diagram's zoom and pan at full size ----------
   The lens clones an already-rendered SVG, so it inherits whatever the ACTIVE
   palette produced and adds no colour of its own -- but that also means a clone
   taken before a theme switch is stale, which is what src/ui.mjs's lensRetheme
   exists to fix. */
.lens-pct { color: var(--ink-2); min-width: 46px; text-align: right; font-variant-numeric: tabular-nums; }
.lens-btn { background: var(--panel-2); border: 1px solid var(--hairline); color: var(--ink-2);
  border-radius: var(--r-sm); padding: 4px 11px; font: inherit; font-size: 11px; font-weight: 600;
  transition: border-color var(--dur) var(--ease), color var(--dur) var(--ease); }
.lens-btn:hover { border-color: var(--accent); color: var(--accent); }
.lens-stage { overflow: hidden; cursor: grab;
  touch-action: none; user-select: none; }
.lens-stage.lens-dragging { cursor: grabbing; }
/* transform-origin at the top-left is what makes src/lens.mjs's view math mean
   what it says: a canvas-local point p renders at x + s * p, with no half-size
   correction anywhere. The pins live INSIDE this transform (src/ui.mjs's
   renderLensPins) and are counter-scaled per pin, so panning and zooming move
   them for free while each stays 20px on screen. */
.lens-canvas { position: absolute; top: 0; left: 0; transform-origin: 0 0; }
.lens-canvas svg { display: block; max-width: none; }
${mermaidNodeRule('body.comment-mode:not(.readonly) .lens-canvas svg g')} { cursor: pointer; }
${mermaidNodeRule('body.comment-mode:not(.readonly) .lens-canvas svg g', ':hover')} { outline: 2px solid var(--accent); outline-offset: 3px; }
/* the clone carries whatever .cb-anchor-sent stamps wireMermaidBlock put on the
   live diagram, so a node with a sent comment is de-affordanced in the lens for
   exactly the same reason and by exactly the same mechanism as it is inline */
body.comment-mode:not(.readonly) .lens-canvas svg g.cb-anchor-sent { cursor: not-allowed; }
body.comment-mode:not(.readonly) .lens-canvas svg g.cb-anchor-sent:hover { outline: none; }

/* the generic comment-mode hover outline ("before
   committing the reviewer can see exactly which element will be anchored"). Set
   from JS (src/ui.mjs) on the innermost element under the cursor, never via a
   :hover rule -- that would outline every ancestor in the chain at once. The
   iframe's own copy of this same outline (src/render.mjs's stageAgentScript) is a hardcoded hex
   injected into the sandboxed document's own <style>, since this stylesheet
   deliberately does not reach in there -- see QUIRKS.md "two stylesheets, one
   palette". */
.cb-anchor-hover { outline: 2px solid var(--accent); outline-offset: 2px; cursor: pointer; }
/* applied INSTEAD OF .cb-anchor-hover
   the moment an element already carries a sent comment -- no outline, and a
   cursor that says clicking here does nothing.

   Gated on body.comment-mode, and that gate is the whole rule rather than a
   tidy-up. The class reaches this selector two ways with opposite lifetimes:
   src/ui.mjs's mouseover listener adds it transiently, and only ever while
   comment mode is on (the listener returns immediately otherwise), so the gate
   costs that path nothing; but wireMermaidBlock
   STAMPS it permanently, at wire time, on a diagram node. Unscoped, those permanent stamps put a not-allowed cursor on
   the READING view of a settled board -- the state most pins are in -- which
   is exactly what the spec's Decision rules out: "de-affordanced in comment
   mode only ... the reading view stays unmarked". The two mermaid-specific
   rules above already carried this gate; this generic one did not. */
body.comment-mode .cb-anchor-sent { cursor: not-allowed; }
body.comment-mode .stage-wrap { cursor: crosshair; }
body.comment-mode .choice-variant .stage-wrap { cursor: pointer; }

/* One box round a picture (src/render.mjs, "one box round a picture"): a framed page's is
   its own frame, so the card, side, option or panel round it draws none. Outranks the
   hover lift and a sent round's wash, which would each draw one again. */
.round .block.html-block, .round .block.strip-block, .round .block[data-unboxed],
.round .compare-side[data-unboxed], .round .variant-card[data-unboxed], .round .question-context[data-unboxed] {
  background: none; border: none; border-radius: 0; padding: 0; box-shadow: none; }
.variant-card .compare-side { background: none; border: none; padding: 0; }
/* With no card to part it from its neighbours, the block's own space does. */
body:not(.page-board) .round:not(.round-named) > .html-block:not(.fs-on), body:not(.page-board) .round:not(.round-named) > .strip-block,
body:not(.page-board) .round:not(.round-named) > .block[data-unboxed] { margin-block: var(--space-4); }
/* An option drawn as a page wears its pick, and the pointer over it, on the page's own
   frame and beside its name. */
.variant-card[data-unboxed]:hover .html-stage { border-color: var(--hairline-2); }
.variant-card[data-unboxed].selected .html-stage { border-color: var(--accent); outline: 2px solid var(--accent); outline-offset: -3px; }
.variant-card[data-unboxed].selected .variant-label .opt-label { color: var(--accent); }
.variant-card[data-unboxed].selected .variant-label .opt-label::before { content: "\\2713  "; }

/* compare: the side-by-side stage inherited from /example */
.compare-grid { display: grid; grid-template-columns: repeat(2, minmax(0, 1fr)); gap: var(--space-4); }
.compare-side { background: var(--panel-2); border: 1px solid var(--hairline); border-radius: var(--r-md); padding: var(--space-3) var(--space-4); }
.compare-label { font-size: 10.5px; font-weight: 600; letter-spacing: 0.1em; text-transform: uppercase; color: var(--muted);
  margin-bottom: var(--space-2); }
/* A stage's or a diagram's side opens its own head row with the label, its
   title, Comment button and chip after it, so its picture starts one row down. */
.card-head > .compare-label:first-child { flex: none; margin: 0 auto 0 0; }
.compare-side .block, .strip-shot .block { border: none; background: none; padding: 0; box-shadow: none; }
.compare-side .block:hover, .strip-shot .block:hover { box-shadow: none; }
.strip-count { flex: none; margin-left: auto; font-size: 11.5px; color: var(--muted); font-variant-numeric: tabular-nums; }
.strip-row { position: relative; display: flex; flex-direction: column; gap: var(--space-3); }
.strip-shot { min-width: 0; }
/* a picture in the kit has no frame to hold the Pull-out in a corner: it ends the head row */
.strip-shot .html-stage[data-kit] ~ .pull-out { top: auto; right: 0; bottom: calc(100% + var(--space-2)); }
body:not(.full-size) .strip-shot .html-block:has(> .stage-wrap > .html-stage[data-kit]) > .card-head { min-height: 28px; padding-right: 36px; }
.strip-viewing .strip-shot:not(.strip-shot-current) { display: none; }
.strip-viewing.strip-measuring .strip-shot:not(.strip-shot-current) { display: block; position: absolute; top: 0; left: 0; right: 0; visibility: hidden; }
.strip-viewing .stage-fold { display: none; }
.strip-viewing:focus { outline: none; }
/* The controls stay in the window while any of the strip is: they stick right under the
   header, whose height moves with what it says ('--strip-top', src/ui.mjs), over the screen, and leave with the strip's own end. They wear the page's
   background only while a screen passes behind them (src/ui.mjs's groundStripBars): at rest
   it would cut a flat box out of the light at the top of the page. */
.strip-bar { display: none; }
.strip-viewing .strip-bar { display: flex; align-items: center; gap: var(--space-4);
  position: sticky; top: var(--strip-top, calc(var(--head-clear) - 6px + env(safe-area-inset-top, 0px))); z-index: 5;
  margin-bottom: var(--space-2); padding: var(--space-2) 0; }
/* the shadow is the same ground, up under the header, which fades at its foot */
.strip-over .strip-bar { background: var(--bg); box-shadow: 0 calc(-1 * var(--space-6)) 0 var(--bg); }
.strip-nav { flex: none; display: flex; align-items: center; gap: var(--space-2); }
.strip-step { width: 36px; height: 36px; padding: 0; display: inline-flex; align-items: center; justify-content: center;
  border: 1px solid var(--hairline); border-radius: var(--r-sm); background: var(--panel); color: var(--ink);
  font: inherit; font-size: 18px; font-weight: 600; line-height: 1; cursor: pointer;
  transition: border-color var(--dur) var(--ease), color var(--dur) var(--ease); }
.strip-step:hover { border-color: var(--accent); color: var(--accent); }
.strip-at { min-width: 4.5em; text-align: center; font-size: 12.5px; color: var(--muted); font-variant-numeric: tabular-nums; }
.strip-jumps { flex: 1 1 auto; min-width: 0; display: flex; gap: var(--space-2); padding: 4px;
  overflow-x: auto; overscroll-behavior-x: contain; }
.strip-jump { flex: none; display: flex; flex-direction: column; gap: 3px; min-width: 44px; padding: 4px;
  border: 2px solid var(--hairline); border-radius: var(--r-md); background: var(--panel-2); color: var(--muted);
  font: inherit; font-size: 11.5px; line-height: 1.3; text-align: left; cursor: pointer;
  transition: border-color var(--dur) var(--ease), color var(--dur) var(--ease); }
.strip-jump:not(.strip-jump-chip) { width: 92px; }
.strip-jump-chip { justify-content: center; align-items: center; min-height: 40px; padding: 0 10px; font-size: 13px; }
.strip-jump:hover { border-color: var(--hairline-2); color: var(--ink); }
.strip-jump[aria-current="true"] { border-color: var(--accent); color: var(--ink); }
.strip-step:focus-visible, .strip-jump:focus-visible { outline: 2px solid var(--accent); outline-offset: 2px; }
.strip-jump-thumb { display: block; width: 100%; height: 40px; object-fit: cover; object-position: top;
  border-radius: var(--r-sm); background: var(--panel-3); }
.strip-jump-marks { display: flex; align-items: center; gap: 4px; }
.strip-jump-n { font-weight: 600; font-variant-numeric: tabular-nums; }
.strip-jump-seen { color: var(--good); }
.strip-jump-notes { min-width: 16px; padding: 0 4px; border-radius: var(--r-pill); background: var(--accent); color: var(--accent-ink);
  font-size: 10.5px; font-weight: 600; line-height: 16px; text-align: center; }
.strip-shot-title { flex: 1 1 auto; min-width: 0; margin-right: auto; font-size: 12.5px; font-weight: 600; color: var(--ink);
  overflow-wrap: anywhere; }
.strip-note { margin-top: var(--space-2); }
.strip-before { margin-top: var(--space-2); }
/* a kit's picture with no head row still ends in its Pull-out, over it */
body:not(.full-size) .strip-before .html-block:not(:has(> .card-head)):has(> .stage-wrap > .html-stage[data-kit]) { padding-top: 36px; }
.strip-before > summary { display: inline-flex; align-items: center; gap: 6px; cursor: pointer; list-style: none;
  font-size: 12px; font-weight: 600; color: var(--ink-2); }
.strip-before > summary::-webkit-details-marker { display: none; }
.strip-before > summary::before { content: "\\25B8"; color: var(--muted); }
.strip-before[open] > summary::before { content: "\\25BE"; }
.strip-before > summary:hover { color: var(--accent); }
.strip-before > summary:focus-visible, .strip-note > summary:focus-visible { outline: 2px solid var(--accent); outline-offset: 2px; }
.strip-before[open] > .block { margin-top: var(--space-2); }
/* What is laid out only to be measured, a hidden screen or a closed Before opened,
   keeps its own width and adds no height to the page or its scroll extent. */
.strip-viewing.strip-measuring .strip-shot:not(.strip-shot-current) { height: 0; overflow: hidden; }
.strip-before-measuring { position: relative; }
.strip-before.strip-before-measuring > summary::before { content: "\\25B8"; }
.strip-before.strip-before-measuring > .block { position: absolute; left: 0; right: 0; height: 0; margin: 0; padding: 0; border: none;
  overflow: hidden; visibility: hidden; }

/* the action bar is the one thing that must never scroll away */
.send-bar { position: sticky; bottom: 0; z-index: 20; margin-top: var(--space-6); padding: var(--space-4) 0;
  display: flex; align-items: center; justify-content: flex-end; gap: var(--space-3); }
/* its ground, as wide as the window's page (the header's rule has why) and solid under
   what the bar holds: the fade that says the round runs on underneath stands in its top
   padding. At the round's own end (.round-end on screen, src/ui.mjs's setupSendBarDock)
   nothing does, and it goes. */
.send-bar::before { top: 0; bottom: 0; background: linear-gradient(to top, var(--bg) calc(100% - 12px), var(--bg-fade-0)); }
.send-bar.docked::before { background: var(--bg); }
/* the questions-left pill: a live, additive count of the open round's still-unanswered
   questions, and a press goes to the first of them. It stands in the bar, never over the
   round. Hidden by default -- no .visible class -- rather than the 'hidden' attribute
   (QUIRKS.md "el.hidden does nothing when a class in our own stylesheet sets display").
   Grey, not the send guard's warning amber -- amber stays "you got into a state", this is
   the ordinary unanswered-mid-round case. */
.questions-left-pill { display: none; min-height: 40px; padding: 0 6px; border: 0; background: none; color: var(--ink-2);
  font: inherit; font-size: 12.5px; font-weight: 600; cursor: pointer; white-space: nowrap; }
.questions-left-pill.visible { display: inline-flex; align-items: center; }
.questions-left-pill:hover:not(:disabled) { color: var(--ink); }
/* AC 11 (second half): the ordinary board's own half of the waiting signal --
   the page-board pill's '.round-meta' above is the other half of the same
   rule. A muted, always-visible figure beside the send bar's own status text,
   never a second colour: the open round's countdown is informational, not a
   state the reviewer needs to act on. Hidden by default, the same
   single-decider idiom '.questions-left-pill'/'.back-to-top' already use --
   src/ui.mjs turns it on only while the open round is genuinely awaited. */
.round-countdown { display: none; color: var(--muted); font-size: 12.5px; align-self: center; white-space: nowrap; }
.round-countdown.visible { display: inline; }

/* A round that has been sent hides the send bar, and an archive hides it on every round, so
   nothing holds the page's floor there: the last block gets air instead. A page board's frame
   is the window's height and takes none. */
body.sent-page:not(.page-board) .board-shell,
body.readonly:not(.page-board) .board-shell { padding-bottom: var(--space-6); }
body.sent-page:not(.page-board):not(.asks-page) .board-shell,
body.readonly:not(.page-board):not(.asks-page) .board-shell { padding-bottom: calc(var(--space-6) + var(--screen-end)); }
.btn-send { background: var(--accent); color: var(--accent-ink); border: 1px solid transparent; border-radius: var(--r-md);
  padding: 11px 24px; font: inherit; font-size: 13.5px; font-weight: 650; box-shadow: var(--shadow-2);
  transition: filter var(--dur) var(--ease), transform var(--dur) var(--ease); }
.btn-send:hover:not(:disabled) { filter: brightness(1.08); }
.btn-send:active:not(:disabled) { transform: translateY(1px); }
/* the send guard's armed state: a Send or Discuss wears this only while
   armSendGuard has it armed, never for the plain Cmd+Enter arrival at the end of
   a fully traversed round, which keeps the ordinary accent color and its own label
   (test/check-enter.mjs criterion 3 pins that one unchanged). */
.btn-send.warn, .btn-discuss.warn, .btn-discuss.warn:hover:not(:disabled) { background: var(--warning-soft); color: var(--warning-ink); border-color: var(--warning-border-strong); box-shadow: none; }
.btn-send.warn:hover:not(:disabled) { filter: none; }
/* the second way out: returns the
   call now with whatever is filled in. Secondary weight -- Send stays the primary
   action -- but it sits in the same bar, so body.readonly hides both together. */
.btn-discuss { background: var(--panel-2); color: var(--ink-2); border: 1px solid var(--hairline);
  border-radius: var(--r-md); padding: 11px 20px; font: inherit; font-size: 13.5px; font-weight: 600;
  transition: border-color var(--dur) var(--ease), color var(--dur) var(--ease), background var(--dur) var(--ease); }
.btn-discuss:hover:not(:disabled) { border-color: var(--hairline-2); background: var(--panel-3); color: var(--ink); }
.btn-send:disabled:not(.says), .btn-discuss:disabled:not(.says) { opacity: 0.5; }
.btn-send:disabled, .btn-discuss:disabled { box-shadow: none; }
.send-status { color: var(--muted); font-size: 12.5px; align-self: center; margin-right: auto; }

/* the home views (src/indexpage.mjs): Flow and Boards, each under the one top
   bar renderTopBar draws, which is the board page's own '.board-head' in the board
   page's own '.board-shell' -- the window's width up to 2560px, the same edges, the
   same mark and title. Nothing caps a view's column narrower than the bar: the
   boards list used to stop at 900px while a board ran to 2560px. */
.home-view { padding-bottom: 96px; }
/* A long boards list scrolls where an empty Flow does not, and a scrollbar
   would then narrow the one view and shift the bar between tabs. Both views keep
   their scrollbar, scrolling or not. Not 'scrollbar-gutter: stable': on a Mac set to
   overlay scrollbars it reserves nothing, while the restyled bar near the top of this
   file still takes its 11px once the page scrolls. It also keeps the document's
   width fixed from the first layout, so the bar's wash measures it once. */
:root:has(> body.home-page) { overflow-y: scroll; }
/* The switch between Flow and Boards, after the mark. Weight, padding and border are the same
   whether a side is on or off -- on only fills it -- so switching moves nothing in the bar.
   Links, not buttons: each view is its own route. The h1 names the page to a screen reader
   and draws nowhere. */
body.home-page .board-head h1 { position: absolute; width: 1px; height: 1px; overflow: hidden; white-space: nowrap; clip-path: inset(50%); }
/* The timer, Comment and theme controls drop to a line of their own where the window cannot
   hold them beside the counts. */
body.home-page .board-head { flex-wrap: wrap; row-gap: var(--space-2); }
body.home-page .board-head-title { flex: none; gap: var(--space-4); }
body.home-page .board-head-actions { margin-left: auto; }
body.home-page .board-head-ident { display: contents; }
.view-tabs { display: flex; gap: 4px; flex: none; padding: 4px; border-radius: var(--r-lg); background: var(--panel-2); }
.view-tab { display: inline-flex; align-items: center; min-height: 34px; box-sizing: border-box; padding: 0 16px;
  border-radius: var(--r-md); color: var(--ink-2); text-decoration: none;
  font-size: 14.5px; font-weight: 600; white-space: nowrap;
  transition: color var(--dur) var(--ease), background var(--dur) var(--ease); }
.view-tab:hover { color: var(--ink); }
.view-tab.on { background: var(--ink); color: var(--bg); }
.view-tab:focus-visible { outline: none; box-shadow: var(--ring); }
/* What is on the person, in the amber every waiting surface carries, and what agents work on
   (src/topbar.mjs barStats). */
.bar-stats { display: flex; align-items: center; gap: var(--space-4); }
.bar-stat { display: inline-flex; align-items: baseline; gap: 6px; font-size: 14.5px; color: var(--ink-2); white-space: nowrap;
  font-variant-numeric: tabular-nums; }
.bar-stat b { font-size: 20px; font-weight: 700; line-height: 1.3; letter-spacing: -0.02em; color: var(--ink); }
.bar-stat.is-on-you { padding: 2px 14px 3px; border-radius: var(--r-pill); font-weight: 600; color: var(--warning-ink); background: var(--warning-soft); }
.bar-stat.is-on-you b { color: inherit; }
/* Flow's lines under the bar: merges paused, sessions unseen (barNotices). */
.bar-notices { display: grid; gap: var(--space-2); }
.bar-notices:not(:empty) { margin-bottom: var(--space-4); }
.bar-notice { margin: 0; padding: 10px 16px; border-radius: var(--r-md); background: var(--panel-2); font-size: 13.5px; line-height: 1.45; color: var(--ink-2); }
.bar-notice b { color: var(--ink); }
/* Comment where nothing on the view is waiting on one (ADR 46, 98): kept in its
   place, so the bar holds still across the tabs, and visibly off. */
body.home-page .mode-toggle:disabled { opacity: 0.5; cursor: default; }

/* the pomodoro widget: src/pomodoro-widget.mjs
   is the markup, src/indexpage.mjs's indexScript is the behaviour -- see that
   module's own header comment for the split, the same one theme.mjs draws
   between themeToggle() and themeBootScript. */
.pomodoro-widget { display: flex; align-items: center; gap: var(--space-2); position: relative; }
/* the tomato stands in for the word "Pomodoro" -- same muted weight the status
   text beside it carries, so the pair reads as one label, not an icon plus a
   sentence */
.pomodoro-icon { color: var(--muted); flex: none; }
/* Invisible to the flex box -- src/pomodoro-widget.mjs
   wraps TOMATO_ICON/REST_ICON in this span so indexScript's renderPomodoro has a
   stable element to swap the glyph's MARKUP into (never the 'hidden' property,
   which .pomodoro-icon's own author 'display' rule already defeats -- see that
   rule's own history). 'display: contents' drops the wrapper out of the box tree
   entirely, so the glyph inside it still lays out as a direct child of
   .pomodoro-widget, gap and alignment unchanged from having no wrapper at all. */
.pomodoro-icon-slot { display: contents; }
/* Work only: a running, unpaused work interval turns the tomato
   up to the product's own amber, off the same --warning token the tab mark and
   the "waiting on you" surfaces already spend. Idle and paused stay at
   .pomodoro-icon's plain muted weight -- no class here at all -- because a
   break dropping to muted only reads as "turned down" if the running state was
   turned up, and idle was never turned up to begin with (spec decision).
   Two classes, not a lone modifier, so this can never outrank .pomodoro-icon
   itself on specificity regardless of declaration order. */
.pomodoro-icon.pomodoro-icon-amber { color: var(--warning); }
/* user-select: none on the status text alone -- the rest of the widget is
   buttons, which never need it, and the settings panel's inputs and labels sit
   outside this element entirely and stay selectable. Denies a double-click or a
   drag across a string that repaints every second from ever landing a selection
   on it. */
.pomodoro-status { font-size: 11.5px; color: var(--ink-2); font-variant-numeric: tabular-nums; white-space: nowrap;
  user-select: none; }
/* Break/long break only: the status text drops to the SAME muted
   weight the rest glyph sits at, so the pair reads as one quiet state rather
   than a glyph that went quiet beside text that didn't. Two classes, same
   specificity reasoning as .pomodoro-icon-amber above. */
.pomodoro-status.pomodoro-status-rest { color: var(--muted); }

/* The start/pause/resume control: a real switch, knob left for off, knob right
   for on -- NOT the .mode-toggle pill it used to borrow. Two reasons it could
   not stay that pill: it carried no state a reader could see except the word on
   it, and it tried to hide itself with the 'hidden' property against
   .mode-toggle's own 'display: inline-flex', which is an author rule and so
   beats the UA sheet's '[hidden] { display: none }' outright -- it never hid,
   and showed as an empty pill with nothing to act on. This control is never
   hidden; when idle it starts a pomodoro.

   40x22 is deliberately under the 44px touch minimum, matching every other
   control in this header (.mode-toggle is ~28px tall): this page is a local
   desktop dashboard driven by a mouse, and sizing one control for touch while
   its neighbours stay small would look broken without helping anyone. If the
   header ever gets a real narrow-viewport treatment, that is where the 44px
   target belongs, applied to the whole row at once. */
.pomodoro-switch { display: inline-flex; align-items: center; justify-content: flex-start;
  width: 40px; height: 22px; flex: none; padding: 2px; box-sizing: border-box;
  background: var(--panel-2); border: 1px solid var(--hairline); border-radius: var(--r-pill);
  cursor: pointer;
  transition: background var(--dur) var(--ease), border-color var(--dur) var(--ease); }
.pomodoro-switch:hover { border-color: var(--hairline-2); }
.pomodoro-switch-knob { width: 16px; height: 16px; border-radius: 50%; background: var(--muted);
  /* transform, never 'margin-left'/'left' -- the animation rules
     name animating layout properties as the anti-pattern; a transform stays off
     the layout path entirely. */
  transform: translateX(0);
  transition: transform var(--dur) var(--ease), background var(--dur) var(--ease); }
.pomodoro-switch[aria-checked="true"] { background: var(--accent-soft); border-color: var(--accent); }
/* 18px = the track's inner width (40 - 2*2 padding - 2*1 border = 34) minus the
   16px knob. Knob flush left when off, flush right when on. */
.pomodoro-switch[aria-checked="true"] .pomodoro-switch-knob { background: var(--accent); transform: translateX(18px); }
@media (prefers-reduced-motion: reduce) {
  .pomodoro-switch-knob { transition: none; }
}

/* Restart/Forward: one
   segmented pill between the status text and the switch, round two's picked
   variant -- panel background, hairline
   border, height matched to the 22px switch beside it so the row stays one
   visual line. overflow: hidden is what lets the two buttons' square corners
   sit flush against the pill's own rounded ends. */
.pomodoro-ctl-group { display: inline-flex; align-items: stretch; height: 22px; box-sizing: border-box;
  background: var(--panel-2); border: 1px solid var(--hairline); border-radius: var(--r-pill); overflow: hidden; }
/* Icon-only, no background/border of its own -- the group above carries both,
   and a second border here would double the hairline at the pill's own edge.
   Hover only brightens the icon (background stays the group's own panel-2 --
   a hover background here would be a no-op on top of it). */
.pomodoro-ctl { background: none; border: none; display: inline-flex; align-items: center;
  justify-content: center; width: 24px; color: var(--ink-2);
  transition: color var(--dur) var(--ease); }
.pomodoro-ctl:hover { color: var(--ink); }
/* The hairline divider between the two controls -- an adjacent-sibling border,
   not a third element, so there is nothing between them a screen reader could
   stumble on. */
.pomodoro-ctl + .pomodoro-ctl { border-left: 1px solid var(--hairline); }

/* The settings control is the cogwheel, not the words "Pomodoro settings":
   the header row is a row of controls, and a text link among them read as
   prose. Icon-only, so it carries an aria-label and a title (accessibility
   priority 1: an icon-only button without a label is the named
   anti-pattern) -- see src/pomodoro-widget.mjs for both.
   'display: flex' is what removes the native disclosure triangle in Firefox;
   'list-style: none' and the ::-webkit-details-marker rule cover the rest. */
.pomodoro-settings-summary { list-style: none; cursor: pointer; color: var(--muted);
  display: flex; align-items: center; justify-content: center; width: 26px; height: 26px;
  border-radius: var(--r-sm); transition: color var(--dur) var(--ease), background var(--dur) var(--ease); }
.pomodoro-settings-summary::-webkit-details-marker { display: none; }
.pomodoro-settings-summary::marker { content: ''; }
.pomodoro-settings-summary:hover { color: var(--ink); background: var(--panel-2); }
.pomodoro-settings[open] .pomodoro-settings-summary { color: var(--ink); background: var(--panel-2); }
/* a native <details>/<summary> needs no JS to open or close -- the spec's own
   "lazy correct answer" for a settings panel collapsed by default. Popover
   positioning, not inline: opening it must not shove the countdown/theme
   controls sideways in the same header row. */
.pomodoro-settings-form { position: absolute; right: 0; top: 100%; margin-top: 6px; z-index: 5;
  display: flex; flex-direction: column; gap: var(--space-2); min-width: 220px;
  background: var(--panel); border: 1px solid var(--hairline); border-radius: var(--r-md);
  padding: var(--space-3); box-shadow: var(--shadow-2); }
.pomodoro-field { display: flex; align-items: center; justify-content: space-between; gap: var(--space-2);
  font-size: 11.5px; color: var(--ink-2); }
.pomodoro-field-check { justify-content: flex-start; }
.pomodoro-field input[type="number"] { width: 60px; background: var(--panel-2); border: 1px solid var(--hairline);
  color: var(--ink); border-radius: var(--r-sm); padding: 4px 6px; font: inherit; }
/* The three cue pickers -- same field row, a <select> instead
   of a number input. Wider than the duration inputs above: a cue's value
   ("Submarine", "None") needs more than 60px, and unlike a duration there is
   no natural max-width to hold it to, so this caps rather than fixes it. */
.pomodoro-field select { max-width: 120px; background: var(--panel-2); border: 1px solid var(--hairline);
  color: var(--ink); border-radius: var(--r-sm); padding: 4px 6px; font: inherit; }
/* Each section's own hairline + caption -- no fold, no tab, everything the
   panel can do is visible the moment it opens (the spec's own placement
   decision). Caption styled like .note-field label's own small-caps treatment,
   not a second, competing type scale. Four sections now, not one plus Cues:
   Pomodoro, Banners, Cues, Store (ADR 71). The first carries no hairline above
   it -- there is nothing above it to separate it from. */
.pomodoro-settings-divider { border: none; border-top: 1px solid var(--hairline); margin: 2px 0; }
.pomodoro-settings-caption { font-size: 10.5px; font-weight: 600; letter-spacing: 0.1em;
  text-transform: uppercase; color: var(--muted); }
.pomodoro-settings-actions { display: flex; gap: var(--space-2); margin-top: var(--space-1); }
.pomodoro-btn { background: var(--panel-2); border: 1px solid var(--hairline); color: var(--ink-2);
  font-size: 11px; font-weight: 600; border-radius: var(--r-pill); padding: 6px 12px; font: inherit;
  transition: border-color var(--dur) var(--ease), color var(--dur) var(--ease); }
.pomodoro-btn:hover:not(:disabled) { border-color: var(--hairline-2); color: var(--ink); }
/* Save is the panel's one primary action, so it wears the accent the way
   .search-btn and .btn-send already do, rather than sitting at the same visual
   weight as Reset beside it. Same filter: brightness(1.08) hover those two use,
   so all three primaries behave identically. */
.pomodoro-btn-primary { background: var(--accent); border-color: var(--accent); color: var(--accent-ink); font-weight: 650; }
.pomodoro-btn-primary:hover:not(:disabled) { border-color: var(--accent); color: var(--accent-ink); filter: brightness(1.08); }
/* the reset button's armed ("Really reset?") state -- indexScript toggles this
   class alongside the label swap, on the same element the two-step confirm
   already relabels, never a second control. */
.pomodoro-reset-btn.armed { border-color: var(--critical); color: var(--critical); }
/* The Store section's Delete: the same critical treatment .pomodoro-reset-btn
   only reaches once ARMED, worn permanently instead -- this control deletes on
   one click and has no armed state to save it for (ADR 71). The colour is what
   carries the warning the second click used to. */
.pomodoro-btn-danger { border-color: var(--critical); color: var(--critical); }
.pomodoro-btn-danger:hover:not(:disabled) { border-color: var(--critical); color: var(--critical); filter: brightness(1.12); }
/* Where the prune says what it did -- or, when no window was named, that it
   refused. Muted and small: it sits beside a button in the actions row, and
   it is empty until something has happened. */
.pomodoro-settings-status { font-size: 11px; color: var(--muted); align-self: center; }

.search-form { display: flex; gap: var(--space-2); margin: 0 0 22px; }
.search-input { flex: 1; min-width: 0; height: 46px; background: var(--panel-2); border: 1px solid var(--hairline); color: var(--ink);
  border-radius: var(--r-md); padding: 0 16px; font: inherit; font-size: 16px; appearance: none;
  transition: border-color var(--dur) var(--ease), box-shadow var(--dur) var(--ease); }
.search-btn { height: 46px; background: var(--accent); color: var(--accent-ink); border: none; border-radius: var(--r-md);
  padding: 0 20px; font: inherit; font-size: 15px; font-weight: 600; transition: filter var(--dur) var(--ease); }
.search-btn:hover { filter: brightness(1.08); }

.empty-state { color: var(--muted); font-size: 13px; background: var(--panel); border: 1px dashed var(--hairline);
  border-radius: var(--r-md); padding: var(--space-5); text-align: center; }

/* The Boards view (src/boards-list.mjs): one line a mission, then one a board outside any,
   under group heads. A mission's title link covers its line, its page links above it; a
   board's whole line is one link. */
.thread-group-head { display: flex; align-items: baseline; gap: var(--space-2); margin: 22px 0 6px; padding: 0 14px;
  font-size: 21px; font-weight: 700; letter-spacing: -0.02em; color: var(--ink); }
.thread-group:first-child .thread-group-head { margin-top: 0; }
.thread-group-count { color: var(--muted); font-size: 15px; font-weight: 500; letter-spacing: 0; font-variant-numeric: tabular-nums; }
.mission-line, .thread-item { position: relative; display: grid; grid-template-columns: minmax(0, 1fr) auto 140px; gap: 2px 18px;
  align-items: center; min-height: 62px; padding: 8px 14px; border-radius: var(--r-md); text-decoration: none; color: var(--ink);
  transition: background-color var(--dur) var(--ease); }
.mission-line:hover, .thread-item:hover { background: var(--panel-2); }
.thread-item:focus-visible, .mission-line:has(> .line-main > .mission-line-title:focus-visible) { outline: none; box-shadow: inset var(--ring); }
.line-main { min-width: 0; }
.mission-line-title, .thread-title { display: block; font-size: 16.5px; font-weight: 600; letter-spacing: -0.012em; line-height: 1.3;
  color: var(--ink); text-decoration: none; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
.mission-line-title::after { content: ""; position: absolute; inset: 0; border-radius: inherit; }
.mission-line-title:hover { color: var(--ink); }
.mission-line-title:focus-visible { outline: none; }
.line-sub, .line-match { display: flex; min-width: 0; gap: 10px; font-size: 14.5px; line-height: 1.4; color: var(--muted); white-space: nowrap; }
.line-round, .line-match-text { min-width: 0; overflow: hidden; text-overflow: ellipsis; }
.line-day { flex: none; }
.line-match { width: fit-content; max-width: 100%; color: var(--ink-2); text-decoration: none; }
.line-match b { flex: none; font-weight: 600; }
a.line-match { position: relative; z-index: 1; }
a.line-match:hover .line-match-text { text-decoration: underline; }
.thread-list mark { background: var(--accent-soft); color: inherit; border-radius: 3px; box-shadow: 0 0 0 2px var(--accent-soft); }
.line-pages { display: flex; gap: var(--space-2); justify-content: flex-end; }
.line-match:focus-visible { outline: none; box-shadow: var(--ring); }
.line-state, .thread-updated { grid-column: 3; text-align: right; font-size: 14.5px; color: var(--muted); white-space: nowrap; }
.mission-line[data-state="needs-you"] .line-state { color: var(--warning); font-weight: 600; }
.mission-line[data-state="stalled"] .line-state { color: var(--critical); }
.thread-path { min-width: 0; overflow: hidden; text-overflow: ellipsis; }
.thread-rounds { flex: none; font-variant-numeric: tabular-nums; }
.thread-id { flex: none; font-family: ui-monospace, "SF Mono", Menlo, monospace; font-size: 12px; line-height: 20px; }
.thread-status { display: flex; align-items: center; gap: var(--space-2); }
.live-dot { width: 8px; height: 8px; border-radius: 50%; flex: none; background: var(--warning); display: inline-block;
  box-shadow: 0 0 0 0 var(--warning-ring); animation: cb-pulse 2.4s var(--ease) infinite; }
@keyframes cb-pulse {
  70% { box-shadow: 0 0 0 7px var(--warning-fade); }
  100% { box-shadow: 0 0 0 0 var(--warning-fade); }
}
.rounds-left-badge { display: inline-flex; align-items: center; height: 20px; font-size: 11.5px; font-weight: 600;
  font-variant-numeric: tabular-nums; white-space: nowrap;
  color: var(--warning); background: var(--warning-soft); border: 1px solid var(--warning-border-strong);
  border-radius: var(--r-pill); padding: 0 8px; }

/* The kit a work's facts are drawn with (src/mission-facts.mjs). */
.mission-pr { display: inline-flex; align-items: center; gap: 4px; height: 20px; box-sizing: border-box; padding: 0 7px;
  border-radius: var(--r-pill); border: 1px solid var(--hairline-2); font-size: 11.5px; line-height: 1; white-space: nowrap;
  color: var(--ink-2); text-decoration: none; min-width: 0; max-width: 100%; }
.mission-pr > span { min-width: 0; overflow: hidden; text-overflow: ellipsis; }
.mission-pr:hover { border-color: var(--accent); color: var(--ink); }
.mission-pr i { font-style: normal; font-weight: 700; color: var(--muted); }
.mission-pr[data-state="green"] i { color: var(--good); }
.mission-pr[data-state="merged"] i { color: var(--accent); }
.mission-pr[data-state="red"] i { color: var(--critical); }
.mission-error { margin: 6px 0 0; font-size: 12px; line-height: 17px; color: var(--critical); }

/* A mission's go page and its latest landing, the same mark on Flow, Boards and a front page
   (src/track-bar.mjs's pageLink). Its hit area is 44px. */
.page-link { position: relative; z-index: 1; display: inline-flex; align-items: center; justify-content: center; gap: 5px; box-sizing: border-box; min-width: 34px; height: 34px;
  padding: 0 8px; border-radius: var(--r-md); font-size: 14.5px; font-weight: 700; line-height: 1; font-variant-numeric: tabular-nums; text-decoration: none; }
.page-link::before { content: ""; position: absolute; inset: -5px -4px; }
.page-link .track-ic { width: 16px; height: 16px; stroke-width: 1.8; }
.page-link[data-page="go"] { color: var(--go); background: linear-gradient(var(--go-soft), var(--go-soft)) var(--bg); }
.page-link[data-page="landing"] { color: var(--land); background: linear-gradient(var(--land-soft), var(--land-soft)) var(--bg); }
.page-link:hover { box-shadow: inset 0 0 0 1.5px currentColor; }

/* The track bar (src/track-bar.mjs), one vocabulary in every view. A stop's reading is told
   without colour: done and waits-on-you are filled; an agent's, one it prepares for the PM and
   a queued one are blue, outlined on a soft fill, the two last with their own icon, queued
   dashed; an idle agent's and one nobody is on are grey with a solid edge, the last with its
   own icon; held, clock and broken have a dashed edge and their own icon; to-come, whoever
   holds it, a thin grey edge; the current stop is larger. Done steps fold to a stack of green
   circles carrying their count, on Flow a button opening them in place; a Flow line's later
   steps past its room fold to a "+N". A stop is 24px and the current one a cell wide. The bar
   puts every stop in a --track-cell column with a --track-gap column after it
   (src/track-bar.mjs's one pitch, which Flow's arrows read too), packed from the
   left and wrapping onto rows a cell tall and the gap apart, the pitch down as across, so a step sits at the same offset on a round's
   page and a Flow line, and a connector is never stretched. On a phone the
   bars outside Flow close the gap to 10px, fitting seven stops to a round's row; Flow keeps
   22px, its arrows drawn from it and its map scrolling in its own box. */
.track-bar, .flow-grid { --track-cell: ${TRACK_CELL}px; --track-gap: ${TRACK_GAP}px; }
@media (width <= 560px) {
  .track-bar:not(.flow-stops > *) { --track-gap: 10px; }
}
.track-bar { display: block; color: inherit; text-decoration: none; border-radius: var(--r-sm); }
.track-bar a.track-stop:focus-visible, button.track-done:focus-visible, .track-later:focus-visible,
a.flow-title:focus-visible, .page-link:focus-visible, .flow-open:focus-visible, .flow-done:focus-visible, .flow-legend > summary:focus-visible, .flow-fold > summary:focus-visible { outline: none; box-shadow: var(--ring); }
.track-bar .track-row { display: grid; grid-template-columns: repeat(auto-fill, var(--track-cell) var(--track-gap));
  grid-auto-rows: var(--track-cell); justify-content: start; align-items: center; justify-items: center; row-gap: var(--track-gap); min-height: 0; }
.track-ic { flex: none; width: 12px; height: 12px; fill: none; stroke: currentColor; stroke-width: 1.5; stroke-linecap: round; stroke-linejoin: round; }
.track-gap { flex: 1 1 0; min-width: 4px; height: 2px; background: var(--hairline-2); }
.track-bar .track-gap { justify-self: stretch; min-width: 0; margin-inline: calc((24px - var(--track-cell)) / 2); }
.track-gap.is-done { background: var(--good); }
.track-done { position: relative; flex: none; display: inline-block; box-sizing: border-box; width: 24px; height: 24px; margin: 0 8px 0 0; padding: 0;
  border: 0; border-radius: 50%; background: none; color: var(--good); font: inherit; }
.track-done i { position: absolute; top: 0; left: 0; box-sizing: border-box; width: 24px; height: 24px; border-radius: 50%;
  background: var(--good); border: 1.5px solid var(--panel); }
.track-done i:first-child { left: 8px; opacity: 0.35; }
.track-done i + i { left: 4px; opacity: 0.6; }
.track-done b { position: absolute; inset: 0; display: grid; place-items: center; border-radius: 50%; background: var(--good); color: var(--panel);
  font-size: 11.5px; font-weight: 700; line-height: 1; }
button.track-done { cursor: pointer; }
button.track-done::before { content: ""; position: absolute; inset: -10px; }
button.track-done:hover b { box-shadow: 0 0 0 3px var(--good-soft); }
button.track-done[aria-expanded="true"] b { background: var(--panel); color: var(--good); box-shadow: inset 0 0 0 2px var(--good); }
.track-bar .track-done { z-index: 1; margin: 0; }
.track-later { position: relative; z-index: 1; display: inline-grid; place-items: center; box-sizing: border-box; min-width: 24px; height: 24px; padding: 0 5px;
  border: 1px solid var(--hairline-2); border-radius: var(--r-pill); background: var(--panel); color: var(--muted); font-size: 11.5px; font-weight: 600; line-height: 1; }
.track-later[tabindex]::before { content: ""; position: absolute; inset: -11px; }
.track-stop { flex: none; display: inline-grid; place-items: center; box-sizing: border-box; width: 24px; height: 24px; border-radius: 50%;
  border: 1px solid var(--hairline-2); color: var(--muted); background: var(--panel); }
.track-stop.track-current { width: ${TRACK_CELL}px; height: ${TRACK_CELL}px; border-width: 2px; }
.track-stop.track-current .track-ic { width: 17px; height: 17px; }
.track-bar .track-stop { position: relative; z-index: 1; }
.track-bar a.track-stop { text-decoration: none; }
.track-bar a.track-stop::before { content: ""; position: absolute; inset: -10px; }
.track-stop.reads-done { border-color: var(--good); background: var(--good); color: var(--panel); }
.track-stop.reads-you { border-color: var(--warning); background: var(--warning); color: var(--panel); }
.track-stop:is(.reads-agent, .reads-preparing, .reads-queued) { border: 1.5px solid var(--accent); background: var(--accent-soft); color: var(--accent); }
.track-stop.reads-queued { border-style: dashed; }
.track-stop:is(.reads-idle, .reads-nobody) { border: 1.5px solid var(--muted); }
.track-stop:is(.reads-held, .reads-clock) { border: 1.5px dashed var(--muted); }
.track-stop.reads-broken { border: 1.5px dashed var(--critical); color: var(--critical); }
.track-stop.track-current:is(.reads-agent, .reads-preparing, .reads-queued, .reads-idle, .reads-nobody, .reads-held, .reads-clock, .reads-broken) { border-width: 2px; }
@media (prefers-reduced-motion: no-preference) {
  .track-stop:is(.reads-agent, .reads-preparing) { animation: track-pulse 2.4s ease-in-out infinite; }
}
@keyframes track-pulse { 50% { opacity: 0.55; } }
.track-count { font-weight: 600; }
.track-reason { color: var(--muted); }

/* flow: Flow (src/flow.mjs), on the page's own background with nothing drawn round it but
   the amber cards of On you and the folds. A line is a name, its stops on the fixed pitch
   src/flow.mjs draws its arrows from, and its page links; under 900px of room the name and
   the links go on a line of their own above the stops, which scroll sideways in their box
   when they do not fit, the name held at its left edge. The arrows are drawn once for each
   layout, and the one that is not on hides. */
@media (min-width: 1600px) {
  section#flow { max-width: 1480px; margin-inline: auto; }
}
section#flow h2 { margin: 0; font-size: 21px; line-height: 1.3; font-weight: 600; letter-spacing: -0.016em; }
.flow-none { margin: var(--space-3) 0 0; color: var(--muted); font-size: 14.5px; }
.flow-asks { display: grid; grid-template-columns: repeat(auto-fit, minmax(min(100%, 420px), 1fr)); gap: 12px 14px; margin: 14px 0 0; padding: 0; list-style: none; }
.flow-ask { display: flex; flex-direction: column; justify-content: center; gap: 6px; min-width: 0; box-sizing: border-box; padding: 20px 24px; border-radius: 20px; background: var(--warning-soft); }
.flow-ask[data-href], .flow-ask-row[data-href] { cursor: pointer; }
.flow-ask-title { margin: 0; font-size: 18.5px; line-height: 1.35; font-weight: 700; letter-spacing: -0.02em; }
.flow-ask-title, .flow-ask-line { display: -webkit-box; -webkit-box-orient: vertical; -webkit-line-clamp: 3; overflow: hidden; overflow-wrap: anywhere; }
.flow-ask-row { display: grid; grid-template-columns: minmax(0, 1fr) auto; align-items: center; gap: 6px 18px; }
.flow-ask-line { margin: 0; font-size: 15px; line-height: 1.45; color: var(--ink-2); }
.flow-ask-line .track-reason, .flow-ask-line .track-count { color: inherit; }
.flow-ask-acts { display: flex; flex-wrap: wrap; justify-content: flex-end; gap: 8px; }
.flow-ask-foot { display: flex; flex-wrap: wrap; align-items: center; justify-content: space-between; gap: 8px 14px; margin-top: 8px; }
.flow-ask-foot .track-bar { --track-gap: 10px; }
.flow-open, .flow-done { display: inline-flex; align-items: center; justify-content: center; box-sizing: border-box; min-height: 40px; padding: 0 18px;
  border: 0; border-radius: 12px; font: inherit; font-size: 15px; font-weight: 600; line-height: 1; white-space: nowrap; text-decoration: none; cursor: pointer; }
.flow-open { background: var(--ask); color: var(--ask-ink); }
.flow-open:hover { filter: brightness(1.06); }
.flow-done { background: var(--panel); color: var(--ink); }
.flow-done:hover:not(:disabled) { background: var(--panel-3); }
.flow-done:disabled { opacity: 0.6; cursor: default; }
.flow-done[aria-busy="true"] { cursor: progress; }
.flow-refusal { margin: 0; color: var(--critical); font-size: 13.5px; line-height: 1.4; overflow-wrap: anywhere; }
.flow-moving { margin-top: 30px; }
/* The legend's button shares the heading's line, and its marks open under both. */
.flow-moving-head { display: grid; align-items: start; margin-bottom: var(--space-2); }
.flow-moving-head > * { grid-area: 1 / 1; }
.flow-moving-head > h2 { justify-self: start; padding-top: 4px; }
.flow-legend > summary { display: flex; align-items: center; gap: 7px; width: max-content; min-height: 36px; margin-left: auto; padding: 0 13px; border-radius: var(--r-md);
  color: var(--muted); font-size: 14.5px; font-weight: 500; cursor: pointer; list-style: none; position: relative; }
.flow-legend > summary::-webkit-details-marker, .flow-fold > summary::-webkit-details-marker { display: none; }
.flow-legend > summary::before, .flow-fold > summary::after { content: ""; flex: none; width: 7px; height: 7px; border: solid currentColor; border-width: 0 2px 2px 0;
  transform: rotate(-45deg); transition: transform var(--dur) var(--ease); }
.flow-legend > summary:hover { background: var(--panel-3); color: var(--ink); }
.flow-legend[open] > summary::before { transform: rotate(45deg); }
.flow-keys { display: grid; grid-template-columns: repeat(auto-fill, minmax(190px, 1fr)); gap: 12px 24px; margin: 8px 0 12px; padding: 16px 20px; border-radius: 16px;
  background: var(--panel-3); color: var(--ink-2); font-size: 14.5px; list-style: none; }
.flow-key, .flow-key > span { display: flex; align-items: center; gap: 9px; }
.flow-key > span { gap: 2px; }
.flow-key-line { width: 28px; height: 10px; overflow: visible; }
.flow-lines { container: flow / inline-size; }
.flow-map:focus-visible { outline: none; box-shadow: var(--ring); border-radius: var(--r-md); }
.flow-grid { position: relative; --flow-row: var(--wide-row); --flow-top: var(--wide-top); }
.flow-line { --flow-name: min(318px, 100cqw - 538px - 126px); display: grid; grid-template-columns: var(--flow-name) minmax(0, 1fr) 104px; column-gap: 22px;
  box-sizing: border-box; height: var(--flow-row, 70px); border-radius: 16px; }
.flow-line[data-href] { cursor: pointer; }
.flow-line:hover .flow-title { text-decoration: underline; }
.flow-head { display: contents; }
.flow-name { grid-area: 1 / 1; align-self: center; min-width: 0; }
.flow-title > span, .flow-sub { display: block; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.flow-title { position: relative; display: block; font-size: 16px; font-weight: 600; line-height: 21px; letter-spacing: -0.012em; color: var(--ink); text-decoration: none; border-radius: var(--r-sm); }
.flow-sub { font-size: 14px; line-height: 20px; color: var(--muted); }
.flow-pages { grid-area: 1 / 3; align-self: center; display: flex; justify-content: flex-end; gap: 8px; }
.flow-stops { grid-area: 1 / 2; position: relative; min-width: 0; padding-top: var(--flow-top, 18px); }
.flow-stops .track-bar .track-row, .flow-ask .track-bar .track-row { grid-template-columns: none; grid-auto-flow: column;
  grid-auto-columns: var(--track-cell) var(--track-gap); height: var(--track-cell); }
:is(.flow-ask, .flow-fold, .flow-keys) .track-stop:is(.reads-agent, .reads-preparing, .reads-queued) { background: linear-gradient(var(--accent-soft), var(--accent-soft)) var(--panel); }
.flow-after { position: absolute; z-index: 2; top: calc(var(--flow-top) + var(--track-cell) + 2px); overflow: hidden; text-overflow: ellipsis; white-space: nowrap;
  font-size: 12.5px; line-height: 18px; color: var(--muted); }
.flow-hand { display: inline-flex; align-items: center; gap: 8px; min-height: 34px; font-size: 14.5px; font-weight: 600; color: var(--ink-2); }
.flow-hand .track-ic { width: 16px; height: 16px; }
.flow-marks { display: flex; align-items: center; margin: 0; padding: 0; list-style: none; }
.flow-mark { position: relative; display: inline-flex; align-items: center; gap: 6px; box-sizing: border-box; height: 32px; padding: 0 13px; border: 1.5px solid var(--hairline-2);
  border-radius: var(--r-pill); color: var(--muted); font-size: 14px; font-weight: 600; line-height: 1; white-space: nowrap; }
.flow-mark + .flow-mark { margin-left: 16px; }
.flow-mark + .flow-mark::before { content: ""; position: absolute; right: calc(100% + 1.5px); width: 16px; height: 2px; background: var(--hairline-2); }
.flow-mark .track-ic { width: 14px; height: 14px; stroke-width: 1.8; }
.flow-mark[data-state="done"] { border-color: transparent; background: var(--good-soft); color: var(--good); }
:is(.flow-ask, .flow-fold) .flow-mark[data-state="done"] { background: var(--panel); }
.flow-mark[data-state="lit"] { border-color: transparent; background: var(--accent); color: var(--accent-ink); box-shadow: 0 0 0 4px var(--accent-soft); }
.flow-wait .flow-title { font-style: italic; font-weight: 500; color: var(--muted); }
.flow-arrows { position: absolute; top: 0; left: calc(min(318px, 100cqw - 538px - 126px) + 22px); overflow: visible; pointer-events: none; }
.flow-arrows-narrow { display: none; }
.flow-arrow path { fill: none; stroke: var(--accent); stroke-width: 1.6; stroke-dasharray: 5 4; }
.flow-arrow.is-done path { stroke: var(--good); stroke-dasharray: none; }
.flow-arrowhead path { fill: none; stroke: var(--accent); stroke-width: 1.4; stroke-linecap: round; stroke-linejoin: round; }
.flow-arrowhead.is-done path { stroke: var(--good); }
.flow-wait-line { stroke: var(--muted); stroke-width: 2; stroke-dasharray: 4 4; }
.flow-folds { display: grid; grid-template-columns: repeat(auto-fit, minmax(min(100%, 280px), 1fr)); gap: 14px; margin-top: 22px; }
.flow-fold { --flow-ground: var(--panel-3); min-width: 0; border-radius: 16px; background: var(--panel-3); }
.flow-fold[open] { grid-column: 1 / -1; }
.flow-fold > summary { display: grid; grid-template-columns: minmax(0, 1fr) auto; align-items: center; gap: 3px 12px; padding: 16px 20px; border-radius: 16px; cursor: pointer; list-style: none; }
.flow-fold > summary > b { font-size: 16.5px; font-weight: 600; line-height: 1.4; }
.flow-fold > summary::after { grid-area: 1 / 2; margin-right: 3px; transform: translateY(-2px) rotate(45deg); }
.flow-fold[open] > summary::after { transform: translateY(2px) rotate(-135deg); }
.flow-fold-names { grid-column: 1 / -1; font-size: 14.5px; line-height: 1.45; color: var(--muted); overflow-wrap: anywhere; }
.flow-fold[open] .flow-fold-names { display: none; }
.flow-fold > .flow-lines { margin: 0 20px; padding-bottom: 12px; }
.flow-tip { position: fixed; z-index: 60; max-width: min(340px, calc(100vw - 16px)); box-sizing: border-box; padding: 7px 12px; border-radius: 9px; background: var(--ink); color: var(--bg);
  font-size: 13.5px; font-weight: 600; line-height: 1.35; white-space: pre-line; overflow-wrap: anywhere; pointer-events: none; }
.flow-tip[hidden] { display: none; }
@container flow (width < 900px) {
  .flow-map { overflow-x: auto; }
  /* the names and page links stand still over the row, 44px at the top of each line */
  ${fadingEdges('.flow-map', 'repeating-linear-gradient(black 0 44px,transparent 44px var(--narrow-row))')}
  /* a mask cuts off the ring round the box */
  .flow-map[data-more]:focus-visible { -webkit-mask-image: none; mask-image: none; }
  .flow-grid { --flow-row: var(--narrow-row); --flow-top: var(--narrow-top); width: max-content; min-width: 100%; }
  .flow-line { display: block; position: relative; height: var(--flow-row, auto); padding-block: 0; }
  .flow-lines > .flow-line { padding-block: 5px 12px; }
  .flow-head { position: sticky; left: 0; z-index: 3; display: flex; align-items: center; gap: 14px; width: 100cqw; height: 44px; }
  .flow-name { flex: 1 1 auto; }
  .flow-name > * { width: fit-content; max-width: 100%; background: var(--flow-ground, var(--bg)); }
  .flow-pages { flex: none; padding-right: 4px; }
  a.flow-title::before { content: ""; position: absolute; inset: -2px 0 -21px; min-width: 44px; }
  .flow-stops { width: calc(var(--flow-width) + 12px); padding-top: 8px; }
  .flow-grid .flow-stops { padding-top: calc(var(--flow-top) - 44px); }
  .flow-after { top: calc(var(--flow-top) - 44px + var(--track-cell) + 2px); }
  .flow-arrows { left: 0; }
  .flow-arrows-wide { display: none; }
  .flow-arrows-narrow { display: block; }
}
@media (max-width: 560px) {
  .flow-ask { padding: 18px 16px; }
  .flow-moving-head > .flow-legend { grid-row: 2; }
  .flow-legend > summary { min-height: 44px; margin-left: -13px; }
  .flow-keys { grid-template-columns: repeat(2, minmax(0, 1fr)); gap: 12px; padding: 14px; }
  .flow-marks { flex-wrap: wrap; row-gap: 6px; }
  .flow-mark { gap: 3px; padding: 0 6px; font-size: 11.5px; }
  .flow-mark .track-ic { width: 12px; height: 12px; }
  .flow-mark + .flow-mark { margin-left: 4px; }
  .flow-mark + .flow-mark::before { width: 4px; }
  .flow-open, .flow-done { min-height: 44px; }
}

/* --- the page board: one rendered artifact, filling the viewport -------------
   A board whose blocks are one html block and nothing else (src/render.mjs's
   isPageBoard -- ADR.md entry 33, inferred from the board's shape, never
   declared) renders the artifact edge to edge instead of in a porthole. Nothing
   here is a new component: every rule below overrides a value the ordinary board
   already sets, on one class src/render.mjs puts on <body> and src/ui.mjs takes
   off again the moment a live round makes this an ordinary board.

   Two geometry decisions carry the whole layout:

   - the header FLOATS (position: fixed) rather than sticking. A sticky header is
     in flow, so it would push a 100vh frame down by its own height and put the
     artifact's last 80px below the fold with nothing able to scroll to it. Fixed
     takes it out of flow, so the frame starts at the top of the viewport and the
     document's height is exactly the frame's (ADR.md entry 40, whose condensing
     behaviour lands on top of this).
   - the frame is a CONSTANT 100vh and scrolls its own content; the page itself
     does not scroll at all. Not min-height, not a height
     grown from what the artifact reports: the rendered templates use
     position: sticky and their own full-viewport <dialog>, and both of those
     mean something only against a viewport-sized box. 'resize: none' drops the
     drag handle for the same reason -- a frame the reviewer can resize is a
     frame whose height changes while it is read.

   The comment surface is what has to move (.page-comments, emitted only by the
   page-board branch of renderHtmlBlock): a form under a 100vh frame is a form
   below the fold on a page that cannot scroll, so it floats over the artifact
   instead, bottom centre. Its panel only appears when it holds something -- the
   form is display: none until a click inside the stage opens it, and a page
   board's comment list is empty until a later round's submit -- so an empty
   surround is never painted over the artifact. */
body.page-board { overflow: hidden; }
/* The artifact keeps the whole viewport, and the header floats over it -- ADR.md
   entry 40's overlay, unchanged. A band reserved at the top instead (tried, and
   reverted at the reviewer's call) fixed the overlap by charging the artifact
   for it permanently: 80px of every page, at every scroll position, spent on
   chrome that is only 40px tall and only in the way at the very top. The air
   the pill needs is air ABOVE the pill (its margin-top, further down), not a
   strip taken out of somebody's rendered page. */
body.page-board .board-shell { max-width: none; padding: 0; }
body.page-board .board-head { position: fixed; top: 0; left: var(--outline-w); right: 0;
  margin-bottom: 0; padding: var(--space-3) var(--space-5); }
body.page-board .blocks { gap: 0; }
body.page-board .round { gap: 0; }
/* no card: the artifact is the surface, so the block's panel, hairline, radius,
   padding and hover lift all go (the hover selector is repeated rather than
   trusted to inherit -- '.round-open .block:hover' outranks a plain
   'body.page-board .block'). */
body.page-board .block, body.page-board .block:hover {
  background: none; border: none; border-radius: 0; padding: 0; box-shadow: none; }
body.page-board .html-stage { height: 100vh; min-height: 0; border: none; border-radius: 0; resize: none; }
/* A mock's own full-size view (a modal dialog inside the stage) runs to the
   frame's top edge, under the header, which leaves while the mock on screen has
   one open: src/ui.mjs puts 'stage-modal' on the stage's block when the stage
   says so. Hidden, not removed: the header keeps its box, so the band the
   stage pads for it holds still under the view. */
body.page-board:has(.round-current .html-block.stage-modal) .board-head { visibility: hidden; }
/* ADR.md entry 35: a page board is not sendable. Same idiom, same guarantee as
   'body.readonly .send-bar' above -- the bar stays in the markup because a round
   arriving over SSE turns this board into an ordinary one in place (src/ui.mjs's
   applyRoundPush drops the class), and a queued comment needs it to leave on. */
body.page-board .send-bar { display: none; }
/* the archive's banner is in flow above the header, which would push the frame
   off the bottom of a viewport that cannot scroll -- floated into the corner the
   Tray and the header both leave free. */
body.page-board .readonly-banner { position: fixed; left: calc(var(--outline-w) + var(--space-5)); bottom: var(--space-5);
  z-index: 30; margin-bottom: 0; max-width: 320px; }
/* The Tray (variant A, CONTEXT.md) used to grow upward with NO ceiling --
   fine while it only ever held a comment form and a short list, wrong the
   moment a send control landed inside it (ADR.md entry 45, AC 4) that has to
   stay reachable at every comment count: unbounded growth pushed the Tray's own
   top edge off the top of a short viewport well before the list got long,
   taking the send control with it. The working ceiling is on
   '.comment-list-wrap' (its own rule below): the list shows the three NEWEST
   queued comments and scrolls for the rest -- src/ui.mjs keeps it pinned to
   the bottom on every queue, so the visible three are always the latest --
   which holds the whole Tray to a few rows over the artifact at any queue
   length. The 45px in that calc is the measured single-line '.comment-item'
   box (12.5px type over two rows, 8px padding, 1px borders); a comment long
   enough to wrap is taller and shows fewer whole entries, and the partial
   entry at the fold is itself the cue that there is more to scroll.
   'max-height' on the Tray itself stays as the backstop, not the mechanism:
   'min()' keeps an older ceiling alongside the 40vh one, for a viewport short enough
   that even a three-item Tray's top edge would climb into the
   condensed header pill's own headroom (ADR.md entry 40): "the rest of the
   viewport, minus the Tray's own bottom offset, minus 72px of headroom for
   the pill plus its own gap". Whichever number is smallest wins, so the Tray's
   top edge can never rise above any of the limits, at ANY comment count.
   '.comment-list-wrap' is what actually absorbs the
   overflow: 'flex: 1 1 auto; min-height: 0' lets it shrink below its content's
   natural height and scroll internally, while '.page-send-bar' below it stays
   at its own natural size ('flex: none' below), never scrolled, always the last
   thing on screen no matter how long the list above it grows. The hint
   rides inside '.page-send-bar' now rather than sitting beside it (see its
   own rule below), so it is carried by the bar's 'flex: none' rather than
   carrying one of its own. 'overflow: hidden' on the Tray itself is a
   backstop, not the mechanism: the inner scroll is what is meant to absorb
   every case, this
   only guards against a measurement this comment did not anticipate. */
.page-comments { position: fixed; z-index: 30; left: 50%;
  margin-left: calc(var(--outline-w) / 2);
  bottom: calc(var(--space-4) + env(safe-area-inset-bottom, 0px));
  max-height: min(40vh, calc(100vh - var(--space-4) - 72px));
  transform: translateX(-50%); width: min(640px, calc(100vw - var(--outline-w) - 2 * var(--space-6)));
  display: flex; flex-direction: column; overflow: hidden; }
.page-comments:has(.comment-item), .page-comments:has(.page-send-bar) {
  background: var(--panel); border: 1px solid var(--hairline); border-radius: var(--r-lg);
  box-shadow: var(--shadow-2);
  /* one inset on all four sides, the same --space-3 the condensed header pill
     insets its controls by HORIZONTALLY: these are the two surfaces that float
     over the artifact, at the top and the bottom of the same viewport, and they
     now share a radius (--r-lg), a shadow and a side inset. The old
     8px/16px/16px asymmetry read as a different object at the other end of the
     screen. The pill's own vertical inset is 6px rather than 12px, and that is
     not a mismatch to fix: the pill holds one row of controls and is sized by
     them (see its padding-block), while the Tray stacks a list, a form and a
     bar, which need the room. */
  padding: var(--space-3); }
/* The scrollable half: only the LIST of already-left comments grows without
   bound and scrolls internally once it outgrows its own max-height -- three
   single-line items, their two gaps and the list's own top margin (see the
   Tray comment above for where 45px comes from and why a wrapped comment
   shows fewer whole entries) -- neither the hint nor the send
   control is inside this box, so they never scroll out of
   reach regardless of how many comments are queued. */
.comment-list-wrap { flex: 1 1 auto; min-height: 0; overflow-y: auto;
  max-height: calc(3 * 45px + 2 * var(--space-2) + var(--space-3)); }
/* The click-to-comment gesture's own hint, back in exactly
   one place -- the awaited page board's empty Tray, because comment
   mode already starts ON there (src/ui.mjs), so the mode toggle itself is no
   longer what reveals the gesture the way it is everywhere else.

   It rides the send bar's own row, at its left end: one short line does not
   need a row to itself, and the Tray floats over somebody's artifact, so every
   row it does not spend is artifact the reader can still see. 'margin-right:
   auto' is what keeps the two buttons at the right end of that row without the
   bar having to change its own 'justify-content' -- and when the hint goes at
   the first queued comment (src/ui.mjs sets display:none), the buttons stay
   exactly where they were. */
.page-comment-hint { flex: 0 1 auto; min-width: 0; font-size: 11.5px; font-style: italic;
  color: var(--muted); margin: 0 auto 0 0; }
/* AC 4: one send control at every comment count, Discuss beside it -- the same
   '.btn-send'/'.btn-discuss' chrome the ordinary send bar uses, just inside
   the Tray instead. 'flex: none' keeps it out of '.comment-list-wrap''s own
   scroll region (see this file's own comment on '.page-comments' above).

   'flex-wrap' is the narrow-window floor: the hint plus both buttons fit the
   640px Tray comfortably, but on a phone-width board there is no row wide
   enough for all three, and wrapping puts the hint back on a line of its own
   rather than squeezing the controls. */
.page-send-bar { flex: none; display: flex; align-items: center; justify-content: flex-end;
  flex-wrap: wrap; gap: var(--space-3); padding-top: var(--space-2); }
/* AC 12: a wait that dies mid-read reverts the page to read-only WITHOUT
   throwing away anything already on screen -- src/ui.mjs adds this class the
   moment it learns the round's deadline has passed (a periodic client-side
   check, and an immediate nudge over the 'awaitExpired' SSE event) and removes
   none of the Tray's existing '.comment-item' entries when it does. Locked
   twice, same discipline QUIRKS.md's "Readonly is locked twice" already
   documents for body.readonly: this hides the compose surface, and src/ui.mjs
   additionally disables the same elements' 'disabled' attribute, since a CSS
   rule alone leaves a control that looks gone but is not. */
.page-comments.expired .comment-form,
.page-comments.expired .page-comment-hint { display: none; }
/* The send bar itself STAYS, holding one frozen control that names where the
   comments went (badge.mjs's PAGE_SEND_EXPIRED_LABEL). Everything that could
   still start something goes: Discuss opens a second route to an agent that is
   no longer there. The button is disabled in the same sweep that adds this
   class, so this rule is presentation for a control that is already inert --
   not the lock itself. */
.page-comments.expired .page-discuss-btn { display: none; }
.page-comments.expired .page-send-btn { opacity: 1; cursor: default; font-style: italic;
  background: transparent; border-color: var(--hairline-2); color: var(--muted); }

/* --- chrome that gets out of the way (ADR.md entry 40) -----------------------
   Reading the artifact condenses the header into a single pill, centred at the
   top and floating over the page; scrolling back up expands it again.

   The condense has NO THRESHOLD. It is driven continuously by '--stage-p', a
   0-to-1 progress src/ui.mjs writes on <body> from the scroll offset a page
   board's stage reports -- the parent cannot see inside an opaque-origin frame,
   so the offset arrives over the stage channel (src/render.mjs's
   stageAgentScript) rather than being observed here. Every rule below is a
   'calc()' on that one number, so the pill forms and un-forms under the
   reader's own finger and there is no snap point to sit on. The threshold this
   replaced (one boolean flipped at 24px) made a reader parked on the boundary
   flap the whole header on and off, which is the failure a dead zone would only
   have narrowed rather than removed.

   'stage-scrolled' survives as a plain "is it off zero" flag, since the
   back-to-top control still needs a discrete 'display' switch (below) and a
   'display' cannot be interpolated at all.

   Everything condensing does is a change of BOX, never of flow: the header is
   already 'position: fixed' above, so the frame under it stays a constant 100vh
   through the whole cycle and a long artifact can never reflow mid-read. That
   is the entire reason entry 40 chose an overlay over a header that pushes.

   What condenses is the header's IDENTITY TEXT, not its controls. The title and
   the thread/id line go; the mark, the comment-mode toggle, the theme control
   and the state label stay (ADR.md entry 42 -- the round badge that used to
   round out this row is gone, the header names no round at rest or condensed),
   so the pill is never decorative -- entry 40's
   "the pill keeps the comment-mode toggle, so the mode is switched mid-read
   rather than being suspended by the scroll". Collapsing those two elements
   rather than moving any control means there is still exactly ONE
   #comment-mode-toggle in the document, condensed or not: a second copy could
   disagree with the first about .active/aria-pressed, and src/ui.mjs's
   setCommentMode writes to one element by design.

   How the box moves without interpolating an intrinsic width. The header stays
   full-bleed at every progress and the pill is drawn by a ::before behind it,
   inset from both edges by a percentage of the header's OWN width -- so
   'inset-inline: calc(50% - var(--pill-half))' at p=1 is a centred band exactly
   one pill wide. The content converges on that same band through a matching
   'padding-inline', so chrome and controls arrive together; the padding's
   percentage is of the window, which the outline takes a part of. Percentages and
   plain lengths interpolate everywhere; 'width: 100vw' to 'width: fit-content'
   does not, which is what made an animation here look impossible before.

   --pill-half is measured once by src/ui.mjs (half the width of the controls
   that survive the condense) rather than hardcoded, because the state label
   (the read-only slot, ADR.md entry 46) changes width at runtime -- appearing,
   going, and swapping between a countdown and 'read-only'.

   --head-clear (see :root) is untouched on purpose. It is the clearance of
   jumps down a scrolling DOCUMENT, and a page board's document does not
   scroll at all ('body.page-board { overflow: hidden }' above) -- the artifact
   scrolls inside the frame. Nothing on a page board reads the token, so the
   header's height changing here cannot make it wrong. */
/* Both defaults live on <body> rather than on the header, because <body> is
   where src/ui.mjs writes them and because .back-to-top (further down, a
   sibling of the header) reads --stage-p too: declared on the header, it would
   shadow the written value there and be invisible everywhere else. */
body.page-board { --stage-p: 0; --pill-half: 120px; }
body.page-board .board-head {
  /* two terms: the header's own edge padding easing from --space-5 to the
     pill's tighter --space-3, plus the inset that walks the content into the
     centred band. --pill-half is measured to match this exact arithmetic
     (src/ui.mjs measurePillHalf), so the controls land with --space-3 of air
     inside the band and no more. */
  padding-inline: calc(var(--space-5) + var(--stage-p) * (var(--space-3) - var(--space-5))
    + var(--stage-p) * (50% - var(--outline-w) / 2 - var(--pill-half)));
  /* 6px is not a token on purpose: the condensed pill is the one box on the
     surface whose height is set by nothing but its own contents (see the mark
     and badge rules below), and --space-2 left it 4px taller than the tallest
     thing in it. Every other progress reads --space-3 as before.
     "Its own contents" is literal, so the pill has no one height: measured in
     Chrome, 34.4px on a page board that is not awaited (the badge's 22.4px label is
     the tallest thing there) and 39.8px on an awaited one, where the
     comment-mode chip is 27.8px. Both are the box the controls ask for, which
     is the whole point -- what it is no longer is 64.4px, the figure it was
     held at by an identity block nobody can see. */
  padding-block: calc(var(--space-3) + var(--stage-p) * (6px - var(--space-3)));
  /* the air the floating pill sits in, and the only vertical space this header
     ever costs the artifact: it arrives with the pill (nothing at p=0, where
     the header is a full-bleed wash flush to the top edge) and it is --space-4
     rather than --space-3 so the pill reads as floating over the page rather
     than clipped to its top edge. */
  margin-top: calc(var(--stage-p) * var(--space-4));
  gap: calc(var(--space-4) + var(--stage-p) * (var(--space-3) - var(--space-4)));
  /* the expanded wash and the pill chrome are two layers, faded past each other.
     A gradient does not interpolate into a flat panel colour, and a
     'border-bottom' does not interpolate into a full pill border, so neither
     tries to: each lives on its own pseudo-element at its own opacity. */
  background: none; border-bottom: none;
  /* the blur belongs to the wash, not to the header's own box: left here it
     would frost a full-viewport band across the top of the artifact while the
     visible chrome is a 240px pill */
  backdrop-filter: none;
}
body.page-board .board-head::before,
body.page-board .board-head::after {
  content: ""; position: absolute; z-index: -1; pointer-events: none;
}
/* the pill: a centred band that grows out of the full-bleed header */
body.page-board .board-head::before {
  inset-block: 0; inset-inline: calc(var(--stage-p) * (50% - var(--pill-half)));
  background: var(--panel); border: 1px solid var(--hairline);
  /* --r-lg, not --r-pill: a stadium's lobes are half the box tall, so at the
     64.4px this used to draw they were taller than every label inside them and
     the chrome read as rounder than its own contents. Height was the cause and
     the radius the symptom -- the rules below hand the box back to its controls
     (34.4px to 39.8px, see the padding-block comment above), and a 14px corner
     on either is a corner rather than a capsule. */
  border-radius: var(--r-lg); box-shadow: var(--shadow-2);
  opacity: var(--stage-p);
}
/* the expanded header's own wash, leaving as the pill arrives. No border-bottom
   here either, for '.board-head''s own reason above: the wash IS the edge, and
   over an artifact the contradiction is sharper still -- the hairline drew a
   full-width rule across somebody's rendered page while the gradient underneath
   it was busy saying the page runs on. */
body.page-board .board-head::after {
  inset: 0;
  background: linear-gradient(to bottom, var(--bg) calc(100% - 8px), var(--bg-fade-0));
  backdrop-filter: blur(10px);
  opacity: calc(1 - var(--stage-p));
}
/* the identity text collapses horizontally, which is what lets the header's
   content reach the pill's width without anything being clipped mid-word. Ink
   leaves faster than the box does (the 1.8 multiplier): text at 10% opacity
   squeezed into 30px reads as a rendering fault, where an empty box reads as a
   box.

   It collapses VERTICALLY too, and that is not symmetry for its own sake:
   measured in Chrome, a title plus thread/id line is 52.4px tall, and a box at
   'max-width: 0' with 'opacity: 0' still contributes every one of those pixels
   to the header's height. That invisible column, not the mark or any control,
   was what made the condensed pill 64px tall around 22px of ink -- the reason
   the shape read as far rounder than its contents. The ceiling is a plain
   length so it interpolates, and the size of that ceiling is the whole trade:
   too low and the box starts clipping while the text is still legible, too high
   and the collapse is a jump at the very end of the ramp. 160px against a
   measured 52.4px identity block starts the squeeze around p=0.67, comfortably
   after the ink reaches zero (0.556 on the 1.8 multiplier above), and still
   leaves a block half again as tall as this one collapsing unseen. */
body.page-board .board-head-ident {
  min-width: 0; overflow: hidden;
  max-width: calc((1 - var(--stage-p)) * 60vw);
  max-height: calc((1 - var(--stage-p)) * 160px);
  opacity: calc(1 - var(--stage-p) * 1.8);
}
/* ...and the gap that held the collapsed block off the mark goes with it. At
   p=1 the identity block is a zero-by-zero box, so this gap was 12px of dead
   air between the mark and everything else -- the pill's contents sat visibly
   left-of-centre inside their own band. It also makes src/ui.mjs's
   measurePillHalf true: that function sums brand + the HEADER's gap + actions,
   which is the whole content width only once this inner gap is gone. */
body.page-board .board-head-title { gap: calc((1 - var(--stage-p)) * var(--space-3)); }
body.page-board .board-head h1,
body.page-board .board-head .meta { overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }

/* What sets the condensed pill's height. Nothing here is a page-board layout
   rule in the sense of the ones above -- it is the two surviving controls
   being sized for a floating pill instead of a full-width header.

   The mark was the whole 46px: 30px of tile with 8px of air over and under it,
   wrapped around labels whose own line box is 18px. It is 22px at EVERY
   progress on a page board rather than easing 30 -> 22 with the ramp, because
   src/ui.mjs's measurePillHalf reads '.back-to-index'.offsetWidth and its
   ResizeObserver watches '.board-head-actions' alone: a width that moved with
   the ramp would leave --pill-half measured for a mark the header has already
   left, i.e. a band a few px wider than the contents it is drawn to fit.
   Observing the brand as well would re-measure on every scroll frame, forcing a
   layout inside the ramp and feeding --pill-half's own padding-inline change
   back into the observer that caused it. The cost of the constant is 8px of
   mark in the EXPANDED page-board header, where the mark is not what sets the
   height anyway (the title and thread/id lines are). */
body.page-board .back-to-index { width: 22px; height: 22px; }
/* markSvg writes width/height ATTRIBUTES, which a flex item keeps at its
   intrinsic size unless the box is told otherwise -- without this the 30px
   drawing simply overflows the 22px slot. */
body.page-board .back-to-index svg { width: 100%; height: 100%; }
/* ADR.md entry 42 deleted the round badge that used to sit here between the
   theme control and the state label -- with it gone, the theme control's own
   .mode-toggle chrome (shared with the comment-mode toggle, unchanged by this
   file) is the last thing before the state label, and a hairline is what
   separates them: without a rule between two controls of different kinds the
   pill reads as a label that happens to have a word after it, not one toolbar. */
body.page-board .round-meta { border-left: 1px solid var(--hairline); padding-left: var(--space-3); }
/* ...but not while the slot is empty, which on an awaited page board is exactly
   how it first paints: src/render.mjs leaves the countdown out at render time
   on purpose (a wall-clock figure only src/ui.mjs may compute) and fills it at
   hydrate. Without this the pill opens carrying a divider with nothing after it
   and 24px of air holding the space. */
body.page-board .round-meta:empty { display: none; }

/* --- every other page's header: one bar with a solid ground, which what scrolls passes
   under, so nothing of the bar ever stands over text (ADR 40). It never condenses: over a
   ground as wide as the window a pill would give back nothing. ---

   The ground is a layer of its own because the bar is only as wide as the column. '--doc-w'
   is the window less its scrollbar (measureDocWidth, src/ui.mjs), never '100vw', which counts
   the scrollbar and would scroll the page sideways; the column is centred in what the outline
   leaves, so a layer centred on it meets both edges. It fades out only in the bar's own bottom
   padding: under the bar's words it is solid. */
body:not(.page-board) .board-head { background: none; border-bottom: none; backdrop-filter: none; }
body:not(.page-board) .board-head::after, .send-bar::before {
  content: ""; position: absolute; z-index: -1;
  left: 50%; transform: translateX(-50%); width: calc(var(--doc-w, 100%) - var(--outline-w)); }
body:not(.page-board) .board-head::after { top: 0; bottom: 0;
  background: linear-gradient(to bottom, var(--bg) calc(100% - 8px), var(--bg-fade-0)); }
body:not(.page-board) .board-head-ident { min-width: 0; overflow: hidden; max-width: 60vw; }
body:not(.page-board) .board-head h1,
body:not(.page-board) .board-head .meta { white-space: nowrap; }
@media (max-width: 1439.98px) { body:not(.page-board) .board-head :is(h1, .meta) { overflow: hidden; text-overflow: ellipsis; } }
/* the same divider the page-board rules draw between the theme control and
   the state label, once the state label is showing here too (see the base
   '.round-meta' rule above). */
body:not(.page-board) .round-meta { border-left: 1px solid var(--hairline); padding-left: var(--space-3); }
body:not(.page-board) .round-meta:empty { display: none; }

/* the back-to-top control (ADR.md entry 40), in the questions-left pill's own
   shape -- one visual object for "a pill floating at the bottom of the board",
   deliberately not a second treatment. Two differences it has to have: it is
   'position: fixed' rather than absolute inside .send-bar (the bar is
   display:none on a page board AND in an archive, and this control has to
   outlive both), and it sits bottom-RIGHT, because bottom-CENTRE belongs to a
   page board's Tray.

   Hidden by default and turned on by '.visible' alone, the same single-decider
   idiom as .questions-left-pill -- and for the same reason (QUIRKS.md: the
   'hidden' attribute does nothing against our own stylesheet's display).

   '.visible' is the only part of this control that is still a boolean, and it
   has to be: 'display' has no interpolable midpoint, so something must flip it.
   It flips the instant the artifact leaves zero, and the control is at zero
   opacity there -- the FADE is driven by '--stage-p' like the header pill, over
   the last 40% of the ramp, so the two arrive as one gesture with the
   back-to-top trailing. Ordering it that way is deliberate: the reader is told
   "you are reading" first and offered the way back second. */
.back-to-top { display: none; position: fixed; z-index: 30;
  right: var(--space-5); bottom: var(--space-5);
  background: var(--panel-2); color: var(--ink-2);
  border: 1px solid var(--hairline); border-radius: var(--r-pill); padding: 7px 16px;
  font: inherit; font-size: 12.5px; font-weight: 600; box-shadow: var(--shadow-2);
  cursor: pointer; white-space: nowrap;
  transition: border-color var(--dur) var(--ease), color var(--dur) var(--ease); }
.back-to-top.visible { display: inline-flex; align-items: center; }
body.page-board .back-to-top.visible {
  opacity: clamp(0, (var(--stage-p) - 0.6) * 2.5, 1);
  transform: translateY(calc((1 - var(--stage-p)) * var(--space-2))); }
.back-to-top:hover:not(:disabled) { border-color: var(--hairline-2); color: var(--ink); }

/* --- the outline (src/outline.mjs): every page of a mission, or of a board, left of the
   page being read. '--outline-w' is the room it takes beside the page, 0 where it is a
   drawer (under 1000px, OUTLINE_BESIDE_PX) or there is none; whatever is fixed to the
   window's left edge or centre reads it. It stands beside the shell, never in it, so the
   header, the send bar and the 1100px column keep their places in what is left. --- */
:root { --outline-w: 0px; }
.outline, .outline-open, .outline-shade { display: none; }
body.has-outline .outline { display: flex; flex-direction: column; padding: 14px 12px; background: var(--panel);
  border-right: 1px solid var(--hairline); overflow: hidden; }
.outline a { color: inherit; text-decoration: none; }
.outline button { font: inherit; color: inherit; background: none; border: 0; text-align: left; cursor: pointer; }
.outline ul { margin: 0; padding: 0; list-style: none; }
/* a label wraps between its words alone: a word longer than its line ends in an ellipsis */
.outline-label, .outline-head b { min-width: 0; overflow: hidden; text-overflow: ellipsis; }
.outline-said { position: absolute; width: 1px; height: 1px; overflow: hidden; clip-path: inset(50%); }
.outline small { flex: none; font-size: 12.5px; color: var(--muted); white-space: nowrap; }
.outline-nav { display: flex; flex: 1; flex-direction: column; min-height: 0; }
/* what scrolls, between a head and a Shrink button that stand still; out to the edges, so its
   bar stands at the outline's own and a focus ring is whole */
.outline-list { display: flex; flex: 1; flex-direction: column; gap: 2px; min-height: 0; margin: 0 -12px; padding: 4px 12px; overflow-y: auto; overscroll-behavior: contain; }
.outline-list > * { flex: none; }
.outline-home { display: flex; flex: none; align-items: center; gap: 11px; min-height: 44px; padding: 0 8px; border-radius: 11px;
  font-size: 14.5px; font-weight: 600; }
.outline a.outline-home { color: var(--ink-2); }
.outline-head { flex: none; padding: 8px 10px; }
.outline-head b { display: block; font-size: 17px; line-height: 1.3; font-weight: 700; letter-spacing: -0.018em; }
.outline-state { display: flex; align-items: center; gap: 8px; margin-top: 4px; font-size: 13.5px; color: var(--ink-2); }
.outline-state::before { content: ""; flex: none; width: 9px; height: 9px; border-radius: 50%; background: var(--muted); }
.outline-state[data-state="working"]::before { background: var(--accent); }
.outline-state[data-state="needs-you"]::before { background: var(--ask); }
.outline-state[data-state="released"]::before { background: var(--good); }
.outline-state[data-state="stalled"]::before { background: var(--critical); }
.outline-state em { font-style: normal; color: var(--muted); }
.outline-state em::before { content: "\\00b7"; margin-right: 8px; }
.outline-row { display: grid; grid-template-columns: minmax(0, 1fr) 38px; align-items: center; border-radius: 11px; }
/* the label keeps its longest word whole, and the note beside it wraps first */
.outline-item { display: grid; grid-template-columns: 28px minmax(min-content, 1fr) auto; align-items: center; gap: 10px;
  min-height: 44px; padding: 4px 0 4px 8px; border-radius: 11px; font-size: 15px; font-weight: 500; }
.outline .outline-item small { white-space: normal; text-align: right; }
.outline-row:has(> .is-current) { background: var(--panel-3); }
.outline-item.is-current { font-weight: 600; }
.outline-row:hover, .outline-home:hover, .outline-entry:hover, .outline-part:hover, .outline-shrink:hover { background: var(--panel-3); }
.outline-icon { position: relative; display: grid; place-items: center; width: 28px; height: 28px; border-radius: 8px;
  background: var(--panel-3); color: var(--ink-2); }
:is(.outline-icon, .rounds-mark, .page-mark-icon) .track-ic { width: 16px; height: 16px; stroke-width: 1.8; }
[data-group="go"] > .outline-row .outline-icon { background: var(--go); color: var(--bg); }
[data-group="landing"] > .outline-row .outline-icon { background: var(--land); color: var(--bg); }
.has-waiting:is([data-group="questions"], [data-group="others"]) > .outline-row .outline-icon { background: var(--ask); color: var(--ask-ink); }
.has-waiting:is([data-group="go"], [data-group="landing"]) > .outline-row .outline-icon::after,
.outline-open.has-waiting::after, .outline-entries .outline-entry.is-waiting > .outline-label::after {
  content: ""; display: inline-block; width: 9px; height: 9px; border-radius: 50%; background: var(--ask); }
.has-waiting:is([data-group="go"], [data-group="landing"]) > .outline-row .outline-icon::after {
  position: absolute; top: -3px; right: -3px; box-shadow: 0 0 0 2px var(--panel); }
.outline-entries .outline-entry.is-waiting > .outline-label::after { margin-left: 7px; }
.outline button.outline-fold { display: grid; place-items: center; width: 34px; height: 34px; margin-right: 4px; padding: 0; border-radius: 9px; color: var(--muted); }
.outline-fold:hover { color: var(--ink); }
.outline-fold svg { transition: transform var(--dur) var(--ease); }
.is-open > .outline-row .outline-fold svg { transform: rotate(90deg); }
.only-parts:not(:has(> .outline-row > .is-current)) .outline-fold { display: none; }
.outline-kids { display: none; padding: 2px 0 8px 38px; }
.is-open > .outline-kids { display: block; }
.outline .outline-waiting { padding: 2px 0 4px 38px; }
.outline-entry, .outline button.outline-part { display: flex; align-items: baseline; justify-content: space-between; gap: 10px;
  box-sizing: border-box; width: 100%; min-height: 34px; padding: 6px 10px; border-radius: 9px;
  font-size: 14px; line-height: 1.4; }
.outline a.outline-entry, .outline button.outline-part { color: var(--ink-2); }
.outline a.outline-entry:hover, .outline button.outline-part:hover { color: var(--ink); }
.outline .outline-entry.is-current { color: var(--ink); font-weight: 600; background: var(--panel-3); }
.outline-waiting .outline-entry.is-waiting { margin-top: 2px; background: var(--warning-soft); box-shadow: inset 3px 0 0 var(--ask); font-weight: 600; }
.outline .outline-waiting .outline-entry.is-waiting, .outline-waiting .is-waiting small { color: var(--warning-ink); }
.outline .outline-waiting .outline-entry.is-waiting.is-current { box-shadow: inset 0 0 0 2px var(--ask); }
.outline .outline-later { padding-left: 14px; }
.outline-parts { display: none; }
.outline-row:has(> .is-current) ~ .outline-kids > .outline-parts, .outline-entry.is-current + .outline-parts { display: block; }
.outline .outline-entry.is-current + .outline-parts { padding-left: 10px; }
.outline button.outline-part.is-on { color: var(--ink); font-weight: 600; background: var(--panel-3); }
.outline [data-group="go"] button.outline-part.is-on { background: var(--go-soft); }
.outline [data-group="landing"] button.outline-part.is-on { background: var(--land-soft); }
.outline button.outline-shrink { display: flex; align-items: center; gap: 9px; flex: none; min-height: 44px; margin: 4px 0 -6px; padding: 0 12px;
  border-radius: 11px; font-size: 14px; color: var(--muted); }
.outline button.outline-shrink:hover { color: var(--ink); }
body.readonly .outline-home { display: none; }
@media (min-width: 1000px) {
  body.has-outline { --outline-w: ${OUTLINE_W.wide}px; }
  :root[data-outline="slim"] body.has-outline { --outline-w: ${OUTLINE_W.slim}px; }
  body.has-outline .page-frame { display: grid; grid-template-columns: var(--outline-w) minmax(0, 1fr); }
  .page-frame > .board-shell { width: 100%; min-width: 0; }
  .outline { position: sticky; top: 0; align-self: start; box-sizing: border-box; height: 100vh; }
  :root[data-outline="slim"] .outline { padding-inline: 10px; }
  :root[data-outline="slim"] .outline-list { margin-inline: -10px; padding-inline: 10px; scrollbar-width: none; }
  :root[data-outline="slim"] .outline :is(.outline-label, small, .outline-head, .outline-fold, .outline-kids, .outline-waiting) { display: none; }
  :root[data-outline="slim"] .outline .outline-row, :root[data-outline="slim"] .outline .outline-item { grid-template-columns: minmax(0, 1fr); justify-items: center; }
  :root[data-outline="slim"] .outline .outline-item { padding-inline: 0; }
  :root[data-outline="slim"] .outline :is(.outline-home, .outline-shrink) { justify-content: center; padding-inline: 0; }
  :root[data-outline="slim"] .outline-shrink svg { transform: rotate(180deg); }
  /* The outline's Back to Flow stands right beside the header's mark. */
  body.has-outline .back-to-index { display: none; }
}
/* The two-column cards measure the window, and the outline has taken a part of it. */
@media (min-width: 1000px) and (max-width: 1142px) {
  :root:not([data-outline="slim"]) body.has-outline .question-block, :root:not([data-outline="slim"]) body.has-outline .compare-grid { grid-template-columns: minmax(0, 1fr); }
}
@media (max-width: 999.98px) {
  body.has-outline .outline { position: fixed; z-index: 50; top: 0; bottom: 0; left: 0; box-sizing: border-box; width: min(300px, 86vw);
    padding-top: calc(14px + env(safe-area-inset-top, 0px)); padding-bottom: calc(14px + env(safe-area-inset-bottom, 0px)); padding-left: calc(12px + env(safe-area-inset-left, 0px));
    box-shadow: var(--shadow-2); visibility: hidden; transform: translateX(-102%);
    transition: transform var(--dur) var(--ease), visibility 0s linear var(--dur); }
  body.has-outline .outline.is-drawn { visibility: visible; transform: none; transition: transform var(--dur) var(--ease); }
  .outline.is-drawn ~ .outline-shade { display: block; position: fixed; z-index: 49; inset: 0; background: var(--shade); }
  .outline .outline-shrink { display: none !important; }
  .outline-entry, .outline button.outline-part { min-height: 44px; align-items: center; }
  .outline-row { grid-template-columns: minmax(0, 1fr) 44px; }
  .outline button.outline-fold { width: 44px; height: 44px; margin-right: 0; }
  body.has-outline .outline-open { position: relative; display: inline-flex; align-items: center; gap: 6px; min-height: 32px; padding: 0 13px; cursor: pointer;
    background: var(--panel-2); border: 1px solid var(--hairline); border-radius: var(--r-pill); color: var(--ink-2);
    font: inherit; font-size: 12.5px; font-weight: 600; }
  .outline-open:hover { border-color: var(--hairline-2); color: var(--ink); }
  .outline-open.has-waiting::after { position: absolute; top: -2px; right: -2px; }
}

/* --- the list of rounds (src/rounds-list.mjs): a button in the header, and what it opens, over
   everything of the page; beside it the yellow button back to the round that waits. The two are
   drawn in three places and one shows: under the title;
   on a full-page round among the controls, which stay in the pill; on a phone in a row of its
   own under the header, which scrolls away, and there on a full-page round in the ⋯ menu alone,
   whose item presses the one among the hidden controls. --- */
.rounds-bar { display: flex; flex: none; align-items: center; gap: var(--space-2); }
.rounds-open { display: inline-flex; flex: none; align-items: center; min-height: 28px; padding: 0 12px; font: inherit; font-size: 13px; font-weight: 600; line-height: 1.2;
  white-space: pre; color: var(--ink); background: var(--panel); border: 1px solid var(--hairline-2); border-radius: var(--r-pill);
  transition: border-color var(--dur) var(--ease), background var(--dur) var(--ease); }
.rounds-open::after { content: "\\25BE"; content: "\\25BE" / ""; margin-left: 6px; font-size: 13px; line-height: 1; }
.rounds-open:hover { border-color: var(--muted); }
.rounds-open:focus-visible { outline-offset: -2px; border-radius: var(--r-pill); }
.rounds-back { display: inline-flex; flex: none; align-items: center; min-height: 28px; padding: 0 13px; font-size: 13px; font-weight: 600; line-height: 1.2;
  white-space: nowrap; text-decoration: none; background: var(--ask); border-radius: var(--r-pill); transition: filter var(--dur) var(--ease); }
.rounds-back, .rounds-back:hover { color: var(--ask-ink); }
.rounds-back:hover { filter: brightness(1.06); }
.rounds-back:focus-visible { border-radius: var(--r-pill); }
.rounds-back svg, .rounds-back-short { display: none; }
/* its short words where the whole ones have no room */
@media (max-width: 719.98px) { .rounds-back-whole { display: none; } .rounds-back-short { display: inline; } }
/* On a full-page round the controls give way to the title, by the room the header has: the yellow
   button to its short words, the list's to its number, then the yellow one to its arrow and
   Download round to its icon, which leaves the title what it had before the two buttons came. */
${inHeaderUnder(1200, [['.board-head-actions .rounds-back-whole', 'display: none;'], ['.board-head-actions .rounds-back-short', 'display: inline;']])}
${inHeaderUnder(1080, [['.board-head-actions .rounds-bar:has(.rounds-back:not([hidden])) .rounds-word', VISUALLY_GONE]])}
${inHeaderUnder(1000, [
  ['.board-head-actions .rounds-word', VISUALLY_GONE],
  ['.board-head-actions .rounds-back', 'padding: 0 7px;'],
  ['.board-head-actions .rounds-back svg', 'display: block; width: 14px; height: 14px;'],
  ['.board-head-actions .rounds-back-short', 'display: none;'],
  ['.head-download', 'gap: 0; padding: 7px; font-size: 0;'],
  ['.head-download svg', 'width: 12px; height: 12px;'],
])}
/* the Outline button its icon */
@media (min-width: 561px) and (max-width: 719.98px) {
  body.page-board .board-head-actions:has(.rounds-back:not([hidden])) .outline-open-word { display: none; }
}
.rounds-row, :is(.rounds-open, .rounds-back)[hidden], body:not(.has-rounds) .rounds-bar,
body.page-board .head-under .rounds-bar, body:not(.page-board) .board-head-actions :is(.rounds-bar, .rounds-open, .rounds-back) { display: none; }
.rounds-list { position: fixed; z-index: 35; box-sizing: border-box; width: 600px; max-width: calc(var(--doc-w, 100vw) - var(--outline-w) - 20px); padding: 8px;
  overflow-y: auto; overscroll-behavior: contain; background: var(--panel); border: 1px solid var(--hairline-2); border-radius: var(--r-lg); box-shadow: var(--shadow-2); }
.rounds-list[hidden] { display: none; }
.rounds-list ol { margin: 0; padding: 0; list-style: none; }
.rounds-line { display: grid; grid-template-columns: 30px minmax(0, 1fr) auto; column-gap: 13px; align-items: center; padding: 6px 10px; border-radius: 11px; line-height: 1.4; color: var(--ink); text-decoration: none; }
.rounds-line:hover { color: var(--ink); background: var(--panel-2); }
.rounds-line:focus-visible { outline-offset: -2px; border-radius: 11px; }
.rounds-line.is-current { background: var(--panel-3); }
.rounds-line.is-current.is-owed { background: var(--warning-soft); }
.rounds-mark { display: grid; grid-row: 1 / 3; place-items: center; width: 30px; height: 30px; border-radius: 8px; color: var(--ink-2); background: var(--panel-3); }
.rounds-line.is-current .rounds-mark { background: var(--panel); }
.rounds-line .rounds-mark[data-kind="go"] { color: var(--bg); background: var(--go); }
.rounds-line .rounds-mark[data-kind="landing"] { color: var(--bg); background: var(--land); }
.rounds-line.is-owed .rounds-mark:is([data-kind="questions"], [data-kind="others"]) { color: var(--ask-ink); background: var(--ask); }
.rounds-title, .rounds-said { display: flex; grid-column: 2; align-items: baseline; min-width: 0; white-space: nowrap; }
.rounds-title { gap: 7px; font-size: 15px; font-weight: 600; }
.rounds-name, .rounds-entries { min-width: 0; overflow: hidden; text-overflow: ellipsis; }
.rounds-number { flex: none; font-size: 12.5px; font-weight: 500; color: var(--muted); }
.rounds-said { font-size: 14px; color: var(--muted); }
.rounds-said:has(> .rounds-tick) { color: var(--good); }
.is-owed .rounds-said { color: var(--warning-ink); }
.rounds-tick { flex: none; align-self: center; height: 12px; margin-right: 5px; line-height: 0; }
.rounds-more { flex: none; margin-left: 0.3em; }
.rounds-here { flex: none; white-space: pre; }
.rounds-here[hidden] { display: none; }
.rounds-day { grid-area: 1 / 3 / 3; font-size: 13.5px; white-space: nowrap; color: var(--muted); }
.rounds-line.is-current .rounds-day { color: var(--ink-2); }

/* A page's own mark, the blue flag of a go page and the violet merge of a landing. A named
   round draws its own; the header shows it for a round only read as one (src/render.mjs). */
.page-mark { display: none; align-items: center; gap: 8px; font-size: 13.5px; font-weight: 600; white-space: nowrap; }
.page-mark[data-page="go"] { color: var(--go); }
.page-mark[data-page="landing"] { color: var(--land); }
.page-mark-icon { display: grid; place-items: center; width: 26px; height: 26px; border-radius: 8px; background: currentColor; }
.page-mark-icon svg { color: var(--bg); }
.board-head-ident .page-mark { float: left; min-height: 32px; margin-right: 12px; }
body[data-round-read="go"] .board-head-ident .page-mark[data-page="go"],
body[data-round-read="landing"] .board-head-ident .page-mark[data-page="landing"] { display: inline-flex; }

/* --- width: one centred column for a round's cards, its title and meta line ---
   '.board-shell' runs as wide as the window (up to 2560px). Under 1440px the
   cards take the shell's width, every rendered block with them (a stage, a
   diagram, a compare, a rendered-variant card, at top level and in a
   question's context), and prose keeps a measure: each element a reader reads
   as lines carries 'max-width: var(--prose)', resolved in its OWN font, so a
   prompt and a paragraph each hold their own. That is why an option's label
   and description carry it themselves rather than inheriting their card's.
   The option card and a variant's label row carry it too: a pick is then not
   a window-wide button with its words at one end (a card carrying a preview
   is the one exception, below), and a variant's label, an inline span on
   which 'max-width' does nothing, wraps at its row's measure. A table or a
   code fence inside markdown is not prose here and keeps the full width.

   Under 1440px '--prose' is '--column-1120', the widest line the old 1120px
   column gave a block's prose (the column less its gutters, the card's
   padding and its border), so a line set straight in a block keeps its old
   length while a window between 1120 and 1440 widens the rendered blocks.
   From 1440px the column is 1100px and '--prose' binds nothing: text fills
   its card, and long text splits into two columns instead.

   The comment list and form are held only on an ordinary board's own blocks:
   a page board's Tray already sets its own width (640px, '.page-comments'),
   and the Lens adopts the form into a dialog outside '.blocks'. */
:root { --column-1120: calc(1120px - 4 * var(--space-5) - 2px); --prose: var(--column-1120); }
.md-content p, .md-content ul, .md-content ol, .md-content blockquote,
.md-content h1, .md-content h2, .md-content h3, .md-content h4, .md-content h5, .md-content h6,
.question-prompt, .card-choice, .variant-label, .opt-label, .opt-desc, .rank-list, .answer-textarea, .note-field, .resolve-error,
body:not(.page-board) .blocks .comment-list { max-width: var(--prose); }
.card-title, .card-summary, .question-picks { max-width: var(--prose); }
/* An option's preview image or code is rendered content, not prose, so a
   choice carrying one is held to the old column's width rather than the
   reading measure; its label and description still hold their own measure.
   From 1440px the options column, half the card, is narrower than that and
   bounds the preview first. */
.card-choice:has(.opt-preview) { max-width: var(--column-1120); }
@media (min-width: 1440px) {
  :root { --prose: none; --round-column: 1100px; }
  /* One column, centred. From 1440px every card on a board page (text,
     question, compare, stage, diagram, evidence) is 1100px wide, centred on
     the window, and the space either side of it is plain page. One width for
     every card keeps the page from reading ragged; centring it puts the page
     where the eye already is on a wide screen. Long lines are the price, and
     long text splitting into two columns (below) keeps most of them short.
     '.blocks' is the column every top-level card stretches across, and the
     send bar under it keeps the same edges. A page board is one artifact
     filling the window and keeps no column. */
  body:not(.page-board) .blocks, body:not(.page-board) .send-bar { max-width: var(--round-column); margin-inline: auto; }
  /* The board's title and meta line sit in the same column. The header stays
     the shell's width, so its mark, its controls and its ground keep their places; the title's block alone moves, by a margin that
     carries it from the mark to the column's left edge. '100cqw' is the
     header's width, so the margin needs no measuring script; the 30px is the
     mark's own width (.back-to-index), and an archive or a page with the outline
     beside it, which hide the mark and so the gap after it, take the margin
     without either.
     The home page's top bar shares the header's classes and holds no round,
     so its title stays beside the mark with the view tabs after it. */
  body:not(.page-board):not(.home-page) .board-head { container-type: inline-size; }
  body:not(.page-board):not(.home-page) .board-head-ident {
    width: var(--round-column); max-width: var(--round-column);
    margin-left: max(0px, (100cqw - var(--round-column)) / 2 - 30px - var(--space-3)); }
  body:is(.readonly, .has-outline):not(.page-board):not(.home-page) .board-head-ident {
    margin-left: max(0px, (100cqw - var(--round-column)) / 2); }
  /* A question's options take the card's left half, never under 523px (the
     options column the old 1120px column gave a question beside a panel: the
     1100px card's half, with this 20px gap), its note and the Defer row on the
     note's label sit under them at exactly their width, and its context panel
     takes the right half beside both. The note row is the flexible one: a
     context panel taller than options and note together grows that row, and
     the note, aligned to its top, stays right under the options instead of
     drifting down the card. A question with no panel takes the same columns
     with the second left empty, so every question's options read at one
     width. A rendered-variant question, and one carrying a stage in its
     context, keeps one full-width column with its context over its options
     (ADR.md entry 26). src/render.mjs marks a question that takes the columns
     '.question-split', kept beside '.question-block' so these rules outrank
     the one-column '.question-block:not(:has(...))' above. */
  .question-block.question-split { column-gap: 20px;
    grid-template-columns: minmax(523px, 1fr) minmax(0, 1fr); grid-template-rows: auto auto 1fr auto; }
  .question-block.question-split > .question-main { grid-column: 1; grid-row: 2; }
  .question-block.question-split > .question-context { grid-column: 2; grid-row: 2 / 4; }
  .question-block.question-split > .note-field { grid-column: 1; grid-row: 3; }
  .question-block.question-split > .card-details { grid-row: 4; }
  /* The panel's tables at their natural width: stretched across half the
     card, a two-column table's cells sat far apart. */
  .question-context .md-content table { width: auto; }
  /* Long text flows into two columns, each half the card. Long means the
     fold marked it and it overflowed its clip of about ten lines (src/ui.mjs
     drops the fold, and its control, from text that fits), and it is open: a
     folded preview, and short text, stay one column. Text holding a table,
     code or a diagram stays one column too, as each of those takes the card's
     width, and so does the card's summary, a '.md-content' of its own. One
     ':not()' each, never a comma list inside one: test/check-pure.mjs's
     cascade resolver splits a selector at every comma. A heading never ends a
     column. */
  .markdown-block:not(.folded):has(> .fold-toggle) > .md-content:not(.card-summary):not(:has(table)):not(:has(pre)):not(:has(.mermaid)) {
    columns: 2; column-gap: var(--space-6); }
  .md-content h1, .md-content h2, .md-content h3, .md-content h4, .md-content h5, .md-content h6 { break-after: avoid; }
  /* A diagram narrower than its panel sits in the panel's middle rather than
     against its left edge. */
  pre.mermaid > svg { display: block; margin-inline: auto; }
}

/* --- responsive: the board is a laptop surface first, but it has to survive a
   phone-width window without a horizontal scrollbar or a two-column squeeze --- */
/* Clear of a phone's notch and home indicator ('viewport-fit=cover'); every
   inset is 0 elsewhere. */
body { padding-left: env(safe-area-inset-left, 0px); padding-right: env(safe-area-inset-right, 0px); }
body.page-board .board-head { margin-left: env(safe-area-inset-left, 0px); margin-right: env(safe-area-inset-right, 0px); }
.send-bar { padding-bottom: calc(var(--space-4) + env(safe-area-inset-bottom, 0px)); }
.back-to-top { margin-right: env(safe-area-inset-right, 0px); margin-bottom: env(safe-area-inset-bottom, 0px); }
@media (max-width: 860px) {
  .question-block { grid-template-columns: minmax(0, 1fr); }
  .compare-grid { grid-template-columns: minmax(0, 1fr); }
}
@media (max-width: 560px) {
  .board-shell { padding-left: var(--space-4); padding-right: var(--space-4); }
  .round.round-named { margin-inline: calc(-1 * var(--space-4)); }
  .round-label { border-radius: var(--r-md); }

  .send-bar { flex-wrap: wrap; padding-top: var(--space-2); }
  .round-countdown.visible { display: none; }
  .send-status { width: 100%; margin-bottom: var(--space-2); }
  .send-status:empty { display: none; }
  .btn-send, .btn-discuss { flex: 1; min-height: 44px; white-space: nowrap; }
  .questions-left-pill, .back-to-top { min-height: 44px; }

  .block { overflow-wrap: break-word; }
  .card-head { flex-wrap: wrap; }
  .card-head > .card-status { align-self: center; }
  .card-title, .question-prompt, .opt-main, .opt-label, .variant-label, .compare-label { overflow-wrap: anywhere; }
  .opt-main { max-width: 100%; }
  .compare-grid, .options-variants { grid-template-columns: minmax(0, 1fr); }
  .compare-side, .variant-card { min-width: 0; padding-left: var(--space-3); padding-right: var(--space-3); }
  .md-content th, .md-content td { overflow-wrap: normal; }
  .comment-btn { min-height: 44px; min-width: 44px; }
  .stage-fold-toggle, .fold-toggle, .card-details > summary, .btn-defer { min-height: 44px; }
  .strip-before > summary { min-height: 44px; }
  .copy-btn { width: 44px; height: 44px; margin: 0; }
  .fence-lang::before { left: 14px; right: auto; }
  .fence-lang pre { padding-top: 28px; }
  /* one row, the numbers alone: a phone keeps its height for the screen */
  .strip-viewing .strip-bar { gap: var(--space-2); }
  .strip-nav { gap: 0; }
  .strip-step { width: 44px; height: 44px; }
  .strip-at { min-width: 4em; }
  .strip-jump, .strip-jump:not(.strip-jump-chip) { width: auto; min-width: 44px; min-height: 44px; padding: 0 8px;
    justify-content: center; align-items: center; font-size: 13px; }
  .strip-jump-thumb { display: none; }
  .fold-toggle { margin-top: 0; }
  .card-details { margin-top: var(--space-1); }
  .card-details > summary { min-width: 44px; }
  .btn-defer { min-width: 44px; padding: 0 14px; }
  .pull-out { width: 44px; height: 44px; }
  body:not(.full-size) .strip-shot .html-block:has(> .stage-wrap > .html-stage[data-kit]) > .card-head { min-height: 44px; padding-right: 52px; }
  body:not(.full-size) .strip-before .html-block:not(:has(> .card-head)):has(> .stage-wrap > .html-stage[data-kit]) { padding-top: 52px; }
  .mermaid-block > .stage-wrap { padding-top: 56px; }
  .pull-out-note { right: 60px; max-width: calc(100% - 76px); min-height: 44px; }
  .stage-scrolls .pull-out-note { right: calc(60px + var(--stage-scrollbar-w, 0px)); }
  .answer-textarea, .note-field textarea, .comment-form input[type=text], .search-input,
  .pomodoro-field input[type="number"], .pomodoro-field select { font-size: 16px; }
  .comment-form input[type=text], .comment-acts button { min-height: 44px; min-width: 44px; }
  .comment-delete { top: 0; right: 0; width: 44px; height: 44px; }
  /* a press past its edge is still on it: src/ui.mjs's pinPressed gives a shared one to the nearest */
  .anchor-pin::before { content: ""; position: absolute; inset: -13px; transform: translate(var(--press-x, 0px), var(--press-y, 0px)); }
  .comment-anchor[role="button"] { position: relative; }
  .comment-anchor[role="button"]::before { content: ""; position: absolute; inset: -15px -8px; }
  .comment-item.comment-pending { min-height: 44px; padding-right: 48px; }
  .thumb-row .thumb-remove { top: 0; right: 0; width: 44px; height: 44px; min-height: 0; padding: 13px; background-clip: content-box; }
  .rank-list li { gap: var(--space-2); padding-left: 10px; padding-right: 10px; }
  .rank-move { width: 44px; height: 44px; }

  .page-comments { width: calc(100vw - 2 * var(--space-2)); }
  .page-send-bar { gap: var(--space-2); }
  .page-comment-hint { flex-basis: 100%; }
  body.page-board .html-stage { height: 100dvh; max-height: 100dvh; }
  .lens-btn { min-width: 44px; min-height: 44px; }

  .pomodoro-widget, .pomodoro-settings { position: static; }
  .pomodoro-widget { margin-right: auto; }
  .pomodoro-switch { position: relative; width: 44px; height: 44px; padding: 0 4px; background: none; border-color: transparent; }
  .pomodoro-switch::before { content: ""; position: absolute; inset: 10px 1px; border: 1px solid var(--hairline);
    border-radius: var(--r-pill); background: var(--panel-2); }
  .pomodoro-switch[aria-checked="true"] { background: none; border-color: transparent; }
  .pomodoro-switch[aria-checked="true"]::before { border-color: var(--accent); background: var(--accent-soft); }
  .pomodoro-switch-knob { position: relative; }
  .pomodoro-ctl-group { height: 46px; }
  .pomodoro-ctl { width: 44px; }
  .pomodoro-settings-summary { width: 44px; height: 44px; }
  .pomodoro-settings-form { left: 0; right: 0; }
  .pomodoro-field, .pomodoro-btn { min-height: 44px; }
  .pomodoro-field { font-size: 14px; }
  .pomodoro-field-check { justify-content: space-between; }
  .pomodoro-field input[type="checkbox"] { width: 20px; height: 20px; }
  .pomodoro-field input[type="number"] { width: 96px; height: 44px; }
  .pomodoro-field select { max-width: 60%; height: 44px; }

  .mission-line, .thread-item { grid-template-columns: minmax(0, 1fr) auto; gap: 6px 12px; padding: 10px 14px; }
  .line-main { grid-column: 1 / -1; }
  .mission-line-title, .thread-title { white-space: normal; overflow-wrap: anywhere; display: -webkit-box; -webkit-box-orient: vertical; -webkit-line-clamp: 2; }
  .mission-line .line-pages { grid-column: 1; justify-content: flex-start; }
  .mission-line .line-state { grid-column: 2; }
  .thread-item .thread-updated { position: absolute; right: 14px; bottom: 10px; }
  .thread-item .line-sub { padding-right: 120px; }
  .line-match-text { white-space: normal; overflow-wrap: anywhere; display: -webkit-box; -webkit-box-orient: vertical; -webkit-line-clamp: 3; }
  a.line-match { min-height: 44px; padding: 9px 0; align-items: baseline; }
  .thread-id { display: none; }
  .mission-pr { position: relative; }
  .mission-pr::before { content: ""; position: absolute; z-index: 1; inset: -12px 0; }
  /* The condense is suppressed below this breakpoint: '--pill-half' is measured
     as one single-row header (src/ui.mjs's measurePillHalf), and here an artifact's
     header slides away instead. '!important' is load-bearing: applyStageProgress
     (src/ui.mjs) writes '--stage-p' as an INLINE style on <body>, which outranks
     a plain stylesheet rule, and every condense rule reads '--stage-p', so
     pinning the one variable switches all of them off. */
  body { --stage-p: 0 !important; }
}

/* --- a mission's front page (src/front-page.mjs): one column, no boxes round its parts. The
   widths are the page's own, not the window's, so the outline beside it may take its share.
   The plan wears one dark ground in both themes (planPalette). --- */
#front-view { max-width: 1100px; margin-inline: auto; }
.front-page { container-type: inline-size; padding-top: var(--space-5); }
.front-part:empty { display: none; }
.front-part + .front-part, .front-session { margin-top: var(--space-6); }
.front-title { margin: 0; max-width: 24ch; font-size: 38px; font-weight: 700; line-height: 1.12; letter-spacing: -0.026em; color: var(--ink); text-wrap: balance; overflow-wrap: anywhere; }
.front-ident { display: flex; flex-wrap: wrap; align-items: center; gap: 6px 14px; margin: 14px 0 0; font-size: 14px; line-height: 20px; color: var(--muted); overflow-wrap: anywhere; }
.front-state { padding: 3px 12px; border-radius: var(--r-pill); font-weight: 600; color: var(--ink-2); background: var(--panel-3); }
.front-state[data-state="needs-you"] { color: var(--warning-ink); background: var(--warning-soft); }
.front-state[data-state="working"] { color: var(--accent); background: var(--accent-soft); }
.front-state[data-state="stalled"] { color: var(--critical); background: var(--critical-soft); }
.front-lead { margin: 14px 0 0; max-width: 62ch; font-size: 18px; line-height: 1.5; color: var(--ink-2); overflow-wrap: anywhere; }
.front-hd { margin: 0 0 14px; font-size: 21px; font-weight: 700; line-height: 1.25; letter-spacing: -0.018em; color: var(--ink); }
.front-hd small { margin-left: 8px; font-size: 14px; font-weight: 500; letter-spacing: 0; color: var(--muted); }
.front-alerts { display: grid; gap: 8px; margin: 0; padding: 0; list-style: none; }
.front-alerts li { padding: 12px 16px; border-radius: var(--r-lg); font-size: 15px; font-weight: 600; line-height: 1.45; color: var(--warning-ink); background: var(--warning-soft); overflow-wrap: anywhere; }
.front-alerts li:has(.front-btn) { display: flex; flex-wrap: wrap; align-items: center; gap: 8px 14px; }
.front-now { display: grid; grid-template-columns: repeat(auto-fit, minmax(min(300px, 100%), 1fr)); gap: 18px 40px; margin: 0; }
.front-now dt { font-size: 14px; font-weight: 600; line-height: 20px; color: var(--muted); }
.front-now dd { margin: 2px 0 0; font-size: 16px; line-height: 1.5; color: var(--ink); overflow-wrap: anywhere; }

.front-steps { display: grid; grid-template-columns: repeat(auto-fill, minmax(148px, 1fr)); gap: 26px 16px; margin: 0; padding: 0; list-style: none; }
.front-steps li { position: relative; min-width: 0; }
.front-steps li:not(:last-child)::before { content: ""; position: absolute; top: 21px; left: 52px; right: 0; height: 2px; background: var(--hairline-2); }
.front-steps li[data-reads="done"]:not(:last-child)::before { background: var(--good); }
.front-steps .track-stop, .front-steps .track-stop.track-current { width: 44px; height: 44px; }
.front-steps .track-stop .track-ic { width: 18px; height: 18px; }
.front-steps [aria-current] .track-stop { box-shadow: 0 0 0 4px var(--accent-soft); }
.front-steps [aria-current][data-reads="you"] .track-stop { box-shadow: 0 0 0 4px var(--warning-soft); }
.front-step-what { margin-top: 10px; font-size: 14px; line-height: 1.45; color: var(--ink-2); overflow-wrap: anywhere; }
.front-step-what > small, .front-step-what > b, .front-step-reason, .front-step-wait { display: block; }
.front-step-what > small { font-size: 13px; font-weight: 600; color: var(--muted); }
.front-steps li[data-reads="you"] small { color: var(--warning); }
.front-step-what > b { font-size: 15.5px; font-weight: 600; line-height: 1.35; color: var(--ink); }
.front-steps li[data-reads="done"] b { font-weight: 500; color: var(--ink-2); }
.front-step-wait.is-broken { color: var(--critical); }
.front-step-wait a, .front-step-open { color: var(--accent); }
.front-step-open { display: inline-block; padding: 4px 0; font-weight: 600; }
.front-step-what .mission-pr { margin-top: 6px; }
.front-said { position: absolute; width: 1px; height: 1px; overflow: hidden; clip-path: inset(50%); white-space: nowrap; }

.front-phase { display: grid; grid-auto-flow: column; grid-auto-columns: minmax(0, 1fr); gap: 16px; margin: 0; padding: 0; list-style: none; }
.front-phase i { display: block; height: 8px; margin-bottom: 10px; border-radius: var(--r-pill); background: var(--panel-3); }
.front-phase [data-mark="done"] i { background: var(--good); }
.front-phase [data-mark="lit"] i { background: var(--accent); }
.front-phase b, .front-phase small { display: block; font-size: 15.5px; font-weight: 600; line-height: 1.35; color: var(--ink); }
.front-phase small { margin-top: 2px; font-size: 13px; font-weight: 500; color: var(--muted); }
.front-phase [data-mark="to-come"] b { font-weight: 500; color: var(--muted); }

.front-plan { ${Object.entries(planPalette).map(([name, value]) => `${name}: ${value};`).join(' ')} }
.front-plan { padding: 26px 30px 30px; border-radius: 20px; color: var(--ink); background-color: var(--bg);
  background-image: linear-gradient(var(--grid-line) 1px, transparent 1px), linear-gradient(90deg, var(--grid-line) 1px, transparent 1px); background-size: 28px 28px; }
.front-plan-head { display: flex; flex-wrap: wrap; align-items: center; justify-content: space-between; gap: 14px 24px; }
.front-plan h3 { margin: 0; font-size: 23px; font-weight: 700; line-height: 1.25; letter-spacing: -0.02em; }
.front-plan p { margin: 4px 0 0; font-size: 14.5px; line-height: 1.45; color: var(--muted); }
.front-open { display: inline-flex; align-items: center; gap: 8px; min-height: 44px; padding: 0 16px; border-radius: 12px; font-size: 15px; font-weight: 600; text-decoration: none; color: var(--ink); background: var(--node); }
.front-open:hover { background: var(--node-changed); }
.front-open svg { flex: none; width: 16px; height: 16px; }
.front-graph { margin-top: 18px; overflow-x: auto; }
${fadingEdges('.front-graph')}
.front-graph pre { margin: 0; font: 13.5px/1.65 ui-monospace, "SF Mono", Menlo, monospace; color: var(--ink-2); white-space: pre-wrap; overflow-wrap: anywhere; }
.front-graph[data-drawn] pre { display: none; }
.front-graph svg { display: block; height: auto; margin: 0 auto; font-family: Inter, system-ui, sans-serif; }
.front-graph foreignObject { overflow: visible; }
/* measured outside its place, in the engine's own holder: a node widens for a long word */
:is(.front-graph, [id^="dfront-graph"], [id^="dcb-kit-diagram"], [id^="dcb-stage-diagram"]) foreignObject div[style*="break-spaces"] { max-width: none !important; }
.front-graph foreignObject p { margin: 0; font-size: inherit; line-height: inherit; color: inherit; }
.front-graph .node rect { rx: 13px; ry: 13px; }
.front-graph .node :is(rect, polygon, path, circle) { stroke: var(--node) !important; }
.front-graph .node.new :is(rect, polygon, path, circle) { fill: var(--accent) !important; stroke: var(--accent) !important; }
.front-graph .node.new :is(.nodeLabel, .nodeLabel p) { color: var(--accent-ink) !important; }
.front-graph .node.changed :is(rect, polygon, path, circle) { fill: var(--node-changed) !important; stroke: var(--accent) !important; }
.front-graph .node.removed :is(rect, polygon, path, circle) { fill: var(--bg) !important; stroke: var(--critical) !important; stroke-width: 2px !important; stroke-dasharray: 7 5 !important; }
.front-graph .node.stop :is(rect, polygon, path, circle) { fill: var(--node-stop) !important; stroke: var(--warning) !important; }
.front-graph :is(.flowchart-link, .edgePaths path) { stroke-width: 2px !important; }

.front-cards { display: grid; grid-template-columns: repeat(auto-fit, minmax(min(320px, 100%), 1fr)); gap: 14px; }
.front-card { display: grid; grid-template-columns: 38px minmax(0, 1fr) 18px; gap: 14px; align-items: center; padding: 18px 20px; border-radius: 18px; text-decoration: none; color: var(--ink); background: var(--panel-3); }
.front-card:hover { background: var(--accent-soft); }
.front-card svg { width: 18px; height: 18px; }
.front-card-icon { display: grid; place-items: center; width: 38px; height: 38px; border-radius: 11px; color: var(--panel); background: var(--accent); }
.front-card[data-card="go"] .front-card-icon { background: var(--go); }
.front-card[data-card="landing"] .front-card-icon { background: var(--land); }
.front-card[data-card="question"] .front-card-icon { background: var(--warning); }
.front-card b { display: block; font-size: 16.5px; font-weight: 600; line-height: 1.35; }
.front-card small { display: block; margin-top: 2px; font-size: 14.5px; line-height: 1.4; color: var(--ink-2); overflow-wrap: anywhere; }
.front-prs { display: grid; gap: 10px; margin: 0; padding: 0; list-style: none; }
.front-prs li { display: flex; flex-wrap: wrap; align-items: center; gap: 6px 12px; font-size: 15px; line-height: 1.4; color: var(--ink-2); }
.front-prs li[data-state="red"] > span:last-child { font-weight: 600; color: var(--critical); }
.front-prs .mission-pr { height: 28px; padding: 0 12px; font-size: 14px; line-height: 20px; }

.front-act { display: flex; flex-wrap: wrap; align-items: center; gap: 10px 14px; }
.front-act + *, .front-order + * { margin-top: 12px; }
.front-act p, .front-order { margin: 0; font-size: 15px; line-height: 1.5; color: var(--ink-2); }
.front-btn { min-height: 44px; padding: 0 18px; border: 0; border-radius: 12px; font: inherit; font-size: 15px; font-weight: 600; cursor: pointer; color: var(--ink); background: var(--panel-3); }
.front-btn:hover:not(:disabled) { background: var(--accent-soft); }
.front-btn:disabled { opacity: 0.5; cursor: default; }
.front-btn.is-primary { color: var(--accent-ink); background: var(--accent); }
.front-btn.is-primary:hover:not(:disabled) { background: var(--accent-hi); }
.front-btn.is-danger { color: var(--critical); background: var(--critical-soft); }
.front-comment { display: grid; justify-items: start; gap: 8px; margin-top: 18px; }
.front-comment[hidden], .front-session[hidden] { display: none; }
.front-comment label { font-size: 14px; font-weight: 600; color: var(--muted); }
.front-comment textarea { box-sizing: border-box; width: 100%; max-width: 640px; padding: 12px 14px; border: 1px solid var(--hairline-2); border-radius: 12px; font: inherit; font-size: 16px; line-height: 1.5; color: var(--ink); background: var(--panel); resize: vertical; }
:is(.front-page a, .front-btn, .front-comment textarea):focus-visible { outline: none; box-shadow: var(--ring); }
.front-plan .front-open:focus-visible, .front-graph:focus-visible { outline: 2px solid var(--accent); outline-offset: 2px; }
@container (max-width: 620px) {
  .front-title { font-size: 30px; }
  .front-lead { font-size: 17px; }
  .front-steps { grid-template-columns: minmax(0, 1fr); gap: 18px; }
  .front-steps li { display: grid; grid-template-columns: 44px minmax(0, 1fr); gap: 14px; }
  .front-steps li:not(:last-child)::before { top: 48px; bottom: -14px; left: 21px; right: auto; width: 2px; height: auto; }
  .front-step-what { margin-top: 0; }
  .front-phase { gap: 10px; }
  .front-phase b { font-size: 14px; }
  .front-plan { padding: 18px 16px 22px; }
  .front-prs .mission-pr { min-height: 32px; }
}

/* --- the phone header (ADR.md entries 40, 59, 152, 176): at 560px and under
   the bar is one row, solid over what scrolls under it: the mark, the
   Outline button, a round page's title and state line or a home view's Flow
   and Boards switch with its counts, and ⋯, which holds the bar's other
   controls. Over an artifact that fills the window the title slides away as it
   scrolls and the buttons float. Wider, the state line draws nowhere, and ⋯ on
   a named page alone. --- */
.head-round, .corner-more { display: none; }
.head-round-state::before { content: "·"; padding: 0 5px; }
.head-round-state:empty { display: none; }
.corner-menu { z-index: 41; display: flex; flex-direction: column; padding: 4px; pointer-events: auto;
  background: var(--panel); border: 1px solid var(--hairline); border-radius: var(--r-lg); box-shadow: var(--shadow-2); }
.corner-menu[hidden], .corner-menu .corner-item[hidden] { display: none; }
.corner-menu .corner-item { display: flex; align-items: center; gap: 10px; width: 100%; min-height: 44px; margin: 0;
  padding: 0 12px; font: inherit; font-size: 14px; font-weight: 500; line-height: 1.3; letter-spacing: 0;
  text-align: left; color: var(--ink); background: none; border: 0; border-radius: var(--r-md); cursor: pointer; }
.corner-menu .corner-item:hover, .corner-menu .corner-item:focus-visible { background: var(--panel-2); }
.corner-menu .corner-item:disabled { opacity: 0.5; cursor: default; background: none; }
.corner-menu .corner-item svg { flex: none; width: 16px; height: 16px; color: var(--ink-2); }
.corner-menu .corner-item[aria-checked="true"], .corner-menu .corner-item[aria-checked="true"] svg { color: var(--accent); }
.corner-menu .corner-item[aria-checked="true"]::after { content: "On"; margin-left: auto; font-size: 12px; font-weight: 600; }
.corner-item-label { flex: none; }
.corner-id-value { min-width: 0; margin-left: auto; overflow: hidden; text-overflow: ellipsis; white-space: nowrap;
  color: var(--muted); font: 12px ui-monospace, "SF Mono", Menlo, monospace; }
.corner-sep { height: 1px; margin: 4px 8px; background: var(--hairline); }
.corner-round { display: none; padding: 9px 12px; font-size: 13px; line-height: 1.4; color: var(--muted); overflow-wrap: anywhere; }

/* a named page's header has the board's title and its buttons: what tells one round or
   session from another stands in ⋯, at every width */
body[data-round-page] .board-head .meta, body[data-round-page] .board-head .head-round { display: none; }
body[data-round-page] .corner-more, body[data-round-page] .corner-round { display: block; }
@media (width > 560px) {
  body[data-round-page] .board-head-actions { margin-left: auto; }
  .corner-more { position: relative; flex: none; }
  .corner-more-btn { display: inline-flex; padding: 5px; color: var(--ink-2); background: var(--panel-2); border: 1px solid var(--hairline); border-radius: var(--r-pill); }
  .corner-more-btn:hover, .corner-more-btn[aria-expanded="true"] { color: var(--ink); border-color: var(--hairline-2); }
  .corner-menu { position: absolute; top: calc(100% + 8px); right: 0; width: 320px; }
  /* the buttons these press stand beside it */
  .corner-menu .corner-item[data-proxy] { display: none; }
}
@media (max-width: 560px) {
  .head-under .rounds-bar { display: none; }
  body.has-rounds:not(.page-board) .rounds-row { display: flex; margin-bottom: var(--space-3); }
  .rounds-row :is(.rounds-open, .rounds-back) { min-height: 44px; padding: 0 15px; font-size: 14.5px; }
  .rounds-line { padding-inline: 9px; }
  :root { --head-clear: 64px; }
  :root:has(> body.home-page) { --head-clear: 100px; }
  /* a flip lands on the page's top, its title and state line in view */
  body:not(.home-page) .round { scroll-margin-top: 100vh; }
  body:not(.home-page) .board-head {
    display: block; min-height: calc(60px + env(safe-area-inset-top, 0px)); margin-bottom: var(--space-3);
    padding: calc(var(--space-3) + env(safe-area-inset-top, 0px)) 44px var(--space-2);
    background: none; backdrop-filter: none; }
  body.page-board .board-head { padding-left: 60px; padding-right: 60px; }
  body.page-board .board-head::after { transition: opacity var(--dur) var(--ease); }
  body.page-board.stage-scrolled .board-head::after { opacity: 0; }
  body:not(.home-page) .board-head-title { display: block; pointer-events: none; }
  body:not(.home-page) .board-head-ident { max-width: none; max-height: none; opacity: 1; }
  body.page-board .board-head-ident { transition: transform var(--dur) var(--ease), opacity var(--dur) var(--ease); }
  body.page-board.stage-scrolled .board-head-ident { transform: translateY(calc(-100% - var(--space-3))); opacity: 0; }
  body:not(.home-page) .board-head h1 {
    display: -webkit-box; -webkit-box-orient: vertical; -webkit-line-clamp: 2; overflow: hidden;
    white-space: normal; overflow-wrap: anywhere; font-size: 17px; line-height: 1.3; }
  body:not(.page-board):not(.home-page) .board-head h1 { -webkit-line-clamp: 1; }
  .send-bar .questions-left-pill.visible { display: none; }
  body:not(.home-page) .board-head .meta { display: none; }
  body:not(.home-page) .head-round { display: flex; min-width: 0; margin-top: 2px;
    color: var(--muted); font-size: 12px; line-height: 18px; white-space: nowrap; }
  .head-round-label { min-width: 0; overflow: hidden; text-overflow: ellipsis; }
  .head-round-state { flex: none; }
  .board-head-actions { position: absolute; top: 0; right: 0; width: 1px; height: 1px; overflow: hidden; visibility: hidden; }
  body:not(.home-page) .round-chips { display: none; }
  body:not(.home-page):not(.page-board) .readonly-banner { margin-top: var(--space-2); margin-right: 44px; }
  body.has-outline:not(.page-board) .readonly-banner { margin-left: 44px; }

  body:not(.readonly) .back-to-index, .corner-more-btn {
    position: fixed; z-index: 40; top: 8px; width: 44px; height: 44px; margin-top: env(safe-area-inset-top, 0px);
    display: inline-flex; align-items: center; justify-content: center; padding: 0; opacity: 1; pointer-events: auto;
    color: var(--ink-2); background: var(--panel); border: 1px solid var(--hairline); border-radius: var(--r-pill);
    box-shadow: var(--shadow-1); }
  .back-to-index { left: 8px; margin-left: env(safe-area-inset-left, 0px); }
  .back-to-index svg, body.page-board .back-to-index svg { width: 26px; height: 26px; }
  body.has-outline .outline-open { visibility: visible; position: fixed; z-index: 40; top: 8px; left: 60px; width: 44px; height: 44px;
    margin-top: env(safe-area-inset-top, 0px); margin-left: env(safe-area-inset-left, 0px); justify-content: center; padding: 0;
    pointer-events: auto; background: var(--panel); box-shadow: var(--shadow-1); }
  body.has-outline.readonly .outline-open { left: 8px; }
  .outline-open-word { display: none; }
  .board-head-ident .page-mark { font-size: 0; gap: 0; margin-right: 10px; }
  body.has-outline:not(.readonly):not(.home-page) .board-head { padding-left: 96px; }
  body.has-outline.page-board:not(.readonly) .board-head { padding-left: 112px; }
  body.home-page.has-outline .board-head { padding-left: 96px; }
  .corner-more { display: block; }
  .corner-more-btn { right: 8px; margin-right: env(safe-area-inset-right, 0px); cursor: pointer; }
  .corner-more-btn[aria-expanded="true"] { color: var(--ink); border-color: var(--hairline-2); }
  .corner-menu { position: fixed; top: 60px; right: 8px; width: 248px; max-width: calc(100vw - 16px);
    margin-top: env(safe-area-inset-top, 0px); margin-right: env(safe-area-inset-right, 0px); }

  body.home-page .board-head { display: block; margin-bottom: var(--space-3);
    padding: calc(8px + env(safe-area-inset-top, 0px)) 44px var(--space-2); }
  body.home-page .board-head-title { flex-wrap: wrap; gap: var(--space-2) 0; }
  body.home-page .board-head-actions { margin-left: 0; }
  .view-tabs { flex: 1 0 100%; box-sizing: border-box; padding: 0; }
  .bar-stats { flex: 1 0 100%; justify-content: center; }
  .bar-stat { font-size: 13px; }
  .bar-stat b { font-size: 16px; }
  .bar-stat.is-on-you { padding: 1px 12px 2px; }
  .view-tab { flex: 1; justify-content: center; min-height: 44px; padding-inline: 8px; }
  body.home-page .pomodoro-settings[open] .pomodoro-settings-form {
    position: fixed; z-index: 41; top: 60px; left: 8px; right: 8px; margin: env(safe-area-inset-top, 0px) 0 0;
    max-height: calc(100dvh - 68px - env(safe-area-inset-top, 0px)); overflow-y: auto; overscroll-behavior: contain;
    visibility: visible; box-shadow: var(--shadow-2); }
}

/* --- a round that asks (src/question-page.mjs): one question on screen, its pictures beside
   it, or on a narrow window between what is asked and the answer. Every question and picture is in the page and laid out at its real size, so a stage or
   a diagram off screen is drawn like one on it; what is not shown is out of the flow and
   'visibility: hidden'. All of that sits under 'body.asks-page', which a downloaded round
   does not carry: there the questions stack, each picture under its name. --- */
.ask-steps { display: none; }
.ask-question { display: block; }
.ask-answer { display: flex; flex-direction: column; min-width: 0; margin-top: var(--space-4); }
.ask-answer > .question-main { min-width: 0; }
.ask-foot { display: flex; gap: 10px; margin-top: auto; padding-top: 18px; }
.ask-move { display: inline-flex; flex: 1; align-items: center; justify-content: center; gap: 8px; min-height: 44px; padding: 0 16px;
  border: 0; border-radius: 12px; font: inherit; font-size: 15px; font-weight: 600; color: var(--ink); background: var(--panel-3); }
.ask-move[hidden] { display: none; }
.ask-move:is([data-ask-move="1"], .ask-send) { color: var(--accent-ink); background: var(--accent); }
.ask-move:hover:not(:disabled) { filter: brightness(1.08); }
.ask-move:disabled:not(.says) { opacity: 0.45; }
.ask-send.warn { color: var(--warning-ink); background: var(--warning-soft); box-shadow: inset 0 0 0 1px var(--warning-border-strong); }
.ask-lead-foot { display: none; margin-top: 0; }
.ask-lead-foot .ask-move { flex: none; }
/* the part read before the questions; a closed row reads the same in a downloaded round */
.lead-top { display: none; }
.round .lead-row { padding: 0; overflow: hidden; }
.lead-more > summary { display: flex; align-items: center; gap: 12px; min-height: 48px; box-sizing: border-box; padding: 11px var(--space-4); cursor: pointer; list-style: none; font-size: 15px; line-height: 1.4; }
.lead-more > summary::-webkit-details-marker { display: none; }
.lead-more > summary::before { content: ""; flex: none; box-sizing: border-box; width: 9px; height: 9px; margin: 0 3px 0 1px; border: solid var(--accent); border-width: 0 2px 2px 0; transform: rotate(-45deg); }
.lead-more[open] > summary::before { transform: translateY(-2px) rotate(45deg); }
.lead-more > summary:hover { background: var(--panel-2); }
.lead-more > summary:focus-visible { outline-offset: -2px; border-radius: 12px; }
.lead-more > summary > .card-title { min-width: 0; margin: 0; font-size: 15px; font-weight: 600; line-height: 1.4; color: var(--ink); overflow-wrap: anywhere; }
.lead-more .lead-count { flex: none; margin-left: auto; font-size: 14.5px; color: var(--muted); }
.lead-more > summary > .card-status { align-self: center; }
.lead-in { padding: 2px 18px 16px 41px; }
.lead-in > .md-content > :first-child { margin-top: 0; }
.lead-in > .md-content > :last-child { margin-bottom: 0; }
.ask-picture { margin-top: var(--space-4); }
.ask-picture-name { margin: 0 0 var(--space-2); font-size: 14.5px; font-weight: 600; color: var(--ink-2); overflow-wrap: anywhere; }
.ask-image { display: block; max-width: 100%; margin: 0 auto; }
.ask-tabs { display: flex; align-items: center; gap: 9px; min-width: 0; min-height: 44px; }
.ask-names { display: flex; gap: 4px; min-width: 0; margin-right: auto; padding: 4px; border-radius: 13px; overflow-x: auto; scrollbar-width: none; background: var(--panel-2); }
.ask-tab { flex: 0 0 auto; min-height: 36px; max-width: 26ch; padding: 0 14px; border: 0; border-radius: 10px; font: inherit; font-size: 14.5px;
  color: var(--ink-2); background: none; }
.ask-tab > span { display: block; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.ask-tab:hover { color: var(--ink); }
.ask-tab[aria-current] { font-weight: 600; color: var(--ink); background: var(--panel-3); }
.ask-full { display: inline-flex; flex: none; align-items: center; gap: 8px; min-height: 44px; padding: 0 16px; border: 0;
  border-radius: 12px; font: inherit; font-size: 15px; font-weight: 600; color: var(--ink); background: var(--panel-3); }
.ask-full:hover { background: var(--accent-soft); }
.ask-tabs .comment-btn { min-height: 44px; padding: 0 16px; border-radius: 12px; font-size: 15px; }

/* the bar's height where it stands, in one row or two */
:root:has(> body.asks-page) { --head-clear: 62px; }
/* The room of a drawing read first decides how it is laid out, so its height may not move the
   room: the page keeps its scrollbar, as the home page does and for the same reasons. */
:root:has(> body.asks-page) { overflow-y: scroll; }
body.asks-page::before { content: none; }
body.asks-page:not(.page-board) .board-shell { display: flex; flex-direction: column; box-sizing: border-box; min-height: 100vh; min-height: 100dvh; }
body.asks-page:not(.page-board) .board-head { position: static; margin-bottom: 0; background: none; backdrop-filter: none; }
body.asks-page:not(.page-board) .board-head::before, body.asks-page:not(.page-board) .board-head::after { content: none; }
body.asks-page:not(.page-board):not(.home-page) .board-head-ident { width: auto; max-width: none; margin-left: 0; }
body.asks-page .board-head .meta { display: none; }
body.asks-page .head-round { display: flex; min-width: 0; margin-top: 2px; font-size: 12.5px; line-height: 18px; white-space: nowrap; color: var(--muted); }
body.asks-page .head-round-label { min-width: 0; overflow: hidden; text-overflow: ellipsis; }
@media (min-width: 561px) { body.asks-page .head-round-state { display: none; } }
body.asks-page:not(.readonly) .head-download { display: inline-flex; }
body.asks-page .round-chips, body.asks-page .round-end, body.asks-page .ask-question .answer-status { display: none; }

body.asks-page:not(.page-board) .send-bar { display: flex; top: 0; bottom: auto; width: 100%; max-width: none; margin: 0; padding: 4px 0 20px; background: linear-gradient(to bottom, var(--bg) calc(100% - 14px), var(--bg-fade-0)); }
body.asks-page .send-bar::before { content: none; }
/* on a sent round, once its pressed button has said so, and in an archive the bar holds the way between the questions alone */
body.asks-page.sent-page:not(.way-out-says) .send-bar .btn-send, body.asks-page.sent-page:not(.way-out-says) .send-bar .btn-discuss { display: none; }
body.asks-page.sent-page .send-bar .questions-left-pill,
body.asks-page.readonly .send-bar .btn-send, body.asks-page.readonly .send-bar .btn-discuss, body.asks-page.readonly .send-bar .questions-left-pill,
body.asks-page.readonly .send-bar .send-status, body.asks-page .send-bar .round-countdown { display: none; }
body.asks-page .ask-steps { display: flex; flex: 1 1 0; gap: 7px; min-width: 0; padding: 3px; overflow-x: auto; scrollbar-width: none; }
.ask-step { display: inline-flex; flex: none; align-items: center; justify-content: center; gap: 7px; min-width: 44px; height: 40px; padding: 0 12px;
  border: 0; border-radius: 11px; font: inherit; font-size: 15px; font-weight: 700; color: var(--muted); background: var(--panel-3); }
.ask-step > b { font-weight: inherit; white-space: nowrap; }
.ask-step > span { max-width: 16ch; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; font-weight: 600; }
.ask-step > span:empty { display: none; }
.ask-step.is-lead { font-weight: 600; }
.ask-step.is-done { color: var(--good); background: var(--good-soft); }
.ask-step.is-done > b::before { content: "\\2713  "; }
.ask-step[aria-current] { color: var(--bg); background: var(--ink); }
body.asks-page .send-bar :is(.btn-send, .btn-discuss) { min-height: 40px; padding: 0 18px; border-radius: 11px; font-size: 15px; box-shadow: none; white-space: nowrap; }
body.asks-page .btn-send:not(.warn, .all-answered, .says) { color: var(--ink); background: var(--panel-3); }

body.asks-page:not(.page-board) .blocks { flex: 1; box-sizing: border-box; width: 100%; max-width: none; min-height: 0; }
body.asks-page .round-asks { position: relative; flex: 1; min-height: 0; margin-inline: 0; padding-bottom: calc(var(--space-6) + var(--screen-end)); }
body.asks-page .round-asks > .block:not(.ask-question) { width: 100%; max-width: 1100px; margin-inline: auto; }
body.asks-page .round-asks.asks-lead > .ask-lead-foot { display: flex; justify-content: flex-end; width: 100%; max-width: 1100px; margin-inline: auto; }
body.asks-page .round-asks.asks-lead > .lead-top { display: block; width: 100%; max-width: 1100px; margin: 4px auto 0; }
.lead-eye { margin: 0; font-size: 14.5px; font-weight: 600; color: var(--land); }
.lead-title, .asks-page .lead-open > .card-head > .card-title { margin: 0; max-width: none; font-size: 32px; font-weight: 700; line-height: 1.15; letter-spacing: -0.022em; text-wrap: balance; overflow-wrap: anywhere; }
.lead-title { margin-top: 6px; }
.lead-top:has(+ .lead-open > .card-head > .card-title) > .lead-title { display: none; }
body.asks-page .round-asks > :is(.lead-open, .lead-decided, .lead-text) { padding: 0; border: 0; border-radius: 0; background: none; box-shadow: none; }
body.asks-page .round-asks > .lead-open { margin-top: -2px; }
body.asks-page .round-asks > :is(.lead-decided, .lead-text) { margin-top: 18px; }
.asks-page .lead-open > .card-head { margin-bottom: 8px; }
.asks-page .lead-part .md-content { font-size: 15.5px; line-height: 1.55; }
/* on the page's own ground a sent round's dimming would take its code under 4.5:1 */
.asks-page .round-history .lead-part .md-content { opacity: 1; }
.asks-page .lead-part .md-content > p, .asks-page .lead-part .md-content > ul:not(.lead-points), .asks-page .lead-part .md-content > ol:not(.lead-points), .asks-page .lead-part .md-content > blockquote { max-width: 78ch; }
.asks-page .lead-part .md-content > .lead-line { max-width: 62ch; font-size: 17px; line-height: 1.5; color: var(--ink-2); }
.asks-page .lead-decided > .card-head > .card-title, .asks-page .lead-drawing > .card-head > .card-title,
.asks-page .lead-text > .card-head > .card-title, .asks-page .md-content > .lead-sub { font-size: 19px; font-weight: 700; line-height: 1.3; letter-spacing: -0.01em; color: var(--ink); }
.asks-page .md-content > .lead-sub { margin: 26px 0 10px; }
.asks-page .lead-part .md-content > .lead-points { max-width: none; margin: 0 0 16px; padding: 0; list-style: none; }
.asks-page .lead-points > li { position: relative; margin: 0; padding: 10px max(0px, 100% - 78ch) 10px 36px; border-top: 1px solid var(--hairline-2); }
.asks-page .lead-points > li::before { content: counter(list-item); position: absolute; left: 0; top: 7px; font-size: 20px; font-weight: 700; line-height: 1.5; font-variant-numeric: tabular-nums; color: var(--land); }
body.asks-page .round-asks > .lead-drawing { margin-block: 8px; padding: 18px 20px 8px; border: 0; border-radius: 14px; box-shadow: none; background: var(--panel); }
/* a diagram's text is 13px as drawn: here 14.5px at the least and 17px at the most, filling the
   page's width between the two. A flowchart wider than that is laid out again (src/ui.mjs's
   layDiagram), and what is still wider scrolls */
.asks-page .lead-part pre.mermaid { overflow-x: auto; margin: 0; background: none; border: 0; }
.asks-page .lead-part pre.mermaid > svg { display: block; width: min(calc(var(--diagram-w, 100%) * ${LEAD_SCALE.most}), max(calc(var(--diagram-w, 100%) * ${LEAD_SCALE.least}), 100%)); max-width: none !important; height: auto; margin-inline: auto; }
body.asks-page .round-asks > .lead-row { border: 0; border-radius: 12px; background: var(--panel); box-shadow: none; }
@media (prefers-reduced-motion: no-preference) { .asks-page .lead-more > summary::before { transition: transform var(--dur) var(--ease); } }
body.asks-page .round .ask-question { width: 100%; max-width: 620px; margin: 0 auto; padding: 0; border: 0; border-radius: 0; background: none; box-shadow: none; }
body.asks-page .round .ask-question.has-pictures { max-width: none; }
body.asks-page .round-asks > .ask-question:not(.is-asked), body.asks-page .round-asks.asks-lead > .ask-question,
body.asks-page .round-asks:not(.asks-lead) > .block:not(.ask-question) { position: absolute; top: 0; left: 0; right: 0; height: 0; margin-block: 0; overflow: hidden; visibility: hidden; }
:is(.ask-question, .round-asks):focus { outline: none; }

.asks-page .ask-question > .question-head { margin: 0; }
.asks-page .ask-answer { gap: 16px; margin-top: 18px; }
.asks-page .ask-answer > *, .asks-page .ask-answer > .question-main > * { margin-bottom: 0; }
.asks-page .ask-question .question-prompt { margin: 0; font-size: 27px; font-weight: 700; line-height: 1.2; letter-spacing: -0.022em; text-wrap: balance; overflow-wrap: anywhere; }
.asks-page .round .ask-question.is-long .question-prompt { font-size: 19px; line-height: 1.35; letter-spacing: -0.01em; text-wrap: wrap; }
.asks-page .ask-question .question-explainer { margin-top: 8px; font-size: 16px; line-height: 1.5; color: var(--ink-2); }
.asks-page .ask-question .question-picks { margin: 6px 0 0; font-size: 14.5px; }
.asks-page .ask-question .options { gap: 10px; }
.asks-page .ask-question .card-choice { display: grid; grid-template-columns: 22px minmax(0, 1fr); gap: 12px; padding: 14px 17px; border-color: transparent; border-radius: 16px; background: var(--panel); }
.asks-page .ask-question .card-choice:hover:not(:disabled) { background: var(--panel-3); }
.asks-page .ask-question .choice-single::before { content: ""; box-sizing: border-box; width: 22px; height: 22px; border-radius: 50%; box-shadow: inset 0 0 0 2px var(--muted); }
.asks-page .ask-question .choice-single.selected::before { box-shadow: inset 0 0 0 7px var(--accent); }
.asks-page .ask-question .choice-multi .opt-check { width: 22px; height: 22px; margin: 0; border: 2px solid var(--muted); border-radius: 7px; }
.asks-page .ask-question .choice-multi.selected .opt-check { border-color: var(--accent); }
.asks-page .ask-question .opt-check::after { left: 6px; top: 2px; width: 5px; height: 10px; }
.asks-page .ask-question .card-choice.selected { background: var(--accent-soft); box-shadow: inset 0 0 0 2px var(--accent); }
.asks-page .ask-question :is(.card-choice, .rank-list) .opt-label { font-size: 16px; line-height: 1.35; overflow-wrap: anywhere; }
.asks-page .ask-question :is(.card-choice, .rank-list) .opt-desc { margin-top: 3px; font-size: 14.5px; line-height: 1.45; color: var(--ink-2); }
.asks-page .ask-question .rank-list li { border-radius: 14px; background: var(--panel); }
.asks-page .ask-question :is(.answer-textarea, .note-field textarea) { font-size: 15px; background: var(--panel); }
.asks-page .round .ask-question.flagged { outline: none; box-shadow: none; }
.asks-page .ask-question.flagged .question-main { border-radius: 16px; outline: 3px solid var(--warning-border-strong); outline-offset: 5px; }

.asks-page .ask-pane { display: grid; grid-template-rows: auto max(240px, 45vh); gap: 10px; min-width: 0; margin-top: 12px; }
.asks-page .ask-pictures { position: relative; min-height: 0; }
.asks-page .ask-picture { position: absolute; inset: 0; box-sizing: border-box; margin: 0; padding: 20px 24px; border-radius: 18px; overflow: auto; overscroll-behavior: contain;
  background: var(--panel); box-shadow: inset 0 0 0 1px var(--hairline-2); }
.asks-page .ask-picture:not(.is-shown) { visibility: hidden; }
.asks-page .ask-picture[data-framed] { padding: 0; border-radius: 0; background: none; box-shadow: none; }
.asks-page .ask-picture-name, .asks-page .ask-pane .pull-out { display: none; }
.asks-page .ask-pane .stage-wrap { padding-top: 0; }
.asks-page .ask-pane .context-item .md-content { max-width: 74ch; font-size: 15.5px; line-height: 1.6; }
.asks-page .ask-pane .md-content img { display: block; max-width: 100%; height: auto; }
.asks-page .ask-pane .context-item .card-title { font-size: 19px; }
.asks-page .ask-pane .code-block pre { max-height: none; resize: none; }
.asks-page .ask-pane .code-block pre code { font-size: 13.5px; }
.asks-page .ask-pane .block { padding: 0; border: 0; background: none; box-shadow: none; }
.asks-page .ask-pane .html-stage { border-color: var(--hairline-2); border-radius: 18px; }
.asks-page .ask-picture > .html-block { display: flex; flex-direction: column; box-sizing: border-box; height: 100%; }
.asks-page .ask-picture > .html-block > .stage-wrap { flex: 1; min-height: 0; }
.asks-page .ask-picture > .html-block > .stage-wrap > .html-stage { height: 100%; }
.asks-page .ask-picture > .html-block > .comment-list { flex: 0 1 auto; max-height: 34%; margin: 8px 0 0; overflow-y: auto; }

@media (min-width: 1000px) {
  /* both, so the body clips what a library leaves under the page and the window has none to scroll */
  :root:has(> body.asks-split), body.asks-split { overflow: hidden; }
  body.asks-split { position: relative; height: 100vh; height: 100dvh; min-height: 0; }
  body.asks-split:not(.page-board) .board-shell { height: 100vh; height: 100dvh; padding-bottom: 0; overflow: hidden; }
  body.asks-page .round-asks > .ask-question.has-pictures { display: grid; grid-template-columns: clamp(340px, 26vw, 440px) minmax(0, 1fr); grid-template-rows: fit-content(50%) minmax(0, 1fr); align-items: stretch; gap: 8px 28px; }
  body.asks-page .round-asks > .has-pictures > .question-head { grid-area: 1 / 1; }
  body.asks-page .round-asks > .has-pictures > .ask-answer { grid-area: 2 / 1; margin-top: 0; }
  body.asks-page .round-asks > .ask-question.has-pictures .ask-pane { grid-area: 1 / 2 / -1; grid-template-rows: auto minmax(0, 1fr); height: calc(100vh - var(--over-pane, 150px)); margin: 0; }
  body.asks-split .round-asks { padding-bottom: 0; }
  body.asks-split .round-asks > .ask-question.has-pictures { position: absolute; inset: 0; height: auto; }
  body.asks-split .round-asks > .ask-question.has-pictures .ask-pane { height: auto; min-height: 0; padding-bottom: 22px; }
  body.asks-split .round-asks > .has-pictures > :is(.question-head, .ask-answer) { padding: 4px 8px 0; margin-inline: -8px; overflow-y: auto; overscroll-behavior: contain; }
  body.asks-split .round-asks > .has-pictures > .ask-answer { padding-block: 8px 22px; }
  .asks-page .has-pictures .question-prompt { font-size: 24px; }
}
@media (max-width: 999px) {
  body.asks-page:not(.page-board) .send-bar { flex-wrap: wrap; gap: 8px; }
  body.asks-page .ask-steps { flex: 1 0 100%; }
  body.asks-page .send-bar .questions-left-pill { margin-right: auto; }
  :root:has(> body.asks-page) { --head-clear: 110px; }
}
@media (max-width: 560px) {
  body.asks-page:not(.page-board) .send-bar { top: calc(60px + env(safe-area-inset-top, 0px)); padding-bottom: 16px; }
  body.asks-page:not(.page-board) .board-head { position: sticky; top: 0; z-index: 21; box-sizing: border-box; height: calc(60px + env(safe-area-inset-top, 0px)); background: var(--bg); }
  body.asks-page .send-bar :is(.btn-send, .btn-discuss), .ask-step, .ask-tab { min-height: 44px; }
  body.asks-page .send-bar .send-status { margin: 0; }
  :root:has(> body.asks-page) { --head-clear: 174px; }
  .asks-page .ask-question .question-prompt { font-size: 23px; }
  .lead-title, .asks-page .lead-open > .card-head > .card-title { font-size: 26px; }
  body.asks-page .round-asks > .lead-drawing { padding: 14px 14px 4px; }
  .lead-in { padding: 2px 16px 16px; }
  .ask-full, .ask-tabs .comment-btn, .strip-bar .comment-btn { width: 44px; padding: 0; justify-content: center; }
  :is(.ask-full, .ask-tabs .comment-btn, .strip-bar .comment-btn) > span { position: absolute; width: 1px; height: 1px; overflow: hidden; clip-path: inset(50%); }
}
${SHOW_CSS}${FULL_CSS}`;
