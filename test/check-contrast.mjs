// Contrast check: proves the light and dark palettes in src/styles.mjs are
// actually readable (WCAG 2.x, >= 4.5:1) rather than eyeballed. No network, no
// daemon, no DOM -- imports the palette objects directly.

import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { styles, palettes, planPalette } from '../src/styles.mjs';

// src/styles.mjs's own source text, for the palette-object-read scan below --
// a handful of tokens (the tab mark's colours) are drawn straight from JS,
// never through a CSS var(), so `styles` alone can't see them referenced.
const STYLES_SOURCE = readFileSync(new URL('../src/styles.mjs', import.meta.url), 'utf8');

import { kitPalettes } from '../src/kit.mjs';
import { check, finish } from './support.mjs';

// --- WCAG 2.x relative luminance and contrast ratio -------------------------------

function parseColor(v) {
  v = v.trim();
  const hex = /^#([0-9a-f]{3}|[0-9a-f]{6})$/i.exec(v);
  if (hex) {
    let h = hex[1];
    if (h.length === 3) h = [...h].map(c => c + c).join('');
    const n = parseInt(h, 16);
    return { r: (n >> 16) & 255, g: (n >> 8) & 255, b: n & 255, a: 1 };
  }
  const rgba = /^rgba?\(\s*([\d.]+)\s*,\s*([\d.]+)\s*,\s*([\d.]+)\s*(?:,\s*([\d.]+))?\s*\)$/i.exec(v);
  if (rgba) return { r: +rgba[1], g: +rgba[2], b: +rgba[3], a: rgba[4] === undefined ? 1 : +rgba[4] };
  throw new Error(`not a plain #hex or rgba() color token: ${v}`);
}

// sRGB channel -> linear-light, then the WCAG weighted sum.
function relativeLuminance({ r, g, b }) {
  const lin = c => { c /= 255; return c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4; };
  return 0.2126 * lin(r) + 0.7152 * lin(g) + 0.0722 * lin(b);
}

// An alpha color has no luminance of its own -- composite it over the opaque
// surface it's being measured against first. Every surface token this file uses
// is itself opaque, so a single flat composite (not a recursive one) is enough.
function compositeOver(fg, bg) {
  if (fg.a >= 1) return fg;
  return {
    r: fg.r * fg.a + bg.r * (1 - fg.a),
    g: fg.g * fg.a + bg.g * (1 - fg.a),
    b: fg.b * fg.a + bg.b * (1 - fg.a),
  };
}

function contrastRatio(fgToken, bgToken) {
  const bg = parseColor(bgToken);
  const fg = compositeOver(parseColor(fgToken), bg);
  const L1 = relativeLuminance(fg), L2 = relativeLuminance(bg);
  const lighter = Math.max(L1, L2), darker = Math.min(L1, L2);
  return (lighter + 0.05) / (darker + 0.05);
}

/** A surface token's OPAQUE rendered color: itself, if it's already opaque, or
 * composited over the page's own `--bg` if it's an alpha value (`--accent-soft`,
 * `--history-bg`, `--warning-soft`, `--critical-soft` -- every alpha surface a
 * body/accent text or a status color is measured against below). Mirrors what a
 * browser actually paints: an alpha background is never rendered against
 * nothing, and every alpha surface this file measures against sits, directly or
 * through further opaque layers, over the page's own `--bg` (`compositeOver`
 * above already does the arithmetic; this just picks its two arguments). */
function resolveSurface(palette, token) {
  const c = parseColor(palette[token]);
  if (c.a >= 1) return palette[token];
  const composited = compositeOver(c, parseColor(palette['--bg']));
  return `rgb(${composited.r}, ${composited.g}, ${composited.b})`;
}

// --- the bar ------------------------------------------------------------------

const MIN_RATIO = 4.5;
// "Body text, muted text and accent text each clear 4.5:1 against
// every surface token they are used on." `--accent-soft` (`.md-content
// blockquote`, `.mode-toggle.active`, `.comment-btn:hover`) and
// `--history-bg` (`.round-history .block`) are two more surfaces body/accent
// text demonstrably sits on that this list used to omit -- a coverage gap, not
// a live failure (all pairs already clear the bar, worst is
// light `--accent` on `--accent-soft` at 4.87:1). Both are alpha, so
// resolveSurface above composites them over `--bg` first.
const SURFACES = ['--bg', '--bg-tint', '--panel', '--panel-2', '--panel-3', '--accent-soft', '--history-bg'];
const BODY_TEXT_TOKENS = ['--ink', '--ink-2', '--muted', '--accent'];

function assertClears(themeName, palette, textToken, surfaceToken) {
  const ratio = contrastRatio(palette[textToken], resolveSurface(palette, surfaceToken));
  assert.ok(ratio >= MIN_RATIO,
    `${themeName}: ${textToken} on ${surfaceToken}: ${ratio.toFixed(2)}:1, need ${MIN_RATIO}:1`);
}

// The 4.5:1 bar only ever asked for body/muted/accent text
// against every surface (the cross product above) -- it never named
// --accent-hi/--code-ink/--good/--warning/--warning-ink/--critical, which are
// used as FILLS and BORDERS at least as often as text. The suite used to hold
// all six to the same full cross-product bar anyway (a self-imposed rule, not
// the spec's), and that over-tight bar is why the light palette shipped
// --warning: #8a5a00 (dark brown) and --good: #146b3f instead of anything in
// the board's amber/green family -- the actual, narrower requirement is that
// each one clears 4.5:1 everywhere it is genuinely rendered AS TEXT. TEXT_SITES
// below is that real list, found by grepping src/styles.mjs for
// `color: var(--<token>)` (not guessed): every [token, surface] pair is one
// actual CSS rule and the actual background behind it (an ambient `.block`/
// `.round-history .block`, or the rule's own explicit alpha background,
// resolved the same way SURFACES' alpha entries are, above).
const TEXT_SITES = [
  // `a:hover` is unscoped -- every surface prose/links can render on: an
  // ordinary block, a compare-side/question-context panel, a blockquote, and
  // a sent round's own page.
  ['--accent-hi', '--panel'],
  ['--accent-hi', '--panel-2'],
  ['--accent-hi', '--accent-soft'],
  ['--accent-hi', '--history-bg'],
  // `.md-content code`, its own --panel-3 background.
  ['--code-ink', '--panel-3'],
  // ADR.md entry 64: `.code-block pre code.code-diff`
  // (a diff block's own text colour, unfilled rows -- 'meta'/'context') puts
  // --code-ink back on --panel-2, the pairing ticket 02 dropped from this list
  // because nothing rendered there any more. The FILLED-row half of this pairing
  // (--code-ink over an added/removed row's own alpha-0.12 fill, composited on
  // --panel-2, not on --bg) isn't expressible through this cross-product helper --
  // resolveSurface always composites an alpha token over --bg, the wrong base for
  // a fill that sits on the code block's own --panel-2 -- so that half gets its own
  // check below instead, built directly from this file's own compositeOver.
  ['--code-ink', '--panel-2'],
  // The six-hue syntax palette (ADR.md entry
  // 63), each against `.code-block pre`'s own --panel-2 (background: none, so
  // `.code-block pre code`/`.tok-*` render straight on it). `--code-base` is the
  // sixth hue -- the default colour of an uncoloured token, `.code-block pre
  // code`'s own `color:`, distinct from `--code-ink` (still the inline-code/
  // markdown token, unaffected by this palette).
  ['--code-keyword', '--panel-2'],
  ['--code-string', '--panel-2'],
  ['--code-function', '--panel-2'],
  ['--code-number', '--panel-2'],
  ['--code-comment', '--panel-2'],
  ['--code-base', '--panel-2'],
  // A card's status chip, text on its own tinted fill: good (and a question's
  // Answered chip) on --good-soft; warn and Deferred are --warning-ink on
  // --warning-soft, bad is --critical on --critical-soft, neutral is --ink-2 on
  // --panel-3 (all three asserted below or by the cross product).
  ['--good', '--good-soft'],
  ['--good', '--panel'],
  ['--good', '--history-bg'],
  // `.unsupported-widget` (a compare side with no content: always its own
  // --panel-2, compare-side's own explicit background).
  ['--warning', '--panel-2'],
  // `.mermaid-block .missing`.
  ['--warning', '--panel'],
  ['--warning', '--history-bg'],
  // `.btn-defer.active`, `.rounds-left-badge` -- both are text
  // directly on their own --warning-soft background.
  ['--warning', '--warning-soft'],
  // `.readonly-banner` -- text directly on its own --warning-soft background.
  ['--warning-ink', '--warning-soft'],
  // `.resolve-error` -- text directly on its own --critical-soft background.
  ['--critical', '--critical-soft'],
  // `.comment-item .comment-lost` -- comment-item's own --panel-2 background.
  ['--critical', '--panel-2'],
  // A mission's state on the Boards view.
  ['--warning', '--bg'],
  ['--critical', '--bg'],
  // A filled track stop's icon (src/track-bar.mjs): `.track-stop.reads-you` on --warning,
  // `.track-stop.reads-done` on --good.
  ['--panel', '--warning'],
  ['--panel', '--good'],
  // Flow (src/flow.mjs): a card of On you, its button and its refusal, and the links to a
  // go page and a landing.
  ['--ink', '--warning-soft'],
  ['--ink-2', '--warning-soft'],
  ['--ask-ink', '--ask'],
  ['--critical', '--warning-soft'],
  ['--go', '--go-soft'],
  ['--land', '--land-soft'],
];

for (const [themeName, palette] of Object.entries(palettes)) {
  // Deliberately the full cross product, not a hand-maintained list of which text
  // sits on which surface (only the latter is required): the cross
  // product is mechanical and can't rot as rules move a text token onto a surface
  // it wasn't originally styled for. Both palettes are expected to pass it.
  check(`${themeName}: body/muted/accent text clears ${MIN_RATIO}:1 against every surface token`, () => {
    for (const text of BODY_TEXT_TOKENS) for (const surface of SURFACES) assertClears(themeName, palette, text, surface);
  });

  check(`${themeName}: accent-hi, code-ink, good, warning, warning-ink, critical and the six-hue code palette clear ${MIN_RATIO}:1 everywhere they are actually rendered as text`, () => {
    for (const [text, surface] of TEXT_SITES) assertClears(themeName, palette, text, surface);
  });

  // A real text-on-fill pair: the checkbox tick and .choice-multi.selected
  // .opt-check are --accent-ink drawn on an --accent-filled background.
  check(`${themeName}: --accent-ink clears ${MIN_RATIO}:1 on --accent`, () => {
    assertClears(themeName, palette, '--accent-ink', '--accent');
  });

  // ADR.md entry 64: an added/removed diff row's real background is
  // --diff-add-fill/--diff-del-fill (alpha 0.12) painted OVER `.code-block pre`'s
  // own --panel-2, not over the page's --bg -- resolveSurface's default composite
  // (used by every pair above, through assertClears) picks the wrong base for this
  // one, so it's built directly from this file's own compositeOver/parseColor/
  // contrastRatio (all exported for exactly this -- see this file's own top-of-file
  // comment) instead of going through assertClears/resolveSurface at all. --code-ink
  // is the text ADR 64 actually puts on a diff row (.code-diff, src/render.mjs); a
  // 'meta'/'context' row (no fill) is already covered by TEXT_SITES's own
  // ['--code-ink', '--panel-2'] pair above, so this is specifically the ADDED/
  // REMOVED, i.e. FILLED, half.
  check(`${themeName}: --code-ink clears ${MIN_RATIO}:1 over an added/removed diff row's own fill, composited on --panel-2`, () => {
    const panel2 = parseColor(palette['--panel-2']);
    for (const fillToken of ['--diff-add-fill', '--diff-del-fill']) {
      const composited = compositeOver(parseColor(palette[fillToken]), panel2);
      const compositeCss = `rgb(${composited.r}, ${composited.g}, ${composited.b})`;
      const ratio = contrastRatio(palette['--code-ink'], compositeCss);
      assert.ok(ratio >= MIN_RATIO,
        `${themeName}: --code-ink on ${fillToken}-over-panel-2 (${compositeCss}): ${ratio.toFixed(2)}:1, need ${MIN_RATIO}:1`);
    }
  });
}

check(`a mission's plan: its text, its graph's nodes and its links clear ${MIN_RATIO}:1 on the one dark ground both themes give it`, () => {
  for (const [text, surface] of [['--ink', '--bg'], ['--ink-2', '--bg'], ['--muted', '--bg'], ['--ink', '--node'], ['--ink', '--node-changed'],
    ['--ink', '--node-stop'], ['--accent-ink', '--accent'], ['--critical', '--bg']]) assertClears('plan', planPalette, text, surface);
});

check('dark and light palettes declare exactly the same key set', () => {
  const darkKeys = Object.keys(palettes.dark).sort();
  const lightKeys = Object.keys(palettes.light).sort();
  assert.deepEqual(lightKeys, darkKeys,
    `key sets differ -- dark only: [${darkKeys.filter(k => !lightKeys.includes(k))}], ` +
    `light only: [${lightKeys.filter(k => !darkKeys.includes(k))}]`);
});

check('every palette token is referenced somewhere in the stylesheet, or by another token', () => {
  // A token declared in one theme and forgotten to be wired up anywhere is the
  // single most likely way this feature rots -- this is a mechanical trip-wire
  // for that, not a claim about which rule uses which token.
  const varRefs = new Set();
  for (const m of styles.matchAll(/var\((--[\w-]+)/g)) varRefs.add(m[1]);
  for (const palette of Object.values(palettes)) {
    for (const value of Object.values(palette)) {
      for (const m of String(value).matchAll(/var\((--[\w-]+)/g)) varRefs.add(m[1]);
    }
  }
  // The tab mark (src/styles.mjs, MARK_SHAPES) draws
  // straight from the DARK object in JS -- a favicon gets no CSS, so it can
  // carry no var() -- so a token read as DARK['--x'] there looks orphaned to
  // the scan above even though it is wired up, just not through CSS. Scanning
  // styles.mjs's own source text for that bracket-read shape closes the gap
  // without loosening the check: a key nothing reads either way still shows up
  // as an orphan below, same as before this scan existed.
  for (const m of STYLES_SOURCE.matchAll(/\b(?:DARK|LIGHT)\[(['"])(--[\w-]+)\1\]/g)) varRefs.add(m[2]);
  const orphans = Object.keys(palettes.dark).filter(k => !varRefs.has(k));
  assert.deepEqual(orphans, [], `declared in the palette but never referenced anywhere: ${orphans.join(', ')}`);
});

// --- the page kit (src/kit.mjs): each text color on every surface it is written on ---
// The dark band ('hood') has a ground of its own; the other two stand on the board's.
const KIT_TEXT = {
  '--ink': ['--bg', '--band', '--tone', '--warning-soft', '--good-soft', '--node', '--go-node', '--land-node', '--node-stop'],
  '--ink-2': ['--bg', '--band', '--tone', '--warning-soft', '--good-soft', '--raise', '--graph-ground'],
  '--muted': ['--bg', '--band', '--tone'],
  '--accent': ['--bg'],
  '--good': ['--bg', '--tone', '--good-soft'],
  '--warning': ['--bg', '--tone', '--warning-soft'],
  '--critical': ['--bg', '--tone', '--critical-soft'],
  '--go': ['--bg', '--go-soft'],
  '--land': ['--bg', '--land-soft'],
  '--on-go': ['--go'],
  '--on-land': ['--land'],
  '--on-fill': ['--fill'],
};
for (const [name, own] of Object.entries(kitPalettes)) {
  const kit = { ...kitPalettes.light, ...own };
  check(`the page kit's ${name} colors read at 4.5:1 or better on every surface they are written on`, () => {
    const poor = [];
    for (const [text, surfaces] of Object.entries(KIT_TEXT)) {
      for (const surface of surfaces) {
        const { r, g, b } = compositeOver(parseColor(kit[surface]), parseColor(kit['--bg']));
        const ratio = contrastRatio(kit[text], `rgba(${r}, ${g}, ${b}, 1)`);
        if (ratio < 4.5) poor.push(`${text} on ${surface}: ${ratio.toFixed(2)}`);
      }
    }
    assert.deepEqual(poor, []);
  });
}

finish('contrast');
